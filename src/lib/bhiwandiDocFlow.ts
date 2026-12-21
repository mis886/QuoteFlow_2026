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
import {
  BHIWANDI_ACT_EMAILS, DUE_SOON_MS, S_LR, isSelfPickupDO, legacyLrDone,
  type BhiwandiDO, type GodownStepRow, type TimeState,
} from './bhiwandiFlow';

// ── The steps — ONE place to change names, who can act, TATs and fields ─────
export type DocStepNo = 1 | 2 | 3;
/** Inputs a step asks for. sent_by / courier_name / docket_no / sent_date = Step 1's send form. */
export type DocField = 'sent_by' | 'courier_name' | 'docket_no' | 'sent_date' | 'remark';
export interface DocStepDef {
  no: DocStepNo;
  title: string;
  /** Tile / list short name. */
  short: string;
  /** Logins (lower-case emails) that can click this step and undo it. */
  actors: string[];
  /** Turnaround from the previous step's done time (Step 1: from the Outward LR upload). */
  tatHours: number;
  fields: DocField[];
  /** The step's button. */
  button: string;
  /** History Log wording: "Documentation Step N — <logText> for DO X". */
  logText: string;
}
// 2026-12-21 (user): placeholders — every Bhiwandi act login (incl. bhiwandi@) can do
// every step for now; the user assigns each step later by changing `actors` here.
const EVERYONE = BHIWANDI_ACT_EMAILS;
export const DOC_STEPS: DocStepDef[] = [
  { no: 1, title: 'Send LR hard copy to office', short: 'Send to office', actors: EVERYONE, tatHours: 24,
    fields: ['sent_by', 'courier_name', 'docket_no', 'sent_date'], button: 'Mark sent', logText: 'LR hard copy sent' },
  { no: 2, title: 'Received at office', short: 'Received', actors: EVERYONE, tatHours: 48,
    fields: [], button: 'Received', logText: 'LR hard copy received at office' },
  { no: 3, title: 'Filed / handed over', short: 'Filed', actors: EVERYONE, tatHours: 24,
    fields: ['remark'], button: 'Done', logText: 'LR hard copy filed / handed over' },
];
export const docStepDef = (n: number) => DOC_STEPS.find(s => s.no === n)!;
export const canActDocStep = (email: string | null | undefined, stepNo: number) =>
  !!email && !!docStepDef(stepNo)?.actors.map(e => e.toLowerCase()).includes(email.trim().toLowerCase());
/** Any doc step at all (shows the tick boxes / buttons). */
export const canActDocs = (email: string | null | undefined) => DOC_STEPS.some(s => canActDocStep(email, s.no));
export const DOC_LOCKED_TIP = 'Your login cannot update this Documentation step';

export const SENT_BY_LABEL: Record<SentBy, string> = { courier: 'Courier', hand: 'Hand' };
export type SentBy = 'courier' | 'hand';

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
  sent_by: SentBy | null;
  courier_name: string | null;
  docket_no: string | null;
  sent_date: string | null;       // YYYY-MM-DD
  remark: string | null;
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

export type DocStepState = 'done' | 'current' | 'upcoming';
export interface DocStepView { def: DocStepDef; state: DocStepState; row?: DocStepRow; plannedAt?: string }
export interface DocFlow { state: 'open' | 'done'; current: DocStepNo | null; steps: DocStepView[]; plannedAt?: string; doneAt?: string }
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
export function deriveDocFlow(lrAt: string, valid: DocStepRow[]): DocFlow {
  const by = new Map(valid.map(r => [r.step_no, r]));
  const steps: DocStepView[] = [];
  let prevDone = docClockStart(lrAt);
  let current: DocStepNo | null = null;
  let plannedAt: string | undefined;
  for (const def of DOC_STEPS) {
    const planned = addHours(prevDone, def.tatHours);
    if (current !== null) { steps.push({ def, state: 'upcoming' }); continue; }
    const r = by.get(def.no);
    if (r) { steps.push({ def, state: 'done', row: r, plannedAt: planned }); prevDone = r.done_at!; continue; }
    current = def.no;
    plannedAt = planned;
    steps.push({ def, state: 'current', plannedAt });
  }
  if (current === null) return { state: 'done', current: null, steps, doneAt: prevDone };
  return { state: 'open', current, steps, plannedAt };
}

export function docTimeState(flow: DocFlow, now: number): TimeState {
  if (flow.state === 'done') return 'done';
  if (!flow.plannedAt) return 'none';
  const left = Date.parse(flow.plannedAt) - now;
  return left < 0 ? 'late' : left <= DUE_SOON_MS ? 'due_soon' : 'on_time';
}

/** The step "Undo last step" takes back: the last done one. */
export const lastDocUndoStep = (flow: DocFlow) => [...flow.steps].reverse().find(s => s.state === 'done');

/** Step 1's send details for the list: "DTDC · 12345", "By hand", or ''. */
export function courierText(r?: DocStepRow | null): string {
  if (!r?.sent_by) return '';
  if (r.sent_by === 'hand') return 'By hand';
  return [r.courier_name?.trim(), r.docket_no?.trim()].filter(Boolean).join(' · ');
}

export interface DocItemBase { d: BhiwandiDO; lr: LrStart; flow: DocFlow; time: TimeState; sent?: DocStepRow }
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
    const valid = validDocRows(dBy.get(d.key) || [], lr.at, d.movementIds);
    const flow = deriveDocFlow(lr.at, valid);
    out.push({ d, lr, flow, time: docTimeState(flow, now), sent: valid.find(r => r.step_no === 1) });
  }
  return out;
}

// ── Writing ─────────────────────────────────────────────────────────────────
const STALE_MSG = 'Someone else just updated this DO. The list has been refreshed — please check and try again.';
export interface DocStepInput { sentBy?: SentBy; courierName?: string; docketNo?: string; sentDate?: string; remark?: string }

/** Step 1 form rules (drawer + bulk). '' = fine, else the message to show. */
export function sendFormError(i: DocStepInput): string {
  if (i.sentBy !== 'courier' && i.sentBy !== 'hand') return 'Choose how it was sent: Courier or Hand.';
  if (i.sentBy === 'courier' && !i.courierName?.trim()) return 'Enter the courier name.';
  if (i.sentBy === 'courier' && !i.docketNo?.trim()) return 'Enter the docket number.';
  if (!i.sentDate || !/^\d{4}-\d{2}-\d{2}$/.test(i.sentDate)) return 'Enter the sent date.';
  return '';
}

/** Fresh state of one DO from the DB (LR upload + its valid doc rows). */
async function fresh(d: BhiwandiDO): Promise<{ lr: LrStart; flow: DocFlow; valid: DocStepRow[]; all: DocStepRow[] }> {
  const [g, r] = await Promise.all([
    supabase.from('godown_steps').select('step_no, status, done_at, file_path, lr_number, removed_at').eq('movement_key', d.key),
    supabase.from('bhiwandi_doc_steps').select('*').eq('movement_key', d.key),
  ]);
  if (g.error) throw new Error(g.error.message);
  if (r.error) throw new Error(r.error.message);
  if ((g.data || []).some((x: any) => x.removed_at)) throw new Error('This DO was removed from Bhiwandi. The list has been refreshed.');
  const lr = lrStartOf((g.data || []) as GodownStepRow[]);
  if (!lr) throw new Error(`Outward Step ${S_LR} (LR upload) of DO ${d.doNumber} is not done any more — it left Documentation. The list has been refreshed.`);
  const all = (r.data || []) as DocStepRow[];
  const valid = validDocRows(all, lr.at, d.movementIds);
  return { lr, flow: deriveDocFlow(lr.at, valid), valid, all };
}

const log = (d: BhiwandiDO, label: string, before: Record<string, any>, after: Record<string, any>) =>
  logActivity({ module: 'godown_steps', recordId: d.doNumber, recordLabel: label, action: 'update', before, after });

/** Detail in brackets for the Step 1 log line: "(DTDC, docket 12345)" / "(by hand)". */
const sentDetail = (i: DocStepInput) => i.sentBy === 'hand' ? ' (by hand)' : ` (${i.courierName!.trim()}, docket ${i.docketNo!.trim()})`;

/** One click on the DO's current Documentation step. Re-reads the DO first. */
export async function completeDocStep(d: BhiwandiDO, stepNo: DocStepNo, input: DocStepInput & { by: string }) {
  if (!canActDocStep(input.by, stepNo)) throw new Error(DOC_LOCKED_TIP);
  if (d.deleted) throw new Error('This DO was deleted from Stock Movements.');
  if (stepNo === 1) { const e = sendFormError(input); if (e) throw new Error(e); }
  const { flow } = await fresh(d);
  if (flow.current !== stepNo) throw new Error(STALE_MSG);
  const step1 = stepNo === 1;
  const courier = step1 && input.sentBy === 'courier';
  const row: Omit<DocStepRow, 'id' | 'created_at'> = {
    movement_key: d.key, stock_movement_id: d.movementId ?? null, do_number: d.doNumber, step_no: stepNo,
    status: 'done', done_at: new Date().toISOString(), done_by: input.by,
    sent_by: step1 ? input.sentBy! : null,
    courier_name: courier ? input.courierName!.trim() : null,
    docket_no: courier ? input.docketNo!.trim() : null,
    sent_date: step1 ? input.sentDate! : null,
    remark: input.remark?.trim() || null,
  };
  const { error } = await supabase.from('bhiwandi_doc_steps').upsert(row, { onConflict: 'movement_key,step_no' });
  if (error) throw new Error(error.message);
  const def = docStepDef(stepNo);
  void log(d, `Documentation Step ${stepNo} — ${def.logText} for DO ${d.doNumber}${step1 ? sentDetail(input) : ''}${row.remark ? ` — “${row.remark}”` : ''}`,
    { [`doc_step_${stepNo}`]: 'pending' },
    { [`doc_step_${stepNo}`]: 'done',
      ...(step1 ? { sent_by: SENT_BY_LABEL[input.sentBy!], sent_date: input.sentDate } : {}),
      ...(courier ? { courier_name: row.courier_name, docket_no: row.docket_no } : {}),
      ...(row.remark ? { remark: row.remark } : {}) });
}

/** Step 1 for several DOs at once (one courier = many LRs). Each DO is saved and logged on its own. */
export async function bulkMarkSent(dos: BhiwandiDO[], input: DocStepInput & { by: string }): Promise<{ ok: string[]; failed: { doNumber: string; message: string }[] }> {
  const e = sendFormError(input);
  if (e) throw new Error(e);
  const ok: string[] = [];
  const failed: { doNumber: string; message: string }[] = [];
  for (const d of dos) {
    try { await completeDocStep(d, 1, input); ok.push(d.doNumber); }
    catch (err: any) { failed.push({ doNumber: d.doNumber, message: err?.message || 'could not save' }); }
  }
  return { ok, failed };
}

const RESET = { status: 'pending' as const, done_at: null, done_by: null, sent_by: null, courier_name: null, docket_no: null, sent_date: null, remark: null };

/** Takes back the DO's last done Documentation step (it goes back to pending). */
export async function undoLastDocStep(d: BhiwandiDO, expectedStep: number, by: string) {
  const { flow } = await fresh(d);
  const target = lastDocUndoStep(flow);
  if (!target?.row?.id) throw new Error('Nothing to undo on this DO.');
  if (target.def.no !== expectedStep) throw new Error(STALE_MSG);
  if (!canActDocStep(by, target.def.no)) throw new Error(DOC_LOCKED_TIP);
  const { data, error } = await supabase.from('bhiwandi_doc_steps').update(RESET).eq('id', target.row.id).eq('status', 'done').select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error(STALE_MSG);
  const r = target.row;
  void log(d, `Documentation Undo Step ${target.def.no} — ${target.def.title} back to pending for DO ${d.doNumber}`,
    { [`doc_step_${target.def.no}`]: 'done', ...(r.sent_by ? { sent: courierText(r) } : {}), ...(r.remark ? { remark: r.remark } : {}) },
    { [`doc_step_${target.def.no}`]: 'pending' });
}

/**
 * Outward Step 13 (the LR upload) was undone → the DO leaves Documentation: all
 * its done doc steps go back to pending (rows kept). When Step 13 is done again
 * it comes back at Step 1. Returns how many steps were cleared.
 */
export async function clearDocSteps(d: Pick<BhiwandiDO, 'key' | 'doNumber'>, why = `Outward Step ${S_LR} undone`): Promise<number> {
  const { data, error } = await supabase.from('bhiwandi_doc_steps').update(RESET)
    .eq('movement_key', d.key).eq('status', 'done').select('step_no');
  if (error) throw new Error(error.message);
  const steps = (data || []).map((r: any) => Number(r.step_no)).sort();
  void log(d as BhiwandiDO, `Documentation cleared for DO ${d.doNumber} — ${why}`,
    { in_documentation: true, ...(steps.length ? { doc_steps_done: steps.join(', ') } : {}) },
    { in_documentation: false, ...(steps.length ? { doc_steps_done: 'none' } : {}) });
  return steps.length;
}
