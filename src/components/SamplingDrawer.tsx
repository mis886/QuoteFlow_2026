import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Check, Loader2, Pencil, Undo2, X } from 'lucide-react';
import { fmtIST, doerLabel, localDateStr } from '../lib/utils';
import { OptionSearch } from './OptionSearch';
import { Button } from './ui';
import type { Customer, TeamMember } from '../lib/types';
import {
  SamplingCard, SamplingStepRow, SAMPLING_DONE, S01_STATUS_OPTIONS,
  canClickSamplingStep, fmtDelay, lastDoneStep, samplingColumnLabel, samplingStepDef, samplingStepLoginsText, statusOptionsFor,
  S09_STEP, S09_MANUAL_LABEL, canMarkS09Manually, isS09Auto, s09EmailState,
  SAMPLING_SENT_BY_OPTIONS, STATUS_YES,
} from '../lib/samplingFlow';
import { rateIsLineAmount, sampleLineAmount } from '../lib/samplePI';
import type { BoardSample } from './SamplingBoard';

// Right-side drawer of the Sampling FMS board (same look as DispatchDrawer):
// the sheet's data columns, then all 11 steps with What / Who / How / time
// limit / Planned / Actual / Status / Time Delay. The CURRENT step has the
// Status dropdown; the LAST done step has Undo. S03 edits each product's Lot
// no + COA, S08 the Tracking ID (the same columns the New Sample form saves).
// Every write goes through the callbacks (SamplingBoard), which re-check the
// login, the board start date and the saved steps before saving.

// "08-Dec-2026 10:13:45 AM" (IST). fmtIST has no seconds; seconds are the same in every time zone.
const fmtWhen = (iso?: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${fmtIST(d, 'dd-MMM-yyyy hh:mm')}:${String(d.getUTCSeconds()).padStart(2, '0')} ${fmtIST(d, 'a')}`;
};
const lbl = 'font-mono text-[8.5px] font-bold uppercase tracking-[1.5px] text-g400 mb-0.5 max-md:text-[10.5px]';
const inputCls = 'w-full font-sans text-[12.5px] text-blk bg-white border border-g300 rounded-[3px] p-[5px_8px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt disabled:bg-g50 disabled:text-g500 max-md:text-[16px] max-md:min-h-[44px]';
const btnDark = 'text-[11.5px] font-semibold rounded-[4px] px-3 py-[5px] bg-blk text-white hover:bg-dark transition-colors disabled:opacity-50 disabled:cursor-not-allowed max-md:py-[11px] max-md:text-[13.5px]';
const iconBtn = 'inline-flex items-center justify-center w-[24px] h-[22px] rounded-[4px] border border-g200 text-g500 hover:text-blk hover:bg-g100 transition-colors disabled:opacity-50 disabled:cursor-wait max-md:w-10 max-md:h-10';
const btnLight ='text-[11.5px] font-semibold rounded-[4px] px-3 py-[5px] bg-white text-blk border border-g300 hover:bg-g100 transition-colors disabled:opacity-50 disabled:cursor-not-allowed max-md:py-[11px] max-md:text-[13.5px]';

/** One product line of a sample, as the drawer shows / edits it. */
export interface DrawerProduct { id?: string; name: string; qty: number; unit: string; lotNo: string; coaUrl: string; coaFileName: string; sortOrder: number; rate: number | null }

export function drawerProducts(s: BoardSample): DrawerProduct[] {
  const ps = [...(s.sample_products || [])].sort((a, b) => a.sort_order - b.sort_order);
  if (ps.length) return ps.map(p => ({
    id: p.id, name: p.product_name || '', qty: Number(p.quantity) || 0, unit: p.unit, lotNo: p.lot_no || '',
    coaUrl: p.coa_url || '', coaFileName: p.coa_file_name || '', sortOrder: p.sort_order,
    rate: p.rate == null ? null : Number(p.rate),
  }));
  return [{ name: s.product_name || '', qty: Number(s.quantity) || 0, unit: s.unit, lotNo: s.lot_no || '', coaUrl: s.coa_file || '', coaFileName: '', sortOrder: 1, rate: null }];
}
const coaShownName = (p: DrawerProduct) => p.coaFileName.trim()
  || decodeURIComponent((p.coaUrl.split(/[?#]/)[0].split('/').pop() || 'COA'));

/** Customer Type + Email from the customer record (customer_id first, then the name). */
function customerOf(s: BoardSample, customers: Customer[]): Customer | undefined {
  return (s.customer_id ? customers.find(c => c.id === s.customer_id) : undefined)
    || customers.find(c => c.name.trim().toLowerCase() === (s.cust || '').trim().toLowerCase());
}
function customerEmail(c?: Customer): string {
  const contacts = (c?.sites || []).flatMap(site => site.contacts || []);
  return (contacts.find(x => x.isPrimary && x.email) || contacts.find(x => x.email))?.email || '';
}

export interface LotCoaEdit { product: DrawerProduct; lotNo: string; coaFile: File | null }
/** S06 inputs (strings as typed; SamplingBoard converts like the sample form does). */
export interface PiEdit { rates: { product: DrawerProduct; rate: string }[]; cost: string; piDate: string; piValidity: string; gstType: string; gstRate: string }
/** S07 inputs. */
export interface DispatchEdit { sentDate: string; sentBy: string }
/** S11 inputs — the same as Record Feedback. */
export type FeedbackOutcome = 'approved' | 'rejected' | 'reformulation_needed';
export interface FeedbackEdit { outcome: FeedbackOutcome; notes: string }
/** ✏ Edit step: Status (S01 only changes), Actual (ISO), hold reason (if it was on hold). */
export interface StepEdit { status: string; doneAt: string; holdReason: string }

// datetime-local value in the browser's own time (IST here).
const pad2 = (n: number) => String(n).padStart(2, '0');
const toLocalInput = (iso?: string) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

const FEEDBACK_OUTCOMES: { value: FeedbackOutcome; label: string; on: string; off: string }[] = [
  { value: 'approved', label: '✓ Approved', on: 'bg-emerald-600 text-white border-emerald-600', off: 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:border-emerald-400' },
  { value: 'rejected', label: '✗ Rejected', on: 'bg-red-600 text-white border-red-600', off: 'bg-red-50 text-red-700 border-red-200 hover:border-red-400' },
  { value: 'reformulation_needed', label: '↺ Reformulation', on: 'bg-amber-500 text-white border-amber-500', off: 'bg-amber-50 text-amber-700 border-amber-200 hover:border-amber-400' },
];
const fmtINR = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const todayLocal = () => localDateStr(new Date());
const rateText = (r: number | null) => (r == null ? '' : String(r));
const numText = (n: number | null | undefined) => (n == null ? '' : String(n));

function Info({ label, children, wide }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? 'col-span-2' : undefined}>
      <div className={lbl}>{label}</div>
      <div className="text-blk break-words">{children}</div>
    </div>
  );
}

export function SamplingDrawer({ sample, card, customers, roster, userEmail, busy, onClose, onMark, onMarkS09Manual, onUndo, onSaveLotCoa, onSaveTracking,
  onSavePI, onMakePI, onEmailPI, onSaveDispatch, onSavePod, onSaveFeedback, onHold, onResume, onUndoHold, onEdit, canDelete, onDelete, onEditStep }: {
  sample: BoardSample;
  card: SamplingCard;
  customers: Customer[];
  roster: TeamMember[];
  userEmail: string;
  busy: boolean;
  onClose: () => void;
  onMark: (stepNo: number, status: string) => Promise<void>;
  /** "Mark S09 done (informed another way)" — mis@ / shishir@ only. */
  onMarkS09Manual: () => Promise<void>;
  onUndo: (row: SamplingStepRow) => Promise<void>;
  /** "✗ No" → On hold with a reason (true once saved). */
  onHold: (stepNo: number, reason: string) => Promise<boolean>;
  /** "Resume (Yes)" → the held step is done. */
  onResume: (stepNo: number) => Promise<void>;
  /** "Undo hold" → the hold is removed, the step is back to normal. */
  onUndoHold: (stepNo: number) => Promise<void>;
  /** Header Edit → the full Edit form, back to the Board. */
  onEdit: () => void;
  /** Header Delete — the List's Delete; mis@ / shishir@ only (as Dispatch). */
  canDelete: boolean;
  onDelete: () => Promise<void>;
  /** ✏ Edit step — returns '' when saved, else the error to show. */
  onEditStep: (stepNo: number, ed: StepEdit) => Promise<string>;
  onSaveLotCoa: (edits: LotCoaEdit[]) => Promise<void>;
  onSaveTracking: (tracking: string, courier: string) => Promise<boolean>;
  onSavePI: (ed: PiEdit) => Promise<boolean>;
  onMakePI: (kind: 'pdf' | 'docx') => Promise<void>;
  onEmailPI: () => void;
  onSaveDispatch: (ed: DispatchEdit) => Promise<boolean>;
  onSavePod: (file: File) => Promise<boolean>;
  onSaveFeedback: (ed: FeedbackEdit) => Promise<boolean>;
}) {
  // Esc / backdrop / ✕ all go through requestClose (unsaved-changes warning).
  const closeRef = useRef<() => void>(onClose);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeRef.current(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const navigate = useNavigate();
  const products = drawerProducts(sample);
  const s09 = s09EmailState(card.rows, sample.email_sent_at);
  const cust = customerOf(sample, customers);
  const email = (sample.client_email || '').trim() || customerEmail(cust);
  const last = lastDoneStep(card.rows);

  // One-click step buttons. The ref locks at once (before React re-renders
  // with busy=true), so a double-click can never save the step twice.
  const markLock = useRef(false);
  const [marking, setMarking] = useState('');
  const clickMark = async (stepNo: number, status: string) => {
    if (markLock.current || busy) return;
    markLock.current = true;
    setMarking(status);
    try { if (await saveBoxFirst(stepNo)) await onMark(stepNo, status); }
    finally { markLock.current = false; setMarking(''); }
  };
  // S06 / S07 / S08 one click: ✓ Yes / Resume (Yes) first saves what is typed
  // in the step's box (Rate / Sample Cost / PI fields, Dispatch Date + Sent By,
  // Courier + Tracking ID) when it differs from the saved values, then marks
  // the step. False = save failed (the step is not marked).
  const saveBoxFirst = async (stepNo: number): Promise<boolean> => {
    if (stepNo === 6 && piChanged && !noProductRows) return onSavePI(piEdit());
    if (stepNo === 7 && dispatchChanged) return onSaveDispatch(dispatch);
    if (stepNo === 8 && trackingChanged) return onSaveTracking(tracking, courier);
    return true;
  };
  /** What blocks ✓ Yes on S07 / S08 — only an EMPTY box (typed, not yet saved is fine). */
  const boxMissing = (stepNo: number): string => {
    if (stepNo === 7 && !dispatch.sentDate) return 'Enter a Dispatch Date first.';
    if (stepNo === 8 && !tracking.trim()) return 'Enter a Tracking ID first.';
    return '';
  };
  // The same lock for ✗ No (save hold) / Resume (Yes) / Undo hold.
  const runLocked = async (key: string, fn: () => Promise<unknown>) => {
    if (markLock.current || busy) return;
    markLock.current = true;
    setMarking(key);
    try { await fn(); }
    finally { markLock.current = false; setMarking(''); }
  };
  // "✗ No" opens a small reason box (required) before the hold is saved.
  const [holdAsk, setHoldAsk] = useState(false);
  const [holdReason, setHoldReason] = useState('');
  useEffect(() => { setHoldAsk(false); setHoldReason(''); }, [card.column, card.onHold, sample.id]);
  const saveHold = (stepNo: number) => runLocked('hold', async () => {
    if (await onHold(stepNo, holdReason)) { setHoldAsk(false); setHoldReason(''); }
  });

  // ✏ Edit step box (one step at a time).
  const [editNo, setEditNo] = useState<number | null>(null);
  const [edStatus, setEdStatus] = useState('');
  const [edAt, setEdAt] = useState('');
  const [edReason, setEdReason] = useState('');
  const [edErr, setEdErr] = useState('');
  useEffect(() => { setEditNo(null); }, [sample.id]);
  const openEdit = (r: SamplingStepRow) => {
    setEditNo(r.def.no); setEdErr('');
    setEdStatus(r.status || ''); setEdAt(toLocalInput(r.doneAt)); setEdReason(r.record?.holdReason || '');
  };
  const saveEdit = (r: SamplingStepRow) => runLocked('edit', async () => {
    let doneAt = '';
    if (r.state === 'done') {
      if (!edAt) { setEdErr('Enter the Actual date & time.'); return; }
      const d = new Date(edAt);
      if (Number.isNaN(d.getTime())) { setEdErr('Enter the Actual date & time.'); return; }
      doneAt = d.toISOString();
    }
    const err = await onEditStep(r.def.no, { status: edStatus, doneAt, holdReason: edReason });
    if (err) setEdErr(err); else setEditNo(null);
  });

  // S03: Lot no + COA per product. S08: Tracking ID.
  const [lots, setLots] = useState<string[]>(() => products.map(p => p.lotNo));
  const [coaFiles, setCoaFiles] = useState<(File | null)[]>(() => products.map(() => null));
  const [tracking, setTracking] = useState(sample.tracking_number || '');
  const [courier, setCourier] = useState(sample.courier_details || '');
  const productsKey = products.map(p => `${p.id}|${p.lotNo}|${p.coaUrl}|${p.rate}`).join(',');
  useEffect(() => { setLots(products.map(p => p.lotNo)); setCoaFiles(products.map(() => null)); setRates(products.map(p => rateText(p.rate))); }, [productsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setTracking(sample.tracking_number || ''); }, [sample.tracking_number]);
  useEffect(() => { setCourier(sample.courier_details || ''); }, [sample.courier_details]);
  const lotsChanged = products.some((p, i) => (lots[i] ?? '').trim() !== p.lotNo.trim() || !!coaFiles[i]);
  const trackingChanged = tracking.trim() !== (sample.tracking_number || '').trim() || courier.trim() !== (sample.courier_details || '').trim();
  const canS03 = canClickSamplingStep(userEmail, 3);
  const canS06 = canClickSamplingStep(userEmail, 6);
  const canS07 = canClickSamplingStep(userEmail, 7);
  const canS08 = canClickSamplingStep(userEmail, 8);
  const canS10 = canClickSamplingStep(userEmail, 10);
  const canS11 = canClickSamplingStep(userEmail, 11);
  const noProductRows = !(sample.sample_products || []).length;

  // S06: Rate per product, Sample Cost, PI Date / Validity / GST Type / GST %.
  const savedPi = {
    cost: sample.cost ? String(sample.cost) : '',
    piDate: sample.pi_date || todayLocal(),
    piValidity: sample.pi_validity || '3 DAYS',
    gstType: sample.gst_type === 'CGST_SGST' ? 'CGST_SGST' : 'IGST',
    gstRate: sample.gst_rate == null ? '18' : numText(sample.gst_rate),
  };
  const savedPiKey = JSON.stringify(savedPi);
  const [rates, setRates] = useState<string[]>(() => products.map(p => rateText(p.rate)));
  const [pi, setPi] = useState(savedPi);
  useEffect(() => { setPi(savedPi); }, [savedPiKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // Board samples: the typed rate IS the line amount (never × quantity) and
  // Sample Cost = the sum of the rates, automatic + read-only (samplePI.ts).
  const rateIsAmount = rateIsLineAmount(sample);
  const lineAmt = (p: DrawerProduct, i: number) => sampleLineAmount(p.qty, parseFloat(rates[i] ?? '') || 0, rateIsAmount);
  const piSubtotal = Math.round(products.reduce((s, p, i) => s + lineAmt(p, i), 0) * 100) / 100;
  const autoCost = rateIsAmount ? String(piSubtotal) : null;   // what Sample Cost must be
  const piChanged = JSON.stringify(pi) !== savedPiKey || products.some((p, i) => (rates[i] ?? '').trim() !== rateText(p.rate))
    || (autoCost !== null && (Number(sample.cost) || 0) !== piSubtotal);
  const piGstPct = pi.gstRate.trim() === '' ? 18 : (parseFloat(pi.gstRate) || 0);
  const piGst = piSubtotal * piGstPct / 100;
  const hasRate = products.some((p, i) => (parseFloat(rates[i] ?? '') || 0) > 0);
  const piEdit = (): PiEdit => ({ rates: products.map((p, i) => ({ product: p, rate: rates[i] ?? '' })), ...pi, ...(autoCost !== null ? { cost: autoCost } : {}) });
  // PDF / DOCX / Email PI use the SAVED values: save the inputs first when changed.
  const savePiFirst = async () => (piChanged ? onSavePI(piEdit()) : true);

  // S07: Dispatch Date (default today) + Sent By.
  const savedDispatch = { sentDate: sample.sent_date || todayLocal(), sentBy: sample.sent_by || '' };
  const savedDispatchKey = JSON.stringify(savedDispatch);
  const [dispatch, setDispatch] = useState(savedDispatch);
  useEffect(() => { setDispatch(savedDispatch); }, [savedDispatchKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const dispatchChanged = !sample.sent_date || JSON.stringify(dispatch) !== savedDispatchKey;

  // S10: POD.  S11: Feedback (same as Record Feedback).
  const [podFile, setPodFile] = useState<File | null>(null);
  const [outcome, setOutcome] = useState<FeedbackOutcome | null>((sample.outcome as FeedbackOutcome) || null);
  const [fbNotes, setFbNotes] = useState(sample.notes || '');
  useEffect(() => { setOutcome((sample.outcome as FeedbackOutcome) || null); }, [sample.outcome]);
  useEffect(() => { setFbNotes(sample.notes || ''); }, [sample.notes]);
  const podName = (sample.pod_file || '').split(/[?#]/)[0].split('/').pop() || 'POD';

  // Closing with a box typed into but not saved → small warning first.
  // Only what the user TYPED counts (not e.g. an unsaved default Dispatch Date
  // or an auto Sample Cost that differs from the stored one).
  const piTyped = JSON.stringify(pi) !== savedPiKey || products.some((p, i) => (rates[i] ?? '').trim() !== rateText(p.rate));
  const feedbackTyped = outcome !== ((sample.outcome as FeedbackOutcome) || null) || fbNotes.trim() !== (sample.notes || '').trim();
  const unsaved = lotsChanged || piTyped || JSON.stringify(dispatch) !== savedDispatchKey || trackingChanged
    || !!podFile || feedbackTyped || (holdAsk && !!holdReason.trim());
  const [closeWarn, setCloseWarn] = useState(false);
  useEffect(() => { if (!unsaved) setCloseWarn(false); }, [unsaved]);
  const requestClose = () => { if (unsaved) setCloseWarn(true); else onClose(); };
  closeRef.current = requestClose;

  // ↶ Undo last step — on the CURRENT step's button line (right side), or on
  // the S11 row once the sample is Done. Takes back the LAST done step (same
  // undo, confirm, log and logins as before). Hidden when nothing is done or
  // for logins that can't mark that step; while the current step is on hold
  // it shows greyed out (undo the hold first — same rule as before).
  const undoLastBtn = () => {
    if (!last || !canClickSamplingStep(userEmail, last.def.no)) return null;
    const held = card.onHold;
    return (
      <button type="button" onClick={() => onUndo(last)} disabled={held || busy || !!marking}
        title={held ? `Undo the hold first — then you can take back ${last.def.code}`
          : last.record?.holdAt ? `Takes back: ${last.def.code} ${last.def.what} — it goes back On hold` : `Takes back: ${last.def.code} ${last.def.what}`}
        className="ml-auto inline-flex items-center justify-center gap-1 text-[11px] font-semibold text-red-mrt border border-red-mrt/40 rounded-[4px] px-2 py-[3px] bg-white hover:bg-red-lt transition-colors disabled:opacity-50 disabled:cursor-not-allowed shrink-0 max-md:ml-0 max-md:h-10 max-md:px-3 max-md:text-[13px]">
        <Undo2 size={11} /> Undo last step
      </button>
    );
  };

  const stepRow = (r: SamplingStepRow) => {
    const def = r.def;
    const isCur = r.state === 'current';
    const allowed = canClickSamplingStep(userEmail, def.no);
    const options = statusOptionsFor(def.no);
    const lockedS01 = def.no === 1 && S01_STATUS_OPTIONS.length === 0;
    const delay = r.delayMs === undefined ? '' : fmtDelay(r.delayMs);
    // S07 / S08: the saved Dispatch Date / Tracking ID must exist before "Yes".
    const missing = isCur ? boxMissing(def.no) : '';
    // A saved row behind the step: done, or the open hold.
    const hasRow = !!r.record && (r.state === 'done' || !!r.onHold);
    return (
      <div key={def.no} className={`py-2.5 border-b border-g100 last:border-b-0 ${isCur ? 'bg-red-lt -mx-4 px-4' : ''}`}>
        <div className="flex items-center gap-2">
          {r.state === 'done'
            ? <span className={`w-[18px] h-[18px] rounded-full text-white inline-flex items-center justify-center shrink-0 ${r.late ? 'bg-[#BB0000]' : 'bg-[#107E3E]'}`}><Check size={11} strokeWidth={3} /></span>
            : <span className={`w-[18px] h-[18px] rounded-full inline-block shrink-0 ${isCur ? 'border-[2.5px] border-red-mrt bg-white' : 'border-2 border-g300 bg-white'}`} />}
          <span className="font-mono text-[10px] font-bold tracking-[1px] text-red-mrt shrink-0 max-md:text-[11px]">{def.code}</span>
          <span className={`text-[12.5px] font-semibold max-md:text-[13.5px] ${r.state === 'upcoming' ? 'text-g500' : 'text-blk'}`}>{def.what}</span>
          <div className="ml-auto flex items-center gap-1.5 shrink-0">
            {isCur && (r.onHold
              ? <span className="text-[10px] font-semibold text-[#B45309] max-md:text-[12px]">On hold</span>
              : <span className="text-[10px] font-semibold text-red-mrt max-md:text-[12px]">Current</span>)}
            {/* ✏ Edit step — done / on-hold steps; the step's own logins + mis@/shishir@. */}
            {hasRow && canClickSamplingStep(userEmail, def.no) && (
              <button type="button" disabled={busy || !!marking} onClick={() => (editNo === def.no ? setEditNo(null) : openEdit(r))}
                title={`Edit ${def.code}`} aria-label={`Edit ${def.code}`}
                className={`${iconBtn} ${editNo === def.no ? 'bg-g100 text-blk' : ''}`}><Pencil size={12} /></button>
            )}
          </div>
        </div>
        <div className="ml-[26px] text-[10.5px] text-g500 mt-0.5 max-md:text-[12px]">
          Who: {def.who} · How: {def.how} · Time limit: {def.limitLabel}
        </div>
        <div className="ml-[26px] grid grid-cols-4 gap-2 mt-1 text-[11px] max-md:grid-cols-2 max-md:text-[12px]">
          <div><div className={lbl}>Planned</div><div className="text-g700">{fmtWhen(r.plannedAt) || <span className="text-g300">—</span>}</div></div>
          <div><div className={lbl}>Actual</div><div className="text-g700">{fmtWhen(r.doneAt) || <span className="text-g300">—</span>}</div></div>
          <div><div className={lbl}>Status</div><div className="text-g700 font-semibold">{r.status || <span className="text-g300 font-normal">—</span>}</div></div>
          <div><div className={lbl}>Time Delay</div>
            {r.onHold
              ? <div className="font-semibold text-[#B45309]">On hold</div>
              : <div className={`font-mono ${r.late ? 'text-[#9A0000] font-bold' : 'text-g700'}`}>{delay || <span className="text-g300">—</span>}</div>}</div>
        </div>
        {/* ✏ Edit step box */}
        {editNo === def.no && hasRow && (
          <div className="ml-[26px] mt-2 border border-g300 rounded-[4px] p-2.5 bg-g50 flex flex-col gap-2">
            <div className={lbl}>Edit {def.code}</div>
            {r.state === 'done' && (
              <div className="grid grid-cols-2 gap-2 max-md:grid-cols-1">
                <div>
                  <div className={lbl}>Status</div>
                  {def.no === 1 ? (
                    <select value={edStatus} onChange={e => { setEdStatus(e.target.value); setEdErr(''); }} className={inputCls} disabled={!!marking}>
                      {S01_STATUS_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                    </select>
                  ) : (
                    <div className="text-[12.5px] text-blk font-semibold py-[5px]">
                      {r.status}{def.no === S09_STEP ? (isS09Auto(r) ? ' (automatic)' : ' (manual)') : ''}
                    </div>
                  )}
                </div>
                <div>
                  <div className={lbl}>Actual date &amp; time</div>
                  <input type="datetime-local" value={edAt} max={toLocalInput(new Date().toISOString())}
                    onChange={e => { setEdAt(e.target.value); setEdErr(''); }} className={inputCls} disabled={!!marking} />
                </div>
              </div>
            )}
            {r.record?.holdAt && (
              <div>
                <div className={lbl}>Hold reason</div>
                <input value={edReason} onChange={e => { setEdReason(e.target.value); setEdErr(''); }} maxLength={200} className={inputCls} disabled={!!marking} />
              </div>
            )}
            <div className="text-[10.5px] text-g500 max-md:text-[12px]">The later steps' Planned and Time Delay are worked out again from the new Actual.</div>
            {edErr && <div className="text-[11px] font-semibold text-red-700 max-md:text-[12px]">{edErr}</div>}
            <div className="flex items-center gap-2 max-md:flex-col max-md:items-stretch">
              <button type="button" disabled={busy || !!marking} onClick={() => saveEdit(r)} className={btnDark}>
                {marking === 'edit' ? <><Loader2 size={12} className="animate-spin inline" /> Saving…</> : `Save ${def.code}`}
              </button>
              <button type="button" disabled={!!marking} onClick={() => setEditNo(null)} className={btnLight}>Cancel</button>
            </div>
          </div>
        )}

        {/* Hold details: while on hold, and kept on the step after Resume. */}
        {r.record?.holdAt && (
          <div className={`ml-[26px] mt-1.5 rounded-[4px] border px-2.5 py-1.5 text-[11.5px] max-md:text-[12.5px] ${r.onHold ? 'bg-[#FFF3E0] border-[#E9730C]/40 text-[#7A3E00]' : 'bg-g50 border-g200 text-g600'}`}>
            <span className={`inline-flex items-center gap-1 font-semibold ${r.onHold ? 'text-[#B45309]' : 'text-g700'}`}>
              <span className="w-[7px] h-[7px] rounded-full bg-[#E9730C]" />{r.onHold ? 'On hold' : 'Was on hold'}
            </span>
            {' · '}<span className="break-words">{r.record.holdReason || '—'}</span>
            <div className="text-[10.5px] mt-0.5 opacity-90 max-md:text-[12px]">
              by {r.record.holdBy ? doerLabel(r.record.holdBy, roster) : '—'} · {fmtWhen(r.record.holdAt)}
              {r.record.resumedAt && <> · resumed {fmtWhen(r.record.resumedAt)}</>}
            </div>
          </div>
        )}
        {r.state === 'done' && r.doneBy && (
          <div className="ml-[26px] text-[10.5px] text-g500 mt-0.5 max-md:text-[12px]">
            {def.no === S09_STEP && isS09Auto(r) ? 'Automatic — Email to Client sent'
              : `by ${doerLabel(r.doneBy, roster)}${def.no === S09_STEP ? ' (manual — informed another way)' : ''}`}
          </div>
        )}
        {/* Sample Done (no current step): Undo last step sits on the S11 row. */}
        {card.column === SAMPLING_DONE && def.no === 11 && r.state === 'done' && (
          <div className="ml-[26px] mt-2 flex items-center max-md:flex-col max-md:items-stretch">{undoLastBtn()}</div>
        )}

        {/* S09 — no dropdown: completes from Email to Client sent after S08 */}
        {isCur && def.no === S09_STEP && (
          <div className="ml-[26px] mt-2 flex flex-col gap-1.5">
            <div className="text-[11.5px] text-g700 max-md:text-[12.5px]">
              Completes automatically when <b>Email to Client</b> is sent <b>after S08</b> (Actual = the email's send time).
            </div>
            {s09.kind === 'before_s08' && (
              <div className="text-[11.5px] font-semibold text-amber-700 max-md:text-[12.5px]">
                Email to Client was sent {fmtWhen(s09.emailAt)} — before S08 ({fmtWhen(s09.s08At)}), so it doesn't count. Send it again.
              </div>
            )}
            {s09.kind === 'due' && (
              <div className="text-[11.5px] font-semibold text-[#0B5C2A]">Email to Client sent {fmtWhen(s09.emailAt)} — saving S09…</div>
            )}
            <div className="flex items-center gap-2 flex-wrap max-md:flex-col max-md:items-stretch">
              <button type="button" onClick={() => navigate(`/sampling/new?id=${encodeURIComponent(sample.id)}`)}
                className="text-[11.5px] font-semibold rounded-[4px] px-3 py-[5px] bg-red-mrt text-white hover:bg-red-h transition-colors max-md:py-[11px] max-md:text-[13.5px]">
                Open sample → Email to Client
              </button>
              {canMarkS09Manually(userEmail) && (
                <button type="button" disabled={busy}
                  onClick={() => { if (window.confirm(`${S09_MANUAL_LABEL}?\n\nUse this only if the client was given the details some other way (WhatsApp, phone…). It is saved as manual, by you, with Actual = now.`)) onMarkS09Manual(); }}
                  className="text-[11.5px] font-semibold rounded-[4px] px-3 py-[5px] bg-white text-blk border border-g300 hover:bg-g100 transition-colors disabled:opacity-50 disabled:cursor-wait max-md:py-[11px] max-md:text-[13.5px]">
                  {S09_MANUAL_LABEL}
                </button>
              )}
              {undoLastBtn()}
            </div>
          </div>
        )}

        {/* One-click buttons — current step only (not S09). S01: one button per
            Status (Free / Paid); S02–S11: "✓ Mark Sxx done" = Status "Yes". */}
        {isCur && def.no !== S09_STEP && (
          <div className="ml-[26px] mt-2 flex flex-col gap-1">
            {lockedS01 ? (
              <div className="text-[11.5px] font-semibold text-amber-700">S01 is locked — its Status list has not been set yet.</div>
            ) : r.onHold ? (
              // On hold: Resume (Yes) = step done and move on; Undo hold = back to normal.
              <div className="flex items-center gap-2 flex-wrap max-md:flex-col max-md:items-stretch" title={allowed ? (missing || undefined) : `Only ${samplingStepLoginsText(def.no)} can mark ${def.code}`}>
                <button type="button" disabled={!allowed || busy || !!marking || !!missing}
                  onClick={() => runLocked('resume', async () => { if (await saveBoxFirst(def.no)) await onResume(def.no); })} className={btnDark}>
                  {marking === 'resume' ? <><Loader2 size={12} className="animate-spin inline" /> Saving…</> : '▶ Resume (Yes)'}
                </button>
                <button type="button" disabled={!allowed || busy || !!marking}
                  onClick={() => runLocked('unhold', () => onUndoHold(def.no))} className={btnLight}>
                  {marking === 'unhold' ? <><Loader2 size={12} className="animate-spin inline" /> Saving…</> : 'Undo hold'}
                </button>
                {undoLastBtn()}
              </div>
            ) : def.no === 1 ? (
              <div className="flex items-center gap-2 flex-wrap max-md:flex-col max-md:items-stretch" title={allowed ? undefined : `Only ${samplingStepLoginsText(def.no)} can mark ${def.code}`}>
                {options.map(o => (
                  <button key={o} type="button" disabled={!allowed || busy || !!marking}
                    onClick={() => clickMark(def.no, o)} className={btnDark}>
                    {marking === o ? <><Loader2 size={12} className="animate-spin inline" /> Saving…</> : o}
                  </button>
                ))}
                {undoLastBtn()}
              </div>
            ) : (
              <>
                <div className="flex items-center gap-2 flex-wrap max-md:flex-col max-md:items-stretch" title={allowed ? (missing || undefined) : `Only ${samplingStepLoginsText(def.no)} can mark ${def.code}`}>
                  <button type="button" disabled={!allowed || busy || !!marking || !!missing}
                    onClick={() => clickMark(def.no, STATUS_YES)} className={btnDark}>
                    {marking === STATUS_YES ? <><Loader2 size={12} className="animate-spin inline" /> Saving…</> : '✓ Yes'}
                  </button>
                  <button type="button" disabled={!allowed || busy || !!marking || holdAsk}
                    onClick={() => setHoldAsk(true)} className={btnLight}>
                    ✗ No
                  </button>
                  {undoLastBtn()}
                </div>
                {holdAsk && allowed && (
                  <div className="mt-1 border border-[#E9730C]/40 bg-[#FFF3E0] rounded-[4px] p-2 flex flex-col gap-1.5">
                    <div className="text-[11px] font-semibold text-[#7A3E00] max-md:text-[12.5px]">Put {def.code} on hold — reason (required)</div>
                    <input autoFocus value={holdReason} onChange={e => setHoldReason(e.target.value)} maxLength={200}
                      onKeyDown={e => { if (e.key === 'Enter' && holdReason.trim()) saveHold(def.no); if (e.key === 'Escape') { e.stopPropagation(); setHoldAsk(false); } }}
                      disabled={busy || !!marking} placeholder="e.g. waiting for client's address" className={inputCls} />
                    <div className="flex items-center gap-2 max-md:flex-col max-md:items-stretch">
                      <button type="button" disabled={!holdReason.trim() || busy || !!marking} onClick={() => saveHold(def.no)}
                        className="text-[11.5px] font-semibold rounded-[4px] px-3 py-[5px] bg-[#E9730C] text-white hover:bg-[#C75F08] transition-colors disabled:opacity-50 disabled:cursor-not-allowed max-md:py-[11px] max-md:text-[13.5px]">
                        {marking === 'hold' ? <><Loader2 size={12} className="animate-spin inline" /> Saving…</> : 'Save — On hold'}
                      </button>
                      <button type="button" disabled={busy || !!marking} onClick={() => { setHoldAsk(false); setHoldReason(''); }} className={btnLight}>Cancel</button>
                    </div>
                  </div>
                )}
              </>
            )}
            {missing && <div className="text-[11px] font-semibold text-amber-700 max-md:text-[12px]">{missing} (below)</div>}
            {!allowed && !lockedS01 && <div className="text-[11px] text-g500">Only {samplingStepLoginsText(def.no)} can mark {def.code}.</div>}
          </div>
        )}

        {/* S03: Lot no + COA per product */}
        {def.no === 3 && (
          <div className="ml-[26px] mt-2 border border-g200 rounded-[4px] p-2.5 bg-white flex flex-col gap-2">
            <div className={lbl}>Lot no + COA (per product)</div>
            {noProductRows ? (
              <div className="text-[11.5px] text-g500">This sample has no product rows — edit its Lot no / COA in the sample form.</div>
            ) : products.map((p, i) => (
              <div key={p.id || i} className="grid grid-cols-[1fr_1fr] gap-2 items-start max-md:grid-cols-1">
                <div>
                  <div className="text-[11.5px] font-semibold text-blk mb-1">{p.name || '—'}</div>
                  <input value={lots[i] ?? ''} onChange={e => setLots(l => l.map((v, k) => k === i ? e.target.value : v))}
                    disabled={!canS03 || busy} placeholder="Lot no" className={inputCls} />
                </div>
                <div className="text-[11.5px]">
                  <div className="mb-1 truncate">{p.coaUrl
                    ? <a href={p.coaUrl} target="_blank" rel="noopener noreferrer" className="text-red-mrt underline">{coaShownName(p)}</a>
                    : <span className="text-g400">No COA yet</span>}</div>
                  <input type="file" disabled={!canS03 || busy}
                    onChange={e => { const f = e.target.files?.[0] || null; setCoaFiles(c => c.map((v, k) => k === i ? f : v)); }}
                    className="text-[11px] w-full disabled:opacity-50" />
                </div>
              </div>
            ))}
            {!noProductRows && (
              <div className="flex items-center gap-2">
                <button type="button" disabled={!canS03 || busy || !lotsChanged}
                  onClick={() => onSaveLotCoa(products.map((p, i) => ({ product: p, lotNo: lots[i] ?? '', coaFile: coaFiles[i] ?? null })))}
                  className={btnDark}>Save Lot no / COA</button>
                {!canS03 && <span className="text-[11px] text-g500">Only {samplingStepLoginsText(3)} can edit.</span>}
              </div>
            )}
          </div>
        )}

        {/* S06: Rate per product, Sample Cost, PI fields + PI PDF / DOCX / Email PI */}
        {def.no === 6 && (
          <fieldset disabled={!canS06 || busy} className="ml-[26px] mt-2 border border-g200 rounded-[4px] p-2.5 bg-white flex flex-col gap-2 min-w-0">
            <div className={lbl}>Rate + Proforma Invoice</div>
            {noProductRows ? (
              <div className="text-[11.5px] text-g500">This sample has no product rows — edit its Rate in the sample form.</div>
            ) : products.map((p, i) => (
              <div key={p.id || i} className="grid grid-cols-[1fr_130px_110px] gap-2 items-center max-md:grid-cols-[1fr_1fr]">
                <div className="text-[11.5px] min-w-0 max-md:col-span-2"><span className="font-semibold text-blk">{p.name || '—'}</span>
                  <span className="text-g500"> · {p.qty} {p.unit}</span></div>
                <input type="number" min="0" step="any" value={rates[i] ?? ''} placeholder={rateIsAmount ? 'Rate ₹ (line total)' : 'Rate ₹ / unit'}
                  title={rateIsAmount ? 'Final amount for this line — not multiplied by the quantity' : undefined}
                  onChange={e => setRates(r => r.map((v, k) => k === i ? e.target.value : v))} className={inputCls} />
                <div className="text-right font-mono text-[11.5px] text-g700">₹ {fmtINR(lineAmt(p, i))}</div>
              </div>
            ))}
            <div className="grid grid-cols-3 gap-2 max-md:grid-cols-2">
              <label className="block"><div className={lbl}>Sample Cost ₹{autoCost !== null ? ' (auto)' : ''}</div>
                {autoCost !== null
                  ? <input type="number" value={autoCost} readOnly tabIndex={-1} title="Sum of the rates (automatic)" className={`${inputCls} bg-g50 text-g700 cursor-default`} />
                  : <input type="number" min="0" step="any" value={pi.cost} placeholder="0" onChange={e => setPi(v => ({ ...v, cost: e.target.value }))} className={inputCls} />}</label>
              <label className="block"><div className={lbl}>PI Date</div>
                <input type="date" value={pi.piDate} onChange={e => setPi(v => ({ ...v, piDate: e.target.value }))} className={inputCls} /></label>
              <label className="block"><div className={lbl}>Validity</div>
                <input value={pi.piValidity} placeholder="3 DAYS" onChange={e => setPi(v => ({ ...v, piValidity: e.target.value }))} className={inputCls} /></label>
              <label className="block"><div className={lbl}>GST Type</div>
                <select value={pi.gstType} onChange={e => setPi(v => ({ ...v, gstType: e.target.value }))} className={inputCls}>
                  <option value="IGST">IGST</option><option value="CGST_SGST">CGST + SGST</option>
                </select></label>
              <label className="block"><div className={lbl}>GST %</div>
                <input type="number" min="0" step="any" value={pi.gstRate} placeholder="18" onChange={e => setPi(v => ({ ...v, gstRate: e.target.value }))} className={inputCls} /></label>
            </div>
            <div className="border border-g200 rounded-[3px] bg-g50 p-[8px_10px] text-[11.5px] max-md:text-[12.5px]">
              <div className="flex justify-between"><span className="text-g600">Subtotal</span><span className="font-mono">₹ {fmtINR(piSubtotal)}</span></div>
              <div className="flex justify-between"><span className="text-g600">{pi.gstType === 'CGST_SGST' ? 'CGST + SGST' : 'IGST'} @ {piGstPct}%</span><span className="font-mono">₹ {fmtINR(piGst)}</span></div>
              <div className="flex justify-between pt-1 mt-1 border-t border-g200 font-semibold text-blk"><span>Total</span><span className="font-mono">₹ {fmtINR(piSubtotal + piGst)}</span></div>
            </div>
            <div className="flex items-center gap-2 flex-wrap max-md:flex-col max-md:items-stretch">
              <button type="button" disabled={!piChanged || noProductRows} onClick={() => onSavePI(piEdit())} className={btnDark}>Save Rate / PI</button>
              <button type="button" disabled={!hasRate || noProductRows} title={hasRate ? 'Save, then download the PI as PDF' : 'Add a rate to make a PI'}
                onClick={async () => { if (await savePiFirst()) await onMakePI('pdf'); }} className={btnDark}>PI PDF</button>
              <button type="button" disabled={!hasRate || noProductRows} title={hasRate ? 'Save, then download the PI as DOCX' : 'Add a rate to make a PI'}
                onClick={async () => { if (await savePiFirst()) await onMakePI('docx'); }} className={btnDark}>PI DOCX</button>
              <button type="button" disabled={!hasRate || noProductRows} title={hasRate ? 'Save, then email only the PI (does not mark Dispatched)' : 'Add a rate to make a PI'}
                onClick={async () => { if (await savePiFirst()) onEmailPI(); }}
                className="text-[11.5px] font-semibold rounded-[4px] px-3 py-[5px] bg-red-mrt text-white hover:bg-red-h transition-colors disabled:opacity-50 disabled:cursor-not-allowed max-md:py-[11px] max-md:text-[13.5px]">Email PI</button>
            </div>
            {sample.pi_email_sent_at && <div className="text-[11px] text-[#0B5C2A]">PI emailed {fmtWhen(sample.pi_email_sent_at)}</div>}
            {!canS06 && <span className="text-[11px] text-g500">Only {samplingStepLoginsText(6)} can edit.</span>}
          </fieldset>
        )}

        {/* S07: Dispatch Date (required for S07) + Sent By */}
        {def.no === 7 && (
          <fieldset disabled={!canS07 || busy} className="ml-[26px] mt-2 border border-g200 rounded-[4px] p-2.5 bg-white flex flex-col gap-2 min-w-0">
            <div className="grid grid-cols-2 gap-2 max-md:grid-cols-1">
              <label className="block"><div className={lbl}>Dispatch Date <span className="text-red-mrt">*</span></div>
                <input type="date" value={dispatch.sentDate} onChange={e => setDispatch(v => ({ ...v, sentDate: e.target.value }))} className={inputCls} /></label>
              <div><div className={lbl}>Sent By</div>
                <div className="bg-white border border-g300 rounded-[3px] p-[5px_8px] focus-within:border-red-mrt">
                  <OptionSearch options={SAMPLING_SENT_BY_OPTIONS} value={dispatch.sentBy} onChange={v => setDispatch(d => ({ ...d, sentBy: v }))}
                    placeholder="Pick or type a name" freeText />
                </div></div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <button type="button" disabled={!dispatchChanged || !dispatch.sentDate} onClick={() => onSaveDispatch(dispatch)} className={btnDark}>Save Dispatch Date / Sent By</button>
              {sample.sent_date
                ? <span className="text-[11px] text-g500">Follow-up due {sample.followup_due || '—'} (Dispatch Date + 3 days)</span>
                : <span className="text-[11px] text-amber-700">Not saved yet — S07 needs a saved Dispatch Date.</span>}
            </div>
            {!canS07 && <span className="text-[11px] text-g500">Only {samplingStepLoginsText(7)} can edit.</span>}
          </fieldset>
        )}

        {/* S08: Courier + Tracking ID (required for S08) */}
        {def.no === 8 && (
          <fieldset disabled={!canS08 || busy} className="ml-[26px] mt-2 border border-g200 rounded-[4px] p-2.5 bg-white flex flex-col gap-1.5 min-w-0">
            <div className="grid grid-cols-2 gap-2 max-md:grid-cols-1">
              <label className="block"><div className={lbl}>Courier</div>
                <input value={courier} onChange={e => setCourier(e.target.value)} placeholder="Blue Dart, DTDC, India Post..." className={inputCls} /></label>
              <label className="block"><div className={lbl}>Tracking ID <span className="text-red-mrt">*</span></div>
                <input value={tracking} onChange={e => setTracking(e.target.value)} placeholder="AWB / Tracking ID" className={inputCls} /></label>
            </div>
            <div>
              <button type="button" disabled={!trackingChanged} onClick={() => onSaveTracking(tracking, courier)} className={btnDark}>Save Courier / Tracking ID</button>
            </div>
            {!canS08 && <span className="text-[11px] text-g500">Only {samplingStepLoginsText(8)} can edit.</span>}
          </fieldset>
        )}

        {/* S10: POD upload */}
        {def.no === 10 && (
          <fieldset disabled={!canS10 || busy} className="ml-[26px] mt-2 border border-g200 rounded-[4px] p-2.5 bg-white flex flex-col gap-1.5 min-w-0">
            <div className={lbl}>POD (proof of delivery)</div>
            <div className="text-[11.5px] truncate">{sample.pod_file
              ? <a href={sample.pod_file} target="_blank" rel="noopener noreferrer" className="text-red-mrt underline">{decodeURIComponent(podName)}</a>
              : <span className="text-g400">No POD yet</span>}</div>
            <div className="flex items-center gap-2 max-md:flex-col max-md:items-stretch">
              <input type="file" accept=".pdf,.jpeg,.jpg,.png" onChange={e => setPodFile(e.target.files?.[0] || null)} className="text-[11px] w-full disabled:opacity-50" />
              <button type="button" disabled={!podFile} onClick={async () => { if (podFile && await onSavePod(podFile)) setPodFile(null); }} className={`${btnDark} shrink-0`}>
                {sample.pod_file ? 'Replace POD' : 'Upload POD'}</button>
            </div>
            {!canS10 && <span className="text-[11px] text-g500">Only {samplingStepLoginsText(10)} can edit.</span>}
          </fieldset>
        )}

        {/* S11: Feedback — the same fields as Record Feedback */}
        {def.no === 11 && (
          <fieldset disabled={!canS11 || busy} className="ml-[26px] mt-2 border border-g200 rounded-[4px] p-2.5 bg-white flex flex-col gap-2 min-w-0">
            <div className={lbl}>Feedback — Outcome</div>
            <div className="grid grid-cols-3 gap-2">
              {FEEDBACK_OUTCOMES.map(o => (
                <button key={o.value} type="button" onClick={() => setOutcome(o.value)}
                  className={`px-2 py-2 border rounded-[5px] text-[11px] font-bold tracking-wide transition-all disabled:opacity-60 max-md:text-[12.5px] max-md:py-3 ${outcome === o.value ? o.on : o.off}`}>{o.label}</button>
              ))}
            </div>
            <label className="block"><div className={lbl}>Notes</div>
              <textarea value={fbNotes} onChange={e => setFbNotes(e.target.value)} rows={3} placeholder="Customer feedback, test results, observations..."
                className={`${inputCls} resize-none`} /></label>
            <div className="flex items-center gap-2 flex-wrap">
              <button type="button" disabled={!outcome || (outcome === (sample.outcome || null) && fbNotes.trim() === (sample.notes || '').trim())}
                onClick={() => outcome && onSaveFeedback({ outcome, notes: fbNotes })} className={btnDark}>Save Feedback</button>
              {sample.outcome && <span className="text-[11px] text-g500">Saved: {FEEDBACK_OUTCOMES.find(o => o.value === sample.outcome)?.label || sample.outcome}</span>}
            </div>
            {!canS11 && <span className="text-[11px] text-g500">Only {samplingStepLoginsText(11)} can edit.</span>}
          </fieldset>
        )}
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-black/20" onClick={requestClose} />
      <div className="relative w-full max-w-[460px] lg:max-w-[680px] h-full bg-white border-l border-g200 shadow-[-8px_0_24px_rgba(0,0,0,0.08)] flex flex-col animate-in slide-in-from-right duration-200 max-md:max-w-none max-md:border-l-0">
        {/* Header */}
        <div className="px-4 pt-4 pb-3 border-b border-g200">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-mono text-[13px] font-bold text-red-mrt">{sample.sample_no?.trim() || sample.id}</span>
                <span className="font-mono text-[10.5px] text-g500">{samplingColumnLabel(card.column)} · {card.column === SAMPLING_DONE ? 'All steps done' : samplingStepDef(card.column).what}</span>
              </div>
              <div className="font-serif text-[19px] text-blk leading-tight mt-0.5 truncate max-md:whitespace-normal">{sample.cust}</div>
            </div>
            {/* Edit (full Edit form, back to the Board) + Delete (mis@ / shishir@, as Dispatch) */}
            <div className="flex items-center gap-1.5 shrink-0 max-md:[&>button]:h-10 max-md:[&>button]:px-3 max-md:[&>button]:text-[13px]">
              <Button size="sm" variant="secondary" className="h-[24px]" onClick={onEdit} disabled={busy}
                title="Open the full Edit form (same as the List's Edit)">Edit</Button>
              {canDelete && (
                <Button size="sm" variant="ghost" className="h-[24px] text-red-500 hover:text-red-700 hover:bg-red-50" onClick={onDelete} disabled={busy}
                  title="Delete this sample (same as the List's Delete)">Delete</Button>
              )}
              <button type="button" onClick={requestClose} aria-label="Close" className="p-1 text-g400 hover:text-blk shrink-0 max-md:w-11 max-md:h-11 max-md:flex max-md:items-center max-md:justify-center"><X size={18} /></button>
            </div>
          </div>
          {closeWarn && (
            <div role="alert" className="mt-2 flex items-center gap-2 flex-wrap rounded-[4px] border border-[#E9730C]/40 bg-[#FFF3E0] px-2.5 py-1.5 text-[11.5px] text-[#7A3E00] max-md:text-[12.5px]">
              <span className="font-semibold">You have unsaved changes</span>
              <div className="ml-auto flex items-center gap-1.5">
                <button type="button" onClick={() => setCloseWarn(false)} className={btnLight}>Keep editing</button>
                <button type="button" onClick={onClose}
                  className="text-[11.5px] font-semibold rounded-[4px] px-3 py-[5px] bg-[#E9730C] text-white hover:bg-[#C75F08] transition-colors max-md:py-[11px] max-md:text-[13.5px]">Close anyway</button>
              </div>
            </div>
          )}
        </div>

        <div className="thick-scroll flex-1 overflow-y-auto">
          {/* The sheet's data columns */}
          <div className="px-4 py-3 grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-2.5 text-[12px] border-b border-g200 max-md:text-[13px]">
            <Info label="Timestamp">{fmtWhen(sample.created_at) || '—'}</Info>
            <Info label="Order Number"><span className="font-mono font-bold">{sample.sample_no?.trim() || sample.id}</span></Info>
            <Info label="Customer Type">{cust?.customerType?.trim() || '—'}</Info>
            <Info label="Customer Name" wide>{sample.cust || '—'}</Info>
            <Info label="Email">{email || '—'}</Info>
            <Info label="Product Name" wide>{products.map((p, i) => <div key={i}>{p.name || '—'}</div>)}</Info>
            <Info label="Unit of Measure">{products.map((p, i) => <div key={i}>{p.qty > 0 ? `${p.qty} ${p.unit}` : p.unit || '—'}</div>)}</Info>
            <Info label="Lot no">{products.map((p, i) => <div key={i}>{p.lotNo || '—'}</div>)}</Info>
            <Info label="COA">{products.map((p, i) => <div key={i} className="truncate">{p.coaUrl
              ? <a href={p.coaUrl} target="_blank" rel="noopener noreferrer" className="text-red-mrt underline">{coaShownName(p)}</a> : '—'}</div>)}</Info>
            <Info label="Tracking ID"><span className="font-mono">{sample.tracking_number?.trim() || '—'}</span></Info>
          </div>

          {/* Steps S01–S11 */}
          <div className="px-4 py-3">
            <div className="flex items-center justify-between gap-2 mb-1 max-md:flex-wrap max-md:mb-2">
              <div className="font-mono text-[8.5px] font-bold uppercase tracking-[2px] text-red-mrt max-md:text-[10.5px]">Steps</div>
              <div className="text-[10.5px] text-g400">Time Delay = Actual − Planned (not done: Now − Planned)</div>
            </div>
            {card.rows.map(stepRow)}
          </div>
        </div>
      </div>
    </div>
  );
}
