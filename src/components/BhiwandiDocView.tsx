import { useCallback, useMemo, useState } from 'react';
import { RefreshCw, Search, X } from 'lucide-react';
import { normalizeSearchText } from '../lib/utils';
import { DONE_DAYS, stepLabel, type BhiwandiDO, type BhiwandiStepDef, type GodownStepRow } from '../lib/bhiwandiFlow';
import {
  DOC_STEPS, bulkMarkSent, buildDocItems, canActDocStep, completeDocStep, courierText, undoLastDocStep,
  type DocStepInput, type DocStepNo, type DocStepRow,
} from '../lib/bhiwandiDocFlow';
import type { DoLinkInfo } from '../lib/bhiwandiDispatchLink';
import type { TeamMember } from '../lib/types';
import { BhiwandiTiles, type TileCount, type TileKey } from './BhiwandiTiles';
import { DoNumberLink, SoValue } from './BhiwandiList';
import { BhiwandiDocDrawer, DocLrValue, DocTimeBar, SendForm, todayIST, type DocItem } from './BhiwandiDocDrawer';

// Bhiwandi → Documentation tab (2026-12-21): LR hard copy from the godown to the
// main office. Same look as Outward: pills, step tiles, list, row-click drawer.
// Flow + step config: src/lib/bhiwandiDocFlow.ts (DOC_STEPS).

type Pill = 'all' | DocStepNo | 'done';
const TIME_RANK = { late: 0, due_soon: 1, on_time: 2, none: 3, hold: 4, done: 5 } as const;
const pillCls = (on: boolean) =>
  `px-3 py-[5px] rounded-[3px] text-[11.5px] cursor-pointer whitespace-nowrap transition-colors max-md:py-[9px] max-md:text-[13px] ${on ? 'bg-white text-blk font-semibold shadow-sm' : 'text-g500 hover:text-blk'}`;
// The tiles component takes Outward step defs — only no / title / short are read.
const TILE_STEPS = DOC_STEPS.map(s => ({ no: s.no, title: s.title, short: s.short, tatMin: s.tatHours * 60, kind: 'done' })) as BhiwandiStepDef[];
// Tick box · SO · DO · Party · Transporter · LR No · Courier / Docket · Current step · Time.
const GRID = 'md:grid md:grid-cols-[22px_minmax(72px,100px)_minmax(72px,90px)_minmax(120px,240px)_minmax(100px,180px)_minmax(76px,120px)_minmax(100px,180px)_minmax(150px,1fr)_minmax(110px,130px)] md:gap-x-[10px] md:items-center';

export function BhiwandiDocView({ dos, rows, docRows, docError, linkInfo, now, loading, email, roster, onReload }: {
  dos: BhiwandiDO[];
  rows: GodownStepRow[];
  docRows: DocStepRow[];
  docError: string;
  linkInfo: Map<string, DoLinkInfo>;
  now: number;
  loading: boolean;
  email: string | null;
  roster: TeamMember[];
  onReload: () => Promise<void>;
}) {
  const [pill, setPill] = useState<Pill>('all');
  const [search, setSearch] = useState('');
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkForm, setBulkForm] = useState<DocStepInput>({});
  const [bulkErr, setBulkErr] = useState('');

  const items: DocItem[] = useMemo(
    () => buildDocItems(dos, rows, docRows, now).map(it => ({ ...it, link: linkInfo.get(it.d.key) })),
    [dos, rows, docRows, now, linkInfo]);

  const doneCutoff = now - DONE_DAYS * 86_400_000;
  const inPill = (it: DocItem, p: Pill) => p === 'done'
    ? it.flow.state === 'done' && (!it.flow.doneAt || Date.parse(it.flow.doneAt) >= doneCutoff)
    : it.flow.state === 'open' && (p === 'all' || it.flow.current === p);
  const q = normalizeSearchText(search.trim());
  const searched = items.filter(it => !q || [it.d.doNumber, it.d.party, it.link?.soNumber, it.lr.lrNumber, it.sent?.docket_no, it.sent?.courier_name]
    .some(v => normalizeSearchText(v || '').includes(q)));
  const pillCount = (p: Pill) => searched.filter(it => inPill(it, p)).length;

  const tileCounts = new Map<TileKey, TileCount>();
  for (const it of searched) {
    const k: TileKey | null = inPill(it, 'done') ? 'done' : it.flow.state === 'open' ? it.flow.current : null;
    if (k === null) continue;
    const c = tileCounts.get(k) || { count: 0, late: 0 };
    c.count++;
    if (k !== 'done' && it.time === 'late' && !it.d.deleted) c.late++;
    tileCounts.set(k, c);
  }

  const shown = searched.filter(it => inPill(it, pill)).sort((a, b) => pill === 'done'
    ? (b.flow.doneAt || '').localeCompare(a.flow.doneAt || '')
    : Number(a.d.deleted) - Number(b.d.deleted) || TIME_RANK[a.time] - TIME_RANK[b.time] || (a.flow.plannedAt || '').localeCompare(b.flow.plannedAt || ''));

  // Bulk "Mark sent": only DOs at Step 1 that this login can do.
  const canBulk = canActDocStep(email, 1);
  const tickable = (it: DocItem) => canBulk && !it.d.deleted && it.flow.state === 'open' && it.flow.current === 1;
  const tickableShown = shown.filter(tickable);
  const pickedItems = items.filter(it => picked.has(it.d.key) && tickable(it));
  const allTicked = tickableShown.length > 0 && tickableShown.every(it => picked.has(it.d.key));
  const toggle = (k: string) => setPicked(p => { const n = new Set(p); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const toggleAll = () => setPicked(p => {
    const n = new Set(p);
    if (allTicked) tickableShown.forEach(it => n.delete(it.d.key)); else tickableShown.forEach(it => n.add(it.d.key));
    return n;
  });

  const lateCount = items.filter(it => it.flow.state === 'open' && it.time === 'late' && !it.d.deleted).length;
  const openItem = items.find(it => it.d.key === openKey) || null;
  const by = email || 'unknown';

  const run = async (fn: () => Promise<void>): Promise<boolean> => {
    setBusy(true);
    setActionError('');
    try { await fn(); await onReload(); return true; }
    catch (e: any) { setActionError(e?.message || 'Could not save — check your connection.'); await onReload(); return false; }
    finally { setBusy(false); }
  };
  const onComplete = (stepNo: DocStepNo, input: DocStepInput) => run(async () => {
    if (!openItem) return;
    await completeDocStep(openItem.d, stepNo, { ...input, by });
  });
  const onUndo = (stepNo: number) => run(async () => {
    if (!openItem) return;
    await undoLastDocStep(openItem.d, stepNo, by);
  });
  const closeDrawer = useCallback(() => { setOpenKey(null); setActionError(''); }, []);

  const openBulk = () => { setBulkForm({ sentDate: todayIST() }); setBulkErr(''); setBulkOpen(true); };
  const saveBulk = async () => {
    setBulkErr('');
    setBusy(true);
    try {
      const res = await bulkMarkSent(pickedItems.map(it => it.d), { ...bulkForm, by });
      await onReload();
      // Failed DOs stay ticked (and listed in the form), so they can be tried again.
      const failed = new Set(res.failed.map(f => f.doNumber));
      setPicked(new Set(pickedItems.filter(it => failed.has(it.d.doNumber)).map(it => it.d.key)));
      if (res.failed.length) setBulkErr(`${res.ok.length} saved. Not saved: ${res.failed.map(f => `${f.doNumber} (${f.message})`).join('; ')}`);
      else setBulkOpen(false);
    } catch (e: any) {
      setBulkErr(e?.message || 'Could not save — check your connection.');
    } finally { setBusy(false); }
  };

  const pills: { key: Pill; label: string }[] = [
    { key: 'all', label: 'All' }, ...DOC_STEPS.map(s => ({ key: s.no as Pill, label: `Step ${s.no}` })), { key: 'done', label: 'Done' },
  ];

  return (
    <>
      <div className="flex items-center gap-2 px-4 md:px-6 py-2.5 mt-4 bg-white border-b border-g200 flex-wrap">
        <div className="flex gap-[1px] bg-g100 border border-g200 rounded p-[2px] max-md:basis-full max-md:w-fit max-md:overflow-x-auto">
          {pills.map(p => (
            <div key={String(p.key)} onClick={() => setPill(p.key)} className={pillCls(pill === p.key)}
              title={typeof p.key === 'number' ? DOC_STEPS[p.key - 1].title : p.key === 'done' ? `Done (last ${DONE_DAYS} days)` : 'All open DOs'}>
              {p.label} ({pillCount(p.key)})
            </div>
          ))}
        </div>
        <div className="flex items-center gap-1.5 bg-white border border-g200 rounded px-2 h-8 w-full sm:w-auto sm:min-w-[260px] focus-within:border-red-mrt focus-within:ring-2 focus-within:ring-red-lt max-md:h-10 max-md:flex-1 max-md:min-w-0">
          <Search size={11} className="text-g400 shrink-0" />
          <input type="text" placeholder="DO, SO, LR no., party, docket…" value={search} onChange={e => setSearch(e.target.value)}
            className="bg-transparent border-none outline-none font-sans text-xs text-blk w-full placeholder:text-g400 max-md:text-[16px]" />
        </div>
        <button type="button" onClick={() => void onReload()} disabled={loading} title="Refresh"
          className="inline-flex items-center gap-1 text-[11.5px] text-g600 border border-g200 rounded px-2 h-8 hover:bg-g100 disabled:opacity-50 max-md:h-10 max-md:px-3 max-md:text-[13px]">
          <RefreshCw size={12} className={loading ? 'animate-spin' : ''} /> Refresh
        </button>
        <div className="ml-auto flex items-center gap-3 text-[11px] text-g600 whitespace-nowrap flex-wrap max-md:ml-0 max-md:basis-full max-md:text-[12px] max-md:gap-x-3 max-md:gap-y-1">
          {lateCount > 0 && <span className="font-semibold text-[#9A0000]">{lateCount} late</span>}
          <span className="inline-flex items-center gap-1"><span className="w-[7px] h-[7px] rounded-full bg-[#107E3E]" />On time</span>
          <span className="inline-flex items-center gap-1"><span className="w-[7px] h-[7px] rounded-full bg-[#D4A300]" />Due within 15 min</span>
          <span className="inline-flex items-center gap-1"><span className="w-[7px] h-[7px] rounded-full bg-[#BB0000]" />Late</span>
        </div>
      </div>

      <div className="flex-1 min-h-0 flex flex-col px-4 md:px-6 pb-5 pt-[14px] gap-3 max-md:flex-none">
        {docError && <div className="text-[12px] font-semibold text-[#9A0000] bg-[#FFEBEE] border border-[#FFCDD2] rounded px-3 py-2">{docError}</div>}
        <BhiwandiTiles counts={tileCounts} steps={TILE_STEPS}
          selected={pill === 'all' ? null : pill}
          onSelect={k => setPill(k === null ? 'all' : (k as Pill))} />
        {pickedItems.length > 0 && (
          <div className="flex items-center gap-2 flex-wrap bg-[#F2F7FD] border border-[#BFD7F0] rounded-[6px] px-3 py-2 text-[12px] text-blk">
            <b>{pickedItems.length}</b> DO{pickedItems.length === 1 ? '' : 's'} ticked at Step 1
            <button type="button" onClick={openBulk} disabled={busy}
              className="text-[12px] font-semibold rounded-[5px] px-3 py-[6px] bg-blk text-white hover:bg-dark disabled:opacity-50 max-md:py-[10px]">Mark sent ({pickedItems.length})</button>
            <button type="button" onClick={() => setPicked(new Set())} className="text-[12px] text-g600 hover:text-blk px-1">Clear</button>
          </div>
        )}
        {loading && items.length === 0
          ? <div className="flex-1 flex items-center justify-center text-[12px] text-g400">Loading DOs…</div>
          : (
            <div className="thick-scroll flex-1 min-h-0 bg-white border border-g200 rounded-[6px] overflow-auto max-md:overflow-visible max-md:flex-none">
              <div className={`hidden ${GRID} sticky top-0 z-[1] px-3 py-[9px] bg-g100 border-b border-g200 font-mono text-[9.5px] font-bold tracking-[1.5px] uppercase text-g500`}>
                <div>{tickableShown.length > 0 && <input type="checkbox" checked={allTicked} onChange={toggleAll} title="Tick all Step 1 DOs shown" className="w-[14px] h-[14px] accent-[#BB0000] cursor-pointer" />}</div>
                <div>SO Number</div><div>DO Number</div><div>Party Name</div><div>Transporter</div><div>LR No</div><div>Courier / Docket</div><div>Current step</div><div>Time</div>
              </div>
              {shown.length === 0 && <div className="text-center text-[12px] text-g400 py-12">No DOs here. DOs come in once Outward Step 13 (LR upload) is done.</div>}
              {shown.map(it => {
                const { d, flow } = it;
                const cur = flow.state === 'done' ? { top: 'DONE', title: 'LR hard copy filed' } : { top: stepLabel(flow.current!), title: DOC_STEPS[flow.current! - 1].title };
                const sent = courierText(it.sent);
                const canTick = tickable(it);
                return (
                  <div key={d.key} role="button" tabIndex={0} onClick={() => { setOpenKey(d.key); setActionError(''); }}
                    onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpenKey(d.key); setActionError(''); } }}
                    className={`${GRID} flex flex-col gap-1.5 px-3 py-[10px] border-b border-g200 last:border-b-0 hover:bg-g100 focus:bg-g100 focus:outline-none cursor-pointer transition-colors ${d.deleted ? 'opacity-50' : ''} ${picked.has(d.key) && canTick ? 'bg-[#F2F7FD]' : ''}`}>
                    <div onClick={e => e.stopPropagation()} className={canTick ? '' : 'max-md:hidden'}>
                      {canTick && (
                        <label className="inline-flex items-center gap-2 text-[12px] text-g600 cursor-pointer max-md:py-1">
                          <input type="checkbox" checked={picked.has(d.key)} onChange={() => toggle(d.key)} onKeyDown={e => e.stopPropagation()}
                            className="w-[14px] h-[14px] accent-[#BB0000] cursor-pointer max-md:w-5 max-md:h-5" aria-label={`Tick DO ${d.doNumber} for Mark sent`} />
                          <span className="md:hidden">Tick for Mark sent</span>
                        </label>
                      )}
                    </div>
                    <div className="hidden md:block min-w-0 text-[11.5px] text-g700 break-words"><SoValue link={it.link} /></div>
                    <div className="flex items-baseline justify-between gap-2 md:block min-w-0">
                      <DoNumberLink d={d} className="font-mono text-[12.5px] font-bold text-red-mrt" />
                      {d.deleted && <span className="md:block text-[10px] font-semibold text-g500">DO deleted</span>}
                      <span className="md:hidden text-[12px] text-g600">SO <SoValue link={it.link} /></span>
                    </div>
                    <div className="min-w-0 text-[12px] text-g700 leading-snug break-words"><span className="md:hidden text-g500">Party: </span>{d.party?.trim() || '—'}</div>
                    <div className="min-w-0 text-[12px] text-g700 leading-snug break-words"><span className="md:hidden text-g500">Transporter: </span>{d.transporter || '—'}</div>
                    <div className="min-w-0 text-[11.5px] text-g700"><span className="md:hidden text-g500">LR No: </span><DocLrValue item={it} /></div>
                    <div className="min-w-0 text-[11.5px] text-g700 break-words"><span className="md:hidden text-g500">Courier / Docket: </span>{sent || <span className="text-g400">—</span>}</div>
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
                    <div><DocTimeBar item={it} now={now} /></div>
                  </div>
                );
              })}
            </div>
          )}
      </div>

      {openItem && (
        <BhiwandiDocDrawer item={openItem} now={now} roster={roster} email={email} busy={busy} error={actionError}
          onComplete={onComplete} onUndo={onUndo} onClose={closeDrawer} />
      )}

      {bulkOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/30" onClick={() => !busy && setBulkOpen(false)} />
          <div className="relative w-full max-w-[440px] bg-white rounded-[8px] shadow-xl p-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3 mb-2">
              <div>
                <div className="font-mono text-[9px] font-bold tracking-[2px] uppercase text-red-mrt">Documentation · Step 1</div>
                <div className="font-serif text-[18px] text-blk leading-tight">Mark sent — {pickedItems.length} DO{pickedItems.length === 1 ? '' : 's'}</div>
              </div>
              <button type="button" onClick={() => setBulkOpen(false)} disabled={busy} aria-label="Close" className="p-1 text-g400 hover:text-blk"><X size={18} /></button>
            </div>
            <div className="text-[11.5px] text-g600 mb-3 break-words">{pickedItems.map(it => it.d.doNumber).join(', ')}</div>
            <SendForm value={bulkForm} onChange={v => { setBulkForm(v); setBulkErr(''); }} disabled={busy} />
            {bulkErr && <div className="mt-2 text-[12px] font-semibold text-[#9A0000]">{bulkErr}</div>}
            <div className="flex justify-end gap-2 mt-4">
              <button type="button" onClick={() => setBulkOpen(false)} disabled={busy} className="text-[12.5px] font-semibold rounded-[5px] px-3 py-[8px] border border-g300 hover:bg-g100 disabled:opacity-50">Cancel</button>
              <button type="button" onClick={() => void saveBulk()} disabled={busy || pickedItems.length === 0}
                className="text-[12.5px] font-semibold rounded-[5px] px-3 py-[8px] bg-blk text-white hover:bg-dark disabled:opacity-50">{busy ? 'Saving…' : `Mark sent (${pickedItems.length})`}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
