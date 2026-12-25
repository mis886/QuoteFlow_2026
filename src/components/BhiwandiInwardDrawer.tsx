import { useEffect, useState, type ReactNode } from 'react';
import { Check, FileText, Pause, Pencil, Play, Plus, Undo2, X } from 'lucide-react';
import { fmtDuration } from '../lib/dispatchFlow';
import type { TeamMember } from '../lib/types';
import { stepLabel, type DoFlow } from '../lib/bhiwandiFlow';
import {
  DOC_SENT_STEP, INWARD_DOC_STEP_TEXT, FORM_STEP, INWARD_FILES, MAX_LOT_LEN, VEHICLE_STEP, inwardDocDoneText, isFormReopened, inwardLockedTip, canActInwardStep, canAddInward, canHoldInward, fmtInwardDate, handPersonsFor, inwardFileUrl, isPdfPath, inwardStepDef, lastInwardUndoStep, lotEntriesError, materialSummary, normLot, normVehicle, sampleDoneText, sampleStepError, sampleToOfStep, totalBarrels, totalQtyText,
  type InwardItem, type InwardStepView, type LotEntryInput,
} from '../lib/bhiwandiInwardFlow';
import { docStepError, type DocStepInput } from '../lib/bhiwandiDocFlow';
import { DocStepForm, blankDocForm } from './BhiwandiDocDrawer';
import { BhiwandiTimeBar, WhoLine, fmtWhen } from './BhiwandiList';
import { whoName } from '../lib/bhiwandiWho';
import { ConfirmDialog } from './ConfirmDialog';
import { Button } from './ui';

// Side drawer for one inward in Bhiwandi → Inward (same look as the Documentation drawer).
// Steps come from INWARD_STEPS (src/lib/bhiwandiInwardFlow.ts).

const ms = (iso?: string | null) => (iso ? new Date(iso).getTime() : NaN);
let lotKeySeq = 0;
const newLotKey = () => `lot${++lotKeySeq}`;
const INPUT = 'w-full font-sans text-[13px] text-blk border border-g300 rounded-[4px] h-[34px] px-[9px] outline-none bg-white focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt disabled:bg-g50 max-md:h-11 max-md:text-[16px]';
const LABEL = 'block font-mono text-[9.5px] font-bold tracking-[1px] uppercase text-g500 mb-1';

/** Time tag: Form reopened (Step 1 undone, no TAT), On hold (+ reason) or the usual due / late bar. */
export const InwardTimeBar = ({ item, now }: { item: InwardItem; now: number }) => isFormReopened(item.flow)
  ? (
    <div className="inline-flex items-center gap-1.5 rounded-[4px] px-2 py-[4px] text-[11px] font-medium max-md:text-[12px] bg-[#FFF4E5] text-[#B45309]">
      <Pencil size={10} className="shrink-0" />
      <span className="leading-snug">Form reopened · edit & submit</span>
    </div>
  )
  : item.flow.state === 'hold'
  ? (
    <div className="inline-flex items-start gap-1.5 rounded-[4px] px-2 py-[4px] text-[11px] font-medium max-md:text-[12px] bg-[#EFEDEA] text-[#333]" title={item.flow.hold?.hold_reason || ''}>
      <Pause size={10} className="shrink-0 mt-[2px]" />
      <span className="leading-snug break-words">On hold{item.flow.hold?.hold_reason ? ` · ${item.flow.hold.hold_reason}` : ` · ${inwardStepDef(item.flow.current!).noText ?? ''}`}</span>
    </div>
  )
  // BhiwandiTimeBar reads only d.deleted / time / flow.plannedAt / flow.doneAt.
  : <BhiwandiTimeBar item={{ d: { deleted: false } as any, time: item.time, flow: item.flow as unknown as DoFlow }} now={now} />;

function StepIcon({ s, late }: { s: InwardStepView; late: boolean }) {
  if (s.state === 'done') return <span className={`w-[18px] h-[18px] rounded-full text-white inline-flex items-center justify-center ${late ? 'bg-[#BB0000]' : 'bg-[#107E3E]'}`}><Check size={11} strokeWidth={3} /></span>;
  if (s.state === 'current') return <span className="w-[18px] h-[18px] rounded-full border-[2.5px] border-red-mrt bg-white inline-block" />;
  return <span className="w-[18px] h-[18px] rounded-full border-2 border-g300 bg-white inline-block" />;
}

const Field = ({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) => (
  <div className={wide ? 'col-span-2' : ''}>
    <div className="font-mono text-[8.5px] font-bold uppercase tracking-[1.5px] text-g400 mb-0.5">{label}</div>
    <div className="text-blk break-words">{children}</div>
  </div>
);

export function BhiwandiInwardDrawer({ item, now, roster, email, busy, error, canDelete, onVehicle, onLots, onSample, onDocStep, onHold, onResume, onUndo, onDelete, onEdit, onClose }: {
  item: InwardItem;
  now: number;
  roster: TeamMember[];
  email: string | null;
  busy: boolean;
  error: string;
  canDelete: boolean;
  onVehicle: (answer: 'yes' | 'no', o: { vehicleNumber?: string; reason?: string }) => Promise<boolean>;
  /** Step 3: product + lot rows (one product may have several lots) + remark. */
  onLots: (entries: LotEntryInput[], remark: string) => Promise<boolean>;
  /** Steps 4–5 (office / factory sample): Yes with the form, or No → on hold. */
  onSample: (stepNo: number, answer: 'yes' | 'no', o: { input?: DocStepInput; reason?: string }) => Promise<boolean>;
  /** Steps 6–8 (Documentation copies): the step's form → Done. */
  onDocStep: (stepNo: number, input: DocStepInput) => Promise<boolean>;
  /** Steps 6–8: "Put on hold" (reason required). */
  onHold: (reason: string) => Promise<boolean>;
  onResume: () => Promise<boolean>;
  onUndo: (stepNo: number) => Promise<boolean>;
  onDelete: (reason: string) => Promise<boolean>;
  onEdit: () => void;
  onClose: () => void;
}) {
  const { e, flow } = item;
  const [vehicle, setVehicle] = useState('');
  /** Step 3 table: one row per product (seq order) to start; "+ Add lot" adds more. key = React key only. */
  const lotStartRows = () => e.lines.map(l => ({ key: newLotKey(), lineId: l.id ?? '', lot: '' }));
  const [lots, setLots] = useState<(LotEntryInput & { key: string })[]>(lotStartRows);
  const [lotRemark, setLotRemark] = useState('');
  const [lotTried, setLotTried] = useState(false);
  /** Steps 4–5: sent date (today at first), then sent through + its fields (the Documentation form). */
  const [sample, setSample] = useState<DocStepInput>(() => blankDocForm(1));
  /** Steps 6–8: the Documentation step's form (dates default to today, as there). */
  const docStepOf = (n: number | null) => (n ? inwardStepDef(n)?.docStep ?? null : null);
  const [docForm, setDocForm] = useState<DocStepInput>(() => blankDocForm(docStepOf(flow.current)));
  const [confirmHold, setConfirmHold] = useState(false);
  const [holdReason, setHoldReason] = useState('');
  const [holdErr, setHoldErr] = useState('');
  const [localErr, setLocalErr] = useState('');
  const [footerMsg, setFooterMsg] = useState('');
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [confirmNo, setConfirmNo] = useState(false);
  const [noReason, setNoReason] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteReason, setDeleteReason] = useState('');
  useEffect(() => { setVehicle(''); setLots(lotStartRows()); setLotRemark(''); setLotTried(false); setSample(blankDocForm(1)); setDocForm(blankDocForm(docStepOf(flow.current))); setLocalErr(''); setFooterMsg(''); }, [e.id, flow.current, flow.state]);
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape' && !confirmUndo && !confirmNo && !confirmDelete && !confirmHold) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, confirmUndo, confirmNo, confirmDelete, confirmHold]);

  const onHoldNow = flow.state === 'hold';
  const undoStep = lastInwardUndoStep(flow);
  const canUndo = canActInwardStep(email, undoStep?.def.no ?? VEHICLE_STEP);
  const canResume = onHoldNow && canHoldInward(email, flow.current);
  // Steps 6–8 (Documentation copies): a separate "Put on hold" button, as in Documentation.
  const canHold = flow.state === 'open' && !!flow.current && inwardStepDef(flow.current).kind === 'doc' && canHoldInward(email, flow.current);
  const doHold = async () => {
    if (!holdReason.trim()) { setHoldErr('Enter the reason for the hold.'); return; }
    if (await onHold(holdReason)) { setConfirmHold(false); setHoldReason(''); }
  };
  /** Step 6's sent date — Step 8's received date can't be before it. */
  const docSentDate = flow.steps.find(s => s.def.no === DOC_SENT_STEP && s.state === 'done')?.row?.sent_date ?? null;
  const saveDocStep = async (stepNo: number) => {
    const n = docStepOf(stepNo);
    if (!n) return;
    const err = docStepError(n, docForm, docSentDate);
    setLocalErr(err);
    if (!err) await onDocStep(stepNo, docForm);
  };
  /** Step 1 undone: "Edit form" (the same page, onEdit) instead of "Edit details". */
  const reopened = isFormReopened(flow);
  const canEdit = item.editable && canAddInward(email) && !reopened;
  const askUndo = () => {
    setFooterMsg('');
    if (onHoldNow) { setFooterMsg('This inward is on hold — press Resume first.'); return; }
    if (!undoStep) { setFooterMsg('Nothing to undo for this inward'); return; }
    setConfirmUndo(true);
  };
  const doUndo = async () => { if (!undoStep) return; await onUndo(undoStep.def.no); setConfirmUndo(false); };
  const doDelete = async () => { if (await onDelete(deleteReason)) { setConfirmDelete(false); setDeleteReason(''); } };
  const needVehicle = !e.vehicle_number;
  /** Product name in the Step 3 dropdown / done view — "(line N)" added only when two lines share a name. */
  const productLabel = (l: { seq: number; material_name: string }) =>
    e.lines.filter(x => x.material_name === l.material_name).length > 1 ? `${l.material_name} (line ${l.seq})` : l.material_name;
  const yes = async () => {
    setLocalErr('');
    const v = normVehicle(vehicle);
    if (needVehicle && !v) { setLocalErr('Enter the vehicle number.'); return; }
    if (needVehicle && !/^[A-Z0-9]{4,12}$/.test(v)) { setLocalErr('Vehicle number: letters and digits only, e.g. MH04AB1234.'); return; }
    await onVehicle('yes', { vehicleNumber: needVehicle ? v : undefined });
  };
  const saveLots = async () => {
    setLocalErr('');
    setLotTried(true);
    const err = lotEntriesError(e.lines, lots);
    if (err) { setLocalErr(err); return; }
    await onLots(lots.map(({ lineId, lot }) => ({ lineId, lot })), lotRemark);
  };
  /** Where the current sample step sends it (Step 4 office / Step 5 factory) — the In hand names depend on it. */
  const goingTo = flow.current ? sampleToOfStep(flow.current) : null;
  const sampleYes = async () => {
    if (!goingTo || !flow.current) return;
    const err = sampleStepError(goingTo, sample);
    setLocalErr(err);
    if (!err) await onSample(flow.current, 'yes', { input: sample });
  };
  /** The current step's "No" (Step 2 vehicle / Step 4–5 sample) → on hold. */
  const noStep = flow.current ? inwardStepDef(flow.current) : null;
  const doNo = async () => {
    const ok = noStep?.kind === 'sample' ? await onSample(noStep.no, 'no', { reason: noReason }) : await onVehicle('no', { reason: noReason });
    if (ok) { setConfirmNo(false); setNoReason(''); }
  };

  const btn = 'text-[12.5px] font-semibold rounded-[5px] px-3 py-[9px] transition-colors disabled:opacity-50 max-md:py-[13px] max-md:text-[14px]';

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-black/20" onClick={onClose} />
      <div className="relative w-full sm:max-w-[520px] h-full bg-white sm:border-l border-g200 shadow-[-8px_0_24px_rgba(0,0,0,0.08)] flex flex-col animate-in slide-in-from-right duration-200">
        <div className="px-4 pt-4 pb-3 border-b border-g200">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-mono text-[14px] font-bold text-red-mrt">{e.inward_no}</span>
                <span className="font-mono text-[9px] font-bold tracking-[1.5px] uppercase text-g500">Inward</span>
              </div>
              <div className="font-serif text-[19px] text-blk leading-tight mt-0.5 break-words">{materialSummary(e.lines)}</div>
              <div className="text-[11.5px] text-g700 mt-1 max-md:text-[12.5px]">{e.warehouse} · from {e.party_name}</div>
            </div>
            <button type="button" onClick={onClose} title="Close" aria-label="Close" className="p-1.5 -m-1 text-g400 hover:text-blk shrink-0 max-md:w-11 max-md:h-11 max-md:flex max-md:items-center max-md:justify-center"><X size={20} /></button>
          </div>
          <div className="mt-2.5"><InwardTimeBar item={item} now={now} /></div>
        </div>

        <div className="thick-scroll flex-1 overflow-y-auto">
          <div className="px-4 py-3 grid grid-cols-2 gap-x-4 gap-y-2.5 text-[12px] border-b border-g200 max-md:text-[13px]">
            <Field label="Warehouse">{e.warehouse}</Field>
            <Field label="Party name">{e.party_name}</Field>
            <Field label="Invoice no">
              <a href={inwardFileUrl(e.invoice_file)} target="_blank" rel="noreferrer" className="font-mono text-[#2563EB] hover:underline">{e.invoice_no}</a>
            </Field>
            <Field label="Invoice date">{fmtInwardDate(e.invoice_date)}</Field>
            <Field label="Vehicle no"><span className="font-mono">{item.vehicle || '—'}</span></Field>
            <div className="col-span-2">
              <div className="font-mono text-[8.5px] font-bold uppercase tracking-[1.5px] text-g400 mb-1">Products</div>
              <div className="overflow-x-auto border border-g200 rounded-[4px]">
                <table className="w-full border-collapse text-[11.5px] max-md:text-[12.5px]">
                  <thead>
                    <tr className="bg-g100 text-left font-mono text-[8.5px] font-bold uppercase tracking-[1px] text-g500">
                      <th className="px-2 py-1.5">#</th><th className="px-2 py-1.5">Material</th><th className="px-2 py-1.5 text-right">Qty</th>
                      <th className="px-2 py-1.5">Packing</th><th className="px-2 py-1.5 text-right">Total Qty</th><th className="px-2 py-1.5">Packing Type</th>
                    </tr>
                  </thead>
                  <tbody>
                    {e.lines.map(l => (
                      <tr key={l.seq} className="border-t border-g100 align-top">
                        <td className="px-2 py-1.5 font-mono text-g500">{l.seq}</td>
                        <td className="px-2 py-1.5 text-blk break-words">{l.material_name}
                          {!!item.lots.get(l.seq)?.length && <div className="font-mono text-[10.5px] text-g500 break-words max-md:text-[12px]">Lot {item.lots.get(l.seq)!.join(', ')}</div>}
                        </td>
                        <td className="px-2 py-1.5 text-right">{l.quantity}</td>
                        <td className="px-2 py-1.5">{l.packing}</td>
                        <td className="px-2 py-1.5 text-right whitespace-nowrap">{l.total_qty} {l.mou}</td>
                        <td className="px-2 py-1.5">{l.packing_type}</td>
                      </tr>
                    ))}
                  </tbody>
                  {e.lines.length > 1 && (
                    <tfoot>
                      <tr className="border-t border-g200 font-semibold">
                        <td className="px-2 py-1.5" colSpan={2}>Total</td>
                        <td className="px-2 py-1.5 text-right">{totalBarrels(e.lines)}</td>
                        <td />
                        <td className="px-2 py-1.5 text-right whitespace-nowrap" colSpan={2}>{totalQtyText(e.lines).detail}</td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            </div>
            {e.remark && <Field label="Remark" wide>{e.remark}</Field>}
            <div className="col-span-2">
              <div className="font-mono text-[8.5px] font-bold uppercase tracking-[1.5px] text-g400 mb-1">Documents</div>
              <div className="flex flex-wrap gap-2">
                {INWARD_FILES.map(d => {
                  const path = e[d.key];
                  if (!path) return d.required ? null : (
                    <div key={d.key} className="w-[96px] h-[86px] rounded-[5px] border border-dashed border-g300 flex items-center justify-center text-center text-[10.5px] text-g400 px-1">No {d.label}</div>
                  );
                  const url = inwardFileUrl(path);
                  return (
                    <a key={d.key} href={url} target="_blank" rel="noreferrer" title={`Open ${d.label}`}
                      className="w-[96px] rounded-[5px] border border-g200 bg-white hover:border-red-mrt overflow-hidden flex flex-col">
                      {isPdfPath(path)
                        ? <div className="h-[62px] flex items-center justify-center bg-g100 text-g600"><FileText size={24} /></div>
                        : <img src={url} alt={d.label} loading="lazy" className="h-[62px] w-full object-cover bg-g100" />}
                      <div className="px-1.5 py-1 text-[10px] leading-tight text-g700 truncate">{d.label}</div>
                    </a>
                  );
                })}
              </div>
            </div>
            <div className="col-span-2 text-[10.5px] text-g500 max-md:text-[12px]">
              <WhoLine word="Created" who={whoName(e.created_by, roster)} at={e.created_at} />
              {e.updated_at && <WhoLine word="Edited" who={whoName(e.updated_by, roster)} at={e.updated_at} />}
            </div>
            {canEdit && (
              <div className="col-span-2">
                <button type="button" onClick={onEdit} disabled={busy}
                  className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-g700 border border-g300 rounded-[4px] px-2.5 py-[4px] hover:bg-g100 disabled:opacity-50 max-md:h-10 max-md:px-3 max-md:text-[13px]">
                  <Pencil size={11} /> Edit details
                </button>
                <span className="ml-2 text-[10.5px] text-g400 max-md:text-[12px]">until Step {VEHICLE_STEP} is done</span>
              </div>
            )}
          </div>

          <div className="px-4 py-3">
            {onHoldNow && flow.hold && (
              <div className="mb-2 rounded-[5px] border border-[#E9730C]/40 bg-[#FFF4E5] px-3 py-2 text-[12px] text-blk max-md:text-[13px]">
                <div className="flex items-center gap-1.5 font-semibold text-[#B45309]"><Pause size={12} /> On hold at Step {flow.current}{noStep?.noText ? ` — ${noStep.noText}` : noStep && INWARD_DOC_STEP_TEXT[noStep.no] ? ` — ${INWARD_DOC_STEP_TEXT[noStep.no]}` : ''} · TAT paused</div>
                {flow.hold.hold_reason && <div className="mt-0.5">“{flow.hold.hold_reason}”</div>}
                <WhoLine word="On hold" who={whoName(flow.hold.hold_by, roster)} at={flow.hold.hold_at} />
                {canResume ? (
                  <button type="button" onClick={() => void onResume()} disabled={busy}
                    className={`${btn} mt-2 w-full inline-flex items-center justify-center gap-1.5 bg-[#107E3E] text-white hover:bg-[#0B5C2A]`}>
                    <Play size={13} /> Resume — ask Step {flow.current} again
                  </button>
                ) : <div className="text-[10.5px] text-g500 max-md:text-[12px]">Resume to carry on at the same step</div>}
                {error && <div className="mt-1 text-[12px] font-semibold text-[#9A0000]">{error}</div>}
              </div>
            )}
            <div className="font-mono text-[8.5px] font-bold uppercase tracking-[2px] text-red-mrt mb-1">Inward steps</div>
            {flow.steps.map(s => {
              const isNow = s.state === 'current';
              const doneAt = s.row?.done_at;
              const lateBy = s.state === 'done' ? ms(doneAt) - ms(s.plannedAt) : isNow && !onHoldNow ? now - ms(s.plannedAt) : NaN;
              const isLate = !Number.isNaN(lateBy) && lateBy > 0;
              const can = canActInwardStep(email, s.def.no);
              const off = busy || !can || onHoldNow;
              return (
                <div key={s.def.no} className={`grid grid-cols-[22px_1fr] gap-2.5 py-2.5 border-b border-g100 last:border-b-0 ${isNow ? 'bg-red-lt -mx-4 px-4' : ''}`}>
                  <div className="pt-[2px]"><StepIcon s={s} late={isLate} /></div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[9px] font-bold tracking-[1.5px] text-red-mrt shrink-0">{stepLabel(s.def.no)}</span>
                      <span className={`text-[12.5px] font-semibold ${s.state === 'upcoming' ? 'text-g500' : 'text-blk'}`}>
                        {isNow && s.def.kind === 'form' ? 'Inward form — reopened for editing' : s.def.title}
                      </span>
                      {s.state !== 'done' && <span className={`ml-auto text-[10px] font-semibold shrink-0 ${isNow ? 'text-red-mrt' : 'text-g400'}`}>{isNow ? (onHoldNow ? 'On hold' : 'Current') : 'Waiting'}</span>}
                    </div>
                    {s.def.kind !== 'form' && <div className="text-[10.5px] text-g400 max-md:text-[12px]">TAT {fmtDuration(s.def.tatHours * 3_600_000)} · from Step {s.def.no - 1}</div>}
                    {s.def.kind !== 'form' && (s.state === 'done' || isNow) && (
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
                    {s.state === 'done' && s.def.no === VEHICLE_STEP && <div className="text-[11.5px] text-blk font-medium mt-1 max-md:text-[12.5px]">Yes — vehicle arrived{item.vehicle ? ` (${item.vehicle})` : ''}</div>}
                    {s.state === 'done' && s.def.kind === 'lots' && (
                      <div className="text-[11.5px] text-blk mt-1 space-y-0.5 max-md:text-[12.5px]">
                        {/* Each product with its lot number(s) — old single-lot rows read the same way (lotsOf). */}
                        {e.lines.filter(l => item.lots.get(l.seq)?.length).map(l => (
                          <div key={l.seq} className="break-words">{productLabel(l)} — Lot <span className="font-mono font-semibold">{item.lots.get(l.seq)!.join(', ')}</span></div>
                        ))}
                        {s.row?.remark && <div className="text-g600 break-words whitespace-pre-wrap">Remark: {s.row.remark}</div>}
                      </div>
                    )}
                    {s.state === 'done' && s.def.kind === 'sample' && s.row && <div className="text-[11.5px] text-blk font-medium mt-1 break-words max-md:text-[12.5px]">Yes — sent {sampleDoneText(s.row)}</div>}
                    {s.state === 'done' && s.def.kind === 'doc' && s.def.docStep && inwardDocDoneText(s.def.docStep, s.row) && (
                      <div className="text-[11.5px] text-blk font-medium mt-1 break-words max-md:text-[12.5px]">{inwardDocDoneText(s.def.docStep, s.row)}</div>
                    )}
                    {item.holds.filter(h => h.step === s.def.no).map((h, i) => (
                      <div key={`${h.hold_at}${i}`}>
                        <WhoLine word="No — on hold" who={whoName(h.hold_by, roster)} at={h.hold_at} reason={h.reason} tone="warn" />
                        <WhoLine word="Resumed" who={whoName(h.resumed_by, roster)} at={h.resumed_at} />
                      </div>
                    ))}
                    {/* Step 1: a stored row (id) = the form was reopened and submitted again. */}
                    {s.state === 'done' && <WhoLine word={s.def.kind === 'form' ? (s.row?.id ? 'Re-submitted' : 'Filled') : 'Done'} who={whoName(s.row?.done_by, roster)} at={doneAt} />}
                    {isNow && !onHoldNow && can && s.def.kind === 'form' && (
                      <div className="mt-2 space-y-1.5">
                        <div className="text-[11.5px] text-g600 max-md:text-[12.5px]">Inward No, products and documents are kept. Steps 2 onwards wait until the form is submitted again.</div>
                        <button type="button" disabled={busy || !canAddInward(email)} onClick={onEdit} className={`${btn} w-full inline-flex items-center justify-center gap-1.5 bg-blk text-white hover:bg-dark`}>
                          <Pencil size={13} /> Edit form
                        </button>
                        {error && <div className="text-[12px] font-semibold text-[#9A0000]">{error}</div>}
                      </div>
                    )}
                    {isNow && !onHoldNow && !can && (
                      <div className="mt-2 text-[11.5px] text-g600 bg-g100 border border-g200 rounded-[4px] px-2.5 py-1.5 max-md:text-[12.5px]">{inwardLockedTip(s.def.no)}</div>
                    )}
                    {isNow && !onHoldNow && can && s.def.kind === 'doc' && s.def.docStep && (
                      <div className="mt-2 space-y-2">
                        <DocStepForm stepNo={s.def.docStep} value={docForm} onChange={v => { setDocForm(v); setLocalErr(''); }} disabled={off} minDate={docSentDate} />
                        <button type="button" disabled={off} onClick={() => void saveDocStep(s.def.no)} className={`${btn} w-full bg-blk text-white hover:bg-dark disabled:cursor-wait`}>Done</button>
                        {(localErr || error) && <div className="text-[12px] font-semibold text-[#9A0000]">{localErr || error}</div>}
                      </div>
                    )}
                    {isNow && !onHoldNow && can && s.def.kind === 'yes_no' && (
                      <div className="mt-2 space-y-2">
                        {needVehicle && (
                          <label className="block">
                            <span className={LABEL}>Vehicle number <span className="text-red-mrt">*</span> <span className="normal-case tracking-normal font-sans font-normal">(needed for Yes)</span></span>
                            <input type="text" value={vehicle} disabled={off} maxLength={16} placeholder="e.g. MH04AB1234" autoComplete="off" spellCheck={false}
                              onChange={ev => { setVehicle(normVehicle(ev.target.value)); setLocalErr(''); }} className={`${INPUT} font-mono uppercase max-w-[220px] max-md:max-w-none`} />
                          </label>
                        )}
                        <div className="flex gap-2">
                          <button type="button" disabled={off} onClick={() => void yes()} className={`${btn} flex-1 bg-blk text-white hover:bg-dark`}>Yes — arrived</button>
                          <button type="button" disabled={off} onClick={() => { setNoReason(''); setConfirmNo(true); }} className={`${btn} flex-1 border border-[#E9730C]/60 text-[#B45309] hover:bg-[#FFF4E5]`}>No — put on hold</button>
                        </div>
                        {(localErr || error) && <div className="text-[12px] font-semibold text-[#9A0000]">{localErr || error}</div>}
                      </div>
                    )}
                    {isNow && !onHoldNow && can && s.def.kind === 'lots' && (
                      <div className="mt-2 space-y-2">
                        <div className="border border-g200 rounded-[4px] overflow-hidden">
                          <div className="grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_32px] gap-2 px-2 py-1.5 bg-g100 font-mono text-[8.5px] font-bold uppercase tracking-[1px] text-g500 max-md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_40px]">
                            <div>Product name <span className="text-red-mrt">*</span></div><div>{e.warehouse} lot number <span className="text-red-mrt">*</span></div><div />
                          </div>
                          {lots.map((r, i) => (
                            <div key={r.key} className="grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_32px] gap-2 px-2 py-1.5 border-t border-g100 items-center max-md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_40px]">
                              <select value={r.lineId} disabled={off} aria-label={`Row ${i + 1} product`}
                                onChange={ev => { const v = ev.target.value; setLots(p => p.map(x => x.key === r.key ? { ...x, lineId: v } : x)); setLocalErr(''); }}
                                className={`${INPUT} px-[6px] ${lotTried && !r.lineId ? 'border-red-mrt' : ''}`}>
                                <option value="">Choose…</option>
                                {e.lines.map(l => <option key={l.seq} value={l.id ?? ''}>{productLabel(l)}</option>)}
                              </select>
                              <input type="text" value={r.lot} disabled={off} maxLength={MAX_LOT_LEN} placeholder="Lot no." autoComplete="off" spellCheck={false} aria-label={`Row ${i + 1} lot number`}
                                onChange={ev => { const v = ev.target.value; setLots(p => p.map(x => x.key === r.key ? { ...x, lot: v } : x)); setLocalErr(''); }}
                                className={`${INPUT} font-mono uppercase placeholder:normal-case ${lotTried && !normLot(r.lot) ? 'border-red-mrt' : ''}`} />
                              <button type="button" disabled={off || lots.length === 1} title={lots.length === 1 ? 'At least one row' : 'Remove this row'} aria-label={`Remove row ${i + 1}`}
                                onClick={() => { setLots(p => p.filter(x => x.key !== r.key)); setLocalErr(''); }}
                                className="h-[30px] w-[30px] inline-flex items-center justify-center rounded-[4px] text-g400 hover:text-red-mrt hover:bg-red-lt disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-g400 max-md:h-10 max-md:w-10">
                                <X size={14} />
                              </button>
                            </div>
                          ))}
                        </div>
                        <button type="button" disabled={off} onClick={() => { setLots(p => [...p, { key: newLotKey(), lineId: e.lines.length === 1 ? e.lines[0].id ?? '' : '', lot: '' }]); setLocalErr(''); }}
                          className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-g700 border border-g300 rounded-[4px] px-2.5 py-[4px] hover:bg-g100 disabled:opacity-50 max-md:h-10 max-md:px-3 max-md:text-[13px]">
                          <Plus size={12} /> Add lot
                        </button>
                        <label className="block">
                          <span className={LABEL}>Remark</span>
                          <textarea value={lotRemark} disabled={off} rows={2} maxLength={500} onChange={ev => setLotRemark(ev.target.value)}
                            className={`${INPUT} h-auto py-[7px] resize-none max-md:h-auto`} />
                        </label>
                        <button type="button" disabled={off} onClick={() => void saveLots()} className={`${btn} w-full bg-blk text-white hover:bg-dark`}>Save lot numbers</button>
                        {(localErr || error) && <div className="text-[12px] font-semibold text-[#9A0000]">{localErr || error}</div>}
                      </div>
                    )}
                    {isNow && !onHoldNow && can && s.def.kind === 'sample' && goingTo && (
                      <div className="mt-2 space-y-2">
                        <DocStepForm stepNo={1} value={sample} onChange={v => { setSample(v); setLocalErr(''); }} disabled={off} />
                        {/* The medium picker replaces the whole value — keep the sent date. */}
                        <DocStepForm stepNo={2} mediumLabel="Sent through" handPersons={handPersonsFor(goingTo)} value={sample}
                          onChange={v => { setSample({ ...v, sentDate: sample.sentDate }); setLocalErr(''); }} disabled={off} />
                        <div className="flex gap-2">
                          <button type="button" disabled={off} onClick={() => void sampleYes()} className={`${btn} flex-1 bg-blk text-white hover:bg-dark`}>Yes — sent</button>
                          <button type="button" disabled={off} onClick={() => { setNoReason(''); setConfirmNo(true); }} className={`${btn} flex-1 border border-[#E9730C]/60 text-[#B45309] hover:bg-[#FFF4E5]`}>No — put on hold</button>
                        </div>
                        {(localErr || error) && <div className="text-[12px] font-semibold text-[#9A0000]">{localErr || error}</div>}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
            {error && flow.state === 'done' && <div className="mt-2 text-[12px] font-semibold text-[#9A0000]">{error}</div>}
          </div>
        </div>

        {(canUndo || canDelete || canHold) && (
          <div className="px-4 py-2.5 border-t border-g200 bg-g100/40 shrink-0">
            <div className="flex items-center gap-2">
              {canUndo && (
                <button type="button" onClick={askUndo} disabled={busy}
                  title={undoStep ? `Takes back: Step ${undoStep.def.no} ${undoStep.def.title}` : 'Nothing to undo yet'}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-mrt border border-red-mrt/40 rounded-[4px] px-2 py-[3px] hover:bg-red-lt transition-colors disabled:opacity-50 max-md:h-10 max-md:px-3 max-md:text-[13px]">
                  <Undo2 size={11} /> Undo last step
                </button>
              )}
              {canHold && (
                <button type="button" onClick={() => { setFooterMsg(''); setHoldReason(''); setHoldErr(''); setConfirmHold(true); }} disabled={busy}
                  title="Put this inward on hold at its current step (TAT paused)"
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#B45309] border border-[#E9730C]/50 rounded-[4px] px-2 py-[3px] hover:bg-[#FFF4E5] transition-colors disabled:opacity-50 max-md:h-10 max-md:px-3 max-md:text-[13px]">
                  <Pause size={11} /> Put on hold
                </button>
              )}
              {canDelete && (
                <Button size="sm" variant="ghost" className="h-[24px] ml-auto text-red-500 hover:text-red-700 hover:bg-red-50 max-md:h-10 max-md:px-4" disabled={busy}
                  onClick={() => { setDeleteReason(''); setFooterMsg(''); setConfirmDelete(true); }} title="Delete this inward (admins)">
                  Delete
                </Button>
              )}
            </div>
            {footerMsg && <div className="text-[11.5px] font-semibold text-g600 mt-1.5">{footerMsg}</div>}
          </div>
        )}
      </div>

      {confirmUndo && undoStep && (
        <ConfirmDialog title={`Undo Step ${undoStep.def.no} — ${undoStep.def.title} for ${e.inward_no}?`} confirmLabel="Yes, undo" busy={busy}
          onConfirm={doUndo} onCancel={() => setConfirmUndo(false)}>
          {undoStep.def.no === FORM_STEP
            ? <>The inward form reopens for editing{undoStep.row?.done_by ? ` (filled by ${whoName(undoStep.row.done_by, roster)}, ${fmtWhen(undoStep.row.done_at)})` : ''}.
                Nothing is deleted: {e.inward_no}, its products and documents stay. Steps 2 onwards wait until the form is submitted again; Step 2’s TAT then starts from that submit.</>
            : <>This step goes back to pending{undoStep.row?.done_by ? ` (done by ${whoName(undoStep.row.done_by, roster)}, ${fmtWhen(undoStep.row.done_at)})` : ''}.
                {undoStep.def.no === VEHICLE_STEP && ' The inward details can be edited again.'}</>}
        </ConfirmDialog>
      )}
      {confirmNo && (
        <ConfirmDialog title={`${noStep?.kind === 'sample' ? `Sample not sent to ${sampleToOfStep(noStep.no)}` : 'Vehicle not arrived'} — put ${e.inward_no} on hold?`} confirmLabel="Put on hold" busy={busy}
          onConfirm={() => void doNo()} onCancel={() => setConfirmNo(false)}>
          <p>The TAT timer stops until Resume; Step {flow.current} is then asked again.</p>
          <textarea value={noReason} onChange={ev => setNoReason(ev.target.value)} rows={2} placeholder={`Reason (optional), e.g. ${noStep?.kind === 'sample' ? 'sample not ready' : 'vehicle delayed'}`} autoFocus
            className="mt-2 w-full font-sans text-[12.5px] text-blk border border-g300 rounded-[4px] p-[7px_9px] outline-none resize-none bg-white focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt" />
          {error && <p className="mt-1 text-[12px] font-semibold text-[#9A0000]">{error}</p>}
        </ConfirmDialog>
      )}
      {confirmHold && flow.current && (
        <ConfirmDialog title={`Put ${e.inward_no} on hold at Step ${flow.current}?`} confirmLabel="Put on hold" busy={busy}
          onConfirm={() => void doHold()} onCancel={() => setConfirmHold(false)}>
          <p>The TAT timer stops until Resume; it then carries on at the same step.</p>
          <textarea value={holdReason} onChange={ev => { setHoldReason(ev.target.value); setHoldErr(''); }} rows={2} placeholder="Reason (required)" autoFocus
            className="mt-2 w-full font-sans text-[12.5px] text-blk border border-g300 rounded-[4px] p-[7px_9px] outline-none resize-none bg-white focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt" />
          {(holdErr || error) && <p className="mt-1 text-[12px] font-semibold text-[#9A0000]">{holdErr || error}</p>}
        </ConfirmDialog>
      )}
      {confirmDelete && (
        <ConfirmDialog title={`Delete inward ${e.inward_no}?`} confirmLabel="Yes, delete" busy={busy}
          onConfirm={doDelete} onCancel={() => setConfirmDelete(false)}>
          <p>It leaves the Inward list. Stock is not affected.</p>
          <textarea value={deleteReason} onChange={ev => setDeleteReason(ev.target.value)} rows={2} placeholder="Reason (optional)"
            className="mt-2 w-full font-sans text-[12.5px] text-blk border border-g300 rounded-[4px] p-[7px_9px] outline-none resize-none bg-white focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt" />
          {error && <p className="mt-1 text-[12px] font-semibold text-[#9A0000]">{error}</p>}
        </ConfirmDialog>
      )}
    </div>
  );
}
