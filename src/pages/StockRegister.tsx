// Stock Register (2026-10-06) — one page, two tabs:
//   Stock Summary — the lot-wise stock ledger (src/pages/StockSummary.tsx),
//                   unchanged; a Lot No there opens that lot's Stock Book.
//   Stock Book    — read-only passbook: one row per stock movement (INWARD
//                   and OUTWARD), with the barrels in / out and the barrels
//                   left in that lot after it.
// The active tab lives in the URL (?tab=summary | ?tab=book, plus &lot=<Lot No>
// when the Stock Book was opened from a Lot No), so a refresh stays put.
//
// No new tables or columns. Data is read with the same two queries Stock
// Summary and Stock Movements already use (stock_lots / stock_movements) and
// the same row mappers. Entries are still added / edited / deleted in Stock
// Movements only.
//
// BALANCE maths (Stock Book), per lot — matched to stock_lots by wh_lot_no,
// case-insensitive, the same way the Outward form matches a lot. Rows are
// taken in date order (then created_at); each inward adds its barrels
// (no_of_barrels), each outward takes its barrels (num_articles) away.
//   currentBarrels = qty_hariom + qty_reliable + qty_swastik + qty_balaji
//   Where the running total starts:
//     • first entry is an INWARD            → 0
//     • no inward rows (old imported lots)  → currentBarrels + all outward
//     • inward rows, but an outward first   → currentBarrels − inward + outward
//       (opening stock from before the first logged entry)
//   The last row should equal currentBarrels. It always does for the two
//   back-calculated starts; when starting from 0 it may not, and that lot's
//   last Balance then carries an amber "mismatch" tag.
// Worked out over ALL of the lot's rows, before any search / date filter —
// filtering only hides rows, it never changes a balance.
//
// 2026-10-06 (later): inward rows added; ALL movements are now loaded with
// no type filter in the query (paged, so more than 1000 rows still load) and
// split by type here, case-insensitively; a failed query is logged and shown
// on the page instead of silently reading as "0 entries".
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Search, RefreshCw, Warehouse, List, BookOpen, X, ArrowLeft } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { fmtDate, fmtIST, normalizeSearchText, isNoStockWarehouse } from '../lib/utils';
import { packingLabel, packingQty, NO_PACKING } from '../lib/packingText';
import { StockLot, StockMovement } from '../lib/types';
import { StockSummary, mapRow as mapLotRow } from './StockSummary';
import { mapRow as mapMovementRow } from './StockMovements';
import FloatingHorizontalScrollbar from '../components/FloatingHorizontalScrollbar';
import FloatingVerticalScrollbar from '../components/FloatingVerticalScrollbar';

type RegisterTab = 'summary' | 'book';

// Same pill look as the Dispatch page's "Table | Board" toggle.
// max-md: ≈40px pills on phones; desktop unchanged.
const pillCls = (active: boolean) => `px-[11px] py-1 rounded-[3px] text-[11.5px] font-medium cursor-pointer transition-colors whitespace-nowrap select-none max-md:py-[9px] max-md:text-[13px] max-md:shrink-0 max-md:flex-1 max-md:justify-center ${active ? 'bg-white text-blk font-semibold shadow-[0_1px_3px_rgba(0,0,0,0.08)]' : 'text-g600 hover:text-blk'}`;

const lotKey = (s?: string | null) => (s || '').trim().toLowerCase();
const isInward = (m: StockMovement) => String(m.type || '').trim().toLowerCase() === 'inward';
const isOutward = (m: StockMovement) => String(m.type || '').trim().toLowerCase() === 'outward';
// Barrels of one movement: Inward stores no_of_barrels, Outward num_articles.
const barrelsOf = (m: StockMovement) => Number(isInward(m) ? (m.noOfBarrels ?? m.numArticles) : (m.numArticles ?? m.noOfBarrels)) || 0;
const currentBarrels = (l: StockLot) => (l.qtyHariom ?? 0) + (l.qtyReliable ?? 0) + (l.qtySwastik ?? 0) + (l.qtyBalaji ?? 0);
// DATE column: DO Date (outward) / Inward Date (inward), else the day the
// entry was created (IST). yyyy-MM-dd.
const rowDate = (m: StockMovement) =>
  (isInward(m) ? m.inwardDate : m.doDate) || (m.created_at ? fmtIST(new Date(m.created_at), 'yyyy-MM-dd') : '');
// Inward entries store no supplier / party — only the Make — so they read
// "Inward · <Make>", or just "Inward".
const partyOf = (m: StockMovement) => {
  if (isInward(m)) return m.partyName || (m.make ? `Inward · ${m.make}` : 'Inward');
  return m.partyName === 'Other' ? (m.otherParty || 'Other') : (m.partyName || '');
};
// Wada DOs section only — the Stock Book shows the packing type instead (2026-12-26).
const brl = (n: number) => `${n.toLocaleString('en-IN')} brl`;
// The entry's own packing type: Outward stores packaging_type, Inward packing_type.
const packingOf = (m: StockMovement) => (isInward(m) ? m.packingType || m.packagingType : m.packagingType || m.packingType);

// PostgREST returns at most 1000 rows per request — page through so every row loads.
async function fetchAll(table: string, orderCol: string): Promise<{ rows: any[]; error: string }> {
  const rows: any[] = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from(table).select('*').order(orderCol, { ascending: true, nullsFirst: false }).order('id', { ascending: true }).range(from, from + PAGE - 1);
    if (error) { console.error(`Stock Register: could not load ${table}:`, error); return { rows, error: error.message || String(error) }; }
    rows.push(...(data || []));
    if (!data || data.length < PAGE) return { rows, error: '' };
  }
}

interface BookRow {
  m: StockMovement;
  lotNo: string;            // as typed on the outward entry ('' = none)
  date: string;             // yyyy-MM-dd
  party: string;
  inward: number | null;    // barrels in  (inward rows only)
  outward: number | null;   // barrels out (outward rows only)
  balance: number | null;   // null = no Lot No, or no matching stock lot
  unit: string;             // packing type of this entry, else of its lot, else "units"
  balanceUnit: string;      // packing type of the lot, else of this entry, else "units"
  mismatch: number | null;  // set on a lot's LAST row when its balance ≠ Stock Summary: the Stock Summary barrels
}

export function StockRegister() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab: RegisterTab = searchParams.get('tab') === 'book' ? 'book' : 'summary';
  const lotFilter = tab === 'book' ? (searchParams.get('lot') || '') : '';
  // 2026-12-15: ?from= = the in-app page the lot link was clicked on (Stock
  // Movements with its tab / pills / search, or Stock Summary with its
  // filters). "← Back" goes there; with no (or an unsafe) from, to Stock
  // Summary. Only same-site paths are accepted.
  const fromRaw = tab === 'book' ? (searchParams.get('from') || '') : '';
  const backTo = fromRaw.startsWith('/') && !fromRaw.startsWith('//') && !fromRaw.includes('\\') ? fromRaw : '/stock-register?tab=summary';
  const showBack = tab === 'book' && !!(lotFilter || fromRaw);

  const openTab = (t: RegisterTab, lot?: string, from?: string) => {
    const next: Record<string, string> = { tab: t };
    if (t === 'book' && lot) next.lot = lot;
    if (t === 'book' && lot && from) next.from = from;
    setSearchParams(next);
  };
  // Stock Summary lot click: first put its filters in its own URL (replace),
  // so browser Back restores them too, then open the Stock Book (push).
  const openLotFromSummary = (lot: string, from: string) => {
    navigate(from, { replace: true });
    openTab('book', lot, from);
  };

  // ALL lots (finished ones too — an old row still needs its lot to work out
  // a balance) + every inward and outward entry.
  const [lots, setLots] = useState<StockLot[]>([]);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [wadaDos, setWadaDos] = useState<StockMovement[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const load = async () => {
    setLoading(true);
    const [lotsRes, movRes] = await Promise.all([
      fetchAll('stock_lots', 'serial_no'),
      fetchAll('stock_movements', 'created_at'),
    ]);
    setLots(lotsRes.rows.map(mapLotRow));
    // 2026-11-03: Wada DOs are not linked to stock (no stock_lots change), so
    // they are not in the Stock Book.
    const allMoves = movRes.rows.map(mapMovementRow);
    setMovements(allMoves.filter(m => (isInward(m) || isOutward(m)) && !isNoStockWarehouse(m.warehouse)));
    // 2026-12-15: Wada DOs, shown read-only for a picked lot (never in the balance maths).
    setWadaDos(allMoves.filter(m => isOutward(m) && isNoStockWarehouse(m.warehouse)));
    setLoadError([lotsRes.error && `Stock lots: ${lotsRes.error}`, movRes.error && `Stock movements: ${movRes.error}`].filter(Boolean).join(' · '));
    setLoading(false);
  };
  useEffect(() => { load(); }, []);

  // Header stat boxes. Active lots = the lots listed on Stock Summary.
  const activeLots = useMemo(() => lots.filter(l => !l.isFinished), [lots]);
  const zeroBalanceLots = activeLots.filter(l => currentBarrels(l) === 0).length;
  const thisMonth = fmtIST(new Date(), 'yyyy-MM');
  const outwardThisMonth = movements.filter(m => isOutward(m) && rowDate(m).startsWith(thisMonth)).length;

  // Every inward / outward row with its balance, in passbook order: Lot No,
  // then date, then created_at. Rows without a Lot No go last.
  const bookRows = useMemo<BookRow[]>(() => {
    // First match wins, same as the Outward form's own lookup (limit 1).
    const lotByKey = new Map<string, StockLot>();
    for (const l of lots) { const k = lotKey(l.whLotNo); if (k && !lotByKey.has(k)) lotByKey.set(k, l); }

    const byLot = new Map<string, StockMovement[]>();
    for (const m of movements) {
      const k = lotKey(m.whLotNo);
      if (!byLot.has(k)) byLot.set(k, []);
      byLot.get(k)!.push(m);
    }
    const out: BookRow[] = [];
    const keys = [...byLot.keys()].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b, undefined, { numeric: true })));
    for (const k of keys) {
      const rows = byLot.get(k)!.slice().sort((a, b) =>
        rowDate(a).localeCompare(rowDate(b)) || (a.created_at || '').localeCompare(b.created_at || ''));
      const lot = k ? lotByKey.get(k) : undefined;
      const totalIn = rows.reduce((s, m) => s + (isInward(m) ? barrelsOf(m) : 0), 0);
      const totalOut = rows.reduce((s, m) => s + (isInward(m) ? 0 : barrelsOf(m)), 0);
      const current = lot ? currentBarrels(lot) : 0;
      // See the BALANCE maths note at the top of this file.
      let left = isInward(rows[0]) ? 0 : current - totalIn + totalOut;
      rows.forEach((m, i) => {
        const inward = isInward(m);
        const qty = barrelsOf(m);
        left += inward ? qty : -qty;
        const last = i === rows.length - 1;
        out.push({
          m, lotNo: (m.whLotNo || '').trim(), date: rowDate(m), party: partyOf(m),
          inward: inward ? qty : null, outward: inward ? null : qty,
          balance: lot ? left : null,
          unit: packingLabel(packingOf(m), lot?.packingType), balanceUnit: packingLabel(lot?.packingType, packingOf(m)),
          mismatch: lot && last && Math.abs(left - current) > 1e-6 ? current : null,
        });
      });
    }
    return out;
  }, [lots, movements]);

  // Stock Book toolbar filters.
  const [search, setSearch] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const hasFilters = !!(search || fromDate || toDate || lotFilter);
  const clearFilters = () => { setSearch(''); setFromDate(''); setToDate(''); if (lotFilter) openTab('book'); };

  const shownRows = useMemo(() => {
    const q = normalizeSearchText(search.trim());
    const lotK = lotKey(lotFilter);
    return bookRows.filter(r => {
      if (lotK && lotKey(r.lotNo) !== lotK) return false;
      if (fromDate && (!r.date || r.date < fromDate)) return false;
      if (toDate && (!r.date || r.date > toDate)) return false;
      if (!q) return true;
      return normalizeSearchText([r.lotNo, r.m.doNumber, r.party].filter(Boolean).join(' ')).includes(q);
    });
  }, [bookRows, search, fromDate, toDate, lotFilter]);
  // 2026-12-15: the picked lot's Wada DOs (Wada stock is kept outside the app,
  // so no inward / balance) — only when a lot is picked; same search / date
  // filters. Status per DO: Email Sent when any line of that DO was emailed.
  const wadaRows = useMemo(() => {
    const lotK = lotKey(lotFilter);
    if (!lotK) return [];
    const q = normalizeSearchText(search.trim());
    const emailed = new Set(wadaDos.filter(m => m.emailSentAt && m.doNumber).map(m => m.doNumber!.trim()));
    return wadaDos
      .filter(m => lotKey(m.whLotNo) === lotK)
      .map(m => ({ m, date: rowDate(m), party: partyOf(m), sent: !!m.emailSentAt || (!!m.doNumber && emailed.has(m.doNumber.trim())) }))
      .filter(r => (!fromDate || (!!r.date && r.date >= fromDate)) && (!toDate || (!!r.date && r.date <= toDate))
        && (!q || normalizeSearchText([r.m.whLotNo, r.m.doNumber, r.party, r.m.productName].filter(Boolean).join(' ')).includes(q)))
      .sort((a, b) => a.date.localeCompare(b.date) || (a.m.created_at || '').localeCompare(b.m.created_at || ''));
  }, [wadaDos, lotFilter, search, fromDate, toDate]);
  const hasWada = !loading && wadaRows.length > 0;
  const wadaOnly = hasWada && shownRows.length === 0;
  const shownLotCount = new Set(shownRows.map(r => lotKey(r.lotNo)).filter(Boolean)).size;
  const shownInwardTotal = shownRows.reduce((s, r) => s + (r.inward ?? 0), 0);
  const shownOutwardTotal = shownRows.reduce((s, r) => s + (r.outward ?? 0), 0);
  // One packing type in all filtered rows → its name, else "units".
  const shownUnits = new Set(shownRows.map(r => r.unit.toLowerCase()));
  const totalUnit = shownUnits.size === 1 ? shownRows[0].unit : NO_PACKING;
  // Lots whose passbook doesn't end on their Stock Summary barrels (all lots, not just the filtered ones).
  const mismatchLotCount = bookRows.filter(r => r.mismatch !== null).length;

  // Same single-scroll-container + sticky header set-up as the Stock Summary table.
  const tableScrollRef = useRef<HTMLDivElement>(null);
  // Header cells take the same alignment as their column's cells.
  const Th = ({ label, align = 'text-center' }: { label: string; align?: string }) => (
    <th className={`sticky top-0 z-10 bg-g100 font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase px-[13px] py-[9px] whitespace-nowrap border-b border-g200 text-g500 ${align}`}>
      {label}
    </th>
  );
  const dateInputCls = 'h-7 bg-white border border-g200 rounded px-2 font-sans text-xs text-blk outline-none focus:border-red-mrt focus:ring-2 focus:ring-red-lt max-md:h-10 max-md:text-[16px] max-md:flex-1 max-md:min-w-0';

  const tabs = (
    <div className="flex gap-[1px] bg-g100 border border-g200 rounded p-[2px] max-md:w-full">
      <div onClick={() => openTab('summary')} className={`flex items-center gap-1.5 ${pillCls(tab === 'summary')}`}>
        <List size={12} /> Stock Summary
      </div>
      <div onClick={() => openTab('book')} className={`flex items-center gap-1.5 ${pillCls(tab === 'book')}`}>
        <BookOpen size={12} /> Stock Book
      </div>
    </div>
  );

  return (
    // Phones (max-md): the whole page scrolls in <main>; stat boxes scroll sideways; cards instead of tables.
    <div className="flex flex-col h-full animate-in fade-in duration-300 max-md:h-auto">
      <div className="pt-5 px-6 max-md:px-4">
        {/* 2026-12-15: Stock Book opened from a Lot No → back to that exact view (Customer Leads' Back style). */}
        {showBack && (
          <button type="button" onClick={() => navigate(backTo)}
            title={backTo.startsWith('/stock-movements') ? 'Back to Stock Movements' : 'Back to Stock Summary'}
            className="inline-flex items-center gap-1.5 font-mono text-[9px] font-bold tracking-[1.5px] uppercase text-g600 border border-g200 bg-white rounded-[3px] px-2.5 py-1 mb-3 hover:border-red-mrt hover:text-red-mrt transition-colors max-md:h-10 max-md:text-[11px] max-md:px-3">
            <ArrowLeft size={11} /> Back
          </button>
        )}
        <div className="flex items-start justify-between gap-3 max-md:flex-col max-md:items-stretch">
          <div>
            <div className="font-mono text-[9px] font-bold tracking-[3px] uppercase text-red-mrt mb-1">Inventory</div>
            <h1 className="font-serif text-2xl text-blk tracking-tight leading-tight flex items-center gap-2">
              <Warehouse size={20} className="text-red-mrt shrink-0" />
              Stock <em className="italic text-red-mrt">Register</em>
            </h1>
            <p className="text-xs text-g500 mt-1 font-light">Lot-wise raw-material stock, with inward and outward history, by party / godown.</p>
          </div>
          {/* Same box styling as the Dispatch board's header counters. */}
          <div className="flex items-stretch gap-2 shrink-0 max-md:overflow-x-auto max-md:-mx-4 max-md:px-4 max-md:pb-1">
            {([
              ['Active lots', activeLots.length, 'bg-white text-blk'],
              [`Outward · ${fmtIST(new Date(), 'MMM')}`, outwardThisMonth, 'bg-[#E8F5E9] text-[#0B5C2A]'],
              ['Zero balance', zeroBalanceLots, 'bg-[#FFEBEE] text-[#9A0000]'],
            ] as const).map(([label, count, cls]) => (
              <div key={label} className={`border border-g200 rounded-[6px] px-3 py-1.5 min-w-[92px] max-md:shrink-0 ${cls}`}>
                <div className="font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase opacity-80 max-md:text-[10px] max-md:whitespace-nowrap">{label}</div>
                <div className="text-[22px] font-bold leading-tight">{loading ? '…' : count}</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {tab === 'summary' ? (
        <StockSummary tabs={tabs} onOpenLot={openLotFromSummary} onLotsChanged={load} />
      ) : (
        <div className="flex flex-col flex-1 min-h-0 max-md:flex-none">
          <div className="flex items-center gap-2 px-6 py-2.5 bg-white border-b border-g200 flex-wrap mt-4 max-md:px-4 max-md:[&>button]:h-10 max-md:[&>button]:min-w-10 max-md:[&>button]:text-[13px]">
            {tabs}
            <div className="w-px h-[18px] bg-g200 shrink-0 mx-1 max-md:hidden"></div>
            <div className="flex items-center gap-1.5 bg-white border border-g200 rounded px-2 h-7 min-w-[240px] transition-colors focus-within:border-red-mrt focus-within:ring-2 focus-within:ring-red-lt max-md:basis-full max-md:min-w-0 max-md:h-10">
              <Search size={11} className="text-g400 shrink-0" />
              <input
                type="text"
                placeholder="Lot no., DO no., party name..."
                value={search}
                onChange={e => setSearch(e.target.value)}
                className="bg-transparent border-none outline-none font-sans text-xs text-blk w-full placeholder:text-g400 max-md:text-[16px]"
              />
            </div>
            <label className="flex items-center gap-1.5 font-mono text-[9px] font-bold tracking-[1.5px] uppercase text-g500 max-md:text-[10.5px] max-md:flex-1 max-md:min-w-[140px]">
              From <input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)} className={dateInputCls} />
            </label>
            <label className="flex items-center gap-1.5 font-mono text-[9px] font-bold tracking-[1.5px] uppercase text-g500 max-md:text-[10.5px] max-md:flex-1 max-md:min-w-[140px]">
              To <input type="date" value={toDate} onChange={e => setToDate(e.target.value)} className={dateInputCls} />
            </label>
            {lotFilter && (
              <span className="inline-flex items-center gap-1 h-7 px-2 rounded-[3px] bg-red-lt-solid text-red-mrt font-mono text-[10.5px] font-bold whitespace-nowrap">
                Lot {lotFilter}
                <button type="button" onClick={() => openTab('book')} title="Show all lots" className="hover:opacity-70"><X size={11} /></button>
              </span>
            )}
            <button type="button" onClick={clearFilters} disabled={!hasFilters}
              className="h-7 px-2.5 rounded-[3px] border border-g200 bg-white text-[11.5px] font-medium text-g600 hover:text-blk hover:bg-g100 transition-colors disabled:opacity-40 disabled:cursor-default">
              Clear
            </button>
            <button type="button" onClick={load} title="Refresh"
              className="inline-flex items-center justify-center h-7 w-7 rounded-[3px] text-g500 hover:bg-g100 hover:text-blk transition-colors">
              <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
            </button>
            <div className="ml-auto font-mono text-[10px] text-g500 max-md:text-[12px]">
              {shownRows.length} entries · {shownLotCount} lots
              {hasWada && <span> · {wadaRows.length} Wada DO{wadaRows.length === 1 ? '' : 's'}</span>}
              {mismatchLotCount > 0 && <span className="text-amber-700" title="Lots whose last Balance doesn't match Stock Summary"> · {mismatchLotCount} mismatch</span>}
            </div>
          </div>
          {loadError && (
            <div className="px-6 py-2 bg-red-lt-solid border-b border-red-mrt/30 text-[11.5px] font-bold text-red-mrt">
              Could not load everything — {loadError}. Press Refresh to try again.
            </div>
          )}

          {/* 2026-12-15: with Wada DOs for the picked lot, this area scrolls as a
              whole (Stock Book table, then the "Wada DOs" section below it);
              a Wada-only lot shows just the Wada section instead of "No entries". */}
          <div className={`px-6 pt-[14px] flex-1 min-h-0 max-md:px-4 max-md:flex-none ${hasWada ? 'overflow-auto pb-4' : ''}`}>
            {/* Phones: one card per Stock Book entry (lot, date, DO no, party, in / out / balance). */}
            <div className={`md:hidden flex flex-col gap-2 ${wadaOnly ? 'hidden' : ''}`}>
              {loading ? (
                <div className="bg-white border border-g200 rounded-[6px] p-6 text-center text-g400 text-[13px]">Loading…</div>
              ) : shownRows.length === 0 ? (
                <div className="bg-white border border-g200 rounded-[6px] p-6 text-center text-g400 text-[13px]">No entries match this filter</div>
              ) : shownRows.map((r, idx) => {
                const prev = shownRows[idx - 1];
                const firstOfLot = !prev || lotKey(prev.lotNo) !== lotKey(r.lotNo);
                return (
                  <div key={r.m.id} className={`bg-white border border-g200 rounded-[6px] p-3 ${firstOfLot && idx > 0 ? 'mt-2' : ''}`}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-mono text-[13px] font-bold text-red-mrt">{r.lotNo || '—'}</div>
                        <div className="text-[14px] font-semibold text-blk break-words">{r.party || '—'}</div>
                        <div className="text-[12.5px] text-g600">{fmtDate(r.date)}</div>
                      </div>
                      {r.outward !== null ? (
                        <button type="button" title="Open this outward entry"
                          onClick={() => navigate(`/stock-movements/new-outward?movementId=${encodeURIComponent(r.m.id)}`)}
                          className="shrink-0 h-10 px-3 rounded-[4px] border border-g200 font-mono text-[12.5px] font-bold text-[#2563EB] underline underline-offset-2">
                          {r.m.doNumber || 'Open'}
                        </button>
                      ) : <span className="shrink-0 font-mono text-[11px] font-bold uppercase tracking-[1px] text-[#0B5C2A] bg-[#E8F5E9] rounded-[3px] px-2 py-1">Inward</span>}
                    </div>
                    <div className="grid grid-cols-3 gap-2 mt-2 pt-2 border-t border-g100 text-center">
                      <div><div className="font-mono text-[10px] uppercase tracking-[1px] text-g400">Inward</div><div className={`font-mono text-[13px] ${r.inward !== null ? 'font-bold text-[#0B5C2A]' : 'text-g400'}`}>{r.inward !== null ? `+${packingQty(r.inward, r.unit)}` : '—'}</div></div>
                      <div><div className="font-mono text-[10px] uppercase tracking-[1px] text-g400">Outward</div><div className={`font-mono text-[13px] ${r.outward !== null ? 'text-g700' : 'text-g400'}`}>{r.outward !== null ? packingQty(r.outward, r.unit) : '—'}</div></div>
                      <div><div className="font-mono text-[10px] uppercase tracking-[1px] text-g400">Balance</div><div className={`font-mono text-[13px] font-bold ${r.balance === null ? 'text-g400' : r.balance <= 0 ? 'text-red-mrt' : 'text-blk'}`}>{r.balance === null ? '—' : packingQty(r.balance, r.balanceUnit)}</div>
                        {r.mismatch !== null && <div className="text-[10.5px] font-bold uppercase text-amber-800">mismatch · {packingQty(r.mismatch, r.balanceUnit)}</div>}</div>
                    </div>
                  </div>
                );
              })}
            </div>
            <div ref={tableScrollRef} className={`table-scroll-hide-native-bar bg-white border border-g200 overflow-auto m-0 max-md:hidden ${wadaOnly ? 'hidden' : hasWada ? '' : 'h-full'}`}>
              {/* 2026-10-06: fixed layout + explicit widths so headers and cells line
                  up and the columns don't spread out. Party Name takes the rest
                  (at least 260px — the table's min-width is the sum of the columns). */}
              <table className="w-full min-w-[1020px] table-fixed border-collapse text-[12px]">
                <colgroup>
                  <col style={{ width: 60 }} />
                  <col style={{ width: 120 }} />
                  <col style={{ width: 120 }} />
                  <col style={{ width: 110 }} />
                  <col />
                  <col style={{ width: 110 }} />
                  <col style={{ width: 110 }} />
                  <col style={{ width: 130 }} />
                </colgroup>
                <thead className="bg-g100">
                  <tr>
                    <Th label="S.No." />
                    <Th label="Lot No" />
                    <Th label="Date" />
                    <Th label="DO No" />
                    <Th label="Party Name" />
                    <Th label="Inward" />
                    <Th label="Outward" />
                    <Th label="Balance" />
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr><td colSpan={8} className="text-center p-8 text-g400 text-[13px]">Loading…</td></tr>
                  ) : shownRows.length === 0 ? (
                    <tr><td colSpan={8} className="text-center p-8 text-g400 text-[13px]">No entries match this filter</td></tr>
                  ) : (
                    shownRows.map((r, idx) => {
                      // Thicker line after the last (shown) row of each lot.
                      const next = shownRows[idx + 1];
                      const lastOfLot = !!next && lotKey(next.lotNo) !== lotKey(r.lotNo);
                      return (
                        <tr key={r.m.id} className={`transition-colors hover:bg-red-mrt/5 ${lastOfLot ? 'border-b-2 border-g300' : 'border-b border-g100 last:border-b-0'}`}>
                          <td className="px-[13px] py-[9px] align-top text-center font-mono text-[11px] text-g500 whitespace-nowrap">{idx + 1}</td>
                          <td className="px-[13px] py-[9px] align-top text-center font-mono text-[10.5px] font-bold text-red-mrt truncate" title={r.lotNo || undefined}>{r.lotNo || '—'}</td>
                          <td className="px-[13px] py-[9px] align-top text-center text-g600 whitespace-nowrap">{fmtDate(r.date)}</td>
                          <td className="px-[13px] py-[9px] align-top text-center font-mono text-[10.5px] font-bold truncate">
                            {r.outward !== null ? (
                              <button type="button" title="Open this outward entry"
                                onClick={() => navigate(`/stock-movements/new-outward?movementId=${encodeURIComponent(r.m.id)}`)}
                                className="font-mono font-bold text-[#2563EB] underline underline-offset-2 hover:opacity-70">
                                {r.m.doNumber || 'Open'}
                              </button>
                            ) : <span className="text-g400 font-normal">—</span>}
                          </td>
                          <td className="px-[13px] py-[9px] align-top text-center font-semibold text-blk truncate" title={r.party || undefined}>{r.party || '—'}</td>
                          <td className={`px-[13px] py-[9px] align-top text-center font-mono text-[11px] ${r.inward !== null ? 'font-bold text-[#0B5C2A]' : 'text-g400'}`}>{r.inward !== null ? <div className="line-clamp-3 break-words" title={'+' + packingQty(r.inward, r.unit)}>{'+' + packingQty(r.inward, r.unit)}</div> : '—'}</td>
                          <td className={`px-[13px] py-[9px] align-top text-center font-mono text-[11px] ${r.outward !== null ? 'text-g600' : 'text-g400'}`}>{r.outward !== null ? <div className="line-clamp-3 break-words" title={packingQty(r.outward, r.unit)}>{packingQty(r.outward, r.unit)}</div> : '—'}</td>
                          <td className={`px-[13px] py-[9px] align-top text-center font-mono text-[11px] font-bold ${r.balance === null ? 'text-g400' : r.balance <= 0 ? 'text-red-mrt' : 'text-blk'}`}
                            title={r.balance === null ? (r.lotNo ? 'No stock lot matches this Lot No' : 'This entry has no Lot No') : undefined}>
                            {r.mismatch !== null && (
                              <span title={`Doesn't match Stock Summary (${packingQty(r.mismatch, r.balanceUnit)})`}
                                className="mr-1.5 inline-block align-middle font-sans text-[8.5px] font-bold uppercase tracking-wide text-amber-800 bg-amber-50 border border-amber-300 rounded-[3px] px-1 py-[1px] cursor-help">
                                mismatch
                              </span>
                            )}
                            {r.balance === null ? '—' : <div className="line-clamp-3 break-words" title={packingQty(r.balance, r.balanceUnit)}>{packingQty(r.balance, r.balanceUnit)}</div>}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
            {hasWada && (
              <div className={wadaOnly ? '' : 'mt-5'}>
                <div className="font-mono text-[9px] font-bold tracking-[2px] uppercase text-[#B45309] mb-1.5 max-md:text-[11px]">Wada DOs · Lot {lotFilter}</div>
                <div className="text-[11.5px] text-amber-900 bg-amber-50 border border-amber-300 rounded-[4px] px-3 py-2 mb-2 max-md:text-[13px]">
                  Wada lot: outward DOs only. Wada stock is kept outside EnqBoss, so no inward or balance is shown.
                </div>
                <div className="bg-white border border-g200 overflow-x-auto">
                  <table className="w-full min-w-[820px] border-collapse text-[12px]">
                    <thead className="bg-g100">
                      <tr>
                        <Th label="S.No." />
                        <Th label="DO Date" />
                        <Th label="DO No" />
                        <Th label="Party" />
                        <Th label="Product" />
                        <Th label="Barrels / Qty" />
                        <Th label="Status" />
                      </tr>
                    </thead>
                    <tbody>
                      {wadaRows.map((r, idx) => (
                        <tr key={r.m.id} className="border-b border-g100 last:border-b-0 hover:bg-red-mrt/5">
                          <td className="px-[13px] py-[9px] align-top text-center font-mono text-[11px] text-g500 whitespace-nowrap">{idx + 1}</td>
                          <td className="px-[13px] py-[9px] align-top text-center text-g600 whitespace-nowrap">{fmtDate(r.date)}</td>
                          <td className="px-[13px] py-[9px] align-top text-center font-mono text-[10.5px] font-bold whitespace-nowrap">
                            <button type="button" title="Open this outward entry"
                              onClick={() => navigate(`/stock-movements/new-outward?movementId=${encodeURIComponent(r.m.id)}`)}
                              className="font-mono font-bold text-[#2563EB] underline underline-offset-2 hover:opacity-70 max-md:min-h-[32px]">
                              {r.m.doNumber || 'Open'}
                            </button>
                          </td>
                          <td className="px-[13px] py-[9px] align-top text-center font-semibold text-blk">{r.party || '—'}</td>
                          <td className="px-[13px] py-[9px] align-top text-center text-g700">{r.m.productName || '—'}</td>
                          <td className="px-[13px] py-[9px] align-top text-center font-mono text-[11px] text-g600 whitespace-nowrap">
                            {brl(barrelsOf(r.m))}{r.m.totalQty != null ? ` · ${r.m.totalQty.toLocaleString('en-IN')} ${r.m.weightType || ''}`.trimEnd() : ''}
                          </td>
                          <td className="px-[13px] py-[9px] align-top text-center whitespace-nowrap">
                            <span className={`font-mono text-[10px] font-bold uppercase tracking-[1px] rounded-[3px] px-2 py-[2px] ${r.sent ? 'bg-[#E8F5E9] text-[#0B5C2A]' : 'bg-g100 text-g600'}`}>
                              {r.sent ? 'Email Sent' : 'Saved'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="mt-1.5 font-mono text-[10.5px] text-blk font-bold max-md:text-[12px]">
                  Wada DOs: {wadaRows.length} · {brl(wadaRows.reduce((s, r) => s + barrelsOf(r.m), 0))} out (not in the totals below)
                </div>
              </div>
            )}
          </div>
          <div className="flex items-center justify-between gap-4 px-6 pt-2 pb-5 text-[11px] text-g500 flex-wrap max-md:px-4 max-md:text-[12px] max-md:gap-2">
            <span>Click a Lot No on Stock Summary to open its Stock Book · inward and outward entries in date order · DO No opens the outward entry</span>
            <span className="font-mono text-[10.5px] text-blk font-bold whitespace-nowrap max-md:whitespace-normal max-md:text-[12px]">Total inward (filtered): {packingQty(shownInwardTotal, totalUnit)} · Total outward (filtered): {packingQty(shownOutwardTotal, totalUnit)}</span>
          </div>
          <FloatingHorizontalScrollbar containerRef={tableScrollRef} />
          <FloatingVerticalScrollbar containerRef={tableScrollRef} horizontalContainerRef={tableScrollRef} />
        </div>
      )}
    </div>
  );
}
