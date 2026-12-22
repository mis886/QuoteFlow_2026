import { useCallback, useMemo, useState } from 'react';
import { Plus, RefreshCw, Search, X } from 'lucide-react';
import { normalizeSearchText } from '../lib/utils';
import { actorLabel } from '../lib/loginPerson';
import { DONE_DAYS, stepLabel, type BhiwandiStepDef } from '../lib/bhiwandiFlow';
import {
  INWARD_STEPS, answerStep1, buildInwardItems, canAddInward, canDeleteInward, completeInwardStep, createInward, deleteInward, editInward,
  fmtInwardDate, inwardInputError, normVehicle, resumeInward, todayIST, undoLastInwardStep,
  type InwardEntry, type InwardInput, type InwardItem, type InwardStepNo, type InwardStepRow,
} from '../lib/bhiwandiInwardFlow';
import { LINE_ITEM_PRODUCT_NAMES } from '../lib/lineItemProducts';
import type { TeamMember } from '../lib/types';
import { BhiwandiTiles, type TileCount, type TileKey } from './BhiwandiTiles';
import { ProductSelect } from './ProductSelect';
import { BhiwandiInwardDrawer, InwardTimeBar } from './BhiwandiInwardDrawer';

// Bhiwandi → Inward tab (2026-12-22): goods coming into the godown. Same look as
// Outward / Documentation: pills, step tiles, list, row-click drawer.
// Flow + step config: src/lib/bhiwandiInwardFlow.ts (INWARD_STEPS).

type Pill = 'all' | 'hold' | 'done';
const TIME_RANK = { late: 0, due_soon: 1, on_time: 2, none: 3, hold: 4, done: 5 } as const;
const pillCls = (on: boolean) =>
  `px-3 py-[5px] rounded-[3px] text-[11.5px] cursor-pointer whitespace-nowrap transition-colors max-md:py-[9px] max-md:text-[13px] ${on ? 'bg-white text-blk font-semibold shadow-sm' : 'text-g500 hover:text-blk'}`;
// The tiles component takes Outward step defs — only no / title / short are read.
const TILE_STEPS = INWARD_STEPS.map(s => ({ no: s.no, title: s.title, short: s.short, tatMin: s.tatHours * 60, kind: 'done' })) as BhiwandiStepDef[];
// Inward No · Date · Coming from · Product · Lot No · Qty · Transporter · Vehicle No · Current step · Time
const GRID = 'md:grid md:grid-cols-[minmax(70px,90px)_minmax(70px,84px)_minmax(110px,1fr)_minmax(120px,1.2fr)_minmax(60px,100px)_minmax(44px,64px)_minmax(90px,1fr)_minmax(90px,110px)_minmax(140px,1.2fr)_minmax(110px,130px)] md:gap-x-[10px] md:items-center';
const PRODUCT_NAMES = LINE_ITEM_PRODUCT_NAMES as string[];

const INPUT = 'w-full font-sans text-[13px] text-blk border border-g300 rounded-[4px] h-[34px] px-[9px] outline-none bg-white focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt disabled:bg-g50 max-md:h-11 max-md:text-[16px]';
const LABEL = 'block font-mono text-[9.5px] font-bold tracking-[1px] uppercase text-g500 mb-1';
const Opt = () => <span className="normal-case tracking-normal font-sans font-normal">(optional)</span>;
const Req = () => <span className="text-red-mrt">*</span>;

const blankInput = (): InwardInput => ({ inwardDate: todayIST(), comingFrom: '', productName: '', lotNo: '', qty: '', transporter: '', vehicleNumber: '', remark: '' });
const inputOf = (e: InwardEntry): InwardInput => ({
  inwardDate: e.inward_date, comingFrom: e.coming_from, productName: e.product_name, lotNo: e.lot_no || '', qty: String(e.qty),
  transporter: e.transporter || '', vehicleNumber: e.vehicle_number || '', remark: e.remark || '',
});

export function BhiwandiInwardView({ entries, steps, loadError, now, loading, email, roster, onReload }: {
  entries: InwardEntry[];
  steps: InwardStepRow[];
  loadError: string;
  now: number;
  loading: boolean;
  email: string | null;
  roster: TeamMember[];
  onReload: () => Promise<void>;
}) {
  const [pill, setPill] = useState<Pill>('all');
  const [tile, setTile] = useState<TileKey | null>(null);
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  // New / Edit form: null = closed; editId null = new.
  const [form, setForm] = useState<{ editId: string | null; value: InwardInput } | null>(null);
  const [formErr, setFormErr] = useState('');

  const items = useMemo(() => buildInwardItems(entries, steps, now), [entries, steps, now]);

  const doneCutoff = now - DONE_DAYS * 86_400_000;
  const inPill = (it: InwardItem, p: Pill) => p === 'done'
    ? it.flow.state === 'done' && (!it.flow.doneAt || Date.parse(it.flow.doneAt) >= doneCutoff)
    : p === 'hold' ? it.flow.state === 'hold'
    : it.flow.state === 'open';
  const pickPill = (p: Pill) => { setPill(p); setTile(null); };
  const pickTile = (k: TileKey | null) => { setTile(k === 'done' ? null : k); setPill(k === 'done' ? 'done' : 'all'); };
  const q = normalizeSearchText(search.trim());
  const hit = (it: InwardItem) => !q || [it.e.inward_no, it.e.product_name, it.e.lot_no, it.e.coming_from, it.e.transporter, it.vehicle]
    .some(v => normalizeSearchText(v || '').includes(q));
  const searched = items.filter(hit);
  const pillCount = (p: Pill) => searched.filter(it => inPill(it, p)).length;

  const tileCounts = new Map<TileKey, TileCount>();
  for (const it of searched) {
    const k: TileKey | null = inPill(it, 'done') ? 'done' : it.flow.state === 'open' ? it.flow.current : null;
    if (k === null) continue;
    const c = tileCounts.get(k) || { count: 0, late: 0 };
    c.count++;
    if (k !== 'done' && it.time === 'late') c.late++;
    tileCounts.set(k, c);
  }

  const shown = searched.filter(it => inPill(it, pill) && (tile === null || pill !== 'all' || it.flow.current === tile)).sort((a, b) => pill === 'done'
    ? (b.flow.doneAt || '').localeCompare(a.flow.doneAt || '')
    : TIME_RANK[a.time] - TIME_RANK[b.time] || (a.flow.plannedAt || '').localeCompare(b.flow.plannedAt || ''));

  const lateCount = items.filter(it => it.flow.state === 'open' && it.time === 'late').length;
  const openItem = items.find(it => it.e.id === openId) || null;
  const by = actorLabel(email); // bhiwandi@ → "bhiwandi@himalayaterpene.com (Kiran More)"
  const canAdd = canAddInward(email);

  const run = async (fn: () => Promise<void>): Promise<boolean> => {
    setBusy(true);
    setActionError('');
    try { await fn(); await onReload(); return true; }
    catch (e: any) { setActionError(e?.message || 'Could not save — check your connection.'); await onReload(); return false; }
    finally { setBusy(false); }
  };
  const onStep1 = (answer: 'yes' | 'no', o: { vehicleNumber?: string; reason?: string }) =>
    run(async () => { if (openItem) await answerStep1(openItem.e.id, answer, { by, ...o }); });
  const onComplete = (stepNo: InwardStepNo) => run(async () => { if (openItem) await completeInwardStep(openItem.e.id, stepNo, by); });
  const onResume = () => run(async () => { if (openItem) await resumeInward(openItem.e.id, by); });
  const onUndo = (stepNo: number) => run(async () => { if (openItem) await undoLastInwardStep(openItem.e.id, stepNo, by); });
  const onDelete = async (reason: string) => {
    if (!openItem) return false;
    const ok = await run(() => deleteInward(openItem.e.id, { by, reason }));
    if (ok) setOpenId(null);
    return ok;
  };
  const closeDrawer = useCallback(() => { setOpenId(null); setActionError(''); }, []);

  const openNew = () => { setForm({ editId: null, value: blankInput() }); setFormErr(''); };
  const openEdit = (e: InwardEntry) => { setForm({ editId: e.id, value: inputOf(e) }); setFormErr(''); };
  const saveForm = async () => {
    if (!form) return;
    // Edit: a product saved before the list changed may stay as it is.
    const names = form.editId && form.value.productName === entries.find(x => x.id === form.editId)?.product_name ? undefined : PRODUCT_NAMES;
    const err = inwardInputError(form.value, names);
    if (err) { setFormErr(err); return; }
    setFormErr('');
    setBusy(true);
    try {
      if (form.editId) await editInward(form.editId, form.value, by, names);
      else { const e = await createInward(form.value, by, names); setOpenId(e.id); }
      await onReload();
      setForm(null);
    } catch (e: any) {
      setFormErr(e?.message || 'Could not save — check your connection.');
      await onReload();
    } finally { setBusy(false); }
  };
  const setF = (p: Partial<InwardInput>) => { setForm(f => (f ? { ...f, value: { ...f.value, ...p } } : f)); setFormErr(''); };

  const pills: { key: Pill; label: string }[] = [
    { key: 'all', label: 'All' }, { key: 'hold', label: 'On hold' }, { key: 'done', label: 'Done' },
  ];

  return (
    <>
      <div className="flex items-center gap-2 px-4 md:px-6 py-2.5 mt-4 bg-white border-b border-g200 flex-wrap">
        <div className="flex gap-[1px] bg-g100 border border-g200 rounded p-[2px] max-md:basis-full max-md:w-fit max-md:overflow-x-auto">
          {pills.map(p => (
            <div key={p.key} onClick={() => pickPill(p.key)} className={pillCls(pill === p.key)}
              title={p.key === 'hold' ? 'Inwards on hold (TAT paused)' : p.key === 'done' ? `Done (last ${DONE_DAYS} days)` : 'All inwards in process (Steps 1–5), not on hold'}>
              {p.label} ({pillCount(p.key)})
            </div>
          ))}
        </div>
        <div className="flex items-center gap-1.5 bg-white border border-g200 rounded px-2 h-8 w-full sm:w-auto sm:min-w-[260px] focus-within:border-red-mrt focus-within:ring-2 focus-within:ring-red-lt max-md:h-10 max-md:flex-1 max-md:min-w-0">
          <Search size={11} className="text-g400 shrink-0" />
          <input type="text" placeholder="Inward no., product, lot, from, transporter, vehicle…" value={search} onChange={e => setSearch(e.target.value)}
            className="bg-transparent border-none outline-none font-sans text-xs text-blk w-full placeholder:text-g400 max-md:text-[16px]" />
        </div>
        <button type="button" onClick={() => void onReload()} disabled={loading} title="Refresh"
          className="inline-flex items-center gap-1 text-[11.5px] text-g600 border border-g200 rounded px-2 h-8 hover:bg-g100 disabled:opacity-50 max-md:h-10 max-md:px-3 max-md:text-[13px]">
          <RefreshCw size={12} className={loading ? 'animate-spin' : ''} /> Refresh
        </button>
        {canAdd && (
          <button type="button" onClick={openNew} disabled={busy}
            className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-white bg-blk rounded px-3 h-8 hover:bg-dark disabled:opacity-50 max-md:h-10 max-md:text-[13px]">
            <Plus size={13} /> New Inward
          </button>
        )}
        <div className="ml-auto flex items-center gap-3 text-[11px] text-g600 whitespace-nowrap flex-wrap max-md:ml-0 max-md:basis-full max-md:text-[12px] max-md:gap-x-3 max-md:gap-y-1">
          {lateCount > 0 && <span className="font-semibold text-[#9A0000]">{lateCount} late</span>}
          <span className="inline-flex items-center gap-1"><span className="w-[7px] h-[7px] rounded-full bg-[#107E3E]" />On time</span>
          <span className="inline-flex items-center gap-1"><span className="w-[7px] h-[7px] rounded-full bg-[#D4A300]" />Due within 15 min</span>
          <span className="inline-flex items-center gap-1"><span className="w-[7px] h-[7px] rounded-full bg-[#BB0000]" />Late</span>
        </div>
      </div>

      <div className="flex-1 min-h-0 flex flex-col px-4 md:px-6 pb-5 pt-[14px] gap-3 max-md:flex-none">
        {loadError && <div className="text-[12px] font-semibold text-[#9A0000] bg-[#FFEBEE] border border-[#FFCDD2] rounded px-3 py-2">{loadError}</div>}
        <BhiwandiTiles counts={tileCounts} steps={TILE_STEPS}
          selected={pill === 'done' ? 'done' : pill === 'all' ? tile : null}
          onSelect={pickTile} />
        {loading && items.length === 0
          ? <div className="flex-1 flex items-center justify-center text-[12px] text-g400">Loading inwards…</div>
          : (
            <div className="thick-scroll flex-1 min-h-0 bg-white border border-g200 rounded-[6px] overflow-auto max-md:overflow-visible max-md:flex-none">
              <div className={`hidden ${GRID} sticky top-0 z-[1] px-3 py-[9px] bg-g100 border-b border-g200 font-mono text-[9.5px] font-bold tracking-[1.5px] uppercase text-g500`}>
                <div>Inward No</div><div>Date</div><div>Coming from</div><div>Product</div><div>Lot No</div><div>Qty</div><div>Transporter</div><div>Vehicle No</div><div>Current step</div><div>Time</div>
              </div>
              {shown.length === 0 && <div className="text-center text-[12px] text-g400 py-12">No inwards here.{canAdd ? ' Use “New Inward” to add one.' : ''}</div>}
              {shown.map(it => {
                const { e, flow } = it;
                const cur = flow.state === 'done' ? { top: 'DONE', title: 'Inward done' } : { top: stepLabel(flow.current!), title: INWARD_STEPS[flow.current! - 1].title };
                const open = () => { setOpenId(e.id); setActionError(''); };
                return (
                  <div key={e.id} role="button" tabIndex={0} onClick={open}
                    onKeyDown={ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); } }}
                    className={`${GRID} flex flex-col gap-1.5 px-3 py-[10px] border-b border-g200 last:border-b-0 hover:bg-g100 focus:bg-g100 focus:outline-none cursor-pointer transition-colors`}>
                    <div className="font-mono text-[12px] font-bold text-red-mrt">{e.inward_no}</div>
                    <div className="text-[11.5px] text-g700"><span className="md:hidden text-g500">Date: </span>{fmtInwardDate(e.inward_date)}</div>
                    <div className="min-w-0 text-[12px] text-g700 leading-snug break-words"><span className="md:hidden text-g500">From: </span>{e.coming_from}</div>
                    <div className="min-w-0 text-[12px] text-blk leading-snug break-words"><span className="md:hidden text-g500">Product: </span>{e.product_name}</div>
                    <div className="min-w-0 text-[11.5px] text-g700 font-mono break-words"><span className="md:hidden text-g500 font-sans">Lot No: </span>{e.lot_no || '—'}</div>
                    <div className="text-[12px] text-g700"><span className="md:hidden text-g500">Qty: </span>{e.qty}</div>
                    <div className="min-w-0 text-[12px] text-g700 leading-snug break-words"><span className="md:hidden text-g500">Transporter: </span>{e.transporter || '—'}</div>
                    <div className="min-w-0 text-[11.5px] text-g700 font-mono break-words"><span className="md:hidden text-g500 font-sans">Vehicle No: </span>{it.vehicle || '—'}</div>
                    <div className="min-w-0 md:overflow-hidden flex md:flex-col items-center md:items-start gap-2 md:gap-1">
                      <div className="min-w-0 md:w-full flex items-baseline gap-1.5">
                        <span className="font-mono text-[9.5px] font-bold tracking-[1px] text-g500 shrink-0">{cur.top}</span>
                        <span className="text-[12px] text-blk truncate" title={cur.title}>{cur.title}</span>
                      </div>
                      <div className="flex items-center gap-[3px]">
                        {flow.steps.map(s => (
                          <span key={s.def.no} title={`Step ${s.def.no} · ${s.def.title}`}
                            className={`w-[9px] h-[9px] rounded-full shrink-0 ${s.state === 'done' ? 'bg-[#107E3E]' : s.state === 'current' ? 'bg-[#2563EB] ring-[3px] ring-[#2563EB]/30' : 'bg-g300'}`} />
                        ))}
                      </div>
                    </div>
                    <div><InwardTimeBar item={it} now={now} /></div>
                  </div>
                );
              })}
            </div>
          )}
      </div>

      {openItem && (
        <BhiwandiInwardDrawer item={openItem} now={now} roster={roster} email={email} busy={busy} error={actionError}
          canDelete={canDeleteInward(email)} onStep1={onStep1} onComplete={onComplete} onResume={onResume} onUndo={onUndo}
          onDelete={onDelete} onEdit={() => openEdit(openItem.e)} onClose={closeDrawer} />
      )}

      {form && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 max-md:p-0 max-md:items-end">
          <div className="absolute inset-0 bg-black/30" onClick={() => !busy && setForm(null)} />
          <div className="relative w-full max-w-[520px] bg-white rounded-[8px] shadow-xl p-4 max-h-[92vh] overflow-y-auto max-md:rounded-b-none">
            <div className="flex items-start justify-between gap-3 mb-3">
              <div>
                <div className="font-mono text-[9px] font-bold tracking-[2px] uppercase text-red-mrt">Bhiwandi · Inward</div>
                <div className="font-serif text-[18px] text-blk leading-tight">
                  {form.editId ? `Edit ${entries.find(x => x.id === form.editId)?.inward_no ?? 'inward'}` : 'New Inward'}
                </div>
                {!form.editId && <div className="text-[11px] text-g500 mt-0.5">Inward No is given on save (IN-0001 …).</div>}
              </div>
              <button type="button" onClick={() => setForm(null)} disabled={busy} aria-label="Close" className="p-1 text-g400 hover:text-blk"><X size={18} /></button>
            </div>
            <div className="grid grid-cols-2 gap-2.5 max-md:grid-cols-1">
              <label className="block">
                <span className={LABEL}>Date <Req /></span>
                <input type="date" value={form.value.inwardDate} disabled={busy} onChange={e => setF({ inwardDate: e.target.value })} className={INPUT} />
              </label>
              <label className="block">
                <span className={LABEL}>No. of barrels / qty <Req /></span>
                <input type="number" inputMode="decimal" min={0} step="any" value={form.value.qty} disabled={busy} onChange={e => setF({ qty: e.target.value })} className={INPUT} />
              </label>
              <label className="block col-span-2 max-md:col-span-1">
                <span className={LABEL}>Coming from (supplier / warehouse) <Req /></span>
                <input type="text" value={form.value.comingFrom} disabled={busy} maxLength={120} onChange={e => setF({ comingFrom: e.target.value })} className={INPUT} />
              </label>
              <div className="block col-span-2 max-md:col-span-1">
                <span className={LABEL}>Product name <Req /></span>
                <ProductSelect value={form.value.productName} names={PRODUCT_NAMES} hsnMap={{}} strict className={INPUT}
                  placeholder="Search product…" onChange={name => setF({ productName: name })} />
              </div>
              <label className="block">
                <span className={LABEL}>Lot no <Opt /></span>
                <input type="text" value={form.value.lotNo || ''} disabled={busy} maxLength={60} onChange={e => setF({ lotNo: e.target.value })} className={`${INPUT} font-mono`} />
              </label>
              <label className="block">
                <span className={LABEL}>Transporter <Opt /></span>
                <input type="text" value={form.value.transporter || ''} disabled={busy} maxLength={120} onChange={e => setF({ transporter: e.target.value })} className={INPUT} />
              </label>
              <label className="block">
                <span className={LABEL}>Vehicle number <Opt /></span>
                <input type="text" value={form.value.vehicleNumber || ''} disabled={busy} maxLength={16} placeholder="e.g. MH04AB1234" autoComplete="off" spellCheck={false}
                  onChange={e => setF({ vehicleNumber: normVehicle(e.target.value) })} className={`${INPUT} font-mono uppercase`} />
              </label>
              <label className="block col-span-2 max-md:col-span-1">
                <span className={LABEL}>Remark <Opt /></span>
                <textarea value={form.value.remark || ''} disabled={busy} rows={2} maxLength={500} onChange={e => setF({ remark: e.target.value })}
                  className="w-full font-sans text-[13px] text-blk border border-g300 rounded-[4px] p-[7px_9px] outline-none resize-none bg-white focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt max-md:text-[16px]" />
              </label>
            </div>
            {formErr && <div className="mt-2 text-[12px] font-semibold text-[#9A0000]">{formErr}</div>}
            <div className="flex justify-end gap-2 mt-4">
              <button type="button" onClick={() => setForm(null)} disabled={busy} className="text-[12.5px] font-semibold rounded-[5px] px-3 py-[8px] border border-g300 hover:bg-g100 disabled:opacity-50 max-md:py-[12px]">Cancel</button>
              <button type="button" onClick={() => void saveForm()} disabled={busy}
                className="text-[12.5px] font-semibold rounded-[5px] px-4 py-[8px] bg-blk text-white hover:bg-dark disabled:opacity-50 max-md:py-[12px] max-md:flex-1">{busy ? 'Saving…' : form.editId ? 'Save changes' : 'Create inward'}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
