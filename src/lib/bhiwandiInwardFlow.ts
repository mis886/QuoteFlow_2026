// Bhiwandi → "Inward" tab (2026-12-22): goods coming INTO the Bhiwandi godown.
// An entry is made on screen ("+ New Inward" → IN-0001 …), then 4 steps (Step 1 = the form itself).
//
// 2026-12-26 (user): the old Step 2 "Vehicle arrived at warehouse?" is GONE — the vehicle number is now a
// required field of the form (Step 1). Stored step_no are NOT renumbered: rows keep 1 / 3–8, old step_no 2
// rows stay in the table and are ignored. What the screen shows = the position in INWARD_STEPS (inwardShowNo):
//   shown 1 = stored 1 form · 2 = 3 lots · 3 = 4 sample and documents to office · 4 = 5 sample to factory.
// 2026-12-26 (user, later the same day): the three document steps (stored 6–8, Documentation copies) are GONE too;
// stored 4 became "Sample and documents sent to office". The inward is Done when stored 5 (sample to factory) is
// done. Old stored 6–8 rows stay in the table and are ignored (like stored 2). Outward LR Documentation is untouched.
// 2026-12-26 (user): "Product received from" (bhiwandi_inward.received_from, migration 20261226140000) = Party or
// Wada Factory, a required form field. Wada Factory → no Party Name in the form (party_name saved as 'Wada Factory')
// and stored 5 "Sample sent to factory" is SKIPPED: Done after stored 4. Worked out each time from received_from
// (isStepSkipped) — no step rows are written for it, so changing the form back to Party brings the step back.
// Every "Step N" / "S0N" a person sees goes through inwardShowNo; the comments below use STORED numbers.
// Order = the position in INWARD_STEPS, never a step_no comparison.
// Tables bhiwandi_inward + bhiwandi_inward_steps (supabase/migrations/20261222120000_bhiwandi_inward.sql).
// Standalone: never touches stock_movements, godown_steps or bhiwandi_doc_steps.
//
// Same patterns as Documentation (bhiwandiDocFlow.ts): one config list (INWARD_STEPS), rows written
// only when a step is done or held, Undo sets the row back to pending, hold time pauses the TAT,
// past holds kept in hold_history, done_by / hold_by = actorLabel() ("bhiwandi@… (Kiran More)").
//
// Step 1 "Inward form filled" (2026-12-23, user): done by itself when the entry is created — no row in
// bhiwandi_inward_steps, its time and person are the entry's created_at / created_by.
// 2026-12-25 (user): Step 1 can be undone (since 2026-12-26: only while the lot step, stored 3, is not done) = the form is REOPENED for editing.
// Nothing is deleted (Inward No, lines and files stay). Stored as a bhiwandi_inward_steps row with step_no 1 —
// no migration (the table already allows step_no ≥ 1): pending = reopened ("S01 Form not filled", Steps 2+ wait);
// done = re-submitted, done_at / done_by = that submit, and the lot step's TAT counts from it. No row = done at created_at.
// Undo: undoLastInwardStep · re-submit: resubmitInwardForm (the New Inward page, filled with the saved values).
// (Until 2026-12-26 stored Step 2 "Vehicle arrived at warehouse?" Yes / No sat here.)
// Step 3 "Enter warehouse lot number" (2026-12-23, user): lot numbers + an optional remark →
// bhiwandi_inward_steps.lot_numbers / remark (migration 20261223113000; the DB checks that every product
// line has one, by seq). 2026-12-25 (user): a table of product + lot rows ("+ Add lot"), so one product can
// have several lots — every product needs ≥ 1, no lot twice for the same product (lotEntriesError); entries
// carry line_id + seq (InwardLot). Only recorded here: Stock Summary / Stock Movements are not touched.
// 2026-12-25 (user): BOTH samples are required, one step each —
// Step 4 "Sample sent to office" and Step 5 "Sample sent to factory". Each asks the sent date + "sent through"
// (Courier / Porter / In hand / Other — the same form, rules and columns as Documentation (Outward) Step 1 date +
// Step 2 medium, bhiwandiDocFlow.ts), then Yes → done / No → ON HOLD at that step. sent_to is saved by the step
// itself (4 = office, 5 = factory; sampleToOfStep); only the In hand names differ (handPersonsFor).
// (Before 2026-12-25: Step 4 asked Office/Factory, Step 5 was "Sent through".)
// Steps 4–5 columns + DB checks: migrations 20261223120000_bhiwandi_inward_sample_steps.sql (Step 4 needs a sent
// date, Step 5 a medium) and 20261223140000 (sent_to office/factory) — the app checks the rest.
// The entry can be edited until the lot step (stored 3, shown Step 2) is done. The DB checks the same (step_no = 3),
// migration 20261226120000_bhiwandi_inward_vehicle_in_form.sql (before: step_no = 2, 20261223103000).

import { supabase } from './supabase';
import { fetchAllRows } from './fetchAll';
import { logActivity } from './activityLog';
import { fmtIST } from './utils';
import { ADMIN_EMAILS } from '../store';
import { splitActor } from './loginPerson';
import { DUE_SOON_MS, LR_BUCKET, type HoldEntry, type TimeState } from './bhiwandiFlow';
import { compressImage, isImageFile } from './compressImage';
import {
  DOC_HAND_PERSONS, docStepError, sentThroughText, stepData,
  type DocStepInput, type DocStepRow,
} from './bhiwandiDocFlow';

// ── Who ─────────────────────────────────────────────────────────────────────
/**
 * 2026-12-22 (user): who can add / edit an inward and act on every step (hold, resume, undo too).
 * The DB checks the SAME list (public.is_bhiwandi_inward_actor(), migration 20261222120000) —
 * change both together. bhiwandi@ = Kiran / Sunny via the PIN screen.
 */
export const INWARD_ACTORS = [
  'bhiwandi@himalayaterpene.com', 'mum@himalayaterpene.com', 'accounts@himalayaterpene.com',
  'mis@himalayaterpene.com', 'shishir@himalayaterpene.com',
];
const loginOnly = (who: string) => splitActor(who).email.trim().toLowerCase();

// ── The steps — ONE place to change names, who can act, TATs and fields ─────
export type InwardStepNo = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
export type InwardField = 'vehicle_number' | 'lot_numbers' | 'remark' | 'sent_to' | 'sent_date' | 'medium';
export interface InwardStepDef {
  no: InwardStepNo;
  title: string;
  /** Tile name. */
  short: string;
  /** Logins (lower-case emails) that can do this step and undo it. */
  actors: string[];
  /** Turnaround from the previous step's done time (Step 1 has none: it is done when the entry is made). */
  tatHours: number;
  /** form = the entry form itself (done on create); lots = lot number per product + remark;
   *  sample = sent date + sent through, then Yes / No (→ on hold); where it went comes from the step (sampleToOfStep). */
  kind: 'form' | 'lots' | 'sample';
  /** What "No" means, for the on-hold texts (steps with a No). */
  noText?: string;
  fields: InwardField[];
}
/** Step 1 = the inward form itself (done on create; undo reopens it, re-submit does it again). */
export const FORM_STEP: InwardStepNo = 1;
/** The "Enter warehouse lot number" step (stored 3, shown Step 2): the edit lock and Undo Step 1 hang on it. */
export const LOT_STEP: InwardStepNo = 3;
/** The two sample steps (sent date + sent through, Yes / No → hold): office first, then factory. */
export const OFFICE_SAMPLE_STEP: InwardStepNo = 4;
export const FACTORY_SAMPLE_STEP: InwardStepNo = 5;
export const INWARD_STEPS: InwardStepDef[] = [
  { no: 1, title: 'Inward form filled', short: 'Form filled', actors: INWARD_ACTORS, tatHours: 0, kind: 'form', fields: [] },
  // (stored 2 "Vehicle arrived at warehouse?" removed 2026-12-26 — the vehicle no. is in the form.)
  // TAT 8h from Step 1 (form submitted / re-submitted) — user decision 2026-12-26.
  { no: 3, title: 'Enter warehouse lot number', short: 'Lot number', actors: INWARD_ACTORS, tatHours: 8, kind: 'lots', fields: ['lot_numbers', 'remark'] },
  // TAT 24h (1 day) each, from the step before being done — user decision 2026-12-26 (Inward's own values).
  // 2026-12-26 (user): renamed from "Sample sent to office" — the documents go with the sample.
  { no: 4, title: 'Sample and documents sent to office', short: 'Sample & docs to office', actors: INWARD_ACTORS, tatHours: 24, kind: 'sample', noText: 'sample and documents not sent to office', fields: ['sent_to', 'sent_date', 'medium'] },
  { no: 5, title: 'Sample sent to factory', short: 'Sample to factory', actors: INWARD_ACTORS, tatHours: 24, kind: 'sample', noText: 'sample not sent to factory', fields: ['sent_to', 'sent_date', 'medium'] },
  // (stored 6–8, the Documentation copies, removed 2026-12-26 — the inward is Done after stored 5.)
];
/** Where a sample step sends the sample (bhiwandi_inward_steps.sent_to, DB check office / factory). */
export type SampleTo = 'office' | 'factory';
/** Step 4 → office, Step 5 → factory, any other step → null. */
export const sampleToOfStep = (stepNo: number): SampleTo | null =>
  stepNo === OFFICE_SAMPLE_STEP ? 'office' : stepNo === FACTORY_SAMPLE_STEP ? 'factory' : null;
/** In hand names when the sample goes to the factory. Add names here; while empty, the name is typed. */
const FACTORY_HAND_PERSONS: string[] = [];
export const handPersonsFor = (to: SampleTo) => to === 'factory' ? FACTORY_HAND_PERSONS : DOC_HAND_PERSONS;
/** A sample step's form: sent date (Documentation Step 1 rules) + sent through (Step 2 rules). '' = fine. */
export const sampleStepError = (to: SampleTo, i: DocStepInput): string =>
  docStepError(1, i) || docStepError(2, i, null, handPersonsFor(to));
/** What a sample step sends, in running text: office = "sample and documents" (2026-12-26), factory = "sample". */
const sampleWhat = (to: SampleTo) => (to === 'office' ? 'sample and documents' : 'sample');
/** "Sample and documents not sent to office" / "Sample not sent to factory" (the No dialog title). */
export const sampleNotSentText = (stepNo: number) => {
  const to = sampleToOfStep(stepNo) ?? 'office';
  const t = `${sampleWhat(to)} not sent to ${to}`;
  return t[0].toUpperCase() + t.slice(1);
};
/** "on 25 Dec 26 through Courier DTDC · Docket 123" for a done sample step. */
export const sampleDoneText = (r: Pick<InwardStepRow, 'sent_date'> & SentThrough) =>
  `on ${fmtInwardDate(r.sent_date)} through ${sentThroughText(r) || '—'}`;
export const inwardStepDef = (n: number) => INWARD_STEPS.find(s => s.no === n)!;
/** 2026-12-26: the step number people see (S01…, "Step N") = the position in INWARD_STEPS — stored 3 → 2 … 8 → 7. */
export const inwardShowNo = (stored: number) => { const i = INWARD_STEPS.findIndex(s => s.no === stored); return i < 0 ? stored : i + 1; };
/** Stored step_nos after `stored` in INWARD_STEPS order (for "every later step" updates). */
const laterStepNos = (stored: number) => INWARD_STEPS.slice(INWARD_STEPS.findIndex(s => s.no === stored) + 1).map(s => s.no);

export const canAddInward = (email: string | null | undefined) => !!email && INWARD_ACTORS.includes(loginOnly(email));
export const canActInwardStep = (email: string | null | undefined, stepNo: number) =>
  !!email && !!inwardStepDef(stepNo)?.actors.includes(loginOnly(email));
/** Hold (through a sample step's "No") / Resume: the Inward actors (every step has the same list). */
export const canHoldInward = (email: string | null | undefined, _stepNo?: number | null) => canActInwardStep(email, LOT_STEP);
/** Why a login can't act on a step (every step: the Inward list). */
export const inwardLockedTip = (_stepNo?: number) => INWARD_LOCKED_TIP;
/** Delete (soft) — admins: ADMIN_EMAILS, the same list as public.is_ticket_admin(), which the DB checks. */
export const canDeleteInward = (email: string | null | undefined) => !!email && ADMIN_EMAILS.includes(loginOnly(email));
export const INWARD_LOCKED_TIP = 'Only bhiwandi@, mum@, accounts@, mis@ and shishir@ can update Inward.';

/** Vehicle number as saved: no spaces, capitals ("mh 04 ab 1234" → "MH04AB1234"). */
export const normVehicle = (v?: string | null) => (v || '').replace(/\s+/g, '').toUpperCase();
const VEHICLE_RE = /^[A-Z0-9]{4,12}$/;
export const todayIST = () => fmtIST(new Date(), 'yyyy-MM-dd');
export const fmtInwardDate = (ymd?: string | null) => (ymd ? fmtIST(new Date(`${ymd}T12:00:00+05:30`), 'dd MMM yy') : '—');
/** "bhiwandi@himalayaterpene.com (Kiran More)" → "bhiwandi@ (Kiran More)" for History Log lines. */
export const shortActor = (by: string) => {
  const { email, person } = splitActor(by);
  return `${email.split('@')[0]}@${person ? ` (${person})` : ''}`;
};

// ── The form's lists ────────────────────────────────────────────────────────
/**
 * 2026-12-22 (user): Bhiwandi warehouses an inward goes to. Add names here AND in the DB check
 * bhiwandi_inward_warehouse_check (migration 20261222140000) — change both together.
 */
export const INWARD_WAREHOUSES = ['Balaji', 'Swastik', 'Hariom', 'Reliable'] as const;
export type InwardWarehouse = typeof INWARD_WAREHOUSES[number];

/** Files of an inward — public 'dispatch-documents' bucket, folder bhiwandi-inward/<inward id>/. */
export const INWARD_BUCKET = LR_BUCKET;
export type InwardFileField = 'eway_bill_file' | 'invoice_file' | 'sticker_photo' | 'barrel_photo' | 'coa_file';
export const INWARD_FILES: { key: InwardFileField; label: string; required: boolean; photo: boolean; prefix: string }[] = [
  { key: 'eway_bill_file', label: 'Eway Bill', required: true, photo: false, prefix: 'eway-bill' },
  { key: 'invoice_file', label: 'Invoice', required: true, photo: false, prefix: 'invoice' },
  { key: 'sticker_photo', label: 'Material Sticker Photo', required: true, photo: true, prefix: 'sticker' },
  { key: 'barrel_photo', label: 'Barrel / Bag Photo', required: true, photo: true, prefix: 'barrel' },
  { key: 'coa_file', label: 'COA', required: false, photo: false, prefix: 'coa' },
];
/** Storage limit per file (bucket file_size_limit). */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
const OK_TYPES = ['application/pdf', 'image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
export const inwardFileUrl = (path: string) => supabase.storage.from(INWARD_BUCKET).getPublicUrl(path).data.publicUrl;
export const isPdfPath = (path?: string | null) => !!path && /\.pdf$/i.test(path);

/** Packing as a number ("180", "180 kg" → 180), else null — same rule as the Order form (parseFloat). */
export function packingNumber(packing?: string | null): number | null {
  const n = parseFloat(packing || '');
  return Number.isFinite(n) && n > 0 ? n : null;
}
/** The unit word after the number in Packing ("180 kg" → "kg", "25ltr" → "ltr"), else ''. */
export const packingUnit = (packing?: string | null) => /^\s*\d[\d.,]*\s*([A-Za-z][\w ]*)$/.exec(packing || '')?.[1].trim() || '';
/** MOU options — the SAME pair as the DO form (MOU_OPTIONS in NewStockOutward.tsx). */
export const INWARD_MOU_OPTIONS = ['KG', 'LTR'];
/** MOU from Packing's unit word ("180 kg" → KG, "25 ltr" / "200 L" → LTR), else '' (nothing to prefill). */
export function mouFromPacking(packing?: string | null): string {
  const u = packingUnit(packing).toLowerCase().replace(/[^a-z]/g, '');
  if (/^(kg|kgs|kilo|kilos|kilogram|kilograms)$/.test(u)) return 'KG';
  if (/^(l|lt|ltr|ltrs|litre|litres|liter|liters)$/.test(u)) return 'LTR';
  return '';
}
/** Quantity × Packing when Packing is a number (rounded to 3 decimals), else null (typed by hand). */
export function autoTotal(quantity: string | number, packing?: string | null): number | null {
  const q = Number(quantity), p = packingNumber(packing);
  return p !== null && Number.isFinite(q) && q > 0 ? Math.round(q * p * 1000) / 1000 : null;
}

// ── Product received from ──────────────────────────────────────────────────
/** bhiwandi_inward.received_from — DB check ('party', 'wada_factory'). */
export type ReceivedFrom = 'party' | 'wada_factory';
export const RECEIVED_FROM_OPTIONS: { key: ReceivedFrom; label: string }[] = [
  { key: 'party', label: 'Party' }, { key: 'wada_factory', label: 'Wada Factory' },
];
export const receivedFromLabel = (r?: string | null) => RECEIVED_FROM_OPTIONS.find(o => o.key === (r || 'party'))?.label ?? 'Party';
/** party_name saved for a Wada Factory inward (the form has no Party Name then). */
export const WADA_PARTY_NAME = 'Wada Factory';
export const isWadaInward = (e: { received_from?: string | null }) => e.received_from === 'wada_factory';
/** A step that does not apply to this inward: Wada Factory → no sample to the factory. */
export const isStepSkipped = (e: { received_from?: string | null }, stepNo: number) => stepNo === FACTORY_SAMPLE_STEP && isWadaInward(e);
export const SKIP_NOTE = 'Wada Factory – not needed';
/** This inward's last step (Wada Factory: the office sample, as the factory sample is skipped). */
const lastStepOf = (e: { received_from?: string | null }) => [...INWARD_STEPS].reverse().find(s => !isStepSkipped(e, s.no))!.no;

// ── Rows ────────────────────────────────────────────────────────────────────
export interface InwardEntry {
  id: string;
  inward_no: string;
  warehouse: InwardWarehouse;
  /** 2026-12-26: Party / Wada Factory (migration 20261226140000; older rows = 'party'). */
  received_from: ReceivedFrom;
  party_name: string;              // 'Wada Factory' when received_from = 'wada_factory'
  invoice_no: string;
  invoice_date: string;           // YYYY-MM-DD
  /** The products (bhiwandi_inward_lines, by seq) — always ≥ 1 (DB-checked). */
  lines: InwardLine[];
  eway_bill_file: string;
  invoice_file: string;
  sticker_photo: string;
  barrel_photo: string;
  coa_file: string | null;
  vehicle_number: string | null;  // 2026-12-26: required in the form (older entries may have none → "—")
  remark: string | null;
  created_at: string;
  created_by: string | null;
  updated_at: string | null;
  updated_by: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
  deleted_reason: string | null;
}
/**
 * Step 3: one lot of one product. 2026-12-25 (user): a product can have several lots (one entry each);
 * line_id = bhiwandi_inward_lines.id. seq (the line's seq) is still saved too: the DB check
 * (bhiwandi_inward_steps_guard) matches every product line by seq, and rows saved before then have only seq.
 */
export interface InwardLot { line_id?: string; seq: number; material_name: string; lot_no: string }
/** Steps 4–5 "sent through" columns — the same names as bhiwandi_doc_steps. */
type SentThrough = Pick<DocStepRow, 'medium' | 'courier_name' | 'docket_no' | 'vehicle_number' | 'porter_name' | 'other_details' | 'hand_person'>;
export interface InwardStepRow {
  id?: string;
  inward_id: string;
  step_no: number;
  status: 'pending' | 'done';
  done_at: string | null;
  done_by: string | null;
  vehicle_number: string | null;  // Steps 4–5 Porter: the porter's vehicle (old stored-2 rows: ignored)
  lot_numbers: InwardLot[] | null; // Step 3
  sent_to?: SampleTo | null;      // Steps 4–5 Yes: office / factory (= sampleToOfStep)
  sent_date: string | null;       // Steps 4–5 Yes, YYYY-MM-DD
  medium: SentThrough['medium'];  // Steps 4–5 Yes, and the five below
  courier_name: string | null;
  docket_no: string | null;
  porter_name: string | null;
  other_details: string | null;
  hand_person: string | null;
  // received_by / received_date (migration 20261225150000) belonged to the removed stored Step 8 — not read.
  remark: string | null;
  hold_at: string | null;
  hold_by: string | null;
  hold_reason: string | null;
  paused_min: number;
  paused_at: string | null;
  hold_history: HoldEntry[];
  created_at?: string;
}

/** One product of an inward (bhiwandi_inward_lines, migration 20261222160000). */
export interface InwardLine {
  id?: string;
  inward_id: string;
  seq: number;
  material_name: string;
  quantity: number;               // no. of barrels / bags
  packing: string;
  packing_type: string;
  total_qty: number;
  mou: string;                    // KG / LTR
}
type EntryRow = Omit<InwardEntry, 'lines'>;

export async function loadInward(): Promise<{ entries: InwardEntry[]; steps: InwardStepRow[] }> {
  const [e, l, s] = await Promise.all([
    fetchAllRows<EntryRow>(() => supabase.from('bhiwandi_inward').select('*').order('created_at')),
    fetchAllRows<InwardLine>(() => supabase.from('bhiwandi_inward_lines').select('*').order('id')),
    fetchAllRows<InwardStepRow>(() => supabase.from('bhiwandi_inward_steps').select('*').order('id')),
  ]);
  if (e.error) throw new Error(`bhiwandi_inward: ${e.error.message}`);
  if (l.error) throw new Error(`bhiwandi_inward_lines: ${l.error.message}`);
  if (s.error) throw new Error(`bhiwandi_inward_steps: ${s.error.message}`);
  return { entries: withLines(e.data, l.data), steps: s.data };
}
/** numeric columns come back as strings from PostgREST. */
const lineNumbers = (x: InwardLine): InwardLine => ({ ...x, seq: Number(x.seq), quantity: Number(x.quantity), total_qty: Number(x.total_qty) });
/** Attaches each entry's lines (by seq). */
export function withLines(entries: EntryRow[], lines: InwardLine[]): InwardEntry[] {
  const by = new Map<string, InwardLine[]>();
  for (const r of lines) by.set(r.inward_id, [...(by.get(r.inward_id) || []), lineNumbers(r)]);
  return entries.map(e => ({ ...e, lines: (by.get(e.id) || []).sort((a, b) => a.seq - b.seq) }));
}

// ── Products summary (list / drawer / History Log) ─────────────────────────
/** "Pine Oil" or "Pine Oil +2 more". */
export const materialSummary = (lines: Pick<InwardLine, 'material_name'>[]) =>
  !lines.length ? '—' : lines.length === 1 ? lines[0].material_name : `${lines[0].material_name} +${lines.length - 1} more`;
/** Sum of barrels / bags. */
export const totalBarrels = (lines: Pick<InwardLine, 'quantity'>[]) => Math.round(lines.reduce((s, l) => s + (Number(l.quantity) || 0), 0) * 1000) / 1000;
/** Total Qty for the list: "1,800 KG" — or { mixed } when the lines have different MOUs (detail = "1,800 KG + 500 LTR"). */
export function totalQtyText(lines: Pick<InwardLine, 'total_qty' | 'mou'>[]): { text: string; mixed: boolean; detail: string } {
  const by = new Map<string, number>();
  for (const l of lines) { const m = (l.mou || '').trim().toUpperCase(); by.set(m, (by.get(m) || 0) + (Number(l.total_qty) || 0)); }
  const parts = [...by].map(([m, v]) => `${(Math.round(v * 1000) / 1000).toLocaleString('en-IN')}${m ? ` ${m}` : ''}`);
  return by.size > 1 ? { text: 'mixed', mixed: true, detail: parts.join(' + ') } : { text: parts[0] ?? '—', mixed: false, detail: parts[0] ?? '' };
}
/** One line as text: "Pine Oil — 10 × 180 = 1800 KG (HDPE)" (or "2 · total 500 LTR" when Packing is not a number). */
export const lineText = (l: Pick<InwardLine, 'material_name' | 'quantity' | 'packing' | 'packing_type' | 'total_qty' | 'mou'>) =>
  `${l.material_name} — ${packingNumber(l.packing) !== null ? `${l.quantity} × ${l.packing} = ${l.total_qty} ${l.mou}` : `${l.quantity} × ${l.packing} · total ${l.total_qty} ${l.mou}`} (${l.packing_type})`;

// ── Where an entry is ───────────────────────────────────────────────────────
/** skipped = does not apply to this inward (isStepSkipped) — never current, not counted, nothing to undo. */
export type InwardStepState = 'done' | 'current' | 'upcoming' | 'skipped';
export interface InwardStepView { def: InwardStepDef; state: InwardStepState; row?: InwardStepRow; plannedAt?: string }
/** state 'hold' = on hold at `current` (TAT paused, never late). */
export interface InwardFlow { state: 'open' | 'hold' | 'done'; current: InwardStepNo | null; steps: InwardStepView[]; plannedAt?: string; doneAt?: string; hold?: InwardStepRow }
const addHours = (iso: string, h: number) => new Date(Date.parse(iso) + h * 3_600_000).toISOString();

/**
 * Step 1 is done — and the next step's TAT starts — when the entry was made (created_at). 2026-12-22: the form's Date field was
 * replaced by Invoice Date, which can be days before the goods come — so it is not the clock.
 */
export const inwardClockStart = (e: Pick<InwardEntry, 'created_at'>): string => new Date(e.created_at).toISOString();

/** The sample-step columns, empty. */
const NO_SAMPLE_DATA = { sent_to: null, sent_date: null, medium: null, courier_name: null, docket_no: null, porter_name: null, other_details: null, hand_person: null } as const;
/** Step 1 (the form) as a step row when the DB has none: done when and by whom the entry was created. */
const formStepRow = (e: Pick<InwardEntry, 'id' | 'created_at' | 'created_by'>): InwardStepRow => ({
  inward_id: e.id, step_no: 1, status: 'done', done_at: inwardClockStart(e), done_by: e.created_by, vehicle_number: null, lot_numbers: null, remark: null, ...NO_SAMPLE_DATA,
  hold_at: null, hold_by: null, hold_reason: null, paused_min: 0, paused_at: null, hold_history: [],
});
/** Edit allowed: until the lot step (stored 3, shown Step 2) is done. */
const isEditable = (flow: InwardFlow) => flow.steps.find(s => s.def.no === LOT_STEP)?.state !== 'done';

/** Steps in INWARD_STEPS order: done ones, then the first not-done step = current, the rest waiting. Rows of steps not
 *  in INWARD_STEPS (old stored 2) are never read. */
export function deriveInwardFlow(e: Pick<InwardEntry, 'id' | 'created_at' | 'created_by'> & { received_from?: string | null }, rows: InwardStepRow[]): InwardFlow {
  const by = new Map(rows.map(r => [r.step_no, r]));
  // A stored Step 1 row (2026-12-25) = reopened (pending) or re-submitted (done) — else done on create.
  if (!by.has(FORM_STEP)) by.set(FORM_STEP, formStepRow(e));
  const steps: InwardStepView[] = [];
  let prevDone = inwardClockStart(e);
  let current: InwardStepNo | null = null;
  let plannedAt: string | undefined;
  for (const def of INWARD_STEPS) {
    if (isStepSkipped(e, def.no)) { steps.push({ def, state: 'skipped' }); continue; }
    if (current !== null) { steps.push({ def, state: 'upcoming', row: by.get(def.no) }); continue; }
    const r = by.get(def.no);
    const planned = addHours(prevDone, def.tatHours + (r?.paused_min || 0) / 60);
    if (r && r.status === 'done' && r.done_at) { steps.push({ def, state: 'done', row: r, plannedAt: planned }); prevDone = r.done_at; continue; }
    current = def.no;
    // The reopened form (Step 1) has no TAT: no due time, never late.
    plannedAt = def.kind === 'form' ? undefined : planned;
    steps.push({ def, state: 'current', row: r, plannedAt });
  }
  if (current === null) return { state: 'done', current: null, steps, doneAt: prevDone };
  const hold = by.get(current);
  if (hold?.hold_at) return { state: 'hold', current, steps, plannedAt, hold };
  return { state: 'open', current, steps, plannedAt };
}

export function inwardTimeState(flow: InwardFlow, now: number): TimeState {
  if (flow.state === 'done') return 'done';
  if (flow.state === 'hold') return 'hold';
  if (!flow.plannedAt) return 'none';
  const left = Date.parse(flow.plannedAt) - now;
  return left < 0 ? 'late' : left <= DUE_SOON_MS ? 'due_soon' : 'on_time';
}

/**
 * The step "Undo last step" takes back: the last done one. 2026-12-25 (user): that can be Step 1 (when the lot step is
 * not done) — undoing it reopens the form.
 */
export const lastInwardUndoStep = (flow: InwardFlow) => [...flow.steps].reverse().find(s => s.state === 'done');
/** Step 1 undone: the form is open for editing, Steps 2+ wait until it is submitted again. */
export const isFormReopened = (flow: Pick<InwardFlow, 'current'>) => flow.current === FORM_STEP;
/** The current step's name in the list / tiles: "Form not filled" while reopened, else the step's title. */
export const currentStepTitle = (flow: InwardFlow) =>
  flow.state === 'done' || !flow.current ? 'Inward done' : isFormReopened(flow) ? 'Form not filled' : inwardStepDef(flow.current).title;
/** Vehicle no. to show: the entry's (2026-12-26: old stored-2 rows are ignored; none → ''). */
export const vehicleOf = (e: InwardEntry) => e.vehicle_number || '';

/**
 * Lot numbers by product seq, from a done Step 3 (empty before that), in the order entered.
 * An entry finds its line by line_id, else (rows saved before 2026-12-25) by seq.
 */
export function lotsOf(rows: InwardStepRow[], lines: Pick<InwardLine, 'id' | 'seq'>[] = []): Map<number, string[]> {
  const seqOfId = new Map(lines.filter(l => l.id).map(l => [l.id!, Number(l.seq)]));
  const out = new Map<number, string[]>();
  for (const l of rows.find(r => r.step_no === LOT_STEP && r.status === 'done')?.lot_numbers ?? []) {
    const seq = (l.line_id && seqOfId.get(l.line_id)) ?? Number(l.seq);
    if (l.lot_no) out.set(seq, [...(out.get(seq) || []), l.lot_no]);
  }
  return out;
}
/** Lot number as saved: trimmed, single spaces, capitals. */
export const normLot = (v?: string | null) => (v || '').trim().replace(/\s+/g, ' ').toUpperCase();
export const MAX_LOT_LEN = 40;

/** One row of the Step 3 table: which product (line id) + its lot number. */
export interface LotEntryInput { lineId: string; lot: string }
/**
 * Step 3's rules ('' = fine): every row has a product of this inward and a lot number; every product has at
 * least one lot; the same lot can't be entered twice for the same product; at most MAX_LOT_LEN characters.
 */
export function lotEntriesError(lines: Pick<InwardLine, 'id' | 'seq' | 'material_name'>[], entries: LotEntryInput[]): string {
  if (!entries.length) return 'Add a lot number.';
  const byId = new Map(lines.map(l => [l.id, l]));
  const seen = new Set<string>();
  for (let i = 0; i < entries.length; i++) {
    const row = entries.length > 1 ? `Row ${i + 1}: ` : '';
    const line = entries[i].lineId ? byId.get(entries[i].lineId) : undefined;
    if (!entries[i].lineId) return `${row}choose the product.`;
    if (!line) return `${row}that product is not on this inward any more — close and open it again.`;
    const lot = normLot(entries[i].lot);
    if (!lot) return `${row}enter the lot number.`;
    if (lot.length > MAX_LOT_LEN) return `${row}a lot number can have at most ${MAX_LOT_LEN} characters.`;
    const k = `${line.id}|${lot}`;
    if (seen.has(k)) return `Lot ${lot} is entered twice for ${line.material_name}.`;
    seen.add(k);
  }
  const missing = lines.find(l => !entries.some(x => x.lineId === l.id));
  if (missing) return `Enter a lot number for ${missing.material_name}.`;
  return '';
}
/** "Alpha Pinene = 2600101, Gum Rosin = 2600102" (History Log). */
const lotsLogText = (list: InwardLot[]) => list.map(l => `${l.material_name} = ${l.lot_no}`).join(', ');

export interface InwardItem {
  e: InwardEntry;
  rows: InwardStepRow[];
  flow: InwardFlow;
  time: TimeState;
  vehicle: string;
  /** Step 3 lot numbers, by product seq (one product can have several). */
  lots: Map<number, string[]>;
  /** Past (resumed) holds, by step, oldest first — from hold_history. */
  holds: (HoldEntry & { step: number })[];
  /** Edit allowed: the lot step (shown Step 2) not done yet. */
  editable: boolean;
}
export function buildInwardItems(entries: InwardEntry[], steps: InwardStepRow[], now: number): InwardItem[] {
  const by = new Map<string, InwardStepRow[]>();
  for (const r of steps) by.set(r.inward_id, [...(by.get(r.inward_id) || []), r]);
  return entries.filter(e => !e.deleted_at).map(e => {
    const rows = by.get(e.id) || [];
    const flow = deriveInwardFlow(e, rows);
    const holds = rows.filter(r => INWARD_STEPS.some(s => s.no === r.step_no)).flatMap(r => (r.hold_history ?? []).map(h => ({ ...h, step: r.step_no })))
      .sort((a, b) => Date.parse(a.hold_at || '') - Date.parse(b.hold_at || ''));
    return { e, rows, flow, time: inwardTimeState(flow, now), vehicle: vehicleOf(e), lots: lotsOf(rows, e.lines), holds, editable: isEditable(flow) };
  });
}

// ── The entry form ──────────────────────────────────────────────────────────
/** One row of the form's PRODUCTS table. */
export interface InwardLineInput {
  /** React key only (not saved). */
  key: string;
  materialName: string;
  quantity: string | number;
  packing: string;
  packingType: string;
  /** Used only when Packing is not a number — else Quantity × Packing (autoTotal). */
  totalQuantity: string | number;
  mou: string;
}
export interface InwardInput {
  warehouse: string;
  /** '' = not picked yet (a new inward: the user must choose). */
  receivedFrom: ReceivedFrom | '';
  partyName: string; invoiceNo: string; invoiceDate: string;
  /** PRODUCTS table — at least one row. */
  lines: InwardLineInput[];
  vehicleNumber?: string; remark?: string;
  /** New files picked in the form (a replacement on Edit). */
  files: Partial<Record<InwardFileField, File | null>>;
}
let lineKeySeq = 0;
export const blankLine = (): InwardLineInput => ({ key: `l${++lineKeySeq}`, materialName: '', quantity: '', packing: '', packingType: '', totalQuantity: '', mou: '' });
export const lineInputOf = (l: InwardLine): InwardLineInput => ({
  key: `l${++lineKeySeq}`, materialName: l.material_name, quantity: String(l.quantity), packing: l.packing, packingType: l.packing_type,
  totalQuantity: String(l.total_qty), mou: l.mou,
});
const isYmd = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const posNum = (v: string | number) => String(v).trim() !== '' && Number.isFinite(Number(v)) && Number(v) > 0;
/** Total Qty that will be saved: auto when Packing is a number, else what was typed. */
export const totalOf = (l: Pick<InwardLineInput, 'quantity' | 'packing' | 'totalQuantity'>) => autoTotal(l.quantity, l.packing) ?? Number(l.totalQuantity);
/** A row as it is saved (bhiwandi_inward_lines columns, without ids). */
export const lineCols = (l: InwardLineInput) => ({
  material_name: l.materialName.trim(), quantity: Number(l.quantity), packing: l.packing.trim(), packing_type: l.packingType.trim(),
  total_qty: totalOf(l), mou: l.mou.trim(),
});

/** A picked file: right type, not too big ('' = fine). Photos are checked again after shrinking. */
export function inwardFileError(field: InwardFileField, f: File): string {
  const def = INWARD_FILES.find(x => x.key === field)!;
  const img = isImageFile(f);
  if (def.photo && !img) return `${def.label}: choose a photo.`;
  if (!img && !OK_TYPES.includes(f.type.toLowerCase())) return `${def.label}: only PDF or image files.`;
  if (!img && f.size > MAX_FILE_BYTES) return `${def.label}: the file is over 10 MB.`;
  return '';
}

/** Product-row field keys; a row's error key is `line<idx>.<field>` (idx from 0). */
export type InwardLineField = 'materialName' | 'quantity' | 'packing' | 'packingType' | 'totalQuantity' | 'mou';
export type InwardLineKey = `line${number}.${InwardLineField}`;
export const lineKey = (idx: number, f: InwardLineField): InwardLineKey => `line${idx}.${f}`;
/** Form field keys — the per-field errors (shown under each field / in each cell) use these. 'lines' = the table as a whole. */
export type InwardFieldKey = 'warehouse' | 'receivedFrom' | 'partyName' | 'invoiceNo' | 'invoiceDate' | 'lines' | InwardLineKey
  | 'vehicleNumber' | InwardFileField;
export type InwardInputOpts = { productNames?: string[]; existing?: Partial<Record<InwardFileField, string | null>> };

/** Problems of one product row ({} = fine). `productNames` = the list for a strict pick. */
export function inwardLineErrors(l: InwardLineInput, productNames?: string[]): Partial<Record<InwardLineField, string>> {
  const e: Partial<Record<InwardLineField, string>> = {};
  if (!l.materialName?.trim()) e.materialName = 'Choose the material.';
  else if (productNames?.length && !productNames.includes(l.materialName)) e.materialName = 'Choose the material from the list.';
  if (!posNum(l.quantity)) e.quantity = 'Enter the quantity (more than 0).';
  if (!l.packing?.trim()) e.packing = 'Enter the packing.';
  const total = totalOf(l);
  if (!e.quantity && (!Number.isFinite(total) || total <= 0)) e.totalQuantity = 'Enter the total quantity (more than 0).';
  if (!l.packingType?.trim()) e.packingType = 'Choose the packing type.';
  if (!l.mou?.trim()) e.mou = 'Choose the MOU.';
  return e;
}

/**
 * Every problem of the form, by field, in form order ({} = fine). `productNames` = the list for a strict
 * pick (on Edit the form adds the saved materials, so an old name may stay); `existing` = the saved file
 * paths (Edit — a file is then optional to re-pick).
 */
export function inwardFieldErrors(i: InwardInput, opts: InwardInputOpts = {}): Partial<Record<InwardFieldKey, string>> {
  const e: Partial<Record<InwardFieldKey, string>> = {};
  if (!(INWARD_WAREHOUSES as readonly string[]).includes(i.warehouse)) e.warehouse = 'Choose the warehouse.';
  if (!i.invoiceNo?.trim()) e.invoiceNo = 'Enter the invoice no.';
  if (!isYmd(i.invoiceDate)) e.invoiceDate = 'Enter the invoice date.';
  else if (i.invoiceDate > todayIST()) e.invoiceDate = 'The invoice date can’t be in the future.';
  if (i.receivedFrom !== 'party' && i.receivedFrom !== 'wada_factory') e.receivedFrom = 'Choose where the product was received from.';
  // Wada Factory: no Party Name (saved as 'Wada Factory').
  if (i.receivedFrom !== 'wada_factory' && !i.partyName?.trim()) e.partyName = 'Enter the party name.';
  const v = normVehicle(i.vehicleNumber);
  // 2026-12-26 (user): required (it was asked at the old Step 2).
  if (!v) e.vehicleNumber = 'Enter the vehicle number.';
  else if (!VEHICLE_RE.test(v)) e.vehicleNumber = 'Letters and digits only, e.g. MH04AB1234.';
  if (!i.lines?.length) e.lines = 'Add at least one product.';
  (i.lines || []).forEach((l, idx) => {
    for (const [f, m] of Object.entries(inwardLineErrors(l, opts.productNames))) e[lineKey(idx, f as InwardLineField)] = `Product ${idx + 1}: ${m}`;
  });
  for (const def of INWARD_FILES) {
    const f = i.files[def.key];
    if (f) { const m = inwardFileError(def.key, f); if (m) e[def.key] = m; }
    else if (def.required && !opts.existing?.[def.key]) e[def.key] = `Upload the ${def.label}.`;
  }
  return e;
}
/** '' = fine, else the first problem (same rules as inwardFieldErrors). */
export const inwardInputError = (i: InwardInput, opts: InwardInputOpts = {}): string =>
  Object.values(inwardFieldErrors(i, opts))[0] ?? '';

/** Uploads one file (photos shrunk first) to bhiwandi-inward/<id>/<prefix>-<time>.<ext>; returns the path. */
export async function uploadInwardFile(inwardId: string, field: InwardFileField, file: File): Promise<string> {
  const def = INWARD_FILES.find(x => x.key === field)!;
  const f = isImageFile(file) ? await compressImage(file) : file;
  if (f.size > MAX_FILE_BYTES) throw new Error(`${def.label}: the file is over 10 MB even after shrinking — choose a smaller one.`);
  if (!OK_TYPES.includes(f.type.toLowerCase())) throw new Error(`${def.label}: only PDF, JPG, PNG or WebP can be uploaded.`);
  const ext = (f.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
  const path = `bhiwandi-inward/${inwardId}/${def.prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.${ext}`;
  const { error } = await supabase.storage.from(INWARD_BUCKET).upload(path, f, { contentType: f.type || undefined, upsert: false });
  if (error) throw new Error(`${def.label} upload failed: ${error.message}`);
  return path;
}
/** Uploads every picked file; on any failure the ones already uploaded are removed and the error is thrown. */
async function uploadAll(inwardId: string, files: InwardInput['files']): Promise<Partial<Record<InwardFileField, string>>> {
  const out: Partial<Record<InwardFileField, string>> = {};
  try {
    for (const def of INWARD_FILES) { const f = files[def.key]; if (f) out[def.key] = await uploadInwardFile(inwardId, def.key, f); }
  } catch (e) { await removeFiles(Object.values(out)); throw e; }
  return out;
}
const removeFiles = async (paths: (string | undefined)[]) => {
  const p = paths.filter((x): x is string => !!x);
  if (p.length) { try { await supabase.storage.from(INWARD_BUCKET).remove(p); } catch { /* best effort */ } }
};

const t = (s?: string) => s?.trim() || null;
const entryCols = (i: InwardInput) => ({
  warehouse: i.warehouse, received_from: (i.receivedFrom || 'party') as ReceivedFrom,
  party_name: i.receivedFrom === 'wada_factory' ? WADA_PARTY_NAME : i.partyName.trim(), invoice_no: i.invoiceNo.trim(),
  invoice_date: i.invoiceDate, vehicle_number: normVehicle(i.vehicleNumber) || null, remark: t(i.remark),
});
const ENTRY_LOG_KEYS = ['warehouse', 'received_from', 'party_name', 'invoice_no', 'invoice_date', 'vehicle_number', 'remark'] as const;
/** The products as one History Log value: "Pine Oil — 10 × 180 = 1800 KG (HDPE); Rosin — …". */
const productsText = (lines: Parameters<typeof lineText>[0][]) => lines.map(lineText).join('; ');

const log = (no: string, label: string, action: 'insert' | 'update' | 'delete', before: Record<string, any> | null, after: Record<string, any> | null) =>
  logActivity({ module: 'godown_steps', recordId: no, recordLabel: label, action, before, after });

// ── Writing ─────────────────────────────────────────────────────────────────
const STALE_MSG = 'Someone else just updated this inward. The list has been refreshed — please check and try again.';

/** Fresh entry + its steps from the DB. */
async function fresh(id: string): Promise<{ e: InwardEntry; rows: InwardStepRow[]; flow: InwardFlow }> {
  const [e, l, r] = await Promise.all([
    supabase.from('bhiwandi_inward').select('*').eq('id', id).maybeSingle(),
    supabase.from('bhiwandi_inward_lines').select('*').eq('inward_id', id),
    supabase.from('bhiwandi_inward_steps').select('*').eq('inward_id', id),
  ]);
  if (e.error) throw new Error(e.error.message);
  if (l.error) throw new Error(l.error.message);
  if (r.error) throw new Error(r.error.message);
  if (!e.data) throw new Error('This inward was not found. The list has been refreshed.');
  const entry = withLines([e.data as EntryRow], (l.data || []) as InwardLine[])[0];
  if (entry.deleted_at) throw new Error(`Inward ${entry.inward_no} was deleted. The list has been refreshed.`);
  const rows = (r.data || []) as InwardStepRow[];
  return { e: entry, rows, flow: deriveInwardFlow(entry, rows) };
}

/**
 * One entry for the Edit page: the row + whether it can still be edited (lot step not done) + whether Step 1 is
 * undone (reopened → the page is "Edit form", its Submit = resubmitInwardForm).
 */
export async function loadInwardForEdit(id: string): Promise<{ e: InwardEntry; editable: boolean; reopened: boolean }> {
  const { e, flow } = await fresh(id);
  return { e, editable: isEditable(flow), reopened: isFormReopened(flow) };
}

/** "+ New Inward": files first (folder = the new id), then the row. The DB gives the Inward No (IN-0001 …). */
export async function createInward(i: InwardInput, by: string, productNames?: string[]): Promise<InwardEntry> {
  if (!canAddInward(by)) throw new Error(INWARD_LOCKED_TIP);
  const err = inwardInputError(i, { productNames });
  if (err) throw new Error(err);
  const id = crypto.randomUUID();
  const paths = await uploadAll(id, i.files);
  const lines = i.lines.map(lineCols);
  // One transaction (save_bhiwandi_inward, migration 20261222160000): entry + lines; the DB gives the Inward No.
  const { data, error } = await supabase.rpc('save_bhiwandi_inward', {
    p_id: id, p_create: true, p_entry: { ...entryCols(i), ...paths, created_by: by }, p_lines: lines,
  });
  if (error || !data) { await removeFiles(Object.values(paths)); throw new Error(error?.message || 'Could not save the inward.'); }
  const e: InwardEntry = { ...(data as EntryRow), lines: lines.map((l, n) => ({ ...l, inward_id: id, seq: n + 1 })) };
  void log(e.inward_no, `Inward ${e.inward_no} — created (${e.lines.map(l => l.material_name).join(', ')}; ${e.warehouse}, from ${e.party_name}, invoice ${e.invoice_no}) by ${shortActor(by)}`, 'insert',
    null, {
      ...Object.fromEntries(ENTRY_LOG_KEYS.filter(k => e[k] != null && e[k] !== '').map(k => [k, e[k]])),
      products: productsText(e.lines),
      files: INWARD_FILES.filter(d => e[d.key]).map(d => d.label).join(', '),
    });
  return e;
}

/** What a save changed — for the History Log line and its before / after. */
interface EditChanges { what: string[]; before: Record<string, any>; after: Record<string, any> }
/**
 * Saves the form onto an existing entry (Edit and Step 1 re-submit). Files: only a newly picked one replaces the
 * saved path (save_bhiwandi_inward keeps the old one otherwise, so the "can't be blank" checks always hold; the old
 * file stays in storage). Nothing changed → nothing written, what = [].
 */
async function saveEntryEdits(e: InwardEntry, i: InwardInput, by: string): Promise<EditChanges> {
  const cols = entryCols(i);
  const lines = i.lines.map(lineCols);
  const changed = ENTRY_LOG_KEYS.filter(k => String(e[k] ?? '') !== String(cols[k] ?? ''));
  const before = productsText(e.lines), after = productsText(lines);
  const linesChanged = before !== after;
  const replaced = INWARD_FILES.filter(d => i.files[d.key]);
  if (!changed.length && !linesChanged && !replaced.length) return { what: [], before: {}, after: {} };
  const paths = await uploadAll(e.id, i.files);
  // One transaction: entry columns (files only when a new one was picked) + all lines replaced.
  const { data, error } = await supabase.rpc('save_bhiwandi_inward', {
    p_id: e.id, p_create: false, p_entry: { ...cols, ...paths, updated_by: by }, p_lines: lines,
  });
  if (error || !data) { await removeFiles(Object.values(paths)); throw new Error(error?.message || STALE_MSG); }
  return {
    what: [...changed, ...(linesChanged ? ['products'] : []), ...replaced.map(d => `${d.label} ${e[d.key] ? 'replaced' : 'added'}`)],
    before: { ...Object.fromEntries(changed.map(k => [k, e[k]])), ...(linesChanged ? { products: before } : {}), ...Object.fromEntries(replaced.map(d => [d.key, e[d.key] || '—'])) },
    after: { ...Object.fromEntries(changed.map(k => [k, cols[k]])), ...(linesChanged ? { products: after } : {}), ...Object.fromEntries(replaced.map(d => [d.key, paths[d.key]])) },
  };
}

/** Edit — only while the lot step (shown Step 2) is not done. A picked file replaces the saved one (the old file stays in storage). */
export async function editInward(id: string, i: InwardInput, by: string, productNames?: string[]) {
  if (!canAddInward(by)) throw new Error(INWARD_LOCKED_TIP);
  const { e, flow } = await fresh(id);
  const err = inwardInputError(i, { productNames, existing: e });
  if (err) throw new Error(err);
  if (!isEditable(flow)) throw new Error(`Inward ${e.inward_no} can no longer be edited — Step ${inwardShowNo(LOT_STEP)} (lot number) is done.`);
  const c = await saveEntryEdits(e, i, by);
  if (!c.what.length) return;
  void log(e.inward_no, `Inward ${e.inward_no} — edited (${c.what.join(', ')}) by ${shortActor(by)}`, 'update', c.before, c.after);
}

/**
 * 2026-12-25 (user): Submit of the reopened form (Step 1 undone). Saves the changes onto the SAME inward (same
 * Inward No), then marks Step 1 done again at this time — the lot step's TAT starts afresh from it. Who: the "+ New Inward"
 * logins. A submit with no changes still marks Step 1 done.
 */
export async function resubmitInwardForm(id: string, i: InwardInput, by: string, productNames?: string[]) {
  if (!canAddInward(by)) throw new Error(INWARD_LOCKED_TIP);
  const { e, flow, rows } = await fresh(id);
  const formRow = rows.find(r => r.step_no === FORM_STEP);
  if (!isFormReopened(flow) || !formRow?.id) throw new Error(`Inward ${e.inward_no}'s form is not open for editing any more. The list has been refreshed.`);
  const err = inwardInputError(i, { productNames, existing: e });
  if (err) throw new Error(err);
  const c = await saveEntryEdits(e, i, by);
  const { data, error } = await supabase.from('bhiwandi_inward_steps')
    .update({ status: 'done', done_at: new Date().toISOString(), done_by: by })
    .eq('id', formRow.id).eq('status', 'pending').select('id');
  if (error || !data?.length) {
    throw new Error(`${c.what.length ? 'Your changes were saved, but ' : ''}Step 1 could not be marked done${error ? ` (${error.message})` : ' — someone else just updated this inward'}. Please press Submit again.`);
  }
  void log(e.inward_no, `Inward ${e.inward_no} — Step 1 inward form re-submitted by ${shortActor(by)} (${c.what.length ? `changed: ${c.what.join(', ')}` : 'no changes'})`, 'update',
    { [`inward_step_${FORM_STEP}`]: 'reopened', ...c.before }, { [`inward_step_${FORM_STEP}`]: 'done', ...c.after });
}

/**
 * Lot step (stored 3, shown Step 2): lot numbers — one or more per product (rules: lotEntriesError) + optional remark → done.
 * Saved in product (seq) order, a product's lots in the order entered.
 */
export async function completeLotStep(id: string, entries: LotEntryInput[], remark: string, by: string) {
  if (!canActInwardStep(by, LOT_STEP)) throw new Error(INWARD_LOCKED_TIP);
  const { e, flow } = await fresh(id);
  if (flow.state === 'hold') throw new Error(`Inward ${e.inward_no} is on hold — press Resume first.`);
  if (flow.current !== LOT_STEP) throw new Error(STALE_MSG);
  const err = lotEntriesError(e.lines, entries);
  if (err) throw new Error(err);
  const byId = new Map(e.lines.map(l => [l.id, l]));
  const list: InwardLot[] = entries
    .map(x => { const l = byId.get(x.lineId)!; return { line_id: l.id!, seq: Number(l.seq), material_name: l.material_name, lot_no: normLot(x.lot) }; })
    .sort((a, b) => a.seq - b.seq);
  const note = remark.trim() || null;
  const { error } = await supabase.from('bhiwandi_inward_steps').upsert({
    inward_id: id, step_no: LOT_STEP, status: 'done', done_at: new Date().toISOString(), done_by: by, lot_numbers: list, remark: note,
  }, { onConflict: 'inward_id,step_no' });
  if (error) throw new Error(error.message);
  const text = lotsLogText(list);
  void log(e.inward_no, `Inward ${e.inward_no} — Step ${inwardShowNo(LOT_STEP)} lot numbers: ${text} by ${shortActor(by)}`, 'update',
    { [`inward_step_${LOT_STEP}`]: 'pending' }, { [`inward_step_${LOT_STEP}`]: 'done', lot_no: text, ...(note ? { remark: note } : {}) });
}

/**
 * Step 4 "Sample sent to office" / Step 5 "Sample sent to factory": Yes → done with the sent date + sent through
 * (sent_to saved from the step) · No → on hold at that step. Stored 5 (shown Step 4) done = the inward is Done.
 */
export async function answerSampleStep(id: string, stepNo: number, answer: 'yes' | 'no', opts: { by: string; input?: DocStepInput; reason?: string }) {
  const to = sampleToOfStep(stepNo);
  if (!to) throw new Error(STALE_MSG);
  if (!canActInwardStep(opts.by, stepNo)) throw new Error(INWARD_LOCKED_TIP);
  const { e, flow } = await fresh(id);
  if (flow.state === 'hold') throw new Error(`Inward ${e.inward_no} is on hold — press Resume first.`);
  if (flow.current !== stepNo) throw new Error(STALE_MSG);
  const now = new Date().toISOString();
  if (answer === 'yes') {
    const input = opts.input ?? {};
    const err = sampleStepError(to, input);
    if (err) throw new Error(err);
    const cols = { sent_to: to, sent_date: input.sentDate!, ...(stepData(2, input) as SentThrough) };
    const { error } = await supabase.from('bhiwandi_inward_steps').upsert({
      inward_id: id, step_no: stepNo, status: 'done', done_at: now, done_by: opts.by, ...cols,
    }, { onConflict: 'inward_id,step_no' });
    if (error) throw new Error(error.message);
    const text = sentThroughText(cols);
    void log(e.inward_no, `Inward ${e.inward_no} — Step ${inwardShowNo(stepNo)} ${sampleWhat(to)} sent to ${to} ${sampleDoneText(cols)} by ${shortActor(opts.by)}${stepNo === lastStepOf(e) ? ' (inward done)' : ''}`, 'update',
      { [`inward_step_${stepNo}`]: 'pending' }, { [`inward_step_${stepNo}`]: 'done', sent_to: to, sent_date: cols.sent_date, sent_through: text });
    return;
  }
  const reason = opts.reason?.trim() || null;
  const { error } = await supabase.from('bhiwandi_inward_steps').upsert({
    inward_id: id, step_no: stepNo, hold_at: now, hold_by: opts.by, hold_reason: reason,
  }, { onConflict: 'inward_id,step_no' });
  if (error) throw new Error(error.message);
  void log(e.inward_no, `Inward ${e.inward_no} — Step ${inwardShowNo(stepNo)} ${sampleWhat(to)} not sent to ${to}, on hold${reason ? ` (${reason})` : ''} by ${shortActor(opts.by)}`, 'update',
    { on_hold: false }, { on_hold: true, step: stepNo, ...(reason ? { reason } : {}) });
}

const fmtHeld = (ms: number) => { const m = Math.max(0, Math.round(ms / 60_000)); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}`; };

/** Resume: back at the same step (the samples ask again, the doc steps carry on); the time on hold is added to that step's TAT. */
export async function resumeInward(id: string, by: string) {
  const { e, flow } = await fresh(id);
  const h = flow.hold;
  if (flow.state !== 'hold' || !h?.id || !h.hold_at || !flow.current) throw new Error(`Inward ${e.inward_no} is not on hold any more. The list has been refreshed.`);
  if (!canHoldInward(by, flow.current)) throw new Error(INWARD_LOCKED_TIP);
  const now = new Date();
  const heldMs = now.getTime() - Date.parse(h.hold_at);
  const entry: HoldEntry = { hold_by: h.hold_by ?? null, hold_at: h.hold_at, reason: h.hold_reason ?? null, resumed_by: by, resumed_at: now.toISOString() };
  const { data, error } = await supabase.from('bhiwandi_inward_steps').update({
    hold_at: null, hold_by: null, hold_reason: null,
    paused_min: (h.paused_min || 0) + Math.round(heldMs / 60_000), paused_at: now.toISOString(),
    hold_history: [...(h.hold_history ?? []), entry],
  }).eq('id', h.id).not('hold_at', 'is', null).select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error(`Inward ${e.inward_no} is not on hold any more. The list has been refreshed.`);
  void log(e.inward_no, `Inward ${e.inward_no} — resumed at Step ${inwardShowNo(flow.current)} (on hold ${fmtHeld(heldMs)}) by ${shortActor(by)}`, 'update',
    { on_hold: true, reason: h.hold_reason }, { on_hold: false, step: flow.current, held: fmtHeld(heldMs) });
}

/**
 * Undo Step 1 (2026-12-25, user): the form is reopened — Step 1 pending, later steps wait. Only reached when Step 1 is
 * the last done step (the lot step not done). Nothing on the entry changes: Inward No, lines and files stay.
 * First time: a step_no 1 row is inserted (a second click elsewhere hits the unique key → stale); after a
 * re-submit, the existing done row goes back to pending.
 */
async function reopenInwardForm(id: string, e: InwardEntry, target: InwardStepView, by: string) {
  if (!canActInwardStep(by, FORM_STEP)) throw new Error(INWARD_LOCKED_TIP);
  const cleared = { status: 'pending' as const, done_at: null, done_by: null };
  if (target.row?.id) {
    const { data, error } = await supabase.from('bhiwandi_inward_steps').update(cleared).eq('id', target.row.id).eq('status', 'done').select('id');
    if (error) throw new Error(error.message);
    if (!data?.length) throw new Error(STALE_MSG);
  } else {
    const { error } = await supabase.from('bhiwandi_inward_steps').insert({ inward_id: id, step_no: FORM_STEP, ...cleared });
    if (error) throw new Error(error.code === '23505' ? STALE_MSG : error.message);
  }
  // The next step starts afresh after the re-submit: no old pause carried over.
  await supabase.from('bhiwandi_inward_steps').update({ paused_min: 0, paused_at: null }).eq('inward_id', id).in('step_no', laterStepNos(FORM_STEP)).gt('paused_min', 0);
  void log(e.inward_no, `Inward ${e.inward_no} — Step 1 undone — inward form reopened for editing by ${shortActor(by)}`, 'update',
    { [`inward_step_${FORM_STEP}`]: 'done', filled_by: target.row?.done_by ?? null, filled_at: target.row?.done_at ?? null },
    { [`inward_step_${FORM_STEP}`]: 'reopened' });
}

/** Takes back the last done step (it goes back to pending). Step 1 → reopenInwardForm. */
export async function undoLastInwardStep(id: string, expectedStep: number, by: string) {
  const { e, flow } = await fresh(id);
  if (flow.state === 'hold') throw new Error(`Inward ${e.inward_no} is on hold — press Resume first.`);
  const target = lastInwardUndoStep(flow);
  if (!target) throw new Error('Nothing to undo on this inward.');
  if (target.def.no !== expectedStep) throw new Error(STALE_MSG);
  if (target.def.kind === 'form') return reopenInwardForm(id, e, target, by);
  if (!target.row?.id) throw new Error('Nothing to undo on this inward.');
  if (!canActInwardStep(by, target.def.no)) throw new Error(inwardLockedTip(target.def.no));
  const { data, error } = await supabase.from('bhiwandi_inward_steps')
    .update({ status: 'pending', done_at: null, done_by: null, vehicle_number: null, lot_numbers: null, remark: null, ...NO_SAMPLE_DATA })
    .eq('id', target.row.id).eq('status', 'done').select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error(STALE_MSG);
  // The step that was current before this undo starts afresh when reached again: no old pause.
  await supabase.from('bhiwandi_inward_steps').update({ paused_min: 0, paused_at: null }).eq('inward_id', id).in('step_no', laterStepNos(target.def.no)).gt('paused_min', 0);
  void log(e.inward_no, `Inward ${e.inward_no} — Undo Step ${inwardShowNo(target.def.no)} ${target.def.title} back to pending by ${shortActor(by)}`, 'update',
    { [`inward_step_${target.def.no}`]: 'done', ...(target.row.vehicle_number ? { vehicle_number: target.row.vehicle_number } : {}),
      ...(target.row.lot_numbers?.length ? { lot_no: lotsLogText(target.row.lot_numbers) } : {}),
      ...(target.def.kind === 'sample' ? { sent_to: sampleToOfStep(target.def.no) } : {}),
      ...(target.row.sent_date ? { sent_date: target.row.sent_date } : {}), ...(target.row.medium ? { sent_through: sentThroughText(target.row) } : {}) },
    { [`inward_step_${target.def.no}`]: 'pending' });
}

/** Delete (admins): soft delete — the entry leaves every pill, tile and count; rows are kept. */
export async function deleteInward(id: string, opts: { by: string; reason?: string }) {
  if (!canDeleteInward(opts.by)) throw new Error('Only admins can delete an inward.');
  const { e } = await fresh(id);
  const reason = opts.reason?.trim() || null;
  const { data, error } = await supabase.from('bhiwandi_inward')
    .update({ deleted_at: new Date().toISOString(), deleted_by: opts.by, deleted_reason: reason })
    .eq('id', id).is('deleted_at', null).select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error(`Inward ${e.inward_no} was already deleted. The list has been refreshed.`);
  void log(e.inward_no, `Inward ${e.inward_no} — deleted by ${shortActor(opts.by)}${reason ? ` (${reason})` : ''}`, 'delete',
    { deleted: false }, { deleted: true, ...(reason ? { reason } : {}) });
}
