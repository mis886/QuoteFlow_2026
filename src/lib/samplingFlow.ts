// Sampling FMS board — an exact copy of the Google Sheet "Sample FMS v1.0".
// Pure functions only (no store, no Supabase), so the board, the drawer and
// the Sampling page share one source of truth — same idea as dispatchFlow.ts.
//
// The sheet's rules, and nothing else:
//   • 11 steps, done strictly in order (a step can be marked only after the
//     previous one is done).
//   • Planned = previous step's Actual + this step's time limit.
//     S01 Planned = the sample's created time (+ 0).
//     Previous step not done → Planned is EMPTY (never a fake date).
//   • Actual = when the Status was set.
//   • Status = "Yes" for S02–S11; S01 has its own list (S01_STATUS_OPTIONS).
//   • Time Delay = Actual − Planned (not done yet: Now − Planned), on a
//     normal 24-hour clock, shown as total hours "hh:mm:ss" (e.g. 49:30:00).
//     Done early → 00:00:00 (never a minus). Red when late.
// No hold, no skip, no cancel, no office hours.

// ── Which samples are on the board ────────────────────────────────────────
// LIVE (user decisions 2026-12-11, List and Board side by side). The board
// shows ONLY samples created from the Board's "+ New Sample" (slim form,
// ?mode=fms → samples.created_from_board = true, set once on insert) AND
// created on or after BOARD_START_DATE (Indian time). Samples from the List's
// full form (false) and older samples never show and never get step rows.
// The List keeps showing every sample.
export const BOARD_START_DATE = '2026-12-11T00:00:00+05:30';

export function isSampleOnBoard(s: { created_at?: string | null; created_from_board?: boolean | null }): boolean {
  if (s.created_from_board !== true) return false;
  if (!s.created_at) return false;
  const t = ms(s.created_at);
  return !Number.isNaN(t) && t >= ms(BOARD_START_DATE);
}

// ── Slim "New Sample" form (Board only) ───────────────────────────────────
// The Board's "+ New Sample" opens /sampling/new?mode=fms: S01 details only
// (Customer, Linked Ref, products: name / unit / qty / no. of pkg, Remarks);
// the rest is entered at its step in the drawer. The List's "+ Log New
// Sample" and every Edit always open the FULL form, for every customer.
export const SLIM_FORM_MODE = 'fms';
export const SLIM_FORM_PATH = `/sampling/new?mode=${SLIM_FORM_MODE}`;
export const BOARD_VIEW_PATH = '/sampling?view=board';

// ── Step inputs in the drawer (Phase 6) ───────────────────────────────────
/** S07 Sent By — the form's two names + the sheet's "Courier/Kiran/Sunny/Sachin". Any name can still be typed. */
export const SAMPLING_SENT_BY_OPTIONS = ['Nimisha Pawar', 'Ruby B', 'Courier', 'Kiran', 'Sunny', 'Sachin'];
/** Follow-up Due = Dispatch Date + 3 days — the same rule as the sample form. */
export const FOLLOWUP_DAYS = 3;
export function followupDueFor(dispatchDate: string): string {
  const d = new Date(`${dispatchDate}T00:00:00`);
  d.setDate(d.getDate() + FOLLOWUP_DAYS);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
/**
 * The only step inputs that block marking a step "Yes" (user, 2026-12-11):
 * S07 needs a saved Dispatch Date, S08 a saved Tracking ID. Returns the
 * message to show, or '' when the step can be marked.
 */
export function stepRequirementMissing(stepNo: number, s: { sent_date?: string | null; tracking_number?: string | null }): string {
  if (stepNo === 7 && !(s.sent_date || '').trim()) return 'Save a Dispatch Date first.';
  if (stepNo === 8 && !(s.tracking_number || '').trim()) return 'Save a Tracking ID first.';
  return '';
}

// ── The 11 steps (exactly as in the sheet) ────────────────────────────────
export type SamplingStepNo = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11;
/** Board column: S01–S11, or 12 = Done. */
export type SamplingColumn = SamplingStepNo | 12;
export const SAMPLING_DONE = 12 as const;

export interface SamplingStepDef {
  no: SamplingStepNo;
  code: string;        // "S01"
  what: string;
  who: string;
  how: string;
  limitMs: number;     // time limit
  limitLabel: string;  // as written in the sheet
}

const MIN = 60_000;
const HOUR = 60 * MIN;

export const SAMPLING_STEPS: SamplingStepDef[] = [
  { no: 1,  code: 'S01', what: 'Request Sample',                  who: 'Customer',                   how: 'Courier',   limitMs: 0,          limitLabel: '0' },
  { no: 2,  code: 'S02', what: 'Is it Preshipment Sample',        who: 'CRM',                        how: 'Sheet',     limitMs: 10 * MIN,   limitLabel: '10 min' },
  { no: 3,  code: 'S03', what: 'Check if Lot Available',          who: 'CRM',                        how: 'Sheet',     limitMs: 10 * MIN,   limitLabel: '10 min' },
  { no: 4,  code: 'S04', what: 'Block the Lot Quantity',          who: 'CRM',                        how: 'Sheet',     limitMs: 30 * MIN,   limitLabel: '30 min' },
  { no: 5,  code: 'S05', what: 'Get it Prepared',                 who: 'Senior QC',                  how: 'Manually',  limitMs: 30 * MIN,   limitLabel: '30 min' },
  { no: 6,  code: 'S06', what: 'Get Payment',                     who: 'CRM',                        how: 'Manually',  limitMs: 24 * HOUR,  limitLabel: '1 day' },
  { no: 7,  code: 'S07', what: 'Send Sample',                     who: 'Courier/Kiran/Sunny/Sachin', how: 'Manually',  limitMs: 24 * HOUR,  limitLabel: '1 day' },
  { no: 8,  code: 'S08', what: 'Tracking Number',                 who: 'Courier',                    how: 'Manually',  limitMs: 30 * MIN,   limitLabel: '30 min' },
  { no: 9,  code: 'S09', what: 'Inform Details to Client',        who: 'Autosheet',                  how: 'Automatic', limitMs: 0,          limitLabel: '0' },
  { no: 10, code: 'S10', what: 'Track when Received & Inform',    who: 'CRM',                        how: 'Sheet',     limitMs: 12 * HOUR,  limitLabel: '12 hours' },
  { no: 11, code: 'S11', what: 'Followup After 3 Days for Order', who: 'CRM',                        how: 'Sheet',     limitMs: 72 * HOUR,  limitLabel: '72 hours' },
];

export const samplingStepDef = (no: number): SamplingStepDef => SAMPLING_STEPS[no - 1];
export const samplingColumnLabel = (col: SamplingColumn) => col === SAMPLING_DONE ? 'DONE' : samplingStepDef(col).code;

// ── Status dropdown ───────────────────────────────────────────────────────
export const STATUS_YES = 'Yes';
// The S01 list, exactly as in the sheet (user, 2026-12-11). Only a label —
// Free / Paid changes nothing else (no step is skipped; the sheet doesn't).
export const S01_STATUS_OPTIONS: string[] = ['Free Sample', 'Paid Sample'];
export const statusOptionsFor = (stepNo: number): string[] =>
  stepNo === 1 ? S01_STATUS_OPTIONS : [STATUS_YES];

// ── Who can click which step (user decision 2026-12-11) ───────────────────
// mis@ and shishir@ can click every step. Undo of a step = the same people
// as that step. S01: sales@ too (2026-12-11). S09: decided in Phase 4 —
// mis@ / shishir@ only until then.
const DOMAIN = '@himalayaterpene.com';
export const SAMPLING_ALL_STEPS_EMAILS = [`mis${DOMAIN}`, `shishir${DOMAIN}`];
// 2026-12-15 (user): accounts@ and mum@ get the same steps as sales@ (S01–S04,
// S06, S10, S11). S07 / S08 stay mum@ only; S05 / S09 unchanged.
const CRM = [`sales${DOMAIN}`, `accounts${DOMAIN}`, `mum${DOMAIN}`];
// TODO(user): the Senior QC login for S05. While empty, only mis@ / shishir@.
const QC: string[] = [];
const MUM = [`mum${DOMAIN}`];
export const SAMPLING_STEP_EMAILS: Record<SamplingStepNo, string[]> = {
  1: CRM, 2: CRM, 3: CRM, 4: CRM, 5: QC, 6: CRM, 7: MUM, 8: MUM, 9: [], 10: CRM, 11: CRM,
};
/** "sales@, mis@, shishir@" — the logins that may mark (and undo) this step. */
export function samplingStepLoginsText(stepNo: number): string {
  const list = [...(SAMPLING_STEP_EMAILS[stepNo as SamplingStepNo] || []), ...SAMPLING_ALL_STEPS_EMAILS];
  return [...new Set(list)].map(e => e.replace(DOMAIN, '@')).join(', ');
}
export function canClickSamplingStep(email: string | null | undefined, stepNo: number): boolean {
  const e = (email ?? '').trim().toLowerCase();
  if (!e) return false;
  return SAMPLING_ALL_STEPS_EMAILS.includes(e) || (SAMPLING_STEP_EMAILS[stepNo as SamplingStepNo] || []).includes(e);
}

// ── Saved rows (sampling_steps table) ─────────────────────────────────────
export interface SamplingStepRecord {
  id: string;
  sampleId: string;
  stepNo: number;
  status: string;
  plannedAt?: string;
  doneAt?: string;
  doneBy?: string;
  createdAt?: string;
  // On hold (2026-12-11, copy of Dispatch): "✗ No" saves the step's row with
  // status HOLD_STATUS and no done_at. Resume (Yes) turns the same row into
  // "Yes" + done_at and sets resumedAt; the hold fields stay on the row.
  holdReason?: string;
  holdBy?: string;
  holdAt?: string;
  resumedAt?: string;
}
export const mapSamplingStepFromDB = (r: any): SamplingStepRecord => ({
  id: r.id,
  sampleId: r.sample_id,
  stepNo: r.step_no,
  status: r.status,
  plannedAt: r.planned_at ?? undefined,
  doneAt: r.done_at ?? undefined,
  doneBy: r.done_by ?? undefined,
  createdAt: r.created_at ?? undefined,
  holdReason: r.hold_reason ?? undefined,
  holdBy: r.hold_by ?? undefined,
  holdAt: r.hold_at ?? undefined,
  resumedAt: r.resumed_at ?? undefined,
});

// ── On hold (copy of Dispatch) ────────────────────────────────────────────
// Time Delay, exactly like Dispatch: while on hold the step shows "On hold"
// (not late, not in Delayed). After Resume, the step's Planned restarts from
// the Resume time (+ its time limit) — so a "Resume (Yes)" step shows
// 00:00:00 and lateness from before the hold is dropped.
export const HOLD_STATUS = 'On hold';

// ── ✏ Edit step (2026-12-11) ──────────────────────────────────────────────
// On a done or on-hold step, by the step's own logins (+ mis@/shishir@ —
// canClickSamplingStep). (The per-step Delete was removed 2026-12-11: only
// the whole sample can be deleted, by mis@ / shishir@.)

/**
 * Allowed range for a done step's new Actual: not before the previous step's
 * Actual (S01: the sample's created time), not after the next done step's
 * Actual, never in the future. Returns the error to show, or '' when OK.
 */
export function stepActualError(rows: SamplingStepRow[], stepNo: number, newIso: string, createdAt: string | null | undefined, now: number): string {
  const t = ms(newIso);
  if (Number.isNaN(t)) return 'Enter the Actual date & time.';
  if (t > now) return 'Actual can’t be in the future.';
  const prev = stepNo === 1 ? (createdAt || undefined) : rows.find(r => r.def.no === stepNo - 1)?.doneAt;
  if (prev && t < Math.floor(ms(prev) / 60000) * 60000) return `Actual can’t be before ${stepNo === 1 ? 'the sample was created' : `S${String(stepNo - 1).padStart(2, '0')}'s Actual`}.`;
  const next = rows.find(r => r.def.no === stepNo + 1);
  if (next?.state === 'done' && next.doneAt && t > ms(next.doneAt)) return `Actual can’t be after S${String(stepNo + 1).padStart(2, '0')}'s Actual.`;
  return '';
}
export const isHoldRecord = (r: SamplingStepRecord | undefined) => !!r && r.status === HOLD_STATUS && !r.doneAt;

// Timestamps arrive as "2026-09-26 05:27:07+00" or "…Z" — always compare as real times.
function ms(iso: string | undefined | null): number {
  return iso ? new Date(iso).getTime() : NaN;
}

// ── Time Delay ────────────────────────────────────────────────────────────
/** Total hours:minutes:seconds, like a Sheets duration — 49:30:00, 00:05:12. */
export function fmtDelay(durationMs: number): string {
  const total = Math.max(0, Math.floor(durationMs / 1000));
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(h)}:${p(m)}:${p(s)}`;
}

// ── One sample's 11 steps ─────────────────────────────────────────────────
export type SamplingStepState = 'done' | 'current' | 'upcoming';
export interface SamplingStepRow {
  def: SamplingStepDef;
  state: SamplingStepState;
  plannedAt?: string;   // empty when the previous step has no Actual yet
  doneAt?: string;      // Actual
  status?: string;
  doneBy?: string;
  delayMs?: number;     // ≥ 0; undefined when Planned is empty
  late: boolean;        // red
  record?: SamplingStepRecord;
  onHold?: boolean;     // current step put on hold ("✗ No")
}

/**
 * The sheet's 11 columns for one sample. Steps are walked in order: the
 * first step without a saved row is "current"; after it, everything is
 * "upcoming" (with an empty Planned, as its previous step has no Actual).
 * A saved row only counts while every step before it is saved too.
 */
export function sampleStepRows(createdAt: string | undefined | null, records: SamplingStepRecord[], now: number): SamplingStepRow[] {
  const rows: SamplingStepRow[] = [];
  let prevActual: string | undefined = createdAt || undefined;   // S01 Planned = created time
  let reachedCurrent = false;
  for (const def of SAMPLING_STEPS) {
    const rec = reachedCurrent ? undefined : records.find(r => r.stepNo === def.no);
    // Like Dispatch: after a Resume, the step's Planned counts from the Resume time.
    const base = rec?.resumedAt && prevActual && ms(rec.resumedAt) > ms(prevActual) ? rec.resumedAt : prevActual;
    const plannedAt = !reachedCurrent && base && !Number.isNaN(ms(base))
      ? new Date(ms(base) + def.limitMs).toISOString()
      : undefined;
    if (rec && rec.doneAt) {
      const delayMs = plannedAt ? Math.max(0, ms(rec.doneAt) - ms(plannedAt)) : undefined;
      rows.push({ def, state: 'done', plannedAt, doneAt: rec.doneAt, status: rec.status, doneBy: rec.doneBy, delayMs, late: (delayMs ?? 0) > 0, record: rec });
      prevActual = rec.doneAt;
      continue;
    }
    if (!reachedCurrent) {
      reachedCurrent = true;
      if (isHoldRecord(rec)) {
        // On hold: no running delay, never late (Dispatch shows "On hold").
        rows.push({ def, state: 'current', plannedAt, status: rec!.status, late: false, record: rec, onHold: true });
        continue;
      }
      const delayMs = plannedAt ? Math.max(0, now - ms(plannedAt)) : undefined;
      rows.push({ def, state: 'current', plannedAt, delayMs, late: (delayMs ?? 0) > 0 });
      continue;
    }
    rows.push({ def, state: 'upcoming', late: false });
  }
  return rows;
}

/** Where a sample sits: its current step, or Done once S11 is marked. */
export function sampleColumn(rows: SamplingStepRow[]): SamplingColumn {
  const cur = rows.find(r => r.state === 'current');
  return cur ? cur.def.no : SAMPLING_DONE;
}

/** The step that may be marked now (the current one), or undefined when Done. */
export const markableStep = (rows: SamplingStepRow[]) => rows.find(r => r.state === 'current');

/** Undo takes back the LAST done step only. */
export function lastDoneStep(rows: SamplingStepRow[]): SamplingStepRow | undefined {
  return [...rows].reverse().find(r => r.state === 'done');
}

// ── S09 Inform Details to Client — "Automatic" (user decisions 2026-12-11) ─
// S09 is done by the EXISTING "Email to Client" (SampleEmailModal, on the
// sample's Preview step) — no new email. Rule: the sample is at S09 and its
// samples.email_sent_at is AFTER S08's Actual (an email sent before S08 does
// not count — the client must have had the tracking number). The board then
// saves S09 = "Yes" with Actual = email_sent_at, done_by = S09_AUTO_DONE_BY.
// Fallback: "Mark S09 done (informed another way)" — mis@ / shishir@ only,
// saved with the login as done_by and logged as manual.
export const S09_STEP = 9;
export const S09_AUTO_DONE_BY = 'auto (Email to Client)';
export const S09_MANUAL_LABEL = 'Mark S09 done (informed another way)';
export const isS09Auto = (r: { doneBy?: string }) => r.doneBy === S09_AUTO_DONE_BY;
export const canMarkS09Manually = (email: string | null | undefined) =>
  SAMPLING_ALL_STEPS_EMAILS.includes((email ?? '').trim().toLowerCase());

export type S09EmailState =
  | { kind: 'not_at_s09' }
  | { kind: 'no_email' }
  | { kind: 'before_s08'; emailAt: string; s08At: string }   // sent, but before S08 → doesn't count
  | { kind: 'due'; emailAt: string };                         // sent after S08 → S09 completes

/** How the sample's last Email to Client stands against S09 (only while S09 is the current step). */
export function s09EmailState(rows: SamplingStepRow[], emailSentAt: string | null | undefined): S09EmailState {
  const cur = rows.find(r => r.state === 'current');
  const s08 = rows.find(r => r.def.no === 8);
  if (!cur || cur.def.no !== S09_STEP || !s08?.doneAt) return { kind: 'not_at_s09' };
  if (!emailSentAt || Number.isNaN(ms(emailSentAt))) return { kind: 'no_email' };
  if (ms(emailSentAt) > ms(s08.doneAt)) return { kind: 'due', emailAt: emailSentAt };
  return { kind: 'before_s08', emailAt: emailSentAt, s08At: s08.doneAt };
}

// ── Board card ────────────────────────────────────────────────────────────
export interface SamplingCard {
  sampleId: string;
  column: SamplingColumn;
  rows: SamplingStepRow[];
  current?: SamplingStepRow;   // undefined when Done
  late: boolean;               // the current step is past its Planned time
  onHold: boolean;             // the current step is on hold (never late)
}

export function buildSamplingCard(
  sample: { id: string; created_at?: string | null },
  records: SamplingStepRecord[],
  now: number,
): SamplingCard {
  const rows = sampleStepRows(sample.created_at, records.filter(r => r.sampleId === sample.id), now);
  const current = markableStep(rows);
  return { sampleId: sample.id, column: sampleColumn(rows), rows, current, late: !!current?.late, onHold: !!current?.onHold };
}
