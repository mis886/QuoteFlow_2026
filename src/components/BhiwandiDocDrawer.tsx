import { useEffect, useState } from 'react';
import { Check, Pause, Play, Undo2, X } from 'lucide-react';
import { doerLabel } from '../lib/utils';
import { fmtDuration } from '../lib/dispatchFlow';
import type { TeamMember } from '../lib/types';
import { lrUrl, stepLabel, type DoFlow } from '../lib/bhiwandiFlow';
import {
  DOC_HAND_PERSONS, DOC_LOCKED_TIP, DOC_MEDIUMS, DOC_RECEIVERS, canActDocStep, canHoldDoc, docClockStart, docStepDoers, docStepError, fmtDocDate,
  lastDocUndoStep, normVehicle, sentThroughText, todayIST,
  type DocItemBase, type DocMedium, type DocStepInput, type DocStepNo, type DocStepRow, type DocStepView,
} from '../lib/bhiwandiDocFlow';
import type { DoLinkInfo } from '../lib/bhiwandiDispatchLink';
import { BhiwandiTimeBar, DoNumberLink, FileLink, SoValue, WhoLine, fmtWhen } from './BhiwandiList';
import { whoName } from '../lib/bhiwandiWho';
import { ConfirmDialog } from './ConfirmDialog';
import { Button } from './ui';

// Side drawer for one DO in Bhiwandi → Documentation (same look as BhiwandiDrawer).
// Steps come from DOC_STEPS (src/lib/bhiwandiDocFlow.ts).

export interface DocItem extends DocItemBase { link?: DoLinkInfo }

const ms = (iso?: string | null) => (iso ? new Date(iso).getTime() : NaN);
const INPUT = 'w-full font-sans text-[13px] text-blk border border-g300 rounded-[4px] h-[34px] px-[9px] outline-none bg-white focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt disabled:bg-g50 max-md:h-11 max-md:text-[16px]';
const LABEL = 'block font-mono text-[9.5px] font-bold tracking-[1px] uppercase text-g500 mb-1';
const Req = () => <span className="text-red-mrt">*</span>;

/** BhiwandiTimeBar reads only d / time / flow.plannedAt / flow.doneAt, which a DocFlow has too. */
// On hold: its own tag with the reason (Outward's says "stock not available").
export const DocTimeBar = ({ item, now }: { item: DocItemBase; now: number }) => item.flow.state === 'hold' && !item.d.deleted
  ? (
    <div className="inline-flex items-start gap-1.5 rounded-[4px] px-2 py-[4px] text-[11px] font-medium max-md:text-[12px] bg-[#EFEDEA] text-[#333]" title={item.flow.hold?.hold_reason || ''}>
      <Pause size={10} className="shrink-0 mt-[2px]" />
      <span className="leading-snug break-words">On hold{item.flow.hold?.hold_reason ? ` · ${item.flow.hold.hold_reason}` : ''}</span>
    </div>
  )
  : <BhiwandiTimeBar item={{ d: item.d, time: item.time, flow: item.flow as unknown as DoFlow }} now={now} />;

/** The DO's LR number (or "View LR"), opening the LR file. */
export const DocLrValue = ({ item }: { item: DocItemBase }) => {
  const files = [{ url: lrUrl(item.lr.filePath), name: 'LR copy' }];
  return item.lr.lrNumber ? <FileLink label={item.lr.lrNumber} files={files} /> : <FileLink label="View LR" files={files} mono={false} />;
};

/** Fresh form values for a step (dates default to today). */
export const blankDocForm = (stepNo: number | null): DocStepInput =>
  stepNo === 1 ? { sentDate: todayIST() } : stepNo === 3 ? { receivedDate: todayIST() } : {};

/**
 * The inputs of one step — drawer and the bulk forms.
 * Step 1: sent date · Step 2: medium + its fields · Step 3: received by + received date
 * (minDate = Step 1's sent date).
 */
export function DocStepForm({ stepNo, value, onChange, disabled, minDate, handPersons = DOC_HAND_PERSONS, mediumLabel = 'Medium' }: {
  stepNo: number; value: DocStepInput; onChange: (v: DocStepInput) => void; disabled?: boolean; minDate?: string | null;
  /** Step 2 In hand names; an empty list = type the name (Inward, sample to the factory). */
  handPersons?: string[];
  /** Step 2 medium label (Inward sample steps: "Sent through"). */
  mediumLabel?: string;
}) {
  const set = (p: Partial<DocStepInput>) => onChange({ ...value, ...p });
  const today = todayIST();
  if (stepNo === 1) {
    return (
      <label className="block">
        <span className={LABEL}>Sent date <Req /></span>
        <input type="date" value={value.sentDate || ''} max={today} disabled={disabled}
          onChange={e => set({ sentDate: e.target.value })} className={`${INPUT} max-w-[180px] max-md:max-w-none`} />
      </label>
    );
  }
  if (stepNo === 2) {
    return (
      <div className="space-y-2">
        <label className="block">
          <span className={LABEL}>{mediumLabel} <Req /></span>
          <select value={value.medium || ''} disabled={disabled} onChange={e => onChange({ medium: (e.target.value || undefined) as DocMedium | undefined })}
            className={`${INPUT} max-w-[220px] max-md:max-w-none`}>
            <option value="">Choose…</option>
            {DOC_MEDIUMS.map(m => <option key={m.key} value={m.key}>{m.label}</option>)}
          </select>
        </label>
        {value.medium === 'courier' && (
          <div className="grid grid-cols-2 gap-2 max-md:grid-cols-1">
            <label className="block">
              <span className={LABEL}>Courier name <Req /></span>
              <input type="text" value={value.courierName || ''} disabled={disabled} maxLength={60} placeholder="e.g. DTDC"
                onChange={e => set({ courierName: e.target.value })} className={INPUT} />
            </label>
            <label className="block">
              <span className={LABEL}>Docket no. <span className="normal-case tracking-normal font-sans font-normal">(optional)</span></span>
              <input type="text" value={value.docketNo || ''} disabled={disabled} maxLength={40} placeholder="Docket number" autoComplete="off" spellCheck={false}
                onChange={e => set({ docketNo: e.target.value })} className={`${INPUT} font-mono`} />
            </label>
          </div>
        )}
        {value.medium === 'porter' && (
          <div className="grid grid-cols-2 gap-2 max-md:grid-cols-1">
            <label className="block">
              <span className={LABEL}>Vehicle number <Req /></span>
              {/* Saved without spaces, in capitals (normVehicle) — shown that way as you type. */}
              <input type="text" value={value.vehicleNumber || ''} disabled={disabled} maxLength={16} placeholder="e.g. MH04AB1234" autoComplete="off" spellCheck={false}
                onChange={e => set({ vehicleNumber: normVehicle(e.target.value) })} className={`${INPUT} font-mono uppercase`} />
            </label>
            <label className="block">
              <span className={LABEL}>Porter name <span className="normal-case tracking-normal font-sans font-normal">(optional)</span></span>
              <input type="text" value={value.porterName || ''} disabled={disabled} maxLength={60}
                onChange={e => set({ porterName: e.target.value })} className={INPUT} />
            </label>
          </div>
        )}
        {value.medium === 'other' && (
          <label className="block">
            <span className={LABEL}>Details <Req /></span>
            <input type="text" value={value.otherDetails || ''} disabled={disabled} maxLength={200} placeholder="How was it sent?"
              onChange={e => set({ otherDetails: e.target.value })} className={INPUT} />
          </label>
        )}
        {value.medium === 'in_hand' && (
          <label className="block">
            <span className={LABEL}>Person <Req /></span>
            {handPersons.length ? (
              <select value={value.handPerson || ''} disabled={disabled} onChange={e => set({ handPerson: e.target.value || undefined })}
                className={`${INPUT} max-w-[260px] max-md:max-w-none`}>
                <option value="">Choose…</option>
                {handPersons.map(p => <option key={p} value={p}>{p}</option>)}
              </select>
            ) : (
              <input type="text" value={value.handPerson || ''} disabled={disabled} maxLength={60} placeholder="Name of the person"
                onChange={e => set({ handPerson: e.target.value })} className={`${INPUT} max-w-[260px] max-md:max-w-none`} />
            )}
          </label>
        )}
      </div>
    );
  }
  return (
    <div className="grid grid-cols-2 gap-2 max-md:grid-cols-1">
      <label className="block">
        <span className={LABEL}>Received by <Req /></span>
        <select value={value.receivedBy || ''} disabled={disabled} onChange={e => set({ receivedBy: e.target.value || undefined })} className={INPUT}>
          <option value="">Choose…</option>
          {DOC_RECEIVERS.map(p => <option key={p} value={p}>{p}</option>)}
        </select>
      </label>
      <label className="block">
        <span className={LABEL}>Received date <Req /></span>
        <input type="date" value={value.receivedDate || ''} min={minDate || undefined} max={today} disabled={disabled}
          onChange={e => set({ receivedDate: e.target.value })} className={INPUT} />
      </label>
    </div>
  );
}

/** 2026-12-25 (user): step names shown in the hold banner and the "done by" note (Steps 1–2). */
const STEP_NAME_IN_TEXT: Partial<Record<number, string>> = { 1: 'LR hard copy sent to office', 2: 'LR sent through' };
/** What was entered on a done step, in words. */
export function docDoneText(stepNo: number, r?: DocStepRow | null): string {
  if (!r) return '';
  if (stepNo === 1) return r.sent_date ? `LR hard copy sent to office on ${fmtDocDate(r.sent_date, true)}` : '';
  if (stepNo === 2) { const t = sentThroughText(r); return t ? `LR sent through ${t}` : ''; }
  return r.received_by ? `Received by ${r.received_by} on ${fmtDocDate(r.received_date, true)}` : '';
}

function StepIcon({ s, late }: { s: DocStepView; late: boolean }) {
  if (s.state === 'done') return <span className={`w-[18px] h-[18px] rounded-full text-white inline-flex items-center justify-center ${late ? 'bg-[#BB0000]' : 'bg-[#107E3E]'}`}><Check size={11} strokeWidth={3} /></span>;
  if (s.state === 'current') return <span className="w-[18px] h-[18px] rounded-full border-[2.5px] border-red-mrt bg-white inline-block" />;
  return <span className="w-[18px] h-[18px] rounded-full border-2 border-g300 bg-white inline-block" />;
}

export function BhiwandiDocDrawer({ item, now, roster, email, busy, error, canRemove, onComplete, onUndo, onRemove, onHold, onResume, onClose }: {
  item: DocItem;
  now: number;
  roster: TeamMember[];
  email: string | null;
  busy: boolean;
  error: string;
  onComplete: (stepNo: DocStepNo, input: DocStepInput) => Promise<boolean>;
  /** Delete = remove from Documentation (admins only, canRemoveFromDocs). */
  canRemove: boolean;
  onUndo: (stepNo: number) => Promise<boolean>;
  onRemove: (reason: string) => Promise<boolean>;
  /** Put on hold (reason required) / Resume — same logins as the steps. */
  onHold: (reason: string) => Promise<boolean>;
  onResume: () => Promise<boolean>;
  onClose: () => void;
}) {
  const { d, flow } = item;
  const [form, setForm] = useState<DocStepInput>(() => blankDocForm(flow.current));
  const [localErr, setLocalErr] = useState('');
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removeReason, setRemoveReason] = useState('');
  const [footerMsg, setFooterMsg] = useState('');
  const [confirmHold, setConfirmHold] = useState(false);
  const [holdReason, setHoldReason] = useState('');
  const [holdErr, setHoldErr] = useState('');
  useEffect(() => { setForm(blankDocForm(flow.current)); setLocalErr(''); setFooterMsg(''); }, [d.key, flow.current, flow.state]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !confirmUndo && !confirmRemove && !confirmHold) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, confirmUndo, confirmRemove, confirmHold]);

  const undoStep = lastDocUndoStep(flow);
  // 2026-12-21 (user): Undo is always shown to the logins that can do the steps; with no
  // done step it only says so (no confirm).
  const canUndo = canActDocStep(email, undoStep?.def.no ?? 1);
  const doUndo = async () => { if (!undoStep) return; await onUndo(undoStep.def.no); setConfirmUndo(false); };
  const onHoldNow = flow.state === 'hold';
  // Past (resumed) holds of this LR cycle, from the rows' hold_history. The hold going on now is in the banner.
  const pastHolds = item.holds;
  const askUndo = () => {
    setFooterMsg('');
    if (onHoldNow) { setFooterMsg('This DO is on hold — press Resume first.'); return; }
    if (!undoStep) { setFooterMsg('Nothing to undo for this DO'); return; }
    setConfirmUndo(true);
  };
  // Hold / Resume: bhiwandi@, mum@, mis@, shishir@ (DOC_HOLD_ACTORS), 2026-12-22.
  const canHold = !!flow.current && canHoldDoc(email) && !d.deleted;
  const doHold = async () => {
    if (!holdReason.trim()) { setHoldErr('Enter the reason for the hold.'); return; }
    if (await onHold(holdReason)) { setConfirmHold(false); setHoldReason(''); }
  };
  const doRemove = async () => { if (await onRemove(removeReason)) { setConfirmRemove(false); setRemoveReason(''); } };
  const sentDate = item.done[1]?.sent_date;

  const click = async (stepNo: DocStepNo) => {
    setLocalErr('');
    const e = docStepError(stepNo, form, sentDate);
    if (e) { setLocalErr(e); return; }
    await onComplete(stepNo, form);
  };

  const btn = 'text-[12.5px] font-semibold rounded-[5px] px-3 py-[9px] transition-colors disabled:opacity-50 max-md:py-[13px] max-md:text-[14px]';
  const through = sentThroughText(item.done[2]);

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-black/20" onClick={onClose} />
      <div className="relative w-full sm:max-w-[520px] h-full bg-white sm:border-l border-g200 shadow-[-8px_0_24px_rgba(0,0,0,0.08)] flex flex-col animate-in slide-in-from-right duration-200">
        <div className="px-4 pt-4 pb-3 border-b border-g200">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <DoNumberLink d={d} className="font-mono text-[14px] font-bold text-red-mrt" />
                <span className="font-mono text-[9px] font-bold tracking-[1.5px] uppercase text-g500">Documentation</span>
                {d.deleted && <span className="text-[10.5px] font-semibold text-g500 bg-g100 rounded px-1.5">DO deleted</span>}
              </div>
              <div className="font-serif text-[19px] text-blk leading-tight mt-0.5 break-words">{d.party}</div>
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 mt-1 text-[11.5px] text-g700 max-md:text-[12.5px]">
                <span>SO <SoValue link={item.link} /></span><span className="text-g400">·</span>
                <span className="inline-flex items-center gap-1">LR No <DocLrValue item={item} /></span>
                {through && <><span className="text-g400">·</span><span>{through}</span></>}
              </div>
            </div>
            <button type="button" onClick={onClose} title="Close" aria-label="Close" className="p-1.5 -m-1 text-g400 hover:text-blk shrink-0 max-md:w-11 max-md:h-11 max-md:flex max-md:items-center max-md:justify-center"><X size={20} /></button>
          </div>
          <div className="mt-2.5"><DocTimeBar item={item} now={now} /></div>
        </div>

        <div className="thick-scroll flex-1 overflow-y-auto">
          <div className="px-4 py-3 grid grid-cols-2 gap-x-4 gap-y-2.5 text-[12px] border-b border-g200 max-md:text-[13px]">
            <div><div className="font-mono text-[8.5px] font-bold uppercase tracking-[1.5px] text-g400 mb-0.5">Transporter</div><div className="text-blk break-words">{d.transporter || '—'}</div></div>
            <div><div className="font-mono text-[8.5px] font-bold uppercase tracking-[1.5px] text-g400 mb-0.5">LR uploaded (Outward)</div><div className="text-blk">{fmtWhen(item.lr.at)}</div></div>
          </div>

          <div className="px-4 py-3">
            {onHoldNow && flow.hold && (
              <div className="mb-2 rounded-[5px] border border-[#E9730C]/40 bg-[#FFF4E5] px-3 py-2 text-[12px] text-blk max-md:text-[13px]">
                <div className="flex items-center gap-1.5 font-semibold text-[#B45309]"><Pause size={12} /> On hold at Step {flow.current}{STEP_NAME_IN_TEXT[flow.current!] ? ` — ${STEP_NAME_IN_TEXT[flow.current!]}` : ''} — TAT paused</div>
                <div className="mt-0.5">“{flow.hold.hold_reason}”</div>
                <WhoLine word="On hold" who={whoName(flow.hold.hold_by, roster)} at={flow.hold.hold_at} />
                <div className="text-[10.5px] text-g500 max-md:text-[12px]">Resume to carry on at the same step</div>
              </div>
            )}
            <div className="font-mono text-[8.5px] font-bold uppercase tracking-[2px] text-red-mrt mb-1">LR hard copy to office</div>
            {flow.steps.map(s => {
              const isNow = s.state === 'current';
              const doneAt = s.row?.done_at;
              const lateBy = s.state === 'done' ? ms(doneAt) - ms(s.plannedAt) : isNow && !onHoldNow ? now - ms(s.plannedAt) : NaN;
              const isLate = !Number.isNaN(lateBy) && lateBy > 0;
              const can = canActDocStep(email, s.def.no);
              const off = busy || !can || d.deleted || onHoldNow;
              const tip = can ? undefined : DOC_LOCKED_TIP;
              const entered = s.state === 'done' ? docDoneText(s.def.no, s.row) : '';
              return (
                <div key={s.def.no} className={`grid grid-cols-[22px_1fr] gap-2.5 py-2.5 border-b border-g100 last:border-b-0 ${isNow ? 'bg-red-lt -mx-4 px-4' : ''}`}>
                  <div className="pt-[2px]"><StepIcon s={s} late={isLate} /></div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[9px] font-bold tracking-[1.5px] text-red-mrt shrink-0">{stepLabel(s.def.no)}</span>
                      <span className={`text-[12.5px] font-semibold ${s.state === 'upcoming' ? 'text-g500' : 'text-blk'}`}>{s.def.title}</span>
                      {s.state !== 'done' && <span className={`ml-auto text-[10px] font-semibold shrink-0 ${isNow ? 'text-red-mrt' : 'text-g400'}`}>{isNow ? 'Current' : 'Waiting'}</span>}
                    </div>
                    <div className="text-[10.5px] text-g400 max-md:text-[12px]">TAT {fmtDuration(s.def.tatHours * 3_600_000)} · from {s.def.no === 1 ? (docClockStart(item.lr.at) !== item.lr.at ? 'Documentation go-live (LR uploaded before it)' : 'the LR upload') : `Step ${s.def.no - 1}`}</div>
                    {(s.state === 'done' || isNow) && (
                      <div className="grid grid-cols-3 gap-2 mt-1 text-[11px] max-md:text-[12px]">
                        <div><div className="font-mono text-[8.5px] uppercase tracking-[1px] text-g400">Planned</div><div className="text-g700">{fmtWhen(s.plannedAt)}</div></div>
                        <div><div className="font-mono text-[8.5px] uppercase tracking-[1px] text-g400">Actual</div><div className="text-g700">{fmtWhen(doneAt)}</div></div>
                        <div><div className="font-mono text-[8.5px] uppercase tracking-[1px] text-g400">Delay</div><div>
                          {Number.isNaN(lateBy) ? <span className="text-g400">—</span>
                            : isLate ? <span className="text-[#9A0000] font-semibold">{s.state === 'done' ? '+' : 'Late '}{fmtDuration(lateBy)}</span>
                            : <span className="text-[#0B5C2A] font-semibold">{s.state === 'done' ? 'On time' : 'In time'}</span>}
                        </div></div>
                      </div>
                    )}
                    {entered && <div className="text-[11.5px] text-blk font-medium mt-1 max-md:text-[12.5px]">{entered}</div>}
                    {/* 2026-12-21: holds / resumes at this step (this LR cycle), then who did the step. */}
                    {pastHolds.filter(h => h.step === s.def.no).map((h, i) => (
                      <div key={`${h.hold_at}${i}`}>
                        <WhoLine word="On hold" who={whoName(h.hold_by, roster)} at={h.hold_at} reason={h.reason} tone="warn" />
                        <WhoLine word="Resumed" who={whoName(h.resumed_by, roster)} at={h.resumed_at} />
                      </div>
                    ))}
                    {s.state === 'done' && <WhoLine word="Done" who={whoName(s.row?.done_by, roster)} at={doneAt} />}
                    {/* 2026-12-22: logins that can't do this step see who does it — no form, no button. */}
                    {isNow && !d.deleted && !can && (
                      <div className="mt-2 text-[11.5px] text-g600 bg-g100 border border-g200 rounded-[4px] px-2.5 py-1.5 max-md:text-[12.5px]">Step {s.def.no}{STEP_NAME_IN_TEXT[s.def.no] ? ` (${STEP_NAME_IN_TEXT[s.def.no]})` : ''} is done by {docStepDoers(s.def.no)}</div>
                    )}
                    {isNow && !d.deleted && can && (
                      <div className="mt-2 space-y-2" title={tip}>
                        <DocStepForm stepNo={s.def.no} value={form} onChange={v => { setForm(v); setLocalErr(''); }} disabled={off} minDate={sentDate} />
                        <div className="flex gap-2">
                          <button type="button" disabled={off} onClick={() => click(s.def.no)} className={`${btn} flex-1 bg-blk text-white hover:bg-dark disabled:cursor-wait`}>{s.def.button}</button>
                        </div>
                        {(localErr || error) && <div className="text-[12px] font-semibold text-[#9A0000]">{localErr || error}</div>}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
            {(localErr || error) && (flow.state === 'done' || d.deleted) && <div className="mt-2 text-[12px] font-semibold text-[#9A0000]">{localErr || error}</div>}
          </div>
        </div>

        {(canUndo || canRemove || canHold) && (
          <div className="px-4 py-2.5 border-t border-g200 bg-g100/40 shrink-0">
            <div className="flex items-center gap-2">
              {canUndo && (
                <button type="button" onClick={askUndo} disabled={busy || d.deleted}
                  title={undoStep ? `Takes back: Step ${undoStep.def.no} ${undoStep.def.title}` : 'Nothing to undo yet'}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-mrt border border-red-mrt/40 rounded-[4px] px-2 py-[3px] hover:bg-red-lt transition-colors disabled:opacity-50 max-md:h-10 max-md:px-3 max-md:text-[13px]">
                  <Undo2 size={11} /> Undo last step
                </button>
              )}
              {canHold && flow.state !== 'done' && (onHoldNow ? (
                <button type="button" onClick={() => { setFooterMsg(''); void onResume(); }} disabled={busy}
                  title={`Carry on at Step ${flow.current} (the time on hold is added to its TAT)`}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0B5C2A] border border-[#107E3E]/50 rounded-[4px] px-2 py-[3px] hover:bg-[#E8F5E9] transition-colors disabled:opacity-50 max-md:h-10 max-md:px-3 max-md:text-[13px]">
                  <Play size={11} /> Resume
                </button>
              ) : (
                <button type="button" onClick={() => { setFooterMsg(''); setHoldReason(''); setHoldErr(''); setConfirmHold(true); }} disabled={busy}
                  title="Put this DO on hold at its current step (TAT paused)"
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#B45309] border border-[#E9730C]/50 rounded-[4px] px-2 py-[3px] hover:bg-[#FFF4E5] transition-colors disabled:opacity-50 max-md:h-10 max-md:px-3 max-md:text-[13px]">
                  <Pause size={11} /> Put on hold
                </button>
              ))}
              {canRemove && (
                <Button size="sm" variant="ghost" className="h-[24px] ml-auto text-red-500 hover:text-red-700 hover:bg-red-50 max-md:h-10 max-md:px-4" disabled={busy}
                  onClick={() => { setRemoveReason(''); setFooterMsg(''); setConfirmRemove(true); }} title="Remove this DO from the Documentation tab only">
                  Delete
                </Button>
              )}
            </div>
            {footerMsg && <div className="text-[11.5px] font-semibold text-g600 mt-1.5">{footerMsg}</div>}
          </div>
        )}
      </div>

      {confirmUndo && undoStep && (
        <ConfirmDialog title={`Undo Step ${undoStep.def.no} — ${undoStep.def.title} for DO ${d.doNumber}?`} confirmLabel="Yes, undo" busy={busy}
          onConfirm={doUndo} onCancel={() => setConfirmUndo(false)}>
          This Documentation step goes back to pending on DO {d.doNumber}{undoStep.row?.done_by ? ` (done by ${doerLabel(undoStep.row.done_by, roster)}, ${fmtWhen(undoStep.row.done_at)})` : ''}.
        </ConfirmDialog>
      )}
      {confirmHold && flow.current && (
        <ConfirmDialog title={`Put DO ${d.doNumber} on hold at Step ${flow.current}?`} confirmLabel="Put on hold" busy={busy}
          onConfirm={() => void doHold()} onCancel={() => setConfirmHold(false)}>
          <p>The TAT timer stops until Resume; it then carries on at the same step.</p>
          <textarea value={holdReason} onChange={e => { setHoldReason(e.target.value); setHoldErr(''); }} rows={2} placeholder="Reason (required)" autoFocus
            className="mt-2 w-full font-sans text-[12.5px] text-blk border border-g300 rounded-[4px] p-[7px_9px] outline-none resize-none bg-white focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt" />
          {(holdErr || error) && <p className="mt-1 text-[12px] font-semibold text-[#9A0000]">{holdErr || error}</p>}
        </ConfirmDialog>
      )}
      {confirmRemove && (
        <ConfirmDialog title={`Remove DO ${d.doNumber} from Documentation?`} confirmLabel="Yes, remove" busy={busy}
          onConfirm={doRemove} onCancel={() => setConfirmRemove(false)}>
          <p>Outward and Dispatch are not affected.</p>
          <textarea value={removeReason} onChange={e => setRemoveReason(e.target.value)} rows={2} placeholder="Reason (optional)"
            className="mt-2 w-full font-sans text-[12.5px] text-blk border border-g300 rounded-[4px] p-[7px_9px] outline-none resize-none bg-white focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt" />
          {error && <p className="mt-1 text-[12px] font-semibold text-[#9A0000]">{error}</p>}
        </ConfirmDialog>
      )}
    </div>
  );
}
