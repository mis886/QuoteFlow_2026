import React, { useEffect, useMemo, useState } from 'react';
import { X, Send, Paperclip, Mail, Loader2, Search, Upload } from 'lucide-react';
import { Quote, Order, StockMovement, OutwardDO, DispatchEntry, Customer, AppSettings, AuthorizedSignatory, Attachment } from '../lib/types';
import { Button } from './ui';
import { generateOrderPDF } from '../lib/pdfGenerator';
import { buildOutwardJPEG, outwardJpegFileName, blobToBase64 } from '../lib/outwardJpeg';
import { sendViaGmailAsUser, preloadGoogleSignIn } from '../lib/gmail';
import { resolveCoaStorageUrl } from '../lib/supabase';
import { useAppStore } from '../store';
import { outwardTransporterName, fmtDate, isOutwardDeliveryType, doEmailSubject, WAREHOUSE_TRANSFER } from '../lib/utils';
import { buildQuoteEmailHtml } from '../lib/quoteEmailHtml';
import { isValidEmail } from '../lib/emailValidation';
import { CoaDocRow, coaDocumentsForProduct, searchCoaDocuments, uploadCoaDocument } from '../lib/coaDocuments';

const SHISHIR = 'shishir@himalayaterpene.com';
const BHIWANDI_EMAIL = 'bhiwandi@himalayaterpene.com';
// 2026-12-03 user rule: a DO from the Wada warehouse goes to the Wada factory
// instead of Bhiwandi (Dispatch Step 6 "Email to Client" and Stock Movements → Outward).
const WADA_FACTORY_EMAIL = 'wadafactory@himalayaterpene.com';
// Fixed customer-feedback form link appended to every Dispatch → Sent email
// (see DispatchProps below) — the same URL on every send, not per-entry.
const DISPATCH_FEEDBACK_FORM_URL = 'https://docs.google.com/forms/d/e/1FAIpQLScBnStF2lqFUT8KXSRQjefuzEgbU5Zxxt8TtrpU_UJprs0Zbw/viewform';
// Fixed sign-off for the dispatch (client + Bhiwandi) and DO emails — given as
// exact text, not derived from app_settings/defaultSignatory like
// Quote/Order's sigBlock. gmail.ts links the web line in the HTML version.
const DISPATCH_EMAIL_SIGNATURE = 'Best Regards,\nSAMATA YADAV\nHimalaya Terpenes Pvt Ltd\nMobile No.: 9987682255\nweb: www.himalayaterpene.com';
// 2026-09-19: per-warehouse contact block for Outward Self Pickup's "Email
// to Client" body, at the user's request — each Self Pickup email now tells
// the client who to contact and when, at whichever warehouse the stock is
// being lifted from. Keyed lowercase and looked up lowercase (see
// outwardPickupContact below) because the saved warehouse value isn't
// consistently cased across the codebase — NewStockOutward.tsx's own
// WAREHOUSES list and DO_NUMBER_PREFIX map use 'BALAJI', while
// StockMovementWarehouse (types.ts) and NewStockInward.tsx use 'Balaji';
// older Outward rows may hold either. A warehouse not listed here (e.g. a
// legacy/"Other" value) falls back to the original generic Outward body
// below rather than sending a body with no contact info.
const OUTWARD_PICKUP_CONTACTS: Record<string, string> = {
  hariom: 'Kiran / Sunny\n+91 82918 87543 / +91 78753 29222',
  balaji: 'Kiran / Sunny\n+91 82918 87543 / +91 78753 29222',
  swastik: 'Kiran / Sunny\n+91 82918 87543 / +91 78753 29222',
  reliable: 'Suraj\n+91 90825 15434',
  // 2026-11-03: Wada (no stock link) — contact given by the user.
  wada: 'Girish\n+91 86570 00602',
};

// ── helpers ──────────────────────────────────────────────────────────────────
interface CCCandidate { name: string; role?: string; email: string; isPrimary?: boolean; }

// One entry per email address, not per contact — a contact's main email
// (Contact.email) and each of its extraEmails (see commit 209c9aa) all
// become separate CC candidates pointing back to the same name/role. The
// main email is always pushed first and is the only one that can carry
// isPrimary: true, so getPrimaryContact below still resolves to exactly the
// contact's main email, never an extra.
function getSiteContacts(customer?: Customer): CCCandidate[] {
  if (!customer) return [];
  // Always the Main Office (each branch / plant is its own customer).
  const site = customer.sites[0];
  const out: CCCandidate[] = [];
  for (const c of site?.contacts ?? []) {
    if (c.email) out.push({ name: c.name, role: c.role, email: c.email, isPrimary: c.isPrimary });
    for (const extra of c.extraEmails ?? []) {
      if (extra) out.push({ name: c.name, role: c.role, email: extra, isPrimary: false });
    }
  }
  return out;
}

function getPrimaryContact(customer?: Customer): CCCandidate | undefined {
  const contacts = getSiteContacts(customer);
  return contacts.find(c => c.isPrimary) ?? contacts[0];
}

// Mirrors SampleEmailModal.tsx's urlToBase64 exactly — that one isn't
// exported, so duplicated here rather than importing it.
async function urlToBase64(url: string): Promise<{ base64: string; mimeType: string }> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch attachment (HTTP ${res.status})`);
  const blob = await res.blob();
  const mimeType = blob.type || 'application/octet-stream';
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  // Guard against a misrouted fetch silently succeeding with the wrong
  // content — e.g. a bare/misresolved storage path resolving against this
  // app's own origin and landing on the SPA's catch-all route, which
  // returns index.html with a 200 status instead of a 404. That response
  // looks like a normal successful fetch otherwise, so without this check
  // a corrupted HTML "attachment" would get emailed out silently. HTML
  // always starts with '<' (a real PDF/JPG/PNG attachment never does),
  // which covers every attachment type this modal sends without hardcoding
  // one specific expected MIME type.
  if (mimeType.includes('html') || bytes[0] === 0x3c /* '<' */) {
    throw new Error('Attachment fetch returned an HTML page instead of the real file (likely a misresolved storage URL) — refusing to send it.');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return { base64: btoa(binary), mimeType };
}

// ── types ─────────────────────────────────────────────────────────────────────
interface BaseProps {
  customer?: Customer;
  settings: AppSettings | null;
  defaultSignatory?: AuthorizedSignatory;
  onClose: () => void;
  // 2026-11-04: quote mode passes the quote's attachments with the COA / GC
  // documents just sent added, for the caller's save (NewQuote) to keep.
  onSent?: (sent?: { attachments?: Attachment[] }) => void;
}

// 2026-11-04: a COA / GC document as the quote window lists it.
type CoaItem = { id: string; docType: string; productName: string; lotNo: string; fileName: string; storagePath: string; createdAt: string };
const coaItem = (r: CoaDocRow): CoaItem => ({
  id: r.id, docType: (r.doc_type || 'COA').toUpperCase(), productName: r.product_name || '', lotNo: r.lot_no || '',
  fileName: r.file_name, storagePath: r.storage_path, createdAt: r.created_at,
});
const isCoaGc = (a: Attachment) => a.docType === 'COA' || a.docType === 'GC';
interface QuoteProps extends BaseProps { mode: 'quote'; doc: Quote; }
interface OrderProps extends BaseProps { mode: 'order'; doc: Order; relatedQuote?: Quote; }
interface OutwardProps extends BaseProps {
  mode: 'outward';
  doc: OutwardDO;   // 2026-11-03: the whole DO — every product line goes into the ONE PDF
  orderCustomer?: string;   // 2026-11-05: linked order's customer (dispatchOrderView) — subject fallback when Party Name is blank
}
// Attachments here are already-uploaded documents living on the dispatch
// entry (the 4 Documents Attachment fields + COA — see NewDispatchEntry.tsx)
// — this modal fetches and attaches each one as-is, rather than generating a
// PDF the way Quote/Order/Outward do.
export interface DispatchEmailAttachment { label: string; url: string; fileName: string; }
// 2026-10-30: Dispatch Step 9 — the dispatch email's Bhiwandi variant, sent
// from Email to Client while the entry needs it: To = bhiwandi@ only, no
// default CC. 2026-12-17: the caller attaches every uploaded document (was
// Invoice / Eway Bill only); the body lists them like the client email.
export interface BhiwandiEmailDetails {
  invoiceNumber: string;
  customer: string;             // from the frozen order, as printed
}
interface DispatchProps extends BaseProps { mode: 'dispatch'; doc: DispatchEntry; attachments: DispatchEmailAttachment[]; bhiwandi?: BhiwandiEmailDetails; }

/** Subject + body of the Bhiwandi email (still editable in the modal). */
function bhiwandiDraft(d: BhiwandiEmailDetails, docLabels: string[]): { subject: string; body: string } {
  const docs = docLabels.length ? docLabels.map(l => `◽ ${l}`).join('\n') : '◽ Invoice / Eway Bill';
  return {
    subject: `INV NO:  ${d.invoiceNumber} ${d.customer}`,   // two spaces after the colon, on purpose
    body: `Dear Bhiwandi Team,\n\nPlease find the attached documents for your reference:\n${docs}\n\nKindly arrange the material for dispatch accordingly.\n\n${DISPATCH_EMAIL_SIGNATURE}`,
  };
}
type Props = QuoteProps | OrderProps | OutwardProps | DispatchProps;

const OAUTH_CONFIGURED = !!import.meta.env.VITE_GOOGLE_CLIENT_ID;

// ── component ─────────────────────────────────────────────────────────────────
export function SendEmailModal(props: Props) {
  const { customer, onClose, onSent } = props;
  const { activeDoer, user, data } = useAppStore();
  const senderEmail = activeDoer?.email ?? user?.email ?? '';
  // 2026-11-18: load Google sign-in now, not on Send (see preloadGoogleSignIn).
  useEffect(() => { preloadGoogleSignIn(); }, []);
  const siteContacts = getSiteContacts(customer);
  const primaryContact = getPrimaryContact(customer);
  const primaryEmail = primaryContact?.email ?? '';

  const isQuote    = props.mode === 'quote';
  const isOutward  = props.mode === 'outward';
  const isDispatch = props.mode === 'dispatch';
  const bhiwandi = isDispatch ? (props as DispatchProps).bhiwandi : undefined;
  const bhiwandiText = bhiwandi
    ? bhiwandiDraft(bhiwandi, Array.from(new Set((props as DispatchProps).attachments.map(a => a.label))))
    : undefined;

  // Outward's default To/CC depends on Fulfilment Type — see the block below.
  // 'Both' or an unset Fulfilment Type falls through to no forced defaults
  // beyond whatever site contacts/extra CCs the user adds themselves, since
  // only 'Delivery' and 'Self Pickup' have defined behavior.
  // 2026-11-14: 'Direct Transporter' gets Delivery's To/CC/body exactly.
  const outwardFulfilmentType = isOutward ? ((props.doc as StockMovement).fulfilmentType || '') : '';
  const isOutwardDelivery = isOutward && isOutwardDeliveryType(outwardFulfilmentType);
  const isOutwardSelfPickup = isOutward && outwardFulfilmentType === 'Self Pickup';
  // 2026-09-19: which warehouse this Self Pickup is lifting from, and that
  // warehouse's contact block (see OUTWARD_PICKUP_CONTACTS above) — undefined
  // for a warehouse not in that list, in which case the body below falls
  // back to the original generic wording.
  const outwardWarehouse = isOutward ? ((props.doc as StockMovement).warehouse || '') : '';
  const outwardPickupContact = isOutwardSelfPickup ? OUTWARD_PICKUP_CONTACTS[outwardWarehouse.trim().toLowerCase()] : undefined;
  // 2026-12-03: Wada DOs → wadafactory@ (To for Delivery / Direct Transporter /
  // Warehouse Transfer, CC for Self Pickup); every other warehouse keeps bhiwandi@.
  const isOutwardWada = isOutward && outwardWarehouse.trim().toLowerCase() === 'wada';
  const godownEmail = isOutwardWada ? WADA_FACTORY_EMAIL : BHIWANDI_EMAIL;
  const godownTeam = isOutwardWada ? 'Wada Team' : 'Bhiwandi Team';

  // 2026-09-19: mum@ is the account that actually sends these emails (it's
  // the "From"), so it no longer needs to also be CC'd — dropped from both
  // Dispatch's CC and Outward's CC (both Delivery and Self Pickup).
  // Accounts@ stays everywhere it already was. Order's CC is untouched
  // (still gets both accounts@ and mum@).
  const defaultCCs = bhiwandi ? []   // 2026-10-30: no default CC (still addable below)
    : isOutward
    ? (isOutwardDelivery
        ? ['accounts@himalayaterpene.com']
        : isOutwardSelfPickup
        ? [godownEmail, 'accounts@himalayaterpene.com']
        : [])
    : [
        ...((user?.email ?? '').toLowerCase() === SHISHIR
          ? ['sales@himalayaterpene.com', 'anil@himalayaterpene.com']
          : [SHISHIR, 'anil@himalayaterpene.com']),
        ...(props.mode === 'order' ? ['accounts@himalayaterpene.com', 'mum@himalayaterpene.com'] : []),
        ...(props.mode === 'dispatch' ? ['accounts@himalayaterpene.com'] : []),
      ];

  // For Quote/Order, `.id` IS the human-readable reference (HTP-2026-685,
  // ORD-2026-035). For StockMovement, `.id` is a database UUID — completely
  // different thing, so the display id there must come from `.doNumber`
  // instead, or every emailed file/subject/Ref would show a UUID.
  const docId = isOutward
    ? ((props.doc as StockMovement).doNumber || '')
    : isDispatch
    // No fallback to the entry's own id here — a dispatch entry's internal
    // reference (e.g. DSP-2026-002) is not an invoice number and must never
    // be shown as one. Blank Invoice Number stays blank; see defaultSubject.
    ? ((props.doc as DispatchEntry).invoiceNumber || '')
    : props.doc.id;
  const pdfName = isQuote ? `${docId}.pdf` : isOutward ? `${docId}_DC.pdf` : isDispatch ? '' : `${docId}_PI.pdf`;


  // Dispatch's already-uploaded documents, passed in by NewDispatchEntry.tsx
  // — this is the whole attachment list for a dispatch email (no PDF, no
  // toggling; every uploaded document goes out).
  const dispatchAttachments = isDispatch ? (props as DispatchProps).attachments : [];
  // Body lists each attached document by its human-readable category label
  // (Invoice / Eway Bill, LR, Supplier Portal, Term Card Attachment, COA) —
  // matching the reference email's "Invoice Document" / "LR" style — not
  // the raw uploaded file name. The actual file names are shown separately
  // in the Attachments panel below, where each label is already paired with
  // its real file name.
  // 2026-09-19: Invoice/Eway Bill and LR can now carry several files under
  // one label (see NewDispatchEntry.tsx's multi-document support), and
  // dispatchAttachments has one entry per file — dedupe by label here so the
  // body still lists each category once, however many files it holds.
  const dispatchDocLabels = Array.from(new Set(dispatchAttachments.map(a => a.label)));
  const dispatchDocLines = dispatchDocLabels.length
    ? dispatchDocLabels.map(label => `◽ ${label}`).join('\n')
    : '◽ (no documents uploaded yet)';

  // 2026-11-13: DO subject = "Delivery Order <DO No>   <Party Name>" (THREE
  // spaces, no dash — never trim/collapse them). Party as on the DO PDF:
  // "Other" → the typed party, else the linked order's customer, else just
  // "Delivery Order <DO No>". Built live, never saved.
  const outwardParty = isOutward
    ? (() => {
        const m = props.doc as StockMovement;
        return ((m.partyName === 'Other' ? m.otherParty : m.partyName) || '').trim()
          || ((props as OutwardProps).orderCustomer || '').trim();
      })()
    : '';

  const defaultSubject = isQuote
    ? `Quotation ${docId} — HIMALAYA TERPENES PVT. LTD.`
    : isOutward
    // 2026-11-14: + " (<Fulfilment Type>)" after the party — see doEmailSubject.
    ? doEmailSubject(docId, outwardParty, outwardFulfilmentType)
    : isDispatch
    // 2026-11-13: "INV NO : <invoice no> <CUSTOMER NAME>" — leading
    // "-", ".", ":" or spaces on the saved invoice no. are stripped here
    // only (the saved value is untouched). Only once an Invoice Number has
    // actually been entered on the entry. docId never falls back to the
    // entry's own id (see above), so when Invoice Number is blank the
    // subject is left blank too, rather than guessing or leaking the
    // dispatch entry's internal reference as if it were an invoice number.
    // (Bhiwandi mode has its own "INV NO:  " subject — bhiwandiDraft.)
    ? (() => {
        const invNo = (docId || '').replace(/^[-.:\s]+/, '');
        return invNo ? `INV NO : ${invNo}${customer?.name ? ` ${customer.name.toUpperCase()}` : ''}` : '';
      })()
    : `Proforma Invoice ${docId} — HIMALAYA TERPENES PVT. LTD.`;

  // Signatory: prefer doc's saved authorizedPerson → app_settings → passed defaultSignatory
  const docAuthPerson = (props.doc as any).authorizedPerson;
  const settingsSig = props.settings?.signatory_name
    ? { name: props.settings.signatory_name, designation: props.settings.signatory_title || '' }
    : undefined;
  const sigName = docAuthPerson?.name || settingsSig?.name || props.defaultSignatory?.name || 'Sales Team';
  const sigDesig = (docAuthPerson?.designation || settingsSig?.designation || props.defaultSignatory?.designation)
    ? `\n${docAuthPerson?.designation || settingsSig?.designation || props.defaultSignatory?.designation}`
    : '';

  const poSubmitLink = '';

  const sigBlock = `${sigName}${sigDesig}\nHIMALAYA TERPENES PVT. LTD.\nTel.: 91-22-35397800/01\nE-mail: mum@himalayaterpene.com\nWeb: www.himalayaterpene.com`;
  // Contact-based "Dear <first name> ji," greeting for Quote/Order/Outward —
  // Dispatch is the one exception, greeting by company name instead.
  const greeting = isDispatch
    ? (customer?.name ? `Dear ${customer.name},` : 'Dear Sir/Madam,')
    : (() => {
        const name = (primaryContact?.name || '').trim();
        if (!name) return 'Dear Sir/Madam,';
        const stripped = name.replace(/^(mr\.?|mrs\.?|ms\.?|dr\.?)\s+/i, '').trim();
        const firstName = stripped.split(/\s+/)[0] || '';
        return firstName ? `Dear ${firstName} ji,` : 'Dear Sir/Madam,';
      })();

  const defaultBody = isQuote
    ? `${greeting}\n\nThank you for your enquiry. Please find attached our quotation ${docId} for your requirements.\n\nWe hope this offer is in line with your expectations and look forward to receiving your valued order.\n\nFor any clarifications, please feel free to contact us.\n\nWarm regards,\n\n${sigBlock}`
    : isOutward && outwardFulfilmentType === WAREHOUSE_TRANSFER
    // 2026-11-21: Warehouse Transfer — same To/CC as Delivery (Bhiwandi team)
    // but neutral wording: no Self Pickup contacts, no "to your location".
    ? `Dear ${godownTeam},\n\nPlease find the attached DO copy for a warehouse transfer${outwardParty ? ` (${outwardParty})` : ''}.${outwardTransporterName(props.doc as StockMovement) ? ` Kindly arrange the material through ${outwardTransporterName(props.doc as StockMovement)}.` : ''}\n\nThank you.\n\n${DISPATCH_EMAIL_SIGNATURE}`
    : isOutwardDelivery
    // 2026-10-26: Delivery DOs go to the Bhiwandi team, naming the
    // transporter saved on the DO (NewStockOutward.tsx won't open this
    // modal for a Delivery DO without one).
    ? `Dear ${godownTeam},\n\nPlease find the attached DO copy. Kindly arrange the material to dispatch through ${outwardTransporterName(props.doc as StockMovement)}.\n\nThank you.\n\n${DISPATCH_EMAIL_SIGNATURE}`
    : isOutward
    ? (outwardPickupContact
        // 2026-09-19: Self Pickup at a known warehouse — company-name
        // greeting (matching how Dispatch greets) + the warehouse's own
        // contact block, at the user's request.
        ? `Dear ${customer?.name || 'Sir/Madam'},\n\nPlease find the attached DO copy for lifting the material.\nKindly share the vehicle number before lifting the material.\n\nContact Persons:\n${outwardPickupContact}\nGodown Timings: 9:30 AM to 5:30 PM\n\nThank you for your cooperation.\n\n${DISPATCH_EMAIL_SIGNATURE}`
        : `${greeting}\n\nPlease find attached the Delivery Order ${docId} for the stock dispatched to your location.\n\nKindly acknowledge receipt on arrival.\n\nFor any clarifications, please feel free to contact us.\n\nThank you.\n\n${DISPATCH_EMAIL_SIGNATURE}`)
    : isDispatch
    ? `${greeting}\n\nWe have dispatched your goods. We have attached the following \ndocuments for your reference:\n${dispatchDocLines}\n\nWe request you to kindly get in touch with us for any clarifications.\n\nPS: The Tax Invoice is Digitally Signed. Kindly take a printout for your \nrecords. No hard copy will be couriered to you.\n\nImp: Please update any changes to your email ID, Address (Bill To & Ship \nTo), Telephone no., GST No. etc., for updating our records.\n\nWe request you to please fill out this Customer feedback form:\n${DISPATCH_FEEDBACK_FORM_URL}\n\n${DISPATCH_EMAIL_SIGNATURE}`
    : `${greeting}\n\nPlease find attached our Proforma Invoice ${docId} for the requirements discussed.\n\nKindly arrange for the Purchase Order at your earliest convenience.\n\nFor any clarifications, please feel free to contact us.\n\nWarm regards,\n\n${sigBlock}`;

  const [to, setTo]           = useState(isOutwardDelivery ? godownEmail : primaryEmail);
  const [subject, setSubject] = useState(bhiwandiText?.subject ?? defaultSubject);
  const [body, setBody]       = useState(bhiwandiText?.body ?? defaultBody);
  const [toError, setToError] = useState('');

  // ── Quote mode (2026-11-04): the quotation goes IN the email body (HTML,
  // quoteEmailHtml.ts) — no PDF — plus the COA / GC documents ticked below.
  const [extraMessage, setExtraMessage] = useState('');
  const sigPhone = docAuthPerson?.name ? docAuthPerson.phone
    : props.settings?.signatory_name ? props.settings.signatory_phone
    : props.defaultSignatory?.phone;
  const quoteEmail = useMemo(() => isQuote
    ? buildQuoteEmailHtml(props.doc as Quote, customer, { name: sigName, designation: sigDesig.trim(), phone: sigPhone || '' }, extraMessage)
    : null,
  [isQuote, props.doc, customer, sigName, sigDesig, sigPhone, extraMessage]);

  // COA / GC (coa_document). The ones already sent with this quote (its
  // attachments) start ticked; nothing else does.
  const quoteAttachments: Attachment[] = isQuote ? ((props.doc as Quote).attachments ?? []) : [];
  const [coaKnown, setCoaKnown] = useState<Record<string, CoaItem>>(() => Object.fromEntries(
    quoteAttachments.filter(isCoaGc).map(a => [a.id, {
      id: a.id, docType: a.docType || 'COA', productName: '', lotNo: '', fileName: a.fileName, storagePath: a.storagePath, createdAt: a.uploadedAt,
    }])));
  const [coaSelected, setCoaSelected] = useState<Set<string>>(() => new Set(quoteAttachments.filter(isCoaGc).map(a => a.id)));
  const rememberCoa = (rows: CoaDocRow[]) => setCoaKnown(prev => ({ ...prev, ...Object.fromEntries(rows.map(r => [r.id, coaItem(r)])) }));
  const toggleCoa = (id: string) => setCoaSelected(prev => {
    const next = new Set(prev);
    next.has(id) ? next.delete(id) : next.add(id);
    return next;
  });
  // Each quote product (name as the PDF prints it) → its coa_document rows.
  const quoteProducts = isQuote
    ? Array.from(new Set((props.doc as Quote).items.map(i => ((i as any).product_name || i.desc || '').trim()).filter(Boolean)))
    : [];
  const quoteProductsKey = quoteProducts.join('\n');
  const [productMatches, setProductMatches] = useState<Record<string, string[]> | null>(null);
  const [coaLoadError, setCoaLoadError] = useState('');
  const [showAllFor, setShowAllFor] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!isQuote) return;
    let live = true;
    Promise.all(quoteProducts.map(p => coaDocumentsForProduct(p).then(rows => [p, rows] as const))).then(res => {
      if (!live) return;
      rememberCoa(res.flatMap(([, rows]) => rows));
      setProductMatches(Object.fromEntries(res.map(([p, rows]) => [p, rows.map(r => r.id)])));
    }, err => { if (live) { setCoaLoadError(err?.message || 'Could not load COA / GC documents.'); setProductMatches({}); } });
    return () => { live = false; };
  }, [isQuote, quoteProductsKey]);
  // Search any COA / GC by product, lot no. or file name.
  const [coaSearch, setCoaSearch] = useState('');
  const [coaSearchIds, setCoaSearchIds] = useState<string[] | null>(null);
  const [coaSearching, setCoaSearching] = useState(false);
  useEffect(() => {
    if (!isQuote) return;
    const term = coaSearch.trim();
    if (!term) { setCoaSearchIds(null); setCoaSearching(false); return; }
    const controller = new AbortController();
    setCoaSearching(true);
    const t = setTimeout(() => {
      searchCoaDocuments(term, { signal: controller.signal, fileName: true }).then(({ data: rows, error }) => {
        if (controller.signal.aborted) return;
        setCoaSearching(false);
        if (error) { setCoaSearchIds([]); return; }
        rememberCoa((rows ?? []) as CoaDocRow[]);
        setCoaSearchIds(((rows ?? []) as CoaDocRow[]).map(r => r.id));
      });
    }, 350);
    return () => { clearTimeout(t); controller.abort(); };
  }, [isQuote, coaSearch]);
  // Upload a COA / GC PDF → coa_document (same as NewDispatchEntry), then ticked.
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadType, setUploadType] = useState<'COA' | 'GC'>('COA');
  const [uploadProduct, setUploadProduct] = useState(quoteProducts[0] || '');
  const [uploadLot, setUploadLot] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [uploadedIds, setUploadedIds] = useState<string[]>([]);
  const handleCoaUpload = async () => {
    setUploadError('');
    if (!uploadFile) { setUploadError('Choose a PDF file.'); return; }
    if (!uploadProduct.trim()) { setUploadError('Enter the product.'); return; }
    setUploading(true);
    try {
      const row = await uploadCoaDocument({
        file: uploadFile, productName: uploadProduct.trim(), lotNo: uploadLot, docType: uploadType,
        uploadedBy: user?.email ?? senderEmail ?? null, notes: `Quote ${docId}`,
      });
      rememberCoa([row]);
      setUploadedIds(prev => [row.id, ...prev]);
      setCoaSelected(prev => new Set(prev).add(row.id));
      setUploadFile(null); setUploadLot(''); setUploadOpen(false);
    } catch (err: any) {
      setUploadError(err?.message || 'Upload failed.');
    } finally {
      setUploading(false);
    }
  };
  const tickedCoa = [...coaSelected].map(id => coaKnown[id]).filter((d): d is CoaItem => !!d);

  // Pre-select other site contacts + default CCs + customer contact email (all removable).
  const docContactEmail = (props.doc as any).email ?? '';
  const initialExtraCCs = [
    ...defaultCCs,
    ...(docContactEmail && !defaultCCs.includes(docContactEmail) && docContactEmail !== primaryEmail ? [docContactEmail] : []),
  ];
  // 2026-11-16: same pre-select rules as before, but an invalid address from
  // the customer record (e.g. two emails stuck together) is never pre-ticked —
  // its chip still shows, marked "invalid", so it can be seen and fixed.
  const [selectedCC, setSelectedCC] = useState<Set<string>>(() => new Set([
    ...(isOutward ? [] : siteContacts.filter(c => c.email && c.email !== primaryEmail).map(c => c.email)),
    ...initialExtraCCs,
  ].filter(isValidEmail)));
  const [customCC, setCustomCC] = useState('');
  // Dispatch only: set when Send finds an invalid address left in the CC box.
  const [ccError, setCcError] = useState('');
  const [extraCCs, setExtraCCs] = useState<string[]>(initialExtraCCs);

  const [status, setStatus]   = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState('');

  const toggleCC = (email: string) => setSelectedCC(prev => {
    const next = new Set(prev);
    next.has(email) ? next.delete(email) : next.add(email);
    return next;
  });

  const addCustomCC = () => {
    const email = customCC.trim();
    if (!email || !isValidEmail(email)) return;
    if (!extraCCs.includes(email) && !siteContacts.some(c => c.email === email)) {
      setExtraCCs(prev => [...prev, email]);
      setSelectedCC(prev => new Set([...prev, email]));
    }
    setCustomCC('');
  };

  // Dispatch mode only: multiple To recipients as removable chips + an
  // "Add another To email…" input, mirroring the CC section. Quote / Order /
  // Outward keep the single `to` field above, unchanged.
  const [toList, setToList] = useState<string[]>(() => (bhiwandi ? [BHIWANDI_EMAIL] : isDispatch && primaryEmail ? [primaryEmail] : []));
  const [customTo, setCustomTo] = useState('');
  const toListLower = new Set(toList.map(e => e.toLowerCase()));
  // An email in To is never also offered/sent as CC.
  const isInTo = (email: string) => isDispatch ? toListLower.has(email.toLowerCase()) : email === to;

  const addCustomTo = () => {
    const email = customTo.trim();
    if (!email) return;
    if (!isValidEmail(email)) { setToError('Enter a valid email address.'); return; }
    setToError('');
    if (!toListLower.has(email.toLowerCase())) {
      setToList(prev => [...prev, email]);
      setSelectedCC(prev => new Set([...prev].filter(c => c.toLowerCase() !== email.toLowerCase())));
    }
    setCustomTo('');
  };
  const removeTo = (email: string) => setToList(prev => prev.filter(e => e !== email));

  const ccString = [...selectedCC].filter(Boolean).filter(e => !isDispatch || !isInTo(e)).join(', ');
  const toDisplay = isDispatch ? toList.join(', ') : to;

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    let sendCc = ccString;
    let toRecipients: string;
    if (isDispatch) {
      // Anything still typed in the "Add another To email…" / "Add custom CC
      // email…" boxes is auto-added on Send (if valid) instead of silently
      // dropped. The final lists are built locally since state updates
      // won't land before this send goes out.
      const pendingTo = customTo.trim();
      const pendingCc = customCC.trim();
      if (pendingTo && !isValidEmail(pendingTo)) { setToError('Enter a valid email address.'); return; }
      if (pendingCc && !isValidEmail(pendingCc)) { setCcError('Enter a valid email address.'); return; }
      const finalTo = [...toList];
      if (pendingTo && !finalTo.some(t => t.toLowerCase() === pendingTo.toLowerCase())) finalTo.push(pendingTo);
      if (finalTo.length === 0) { setToError('Recipient email is required.'); return; }
      const finalToLower = new Set(finalTo.map(t => t.toLowerCase()));
      const finalCc = [...selectedCC];
      if (pendingCc && !finalCc.some(c => c.toLowerCase() === pendingCc.toLowerCase())) finalCc.push(pendingCc);
      sendCc = finalCc.filter(Boolean).filter(c => !finalToLower.has(c.toLowerCase())).join(', ');
      // Reflect the auto-adds in the UI too.
      if (pendingTo) { setToList(finalTo); setCustomTo(''); }
      if (pendingCc) { addCustomCC(); }
      toRecipients = finalTo.join(', ');
    } else {
      if (!to.trim()) { setToError('Recipient email is required.'); return; }
      if (!isValidEmail(to)) { setToError(`Can't send — "${to.trim()}" is not a valid email address. Use exactly one address here.`); return; }
      toRecipients = to.trim();
    }
    // 2026-11-16: check EVERY To and CC address before Gmail sees it (Gmail
    // rejects the whole email with "Invalid Cc header" otherwise), and name
    // the bad one.
    const badTo = toRecipients.split(',').map(s => s.trim()).filter(s => s && !isValidEmail(s));
    if (badTo.length) {
      setToError(`Can't send — invalid To address: ${badTo.map(s => `"${s}"`).join(', ')}. Remove it, or fix it in the customer record.`);
      return;
    }
    const badCc = sendCc.split(',').map(s => s.trim()).filter(s => s && !isValidEmail(s));
    if (badCc.length) {
      setCcError(`Can't send — invalid CC address: ${badCc.map(s => `"${s}"`).join(', ')}. Untick it, or fix it in the customer record.`);
      return;
    }
    setToError('');
    setCcError('');
    setStatus('sending');
    setErrorMsg('');

    try {
      const attachments: { base64: string; fileName: string; mimeType: string }[] = [];

      if (isQuote) {
        // 2026-11-04: no quotation PDF — the quotation is the HTML body. Only
        // the ticked COA / GC files are attached, each under its own file
        // name (none ticked → no attachment).
        for (const d of tickedCoa) {
          const { base64, mimeType } = await urlToBase64(resolveCoaStorageUrl(d.storagePath));
          attachments.push({ base64, fileName: d.fileName, mimeType });
        }
        await sendViaGmailAsUser({ to: toRecipients, cc: sendCc, subject, body: quoteEmail!.text, html: quoteEmail!.html, attachments }, senderEmail);
        // Record which COA / GC went with the quote (pre-ticked next time).
        const have = new Set(quoteAttachments.map(a => a.id));
        const sentAttachments: Attachment[] = [
          ...quoteAttachments,
          ...tickedCoa.filter(d => !have.has(d.id)).map(d => ({
            id: d.id, docType: d.docType, fileName: d.fileName,
            storagePath: resolveCoaStorageUrl(d.storagePath), uploadedAt: d.createdAt,
          } as Attachment)),
        ];
        setStatus('sent');
        setTimeout(() => { onSent?.({ attachments: sentAttachments }); onClose(); }, 1500);
        return;
      }

      if (isDispatch) {
        // No PDF is generated for a dispatch email — every attachment is an
        // already-uploaded document living on this entry (Documents
        // Attachment fields + COA), fetched and base64-encoded as-is.
        for (const a of dispatchAttachments) {
          const { base64, mimeType } = await urlToBase64(a.url);
          attachments.push({ base64, fileName: a.fileName, mimeType });
        }
      } else {
        if (isOutward) {
          // 2026-11-14 (user decision): the DO email attaches ONLY the JPEG —
          // no PDF. It's the same image the form's JPEG button downloads
          // (buildOutwardJPEG renders the DO PDF and saves it as an image).
          // Outward has no unitId on the form — always the default unit.
          const unit = data.units.find(u => u.is_default);
          const jpeg = await buildOutwardJPEG(props.doc as OutwardDO, customer, props.settings, props.defaultSignatory, unit);
          attachments.push({ base64: await blobToBase64(jpeg.blob), fileName: jpeg.fileName, mimeType: 'image/jpeg' });
        } else {
          const op = props as OrderProps;
          const orderDoc = props.doc as Order;
          const orderUnit = orderDoc.unitId
            ? data.units.find(u => u.id === orderDoc.unitId)
            : data.units.find(u => u.is_default);
          const doc = await generateOrderPDF(orderDoc, op.relatedQuote, customer, props.settings, props.defaultSignatory, orderUnit, false);
          const dataUri: string = doc.output('datauristring');
          const pdfBase64 = dataUri.split(',')[1];
          attachments.push({ base64: pdfBase64, fileName: pdfName, mimeType: 'application/pdf' });
        }
      }

      await sendViaGmailAsUser({ to: toRecipients, cc: sendCc, subject, body, attachments, poLink: poSubmitLink || undefined }, senderEmail);

      setStatus('sent');
      setTimeout(() => { onSent?.(); onClose(); }, 1500);
    } catch (err: any) {
      setStatus('error');
      setErrorMsg(err?.message || 'Failed to send. Please try again.');
    }
  };

  const chipCls = (sel: boolean) =>
    `inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10.5px] font-medium border transition-colors select-none cursor-pointer ${
      sel ? 'bg-[#e8f0fe] border-[#4285f4] text-[#1a56db]' : 'bg-g50 border-g200 text-g500 hover:border-g400'
    }`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-blk/40 backdrop-blur-[2px] p-4 animate-in fade-in duration-200">
      <div className={`bg-white rounded-[4px] shadow-2xl w-full ${isQuote ? 'max-w-[760px]' : 'max-w-[580px]'} overflow-hidden animate-in zoom-in-95 duration-200 flex flex-col max-h-[90vh]`}>

        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-g200 bg-g50 flex-shrink-0">
          <div className="flex items-center gap-2">
            <Mail size={15} className="text-red-mrt" />
            <div>
              <h2 className="font-serif text-[16px] text-blk tracking-tight leading-tight">
                {/* 2026-12-15: Dispatch Step 9 → "Email to Bhiwandi Warehouse" (matches the entry page button). */}
                Email <em className="italic text-red-mrt">{isQuote ? 'Quotation' : isOutward ? 'Delivery Order' : bhiwandi ? 'to Bhiwandi Warehouse' : isDispatch ? 'Dispatch Documents' : 'Proforma Invoice'}</em>
              </h2>
              <p className="text-[10.5px] text-g400 mt-[1px]">
                {isDispatch ? 'Attaches uploaded documents · Sends via Gmail'
                  : isQuote ? 'Quotation in email body · Sends via Gmail · Marks quote Sent'
                  : `Generates ${isOutward ? 'JPEG' : 'PDF'} · Sends via Gmail · ${isOutward ? 'Confirms dispatch' : 'Confirms delivery'}`}
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="text-g400 hover:text-blk transition-colors p-1 rounded">
            <X size={18} />
          </button>
        </div>

        {status === 'sent' ? (
          <div className="p-10 flex flex-col items-center gap-3 text-center">
            <div className="w-12 h-12 rounded-full bg-green-100 flex items-center justify-center">
              <svg viewBox="0 0 24 24" width="22" height="22" stroke="#22c55e" strokeWidth="2.5" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
            </div>
            <div className="font-semibold text-[15px] text-blk">Email sent successfully</div>
            <div className="text-[12px] text-g400">
              {isQuote
                ? `Quotation${tickedCoa.length ? ` + ${tickedCoa.length} COA / GC document${tickedCoa.length === 1 ? '' : 's'}` : ''} delivered to ${toDisplay}`
                : <>{isDispatch ? 'Documents' : 'PDF'} attached and delivered to {toDisplay}</>}
            </div>
          </div>
        ) : (
          <form onSubmit={handleSend} className="flex flex-col flex-1 min-h-0">

            {/* Scrollable body */}
            <div className="overflow-y-auto flex-1 p-5 flex flex-col gap-4 email-modal-body">

            {/* To */}
            <div>
              <label className="block text-[10px] font-bold text-g500 tracking-[0.5px] uppercase mb-1">
                To <span className="text-red-mrt">*</span>
              </label>
              {isDispatch ? (
                <>
                  {/* Dispatch: several To recipients — chips + Add, same as CC below */}
                  {toList.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mb-2">
                      {toList.map(email => (
                        <button key={email} type="button" onClick={() => removeTo(email)} className={chipCls(true)} title="Remove from To">
                          <svg viewBox="0 0 24 24" width="10" height="10" stroke="currentColor" strokeWidth="2.5" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                          {email}
                          <X size={10} className="opacity-70" />
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="flex gap-2 items-center">
                    <input
                      type="text" value={customTo}
                      onChange={e => { setCustomTo(e.target.value); setToError(''); }}
                      onKeyDown={e => { if (e.key === 'Enter') { addCustomTo(); e.preventDefault(); } }}
                      placeholder="Add another To email…"
                      className={`flex-1 h-8 px-3 bg-g50 border rounded-[3px] font-mono text-[11.5px] text-blk focus:ring-4 outline-none ${toError ? 'border-red-mrt focus:ring-red-lt' : 'border-g300 focus:border-red-mrt focus:ring-red-lt'}`}
                    />
                    <Button type="button" size="sm" variant="secondary" onClick={addCustomTo}>+ Add</Button>
                  </div>
                  {toError && <p className="mt-1 text-[10.5px] text-red-mrt font-medium">{toError}</p>}
                  <p className="mt-1.5 text-[10px] text-g400 font-mono truncate">To: {toDisplay}</p>
                </>
              ) : (
                <>
                  <div className="relative">
                    <Mail size={12} className="absolute left-3 top-1/2 -translate-y-1/2 text-g400 pointer-events-none" />
                    <input
                      type="text" value={to}
                      onChange={e => { setTo(e.target.value); setToError(''); }}
                      placeholder="customer@company.com"
                      className={`w-full h-9 pl-8 pr-3 bg-g50 border rounded-[3px] font-mono text-[12px] text-blk focus:ring-4 outline-none ${toError ? 'border-red-mrt focus:ring-red-lt' : 'border-g300 focus:border-red-mrt focus:ring-red-lt'}`}
                    />
                  </div>
                  {toError && <p className="mt-1 text-[10.5px] text-red-mrt font-medium">{toError}</p>}
                </>
              )}
            </div>

            {/* CC */}
            <div>
              <label className="block text-[10px] font-bold text-g500 tracking-[0.5px] uppercase mb-1.5">CC</label>

              <div className="flex flex-wrap gap-1.5 mb-2">

                {/* Site contacts (excluding To and any email already shown as an extra CC chip) */}
                {siteContacts.filter(c => !isInTo(c.email) && !extraCCs.includes(c.email)).map(c => (
                  <button key={c.email} type="button" onClick={() => toggleCC(c.email)} className={chipCls(selectedCC.has(c.email))}>
                    {selectedCC.has(c.email) && <svg viewBox="0 0 24 24" width="10" height="10" stroke="currentColor" strokeWidth="2.5" fill="none"><polyline points="20 6 9 17 4 12" /></svg>}
                    <span className="font-medium">{c.name || c.email}</span>
                    {/* One contact can now produce several chips (main email +
                        each extraEmail) sharing the same name — show the
                        actual address on every chip so they stay
                        distinguishable, not just when name is missing. */}
                    {c.name && <span className="opacity-60 text-[9px]">{c.email}</span>}
                    {c.role && !c.name && <span className="opacity-60">· {c.role}</span>}
                    {!isValidEmail(c.email) && <span className="text-red-mrt text-[9px] font-bold">invalid</span>}
                  </button>
                ))}

                {/* Extra manually-added CCs */}
                {extraCCs.filter(email => !isDispatch || !isInTo(email)).map(email => (
                  <button key={email} type="button" onClick={() => toggleCC(email)} className={chipCls(selectedCC.has(email))}>
                    {selectedCC.has(email) && <svg viewBox="0 0 24 24" width="10" height="10" stroke="currentColor" strokeWidth="2.5" fill="none"><polyline points="20 6 9 17 4 12" /></svg>}
                    {email}
                    {!isValidEmail(email) && <span className="text-red-mrt text-[9px] font-bold">invalid</span>}
                  </button>
                ))}
              </div>

              {/* Custom CC input */}
              <div className="flex gap-2 items-center">
                <input
                  type="text" value={customCC}
                  onChange={e => { setCustomCC(e.target.value); setCcError(''); }}
                  onKeyDown={e => { if (e.key === 'Enter') { addCustomCC(); e.preventDefault(); } }}
                  placeholder="Add custom CC email…"
                  className="flex-1 h-8 px-3 bg-g50 border border-g300 rounded-[3px] font-mono text-[11.5px] text-blk focus:border-red-mrt focus:ring-4 focus:ring-red-lt outline-none"
                />
                <Button type="button" size="sm" variant="secondary" onClick={addCustomCC}>+ Add</Button>
              </div>
              {ccError && <p className="mt-1 text-[10.5px] text-red-mrt font-medium">{ccError}</p>}

              {/* Summary line */}
              <p className="mt-1.5 text-[10px] text-g400 font-mono truncate">CC: {ccString}</p>
            </div>

            {/* Subject */}
            <div>
              <label className="block text-[10px] font-bold text-g500 tracking-[0.5px] uppercase mb-1">Subject</label>
              <input type="text" title="Email subject" placeholder="Subject" value={subject} onChange={e => setSubject(e.target.value)}
                className="w-full h-9 px-3 bg-g50 border border-g300 rounded-[3px] font-sans text-[13px] font-medium text-blk focus:border-red-mrt focus:ring-4 focus:ring-red-lt outline-none" />
            </div>

            {/* Body */}
            {isQuote ? (
              <>
                {/* 2026-11-04: the quotation is the email body — read-only
                    preview of exactly what is sent (sandboxed: no scripts). */}
                <div>
                  <label className="block text-[10px] font-bold text-g500 tracking-[0.5px] uppercase mb-1">Additional message <span className="normal-case font-normal text-g400">(optional — shown after the intro)</span></label>
                  <textarea title="Additional message" placeholder="Optional message" value={extraMessage} onChange={e => setExtraMessage(e.target.value)}
                    className="w-full min-h-[60px] p-3 bg-g50 border border-g300 rounded-[3px] font-sans text-[12.5px] leading-relaxed text-blk focus:border-red-mrt focus:ring-4 focus:ring-red-lt outline-none resize-y" />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-g500 tracking-[0.5px] uppercase mb-1">Email preview</label>
                  <iframe title="Quotation email preview" sandbox="" srcDoc={quoteEmail?.html}
                    className="w-full h-[420px] bg-white border border-g300 rounded-[3px]" />
                </div>
              </>
            ) : (
              <div>
                <label className="block text-[10px] font-bold text-g500 tracking-[0.5px] uppercase mb-1">Message Body</label>
                <textarea title="Message body" placeholder="Message body" value={body} onChange={e => setBody(e.target.value)}
                  className="w-full min-h-[110px] p-3 bg-g50 border border-g300 rounded-[3px] font-sans text-[12.5px] leading-relaxed text-blk focus:border-red-mrt focus:ring-4 focus:ring-red-lt outline-none resize-none" />
              </div>
            )}

            {/* 2026-11-04: Attach COA / GC (quote only) — each quote product's
                coa_document rows (same name, case / spaces ignored), a search
                over every COA / GC, and an upload. Nothing ticked by default
                except the ones already sent with this quote. */}
            {isQuote && (() => {
              const shown = new Set<string>();
              const docRow = (d: CoaItem) => (
                <label key={d.id} className="flex items-center gap-2 bg-white border border-g200 rounded-[3px] p-[6px_10px] cursor-pointer hover:border-g400 transition-colors">
                  <input type="checkbox" checked={coaSelected.has(d.id)} onChange={() => toggleCoa(d.id)} className="w-3.5 h-3.5 accent-red-mrt shrink-0" />
                  <span className={`text-[9px] font-mono font-bold uppercase px-1.5 py-0.5 rounded shrink-0 ${d.docType === 'GC' ? 'bg-purple-50 text-purple-700' : 'bg-blue-50 text-blue-700'}`}>{d.docType}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[11.5px] font-medium text-blk truncate">{d.fileName}</span>
                    <span className="block text-[10px] text-g500 truncate">
                      {[d.productName || '—', d.lotNo ? `Lot ${d.lotNo}` : '', d.createdAt ? fmtDate(d.createdAt.slice(0, 10)) : ''].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                </label>
              );
              const list = (ids: string[], limit?: number) => ids.map(id => coaKnown[id]).filter((d): d is CoaItem => !!d)
                .slice(0, limit).map(d => { shown.add(d.id); return docRow(d); });
              const sentBefore = quoteAttachments.filter(isCoaGc).map(a => a.id);
              return (
                <div>
                  <label className="block text-[10px] font-bold text-g500 tracking-[0.5px] uppercase mb-1.5">Attach COA / GC</label>
                  <div className="flex flex-col gap-2.5 bg-g50 border border-g200 rounded-[3px] p-3">
                    {productMatches === null && <div className="text-[11px] text-g400 flex items-center gap-1.5"><Loader2 size={12} className="animate-spin" />Finding COA / GC for this quote's products…</div>}
                    {coaLoadError && <div className="text-[11px] text-red-mrt font-medium">{coaLoadError}</div>}
                    {productMatches && quoteProducts.map(p => {
                      const ids = productMatches[p] ?? [];
                      const all = showAllFor.has(p);
                      return (
                        <div key={p}>
                          <div className="text-[11px] font-semibold text-g700 mb-1">{p} <span className="font-normal text-g400">· {ids.length ? `${ids.length} found` : 'none found — use the search below'}</span></div>
                          <div className="flex flex-col gap-1">{list(ids, all ? undefined : 5)}</div>
                          {ids.length > 5 && (
                            <button type="button" className="mt-1 text-[10.5px] text-blue-700 hover:underline"
                              onClick={() => setShowAllFor(prev => { const n = new Set(prev); all ? n.delete(p) : n.add(p); return n; })}>
                              {all ? 'Show fewer' : `Show all ${ids.length}`}
                            </button>
                          )}
                        </div>
                      );
                    })}
                    {(() => {
                      const ids = [...uploadedIds, ...sentBefore].filter((id, i, a) => a.indexOf(id) === i && !shown.has(id));
                      return ids.length > 0 && (
                        <div>
                          <div className="text-[11px] font-semibold text-g700 mb-1">Uploaded now / sent before with this quote</div>
                          <div className="flex flex-col gap-1">{list(ids)}</div>
                        </div>
                      );
                    })()}
                    <div>
                      <div className="relative">
                        <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-g400 pointer-events-none" />
                        <input type="text" value={coaSearch} onChange={e => setCoaSearch(e.target.value)}
                          placeholder="Search any COA / GC by product, lot no. or file name…"
                          className="w-full h-8 pl-7 pr-3 bg-white border border-g300 rounded-[3px] text-[11.5px] text-blk focus:border-red-mrt focus:ring-4 focus:ring-red-lt outline-none" />
                      </div>
                      {coaSearching && <div className="mt-1 text-[10.5px] text-g400">Searching…</div>}
                      {!coaSearching && coaSearchIds && (
                        <div className="mt-1.5 flex flex-col gap-1 max-h-[180px] overflow-y-auto">
                          {coaSearchIds.length ? list(coaSearchIds) : <div className="text-[10.5px] text-g400">Nothing found.</div>}
                        </div>
                      )}
                    </div>
                    {uploadOpen ? (
                      <div className="flex flex-col gap-2 bg-white border border-g200 rounded-[3px] p-2.5">
                        <div className="flex gap-2">
                          <select title="Document type" value={uploadType} onChange={e => setUploadType(e.target.value as 'COA' | 'GC')}
                            className="h-8 px-2 bg-white border border-g300 rounded-[3px] text-[11.5px]">
                            <option value="COA">COA</option>
                            <option value="GC">GC</option>
                          </select>
                          <input type="text" list="quote-coa-products" value={uploadProduct} onChange={e => setUploadProduct(e.target.value)} placeholder="Product"
                            className="flex-1 h-8 px-2 bg-white border border-g300 rounded-[3px] text-[11.5px]" />
                          <datalist id="quote-coa-products">{quoteProducts.map(p => <option key={p} value={p} />)}</datalist>
                          <input type="text" value={uploadLot} onChange={e => setUploadLot(e.target.value)} placeholder="Lot no. (optional)"
                            className="w-[120px] h-8 px-2 bg-white border border-g300 rounded-[3px] text-[11.5px]" />
                        </div>
                        <input type="file" accept="application/pdf,.pdf" title="COA / GC PDF" onChange={e => setUploadFile(e.target.files?.[0] ?? null)} className="text-[11px]" />
                        {uploadError && <div className="text-[10.5px] text-red-mrt font-medium">{uploadError}</div>}
                        <div className="flex gap-2 justify-end">
                          <Button type="button" size="sm" variant="secondary" onClick={() => { setUploadOpen(false); setUploadError(''); }} disabled={uploading}>Cancel</Button>
                          <Button type="button" size="sm" variant="dark" onClick={handleCoaUpload} disabled={uploading}>
                            {uploading ? <><Loader2 size={11} className="animate-spin" />Uploading…</> : 'Upload & attach'}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div>
                        <Button type="button" size="sm" variant="secondary" onClick={() => setUploadOpen(true)}><Upload size={11} />Upload COA / GC</Button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}

            {/* Attachment */}
            {isQuote && (
              <div className="bg-blue-50 border border-blue-100 rounded-[3px] p-[9px_13px] flex items-start gap-2.5">
                <Paperclip size={13} className="text-blue-500 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <div className="text-[11.5px] font-semibold text-blue-900">
                    {tickedCoa.length ? `${tickedCoa.length} document${tickedCoa.length === 1 ? '' : 's'} will be attached` : 'No attachment — the quotation is in the email body'}
                  </div>
                  {tickedCoa.map(d => <div key={d.id} className="text-[10.5px] text-blue-700 truncate">{d.docType} · {d.fileName}</div>)}
                </div>
              </div>
            )}
            {!isDispatch && !isQuote && (
              <div className="bg-blue-50 border border-blue-100 rounded-[3px] p-[9px_13px] flex items-center gap-2.5">
                <Paperclip size={13} className="text-blue-500 shrink-0" />
                <div>
                  {!isOutward && <div className="text-[11.5px] font-semibold text-blue-900">{pdfName}</div>}
                  {isOutward && <div className="text-[11.5px] font-semibold text-blue-900">{outwardJpegFileName(props.doc as OutwardDO)}</div>}
                  <div className="text-[10px] text-blue-500">{isOutward ? 'JPEG generated and attached automatically' : 'PDF generated and attached automatically'}</div>
                </div>
              </div>
            )}

            {/* Dispatch documents — every already-uploaded document on this
                entry (Documents Attachment fields + COA). Nothing to toggle:
                these are exactly what's saved on the entry and all of them
                go out automatically. */}
            {isDispatch && (
              <div>
                <label className="block text-[10px] font-bold text-g500 tracking-[0.5px] uppercase mb-1.5">Attachments</label>
                {dispatchAttachments.length > 0 ? (
                  <div className="flex flex-col gap-1.5">
                    {dispatchAttachments.map(a => (
                      <div key={`${a.label}|${a.url}`} className="flex items-center gap-2.5 bg-blue-50 border border-blue-100 rounded-[3px] p-[8px_12px]">
                        <Paperclip size={13} className="text-blue-500 shrink-0" />
                        <span className="text-[9px] font-mono font-bold uppercase px-1.5 py-0.5 rounded shrink-0 bg-blue-100 text-blue-700">{a.label}</span>
                        <span className="text-[11.5px] font-medium text-blk truncate">{a.fileName}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="bg-amber-50 border border-amber-200 rounded-[3px] p-[9px_13px] text-[11.5px] text-amber-800 font-medium">
                    {bhiwandi
                      ? 'No Invoice / Eway Bill file is saved on this entry yet. Upload and Save it above, then reopen Email to Bhiwandi Warehouse.'
                      : 'No documents are attached to this entry yet. Upload and Save the Documents Attachment fields above, then reopen Email to Client.'}
                  </div>
                )}
              </div>
            )}

            {/* OAuth not configured notice */}
            {!OAUTH_CONFIGURED && (
              <div className="bg-amber-50 border border-amber-200 rounded-[3px] p-[9px_13px] text-[11.5px] text-amber-800 font-medium">
                Email sending requires Google OAuth configuration. Contact your administrator to set up <code className="font-mono text-[10.5px] bg-amber-100 px-1 rounded">VITE_GOOGLE_CLIENT_ID</code> in Cloudflare Pages environment variables.
              </div>
            )}

            {/* Error */}
            {status === 'error' && (
              <div className="bg-red-50 border border-red-200 rounded-[3px] p-[9px_13px] text-[11.5px] text-red-mrt font-medium">
                {errorMsg}
              </div>
            )}

            </div>{/* end scrollable body */}

            {/* Sticky footer */}
            <div className="flex items-center justify-end gap-3 px-5 py-3.5 border-t border-g200 flex-shrink-0">
              <Button type="button" variant="secondary" onClick={onClose} disabled={status === 'sending'}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={status === 'sending' || !OAUTH_CONFIGURED}>
                {status === 'sending'
                  ? <><Loader2 size={13} className="animate-spin mr-1.5" />Sending…</>
                  : <><Send size={13} className="stroke-[2.5px] mr-1.5" />Send Email</>}
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
