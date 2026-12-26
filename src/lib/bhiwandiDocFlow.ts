// Bhiwandi → "Documentation" tab (2026-12-21): the LR HARD COPY going from the
// Bhiwandi godown to the main office, 3 steps per DO. Its own table
// bhiwandi_doc_steps (supabase/migrations/20261221180000_bhiwandi_doc_steps.sql);
// it only READS godown_steps / stock_movements and never changes Outward.
//
// Which DOs: every DO on the Outward board (same date rule + ZZ TEST, removed
// DOs hidden) whose LR step is done with an LR file — Outward Step 13, or the old
// Step 12 of DOs finished before 2026-12-19 (legacyLrDone). Self Pickup DOs have
// no LR step, so they never come in. A DO needs no row to enter: Step 1 is
// "current" as soon as the LR is done (TAT from the LR upload time).
//
// Rows are written only when a step is done. A done row counts only if it was
// done AFTER the DO's current LR upload and belongs to one of the DO's current
// stock_movements lines — so when Outward Step 13 is undone and done again, the
// DO is back at Step 1 even if clearing its rows had failed, and a NEW DO that
// reuses an old DO number never inherits the old DO's steps.

import { supabase } from './supabase';
import { fetchAllRows } from './fetchAll';
import { logActivity } from './activityLog';
import { fmtIST } from './utils';
import { ADMIN_EMAILS } from '../store';
import { splitActor } from './loginPerson';
import {
  DUE_SOON_MS, S_LR, showNo, isSelfPickupDO, legacyLrDone,
  type BhiwandiDO, type GodownStepRow, type HoldEntry, type TimeState,
} from './bhiwandiFlow';

// ── The steps — ONE place to change names, who can act, TATs and fields ─────
export type DocStepNo = 1 | 2 | 3;
/** Inputs a step asks for (the drawer / bulk forms show them by step, DocStepForm). */
export type DocField = 'sent_date' | 'medium' | 'courier_name' | 'docket_no' | 'vehicle_number' | 'porter_name' | 'other_details' | 'hand_person' | 'received_by' | 'received_date';
export interface DocStepDef {
  no: DocStepNo;
  title: string;
  /** Pill / tile name: "Step N <short>". */
  short: string;
  /** Logins (lower-case emails) that can click this step and undo it. */
  actors: string[];
  /** Turnaround from the previous step's done time (Step 1: from the Outward LR upload, or go-live). */
  tatHours: number;
  fields: DocField[];
  /** The step's button. */
  button: string;
  /** Bulk button for this step (tick several DOs, one form) — only steps that have one. */
  bulkButton?: string;
}
// 2026-12-22 (user): who can act on each step. Steps 1–2 at the godown (bhiwandi@ —
// Kiran More / Sunny Taware via the PIN screen), Step 3 at the Mumbai office (mum@);
// admins mis@ + shishir@ can do every step. Undo = the actors of the step being undone.
// The DB enforces the SAME lists (trigger bhiwandi_doc_steps_guard_actors, migration
// 20261222100000) — change both together.
const DOC_ADMINS = ['mis@himalayaterpene.com', 'shishir@himalayaterpene.com'];
const GODOWN = ['bhiwandi@himalayaterpene.com', ...DOC_ADMINS];
const OFFICE = ['mum@himalayaterpene.com', ...DOC_ADMINS];
/** Put on hold / Resume. */
export const DOC_HOLD_ACTORS = ['bhiwandi@himalayaterpene.com', 'mum@himalayaterpene.com', ...DOC_ADMINS];
export const DOC_STEPS: DocStepDef[] = [
  // 2026-12-26 (user): TATs are Step 1 = 3 days, Step 2 = 1 hour, Step 3 = 2 days (were 24h / 24h / 48h).
  // Inward Steps 6–8 take their TAT from here too (same as Outward Documentation, user rule 2026-12-25).
  // 2026-12-25 (user): renamed from "Hard copy sent to office" / tile "Sent". Inward Step 6 has its own title.
  { no: 1, title: 'LR hard copy sent to office', short: 'LR hard copy sent', actors: GODOWN, tatHours: 72,
    fields: ['sent_date'], button: 'Done', bulkButton: 'Mark sent' },
  // 2026-12-25 (user): renamed from "Sent through". Inward Step 7 keeps "Sent through" (its own title).
  { no: 2, title: 'LR sent through', short: 'LR sent through', actors: GODOWN, tatHours: 1,
    fields: ['medium', 'courier_name', 'docket_no', 'vehicle_number', 'porter_name', 'other_details', 'hand_person'], button: 'Done', bulkButton: 'LR sent through' },
  { no: 3, title: 'LR original received', short: 'Received', actors: OFFICE, tatHours: 48,
    fields: ['received_by', 'received_date'], button: 'Done' },
];
/** "bhiwandi@ / mum@" — who does a step, for the drawer's view-only text. */
export const docStepDoers = (stepNo: number) =>
  docStepDef(stepNo).actors.filter(e => !DOC_ADMINS.includes(e)).map(e => `${e.split('@')[0]}@`).join(' / ');
/** Vehicle number as saved: no spaces, capitals ("mh 04 ab 1234" → "MH04AB1234"). */
export const normVehicle = (v?: string | null) => (v || '').replace(/\s+/g, '').toUpperCase();
/** Step 2 "In hand" — who carried it. Add names here. */
export const DOC_HAND_PERSONS = ['Pradeep Waghare'];
/** Step 3 "Received by" (Mumbai office). Add names here. */
export const DOC_RECEIVERS = ['Samata'];
export type DocMedium = 'courier' | 'porter' | 'other' | 'in_hand';
export const DOC_MEDIUMS: { key: DocMedium; label: string }[] = [
  { key: 'courier', label: 'Courier' }, { key: 'porter', label: 'Porter' }, { key: 'other', label: 'Other' }, { key: 'in_hand', label: 'In hand' },
];
export const mediumLabel = (m?: string | null) => DOC_MEDIUMS.find(x => x.key === m)?.label ?? '';

export const docStepDef = (n: number) => DOC_STEPS.find(s => s.no === n)!;
// The write functions get `by` = actorLabel(): "bhiwandi@… (Kiran More)" for the shared
// login — the login part (splitActor) is what is checked (2026-12-21 fix).
const loginOnly = (who: string) => splitActor(who).email.trim().toLowerCase();
export const canActDocStep = (email: string | null | undefined, stepNo: number) =>
  !!email && !!docStepDef(stepNo)?.actors.map(e => e.toLowerCase()).includes(loginOnly(email));
export const DOC_LOCKED_TIP = 'Your login cannot update this Documentation step';
export const canHoldDoc = (email: string | null | undefined) => !!email && DOC_HOLD_ACTORS.includes(loginOnly(email));
export const DOC_HOLD_LOCKED = 'Only bhiwandi@, mum@, mis@ and shishir@ can put a DO on hold or resume it.';
/** Bulk Mark sent / LR sent through: the godown + admins (= Steps 1–2 actors). */
export const canBulkDoc = (email: string | null | undefined) => canActDocStep(email, 1) && canActDocStep(email, 2);
/**
 * Delete in the drawer (remove the DO from Documentation only) — admins only: ADMIN_EMAILS
 * (store), the same list as public.is_ticket_admin(), which the DB trigger checks too.
 */
export const canRemoveFromDocs = (email: string | null | undefined) => !!email && ADMIN_EMAILS.includes(loginOnly(email));
/** Today in India, YYYY-MM-DD (date fields can't be later). */
export const todayIST = () => fmtIST(new Date(), 'yyyy-MM-dd');
/** "21 Dec" for log lines / "21 Dec 26" for the drawer. */
export const fmtDocDate = (ymd?: string | null, withYear = false) =>
  ymd ? fmtIST(new Date(`${ymd}T12:00:00+05:30`), withYear ? 'd MMM yy' : 'd MMM') : '—';

// ── Rows ────────────────────────────────────────────────────────────────────
export interface DocStepRow {
  id?: string;
  movement_key: string;
  stock_movement_id: string | null;
  do_number: string | null;
  step_no: number;
  status: 'pending' | 'done';
  done_at: string | null;
  done_by: string | null;
  sent_date: string | null;       // Step 1, YYYY-MM-DD
  medium: DocMedium | null;       // Step 2
  courier_name: string | null;    // Step 2 Courier
  docket_no: string | null;       // Step 2 Courier (optional)
  porter_name: string | null;     // Step 2 Porter (optional)
  vehicle_number?: string | null; // Step 2 Porter (required since 2026-12-22; no spaces, capitals)
  other_details: string | null;   // Step 2 Other
  hand_person: string | null;     // Step 2 In hand
  received_by: string | null;     // Step 3
  received_date: string | null;   // Step 3, YYYY-MM-DD
  remark: string | null;
  // 2026-12-21: Delete (admins) — set on the DO's Step 1 row. Counts only for the current
  // documentation cycle (removed after the current LR upload), see removalOf.
  removed_at?: string | null;
  removed_by?: string | null;
  removed_reason?: string | null;
  // 2026-12-21: On hold — on the DO's current step row while held (cleared on Resume).
  hold_at?: string | null;
  hold_by?: string | null;
  hold_reason?: string | null;
  // TAT pause: minutes this step spent on hold (added on Resume) + when that was.
  paused_min?: number;
  paused_at?: string | null;
  // 2026-12-21: past holds of this step (Resume appends one), oldest first.
  hold_history?: HoldEntry[];
  created_at?: string;
}

export async function loadDocRows(): Promise<DocStepRow[]> {
  const { data, error } = await fetchAllRows<DocStepRow>(() => supabase.from('bhiwandi_doc_steps').select('*').order('id'));
  if (error) throw new Error(`bhiwandi_doc_steps: ${error.message}`);
  return data;
}

// ── Where a DO is ───────────────────────────────────────────────────────────
/** The DO's LR upload (Outward Step 13, or the old Step 12): when + file + LR no. undefined = not in Documentation. */
export interface LrStart { at: string; filePath: string; lrNumber?: string }
export function lrStartOf(rows: Pick<GodownStepRow, 'step_no' | 'status' | 'done_at' | 'file_path' | 'lr_number'>[]): LrStart | undefined {
  const s13 = rows.find(r => r.step_no === S_LR && r.status === 'done' && !!r.file_path && !!r.done_at);
  const r = s13 ?? rows.find(x => legacyLrDone(x as GodownStepRow) && !!x.done_at);
  return r ? { at: r.done_at!, filePath: r.file_path!, lrNumber: r.lr_number?.trim() || undefined } : undefined;
}

/** Done rows that belong to this round of the DO (see the header note). */
export function validDocRows(rows: DocStepRow[], lrAt: string, movementIds: string[]): DocStepRow[] {
  const from = Date.parse(lrAt);
  return rows.filter(r => r.status === 'done' && !!r.done_at && Date.parse(r.done_at) >= from
    && (!movementIds.length || !r.stock_movement_id || movementIds.includes(r.stock_movement_id)));
}

/** Resumed holds of THIS cycle (held after the current LR upload), by step, oldest first. */
export function holdsOf(rows: DocStepRow[], lrAt: string, movementIds: string[]): (HoldEntry & { step: number })[] {
  const from = Date.parse(lrAt);
  return rows
    .filter(r => !movementIds.length || !r.stock_movement_id || movementIds.includes(r.stock_movement_id))
    .flatMap(r => (r.hold_history ?? []).map(h => ({ ...h, step: r.step_no })))
    .filter(h => !!h.hold_at && Date.parse(h.hold_at) >= from)
    .sort((a, b) => Date.parse(a.hold_at!) - Date.parse(b.hold_at!));
}

/** The DO was removed from Documentation in THIS cycle (after its current LR upload) → that row, else undefined. */
export function removalOf(rows: DocStepRow[], lrAt: string, movementIds: string[]): DocStepRow | undefined {
  const from = Date.parse(lrAt);
  return rows.find(r => !!r.removed_at && Date.parse(r.removed_at) >= from
    && (!movementIds.length || !r.stock_movement_id || movementIds.includes(r.stock_movement_id)));
}

const sameDO = (r: DocStepRow, movementIds: string[]) => !movementIds.length || !r.stock_movement_id || movementIds.includes(r.stock_movement_id);
/** On hold in THIS cycle → the row holding it (the current step's row), else undefined. */
export function holdOf(rows: DocStepRow[], lrAt: string, movementIds: string[]): DocStepRow | undefined {
  const from = Date.parse(lrAt);
  return rows.find(r => !!r.hold_at && Date.parse(r.hold_at) >= from && sameDO(r, movementIds));
}
/** Minutes each step spent on hold in THIS cycle (its TAT is pushed back by them). */
export function pausedMinOf(rows: DocStepRow[], lrAt: string, movementIds: string[]): Partial<Record<number, number>> {
  const from = Date.parse(lrAt);
  const out: Partial<Record<number, number>> = {};
  for (const r of rows) if ((r.paused_min || 0) > 0 && !!r.paused_at && Date.parse(r.paused_at) >= from && sameDO(r, movementIds)) out[r.step_no] = r.paused_min!;
  return out;
}
/** Hold + paused minutes of one DO's rows in this cycle (deriveDocFlow's 3rd argument). */
export const docMetaOf = (rows: DocStepRow[], lrAt: string, movementIds: string[]) =>
  ({ hold: holdOf(rows, lrAt, movementIds), pausedMin: pausedMinOf(rows, lrAt, movementIds) });

export type DocStepState = 'done' | 'current' | 'upcoming';
export interface DocStepView { def: DocStepDef; state: DocStepState; row?: DocStepRow; plannedAt?: string }
/** state 'hold' = on hold at `current` (no TAT running, never late). */
export interface DocFlow { state: 'open' | 'hold' | 'done'; current: DocStepNo | null; steps: DocStepView[]; plannedAt?: string; doneAt?: string; hold?: DocStepRow }
const addHours = (iso: string, h: number) => new Date(Date.parse(iso) + h * 3_600_000).toISOString();

/**
 * 2026-12-21 (user): when the Documentation tab went live (Cloudflare build of 20a95b0
 * finished 09:20:31 UTC). DOs whose LR was uploaded BEFORE this start their Step 1 TAT
 * here, not at the old upload, so they don't open as late. LR uploads after it count
 * from their own time. (Only the TAT clock — which doc rows count still goes by the real
 * upload time, validDocRows.)
 */
export const DOC_GO_LIVE = '2026-12-21T14:50:31+05:30';
/** When Step 1's TAT starts: the LR upload, or DOC_GO_LIVE for LRs uploaded before it. */
export const docClockStart = (lrAt: string) =>
  Date.parse(lrAt) < Date.parse(DOC_GO_LIVE) ? new Date(DOC_GO_LIVE).toISOString() : lrAt;

/** Steps in order: done ones, then the first not-done step = current, the rest waiting. */
export function deriveDocFlow(lrAt: string, valid: DocStepRow[], meta: { hold?: DocStepRow; pausedMin?: Partial<Record<number, number>> } = {}): DocFlow {
  const by = new Map(valid.map(r => [r.step_no, r]));
  const steps: DocStepView[] = [];
  let prevDone = docClockStart(lrAt);
  let current: DocStepNo | null = null;
  let plannedAt: string | undefined;
  for (const def of DOC_STEPS) {
    // TAT + the minutes this step spent on hold (the timer is paused while on hold).
    const planned = addHours(prevDone, def.tatHours + (meta.pausedMin?.[def.no] ?? 0) / 60);
    if (current !== null) { steps.push({ def, state: 'upcoming' }); continue; }
    const r = by.get(def.no);
    if (r) { steps.push({ def, state: 'done', row: r, plannedAt: planned }); prevDone = r.done_at!; continue; }
    current = def.no;
    plannedAt = planned;
    steps.push({ def, state: 'current', plannedAt });
  }
  if (current === null) return { state: 'done', current: null, steps, doneAt: prevDone };
  if (meta.hold) return { state: 'hold', current, steps, plannedAt, hold: meta.hold };
  return { state: 'open', current, steps, plannedAt };
}

export function docTimeState(flow: DocFlow, now: number): TimeState {
  if (flow.state === 'done') return 'done';
  if (flow.state === 'hold') return 'hold';
  if (!flow.plannedAt) return 'none';
  const left = Date.parse(flow.plannedAt) - now;
  return left < 0 ? 'late' : left <= DUE_SOON_MS ? 'due_soon' : 'on_time';
}

/** The step "Undo last step" takes back: the last done one. */
export const lastDocUndoStep = (flow: DocFlow) => [...flow.steps].reverse().find(s => s.state === 'done');

/** Step 2 in words: "Courier DTDC · Docket 123", "Porter MH04AB1234 · Ramesh", "Other — by bus", "In hand — Pradeep Waghare", or ''. */
export function sentThroughText(r?: Pick<DocStepRow, 'medium' | 'courier_name' | 'docket_no' | 'vehicle_number' | 'porter_name' | 'other_details' | 'hand_person'> | null): string {
  if (!r?.medium) return '';
  switch (r.medium) {
    case 'courier': return [`Courier ${r.courier_name?.trim() || ''}`.trim(), r.docket_no?.trim() ? `Docket ${r.docket_no.trim()}` : ''].filter(Boolean).join(' · ');
    case 'porter': return ['Porter', [r.vehicle_number?.trim(), r.porter_name?.trim()].filter(Boolean).join(' · ')].filter(Boolean).join(' ');
    case 'other': return `Other — ${r.other_details?.trim() || ''}`;
    case 'in_hand': return `In hand — ${r.hand_person?.trim() || ''}`;
  }
  return '';
}

/** Done rows of this round, by step (1 = sent date, 2 = sent through, 3 = received). */
export interface DocItemBase {
  d: BhiwandiDO; lr: LrStart; flow: DocFlow; time: TimeState; done: Partial<Record<DocStepNo, DocStepRow>>;
  /** Past holds (resumed) of this LR cycle, by step, oldest first — from the rows' hold_history. */
  holds: (HoldEntry & { step: number })[];
  /** Removed from Documentation in this cycle (Delete) → the row with removed_* (only the admin "Removed" pill shows it). */
  removed?: DocStepRow;
}
/** Every DO that is in Documentation, with its flow. */
export function buildDocItems(dos: BhiwandiDO[], godownRows: GodownStepRow[], docRows: DocStepRow[], now: number): DocItemBase[] {
  const gBy = new Map<string, GodownStepRow[]>();
  for (const r of godownRows) gBy.set(r.movement_key, [...(gBy.get(r.movement_key) || []), r]);
  const dBy = new Map<string, DocStepRow[]>();
  for (const r of docRows) dBy.set(r.movement_key, [...(dBy.get(r.movement_key) || []), r]);
  const out: DocItemBase[] = [];
  for (const d of dos) {
    if (isSelfPickupDO(d)) continue;
    const lr = lrStartOf(gBy.get(d.key) || []);
    if (!lr) continue;
    // Removed from Documentation (Delete) in this cycle → tagged; only the admin "Removed" pill shows it.
    const removed = removalOf(dBy.get(d.key) || [], lr.at, d.movementIds);
    const valid = validDocRows(dBy.get(d.key) || [], lr.at, d.movementIds);
    const flow = deriveDocFlow(lr.at, valid, docMetaOf(dBy.get(d.key) || [], lr.at, d.movementIds));
    const done: DocItemBase['done'] = {};
    for (const s of flow.steps) if (s.state === 'done' && s.row) done[s.def.no] = s.row;
    out.push({ d, lr, flow, time: docTimeState(flow, now), done, removed, holds: holdsOf(dBy.get(d.key) || [], lr.at, d.movementIds) });
  }
  return out;
}

// ── Writing ─────────────────────────────────────────────────────────────────
const STALE_MSG = 'Someone else just updated this DO. The list has been refreshed — please check and try again.';
const HOLD_MSG = (d: BhiwandiDO) => `DO ${d.doNumber} is on hold — press Resume first.`;
export interface DocStepInput {
  sentDate?: string;                                   // Step 1
  medium?: DocMedium; courierName?: string; docketNo?: string; vehicleNumber?: string; porterName?: string; otherDetails?: string; handPerson?: string;   // Step 2
  receivedBy?: string; receivedDate?: string;          // Step 3
}
const isYmd = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

/**
 * A step's form rules (drawer + bulk). '' = fine, else the message to show.
 * sentDate = Step 1's sent date (Step 3's received date can't be before it).
 * handPersons = Step 2's In hand names; an empty list = the name is typed (Inward, sample to the factory).
 */
export function docStepError(stepNo: number, i: DocStepInput, sentDate?: string | null, handPersons: string[] = DOC_HAND_PERSONS): string {
  const today = todayIST();
  if (stepNo === 1) {
    if (!isYmd(i.sentDate)) return 'Enter the sent date.';
    if (i.sentDate! > today) return 'The sent date can’t be in the future.';
  }
  if (stepNo === 2) {
    if (!DOC_MEDIUMS.some(m => m.key === i.medium)) return 'Choose the medium: Courier, Porter, Other or In hand.';
    if (i.medium === 'courier' && !i.courierName?.trim()) return 'Enter the courier name.';
    if (i.medium === 'porter' && !normVehicle(i.vehicleNumber)) return 'Enter the vehicle number.';
    if (i.medium === 'porter' && !/^[A-Z0-9]{4,12}$/.test(normVehicle(i.vehicleNumber))) return 'Vehicle number: letters and digits only, e.g. MH04AB1234.';
    if (i.medium === 'other' && !i.otherDetails?.trim()) return 'Enter the details.';
    if (i.medium === 'in_hand' && !handPersons.length && !i.handPerson?.trim()) return 'Enter the name of the person who carried it.';
    if (i.medium === 'in_hand' && handPersons.length && !handPersons.includes(i.handPerson || '')) return 'Choose the person who carried it.';
  }
  if (stepNo === 3) {
    if (!DOC_RECEIVERS.includes(i.receivedBy || '')) return 'Choose who received it.';
    if (!isYmd(i.receivedDate)) return 'Enter the received date.';
    if (i.receivedDate! > today) return 'The received date can’t be in the future.';
    if (sentDate && i.receivedDate! < sentDate) return `The received date can’t be before the sent date (${fmtDocDate(sentDate, true)}).`;
  }
  return '';
}

/** Fresh state of one DO from the DB (LR upload + its valid doc rows). */
async function fresh(d: BhiwandiDO, allowRemoved = false): Promise<{ lr: LrStart; flow: DocFlow; removed?: DocStepRow; all: DocStepRow[] }> {
  const [g, r] = await Promise.all([
    supabase.from('godown_steps').select('step_no, status, done_at, file_path, lr_number, removed_at').eq('movement_key', d.key),
    supabase.from('bhiwandi_doc_steps').select('*').eq('movement_key', d.key),
  ]);
  if (g.error) throw new Error(g.error.message);
  if (r.error) throw new Error(r.error.message);
  if ((g.data || []).some((x: any) => x.removed_at)) throw new Error('This DO was removed from Bhiwandi. The list has been refreshed.');
  const lr = lrStartOf((g.data || []) as GodownStepRow[]);
  if (!lr) throw new Error(`Outward Step ${showNo(S_LR)} (LR upload) of DO ${d.doNumber} is not done any more — it left Documentation. The list has been refreshed.`);
  const all = (r.data || []) as DocStepRow[];
  const removed = removalOf(all, lr.at, d.movementIds);
  if (removed && !allowRemoved) throw new Error(`DO ${d.doNumber} was removed from Documentation. The list has been refreshed.`);
  const valid = validDocRows(all, lr.at, d.movementIds);
  return { lr, flow: deriveDocFlow(lr.at, valid, docMetaOf(all, lr.at, d.movementIds)), removed, all };
}

const log = (d: BhiwandiDO, label: string, before: Record<string, any>, after: Record<string, any>) =>
  logActivity({ module: 'godown_steps', recordId: d.doNumber, recordLabel: label, action: 'update', before, after });

/** Every data column, empty — a step writes only its own. */
const EMPTY_DATA = {
  sent_date: null, medium: null, courier_name: null, docket_no: null, vehicle_number: null, porter_name: null, other_details: null,
  hand_person: null, received_by: null, received_date: null, remark: null,
} as const;
/** The step's own columns from the form (trimmed; optional ones null when empty). Step 2's are also used by Inward Step 5. */
export function stepData(stepNo: DocStepNo, i: DocStepInput): Partial<DocStepRow> {
  const t = (s?: string) => s?.trim() || null;
  if (stepNo === 1) return { sent_date: i.sentDate! };
  if (stepNo === 2) return {
    medium: i.medium!,
    courier_name: i.medium === 'courier' ? t(i.courierName) : null,
    docket_no: i.medium === 'courier' ? t(i.docketNo) : null,
    vehicle_number: i.medium === 'porter' ? normVehicle(i.vehicleNumber) || null : null,
    porter_name: i.medium === 'porter' ? t(i.porterName) : null,
    other_details: i.medium === 'other' ? t(i.otherDetails) : null,
    hand_person: i.medium === 'in_hand' ? t(i.handPerson) : null,
  };
  return { received_by: t(i.receivedBy), received_date: i.receivedDate! };
}
/** History Log wording after "Documentation Step N — " (user's examples). */
function logText(stepNo: number, r: Partial<DocStepRow>): string {
  if (stepNo === 1) return `LR hard copy sent to office on ${fmtDocDate(r.sent_date)}`;
  if (stepNo === 2) {
    const m = mediumLabel(r.medium);
    const detail = r.medium === 'courier' ? [r.courier_name, r.docket_no ? `docket ${r.docket_no}` : ''].filter(Boolean).join(', ')
      : r.medium === 'porter' ? [r.vehicle_number, r.porter_name].filter(Boolean).join(', ') : r.medium === 'other' ? r.other_details || '' : r.hand_person || '';
    return `LR sent through ${m}${detail ? ` (${detail})` : ''}`;
  }
  return `LR original received by ${r.received_by} on ${fmtDocDate(r.received_date)}`;
}
/** The step's entries for the History Log before/after (only filled ones). */
const logFields = (r: Partial<DocStepRow>) => Object.fromEntries(
  (['sent_date', 'medium', 'courier_name', 'docket_no', 'vehicle_number', 'porter_name', 'other_details', 'hand_person', 'received_by', 'received_date'] as const)
    .filter(k => r[k]).map(k => [k, k === 'medium' ? mediumLabel(r[k]) : r[k]]));

/** One click on the DO's current Documentation step. Re-reads the DO first. */
export async function completeDocStep(d: BhiwandiDO, stepNo: DocStepNo, input: DocStepInput & { by: string }) {
  if (!canActDocStep(input.by, stepNo)) throw new Error(DOC_LOCKED_TIP);
  if (d.deleted) throw new Error('This DO was deleted from Stock Movements.');
  const pre = docStepError(stepNo, input);
  if (pre) throw new Error(pre);
  const { flow } = await fresh(d);
  if (flow.state === 'hold') throw new Error(HOLD_MSG(d));
  if (flow.current !== stepNo) throw new Error(STALE_MSG);
  if (stepNo === 3) { const e = docStepError(3, input, flow.steps[0].row?.sent_date); if (e) throw new Error(e); }
  const data = stepData(stepNo, input);
  const row = {
    movement_key: d.key, stock_movement_id: d.movementId ?? null, do_number: d.doNumber, step_no: stepNo,
    status: 'done' as const, done_at: new Date().toISOString(), done_by: input.by, ...EMPTY_DATA, ...data,
  };
  const { error } = await supabase.from('bhiwandi_doc_steps').upsert(row, { onConflict: 'movement_key,step_no' });
  if (error) throw new Error(error.message);
  void log(d, `Documentation Step ${stepNo} — ${logText(stepNo, data)} for DO ${d.doNumber}`,
    { [`doc_step_${stepNo}`]: 'pending' }, { [`doc_step_${stepNo}`]: 'done', ...logFields(data) });
}

/** One step for several DOs at once (one courier / person carries many LRs). Each DO is saved and logged on its own. */
export async function bulkCompleteDocStep(dos: BhiwandiDO[], stepNo: DocStepNo, input: DocStepInput & { by: string }): Promise<{ ok: string[]; failed: { doNumber: string; message: string }[] }> {
  if (!canBulkDoc(input.by) || !docStepDef(stepNo).bulkButton) throw new Error('Only bhiwandi@, mis@ and shishir@ can do the bulk steps.');
  const e = docStepError(stepNo, input);
  if (e) throw new Error(e);
  const ok: string[] = [];
  const failed: { doNumber: string; message: string }[] = [];
  for (const d of dos) {
    try { await completeDocStep(d, stepNo, input); ok.push(d.doNumber); }
    catch (err: any) { failed.push({ doNumber: d.doNumber, message: err?.message || 'could not save' }); }
  }
  return { ok, failed };
}

const RESET = { status: 'pending' as const, done_at: null, done_by: null, ...EMPTY_DATA };

/** Takes back the DO's last done Documentation step (it goes back to pending). */
export async function undoLastDocStep(d: BhiwandiDO, expectedStep: number, by: string) {
  const { flow } = await fresh(d);
  if (flow.state === 'hold') throw new Error(HOLD_MSG(d));
  const target = lastDocUndoStep(flow);
  if (!target?.row?.id) throw new Error('Nothing to undo on this DO.');
  if (target.def.no !== expectedStep) throw new Error(STALE_MSG);
  if (!canActDocStep(by, target.def.no)) throw new Error(DOC_LOCKED_TIP);
  const { data, error } = await supabase.from('bhiwandi_doc_steps').update(RESET).eq('id', target.row.id).eq('status', 'done').select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error(STALE_MSG);
  // The step that was current before this undo starts afresh when reached again: no old pause.
  await supabase.from('bhiwandi_doc_steps').update({ paused_min: 0, paused_at: null }).eq('movement_key', d.key).gt('step_no', target.def.no).gt('paused_min', 0);
  void log(d, `Documentation Undo Step ${target.def.no} — ${target.def.title} back to pending for DO ${d.doNumber}`,
    { [`doc_step_${target.def.no}`]: 'done', ...logFields(target.row) },
    { [`doc_step_${target.def.no}`]: 'pending' });
}

/**
 * Outward Step 13 (the LR upload) was undone → the DO leaves Documentation: all
 * its done doc steps go back to pending (rows kept). When Step 13 is done again
 * it comes back at Step 1. Returns how many steps were cleared.
 */
export async function clearDocSteps(d: Pick<BhiwandiDO, 'key' | 'doNumber'>, why = `Outward Step ${showNo(S_LR)} undone`): Promise<number> {
  const { data, error } = await supabase.from('bhiwandi_doc_steps').update(RESET)
    .eq('movement_key', d.key).eq('status', 'done').select('step_no');
  if (error) throw new Error(error.message);
  const steps = (data || []).map((r: any) => Number(r.step_no)).sort();
  // A new LR upload starts a fresh cycle: no hold, no paused time (also ignored by cycle time anyway).
  await supabase.from('bhiwandi_doc_steps').update({ hold_at: null, hold_by: null, hold_reason: null, paused_min: 0, paused_at: null }).eq('movement_key', d.key);
  void log(d as BhiwandiDO, `Documentation cleared for DO ${d.doNumber} — ${why}`,
    { in_documentation: true, ...(steps.length ? { doc_steps_done: steps.join(', ') } : {}) },
    { in_documentation: false, ...(steps.length ? { doc_steps_done: 'none' } : {}) });
  return steps.length;
}

/**
 * Delete in the drawer (admins only): removes the DO from the Documentation tab ONLY —
 * never the DO, stock_movements, the Outward steps, the LR file or the Dispatch entry.
 * Soft delete: removed_* on the DO's Step 1 row (inserted as 'pending' if the DO had no
 * row yet; an existing row keeps its status and data). A new LR upload (Outward Step 13
 * undone and done again) starts a fresh cycle, so the DO comes back at Step 1.
 */
export async function removeFromDocumentation(d: BhiwandiDO, opts: { by: string; reason?: string }) {
  if (!canRemoveFromDocs(opts.by)) throw new Error('Only admins can remove a DO from Documentation.');
  await fresh(d);   // still in Documentation, not removed already (else a refresh message)
  const reason = opts.reason?.trim() || null;
  const { error } = await supabase.from('bhiwandi_doc_steps').upsert({
    movement_key: d.key, stock_movement_id: d.movementId ?? null, do_number: d.doNumber, step_no: 1,
    removed_at: new Date().toISOString(), removed_by: opts.by, removed_reason: reason,
  }, { onConflict: 'movement_key,step_no' });
  if (error) throw new Error(error.message);
  void log(d, `Documentation — DO ${d.doNumber} removed by ${opts.by}`,
    { in_documentation: true }, { in_documentation: false, ...(reason ? { reason } : {}) });
}

/**
 * Restore (admins): puts a removed DO back in Documentation. Not on screen since the
 * "Removed" pill was dropped (2026-12-21) — kept so it can be brought back. Only the
 * removed_* marks are cleared — its steps were never changed, so it comes back at the
 * step it was on.
 */
export async function restoreToDocumentation(d: BhiwandiDO, opts: { by: string }) {
  if (!canRemoveFromDocs(opts.by)) throw new Error('Only admins can restore a DO to Documentation.');
  const { flow, removed } = await fresh(d, true);
  if (!removed?.id) throw new Error(`DO ${d.doNumber} is not removed any more. The list has been refreshed.`);
  const { data, error } = await supabase.from('bhiwandi_doc_steps')
    .update({ removed_at: null, removed_by: null, removed_reason: null })
    .eq('id', removed.id).not('removed_at', 'is', null).select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error(`DO ${d.doNumber} is not removed any more. The list has been refreshed.`);
  const at = flow.state === 'done' ? 'Done' : `Step ${flow.current} ${docStepDef(flow.current!).title}`;
  void log(d, `Documentation — DO ${d.doNumber} restored by ${opts.by} (back at ${at})`,
    { in_documentation: false, removed_by: removed.removed_by, removed_at: removed.removed_at, ...(removed.removed_reason ? { reason: removed.removed_reason } : {}) },
    { in_documentation: true, back_at: at });
}

const fmtHeld = (ms: number) => { const m = Math.max(0, Math.round(ms / 60_000)); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}`; };

/**
 * Put on hold (same logins as the step): the DO waits at its current step, its TAT timer is
 * paused and it is never late. Saved on the current step's row (inserted 'pending' if new).
 */
export async function holdDoc(d: BhiwandiDO, opts: { by: string; reason: string }) {
  const reason = opts.reason?.trim();
  if (!reason) throw new Error('Enter the reason for the hold.');
  if (d.deleted) throw new Error('This DO was deleted from Stock Movements.');
  const { flow } = await fresh(d);
  if (flow.state === 'hold') throw new Error(`DO ${d.doNumber} is already on hold. The list has been refreshed.`);
  if (flow.state !== 'open' || !flow.current) throw new Error(`DO ${d.doNumber} is done — nothing to hold.`);
  if (!canHoldDoc(opts.by)) throw new Error(DOC_HOLD_LOCKED);
  const { error } = await supabase.from('bhiwandi_doc_steps').upsert({
    movement_key: d.key, stock_movement_id: d.movementId ?? null, do_number: d.doNumber, step_no: flow.current,
    hold_at: new Date().toISOString(), hold_by: opts.by, hold_reason: reason,
  }, { onConflict: 'movement_key,step_no' });
  if (error) throw new Error(error.message);
  void log(d, `Documentation — DO ${d.doNumber} put on hold at Step ${flow.current} ${docStepDef(flow.current).title} (${reason})`,
    { on_hold: false }, { on_hold: true, step: flow.current, reason });
}

/** Resume: back at the same step; the time on hold is added to that step's TAT (paused). */
export async function resumeDoc(d: BhiwandiDO, opts: { by: string }) {
  const { lr, flow, all } = await fresh(d);
  const h = flow.hold;
  if (flow.state !== 'hold' || !h?.hold_at || !flow.current) throw new Error(`DO ${d.doNumber} is not on hold any more. The list has been refreshed.`);
  if (!canHoldDoc(opts.by)) throw new Error(DOC_HOLD_LOCKED);
  const now = new Date();
  const heldMs = now.getTime() - Date.parse(h.hold_at);
  const row = all.find(r => r.id === h.id) ?? h;
  // Earlier pauses of this step in this cycle are kept; this one is added on top.
  const prev = pausedMinOf([row], lr.at, d.movementIds)[row.step_no] ?? 0;
  // 2026-12-21: the hold + who resumed it are kept on the row (hold_history) before hold_* are cleared.
  const entry: HoldEntry = { hold_by: h.hold_by ?? null, hold_at: h.hold_at, reason: h.hold_reason ?? null, resumed_by: opts.by, resumed_at: now.toISOString() };
  const { data, error } = await supabase.from('bhiwandi_doc_steps').update({
    hold_at: null, hold_by: null, hold_reason: null,
    paused_min: prev + Math.round(heldMs / 60_000), paused_at: now.toISOString(),
    hold_history: [...(row.hold_history ?? []), entry],
  }).eq('id', h.id!).not('hold_at', 'is', null).select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error(`DO ${d.doNumber} is not on hold any more. The list has been refreshed.`);
  void log(d, `Documentation — DO ${d.doNumber} resumed at Step ${flow.current} ${docStepDef(flow.current).title} (on hold ${fmtHeld(heldMs)})`,
    { on_hold: true, reason: h.hold_reason, held_by: h.hold_by }, { on_hold: false, step: flow.current, held: fmtHeld(heldMs) });
}
