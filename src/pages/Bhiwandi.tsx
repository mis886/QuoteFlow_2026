import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { RefreshCw, Search } from 'lucide-react';
import { useAppStore } from '../store';
import { normalizeSearchText } from '../lib/utils';
import { actorLabel } from '../lib/loginPerson';
import {
  BhiwandiDO, BhiwandiTypeTab, DONE_DAYS, GodownStepRow, StepNo, StepOutcome, typeTabOf, isSelfPickupDO, stepsFor, type Checklist,
  canActBhiwandi, canDeleteBhiwandi, canViewBhiwandi, completeStep, deriveFlow, loadBhiwandi, markStockAvailable, removeFromBhiwandi,
  timeState, undoLastStep, uploadLr, saveLrNumber, showNo, stepLabel, S_LR,
} from '../lib/bhiwandiFlow';
import { linkBhiwandiLr, loadDoLinkInfo, setBhiwandiLrNumber, unlinkBhiwandiLr, type DoLinkInfo } from '../lib/bhiwandiDispatchLink';
import { BhiwandiTiles, TileCount, TileKey } from '../components/BhiwandiTiles';
import { BhiwandiItem, BhiwandiList } from '../components/BhiwandiList';
import { BhiwandiDrawer } from '../components/BhiwandiDrawer';
import { BhiwandiDocView } from '../components/BhiwandiDocView';
import { clearDocSteps, loadDocRows, type DocStepRow } from '../lib/bhiwandiDocFlow';
import { BhiwandiInwardView } from '../components/BhiwandiInwardView';
import { loadInward, type InwardEntry, type InwardStepRow } from '../lib/bhiwandiInwardFlow';

// /bhiwandi — Bhiwandi godown outward steps per DO (see src/lib/bhiwandiFlow.ts).
// Standalone: reads DOs from stock_movements, writes only godown_steps.

type Pill = 'open' | 'hold' | 'done';
type MainTab = 'outward' | 'docs' | 'inward';
const TIME_RANK = { late: 0, due_soon: 1, on_time: 2, none: 3, hold: 4, done: 5 } as const;
// max-md: taller, larger pills on phones (≈40px tap target); desktop unchanged.
const pillCls = (on: boolean) =>
  `px-3 py-[5px] rounded-[3px] text-[11.5px] cursor-pointer whitespace-nowrap transition-colors max-md:py-[9px] max-md:text-[13px] ${on ? 'bg-white text-blk font-semibold shadow-sm' : 'text-g500 hover:text-blk'}`;
/** Outward tiles: saved step no. → the number people see (S06 = full barrel photo, saved as 14). */
const outwardTileLabel = (no: number) => stepLabel(showNo(no));

export function Bhiwandi() {
  const { user, data } = useAppStore();
  const email = user?.email ?? null;
  const canView = canViewBhiwandi(email);
  const canAct = canActBhiwandi(email);
  const canDelete = canDeleteBhiwandi(email);

  const [dos, setDos] = useState<BhiwandiDO[]>([]);
  const [rows, setRows] = useState<GodownStepRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const [pill, setPill] = useState<Pill>('open');
  // Self Pickup / Delivery / All — kept in the URL (?type=self_pickup | delivery), like Dispatch's pills.
  const [searchParams, setSearchParams] = useSearchParams();
  const [typeTab, setTypeTab] = useState<BhiwandiTypeTab>(() => {
    const t = searchParams.get('type');
    if (t === 'portal') return 'porter';   // 2026-12-21: old ?type=portal link → Porter tab
    return t === 'self_pickup' || t === 'delivery' || t === 'porter' || t === 'direct_vehicle' ? t : 'all';
  });
  const pickType = (t: BhiwandiTypeTab) => {
    setTypeTab(t);
    setTile(null);
    setSearchParams(t === 'all' ? {} : { type: t }, { replace: true });
  };
  // 2026-12-21: [ Outward | Documentation ] — Documentation kept in the URL as ?tab=docs.
  // 2026-12-22: + Inward (?tab=inward).
  const [tab, setTab] = useState<MainTab>(() => { const t = searchParams.get('tab'); return t === 'docs' || t === 'inward' ? t : 'outward'; });
  // 2026-12-22: Documentation → [ Outward | Inward ], kept as ?tab=docs&doc=outward|inward.
  // Old ?tab=docs links (no doc=) open Documentation → Outward.
  const [docSub, setDocSub] = useState<'outward' | 'inward'>(() => (searchParams.get('doc') === 'inward' ? 'inward' : 'outward'));
  const pickTab = (t: MainTab) => {
    setTab(t);
    setOpenKey(null);
    setSearchParams(t === 'docs' ? { tab: 'docs', doc: docSub } : t === 'inward' ? { tab: 'inward' } : typeTab === 'all' ? {} : { type: typeTab }, { replace: true });
  };
  // 2026-12-22: back from the Inward form page (?tab=inward&open=<id>) → that entry's drawer opens; the param is then dropped.
  const [inOpenId] = useState(() => (searchParams.get('tab') === 'inward' ? searchParams.get('open') : null));
  useEffect(() => { if (inOpenId) setSearchParams({ tab: 'inward' }, { replace: true }); }, [inOpenId, setSearchParams]);
  const [inEntries, setInEntries] = useState<InwardEntry[]>([]);
  const [inSteps, setInSteps] = useState<InwardStepRow[]>([]);
  const [inError, setInError] = useState('');
  const pickDocSub = (d: 'outward' | 'inward') => {
    setDocSub(d);
    setSearchParams({ tab: 'docs', doc: d }, { replace: true });
  };
  const [docRows, setDocRows] = useState<DocStepRow[]>([]);
  const [docError, setDocError] = useState('');
  const [tile, setTile] = useState<TileKey | null>(null);
  const [search, setSearch] = useState('');
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [linkInfo, setLinkInfo] = useState<Map<string, DoLinkInfo>>(new Map());
  const linkSeq = useRef(0);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      // Documentation rows load next to the Outward ones; a failure there only shows on the Documentation tab.
      // Inward too (2026-12-22): a failure there only shows on the Inward tab.
      const [res, doc, inw] = await Promise.all([
        loadBhiwandi(),
        loadDocRows().then(r => ({ r, err: '' }), (e: any) => ({ r: null, err: e?.message || 'Could not load Documentation.' })),
        loadInward().then(r => ({ r, err: '' }), (e: any) => ({ r: null, err: e?.message || 'Could not load Inward.' })),
      ]);
      if (inw.r) { setInEntries(inw.r.entries); setInSteps(inw.r.steps); }
      setInError(inw.err);
      setDos(res.dos);
      setRows(res.rows);
      setLoadError('');
      if (doc.r) setDocRows(doc.r);
      setDocError(doc.err);
      // 2026-12-19: SO no. / invoice / LR columns — batched, after the list itself
      // (the list shows straight away; a failure here only leaves those columns "—").
      const seq = ++linkSeq.current;
      loadDoLinkInfo(res.dos.map(d => ({ key: d.key, orderId: d.orderId, dispatchRound: d.dispatchRound, selfPickup: isSelfPickupDO(d) })), res.rows)
        .then(m => { if (seq === linkSeq.current) setLinkInfo(m); }, () => { /* keep the last values; columns show "—" */ });
    } catch (e: any) {
      setLoadError(e?.message || 'Could not load Bhiwandi data.');
    } finally {
      setLoading(false);
      setNow(Date.now());
    }
  }, []);
  useEffect(() => { if (canView) void reload(); }, [canView, reload]);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);

  const items: BhiwandiItem[] = useMemo(() => {
    const byKey = new Map<string, GodownStepRow[]>();
    for (const r of rows) byKey.set(r.movement_key, [...(byKey.get(r.movement_key) || []), r]);
    return dos.filter(d => byKey.has(d.key)).map(d => {
      const flow = deriveFlow(byKey.get(d.key)!, isSelfPickupDO(d));
      return { d, flow, time: timeState(flow, now), link: linkInfo.get(d.key) };
    });
  }, [dos, rows, now, linkInfo]);

  const doneCutoff = now - DONE_DAYS * 86_400_000;
  const inPill = (it: BhiwandiItem, p: Pill) => p === 'done'
    ? it.flow.state === 'done' && (!it.flow.doneAt || new Date(it.flow.doneAt).getTime() >= doneCutoff)
    : it.flow.state === p;
  const q = normalizeSearchText(search.trim());
  const searchHit = items.filter(it => !q || [it.d.doNumber, it.d.party, it.d.transporter, it.d.fulfilmentType, ...it.d.lines.flatMap(l => [l.product, l.lot]),
    it.link?.soNumber, it.link?.invoiceNumber, it.link && it.link.lr !== 'na' ? it.link.lr.lrNumber : undefined]
    .some(v => normalizeSearchText(v || '').includes(q)));
  // Type pill counts = DOs of that type in the current status pill (Open / On hold / Done).
  const typeCount = (t: BhiwandiTypeTab) => searchHit.filter(it => (t === 'all' || typeTabOf(it.d) === t) && inPill(it, pill)).length;
  // Everything below (status pills, tiles, list) only sees the chosen type.
  const searched = typeTab === 'all' ? searchHit : searchHit.filter(it => typeTabOf(it.d) === typeTab);

  const tileCounts = new Map<TileKey, TileCount>();
  const bump = (k: TileKey, late: boolean) => { const c = tileCounts.get(k) || { count: 0, late: 0 }; c.count++; if (late) c.late++; tileCounts.set(k, c); };
  for (const it of searched) {
    if (inPill(it, 'open') && it.flow.current) bump(it.flow.current, it.time === 'late' && !it.d.deleted);
    else if (inPill(it, 'done')) bump('done', false);
  }

  const pickTile = (k: TileKey | null) => {
    setTile(k);
    if (k === 'done') setPill('done');
    else if (k !== null) setPill('open');
  };
  const pickPill = (p: Pill) => { setPill(p); setTile(null); };

  const shown = searched
    .filter(it => inPill(it, pill) && (tile === null || (tile === 'done' ? true : it.flow.current === tile)))
    .sort((a, b) => pill === 'done'
      ? (b.flow.doneAt || '').localeCompare(a.flow.doneAt || '')
      : Number(a.d.deleted) - Number(b.d.deleted) || TIME_RANK[a.time] - TIME_RANK[b.time] || (a.flow.plannedAt || '').localeCompare(b.flow.plannedAt || ''));

  const pillCount = (p: Pill) => searched.filter(it => inPill(it, p)).length;
  const lateCount = items.filter(it => it.time === 'late' && !it.d.deleted).length;
  const openItem = items.find(it => it.d.key === openKey) || null;

  const run = async (fn: () => Promise<void>): Promise<boolean> => {
    setBusy(true);
    setActionError('');
    try {
      await fn();
      await reload();
      return true;
    } catch (e: any) {
      setActionError(e?.message || 'Could not save — check your connection.');
      await reload();
      return false;
    } finally {
      setBusy(false);
    }
  };
  // bhiwandi@ (shared login): "bhiwandi@himalayaterpene.com (Kiran More)" — the name picked on the PIN screen.
  const by = actorLabel(email);
  const onComplete = async (stepNo: StepNo, outcome: StepOutcome, remark: string, file?: File,
    photos?: { sticker?: File; barrel?: File; stickerExtra?: File[]; barrelExtra?: File[] }, checklist?: Checklist, lrNumber?: string) => {
    let linkWarning = '';
    const ok = await run(async () => {
      if (!openItem || !canAct) return;
      const doNo = openItem.d.doNumber;
      // Step 13: both the LR file and the LR number — checked before uploading anything.
      if (stepNo === S_LR && !file) throw new Error('Upload the LR copy first.');
      if (stepNo === S_LR && !lrNumber?.trim()) throw new Error('Enter the LR number.');
      const filePath = file ? await uploadLr(doNo, file) : undefined;
      // Step 5 sticker photo / Step 6 full barrel photo. Any failed upload throws → error shown, step not saved.
      const stickerPhotoPath = photos?.sticker ? await uploadLr(doNo, photos.sticker, 'S05-sticker') : undefined;
      const barrelPhotoPath = photos?.barrel ? await uploadLr(doNo, photos.barrel, 'S06-barrel') : undefined;
      // Extras one by one (uploadLr names files by Date.now(), so sequential keeps names apart).
      const uploadAll = async (files: File[] | undefined, prefix: string) => {
        const paths: string[] = [];
        for (const f of files ?? []) paths.push(await uploadLr(doNo, f, prefix));
        return paths;
      };
      const stickerPhotoExtra = await uploadAll(photos?.stickerExtra, 'S05-sticker-extra');
      const barrelPhotoExtra = await uploadAll(photos?.barrelExtra, 'S06-barrel-extra');
      await completeStep(openItem.d, stepNo, outcome, { by, remark, filePath, lrNumber, stickerPhotoPath, barrelPhotoPath, stickerPhotoExtra, barrelPhotoExtra, checklist });
      // 2026-12-19: Step 13 LR (+ LR number) → also onto the DO's Dispatch entry (Dispatch
      // Step 10 then auto-completes). The Bhiwandi step stands even if this fails; no entry
      // yet = picked up when the entry page opens / saves.
      if (stepNo === S_LR && filePath) {
        try { await linkBhiwandiLr(openItem.d, filePath, by, new Date().toISOString(), lrNumber); }
        catch (e: any) { linkWarning = `Step ${showNo(S_LR)} saved — but Dispatch was not fully updated (${e?.message || 'check your connection'}). It is finished when the office opens or saves the Dispatch entry.`; }
      }
    });
    if (ok && linkWarning) setActionError(linkWarning);
    return ok;
  };
  const onStockAvailable = (remark: string) => run(async () => {
    if (!openItem || !canAct) return;
    await markStockAvailable(openItem.d, { by, remark });
  });
  // 2026-12-19: add / fix the LR No on the LR step that holds the file (Step 13, or old Step 12).
  // Then the same number onto the Dispatch entry's Bhiwandi LR item; a failure there only warns.
  const onSaveLrNumber = async (stepNo: number, value: string) => {
    let linkWarning = '';
    const ok = await run(async () => {
      if (!openItem || !canAct) return;
      const res = await saveLrNumber(openItem.d, stepNo, value);
      try { await setBhiwandiLrNumber(openItem.d, res.filePath, res.next); }
      catch (e: any) { linkWarning = `LR No saved — but Dispatch was not updated (${e?.message || 'check your connection'}).`; }
    });
    if (ok && linkWarning) setActionError(linkWarning);
    return ok;
  };
  // The drawer asks "Undo Step X …?" first and passes that step, so a stale screen can't undo a different one.
  // 2026-12-21: undoing the step that held the LR (Step 13, or the old Step 12) also takes
  // this DO's LR off its Dispatch entry; if no LR is left there, Dispatch Step 10 goes back
  // to pending (unless the documents were already sent — then only a warning). The
  // Bhiwandi undo stands even if Dispatch can't be updated (the entry page catches up).
  const onUndo = async (stepNo: number) => {
    let linkWarning = '';
    const ok = await run(async () => {
      if (!openItem || !canAct) return;
      const { clearedLr } = await undoLastStep(openItem.d, stepNo);
      if (!clearedLr) return;
      // 2026-12-21: the DO leaves Documentation — its doc steps go back to pending (History Log
      // line). If this fails, Documentation still ignores steps done before the next LR upload.
      try { await clearDocSteps(openItem.d, `Outward Step ${showNo(stepNo)} undone`); }
      catch (e: any) { linkWarning = `Undo saved — but its Documentation steps could not be cleared (${e?.message || 'check your connection'}).`; }
      try {
        const res = await unlinkBhiwandiLr(openItem.d, `Undo Step ${showNo(stepNo)} in Bhiwandi`);
        if (res.afterDocsSent) linkWarning = [linkWarning, 'LR removed after documents were sent — Dispatch steps were not changed. Tell the office.'].filter(Boolean).join(' ');
      } catch (e: any) {
        linkWarning = `${linkWarning ? `${linkWarning} ` : ''}Undo saved — but the LR could not be taken off Dispatch (${e?.message || 'check your connection'}). It is finished when the office opens the Dispatch entry.`;
      }
    });
    if (ok && linkWarning) setActionError(linkWarning);
    return ok;
  };
  // Delete = remove from Bhiwandi only (the DO and stock are untouched); closes the drawer.
  const onRemove = async (reason: string) => {
    if (!openItem || !canDelete) return false;
    const ok = await run(() => removeFromBhiwandi(openItem.d, { by, reason }));
    if (ok) setOpenKey(null);
    return ok;
  };
  const closeDrawer = useCallback(() => { setOpenKey(null); setActionError(''); }, []);

  if (!canView) {
    return <div className="p-8 text-[13px] text-g600">The Bhiwandi module is not available for this login.</div>;
  }

  return (
    // Phones: the page grows and <main> scrolls (no small nested list scroller under the tiles).
    <div className="flex flex-col h-full animate-in fade-in duration-300 max-md:h-auto">
      <div className="pt-5 px-4 md:px-6">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <div className="font-mono text-[9px] font-bold tracking-[3px] uppercase text-red-mrt mb-1">Godown</div>
            <h1 className="font-serif text-2xl text-blk tracking-tight leading-tight">Bhiwandi</h1>
            <p className="text-xs text-g500 mt-1 font-light">{tab === 'inward'
              ? 'Goods coming into the Bhiwandi godown — Step 1 is the “New Inward” form, then Steps 2–5.'
              : tab === 'docs' && docSub === 'inward'
              ? 'Inward documentation at the godown.'
              : tab === 'docs'
              ? 'LR hard copy from the godown to the main office — every DO whose Outward Step 14 (LR upload) is done.'
              : 'Outward steps for every emailed DO (all warehouses except Wada).'}</p>
          </div>
          <div className="flex gap-[1px] bg-g100 border border-g200 rounded p-[2px]">
            <div onClick={() => pickTab('outward')} className={pillCls(tab === 'outward')}>Outward</div>
            <div onClick={() => pickTab('docs')} className={pillCls(tab === 'docs')}>Documentation</div>
            <div onClick={() => pickTab('inward')} className={pillCls(tab === 'inward')}>Inward</div>
          </div>
        </div>
        {tab === 'docs' && (
          // Documentation sub-tabs — small segmented switch, fits on a phone.
          <div className="mt-3 flex items-center gap-2">
            <span className="font-mono text-[9px] font-bold tracking-[2px] uppercase text-g400">Documentation</span>
            <div className="flex gap-[1px] bg-g100 border border-g200 rounded p-[2px] w-fit">
              <div onClick={() => pickDocSub('outward')} className={pillCls(docSub === 'outward')}>Outward</div>
              <div onClick={() => pickDocSub('inward')} className={pillCls(docSub === 'inward')}>Inward</div>
            </div>
          </div>
        )}
      </div>

      {tab === 'inward' ? (
        <BhiwandiInwardView entries={inEntries} steps={inSteps} loadError={loadError || inError} now={now}
          loading={loading} email={email} roster={data.roster} onReload={reload} initialOpenId={inOpenId} />
      ) : tab === 'docs' && docSub === 'inward' ? (
        <div className="mx-4 md:mx-6 mt-4 bg-white border border-g200 rounded px-6 py-12 text-center">
          <div className="font-serif text-lg text-blk">Inward documentation — coming soon</div>
          <div className="text-xs text-g500 mt-1 font-light">The steps will be added here later.</div>
        </div>
      ) : tab === 'docs' ? (
        <BhiwandiDocView dos={dos} rows={rows} docRows={docRows} docError={loadError || docError} linkInfo={linkInfo} now={now}
          loading={loading} email={email} roster={data.roster} onReload={reload} />
      ) : (<>
      <div className="flex items-center gap-2 px-4 md:px-6 py-2.5 mt-4 bg-white border-b border-g200 flex-wrap">
        <div className="flex gap-[1px] bg-g100 border border-g200 rounded p-[2px]">
          <div onClick={() => pickType('all')} className={pillCls(typeTab === 'all')}>All ({typeCount('all')})</div>
          <div onClick={() => pickType('self_pickup')} className={`flex items-center gap-1.5 ${pillCls(typeTab === 'self_pickup')}`}>
            <span className="w-[7px] h-[7px] rounded-full bg-[#7C3AED] shrink-0" /> Self Pickup ({typeCount('self_pickup')})
          </div>
          <div onClick={() => pickType('delivery')} className={`flex items-center gap-1.5 ${pillCls(typeTab === 'delivery')}`}
            title="Delivery, Warehouse Transfer and DOs with no type set">
            <span className="w-[7px] h-[7px] rounded-full bg-[#2563EB] shrink-0" /> Delivery ({typeCount('delivery')})
          </div>
          <div onClick={() => pickType('porter')} className={`flex items-center gap-1.5 ${pillCls(typeTab === 'porter')}`}>
            <span className="w-[7px] h-[7px] rounded-full bg-[#DB2777] shrink-0" /> Porter ({typeCount('porter')})
          </div>
          <div onClick={() => pickType('direct_vehicle')} className={`flex items-center gap-1.5 ${pillCls(typeTab === 'direct_vehicle')}`}>
            <span className="w-[7px] h-[7px] rounded-full bg-[#0E7490] shrink-0" /> Direct Vehicle ({typeCount('direct_vehicle')})
          </div>
        </div>
        <div className="w-px h-[18px] bg-g200 shrink-0 mx-1 hidden sm:block"></div>
        <div className="flex gap-[1px] bg-g100 border border-g200 rounded p-[2px] max-md:basis-full max-md:w-fit">
          <div onClick={() => pickPill('open')} className={pillCls(pill === 'open')}>Open ({pillCount('open')})</div>
          <div onClick={() => pickPill('hold')} className={pillCls(pill === 'hold')}>On hold ({pillCount('hold')})</div>
          <div onClick={() => pickPill('done')} className={pillCls(pill === 'done')}>Done ({pillCount('done')})</div>
        </div>
        <div className="flex items-center gap-1.5 bg-white border border-g200 rounded px-2 h-8 w-full sm:w-auto sm:min-w-[260px] focus-within:border-red-mrt focus-within:ring-2 focus-within:ring-red-lt max-md:h-10 max-md:flex-1 max-md:min-w-0">
          <Search size={11} className="text-g400 shrink-0" />
          <input type="text" placeholder="DO no., party, product…" value={search} onChange={e => setSearch(e.target.value)}
            className="bg-transparent border-none outline-none font-sans text-xs text-blk w-full placeholder:text-g400 max-md:text-[16px]" />
        </div>
        <button type="button" onClick={() => void reload()} disabled={loading} title="Refresh"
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
        {loadError && <div className="text-[12px] font-semibold text-[#9A0000] bg-[#FFEBEE] border border-[#FFCDD2] rounded px-3 py-2">{loadError}</div>}
        <BhiwandiTiles counts={tileCounts} selected={tile} onSelect={pickTile} steps={stepsFor(typeTab === 'self_pickup')} labelOf={outwardTileLabel} />
        {loading && items.length === 0
          ? <div className="flex-1 flex items-center justify-center text-[12px] text-g400">Loading DOs…</div>
          : <BhiwandiList items={shown} now={now} onOpen={k => { setOpenKey(k); setActionError(''); }} />}
      </div>

      {openItem && (
        <BhiwandiDrawer item={openItem} now={now} roster={data.roster} canAct={canAct} canDelete={canDelete} busy={busy} error={actionError}
          onComplete={onComplete} onStockAvailable={onStockAvailable} onUndo={onUndo} onRemove={onRemove} onSaveLrNumber={onSaveLrNumber} onClose={closeDrawer} />
      )}
      </>)}
    </div>
  );
}
