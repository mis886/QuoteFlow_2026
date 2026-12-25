// Bhiwandi godown — outward steps per DO (replaces the "Outward_FMS" tab of
// the Kiran_Bhiwandi_Inward/Outward sheet). STANDALONE: it only READS DOs from
// stock_movements; everything it writes goes to its own godown_steps table
// (supabase/migrations/20261201120000_godown_steps.sql). It never touches
// Dispatch, the DO / Outward form or Stockbook.
//
// One godown_steps row per (DO, step) once that step is reached. The step the
// DO is waiting on always has a 'pending' row with its planned_at, so "late" =
// pending AND planned_at < now (that is what the sidebar badge counts).

import { supabase } from './supabase';
import { fetchAllRows } from './fetchAll';
import { logActivity } from './activityLog';
import { findReplacedDOs } from './bhiwandiReplaced';

// ── Settings ────────────────────────────────────────────────────────────────
/** Only DOs emailed on/after this go into the module (start fresh, no import). */
export const BHIWANDI_GO_LIVE = '2026-12-01T00:00:00+05:30';
/**
 * 2026-12-12 (user: "clear the board to train the user and start fresh"):
 * the board SHOWS only DOs emailed on/after BHIWANDI_START_DATE, plus every
 * "ZZ TEST CUSTOMER" DO (training, any date). Older DOs are only HIDDEN —
 * their stock_movements and godown_steps rows are never changed or deleted,
 * and hidden DOs are never started (no new Step 1 rows).
 */
// 2026-12-17 (user): keep only DOs issued on/after 16 Dec + the ZZ TEST entries;
// everything older is hidden (not deleted). Was '2026-12-12T00:00:00+05:30'.
export const BHIWANDI_START_DATE = '2026-12-16T00:00:00+05:30';
export const BHIWANDI_TEST_PARTY = 'ZZ TEST CUSTOMER';
const isTestParty = (party?: string | null) => (party || '').trim().toUpperCase() === BHIWANDI_TEST_PARTY;
/** Shown on the board: the test party, or emailed on/after BHIWANDI_START_DATE. */
function isBhiwandiVisible(party: string | null | undefined, emailSentAt: string | null | undefined): boolean {
  if (isTestParty(party)) return true;
  const t = emailSentAt ? new Date(emailSentAt).getTime() : NaN;
  return !Number.isNaN(t) && t >= new Date(BHIWANDI_START_DATE).getTime();
}
/** While Bhiwandi is being built only BHIWANDI_VIEW_EMAILS see it; set to true when ready and EVERY logged-in user sees it. */
export const BHIWANDI_OPEN_TO_ALL = false;
/** Who sees the Bhiwandi item in the sidebar and can open /bhiwandi (while BHIWANDI_OPEN_TO_ALL is false). */
/** 2026-12-01: opened to every website login (user's list) + Kiran's bhiwandi@. */
export const BHIWANDI_VIEW_EMAILS = [
  'mis@himalayaterpene.com', 'shishir@himalayaterpene.com', 'sales@himalayaterpene.com',
  'accounts@himalayaterpene.com', 'mum@himalayaterpene.com', 'pc@himalayaterpene.com',
  'anil@himalayaterpene.com', 'bhiwandi@himalayaterpene.com',
];
/** Who can click step buttons and Undo. Everyone else only views. */
export const BHIWANDI_ACT_EMAILS = [
  'bhiwandi@himalayaterpene.com', 'mis@himalayaterpene.com', 'shishir@himalayaterpene.com',
  'mum@himalayaterpene.com', 'accounts@himalayaterpene.com',
];
export const canViewBhiwandi = (email?: string | null) => !!email && (BHIWANDI_OPEN_TO_ALL || BHIWANDI_VIEW_EMAILS.includes(email.toLowerCase()));
export const canActBhiwandi = (email?: string | null) => !!email && BHIWANDI_ACT_EMAILS.includes(email.toLowerCase());
/** Who can remove a DO from Bhiwandi (Delete in the drawer). The DO itself is never deleted. */
export const BHIWANDI_DELETE_EMAILS = ['mis@himalayaterpene.com', 'shishir@himalayaterpene.com'];
export const canDeleteBhiwandi = (email?: string | null) => !!email && BHIWANDI_DELETE_EMAILS.includes(email.toLowerCase());
export const BHIWANDI_LOCKED_TIP = 'Only Bhiwandi (Kiran), MIS, Shishir, Samata and Accounts can update these steps';

/** Step 9 LR copies: existing public bucket, folder bhiwandi/<DO no>/. */
export const LR_BUCKET = 'dispatch-documents';
/** Yellow "due soon" window. */
export const DUE_SOON_MS = 15 * 60_000;
export const DONE_DAYS = 30;

// ── The 14 steps ────────────────────────────────────────────────────────────
// 2026-12-16 user rule: old Step 5 split in two — Step 5 = upload the two barrel
// photos (Done), new Step 6 = 4-tick checklist (OK / Not OK). Old Steps 6–9
// moved to 7–10 (live rows renumbered by migration 20261216170000).
// 2026-12-16 user rule (later): Step 9 (docs to driver) = Yes / No; No → NEW Step 10
// "Inform office: docs not given" (Done), then the DO carries on as normal. LR moved
// 10 → 11 (migration 20261216180000).
// 2026-12-16 user rule (later still): NEW Step 9 after Step 8 = "Is the same vehicle
// coming?" Yes → next · No (cancelled) → the new vehicle no. is required, then next.
// Old 9–11 moved to 10–12 (migration 20261216200000).
// 2026-12-19 user rule: Delivery DOs — Step 12 = "Check LR details" (5 ticks + OK /
// Not OK; Not OK keeps the DO at Step 12 until OK), NEW Step 13 = "Collect LR copy"
// (LR file + LR number, Done finishes the DO). A DO whose OLD Step 12 (LR copy upload)
// was done before this change is finished as it is (legacyLrDone).
// 2026-12-25 user rule: the photo step is split — Step 5 = barrel sticker photo, NEW Step 6 =
// full barrel photo; everything after it shows one number higher (6–13 → 7–14).
// IMPORTANT: the new step is SAVED as step_no 14 (S_BARREL_PHOTO), so no saved row had to be
// renumbered. `no` / StepNo / step_no / the S_* constants = the SAVED number. The number people
// SEE is the step's place in BHIWANDI_STEPS → always use showNo(no) in screens and logs.
// Older comments in this file use the saved numbers.
export type StepNo = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14;
/** done = one Done button · yes_no = steps 1, 9, 10 · ok_not_ok = step 4 · checklist = steps 6 and 12 (ticks + OK / Not OK) · upload = step 13 (LR file + LR no.). */
export type StepKind = 'done' | 'yes_no' | 'ok_not_ok' | 'checklist' | 'upload';
export interface BhiwandiStepDef { no: StepNo; title: string; short: string; tatMin: number; kind: StepKind; note?: string }

export const BHIWANDI_STEPS: BhiwandiStepDef[] = [
  // 2026-12-16 user rule: new TATs (Delivery). Self Pickup differs only at Step 3 (48 h, see stepsFor).
  { no: 1, title: 'Confirm stock with godown master', short: 'Confirm stock', tatMin: 18 * 60, kind: 'yes_no', note: 'No → Step 2 · Yes → skip Step 2' },
  { no: 2, title: 'Inform office: stock not available', short: 'Stock N/A', tatMin: 30, kind: 'done', note: 'DO goes On hold until Step 1 is marked Yes' },
  { no: 3, title: 'Arrange vehicle', short: 'Vehicle', tatMin: 24 * 60, kind: 'done' },
  { no: 4, title: 'Check barrel condition', short: 'Barrels', tatMin: 4 * 60, kind: 'ok_not_ok', note: 'Not OK → Step 8, then Step 4 again' },
  { no: 5, title: 'Upload barrel sticker photo', short: 'Sticker photo', tatMin: 30, kind: 'done', note: 'Photo required' },
  // Saved as step_no 14, shown as Step 6 (see above).
  { no: 14, title: 'Upload full barrel photo', short: 'Barrel photo', tatMin: 30, kind: 'done', note: 'Photo required' },
  { no: 6, title: 'Check sticker, seal, weight, barrel cleaning', short: 'Checklist', tatMin: 30, kind: 'checklist', note: 'Tick all 4 for OK · Not OK → Step 8, then Step 7 again · OK → skip Step 8' },
  { no: 7, title: 'Tell godown person and resolve all issues', short: 'Resolve', tatMin: 60, kind: 'done', note: 'Done → the Not OK step (4 or 7) is checked again' },
  { no: 8, title: 'Inform office material is ready', short: 'Ready', tatMin: 60, kind: 'done' },
  { no: 9, title: 'Is the same vehicle coming?', short: 'Same vehicle?', tatMin: 30, kind: 'yes_no', note: 'No (cancelled) → enter the new vehicle no.' },
  { no: 10, title: 'Get Invoice / Eway Bill / COA, print, give to driver', short: 'Docs to driver', tatMin: 30, kind: 'yes_no', note: 'No → Step 12 · Yes → skip Step 12' },
  { no: 11, title: 'Inform office: Invoice / Eway Bill / COA not given to driver', short: 'Docs N/A', tatMin: 30, kind: 'done', note: 'Done → the DO carries on' },
  { no: 12, title: 'Check LR details: party, date, destination, invoice no., qty', short: 'LR check', tatMin: 26 * 60, kind: 'checklist', note: 'Tick all 5 for OK · Not OK (remark required) → stays at Step 13 until OK' },
  { no: 13, title: 'Collect LR copy', short: 'LR copy', tatMin: 30, kind: 'upload', note: 'Upload the LR photo / PDF and enter the LR number' },
];
/** Step 6 checklist — all 4 ticked = OK. Saved on the Step 6 row (godown_steps.checklist). */
export const CHECKLIST_ITEMS = [
  { key: 'sticker', label: 'Check barrel sticker' },
  { key: 'seal', label: 'Check barrel seal' },
  { key: 'weight', label: 'Check barrel weight' },
  { key: 'cleaning', label: 'Check barrel cleaning' },
] as const;
/** 2026-12-19: Step 12 checklist (LR details) — all 5 ticked = OK. Saved on the Step 12 row. */
export const LR_CHECKLIST_ITEMS = [
  { key: 'party', label: 'Party' },
  { key: 'date', label: 'Date' },
  { key: 'destination', label: 'Destination' },
  { key: 'invoice_no', label: 'Invoice no.' },
  { key: 'qty', label: 'Qty' },
] as const;
export type ChecklistKey = typeof CHECKLIST_ITEMS[number]['key'] | typeof LR_CHECKLIST_ITEMS[number]['key'];
export type Checklist = Partial<Record<ChecklistKey, boolean>>;
/** The tick list of a checklist step (6 or 12). */
export const checklistItemsFor = (stepNo: number): readonly { key: ChecklistKey; label: string }[] =>
  stepNo === 12 ? LR_CHECKLIST_ITEMS : CHECKLIST_ITEMS;
export const checklistAllOk = (c?: Checklist | null, stepNo = 6) => checklistItemsFor(stepNo).every(i => !!c?.[i.key]);
/** Step numbers that matter to the flow (kept in one place). */
export const S_VEHICLE_CHECK = 9;
/** The two photo steps: sticker (shown Step 5) and full barrel (saved 14, shown Step 6). */
export const S_PHOTOS = 5;
export const S_BARREL_PHOTO = 14;
const S_CHECK = 6, S_RESOLVE = 7, S_DOCS = 10, S_DOCS_NA = 11;
/** Step 12 "Check LR details" (checklist) and Step 13 "Collect LR copy" (LR file + LR no.) — Delivery DOs only. */
export const S_LR_CHECK = 12;
export const S_LR = 13;
/** Steps Self Pickup DOs don't have. */
const DELIVERY_ONLY_STEPS: number[] = [S_LR_CHECK, S_LR];
/** A DO whose OLD Step 12 (LR copy upload, before 2026-12-19) was done — it is finished; no new Step 12 / 13. */
export const legacyLrDone = (r?: GodownStepRow) => !!r && r.step_no === S_LR_CHECK && r.status === 'done' && !!r.file_path;
export const stepDef = (n: number) => BHIWANDI_STEPS.find(s => s.no === n)!;
/** Saved step number → the number people see (its place in the list). */
export const showNo = (n: number) => BHIWANDI_STEPS.findIndex(s => s.no === n) + 1;
/** A Step 5 done before 2026-12-25 holds BOTH photos → its full-barrel-photo step counts as done too. */
const legacyBothPhotos = (r?: GodownStepRow) => isSettled(r) && !!r!.barrel_photo_path;
export const stepLabel = (n: number) => `S${String(n).padStart(2, '0')}`;

// ── Rows ────────────────────────────────────────────────────────────────────
export type StepStatus = 'pending' | 'done' | 'skipped' | 'no' | 'not_ok';
export interface GodownStepRow {
  id?: string;
  movement_key: string;
  do_number: string | null;
  step_no: number;
  status: StepStatus;
  planned_at: string | null;
  done_at: string | null;
  done_by: string | null;
  remark: string | null;
  file_path: string | null;
  // 2026-12-03: Step 5 photos (optional), same bucket/folder as the LR copy.
  sticker_photo_path?: string | null;
  barrel_photo_path?: string | null;
  // 2026-12-16: optional extra Step 5 photos (up to 5 per field); the first photo stays in *_photo_path.
  sticker_photo_extra?: string[];
  barrel_photo_extra?: string[];
  // 2026-12-16: Step 6 checklist ticks ({ sticker, seal, weight, cleaning }).
  // 2026-12-19: also Step 12 ({ party, date, destination, invoice_no, qty }).
  checklist?: Checklist | null;
  // 2026-12-19: Step 13 LR number.
  lr_number?: string | null;
  created_at?: string;
  // Delete in the drawer = "removed from Bhiwandi": set on EVERY row of the DO,
  // never cleared by the app. Removed DOs are hidden everywhere and never re-started.
  removed_at?: string | null;
  removed_by?: string | null;
  removed_reason?: string | null;
  // 2026-12-19: stock_movements ids of the DO's lines when these rows were made (DB trigger
  // fills it on insert). A DO whose current ids share none of them is a NEW DO with a reused number.
  movement_ids?: string[];
  // 2026-12-21: past holds of this DO, oldest first — on the Step 1 row (see HoldEntry).
  hold_history?: HoldEntry[];
}
/**
 * One past hold (Outward: Step 1 No → stock now available; Documentation: Hold → Resume),
 * stored in hold_history on the step row (migration 20261221250000). *_by = the login
 * email, or "email (Person)" from the shared-login PIN screen.
 */
export interface HoldEntry {
  hold_by: string | null;
  hold_at: string | null;
  reason: string | null;
  resumed_by: string | null;
  resumed_at: string | null;
}
const sameTime = (a?: string | null, b?: string | null) => !!a && !!b && Date.parse(a) === Date.parse(b);
const isSettled = (r?: GodownStepRow) => !!r && !!r.done_at && (r.status === 'done' || r.status === 'no' || r.status === 'not_ok');

export interface BhiwandiLine { product: string; lot: string; barrels: number }
export interface BhiwandiDO {
  key: string;              // godown_steps.movement_key (the DO number)
  doNumber: string;
  warehouse: string;
  doDate?: string;
  party: string;
  transporter: string;
  lines: BhiwandiLine[];
  barrels: number;
  emailSentAt?: string;
  fulfilmentType: string;   // stock_movements.fulfilment_type as saved on the DO ('' = not set)
  deleted: boolean;         // has godown_steps rows, but the DO is gone from stock_movements
  // 2026-12-19: the order + dispatch round the DO was made for (stock_movements.order_id /
  // dispatch_round) — links the DO to its Dispatch entry (bhiwandiDispatchLink.ts).
  // undefined = an old / manual DO with no order.
  orderId?: string;
  dispatchRound?: number;
  // 2026-12-19: id of the DO's line-1 stock_movements row — the row Stock Movements' Edit
  // opens (/stock-movements/new-outward?movementId=…). undefined for a deleted DO.
  movementId?: string;
  // 2026-12-19: ids of ALL the DO's stock_movements lines (empty for a deleted DO).
  movementIds: string[];
}

// ── Self Pickup / Delivery split (2026-12-02) ──────────────────────────────
// Read from the DO itself (stock_movements.fulfilment_type). Self Pickup = only
// 'Self Pickup'; everything else needs a transporter, so it is Delivery:
// 'Delivery', 'Direct Transporter', 'Warehouse Transfer' — and a DO with no
// type set (shown with a "Type not set" badge so it never disappears).
// 2026-12-17: Portal and Direct Vehicle (old name "Direct Transporter") get
// their own tabs but follow the Delivery steps exactly (user).
// 2026-12-21: Portal renamed Porter (tab 'porter'; an old 'Portal' DO lands there too).
export type BhiwandiTypeTab = 'all' | 'self_pickup' | 'delivery' | 'porter' | 'direct_vehicle';
export const isSelfPickupDO = (d: Pick<BhiwandiDO, 'fulfilmentType'>) => d.fulfilmentType.trim().toLowerCase() === 'self pickup';
export const typeTabOf = (d: Pick<BhiwandiDO, 'fulfilmentType'>): Exclude<BhiwandiTypeTab, 'all'> => {
  const t = d.fulfilmentType.trim().toLowerCase();
  if (t === 'self pickup') return 'self_pickup';
  if (t === 'porter' || t === 'portal') return 'porter';
  if (t === 'direct vehicle' || t === 'direct transporter') return 'direct_vehicle';
  return 'delivery';
};

// ── Working out where a DO is ───────────────────────────────────────────────
export type StepState = 'done' | 'no' | 'not_ok' | 'skipped' | 'current' | 'hold' | 'upcoming';
export interface StepView { def: BhiwandiStepDef; state: StepState; row?: GodownStepRow; plannedAt?: string }
export type DoState = 'open' | 'hold' | 'done';
export interface DoFlow { state: DoState; current: StepNo | null; steps: StepView[]; plannedAt?: string; doneAt?: string }

const addMin = (iso: string, min: number) => new Date(new Date(iso).getTime() + min * 60_000).toISOString();

/** Step 4 or Step 6 marked Not OK and waiting for Step 7 (the most recent one), else null. */
function failedCheck(by: Map<number, GodownStepRow>): 4 | 6 | null {
  const f = ([4, 6] as const).filter(n => by.get(n)?.status === 'not_ok' && !!by.get(n)?.done_at)
    .sort((a, b) => by.get(b)!.done_at!.localeCompare(by.get(a)!.done_at!));
  return f[0] ?? null;
}

// 2026-12-03 user rule: Self Pickup DOs show a different Step 3 title (same vehicle no. field + Done).
const SELF_PICKUP_STEP3_TITLE = 'Is vehicle arrived and informed to office?';
// 2026-12-16 user rule: the LR step (now Steps 12 + 13) is only for Delivery DOs. Self Pickup
// DOs finish at Step 10 (Docs to driver), or Step 11 if Step 10 was No — Steps 12 and 13 are not shown at all for them.
// 2026-12-16 user rule: Self Pickup Step 3 TAT = 48 h (Delivery 24 h).
const SELF_PICKUP_STEP3_TAT_MIN = 48 * 60;
export const stepsFor = (selfPickup: boolean): BhiwandiStepDef[] =>
  selfPickup
    ? BHIWANDI_STEPS.filter(s => !DELIVERY_ONLY_STEPS.includes(s.no)).map(s => s.no === 3 ? { ...s, title: SELF_PICKUP_STEP3_TITLE, tatMin: SELF_PICKUP_STEP3_TAT_MIN } : s)
    : BHIWANDI_STEPS;

/** A step's TAT (minutes) for the DO's type. Step 12 on a Self Pickup DO (never used) falls back to Delivery. */
export const tatFor = (stepNo: number, selfPickup: boolean): number =>
  (stepsFor(selfPickup).find(s => s.no === stepNo) ?? stepDef(stepNo)).tatMin;

// 2026-12-16: the TATs before the change above. Rows saved before
// BHIWANDI_TAT_CHANGE were planned with these, so back-calculations
// ("planned − TAT") on those rows use them.
export const BHIWANDI_TAT_CHANGE = '2026-12-16T16:30:00+05:30';
const OLD_STEP1_TAT_MIN = 60;
// Keyed by the CURRENT step numbers (old 6–7 = now 7–8, old 8 docs = now 10, old 9 LR = now 12; Steps 6, 9 and 11 are new).
const OLD_TAT_MIN: Record<number, number> = { 1: OLD_STEP1_TAT_MIN, 2: 30, 3: 60, 4: 60, 5: 60, 6: 60, 7: 60, 8: 15, 9: 30, 10: 60, 11: 30, 12: 24 * 60 };
const beforeTatChange = (r: { created_at?: string | null; planned_at?: string | null }) => {
  const t = r.created_at || r.planned_at;
  return !!t && Date.parse(t) < Date.parse(BHIWANDI_TAT_CHANGE);
};

/** Rows of one DO → each step's state, the current step and its planned time. */
export function deriveFlow(rows: GodownStepRow[], selfPickup = false): DoFlow {
  const by = new Map(rows.map(r => [r.step_no, r]));
  const steps: StepView[] = [];
  let prevDone: string | undefined;
  let current: StepNo | null = null;
  let plannedAt: string | undefined;
  let hold = false;
  for (const def of stepsFor(selfPickup)) {
    const r = by.get(def.no);
    if (current !== null || hold) { steps.push({ def, state: 'upcoming', row: r }); continue; }
    // Step 2 only when Step 1 = No (it stays "done" if it was done in an earlier No round).
    if (def.no === 2 && by.get(1)?.status !== 'no') {
      steps.push(isSettled(r) ? { def, state: 'done', row: r, plannedAt: r!.planned_at ?? undefined } : { def, state: 'skipped', row: r });
      continue;
    }
    // Step 11 only when Step 10 = No (it stays "done" if it was done in an earlier No round).
    if (def.no === S_DOCS_NA && by.get(S_DOCS)?.status !== 'no') {
      steps.push(isSettled(r) ? { def, state: 'done', row: r, plannedAt: r!.planned_at ?? undefined } : { def, state: 'skipped', row: r });
      continue;
    }
    // Step 4 Not OK → Step 7 (Steps 5 and 6 wait); Step 6 Not OK → Step 7.
    // After Step 7 is done, the Not OK step is checked again (see completeStep).
    if ((def.no === S_PHOTOS || def.no === S_BARREL_PHOTO || def.no === S_CHECK) && by.get(4)?.status === 'not_ok') { steps.push({ def, state: 'upcoming', row: r }); continue; }
    // 2026-12-25: old Step 5 with both photos → show each photo on its own step.
    if (def.no === S_PHOTOS && legacyBothPhotos(r)) {
      steps.push({ def, state: 'done', row: { ...r!, barrel_photo_path: null, barrel_photo_extra: [] }, plannedAt: r!.planned_at ?? undefined });
      prevDone = r!.done_at!;
      continue;
    }
    if (def.no === S_BARREL_PHOTO && !isSettled(r) && legacyBothPhotos(by.get(S_PHOTOS))) {
      const p = by.get(S_PHOTOS)!;
      steps.push({ def, state: 'done', row: { ...p, sticker_photo_path: null, sticker_photo_extra: [], remark: null }, plannedAt: p.planned_at ?? undefined });
      continue;
    }
    // Step 7 only when Step 4 or Step 6 = Not OK (a Step 7 done in an earlier round stays "done").
    if (def.no === S_RESOLVE && failedCheck(by) === null) {
      steps.push(isSettled(r) ? { def, state: 'done', row: r, plannedAt: r!.planned_at ?? undefined } : { def, state: 'skipped', row: r });
      continue;
    }
    // 2026-12-19: a DO whose OLD Step 12 (LR copy) was done is finished — no Step 13.
    if (def.no === S_LR && legacyLrDone(by.get(S_LR_CHECK))) { steps.push({ def, state: 'skipped', row: r }); continue; }
    // 2026-12-19: Step 12 Not OK → the DO stays at Step 12 (shown Not OK) until it is OK.
    if (def.no === S_LR_CHECK && r?.status === 'not_ok') {
      current = def.no;
      plannedAt = r.planned_at ?? (prevDone ? addMin(prevDone, def.tatMin) : undefined);
      steps.push({ def, state: 'current', row: r, plannedAt });
      continue;
    }
    if (isSettled(r)) {
      steps.push({ def, state: r!.status as StepState, row: r, plannedAt: r!.planned_at ?? undefined });
      // Step 2 done while Step 1 is still No → On hold.
      if (def.no === 2) { hold = true; continue; }
      prevDone = r!.done_at!;
      continue;
    }
    current = def.no;
    plannedAt = r?.planned_at ?? (prevDone ? addMin(prevDone, def.tatMin) : undefined);
    steps.push({ def, state: 'current', row: r, plannedAt });
  }
  if (hold) {
    steps[0] = { ...steps[0], state: 'hold' };
    return { state: 'hold', current: null, steps };
  }
  if (current === null) {
    const last = selfPickup ? (by.get(S_DOCS)?.status === 'no' ? by.get(S_DOCS_NA) : by.get(S_DOCS))
      : legacyLrDone(by.get(S_LR_CHECK)) && !isSettled(by.get(S_LR)) ? by.get(S_LR_CHECK) : by.get(S_LR);
    return { state: 'done', current: null, steps, doneAt: last?.done_at ?? undefined };
  }
  return { state: 'open', current, steps, plannedAt };
}

/** The step "Undo last step" would take back (the most recent click), if any. */
export function lastUndoStep(flow: DoFlow): StepView | undefined {
  return flow.steps
    .filter(s => isSettled(s.row) && s.state !== 'skipped' && s.state !== 'upcoming')
    .sort((a, b) => b.row!.done_at!.localeCompare(a.row!.done_at!))[0];
}

export type TimeState ='on_time' | 'due_soon' | 'late' | 'hold' | 'done' | 'none';
export function timeState(flow: DoFlow, now: number): TimeState {
  if (flow.state === 'hold') return 'hold';
  if (flow.state === 'done') return 'done';
  if (!flow.plannedAt) return 'none';
  const left = new Date(flow.plannedAt).getTime() - now;
  return left < 0 ? 'late' : left <= DUE_SOON_MS ? 'due_soon' : 'on_time';
}

// ── Loading ─────────────────────────────────────────────────────────────────
const SM_COLS = 'id, do_number, do_line_no, warehouse, do_date, party_name, other_party, transporter, other_transporter, product_name, billing_name, wh_lot_no, num_articles, email_sent_at, fulfilment_type, order_id, dispatch_round';
export const isWada = (w?: string | null) => (w || '').trim().toLowerCase() === 'wada';
const doKey = (r: any) => (r.do_number ? String(r.do_number) : `id:${r.id}`);

/** stock_movements outward rows → one BhiwandiDO per DO number (lines in do_line_no order). */
function groupDOs(rows: any[]): Map<string, BhiwandiDO> {
  const sorted = [...rows].sort((a, b) => (Number(a.do_line_no) || 1) - (Number(b.do_line_no) || 1));
  const out = new Map<string, BhiwandiDO>();
  for (const r of sorted) {
    const k = doKey(r);
    const barrels = Number(r.num_articles) || 0;
    const line: BhiwandiLine = { product: r.billing_name || r.product_name || '—', lot: r.wh_lot_no || '—', barrels };
    const have = out.get(k);
    if (have) {
      have.lines.push(line);
      have.barrels += barrels;
      if (r.id != null) have.movementIds.push(String(r.id));
      if (r.email_sent_at && (!have.emailSentAt || r.email_sent_at > have.emailSentAt)) have.emailSentAt = r.email_sent_at;
      continue;
    }
    out.set(k, {
      key: k, doNumber: r.do_number || '—', warehouse: r.warehouse || '', doDate: r.do_date ?? undefined,
      party: r.other_party || r.party_name || '—', transporter: r.other_transporter || r.transporter || '',
      lines: [line], barrels, emailSentAt: r.email_sent_at ?? undefined,
      fulfilmentType: (r.fulfilment_type || '').trim(), deleted: false,
      orderId: r.order_id ? String(r.order_id) : undefined,
      dispatchRound: r.order_id ? (Number(r.dispatch_round) || 1) : undefined,
      movementId: r.id != null ? String(r.id) : undefined,
      movementIds: r.id != null ? [String(r.id)] : [],
    });
  }
  return out;
}

const blankRow = (d: { key: string; doNumber: string }, step_no: number): GodownStepRow => ({
  movement_key: d.key, do_number: d.doNumber, step_no, status: 'pending',
  planned_at: null, done_at: null, done_by: null, remark: null, file_path: null,
  sticker_photo_path: null, barrel_photo_path: null, sticker_photo_extra: [], barrel_photo_extra: [], checklist: null, lr_number: null,
});

async function loadRows(): Promise<GodownStepRow[]> {
  const { data, error } = await fetchAllRows<GodownStepRow>(() => supabase.from('godown_steps').select('*').order('id'));
  if (error) throw new Error(`godown_steps: ${error.message}`);
  return data;
}

/**
 * Everything /bhiwandi shows. Also starts new DOs: each emailed non-Wada DO
 * (since go-live) without any godown_steps row gets its Step 1 row
 * (planned = email time + 1h). Insert-or-ignore on (movement_key, step_no),
 * so two people loading at once never make duplicates.
 */
export async function loadBhiwandi(): Promise<{ dos: BhiwandiDO[]; rows: GodownStepRow[] }> {
  const [mv, testMv, firstRows] = await Promise.all([
    fetchAllRows(() => supabase.from('stock_movements').select(SM_COLS)
      .eq('type', 'outward').not('email_sent_at', 'is', null).gte('email_sent_at', BHIWANDI_GO_LIVE).order('id')),
    // Training DOs ("ZZ TEST CUSTOMER") show at any date.
    fetchAllRows(() => supabase.from('stock_movements').select(SM_COLS)
      .eq('type', 'outward').not('email_sent_at', 'is', null)
      .or(`party_name.ilike.${BHIWANDI_TEST_PARTY},other_party.ilike.${BHIWANDI_TEST_PARTY}`).order('id')),
    loadRows(),
  ]);
  if (mv.error) throw new Error(`stock_movements: ${mv.error.message}`);
  if (testMv.error) throw new Error(`stock_movements: ${testMv.error.message}`);
  const seen = new Set<string>();
  const allMv = [...mv.data, ...testMv.data].filter(r => (seen.has(String(r.id)) ? false : (seen.add(String(r.id)), true)));
  const dos = groupDOs(allMv.filter(r => !isWada(r.warehouse)));
  // Hide DOs before the start date (BHIWANDI_START_DATE) — also never start them.
  for (const [k, d] of dos) if (!isBhiwandiVisible(d.party, d.emailSentAt)) dos.delete(k);

  let rows = firstRows;

  // 2026-12-19: a NEW DO that reuses an old DO number (see bhiwandiReplaced.ts): its old
  // rows are archived (godown_steps_archive) and it starts fresh at Step 1 below.
  // A removed DO NOT re-emailed stays hidden, as before.
  const replaced = findReplacedDOs(dos.values(), rows);
  if (replaced.length) {
    for (const { d, ids, oldMovementIds, why } of replaced) {
      // Archives exactly these rows (never a fresh Step 1 someone else just started).
      const { data: n, error } = await supabase.rpc('archive_godown_steps', { p_ids: ids, p_reason: 'replaced by new DO', p_actor: null });
      if (error) throw new Error(`Could not archive the old Bhiwandi rows of DO ${d.doNumber}: ${error.message}`);
      if (Number(n) > 0) void logActivity({
        module: 'godown_steps', recordId: d.doNumber,
        recordLabel: `Bhiwandi · DO ${d.doNumber} is a new DO (old one removed/deleted) — started fresh`, action: 'update',
        before: { old_rows: Number(n), old_movement_ids: oldMovementIds },
        after: { started_fresh: true, movement_ids: d.movementIds, reason: why },
      });
    }
    rows = await loadRows();
  }

  // Every DO that already has rows — including removed ones — is never started again.
  const started = new Set(rows.map(r => r.movement_key));
  const toStart = [...dos.values()].filter(d => !started.has(d.key) && d.emailSentAt)
    .map(d => ({ ...blankRow(d, 1), planned_at: addMin(d.emailSentAt!, tatFor(1, isSelfPickupDO(d))) }));
  if (toStart.length) {
    const { error } = await supabase.from('godown_steps').upsert(toStart, { onConflict: 'movement_key,step_no', ignoreDuplicates: true });
    if (error) throw new Error(`Could not start new DOs: ${error.message}`);
    rows = await loadRows();
  }

  // Removed from Bhiwandi (Delete): hide the DO and all its rows everywhere.
  const removed = new Set(rows.filter(r => r.removed_at).map(r => r.movement_key));
  rows = rows.filter(r => !removed.has(r.movement_key));
  for (const k of removed) dos.delete(k);

  // Rows of DOs that are hidden (before BHIWANDI_START_DATE): left out. A DO
  // with rows but no stock_movements match uses its Step 1 time (planned − Step 1
  // TAT = when it was emailed) to decide; only those on/after the start date stay.
  // 2026-12-16: rows created before BHIWANDI_TAT_CHANGE were planned with the old
  // 1 h Step 1 TAT. (Step 1's TAT is the same for both DO types.)
  const step1Email = (k: string) => {
    const r1 = rows.find(r => r.movement_key === k && r.step_no === 1 && r.planned_at);
    if (!r1?.planned_at) return undefined;
    return addMin(r1.planned_at, -(beforeTatChange(r1) ? OLD_STEP1_TAT_MIN : tatFor(1, false)));
  };
  const allMvByKey = groupDOs(allMv);
  rows = rows.filter(r => {
    if (dos.has(r.movement_key)) return true;
    const known = allMvByKey.get(r.movement_key);
    if (known) return false;                       // a known, hidden (old) DO
    return isBhiwandiVisible(null, step1Email(r.movement_key));
  });

  // DOs with steps that are not in the list above (e.g. email cleared later):
  // look them up by number; still missing → "DO deleted".
  const missing = [...new Set(rows.map(r => r.movement_key))].filter(k => !dos.has(k));
  const lookup = missing.filter(k => !k.startsWith('id:'));
  if (lookup.length) {
    const { data, error } = await supabase.from('stock_movements').select(SM_COLS).eq('type', 'outward').in('do_number', lookup);
    if (error) throw new Error(`stock_movements: ${error.message}`);
    for (const [k, d] of groupDOs(data || [])) dos.set(k, d);
  }
  for (const k of missing) {
    if (dos.has(k)) continue;
    const r = rows.find(x => x.movement_key === k);
    dos.set(k, { key: k, doNumber: r?.do_number || k, warehouse: '', party: '—', transporter: '', lines: [], barrels: 0, fulfilmentType: '', deleted: true, movementIds: [] });
  }

  // 2026-12-16: Self Pickup DOs that reached the LR step (now Step 12) before the "no LR
  // for Self Pickup" rule → mark that pending row skipped, so they show as Done
  // and stop counting as late in the sidebar badge.
  const stuck = rows.filter(r => DELIVERY_ONLY_STEPS.includes(r.step_no) && r.status === 'pending' && !r.done_at && (() => {
    const d = dos.get(r.movement_key);
    return !!d && !d.deleted && isSelfPickupDO(d) && isSettled(rows.find(x => x.movement_key === r.movement_key && x.step_no === S_DOCS));
  })());
  if (stuck.length) {
    const fixed = stuck.map(r => ({ ...r, status: 'skipped' as StepStatus, planned_at: null }));
    try { await saveRows(fixed); rows = rows.map(r => fixed.find(f => f.movement_key === r.movement_key && f.step_no === r.step_no) ?? r); }
    catch { /* not fatal — the board still shows them as Done */ }
  }
  return { dos: [...dos.values()], rows };
}

/** Sidebar badge: DOs whose current step is late. Removed DOs and DOs deleted from Stock Movements don't count. */
export async function countLateSteps(): Promise<number> {
  // 2026-12-19: a Step 12 marked Not OK is still the DO's current step (it waits for OK).
  const { data, error } = await supabase.from('godown_steps').select('movement_key')
    .or(`status.eq.pending,and(status.eq.not_ok,step_no.eq.${S_LR_CHECK})`).not('planned_at', 'is', null).is('removed_at', null).lt('planned_at', new Date().toISOString());
  if (error || !data?.length) return 0;
  const keys = [...new Set(data.map(r => r.movement_key as string))];
  const doNos = keys.filter(k => !k.startsWith('id:'));
  const ids = keys.filter(k => k.startsWith('id:')).map(k => k.slice(3));
  // Only DOs the board shows (BHIWANDI_START_DATE / test party) count.
  const alive = new Set<string>();
  const cols = 'id, do_number, party_name, other_party, email_sent_at';
  const shown = (r: any) => isBhiwandiVisible(r.other_party || r.party_name, r.email_sent_at);
  if (doNos.length) {
    const res = await supabase.from('stock_movements').select(cols).eq('type', 'outward').in('do_number', doNos);
    if (res.error) return 0;
    for (const r of res.data || []) if (shown(r)) alive.add(String(r.do_number));
  }
  if (ids.length) {
    const res = await supabase.from('stock_movements').select(cols).in('id', ids);
    if (res.error) return 0;
    for (const r of res.data || []) if (shown(r)) alive.add(`id:${r.id}`);
  }
  return keys.filter(k => alive.has(k)).length;
}

// ── Step 10 LR file / Step 5 photos ──────────────────────────────────────────────────────────
/** Uploads a Bhiwandi file (LR copy, Step 5 photos) to bhiwandi/<DO no>/<prefix>-<time>.<ext>. */
export async function uploadLr(doNumber: string, file: File, prefix = 'LR'): Promise<string> {
  const ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
  const path = `bhiwandi/${doNumber.replace(/[^A-Za-z0-9_-]/g, '_')}/${prefix}-${Date.now()}.${ext}`;
  const { error } = await supabase.storage.from(LR_BUCKET).upload(path, file, { contentType: file.type || undefined, upsert: false });
  if (error) throw new Error(`${prefix === 'LR' ? 'LR' : 'Photo'} upload failed: ${error.message}`);
  return path;
}
export const lrUrl = (path: string) => supabase.storage.from(LR_BUCKET).getPublicUrl(path).data.publicUrl;

// ── Writing ─────────────────────────────────────────────────────────────────
export type StepOutcome = 'done' | 'yes' | 'no' | 'ok' | 'not_ok';
const OUTCOME_WORD: Record<StepOutcome, string> = { done: 'Done', yes: 'Yes', no: 'No', ok: 'OK', not_ok: 'Not OK' };
const STALE_MSG = 'Someone else just updated this DO. The list has been refreshed — please check and try again.';

async function freshRows(key: string): Promise<GodownStepRow[]> {
  const { data, error } = await supabase.from('godown_steps').select('*').eq('movement_key', key);
  if (error) throw new Error(error.message);
  const rows = (data || []) as GodownStepRow[];
  if (rows.some(r => r.removed_at)) throw new Error('This DO was removed from Bhiwandi. The list has been refreshed.');
  return rows;
}
async function saveRows(rows: GodownStepRow[]) {
  // removed_* are never written here, so a step click / undo can't clear a removal.
  const clean = rows.map(({ id: _id, created_at: _c, removed_at: _ra, removed_by: _rb, removed_reason: _rr, ...r }) => r);
  const { error } = await supabase.from('godown_steps').upsert(clean, { onConflict: 'movement_key,step_no' });
  if (error) throw new Error(error.message);
}
const log = (d: BhiwandiDO, label: string, before: Record<string, any>, after: Record<string, any>) =>
  logActivity({ module: 'godown_steps', recordId: d.doNumber, recordLabel: `DO ${d.doNumber} · Bhiwandi · ${label}`, action: 'update', before, after });

/** Kiran's click on the current step. Re-reads the DO first, so a stale screen can't skip a step. */
export async function completeStep(d: BhiwandiDO, stepNo: StepNo, outcome: StepOutcome, opts: { by: string; remark?: string; filePath?: string; lrNumber?: string; stickerPhotoPath?: string; barrelPhotoPath?: string; stickerPhotoExtra?: string[]; barrelPhotoExtra?: string[]; checklist?: Checklist }) {
  const rows = await freshRows(d.key);
  const selfPickup = isSelfPickupDO(d);
  const flow = deriveFlow(rows, selfPickup);
  if (flow.current !== stepNo) throw new Error(STALE_MSG);
  // Same rules as the drawer (so a stale/odd screen can't save a bad step).
  if (stepNo === S_PHOTOS && !opts.stickerPhotoPath) throw new Error('Upload the barrel sticker photo first.');
  if (stepNo === S_BARREL_PHOTO && !opts.barrelPhotoPath) throw new Error('Upload the full barrel photo first.');
  if (stepNo === S_CHECK && outcome === 'ok' && !checklistAllOk(opts.checklist)) throw new Error('Tick all 4 checks for OK.');
  if (stepNo === S_VEHICLE_CHECK && outcome === 'no' && !opts.remark?.trim()) throw new Error('Enter the new vehicle number.');
  if (stepNo === S_LR_CHECK && outcome === 'ok' && !checklistAllOk(opts.checklist, S_LR_CHECK)) throw new Error('Tick all 5 LR checks for OK.');
  if (stepNo === S_LR_CHECK && outcome === 'not_ok' && !opts.remark?.trim()) throw new Error('Enter a remark: what is wrong on the LR.');
  if (stepNo === S_LR && !opts.filePath) throw new Error('Upload the LR copy first.');
  if (stepNo === S_LR && !opts.lrNumber?.trim()) throw new Error('Enter the LR number.');
  const isChecklistStep = stepNo === S_CHECK || stepNo === S_LR_CHECK;
  const now = new Date().toISOString();
  const status: StepStatus = outcome === 'no' ? 'no' : outcome === 'not_ok' ? 'not_ok' : 'done';
  const by = new Map(rows.map(r => [r.step_no, r]));
  const writes: GodownStepRow[] = [{
    ...blankRow(d, stepNo), status, planned_at: flow.plannedAt ?? null, done_at: now, done_by: opts.by,
    remark: opts.remark?.trim() || null, file_path: opts.filePath ?? null,
    sticker_photo_path: opts.stickerPhotoPath ?? null, barrel_photo_path: opts.barrelPhotoPath ?? null,
    sticker_photo_extra: opts.stickerPhotoExtra ?? [], barrel_photo_extra: opts.barrelPhotoExtra ?? [],
    checklist: isChecklistStep ? (opts.checklist ?? {}) : null,
    lr_number: stepNo === S_LR ? opts.lrNumber!.trim() : null,
  }];
  let next: number | null = stepNo + 1;
  if (stepNo === 1) {
    if (outcome === 'yes') { if (!isSettled(by.get(2))) writes.push({ ...blankRow(d, 2), status: 'skipped' }); next = 3; }
    else next = 2;
  } else if (stepNo === 4) {
    next = outcome === 'not_ok' ? S_RESOLVE : S_PHOTOS;   // Not OK → Step 7, then Step 4 again
  } else if (stepNo === S_PHOTOS) {
    next = S_BARREL_PHOTO;
  } else if (stepNo === S_BARREL_PHOTO) {
    next = S_CHECK;
  } else if (stepNo === S_CHECK) {
    // OK → skip Step 7 (a Step 7 done in an earlier round is kept as it is). Not OK → Step 7.
    if (outcome === 'ok') { if (!isSettled(by.get(S_RESOLVE))) writes.push({ ...blankRow(d, S_RESOLVE), status: 'skipped' }); next = S_RESOLVE + 1; } else next = S_RESOLVE;
  } else if (stepNo === S_RESOLVE) {
    // Issues resolved → check the Not OK step (4 or 6) again. Its remark is kept; Step 6 ticks start fresh.
    const again = failedCheck(by);
    if (again) {
      writes.push({ ...by.get(again)!, status: 'pending', done_at: null, done_by: null, file_path: null, checklist: null, planned_at: addMin(now, tatFor(again, selfPickup)) });
      next = null;
    }
  } else if (stepNo === S_DOCS || stepNo === S_DOCS_NA) {
    // Step 10 Yes → skip Step 11. Step 10 No → Step 11 (inform office), then the DO carries on.
    if (stepNo === S_DOCS && outcome !== 'no') { if (!isSettled(by.get(S_DOCS_NA))) writes.push({ ...blankRow(d, S_DOCS_NA), status: 'skipped' }); }
    if (stepNo === S_DOCS && outcome === 'no') next = S_DOCS_NA;
    else if (selfPickup) {
      // Self Pickup: no LR steps (12, 13) — the DO is finished.
      if (!isSettled(by.get(S_LR_CHECK))) writes.push({ ...blankRow(d, S_LR_CHECK), status: 'skipped' });
      next = null;
    } else next = S_LR_CHECK;
  } else if (stepNo === S_LR_CHECK) {
    // OK (all 5 ticks) → Step 13. Not OK → stays at Step 12 (deriveFlow) until OK.
    next = outcome === 'not_ok' ? null : S_LR;
  } else if (stepNo === 2 || stepNo === S_LR) next = null;   // 2 → On hold (Step 3 starts on "stock available") · 13 → DO finished
  if (next) writes.push({ ...blankRow(d, next), planned_at: addMin(now, tatFor(next, selfPickup)) });
  await saveRows(writes);
  const k = `step_${showNo(stepNo)}`;
  void log(d, `Step ${showNo(stepNo)} ${stepDef(stepNo).short} · ${OUTCOME_WORD[outcome]}`,
    { [k]: 'pending' }, { [k]: OUTCOME_WORD[outcome], ...(opts.remark?.trim() ? { remark: opts.remark.trim() } : {}),
      ...(stepNo === S_LR && opts.lrNumber?.trim() ? { lr_number: `LR No ${opts.lrNumber.trim()}` } : {}), ...(opts.filePath ? { lr_file: opts.filePath } : {}),
      ...(opts.stickerPhotoPath ? { sticker_photo: opts.stickerPhotoPath } : {}), ...(opts.barrelPhotoPath ? { barrel_photo: opts.barrelPhotoPath } : {}),
      ...(opts.stickerPhotoExtra?.length ? { sticker_photo_extra: opts.stickerPhotoExtra } : {}), ...(opts.barrelPhotoExtra?.length ? { barrel_photo_extra: opts.barrelPhotoExtra } : {}),
      ...(isChecklistStep ? { checklist: opts.checklist ?? {} } : {}) });
}

/**
 * 2026-12-19: add / fix the LR number on the LR step that holds the LR file (new
 * Step 13, or the old Step 12 of DOs finished before fd05e8b). Writes only
 * lr_number on that row — status, done_at and done_by stay as they are.
 * Returns the old and new number plus the file path (for the Dispatch side).
 */
export async function saveLrNumber(d: BhiwandiDO, stepNo: number, lrNumber: string): Promise<{ old: string | null; next: string; filePath: string }> {
  const next = lrNumber.trim();
  if (!next) throw new Error('Enter the LR number.');
  if (stepNo !== S_LR && stepNo !== S_LR_CHECK) throw new Error('The LR number goes on the LR step.');
  const rows = await freshRows(d.key);
  const row = rows.find(r => r.step_no === stepNo && !!r.file_path);
  if (!row) throw new Error(STALE_MSG);
  const old = row.lr_number?.trim() || null;
  if (old === next) return { old, next, filePath: row.file_path! };
  const { data, error } = await supabase.from('godown_steps').update({ lr_number: next })
    .eq('movement_key', d.key).eq('step_no', stepNo).not('file_path', 'is', null).is('removed_at', null).select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error(STALE_MSG);
  void log(d, old ? `LR No changed: ${old} → ${next}` : `LR No added: — → ${next}`,
    { lr_number: old }, { lr_number: next, step: showNo(stepNo) });
  return { old, next, filePath: row.file_path! };
}

/** On hold → stock is now available: Step 1 becomes Yes, Step 3 starts. */
export async function markStockAvailable(d: BhiwandiDO, opts: { by: string; remark?: string }) {
  const rows = await freshRows(d.key);
  if (deriveFlow(rows, isSelfPickupDO(d)).state !== 'hold') throw new Error(STALE_MSG);
  const now = new Date().toISOString();
  const s1 = rows.find(r => r.step_no === 1);
  // The hold (Step 1 No: who / when / remark) goes into Step 1's hold_history with who resumed it.
  const entry: HoldEntry = { hold_by: s1?.done_by ?? null, hold_at: s1?.done_at ?? null, reason: s1?.remark ?? null, resumed_by: opts.by, resumed_at: now };
  await saveRows([
    { ...blankRow(d, 1), status: 'done', planned_at: s1?.planned_at ?? null, done_at: now, done_by: opts.by, remark: opts.remark?.trim() || null,
      hold_history: [...(s1?.hold_history ?? []), entry] },
    { ...blankRow(d, 3), planned_at: addMin(now, tatFor(3, isSelfPickupDO(d))) },
  ]);
  void log(d, 'Step 1 Confirm stock · Yes (stock now available)', { step_1: 'No (on hold)' }, { step_1: 'Yes' });
}

/**
 * Takes back the most recent click. Later rows are reset (never deleted).
 * 2026-12-21: returns clearedLr = this undo took away a done LR step that held
 * the LR file (Step 13, or the old Step 12) — the caller then takes the DO's LR
 * off Dispatch too (unlinkBhiwandiLr).
 */
export async function undoLastStep(d: BhiwandiDO, expectedStep?: number): Promise<{ clearedLr: boolean }> {
  const rows = await freshRows(d.key);
  const target = rows.filter(isSettled).sort((a, b) => b.done_at!.localeCompare(a.done_at!))[0];
  if (!target) throw new Error('Nothing to undo on this DO.');
  // The confirm named a step — if someone changed the DO meanwhile, don't undo a different one.
  if (expectedStep && target.step_no !== expectedStep) throw new Error(STALE_MSG);
  const selfPickup = isSelfPickupDO(d);
  // 2026-12-16: "planned − TAT" = when the step started. A step planned before
  // BHIWANDI_TAT_CHANGE used the old TAT (rows are reset, not re-created, so
  // their created_at can't tell — the result's own date decides).
  const startedAt = (plannedAt: string, stepNo: number) => {
    const t = addMin(plannedAt, -tatFor(stepNo, selfPickup));
    return Date.parse(t) < Date.parse(BHIWANDI_TAT_CHANGE) ? addMin(plannedAt, -(OLD_TAT_MIN[stepNo] ?? tatFor(stepNo, selfPickup))) : t;
  };
  const s2 = rows.find(r => r.step_no === 2);
  // Undoing a "Yes after hold": Step 1 goes back to No (its time = Step 2's planned − Step 2 TAT).
  const backToHold = target.step_no === 1 && target.status === 'done' && isSettled(s2);
  // 2026-12-21: that resume's hold_history entry comes off again, and the hold's who / when / remark go back on Step 1.
  const hist = target.hold_history ?? [];
  const lastHold = backToHold && sameTime(hist[hist.length - 1]?.resumed_at, target.done_at) ? hist[hist.length - 1] : undefined;
  const writes: GodownStepRow[] = [backToHold
    ? { ...target, status: 'no', done_at: lastHold?.hold_at ?? (s2!.planned_at ? startedAt(s2!.planned_at, 2) : s2!.done_at),
        done_by: lastHold?.hold_by ?? null, remark: lastHold?.reason ?? null, hold_history: lastHold ? hist.slice(0, -1) : hist }
    : { ...target, status: 'pending', done_at: null, done_by: null, remark: null, file_path: null, sticker_photo_path: null, barrel_photo_path: null, sticker_photo_extra: [], barrel_photo_extra: [], checklist: null, lr_number: null }];
  // Undoing Step 7 (Resolve) → the step it sent back for a re-check (4 or 6) becomes Not OK again
  // (its time = Step 7's planned − Step 7 TAT, the moment Not OK was clicked; its remark was kept).
  // 2026-12-16: the re-check was planned with the new TAT, or the old one before the change.
  const recheckPlanned = (stepNo: number) => [tatFor(stepNo, selfPickup), OLD_TAT_MIN[stepNo]].filter(Boolean).map(m => addMin(target.done_at!, m));
  const recheck = target.step_no === S_RESOLVE && target.status === 'done'
    ? rows.find(r => (r.step_no === 4 || r.step_no === S_CHECK) && r.status === 'pending' && !!r.planned_at && recheckPlanned(r.step_no).includes(r.planned_at))
    : undefined;
  if (recheck) writes.push({ ...recheck, status: 'not_ok', done_at: target.planned_at ? startedAt(target.planned_at, S_RESOLVE) : target.done_at, planned_at: recheck.planned_at });
  for (const r of rows) {
    if (showNo(r.step_no) <= showNo(target.step_no) || (backToHold && r.step_no === 2)) continue;
    writes.push({ ...blankRow(d, r.step_no) });
  }
  await saveRows(writes);
  const k = `step_${showNo(target.step_no)}`;
  const was = target.status === 'no' ? 'No' : target.status === 'not_ok' ? 'Not OK' : 'Done';
  const heldLr = (r: GodownStepRow) => (r.step_no === S_LR || r.step_no === S_LR_CHECK) && r.status === 'done' && !!r.file_path;
  const clearedLr = (!backToHold && heldLr(target)) || rows.some(r => showNo(r.step_no) > showNo(target.step_no) && heldLr(r));
  void log(d, `Undo Step ${showNo(target.step_no)} ${stepDef(target.step_no).short}`, { [k]: was, ...(clearedLr && target.lr_number ? { lr_number: target.lr_number } : {}) },
    { [k]: backToHold ? 'No (on hold)' : 'pending', ...(clearedLr ? { lr_number: null } : {}) });
  return { clearedLr };
}

/**
 * Delete in the drawer: removes the DO from Bhiwandi only. Stamps removed_* on
 * EVERY godown_steps row of the DO (rows are never deleted). The DO in Stock
 * Movements and the stock are not touched. A removed DO never comes back
 * (loadBhiwandi skips it and never re-starts it).
 */
export async function removeFromBhiwandi(d: BhiwandiDO, opts: { by: string; reason?: string }) {
  const reason = opts.reason?.trim() || null;
  const { data, error } = await supabase.from('godown_steps')
    .update({ removed_at: new Date().toISOString(), removed_by: opts.by, removed_reason: reason })
    .eq('movement_key', d.key).select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error('Could not remove this DO — no Bhiwandi rows were found.');
  void logActivity({
    module: 'godown_steps', recordId: d.doNumber, recordLabel: `Bhiwandi · DO ${d.doNumber} removed`, action: 'update',
    before: { removed: false }, after: { removed: true, reason },
  });
}
