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
import { DUE_SOON_MS, type HoldEntry, type TimeState } from './bhiwandiFlow';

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

// ── Rows ────────────────────────────────────────────────────────────────────
export interface InwardEntry {
  id: string;
  inward_no: string;
  inward_date: string;            // YYYY-MM-DD
  coming_from: string;
  product_name: string;
  lot_no: string | null;
  qty: number;
  transporter: string | null;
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
  return { entries: e.data.map(x => ({ ...x, qty: Number(x.qty) })), steps: s.data };
}

// ── Where an entry is ───────────────────────────────────────────────────────
export type InwardStepState = 'done' | 'current' | 'upcoming';
export interface InwardStepView { def: InwardStepDef; state: InwardStepState; row?: InwardStepRow; plannedAt?: string }
/** state 'hold' = on hold at `current` (TAT paused, never late). */
export interface InwardFlow { state: 'open' | 'hold' | 'done'; current: InwardStepNo | null; steps: InwardStepView[]; plannedAt?: string; doneAt?: string; hold?: InwardStepRow }
const addHours = (iso: string, h: number) => new Date(Date.parse(iso) + h * 3_600_000).toISOString();

/** Step 1's TAT starts at 00:00 IST of the entry's Date, or when it was created if that is later. */
export function inwardClockStart(e: Pick<InwardEntry, 'inward_date' | 'created_at'>): string {
  const day = Date.parse(`${e.inward_date}T00:00:00+05:30`);
  const made = Date.parse(e.created_at);
  return new Date(Number.isNaN(made) ? day : Math.max(day, made)).toISOString();
}

/** Steps in order: done ones, then the first not-done step = current, the rest waiting. */
export function deriveInwardFlow(e: Pick<InwardEntry, 'inward_date' | 'created_at'>, rows: InwardStepRow[]): InwardFlow {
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
  inwardDate: string; comingFrom: string; productName: string; lotNo?: string; qty: string | number;
  transporter?: string; vehicleNumber?: string; remark?: string;
}
const isYmd = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
/** '' = fine, else the message. `productNames` = the master list (strict pick), when known. */
export function inwardInputError(i: InwardInput, productNames?: string[]): string {
  if (!isYmd(i.inwardDate)) return 'Enter the date.';
  if (!i.comingFrom?.trim()) return 'Enter where it is coming from (supplier / warehouse).';
  if (!i.productName?.trim()) return 'Choose the product.';
  if (productNames && productNames.length && !productNames.includes(i.productName)) return 'Choose the product from the list.';
  const q = Number(i.qty);
  if (String(i.qty).trim() === '' || !Number.isFinite(q) || q <= 0) return 'Enter the no. of barrels / qty (more than 0).';
  const v = normVehicle(i.vehicleNumber);
  if (v && !VEHICLE_RE.test(v)) return 'Vehicle number: letters and digits only, e.g. MH04AB1234.';
  return '';
}
const t = (s?: string) => s?.trim() || null;
const entryCols = (i: InwardInput) => ({
  inward_date: i.inwardDate, coming_from: i.comingFrom.trim(), product_name: i.productName.trim(), lot_no: t(i.lotNo),
  qty: Number(i.qty), transporter: t(i.transporter), vehicle_number: normVehicle(i.vehicleNumber) || null, remark: t(i.remark),
});
const ENTRY_LOG_KEYS = ['inward_date', 'coming_from', 'product_name', 'lot_no', 'qty', 'transporter', 'vehicle_number', 'remark'] as const;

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
  const entry = { ...(e.data as InwardEntry), qty: Number((e.data as any).qty) };
  if (entry.deleted_at) throw new Error(`Inward ${entry.inward_no} was deleted. The list has been refreshed.`);
  const rows = (r.data || []) as InwardStepRow[];
  return { e: entry, rows, flow: deriveInwardFlow(entry, rows) };
}

/** "+ New Inward". The DB gives the Inward No (IN-0001 …). */
export async function createInward(i: InwardInput, by: string, productNames?: string[]): Promise<InwardEntry> {
  if (!canAddInward(by)) throw new Error(INWARD_LOCKED_TIP);
  const err = inwardInputError(i, productNames);
  if (err) throw new Error(err);
  const cols = entryCols(i);
  // inward_no is replaced by the trigger with the next number from id_counters.
  const { data, error } = await supabase.from('bhiwandi_inward').insert({ inward_no: 'NEW', ...cols, created_by: by }).select('*').single();
  if (error) throw new Error(error.message);
  const e = { ...(data as InwardEntry), qty: Number((data as any).qty) };
  void log(e.inward_no, `Inward ${e.inward_no} — created (${e.product_name}, ${e.qty} from ${e.coming_from}) by ${shortActor(by)}`, 'insert',
    null, Object.fromEntries(ENTRY_LOG_KEYS.filter(k => e[k] != null && e[k] !== '').map(k => [k, e[k]])));
  return e;
}

/** Edit — only while Step 1 is not done. */
export async function editInward(id: string, i: InwardInput, by: string, productNames?: string[]) {
  if (!canAddInward(by)) throw new Error(INWARD_LOCKED_TIP);
  const err = inwardInputError(i, productNames);
  if (err) throw new Error(err);
  const { e, flow } = await fresh(id);
  if (flow.steps[0].state === 'done') throw new Error(`Inward ${e.inward_no} can no longer be edited — Step 1 is done.`);
  const cols = entryCols(i);
  const changed = ENTRY_LOG_KEYS.filter(k => String(e[k] ?? '') !== String(cols[k] ?? ''));
  if (!changed.length) return;
  const { error } = await supabase.from('bhiwandi_inward').update({ ...cols, updated_at: new Date().toISOString(), updated_by: by }).eq('id', id);
  if (error) throw new Error(error.message);
  void log(e.inward_no, `Inward ${e.inward_no} — edited (${changed.join(', ')}) by ${shortActor(by)}`, 'update',
    Object.fromEntries(changed.map(k => [k, e[k]])), Object.fromEntries(changed.map(k => [k, cols[k]])));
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
