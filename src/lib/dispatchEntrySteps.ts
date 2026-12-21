// Saves Step 8–11 rows (dispatch_steps, entry_id = the entry) for ONE dispatch
// entry. The one place these rows are written: the board's "Invoice done" /
// "Bhiwandi informed" / "LR received" / "Documents sent" buttons
// (Dispatch.tsx runEntryStepAction), and — since 2026-10-23 — the entry
// page, which completes each step by itself once its proof is saved
// (autoCompleteEntrySteps).
import { supabase } from './supabase';
import { logActivity } from './activityLog';
import { remainingByLine } from './utils';
import type { DispatchEntry } from './types';
import { type ReqDocFlags, DispatchStepRecord, STEP_ACTIONS, STEP9_MANUAL_REMARK, STEP11_WHATSAPP_REMARK, StepAction, StepNo, entryPosition, entryStepBlock, isImportedEntry, mapStepFromDB, openStepWrites, showStep11WhatsApp, step11WhatsAppBlock, stepDef, entryHasLr, roundIsDirectDelivery, DIRECT_DELIVERY_NO_LR_REMARK, entryRoundOf, isWadaDispatch, orderDispatchComplete, orderDeliveredButPending, deliveredMarkWasAuto, orderCancelCloseAction, autoCompleteStatus } from './dispatchFlow';

/**
 * 2026-11-18: is this order's whole dispatch finished (orderDispatchComplete),
 * read from the database right now — never from a screen that may be out of
 * date. Reads only; the store's autoMarkOrderDeliveredFromDispatch writes.
 */
export async function orderDispatchCompleteInDb(orderId: string): Promise<boolean> {
  return (await orderCompleteStatusInDb(orderId)) !== null;
}

/**
 * 2026-12-21 (TKT-2026-034): same check as orderDispatchCompleteInDb, but says
 * WHICH status the automatic mark writes: 'Short Closed' when the order's
 * balance was closed (closed_qty), else 'Delivered'; null = not finished.
 */
export async function orderCompleteStatusInDb(orderId: string): Promise<'Delivered' | 'Short Closed' | null> {
  const [o, en, st] = await Promise.all([
    supabase.from('orders').select('id, status, items, dispatch_snapshot, closed_qty').eq('id', orderId).maybeSingle(),
    supabase.from('dispatch_entries').select('id, order_id, items, created_by, email_sent_at').eq('order_id', orderId),
    supabase.from('dispatch_steps').select('entry_id').eq('order_id', orderId).eq('step_no', 11)
      .in('status', ['done', 'skipped']).not('entry_id', 'is', null),
  ]);
  if (o.error) throw o.error;
  if (en.error) throw en.error;
  if (st.error) throw st.error;
  if (!o.data) return null;
  const order = { id: o.data.id, status: o.data.status, items: o.data.items || [], dispatchSnapshot: o.data.dispatch_snapshot, closedQty: o.data.closed_qty };
  const done = orderDispatchComplete(
    order,
    (en.data || []).map(e => ({ id: e.id, orderId: e.order_id, items: e.items || [], createdBy: e.created_by || undefined, emailSentAt: e.email_sent_at || undefined })),
    new Set((st.data || []).map(r => r.entry_id as string)),
  );
  return done ? autoCompleteStatus(order) : null;
}

/**
 * 2026-11-23: should this order go back from Delivered to Order Confirmed —
 * read from the database right now: still Delivered, barrels left again on
 * the Dispatch snapshot (orderDeliveredButPending), AND its last move to
 * Delivered in the History Log was the automatic one (deliveredMarkWasAuto —
 * a manual Delivered by mis@ / shishir@ is never moved back). Reads only; the
 * store's revertOrderDeliveredIfPendingAgain writes.
 */
export async function orderDeliveredButPendingInDb(orderId: string): Promise<boolean> {
  const [o, en] = await Promise.all([
    supabase.from('orders').select('id, status, items, dispatch_snapshot, closed_qty').eq('id', orderId).maybeSingle(),
    supabase.from('dispatch_entries').select('order_id, items').eq('order_id', orderId),
  ]);
  if (o.error) throw o.error;
  if (en.error) throw en.error;
  if (!o.data) return false;
  const pending = orderDeliveredButPending(
    { id: o.data.id, status: o.data.status, items: o.data.items || [], dispatchSnapshot: o.data.dispatch_snapshot, closedQty: o.data.closed_qty },
    (en.data || []).map(e => ({ orderId: e.order_id, items: e.items || [] })),
  );
  if (!pending) return false;
  const { data: log, error } = await supabase.from('activity_log').select('record_label')
    .eq('module', 'orders').eq('record_id', orderId).eq('changes->status->>new', 'Delivered')
    .order('created_at', { ascending: false }).limit(1);
  if (error) throw error;
  return deliveredMarkWasAuto(log?.[0]?.record_label);
}

/**
 * 2026-12-21 (TKT-2026-034): Cancel Order / Close Balance Order, checked in
 * the database right now (never from a screen up to a minute old):
 *   action    — which of the two buttons applies now (orderCancelCloseAction)
 *   remaining — barrels still pending per line seq (what Close Balance closes)
 *   doExists  — a DO already made for the part being cancelled / closed:
 *               Cancel → any DO linked to the order; Close → a DO of the open
 *               round (round = dispatch entries + 1, same as the board).
 *   status    — the order's status now (for the conditional write)
 * Reads only; the store writes.
 */
export async function cancelCloseStateInDb(orderId: string): Promise<{
  action: 'cancel' | 'close' | null;
  remaining: Map<number, number>;
  doExists: boolean;
  status: string;
}> {
  const [o, en, dos] = await Promise.all([
    supabase.from('orders').select('id, status, items, dispatch_snapshot, closed_qty, sent_to_dispatch_at').eq('id', orderId).maybeSingle(),
    supabase.from('dispatch_entries').select('id, order_id, items, created_by').eq('order_id', orderId),
    supabase.from('stock_movements').select('id, dispatch_round').eq('type', 'outward').eq('order_id', orderId),
  ]);
  if (o.error) throw o.error;
  if (en.error) throw en.error;
  if (dos.error) throw dos.error;
  if (!o.data) throw new Error('Order not found.');
  const order = {
    id: o.data.id, status: o.data.status, items: o.data.items || [], dispatchSnapshot: o.data.dispatch_snapshot,
    closedQty: o.data.closed_qty, sentToDispatchAt: o.data.sent_to_dispatch_at || undefined,
  };
  const entries = (en.data || []).map(e => ({ id: e.id, orderId: e.order_id, items: e.items || [], createdBy: e.created_by || undefined }));
  const action = orderCancelCloseAction(order, entries);
  const openRound = entries.filter(e => !isImportedEntry(e as DispatchEntry)).length + 1;
  const doExists = action === 'cancel'
    ? (dos.data || []).length > 0
    : (dos.data || []).some(d => (d.dispatch_round ?? 1) === openRound);
  return { action, remaining: remainingByLine(order, entries), doExists, status: o.data.status };
}

/**
 * 2026-12-17: the order's customer's required-document flags, from the
 * database right now (customer_id first; only an order without one falls back
 * to the exact company name, and only when exactly one customer has it).
 * undefined = customer not found → only the Invoice / Eway Bill is required.
 */
export async function customerReqDocsInDb(orderId: string): Promise<ReqDocFlags | undefined> {
  const { data: o, error } = await supabase.from('orders').select('customer_id, cust').eq('id', orderId).maybeSingle();
  if (error) throw error;
  if (!o) return undefined;
  const cols = 'req_doc_invoice, req_doc_eway_bill, req_doc_lr, req_doc_coa, req_doc_supplier_portal, req_doc_term_card';
  let row: any;
  if (o.customer_id) {
    const r = await supabase.from('customers').select(cols).eq('customer_id', o.customer_id).maybeSingle();
    if (r.error) throw r.error;
    row = r.data;
  } else if ((o.cust || '').trim()) {
    const name = (o.cust as string).trim().replace(/[\\%_]/g, m => `\\${m}`);
    const r = await supabase.from('customers').select(cols).ilike('company_name', name).limit(2);
    if (r.error) throw r.error;
    row = r.data?.length === 1 ? r.data[0] : undefined;
  }
  if (!row) return undefined;
  return {
    reqDocInvoice: !!row.req_doc_invoice, reqDocEwayBill: !!row.req_doc_eway_bill, reqDocLr: !!row.req_doc_lr,
    reqDocCoa: !!row.req_doc_coa, reqDocSupplierPortal: !!row.req_doc_supplier_portal,
    reqDocTermCard: !!row.req_doc_term_card,
  };
}

/** The entry as saved in the database right now — the fields the Step 8–11 rules read. */
async function freshEntry(entry: DispatchEntry): Promise<DispatchEntry> {
  const { data: fresh, error } = await supabase.from('dispatch_entries')
    .select('invoice_number, invoice_eway_bill_files, invoice_eway_bill_url, bhiwandi_email_sent_at, bhiwandi_invoice_yes_at, lr_files, lr_url, coa_files, coa_url, supplier_portal_url, term_card_attachment_url, email_sent_at, fulfillment_type, created_at').eq('id', entry.id).single();
  if (error) throw error;
  return {
    ...entry,
    invoiceNumber: fresh.invoice_number || undefined,
    invoiceEwayBillFiles: Array.isArray(fresh.invoice_eway_bill_files) ? fresh.invoice_eway_bill_files : undefined,
    invoiceEwayBillUrl: fresh.invoice_eway_bill_url || undefined,
    bhiwandiEmailSentAt: fresh.bhiwandi_email_sent_at || undefined,
    bhiwandiInvoiceYesAt: fresh.bhiwandi_invoice_yes_at || undefined,
    lrFiles: Array.isArray(fresh.lr_files) ? fresh.lr_files : undefined,
    lrUrl: fresh.lr_url || undefined,
    coaFiles: Array.isArray(fresh.coa_files) ? fresh.coa_files : undefined,
    coaUrl: fresh.coa_url || undefined,
    supplierPortalUrl: fresh.supplier_portal_url || undefined,
    termCardAttachmentUrl: fresh.term_card_attachment_url || undefined,
    emailSentAt: fresh.email_sent_at || undefined,
    fulfillmentType: fresh.fulfillment_type || entry.fulfillmentType,
    created_at: entry.created_at || fresh.created_at || undefined,
  };
}

/** One entry's saved Step 8–11 rows. */
export async function loadEntryStepRecords(entryId: string): Promise<DispatchStepRecord[]> {
  const { data: rows, error } = await supabase.from('dispatch_steps').select('*').eq('entry_id', entryId);
  if (error) throw error;
  return (rows || []).map(mapStepFromDB);
}

/** 2026-11-13: was this order + round's Step 6 issued as Direct Delivery (database now)? */
export async function roundIsDirectDeliveryInDb(orderId: string, round: number): Promise<boolean> {
  const { data: rows, error } = await supabase.from('dispatch_steps').select('*')
    .eq('order_id', orderId).eq('round', round).eq('step_no', 6).eq('status', 'done');
  if (error) throw error;
  return roundIsDirectDelivery((rows || []).map(mapStepFromDB), orderId, round);
}

/** 2026-11-17: are this order + round's linked DO(s) all from Wada (database now)? → Step 9 skipped. */
export async function roundIsWadaInDb(orderId: string, round: number): Promise<boolean> {
  const { data: rows, error } = await supabase.from('stock_movements').select('id, warehouse')
    .eq('type', 'outward').eq('order_id', orderId).eq('dispatch_round', round);
  if (error) throw error;
  return isWadaDispatch([{ orderId, round, lines: (rows || []).map(r => ({ warehouse: r.warehouse ?? undefined })) }], orderId, round);
}

/** One entry's round (1, 2, …) from every entry of the app — same as the board. */
const roundOfEntry = (e: DispatchEntry, entries: DispatchEntry[]) =>
  entryRoundOf(e, entries.filter(x => x.orderId === e.orderId)) || 1;

/** One order's saved step rows, for the new-entry check (readyForNewEntry). */
export async function loadOrderStepRecords(orderId: string): Promise<DispatchStepRecord[]> {
  const { data: rows, error } = await supabase.from('dispatch_steps').select('*').eq('order_id', orderId);
  if (error) throw error;
  return (rows || []).map(mapStepFromDB);
}

/**
 * Checks the step's proof against the entry as saved in the database right
 * now (entryStepBlock; the database trigger enforce_dispatch_entry_step_prereqs
 * checks 8, 9 and 10 again), then inserts the action's rows and logs them.
 * Throws with the refusal ("Add invoice no. and attach Invoice / Eway Bill
 * first" / "Send email to Bhiwandi first" / "Upload LR first" / "Send Email
 * to Client first") or the database error. Returns the inserted rows (raw, as
 * Supabase returns them).
 * A step someone already finished (the screen was out of date, or two clicks
 * landed together) is not an error: nothing is written or logged, `inserted`
 * is empty and `alreadyDone` holds the saved rows, for the caller to refresh.
 * This is checked before the proof, which a finished step doesn't need: Step 9
 * marked manually has no Bhiwandi email.
 * `manualStep9`: "Mark Step 9 done (Bhiwandi already informed)" — Step 9 is
 * saved without a Bhiwandi email, with the remark the database accepts for it.
 */
export async function saveEntryStepRows({ entry, entries, action, remark, doneBy, orderLabel, logNote, manualStep9 = false }: {
  entry: DispatchEntry;
  entries: DispatchEntry[];          // every dispatch entry (for the round), may include `entry`
  action: StepAction;
  remark?: string;
  doneBy?: string | null;
  orderLabel: string;                // SO no. (or order id) for the activity log
  logNote?: string;                  // "Done (…)" in the log; default the button label
  manualStep9?: boolean;
}): Promise<{ inserted: any[]; alreadyDone: DispatchStepRecord[] }> {
  const e = await freshEntry(entry);
  const records = await loadEntryStepRecords(e.id);
  const { open, alreadyDone } = openStepWrites(action.writes, records);
  if (!open.length) return { inserted: [], alreadyDone };
  // Which shipment of the order this entry closed (1, 2, …) — same as the
  // drawer's rounds. An entry with no created_at yet counts as the newest.
  const created = (x: DispatchEntry) => (x.created_at ? new Date(x.created_at).getTime() : Infinity);
  const round = [...entries.filter(x => x.id !== e.id), e]
    .filter(x => x.orderId === e.orderId && !isImportedEntry(x))
    .sort((a, b) => created(a) - created(b))
    .findIndex(x => x.id === e.id) + 1 || 1;
  // 2026-11-13: a Direct Delivery round — Step 10 may be saved without an LR.
  const noLrStep10 = open.some(w => w.stepNo === 10) && !entryHasLr(e)
    && await roundIsDirectDeliveryInDb(e.orderId, round);
  // 2026-12-15: a 'skipped' write (Step 9 ✗ No — "Not needed") needs no proof.
  // 2026-12-17: Step 8 also needs every document the customer requires (except LR).
  const reqDocs = open.some(w => w.stepNo === 8 && w.status !== 'skipped') ? await customerReqDocsInDb(e.orderId) : undefined;
  const blocked = open.map(w => (manualStep9 && w.stepNo === 9) || w.status === 'skipped' ? undefined : entryStepBlock(e, w.stepNo, { lrOptional: noLrStep10, customer: reqDocs })).find(Boolean);
  if (blocked) throw new Error(blocked);
  // Step 9 ✗ No: refused if, in the database right now, the Bhiwandi email was
  // already sent or the question was answered Yes on another screen.
  if (open.some(w => w.stepNo === 9 && w.status === 'skipped')) {
    if (e.bhiwandiEmailSentAt) throw new Error('The Bhiwandi email was already sent for this entry — Step 9 can\'t be skipped. Refresh the page to see it.');
    if (e.bhiwandiInvoiceYesAt) throw new Error('Someone already answered Yes for this entry. Refresh the page to see it.');
  }
  if (manualStep9) remark = STEP9_MANUAL_REMARK;
  if (noLrStep10 && !remark?.trim() && open[0]?.stepNo === 10) remark = DIRECT_DELIVERY_NO_LR_REMARK;
  // 2026-11-17: a Wada DO round skips Step 9 — planned_at of 10 / 11 from Step 8.
  const pos = entryPosition(e, records, { skipStep9: await roundIsWadaInDb(e.orderId, round) });
  if (open.some(w => w.stepNo === 9 && w.status === 'skipped') && pos.column !== 9) {
    throw new Error('This entry is not at Step 9 any more. Refresh the page to see it.');
  }
  const nowIso = new Date().toISOString();
  const rows = open.map((w, i) => ({
    order_id: e.orderId,
    entry_id: e.id,
    round,
    step_no: w.stepNo,
    status: w.status,
    planned_at: w.stepNo === pos.column ? pos.plannedAt ?? null : null,
    done_at: nowIso,
    done_by: doneBy ?? null,
    remark: i === 0 && remark?.trim() ? remark.trim() : null,
  }));
  const { data: inserted, error } = await supabase.from('dispatch_steps').insert(rows).select('*');
  if (error?.code === '23505') {
    // Saved by someone else in the moment since the check above.
    const saved = await loadEntryStepRecords(e.id);
    return { inserted: [], alreadyDone: saved.filter(r => open.some(w => w.stepNo === r.stepNo)) };
  }
  if (error) throw error;
  for (const row of inserted || []) {
    logActivity({
      module: 'dispatch_steps', recordId: e.orderId,
      recordLabel: `${orderLabel} · ${e.invoiceNumber ? `INV ${e.invoiceNumber} · ` : ''}Step ${row.step_no} ${stepDef(row.step_no as StepNo).title} · ${row.status === 'skipped' ? 'Skipped' : 'Done'} (${logNote || action.label})`,
      action: 'insert', after: row,
    });
  }
  return { inserted: inserted || [], alreadyDone: [] };
}

/**
 * 2026-11-03: Step 11 "Send through WhatsApp" — the documents went out on
 * WhatsApp outside the app (customers with no email). Nothing is sent: it
 * records docs_sent_via = 'whatsapp' + email_sent_at (so the entry counts as
 * "documents sent" everywhere, like an emailed one), then writes Step 11 Done
 * with the remark "sent via WhatsApp". Checked again against the database
 * first (still at Step 11, not sent, required documents saved). If Step 11
 * can't be written the WhatsApp mark is taken back, so the entry never ends up
 * half-done. Throws with the reason.
 * 2026-11-04: moved here from Dispatch.tsx — the button is on the entry page
 * (NewDispatchEntry.tsx) now, not the Dispatch drawer.
 * `markSent` / `clearMark` = the store's markDispatchDocsSentWhatsApp /
 * clearDispatchDocsSentWhatsApp (they also update the page's data).
 */
export async function markEntryDocsSentWhatsApp({ entry, entries, customer, doneBy, orderLabel, markSent, clearMark }: {
  entry: DispatchEntry;
  entries: DispatchEntry[];
  customer?: Parameters<typeof step11WhatsAppBlock>[1];
  doneBy?: string | null;
  orderLabel: string;
  markSent: (id: string) => Promise<string | null>;
  clearMark: (id: string) => Promise<boolean>;
}): Promise<{ sentAt: string; inserted: any[]; alreadyDone: DispatchStepRecord[] }> {
  const e = entry;
  const [{ data: fresh, error: freshErr }, records] = await Promise.all([
    supabase.from('dispatch_entries')
      .select('email_sent_at, invoice_eway_bill_files, invoice_eway_bill_url, lr_files, lr_url, coa_files, coa_url, supplier_portal_url, term_card_attachment_url, fulfillment_type')
      .eq('id', e.id).single(),
    loadEntryStepRecords(e.id),
  ]);
  if (freshErr) throw freshErr;
  const now: DispatchEntry = {
    ...e,
    emailSentAt: fresh.email_sent_at || undefined,
    invoiceEwayBillFiles: Array.isArray(fresh.invoice_eway_bill_files) ? fresh.invoice_eway_bill_files : undefined,
    invoiceEwayBillUrl: fresh.invoice_eway_bill_url || undefined,
    lrFiles: Array.isArray(fresh.lr_files) ? fresh.lr_files : undefined,
    lrUrl: fresh.lr_url || undefined,
    coaFiles: Array.isArray(fresh.coa_files) ? fresh.coa_files : undefined,
    coaUrl: fresh.coa_url || undefined,
    supplierPortalUrl: fresh.supplier_portal_url || undefined,
    termCardAttachmentUrl: fresh.term_card_attachment_url || undefined,
    fulfillmentType: fresh.fulfillment_type || e.fulfillmentType,
  };
  const stale = 'The documents for this entry were already sent.';
  if (now.emailSentAt) throw new Error(stale);
  const skipStep9 = await roundIsWadaInDb(e.orderId, roundOfEntry(e, entries));
  if (!showStep11WhatsApp(now, entryPosition(now, records, { skipStep9 }).column)) throw new Error('This entry is not at Step 11 (Steps 8–10 must be done first).');
  // 2026-11-13: a Direct Delivery entry is exempt from the customer's "LR required".
  const directDelivery = customer?.reqDocLr && !entryHasLr(now)
    ? await roundIsDirectDeliveryInDb(e.orderId, entryRoundOf(e, entries.filter(x => x.orderId === e.orderId)))
    : false;
  const blocked = step11WhatsAppBlock(now, customer, { directDelivery });
  if (blocked) throw new Error(blocked);
  const sentAt = await markSent(e.id);
  if (!sentAt) throw new Error(stale);
  let result: Awaited<ReturnType<typeof saveEntryStepRows>>;
  try {
    result = await saveEntryStepRows({
      entry: { ...now, emailSentAt: sentAt, docsSentVia: 'whatsapp' }, entries,
      action: STEP_ACTIONS[11]![0], remark: STEP11_WHATSAPP_REMARK,
      doneBy, orderLabel, logNote: 'documents sent on WhatsApp',
    });
  } catch (err) {
    await clearMark(e.id).catch(() => {});
    throw err;
  }
  logActivity({
    module: 'dispatch_entries', recordId: e.id,
    recordLabel: `${orderLabel} · ${e.invoiceNumber ? `INV ${e.invoiceNumber} · ` : ''}Step 11 done — documents sent on WhatsApp`,
    action: 'update', before: { email_sent_at: null, docs_sent_via: null }, after: { email_sent_at: sentAt, docs_sent_via: 'whatsapp' },
  });
  return { sentAt, ...result };
}

/** What each auto-completed step says in the activity log. */
const AUTO_NOTE: Record<8 | 9 | 10 | 11, string> = { 8: 'invoice no. saved', 9: 'email sent to Bhiwandi', 10: 'LR uploaded', 11: 'email sent' };

/**
 * 2026-10-23: completes an entry's Steps 8 → 9 → 10 → 11 in order, each only
 * while the entry is AT that step and its proof is saved (invoice no. +
 * invoice file / Bhiwandi email / LR file / email sent — entryStepBlock),
 * with the same row and log as the board buttons. Never writes a second row
 * for a step or moves an entry back. Self Pickup skips 10 as usual
 * (entryPosition). `skipSteps` stops at a step this login may not complete.
 * Returns the steps written; throws "Step N was not marked done (…)" if a
 * write fails.
 */
// 2026-11-13: `step10WithoutLr` — the user saved a Direct Delivery entry AT
// Step 10 with no LR: complete Step 10 anyway (saveEntryStepRows re-checks
// that the round really is Direct Delivery). Otherwise Step 10 still waits
// for an LR here, so one can be uploaded before it completes.
export async function autoCompleteEntrySteps({ entry, entries, doneBy, orderLabel, skipSteps = [], step10WithoutLr = false }: {
  entry: DispatchEntry;
  entries: DispatchEntry[];
  doneBy?: string | null;
  orderLabel: string;
  skipSteps?: number[];
  step10WithoutLr?: boolean;
}): Promise<number[]> {
  if (isImportedEntry(entry)) return [];
  const written: number[] = [];
  let step: number | undefined;
  try {
    const e = await freshEntry(entry);
    let records = await loadEntryStepRecords(entry.id);
    // 2026-11-17: a Wada DO round goes 8 → 10 / 11 (no Step 9).
    const skipStep9 = await roundIsWadaInDb(e.orderId, roundOfEntry(e, entries));
    // 2026-12-17: Step 8 completes only once every required document (except LR) is attached.
    const reqDocs = await customerReqDocsInDb(e.orderId);
    for (let guard = 0; guard < 4; guard++) {
      step = entryPosition(e, records, { skipStep9 }).column;
      if (step > 11 || skipSteps.includes(step) || entryStepBlock(e, step, { lrOptional: step10WithoutLr, customer: reqDocs })) break;
      const { inserted } = await saveEntryStepRows({
        entry: e, entries, action: STEP_ACTIONS[step as StepNo]![0], doneBy, orderLabel, logNote: AUTO_NOTE[step as 8 | 9 | 10 | 11],
      });
      if (inserted.length) written.push(step);
      // Marked at the same moment by someone else: this catches up with it too.
      records = await loadEntryStepRecords(entry.id);
    }
  } catch (err: any) {
    const label = step && step <= 11 ? STEP_ACTIONS[step as StepNo]?.[0]?.label : undefined;
    throw new Error(`Step ${step ?? 8} was not marked done (${err?.message || 'check your connection'})${label ? `. Use “${label}” on the Dispatch board` : ''}`);
  }
  return written;
}
