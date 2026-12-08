import React, { useState, useEffect, useMemo } from 'react';
import { useAppStore } from '../store';
import { Badge, Button } from '../components/ui';
import { EntryDateFilter } from '../components/EntryDateFilter';
import { Search, Plus, Send, ChevronsUpDown, ChevronUp, ChevronDown, Star } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { QuoteStatus } from '../lib/types';
import { customerOfDoc, formatINR, fmtIST, isInDateRange, siteLabel, canDeleteRecords, nameTier, normalizeSearchText, getCurrentQuoteItems, getEffectiveTotals } from '../lib/utils';
import { generateQuotePDF } from '../lib/pdfGenerator';
import { supabase } from '../lib/supabase';
import { fetchAllRows } from '../lib/fetchAll';
import { friendlyDeleteError } from '../lib/cascadeDelete';

export function Quotes() {
  const store = useAppStore();
  const { data, user, openDetailPanel, openAttachmentModal, updateQuote, deleteQuote, addFollowUpLog } = store;
  const canDelete = canDeleteRecords(user?.email);
  const { globalSearchQuery } = store as any;
  const navigate = useNavigate();
  const [localSearch, setLocalSearch] = useState(() => new URLSearchParams(window.location.search).get('q') ?? '');
  const [entryDate, setEntryDate] = useState<string | null>(null);
  const [tab, setTab] = useState<'All' | QuoteStatus | 'Sample'>('All');
  const [custFilter, setCustFilter] = useState('');
  const [expandedRow, setExpandedRow] = useState<string | null>(null);
  const [poReceivedIds, setPoReceivedIds] = useState<Set<string>>(new Set());
  const [siteQuery, setSiteQuery] = useState('');
  const [siteDebounced, setSiteDebounced] = useState('');
  const [sortCol, setSortCol] = useState('date');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [quoteSamples, setQuoteSamples] = useState<any[]>([]);

  useEffect(() => {
    const t = setTimeout(() => setSiteDebounced(siteQuery), 250);
    return () => clearTimeout(t);
  }, [siteQuery]);

  // Seed/sync local search from global Topbar query (one-way: global → local only)
  useEffect(() => { setLocalSearch(globalSearchQuery); }, [globalSearchQuery]);

  useEffect(() => {
    fetchAllRows(() => supabase.from('po_submissions').select('quote_id').order('id')).then(({ data: rows }) => {
      setPoReceivedIds(new Set(rows.map((r: any) => r.quote_id)));
    });
  }, []);

  useEffect(() => {
    fetchAllRows(() => supabase
      .from('samples')
      .select('id, sample_no, quote_ref, cust, product_name, quantity, unit, email_sent_at, status, outcome, client_email')
      .eq('source_module', 'quotation')
      .order('created_at', { ascending: false })
      .order('id'))
      .then(({ data: rows }) => setQuoteSamples(rows));
  }, []);

  const filteredQuotes = useMemo(() => {
    if (tab === 'Sample') return [];
    const qs = localSearch.toLowerCase();
    const sq = siteDebounced.toLowerCase();
    const list = data.quotes.filter(q => {
      if (!qs && tab !== 'All' && q.status !== tab) return false;
      if (qs) {
        const qsNorm = normalizeSearchText(qs);
        const match = normalizeSearchText(q.cust).includes(qsNorm) || q.id.toLowerCase().includes(qs) ||
          q.items.some(i => i.desc.toLowerCase().includes(qs));
        if (!match) return false;
      }
      if (custFilter && q.cust !== custFilter) return false;
      if (!isInDateRange(q.date, entryDate ? { startDate: entryDate, endDate: entryDate } : null)) return false;
      if (sq) {
        const sl = siteLabel(customerOfDoc(q, data.customers), (q as any).siteId) || '';
        const cust = customerOfDoc(q, data.customers);
        const site = (cust?.sites ?? []).find((s: any) => s.id === (q as any).siteId);
        const city = (site as any)?.city || '';
        if (!sl.toLowerCase().includes(sq) && !city.toLowerCase().includes(sq)) return false;
      }
      return true;
    });
    list.sort((a, b) => {
      let av: any, bv: any;
      if (sortCol === 'date') { av = a.date; bv = b.date; }
      else if (sortCol === 'cust') { av = a.cust.toLowerCase(); bv = b.cust.toLowerCase(); }
      else if (sortCol === 'status') { av = a.status; bv = b.status; }
      // "value" = Grand Total (the Value excl. GST column was removed from the list).
      else if (sortCol === 'value') { av = getEffectiveTotals(a).grandTotal; bv = getEffectiveTotals(b).grandTotal; }
      else if (sortCol === 'sent_at') { av = a.sent_at || ''; bv = b.sent_at || ''; }
      else { av = a.date; bv = b.date; }
      if (av < bv) return sortDir === 'asc' ? -1 : 1;
      if (av > bv) return sortDir === 'asc' ? 1 : -1;
      return 0;
    });
    if (qs) list.sort((a, b) => nameTier(a.cust, qs, [a.id]) - nameTier(b.cust, qs, [b.id]));
    return list;
  }, [data.quotes, data.customers, localSearch, siteDebounced, tab, custFilter, entryDate, sortCol, sortDir]);

  const statusCounts = {
    Draft: data.quotes.filter(q => q.status === 'Draft').length,
    Sent: data.quotes.filter(q => q.status === 'Sent').length,
    Won: data.quotes.filter(q => q.status === 'Won').length,
    Lost: data.quotes.filter(q => q.status === 'Lost').length,
    Parked: data.quotes.filter(q => q.status === 'Parked').length,
    All: data.quotes.length,
    Sample: quoteSamples.length,
  };

  const customers = Array.from(new Set(data.quotes.map(q => q.cust)));

  const TabSelect = ({ current, label, count }: { current: string, label: string, count?: number }) => {
    const isActive = tab === current;
    return (
      <div
        onClick={() => setTab(current as any)}
        className={`px-[11px] py-1 rounded-[3px] text-[11.5px] font-medium cursor-pointer transition-colors whitespace-nowrap select-none max-md:py-[9px] max-md:text-[13px] max-md:shrink-0 ${isActive ? 'bg-white text-blk font-semibold shadow-[0_1px_3px_rgba(0,0,0,0.08)]' : 'text-g600 hover:text-blk'}`}
      >
        {label} {count !== undefined && `(${count})`}
      </div>
    );
  };

  const toggleSort = (col: string) => {
    if (sortCol === col) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortCol(col); setSortDir('asc'); }
  };
  const SortTh = ({ col, children, right }: { col: string; children: React.ReactNode; right?: boolean }) => {
    const active = sortCol === col;
    return (
      <th
        className={`font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase text-g500 px-[13px] py-[9px] whitespace-nowrap border-b border-g200 cursor-pointer select-none hover:text-blk group ${right ? 'text-right' : 'text-left'}`}
        onClick={() => toggleSort(col)}
      >
        <span className="inline-flex items-center gap-1">
          {children}
          {active ? (sortDir === 'asc' ? <ChevronUp size={10} className="text-red-mrt" /> : <ChevronDown size={10} className="text-red-mrt" />) : <ChevronsUpDown size={10} className="text-g300 group-hover:text-g400" />}
        </span>
      </th>
    );
  };

  const thCls = "font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase text-g500 px-[13px] py-[9px] whitespace-nowrap border-b border-g200 text-left";

  // Row actions — shared by the desktop table and the phone cards (same buttons, same handlers).
  const quoteActions = (q: typeof data.quotes[number]) => (
    <>
      <Button size="sm" variant="secondary" onClick={() => navigate(`/quotes/new?id=${q.id}`)}>Edit</Button>
      <Button size="sm" variant="secondary" onClick={(ev) => { ev.stopPropagation(); openDetailPanel('quote', q.id); }}>Detail</Button>
      <Button size="sm" variant="secondary" onClick={(ev) => {
        ev.stopPropagation();
        const cust = customerOfDoc(q, data.customers);
        const unit = q.unitId ? data.units.find(u => u.id === q.unitId) : data.units.find(u => u.is_default);
        const sig = data.signatories.find(s => s.is_default);
        generateQuotePDF(q, cust, data.settings, sig, true, unit);
      }}>PDF</Button>
      <Button size="sm" variant="secondary" onClick={(ev) => { ev.stopPropagation(); openAttachmentModal('quote', q.id); }}>Docs</Button>
      <Button size="sm" variant="secondary" onClick={(ev) => { ev.stopPropagation(); navigate(`/sampling/new?quoteRef=${encodeURIComponent(q.id)}&cust=${encodeURIComponent(q.cust)}&source=quotation${q.items?.[0]?.desc ? `&prod=${encodeURIComponent(q.items[0].desc)}` : ''}`); }}>+ Sample</Button>
      {q.status === 'Draft' && (
        <Button size="sm" variant="primary" onClick={async (ev) => {
          ev.stopPropagation();
          const now = new Date().toISOString();
          await updateQuote(q.id, { status: 'Sent', sent_at: now });
          await addFollowUpLog(q.id, { ts: now, who: 'System', channel: 'Email', note: `Quote sent — ${q.id}` }, null, null, '');
        }} className="gap-1.5">
          <Send size={12} /> Mark Sent
        </Button>
      )}
      {(q.status === 'Won' || q.status === 'Sent') && (
        (() => {
          const isOrdered = data.orders.some(o => o.quoteRef === q.id);
          return isOrdered ? (
            <Button size="sm" variant="secondary" disabled className="bg-g100 text-g400 cursor-not-allowed">Ordered</Button>
          ) : (
            <Button size="sm" variant="success" onClick={() => navigate(`/orders/new?quoteRef=${q.id}`)} className="btn-order active:scale-95 transition-transform">Order</Button>
          );
        })()
      )}
      {canDelete && (
        <Button size="sm" variant="ghost" className="text-red-500 hover:text-red-700 hover:bg-red-50" onClick={(ev) => {
          ev.stopPropagation();
          if (confirm(`Are you sure you want to delete ${q.id}? This action cannot be undone.`)) deleteQuote(q.id).catch(err => alert(`Delete failed: ${friendlyDeleteError(err)}`));
        }}>Delete</Button>
      )}
    </>
  );
  // Bigger tap targets for the shared Buttons inside phone cards.
  const phoneBtns = 'flex gap-2 flex-wrap [&_button]:h-10 [&_button]:px-3 [&_button]:text-[11px]';

  return (
    // Phones (max-md): the whole page scrolls in <main> (no small inner list scroller).
    <div className="flex flex-col h-full animate-in fade-in duration-300 max-md:h-auto">
      <div className="pt-5 px-6 max-md:px-4">
        <div className="flex items-start justify-between gap-3 max-md:flex-col max-md:items-stretch">
          <div>
            <div className="font-mono text-[9px] font-bold tracking-[3px] uppercase text-red-mrt mb-1">
              Module 02
            </div>
            <h1 className="font-serif text-2xl text-blk tracking-tight leading-tight">
              Quotations <em className="italic text-red-mrt">Register</em>
            </h1>
            <p className="text-xs text-g500 mt-1 font-light">All quotes. Click row to expand line items.</p>
          </div>
          <div className="flex items-center gap-2 mt-1 shrink-0">
            <Button onClick={() => navigate('/quotes/new')} variant="primary" className="gap-2 max-md:w-full max-md:justify-center max-md:h-11 max-md:text-[12px]">
              <Plus size={14} className="stroke-2" /> New Quote
            </Button>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 px-6 py-2.5 bg-white border-b border-g200 flex-wrap mt-0 max-md:px-4 max-md:mt-3">
        {/* Phones: status tabs = one sideways-scrolling row. */}
        <div className="flex gap-[1px] bg-g100 border border-g200 rounded p-[2px] max-md:w-full max-md:overflow-x-auto">
          <TabSelect current="All" label="All" count={statusCounts.All} />
          <TabSelect current="Draft" label="Draft" count={statusCounts.Draft} />
          <TabSelect current="Sent" label="Sent" count={statusCounts.Sent} />
          <TabSelect current="Won" label="Won" count={statusCounts.Won} />
          <TabSelect current="Lost" label="Lost" count={statusCounts.Lost} />
          <TabSelect current="Parked" label="Parked" count={statusCounts.Parked} />
          <TabSelect current="Sample" label="Sample" count={statusCounts.Sample} />
        </div>

        <div className="w-px h-[18px] bg-g200 shrink-0 mx-1 max-md:hidden"></div>

        <div className="flex items-center gap-1.5 bg-white border border-g200 rounded px-2 h-7 min-w-[160px] transition-colors focus-within:border-red-mrt focus-within:ring-2 focus-within:ring-red-lt max-md:h-10 max-md:basis-full">
          <Search size={11} className="text-g400 shrink-0" />
          <input
            type="text"
            placeholder="Company, item, quote no..."
            value={localSearch}
            onChange={(e) => setLocalSearch(e.target.value)}
            className="bg-transparent border-none outline-none font-sans text-xs text-blk w-full placeholder:text-g400 max-md:text-[16px]"
          />
        </div>

        <select
          title="Filter by customer"
          className="font-sans text-xs text-blk bg-white border border-g200 rounded py-1 pl-2 pr-6 cursor-pointer outline-none appearance-none bg-[url('data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'10\' height=\'6\'%3E%3Cpath d=\'M1 1l4 4 4-4\' stroke=\'%23888\' stroke-width=\'1.5\' fill=\'none\' stroke-linecap=\'round\'/%3E%3C/svg%3E')] bg-no-repeat bg-[right_7px_center] max-md:h-10 max-md:basis-full max-md:min-w-0 max-md:text-[16px]"
          value={custFilter}
          onChange={(e) => setCustFilter(e.target.value)}
        >
          <option value="">All Customers</option>
          {customers.map(c => <option key={c} value={c}>{c}</option>)}
        </select>

        <EntryDateFilter value={entryDate} onChange={setEntryDate} />

        <div className="flex items-center gap-1.5 bg-white border border-g200 rounded px-2 h-7 min-w-[140px] transition-colors focus-within:border-red-mrt focus-within:ring-2 focus-within:ring-red-lt max-md:h-10 max-md:basis-full max-md:order-1">
          <Search size={11} className="text-g400 shrink-0" />
          <input
            type="text"
            placeholder="Unit / city..."
            value={siteQuery}
            onChange={e => setSiteQuery(e.target.value)}
            className="bg-transparent border-none outline-none font-sans text-xs text-blk w-full placeholder:text-g400 max-md:text-[16px]"
          />
        </div>

        <div className="ml-auto font-mono text-[10px] text-g500 max-md:text-[12px]">
          {tab === 'Sample'
            ? `${quoteSamples.length} linked sample${quoteSamples.length === 1 ? '' : 's'}`
            : `${filteredQuotes.length} quotes`}
        </div>
      </div>

      <div className="thick-scroll px-6 pb-7 pt-[14px] flex-1 overflow-y-auto max-md:px-4 max-md:flex-none max-md:overflow-visible">
        {/* Phones: one card per quotation. Tap = expand line items + actions, like tapping the table row. */}
        <div className="md:hidden space-y-2">
          {tab !== 'Sample' ? (
            filteredQuotes.length === 0 ? <div className="bg-white border border-g200 rounded-[4px] p-6 text-center text-g400 text-[13px]">No quotations match</div>
            : filteredQuotes.map(q => {
              const currentItems = getCurrentQuoteItems(q.items, q.negotiations);
              const { subTotal, gstTotal, grandTotal } = getEffectiveTotals(q);
              const isExpanded = expandedRow === q.id;
              const sl = siteLabel(customerOfDoc(q, data.customers), (q as any).siteId || data.enquiries.find(e => e.id === q.enqRef)?.siteId);
              return (
                <div key={q.id} className={`bg-white border rounded-[4px] ${isExpanded ? 'border-sQ' : 'border-g200'}`}>
                  <button type="button" onClick={() => setExpandedRow(isExpanded ? null : q.id)} className="w-full text-left p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[12px] font-bold text-sQ">{q.id}</span>
                      <span className="flex items-center gap-1.5">
                        {poReceivedIds.has(q.id) && <span className="px-1.5 py-0.5 rounded-full bg-green-50 border border-green-300 text-green-700 text-[10.5px] font-bold uppercase">PO</span>}
                        <Badge status={q.status} />
                      </span>
                    </div>
                    <div className="text-[14px] font-semibold text-blk mt-1 leading-snug break-words">{q.cust}{sl ? <span className="font-normal text-g500"> — {sl}</span> : null}</div>
                    <div className="text-[13px] text-g600 mt-0.5 break-words">{currentItems.map(i => i.desc).filter(Boolean).join(', ') || '—'}</div>
                    <div className="flex items-center flex-wrap gap-x-3 gap-y-1 mt-1.5 text-[12px] text-g600">
                      <span>{q.date ? fmtIST(new Date(q.date), 'dd-MMM-yyyy') : '--'}</span>
                      {q.enqRef && <span className="font-mono font-bold text-red-mrt">{q.enqRef}</span>}
                      <span className="ml-auto font-mono text-[13px] font-bold text-blk">{formatINR(Math.round(grandTotal))}</span>
                    </div>
                  </button>
                  {isExpanded && (
                    <div className="border-t border-g100 p-3 space-y-2.5">
                      <div className="space-y-1.5">
                        {currentItems.map(i => (
                          <div key={i.seq} className="text-[13px] flex gap-2">
                            <span className="font-mono text-[12px] text-g400 w-4 shrink-0">{i.seq}</span>
                            <span className="min-w-0 flex-1 break-words"><span className="font-medium text-blk">{i.desc}</span>
                              <span className="text-g600"> · {i.qty}{i.packing ? ` × ${i.packing}` : ''} @ {formatINR(i.unitPrice)} · GST {i.gst}%</span></span>
                            <span className="font-mono font-bold text-blk shrink-0">{formatINR(i.total)}</span>
                          </div>
                        ))}
                      </div>
                      <div className="flex flex-wrap justify-end gap-x-4 gap-y-1 pt-2 border-t border-g200 text-[12px] text-g600">
                        <span>Sub-Total <strong className="text-blk font-mono">{formatINR(subTotal)}</strong></span>
                        <span>GST <strong className="text-blk font-mono">{formatINR(Math.round(gstTotal))}</strong></span>
                        <span className="text-[13px] text-red-mrt font-bold font-mono">Grand {formatINR(grandTotal)}</span>
                      </div>
                      <div className={phoneBtns}>{quoteActions(q)}</div>
                      <div className="text-[12px] text-g500">
                        {q.sent_at ? `Sent ${fmtIST(new Date(q.sent_at), 'dd MMM hh:mm a')}` : q.status === 'Draft' ? 'Not sent' : ''}
                        {q.authorizedPerson?.name ? ` · ${q.authorizedPerson.name}` : ''}
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          ) : (
            quoteSamples.length === 0 ? <div className="bg-white border border-g200 rounded-[4px] p-6 text-center text-g400 text-[13px]">No emailed samples linked to quotations yet</div>
            : quoteSamples.map(s => (
              <div key={s.id} className="bg-white border border-g200 rounded-[4px] p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[12px] font-bold text-sQ truncate">{s.quote_ref || s.sample_no || s.id}</span>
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
          <div className="bg-white border border-g200 overflow-x-auto m-0 max-md:hidden">
            <table className="w-full border-collapse text-[12.5px]">
              <thead className="bg-g100">
                <tr>
                  <th className="font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase text-g500 px-[13px] py-[9px] text-left whitespace-nowrap border-b border-g200">Quote No.</th>
                  <th className="font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase text-g500 px-[13px] py-[9px] text-left whitespace-nowrap border-b border-g200">ENQ Ref</th>
                  <SortTh col="cust">Customer - Unit</SortTh>
                  <SortTh col="date">Date</SortTh>
                  <SortTh col="value" right>Grand Total</SortTh>
                  <SortTh col="status">Status</SortTh>
                  <SortTh col="sent_at">Punched At</SortTh>
                  <th className="font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase text-g500 px-[13px] py-[9px] text-left whitespace-nowrap border-b border-g200">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredQuotes.length === 0 ? (
                  <tr><td colSpan={8} className="text-center p-8 text-g400 text-[13px]">No quotations match</td></tr>
                ) : (
                  filteredQuotes.map(q => {
                    // Every negotiation round's revised prices, folded in round order
                    // (a later round only overwrites the seqs it touched — see
                    // getCurrentQuoteItems), then fed through the same totals formula
                    // used everywhere else via getEffectiveTotals — not re-derived here.
                    const currentItems = getCurrentQuoteItems(q.items, q.negotiations);
                    const { subTotal, gstTotal, grandTotal } = getEffectiveTotals(q);
                    const isExpanded = expandedRow === q.id;

                    return (
                      <React.Fragment key={q.id}>
                        <tr
                          className={`transition-colors cursor-pointer border-b border-g100 last:border-b-0 hover:bg-sQ/5 ${isExpanded ? 'bg-sQ/5' : ''}`}
                          onClick={() => setExpandedRow(isExpanded ? null : q.id)}
                        >
                          <td className="px-[13px] py-[10px] align-middle whitespace-nowrap"><span className="font-mono text-[10.5px] font-bold text-sQ">{q.id}</span></td>
                          <td className="px-[13px] py-[10px] align-middle whitespace-nowrap">{q.enqRef ? <span className="font-mono text-[10px] font-bold text-red-mrt">{q.enqRef}</span> : <span className="font-mono text-[10px] font-bold text-g400" title="Standalone quote — not linked to an enquiry">—</span>}</td>
                          <td className="px-[13px] py-[10px] align-middle">
                            <div className="font-semibold">{q.cust}{(() => { const sl = siteLabel(customerOfDoc(q, data.customers), (q as any).siteId || data.enquiries.find(e => e.id === q.enqRef)?.siteId); return sl ? <span className="font-normal text-g500"> — {sl}</span> : null; })()}</div>
                            {(() => { const saved = (q as any).customerTier as string; const t = saved || (() => { const ct = customerOfDoc(q, data.customers)?.tier; return ct || ''; })(); if (!t) return null; const cls = t === 'Gold' ? 'bg-amber-50 text-amber-700 border-amber-300' : t === 'Silver' ? 'bg-slate-100 text-slate-600 border-slate-300' : t === 'Bronze' ? 'bg-orange-50 text-orange-700 border-orange-300' : 'bg-g100 text-g500 border-g300'; return <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[9.5px] font-bold uppercase tracking-wide ${cls}`}>{t === 'Gold' && <Star size={8} className="fill-amber-500 stroke-amber-500" />}{t}</span>; })()}
                          </td>
                          <td className="px-[13px] py-[10px] align-middle text-[11.5px] text-g600 whitespace-nowrap">
                            {q.date ? fmtIST(new Date(q.date), 'dd-MMM-yyyy') : '--'}
                          </td>
                          <td className="px-[13px] py-[10px] align-middle text-right font-mono text-[12px] font-bold">{formatINR(Math.round(grandTotal))}</td>
                          <td className="px-[13px] py-[10px] align-middle">
                            <div className="flex items-center gap-1.5">
                              <Badge status={q.status} />
                              {poReceivedIds.has(q.id) && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-green-50 border border-green-300 text-green-700 text-[9.5px] font-bold tracking-wide uppercase whitespace-nowrap">
                                  <svg viewBox="0 0 24 24" width="9" height="9" stroke="currentColor" strokeWidth="2.5" fill="none"><polyline points="20 6 9 17 4 12"/></svg>
                                  PO Received
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-[13px] py-[10px] align-middle text-[11.5px] text-g600 whitespace-nowrap">
                            {q.sent_at
                              ? fmtIST(new Date(q.sent_at), 'dd MMM hh:mm a')
                              : q.status === 'Draft'
                                ? <span className="text-g400 italic">not sent</span>
                                : '--'}
                          </td>
                          <td className="px-[13px] py-[10px] align-middle" onClick={ev => ev.stopPropagation()}>
                            <div className="flex gap-1.5 flex-wrap">
                              {quoteActions(q)}
                              {q.authorizedPerson?.name && (
                                <span className="text-[10px] font-mono text-g400 whitespace-nowrap ml-0.5">{q.authorizedPerson.name}</span>
                              )}
                            </div>
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-sQ/[0.02] border-b-2 border-sQ">
                            <td colSpan={8} className="p-0">
                              <div className="p-[10px_16px]">
                                <div className="font-mono text-[8px] font-bold tracking-[2px] uppercase text-sQ mb-[7px]">Line Items -- {q.id}</div>
                                <table className="w-full border-collapse text-[11.5px] m-0 mb-2">
                                  <thead className="bg-g100">
                                    <tr>
                                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g400 px-2.5 py-1.5 text-left border-b border-g200">#</th>
                                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g400 px-2.5 py-1.5 text-left border-b border-g200">Product Name</th>
                                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g400 px-2.5 py-1.5 text-left border-b border-g200">Billing Name</th>
                                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g400 px-2.5 py-1.5 text-left border-b border-g200">HSN Code</th>
                                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g400 px-2.5 py-1.5 text-right border-b border-g200">No of Barrels</th>
                                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g400 px-2.5 py-1.5 text-right border-b border-g200">Packing</th>
                                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g400 px-2.5 py-1.5 text-right border-b border-g200">Total Qty</th>
                                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g400 px-2.5 py-1.5 text-left border-b border-g200">Packing Type</th>
                                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g400 px-2.5 py-1.5 text-right border-b border-g200">Unit Rate (₹)</th>
                                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g400 px-2.5 py-1.5 text-right border-b border-g200">GST%</th>
                                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g400 px-2.5 py-1.5 text-right border-b border-g200">Amount (₹)</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {currentItems.map(i => {
                                      const packNum = parseFloat(i.packing || '');
                                      const totalQty = i.qty > 0 && packNum > 0 ? i.qty * packNum : null;
                                      return (
                                      <tr key={i.seq}>
                                        <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-mono text-[10px] text-g400 w-6">{i.seq}</td>
                                        <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-medium">{i.desc}</td>
                                        <td className="px-2.5 py-1.5 border-b border-g100 text-blk">{i.billingName?.trim() || '—'}</td>
                                        <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-mono text-[10px]">{i.hsn || '—'}</td>
                                        <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-mono text-[11.5px] font-bold text-right">{i.qty}</td>
                                        <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-mono text-[11px] text-right">{i.packing || '—'}</td>
                                        <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-mono text-[11.5px] font-bold text-right">{totalQty ?? '—'}</td>
                                        <td className="px-2.5 py-1.5 border-b border-g100 text-blk text-[11px] text-g600">{i.packingType || '—'}</td>
                                        <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-mono text-right">{formatINR(i.unitPrice)}</td>
                                        <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-mono text-right">{i.gst}%</td>
                                        <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-mono font-bold text-right">{formatINR(i.total)}</td>
                                      </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                                <div className="flex justify-end pt-2 border-t border-g200 gap-5 items-center">
                                  <span className="text-[12px] text-g600">Sub-Total: <strong className="text-blk font-bold font-mono">{formatINR(subTotal)}</strong></span>
                                  <span className="text-[12px] text-g600">GST: <strong className="text-blk font-bold font-mono">{formatINR(Math.round(gstTotal))}</strong></span>
                                  <span className="text-[13px] text-red-mrt font-bold font-mono tracking-tight">Grand: {formatINR(grandTotal)}</span>
                                </div>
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
          <div className="bg-white border border-g200 overflow-x-auto m-0 max-md:hidden">
            <table className="w-full border-collapse text-[12.5px]">
              <thead className="bg-g100">
                <tr>
                  <th className={thCls}>Sample No</th>
                  <th className={thCls}>Quote Ref</th>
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
                {quoteSamples.length === 0 ? (
                  <tr><td colSpan={9} className="text-center p-8 text-g400 text-[13px]">No emailed samples linked to quotations yet</td></tr>
                ) : (
                  quoteSamples.map(s => (
                    <tr key={s.id} className="border-b border-g100 last:border-b-0 hover:bg-sQ/5 transition-colors">
                      <td className="px-[13px] py-[10px] align-middle">
                        <span className="font-mono text-[10.5px] font-bold text-red-mrt">{s.sample_no || s.id}</span>
                      </td>
                      <td className="px-[13px] py-[10px] align-middle">
                        {s.quote_ref
                          ? <span className="font-mono text-[10.5px] font-bold text-sQ">{s.quote_ref}</span>
                          : <span className="text-g400 text-[11px]">—</span>}
                      </td>
                      <td className="px-[13px] py-[10px] align-middle font-medium">{s.cust}</td>
                      <td className="px-[13px] py-[10px] align-middle">{s.product_name}</td>
                      <td className="px-[13px] py-[10px] align-middle text-right font-mono text-[11.5px]">
                        {s.quantity != null ? `${s.quantity} ${s.unit || ''}`.trim() : '—'}
                      </td>
                      <td className="px-[13px] py-[10px] align-middle text-[11.5px] text-g600 whitespace-nowrap">
                        {s.email_sent_at ? fmtIST(new Date(s.email_sent_at), 'dd MMM hh:mm a') : '—'}
                      </td>
                      <td className="px-[13px] py-[10px] align-middle"><Badge status={s.status} /></td>
                      <td className="px-[13px] py-[10px] align-middle text-[11.5px] text-g600">
                        {s.outcome || <span className="text-g400">—</span>}
                      </td>
                      <td className="px-[13px] py-[10px] align-middle">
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
    </div>

  );
}
