import { useCallback, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, RefreshCw, Search } from 'lucide-react';
import { normalizeSearchText } from '../lib/utils';
import { actorLabel } from '../lib/loginPerson';
import { DONE_DAYS, stepLabel, type BhiwandiStepDef } from '../lib/bhiwandiFlow';
import {
  INWARD_STEPS, INWARD_WAREHOUSES, answerSampleStep, buildInwardItems, canAddInward, canDeleteInward, completeLotStep,
  currentStepTitle, deleteInward, inwardFileUrl, isWadaInward, inwardShowNo, materialSummary, resumeInward, totalBarrels, totalQtyText, undoLastInwardStep,
  type InwardEntry, type InwardItem, type InwardStepRow, type LotEntryInput,
} from '../lib/bhiwandiInwardFlow';
import type { DocStepInput } from '../lib/bhiwandiDocFlow';
import type { TeamMember } from '../lib/types';
import { BhiwandiTiles, type TileCount, type TileKey } from './BhiwandiTiles';
import { BhiwandiInwardDrawer, InwardTimeBar } from './BhiwandiInwardDrawer';

// Bhiwandi → Inward tab (2026-12-22): goods coming into the godown. Same look as
// Outward / Documentation: pills, step tiles, list, row-click drawer.
// New / Edit = full pages (src/pages/BhiwandiInwardForm.tsx, /bhiwandi/inward/new · /<id>/edit).
// Flow + step config + form rules: src/lib/bhiwandiInwardFlow.ts.

type Pill = 'all' | 'hold' | 'done';
type WhPill = 'all' | typeof INWARD_WAREHOUSES[number];
const TIME_RANK = { late: 0, due_soon: 1, on_time: 2, none: 3, hold: 4, done: 5 } as const;
const pillCls = (on: boolean) =>
  `px-3 py-[5px] rounded-[3px] text-[11.5px] cursor-pointer whitespace-nowrap transition-colors max-md:py-[9px] max-md:text-[13px] ${on ? 'bg-white text-blk font-semibold shadow-sm' : 'text-g500 hover:text-blk'}`;
// The tiles component takes Outward step defs — only no / title / short are read.
// 2026-12-25: Step 1 has a tile too — "Form not filled" counts inwards whose form was reopened (Step 1 undone).
const TILE_STEPS = INWARD_STEPS.map(s => s.kind === 'form'
  ? { no: s.no, title: 'Inward form reopened for editing (Step 1 undone)', short: 'Form not filled', tatMin: 0, kind: 'done' }
  : { no: s.no, title: s.title, short: s.short, tatMin: s.tatHours * 60, kind: 'done' }) as BhiwandiStepDef[];
// 2026-12-26: tile keys stay the STORED step_no; the label is the shown number (S01–S07).
const inwardTileLabel = (no: number) => stepLabel(inwardShowNo(no));
// Inward No · Warehouse · Party Name · Material · Invoice No · Qty · Total Qty · Vehicle No · Current step · Time
const GRID = 'md:grid md:grid-cols-[minmax(70px,90px)_minmax(70px,90px)_minmax(110px,1.2fr)_minmax(120px,1.2fr)_minmax(80px,1fr)_minmax(40px,60px)_minmax(70px,100px)_minmax(90px,110px)_minmax(140px,1.2fr)_minmax(110px,130px)] md:gap-x-[10px] md:items-center';

export function BhiwandiInwardView({ entries, steps, loadError, now, loading, email, roster, onReload, initialOpenId }: {
  entries: InwardEntry[];
  steps: InwardStepRow[];
  loadError: string;
  now: number;
  loading: boolean;
  email: string | null;
  roster: TeamMember[];
  onReload: () => Promise<void>;
  /** Open this entry's drawer first (after Create / Save on the form page: ?tab=inward&open=<id>). */
  initialOpenId?: string | null;
}) {
  const navigate = useNavigate();
  const [pill, setPill] = useState<Pill>('all');
  const [wh, setWh] = useState<WhPill>('all');
  const [tile, setTile] = useState<TileKey | null>(null);
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState<string | null>(initialOpenId ?? null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const openNew = () => navigate('/bhiwandi/inward/new');
  const openEdit = (e: InwardEntry) => navigate(`/bhiwandi/inward/${e.id}/edit`);

  const items = useMemo(() => buildInwardItems(entries, steps, now), [entries, steps, now]);

  const doneCutoff = now - DONE_DAYS * 86_400_000;
  const inPill = (it: InwardItem, p: Pill) => p === 'done'
    ? it.flow.state === 'done' && (!it.flow.doneAt || Date.parse(it.flow.doneAt) >= doneCutoff)
    : p === 'hold' ? it.flow.state === 'hold'
    : it.flow.state === 'open';
  const pickPill = (p: Pill) => { setPill(p); setTile(null); };
  const pickTile = (k: TileKey | null) => { setTile(k === 'done' ? null : k); setPill(k === 'done' ? 'done' : 'all'); };
  const q = normalizeSearchText(search.trim());
  const hit = (it: InwardItem) => !q || [it.e.inward_no, it.e.party_name, ...it.e.lines.map(l => l.material_name), it.e.invoice_no, it.vehicle, ...[...it.lots.values()].flat()]
    .some(v => normalizeSearchText(v || '').includes(q));
  const searchHit = items.filter(hit);
  // Warehouse pill counts = entries of that warehouse in the current status pill.
  const whCount = (w: WhPill) => searchHit.filter(it => (w === 'all' || it.e.warehouse === w) && inPill(it, pill)).length;
  const searched = wh === 'all' ? searchHit : searchHit.filter(it => it.e.warehouse === wh);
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
  const onLots = (entries: LotEntryInput[], remark: string) =>
    run(async () => { if (openItem) await completeLotStep(openItem.e.id, entries, remark, by); });
  const onSample = (stepNo: number, answer: 'yes' | 'no', o: { input?: DocStepInput; reason?: string }) =>
    run(async () => { if (openItem) await answerSampleStep(openItem.e.id, stepNo, answer, { by, ...o }); });
  const onResume = () => run(async () => { if (openItem) await resumeInward(openItem.e.id, by); });
  const onUndo = (stepNo: number) => run(async () => { if (openItem) await undoLastInwardStep(openItem.e.id, stepNo, by); });
  const onDelete = async (reason: string) => {
    if (!openItem) return false;
    const ok = await run(() => deleteInward(openItem.e.id, { by, reason }));
    if (ok) setOpenId(null);
    return ok;
  };
  const closeDrawer = useCallback(() => { setOpenId(null); setActionError(''); }, []);

  const pills: { key: Pill; label: string }[] = [
    { key: 'all', label: 'All' }, { key: 'hold', label: 'On hold' }, { key: 'done', label: 'Done' },
  ];
  const whPills: WhPill[] = ['all', ...INWARD_WAREHOUSES];

  return (
    <>
      <div className="flex items-center gap-2 px-4 md:px-6 py-2.5 mt-4 bg-white border-b border-g200 flex-wrap">
        <div className="flex gap-[1px] bg-g100 border border-g200 rounded p-[2px] max-md:basis-full max-md:w-fit max-md:max-w-full max-md:overflow-x-auto">
          {whPills.map(w => (
            <div key={w} onClick={() => { setWh(w); setTile(null); }} className={pillCls(wh === w)} title={w === 'all' ? 'All warehouses' : `${w} warehouse`}>
              {w === 'all' ? 'All' : w} ({whCount(w)})
            </div>
          ))}
        </div>
        <div className="w-px h-[18px] bg-g200 shrink-0 mx-1 hidden sm:block"></div>
        <div className="flex gap-[1px] bg-g100 border border-g200 rounded p-[2px] max-md:basis-full max-md:w-fit">
          {pills.map(p => (
            <div key={p.key} onClick={() => pickPill(p.key)} className={pillCls(pill === p.key)}
              title={p.key === 'hold' ? 'Inwards on hold (TAT paused)' : p.key === 'done' ? `Done (last ${DONE_DAYS} days)` : 'All inwards in process (Steps 1–4), not on hold'}>
              {p.label} ({pillCount(p.key)})
            </div>
          ))}
        </div>
        <div className="flex items-center gap-1.5 bg-white border border-g200 rounded px-2 h-8 w-full sm:w-auto sm:min-w-[240px] focus-within:border-red-mrt focus-within:ring-2 focus-within:ring-red-lt max-md:h-10 max-md:flex-1 max-md:min-w-0">
          <Search size={11} className="text-g400 shrink-0" />
          <input type="text" placeholder="Inward no., party, material, invoice, vehicle, lot…" value={search} onChange={e => setSearch(e.target.value)}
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
        <BhiwandiTiles counts={tileCounts} steps={TILE_STEPS} labelOf={inwardTileLabel}
          selected={pill === 'done' ? 'done' : pill === 'all' ? tile : null}
          onSelect={pickTile} />
        {loading && items.length === 0
          ? <div className="flex-1 flex items-center justify-center text-[12px] text-g400">Loading inwards…</div>
          : (
            <div className="thick-scroll flex-1 min-h-0 bg-white border border-g200 rounded-[6px] overflow-auto max-md:overflow-visible max-md:flex-none">
              <div className={`hidden ${GRID} sticky top-0 z-[1] px-3 py-[9px] bg-g100 border-b border-g200 font-mono text-[9.5px] font-bold tracking-[1.5px] uppercase text-g500`}>
                <div>Inward No</div><div>Warehouse</div><div>Party Name</div><div>Material</div><div>Invoice No</div><div>Qty</div><div>Total Qty</div><div>Vehicle No</div><div>Current step</div><div>Time</div>
              </div>
              {shown.length === 0 && <div className="text-center text-[12px] text-g400 py-12">No inwards here.{canAdd ? ' Use “New Inward” to add one.' : ''}</div>}
              {shown.map(it => {
                const { e, flow } = it;
                const tq = totalQtyText(e.lines);
                const cur = { top: flow.state === 'done' ? 'DONE' : stepLabel(inwardShowNo(flow.current!)), title: currentStepTitle(flow) };
                const open = () => { setOpenId(e.id); setActionError(''); };
                return (
                  <div key={e.id} role="button" tabIndex={0} onClick={open}
                    onKeyDown={ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); } }}
                    className={`${GRID} flex flex-col gap-1.5 px-3 py-[10px] border-b border-g200 last:border-b-0 hover:bg-g100 focus:bg-g100 focus:outline-none cursor-pointer transition-colors`}>
                    <div className="font-mono text-[12px] font-bold text-red-mrt">{e.inward_no}</div>
                    <div className="text-[12px] text-g700"><span className="md:hidden text-g500">Warehouse: </span>{e.warehouse}</div>
                    <div className="min-w-0 text-[12px] text-g700 leading-snug break-words"><span className="md:hidden text-g500">Party: </span>{e.party_name}
                      {isWadaInward(e) && <span className="ml-1.5 align-middle font-mono text-[9px] font-bold tracking-[1px] uppercase text-[#0E7490] bg-[#E0F2F7] rounded-[3px] px-1 py-[1px]" title="Product received from Wada Factory — no sample to the factory">Wada</span>}
                    </div>
                    <div className="min-w-0 text-[12px] text-blk leading-snug break-words"><span className="md:hidden text-g500">Material: </span>
                      <span title={e.lines.length > 1 ? e.lines.map(l => l.material_name).join('\n') : undefined}>{materialSummary(e.lines)}</span>
                    </div>
                    <div className="min-w-0 text-[11.5px] break-words">
                      <span className="md:hidden text-g500">Invoice No: </span>
                      <a href={inwardFileUrl(e.invoice_file)} target="_blank" rel="noreferrer" onClick={ev => ev.stopPropagation()}
                        className="font-mono text-[#2563EB] hover:underline" title="Open the invoice">{e.invoice_no}</a>
                    </div>
                    <div className="text-[12px] text-g700"><span className="md:hidden text-g500">Qty: </span>{totalBarrels(e.lines)}</div>
                    <div className="text-[12px] text-g700"><span className="md:hidden text-g500">Total Qty: </span>
                      <span title={tq.mixed ? tq.detail : undefined} className={tq.mixed ? 'italic text-g500' : ''}>{tq.text}</span>
                    </div>
                    <div className="min-w-0 text-[11.5px] text-g700 font-mono break-words"><span className="md:hidden text-g500 font-sans">Vehicle No: </span>{it.vehicle || '—'}</div>
                    <div className="min-w-0 md:overflow-hidden flex md:flex-col items-center md:items-start gap-2 md:gap-1">
                      <div className="min-w-0 md:w-full flex items-baseline gap-1.5">
                        <span className="font-mono text-[9.5px] font-bold tracking-[1px] text-g500 shrink-0">{cur.top}</span>
                        <span className="text-[12px] text-blk truncate" title={cur.title}>{cur.title}</span>
                      </div>
                      <div className="flex items-center gap-[3px]">
                        {flow.steps.map(s => (
                          <span key={s.def.no} title={`Step ${inwardShowNo(s.def.no)} · ${s.def.title}${s.state === 'skipped' ? ' · Skipped (Wada Factory)' : ''}`}
                            className={`w-[9px] h-[9px] rounded-full shrink-0 ${s.state === 'skipped' ? 'border-[1.5px] border-dashed border-g400 bg-transparent' : s.state === 'done' ? 'bg-[#107E3E]' : s.state === 'current' ? 'bg-[#2563EB] ring-[3px] ring-[#2563EB]/30' : 'bg-g300'}`} />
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
          canDelete={canDeleteInward(email)} onLots={onLots} onSample={onSample} onResume={onResume} onUndo={onUndo}
          onDelete={onDelete} onEdit={() => openEdit(openItem.e)} onClose={closeDrawer} />
      )}
    </>
  );
}
