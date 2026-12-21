// Dispatch Board (Kanban) workflow — the 11 dispatch steps + Done, and the
// rules that place every order / dispatch entry on the board. Pure functions
// only (no store, no Supabase), so Dispatch.tsx and the board components
// share one source of truth.
//
// Two kinds of cards:
//   ORDER card — one per order that was sent to Dispatch and still has
//     barrels left (totalRemaining > 0). Lives in steps 1–8.
//   ENTRY card — one per dispatch entry, in steps 8–11 / Done. Since
//     2026-10-22 these move only by button clicks saved in dispatch_steps
//     (entry_id = the entry) — see entryPosition. Until then they moved by
//     themselves from the entry's invoice no. / LR files / email.
// Nothing here ever changes an order's status (orderDispatchComplete only
// decides WHEN the store may auto-mark one Delivered — 2026-11-18).
import type { Customer, DispatchEntry, DispatchFulfillmentType, Order } from './types';
import { remainingByLine, totalRemaining, BOARD_GO_LIVE_AT, dispatchOrderView, hasClosedQty, SHORT_CLOSED } from './utils';
import { coaNotRequiredForItems } from './coaAge';

export type StepNo = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11;
/** Board column: steps 1–11, or 12 = Done. */
export type ColumnNo = StepNo | 12;
export const DONE_COLUMN = 12 as const;
/** An entry card's column: its Step 8–11, or Done. */
export type EntryColumn = 8 | 9 | 10 | 11 | 12;

export interface StepDef {
  no: ColumnNo;
  title: string;
  subtitle: string;
  how: string;
  tatHours: number;
  rule?: string;       // purple rule line
}

export const DISPATCH_STEPS: StepDef[] = [
  { no: 1, title: 'Payment Received', subtitle: 'Check receipt of payment', how: 'Bank account', tatHours: 4, rule: 'Advance orders only — credit orders start at step 2' },
  { no: 2, title: 'Overdue Check', subtitle: 'Check overdue bills', how: 'Tally Prime', tatHours: 1 },
  { no: 3, title: 'Management Approval', subtitle: 'Confirm with management', how: 'WhatsApp / Phone', tatHours: 1, rule: 'Only if bills are overdue' },
  { no: 4, title: 'Collect Payment', subtitle: 'Request & receive overdue payment', how: 'WhatsApp / Phone', tatHours: 1, rule: 'Only if management says yes' },
  { no: 5, title: 'Material Check', subtitle: 'Material available or not', how: 'WhatsApp', tatHours: 1 },
  { no: 6, title: 'Transporter & DO', subtitle: 'Transporter confirmation & issue DO', how: 'Manual', tatHours: 12 },
  { no: 7, title: 'Pickup', subtitle: 'Check pickup of material', how: 'Phone', tatHours: 24 },
  // 2026-10-23: 8–11 complete by themselves once their proof exists —
  // 8 when the entry is saved with an invoice no. and an Invoice / Eway Bill
  // file, 9 when the Bhiwandi email is sent (2026-10-30), 10 when it's saved
  // with an LR file, 11 when Email to Client is sent (NewDispatchEntry →
  // autoCompleteEntrySteps). The "Invoice done" / "Bhiwandi informed" / "LR
  // received" / "Documents sent" buttons are only a fallback, blocked until
  // that proof exists (entryStepBlock).
  { no: 8, title: 'Invoice', subtitle: 'Prepare invoice + attach documents', how: 'Tally → Dispatch entry', tatHours: 1, rule: 'Needs the invoice no., an Invoice / Eway Bill file and every other document this customer needs (COA, Supplier Portal) on the dispatch entry — LR comes at Step 10' },
  { no: 9, title: 'Send Invoice to Bhiwandi', subtitle: 'Email invoice and eway bill to Bhiwandi', how: 'Email', tatHours: 1 },
  { no: 10, title: 'Get LR', subtitle: 'Get LR from transporter', how: 'WhatsApp → Mail', tatHours: 24, rule: 'Delivery only — Self Pickup skips this. Needs an LR file' },
  { no: 11, title: 'Send Documents', subtitle: 'Email the documents to the party', how: 'Email to Client', tatHours: 30, rule: 'Only Email to Client — the documents are already attached at Step 8 (LR at Step 10)' },
  { no: 12, title: 'Email Sent', subtitle: 'Completed', how: '', tatHours: 0, rule: 'Step 11 done in the last 7 days' },
];

export const stepDef = (no: ColumnNo): StepDef => DISPATCH_STEPS[no - 1];

/** Shown on order cards as the person doing steps 1–7. */
export const DISPATCH_DOER_NAME = 'Samata';

/** Hold reasons, by the step the card was put on hold at. */
export const HOLD_REASONS: Partial<Record<StepNo, string>> = {
  1: 'waiting for payment',
  3: 'management said no',
  5: 'waiting for material',
};

/** Entries emailed longer ago than this drop off the Done column. */
export const DONE_WINDOW_DAYS = 7;

// ── Time (TAT) ────────────────────────────────────────────────────────────
// THE one place a step's planned time is calculated. Clock hours for now;
// switch this function to working hours later without touching callers.
export function plannedAtFor(startIso: string | undefined, stepNo: ColumnNo): string | undefined {
  if (!startIso) return undefined;
  const start = new Date(startIso).getTime();
  if (Number.isNaN(start)) return undefined;
  return new Date(start + stepDef(stepNo).tatHours * 3600000).toISOString();
}

// ── Saved step records (dispatch_steps table, Phase 2) ───────────────────
export type StepRecordStatus = 'done' | 'skipped' | 'hold';
export interface DispatchStepRecord {
  id: string;
  orderId: string;
  // Steps 8–11: the dispatch entry this row belongs to (steps 1–7: none).
  entryId?: string;
  round: number;
  stepNo: number;
  status: StepRecordStatus;
  plannedAt?: string;
  // done/skipped: when it was completed. hold: when the hold was resumed
  // (undefined while still on hold).
  doneAt?: string;
  doneBy?: string;
  remark?: string;
  createdAt?: string;
}

// ── Helpers ───────────────────────────────────────────────────────────────
// Entries bulk-imported from old "Delivered" orders (before the Dispatch
// module existed) — hidden from the board and never counted as a round.
export const isImportedEntry = (e: DispatchEntry) => e.createdBy === 'system-import';

// 2026-11-18: auto "Delivered" in Orders. An order is auto-marked Delivered
// (store's autoMarkOrderDeliveredFromDispatch) only when its WHOLE dispatch is
// finished: still Order Confirmed (or legacy Order Pending for Dispatch),
// nothing left to dispatch (totalRemaining = 0 on the Dispatch snapshot), and
// EVERY dispatch entry (round) has its documents sent (email_sent_at, the
// Delivered pill's rule) AND its Step 11 row finished. Imported entries have
// no steps and are only counted for qty. A partial order stays as it is.
// The backfill query (docs/sql/auto_delivered_backfill.sql) is the same rule.
export const AUTO_DELIVERED_FROM_STATUSES: readonly string[] = ['Order Confirmed', 'Order Pending for Dispatch'];
export function orderDispatchComplete(
  order: { id: string; status: string; items: { seq: number; qty: number }[]; dispatchSnapshot?: Partial<Order> | null; closedQty?: Record<string, number> | null },
  entries: Pick<DispatchEntry, 'id' | 'orderId' | 'items' | 'createdBy' | 'emailSentAt'>[],
  step11DoneEntryIds: ReadonlySet<string>,
): boolean {
  if (!AUTO_DELIVERED_FROM_STATUSES.includes(order.status)) return false;
  const own = entries.filter(e => e.orderId === order.id);
  const tracked = own.filter(e => !isImportedEntry(e as DispatchEntry));
  if (!tracked.length) return false;
  if (totalRemaining(order, own) > 0) return false;
  return tracked.every(e => !!e.emailSentAt && step11DoneEntryIds.has(e.id));
}

// 2026-11-23: the opposite of auto-Delivered. A "Delivered" order whose
// dispatch is no longer complete — barrels left again on the Dispatch snapshot
// (totalRemaining, same count as isFullyDispatched), e.g. an entry's qty was
// lowered or an entry deleted — goes back to Order Confirmed (store's
// revertOrderDeliveredIfPendingAgain), so the pending barrels show on the
// board again. Only when it was AUTO-marked Delivered (deliveredMarkWasAuto):
// a manual Delivered (mis@ / shishir@) and old orders stay as they are.
export function orderDeliveredButPending(
  order: { id: string; status: string; items: { seq: number; qty: number }[]; dispatchSnapshot?: Partial<Order> | null; closedQty?: Record<string, number> | null },
  entries: Pick<DispatchEntry, 'orderId' | 'items'>[],
): boolean {
  if (order.status !== 'Delivered') return false;
  return totalRemaining(order, entries.filter(e => e.orderId === order.id)) > 0;
}
// 2026-12-21 (TKT-2026-034): the status the automatic mark writes once the
// whole dispatch is finished (orderDispatchComplete — closed qty counts as not
// pending): 'Short Closed' when the order's balance was closed (Close Balance
// Order), else 'Delivered'. A Short Closed order is never moved back
// (orderDeliveredButPending only looks at Delivered).
export const autoCompleteStatus = (order: { closedQty?: Record<string, number> | null }): 'Delivered' | 'Short Closed' =>
  hasClosedQty(order) ? SHORT_CLOSED : 'Delivered';
export const SHORT_CLOSED_LOG_NOTE = 'Auto-marked Short Closed from Dispatch (balance closed, Step 11 done for every round)';

/**
 * 2026-12-21 (TKT-2026-034): which button an ORDER row of the board gets —
 * never an entry row. 'cancel' = no dispatch entry at all (whole order is
 * cancelled); 'close' = at least one entry and barrels still pending (only
 * the pending qty is closed). Only while the order row is on the board (sent
 * to Dispatch, Order Confirmed / legacy Order Pending for Dispatch, remaining > 0).
 */
export function orderCancelCloseAction(
  order: Pick<Order, 'id' | 'status' | 'sentToDispatchAt' | 'items' | 'dispatchSnapshot' | 'closedQty'>,
  orderEntries: Pick<DispatchEntry, 'orderId' | 'items'>[],
): 'cancel' | 'close' | null {
  if (!order.sentToDispatchAt || !AUTO_DELIVERED_FROM_STATUSES.includes(order.status)) return null;
  const own = orderEntries.filter(e => e.orderId === order.id);
  if (totalRemaining(order, own) <= 0) return null;
  return own.length === 0 ? 'cancel' : 'close';
}

// Every automatic mark's History Log label has this (AUTO_DELIVERED_LOG_NOTE,
// AUTO_DELIVERED_SAFETY_LOG_NOTE, the 2026-11-18 backfill).
export const AUTO_DELIVERED_LABEL_MARK = 'Auto-marked Delivered from Dispatch';
/** Was the order's LAST move to Delivered the automatic one? Pass that History Log line's label. */
export const deliveredMarkWasAuto = (lastDeliveredLabel: string | null | undefined): boolean =>
  !!lastDeliveredLabel && lastDeliveredLabel.includes(AUTO_DELIVERED_LABEL_MARK);

// 2026-11-23 (user rule): an order belongs in Dispatch (any tab, the search,
// the counts) only if it has at least one dispatch entry OR was sent to
// Dispatch (sent_to_dispatch_at / SO No.). A Delivered order marked by hand in
// Orders that never went through Dispatch (ORD-2026-743, ORD-2026-817) stays
// out — it is still Delivered in Orders.
export const orderBelongsInDispatch = (
  o: Pick<Order, 'sentToDispatchAt' | 'soNumber'>,
  hasDispatchEntry: boolean,
): boolean => hasDispatchEntry || !!o.sentToDispatchAt || !!o.soNumber;

/** Advance payment terms need the step 1 payment-receipt check. */
export const needsPaymentCheck = (pay: string | undefined) => /advance/i.test(pay || '');

/** An order's Delivery / Self Pickup / Direct Transporter: its own type first,
 *  then the customer's usual one (customers only have Delivery / Self Pickup). */
export function orderFulfillmentFor(o: Pick<Order, 'fulfillmentType'>, customerType?: string): DispatchFulfillmentType | 'not_set' {
  if (o.fulfillmentType === 'delivery' || o.fulfillmentType === 'self_pickup' || o.fulfillmentType === 'porter' || o.fulfillmentType === 'direct_transporter' || o.fulfillmentType === 'warehouse_transfer') return o.fulfillmentType;
  // 2026-12-21: the old code of Porter ('portal'), if one was saved before the rename.
  if ((o.fulfillmentType as string) === 'portal') return 'porter';
  if (customerType === 'Delivery') return 'delivery';
  if (customerType === 'Self Pickup') return 'self_pickup';
  return 'not_set';
}

export const entryHasLr = (e: DispatchEntry) => (e.lrFiles?.length ?? 0) > 0 || !!e.lrUrl;
/** At least one Invoice / Eway Bill file (or the legacy single-file column). */
export const entryHasInvoiceFile = (e: DispatchEntry) => (e.invoiceEwayBillFiles?.length ?? 0) > 0 || !!e.invoiceEwayBillUrl;

// Timestamps arrive in more than one format (Supabase's "2026-09-26
// 05:27:07+00" vs JS's "…Z"), so always compare them as real times.
const ms = (iso: string | undefined) => (iso ? new Date(iso).getTime() : NaN);
const byTime = (a: string | undefined, b: string | undefined) => (ms(a) || 0) - (ms(b) || 0);
const latestIso = (values: (string | undefined)[]): string | undefined =>
  values.filter((v): v is string => !!v && !Number.isNaN(ms(v))).sort(byTime).pop();

/** Anything that started before the board went live starts its timer at go-live. */
const isBeforeGoLive = (iso: string | undefined) => !!iso && ms(iso) < ms(BOARD_GO_LIVE_AT);
const goLiveFloor = (startIso: string | undefined, legacy: boolean) =>
  legacy ? latestIso([startIso, BOARD_GO_LIVE_AT]) : startIso;

export const mapStepFromDB = (r: any): DispatchStepRecord => ({
  id: r.id,
  orderId: r.order_id,
  entryId: r.entry_id ?? undefined,
  round: r.round ?? 1,
  stepNo: r.step_no,
  status: r.status,
  plannedAt: r.planned_at ?? undefined,
  doneAt: r.done_at ?? undefined,
  doneBy: r.done_by ?? undefined,
  remark: r.remark ?? undefined,
  createdAt: r.created_at ?? undefined,
});

// ── DOs linked to an order (stock_movements.order_id, 2026-10-16) ─────────
// Step 6 "Transporter & DO" completes when the DO is EMAILED to the client,
// not when it is saved. A DO saved from the Board carries its order + round;
// while any DO of the card's current round is not emailed (or Step 6 was
// undone after the email), the card stays at Step 6 and shows it.
// 2026-11-03 (one DO, many products): a DO can have several product lines
// (one stock_movements row each, same do_number). Everything on the board
// counts a DO ONCE — LinkedDO is the whole DO (groupLinkedDOs below), with
// its lines in `lines`.
export interface LinkedDOLine {
  id: string;
  orderLineSeq?: number;    // stock_movements.order_line_seq (null on old rows)
  billingName?: string;
  whLotNo?: string;         // 2026-11-03: for the Step 6 Undo confirm ("101010 ×15")
  articles?: number;
  warehouse?: string;       // 2026-11-17: stock_movements.warehouse — isWadaDispatch
}
export interface LinkedDO {
  id: string;               // line 1's id — what "Open DO" opens (the form loads every line)
  doNumber?: string;
  orderId: string;
  round: number;
  emailSentAt?: string;     // set only when EVERY line is emailed
  articles?: number;        // Number of Articles (barrels), all lines — what deleting the DO adds back to stock
  lines: LinkedDOLine[];
}
export const mapLinkedDOFromDB = (r: any): LinkedDO => ({
  id: r.id,
  doNumber: r.do_number ?? undefined,
  orderId: r.order_id,
  round: r.dispatch_round ?? 1,
  emailSentAt: r.email_sent_at ?? undefined,
  articles: Number(r.num_articles) || 0,
  lines: [{
    id: r.id, orderLineSeq: r.order_line_seq ?? undefined, billingName: r.billing_name ?? undefined,
    whLotNo: r.wh_lot_no ?? undefined, articles: Number(r.num_articles) || 0,
    warehouse: r.warehouse ?? undefined,
  }],
});

// ── Wada DO → no Step 9 (2026-11-17) ──────────────────────────────────────
// A dispatch whose DO(s) were ALL issued from the Wada warehouse never goes
// to Bhiwandi, so Step 9 "Send Invoice to Bhiwandi" is skipped: the entry
// goes from Step 8 to Step 10 (Delivery) or 11 (Self Pickup). Worked out from
// the round's linked DOs every time — no dispatch_steps row is written, so
// open entries already waiting at Step 9 move on by themselves. Mixed DOs
// (Wada + any other warehouse), or no linked DO, keep Step 9.
export const WADA_STEP9_NOTE = 'Wada DO – not needed';
export const isWadaWarehouse = (w?: string | null) => (w || '').trim().toLowerCase() === 'wada';
/** The DO(s) linked to this order + round are all from Wada (and there is at least one). */
export function isWadaDispatch(linked: { orderId: string; round: number; lines: { warehouse?: string }[] }[], orderId: string, round: number): boolean {
  const lines = linked.filter(d => d.orderId === orderId && d.round === round).flatMap(d => d.lines);
  return lines.length > 0 && lines.every(l => isWadaWarehouse(l.warehouse));
}
/** Options for the Step 8–11 rules of one entry. skipStep9 = isWadaDispatch for its round. */
export interface EntryFlowOpts { skipStep9?: boolean }

/** "S-0012 (2 products: 101010 ×15, 202020 ×25)" — the Step 6 Undo confirm / log. */
export const linkedDoSummary = (d: LinkedDO) =>
  `${d.doNumber || '—'} (${d.lines.length} product${d.lines.length === 1 ? '' : 's'}: ${d.lines.map(l => `${l.whLotNo || '—'} ×${l.articles ?? 0}`).join(', ')})`;

/** stock_movements rows → one LinkedDO per DO number (a row with no DO number stands alone). */
export function groupLinkedDOs(rows: any[]): LinkedDO[] {
  const sorted = [...rows].sort((a, b) => (Number(a.do_line_no) || 1) - (Number(b.do_line_no) || 1));
  const byDo = new Map<string, LinkedDO>();
  for (const r of sorted) {
    const one = mapLinkedDOFromDB(r);
    const k = r.do_number ? `do:${r.do_number}` : `id:${r.id}`;
    const have = byDo.get(k);
    if (!have) { byDo.set(k, one); continue; }
    have.articles = (have.articles || 0) + (one.articles || 0);
    have.lines.push(...one.lines);
    if (!one.emailSentAt) have.emailSentAt = undefined;
  }
  return [...byDo.values()];
}

const normName = (s?: string) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * 2026-11-21: barrels per order line on the given DO lines — the SUM of every
 * row of that line (one row per lot; several lots of one line is normal). A
 * DO line saved before order_line_seq existed is matched by its billing name.
 */
export function doBarrelsByLine(liveOrder: Order, lines: Pick<LinkedDOLine, 'orderLineSeq' | 'billingName' | 'articles'>[]): Map<number, number> {
  const order = dispatchOrderView(liveOrder);
  const out = new Map<number, number>();
  for (const l of lines) {
    const seq = l.orderLineSeq ?? order.items.find(i => !!normName(i.desc) && normName(i.desc) === normName(l.billingName))?.seq;
    if (seq == null) continue;
    out.set(seq, (out.get(seq) ?? 0) + (Number(l.articles) || 0));
  }
  return out;
}

/**
 * Order lines that still have barrels left AFTER the given DOs — what
 * "+ New DO (another warehouse)" opens rows for. 2026-11-21: per line, the
 * barrels of ALL its DO rows are summed (doBarrelsByLine) — a line partly on
 * a DO (4 of 10) is offered again with the rest (6); before, any DO row made
 * the whole line count as covered. `left` = remaining minus those barrels.
 */
export function orderLinesWithoutDo(liveOrder: Order, entries: DispatchEntry[], dos: { lines: LinkedDOLine[] }[]) {
  const order = dispatchOrderView(liveOrder);
  const onDo = doBarrelsByLine(order, dos.flatMap(d => d.lines));
  const remaining = remainingByLine(order, entries);
  return order.items
    .map(i => ({ seq: i.seq, desc: (i.desc || '').trim(), left: Math.max(0, (remaining.get(i.seq) ?? 0) - (onDo.get(i.seq) ?? 0)) }))
    .filter(l => l.left > 0);
}

export interface DoPending {
  dos: LinkedDO[];          // every DO linked to this order + round
  notEmailed: LinkedDO[];   // the ones not emailed yet
  open: LinkedDO;           // what "Open DO → Email to Client" opens: first not emailed, else the latest
}
const doTime = (d: LinkedDO) => d.emailSentAt;
export function doPendingFor(linked: LinkedDO[], orderId: string, round: number): DoPending | undefined {
  const dos = linked.filter(d => d.orderId === orderId && d.round === round);
  if (!dos.length) return undefined;
  const notEmailed = dos.filter(d => !d.emailSentAt);
  const latest = [...dos].sort((a, b) => byTime(doTime(a), doTime(b))).pop()!;
  return { dos, notEmailed, open: notEmailed[0] || latest };
}

/** At Step 6, every linked DO of the round already emailed — Step 6 can be marked done without a new email. */
export const step6AlreadyEmailed = (card: { position: OrderPosition; doPending?: DoPending }) =>
  card.position.step === 6 && !card.position.hold && !!card.doPending && card.doPending.notEmailed.length === 0;

/** The amber line on a Step 6 card / drawer row. */
export function doPendingText(p: DoPending): string {
  const one = p.dos.length === 1 ? p.dos[0] : null;
  if (p.notEmailed.length > 0) {
    return one
      ? `DO ${one.doNumber || '—'} saved · Email not sent yet — Step 6 completes when the DO is emailed to the client.`
      : `${p.dos.length} DOs saved · ${p.notEmailed.length} not emailed — Step 6 completes when every DO is emailed to the client.`;
  }
  // Every DO emailed but Step 6 not done (emailed by a login without board
  // access, or Step 6 was undone) — "Mark Step 6 done" completes it.
  return one
    ? `DO ${one.doNumber || '—'} already emailed · Step 6 not marked done yet.`
    : `${p.dos.length} DOs already emailed · Step 6 not marked done yet.`;
}

// ── Undo last step (admins) ───────────────────────────────────────────────
// The most recent click on the given steps 1–7 rows. One click can write several
// rows in one insert (e.g. "No overdue ✓" = step 2 done + 3, 4 skipped) —
// they share one created_at, so they're undone together. A Resume is an
// update (a hold row's done_at), timed by that done_at; undoing it just
// clears done_at again so the card goes back on hold.
export type LastStepClick =
  | { kind: 'delete'; rows: DispatchStepRecord[]; at: string }
  | { kind: 'unresume'; row: DispatchStepRecord; at: string };

function lastStepClick(orderRecords: DispatchStepRecord[]): LastStepClick | null {
  const rows = orderRecords.filter(r => r.stepNo >= 1 && r.stepNo <= 7);
  let best: LastStepClick | null = null;
  const later = (at: string | undefined) => !!at && (!best || ms(at) > ms(best.at));
  for (const r of rows) {
    if (later(r.createdAt)) best = { kind: 'delete', rows: [r], at: r.createdAt! };
    if (r.status === 'hold' && r.doneAt && later(r.doneAt)) best = { kind: 'unresume', row: r, at: r.doneAt };
  }
  if (best?.kind === 'delete') {
    const at = best.at;
    best = { kind: 'delete', at, rows: rows.filter(r => r.createdAt && ms(r.createdAt) === ms(at)).sort((a, b) => a.stepNo - b.stepNo) };
  }
  return best;
}

/**
 * What an ORDER row's Undo takes back: the last click of the order's open
 * round only, so a finished entry never loses a step. Steps 1–4 are once per
 * order, so they can be undone only until the order has its first entry.
 */
export function lastOpenRoundClick(orderRecords: DispatchStepRecord[], orderEntries: DispatchEntry[]): LastStepClick | null {
  const round = realEntriesOf(orderEntries).length + 1;
  return lastStepClick(orderRecords.filter(r => r.round === round && (r.stepNo >= 5 || orderEntries.length === 0)));
}

/**
 * The most recent Step 8–11 click on ONE dispatch entry (rows with that
 * entry_id) — what "Undo last step" takes back when the drawer was opened
 * from an entry row. Backfilled rows count too, so admins can step back
 * an entry that moved under the old automatic rule.
 */
export function lastEntryStepClick(records: DispatchStepRecord[], entryId: string): LastStepClick | null {
  const rows = records.filter(r => r.entryId === entryId && r.stepNo >= 8 && r.stepNo <= 11 && r.createdAt);
  if (!rows.length) return null;
  // Latest click; rows saved by one click share created_at. A backfill
  // wrote all of an entry's rows at once, so step back the highest step.
  const at = rows.map(r => r.createdAt!).sort(byTime).pop()!;
  const sameClick = rows.filter(r => ms(r.createdAt) === ms(at)).sort((a, b) => a.stepNo - b.stepNo);
  const undo = sameClick.some(r => r.doneBy === 'system-backfill') ? [sameClick[sameClick.length - 1]] : sameClick;
  return { kind: 'delete', at, rows: undo };
}

/** "Step 2 Overdue Check — Done, Step 3 … — Skipped" for the confirm box / log. */
export function describeStepClick(click: LastStepClick): string {
  const one = (r: DispatchStepRecord, what: string) => `Step ${r.stepNo} ${stepDef(r.stepNo as StepNo).title} — ${what}`;
  if (click.kind === 'unresume') return one(click.row, 'Resume');
  return click.rows.map(r => one(r, r.status === 'done' ? 'Done' : r.status === 'skipped' ? 'Skipped' : 'On hold')).join(', ');
}

// ── Step 1–7 buttons ──────────────────────────────────────────────────────
// Each button writes one or more dispatch_steps rows for the card's current
// round. 'hold' puts the card on hold at that step (Resume brings it back).
export interface StepAction {
  label: string;
  primary: boolean;   // black button (manual Done); else white (second choice)
  writes: { stepNo: StepNo; status: StepRecordStatus }[];
}
export const STEP_ACTIONS: Partial<Record<StepNo, StepAction[]>> = {
  1: [
    { label: 'Payment received ✓', primary: true, writes: [{ stepNo: 1, status: 'done' }] },
    { label: 'Not received', primary: false, writes: [{ stepNo: 1, status: 'hold' }] },
  ],
  2: [
    { label: 'No overdue ✓', primary: true, writes: [{ stepNo: 2, status: 'done' }, { stepNo: 3, status: 'skipped' }, { stepNo: 4, status: 'skipped' }] },
    { label: 'Overdue found', primary: false, writes: [{ stepNo: 2, status: 'done' }] },
  ],
  3: [
    { label: 'Mgmt says Yes', primary: true, writes: [{ stepNo: 3, status: 'done' }] },
    { label: 'Mgmt says No', primary: false, writes: [{ stepNo: 3, status: 'hold' }] },
  ],
  4: [{ label: 'Payment received ✓', primary: true, writes: [{ stepNo: 4, status: 'done' }] }],
  5: [
    { label: 'Available ✓', primary: true, writes: [{ stepNo: 5, status: 'done' }] },
    { label: 'Not available', primary: false, writes: [{ stepNo: 5, status: 'hold' }] },
  ],
  6: [{ label: 'DO issued ✓', primary: true, writes: [{ stepNo: 6, status: 'done' }] }],
  7: [{ label: 'Picked up ✓', primary: true, writes: [{ stepNo: 7, status: 'done' }] }],
  // 2026-10-22: Steps 8–11 — one dispatch entry each (entry cards). Each is
  // blocked until the entry has its proof (entryStepBlock; the database
  // refuses 8, 9 and 10 too).
  8: [{ label: 'Invoice done', primary: true, writes: [{ stepNo: 8, status: 'done' }] }],
  9: [{ label: 'Bhiwandi informed', primary: true, writes: [{ stepNo: 9, status: 'done' }] }],
  10: [{ label: 'LR received', primary: true, writes: [{ stepNo: 10, status: 'done' }] }],
  11: [{ label: 'Documents sent', primary: true, writes: [{ stepNo: 11, status: 'done' }] }],
};

/**
 * 2026-10-30: Step 9's fallback for when Bhiwandi was told some other way —
 * "Mark Step 9 done (Bhiwandi already informed)" (board logins). Saved with
 * this exact remark, which is what lets the database accept Step 9 without
 * a Bhiwandi email (enforce_dispatch_entry_step_prereqs).
 */
export const STEP9_MANUAL_REMARK = 'marked manually';
export const STEP9_MANUAL_ACTION: StepAction = {
  label: 'Mark Step 9 done (Bhiwandi already informed)', primary: false, writes: [{ stepNo: 9, status: 'done' }],
};

/**
 * 2026-12-15: Step 9 asks "Send invoice to Bhiwandi for this dispatch?" first.
 *   ✓ Yes → dispatch_entries.bhiwandi_invoice_yes_at / _by; Step 9 then works
 *           exactly as before (Bhiwandi email / "Mark Step 9 done"). "↶ Change
 *           answer" clears it while Step 9 is still open.
 *   ✗ No  → one click: Step 9 'skipped' with the remark "Not needed" (or
 *           "Not needed – <Remark box>") + done_at / done_by. Like the Wada skip:
 *           8 → 10 (Self Pickup 8 → 11), the next step's TAT from Step 8, a
 *           dashed dot, and needsBhiwandiEmail false (client email). "Undo last
 *           step" deletes the row → the question is asked again.
 * Never asked for a Wada DO round (opts.skipStep9) or imported entries, nor
 * once the Bhiwandi email was sent.
 */
// 2026-12-15 (later, user): ✗ No is ONE click, no reason box — remark "Not
// needed", or "Not needed – <remark>" when the drawer's Remark box has text.
export const STEP9_NOT_NEEDED = 'Not needed';
export const STEP9_NOT_NEEDED_PREFIX = `${STEP9_NOT_NEEDED} – `;
export const STEP9_NOT_NEEDED_ACTION: StepAction = {
  label: STEP9_NOT_NEEDED, primary: false, writes: [{ stepNo: 9, status: 'skipped' }],
};
export const step9NotNeededRemark = (remark?: string) =>
  remark?.trim() ? `${STEP9_NOT_NEEDED_PREFIX}${remark.trim()}` : STEP9_NOT_NEEDED;
export const isStep9NotNeeded = (r?: Pick<DispatchStepRecord, 'stepNo' | 'status' | 'remark'>) =>
  !!r && r.stepNo === 9 && r.status === 'skipped'
  && ((r.remark || '') === STEP9_NOT_NEEDED || (r.remark || '').startsWith(STEP9_NOT_NEEDED_PREFIX));
/** Is this entry at Step 9 and still open for the Yes / No question (answered or not)? */
const atOpenStep9 = (e: DispatchEntry, records: DispatchStepRecord[], opts?: EntryFlowOpts) =>
  !isImportedEntry(e) && !opts?.skipStep9 && !e.bhiwandiEmailSentAt && entryPosition(e, records, opts).column === 9;
/** Show the "Send invoice to Bhiwandi?" ✓ Yes / ✗ No question. */
export const step9AskBhiwandi = (e: DispatchEntry, records: DispatchStepRecord[], opts?: EntryFlowOpts) =>
  atOpenStep9(e, records, opts) && !e.bhiwandiInvoiceYesAt;
/** Answered Yes and Step 9 still open → "↶ Change answer". */
export const step9CanChangeAnswer = (e: DispatchEntry, records: DispatchStepRecord[], opts?: EntryFlowOpts) =>
  atOpenStep9(e, records, opts) && !!e.bhiwandiInvoiceYesAt;

/**
 * What a step click may still write, given the rows saved right now. The click
 * came from an out-of-date screen if its own step (the action's first write)
 * is already finished, so nothing is written — not even "No overdue ✓"'s
 * Step 3/4 skips, which would jump a Mgmt approval still waiting. Otherwise
 * only steps with no finished row are written.
 */
export function openStepWrites<W extends { stepNo: number }>(writes: W[], saved: DispatchStepRecord[]) {
  const finished = saved.filter(r => r.status === 'done' || r.status === 'skipped');
  const isFinished = (w: W) => finished.some(r => r.stepNo === w.stepNo);
  return {
    open: writes.length && isFinished(writes[0]) ? [] : writes.filter(w => !isFinished(w)),
    alreadyDone: finished.filter(r => r.stepNo === writes[0]?.stepNo),
  };
}

/**
 * Why an entry's Step 8–11 button can't be pressed yet, or undefined if it
 * can. The same rule the database trigger enforces for 8, 9 and 10
 * (enforce_dispatch_entry_step_prereqs).
 */
export const entryHasInvoice = (e: Pick<DispatchEntry, 'invoiceNumber'>) => !!e.invoiceNumber?.trim();
/** The customer's "required with every dispatch" flags (customers.req_doc_*). */
export type ReqDocFlags = Pick<Customer, 'reqDocInvoice' | 'reqDocEwayBill' | 'reqDocLr' | 'reqDocCoa' | 'reqDocSupplierPortal' | 'reqDocTermCard'>;
/**
 * 2026-12-17 user rule: at Step 8 the user attaches EVERY document the
 * customer needs — Invoice / Eway Bill (always), plus COA, Supplier Portal and
 * Term Card Attachment when the customer requires them. Only the LR comes later (Step 10, from the
 * transporter). Step 11 is then just Email to Client. Returns the labels
 * still missing on the entry (COA not for Tops / Residue entries).
 */
export function step8MissingDocs(e: DispatchEntry, customer?: ReqDocFlags): string[] {
  const missing: string[] = [];
  if (!entryHasInvoiceFile(e)) missing.push('Invoice / Eway Bill');
  if (customer?.reqDocCoa && !coaNotRequiredForItems(e.items) && !((e.coaFiles?.length ?? 0) > 0 || !!e.coaUrl)) missing.push('COA');
  if (customer?.reqDocSupplierPortal && !e.supplierPortalUrl) missing.push('Supplier Portal');
  if (customer?.reqDocTermCard && !e.termCardAttachmentUrl) missing.push('Term Card Attachment');
  return missing;
}
// 2026-11-13: opts.lrOptional = a Direct Delivery entry — Step 10 may be
// completed without an LR (the trigger allows it for such rounds too).
// 2026-12-17: opts.customer = the customer's required-document flags, for Step 8.
export function entryStepBlock(e: DispatchEntry, stepNo: number, opts?: { lrOptional?: boolean; customer?: ReqDocFlags }): string | undefined {
  if (stepNo === 8) {
    const noInvoiceNo = !entryHasInvoice(e);
    const missing = step8MissingDocs(e, opts?.customer);
    if (noInvoiceNo || missing.length) {
      const parts = [noInvoiceNo ? 'Add invoice no.' : '', missing.length ? `${noInvoiceNo ? 'and attach' : 'Attach'} ${missing.join(', ')}` : ''].filter(Boolean);
      const forCustomer = missing.some(m => m !== 'Invoice / Eway Bill') ? ' (required for this customer)' : '';
      return `${parts.join(' ')} first${forCustomer}`;
    }
  }
  if (stepNo === 9 && !e.bhiwandiEmailSentAt) return 'Send email to Bhiwandi first';
  if (stepNo === 10 && !entryHasLr(e) && !opts?.lrOptional) return 'Upload LR first';
  // 2026-10-23: Step 11 needs Email to Client actually sent (email_sent_at).
  // Checked in the app only — the database trigger covers 8, 9 and 10.
  if (stepNo === 11 && !e.emailSentAt) return 'Send Email to Client first';
  return undefined;
}

/**
 * 2026-11-03: Step 11 "Send through WhatsApp" (since 2026-11-04 on the entry
 * page, NewDispatchEntry.tsx — no longer in the Dispatch drawer; written by
 * markEntryDocsSentWhatsApp in dispatchEntrySteps.ts). The app sends nothing — it records that the documents went out
 * on WhatsApp (email_sent_at + docs_sent_via = 'whatsapp'), then writes Step
 * 11 like the email does. Shown while the entry is AT Step 11 (so 8, 9 and
 * 10 are finished — entryPosition) and not sent yet; never for imported
 * entries. Blocked while a document this customer requires with every
 * dispatch (customers.req_doc_*) is not saved on the entry — the same list
 * the entry page enforces from Step 11 (LR not for Self Pickup).
 */
export const STEP11_WHATSAPP_LABEL = 'Send through WhatsApp';
export const STEP11_WHATSAPP_REMARK = 'sent via WhatsApp';
export const showStep11WhatsApp = (e: DispatchEntry, column: number) =>
  column === 11 && !e.emailSentAt && !isImportedEntry(e);
// 2026-11-13: opts.directDelivery — the customer's "LR required" does not
// apply to a Direct Delivery entry (every other required document still does).
export function step11WhatsAppBlock(e: DispatchEntry, customer?: ReqDocFlags, opts?: { directDelivery?: boolean }): string | undefined {
  if (!customer) return undefined;
  const missing: string[] = [];
  if ((customer.reqDocInvoice || customer.reqDocEwayBill) && !entryHasInvoiceFile(e)) missing.push('Invoice / Eway Bill');
  if (customer.reqDocLr && !opts?.directDelivery && e.fulfillmentType !== 'self_pickup' && !entryHasLr(e)) missing.push('LR');
  // 2026-11-13: not for Tops / Residue entries (coaNotRequiredForItems).
  if (customer.reqDocCoa && !coaNotRequiredForItems(e.items) && !((e.coaFiles?.length ?? 0) > 0 || !!e.coaUrl)) missing.push('COA');
  if (customer.reqDocSupplierPortal && !e.supplierPortalUrl) missing.push('Supplier Portal');
  if (customer.reqDocTermCard && !e.termCardAttachmentUrl) missing.push('Term Card Attachment');
  return missing.length ? `This customer needs ${missing.join(', ')} with every dispatch — attach ${missing.length > 1 ? 'them' : 'it'} on the entry first` : undefined;
}

/**
 * Statuses a step's row may have — exactly what the step buttons above can
 * write for it (e.g. step 3: done / skipped / hold; step 6: done). Used by
 * the drawer's ✎ step editor. The row's current status is always allowed.
 */
export function allowedStepStatuses(stepNo: number, current?: StepRecordStatus): StepRecordStatus[] {
  const set = new Set<StepRecordStatus>();
  for (const actions of Object.values(STEP_ACTIONS)) {
    for (const a of actions || []) for (const w of a.writes) if (w.stepNo === stepNo) set.add(w.status);
  }
  if (current) set.add(current);
  return (['done', 'skipped', 'hold'] as StepRecordStatus[]).filter(s => set.has(s));
}

// ── Order cards ───────────────────────────────────────────────────────────
export interface OrderStepHistory {
  stepNo: StepNo;
  state: 'done' | 'skipped' | 'current' | 'upcoming' | 'not_recorded';
  plannedAt?: string;
  doneAt?: string;
  doneBy?: string;
  remark?: string;
  onHold?: boolean;
  // The dispatch_steps row behind this step (done / skipped, or the open
  // hold) — what the drawer's ✎ edits. Undefined for auto-skips and
  // anything not recorded.
  record?: DispatchStepRecord;
}

export interface OrderPosition {
  round: number;
  step: StepNo;               // 1–8
  plannedAt?: string;
  hold?: { record: DispatchStepRecord; reason: string };
  skipped: StepNo[];          // skipped steps in the current round
}

const autoSkips = (order: Order, stepNo: StepNo) => stepNo === 1 && !needsPaymentCheck(order.pay);

// 2026-10-12: Step 6 "Transporter & DO" now applies to Self Pickup too. Until
// then it was auto-skipped for Self Pickup, so a round that got past it has
// no Step 6 row. Such a round — a Step 7 row already exists, or a dispatch
// entry closed it — keeps showing Step 6 as skipped, so no card moves back.
const selfPickupPassedStep6 = (
  records: DispatchStepRecord[],
  round: number,
  fulfillment: DispatchFulfillmentType | 'not_set',
  closed: boolean,
) => fulfillment === 'self_pickup' && (closed || records.some(r => r.round === round && r.stepNo === 7));

interface RoundWalk {
  history: OrderStepHistory[];
  position: OrderPosition;
}

/**
 * Walks steps 1–7 of ONE round (round 1 starts at step 1; later rounds —
 * the qty left after a partial dispatch — start at step 5, since steps 1–4
 * are once per order). `closed` = a dispatch entry already ended this round,
 * so any step without a record is "not_recorded" rather than current.
 */
function walkRound(
  order: Order,
  round: number,
  roundStart: string | undefined,
  records: DispatchStepRecord[],
  fulfillment: DispatchFulfillmentType | 'not_set',
  closed: boolean,
): RoundWalk {
  const legacy = isBeforeGoLive(order.sentToDispatchAt);
  const history: OrderStepHistory[] = [];
  const skipped: StepNo[] = [];
  let prevDone = roundStart;
  let position: OrderPosition | null = null;
  const passedStep6 = selfPickupPassedStep6(records, round, fulfillment, closed);
  const skips = (stepNo: StepNo) => autoSkips(order, stepNo) || (stepNo === 6 && passedStep6);

  for (let s = round === 1 ? 1 : 5; s <= 7; s++) {
    const stepNo = s as StepNo;
    const recs = records.filter(r => r.round === round && r.stepNo === stepNo);
    const finished = recs.filter(r => r.status === 'done' || r.status === 'skipped')
      .sort((a, b) => byTime(a.doneAt, b.doneAt)).pop();
    const remark = [...recs].sort((a, b) => byTime(a.createdAt, b.createdAt)).map(r => r.remark).filter(Boolean).pop();
    const lastResume = latestIso(recs.filter(r => r.status === 'hold' && r.doneAt).map(r => r.doneAt));
    const plannedAt = plannedAtFor(goLiveFloor(latestIso([prevDone, lastResume]), legacy), stepNo);

    if (position) {
      // Already found the current step — the rest are still to come.
      history.push({ stepNo, state: skips(stepNo) ? 'skipped' : 'upcoming' });
      continue;
    }
    if (finished) {
      if (finished.status === 'skipped') skipped.push(stepNo);
      history.push({ stepNo, state: finished.status === 'skipped' ? 'skipped' : 'done', plannedAt: finished.plannedAt || plannedAt, doneAt: finished.doneAt, doneBy: finished.doneBy, remark, record: finished });
      prevDone = finished.doneAt || prevDone;
      continue;
    }
    if (skips(stepNo)) {
      skipped.push(stepNo);
      history.push({ stepNo, state: 'skipped' });
      continue;
    }
    if (closed) {
      history.push({ stepNo, state: 'not_recorded', remark });
      continue;
    }
    const openHold = recs.find(r => r.status === 'hold' && !r.doneAt);
    history.push({ stepNo, state: 'current', plannedAt, remark, onHold: !!openHold, record: openHold });
    position = {
      round, step: stepNo, plannedAt, skipped: [...skipped],
      hold: openHold ? { record: openHold, reason: HOLD_REASONS[stepNo] || 'on hold' } : undefined,
    };
  }
  return {
    history,
    position: position || { round, step: 8, plannedAt: plannedAtFor(goLiveFloor(prevDone, legacy), 8), skipped },
  };
}

const realEntriesOf = (orderEntries: DispatchEntry[]) =>
  orderEntries.filter(e => !isImportedEntry(e)).sort((a, b) => byTime(a.created_at, b.created_at));

/**
 * Where an ORDER card sits. Round 1 runs steps 1→8 from the "Order Pending
 * for Dispatch" click; every later round restarts at step 5 with a fresh
 * timer from the latest dispatch entry.
 */
export function orderPosition(
  order: Order,
  orderEntries: DispatchEntry[],
  records: DispatchStepRecord[],
  fulfillment: DispatchFulfillmentType | 'not_set',
): OrderPosition {
  const real = realEntriesOf(orderEntries);
  const round = real.length + 1;
  const start = round === 1 ? order.sentToDispatchAt : real[real.length - 1].created_at;
  return walkRound(order, round, start, records, fulfillment, false).position;
}

/** A new dispatch entry needs the open dispatch through Step 7 — the order card sits at Step 8. */
export const FINISH_STEPS_FIRST = 'Finish Steps 1–7 on the Dispatch board first';
export const readyForNewEntry = (
  order: Order,
  orderEntries: DispatchEntry[],
  records: DispatchStepRecord[],
  fulfillment: DispatchFulfillmentType | 'not_set',
) => orderPosition(order, orderEntries, records, fulfillment).step === 8;

export interface OrderRound {
  round: number;
  history: OrderStepHistory[];
  entry?: DispatchEntry;    // the dispatch entry that ended this round
  open: boolean;            // the round the order card is on now
}

/**
 * Every round of an order, for the drawer: steps 1–7 with planned / actual,
 * plus the dispatch entry that closed each finished round. Steps nobody
 * pressed Done on before an entry was saved (entries from before 2026-10-31)
 * show as "not_recorded" — never as an error.
 */
export function orderRounds(
  order: Order,
  orderEntries: DispatchEntry[],
  records: DispatchStepRecord[],
  fulfillment: DispatchFulfillmentType | 'not_set',
  stillOpen: boolean,
): OrderRound[] {
  const real = realEntriesOf(orderEntries);
  const rounds: OrderRound[] = [];
  const total = real.length + (stillOpen ? 1 : 0);
  for (let r = 1; r <= total; r++) {
    const start = r === 1 ? order.sentToDispatchAt : real[r - 2].created_at;
    const open = r === real.length + 1;
    rounds.push({ round: r, history: walkRound(order, r, start, records, fulfillment, !open).history, entry: real[r - 1], open });
  }
  return rounds;
}

// ── Entry cards ───────────────────────────────────────────────────────────
export interface EntryPosition {
  column: EntryColumn;
  plannedAt?: string;
  invoiceMissing: boolean;
  // Done: when Step 11 was clicked.
  doneAt?: string;
}

/** An entry's saved Step 8–11 rows, by step (the finished row, if any). */
function entryStepRows(e: DispatchEntry, records: DispatchStepRecord[]) {
  const finished = (stepNo: number) => records
    .filter(r => r.entryId === e.id && r.stepNo === stepNo && (r.status === 'done' || r.status === 'skipped'))
    .sort((a, b) => byTime(a.doneAt, b.doneAt)).pop();
  return { s8: finished(8), s9: finished(9), s10: finished(10), s11: finished(11) };
}

/**
 * Where an ENTRY card sits — since 2026-10-22 from its saved button clicks
 * (dispatch_steps rows with entry_id = this entry), not its data:
 *   Step 11 done                           → Done (still flagged if the invoice no. is missing)
 *   Step 8 not done                        → step 8
 *   Step 9 not done / skipped              → step 9 (every entry — 2026-10-30;
 *                                            entries from before it got 'skipped')
 *   Delivery, Step 10 not done             → step 10 (Self Pickup skips it)
 *   else                                   → step 11
 * Removing the invoice no. / LR after a click never moves the entry back.
 * `records` may hold other rows too; only this entry's are used.
 * Entries saved before the board went live start their timer at go-live.
 */
// 2026-11-17: opts.skipStep9 (a Wada DO round — isWadaDispatch) → never at
// Step 9: after Step 8 straight to 10 (Delivery) or 11 (Self Pickup).
export function entryPosition(e: DispatchEntry, records: DispatchStepRecord[], opts?: EntryFlowOpts): EntryPosition {
  const invoiceMissing = !entryHasInvoice(e);
  const { s8, s9, s10, s11 } = entryStepRows(e, records);
  if (s11) return { column: 12, invoiceMissing, doneAt: s11.doneAt };
  if (!s8) return { column: 8, plannedAt: entryStepPlanned(e, 8, records, opts), invoiceMissing };
  if (!s9 && !opts?.skipStep9) return { column: 9, plannedAt: entryStepPlanned(e, 9, records, opts), invoiceMissing };
  if (e.fulfillmentType !== 'self_pickup' && s10?.status !== 'done') return { column: 10, plannedAt: entryStepPlanned(e, 10, records, opts), invoiceMissing };
  return { column: 11, plannedAt: entryStepPlanned(e, 11, records, opts), invoiceMissing };
}

/**
 * 2026-10-31: Email to Client sends the Bhiwandi email (Step 9) instead while
 * this is true: invoice no. and Invoice / Eway Bill file saved, no Bhiwandi
 * email yet, and Step 9 not finished (done, 'marked manually', or 'skipped' on
 * entries from before Step 9). Never for imported entries, and never for a
 * Wada DO round (opts.skipStep9, 2026-11-17) — those get the client email.
 */
export const needsBhiwandiEmail = (e: DispatchEntry, records: DispatchStepRecord[], opts?: EntryFlowOpts): boolean =>
  !isImportedEntry(e) && !opts?.skipStep9 && entryHasInvoice(e) && entryHasInvoiceFile(e)
  && !e.bhiwandiEmailSentAt && !entryStepRows(e, records).s9;

/**
 * Planned time of an entry's step 8–11: step 8 from when the entry was saved,
 * 9 from Step 8's click, 10 from Step 9's, 11 from Step 10's (Self Pickup:
 * Step 9's — it skips 10). A Wada DO round (opts.skipStep9): 10 / 11 from
 * Step 8's click, as Step 9 never happens.
 */
export function entryStepPlanned(e: DispatchEntry, stepNo: 8 | 9 | 10 | 11, records: DispatchStepRecord[], opts?: EntryFlowOpts): string | undefined {
  const legacy = isBeforeGoLive(e.created_at);
  const rows = entryStepRows(e, records);
  const { s8, s10 } = rows;
  // 2026-12-15: a "Not needed" Step 9 skip counts like the Wada skip — 10 / 11 from Step 8.
  const s9 = opts?.skipStep9 || isStep9NotNeeded(rows.s9) ? undefined : rows.s9;
  const start = stepNo === 8 ? e.created_at
    : stepNo === 9 ? (s8?.doneAt || e.created_at)
    : stepNo === 10 ? (s9?.doneAt || s8?.doneAt || e.created_at)
    : ((e.fulfillmentType !== 'self_pickup' ? s10?.doneAt : undefined) || s9?.doneAt || s8?.doneAt || e.created_at);
  return plannedAtFor(goLiveFloor(start, legacy), stepNo);
}

/**
 * The drawer's 11-row step list for one order: steps 1–4 from round 1
 * (once per order), steps 5–7 from the latest round, and steps 8–11 from
 * the dispatch entry that closed that round (or still to come if the
 * order card is open). `entryId` given (drawer opened from an entry row):
 * steps 5–7 from that entry's round and 8–11 from that entry.
 */
export function drawerSteps(
  order: Order,
  orderEntries: DispatchEntry[],
  records: DispatchStepRecord[],
  fulfillment: DispatchFulfillmentType | 'not_set',
  openPosition: OrderPosition | undefined,
  entryId?: string,
  linkedDOs: LinkedDO[] = [],
): OrderStepHistory[] {
  const rounds = orderRounds(order, orderEntries, records, fulfillment, !!openPosition);
  if (!rounds.length) return [];
  const first = rounds[0];
  const focus = rounds.find(r => entryId && r.entry?.id === entryId) || rounds[rounds.length - 1];
  // 2026-11-17: the focused round's DO(s) all from Wada → Step 9 skipped.
  const flow: EntryFlowOpts = { skipStep9: isWadaDispatch(linkedDOs, order.id, focus.round) };
  const wadaStep9: OrderStepHistory = { stepNo: 9, state: 'skipped', remark: WADA_STEP9_NOTE };
  const steps: OrderStepHistory[] = [
    ...first.history.filter(h => h.stepNo <= 4),
    ...focus.history.filter(h => h.stepNo >= 5),
  ];
  const lastDone = latestIso(steps.filter(h => h.state === 'done').map(h => h.doneAt));
  const e = focus.entry;
  if (!e) {
    const selfPickup = fulfillment === 'self_pickup';
    steps.push(openPosition?.step === 8
      ? { stepNo: 8, state: 'current', plannedAt: openPosition.plannedAt }
      : { stepNo: 8, state: 'upcoming' });
    steps.push(flow.skipStep9 ? wadaStep9 : { stepNo: 9, state: 'upcoming' });
    steps.push({ stepNo: 10, state: selfPickup ? 'skipped' : 'upcoming' });
    steps.push({ stepNo: 11, state: 'upcoming' });
    return steps;
  }
  // Steps 8–11 — the entry's own saved clicks (2026-10-22: manual steps).
  const legacy = isBeforeGoLive(order.sentToDispatchAt);
  const pos = entryPosition(e, records, flow);
  const { s8, s9, s10, s11 } = entryStepRows(e, records);
  const selfPickup = e.fulfillmentType === 'self_pickup';
  const invoiceNote = pos.invoiceMissing ? 'Invoice no. missing' : undefined;
  const doneRow = (stepNo: 8 | 9 | 10 | 11, rec: DispatchStepRecord, planned: string | undefined, remark?: string): OrderStepHistory =>
    ({ stepNo, state: 'done', plannedAt: rec.plannedAt || planned, doneAt: rec.doneAt, doneBy: rec.doneBy, remark: remark ?? rec.remark, record: rec });
  steps.push(s8
    ? doneRow(8, s8, plannedAtFor(goLiveFloor(lastDone, legacy), 8), invoiceNote)
    : pos.column === 8 ? { stepNo: 8, state: 'current', plannedAt: pos.plannedAt, remark: invoiceNote }
    : { stepNo: 8, state: 'not_recorded', remark: invoiceNote });
  // Step 9 — every entry; 'skipped' on entries from before it existed, and
  // (no row) on a Wada DO round — unless a row was already saved for it.
  steps.push(s9?.status === 'done' ? doneRow(9, s9, entryStepPlanned(e, 9, records, flow))
    : s9 ? { stepNo: 9, state: 'skipped', remark: s9.remark, record: s9 }
    : flow.skipStep9 ? wadaStep9
    : pos.column === 9 ? { stepNo: 9, state: 'current', plannedAt: pos.plannedAt }
    : pos.column === DONE_COLUMN ? { stepNo: 9, state: 'not_recorded' }
    : { stepNo: 9, state: 'upcoming' });
  steps.push(selfPickup
    ? { stepNo: 10, state: 'skipped', record: s10 }
    : s10?.status === 'done' ? doneRow(10, s10, entryStepPlanned(e, 10, records, flow))
    : pos.column === 10 ? { stepNo: 10, state: 'current', plannedAt: pos.plannedAt }
    : pos.column === DONE_COLUMN ? { stepNo: 10, state: 'not_recorded' }
    : { stepNo: 10, state: 'upcoming' });
  steps.push(s11
    ? doneRow(11, s11, entryStepPlanned(e, 11, records, flow))
    : pos.column === 11 ? { stepNo: 11, state: 'current', plannedAt: pos.plannedAt }
    : { stepNo: 11, state: 'upcoming' });
  return steps;
}

// ── Time bar ──────────────────────────────────────────────────────────────
export type TimeState = 'on_time' | 'due_soon' | 'late' | 'hold' | 'done' | 'none';

export function timeState(plannedAt: string | undefined, now: number, onHold: boolean): TimeState {
  if (onHold) return 'hold';
  if (!plannedAt) return 'none';
  const diff = new Date(plannedAt).getTime() - now;
  if (diff < 0) return 'late';
  if (diff <= 3600000) return 'due_soon';
  return 'on_time';
}

/** "1h 20m", "2d 3h", "12 min". */
export function fmtDuration(durationMs: number): string {
  const mins = Math.max(0, Math.round(durationMs / 60000));
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60), m = mins % 60;
  if (h < 24) return m ? `${h}h ${m}m` : `${h}h`;
  const d = Math.floor(h / 24), rh = h % 24;
  return rh ? `${d}d ${rh}h` : `${d}d`;
}

// ── Direct Delivery (2026-11-13) ──────────────────────────────────────────
// Step 6 "Issue DO" with Warehouse = Direct Delivery (NewStockOutward, from
// the Board only): bought from another company's warehouse, delivered by them
// straight to the customer. No DO, no stock_movements row, no stock change.
// It is stored as the round's Step 6 dispatch_steps row (done, done_at,
// done_by) with remark "Direct Delivery" (· the drawer remark, if any) — at
// Step 6 the round has no dispatch entry yet. Cards of that round show a
// "Direct Delivery" tag.
// 2026-11-13 (later, user decision): Issue DO also completes Step 7 Pickup
// in the same insert (remark DIRECT_DELIVERY_STEP7_REMARK), so the order goes
// straight to Step 8, and Step 10's LR is optional for the round's entry
// (entryStepBlock lrOptional; enforce_dispatch_entry_step_prereqs agrees).
export const DIRECT_DELIVERY = 'Direct Delivery';
export const DIRECT_DELIVERY_STEP7_REMARK = 'Direct Delivery – no pickup';
export const DIRECT_DELIVERY_NO_LR_REMARK = 'Direct Delivery – no LR';
export const isDirectDeliveryRemark = (remark?: string | null) =>
  (remark || '').trim().toLowerCase().startsWith(DIRECT_DELIVERY.toLowerCase());
export const roundIsDirectDelivery = (records: DispatchStepRecord[], orderId: string, round: number) =>
  records.some(r => r.orderId === orderId && r.round === round && r.stepNo === 6 && r.status === 'done' && isDirectDeliveryRemark(r.remark));
/** The round a real (non-imported) entry closed: 1 + its order's earlier real entries. */
export const entryRoundOf = (e: DispatchEntry, orderEntries: DispatchEntry[]) =>
  realEntriesOf(orderEntries.some(x => x.id === e.id) ? orderEntries : [...orderEntries, e]).findIndex(x => x.id === e.id) + 1;
/** Is this entry's round a Direct Delivery? `entries` = any entries (filtered to its order). */
export const entryIsDirectDelivery = (e: DispatchEntry, entries: DispatchEntry[], orderRecords: DispatchStepRecord[]) =>
  roundIsDirectDelivery(orderRecords, e.orderId, entryRoundOf(e, entries.filter(x => x.orderId === e.orderId)));
/** 2026-11-17: is this entry's round a Wada DO dispatch (Step 9 skipped)? `entries` = any entries. */
export const entryIsWadaDispatch = (e: DispatchEntry, entries: DispatchEntry[], linkedDOs: LinkedDO[]) =>
  isWadaDispatch(linkedDOs, e.orderId, entryRoundOf(e, entries.filter(x => x.orderId === e.orderId)));

// ── Board ─────────────────────────────────────────────────────────────────
export interface BoardOrderCard {
  kind: 'order';
  key: string;
  order: Order;
  position: OrderPosition;
  column: StepNo;
  remaining: { desc: string; qty: number }[];
  fulfillment: DispatchFulfillmentType | 'not_set';
  state: TimeState;
  // At Step 6 with a DO already saved for this round (see doPendingFor) —
  // the card shows "DO saved · email not sent" and "Open DO → Email to Client".
  doPending?: DoPending;
  directDelivery?: boolean;   // this round's Step 6 was issued as Direct Delivery
  wadaDo?: boolean;           // this round's DO(s) all from Wada → Step 9 skipped
}
export interface BoardEntryCard {
  kind: 'entry';
  key: string;
  entry: DispatchEntry;
  order?: Order;
  position: EntryPosition;
  column: EntryColumn;
  fulfillment: DispatchFulfillmentType;
  state: TimeState;
  directDelivery?: boolean;   // its round's Step 6 was issued as Direct Delivery
  wadaDo?: boolean;           // its round's DO(s) all from Wada → Step 9 skipped
  step9NotNeeded?: boolean;   // 2026-12-15: Step 9 answered ✗ No ("Not needed – …" skip)
}
export type BoardCard = BoardOrderCard | BoardEntryCard;

/** One id per real row: order rows by order id, entry rows by entry id. */
export const boardRowId = (c: BoardCard) => c.kind === 'order' ? `o:${c.order.id}` : `e:${c.entry.id}`;

/**
 * List → "All": the union of every pill's rows, each order/entry once.
 * Pass the active lists (Active, Delayed, On hold, Partially Dispatched)
 * first so a row that is also in Delivered keeps its active version.
 * Delivered orders without an entry are matched by order id.
 */
export function unionBoardRows<R extends { order: { id: string } }>(
  cardLists: BoardCard[][],
  deliveredOrders: R[],
): { cards: BoardCard[]; deliveredOrders: R[] } {
  const seen = new Set<string>();
  const cards: BoardCard[] = [];
  for (const list of cardLists) {
    for (const c of list) {
      const id = boardRowId(c);
      if (seen.has(id)) continue;
      seen.add(id);
      cards.push(c);
    }
  }
  const orders: R[] = [];
  for (const r of deliveredOrders) {
    const id = `o:${r.order.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    orders.push(r);
  }
  return { cards, deliveredOrders: orders };
}

export function buildBoard(
  orders: Order[],
  entries: DispatchEntry[],
  records: DispatchStepRecord[],
  orderFulfillment: (o: Order) => DispatchFulfillmentType | 'not_set',
  now: number,
  linkedDOs: LinkedDO[] = [],
): BoardCard[] {
  const cards: BoardCard[] = [];
  const entriesByOrder = new Map<string, DispatchEntry[]>();
  for (const e of entries) {
    const list = entriesByOrder.get(e.orderId) || [];
    list.push(e);
    entriesByOrder.set(e.orderId, list);
  }
  const recordsByOrder = new Map<string, DispatchStepRecord[]>();
  for (const r of records) {
    const list = recordsByOrder.get(r.orderId) || [];
    list.push(r);
    recordsByOrder.set(r.orderId, list);
  }
  const ordersById = new Map(orders.map(o => [o.id, o]));

  // Same rule as Dispatch → Order Pending for Dispatch.
  for (const o of orders) {
    if (!o.sentToDispatchAt) continue;
    if (o.status !== 'Order Confirmed' && o.status !== 'Order Pending for Dispatch') continue;
    if (totalRemaining(o, entries) <= 0) continue;
    const fulfillment = orderFulfillment(o);
    const position = orderPosition(o, entriesByOrder.get(o.id) || [], recordsByOrder.get(o.id) || [], fulfillment);
    const rem = remainingByLine(o, entries);
    cards.push({
      kind: 'order', key: `o:${o.id}`, order: o, position, column: position.step, fulfillment,
      remaining: o.items.filter(i => (rem.get(i.seq) || 0) > 0).map(i => ({ desc: i.desc, qty: rem.get(i.seq) || 0 })),
      state: timeState(position.plannedAt, now, !!position.hold),
      doPending: position.step === 6 ? doPendingFor(linkedDOs, o.id, position.round) : undefined,
      directDelivery: roundIsDirectDelivery(recordsByOrder.get(o.id) || [], o.id, position.round),
      wadaDo: isWadaDispatch(linkedDOs, o.id, position.round),
    });
  }

  const doneCutoff = now - DONE_WINDOW_DAYS * 86400000;
  for (const e of entries) {
    if (isImportedEntry(e)) continue;
    const round = entryRoundOf(e, entriesByOrder.get(e.orderId) || []);
    const wadaDo = isWadaDispatch(linkedDOs, e.orderId, round);
    const position = entryPosition(e, recordsByOrder.get(e.orderId) || [], { skipStep9: wadaDo });
    // Done shows for DONE_WINDOW_DAYS after Step 11 was clicked.
    if (position.column === DONE_COLUMN) {
      if (!position.doneAt || new Date(position.doneAt).getTime() < doneCutoff) continue;
    }
    cards.push({
      kind: 'entry', key: `e:${e.id}`, entry: e, order: ordersById.get(e.orderId), position,
      column: position.column, fulfillment: e.fulfillmentType,
      state: position.column === DONE_COLUMN ? 'done' : timeState(position.plannedAt, now, false),
      directDelivery: roundIsDirectDelivery(recordsByOrder.get(e.orderId) || [], e.orderId, round),
      wadaDo,
      step9NotNeeded: (recordsByOrder.get(e.orderId) || []).some(r => r.entryId === e.id && isStep9NotNeeded(r)),
    });
  }
  return cards;
}
