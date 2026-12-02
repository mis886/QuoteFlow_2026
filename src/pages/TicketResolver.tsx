import React, { useMemo, useState } from 'react';
import { useAppStore } from '../store';
import { Badge } from '../components/ui';
import { Search, ChevronsUpDown, ChevronUp, ChevronDown } from 'lucide-react';
import { fmtIST, normalizeSearchText } from '../lib/utils';
import { TicketStatus } from '../lib/types';

export function TicketResolver() {
  const { data, openDetailPanel } = useAppStore();
  // Status tabs show only that status; "All" shows every ticket. Opens on Open.
  const [tab, setTab] = useState<'All' | TicketStatus>('Open');
  const [search, setSearch] = useState('');
  const [sortCol, setSortCol] = useState<string>('created_at');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  // "In Progress" / "in_progress" / " in  progress " all compare equal.
  const normStatus = (s: string | undefined | null) => (s || '').toLowerCase().replace(/[\s_-]+/g, ' ').trim();
  const inTab = (t: { status: string }, tabStatus: TicketStatus) => normStatus(t.status) === normStatus(tabStatus);

  const statusCounts = {
    All: data.tickets.length,
    Open: data.tickets.filter(t => inTab(t, 'Open')).length,
    'In Progress': data.tickets.filter(t => inTab(t, 'In Progress')).length,
    Resolved: data.tickets.filter(t => inTab(t, 'Resolved')).length,
    Closed: data.tickets.filter(t => inTab(t, 'Closed')).length,
  };
  const emptyText: Record<'All' | TicketStatus, string> = {
    'All': 'No tickets',
    'Open': 'No open tickets',
    'In Progress': 'No tickets in progress',
    'Resolved': 'No resolved tickets',
    'Closed': 'No closed tickets',
  };

  const toggleSort = (col: string) => {
    if (sortCol === col) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortCol(col); setSortDir('asc'); }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = data.tickets.filter(t => {
      if (tab !== 'All' && !inTab(t, tab)) return false;
      if (q) {
        const hay = `${t.id} ${t.raisedByName} ${t.raisedByEmail} ${t.subject} ${t.module}`.toLowerCase();
        if (!normalizeSearchText(hay).includes(normalizeSearchText(q))) return false;
      }
      return true;
    });
    list = [...list].sort((a, b) => {
      let av: any, bv: any;
      if (sortCol === 'id') { av = a.id; bv = b.id; }
      else if (sortCol === 'raisedByName') { av = a.raisedByName?.toLowerCase() || ''; bv = b.raisedByName?.toLowerCase() || ''; }
      else if (sortCol === 'module') { av = a.module; bv = b.module; }
      else if (sortCol === 'subject') { av = a.subject?.toLowerCase() || ''; bv = b.subject?.toLowerCase() || ''; }
      else if (sortCol === 'priority') { const o = ['Low', 'Medium', 'High']; av = o.indexOf(a.priority); bv = o.indexOf(b.priority); }
      else if (sortCol === 'status') { av = a.status; bv = b.status; }
      else { av = a.created_at || ''; bv = b.created_at || ''; }
      if (av < bv) return sortDir === 'asc' ? -1 : 1;
      if (av > bv) return sortDir === 'asc' ? 1 : -1;
      return 0;
    });
    return list;
  }, [data.tickets, tab, search, sortCol, sortDir]);

  const SortTh = ({ col, label }: { col: string; label: string }) => (
    <th onClick={() => toggleSort(col)}
      className={`font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase px-[13px] py-[9px] whitespace-nowrap border-b border-g200 cursor-pointer select-none hover:bg-g200 transition-colors text-left ${sortCol === col ? 'text-red-mrt bg-red-lt/40' : 'text-g500'}`}>
      <span className="inline-flex items-center gap-1">
        {label}
        {sortCol === col ? (sortDir === 'asc' ? <ChevronUp size={9} /> : <ChevronDown size={9} />) : <ChevronsUpDown size={9} className="text-g300" />}
      </span>
    </th>
  );

  const TabSelect = ({ current, label, count }: { current: 'All' | TicketStatus, label: string, count: number }) => (
    <div
      onClick={() => setTab(current)}
      className={`px-[11px] py-1 rounded-[3px] text-[11.5px] font-medium cursor-pointer transition-colors whitespace-nowrap select-none max-md:py-[9px] max-md:text-[13px] max-md:shrink-0 ${tab === current ? 'bg-white text-blk font-semibold shadow-[0_1px_3px_rgba(0,0,0,0.08)]' : 'text-g600 hover:text-blk'}`}
    >
      {label} ({count})
    </div>
  );

  return (
    <div className="flex flex-col h-full animate-in fade-in duration-300">
      <div className="pt-5 px-6 max-md:px-4">
        <div className="font-mono text-[9px] font-bold tracking-[3px] uppercase text-red-mrt mb-1">Support</div>
        <h1 className="font-serif text-2xl text-blk tracking-tight leading-tight">
          Ticket <em className="italic text-red-mrt">Resolver</em>
        </h1>
        <p className="text-xs text-g500 mt-1 font-light">Every ticket raised across the team.</p>
      </div>

      <div className="flex items-center gap-2 px-6 py-2.5 bg-white border-b border-g200 flex-wrap mt-4 max-md:px-4">
        {/* Phones: the status tabs are one sideways-scrolling row. */}
        <div className="flex gap-[1px] bg-g100 border border-g200 rounded p-[2px] max-md:max-w-full max-md:overflow-x-auto">
          <TabSelect current="All" label="All" count={statusCounts.All} />
          <TabSelect current="Open" label="Open" count={statusCounts.Open} />
          <TabSelect current="In Progress" label="In Progress" count={statusCounts['In Progress']} />
          <TabSelect current="Resolved" label="Resolved" count={statusCounts.Resolved} />
          <TabSelect current="Closed" label="Closed" count={statusCounts.Closed} />
        </div>

        <div className="w-px h-[18px] bg-g200 shrink-0 mx-1 max-md:hidden"></div>

        <div className="flex items-center gap-1.5 bg-white border border-g200 rounded px-2 h-7 min-w-[200px] transition-colors focus-within:border-red-mrt focus-within:ring-2 focus-within:ring-red-lt max-md:h-10 max-md:min-w-0 max-md:flex-1">
          <Search size={11} className="text-g400 shrink-0" />
          <input
            type="text"
            placeholder="Ticket, raised by, subject, module..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="bg-transparent border-none outline-none font-sans text-xs text-blk w-full placeholder:text-g400 max-md:text-[16px]"
          />
        </div>

        <div className="ml-auto font-mono text-[10px] text-g500 max-md:text-[12px]">{filtered.length} tickets</div>
      </div>

      <div className="px-6 pb-7 pt-[14px] flex-1 overflow-y-auto max-md:px-4">
        {/* Phones: one card per ticket (tap = same detail panel as the table row). */}
        <div className="md:hidden space-y-2">
          {filtered.length === 0 ? (
            <div className="bg-white border border-g200 rounded-[4px] p-6 text-center text-g400 text-[13px]">{search.trim() ? `${emptyText[tab]} match this search` : emptyText[tab]}</div>
          ) : filtered.map(t => (
            <button key={t.id} type="button" onClick={() => openDetailPanel('ticket', t.id)}
              className="w-full text-left bg-white border border-g200 rounded-[4px] p-3 active:bg-red-mrt/5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[12px] font-bold text-red-mrt">{t.id}</span>
                <Badge status={t.status} />
              </div>
              <div className="text-[14px] font-semibold text-blk mt-1 leading-snug break-words">{t.subject}</div>
              <div className="flex items-center flex-wrap gap-x-2 gap-y-1 mt-1.5 text-[12px] text-g600">
                <span className="font-medium text-blk">{t.raisedByName}</span>
                <span className="text-g300">·</span>
                <span>{t.created_at ? fmtIST(new Date(t.created_at), 'dd MMM hh:mm a') : '—'}</span>
                <span className="ml-auto inline-flex items-center gap-1.5">
                  <span className="bg-g100 px-1.5 py-0.5 rounded-[3px] font-medium">{t.module}</span>
                  <span className="font-mono font-bold text-g600">{t.priority}</span>
                </span>
              </div>
            </button>
          ))}
        </div>
        <div className="bg-white border border-g200 overflow-x-auto m-0 max-md:hidden">
          <table className="w-full border-collapse text-[12.5px]">
            <thead className="bg-g100">
              <tr>
                <SortTh col="id" label="Ticket" />
                <SortTh col="raisedByName" label="Raised By" />
                <SortTh col="module" label="Module" />
                <SortTh col="subject" label="Subject" />
                <SortTh col="priority" label="Priority" />
                <SortTh col="status" label="Status" />
                <SortTh col="created_at" label="Date" />
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr><td colSpan={7} className="text-center p-8 text-g400 text-[13px]">{search.trim() ? `${emptyText[tab]} match this search` : emptyText[tab]}</td></tr>
              ) : (
                filtered.map(t => (
                  <tr key={t.id} onClick={() => openDetailPanel('ticket', t.id)}
                    className="group transition-colors cursor-pointer border-b border-g100 last:border-b-0 hover:bg-red-mrt/5">
                    <td className="px-[13px] py-[10px] align-top"><span className="font-mono text-[10.5px] font-bold text-red-mrt">{t.id}</span></td>
                    <td className="px-[13px] py-[10px] align-top">
                      <div className="font-semibold text-blk">{t.raisedByName}</div>
                      <div className="text-[10.5px] text-g500">{t.raisedByEmail}</div>
                    </td>
                    <td className="px-[13px] py-[10px] align-top">
                      <span className="inline-flex items-center text-[11px] text-g600 bg-g100 px-2 py-0.5 rounded-[3px] font-medium">{t.module}</span>
                    </td>
                    <td className="px-[13px] py-[10px] align-top max-w-[280px] truncate">{t.subject}</td>
                    <td className="px-[13px] py-[10px] align-top font-mono text-[10.5px] font-bold text-g600">{t.priority}</td>
                    <td className="px-[13px] py-[10px] align-top"><Badge status={t.status} /></td>
                    <td className="px-[13px] py-[10px] align-top text-[11.5px] text-g600 whitespace-nowrap">
                      {t.created_at ? fmtIST(new Date(t.created_at), 'dd MMM hh:mm a') : '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
