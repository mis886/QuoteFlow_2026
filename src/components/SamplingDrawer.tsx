import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Check, Loader2, Undo2, X } from 'lucide-react';
import { fmtIST, doerLabel } from '../lib/utils';
import type { Customer, TeamMember } from '../lib/types';
import {
  SamplingCard, SamplingStepRow, SAMPLING_DONE, S01_STATUS_OPTIONS,
  canClickSamplingStep, fmtDelay, lastDoneStep, samplingColumnLabel, samplingStepDef, samplingStepLoginsText, statusOptionsFor,
  S09_STEP, S09_MANUAL_LABEL, canMarkS09Manually, isS09Auto, s09EmailState,
} from '../lib/samplingFlow';
import type { BoardSample } from './SamplingBoard';

// Right-side drawer of the Sampling FMS board (same look as DispatchDrawer):
// the sheet's data columns, then all 11 steps with What / Who / How / time
// limit / Planned / Actual / Status / Time Delay. The CURRENT step has the
// Status dropdown; the LAST done step has Undo. S03 edits each product's Lot
// no + COA, S08 the Tracking ID (the same columns the New Sample form saves).
// Every write goes through the callbacks (SamplingBoard), which re-check the
// login, the test-mode switch and the saved steps before saving.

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

/** One product line of a sample, as the drawer shows / edits it. */
export interface DrawerProduct { id?: string; name: string; qty: number; unit: string; lotNo: string; coaUrl: string; coaFileName: string; sortOrder: number }

export function drawerProducts(s: BoardSample): DrawerProduct[] {
  const ps = [...(s.sample_products || [])].sort((a, b) => a.sort_order - b.sort_order);
  if (ps.length) return ps.map(p => ({
    id: p.id, name: p.product_name || '', qty: Number(p.quantity) || 0, unit: p.unit, lotNo: p.lot_no || '',
    coaUrl: p.coa_url || '', coaFileName: p.coa_file_name || '', sortOrder: p.sort_order,
  }));
  return [{ name: s.product_name || '', qty: Number(s.quantity) || 0, unit: s.unit, lotNo: s.lot_no || '', coaUrl: s.coa_file || '', coaFileName: '', sortOrder: 1 }];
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

function Info({ label, children, wide }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? 'col-span-2' : undefined}>
      <div className={lbl}>{label}</div>
      <div className="text-blk break-words">{children}</div>
    </div>
  );
}

export function SamplingDrawer({ sample, card, customers, roster, userEmail, busy, onClose, onMark, onMarkS09Manual, onUndo, onSaveLotCoa, onSaveTracking }: {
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
  onSaveLotCoa: (edits: LotCoaEdit[]) => Promise<void>;
  onSaveTracking: (tracking: string) => Promise<void>;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const navigate = useNavigate();
  const products = drawerProducts(sample);
  const s09 = s09EmailState(card.rows, sample.email_sent_at);
  const cust = customerOf(sample, customers);
  const email = (sample.client_email || '').trim() || customerEmail(cust);
  const last = lastDoneStep(card.rows);

  // Status dropdown of the current step.
  const [status, setStatus] = useState('');
  useEffect(() => { setStatus(''); }, [card.column, sample.id]);

  // S03: Lot no + COA per product. S08: Tracking ID.
  const [lots, setLots] = useState<string[]>(() => products.map(p => p.lotNo));
  const [coaFiles, setCoaFiles] = useState<(File | null)[]>(() => products.map(() => null));
  const [tracking, setTracking] = useState(sample.tracking_number || '');
  const productsKey = products.map(p => `${p.id}|${p.lotNo}|${p.coaUrl}`).join(',');
  useEffect(() => { setLots(products.map(p => p.lotNo)); setCoaFiles(products.map(() => null)); }, [productsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setTracking(sample.tracking_number || ''); }, [sample.tracking_number]);
  const lotsChanged = products.some((p, i) => (lots[i] ?? '').trim() !== p.lotNo.trim() || !!coaFiles[i]);
  const trackingChanged = tracking.trim() !== (sample.tracking_number || '').trim();
  const canS03 = canClickSamplingStep(userEmail, 3);
  const canS08 = canClickSamplingStep(userEmail, 8);
  const noProductRows = !(sample.sample_products || []).length;

  const stepRow = (r: SamplingStepRow) => {
    const def = r.def;
    const isCur = r.state === 'current';
    const allowed = canClickSamplingStep(userEmail, def.no);
    const options = statusOptionsFor(def.no);
    const lockedS01 = def.no === 1 && S01_STATUS_OPTIONS.length === 0;
    const delay = r.delayMs === undefined ? '' : fmtDelay(r.delayMs);
    return (
      <div key={def.no} className={`py-2.5 border-b border-g100 last:border-b-0 ${isCur ? 'bg-red-lt -mx-4 px-4' : ''}`}>
        <div className="flex items-center gap-2">
          {r.state === 'done'
            ? <span className={`w-[18px] h-[18px] rounded-full text-white inline-flex items-center justify-center shrink-0 ${r.late ? 'bg-[#BB0000]' : 'bg-[#107E3E]'}`}><Check size={11} strokeWidth={3} /></span>
            : <span className={`w-[18px] h-[18px] rounded-full inline-block shrink-0 ${isCur ? 'border-[2.5px] border-red-mrt bg-white' : 'border-2 border-g300 bg-white'}`} />}
          <span className="font-mono text-[10px] font-bold tracking-[1px] text-red-mrt shrink-0 max-md:text-[11px]">{def.code}</span>
          <span className={`text-[12.5px] font-semibold max-md:text-[13.5px] ${r.state === 'upcoming' ? 'text-g500' : 'text-blk'}`}>{def.what}</span>
          {isCur && <span className="ml-auto text-[10px] font-semibold text-red-mrt shrink-0 max-md:text-[12px]">Current</span>}
          {last && last.def.no === def.no && canClickSamplingStep(userEmail, def.no) && (
            <button type="button" disabled={busy} onClick={() => onUndo(r)} title={`Undo ${def.code}: delete its Status and Actual`}
              className="ml-auto inline-flex items-center gap-1 text-[11px] font-semibold text-red-mrt border border-red-mrt/40 rounded-[4px] px-2 py-[2px] hover:bg-red-lt disabled:opacity-50 disabled:cursor-wait max-md:h-10 max-md:px-3 max-md:text-[13px]">
              <Undo2 size={11} /> Undo
            </button>
          )}
        </div>
        <div className="ml-[26px] text-[10.5px] text-g500 mt-0.5 max-md:text-[12px]">
          Who: {def.who} · How: {def.how} · Time limit: {def.limitLabel}
        </div>
        <div className="ml-[26px] grid grid-cols-4 gap-2 mt-1 text-[11px] max-md:grid-cols-2 max-md:text-[12px]">
          <div><div className={lbl}>Planned</div><div className="text-g700">{fmtWhen(r.plannedAt) || <span className="text-g300">—</span>}</div></div>
          <div><div className={lbl}>Actual</div><div className="text-g700">{fmtWhen(r.doneAt) || <span className="text-g300">—</span>}</div></div>
          <div><div className={lbl}>Status</div><div className="text-g700 font-semibold">{r.status || <span className="text-g300 font-normal">—</span>}</div></div>
          <div><div className={lbl}>Time Delay</div>
            <div className={`font-mono ${r.late ? 'text-[#9A0000] font-bold' : 'text-g700'}`}>{delay || <span className="text-g300">—</span>}</div></div>
        </div>
        {r.state === 'done' && r.doneBy && (
          <div className="ml-[26px] text-[10.5px] text-g500 mt-0.5 max-md:text-[12px]">
            {def.no === S09_STEP && isS09Auto(r) ? 'Automatic — Email to Client sent'
              : `by ${doerLabel(r.doneBy, roster)}${def.no === S09_STEP ? ' (manual — informed another way)' : ''}`}
          </div>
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
            </div>
          </div>
        )}

        {/* Status dropdown — current step only (not S09) */}
        {isCur && def.no !== S09_STEP && (
          <div className="ml-[26px] mt-2 flex flex-col gap-1">
            {lockedS01 ? (
              <div className="text-[11.5px] font-semibold text-amber-700">S01 is locked — its Status list has not been set yet.</div>
            ) : (
              <div className="flex items-center gap-2 max-md:flex-col max-md:items-stretch" title={allowed ? undefined : `Only ${samplingStepLoginsText(def.no)} can mark ${def.code}`}>
                <select value={status} onChange={e => setStatus(e.target.value)} disabled={!allowed || busy}
                  className={`${inputCls} max-w-[200px] max-md:max-w-none`}>
                  <option value="">— Status —</option>
                  {options.map(o => <option key={o} value={o}>{o}</option>)}
                </select>
                <button type="button" disabled={!allowed || busy || !status} onClick={() => onMark(def.no, status)} className={btnDark}>
                  {busy ? <Loader2 size={12} className="animate-spin inline" /> : `Save ${def.code}`}
                </button>
              </div>
            )}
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

        {/* S08: Tracking ID */}
        {def.no === 8 && (
          <div className="ml-[26px] mt-2 border border-g200 rounded-[4px] p-2.5 bg-white flex flex-col gap-1.5">
            <div className={lbl}>Tracking ID</div>
            <div className="flex items-center gap-2 max-md:flex-col max-md:items-stretch">
              <input value={tracking} onChange={e => setTracking(e.target.value)} disabled={!canS08 || busy} placeholder="AWB / Tracking ID" className={`${inputCls} max-w-[260px] max-md:max-w-none`} />
              <button type="button" disabled={!canS08 || busy || !trackingChanged} onClick={() => onSaveTracking(tracking)} className={btnDark}>Save Tracking ID</button>
            </div>
            {!canS08 && <span className="text-[11px] text-g500">Only {samplingStepLoginsText(8)} can edit.</span>}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-black/20" onClick={onClose} />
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
            <button type="button" onClick={onClose} aria-label="Close" className="p-1 text-g400 hover:text-blk shrink-0 max-md:w-11 max-md:h-11 max-md:flex max-md:items-center max-md:justify-center"><X size={18} /></button>
          </div>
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
            <div className="flex items-center justify-between mb-1">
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
