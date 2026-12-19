// Sampling Proforma Invoice (Phase 2: PDF + DOCX).
//
// Separate from the Order PI (generatePIPDF / downloadPIDOCX), which is left
// untouched. All numbers are worked out ONCE in buildSamplePIData and both
// generators print the same pre-formatted strings, so the PDF and the DOCX
// can never disagree.
import { jsPDF } from 'jspdf';
import {
  Document, Packer, Paragraph, Table, TableRow, TableCell, TextRun, ImageRun,
  WidthType, AlignmentType, BorderStyle, ShadingType, VerticalAlign, HeightRule,
  TableLayoutType, UnderlineType, convertInchesToTwip, type TableVerticalAlign,
} from 'docx';
import type { Customer } from './types';
import { mainOffice, localDateStr } from './utils';
import { supabase } from './supabase';

// ── Fixed company details ─────────────────────────────────────────────────────
export const SAMPLE_PI_COMPANY = {
  name:    'HIMALAYA TERPENES PVT. LTD.',
  // Text copied from the real Excel PI — keep the spelling exactly as is.
  address: '201/5, Jogani Industrial Estate, VN Purav Marg, Chunabhatti Mumbai – 400022.',
  contact: 'Tel: +91-22-24056700/04/05 Fax: +91-22-24056700 Email: mum@himalayaterpene.com',
  gstin:   '27AAACH6788H1Z6',
  pan:     'AAACH6788H',
};
export const SAMPLE_PI_BANK = {
  bank:   'HDFC BANK',
  branch: 'BRANCH- SION',
  accNo:  '50200039076831',
  ifsc:   'HDFC0000163',
};
// Declaration and terms: copied from the real Excel PI — keep the spelling exactly as is.
export const SAMPLE_PI_DECLARATION =
  'I/We hereby certify that my/our R.C under the GST ACT 2017 is in force on the date on which the sale of the foods specified in this invoice is made by me/us & that the transaction of sale covered by this tax invoice had been effected by me and it shall be paid.';
// Printed one per line, each starting with "* ".
export const SAMPLE_PI_TERMS = [
  'Interest @ 24% p.a will be charged if payment is not made on due date',
  "Payment to be made by Payee's A/c. Cheque / D.D payable at mumbai only",
  'S.T Form as stated above should be given to us at the time of payment.',
];
// Optional logo: put a PNG at public/pi-logo.png. When it is missing the
// header prints the company name alone.
export const SAMPLE_PI_LOGO_URL = '/pi-logo.png';
// Height ÷ width of public/pi-logo.png (874 x 91 banner). Update if the logo file changes.
const LOGO_RATIO = 91 / 874;

// ── Types ─────────────────────────────────────────────────────────────────────
export interface SamplePILogo { dataUrl: string; bytes: Uint8Array }

/** samples row fields this module reads. */
export interface SamplePISample {
  id: string;
  sample_no?: string | null;   // user-facing number (SAM-2026-0001); the PI No. is `${sample_no}-PI`
  pi_no?: string | null;
  pi_date?: string | null;
  pi_validity?: string | null;
  gst_type?: string | null;
  gst_rate?: number | null;
  created_from_board?: boolean | null;   // no longer used for the amount (see rateIsLineAmount)
}

// ── Line amount ──────────────────────────────────────────────────────────────
// 2026-12-19 (user): for EVERY sample the rate typed IS the line's final amount —
// never × the sample quantity (500 KG, 100 ML…), wherever the sample was made.
// (Was Board-only since 2026-12-11.) created_from_board stays in the DB and still
// decides Board visibility and the automatic Sample Cost (Board samples only),
// but no longer the amount. Orders / quotations keep qty × rate (not this module).
export const rateIsLineAmount = (_s?: { created_from_board?: boolean | null } | null) => true;
export const sampleLineAmount = (qty: number, rate: number, rateIsAmount = true) => (rateIsAmount ? rate : qty * rate);

/** A saved PI No. in the old internal-id style ("SAMP-1733212345678-PI"). */
function isOldStylePINo(piNo: string): boolean {
  return /^SAMP-.*-PI$/i.test(piNo);
}

/**
 * PI No. for a sample: the saved pi_no, unless it is still in the old
 * "SAMP-...-PI" style — then (and for a first PI) `${sample_no}-PI`, e.g.
 * SAM-2026-0136-PI. Falls back to the internal id when sample_no is empty.
 */
export function samplePINo(sample: Pick<SamplePISample, 'id' | 'sample_no' | 'pi_no'>): string {
  const saved = (sample.pi_no || '').trim();
  const no = (sample.sample_no || '').trim();
  if (saved && !(no && isOldStylePINo(saved))) return saved;
  return `${no || sample.id}-PI`;
}

/** sample_products row fields this module reads. */
export interface SamplePIProduct {
  product_name?: string | null;
  quantity?: number | string | null;
  unit?: string | null;
  rate?: number | string | null;
  no_of_pkg?: string | null;
}

export interface SamplePIRow {
  noOfPkg: string; description: string;
  qty: number; unit: string; rate: number; per: string; amount: number;
  qtyText: string; rateText: string; amountText: string;
}
export interface SamplePITaxLine { label: string; amount: number; amountText: string }

export interface SamplePIData {
  piNo: string;
  piDate: string;        // dd.mm.yyyy
  validity: string;
  customerName: string;
  addressLines: string[];
  phone: string;
  rows: SamplePIRow[];
  subtotal: number; subtotalText: string;
  taxLines: SamplePITaxLine[];
  roundOff: number; roundOffText: string;
  total: number; totalText: string;
  amountInWords: string;
  preparedBy: string;    // initials
  logo?: SamplePILogo | null;
}

// ── Helpers ───────────────────────────────────────────────────────────────────
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const fmt2 = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (v: unknown) => { const n = typeof v === 'number' ? v : parseFloat(String(v ?? '')); return Number.isFinite(n) ? n : 0; };

/** True when at least one product has a rate above 0 (= a PI can be made). */
export const hasSamplePIRate = (products: { rate?: number | string | null }[]) => products.some(p => num(p.rate) > 0);

/** "2026-12-07" → "07.12.2026". */
export function piDateText(iso: string): string {
  const [y, m, d] = iso.split('-');
  return y && m && d ? `${d}.${m}.${y}` : iso;
}

/** "Samata Yadav" → "SY"; "pc@x.com" / "pc" → "P". */
export function nameInitials(name: string): string {
  const base = (name || '').split('@')[0].replace(/[._-]+/g, ' ').trim();
  return base.split(/\s+/).filter(Boolean).map(w => w[0]!.toUpperCase()).join('');
}

const ONES = ['', 'ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN', 'EIGHT', 'NINE', 'TEN',
  'ELEVEN', 'TWELVE', 'THIRTEEN', 'FOURTEEN', 'FIFTEEN', 'SIXTEEN', 'SEVENTEEN', 'EIGHTEEN', 'NINETEEN'];
const TENS = ['', '', 'TWENTY', 'THIRTY', 'FORTY', 'FIFTY', 'SIXTY', 'SEVENTY', 'EIGHTY', 'NINETY'];
const twoDigits = (n: number) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ' ' + ONES[n % 10] : ''}`);
function threeDigits(n: number): string {
  const h = Math.floor(n / 100), rest = n % 100;
  if (!h) return twoDigits(rest);
  return `${ONES[h]} HUNDRED${rest ? ' AND ' + twoDigits(rest) : ''}`;
}
/** Whole number in the Indian system (crore / lakh / thousand), UPPERCASE. */
function intToIndianWords(n: number): string {
  if (n === 0) return 'ZERO';
  const parts: string[] = [];
  const crore = Math.floor(n / 1e7); n %= 1e7;
  const lakh = Math.floor(n / 1e5); n %= 1e5;
  const thousand = Math.floor(n / 1e3); n %= 1e3;
  if (crore) parts.push(`${intToIndianWords(crore)} CRORE`);
  if (lakh) parts.push(`${twoDigits(lakh)} LAKH`);
  if (thousand) parts.push(`${twoDigits(thousand)} THOUSAND`);
  if (n) parts.push(threeDigits(n));
  return parts.join(' ');
}
/** 885 → "EIGHT HUNDRED AND EIGHTY FIVE ONLY"; 12.5 → "TWELVE AND FIFTY PAISE ONLY". */
export function amountInWordsINR(amount: number): string {
  const paiseTotal = Math.round(Math.abs(amount) * 100);
  const rupees = Math.floor(paiseTotal / 100), paise = paiseTotal % 100;
  return paise
    ? `${intToIndianWords(rupees)} AND ${twoDigits(paise)} PAISE ONLY`
    : `${intToIndianWords(rupees)} ONLY`;
}

// Customer address from the Main Office: the billing address split into lines.
// A first line that only repeats the company name ("M/s Kamal Arochem,") is
// dropped (the name is printed above), and a "Tel ..." line becomes the phone.
function customerBlock(customer: Customer | null | undefined, custName: string) {
  const site = mainOffice(customer);
  const raw = (site?.fullAddress || site?.address || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const key = (s: string) => s.toLowerCase().replace(/^m\/s\.?\s*/, '').replace(/[^a-z0-9]/g, '');
  const lines: string[] = [];
  let phone = '';
  raw.forEach((l, i) => {
    const tel = l.match(/^(tel|ph|phone|mob|mobile)\b\.?\s*[:\-]?\s*(.*)$/i);
    if (tel) { if (!phone) phone = tel[2].trim(); return; }
    if (i === 0 && custName && key(l) === key(custName)) return;
    lines.push(l);
  });
  if (!lines.length && site?.city) lines.push(site.city + (site.state ? ', ' + site.state : ''));
  if (!phone) {
    const contact = site?.contacts?.find(c => c.isPrimary) ?? site?.contacts?.[0];
    phone = contact?.phone || '';
  }
  return { lines, phone };
}

// ── Data ──────────────────────────────────────────────────────────────────────
export function buildSamplePIData(
  sample: SamplePISample & { cust?: string | null },
  products: SamplePIProduct[],
  customer: Customer | null | undefined,
  userName: string,
): SamplePIData {
  const customerName = (customer?.name || sample.cust || '').trim();
  const { lines, phone } = customerBlock(customer, customerName);
  const rateIsAmount = rateIsLineAmount(sample);

  const rows: SamplePIRow[] = products
    .filter(p => num(p.rate) > 0)
    .map(p => {
      const qty = num(p.quantity), rate = num(p.rate), unit = (p.unit || '').trim();
      const amount = round2(sampleLineAmount(qty, rate, rateIsAmount));
      return {
        noOfPkg: (p.no_of_pkg || 'ONE').trim(),
        description: (p.product_name || '').trim(),
        // The rate is for the whole line, so "PER" is left empty (a unit
        // there would read as "590 per ML") — every sample since 2026-12-19.
        qty, unit, rate, per: rateIsAmount ? '' : unit, amount,
        qtyText: `${fmt2(qty)}${unit ? ' ' + unit : ''}`,
        rateText: fmt2(rate),
        amountText: fmt2(amount),
      };
    });

  const subtotal = round2(rows.reduce((s, r) => s + r.amount, 0));
  const gstRate = sample.gst_rate == null ? 18 : num(sample.gst_rate);
  const pct = (n: number) => `${+n.toFixed(2)}%`;
  const taxLines: SamplePITaxLine[] = [];
  if (sample.gst_type === 'CGST_SGST') {
    const half = gstRate / 2, amt = round2(subtotal * half / 100);
    taxLines.push({ label: `CGST @ ${pct(half)}`, amount: amt, amountText: fmt2(amt) });
    taxLines.push({ label: `SGST @ ${pct(half)}`, amount: amt, amountText: fmt2(amt) });
  } else {
    const amt = round2(subtotal * gstRate / 100);
    taxLines.push({ label: `IGST @ ${pct(gstRate)}`, amount: amt, amountText: fmt2(amt) });
  }
  const roundOff = 0;
  const total = round2(subtotal + taxLines.reduce((s, t) => s + t.amount, 0) + roundOff);

  return {
    piNo: samplePINo(sample),
    piDate: piDateText(sample.pi_date || localDateStr(new Date())),
    validity: (sample.pi_validity || '').trim() || '3 DAYS',
    customerName,
    addressLines: lines,
    phone,
    rows,
    subtotal, subtotalText: fmt2(subtotal),
    taxLines,
    roundOff, roundOffText: fmt2(roundOff),
    total, totalText: fmt2(total),
    amountInWords: amountInWordsINR(total),
    preparedBy: nameInitials(userName),
  };
}

// ── Logo (optional) ───────────────────────────────────────────────────────────
let logoCache: Promise<SamplePILogo | null> | null = null;
export function loadSamplePILogo(): Promise<SamplePILogo | null> {
  if (!logoCache) {
    logoCache = (async () => {
      try {
        const res = await fetch(SAMPLE_PI_LOGO_URL);
        // The dev server / SPA fallback answers a missing file with index.html.
        if (!res.ok || !(res.headers.get('content-type') || '').includes('image/png')) return null;
        const bytes = new Uint8Array(await res.arrayBuffer());
        let bin = '';
        bytes.forEach(b => { bin += String.fromCharCode(b); });
        return { bytes, dataUrl: 'data:image/png;base64,' + btoa(bin) };
      } catch { return null; }
    })();
  }
  return logoCache;
}

// ── Shared layout (mm; PDF uses these, DOCX converts them) ───────────────────
const L = 10, R = 200, W = R - L;                       // outer border
const COLS = [20, 72, 26, 24, 14, 34];                  // sums to 190
const COL_X = COLS.reduce<number[]>((xs, w, i) => [...xs, xs[i] + w], [L]);   // left edge of each column, then R
const SPLIT_X = COL_X[3];                               // left/right split of the boxed sections
const BLANK_ROWS = 8, ROW_H = 6;
const HEAD = ['NO. OF\nPKG.', 'DESCRIPTION OF GOODS', 'QUANTITY', 'RATE', 'PER', 'AMOUNT'];
const GREY = 230;

// ── PDF ───────────────────────────────────────────────────────────────────────
export function generateSamplePIPDF(data: SamplePIData, download = true) {
  const doc = new jsPDF('p', 'mm', 'a4');
  const pw = 210;
  doc.setDrawColor(0, 0, 0); doc.setLineWidth(0.3); doc.setTextColor(0, 0, 0);
  const hline = (y: number, x1 = L, x2 = R) => doc.line(x1, y, x2, y);
  const font = (style: 'normal' | 'bold' | 'italic' | 'bolditalic', size: number, family = 'helvetica') => { doc.setFont(family, style); doc.setFontSize(size); };

  const BOTTOM = 287;                 // lowest y the outer border may reach on a page
  const rx = SPLIT_X + 3;
  let tableTop = 0;                   // top of the item table on the current page

  // a)–d) Everything above the item rows. Drawn again at the top of every
  // continuation page, so the column headings repeat (the DOCX repeats the
  // same rows as Word "header rows" — see downloadSamplePIDOCX).
  const drawTop = (): number => {
    let y = L;

    // a) Header
    // The logo is a wide banner that already contains the company name
    // (874 x 91 px), so it is drawn full-width instead of the text name.
    let logoDrawn = false;
    if (data.logo) {
      try {
        const bw = 170, bh = bw * LOGO_RATIO;
        doc.addImage(data.logo.dataUrl, 'PNG', pw / 2 - bw / 2, y + 2, bw, bh);
        y += bh + 2;
        logoDrawn = true;
      } catch { /* bad image: fall back to the text name */ }
    }
    if (!logoDrawn) {
      font('bold', 18, 'times');
      doc.text(SAMPLE_PI_COMPANY.name, pw / 2, y + 12, { align: 'center' });
      y += 13;
    }
    font('normal', 8);
    doc.text(SAMPLE_PI_COMPANY.address, pw / 2, y + 5.5, { align: 'center' });
    doc.text(SAMPLE_PI_COMPANY.contact, pw / 2, y + 10, { align: 'center' });
    y += 13; hline(y);

    // b) PROFORMA INVOICE bar
    font('bold', 12);
    doc.text('PROFORMA INVOICE', pw / 2, y + 5.2, { align: 'center' });
    y += 7.5; hline(y);

    // c) TO block | date + validity
    const top = y;
    let ly = y + 5;
    font('bold', 9); doc.text('TO,', L + 3, ly); ly += 5;
    font('bold', 10); (doc.splitTextToSize(data.customerName, SPLIT_X - L - 6) as string[]).forEach(l => { doc.text(l, L + 3, ly); ly += 4.6; });
    font('normal', 9);
    data.addressLines.forEach(a => (doc.splitTextToSize(a, SPLIT_X - L - 6) as string[]).forEach(l => { doc.text(l, L + 3, ly); ly += 4.3; }));
    if (data.phone) { doc.text(`Tel : ${data.phone}`, L + 3, ly); ly += 4.3; }
    const labelVal = (label: string, val: string, yy: number) => {
      font('normal', 9); doc.text(label, rx, yy);
      font('bold', 9); doc.text(val, rx + doc.getTextWidth('PROFORMA DATE : ') + 1, yy);
    };
    labelVal('PROFORMA DATE :', data.piDate, y + 6);
    labelVal('VALIDITY :', data.validity, y + 12);
    y = Math.max(ly - 1.5, y + 16) + 2;
    doc.line(SPLIT_X, top, SPLIT_X, y); hline(y);

    // d) Column headings
    tableTop = y;
    font('bold', 8);
    HEAD.forEach((h, i) => {
      const lines = h.split('\n');
      const cx = COL_X[i] + COLS[i] / 2;
      lines.forEach((l, j) => doc.text(l, cx, y + (lines.length === 1 ? 6 : 4.2 + j * 3.6), { align: 'center' }));
    });
    y += 9.5; hline(y);
    return y + 1;
  };
  // Column lines from the headings down to `to`, and the outer border.
  const tableLines = (to: number) => { for (let i = 1; i < COLS.length; i++) doc.line(COL_X[i], tableTop, COL_X[i], to); };
  const outerBorder = (to: number) => { doc.setLineWidth(0.4); doc.rect(L, L, W, to - L); doc.setLineWidth(0.3); };
  // The item table does not fit: close this page and continue on a new one.
  const newPage = (): number => {
    tableLines(BOTTOM); outerBorder(BOTTOM);
    doc.addPage();
    return drawTop();
  };

  let y = drawTop();

  const right = (i: number, t: string, yy: number) => doc.text(t, COL_X[i + 1] - 2, yy, { align: 'right' });
  const center = (i: number, t: string, yy: number) => doc.text(t, COL_X[i] + COLS[i] / 2, yy, { align: 'center' });
  data.rows.forEach(r => {
    font('normal', 9);
    const desc = doc.splitTextToSize(r.description, COLS[1] - 4) as string[];
    const rowH = Math.max(ROW_H, desc.length * 4.3 + 1.7);
    if (y + rowH > BOTTOM) y = newPage();
    const ty = y + 4.5;
    center(0, r.noOfPkg, ty);
    font('bold', 9); desc.forEach((l, j) => doc.text(l, COL_X[1] + 2, ty + j * 4.3)); font('normal', 9);
    center(2, r.qtyText, ty);
    right(3, r.rateText, ty);
    center(4, r.per, ty);
    right(5, r.amountText, ty);
    y += rowH;
  });

  // Height of everything from the subtotal line to the end (e–j), so it is
  // never split across pages.
  font('bold', 9);
  const words = doc.splitTextToSize(`RUPEES : ${data.amountInWords}`, W - 6) as string[];
  font('normal', 7.5);
  const decl = doc.splitTextToSize(SAMPLE_PI_DECLARATION, R - rx - 3) as string[];
  font('normal', 8);
  const termLines = SAMPLE_PI_TERMS.flatMap(t => doc.splitTextToSize(`* ${t}`, W - 40) as string[]);
  const bankLines = [
    'BANK DETAILS :',
    `${SAMPLE_PI_BANK.bank}, ${SAMPLE_PI_BANK.branch}`,
    `A/C NO : ${SAMPLE_PI_BANK.accNo}`,
    `IFSC CODE : ${SAMPLE_PI_BANK.ifsc}`,
  ];
  const bandH = 4 + bankLines.length * 4.3;
  const footerH =
    4.8 + 5.3 * (data.taxLines.length + 1) + 2.5 + 8      // e) subtotal … TOTAL
    + 3 + words.length * 4.3 + 1.5                         // f)
    + bandH                                                // g)
    + Math.max(12, 9.5 + decl.length * 3.4) + 1            // h)
    + 9.5 + termLines.length * 3.8 + 9;                    // i) + j)

  // Blank space under the items: ~8 rows, less when the page is nearly full.
  // When even a small gap and the totals do not fit, they move to a new page.
  if (BOTTOM - y - footerH < ROW_H) y = newPage();
  y += Math.min(BLANK_ROWS * ROW_H, BOTTOM - y - footerH);

  // e) Subtotal, tax, round-off, TOTAL
  hline(y, COL_X[5] + 2, R - 2);
  font('normal', 9);
  y += 4.8; right(5, data.subtotalText, y);
  data.taxLines.forEach(t => {
    y += 5.3; font('bold', 9); right(1, t.label, y); font('normal', 9); right(5, t.amountText, y);
  });
  y += 5.3; font('normal', 9); right(1, 'ROUND OFF', y); right(5, data.roundOffText, y);
  y += 2.5;
  const totalTop = y, totalH = 8;
  doc.setFillColor(GREY, GREY, GREY); doc.rect(L, totalTop, W, totalH, 'F');
  hline(totalTop); hline(totalTop + totalH);
  font('bold', 10);
  right(1, 'TOTAL', totalTop + 5.5); right(5, data.totalText, totalTop + 5.5);
  y = totalTop + totalH;
  tableLines(y);

  // f) Amount in words
  font('bold', 9);
  words.forEach((l, j) => doc.text(l, L + 3, y + 5.5 + j * 4.3));
  y += 3 + words.length * 4.3 + 1.5; hline(y);

  // g) Bank band
  doc.setFillColor(GREY, GREY, GREY); doc.rect(L, y, W, bandH, 'F');
  bankLines.forEach((l, j) => { font(j === 0 ? 'bold' : 'normal', 8.5); doc.text(l, L + 3, y + 4.8 + j * 4.3); });
  font('bold', 8.5); doc.text('AGAINST FORM :----', rx, y + 4.8);
  doc.line(SPLIT_X, y, SPLIT_X, y + bandH);
  hline(y); y += bandH; hline(y);

  // h) GSTIN / PAN | industrial use + declaration
  const gTop = y;
  font('bold', 8.5);
  doc.text(`GSTIN/UIN : ${SAMPLE_PI_COMPANY.gstin}`, L + 3, y + 5);
  doc.text(`PAN : ${SAMPLE_PI_COMPANY.pan}`, L + 3, y + 9.5);
  font('bolditalic', 9); doc.setTextColor(0, 0, 200);
  doc.text('FOR INDUSTRIAL USE ONLY', rx, y + 5);
  doc.setTextColor(0, 0, 0);
  font('normal', 7.5);
  decl.forEach((l, j) => doc.text(l, rx, y + 9.5 + j * 3.4));
  y = Math.max(y + 12, y + 9.5 + decl.length * 3.4) + 1;
  doc.line(SPLIT_X, gTop, SPLIT_X, y); hline(y);

  // i) Terms + E.& O. E.
  font('bold', 8.5);
  doc.text('TERM & CONDITIONS', L + 3, y + 5);
  doc.setLineWidth(0.25); hline(y + 5.6, L + 3, L + 3 + doc.getTextWidth('TERM & CONDITIONS')); doc.setLineWidth(0.3);
  doc.text('E.& O. E.', R - 3, y + 5, { align: 'right' });
  font('normal', 8);
  let ty = y + 9.5;
  termLines.forEach(l => { doc.text(l, L + 3, ty); ty += 3.8; });

  // j) Preparer initials
  font('normal', 8);
  ty += 6;
  if (data.preparedBy) doc.text(data.preparedBy, L + 3, ty);
  y = ty + 3;

  // One border around everything (per page)
  outerBorder(y);

  if (download) doc.save(`${data.piNo}.pdf`);
  return doc;
}

// ── DOCX ──────────────────────────────────────────────────────────────────────
const TW = 10466;                                         // A4 width minus 0.5" margins, twips
const mmTw = (mm: number) => Math.round(mm * TW / W);
const COL_TW = (() => { const w = COLS.map(mmTw); w[1] += TW - w.reduce((a, b) => a + b, 0); return w; })();
const spanTw = (from: number, n: number) => COL_TW.slice(from, from + n).reduce((a, b) => a + b, 0);

const LINE = { style: BorderStyle.SINGLE, size: 6, color: '000000' };
const NONE = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
type Edge = typeof LINE;
const edges = (t: boolean, b: boolean, l: boolean, r: boolean) => ({ top: t ? LINE : NONE, bottom: b ? LINE : NONE, left: l ? LINE : NONE, right: r ? LINE : NONE } as Record<'top' | 'bottom' | 'left' | 'right', Edge>);
const GREY_FILL = { type: ShadingType.CLEAR, color: 'auto', fill: 'E6E6E6' };

type Align = (typeof AlignmentType)[keyof typeof AlignmentType];
function run(text: string, o: { bold?: boolean; italics?: boolean; size?: number; color?: string; underline?: boolean; font?: string } = {}) {
  return new TextRun({
    text, bold: o.bold, italics: o.italics, size: o.size ?? 18, color: o.color ?? '000000',
    underline: o.underline ? { type: UnderlineType.SINGLE } : undefined, font: o.font ?? 'Arial',
  });
}
// While true, new paragraphs get "keep with next" — set by downloadSamplePIDOCX
// around the totals … terms rows so Word moves that block to the next page as
// one piece instead of splitting it (same as the PDF).
let keepWithNext = false;
function p(children: (TextRun | ImageRun)[], align: Align = AlignmentType.LEFT, o: { before?: number; after?: number } = {}) {
  return new Paragraph({ alignment: align, keepNext: keepWithNext || undefined, spacing: { before: o.before ?? 0, after: o.after ?? 0 }, children });
}
function cell(children: (Paragraph | Table)[], o: {
  span?: number; from?: number; borders: ReturnType<typeof edges>; shade?: boolean; vAlign?: TableVerticalAlign;
}) {
  const span = o.span ?? 1;
  return new TableCell({
    width: { size: spanTw(o.from ?? 0, span), type: WidthType.DXA },
    columnSpan: span > 1 ? span : undefined,
    borders: o.borders,
    shading: o.shade ? GREY_FILL : undefined,
    verticalAlign: o.vAlign,
    margins: { top: 50, bottom: 50, left: 110, right: 110 },
    children,
  });
}

export async function downloadSamplePIDOCX(data: SamplePIData) {
  keepWithNext = false;   // in case an earlier call threw half-way
  const rows: TableRow[] = [];
  // Rows never split across pages. `head` rows (a–d: header, bar, TO block,
  // column headings) are Word "header rows": they repeat at the top of every
  // page the table runs onto. Word can only repeat a table's FIRST rows, so
  // the column headings repeat together with the rows above them — the PDF
  // repeats the same top part.
  const full = (children: (Paragraph | Table)[], b: ReturnType<typeof edges>, shade = false, head = false) =>
    new TableRow({ tableHeader: head || undefined, cantSplit: true, children: [cell(children, { span: 6, borders: b, shade })] });
  const halves = (left: (Paragraph | Table)[], right: (Paragraph | Table)[], shade = false, head = false) =>
    new TableRow({ tableHeader: head || undefined, cantSplit: true, children: [
      cell(left,  { span: 3, from: 0, borders: edges(true, true, true, true), shade }),
      cell(right, { span: 3, from: 3, borders: edges(true, true, true, true), shade }),
    ] });

  // a) Header: the logo is a wide banner that already contains the company
  // name, so it replaces the text name (text name only when there is no logo).
  const logoPx = 620;
  const headTop = data.logo
    ? p([new ImageRun({ type: 'png', data: data.logo.bytes, transformation: { width: logoPx, height: Math.round(logoPx * LOGO_RATIO) } })], AlignmentType.CENTER, { after: 60 })
    : p([run(SAMPLE_PI_COMPANY.name, { bold: true, size: 36, font: 'Times New Roman' })], AlignmentType.CENTER, { after: 60 });
  const headText = [
    headTop,
    p([run(SAMPLE_PI_COMPANY.address, { size: 16 })], AlignmentType.CENTER),
    p([run(SAMPLE_PI_COMPANY.contact, { size: 16 })], AlignmentType.CENTER),
  ];
  rows.push(full(headText, edges(true, true, true, true), false, true));

  // b) Bar
  rows.push(full([p([run('PROFORMA INVOICE', { bold: true, size: 24 })], AlignmentType.CENTER, { before: 40, after: 40 })], edges(true, true, true, true), false, true));

  // c) TO | date + validity
  const toLeft = [
    p([run('TO,', { bold: true })]),
    p([run(data.customerName, { bold: true, size: 20 })]),
    ...data.addressLines.map(a => p([run(a)])),
    ...(data.phone ? [p([run(`Tel : ${data.phone}`)])] : []),
  ];
  const toRight = [
    p([run('PROFORMA DATE : '), run(data.piDate, { bold: true })], AlignmentType.LEFT, { before: 40 }),
    p([run('VALIDITY : '), run(data.validity, { bold: true })], AlignmentType.LEFT, { before: 120 }),
  ];
  rows.push(halves(toLeft, toRight, false, true));

  // d) Table head
  rows.push(new TableRow({ tableHeader: true, cantSplit: true, children: HEAD.map((h, i) => cell(
    h.split('\n').map(l => p([run(l, { bold: true, size: 16 })], AlignmentType.CENTER)),
    { from: i, borders: edges(true, true, true, true), vAlign: VerticalAlign.CENTER },
  )) }));

  // Body rows: vertical lines only
  const side = edges(false, false, true, true);
  const bodyRow = (vals: string[], o: { bold?: boolean[]; align?: Align[]; borders?: ReturnType<typeof edges>[]; shade?: boolean; height?: number } = {}) =>
    new TableRow({
      cantSplit: true,
      height: o.height ? { value: o.height, rule: HeightRule.ATLEAST } : undefined,
      children: vals.map((v, i) => cell(
        [p(v ? [run(v, { bold: o.bold?.[i] })] : [], o.align?.[i] ?? AlignmentType.LEFT)],
        { from: i, borders: o.borders?.[i] ?? side, shade: o.shade },
      )),
    });
  const A = AlignmentType;
  data.rows.forEach(r => rows.push(bodyRow(
    [r.noOfPkg, r.description, r.qtyText, r.rateText, r.per, r.amountText],
    { bold: [false, true], align: [A.CENTER, A.LEFT, A.CENTER, A.RIGHT, A.CENTER, A.RIGHT] },
  )));
  rows.push(bodyRow(['', '', '', '', '', ''], { height: mmTw(BLANK_ROWS * ROW_H) }));

  // e) Subtotal / tax / round-off / TOTAL (short line above the subtotal)
  // From here to the terms row, every row keeps with the next one.
  keepWithNext = true;
  const sumAlign = [A.LEFT, A.RIGHT, A.LEFT, A.LEFT, A.LEFT, A.RIGHT];
  rows.push(bodyRow(['', '', '', '', '', data.subtotalText], { align: sumAlign, borders: [side, side, side, side, side, edges(true, false, true, true)] }));
  data.taxLines.forEach(t => rows.push(bodyRow(['', t.label, '', '', '', t.amountText], { align: sumAlign, bold: [false, true] })));
  rows.push(bodyRow(['', 'ROUND OFF', '', '', '', data.roundOffText], { align: sumAlign }));
  rows.push(bodyRow(['', 'TOTAL', '', '', '', data.totalText], {
    align: sumAlign, bold: [false, true, false, false, false, true], shade: true,
    borders: COLS.map(() => edges(true, true, true, true)),
  }));

  // f) Words
  rows.push(full([p([run(`RUPEES : ${data.amountInWords}`, { bold: true })], A.LEFT, { before: 40, after: 40 })], edges(true, true, true, true)));

  // g) Bank band
  rows.push(halves(
    [
      p([run('BANK DETAILS :', { bold: true, size: 17 })]),
      p([run(`${SAMPLE_PI_BANK.bank}, ${SAMPLE_PI_BANK.branch}`, { size: 17 })]),
      p([run(`A/C NO : ${SAMPLE_PI_BANK.accNo}`, { size: 17 })]),
      p([run(`IFSC CODE : ${SAMPLE_PI_BANK.ifsc}`, { size: 17 })]),
    ],
    [p([run('AGAINST FORM :----', { bold: true, size: 17 })])],
    true,
  ));

  // h) GSTIN / PAN | industrial use + declaration
  rows.push(halves(
    [
      p([run(`GSTIN/UIN : ${SAMPLE_PI_COMPANY.gstin}`, { bold: true, size: 17 })], A.LEFT, { before: 40 }),
      p([run(`PAN : ${SAMPLE_PI_COMPANY.pan}`, { bold: true, size: 17 })], A.LEFT, { before: 60 }),
    ],
    [
      p([run('FOR INDUSTRIAL USE ONLY', { bold: true, italics: true, color: '0000C8' })], A.LEFT, { before: 40, after: 40 }),
      p([run(SAMPLE_PI_DECLARATION, { size: 15 })]),
    ],
  ));

  // i) Terms + E.& O. E.,  j) initials — the last row, so no keep-with-next.
  keepWithNext = false;
  rows.push(new TableRow({ cantSplit: true, children: [
    cell([
      p([run('TERM & CONDITIONS', { bold: true, size: 17, underline: true })], A.LEFT, { before: 40, after: 40 }),
      ...SAMPLE_PI_TERMS.map(t => p([run(`* ${t}`, { size: 16 })])),
      p([run(data.preparedBy, { size: 16 })], A.LEFT, { before: 240 }),
    ], { span: 4, from: 0, borders: edges(true, true, true, false) }),
    cell([p([run('E.& O. E.', { bold: true, size: 17 })], A.RIGHT, { before: 40 })], { span: 2, from: 4, borders: edges(true, true, false, true) }),
  ] }));

  const table = new Table({
    width: { size: TW, type: WidthType.DXA },
    columnWidths: COL_TW,
    layout: TableLayoutType.FIXED,
    borders: { top: LINE, bottom: LINE, left: LINE, right: LINE, insideHorizontal: NONE, insideVertical: NONE },
    rows,
  });

  const doc = new Document({
    sections: [{
      properties: { page: { size: { width: 11906, height: 16838 }, margin: {
        top: convertInchesToTwip(0.4), bottom: convertInchesToTwip(0.4), left: convertInchesToTwip(0.5), right: convertInchesToTwip(0.5),
      } } },
      children: [table],
    }],
  });
  const blob = await Packer.toBlob(doc);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = `${data.piNo}.docx`; a.click();
  URL.revokeObjectURL(url);
}

// ── One call for the buttons ──────────────────────────────────────────────────
/**
 * Loads the saved sample + products, matches the customer, builds the PI data
 * (with the logo) and saves pi_no the first time. Shared by the PI PDF / PI
 * DOCX buttons (runSamplePI) and the Email to Client window (SampleEmailModal),
 * so the emailed PDF is exactly the downloaded one. Throws an Error with a
 * user-facing message on failure. savePiNo: false (email test mode) skips the
 * first-time pi_no save; the PI No. printed is the same either way.
 */
export async function prepareSamplePI(sampleId: string, customers: Customer[], userName: string, opts: { savePiNo?: boolean } = {}) {
  const [{ data: row, error }, { data: prods, error: pErr }] = await Promise.all([
    supabase.from('samples').select('*').eq('id', sampleId).maybeSingle(),
    supabase.from('sample_products').select('*').eq('sample_id', sampleId).order('sort_order'),
  ]);
  if (error || pErr) throw new Error((error || pErr)!.message);
  if (!row) throw new Error(`Sample ${sampleId} not found.`);
  const products = (prods ?? []) as SamplePIProduct[];
  if (!hasSamplePIRate(products)) throw new Error('Add a rate to make a PI');

  const custName = String(row.cust ?? '').trim().toLowerCase();
  const customer = customers.find(c => c.id === row.customer_id)
    ?? customers.find(c => c.name.trim().toLowerCase() === custName);

  const data = buildSamplePIData(row, products, customer, userName);
  data.logo = await loadSamplePILogo();

  let saveWarning = '';
  // Saved the first time, and again when an old "SAMP-...-PI" number was replaced.
  if ((row.pi_no || '').trim() !== data.piNo && opts.savePiNo !== false) {
    const { error: upErr } = await supabase.from('samples').update({ pi_no: data.piNo }).eq('id', sampleId);
    if (upErr) saveWarning = `PI made, but the PI No. could not be saved: ${upErr.message}`;
  }
  return { data, row, customer, saveWarning };
}

/** PI PDF / PI DOCX buttons: prepare, then download. */
export async function runSamplePI(kind: 'pdf' | 'docx', sampleId: string, customers: Customer[], userName: string) {
  const { data, saveWarning } = await prepareSamplePI(sampleId, customers, userName);
  if (kind === 'pdf') generateSamplePIPDF(data, true);
  else await downloadSamplePIDOCX(data);
  return { piNo: data.piNo, saveWarning };
}
