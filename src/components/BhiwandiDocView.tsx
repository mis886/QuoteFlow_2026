import { useCallback, useMemo, useState } from 'react';
import { RefreshCw, Search, X } from 'lucide-react';
import { doerLabel, normalizeSearchText } from '../lib/utils';
import { DONE_DAYS, stepLabel, type BhiwandiDO, type BhiwandiStepDef, type GodownStepRow } from '../lib/bhiwandiFlow';
import {
  DOC_STEPS, bulkCompleteDocStep, buildDocItems, canRemoveFromDocs, docStepDef, docStepError, removeFromDocumentation, restoreToDocumentation, holdDoc, resumeDoc, canActDocStep, completeDocStep, undoLastDocStep,
  type DocStepInput, type DocStepNo, type DocStepRow,
} from '../lib/bhiwandiDocFlow';
import type { DoLinkInfo } from '../lib/bhiwandiDispatchLink';
import type { TeamMember } from '../lib/types';
import { BhiwandiTiles, type TileCount, type TileKey } from './BhiwandiTiles';
import { InvoiceValue, LrValue, fmtWhen } from './BhiwandiList';
import { BhiwandiDocDrawer, DocStepForm, DocTimeBar, blankDocForm, type DocItem } from './BhiwandiDocDrawer';

// Bhiwandi → Documentation tab (2026-12-21): LR hard copy from the godown to the
// main office. Same look as Outward: pills, step tiles, list, row-click drawer.
// Flow + step config: src/lib/bhiwandiDocFlow.ts (DOC_STEPS).

// 'removed' = admins only: DOs removed from Documentation (Delete), with Restore.
// 2026-12-21 (user): All (in process, not on hold) | On hold | Done; a step filter = the tiles.
type Pill = 'all' | 'hold' | 'done' | 'removed';
const TIME_RANK = { late: 0, due_soon: 1, on_time: 2, none: 3, hold: 4, done: 5 } as const;
const pillCls = (on: boolean) =>
  `px-3 py-[5px] rounded-[3px] text-[11.5px] cursor-pointer whitespace-nowrap transition-colors max-md:py-[9px] max-md:text-[13px] ${on ? 'bg-white text-blk font-semibold shadow-sm' : 'text-g500 hover:text-blk'}`;
// The tiles component takes Outward step defs — only no / title / short are read.
const TILE_STEPS = DOC_STEPS.map(s => ({ no: s.no, title: s.title, short: s.short, tatMin: s.tatHours * 60, kind: 'done' })) as BhiwandiStepDef[];
// 2026-12-21 (user): Tick box · LR No · Party · Invoice No · Transporter · Current step · Time.
// DO / SO / courier + docket are in the drawer (and still searchable), not columns.
// Removed pill: LR No · Party · Invoice No · Was at · Removed by · Removed on · Reason · Restore.
const RM_GRID = 'md:grid md:grid-cols-[minmax(110px,170px)_minmax(120px,240px)_minmax(76px,120px)_minmax(130px,1fr)_minmax(90px,150px)_minmax(100px,120px)_minmax(100px,1fr)_auto] md:gap-x-[10px] md:items-center';
const GRID = 'md:grid md:grid-cols-[22px_minmax(80px,130px)_minmax(140px,280px)_minmax(80px,130px)_minmax(110px,200px)_minmax(160px,1fr)_minmax(110px,130px)] md:gap-x-[10px] md:items-center';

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
  // S01–S03 tile = filter All by that step (DONE tile = the Done pill). null = no step filter.
  const [tile, setTile] = useState<TileKey | null>(null);
  const [search, setSearch] = useState('');
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // Which step's bulk form is open (Step 1 "Mark sent" / Step 2 "Sent through"), or null.
  const [bulkStep, setBulkStep] = useState<DocStepNo | null>(null);
  const [bulkForm, setBulkForm] = useState<DocStepInput>({});
  const [bulkErr, setBulkErr] = useState('');

  const allItems: DocItem[] = useMemo(
    () => buildDocItems(dos, rows, docRows, now).map(it => ({ ...it, link: linkInfo.get(it.d.key) })),
    [dos, rows, docRows, now, linkInfo]);
  // Removed DOs (Delete) are in no pill, tile or count — only in the admin "Removed" pill.
  const items = allItems.filter(it => !it.removed);
  const isAdmin = canRemoveFromDocs(email);

  const doneCutoff = now - DONE_DAYS * 86_400_000;
  const inPill = (it: DocItem, p: Pill) => p === 'done'
    ? it.flow.state === 'done' && (!it.flow.doneAt || Date.parse(it.flow.doneAt) >= doneCutoff)
    : p === 'hold' ? it.flow.state === 'hold'
    : p === 'all' && it.flow.state === 'open';
  const pickPill = (p: Pill) => { setPill(p); setTile(null); };
  const pickTile = (k: TileKey | null) => { setTile(k === 'done' ? null : k); setPill(k === 'done' ? 'done' : 'all'); };
  const q = normalizeSearchText(search.trim());
  const hit = (it: DocItem) => !q || [it.d.doNumber, it.d.party, it.link?.soNumber, it.lr.lrNumber, it.link?.invoiceNumber,
    it.done[2]?.courier_name, it.done[2]?.docket_no, it.done[2]?.porter_name, it.done[2]?.hand_person, it.done[2]?.other_details, it.done[3]?.received_by,
    it.removed?.removed_by, it.removed?.removed_reason]
    .some(v => normalizeSearchText(v || '').includes(q));
  const searched = items.filter(hit);
  const removedShown = isAdmin ? allItems.filter(it => !!it.removed && hit(it))
    .sort((a, b) => (b.removed!.removed_at || '').localeCompare(a.removed!.removed_at || '')) : [];
  const pillCount = (p: Pill) => p === 'removed' ? removedShown.length : searched.filter(it => inPill(it, p)).length;

  const tileCounts = new Map<TileKey, TileCount>();
  for (const it of searched) {
    const k: TileKey | null = inPill(it, 'done') ? 'done' : it.flow.state === 'open' ? it.flow.current : null;
    if (k === null) continue;
    const c = tileCounts.get(k) || { count: 0, late: 0 };
    c.count++;
    if (k !== 'done' && it.time === 'late' && !it.d.deleted) c.late++;
    tileCounts.set(k, c);
  }

  const shown = searched.filter(it => inPill(it, pill) && (tile === null || pill !== 'all' || it.flow.current === tile)).sort((a, b) => pill === 'done'
    ? (b.flow.doneAt || '').localeCompare(a.flow.doneAt || '')
    : Number(a.d.deleted) - Number(b.d.deleted) || TIME_RANK[a.time] - TIME_RANK[b.time] || (a.flow.plannedAt || '').localeCompare(b.flow.plannedAt || ''));

  // Bulk: DOs at a step that has a bulkButton (Step 1 "Mark sent", Step 2 "Sent through")
  // and that this login can do. Ticked DOs are grouped by their step — one button per step.
  const BULK_STEPS = DOC_STEPS.filter(s => s.bulkButton).map(s => s.no);
  const tickable = (it: DocItem) => !it.d.deleted && it.flow.state === 'open' && !!it.flow.current
    && BULK_STEPS.includes(it.flow.current) && canActDocStep(email, it.flow.current);
  const tickableShown = shown.filter(tickable);
  const pickedItems = items.filter(it => picked.has(it.d.key) && tickable(it));
  const pickedAt = (n: DocStepNo) => pickedItems.filter(it => it.flow.current === n);
  const bulkItems = bulkStep ? pickedAt(bulkStep) : [];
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
  // Delete (admins): removes the DO from Documentation only; closes the drawer.
  const onRemove = async (reason: string) => {
    if (!openItem || !canRemoveFromDocs(email)) return false;
    const d = openItem.d;
    const ok = await run(() => removeFromDocumentation(d, { by, reason }));
    if (ok) { setOpenKey(null); setPicked(p => { const n = new Set(p); n.delete(d.key); return n; }); }
    return ok;
  };
  // On hold / Resume (same logins as the steps).
  const onHold = (reason: string) => run(async () => { if (openItem) await holdDoc(openItem.d, { by, reason }); });
  const onResume = () => run(async () => { if (openItem) await resumeDoc(openItem.d, { by }); });
  // Restore (admins, "Removed" pill): back in Documentation at the step it was on.
  const [restoreErr, setRestoreErr] = useState('');
  const onRestore = async (it: DocItem) => {
    if (!isAdmin || busy) return;
    setRestoreErr('');
    setBusy(true);
    try { await restoreToDocumentation(it.d, { by }); }
    catch (e: any) { setRestoreErr(e?.message || 'Could not restore — check your connection.'); }
    finally { await onReload(); setBusy(false); }
  };
  const closeDrawer = useCallback(() => { setOpenKey(null); setActionError(''); }, []);

  const openBulk = (n: DocStepNo) => { setBulkForm(blankDocForm(n)); setBulkErr(''); setBulkStep(n); };
  const saveBulk = async () => {
    if (!bulkStep) return;
    const e = docStepError(bulkStep, bulkForm);
    if (e) { setBulkErr(e); return; }
    setBulkErr('');
    setBusy(true);
    const those = bulkItems;
    try {
      const res = await bulkCompleteDocStep(those.map(it => it.d), bulkStep, { ...bulkForm, by });
      await onReload();
      // Failed DOs stay ticked (and listed in the form), so they can be tried again.
      const failed = new Set(res.failed.map(f => f.doNumber));
      setPicked(p => { const n = new Set(p); for (const it of those) if (!failed.has(it.d.doNumber)) n.delete(it.d.key); return n; });
      if (res.failed.length) setBulkErr(`${res.ok.length} saved. Not saved: ${res.failed.map(f => `${f.doNumber} (${f.message})`).join('; ')}`);
      else setBulkStep(null);
    } catch (e: any) {
      setBulkErr(e?.message || 'Could not save — check your connection.');
    } finally { setBusy(false); }
  };

  const pills: { key: Pill; label: string }[] = [
    { key: 'all', label: 'All' }, { key: 'hold', label: 'On hold' }, { key: 'done', label: 'Done' },
    ...(isAdmin ? [{ key: 'removed' as Pill, label: 'Removed' }] : []),
  ];

  return (
    <>
      <div className="flex items-center gap-2 px-4 md:px-6 py-2.5 mt-4 bg-white border-b border-g200 flex-wrap">
        <div className="flex gap-[1px] bg-g100 border border-g200 rounded p-[2px] max-md:basis-full max-md:w-fit max-md:overflow-x-auto">
          {pills.map(p => (
            <div key={String(p.key)} onClick={() => pickPill(p.key)} className={pillCls(pill === p.key)}
              title={p.key === 'hold' ? 'DOs put on hold (TAT paused)' : p.key === 'done' ? `Done (last ${DONE_DAYS} days)` : p.key === 'removed' ? 'Removed from Documentation (admins only)' : 'All DOs in process (Steps 1–3), not on hold'}>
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
          selected={pill === 'done' ? 'done' : pill === 'all' ? tile : null}
          onSelect={pickTile} />
        {pickedItems.length > 0 && (
          <div className="flex items-center gap-2 flex-wrap bg-[#F2F7FD] border border-[#BFD7F0] rounded-[6px] px-3 py-2 text-[12px] text-blk">
            <b>{pickedItems.length}</b> DO{pickedItems.length === 1 ? '' : 's'} ticked
            {BULK_STEPS.filter(n => pickedAt(n).length > 0).map(n => (
              <button key={n} type="button" onClick={() => openBulk(n)} disabled={busy} title={`Step ${n} ${docStepDef(n).title} — the ticked DOs at Step ${n}`}
                className="text-[12px] font-semibold rounded-[5px] px-3 py-[6px] bg-blk text-white hover:bg-dark disabled:opacity-50 max-md:py-[10px]">{docStepDef(n).bulkButton} ({pickedAt(n).length})</button>
            ))}
            <button type="button" onClick={() => setPicked(new Set())} className="text-[12px] text-g600 hover:text-blk px-1">Clear</button>
          </div>
        )}
        {pill === 'removed' && isAdmin ? (
          <div className="thick-scroll flex-1 min-h-0 bg-white border border-g200 rounded-[6px] overflow-auto max-md:overflow-visible max-md:flex-none">
            {restoreErr && <div className="m-3 text-[12px] font-semibold text-[#9A0000] bg-[#FFEBEE] border border-[#FFCDD2] rounded px-3 py-2">{restoreErr}</div>}
            <div className={`hidden ${RM_GRID} sticky top-0 z-[1] px-3 py-[9px] bg-g100 border-b border-g200 font-mono text-[9.5px] font-bold tracking-[1.5px] uppercase text-g500`}>
              <div>LR No</div><div>Party Name</div><div>Invoice No</div><div>Was at</div><div>Removed by</div><div>Removed on</div><div>Reason</div><div></div>
            </div>
            {removedShown.length === 0 && <div className="text-center text-[12px] text-g400 py-12">No DOs removed from Documentation.</div>}
            {removedShown.map(it => {
              const r = it.removed!;
              const at = it.flow.state === 'done' ? 'Done' : `${stepLabel(it.flow.current!)} ${DOC_STEPS[it.flow.current! - 1].title}`;
              return (
                <div key={it.d.key} className={`${RM_GRID} flex flex-col gap-1 px-3 py-[10px] border-b border-g200 last:border-b-0`}>
                  <div className="min-w-0 text-[11.5px] text-g700"><span className="md:hidden text-g500">LR No: </span><LrValue link={it.link} /> <span className="font-mono text-[10.5px] text-g500">· DO {it.d.doNumber}</span></div>
                  <div className="min-w-0 text-[12px] text-g700 leading-snug break-words"><span className="md:hidden text-g500">Party: </span>{it.d.party?.trim() || '—'}</div>
                  <div className="min-w-0 text-[11.5px] text-g700"><span className="md:hidden text-g500">Invoice No: </span><InvoiceValue link={it.link} /></div>
                  <div className="min-w-0 text-[12px] text-blk"><span className="md:hidden text-g500">Was at: </span>{at}</div>
                  <div className="min-w-0 text-[12px] text-g700 break-words"><span className="md:hidden text-g500">Removed by: </span>{r.removed_by ? doerLabel(r.removed_by, roster) : '—'}</div>
                  <div className="min-w-0 text-[12px] text-g700"><span className="md:hidden text-g500">Removed on: </span>{fmtWhen(r.removed_at)}</div>
                  <div className="min-w-0 text-[12px] text-g700 break-words"><span className="md:hidden text-g500">Reason: </span>{r.removed_reason || <span className="text-g400">—</span>}</div>
                  <div>
                    <button type="button" onClick={() => void onRestore(it)} disabled={busy} title={`Back in Documentation at ${at}`}
                      className="text-[12px] font-semibold rounded-[5px] px-3 py-[6px] border border-g300 bg-white hover:bg-g100 disabled:opacity-50 max-md:py-[10px] max-md:w-full">Restore</button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : loading && items.length === 0
          ? <div className="flex-1 flex items-center justify-center text-[12px] text-g400">Loading DOs…</div>
          : (
            <div className="thick-scroll flex-1 min-h-0 bg-white border border-g200 rounded-[6px] overflow-auto max-md:overflow-visible max-md:flex-none">
              <div className={`hidden ${GRID} sticky top-0 z-[1] px-3 py-[9px] bg-g100 border-b border-g200 font-mono text-[9.5px] font-bold tracking-[1.5px] uppercase text-g500`}>
                <div>{tickableShown.length > 0 && <input type="checkbox" checked={allTicked} onChange={toggleAll} title="Tick all Step 1 / Step 2 DOs shown" className="w-[14px] h-[14px] accent-[#BB0000] cursor-pointer" />}</div>
                <div>LR No</div><div>Party Name</div><div>Invoice No</div><div>Transporter</div><div>Current step</div><div>Time</div>
              </div>
              {shown.length === 0 && <div className="text-center text-[12px] text-g400 py-12">No DOs here. DOs come in once Outward Step 13 (LR upload) is done.</div>}
              {shown.map(it => {
                const { d, flow } = it;
                const cur = flow.state === 'done' ? { top: 'DONE', title: 'LR hard copy filed' } : { top: stepLabel(flow.current!), title: DOC_STEPS[flow.current! - 1].title };
                const canTick = tickable(it);
                return (
                  <div key={d.key} role="button" tabIndex={0} onClick={() => { setOpenKey(d.key); setActionError(''); }}
                    onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpenKey(d.key); setActionError(''); } }}
                    className={`${GRID} flex flex-col gap-1.5 px-3 py-[10px] border-b border-g200 last:border-b-0 hover:bg-g100 focus:bg-g100 focus:outline-none cursor-pointer transition-colors ${d.deleted ? 'opacity-50' : ''} ${picked.has(d.key) && canTick ? 'bg-[#F2F7FD]' : ''}`}>
                    <div onClick={e => e.stopPropagation()} className={canTick ? '' : 'max-md:hidden'}>
                      {canTick && (
                        <label className="inline-flex items-center gap-2 text-[12px] text-g600 cursor-pointer max-md:py-1">
                          <input type="checkbox" checked={picked.has(d.key)} onChange={() => toggle(d.key)} onKeyDown={e => e.stopPropagation()}
                            className="w-[14px] h-[14px] accent-[#BB0000] cursor-pointer max-md:w-5 max-md:h-5" aria-label={`Tick DO ${d.doNumber} for ${docStepDef(flow.current!).bulkButton}`} />
                          <span className="md:hidden">Tick for {docStepDef(flow.current!).bulkButton}</span>
                        </label>
                      )}
                    </div>
                    {/* LR No + Invoice No: the same cells as the Outward list (LrValue / InvoiceValue). */}
                    <div className="min-w-0 text-[11.5px] text-g700">
                      <span className="md:hidden text-g500">LR No: </span><LrValue link={it.link} />
                      {d.deleted && <span className="md:block ml-2 md:ml-0 text-[10px] font-semibold text-g500">DO deleted</span>}
                    </div>
                    <div className="min-w-0 text-[12px] text-g700 leading-snug break-words"><span className="md:hidden text-g500">Party: </span>{d.party?.trim() || '—'}</div>
                    <div className="min-w-0 text-[11.5px] text-g700"><span className="md:hidden text-g500">Invoice No: </span><InvoiceValue link={it.link} /></div>
                    <div className="min-w-0 text-[12px] text-g700 leading-snug break-words"><span className="md:hidden text-g500">Transporter: </span>{d.transporter || '—'}</div>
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
          canRemove={canRemoveFromDocs(email)} onComplete={onComplete} onUndo={onUndo} onRemove={onRemove} onHold={onHold} onResume={onResume} onClose={closeDrawer} />
      )}

      {bulkStep && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/30" onClick={() => !busy && setBulkStep(null)} />
          <div className="relative w-full max-w-[440px] bg-white rounded-[8px] shadow-xl p-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3 mb-2">
              <div>
                <div className="font-mono text-[9px] font-bold tracking-[2px] uppercase text-red-mrt">Documentation · Step {bulkStep} {docStepDef(bulkStep).title}</div>
                <div className="font-serif text-[18px] text-blk leading-tight">{docStepDef(bulkStep).bulkButton} — {bulkItems.length} DO{bulkItems.length === 1 ? '' : 's'}</div>
              </div>
              <button type="button" onClick={() => setBulkStep(null)} disabled={busy} aria-label="Close" className="p-1 text-g400 hover:text-blk"><X size={18} /></button>
            </div>
            <div className="text-[11.5px] text-g600 mb-3 break-words">{bulkItems.map(it => it.d.doNumber).join(', ')}</div>
            <DocStepForm stepNo={bulkStep} value={bulkForm} onChange={v => { setBulkForm(v); setBulkErr(''); }} disabled={busy} />
            {bulkErr && <div className="mt-2 text-[12px] font-semibold text-[#9A0000]">{bulkErr}</div>}
            <div className="flex justify-end gap-2 mt-4">
              <button type="button" onClick={() => setBulkStep(null)} disabled={busy} className="text-[12.5px] font-semibold rounded-[5px] px-3 py-[8px] border border-g300 hover:bg-g100 disabled:opacity-50">Cancel</button>
              <button type="button" onClick={() => void saveBulk()} disabled={busy || bulkItems.length === 0}
                className="text-[12.5px] font-semibold rounded-[5px] px-3 py-[8px] bg-blk text-white hover:bg-dark disabled:opacity-50">{busy ? 'Saving…' : `${docStepDef(bulkStep).bulkButton} (${bulkItems.length})`}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
