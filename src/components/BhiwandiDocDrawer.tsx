import { useEffect, useState } from 'react';
import { Check, Undo2, X } from 'lucide-react';
import { doerLabel, fmtIST } from '../lib/utils';
import { fmtDuration } from '../lib/dispatchFlow';
import type { TeamMember } from '../lib/types';
import { lrUrl, stepLabel, type DoFlow } from '../lib/bhiwandiFlow';
import {
  DOC_LOCKED_TIP, SENT_BY_LABEL, canActDocStep, docClockStart, courierText, lastDocUndoStep, sendFormError,
  type DocItemBase, type DocStepInput, type DocStepNo, type DocStepView, type SentBy,
} from '../lib/bhiwandiDocFlow';
import type { DoLinkInfo } from '../lib/bhiwandiDispatchLink';
import { BhiwandiTimeBar, DoNumberLink, FileLink, SoValue, fmtWhen } from './BhiwandiList';
import { ConfirmDialog } from './ConfirmDialog';

// Side drawer for one DO in Bhiwandi → Documentation (same look as BhiwandiDrawer).
// Steps come from DOC_STEPS (src/lib/bhiwandiDocFlow.ts).

export interface DocItem extends DocItemBase { link?: DoLinkInfo }

const ms = (iso?: string | null) => (iso ? new Date(iso).getTime() : NaN);
export const todayIST = () => fmtIST(new Date(), 'yyyy-MM-dd');
const fmtDay = (ymd?: string | null) => (ymd ? fmtIST(new Date(`${ymd}T12:00:00+05:30`), 'dd MMM yy') : '—');
const INPUT = 'w-full font-sans text-[13px] text-blk border border-g300 rounded-[4px] h-[34px] px-[9px] outline-none bg-white focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt disabled:bg-g50 max-md:h-11 max-md:text-[16px]';
const LABEL = 'block font-mono text-[9.5px] font-bold tracking-[1px] uppercase text-g500 mb-1';

/** BhiwandiTimeBar reads only d / time / flow.plannedAt / flow.doneAt, which a DocFlow has too. */
export const DocTimeBar = ({ item, now }: { item: DocItemBase; now: number }) =>
  <BhiwandiTimeBar item={{ d: item.d, time: item.time, flow: item.flow as unknown as DoFlow }} now={now} />;

/** The DO's LR number (or "View LR"), opening the LR file. */
export const DocLrValue = ({ item }: { item: DocItemBase }) => {
  const files = [{ url: lrUrl(item.lr.filePath), name: 'LR copy' }];
  return item.lr.lrNumber ? <FileLink label={item.lr.lrNumber} files={files} /> : <FileLink label="View LR" files={files} mono={false} />;
};

/** Step 1 send form — drawer and bulk "Mark sent". Courier name + docket are needed only for Courier. */
export function SendForm({ value, onChange, disabled }: { value: DocStepInput; onChange: (v: DocStepInput) => void; disabled?: boolean }) {
  const set = (p: Partial<DocStepInput>) => onChange({ ...value, ...p });
  return (
    <div className="space-y-2">
      <div>
        <span className={LABEL}>Sent by <span className="text-red-mrt">*</span></span>
        <div className="flex gap-2">
          {(['courier', 'hand'] as SentBy[]).map(s => (
            <label key={s} className={`flex-1 flex items-center gap-2 border rounded-[4px] px-2.5 h-[34px] text-[12.5px] cursor-pointer max-md:h-11 max-md:text-[14px] ${value.sentBy === s ? 'border-red-mrt bg-red-lt' : 'border-g300 bg-white'} ${disabled ? 'opacity-50 pointer-events-none' : ''}`}>
              <input type="radio" name="doc-sent-by" checked={value.sentBy === s} disabled={disabled} onChange={() => set({ sentBy: s })} className="accent-[#BB0000]" />
              {SENT_BY_LABEL[s]}
            </label>
          ))}
        </div>
      </div>
      {value.sentBy === 'courier' && (
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className={LABEL}>Courier name <span className="text-red-mrt">*</span></span>
            <input type="text" value={value.courierName || ''} disabled={disabled} maxLength={60} placeholder="e.g. DTDC"
              onChange={e => set({ courierName: e.target.value })} className={INPUT} />
          </label>
          <label className="block">
            <span className={LABEL}>Docket no. <span className="text-red-mrt">*</span></span>
            <input type="text" value={value.docketNo || ''} disabled={disabled} maxLength={40} placeholder="Docket number" autoComplete="off" spellCheck={false}
              onChange={e => set({ docketNo: e.target.value })} className={`${INPUT} font-mono`} />
          </label>
        </div>
      )}
      <label className="block">
        <span className={LABEL}>Sent date <span className="text-red-mrt">*</span></span>
        <input type="date" value={value.sentDate || ''} max={todayIST()} disabled={disabled}
          onChange={e => set({ sentDate: e.target.value })} className={`${INPUT} max-w-[180px] max-md:max-w-none`} />
      </label>
    </div>
  );
}

function StepIcon({ s, late }: { s: DocStepView; late: boolean }) {
  if (s.state === 'done') return <span className={`w-[18px] h-[18px] rounded-full text-white inline-flex items-center justify-center ${late ? 'bg-[#BB0000]' : 'bg-[#107E3E]'}`}><Check size={11} strokeWidth={3} /></span>;
  if (s.state === 'current') return <span className="w-[18px] h-[18px] rounded-full border-[2.5px] border-red-mrt bg-white inline-block" />;
  return <span className="w-[18px] h-[18px] rounded-full border-2 border-g300 bg-white inline-block" />;
}

export function BhiwandiDocDrawer({ item, now, roster, email, busy, error, onComplete, onUndo, onClose }: {
  item: DocItem;
  now: number;
  roster: TeamMember[];
  email: string | null;
  busy: boolean;
  error: string;
  onComplete: (stepNo: DocStepNo, input: DocStepInput) => Promise<boolean>;
  onUndo: (stepNo: number) => Promise<boolean>;
  onClose: () => void;
}) {
  const { d, flow } = item;
  const [form, setForm] = useState<DocStepInput>({ sentDate: todayIST() });
  const [localErr, setLocalErr] = useState('');
  const [confirmUndo, setConfirmUndo] = useState(false);
  useEffect(() => { setForm({ sentDate: todayIST() }); setLocalErr(''); }, [d.key, flow.current, flow.state]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !confirmUndo) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, confirmUndo]);

  const undoStep = lastDocUndoStep(flow);
  const canUndo = !!undoStep && canActDocStep(email, undoStep.def.no);
  const doUndo = async () => { if (!undoStep) return; await onUndo(undoStep.def.no); setConfirmUndo(false); };

  const click = async (stepNo: DocStepNo) => {
    setLocalErr('');
    if (stepNo === 1) {
      const e = sendFormError(form);
      if (e) { setLocalErr(e); return; }
      await onComplete(1, form);
      return;
    }
    await onComplete(stepNo, { remark: form.remark });
  };

  const btn = 'text-[12.5px] font-semibold rounded-[5px] px-3 py-[9px] transition-colors disabled:opacity-50 max-md:py-[13px] max-md:text-[14px]';
  const sent = courierText(item.sent);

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
                {sent && <><span className="text-g400">·</span><span>{sent}</span></>}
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
            <div className="font-mono text-[8.5px] font-bold uppercase tracking-[2px] text-red-mrt mb-1">LR hard copy to office</div>
            {flow.steps.map(s => {
              const isNow = s.state === 'current';
              const doneAt = s.row?.done_at;
              const lateBy = s.state === 'done' ? ms(doneAt) - ms(s.plannedAt) : isNow ? now - ms(s.plannedAt) : NaN;
              const isLate = !Number.isNaN(lateBy) && lateBy > 0;
              const can = canActDocStep(email, s.def.no);
              const off = busy || !can || d.deleted;
              const tip = can ? undefined : DOC_LOCKED_TIP;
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
                    {s.state === 'done' && s.row?.done_by && <div className="text-[10.5px] text-g500 mt-0.5 max-md:text-[12px]">by {doerLabel(s.row.done_by, roster)}</div>}
                    {s.state === 'done' && s.row?.sent_by && (
                      <div className="text-[11px] text-blk mt-0.5 max-md:text-[12.5px]">
                        {s.row.sent_by === 'hand' ? 'By hand' : <>Courier <b>{s.row.courier_name}</b> · Docket <span className="font-mono font-semibold">{s.row.docket_no}</span></>}
                        {' · '}sent {fmtDay(s.row.sent_date)}
                      </div>
                    )}
                    {s.state === 'done' && s.row?.remark && <div className="text-[11px] text-g700 mt-0.5 max-md:text-[12.5px]">“{s.row.remark}”</div>}
                    {isNow && !d.deleted && (
                      <div className="mt-2 space-y-2" title={tip}>
                        {s.def.fields.includes('sent_by') && <SendForm value={form} onChange={v => { setForm(v); setLocalErr(''); }} disabled={off} />}
                        {s.def.fields.includes('remark') && (
                          <textarea value={form.remark || ''} onChange={e => setForm(f => ({ ...f, remark: e.target.value }))} rows={2} disabled={off} placeholder="Remark (optional)"
                            className="w-full font-sans text-[13px] text-blk border border-g300 rounded-[4px] p-[7px_9px] outline-none resize-none bg-white focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt disabled:bg-g50 max-md:text-[16px]" />
                        )}
                        {s.def.no === 2 && <div className="text-[11px] text-g600">Press when the LR hard copy has reached the office (date and time are saved automatically).</div>}
                        <div className="flex gap-2">
                          <button type="button" disabled={off} onClick={() => click(s.def.no)} className={`${btn} flex-1 bg-blk text-white hover:bg-dark ${can ? 'disabled:cursor-wait' : 'disabled:cursor-not-allowed'}`}>{s.def.button}</button>
                        </div>
                        {(localErr || error) && <div className="text-[12px] font-semibold text-[#9A0000]">{localErr || error}</div>}
                        {!can && <div className="text-[10.5px] text-g500">{DOC_LOCKED_TIP}.</div>}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
            {(localErr || error) && (flow.state === 'done' || d.deleted) && <div className="mt-2 text-[12px] font-semibold text-[#9A0000]">{localErr || error}</div>}
          </div>
        </div>

        {canUndo && (
          <div className="px-4 py-2.5 border-t border-g200 bg-g100/40 flex items-center gap-2 shrink-0">
            <button type="button" onClick={() => setConfirmUndo(true)} disabled={busy || d.deleted}
              title={`Takes back: Step ${undoStep!.def.no} ${undoStep!.def.title}`}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-mrt border border-red-mrt/40 rounded-[4px] px-2 py-[3px] hover:bg-red-lt transition-colors disabled:opacity-50 max-md:h-10 max-md:px-3 max-md:text-[13px]">
              <Undo2 size={11} /> Undo last step
            </button>
          </div>
        )}
      </div>

      {confirmUndo && undoStep && (
        <ConfirmDialog title={`Undo Step ${undoStep.def.no} ${undoStep.def.title}?`} confirmLabel="Yes, undo" busy={busy}
          onConfirm={doUndo} onCancel={() => setConfirmUndo(false)}>
          This Documentation step goes back to pending on DO {d.doNumber}{undoStep.row?.done_by ? ` (done by ${doerLabel(undoStep.row.done_by, roster)}, ${fmtWhen(undoStep.row.done_at)})` : ''}.
        </ConfirmDialog>
      )}
    </div>
  );
}
