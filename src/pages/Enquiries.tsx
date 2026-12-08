// 2026-09-07: added a 'Not Qualified' tab/status, matching the existing
// Won/Lost/Parked tabs — for enquiries that were never a genuine sales
// opportunity, at the user's request. See src/lib/types.ts's EnqStatus
// comment and src/components/DetailPanel.tsx's status <select> (where the
// status is actually changed) for the rest of this change. Not added to
// Dashboard/Analytics/DoerKPI's own status breakdowns — out of scope for
// this request, flag if the user wants those updated too.

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useAppStore } from '../store';
import { Badge, Button } from '../components/ui';
import { EntryDateFilter } from '../components/EntryDateFilter';
import FloatingHorizontalScrollbar from '../components/FloatingHorizontalScrollbar';
import { Search, Plus, ChevronsUpDown, ChevronUp, ChevronDown, Star } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { customerOfDoc, calculateAgeHours, fmtIST, isInDateRange, siteLabel, canDeleteRecords, nameTier, normalizeSearchText } from '../lib/utils';
import { EnqStatus } from '../lib/types';
import { supabase } from '../lib/supabase';
import { fetchAllRows } from '../lib/fetchAll';
import { friendlyDeleteError } from '../lib/cascadeDelete';

export function Enquiries() {
  const store = useAppStore();
  const { data, user, openDetailPanel, openAttachmentModal, deleteEnquiry } = store;
  const { globalSearchQuery } = store as any;
  const canDelete = canDeleteRecords(user?.email);
  const navigate = useNavigate();
  const [localSearch, setLocalSearch] = useState(() => new URLSearchParams(window.location.search).get('q') ?? '');
  const [entryDate, setEntryDate] = useState<string | null>(null);
  const [tab, setTab] = useState<'All' | 'Open' | EnqStatus | 'Sample'>('All');
  const [srcFilter, setSrcFilter] = useState('');
  const [urgFilter, setUrgFilter] = useState('');
  const [expandedRow, setExpandedRow] = useState<string | null>(null);
  const [siteQuery, setSiteQuery] = useState('');
  const [siteDebounced, setSiteDebounced] = useState('');
  const [sortCol, setSortCol] = useState<string>('recv');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [enqSamples, setEnqSamples] = useState<any[]>([]);
  const tableScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = setTimeout(() => setSiteDebounced(siteQuery), 250);
    return () => clearTimeout(t);
  }, [siteQuery]);

  // Seed/sync local search from global Topbar query (one-way: global → local only)
  useEffect(() => { setLocalSearch(globalSearchQuery); }, [globalSearchQuery]);

  useEffect(() => {
    fetchAllRows(() => supabase
      .from('samples')
      .select('id, sample_no, enq_ref, cust, product_name, quantity, unit, email_sent_at, status, outcome, client_email')
      .eq('source_module', 'enquiry')
      .order('created_at', { ascending: false })
      .order('id'))
      .then(({ data: rows }) => setEnqSamples(rows));
  }, []);

  const filteredEnqs = useMemo(() => {
    if (tab === 'Sample') return [];
    const lq = localSearch.trim().toLowerCase();
    const sq = siteDebounced.toLowerCase();
    const matchEnq = (e: any, q: string) =>
      normalizeSearchText(e.cust).includes(normalizeSearchText(q)) || e.id.toLowerCase().includes(q) ||
      e.items.some((i: any) => i.desc.toLowerCase().includes(q) || i.mat.toLowerCase().includes(q));
    const list = data.enquiries.filter(e => {
      if (!lq) {
        if (tab === 'Open' && e.status !== 'New' && e.status !== 'In Review') return false;
        else if (tab !== 'All' && tab !== 'Open' && e.status !== tab) return false;
      }
      if (lq && !matchEnq(e, lq)) return false;
      if (srcFilter && e.src !== srcFilter) return false;
      if (urgFilter && e.urg !== urgFilter) return false;
      if (!isInDateRange(e.created_at, entryDate ? { startDate: entryDate, endDate: entryDate } : null)) return false;
      if (sq) {
        const sl = siteLabel(customerOfDoc(e, data.customers), e.siteId) || '';
        const cust = customerOfDoc(e, data.customers);
        const site = (cust?.sites ?? []).find(s => s.id === e.siteId);
        const city = (site as any)?.city || '';
        if (!sl.toLowerCase().includes(sq) && !city.toLowerCase().includes(sq)) return false;
      }
      return true;
    });
    list.sort((a, b) => {
      let av: any, bv: any;
      if (sortCol === 'recv') { av = a.recv; bv = b.recv; }
      else if (sortCol === 'created_at') { av = a.created_at || ''; bv = b.created_at || ''; }
      else if (sortCol === 'cust') { av = a.cust.toLowerCase(); bv = b.cust.toLowerCase(); }
      else if (sortCol === 'status') { av = a.status; bv = b.status; }
      else if (sortCol === 'items') { av = a.items.length; bv = b.items.length; }
      else if (sortCol === 'age') { av = a.ageH; bv = b.ageH; }
      else { av = a.recv; bv = b.recv; }
      if (av < bv) return sortDir === 'asc' ? -1 : 1;
      if (av > bv) return sortDir === 'asc' ? 1 : -1;
      return 0;
    });
    if (lq) list.sort((a, b) => nameTier(a.cust, lq, [a.id]) - nameTier(b.cust, lq, [b.id]));
    return list;
  }, [data.enquiries, data.customers, localSearch, siteDebounced, tab, srcFilter, urgFilter, entryDate, sortCol, sortDir]);

  const totalItems = filteredEnqs.reduce((acc, e) => acc + e.items.length, 0);

  const statusCounts = {
    New: data.enquiries.filter(e => e.status === 'New').length,
    'In Review': data.enquiries.filter(e => e.status === 'In Review').length,
    Quoted: data.enquiries.filter(e => e.status === 'Quoted').length,
    Won: data.enquiries.filter(e => e.status === 'Won').length,
    Lost: data.enquiries.filter(e => e.status === 'Lost').length,
    Parked: data.enquiries.filter(e => e.status === 'Parked').length,
    // 2026-09-07: added at the user's request, its own tab/status like
    // Won/Lost/Parked — see src/lib/types.ts's EnqStatus comment.
    'Not Qualified': data.enquiries.filter(e => e.status === 'Not Qualified').length,
    All: data.enquiries.length,
    Open: data.enquiries.filter(e => e.status === 'New' || e.status === 'In Review').length,
    Sample: enqSamples.length,
  };

  const toggleSort = (col: string) => {
    if (sortCol === col) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortCol(col); setSortDir('asc'); }
  };
  const SortTh = ({ col, label, right, width }: { col: string; label: string; right?: boolean; width?: number }) => (
    <th onClick={() => toggleSort(col)}
      className={`font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase px-[13px] py-[9px] whitespace-nowrap border-b border-g200 cursor-pointer select-none hover:bg-g200 transition-colors ${right ? 'text-right' : 'text-left'} ${sortCol === col ? 'text-red-mrt bg-red-lt/40' : 'text-g500'}`}
      style={width ? { width } : undefined}>
      <span className="inline-flex items-center gap-1">
        {label}
        {sortCol === col ? (sortDir === 'asc' ? <ChevronUp size={9} /> : <ChevronDown size={9} />) : <ChevronsUpDown size={9} className="text-g300" />}
      </span>
    </th>
  );

  const TabSelect = ({ current, label, count }: { current: string, label: string, count?: number }) => {
    const isActive = tab === current || (tab === 'Open' && (current === 'New' || current === 'In Review'));
    return (
      <div
        onClick={() => setTab(current as any)}
        className={`px-[11px] py-1 rounded-[3px] text-[11.5px] font-medium cursor-pointer transition-colors whitespace-nowrap select-none max-md:py-[9px] max-md:text-[13px] max-md:shrink-0 ${isActive ? 'bg-white text-blk font-semibold shadow-[0_1px_3px_rgba(0,0,0,0.08)]' : 'text-g600 hover:text-blk'}`}
      >
        {label} {count !== undefined && `(${count})`}
      </div>
    );
  };

  const thCls = "font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase text-g500 px-[13px] py-[9px] whitespace-nowrap border-b border-g200 text-left";

  // Row actions — shared by the desktop table and the phone cards (same buttons, same handlers).
  const enqActions = (e: typeof data.enquiries[number]) => (
    <>
      <Button size="sm" variant="secondary" onClick={() => navigate(`/enquiries/new?id=${e.id}`)}>Edit</Button>
      <Button size="sm" variant="secondary" onClick={(ev) => { ev.stopPropagation(); openDetailPanel('enquiry', e.id); }}>Detail</Button>
      {!e.qRef && <Button size="sm" variant="ghost" onClick={(ev) => { ev.stopPropagation(); navigate(`/quotes/new?enqRef=${e.id}`); }}>Quote</Button>}
      <Button size="sm" variant="secondary" onClick={(ev) => { ev.stopPropagation(); openAttachmentModal('enquiry', e.id); }}>Docs</Button>
      <Button size="sm" variant="secondary" onClick={(ev) => { ev.stopPropagation(); navigate(`/sampling/new?enqRef=${encodeURIComponent(e.id)}&cust=${encodeURIComponent(e.cust)}&source=enquiry${e.items?.[0]?.desc ? `&prod=${encodeURIComponent(e.items[0].desc)}` : ''}`); }}>+ Sample</Button>
      {canDelete && (
        <Button size="sm" variant="ghost" className="text-red-500 hover:text-red-700 hover:bg-red-50" onClick={(ev) => {
          ev.stopPropagation();
          if (confirm(`Are you sure you want to delete ${e.id}? This cannot be undone.`)) deleteEnquiry(e.id).catch(err => alert(`Delete failed: ${friendlyDeleteError(err)}`));
        }}>Delete</Button>
      )}
    </>
  );
  // Phone card helpers (same rules as the table's Total Qty / Age cells).
  const enqTotalQty = (e: typeof data.enquiries[number]) => {
    const q = e.items.map(i => { const p = parseFloat(i.packing || ''); return p > 0 ? i.qty * p : i.qty > 0 ? i.qty : null; }).filter((x): x is number => x !== null);
    return q.length ? q.reduce((s, x) => s + x, 0) : null;
  };
  const enqAge = (h: number) => h < 1 ? { t: 'Now', c: 'text-sW' } : h < 4 ? { t: `${h.toFixed(1)}h`, c: 'text-sW' } : h < 24 ? { t: `${Math.round(h)}h`, c: 'text-sR' } : { t: `${Math.floor(h / 24)}d ${Math.round(h % 24)}h`, c: 'text-red-mrt' };
  // Bigger tap targets for the shared Buttons inside phone cards.
  const phoneBtns = 'flex gap-2 flex-wrap [&_button]:h-10 [&_button]:px-3 [&_button]:text-[11px]';

  return (
    // Phones (max-md): the whole page scrolls in <main> (no small inner list scroller).
    <div className="flex flex-col h-full animate-in fade-in duration-300 max-md:h-auto">
      <div className="pt-5 px-6 max-md:px-4">
        <div className="flex items-start justify-between gap-3 max-md:flex-col max-md:items-stretch">
          <div>
            <div className="font-mono text-[9px] font-bold tracking-[3px] uppercase text-red-mrt mb-1">
              Module 01
            </div>
            <h1 className="font-serif text-2xl text-blk tracking-tight leading-tight">
              Enquiry <em className="italic text-red-mrt">Register</em>
            </h1>
            <p className="text-xs text-g500 mt-1 font-light">All enquiries with line items.</p>
          </div>
          <div className="flex items-center gap-2 mt-1 shrink-0">
            <Button onClick={() => navigate('/enquiries/new')} variant="primary" className="gap-2 max-md:w-full max-md:justify-center max-md:h-11 max-md:text-[12px]">
              <Plus size={14} className="stroke-2" /> Log New Enquiry
            </Button>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 px-6 py-2.5 bg-white border-b border-g200 flex-wrap mt-0 max-md:px-4 max-md:mt-3">
        {/* Phones: status tabs = one sideways-scrolling row. */}
        <div className="flex gap-[1px] bg-g100 border border-g200 rounded p-[2px] max-md:w-full max-md:overflow-x-auto">
          <TabSelect current="All" label="All" count={statusCounts.All} />
          <TabSelect current="New" label="New" count={statusCounts.New} />
          <TabSelect current="In Review" label="In Review" count={statusCounts['In Review']} />
          <TabSelect current="Quoted" label="Quoted" count={statusCounts.Quoted} />
          <TabSelect current="Won" label="Won" count={statusCounts.Won} />
          <TabSelect current="Lost" label="Lost" count={statusCounts.Lost} />
          <TabSelect current="Parked" label="Parked" count={statusCounts.Parked} />
          {/* 2026-09-07: added at the user's request, same treatment as
              Won/Lost/Parked above. */}
          <TabSelect current="Not Qualified" label="Not Qualified" count={statusCounts['Not Qualified']} />
          <TabSelect current="Sample" label="Sample" count={statusCounts.Sample} />
        </div>

        <div className="w-px h-[18px] bg-g200 shrink-0 mx-1 max-md:hidden"></div>

        <div className="flex items-center gap-1.5 bg-white border border-g200 rounded px-2 h-7 min-w-[160px] transition-colors focus-within:border-red-mrt focus-within:ring-2 focus-within:ring-red-lt max-md:h-10 max-md:basis-full">
          <Search size={11} className="text-g400 shrink-0" />
          <input
            type="text"
            placeholder="Company, item, material..."
            value={localSearch}
            onChange={(e) => setLocalSearch(e.target.value)}
            className="bg-transparent border-none outline-none font-sans text-xs text-blk w-full placeholder:text-g400 max-md:text-[16px]"
          />
        </div>

        <select
          title="Filter by source"
          className="font-sans text-xs text-blk bg-white border border-g200 rounded py-1 pl-2 pr-6 cursor-pointer outline-none appearance-none bg-[url('data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'10\' height=\'6\'%3E%3Cpath d=\'M1 1l4 4 4-4\' stroke=\'%23888\' stroke-width=\'1.5\' fill=\'none\' stroke-linecap=\'round\'/%3E%3C/svg%3E')] bg-no-repeat bg-[right_7px_center] max-md:h-10 max-md:flex-1 max-md:text-[16px]"
          value={srcFilter}
          onChange={(e) => setSrcFilter(e.target.value)}
        >
          <option value="">All Sources</option>
          <option>Email</option>
          <option>Phone</option>
          <option>WhatsApp</option>
          <option>Exhibition</option>
          <option>Website</option>
          <option>Walk-in</option>
          <option>Referral</option>
          <option>IndiaMART</option>
          <option>Meta Ads</option>
          <option>LinkedIn</option>
        </select>

        <select
          title="Filter by urgency"
          className="font-sans text-xs text-blk bg-white border border-g200 rounded py-1 pl-2 pr-6 cursor-pointer outline-none appearance-none bg-[url('data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'10\' height=\'6\'%3E%3Cpath d=\'M1 1l4 4 4-4\' stroke=\'%23888\' stroke-width=\'1.5\' fill=\'none\' stroke-linecap=\'round\'/%3E%3C/svg%3E')] bg-no-repeat bg-[right_7px_center] max-md:h-10 max-md:flex-1 max-md:text-[16px]"
          value={urgFilter}
          onChange={(e) => setUrgFilter(e.target.value)}
        >
          <option value="">All Urgency</option>
          <option>Hot</option>
          <option>Urgent</option>
          <option>Normal</option>
          <option>Low</option>
        </select>

        <div className="flex items-center gap-1.5 bg-white border border-g200 rounded px-2 h-7 min-w-[140px] transition-colors focus-within:border-red-mrt focus-within:ring-2 focus-within:ring-red-lt max-md:h-10 max-md:basis-full">
          <Search size={11} className="text-g400 shrink-0" />
          <input
            type="text"
            placeholder="Unit / City..."
            value={siteQuery}
            onChange={e => setSiteQuery(e.target.value)}
            className="bg-transparent border-none outline-none font-sans text-xs text-blk w-full placeholder:text-g400 max-md:text-[16px]"
          />
        </div>

        <EntryDateFilter value={entryDate} onChange={setEntryDate} />

        <div className="ml-auto font-mono text-[10px] text-g500 max-md:text-[12px]">
          {tab === 'Sample'
            ? `${enqSamples.length} linked sample${enqSamples.length === 1 ? '' : 's'}`
            : `${filteredEnqs.length} enquiries · ${totalItems} items`}
        </div>
      </div>

      <div className="thick-scroll px-6 pb-7 pt-[14px] flex-1 overflow-y-auto max-md:px-4 max-md:flex-none max-md:overflow-visible">
        {/* Phones: one card per enquiry. Tap = expand line items + actions, like tapping the table row. */}
        <div className="md:hidden space-y-2">
          {tab !== 'Sample' ? (
            filteredEnqs.length === 0 ? <div className="bg-white border border-g200 rounded-[4px] p-6 text-center text-g400 text-[13px]">No enquiries match this filter</div>
            : filteredEnqs.map(e => {
              const isExpanded = expandedRow === e.id;
              const qty = enqTotalQty(e);
              const age = enqAge(e.ageH);
              const sl = siteLabel(customerOfDoc(e, data.customers), e.siteId);
              return (
                <div key={e.id} className={`bg-white border rounded-[4px] ${isExpanded ? 'border-red-mrt' : 'border-g200'}`}>
                  <button type="button" onClick={() => setExpandedRow(isExpanded ? null : e.id)} className="w-full text-left p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[12px] font-bold text-red-mrt">{e.id}</span>
                      <Badge status={e.status} />
                    </div>
                    <div className="text-[14px] font-semibold text-blk mt-1 leading-snug break-words">{e.cust}{sl ? <span className="font-normal text-g500"> — {sl}</span> : null}</div>
                    <div className="text-[13px] text-g600 mt-0.5 break-words">{e.items.map(i => i.desc).filter(Boolean).join(', ') || '—'}</div>
                    <div className="flex items-center flex-wrap gap-x-3 gap-y-1 mt-1.5 text-[12px] text-g600">
                      <span>{fmtIST(new Date(e.recv), 'dd MMM hh:mm a')}</span>
                      {qty !== null && <span className="font-mono text-blk">Qty {qty}</span>}
                      <span className={`font-mono font-bold ${age.c}`}>{age.t}</span>
                      {e.qRef && <span className="font-mono font-bold text-sQ ml-auto">{e.qRef}</span>}
                    </div>
                  </button>
                  {isExpanded && (
                    <div className="border-t border-g100 p-3 space-y-2.5">
                      <div className="space-y-1">
                        {e.items.map(i => {
                          const p = parseFloat(i.packing || '');
                          return (
                            <div key={i.seq} className="text-[13px] flex gap-2">
                              <span className="font-mono text-[12px] text-g400 w-4 shrink-0">{i.seq}</span>
                              <span className="min-w-0 flex-1 break-words"><span className="font-medium text-blk">{i.desc}</span>
                                <span className="text-g600"> · {i.qty}{i.packing ? ` × ${i.packing}` : ''}{i.qty > 0 && p > 0 ? ` = ${i.qty * p}` : ''}{i.packingType ? ` · ${i.packingType}` : ''}</span></span>
                            </div>
                          );
                        })}
                      </div>
                      <div className={phoneBtns}>{enqActions(e)}</div>
                      {!e.qRef && <Button variant="primary" className="w-full justify-center h-11" onClick={() => navigate(`/quotes/new?enqRef=${e.id}`)}>Convert to Quotation</Button>}
                      <div className="text-[12px] text-g500">By {e.authorizedPerson?.name || e.created_by || '−'}</div>
                    </div>
                  )}
                </div>
              );
            })
          ) : (
            enqSamples.length === 0 ? <div className="bg-white border border-g200 rounded-[4px] p-6 text-center text-g400 text-[13px]">No emailed samples linked to enquiries yet</div>
            : enqSamples.map(s => (
              <div key={s.id} className="bg-white border border-g200 rounded-[4px] p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[12px] font-bold text-red-mrt truncate">{s.enq_ref || s.sample_no || s.id}</span>
                  <Badge status={s.status} />
                </div>
                <div className="text-[14px] font-semibold text-blk mt-1 break-words">{s.cust}</div>
                <div className="text-[13px] text-g600 break-words">{s.product_name}{s.quantity != null ? ` · ${`${s.quantity} ${s.unit || ''}`.trim()}` : ''}</div>
                <div className="flex items-center justify-between gap-2 mt-1.5 text-[12px] text-g600">
                  <span>{s.email_sent_at ? `Emailed ${fmtIST(new Date(s.email_sent_at), 'dd MMM hh:mm a')}` : '—'}{s.outcome ? ` · ${s.outcome}` : ''}</span>
                  <div className={phoneBtns}><Button size="sm" variant="secondary" onClick={() => navigate(`/sampling/new?id=${s.id}`)}>Edit</Button></div>
                </div>
              </div>
            ))
          )}
        </div>
        {tab !== 'Sample' ? (
          <div ref={tableScrollRef} className="bg-white border border-g200 overflow-x-auto m-0 max-md:hidden">
            <table className="w-full border-collapse text-[12.5px]">
              <thead className="bg-g100">
                <tr>
                  <SortTh col="id"     label="ENQ No." />
                  <SortTh col="recv"   label="Received" />
                  <SortTh col="created_at"   label="Punched At" />
                  <SortTh col="cust"   label="Customer - Unit" />
                  {/* Source and Product Name columns hidden from the list (data still
                      saved; products show in the expanded row, search still matches them). */}
                  <th className="font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase text-g500 px-[13px] py-[9px] text-right whitespace-nowrap border-b border-g200">Total Qty</th>
                  <SortTh col="status" label="Status" />
                  <SortTh col="age"    label="Age" />
                  <th className="font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase text-g500 px-[13px] py-[9px] text-left whitespace-nowrap border-b border-g200">Quote Ref</th>
                  {/* w-[40%]: the table's spare width goes here, after the buttons. */}
                  <th className="w-[40%] font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase text-g500 px-[13px] py-[9px] text-left whitespace-nowrap border-b border-g200">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredEnqs.length === 0 ? (
                  <tr><td colSpan={9} className="text-center p-8 text-g400 text-[13px]">No enquiries match this filter</td></tr>
                ) : (
                  filteredEnqs.map(e => {
                    const d = new Date(e.recv); // Assuming ISO string is stored
                    const isExpanded = expandedRow === e.id;

                    return (
                      <React.Fragment key={e.id}>
                        <tr
                          className={`group transition-colors cursor-pointer border-b border-g100 last:border-b-0 hover:bg-red-mrt/5 ${isExpanded ? 'bg-red-mrt/5' : ''}`}
                          onClick={() => setExpandedRow(isExpanded ? null : e.id)}
                        >
                          <td className="px-[13px] py-[10px] align-top whitespace-nowrap"><span className="font-mono text-[10.5px] font-bold text-red-mrt">{e.id}</span></td>
                          <td className="px-[13px] py-[10px] align-top text-[11.5px] text-g600 whitespace-nowrap">{fmtIST(d, 'dd MMM hh:mm a')}</td>
                          <td className="px-[13px] py-[10px] align-top text-[11.5px] text-g600 whitespace-nowrap">
                            {e.created_at ? fmtIST(new Date(e.created_at), 'dd MMM hh:mm a') : '--'}
                          </td>
                          <td className="px-[13px] py-[10px] align-top">
                            {/* Capped so a very long name wraps instead of widening the column. */}
                            <div className="max-w-[340px]">
                              <div className="font-semibold">{e.cust}{(() => { const sl = siteLabel(customerOfDoc(e, data.customers), e.siteId); return sl ? <span className="font-normal text-g500"> — {sl}</span> : null; })()}</div>
                              {(() => { const saved = (e as any).customerTier as string; const t = saved || (() => { const ct = customerOfDoc(e, data.customers)?.tier; return ct || ''; })(); if (!t) return null; const cls = t === 'Gold' ? 'bg-amber-50 text-amber-700 border-amber-300' : t === 'Silver' ? 'bg-slate-100 text-slate-600 border-slate-300' : t === 'Bronze' ? 'bg-orange-50 text-orange-700 border-orange-300' : 'bg-g100 text-g500 border-g300'; return <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[9.5px] font-bold uppercase tracking-wide ${cls}`}>{t === 'Gold' && <Star size={8} className="fill-amber-500 stroke-amber-500" />}{t}</span>; })()}
                              <div className="text-[11px] text-g500">{e.contact}</div>
                            </div>
                          </td>
                          <td className="px-[13px] py-[10px] align-top">
                            {(() => {
                              // One number per enquiry: sum of each line's Total Qty
                              // (qty × packing, or qty when there's no packing).
                              const lineQtys = e.items.map(i => {
                                const packNum = parseFloat(i.packing || '');
                                return packNum > 0 ? i.qty * packNum : i.qty > 0 ? i.qty : null;
                              }).filter((q): q is number => q !== null);
                              return lineQtys.length === 0
                                ? <div className="text-g400 text-[11px] text-right">—</div>
                                : <div className="font-mono text-[11px] text-blk text-right">{lineQtys.reduce((s, q) => s + q, 0)}</div>;
                            })()}
                          </td>
                          <td className="px-[13px] py-[10px] align-top"><Badge status={e.status} /></td>
                          <td className="px-[13px] py-[10px] align-top font-mono text-[10.5px] font-bold whitespace-nowrap">
                            {e.ageH < 1 ? <span className="text-sW"><span className="inline-block w-[7px] h-[7px] rounded-full bg-sW mr-1"></span>Now</span> :
                             e.ageH < 4 ? <span className="text-sW"><span className="inline-block w-[7px] h-[7px] rounded-full bg-sW mr-1"></span>{e.ageH.toFixed(1)}h</span> :
                             e.ageH < 24 ? <span className="text-sR"><span className="inline-block w-[7px] h-[7px] rounded-full bg-sR mr-1"></span>{Math.round(e.ageH)}h</span> :
                             <span className="text-red-mrt"><span className="inline-block w-[7px] h-[7px] rounded-full bg-red-mrt mr-1 animate-pulse"></span>{Math.floor(e.ageH/24)}d {Math.round(e.ageH%24)}h</span>
                            }
                          </td>
                          <td className="px-[13px] py-[10px] align-top whitespace-nowrap">
                            {e.qRef ? <span className="font-mono text-[10.5px] font-bold text-sQ">{e.qRef}</span> : <span className="text-g400 text-[11px]">--</span>}
                          </td>
                          <td className="px-[13px] py-[10px] align-top" onClick={ev => ev.stopPropagation()}>
                            <div className="flex gap-1.5 flex-wrap">
                              {enqActions(e)}
                              <span className="text-[10px] font-mono text-g400 whitespace-nowrap ml-0.5">{e.authorizedPerson?.name || e.created_by || '−'}</span>
                            </div>
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr className="bg-red-mrt/[0.02] border-b-2 border-red-mrt">
                            <td colSpan={9} className="p-0">
                              <div className="p-[10px_16px]">
                                <div className="font-mono text-[8px] font-bold tracking-[2px] uppercase text-red-mrt mb-[7px]">Line Items -- {e.id}</div>
                                <table className="w-full border-collapse text-[11.5px] m-0">
                                  <thead className="bg-g100">
                                    <tr>
                                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g400 px-2.5 py-1.5 text-left border-b border-g200">#</th>
                                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g400 px-2.5 py-1.5 text-left border-b border-g200">Product Name</th>
                                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g400 px-2.5 py-1.5 text-right border-b border-g200">No of Barrels</th>
                                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g400 px-2.5 py-1.5 text-right border-b border-g200">Packing</th>
                                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g400 px-2.5 py-1.5 text-right border-b border-g200">Total Qty</th>
                                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g400 px-2.5 py-1.5 text-left border-b border-g200">Packing Type</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {e.items.map(i => {
                                      const packNum = parseFloat(i.packing || '');
                                      const totalQty = i.qty > 0 && packNum > 0 ? i.qty * packNum : null;
                                      return (
                                      <tr key={i.seq}>
                                        <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-mono text-[10px] text-g400 w-6">{i.seq}</td>
                                        <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-medium">{i.desc}</td>
                                        <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-mono text-[11.5px] font-bold text-right">{i.qty}</td>
                                        <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-mono text-[11px] text-right">{i.packing || '—'}</td>
                                        <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-mono text-[11.5px] font-bold text-right">{totalQty ?? '—'}</td>
                                        <td className="px-2.5 py-1.5 border-b border-g100 text-blk text-[11px] text-g600">{i.packingType || '—'}</td>
                                      </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                                {!e.qRef && (
                                  <div className="mt-2">
                                    <Button size="sm" variant="primary" onClick={() => navigate(`/quotes/new?enqRef=${e.id}`)}>Convert to Quotation</Button>
                                  </div>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div ref={tableScrollRef} className="bg-white border border-g200 overflow-x-auto m-0 max-md:hidden">
            <table className="w-full border-collapse text-[12.5px]">
              <thead className="bg-g100">
                <tr>
                  <th className={thCls}>Sample No</th>
                  <th className={thCls}>Enq Ref</th>
                  <th className={thCls}>Customer</th>
                  <th className={thCls}>Product</th>
                  <th className="font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase text-g500 px-[13px] py-[9px] whitespace-nowrap border-b border-g200 text-right">Qty Sent</th>
                  <th className={thCls}>Email Sent At</th>
                  <th className={thCls}>Status</th>
                  <th className={thCls}>Outcome</th>
                  <th className={thCls}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {enqSamples.length === 0 ? (
                  <tr><td colSpan={9} className="text-center p-8 text-g400 text-[13px]">No emailed samples linked to enquiries yet</td></tr>
                ) : (
                  enqSamples.map(s => (
                    <tr key={s.id} className="group border-b border-g100 last:border-b-0 hover:bg-red-mrt/5 transition-colors">
                      <td className="px-[13px] py-[10px] align-top">
                        <span className="font-mono text-[10.5px] font-bold text-red-mrt">{s.sample_no || s.id}</span>
                      </td>
                      <td className="px-[13px] py-[10px] align-top">
                        {s.enq_ref
                          ? <span className="font-mono text-[10.5px] font-bold text-red-mrt">{s.enq_ref}</span>
                          : <span className="text-g400 text-[11px]">—</span>}
                      </td>
                      <td className="px-[13px] py-[10px] align-top font-medium">{s.cust}</td>
                      <td className="px-[13px] py-[10px] align-top">{s.product_name}</td>
                      <td className="px-[13px] py-[10px] align-top text-right font-mono text-[11.5px]">
                        {s.quantity != null ? `${s.quantity} ${s.unit || ''}`.trim() : '—'}
                      </td>
                      <td className="px-[13px] py-[10px] align-top text-[11.5px] text-g600 whitespace-nowrap">
                        {s.email_sent_at ? fmtIST(new Date(s.email_sent_at), 'dd MMM hh:mm a') : '—'}
                      </td>
                      <td className="px-[13px] py-[10px] align-top"><Badge status={s.status} /></td>
                      <td className="px-[13px] py-[10px] align-top text-[11.5px] text-g600">
                        {s.outcome || <span className="text-g400">—</span>}
                      </td>
                      <td className="px-[13px] py-[10px] align-top">
                        <Button size="sm" variant="secondary" onClick={() => navigate(`/sampling/new?id=${s.id}`)}>Edit</Button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <FloatingHorizontalScrollbar containerRef={tableScrollRef} />
    </div>
  );
}
