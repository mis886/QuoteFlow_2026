import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Check, CircleDashed, Pencil, Undo2, X } from 'lucide-react';
import { fmtIST, doerLabel, formatINR, resolveAdjustments, maxItemGstRate, remainingByLine, punchedAtClass, ORDER_VIEW_ONLY_MSG, loadingChargesFor, DispatchCopyChanges, DISPATCH_COPY_LOCKED_MSG } from '../lib/utils';
import type { DispatchEntry, Order, TeamMember } from '../lib/types';
import {
  BoardCard, BoardEntryCard, BoardOrderCard, DispatchStepRecord, EntryColumn, LastStepClick, LinkedDO, OrderStepHistory, StepAction, StepRecordStatus,
  AUTO_DELIVERED_FROM_STATUSES, drawerSteps, entryPosition, fmtDuration, isImportedEntry, stepDef, lastOpenRoundClick, lastEntryStepClick, describeStepClick, allowedStepStatuses,
  step6AlreadyEmailed, orderLinesWithoutDo, STEP_ACTIONS, STEP9_MANUAL_ACTION, DONE_COLUMN,
  step9AskBhiwandi, step9CanChangeAnswer,
} from '../lib/dispatchFlow';
import { SentViaTag } from './DispatchEntryCells';
import { EntryStepButtons, StepActionButtons, STEP_BUTTONS_LOCKED_TIP, TimeBar, TypeDot, step6Label } from './DispatchBoard';
import { ConfirmDialog } from './ConfirmDialog';
import { DispatchOrderEditDialog } from './DispatchOrderEditDialog';
import { LineItemsPanel } from './LineItemsPanel';
import { Badge, Button } from './ui';

// <input type="datetime-local"> works in the browser's local time.
const pad2 = (n: number) => String(n).padStart(2, '0');
const toLocalInput = (iso?: string) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
const STATUS_LABEL: Record<StepRecordStatus, string> = { done: 'Done', skipped: 'Skipped', hold: 'Hold' };

export interface StepEditPatch { status: StepRecordStatus; doneAt: string | null; remark: string | null; }

// Right-side drawer opened by clicking an SO No. on the Dispatch Board:
// order info, steps 1–11 with Planned / Actual / Delay, every dispatch entry
// of the order, a remark box and the current step's buttons. Nothing here
// changes an order's status.

const fmtDate = (d?: string) => d ? fmtIST(new Date(d), 'dd-MMM-yyyy') : '--';
const Field = ({ label, wide, children }: { label: string; wide?: boolean; children: React.ReactNode }) => (
  <div className={wide ? 'col-span-2 sm:col-span-3' : undefined}>
    <div className="font-mono text-[8.5px] font-bold uppercase tracking-[1.5px] text-g400 mb-0.5 max-md:text-[10.5px]">{label}</div>
    <div className="text-blk break-words">{children}</div>
  </div>
);

const fmtWhen = (iso?: string) => iso ? `${fmtIST(new Date(iso), 'dd MMM')}, ${fmtIST(new Date(iso), 'hh:mm a').replace(/^0/, '')}` : '—';
const ms = (iso?: string) => (iso ? new Date(iso).getTime() : NaN);

function StepIcon({ step, late }: { step: OrderStepHistory; late: boolean }) {
  if (step.state === 'done') {
    return (
      <span className={`w-[18px] h-[18px] rounded-full text-white inline-flex items-center justify-center ${late ? 'bg-[#BB0000]' : 'bg-[#107E3E]'}`}>
        <Check size={11} strokeWidth={3} />
      </span>
    );
  }
  if (step.state === 'skipped') return <CircleDashed size={18} className="text-g400" />;
  if (step.state === 'current') return <span className={`w-[18px] h-[18px] rounded-full border-[2.5px] ${step.onHold ? 'border-g500' : 'border-red-mrt'} bg-white inline-block`} />;
  if (step.state === 'not_recorded') return <span className="w-[18px] h-[18px] rounded-full bg-g200 inline-block" />;
  return <span className="w-[18px] h-[18px] rounded-full border-2 border-g300 bg-white inline-block" />;
}

function StepRow({ step, now, roster, onEdit, doLines, rowAction, secondaryAction }: {
  step: OrderStepHistory; now: number; roster: TeamMember[]; onEdit?: () => void;
  doLines?: { text: string; pending: boolean }[];   // Step 6: the round's linked DOs
  rowAction?: { label: string; busy: boolean; onClick: () => void };   // Step 6: "Mark Step 6 done (DO already emailed)"
  secondaryAction?: { label: string; busy: boolean; onClick: () => void };   // Step 6: "+ New DO (another warehouse)" (2026-11-03)
}) {
  const def = stepDef(step.stepNo);
  const planned = ms(step.plannedAt);
  const actual = ms(step.doneAt);
  const lateBy = step.state === 'done' ? actual - planned : step.state === 'current' && !step.onHold ? now - planned : NaN;
  const isLate = !Number.isNaN(lateBy) && lateBy > 0;

  let delay: React.ReactNode = <span className="text-g400">—</span>;
  if (step.state === 'done' && !Number.isNaN(lateBy)) {
    delay = isLate ? <span className="text-[#9A0000] font-semibold">+{fmtDuration(lateBy)}</span> : <span className="text-[#0B5C2A] font-semibold">On time</span>;
  } else if (step.state === 'current') {
    delay = step.onHold ? <span className="text-g600 font-semibold">On hold</span>
      : isLate ? <span className="text-[#9A0000] font-semibold">Late {fmtDuration(lateBy)}</span>
      : <span className="text-[#0B5C2A]">In progress</span>;
  }

  const stateLabel = step.state === 'skipped' ? 'Skipped'
    : step.state === 'not_recorded' ? 'Not recorded'
    : step.state === 'upcoming' ? 'Upcoming'
    : step.state === 'current' ? (step.onHold ? 'On hold' : 'Current')
    : null;

  return (
    <div className={`grid grid-cols-[22px_1fr] gap-2.5 py-2.5 border-b border-g100 last:border-b-0 ${step.state === 'current' ? 'bg-red-lt -mx-4 px-4' : ''}`}>
      <div className="pt-[2px]"><StepIcon step={step} late={isLate} /></div>
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="font-mono text-[9px] font-bold tracking-[1.5px] text-red-mrt max-md:text-[10.5px] max-md:shrink-0">STEP {String(step.stepNo).padStart(2, '0')}</span>
          <span className={`text-[12.5px] font-semibold truncate max-md:text-[13.5px] ${step.state === 'skipped' || step.state === 'upcoming' || step.state === 'not_recorded' ? 'text-g500' : 'text-blk'}`}>{def.title}</span>
          {stateLabel && <span className={`ml-auto text-[10px] font-semibold shrink-0 max-md:text-[12px] ${step.state === 'current' ? 'text-red-mrt' : 'text-g400'}`}>{stateLabel}</span>}
          {/* ✎ — only on steps backed by a saved row (done / skipped / hold);
              never on auto-skips or steps nobody has clicked yet. */}
          {onEdit && step.record && (
            <button type="button" onClick={onEdit} title="Edit this step"
              className={`${stateLabel ? '' : 'ml-auto'} shrink-0 p-0.5 text-g400 hover:text-red-mrt transition-colors max-md:w-10 max-md:h-10 max-md:-my-2 max-md:-mr-2 max-md:flex max-md:items-center max-md:justify-center`}>
              <Pencil size={12} />
            </button>
          )}
        </div>
        {(step.state === 'done' || step.state === 'current') && (
          <div className="grid grid-cols-3 gap-2 mt-1 text-[11px] max-md:text-[12px]">
            <div><div className="font-mono text-[8.5px] uppercase tracking-[1px] text-g400 max-md:text-[10px]">Planned</div><div className="text-g700">{fmtWhen(step.plannedAt)}</div></div>
            <div><div className="font-mono text-[8.5px] uppercase tracking-[1px] text-g400 max-md:text-[10px]">Actual</div><div className="text-g700">{fmtWhen(step.doneAt)}</div></div>
            <div><div className="font-mono text-[8.5px] uppercase tracking-[1px] text-g400 max-md:text-[10px]">Delay</div><div>{delay}</div></div>
          </div>
        )}
        {step.doneBy && step.state === 'done' && (
          <div className="text-[10.5px] text-g500 mt-0.5 max-md:text-[12px]">by {doerLabel(step.doneBy, roster)}</div>
        )}
        {step.remark && (
          <div className={`text-[11px] mt-0.5 max-md:text-[12.5px] ${step.remark === 'Invoice no. missing' ? 'text-[#9A0000] font-semibold' : 'text-g600'}`}>{step.remark}</div>
        )}
        {doLines?.map(l => (
          <div key={l.text} className={`text-[11px] mt-0.5 max-md:text-[12.5px] ${l.pending ? 'text-amber-700 font-semibold' : 'text-g600'}`}>{l.text}</div>
        ))}
        {rowAction && (
          <button type="button" onClick={rowAction.onClick} disabled={rowAction.busy}
            className="mt-1.5 text-[11.5px] font-semibold rounded-[4px] px-2.5 py-[5px] bg-blk text-white hover:bg-dark transition-colors disabled:opacity-50 disabled:cursor-wait max-md:w-full max-md:py-[12px] max-md:text-[13.5px]">
            {rowAction.label}
          </button>
        )}
        {secondaryAction && (
          <button type="button" onClick={secondaryAction.onClick} disabled={secondaryAction.busy}
            className="mt-1.5 block text-left text-[11.5px] font-semibold rounded-[4px] px-2.5 py-[5px] border border-g300 bg-white text-blk hover:bg-g100 transition-colors disabled:opacity-50 disabled:cursor-wait max-md:w-full max-md:py-[12px] max-md:text-[13.5px]">
            {secondaryAction.label}
          </button>
        )}
      </div>
    </div>
  );
}

// A dispatch entry's link: one label for Steps 8, 10 and 11 (2026-10-26 — the
// entry page is where the invoice no., LR and documents are attached and the
// email is sent); Step 9 opens the same page, where Email to Client sends the
// Bhiwandi email; Done entries open for viewing their documents.
// Since 2026-10-23 the step completes on that page once its proof is saved
// (invoice no. + file / Bhiwandi email / LR / email sent); the "Invoice done"
// / "Bhiwandi informed" / "LR received" / "Documents sent" button next to it
// is the fallback.
const entryActionLabel = (col: EntryColumn) =>
  col === DONE_COLUMN ? 'View Documents →' : col === 9 ? 'Open Entry →' : 'Attach Documents & Send →';
const entryPagePath = (entryId: string) => `/dispatch/new?entryId=${entryId}`;

export function DispatchDrawer({
  order, site, entries, records, linkedDOs = [], fulfillment, orderCard, now, roster, canAct, busy, onAction, onNewDo, onEntryAction, onEntryManualStep9, onStep9Answer, onStep9ChangeAnswer, onResume,
  canUndo, undoBusy, onUndo, openedFrom, canDelete, onSaveStep, onDelete, onClose, canEditNotes, onSaveNotes,
  cancelCloseAction = null, canCancelClose = false, onCancelClose, canEditCopy = false, onSaveCopy,
}: {
  order: Order;
  site?: string;                       // the customer's unit / site label, if any
  entries: DispatchEntry[];            // this order's entries
  records: DispatchStepRecord[];       // this order's step records
  linkedDOs?: LinkedDO[];              // this order's DOs (stock_movements.order_id)
  fulfillment: BoardOrderCard['fulfillment'];
  // Opened from an order row, while the order is still on the board. Never
  // given for an entry row, so nothing here can act on the order's open round.
  orderCard?: BoardOrderCard;
  now: number;
  roster: TeamMember[];
  canAct: boolean;
  busy: boolean;
  onAction: (card: BoardOrderCard, action: StepAction, remark?: string) => Promise<void> | void;
  // 2026-11-03: Step 6 "+ New DO (another warehouse)" — a new DO for these order lines.
  onNewDo?: (card: BoardOrderCard, seqs: number[], remark?: string) => void;
  // Steps 8–11 of the entry the drawer was opened from.
  onEntryAction: (card: BoardEntryCard, action: StepAction, remark?: string) => Promise<void> | void;
  // "Mark Step 9 done (Bhiwandi already informed)" — Step 9 without the email.
  onEntryManualStep9: (card: BoardEntryCard) => Promise<void> | void;
  // 2026-12-15: Step 9 "Send invoice to Bhiwandi for this dispatch?" ✓ Yes /
  // ✗ No (+ reason). Resolves true when saved.
  onStep9Answer: (card: BoardEntryCard, answer: 'yes' | 'no', reason?: string) => Promise<boolean>;
  onStep9ChangeAnswer: (card: BoardEntryCard) => Promise<void> | void;
  onResume: (card: BoardOrderCard, remark?: string) => Promise<void> | void;
  canUndo: boolean;                    // same logins as the step buttons
  undoBusy: boolean;
  // The click to take back: the last click of the order's open round, or —
  // opened from an entry row — that entry's last Step 8–11 click.
  onUndo: (click: LastStepClick) => void;
  // The card that was clicked — Edit / Delete act on it (the order for an
  // order card, that one dispatch entry for an entry card).
  openedFrom: BoardCard;
  canDelete: boolean;                  // canDeleteRecords (admins) only
  onSaveStep: (record: DispatchStepRecord, patch: StepEditPatch) => Promise<void>;
  onDelete: (card: BoardCard) => void;
  onClose: () => void;
  // 2026-11-30: "Notes from Management" — the live order's managementNotes (the
  // same field as the order form). Edited here by every login that may edit
  // orders; read-only for the view-only ones (isOrderViewOnly).
  canEditNotes: boolean;
  onSaveNotes: (notes: string) => Promise<void>;
  // 2026-12-21 (TKT-2026-034): which button this ORDER row gets — 'cancel'
  // (no dispatch entry) / 'close' (partly dispatched) / null. Never for an
  // entry row (the page passes null). canCancelClose = accounts@ / mis@ / shishir@.
  cancelCloseAction?: 'cancel' | 'close' | null;
  canCancelClose?: boolean;
  onCancelClose?: (kind: 'cancel' | 'close') => void;
  // ORDER rows: "Edit" Dispatch's copy (mis@ / shishir@ / mum@). onSaveCopy throws
  // with the refusal; the popup then stays open.
  canEditCopy?: boolean;
  onSaveCopy?: (openedSnapshot: Partial<Order>, changes: DispatchCopyChanges) => Promise<void>;
}) {
  const navigate = useNavigate();
  const [remark, setRemark] = useState('');

  // Notes from Management: saved on blur, only when changed. While the box is
  // focused, a newer value from elsewhere (Orders module) doesn't overwrite
  // what is being typed; otherwise the box follows the order.
  const [notes, setNotes] = useState(order.managementNotes || '');
  const [notesState, setNotesState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const notesFocused = useRef(false);
  useEffect(() => {
    if (!notesFocused.current) setNotes(order.managementNotes || '');
  }, [order.id, order.managementNotes]);
  useEffect(() => { setNotesState('idle'); }, [order.id]);
  const saveNotes = async () => {
    notesFocused.current = false;
    if (!canEditNotes) return;
    const next = notes.trim();
    if (next === (order.managementNotes || '').trim()) return;
    setNotesState('saving');
    try {
      await onSaveNotes(next);
      setNotesState('saved');
    } catch {
      setNotes(order.managementNotes || '');
      setNotesState('error');
    }
  };

  // ✎ step editor (all users): Actual (done_at), Status, Remark of one row.
  const [editing, setEditing] = useState<{ step: OrderStepHistory; record: DispatchStepRecord } | null>(null);
  const [editStatus, setEditStatus] = useState<StepRecordStatus>('done');
  const [editDoneAt, setEditDoneAt] = useState('');
  const [editRemark, setEditRemark] = useState('');
  const [editError, setEditError] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  const openStepEditor = (step: OrderStepHistory) => {
    if (!step.record) return;
    setEditing({ step, record: step.record });
    setEditStatus(step.record.status);
    setEditDoneAt(toLocalInput(step.record.doneAt));
    setEditRemark(step.record.remark || '');
    setEditError('');
  };
  const saveStepEdit = async () => {
    if (!editing) return;
    // A hold's done_at is "resumed at" — empty means still on hold. Done /
    // skipped always need a time.
    if (editStatus !== 'hold' && !editDoneAt) { setEditError('Enter the actual date & time.'); return; }
    const doneAtIso = editDoneAt ? new Date(editDoneAt).toISOString() : null;
    setEditSaving(true);
    try {
      await onSaveStep(editing.record, { status: editStatus, doneAt: doneAtIso, remark: editRemark.trim() || null });
      setEditing(null);
    } catch (err: any) {
      setEditError(err?.message || 'Could not save — check your connection.');
    } finally {
      setEditSaving(false);
    }
  };

  // EDIT (all users): the order card opens the order form (2026-11-19: editable
  // for everyone except the view-only logins; Dispatch keeps its own copy), an
  // entry card opens that dispatch entry — both come back to the board afterwards.
  const openEdit = () => {
    if (openedFrom.kind === 'entry') navigate(`/dispatch/new?entryId=${encodeURIComponent(openedFrom.entry.id)}`);
    // 2026-12-12: the order form shows DISPATCH'S copy of the order
    // (dispatch_snapshot, &copy=dispatch) — never the live order from Orders.
    else navigate(`/orders/new?orderId=${encodeURIComponent(order.id)}&from=board&copy=dispatch`);
  };

  // Edit popup for Dispatch's copy: the copy it opened with, kept until closed.
  const [copyEdit, setCopyEdit] = useState<Partial<Order> | null>(null);
  useEffect(() => { setCopyEdit(null); }, [order.id]);
  const snapshot = order.dispatchSnapshot;
  const copyLockedTip = linkedDOs.length > 0 || entries.length > 0 ? DISPATCH_COPY_LOCKED_MSG
    : !order.sentToDispatchAt || !AUTO_DELIVERED_FROM_STATUSES.includes(order.status) ? 'Locked: this order is no longer open in Dispatch'
    : !snapshot?.items?.length ? 'No saved Dispatch copy of this order to edit'
    : null;

  useEffect(() => {
    // While a popup (✎ step editor / Edit copy) is open, Escape closes only that popup.
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !editing && !copyEdit) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, editing, copyEdit]);
  useEffect(() => { setRemark(''); }, [order.id]);

  const openedEntryId = openedFrom.kind === 'entry' ? openedFrom.entry.id : undefined;
  const steps = drawerSteps(order, entries, records, fulfillment, orderCard?.position, openedEntryId, linkedDOs);
  const lastClick = openedFrom.kind === 'entry' ? lastEntryStepClick(records, openedFrom.entry.id) : lastOpenRoundClick(records, entries);
  const realEntries = entries.filter(e => !isImportedEntry(e))
    .sort((a, b) => (ms(a.created_at) || 0) - (ms(b.created_at) || 0));
  // Dispatch entries section: only the entry row the drawer was opened from.
  const shownEntries = realEntries.filter(e => e.id === openedEntryId);
  // Order value + line items, calculated the same way as the Pending table.
  const subTotal = order.items.reduce((s, i) => s + i.total, 0);
  const itemGst = order.items.reduce((s, i) => s + (i.total * i.gst / 100), 0);
  const grandTotal = resolveAdjustments(order.adjustments, subTotal, itemGst, maxItemGstRate(order.items)).grand;
  // Partial dispatch: show a "Remaining" column once any line has gone out.
  const remaining = remainingByLine(order, entries);
  const partlyDispatched = order.items.some(i => (remaining.get(i.seq) ?? 0) < (Number(i.qty) || 0));
  const punched = order.created_at ? punchedAtClass(order.created_at) : null;
  // 2026-10-06: the remark box + step buttons show for every login while the
  // order is on steps 1–7; canAct only decides whether they are enabled.
  const hasStepActions = !!orderCard && orderCard.column <= 7;
  // Opened from an entry row that is still waiting on step 8–11 (not Done).
  const entryWaiting = openedFrom.kind === 'entry' && openedFrom.column !== DONE_COLUMN;
  // 2026-10-16: Step 6 row — the DOs of the round the drawer's steps 5–7
  // come from (the opened entry's round, else the open round, else the last
  // closed one): saved / emailed.
  const focusRound = openedEntryId ? realEntries.findIndex(e => e.id === openedEntryId) + 1
    : orderCard ? orderCard.position.round : realEntries.length;
  // 2026-11-03: linkedDOs are whole DOs (grouped by DO number) — one line per DO.
  const doLabel = (d: LinkedDO) => `DO ${d.doNumber || '—'}${d.lines.length > 1 ? ` (${d.lines.length} products)` : ''}`;
  const step6DoLines = linkedDOs.filter(d => d.round === focusRound).map(d => d.emailSentAt
    ? { text: `${doLabel(d)} emailed ${fmtWhen(d.emailSentAt)}`, pending: false }
    : { text: `${doLabel(d)} saved, email pending`, pending: true });
  // Every DO already emailed but no Step 6 row — the Step 6 row gets "Mark
  // Step 6 done (DO already emailed)" (board logins only; no email is sent).
  const markStep6Action = orderCard && canAct && step6AlreadyEmailed(orderCard)
    ? (STEP_ACTIONS[6] || []).find(a => a.primary) : undefined;
  // 2026-11-03: at Step 6 with a DO saved, order lines (barrels left) that
  // are on no DO of this round yet → "+ New DO (another warehouse)".
  const newDoLines = orderCard && canAct && onNewDo && orderCard.position.step === 6 && !orderCard.position.hold && orderCard.doPending
    ? orderLinesWithoutDo(order, entries, orderCard.doPending.dos) : [];
  const newDoAction = orderCard && newDoLines.length > 0 ? {
    label: `+ New DO (another warehouse) — ${newDoLines.map(l => `${l.desc || 'Item'} ${l.left}`).join(', ')}`,
    busy,
    onClick: () => { onNewDo!(orderCard, newDoLines.map(l => l.seq), remark); setRemark(''); },
  } : undefined;

  const act = async (card: BoardOrderCard, action: StepAction) => { if (!canAct) return; await onAction(card, action, remark); setRemark(''); };
  const actEntry = async (card: BoardEntryCard, action: StepAction) => { if (!canAct) return; await onEntryAction(card, action, remark); setRemark(''); };
  const resume = async (card: BoardOrderCard) => { if (!canAct) return; await onResume(card, remark); setRemark(''); };

  // 2026-12-15: Step 9 question — shown instead of Step 9's buttons until
  // answered (never for a Wada DO round or once the Bhiwandi email was sent).
  const entryFlow = { skipStep9: openedFrom.kind === 'entry' && !!openedFrom.wadaDo };
  const askStep9 = openedFrom.kind === 'entry' && step9AskBhiwandi(openedFrom.entry, records, entryFlow);
  const changeStep9 = openedFrom.kind === 'entry' && step9CanChangeAnswer(openedFrom.entry, records, entryFlow);
  // ✗ No is one click (no reason box): the Remark box's text, if any, goes
  // with it ("Not needed – <remark>"). A lock + `answering` keep both buttons
  // disabled from the first click until the save finishes (no double save).
  const answerLock = useRef(false);
  const [answering, setAnswering] = useState(false);
  const answerStep9 = async (answer: 'yes' | 'no') => {
    if (!canAct || openedFrom.kind !== 'entry' || answerLock.current || busy) return;
    answerLock.current = true;
    setAnswering(true);
    const entryId = openedFrom.entry.id;
    try {
      if (await onStep9Answer(openedFrom, answer, answer === 'no' ? remark : undefined)) {
        if (answer === 'no') setRemark('');
        // ✓ Yes → straight to the entry page (same page as "Open Entry →"); the
        // user clicks "Email to Bhiwandi Warehouse" there — no popup opens by itself.
        if (answer === 'yes') navigate(`/dispatch/new?entryId=${encodeURIComponent(entryId)}&from=board`);
      }
    } finally {
      answerLock.current = false;
      setAnswering(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-black/20" onClick={onClose} />
      {/* Phones: full screen (no side border), 44px close button. */}
      <div className="relative w-full max-w-[460px] lg:max-w-[640px] h-full bg-white border-l border-g200 shadow-[-8px_0_24px_rgba(0,0,0,0.08)] flex flex-col animate-in slide-in-from-right duration-200 max-md:max-w-none max-md:border-l-0">
        {/* Header */}
        <div className="px-4 pt-4 pb-3 border-b border-g200">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-mono text-[13px] font-bold text-red-mrt">{order.soNumber || '—'}</span>
                <span className="font-mono text-[10.5px] text-g500 max-md:text-[12px]">{order.id}</span>
              </div>
              <div className="font-serif text-[19px] text-blk leading-tight mt-0.5 truncate max-md:whitespace-normal max-md:break-words">{order.cust}</div>
            </div>
            <button type="button" onClick={onClose} title="Close" aria-label="Close" className="p-1 text-g400 hover:text-blk shrink-0 max-md:w-11 max-md:h-11 max-md:-mt-2 max-md:-mr-2 max-md:flex max-md:items-center max-md:justify-center max-md:text-g700"><X size={18} className="max-md:w-5 max-md:h-5" /></button>
          </div>
          {orderCard && <div className="mt-2.5"><TimeBar card={orderCard} now={now} /></div>}
        </div>

        <div className="thick-scroll flex-1 overflow-y-auto">
          {/* Order info */}
          <div className="px-4 py-3 grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-2.5 text-[12px] max-md:text-[13px]">
            <Field label="SO No."><span className="font-mono text-[11px] font-bold text-sW">{order.soNumber || '—'}</span></Field>
            <Field label="Order Ref"><span className="font-mono text-[11px] font-bold text-sQ">{order.id}</span></Field>
            <Field label="Status"><Badge status={order.status} /></Field>
            <Field label="Customer - Unit" wide>
              <span className="font-semibold">{order.cust}</span>{site ? <span className="text-g500"> — {site}</span> : null}
            </Field>
            <Field label="PO Number"><span className="font-mono text-[11px] font-bold text-g700">{order.poNo || '—'}</span></Field>
            <Field label="PO Date">{fmtDate(order.poDate)}</Field>
            <Field label="Schedule Date">{fmtDate(order.scheduleDate)}</Field>
            <Field label="Order Value"><span className="font-mono font-bold">{formatINR(Math.round(grandTotal))}</span></Field>
            <Field label="Payment terms">{order.pay || '—'}</Field>
            <Field label="Incoterms">{order.inco || '—'}</Field>
            <Field label="Fulfillment"><TypeDot type={fulfillment} /></Field>
            <Field label="Loading Charges">{loadingChargesFor(fulfillment) || '—'}</Field>
            <Field label="Punched At">
              {punched ? <span className={punched.text} title={punched.title}>{fmtDate(order.created_at)}</span> : <span className="text-g600">--</span>}
            </Field>
            <Field label="Sent to dispatch">{fmtWhen(order.sentToDispatchAt)}</Field>
            <Field label="Shipping Address" wide>{order.shipToAddress?.trim() || '—'}</Field>
            {/* Full row below Sent to dispatch, so the grid isn't squashed. */}
            <Field label="Notes from Management" wide>
              <textarea value={notes} rows={3}
                onChange={e => { setNotes(e.target.value); if (notesState !== 'saving') setNotesState('idle'); }}
                onFocus={() => { notesFocused.current = true; }}
                onBlur={saveNotes}
                readOnly={!canEditNotes}
                title={canEditNotes ? 'Saved when you click outside the box' : ORDER_VIEW_ONLY_MSG}
                placeholder={canEditNotes ? 'Any notes from management about this order...' : '—'}
                className={`w-full font-sans text-[12.5px] text-blk border border-g300 rounded-[4px] p-[7px_9px] outline-none resize-none max-md:text-[16px] ${canEditNotes ? 'bg-white focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt' : 'bg-g50 text-g700 cursor-default'}`} />
              {notesState !== 'idle' && (
                <div className={`text-[10.5px] mt-0.5 ${notesState === 'error' ? 'text-red-mrt font-semibold' : 'text-g500'}`}>
                  {notesState === 'saving' ? 'Saving…' : notesState === 'saved' ? 'Saved' : 'Could not save — note not changed.'}
                </div>
              )}
            </Field>
          </div>
          {/* Line items — same table as the Pending tab's expanded row; scrolls
              sideways inside the drawer. */}
          <div className="border-b border-g200">
            <LineItemsPanel
              title={`Order Line Items -- ${order.soNumber ? `${order.soNumber} / ` : ''}${order.id}`}
              items={order.items}
              grand={grandTotal}
              remaining={partlyDispatched ? remaining : undefined}
              scroll
            />
          </div>

          {/* Steps 1–11 */}
          <div className="px-4 py-3 border-b border-g200">
            <div className="flex items-center justify-between gap-2 mb-1 max-md:flex-wrap max-md:mb-2">
              <div className="font-mono text-[8.5px] font-bold uppercase tracking-[2px] text-red-mrt max-md:text-[10.5px]">Steps</div>
              <div className="flex items-center gap-1.5 flex-nowrap max-md:gap-2 max-md:[&>button]:h-10 max-md:[&>button]:px-3 max-md:[&>button]:text-[13px]">
                {canUndo && (lastClick || openedFrom.kind === 'order') && (
                  <button type="button" onClick={() => lastClick && onUndo(lastClick)} disabled={undoBusy || !lastClick}
                    title={lastClick ? `Takes back: ${describeStepClick(lastClick)}` : 'Nothing to undo in this dispatch'}
                    className={`inline-flex items-center gap-1 text-[11px] font-semibold text-red-mrt border border-red-mrt/40 rounded-[4px] px-2 py-[3px] hover:bg-red-lt transition-colors disabled:opacity-50 ${lastClick ? 'disabled:cursor-wait' : 'disabled:cursor-not-allowed'}`}>
                    <Undo2 size={11} /> Undo last step
                  </button>
                )}
                <Button size="sm" variant="secondary" className="h-[24px]" onClick={openEdit}
                  title={openedFrom.kind === 'entry' ? 'Edit this dispatch entry' : 'Open Dispatch\'s copy of this order (saved when it was sent to Dispatch)'}>
                  {openedFrom.kind === 'entry' ? 'Edit' : 'View'}
                </Button>
                {openedFrom.kind === 'order' && canEditCopy && onSaveCopy && (
                  // The title sits on a span: a disabled button shows no tooltip.
                  <span className="inline-flex" title={copyLockedTip || "Correct Dispatch's copy of this order"}>
                    <Button size="sm" variant="secondary" className="h-[24px] max-md:h-10 max-md:px-3 max-md:text-[13px]"
                      disabled={!!copyLockedTip} onClick={() => snapshot && setCopyEdit(snapshot)}>
                      Edit
                    </Button>
                  </span>
                )}
                {/* 2026-12-21: Cancel Order (no entry yet) / Close Balance Order
                    (partly dispatched) — order rows only, never both. */}
                {openedFrom.kind === 'order' && cancelCloseAction && canCancelClose && onCancelClose && (
                  <Button size="sm" variant="secondary" className="h-[24px] text-[#9A0000] border-red-mrt/40 hover:bg-red-lt"
                    onClick={() => onCancelClose(cancelCloseAction)}
                    title={cancelCloseAction === 'cancel' ? 'Cancel the whole order (it has no dispatch entry)' : 'Close the pending qty — dispatched entries carry on'}>
                    {cancelCloseAction === 'cancel' ? 'Cancel Order' : 'Close Balance Order'}
                  </Button>
                )}
                {canDelete && (
                  <Button size="sm" variant="ghost" className="h-[24px] text-red-500 hover:text-red-700 hover:bg-red-50" onClick={() => onDelete(openedFrom)}
                    title={openedFrom.kind === 'entry' ? 'Delete this dispatch entry' : 'Remove this order from the Dispatch board'}>
                    Delete
                  </Button>
                )}
              </div>
            </div>
            {steps.map(s => (
              <StepRow key={s.stepNo} step={s} now={now} roster={roster} onEdit={() => openStepEditor(s)}
                doLines={s.stepNo === 6 ? step6DoLines : undefined}
                rowAction={s.stepNo === 6 && markStep6Action ? { label: step6Label(orderCard!), busy, onClick: () => act(orderCard!, markStep6Action) } : undefined}
                secondaryAction={s.stepNo === 6 ? newDoAction : undefined} />
            ))}
          </div>

          {/* Dispatch entries — entry rows only. An order row is what is left to
              dispatch: it gets its own entry at Step 8, nothing from earlier ones. */}
          {openedFrom.kind === 'entry' && (
            <div className="px-4 py-3">
              <div className="font-mono text-[8.5px] font-bold uppercase tracking-[2px] text-red-mrt mb-2 max-md:text-[10.5px]">Dispatch entries</div>
              {shownEntries.length === 0 ? (
                <div className="text-[12px] text-g400">No dispatch entry yet.</div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {shownEntries.map(e => {
                    const pos = entryPosition(e, records, { skipStep9: openedFrom.kind === 'entry' && !!openedFrom.wadaDo });
                    const where = pos.column === DONE_COLUMN ? 'Done' : `Step ${pos.column} · ${stepDef(pos.column).title}`;
                    return (
                      <div key={e.id} className="flex items-center gap-2 border border-g200 rounded-[4px] px-2.5 py-2 max-md:flex-wrap">
                        <span className="font-mono text-[10px] font-bold bg-[#F3EEFF] text-[#5B21B6] rounded-[3px] px-1.5 py-[1px] shrink-0 max-md:text-[11.5px]">INV {e.invoiceNumber || '—'}</span>
                        <div className="min-w-0 flex-1">
                          <div className="text-[11.5px] text-blk truncate max-md:text-[13px]">{where}</div>
                          <div className="text-[10.5px] text-g500 max-md:text-[12px]">
                            {e.emailSentAt
                              ? <>{e.docsSentVia === 'whatsapp' ? 'Sent' : 'Email sent'} {fmtWhen(e.emailSentAt)} <SentViaTag via={e.docsSentVia} /></>
                              : `Dispatched ${fmtWhen(e.created_at)}`}
                            {pos.invoiceMissing && <span className="text-[#9A0000] font-semibold"> · Invoice no. missing</span>}
                          </div>
                        </div>
                        <button type="button" onClick={() => navigate(entryPagePath(e.id))}
                          className="text-[11px] font-semibold text-red-mrt hover:underline shrink-0 max-md:basis-full max-md:h-10 max-md:text-[13px] max-md:text-left">{entryActionLabel(pos.column)}</button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Remark + current step's buttons */}
        {((orderCard && (hasStepActions || orderCard.column === 8)) || entryWaiting) && (
          // Phones: 16px remark text (no iOS zoom) and 46px full-width buttons.
          <div className="border-t border-g200 px-4 py-3 flex flex-col gap-2 bg-cream max-md:[&_textarea]:text-[16px] max-md:[&>button]:py-[13px] max-md:[&>button]:text-[14px]">
            {/* Entry waiting on Step 8–11: remark + the step's button,
                with the entry-page link next to it. */}
            {entryWaiting && openedFrom.kind === 'entry' && askStep9 && (
              <>
                {/* The normal Remark box — its text goes with ✗ No ("Not needed – <remark>"). */}
                <textarea value={remark} onChange={e => setRemark(e.target.value)} rows={2}
                  disabled={!canAct || answering} title={canAct ? undefined : STEP_BUTTONS_LOCKED_TIP}
                  placeholder="Remark (saved with ✗ No)"
                  className="w-full font-sans text-[12.5px] text-blk bg-white border border-g300 rounded-[4px] p-[7px_9px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt resize-none disabled:opacity-50 disabled:cursor-not-allowed" />
                <div className="bg-white border border-g300 rounded-[4px] p-3 flex flex-col gap-2" title={canAct ? undefined : STEP_BUTTONS_LOCKED_TIP}>
                  <div className="text-[12.5px] font-semibold text-blk max-md:text-[14px]">Send invoice to Bhiwandi for this dispatch?</div>
                  <div className="flex gap-2 max-md:flex-col">
                    <button type="button" disabled={busy || answering || !canAct} onClick={() => answerStep9('yes')}
                      className="flex-1 text-[12px] font-semibold rounded-[4px] px-3 py-[7px] bg-[#107E3E] hover:bg-[#0B5C2A] text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed max-md:py-[13px] max-md:text-[14px]">
                      ✓ Yes
                    </button>
                    <button type="button" disabled={busy || answering || !canAct} onClick={() => answerStep9('no')}
                      title="Step 9 is saved as Skipped (Not needed) and the entry moves to the next step"
                      className="flex-1 text-[12px] font-semibold rounded-[4px] px-3 py-[7px] bg-white text-red-mrt border border-red-mrt/50 hover:bg-red-lt transition-colors disabled:opacity-50 disabled:cursor-not-allowed max-md:py-[13px] max-md:text-[14px]">
                      {answering ? 'Saving…' : '✗ No'}
                    </button>
                  </div>
                  <div className="text-[10.5px] text-g500 max-md:text-[12px]">✓ Yes opens the entry to email Bhiwandi. ✗ No skips Step 9 (Not needed) — the entry moves to the next step and Email to Client sends the normal client email.</div>
                  {!canAct && <div className="text-[10.5px] text-g500">{STEP_BUTTONS_LOCKED_TIP}.</div>}
                </div>
              </>
            )}
            {entryWaiting && openedFrom.kind === 'entry' && !askStep9 && (
              <>
                <textarea value={remark} onChange={e => setRemark(e.target.value)} rows={2}
                  disabled={!canAct} title={canAct ? undefined : STEP_BUTTONS_LOCKED_TIP}
                  placeholder="Remark (saved with the next button you press)"
                  className="w-full font-sans text-[12.5px] text-blk bg-white border border-g300 rounded-[4px] p-[7px_9px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt resize-none disabled:opacity-50 disabled:cursor-not-allowed" />
                <EntryStepButtons card={openedFrom} busy={busy} canAct={canAct} onAction={actEntry}
                  link={
                    <button type="button" onClick={() => navigate(entryPagePath(openedFrom.entry.id))}
                      className="shrink-0 bg-red-mrt hover:bg-red-h text-white text-[11.5px] font-semibold rounded-[4px] px-2.5 py-[7px] transition-colors whitespace-nowrap">
                      {entryActionLabel(openedFrom.column)}
                    </button>
                  } />
                {/* 2026-10-30: Bhiwandi was told some other way — Step 9 without
                    the email (board logins only, same as Undo). Saved with the
                    remark "marked manually"; the typed remark is not used. */}
                {openedFrom.column === 9 && canAct && !openedFrom.entry.bhiwandiEmailSentAt && (
                  <button type="button" disabled={busy} onClick={() => onEntryManualStep9(openedFrom)}
                    className="w-full text-[11.5px] font-semibold rounded-[4px] px-2.5 py-[6px] bg-white text-blk border border-g300 hover:bg-g100 transition-colors disabled:opacity-50 disabled:cursor-wait">
                    {STEP9_MANUAL_ACTION.label}
                  </button>
                )}
                {/* 2026-12-15: answered Yes, Step 9 still open → ask again. */}
                {changeStep9 && (
                  <div className="flex items-center justify-between gap-2 text-[10.5px] text-g500 max-md:text-[12px] max-md:flex-wrap">
                    <span>Send invoice to Bhiwandi: <b className="text-[#0B5C2A]">Yes</b>{openedFrom.entry.bhiwandiInvoiceYesAt ? ` · ${doerLabel(openedFrom.entry.bhiwandiInvoiceYesBy, roster)} · ${fmtWhen(openedFrom.entry.bhiwandiInvoiceYesAt)}` : ''}</span>
                    {canAct && (
                      <button type="button" disabled={busy} onClick={() => onStep9ChangeAnswer(openedFrom)}
                        className="text-[11px] font-semibold text-red-mrt hover:underline disabled:opacity-50 disabled:cursor-wait max-md:h-10">
                        ↶ Change answer
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
            {orderCard && hasStepActions && (
              <textarea value={remark} onChange={e => setRemark(e.target.value)} rows={2}
                disabled={!canAct} title={canAct ? undefined : STEP_BUTTONS_LOCKED_TIP}
                placeholder="Remark (saved with the next button you press)"
                className="w-full font-sans text-[12.5px] text-blk bg-white border border-g300 rounded-[4px] p-[7px_9px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt resize-none disabled:opacity-50 disabled:cursor-not-allowed" />
            )}
            {orderCard && hasStepActions && <StepActionButtons card={orderCard} busy={busy} canAct={canAct} onAction={act} onResume={resume} omitStep6MarkDone />}
            {orderCard?.column === 8 && (
              <button type="button" onClick={() => navigate(`/dispatch/new?orderRef=${order.id}&toSent=1`)}
                className="w-full bg-red-mrt hover:bg-red-h text-white text-[12px] font-semibold rounded-[4px] px-2.5 py-[7px] transition-colors">
                Create Dispatch Entry →
              </button>
            )}
          </div>
        )}
      </div>

      {copyEdit && onSaveCopy && (
        <DispatchOrderEditDialog snapshot={copyEdit} soNumber={order.soNumber || order.id}
          onSave={changes => onSaveCopy(copyEdit, changes)} onClose={() => setCopyEdit(null)} />
      )}

      {/* ✎ Edit one step's row. Planned is calculated, so it's shown, not edited. */}
      {editing && (() => {
        const statuses = allowedStepStatuses(editing.record.stepNo, editing.record.status);
        const labelCls = 'block font-mono text-[8.5px] font-bold uppercase tracking-[1.5px] text-g500 mb-1 max-md:text-[10.5px]';
        const inputCls = 'w-full font-sans text-[12.5px] text-blk bg-white border border-g300 rounded-[3px] p-[6px_8px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt max-md:text-[16px] max-md:min-h-[44px]';
        return (
          <ConfirmDialog
            title={`Edit Step ${String(editing.record.stepNo).padStart(2, '0')} · ${stepDef(editing.record.stepNo as OrderStepHistory['stepNo']).title}`}
            confirmLabel="Save"
            busy={editSaving}
            onConfirm={saveStepEdit}
            onCancel={() => setEditing(null)}
          >
            <div className="flex flex-col gap-3 mt-1">
              <div className="text-[11.5px] text-g500">Planned: <span className="text-g700 font-medium">{fmtWhen(editing.step.plannedAt)}</span> <span className="text-g400">(calculated)</span></div>
              <div>
                <label className={labelCls}>Status</label>
                <div className="flex gap-1.5">
                  {statuses.map(s => (
                    <button key={s} type="button" onClick={() => setEditStatus(s)}
                      className={`px-3 py-1 rounded-[3px] border text-[11.5px] font-semibold transition-colors max-md:flex-1 max-md:h-10 max-md:text-[13px] ${editStatus === s ? 'bg-blk text-white border-blk' : 'bg-white text-g700 border-g300 hover:bg-g100'}`}>
                      {STATUS_LABEL[s]}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className={labelCls}>{editStatus === 'hold' ? 'Resumed at (leave empty while still on hold)' : 'Actual date & time'}</label>
                <input type="datetime-local" value={editDoneAt} onChange={e => { setEditDoneAt(e.target.value); setEditError(''); }} className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Remark</label>
                <textarea value={editRemark} onChange={e => setEditRemark(e.target.value)} rows={2} className={inputCls + ' resize-none'} />
              </div>
              {editError && <div className="text-[11.5px] text-red-mrt font-medium">{editError}</div>}
            </div>
          </ConfirmDialog>
        );
      })()}
    </div>
  );
}
