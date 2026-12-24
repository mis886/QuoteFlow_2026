import { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Search, CheckCircle2 } from 'lucide-react';
import { useAppStore, AUTO_DELIVERED_SAFETY_LOG_NOTE } from '../store';
import { customerOfDoc, dispatchOrderView, canDeleteRecords, isOrderViewOnly, fmtIST, doerLabel, siteLabel, normalizeSearchText, totalRemaining, canActOnDispatchBoard, canCancelCloseOrder, canReopenOrder, hasClosedQty, ORDER_CANCELLED, SHORT_CLOSED, orderBalanceClosed, BALANCE_CLOSED_QTY_MSG, canEditDispatchOrderCopy } from '../lib/utils';
import { CancelOrderDialog, CloseBalanceDialog, ReopenDialog, CancelledOrdersTable, ClosedOrdersTable } from '../components/OrderCancelClose';
import { Order, DispatchEntry, DispatchFulfillmentType } from '../lib/types';
import { buildBoard, mapStepFromDB, groupLinkedDOs, linkedDoSummary, LinkedDO, step6AlreadyEmailed, stepDef, lastOpenRoundClick, describeStepClick, openStepWrites, BoardCard, BoardOrderCard, BoardEntryCard, DispatchStepRecord, LastStepClick, StepAction, StepNo, DONE_COLUMN, STEP9_MANUAL_ACTION, STEP9_NOT_NEEDED_ACTION, step9NotNeededRemark, entryPosition, entryIsWadaDispatch, isImportedEntry, orderFulfillmentFor, unionBoardRows, orderDispatchComplete, orderDeliveredButPending, orderBelongsInDispatch, orderCancelCloseAction } from '../lib/dispatchFlow';
import { saveEntryStepRows } from '../lib/dispatchEntrySteps';
import { DispatchBoard, DeliveredOrderRow, StepActionButtons, UndoLink } from '../components/DispatchBoard';
import { DispatchLineItemsPanel } from '../components/DispatchLineItemsPanel';
import { DispatchEntryActions } from '../components/DispatchEntryCells';
import { DispatchDrawer, StepEditPatch } from '../components/DispatchDrawer';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { friendlyDeleteError } from '../lib/cascadeDelete';
import { supabase } from '../lib/supabase';
import { fetchAllRows } from '../lib/fetchAll';
import { logActivity } from '../lib/activityLog';

type SubType = DispatchFulfillmentType | 'not_set';
const STEP11_UNDO_ORDER_TEXT = 'The order is Delivered in Orders — it goes back to Order Confirmed.';
const STEP11_UNDO_SHORT_CLOSED_TEXT = 'The order is Short Closed in Orders — it goes back to Order Confirmed (its balance stays closed).';

// max-md: ≈40px-tall pills that keep their width inside a sideways-scrolling row (phones only).
// 2026-12-21: desktop pills a bit tighter (11px text, 7px sides) so the status
// + type pills + search fit one line on wider screens; phones keep their size.
const pillCls = (active: boolean) => `px-[7px] py-1 rounded-[3px] text-[11px] font-medium max-md:px-[11px] cursor-pointer transition-colors whitespace-nowrap select-none max-md:py-[9px] max-md:text-[13px] max-md:shrink-0 ${active ? 'bg-white text-blk font-semibold shadow-[0_1px_3px_rgba(0,0,0,0.08)]' : 'text-g600 hover:text-blk'}`;


// 'active' / 'delayed' / 'pending' pills were removed — an old ?pill= value falls back to All.
// 2026-12-21 (TKT-2026-034): 'cancelled' / 'closed' — Cancelled Orders / Closed
// Orders tables; they never change the other pills' rows or counts.
const BOARD_PILLS = ['all', 'hold', 'partial', 'delivered', 'cancelled', 'closed'] as const;
type BoardPill = typeof BOARD_PILLS[number];

export function Dispatch() {
  const navigate = useNavigate();
  const { data, user, activeDoer, updateOrder, deleteDispatchEntry, ensureSoNumbers, isReadOnlyUser, removeOrderFromDispatch, openDetailPanel, markDispatchDocsSentWhatsApp, clearDispatchDocsSentWhatsApp, autoMarkOrderDeliveredFromDispatch, revertOrderDeliveredAfterStep11Undo, revertOrderDeliveredIfPendingAgain, setDispatchBhiwandiInvoiceYes, cancelOrderFromDispatch, closeBalanceFromDispatch, reopenOrderFromDispatch, saveDispatchOrderCopy } = useAppStore();
  // Dispatch never reads the live order: see dispatchOrderView.
  const dispatchOrders = useMemo(() => data.orders.map(dispatchOrderView), [data.orders]);
  const canDelete = canDeleteRecords(user?.email);

  const [searchParams, setSearchParams] = useSearchParams();
  const [search, setSearch] = useState('');
  // Opens on All. ?pill=… (e.g. Back from an entry opened in List →
  // Delivered) picks another; anything unknown falls back to All. Links from
  // the removed Table still work: ?tab=emailSent → Delivered, ?pending=partial
  // → Partially Dispatched, ?type= → that filter; ?view= and other tabs → All.
  const [boardFilter, setBoardFilter] = useState<BoardPill>(() => {
    const p = searchParams.get('pill');
    if (BOARD_PILLS.includes(p as BoardPill)) return p as BoardPill;
    return searchParams.get('tab') === 'emailSent' ? 'delivered' : searchParams.get('pending') === 'partial' ? 'partial' : 'all';
  });
  const [boardType, setBoardType] = useState<'both' | DispatchFulfillmentType>(() => {
    const t = searchParams.get('type');
    // 2026-12-21: an old ?type=portal link opens the Porter pill.
    if (t === 'portal') return 'porter';
    return t === 'delivery' || t === 'self_pickup' || t === 'porter' || t === 'direct_transporter' || t === 'warehouse_transfer' ? t : 'both';
  });
  // The URL keeps only the pill, so an old ?tab= can't come back on a refresh.
  useEffect(() => { setSearchParams(boardFilter === 'all' ? {} : { pill: boardFilter }, { replace: true }); }, []);
  // Board timers ("Due in 12 min", "Late by 1h 20m") re-evaluate every minute.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(t);
  }, []);

  // Board step history (dispatch_steps — steps 1–7 per order, 8–11 per
  // dispatch entry). Loaded when the board opens and refreshed
  // on the same 1-minute tick, so clicks made by someone else show up
  // without a page reload.
  const [stepRecords, setStepRecords] = useState<DispatchStepRecord[]>([]);
  // 2026-10-16: DOs (Outward entries) linked to an order — loaded on the same
  // tick, so a Step 6 card knows its DO is saved but not emailed yet.
  const [linkedDOs, setLinkedDOs] = useState<LinkedDO[]>([]);
  const reloadSteps = () => fetchAllRows(() => supabase.from('dispatch_steps').select('*').order('id')).then(({ data: rows, error }) => {
    if (error) { console.error('Error loading dispatch steps:', error); return; }
    setStepRecords(rows.map(mapStepFromDB));
  });
  const reloadLinkedDOs = () => fetchAllRows(() => supabase.from('stock_movements').select('id, do_number, do_line_no, order_id, dispatch_round, email_sent_at, num_articles, order_line_seq, billing_name, wh_lot_no, warehouse').eq('type', 'outward').not('order_id', 'is', null).order('id'))
    .then(({ data: rows, error }) => {
      if (error) { console.error('Error loading linked DOs:', error); return; }
      // 2026-11-03: one LinkedDO per DO number, however many product lines it has.
      setLinkedDOs(groupLinkedDOs(rows));
    });
  useEffect(() => {
    reloadSteps();
    reloadLinkedDOs();
  }, [now]);

  // 2026-11-18: auto-Delivered safety check. Each time the step rows are
  // (re)loaded, any order that meets the auto-Delivered rule on this screen's
  // data (orderDispatchComplete — still Order Confirmed, nothing left from
  // the snapshot, every round sent + Step 11 done) but was never marked —
  // Step 11 done from an outdated tab, or the write failed — is marked
  // Delivered via the store (re-checked in the database first, then a
  // conditional write: only one open tab can win and log it). Each order is
  // tried at most ONCE per page load; a failure goes to the console only.
  // Not for the read-only login.
  const safetyTried = useRef(new Set<string>());
  useEffect(() => {
    if (isReadOnlyUser || !stepRecords.length) return;
    const step11Done = new Set(stepRecords
      .filter(r => r.stepNo === 11 && !!r.entryId && (r.status === 'done' || r.status === 'skipped'))
      .map(r => r.entryId as string));
    const due = data.orders.filter(o => !safetyTried.current.has(o.id)
      && orderDispatchComplete(o, data.dispatchEntries, step11Done));
    if (!due.length) return;
    for (const o of due) safetyTried.current.add(o.id);
    (async () => {
      for (const o of due) {
        try {
          await autoMarkOrderDeliveredFromDispatch(o.id, AUTO_DELIVERED_SAFETY_LOG_NOTE);
        } catch (err) {
          console.error(`Auto-Delivered safety check failed for ${o.id}:`, err);
        }
      }
    })();
  }, [stepRecords, data.orders, data.dispatchEntries, isReadOnlyUser]);

  // 2026-11-23: the opposite safety check, same timing and rules (once per
  // order per page load, console-only failures, not for the read-only
  // login). A Delivered order with barrels left on this screen's data
  // (orderDeliveredButPending) that went through the board (has step rows —
  // old / imported Delivered orders have none, so they never cost a query)
  // is handed to the store, which re-checks in the database — including
  // that it was AUTO-marked Delivered — before moving it back.
  const pendingAgainTried = useRef(new Set<string>());
  useEffect(() => {
    if (isReadOnlyUser || !stepRecords.length) return;
    const onBoard = new Set(stepRecords.map(r => r.orderId));
    const due = data.orders.filter(o => !pendingAgainTried.current.has(o.id)
      && onBoard.has(o.id) && orderDeliveredButPending(o, data.dispatchEntries));
    if (!due.length) return;
    for (const o of due) pendingAgainTried.current.add(o.id);
    (async () => {
      for (const o of due) {
        try {
          await revertOrderDeliveredIfPendingAgain(o.id);
        } catch (err) {
          console.error(`Pending-again safety check failed for ${o.id}:`, err);
        }
      }
    })();
  }, [stepRecords, data.orders, data.dispatchEntries, isReadOnlyUser]);

  // Done / Hold / Resume on steps 1–7: Samata (mum@) + ADMIN_EMAILS only;
  // everyone else sees the board read-only. Never changes an order's status.
  const canActOnBoard = canActOnDispatchBoard(user?.email) && !isReadOnlyUser;
  const [busyCardKey, setBusyCardKey] = useState<string | null>(null);
  const stepLogLabel = (o: Order, stepNo: number, what: string) =>
    `${o.soNumber || o.id} · Step ${stepNo} ${stepDef(stepNo as StepNo).title} · ${what}`;

  // The step was finished elsewhere and this screen hadn't caught up: nothing
  // was saved, so no History Log row — refresh and say who did it.
  const stepAlreadyDone = async (saved: DispatchStepRecord[]) => {
    await reloadSteps();
    const r = saved[0];
    const by = r?.doneBy ? ` by ${doerLabel(r.doneBy, data.roster)}` : '';
    const at = r?.doneAt ? ` at ${fmtIST(new Date(r.doneAt), 'dd MMM, hh:mm a')}` : '';
    showToast('ok', `This step was already done${by}${at}. Screen refreshed.`);
  };

  const runStepAction = async (card: BoardOrderCard, action: StepAction, remark?: string) => {
    if (!canActOnBoard || busyCardKey) return;
    setBusyCardKey(card.key);
    try {
      // The screen can be up to a minute old: check what's saved right now.
      const savedSteps = async () => {
        const { data: fresh, error } = await supabase.from('dispatch_steps').select('*')
          .eq('order_id', card.order.id).eq('round', card.position.round).in('step_no', action.writes.map(w => w.stepNo));
        if (error) throw error;
        return (fresh || []).map(mapStepFromDB);
      };
      const { open, alreadyDone } = openStepWrites(action.writes, await savedSteps());
      if (!open.length) { await stepAlreadyDone(alreadyDone); return; }
      const nowIso = new Date().toISOString();
      const rows = open.map((w, i) => ({
        order_id: card.order.id,
        round: card.position.round,
        step_no: w.stepNo,
        status: w.status,
        planned_at: w.stepNo === card.position.step ? card.position.plannedAt ?? null : null,
        // A hold's done_at is filled in later, when it's resumed.
        done_at: w.status === 'hold' ? null : nowIso,
        done_by: user?.email ?? null,
        remark: i === 0 && remark?.trim() ? remark.trim() : null,
      }));
      const { data: inserted, error } = await supabase.from('dispatch_steps').insert(rows).select('*');
      if (error?.code === '23505') { await stepAlreadyDone(openStepWrites(action.writes, await savedSteps()).alreadyDone); return; }
      if (error) throw error;
      setStepRecords(prev => [...prev, ...(inserted || []).map(mapStepFromDB)]);
      for (const row of inserted || []) {
        const what = row.status === 'done' ? `Done (${action.label})` : row.status === 'skipped' ? 'Skipped' : 'On hold';
        logActivity({ module: 'dispatch_steps', recordId: card.order.id, recordLabel: stepLogLabel(card.order, row.step_no, what), action: 'insert', after: row });
      }
    } catch (err: any) {
      alert(`Could not save: ${err?.message || JSON.stringify(err)}`);
    } finally {
      setBusyCardKey(null);
    }
  };

  // 2026-11-18: the auto-Delivered check after a change that can finish an
  // order's whole dispatch (Step 11 on the board, the ✎ step editor, an entry
  // deleted). Marks it Delivered in Orders if finished — the store re-checks
  // in the database and writes only while still Order Confirmed. A failure
  // never undoes the change; the Dispatch safety check retries on the next
  // page load. Not for the read-only login.
  // 2026-11-23: first the opposite check — an auto-Delivered order with
  // barrels left again (an entry deleted) goes back to Order Confirmed.
  const checkAutoDelivered = async (orderId: string, what: string, balanceClosed?: boolean) => {
    // 2026-12-21: an order with closed qty is marked Short Closed, not Delivered.
    const lo = data.orders.find(o => o.id === orderId);
    const doneStatus = balanceClosed || (lo && hasClosedQty(lo)) ? SHORT_CLOSED : 'Delivered';
    if (isReadOnlyUser) return;
    try {
      if (await revertOrderDeliveredIfPendingAgain(orderId)) { showToast('ok', 'Barrels pending again — order moved back to Order Confirmed in Orders.'); return; }
    } catch (err: any) {
      // Only a warning — the auto-Delivered check below still runs as before.
      showToast('err', `${what}, but the order could not be moved back to Order Confirmed in Orders (${err?.message || 'check your connection'}). It will be retried when Dispatch is opened again.`);
    }
    try {
      if (await autoMarkOrderDeliveredFromDispatch(orderId)) showToast('ok', `Order ${doneStatus === SHORT_CLOSED ? 'finished' : 'fully dispatched'} — marked ${doneStatus} in Orders.`);
    } catch (err: any) {
      showToast('err', `${what}, but the order could not be marked ${doneStatus} in Orders (${err?.message || 'check your connection'}). It will be retried when Dispatch is opened again.`);
    }
  };

  // 2026-10-22: Steps 8–11 of ONE dispatch entry are manual — "Invoice done"
  // / "Bhiwandi informed" / "LR received" / "Documents sent" save a
  // dispatch_steps row with entry_id. Steps 8, 9 and 10 need the entry's
  // invoice no. + file / Bhiwandi email / LR file: checked (in
  // saveEntryStepRows) against the entry as saved in the database right now,
  // and again by the database itself (trigger
  // enforce_dispatch_entry_step_prereqs) —
  // either refusal shows the same message and saves nothing.
  // `manualStep9`: "Mark Step 9 done (Bhiwandi already informed)".
  const runEntryStepAction = async (card: BoardEntryCard, action: StepAction, remark?: string, manualStep9 = false) => {
    if (!canActOnBoard || busyCardKey) return;
    const e = card.entry;
    setBusyCardKey(card.key);
    try {
      // Prereq check, round, planned time, insert + activity log — shared
      // with the entry page's Step 8 auto-complete (saveEntryStepRows).
      const { inserted, alreadyDone } = await saveEntryStepRows({
        entry: e, entries: data.dispatchEntries, action, remark,
        doneBy: user?.email ?? null,
        orderLabel: card.order ? (card.order.soNumber || card.order.id) : e.orderId,
        ...(manualStep9 ? { manualStep9: true, logNote: 'Bhiwandi already informed — marked manually' } : {}),
      });
      if (!inserted.length) { await stepAlreadyDone(alreadyDone); return; }
      setStepRecords(prev => [...prev, ...inserted.map(mapStepFromDB)]);
      // 2026-11-18: Step 11 done — if that finished the whole order, it is
      // marked Delivered in Orders. The step itself stands.
      if (inserted.some(r => r.step_no === 11)) await checkAutoDelivered(e.orderId, 'Step 11 saved');
    } catch (err: any) {
      // The database's own refusal ("Add invoice no. and attach Invoice /
      // Eway Bill first" / "Send email to Bhiwandi first" / "Upload LR
      // first") comes through here as the error message.
      showToast('err', err?.message || `Could not save: ${JSON.stringify(err)}`);
    } finally {
      setBusyCardKey(null);
    }
  };
  const markEntryStep9Manually = (card: BoardEntryCard) => runEntryStepAction(card, STEP9_MANUAL_ACTION, undefined, true);

  // 2026-12-15: Step 9 "Send invoice to Bhiwandi for this dispatch?" (drawer).
  // ✓ Yes → stamped on the entry; Step 9 then works as before.
  // ✗ No  → one click: Step 9 saved as 'skipped' with "Not needed" (or
  //         "Not needed – <Remark box>") (same
  //         saveEntryStepRows as the step buttons; it re-checks the database).
  // ↶ Change answer → clears the Yes while Step 9 is still open (no Step 9 row).
  // Same logins as the step buttons; each one is in the History Log.
  const answerStep9 = async (card: BoardEntryCard, answer: 'yes' | 'no', reason?: string): Promise<boolean> => {
    if (!canActOnBoard || busyCardKey) return false;
    const e = card.entry;
    const orderLabel = card.order ? (card.order.soNumber || card.order.id) : e.orderId;
    setBusyCardKey(card.key);
    try {
      if (answer === 'yes') {
        const ok = await setDispatchBhiwandiInvoiceYes(e.id, true, user?.email ?? null);
        if (!ok) showToast('ok', 'This question was already answered on another screen. Refresh the page to see it.');
        return ok;
      }
      // One click (2026-12-15 later): "Not needed", or "Not needed – <Remark box>".
      const remarkText = step9NotNeededRemark(reason);
      const { inserted, alreadyDone } = await saveEntryStepRows({
        entry: e, entries: data.dispatchEntries, action: STEP9_NOT_NEEDED_ACTION, remark: remarkText,
        doneBy: user?.email ?? null, orderLabel, logNote: remarkText,
      });
      if (!inserted.length) { await stepAlreadyDone(alreadyDone); return false; }
      setStepRecords(prev => [...prev, ...inserted.map(mapStepFromDB)]);
      return true;
    } catch (err: any) {
      showToast('err', err?.message || `Could not save: ${JSON.stringify(err)}`);
      return false;
    } finally {
      setBusyCardKey(null);
    }
  };
  const changeStep9Answer = async (card: BoardEntryCard) => {
    if (!canActOnBoard || busyCardKey) return;
    setBusyCardKey(card.key);
    try {
      // Step 9 must still be open in the database: no Step 9 row saved meanwhile.
      const { data: s9, error } = await supabase.from('dispatch_steps').select('id')
        .eq('entry_id', card.entry.id).eq('step_no', 9).limit(1);
      if (error) throw error;
      if (s9?.length) { await reloadSteps(); showToast('ok', 'Step 9 was already completed on another screen — the answer can\'t be changed now.'); return; }
      const ok = await setDispatchBhiwandiInvoiceYes(card.entry.id, false, user?.email ?? null);
      if (!ok) showToast('ok', 'The Bhiwandi email was already sent — the answer can\'t be changed now. Refresh the page to see it.');
    } catch (err: any) {
      showToast('err', `Could not change the answer: ${err?.message || 'check your connection'}`);
    } finally {
      setBusyCardKey(null);
    }
  };

  // 2026-11-04: Step 11 "Send through WhatsApp" moved to the entry page
  // (NewDispatchEntry.tsx, markEntryDocsSentWhatsApp) — the drawer only
  // undoes it (undoLastClick clears the WhatsApp mark).

  const resumeHold = async (card: BoardOrderCard, remark?: string) => {
    const hold = card.position.hold?.record;
    if (!canActOnBoard || busyCardKey || !hold) return;
    setBusyCardKey(card.key);
    try {
      const resumedAt = new Date().toISOString();
      const patch: Record<string, any> = { done_at: resumedAt, done_by: user?.email ?? null };
      if (remark?.trim()) patch.remark = [hold.remark, remark.trim()].filter(Boolean).join(' · ');
      const { error } = await supabase.from('dispatch_steps').update(patch).eq('id', hold.id);
      if (error) throw error;
      setStepRecords(prev => prev.map(r => r.id === hold.id ? { ...r, doneAt: resumedAt, doneBy: patch.done_by ?? undefined, remark: patch.remark ?? r.remark } : r));
      logActivity({
        module: 'dispatch_steps', recordId: card.order.id, recordLabel: stepLogLabel(card.order, hold.stepNo, 'Resumed'),
        action: 'update', before: { status: 'hold', resumed_at: null }, after: { status: 'resumed', resumed_at: resumedAt },
      });
    } catch (err: any) {
      alert(`Could not resume: ${err?.message || JSON.stringify(err)}`);
    } finally {
      setBusyCardKey(null);
    }
  };

  // 2026-10-16: every DO of the round is already emailed but there's no Step 6
  // row (emailed by a login without board access, or Step 6 was undone) —
  // "Mark Step 6 done (DO already emailed)" writes the same row the Outward
  // form's markDispatchStepDone writes on email, timed at the latest DO email,
  // with the same "already marked" check. No email is sent.
  const markStep6DoneFromEmail = async (card: BoardOrderCard, remark?: string) => {
    const p = card.doPending;
    if (!canActOnBoard || busyCardKey || !p || !step6AlreadyEmailed(card)) return;
    setBusyCardKey(card.key);
    try {
      const { data: already, error: checkErr } = await supabase.from('dispatch_steps').select('*')
        .eq('order_id', card.order.id).eq('round', card.position.round).eq('step_no', 6).eq('status', 'done').limit(1);
      if (checkErr) throw checkErr;
      if (already && already.length > 0) {
        // Someone already marked it — just catch up with that row.
        const rec = mapStepFromDB(already[0]);
        setStepRecords(prev => prev.some(r => r.id === rec.id) ? prev : [...prev, rec]);
        return;
      }
      const latest = p.dos.map(d => d.emailSentAt).filter((v): v is string => !!v)
        .sort((a, b) => new Date(a).getTime() - new Date(b).getTime()).pop();
      const { data: inserted, error } = await supabase.from('dispatch_steps').insert({
        order_id: card.order.id,
        round: card.position.round,
        step_no: 6,
        status: 'done',
        planned_at: card.position.plannedAt ?? null,
        done_at: latest ?? new Date().toISOString(),
        done_by: user?.email ?? null,
        remark: remark?.trim() || null,
      }).select('*');
      if (error) throw error;
      setStepRecords(prev => [...prev, ...(inserted || []).map(mapStepFromDB)]);
      const doNos = p.dos.map(d => d.doNumber || '—').join(', ');
      logActivity({
        module: 'dispatch_steps', recordId: card.order.id,
        recordLabel: stepLogLabel(card.order, 6, `Done (DO ${doNos} already emailed)`),
        action: 'insert', after: inserted?.[0],
      });
    } catch (err: any) {
      alert(`Could not save: ${err?.message || JSON.stringify(err)}`);
    } finally {
      setBusyCardKey(null);
    }
  };

  // 2026-10-05: Step 6 "DO issued ✓" no longer marks the step done straight
  // away — the Stock Movements Outward form has to be saved first.
  // 2026-10-06: that form now opens as a normal FULL PAGE (like New Enquiry)
  // instead of a popup over the board. We only navigate here; the page
  // (NewStockOutward.tsx, ?fromDispatch=1) prefills itself from the order.
  // Back/Cancel there = nothing changes.
  // 2026-10-16: saving the DO no longer completes Step 6 — EMAILING it does
  // (the form writes the Step 6 row then). Once a DO is saved for this round
  // (card.doPending) the button becomes "Open DO → Email to Client" and
  // opens that DO in edit mode instead of a new one.
  const handleStepAction = (card: BoardOrderCard, action: StepAction, remark?: string) => {
    if (card.position.step === 6 && action.primary) {
      if (!canActOnBoard || busyCardKey) return;
      if (step6AlreadyEmailed(card)) return markStep6DoneFromEmail(card, remark);
      const params = new URLSearchParams({
        ...(card.doPending ? { movementId: card.doPending.open.id } : {}),
        fromDispatch: '1',
        orderRef: card.order.id,
        round: String(card.position.round),
        plannedAt: card.position.plannedAt || '',
      });
      // Remark typed in the drawer travels along, so it is still saved on the step.
      if (remark?.trim()) params.set('remark', remark.trim());
      // 2026-10-12: Step 6 now runs for Self Pickup too — the form opens with
      // Fulfilment Type already set to Self Pickup.
      // 2026-11-14: Direct Transporter likewise.
      if (card.fulfillment === 'self_pickup' || card.fulfillment === 'porter' || card.fulfillment === 'direct_transporter' || card.fulfillment === 'warehouse_transfer') params.set('fulfilment', card.fulfillment);
      navigate(`/stock-movements/new-outward?${params.toString()}`);
      return;
    }
    return runStepAction(card, action, remark);
  };

  // 2026-11-03: Step 6 with a DO already saved, but some order lines (barrels
  // left) are on no DO of this round yet — e.g. their stock is in another
  // warehouse. Opens a NEW DO for the same order + round with rows only for
  // those lines (?lines=).
  const openNewDoForRest = (card: BoardOrderCard, seqs: number[], remark?: string) => {
    if (!canActOnBoard || busyCardKey || !seqs.length) return;
    const params = new URLSearchParams({
      fromDispatch: '1',
      orderRef: card.order.id,
      round: String(card.position.round),
      plannedAt: card.position.plannedAt || '',
      lines: seqs.join(','),
    });
    if (remark?.trim()) params.set('remark', remark.trim());
    if (card.fulfillment === 'self_pickup' || card.fulfillment === 'porter' || card.fulfillment === 'direct_transporter' || card.fulfillment === 'warehouse_transfer') params.set('fulfilment', card.fulfillment);
    navigate(`/stock-movements/new-outward?${params.toString()}`);
  };

  // 2026-10-06: step buttons are shown to every login; canAct decides whether
  // they can be clicked (disabled + tooltip otherwise). The guards inside
  // runStepAction / resumeHold / handleStepAction stay as the real lock.
  // 2026-10-13: an order card also gets a small "↶ Undo" link under its step
  // buttons — only for logins allowed to undo, and only when the order has a
  // last step click to take back.
  const renderBoardActions = (card: BoardCard) => card.kind === 'order' ? (
    <>
      <StepActionButtons card={card} busy={busyCardKey === card.key} canAct={canActOnBoard} onAction={handleStepAction} onResume={resumeHold} />
      {canUndoOnBoard && ordersWithUndo.has(card.order.id) && <UndoLink busy={undoBusy} onUndo={() => requestUndo(card.order)} />}
    </>
  ) : null;

  // "Undo last step" (card link + drawer button): takes back the most recent
  // click of the order's open round — deletes that click's dispatch_steps rows, or
  // un-resumes a resumed hold. Only dispatch_steps is touched; never dispatch
  // entries, the order or its status. 2026-11-03: EXCEPT Step 6 Done with
  // DOs linked — those DOs are deleted and stock put back (see step6UndoDos).
  // 2026-11-18: and EXCEPT Step 11 of any round — a Delivered order goes back
  // to Order Confirmed (store's revertOrderDeliveredAfterStep11Undo).
  // 2026-10-13: was ADMIN_EMAILS only — now everyone who can click the step
  // buttons (canActOnDispatchBoard, not the read-only login).
  const canUndoOnBoard = canActOnBoard;
  const ordersWithUndo = useMemo(() => {
    const byOrder = new Map<string, DispatchStepRecord[]>();
    for (const r of stepRecords) {
      const list = byOrder.get(r.orderId) || [];
      list.push(r);
      byOrder.set(r.orderId, list);
    }
    return new Set([...byOrder]
      .filter(([id, recs]) => lastOpenRoundClick(recs, data.dispatchEntries.filter(e => e.orderId === id)))
      .map(([id]) => id));
  }, [stepRecords, data.dispatchEntries]);
  // 2026-11-18: the click being undone includes a round's Step 11 → a
  // Delivered order moves back to Order Confirmed.
  const undoesStep11 = (click: LastStepClick) =>
    click.kind === 'delete' && click.rows.some(r => r.stepNo === 11 && !!r.entryId);
  const revertsDelivered = (order: Order, click: LastStepClick) => (order.status === 'Delivered' || order.status === SHORT_CLOSED) && undoesStep11(click);
  const step11UndoOrderText = (order: Order) => order.status === SHORT_CLOSED ? STEP11_UNDO_SHORT_CLOSED_TEXT : STEP11_UNDO_ORDER_TEXT;
  // Step 6 "DO issued ✓" — the click being undone is Step 6 Done.
  const undoesStep6Do = (click: LastStepClick) =>
    click.kind === 'delete' && click.rows.some(r => r.stepNo === 6 && r.status === 'done');
  // 2026-11-03 (user decision — replaces 33961c5's "Undo never touches the
  // DO"): undoing Step 6 Done undoes the DO completely. Every DO linked to
  // that order + round is deleted (all lines) and its stock put back, and the
  // Step 6 row goes — ONE transaction in undo_step6_with_dos (supabase/
  // migrations/20261103150000_undo_step6_with_dos.sql). MIS / Shishir only,
  // like every DO delete. Step 6 with no DO linked, and every other step,
  // undo as before (the click's dispatch_steps rows only).
  const step6UndoDos = (order: Order, click: LastStepClick): LinkedDO[] => {
    if (!undoesStep6Do(click) || click.kind !== 'delete') return [];
    const round = click.rows.find(r => r.stepNo === 6)!.round;
    return linkedDOs.filter(d => d.orderId === order.id && d.round === round);
  };
  const [undoBusy, setUndoBusy] = useState(false);
  // The click waiting in the in-app confirm box (Cancel = nothing changes).
  const [undoTarget, setUndoTarget] = useState<{ order: Order; click: LastStepClick } | null>(null);
  // `click` given (drawer) = exactly that click — for an entry row, its last
  // Step 8–11 click; otherwise the last click of the order's open round.
  const requestUndo = (order: Order, click?: LastStepClick) => {
    if (!canUndoOnBoard || undoBusy) return;
    const target = click ?? lastOpenRoundClick(stepRecords.filter(r => r.orderId === order.id), data.dispatchEntries.filter(e => e.orderId === order.id));
    if (!target) return;
    if (step6UndoDos(order, target).length && !canDeleteRecords(user?.email)) {
      alert('Only MIS / Shishir can undo Step 6, because it deletes the DO and restores stock.');
      return;
    }
    setUndoTarget({ order, click: target });
  };
  // Step 6 with DOs: the database function, then the board's copy is reloaded.
  const undoStep6WithDos = async (order: Order, click: LastStepClick, dos: LinkedDO[]) => {
    if (click.kind !== 'delete') return;
    const round = click.rows.find(r => r.stepNo === 6)!.round;
    const { data: res, error } = await supabase.rpc('undo_step6_with_dos', {
      p_order_id: order.id, p_round: round, p_actor: activeDoer?.email ?? user?.email ?? null,
    });
    if (error) throw error;
    const deletedLines: any[] = res?.dos ?? [];
    const deletedSteps: any[] = res?.deleted_steps ?? [];
    const stepIds = new Set(deletedSteps.map(s => s.id));
    const lineIds = new Set(deletedLines.map(d => d.id));
    setStepRecords(prev => prev.filter(r => !stepIds.has(r.id)));
    setLinkedDOs(prev => prev.filter(d => !d.lines.some(l => lineIds.has(l.id))));
    reloadSteps();
    reloadLinkedDOs();
    // "Step 6 undone — DO S-0012 deleted, stock restored (101010 +15, 202020 +25)"
    const doNos = [...new Set(deletedLines.map(d => d.do_number || '—'))];
    const restored = deletedLines.map(d => `${d.wh_lot_no || '—'} +${Number(d.articles_added) || 0}`).join(', ');
    logActivity({
      module: 'dispatch_steps', recordId: order.id,
      recordLabel: `${order.soNumber || order.id} · Step 6 undone — DO ${doNos.join(', ') || dos.map(d => d.doNumber || '—').join(', ')} deleted, stock restored (${restored || 'nothing to put back'})`,
      action: 'delete',
      before: {
        round, steps: deletedSteps,
        dos: deletedLines.map(d => ({
          do_number: d.do_number, lot_no: d.wh_lot_no, warehouse: d.warehouse, product: d.product_name,
          barrels_added_back: d.articles_added, quantity_added_back: d.qty_added,
          lot_unfinished: d.unfinished, was_emailed: !!d.email_sent_at,
        })),
      },
    });
  };
  // 2026-11-03: the entry whose Step 11 this click is, when that Step 11 was
  // "Send through WhatsApp" (its Undo also clears the WhatsApp mark).
  const whatsAppStep11Entry = (click: LastStepClick): DispatchEntry | undefined => {
    if (click.kind !== 'delete') return undefined;
    const s11 = click.rows.find(r => r.stepNo === 11 && r.entryId);
    const entry = s11 ? data.dispatchEntries.find(x => x.id === s11.entryId) : undefined;
    return entry?.docsSentVia === 'whatsapp' ? entry : undefined;
  };
  const restoreWhatsAppMark = async (e: DispatchEntry) => {
    try {
      await markDispatchDocsSentWhatsApp(e.id, e.emailSentAt);
    } catch (err: any) {
      throw new Error(`Undo failed and the WhatsApp mark could not be put back (${err?.message || 'check your connection'}) — mark it again from the entry page.`);
    }
  };
  const confirmUndo = async () => {
    if (!undoTarget || !canUndoOnBoard || undoBusy) return;
    const { order, click } = undoTarget;
    const what = describeStepClick(click);
    setUndoBusy(true);
    try {
      const doUndo = step6UndoDos(order, click);
      if (doUndo.length) {
        await undoStep6WithDos(order, click, doUndo);
        return;
      }
      // Any other step (or Step 6 with no DO linked): the click's rows only.
      const label = undoesStep6Do(click)
        ? `${order.soNumber || order.id} · Undo · Step 6 ${stepDef(6).title} (no DO linked)`
        : `${order.soNumber || order.id} · Undo · ${what}`;
      if (click.kind === 'delete') {
        const ids = click.rows.map(r => r.id);
        // 2026-11-03: Step 11 marked "sent on WhatsApp" — the mark is taken
        // back first (email_sent_at + docs_sent_via cleared), so the entry is
        // back at Step 11, not sent. If the step row then can't be removed,
        // the mark is put back as it was.
        const wa = whatsAppStep11Entry(click);
        if (wa) await clearDispatchDocsSentWhatsApp(wa.id);
        const { data: deleted, error } = await supabase.from('dispatch_steps').delete().in('id', ids).select('id');
        if (error || (deleted || []).length !== ids.length) {
          if (wa) await restoreWhatsAppMark(wa);
          if (error) throw error;
          throw new Error('The step could not be removed (it may already have been undone). Refresh and try again.');
        }
        setStepRecords(prev => prev.filter(r => !ids.includes(r.id)));
        logActivity({ module: 'dispatch_steps', recordId: order.id, recordLabel: wa ? `${label} (documents sent on WhatsApp — mark cleared)` : label, action: 'delete', before: { undone: click.rows } });
        if (wa) {
          logActivity({
            module: 'dispatch_entries', recordId: wa.id,
            recordLabel: `${order.soNumber || order.id} · ${wa.invoiceNumber ? `INV ${wa.invoiceNumber} · ` : ''}Step 11 undone — WhatsApp "documents sent" cleared`,
            action: 'update', before: { email_sent_at: wa.emailSentAt ?? null, docs_sent_via: 'whatsapp' }, after: { email_sent_at: null, docs_sent_via: null },
          });
        }
        // 2026-11-18: Step 11 undone → the dispatch isn't finished any more:
        // a Delivered order goes back to Order Confirmed. Conditional (only
        // while still Delivered); logged only if it changed. Called for every
        // Step 11 undo — the write itself decides, not this screen's copy.
        if (undoesStep11(click)) {
          try {
            if (await revertOrderDeliveredAfterStep11Undo(order.id)) showToast('ok', `${order.soNumber || order.id} moved back to Order Confirmed in Orders.`);
          } catch (err: any) {
            showToast('err', `Step 11 was undone, but the order could not be moved back to Order Confirmed (${err?.message || 'check your connection'}).`);
          }
        }
      } else {
        const { data: updated, error } = await supabase.from('dispatch_steps').update({ done_at: null }).eq('id', click.row.id).select('id');
        if (error) throw error;
        if ((updated || []).length !== 1) throw new Error('The resume could not be undone. Refresh and try again.');
        setStepRecords(prev => prev.map(r => r.id === click.row.id ? { ...r, doneAt: undefined } : r));
        logActivity({
          module: 'dispatch_steps', recordId: order.id, recordLabel: label,
          action: 'update', before: { status: 'resumed', resumed_at: click.at }, after: { status: 'hold', resumed_at: null },
        });
      }
    } catch (err: any) {
      alert(`Undo failed: ${err?.message || JSON.stringify(err)}`);
    } finally {
      setUndoBusy(false);
      setUndoTarget(null);
    }
  };

  // Detail drawer — opened by clicking an SO No. on any board card (order
  // or entry card); always shows the whole order. The clicked card is kept
  // because the drawer's Edit / Delete act on it (the order, or that entry).
  const [drawerCard, setDrawerCard] = useState<BoardCard | null>(null);
  const drawerOrderId = drawerCard ? (drawerCard.kind === 'order' ? drawerCard.order.id : drawerCard.entry.orderId) : null;
  const openDrawer = (card: BoardCard) => { setDrawerCard(card); reloadSteps(); };
  const closeDrawer = useCallback(() => setDrawerCard(null), []);

  const [toast, setToast] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);
  const showToast = (type: 'ok' | 'err', msg: string) => {
    setToast({ type, msg });
    setTimeout(() => setToast(null), 5000);
  };

  // 2026-12-21 (TKT-2026-034): Cancel Order / Close Balance Order (drawer,
  // ORDER rows only — accounts@ / mis@ / shishir@) and Reopen (Cancelled /
  // Closed Orders tabs — mis@ / shishir@). The store re-checks in the database.
  const canCancelClose = canCancelCloseOrder(user?.email) && !isReadOnlyUser;
  const canReopen = canReopenOrder(user?.email) && !isReadOnlyUser;
  const canEditCopy = canEditDispatchOrderCopy(user?.email) && !isReadOnlyUser;
  const [ccTarget, setCcTarget] = useState<{ kind: 'cancel' | 'close' | 'reopen'; order: Order } | null>(null);
  const [ccBusy, setCcBusy] = useState(false);
  const [ccError, setCcError] = useState('');
  const openCancelClose = (kind: 'cancel' | 'close' | 'reopen', order: Order) => { setCcError(''); setCcTarget({ kind, order }); };
  const runCancelClose = async (reason?: string) => {
    if (!ccTarget || ccBusy) return;
    const { kind, order } = ccTarget;
    const label = order.soNumber || order.id;
    setCcBusy(true);
    setCcError('');
    try {
      if (kind === 'cancel') {
        await cancelOrderFromDispatch(order.id, reason || '');
        closeDrawer();
        showToast('ok', `${label} cancelled — moved to Cancelled Orders.`);
      } else if (kind === 'close') {
        await closeBalanceFromDispatch(order.id, reason || '');
        closeDrawer();
        showToast('ok', `${label}: balance closed — moved to Closed Orders.`);
        // Every entry may already be finished → Short Closed right away.
        await checkAutoDelivered(order.id, 'Balance closed', true);
      } else {
        await reopenOrderFromDispatch(order.id);
        showToast('ok', `${label} reopened — back on the Dispatch board.`);
      }
      setCcTarget(null);
    } catch (err: any) {
      setCcError(err?.message || 'Could not save — check your connection.');
    } finally {
      setCcBusy(false);
    }
  };

  // ✎ Step edit (all users) — one dispatch_steps row: status, actual time
  // (done_at) and remark. Planned is always recalculated, never stored here.
  // The board, drawer and step counts all recalculate from stepRecords.
  const saveStepEdit = async (order: Order, rec: DispatchStepRecord, patch: StepEditPatch) => {
    const row = { status: patch.status, done_at: patch.doneAt, remark: patch.remark };
    const { data: updated, error } = await supabase.from('dispatch_steps').update(row).eq('id', rec.id).select('*');
    if (error) throw error;
    if (!updated || updated.length === 0) throw new Error("Nothing was saved — the step may have been removed, or you don't have permission.");
    setStepRecords(prev => prev.map(r => r.id === rec.id ? mapStepFromDB(updated[0]) : r));
    logActivity({
      module: 'dispatch_steps', recordId: order.id, recordLabel: stepLogLabel(order, rec.stepNo, 'Edited'),
      action: 'update',
      before: { status: rec.status, done_at: rec.doneAt ?? null, remark: rec.remark ?? null },
      after: row,
    });
    showToast('ok', `Step ${rec.stepNo} updated.`);
    // 2026-11-18: an edited step can finish the order's whole dispatch.
    await checkAutoDelivered(order.id, `Step ${rec.stepNo} updated`);
  };

  // DELETE (admins only — same canDeleteRecords as Enquiries / Quotes /
  // Orders). Order card → taken off the board (never deleted from Orders);
  // entry card → that one dispatch entry: its round's DO(s) are deleted with
  // their stock put back, and the round restarts from its first step (see
  // deleteDispatchEntry in the store).
  // The round this entry closed (1, 2, …); imported entries aren't rounds.
  const roundOf = (entry: DispatchEntry): number | undefined => {
    if (isImportedEntry(entry)) return undefined;
    const earlier = data.dispatchEntries.filter(e => e.orderId === entry.orderId && e.id !== entry.id && !isImportedEntry(e)
      && new Date(e.created_at || 0).getTime() < new Date(entry.created_at || 0).getTime());
    return earlier.length + 1;
  };
  const deleteConfirmText = (entry: DispatchEntry) => {
    const round = roundOf(entry);
    if (round === undefined) return 'Delete this dispatch? This cannot be undone.';
    const dos = linkedDOs.filter(d => d.orderId === entry.orderId && d.round === round);
    const barrels = dos.reduce((s, d) => s + (d.articles || 0), 0);
    const doPart = dos.length
      ? ` Its DO${dos.length > 1 ? 's' : ''} (${dos.map(d => d.doNumber || '—').join(', ')}) will be deleted and ${barrels} barrel${barrels === 1 ? '' : 's'} will be added back to stock.`
        + (dos.some(d => d.emailSentAt) ? ` ${dos.length > 1 ? 'A DO' : 'This DO'} was already emailed.` : '')
      : '';
    return `Delete this dispatch?${doPart} The order will restart from Step ${round === 1 ? 1 : 5}. SO No. and Order Ref stay the same.`;
  };
  // Drops the reset round's step rows and deleted DOs from the board's local copy.
  const afterEntryDeleted = (deletedSteps: any[], restartStep?: number, deletedDoIds: string[] = []) => {
    const ids = new Set(deletedSteps.map(r => r.id));
    if (ids.size) setStepRecords(prev => prev.filter(r => !ids.has(r.id)));
    if (deletedDoIds.length) setLinkedDOs(prev => prev.filter(d => !d.lines.some(l => deletedDoIds.includes(l.id))));
    return restartStep ? ` The order restarts from Step ${restartStep}.` : '';
  };
  const [deleteCard, setDeleteCard] = useState<BoardCard | null>(null);
  const [deleting, setDeleting] = useState(false);
  const requestDelete = (card: BoardCard) => {
    if (!canDelete) return;
    if (card.kind === 'order') {
      const n = data.dispatchEntries.filter(e => e.orderId === card.order.id).length;
      if (n > 0) { showToast('err', `This order has ${n} dispatch entr${n === 1 ? 'y' : 'ies'}. Delete those entries first.`); return; }
    } else {
      // 2026-12-21: balance closed / Short Closed → no deleting its entries (the store checks too).
      if (orderBalanceClosed(data.orders.find(o => o.id === card.entry.orderId))) { showToast('err', BALANCE_CLOSED_QTY_MSG); return; }
      // Same rule as delete_dispatch_entry_reset, before the confirm box promises a restart.
      const round = roundOf(card.entry);
      const total = data.dispatchEntries.filter(e => e.orderId === card.entry.orderId && !isImportedEntry(e)).length;
      if (round !== undefined && round < total) { showToast('err', 'This order has a newer dispatch. Delete that one first.'); return; }
    }
    setDeleteCard(card);
  };
  const confirmDelete = async () => {
    if (!deleteCard || !canDelete) return;
    setDeleting(true);
    try {
      if (deleteCard.kind === 'order') {
        const o = deleteCard.order;
        const { deletedDoIds } = await removeOrderFromDispatch(o.id);
        setStepRecords(prev => prev.filter(r => r.orderId !== o.id));
        setLinkedDOs(prev => prev.filter(d => d.orderId !== o.id));
        showToast('ok', `${o.soNumber || o.id} removed from the Dispatch board. It stays in Orders.${deletedDoIds.length ? ' DO deleted and stock added back.' : ''}`);
      } else {
        const e = deleteCard.entry;
        const { deletedSteps, restartStep, deletedDoIds } = await deleteDispatchEntry(e.id);
        showToast('ok', `Dispatch entry ${e.invoiceNumber || e.id} deleted.${afterEntryDeleted(deletedSteps, restartStep, deletedDoIds)}`);
        // 2026-11-18: rare (an over-dispatched order), but deleting the last
        // round can leave the rest of the order finished.
        await checkAutoDelivered(e.orderId, 'Entry deleted');
      }
      setDeleteCard(null);
      setDrawerCard(null);
    } catch (err) {
      setDeleteCard(null);
      showToast('err', `Delete failed: ${friendlyDeleteError(err)}`);
    } finally {
      setDeleting(false);
    }
  };

  // List → Delivered Delete button.
  const deleteEntryWithConfirm = async (entry: DispatchEntry) => {
    if (!canDelete) return;
    if (orderBalanceClosed(data.orders.find(o => o.id === entry.orderId))) { showToast('err', BALANCE_CLOSED_QTY_MSG); return; }
    if (!confirm(deleteConfirmText(entry))) return;
    try {
      const { deletedSteps, restartStep, deletedDoIds } = await deleteDispatchEntry(entry.id);
      afterEntryDeleted(deletedSteps, restartStep, deletedDoIds);
      await checkAutoDelivered(entry.orderId, 'Entry deleted');
    } catch (err: any) {
      alert(`Delete failed: ${err?.message || JSON.stringify(err)}`);
    }
  };

  // List → Delivered: a row click expands its Dispatch Line Items; Edit opens the entry form, whose Back / Save return
  // to List → Delivered (pill=delivered).
  const openEntryForm = (entry: DispatchEntry) => navigate(`/dispatch/new?entryId=${entry.id}&pill=delivered`);
  const openDeliveredCard = (card: BoardCard) => card.kind === 'entry' ? openEntryForm(card.entry) : openDrawer(card);
  // The Table's Actions cell (Edit / Delete side by side + doer name).
  const deliveredEntryActions = (card: BoardEntryCard) => {
    const entry = card.entry;
    const by = entry.updatedBy || entry.createdBy;
    return (
      <DispatchEntryActions
        onEdit={() => openEntryForm(entry)}
        onDelete={canDelete ? () => deleteEntryWithConfirm(entry) : undefined}
        doer={by ? doerLabel(by, data.roster) : undefined} />
    );
  };

  // Orders waiting for Dispatch: sent here (sentToDispatchAt — the "Order
  // Pending for Dispatch" button in Orders), still Order Confirmed (or legacy
  // Order Pending for Dispatch), with barrels left to dispatch. Same rule as
  // the List's order rows (buildBoard). Nothing here changes an order's status.
  const pendingOrders = useMemo(
    () => dispatchOrders.filter(o => !!o.sentToDispatchAt && (o.status === 'Order Confirmed' || o.status === 'Order Pending for Dispatch') && totalRemaining(o, data.dispatchEntries) > 0),
    [dispatchOrders, data.dispatchEntries],
  );
  const orderFulfillment = (o: Order): SubType => orderFulfillmentFor(o, customerOfDoc(o, data.customers)?.fulfilmentType);

  // Assign SO numbers to every order shown anywhere on this page that
  // doesn't have one yet — pending orders plus every order linked to a
  // dispatch entry (covers orders dispatched before SO numbers existed).
  // The ref keeps it from ever running twice at once; once a run's saves
  // land in local state, missingSoKey changes and the effect re-checks for
  // anything that appeared in the meantime.
  const soRunning = useRef(false);
  const missingSoKey = useMemo(() => {
    const ids = new Set(pendingOrders.filter(o => !o.soNumber).map(o => o.id));
    for (const e of data.dispatchEntries) {
      // Entries imported from old "Delivered" orders never get an SO number.
      if (isImportedEntry(e)) continue;
      const o = dispatchOrders.find(x => x.id === e.orderId);
      if (o && !o.soNumber) ids.add(o.id);
    }
    return [...ids].sort().join(',');
  }, [pendingOrders, data.dispatchEntries, dispatchOrders]);
  useEffect(() => {
    if (!missingSoKey || soRunning.current) return;
    soRunning.current = true;
    ensureSoNumbers(missingSoKey.split(','))
      .catch(err => console.error('ensureSoNumbers failed:', err))
      .finally(() => { soRunning.current = false; });
  }, [missingSoKey]);

  // List pills — kept in the URL (?pill=, none for All) so a refresh or
  // Back from an entry lands on the same pill.
  const switchBoardFilter = (f: BoardPill) => {
    setBoardFilter(f);
    setSearchParams(f === 'all' ? {} : { pill: f }, { replace: true });
  };
  const qs = search.trim().toLowerCase();
  const orderMatches = (o: Order | undefined, fallbackId: string) => {
    if (!qs) return true;
    if (fallbackId.toLowerCase().includes(qs)) return true;
    if (!o) return false;
    return (o.soNumber || '').toLowerCase().includes(qs) ||
      normalizeSearchText(o.cust).includes(normalizeSearchText(qs)) ||
      (o.poNo || '').toLowerCase().includes(qs) ||
      o.items.some(i => (i.desc || '').toLowerCase().includes(qs));
  };

  // ── Board view ──────────────────────────────────────────────────────────
  const boardCards = useMemo(
    () => buildBoard(dispatchOrders, data.dispatchEntries, stepRecords, orderFulfillment, now, linkedDOs),
    [dispatchOrders, data.dispatchEntries, data.customers, stepRecords, now, linkedDOs],
  );
  // Back from the drawer's VIEW (Dispatch copy of the order, NewOrder
  // ?copy=dispatch) comes to /dispatch?drawer=<orderId>: open that order's
  // drawer again once its card is on the board, then drop the param.
  const reopenDrawerId = searchParams.get('drawer');
  useEffect(() => {
    if (!reopenDrawerId) return;
    const card = boardCards.find((c): c is BoardOrderCard => c.kind === 'order' && c.order.id === reopenDrawerId);
    if (!card && !data.orders.length) return;   // data still loading — try again
    if (card) openDrawer(card);
    setSearchParams(prev => { const p = new URLSearchParams(prev); p.delete('drawer'); return p; }, { replace: true });
  }, [reopenDrawerId, boardCards]); // eslint-disable-line react-hooks/exhaustive-deps
  // List search: every invoice number (dispatch_entries.invoice_number, filled
  // at Step 08) per order id, so an order row is found by an earlier invoice.
  const boardInvoices = useMemo(() => {
    const m = new Map<string, string[]>();
    const sorted = [...data.dispatchEntries].sort((a, b) => (a.created_at || '').localeCompare(b.created_at || ''));
    for (const e of sorted) {
      if (!e.invoiceNumber) continue;
      const list = m.get(e.orderId) || [];
      list.push(e.invoiceNumber);
      m.set(e.orderId, list);
    }
    return m;
  }, [data.dispatchEntries]);
  const boardSearchMatch = (c: BoardCard) => {
    const o = c.order;
    return orderMatches(o, c.kind === 'order' ? c.order.id : c.entry.orderId)
      || (c.kind === 'entry' && (c.entry.invoiceNumber || '').toLowerCase().includes(qs))
      || (c.kind === 'order' && (boardInvoices.get(c.order.id) || []).some(inv => inv.toLowerCase().includes(qs)));
  };
  // List → Delivered (all time, separate from buildBoard, which keeps only
  // the last 7 days of Done and skips imported entries): one row per entry
  // whose email was sent OR whose order is marked Delivered (imported ones
  // included), plus one row per Delivered order that has no entry at all.
  const deliveredCards = useMemo<BoardEntryCard[]>(() => {
    const ordersById = new Map(dispatchOrders.map(o => [o.id, o]));
    const out: BoardEntryCard[] = [];
    for (const e of data.dispatchEntries) {
      const order = ordersById.get(e.orderId);
      if (!e.emailSentAt && order?.status !== 'Delivered') continue;
      const wadaDo = entryIsWadaDispatch(e, data.dispatchEntries, linkedDOs);
      out.push({
        kind: 'entry', key: `d:${e.id}`, entry: e, order, position: entryPosition(e, stepRecords, { skipStep9: wadaDo }),
        column: DONE_COLUMN, fulfillment: e.fulfillmentType, state: 'done', wadaDo,
      });
    }
    return out;
  }, [dispatchOrders, data.dispatchEntries, stepRecords, linkedDOs]);
  // Entry ids in the Delivered list (all of it, before type/search) — a Done
  // row in any other List tab whose entry is here reads "Delivered".
  const deliveredEntryIds = useMemo(() => new Set(deliveredCards.map(c => c.entry.id)), [deliveredCards]);
  // 2026-11-23: only orders that were sent to Dispatch (orderBelongsInDispatch)
  // — a Delivered order marked by hand that never went through Dispatch is
  // not listed (nor counted, nor found by the search, which all use this list).
  const deliveredOrderRows = useMemo<DeliveredOrderRow[]>(() => {
    const withEntry = new Set(data.dispatchEntries.map(e => e.orderId));
    return dispatchOrders
      .filter(o => o.status === 'Delivered' && !withEntry.has(o.id) && orderBelongsInDispatch(o, false))
      .map(o => ({ order: o, fulfillment: orderFulfillment(o) }));
  }, [dispatchOrders, data.dispatchEntries, data.customers]);

  // 2026-12-21 (TKT-2026-034): Cancelled Orders = status Order Cancelled;
  // Closed Orders = any order whose balance was closed (closed_qty) — Short
  // Closed, or still Order Confirmed while its entries finish Steps 8–11.
  // Newest first. Type + search narrow them like the other pills.
  const byNewest = (a?: string, b?: string) => (b || '').localeCompare(a || '');
  const cancelledOrders = useMemo(
    () => dispatchOrders.filter(o => o.status === ORDER_CANCELLED).sort((a, b) => byNewest(a.cancelledAt, b.cancelledAt)),
    [dispatchOrders],
  );
  const closedOrders = useMemo(
    () => dispatchOrders.filter(o => o.status !== ORDER_CANCELLED && hasClosedQty(o)).sort((a, b) => byNewest(a.closedAt, b.closedAt)),
    [dispatchOrders],
  );
  const typeAndSearch = (o: Order) => (boardType === 'both' || orderFulfillment(o) === boardType) && orderMatches(o, o.id);
  const cancelledBase = cancelledOrders.filter(typeAndSearch);
  const closedBase = closedOrders.filter(typeAndSearch);
  const isOrderTablePill = boardFilter === 'cancelled' || boardFilter === 'closed';

  // Barrels per order shown on the List. Entry rows show their order's numbers.
  const boardQty = useMemo(() => {
    const m = new Map<string, { ordered: number; dispatched: number; remaining: number }>();
    const add = (o: Order | undefined) => {
      if (!o || m.has(o.id)) return;
      const ordered = o.items.reduce((s, i) => s + (Number(i.qty) || 0), 0);
      const remaining = totalRemaining(o, data.dispatchEntries);
      m.set(o.id, { ordered, remaining, dispatched: Math.max(0, ordered - remaining) });
    };
    for (const c of [...boardCards, ...deliveredCards]) {
      add(c.kind === 'order' ? c.order : c.order ?? dispatchOrders.find(x => x.id === c.entry.orderId));
    }
    for (const r of deliveredOrderRows) add(r.order);
    return m;
  }, [boardCards, deliveredCards, deliveredOrderRows, data.dispatchEntries]);
  // Type + search narrow everything; the pills then filter what's left
  // (their counts are shown before that last step).
  // Order rows only, already partly dispatched.
  const isBoardPartial = (c: BoardCard) => {
    if (c.kind !== 'order') return false;
    const q = boardQty.get(c.order.id);
    return !!q && q.dispatched > 0 && q.remaining > 0;
  };
  const boardBase = boardCards.filter(c => (boardType === 'both' || c.fulfillment === boardType) && boardSearchMatch(c));
  const boardHoldCount = boardBase.filter(c => c.state === 'hold').length;
  const boardPartialCount = boardBase.filter(isBoardPartial).length;
  const deliveredBase = deliveredCards.filter(c => (boardType === 'both' || c.fulfillment === boardType) && boardSearchMatch(c));
  const deliveredOrdersBase = deliveredOrderRows.filter(r => (boardType === 'both' || r.fulfillment === boardType) && orderMatches(r.order, r.order.id));
  const boardDeliveredCount = deliveredBase.length + deliveredOrdersBase.length;
  const delayedRows = boardBase.filter(c => c.state === 'late');
  const holdRows = boardBase.filter(c => c.state === 'hold');
  const partialRows = boardBase.filter(isBoardPartial);
  // Union of every row list, each order/entry once; a row that is in an active
  // list and in Delivered keeps its active version. Active (boardBase) and
  // Delayed no longer have pills but still feed it.
  const allRows = unionBoardRows([boardBase, delayedRows, holdRows, partialRows, deliveredBase], deliveredOrdersBase);
  // All = what is still in process (Steps 01–11). Done rows are under Delivered.
  const inProcessRows = allRows.cards.filter(c => c.column !== DONE_COLUMN);
  const boardAllCount = inProcessRows.length;
  const boardVisible = boardFilter === 'hold' ? holdRows
    : boardFilter === 'partial' ? partialRows
    : boardFilter === 'delivered' ? deliveredBase
    : inProcessRows;
  const boardVisibleDeliveredOrders = boardFilter === 'delivered' ? deliveredOrdersBase : undefined;
  // Header count boxes — follow the selected pill (and type/search). On All
  // they still count the Done rows, so Email Sent keeps its number.
  // (Cancelled / Closed Orders: the boxes keep All's numbers.)
  const headerRows = boardFilter === 'all' || isOrderTablePill ? allRows.cards : boardVisible;
  const headerCounts = {
    inProgress: headerRows.filter(c => c.column !== DONE_COLUMN).length,
    delayed: headerRows.filter(c => c.state === 'late').length,
    onHold: headerRows.filter(c => c.state === 'hold').length,
    emailSent: headerRows.filter(c => c.column === DONE_COLUMN && c.kind === 'entry' && !!c.entry.emailSentAt).length,
  };

  return (
    // Phones (max-md): the whole page scrolls in <main>; count boxes, pills and tiles scroll sideways in their own rows.
    <div className="flex flex-col h-full animate-in fade-in duration-300 max-md:h-auto">
      <div className="pt-5 px-6 max-md:px-4">
        <div className="flex items-start justify-between gap-3 max-md:flex-col max-md:items-stretch">
          <div>
            <div className="font-mono text-[9px] font-bold tracking-[3px] uppercase text-red-mrt mb-1">Module 04</div>
            <h1 className="font-serif text-2xl text-blk tracking-tight leading-tight">
              Dispatch <em className="italic text-red-mrt">Control</em>
            </h1>
            <p className="text-xs text-g500 mt-1 font-light">Every confirmed order, stage by stage — split by how it leaves the warehouse.</p>
          </div>
          <div className="flex items-stretch gap-2 shrink-0 max-md:overflow-x-auto max-md:-mx-4 max-md:px-4 max-md:pb-1">
            {([
              ['In progress', headerCounts.inProgress, 'bg-white text-blk'],
              ['Delayed', headerCounts.delayed, 'bg-[#FFEBEE] text-[#9A0000]'],
              ['On hold', headerCounts.onHold, 'bg-white text-blk'],
              ['Email sent', headerCounts.emailSent, 'bg-[#E8F5E9] text-[#0B5C2A]'],
            ] as const).map(([label, count, cls]) => (
              <div key={label} className={`border border-g200 rounded-[6px] px-3 py-1.5 min-w-[92px] max-md:shrink-0 ${cls}`}>
                <div className="font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase opacity-80 max-md:text-[10px] max-md:whitespace-nowrap">{label}</div>
                <div className="text-[22px] font-bold leading-tight">{count}</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 lg:gap-1.5 px-6 py-2.5 mt-4 bg-white border-b border-g200 flex-wrap max-md:px-4">
        <div className="flex gap-[1px] bg-g100 border border-g200 rounded p-[2px] max-md:w-full max-md:overflow-x-auto">
          <div onClick={() => switchBoardFilter('all')} className={pillCls(boardFilter === 'all')}>All ({boardAllCount})</div>
          <div onClick={() => switchBoardFilter('hold')} className={pillCls(boardFilter === 'hold')}>On hold ({boardHoldCount})</div>
          <div onClick={() => switchBoardFilter('partial')} className={pillCls(boardFilter === 'partial')}>Partially Dispatched ({boardPartialCount})</div>
          <div onClick={() => switchBoardFilter('delivered')} className={pillCls(boardFilter === 'delivered')}>Delivered ({boardDeliveredCount})</div>
          <div onClick={() => switchBoardFilter('cancelled')} className={pillCls(boardFilter === 'cancelled')}>Cancelled Orders ({cancelledBase.length})</div>
          <div onClick={() => switchBoardFilter('closed')} className={pillCls(boardFilter === 'closed')}>Closed Orders ({closedBase.length})</div>
        </div>
        <div className="w-px h-[18px] bg-g200 shrink-0 max-md:hidden"></div>
        <div className="flex gap-[1px] bg-g100 border border-g200 rounded p-[2px] max-md:w-full max-md:overflow-x-auto">
          {/* 2026-12-21: "Both" → "All Types" (label only; key stays 'both', so ?type=both / no type still open it). */}
          <div onClick={() => setBoardType('both')} className={pillCls(boardType === 'both')}>All Types</div>
          <div onClick={() => setBoardType('delivery')} className={`flex items-center gap-1.5 ${pillCls(boardType === 'delivery')}`}>
            <span className="w-[7px] h-[7px] rounded-full bg-[#2563EB] shrink-0" /> Delivery
          </div>
          <div onClick={() => setBoardType('self_pickup')} className={`flex items-center gap-1.5 ${pillCls(boardType === 'self_pickup')}`}>
            <span className="w-[7px] h-[7px] rounded-full bg-[#7C3AED] shrink-0" /> Self Pickup
          </div>
          <div onClick={() => setBoardType('porter')} className={`flex items-center gap-1.5 ${pillCls(boardType === 'porter')}`}>
            <span className="w-[7px] h-[7px] rounded-full bg-[#DB2777] shrink-0" /> Porter
          </div>
          <div onClick={() => setBoardType('direct_transporter')} className={`flex items-center gap-1.5 ${pillCls(boardType === 'direct_transporter')}`}>
            <span className="w-[7px] h-[7px] rounded-full bg-[#0E7490] shrink-0" /> Direct Vehicle
          </div>
          <div onClick={() => setBoardType('warehouse_transfer')} className={`flex items-center gap-1.5 ${pillCls(boardType === 'warehouse_transfer')}`}>
            <span className="w-[7px] h-[7px] rounded-full bg-[#B45309] shrink-0" /> Warehouse Transfer
          </div>
        </div>
        <div className="w-px h-[18px] bg-g200 shrink-0 max-md:hidden"></div>
        {/* 2026-12-21: search takes the rest of the line (min 130px); it drops below only when less is left. */}
        <div className="flex items-center gap-1.5 bg-white border border-g200 rounded px-2 h-7 flex-1 min-w-[130px] transition-colors focus-within:border-red-mrt focus-within:ring-2 focus-within:ring-red-lt max-md:min-w-0 max-md:basis-full max-md:h-10">
          <Search size={11} className="text-g400 shrink-0" />
          <input
            type="text"
            placeholder="SO No, Order Ref, company, PO No, item, invoice…"
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="bg-transparent border-none outline-none font-sans text-xs text-blk w-full placeholder:text-g400 max-md:text-[16px]"
          />
        </div>
        {/* Legend: own line, right side, below the pills + search (desktop). */}
        <div className="ml-auto flex items-center gap-3 text-[11px] text-g600 whitespace-nowrap md:basis-full md:justify-end max-md:ml-0 max-md:flex-wrap max-md:text-[12px] max-md:gap-y-1">
          <span className="inline-flex items-center gap-1"><span className="w-[7px] h-[7px] rounded-full bg-[#107E3E]" />On time</span>
          <span className="inline-flex items-center gap-1"><span className="w-[7px] h-[7px] rounded-full bg-[#E9730C]" />Due within 1h</span>
          <span className="inline-flex items-center gap-1"><span className="w-[7px] h-[7px] rounded-full bg-[#BB0000]" />Delayed</span>
        </div>
      </div>

      {boardFilter === 'cancelled' && (
        <CancelledOrdersTable orders={cancelledBase} roster={data.roster}
          onView={o => openDetailPanel('order', o.id, { dispatchView: true })}
          onReopen={canReopen ? o => openCancelClose('reopen', o) : undefined} />
      )}
      {boardFilter === 'closed' && (
        <ClosedOrdersTable orders={closedBase} entries={data.dispatchEntries} roster={data.roster}
          onView={o => openDetailPanel('order', o.id, { dispatchView: true })}
          onReopen={canReopen ? o => openCancelClose('reopen', o) : undefined} />
      )}
      {!isOrderTablePill && <DispatchBoard key={boardFilter} cards={boardVisible} qty={boardQty} deliveredOrders={boardVisibleDeliveredOrders} deliveredEntryIds={deliveredEntryIds} now={now}
        onOpen={boardFilter === 'delivered' ? openDeliveredCard : openDrawer}
        entryActions={boardFilter === 'delivered' ? deliveredEntryActions : undefined}
        renderExpanded={boardFilter === 'delivered' ? (c => <DispatchLineItemsPanel entry={c.entry} order={c.order} />) : undefined}
        onOpenDeliveredOrder={boardFilter === 'delivered' ? (o => openDetailPanel('order', o.id, { dispatchView: true })) : undefined}
        renderActions={renderBoardActions} onDelete={canDelete ? requestDelete : undefined} />}

      {drawerOrderId && (() => {
        const o = dispatchOrders.find(x => x.id === drawerOrderId);
        if (!o) return null;
        // Unfiltered board, so the drawer still finds the order card when
        // the current filter/search hides it.
        const orderCard = boardCards.find((c): c is BoardOrderCard => c.kind === 'order' && c.order.id === o.id);
        return (
          <DispatchDrawer
            order={o}
            entries={data.dispatchEntries.filter(e => e.orderId === o.id)}
            records={stepRecords.filter(r => r.orderId === o.id)}
            linkedDOs={linkedDOs.filter(d => d.orderId === o.id)}
            fulfillment={orderCard?.fulfillment ?? orderFulfillment(o)}
            orderCard={drawerCard?.kind === 'order' ? orderCard : undefined}
            now={now}
            roster={data.roster}
            canAct={canActOnBoard}
            busy={!!busyCardKey && (busyCardKey === orderCard?.key || busyCardKey === drawerCard?.key)}
            onAction={handleStepAction}
            onNewDo={openNewDoForRest}
            onEntryAction={runEntryStepAction}
            onEntryManualStep9={markEntryStep9Manually}
            onStep9Answer={answerStep9}
            onStep9ChangeAnswer={changeStep9Answer}
            onResume={resumeHold}
            canUndo={canUndoOnBoard}
            undoBusy={undoBusy}
            onUndo={click => requestUndo(o, click)}
            site={siteLabel(customerOfDoc(o, data.customers), o.siteId || data.enquiries.find(e => e.id === o.enqRef)?.siteId)}
            openedFrom={boardCards.find(c => c.key === drawerCard?.key) ?? drawerCard!}
            canDelete={canDelete}
            onSaveStep={(rec, patch) => saveStepEdit(o, rec, patch)}
            onDelete={requestDelete}
            onClose={closeDrawer}
            // 2026-12-21: Cancel Order / Close Balance Order — ORDER rows only.
            cancelCloseAction={drawerCard?.kind === 'order' && orderCard ? orderCancelCloseAction(o, data.dispatchEntries) : null}
            canCancelClose={canCancelClose}
            onCancelClose={kind => openCancelClose(kind, o)}
            canEditCopy={canEditCopy}
            onSaveCopy={async (openedSnapshot, changes) => {
              try {
                await saveDispatchOrderCopy(o.id, openedSnapshot, changes);
                showToast('ok', `${o.soNumber || o.id}: Dispatch copy saved.`);
              } catch (err: any) {
                showToast('err', err?.message || 'Could not save — check your connection.');
                throw err;
              }
            }}
            canEditNotes={!isOrderViewOnly(user?.email)}
            onSaveNotes={async notes => {
              // Same field and helper as the order form: live order, History Log.
              try {
                await updateOrder(o.id, { managementNotes: notes || undefined }, { logNote: 'Notes from Management edited in Dispatch' });
              } catch (err: any) {
                showToast('err', `Notes not saved: ${err?.message || 'check your connection'}`);
                throw err;
              }
            }}
          />
        );
      })()}

      {ccTarget?.kind === 'cancel' && (
        <CancelOrderDialog order={ccTarget.order} busy={ccBusy} error={ccError}
          onConfirm={reason => runCancelClose(reason)} onCancel={() => !ccBusy && setCcTarget(null)} />
      )}
      {ccTarget?.kind === 'close' && (
        <CloseBalanceDialog order={ccTarget.order} entries={data.dispatchEntries} busy={ccBusy} error={ccError}
          onConfirm={reason => runCancelClose(reason)} onCancel={() => !ccBusy && setCcTarget(null)} />
      )}
      {ccTarget?.kind === 'reopen' && (
        <ReopenDialog order={ccTarget.order} busy={ccBusy} error={ccError}
          onConfirm={() => runCancelClose()} onCancel={() => !ccBusy && setCcTarget(null)} />
      )}

      {undoTarget && (() => {
        const { order, click } = undoTarget;
        const by = click.kind === 'delete' ? click.rows[0].doneBy : click.row.doneBy;
        const when = fmtIST(new Date(click.at), 'dd MMM, hh:mm a');
        // 2026-11-03: Step 6 Done with DOs → those DOs are deleted and stock restored.
        const undoDos = step6UndoDos(order, click);
        const emailed = undoDos.filter(d => d.emailSentAt);
        return (
          <ConfirmDialog
            title={`Undo the last step for ${order.soNumber || order.id}?`}
            confirmLabel={undoDos.length ? `Undo & delete DO${undoDos.length > 1 ? 's' : ''}` : 'Undo'}
            busy={undoBusy}
            onConfirm={confirmUndo}
            onCancel={() => setUndoTarget(null)}
          >
            <div className="font-semibold text-blk">{describeStepClick(click)}</div>
            <div className="text-g500">({when}{by ? ` by ${doerLabel(by, data.roster)}` : ''})</div>
            {undoDos.length ? (
              <div className="mt-2 font-semibold text-[#9A0000] bg-red-lt border border-red-mrt/30 rounded-[4px] px-2.5 py-2">
                This will DELETE {undoDos.length > 1 ? 'these DOs' : 'DO'} {undoDos.map(linkedDoSummary).join('; ')} and put the stock back in Stock Summary. {undoDos.length > 1 ? 'Their' : 'Its'} Stock Book entries will be removed. The card goes back to Step 6.
                {emailed.map(d => (
                  <div key={d.id} className="mt-1.5">
                    DO {d.doNumber || '—'} was already emailed on {fmtIST(new Date(d.emailSentAt!), 'dd MMM yyyy, hh:mm a')} — tell the warehouse/customer it's cancelled.
                  </div>
                ))}
              </div>
            ) : whatsAppStep11Entry(click) ? (
              <div className="mt-2">The documents-sent-on-WhatsApp mark is cleared too — the entry goes back to Step 11, not sent, and leaves Delivered. {revertsDelivered(order, click) ? step11UndoOrderText(order) : "The order's status is not changed."}</div>
            ) : (
              <div className="mt-2">The card moves back to where it was. Dispatch entries are not changed. {revertsDelivered(order, click) ? step11UndoOrderText(order) : "The order's status is not changed."}</div>
            )}
          </ConfirmDialog>
        );
      })()}

      {deleteCard && (
        deleteCard.kind === 'order' ? (
          <ConfirmDialog
            title={`Remove ${deleteCard.order.soNumber || deleteCard.order.id} – ${deleteCard.order.cust} from the Dispatch board?`}
            confirmLabel="Remove"
            busy={deleting}
            onConfirm={confirmDelete}
            onCancel={() => setDeleteCard(null)}
          >
            {(() => {
              const dos = linkedDOs.filter(d => d.orderId === deleteCard.order.id);
              const barrels = dos.reduce((sum, d) => sum + (d.articles || 0), 0);
              return dos.length
                ? `Its DO${dos.length > 1 ? 's' : ''} (${dos.map(d => d.doNumber || '—').join(', ')}) will be deleted and ${barrels} barrel${barrels === 1 ? '' : 's'} will be added back to stock.${dos.some(d => d.emailSentAt) ? ` ${dos.length > 1 ? 'A DO' : 'This DO'} was already emailed.` : ''} `
                : '';
            })()}
            The order stays in Orders and can be sent to Dispatch again.
          </ConfirmDialog>
        ) : (
          <ConfirmDialog
            title={`Delete dispatch entry ${deleteCard.entry.invoiceNumber || deleteCard.entry.id} for ${deleteCard.order?.cust || deleteCard.entry.orderId}?`}
            confirmLabel="Delete"
            busy={deleting}
            onConfirm={confirmDelete}
            onCancel={() => setDeleteCard(null)}
          >
            {deleteConfirmText(deleteCard.entry)}
          </ConfirmDialog>
        )
      )}

      {toast && (
        <div className={`fixed bottom-5 right-5 z-[60] max-w-[440px] max-md:left-4 max-md:right-4 max-md:bottom-4 flex items-center gap-2 px-4 py-2.5 rounded-[4px] shadow-lg text-[12.5px] font-medium text-white animate-in slide-in-from-bottom-2 ${toast.type === 'ok' ? 'bg-sW' : 'bg-red-mrt'}`}>
          {toast.type === 'ok' && <CheckCircle2 size={14} className="shrink-0" />}
          {toast.msg}
        </div>
      )}
    </div>
  );
}
