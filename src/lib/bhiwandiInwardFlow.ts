// Bhiwandi → "Inward" tab (2026-12-22): goods coming INTO the Bhiwandi godown.
// An entry is made on screen ("+ New Inward" → IN-0001 …), then 5 steps.
// Tables bhiwandi_inward + bhiwandi_inward_steps (supabase/migrations/20261222120000_bhiwandi_inward.sql).
// Standalone: never touches stock_movements, godown_steps or bhiwandi_doc_steps.
//
// Same patterns as Documentation (bhiwandiDocFlow.ts): one config list (INWARD_STEPS), rows written
// only when a step is done or held, Undo sets the row back to pending, hold time pauses the TAT,
// past holds kept in hold_history, done_by / hold_by = actorLabel() ("bhiwandi@… (Kiran More)").
//
// Step 1 "Vehicle arrived at warehouse?" Yes → done (vehicle no. required here if the entry has
// none). No → the entry goes ON HOLD at Step 1 (reason optional); Resume → Step 1 asks again.

import { supabase } from './supabase';
import { fetchAllRows } from './fetchAll';
import { logActivity } from './activityLog';
import { fmtIST } from './utils';
import { ADMIN_EMAILS } from '../store';
import { splitActor } from './loginPerson';
import { DUE_SOON_MS, LR_BUCKET, type HoldEntry, type TimeState } from './bhiwandiFlow';
import { compressImage, isImageFile } from './compressImage';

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
export type InwardStepNo = 1 | 2 | 3 | 4 | 5;
export type InwardField = 'vehicle_number';
export interface InwardStepDef {
  no: InwardStepNo;
  title: string;
  /** Tile name. */
  short: string;
  /** Logins (lower-case emails) that can do this step and undo it. */
  actors: string[];
  /** Turnaround from the previous step's done time (Step 1: from the entry's Date, see inwardClockStart). */
  tatHours: number;
  /** yes_no = Yes / No buttons (No → on hold); done = one Done button. */
  kind: 'yes_no' | 'done';
  fields: InwardField[];
}
export const INWARD_STEPS: InwardStepDef[] = [
  // TAT 24h from the entry's Date — placeholder (user, 2026-12-22).
  { no: 1, title: 'Vehicle arrived at warehouse?', short: 'Vehicle arrived', actors: INWARD_ACTORS, tatHours: 24, kind: 'yes_no', fields: ['vehicle_number'] },
  // Steps 2–5: placeholders until the user gives the real steps.
  { no: 2, title: 'Step 2 (to be defined)', short: 'Step 2', actors: INWARD_ACTORS, tatHours: 1, kind: 'done', fields: [] },
  { no: 3, title: 'Step 3 (to be defined)', short: 'Step 3', actors: INWARD_ACTORS, tatHours: 1, kind: 'done', fields: [] },
  { no: 4, title: 'Step 4 (to be defined)', short: 'Step 4', actors: INWARD_ACTORS, tatHours: 1, kind: 'done', fields: [] },
  { no: 5, title: 'Step 5 (to be defined)', short: 'Step 5', actors: INWARD_ACTORS, tatHours: 1, kind: 'done', fields: [] },
];
export const inwardStepDef = (n: number) => INWARD_STEPS.find(s => s.no === n)!;
const LAST_STEP = INWARD_STEPS[INWARD_STEPS.length - 1].no;

export const canAddInward = (email: string | null | undefined) => !!email && INWARD_ACTORS.includes(loginOnly(email));
export const canActInwardStep = (email: string | null | undefined, stepNo: number) =>
  !!email && !!inwardStepDef(stepNo)?.actors.includes(loginOnly(email));
/** Hold / Resume = the Step 1 actors (an entry only goes on hold through Step 1 "No"). */
export const canHoldInward = (email: string | null | undefined) => canActInwardStep(email, 1);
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
/** Unit for Total Qty: the text after the number in Packing ("180 kg" → "kg", "25ltr" → "ltr"), else "kg" ("180", "Loose"). */
export const packingUnit = (packing?: string | null) => /^\s*\d[\d.,]*\s*([A-Za-z][\w ]*)$/.exec(packing || '')?.[1].trim() || 'kg';
/** Quantity × Packing when Packing is a number (rounded to 3 decimals), else null (typed by hand). */
export function autoTotal(quantity: string | number, packing?: string | null): number | null {
  const q = Number(quantity), p = packingNumber(packing);
  return p !== null && Number.isFinite(q) && q > 0 ? Math.round(q * p * 1000) / 1000 : null;
}

// ── Rows ────────────────────────────────────────────────────────────────────
export interface InwardEntry {
  id: string;
  inward_no: string;
  warehouse: InwardWarehouse;
  party_name: string;
  material_name: string;
  invoice_no: string;
  invoice_date: string;           // YYYY-MM-DD
  quantity: number;               // no. of barrels / bags
  packing: string;
  packing_type: string;
  total_quantity: number;
  eway_bill_file: string;
  invoice_file: string;
  sticker_photo: string;
  barrel_photo: string;
  coa_file: string | null;
  vehicle_number: string | null;  // optional at creation; else asked at Step 1 Yes
  remark: string | null;
  created_at: string;
  created_by: string | null;
  updated_at: string | null;
  updated_by: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
  deleted_reason: string | null;
}
export interface InwardStepRow {
  id?: string;
  inward_id: string;
  step_no: number;
  status: 'pending' | 'done';
  done_at: string | null;
  done_by: string | null;
  vehicle_number: string | null;  // Step 1 Yes, when the entry had none
  remark: string | null;
  hold_at: string | null;
  hold_by: string | null;
  hold_reason: string | null;
  paused_min: number;
  paused_at: string | null;
  hold_history: HoldEntry[];
  created_at?: string;
}

export async function loadInward(): Promise<{ entries: InwardEntry[]; steps: InwardStepRow[] }> {
  const [e, s] = await Promise.all([
    fetchAllRows<InwardEntry>(() => supabase.from('bhiwandi_inward').select('*').order('created_at')),
    fetchAllRows<InwardStepRow>(() => supabase.from('bhiwandi_inward_steps').select('*').order('id')),
  ]);
  if (e.error) throw new Error(`bhiwandi_inward: ${e.error.message}`);
  if (s.error) throw new Error(`bhiwandi_inward_steps: ${s.error.message}`);
  return { entries: e.data.map(numbers), steps: s.data };
}
/** numeric columns come back as strings from PostgREST. */
const numbers = (x: InwardEntry): InwardEntry => ({ ...x, quantity: Number(x.quantity), total_quantity: Number(x.total_quantity) });

// ── Where an entry is ───────────────────────────────────────────────────────
export type InwardStepState = 'done' | 'current' | 'upcoming';
export interface InwardStepView { def: InwardStepDef; state: InwardStepState; row?: InwardStepRow; plannedAt?: string }
/** state 'hold' = on hold at `current` (TAT paused, never late). */
export interface InwardFlow { state: 'open' | 'hold' | 'done'; current: InwardStepNo | null; steps: InwardStepView[]; plannedAt?: string; doneAt?: string; hold?: InwardStepRow }
const addHours = (iso: string, h: number) => new Date(Date.parse(iso) + h * 3_600_000).toISOString();

/**
 * Step 1's TAT starts when the entry was made (created_at). 2026-12-22: the form's Date field was
 * replaced by Invoice Date, which can be days before the goods come — so it is not the clock.
 */
export const inwardClockStart = (e: Pick<InwardEntry, 'created_at'>): string => new Date(e.created_at).toISOString();

/** Steps in order: done ones, then the first not-done step = current, the rest waiting. */
export function deriveInwardFlow(e: Pick<InwardEntry, 'created_at'>, rows: InwardStepRow[]): InwardFlow {
  const by = new Map(rows.map(r => [r.step_no, r]));
  const steps: InwardStepView[] = [];
  let prevDone = inwardClockStart(e);
  let current: InwardStepNo | null = null;
  let plannedAt: string | undefined;
  for (const def of INWARD_STEPS) {
    if (current !== null) { steps.push({ def, state: 'upcoming', row: by.get(def.no) }); continue; }
    const r = by.get(def.no);
    const planned = addHours(prevDone, def.tatHours + (r?.paused_min || 0) / 60);
    if (r && r.status === 'done' && r.done_at) { steps.push({ def, state: 'done', row: r, plannedAt: planned }); prevDone = r.done_at; continue; }
    current = def.no;
    plannedAt = planned;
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

/** The step "Undo last step" takes back: the last done one. */
export const lastInwardUndoStep = (flow: InwardFlow) => [...flow.steps].reverse().find(s => s.state === 'done');
/** Vehicle no. to show: the entry's, else the one given at Step 1 Yes. */
export const vehicleOf = (e: InwardEntry, rows: InwardStepRow[]) =>
  e.vehicle_number || rows.find(r => r.step_no === 1 && r.status === 'done')?.vehicle_number || '';

export interface InwardItem {
  e: InwardEntry;
  rows: InwardStepRow[];
  flow: InwardFlow;
  time: TimeState;
  vehicle: string;
  /** Past (resumed) holds, by step, oldest first — from hold_history. */
  holds: (HoldEntry & { step: number })[];
  /** Edit allowed: Step 1 not done yet. */
  editable: boolean;
}
export function buildInwardItems(entries: InwardEntry[], steps: InwardStepRow[], now: number): InwardItem[] {
  const by = new Map<string, InwardStepRow[]>();
  for (const r of steps) by.set(r.inward_id, [...(by.get(r.inward_id) || []), r]);
  return entries.filter(e => !e.deleted_at).map(e => {
    const rows = by.get(e.id) || [];
    const flow = deriveInwardFlow(e, rows);
    const holds = rows.flatMap(r => (r.hold_history ?? []).map(h => ({ ...h, step: r.step_no })))
      .sort((a, b) => Date.parse(a.hold_at || '') - Date.parse(b.hold_at || ''));
    return { e, rows, flow, time: inwardTimeState(flow, now), vehicle: vehicleOf(e, rows), holds, editable: flow.steps[0].state !== 'done' };
  });
}

// ── The entry form ──────────────────────────────────────────────────────────
export interface InwardInput {
  warehouse: string; partyName: string; materialName: string; invoiceNo: string; invoiceDate: string;
  quantity: string | number; packing: string; packingType: string;
  /** Used only when Packing is not a number — else Quantity × Packing (autoTotal). */
  totalQuantity: string | number;
  vehicleNumber?: string; remark?: string;
  /** New files picked in the form (a replacement on Edit). */
  files: Partial<Record<InwardFileField, File | null>>;
}
const isYmd = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const posNum = (v: string | number) => String(v).trim() !== '' && Number.isFinite(Number(v)) && Number(v) > 0;
/** Total Qty that will be saved: auto when Packing is a number, else what was typed. */
export const totalOf = (i: Pick<InwardInput, 'quantity' | 'packing' | 'totalQuantity'>) => autoTotal(i.quantity, i.packing) ?? Number(i.totalQuantity);

/** A picked file: right type, not too big ('' = fine). Photos are checked again after shrinking. */
export function inwardFileError(field: InwardFileField, f: File): string {
  const def = INWARD_FILES.find(x => x.key === field)!;
  const img = isImageFile(f);
  if (def.photo && !img) return `${def.label}: choose a photo.`;
  if (!img && !OK_TYPES.includes(f.type.toLowerCase())) return `${def.label}: only PDF or image files.`;
  if (!img && f.size > MAX_FILE_BYTES) return `${def.label}: the file is over 10 MB.`;
  return '';
}

/** Form field keys — the per-field errors (shown under each field) use these. */
export type InwardFieldKey = 'warehouse' | 'partyName' | 'materialName' | 'invoiceNo' | 'invoiceDate' | 'quantity' | 'packing'
  | 'packingType' | 'totalQuantity' | 'vehicleNumber' | InwardFileField;
export type InwardInputOpts = { productNames?: string[]; existing?: Partial<Record<InwardFileField, string | null>> };

/**
 * Every problem of the form, by field, in form order ({} = fine). `productNames` = the list for a strict
 * pick (left out on Edit when the material wasn't changed); `existing` = the saved file paths (Edit — a
 * file is then optional to re-pick).
 */
export function inwardFieldErrors(i: InwardInput, opts: InwardInputOpts = {}): Partial<Record<InwardFieldKey, string>> {
  const e: Partial<Record<InwardFieldKey, string>> = {};
  if (!(INWARD_WAREHOUSES as readonly string[]).includes(i.warehouse)) e.warehouse = 'Choose the warehouse.';
  if (!i.invoiceNo?.trim()) e.invoiceNo = 'Enter the invoice no.';
  if (!isYmd(i.invoiceDate)) e.invoiceDate = 'Enter the invoice date.';
  else if (i.invoiceDate > todayIST()) e.invoiceDate = 'The invoice date can’t be in the future.';
  if (!i.partyName?.trim()) e.partyName = 'Enter the party name.';
  if (!i.materialName?.trim()) e.materialName = 'Choose the material.';
  else if (opts.productNames?.length && !opts.productNames.includes(i.materialName)) e.materialName = 'Choose the material from the list.';
  if (!posNum(i.quantity)) e.quantity = 'Enter the quantity (more than 0).';
  if (!i.packing?.trim()) e.packing = 'Enter the packing.';
  if (!i.packingType?.trim()) e.packingType = 'Choose the packing type.';
  const total = totalOf(i);
  if (!e.quantity && (!Number.isFinite(total) || total <= 0)) e.totalQuantity = 'Enter the total quantity (more than 0).';
  const v = normVehicle(i.vehicleNumber);
  if (v && !VEHICLE_RE.test(v)) e.vehicleNumber = 'Letters and digits only, e.g. MH04AB1234.';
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
  warehouse: i.warehouse, party_name: i.partyName.trim(), material_name: i.materialName.trim(), invoice_no: i.invoiceNo.trim(),
  invoice_date: i.invoiceDate, quantity: Number(i.quantity), packing: i.packing.trim(), packing_type: i.packingType.trim(),
  total_quantity: totalOf(i), vehicle_number: normVehicle(i.vehicleNumber) || null, remark: t(i.remark),
});
const ENTRY_LOG_KEYS = ['warehouse', 'party_name', 'material_name', 'invoice_no', 'invoice_date', 'quantity', 'packing', 'packing_type',
  'total_quantity', 'vehicle_number', 'remark'] as const;
/** "10 × 180 = 1800 kg" (or "10 · total 500 kg" when Packing is not a number). */
export const qtyText = (e: Pick<InwardEntry, 'quantity' | 'packing' | 'total_quantity'>) =>
  packingNumber(e.packing) !== null ? `${e.quantity} × ${e.packing} = ${e.total_quantity} ${packingUnit(e.packing)}`
    : `${e.quantity} · total ${e.total_quantity} ${packingUnit(e.packing)}`;

const log = (no: string, label: string, action: 'insert' | 'update' | 'delete', before: Record<string, any> | null, after: Record<string, any> | null) =>
  logActivity({ module: 'godown_steps', recordId: no, recordLabel: label, action, before, after });

// ── Writing ─────────────────────────────────────────────────────────────────
const STALE_MSG = 'Someone else just updated this inward. The list has been refreshed — please check and try again.';

/** Fresh entry + its steps from the DB. */
async function fresh(id: string): Promise<{ e: InwardEntry; rows: InwardStepRow[]; flow: InwardFlow }> {
  const [e, r] = await Promise.all([
    supabase.from('bhiwandi_inward').select('*').eq('id', id).maybeSingle(),
    supabase.from('bhiwandi_inward_steps').select('*').eq('inward_id', id),
  ]);
  if (e.error) throw new Error(e.error.message);
  if (r.error) throw new Error(r.error.message);
  if (!e.data) throw new Error('This inward was not found. The list has been refreshed.');
  const entry = numbers(e.data as InwardEntry);
  if (entry.deleted_at) throw new Error(`Inward ${entry.inward_no} was deleted. The list has been refreshed.`);
  const rows = (r.data || []) as InwardStepRow[];
  return { e: entry, rows, flow: deriveInwardFlow(entry, rows) };
}

/** One entry for the Edit page: the row + whether it can still be edited (Step 1 not done). */
export async function loadInwardForEdit(id: string): Promise<{ e: InwardEntry; editable: boolean }> {
  const { e, flow } = await fresh(id);
  return { e, editable: flow.steps[0].state !== 'done' };
}

/** "+ New Inward": files first (folder = the new id), then the row. The DB gives the Inward No (IN-0001 …). */
export async function createInward(i: InwardInput, by: string, productNames?: string[]): Promise<InwardEntry> {
  if (!canAddInward(by)) throw new Error(INWARD_LOCKED_TIP);
  const err = inwardInputError(i, { productNames });
  if (err) throw new Error(err);
  const id = crypto.randomUUID();
  const paths = await uploadAll(id, i.files);
  // inward_no is replaced by the trigger with the next number from id_counters.
  const { data, error } = await supabase.from('bhiwandi_inward')
    .insert({ id, inward_no: 'NEW', ...entryCols(i), ...paths, coa_file: paths.coa_file ?? null, created_by: by }).select('*').single();
  if (error) { await removeFiles(Object.values(paths)); throw new Error(error.message); }
  const e = numbers(data as InwardEntry);
  void log(e.inward_no, `Inward ${e.inward_no} — created (${e.material_name}, ${qtyText(e)}, ${e.warehouse}, from ${e.party_name}, invoice ${e.invoice_no}) by ${shortActor(by)}`, 'insert',
    null, {
      ...Object.fromEntries(ENTRY_LOG_KEYS.filter(k => e[k] != null && e[k] !== '').map(k => [k, e[k]])),
      files: INWARD_FILES.filter(d => e[d.key]).map(d => d.label).join(', '),
    });
  return e;
}

/** Edit — only while Step 1 is not done. A picked file replaces the saved one (the old file stays in storage). */
export async function editInward(id: string, i: InwardInput, by: string, productNames?: string[]) {
  if (!canAddInward(by)) throw new Error(INWARD_LOCKED_TIP);
  const { e, flow } = await fresh(id);
  const err = inwardInputError(i, { productNames, existing: e });
  if (err) throw new Error(err);
  if (flow.steps[0].state === 'done') throw new Error(`Inward ${e.inward_no} can no longer be edited — Step 1 is done.`);
  const cols = entryCols(i);
  const changed = ENTRY_LOG_KEYS.filter(k => String(e[k] ?? '') !== String(cols[k] ?? ''));
  const replaced = INWARD_FILES.filter(d => i.files[d.key]);
  if (!changed.length && !replaced.length) return;
  const paths = await uploadAll(id, i.files);
  const { data, error } = await supabase.from('bhiwandi_inward')
    .update({ ...cols, ...paths, updated_at: new Date().toISOString(), updated_by: by }).eq('id', id).select('id');
  if (error || !data?.length) { await removeFiles(Object.values(paths)); throw new Error(error?.message || STALE_MSG); }
  const what = [...changed, ...replaced.map(d => `${d.label} ${e[d.key] ? 'replaced' : 'added'}`)];
  void log(e.inward_no, `Inward ${e.inward_no} — edited (${what.join(', ')}) by ${shortActor(by)}`, 'update',
    { ...Object.fromEntries(changed.map(k => [k, e[k]])), ...Object.fromEntries(replaced.map(d => [d.key, e[d.key] || '—'])) },
    { ...Object.fromEntries(changed.map(k => [k, cols[k]])), ...Object.fromEntries(replaced.map(d => [d.key, paths[d.key]])) });
}

/** Step 1: Yes → done (vehicle no. required if the entry has none) · No → on hold at Step 1. */
export async function answerStep1(id: string, answer: 'yes' | 'no', opts: { by: string; vehicleNumber?: string; reason?: string }) {
  if (!canActInwardStep(opts.by, 1)) throw new Error(INWARD_LOCKED_TIP);
  const { e, flow } = await fresh(id);
  if (flow.state === 'hold') throw new Error(`Inward ${e.inward_no} is on hold — press Resume first.`);
  if (flow.current !== 1) throw new Error(STALE_MSG);
  const now = new Date().toISOString();
  if (answer === 'yes') {
    const v = e.vehicle_number ? null : normVehicle(opts.vehicleNumber);
    if (!e.vehicle_number && !v) throw new Error('Enter the vehicle number.');
    if (v && !VEHICLE_RE.test(v)) throw new Error('Vehicle number: letters and digits only, e.g. MH04AB1234.');
    const { error } = await supabase.from('bhiwandi_inward_steps').upsert({
      inward_id: id, step_no: 1, status: 'done', done_at: now, done_by: opts.by, vehicle_number: v || null,
    }, { onConflict: 'inward_id,step_no' });
    if (error) throw new Error(error.message);
    const veh = e.vehicle_number || v;
    void log(e.inward_no, `Inward ${e.inward_no} — Step 1 vehicle arrived (${veh}) by ${shortActor(opts.by)}`, 'update',
      { inward_step_1: 'pending' }, { inward_step_1: 'done', vehicle_number: veh });
    return;
  }
  const reason = opts.reason?.trim() || null;
  const { error } = await supabase.from('bhiwandi_inward_steps').upsert({
    inward_id: id, step_no: 1, hold_at: now, hold_by: opts.by, hold_reason: reason,
  }, { onConflict: 'inward_id,step_no' });
  if (error) throw new Error(error.message);
  void log(e.inward_no, `Inward ${e.inward_no} — Step 1 vehicle not arrived, on hold${reason ? ` (${reason})` : ''} by ${shortActor(opts.by)}`, 'update',
    { on_hold: false }, { on_hold: true, step: 1, ...(reason ? { reason } : {}) });
}

/** Steps 2–5: one Done click. Step 5 → the entry is Done. */
export async function completeInwardStep(id: string, stepNo: InwardStepNo, by: string) {
  if (stepNo === 1) throw new Error('Step 1 is answered with Yes / No.');
  if (!canActInwardStep(by, stepNo)) throw new Error(INWARD_LOCKED_TIP);
  const { e, flow } = await fresh(id);
  if (flow.state === 'hold') throw new Error(`Inward ${e.inward_no} is on hold — press Resume first.`);
  if (flow.current !== stepNo) throw new Error(STALE_MSG);
  const { error } = await supabase.from('bhiwandi_inward_steps').upsert({
    inward_id: id, step_no: stepNo, status: 'done', done_at: new Date().toISOString(), done_by: by,
  }, { onConflict: 'inward_id,step_no' });
  if (error) throw new Error(error.message);
  void log(e.inward_no, `Inward ${e.inward_no} — Step ${stepNo} ${inwardStepDef(stepNo).title} done by ${shortActor(by)}${stepNo === LAST_STEP ? ' (inward done)' : ''}`, 'update',
    { [`inward_step_${stepNo}`]: 'pending' }, { [`inward_step_${stepNo}`]: 'done' });
}

const fmtHeld = (ms: number) => { const m = Math.max(0, Math.round(ms / 60_000)); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}`; };

/** Resume: back at the same step (Step 1 asks again); the time on hold is added to that step's TAT. */
export async function resumeInward(id: string, by: string) {
  if (!canHoldInward(by)) throw new Error(INWARD_LOCKED_TIP);
  const { e, flow } = await fresh(id);
  const h = flow.hold;
  if (flow.state !== 'hold' || !h?.id || !h.hold_at || !flow.current) throw new Error(`Inward ${e.inward_no} is not on hold any more. The list has been refreshed.`);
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
  void log(e.inward_no, `Inward ${e.inward_no} — resumed at Step ${flow.current} (on hold ${fmtHeld(heldMs)}) by ${shortActor(by)}`, 'update',
    { on_hold: true, reason: h.hold_reason }, { on_hold: false, step: flow.current, held: fmtHeld(heldMs) });
}

/** Takes back the last done step (it goes back to pending). */
export async function undoLastInwardStep(id: string, expectedStep: number, by: string) {
  const { e, flow } = await fresh(id);
  if (flow.state === 'hold') throw new Error(`Inward ${e.inward_no} is on hold — press Resume first.`);
  const target = lastInwardUndoStep(flow);
  if (!target?.row?.id) throw new Error('Nothing to undo on this inward.');
  if (target.def.no !== expectedStep) throw new Error(STALE_MSG);
  if (!canActInwardStep(by, target.def.no)) throw new Error(INWARD_LOCKED_TIP);
  const { data, error } = await supabase.from('bhiwandi_inward_steps')
    .update({ status: 'pending', done_at: null, done_by: null, vehicle_number: null, remark: null })
    .eq('id', target.row.id).eq('status', 'done').select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error(STALE_MSG);
  // The step that was current before this undo starts afresh when reached again: no old pause.
  await supabase.from('bhiwandi_inward_steps').update({ paused_min: 0, paused_at: null }).eq('inward_id', id).gt('step_no', target.def.no).gt('paused_min', 0);
  void log(e.inward_no, `Inward ${e.inward_no} — Undo Step ${target.def.no} ${target.def.title} back to pending by ${shortActor(by)}`, 'update',
    { [`inward_step_${target.def.no}`]: 'done', ...(target.row.vehicle_number ? { vehicle_number: target.row.vehicle_number } : {}) },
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
