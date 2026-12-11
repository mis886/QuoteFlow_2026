import React, { useEffect, useState } from 'react';
import { ChevronRight, ChevronDown, X, Search } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAppStore } from '../store';
import { fetchAllRows } from '../lib/fetchAll';
import { fmtIST } from '../lib/utils';

const PAGE_SIZE = 50;

// promote / merge are written by the promote_lead / merge_lead_into_customer
// DB functions (supabase/migrations/20261005_lead_promote_merge.sql).
type ActivityAction = 'insert' | 'update' | 'delete' | 'promote' | 'merge';

interface ActivityLogRow {
  id: string;
  actor_email: string | null;
  actor_name: string | null;
  module: string;
  record_id: string;
  record_label: string | null;
  action: ActivityAction;
  changes: Record<string, any> | null;
  created_at: string;
}

// Friendly casing for the raw table names stored in `module` — every value
// this app itself ever writes (see src/lib/activityLog.ts call sites in
// src/store/index.tsx / Sampling.tsx / SamplingNew.tsx). Anything unmapped
// falls back to the raw value rather than disappearing from the filter.
const MODULE_LABELS: Record<string, string> = {
  enquiries: 'Enquiries',
  quotes: 'Quotations',
  orders: 'Orders',
  customers: 'Customers',
  followups: 'Follow-Ups',
  samples: 'Sampling',
  authorized_signatories: 'Signatories',
  team_roster: 'Team Roster',
  company_units: 'Company Units',
  bank_accounts: 'Bank Accounts',
  // Dispatch Board step clicks (Done / Skip / Hold / Resume) — record_id is
  // the order's ORD-… number (see runStepAction in src/pages/Dispatch.tsx).
  dispatch_steps: 'Dispatch Board',
  // Outward "Email to Client" sent (see markOutwardEmailSent in
  // src/pages/NewStockOutward.tsx) — record_label carries the DO Number.
  stock_movements: 'Stock Movements',
  // Sampling FMS board: step marked / undone (src/components/SamplingBoard.tsx)
  // — record_id is the internal samples.id, like 'samples'.
  sampling_steps: 'Sampling Board',
};
const moduleLabel = (m: string) => MODULE_LABELS[m] ?? m;

// Hard allowlist, not just a display label: this page is CRM-only by design
// (Enquiries/Quotations/Orders/Customers/Follow-Ups/Sampling/Settings). The
// separate /production workspace (prod_* tables) is a different concern with
// its own workflows and must never surface here, even if a future change adds
// logActivity() calls somewhere under src/production. Every query below is
// scoped to this list so that guarantee holds regardless of what gets logged.
const CRM_MODULES = Object.keys(MODULE_LABELS);
const ENQ_QUOTE_MODULES = ['enquiries', 'quotes', 'followups'];

// record_id is the module's own human-readable number only for these four
// (see insertWithIdRetry()/generateId() in src/store/index.tsx — enquiries
// get "ENQ-...", quotes "HTP-...", orders "ORD-...", and a followup's
// record_id is the id of the quote it belongs to). For every other module
// in CRM_MODULES, record_id is an internal key (a raw id, or for team_roster
// a composite "email::role::name") that isn't meant for display, so the
// Module No. column is left blank there instead of showing something ugly.
const MODULE_NO_MODULES = new Set(['enquiries', 'quotes', 'orders', 'followups', 'dispatch_steps']);
// Sampling rows: record_id stays the internal samples.id; the Module No. shown
// is that sample's sample_no (SAM-2026-0136), looked up per page (sampleNos).
// sample_products is never logged as its own module (folded into 'samples').
const SAMPLE_MODULES = new Set(['samples', 'sampling_steps']);

// sample_no from the logged snapshot: a delete / insert stores the whole row,
// an update stores { field: { old, new } }.
function snapshotSampleNo(changes: Record<string, any> | null): string {
  const v = changes?.sample_no;
  const s = v && typeof v === 'object' ? (v.new ?? v.old) : v;
  return typeof s === 'string' ? s.trim() : '';
}

const moduleNo = (row: Pick<ActivityLogRow, 'module' | 'record_id' | 'changes'>, sampleNos: Record<string, string>) => {
  if (MODULE_NO_MODULES.has(row.module)) return row.record_id;
  if (SAMPLE_MODULES.has(row.module)) return sampleNos[row.record_id] || snapshotSampleNo(row.changes) || '—';
  return '—';
};

// Value for a double-quoted PostgREST filter (see the search comment below).
const pgQuote = (v: string) => `"${v.replace(/"/g, '')}"`;

function ActionPill({ action, changes }: { action: ActivityAction; changes?: Record<string, any> | null }) {
  const styles: Record<ActivityAction, string> = {
    insert: 'bg-sW/10 text-sW border-sW/30',
    update: 'bg-sN/10 text-sN border-sN/30',
    delete: 'bg-red-mrt/10 text-red-mrt border-red-mrt/30',
    promote: 'bg-lead/10 text-lead-text border-lead/40',
    merge: 'bg-lead/10 text-lead-text border-lead/40',
  };
  // Lead → customer events read as a sentence, not a bare verb.
  const label = action === 'promote' ? 'Promoted lead → customer'
    : action === 'merge' ? `Merged lead ${changes?.['merged lead'] ?? ''} into this customer`
    : action;
  const caseCls = action === 'promote' || action === 'merge' ? 'normal-case' : 'uppercase';
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[9.5px] font-bold tracking-wide ${caseCls} ${styles[action] ?? styles.update}`}>
      {label}
    </span>
  );
}

function formatValue(v: any): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

// changes for an update = { field: { old, new } }; for insert/delete = the
// full row snapshot. Rendered differently since one is a diff and the other
// is a flat record.
// Merge: the customer's empty fields filled from the lead, as
// [{ field, value }]. primary_contact / contact2 … contact5 read as
// "Primary contact" / "Contact 2" … "Contact 5" (the _name part is the
// contact itself, other parts are appended: "Primary contact phone"); every
// other column is Title Case ("billing_address" → "Billing Address").
const MERGE_DETAILS_KEYS = ['details added', 'details_added'];
const CONTACT_SLOT_LABELS: Record<string, string> = { primary_contact: 'Primary contact', contact2: 'Contact 2', contact3: 'Contact 3', contact4: 'Contact 4', contact5: 'Contact 5' };
function mergeDetailLabel(field: string): string {
  const m = field.match(/^(primary_contact|contact[2-5])(?:_(.+))?$/);
  if (m) return !m[2] || m[2] === 'name' ? CONTACT_SLOT_LABELS[m[1]] : `${CONTACT_SLOT_LABELS[m[1]]} ${m[2].replace(/_/g, ' ')}`;
  return field.split('_').filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
}

function ChangesDetail({ action, changes }: { action: ActivityAction; changes: Record<string, any> | null }) {
  if (!changes || Object.keys(changes).length === 0) {
    return <div className="text-[11.5px] text-g400 italic px-1 py-1.5">No detail recorded.</div>;
  }

  if (action === 'merge') {
    const detailsKey = MERGE_DETAILS_KEYS.find(k => k in changes);
    const added: { field: string; value: any }[] = detailsKey && Array.isArray(changes[detailsKey]) ? changes[detailsKey] : [];
    const rest = Object.fromEntries(Object.entries(changes).filter(([k]) => k !== detailsKey));
    return (
      <div className="space-y-2.5">
        <div>
          <div className="font-mono text-[10px] font-bold uppercase tracking-[0.5px] text-g500 mb-1">Details added from the lead</div>
          {added.length === 0 ? (
            <div className="text-[11.5px] text-g400 italic">None — the customer already had every detail.</div>
          ) : (
            <ul className="text-[11.5px] text-blk space-y-0.5">
              {added.map((d, i) => (
                <li key={i}><span className="text-g500">{mergeDetailLabel(String(d.field ?? ''))}:</span> {formatValue(d.value)}</li>
              ))}
            </ul>
          )}
        </div>
        {Object.keys(rest).length > 0 && <ChangesDetail action="insert" changes={rest} />}
      </div>
    );
  }

  if (action === 'update') {
    const fields = Object.keys(changes).sort();
    return (
      <div className="grid grid-cols-[minmax(120px,180px)_1fr_auto_1fr] gap-x-2 gap-y-1.5 text-[11.5px]">
        {fields.map(field => {
          const { old: oldVal, new: newVal } = changes[field] ?? {};
          return (
            <React.Fragment key={field}>
              <div className="font-mono text-[10px] font-bold uppercase tracking-[0.5px] text-g500 self-center">{field}</div>
              <div className="text-g600 break-all self-center px-2 py-1 bg-red-mrt/[0.04] rounded-[3px] border border-red-mrt/10 line-through decoration-red-mrt/40">{formatValue(oldVal)}</div>
              <div className="text-g300 self-center">→</div>
              <div className="text-blk font-medium break-all self-center px-2 py-1 bg-sW/[0.06] rounded-[3px] border border-sW/15">{formatValue(newVal)}</div>
            </React.Fragment>
          );
        })}
      </div>
    );
  }

  // insert / delete / promote / merge — flat snapshot
  const fields = Object.keys(changes).sort();
  return (
    <div className="grid grid-cols-[minmax(120px,180px)_1fr] gap-x-2 gap-y-1.5 text-[11.5px]">
      {fields.map(field => (
        <React.Fragment key={field}>
          <div className="font-mono text-[10px] font-bold uppercase tracking-[0.5px] text-g500 self-start">{field}</div>
          <div className="text-g600 break-all self-start">{formatValue(changes[field])}</div>
        </React.Fragment>
      ))}
    </div>
  );
}

export function HistoryLog() {
  const [rows, setRows] = useState<ActivityLogRow[]>([]);
  // samples.id → sample_no for the Sampling rows on the current page.
  const [sampleNos, setSampleNos] = useState<Record<string, string>>({});
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const [moduleFilter, setModuleFilter] = useState('');
  const { canSeeEnqQuote } = useAppStore();
  const modules = canSeeEnqQuote ? CRM_MODULES : CRM_MODULES.filter(m => !ENQ_QUOTE_MODULES.includes(m));
  const [staffFilter, setStaffFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  // Free-text search — matches either of the table's two record columns:
  // Customer Name (record_label) or Module No. (record_id, e.g.
  // "ORD-2026-476"). Runs server-side (activity_log is paginated, not
  // loaded in full), so it's applied inside the main query effect below
  // rather than filtered client-side over just the current page.
  const [searchTerm, setSearchTerm] = useState('');
  const [searchInput, setSearchInput] = useState('');

  // Debounced: only re-queries 300ms after the user stops typing, so every
  // keystroke doesn't fire its own request.
  useEffect(() => {
    const t = setTimeout(() => setSearchTerm(searchInput.trim()), 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const [staffOptions, setStaffOptions] = useState<string[]>([]);

  // Staff list can't be hardcoded like modules — it's real people, fetched
  // once up front from a lightweight column-only query (not the paginated
  // main query, which is filtered/limited).
  useEffect(() => {
    fetchAllRows(() => supabase.from('activity_log').select('actor_name').not('actor_name', 'is', null).in('module', modules).order('id'))
      .then(({ data }) => {
        const names = Array.from(new Set((data ?? []).map((r: any) => r.actor_name).filter(Boolean))).sort();
        setStaffOptions(names as string[]);
      });
  }, []);

  useEffect(() => {
    setPage(0);
  }, [moduleFilter, staffFilter, fromDate, toDate, searchTerm]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      let query = supabase.from('activity_log').select('*', { count: 'exact' }).order('created_at', { ascending: false }).in('module', modules);
      if (moduleFilter) query = query.eq('module', moduleFilter);
      if (staffFilter) query = query.eq('actor_name', staffFilter);
      if (fromDate) query = query.gte('created_at', `${fromDate}T00:00:00`);
      if (toDate) query = query.lte('created_at', `${toDate}T23:59:59`);
      // Matches either column shown to the user: the customer name
      // (record_label) or the module number (record_id, e.g. "ORD-2026-476").
      // .or() takes a raw PostgREST filter string where `,`, `.`, `:` and `()`
      // are reserved syntax (comma separates conditions, parens group them) —
      // unlike a single-column .ilike(), which parameterizes its value safely.
      // Real customer names in this DB contain both commas and parentheses
      // (e.g. "... (INDIA) PVT LTD"), which would otherwise split the filter
      // into malformed fragments and silently return zero rows. Wrapping the
      // value in double quotes makes PostgREST treat it as an opaque string;
      // stripping literal double quotes from the input sidesteps having to
      // handle an escaped-quote-inside-a-quoted-value edge case that a search
      // box will realistically never need anyway.
      if (searchTerm) {
        const safeTerm = searchTerm.replace(/"/g, '');
        const conds = [`record_label.ilike."%${safeTerm}%"`, `record_id.ilike."%${safeTerm}%"`];
        // A sample number ("SAM-2026-0136", "0136"): record_id holds the internal
        // samples.id, so find the matching samples first and add their ids.
        // .ilike() here is a single-column filter, so its value is passed safely.
        const { data: hits } = await supabase.from('samples').select('id').ilike('sample_no', `%${searchTerm}%`).limit(200);
        if (cancelled) return;
        const ids = (hits ?? []).map((h: any) => String(h.id)).filter(Boolean);
        if (ids.length) conds.push(`and(module.in.(samples,sampling_steps),record_id.in.(${ids.map(pgQuote).join(',')}))`);
        query = query.or(conds.join(','));
      }
      query = query.range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);

      const { data, count, error } = await query;
      if (cancelled) return;
      if (error) { console.error('Error loading history log:', error); setRows([]); setTotalCount(0); setLoading(false); return; }
      const pageRows = (data ?? []) as ActivityLogRow[];
      // sample_no for this page's Sampling rows — one query for all of them.
      // A deleted sample is not found; moduleNo() then uses the logged snapshot.
      const sampleIds = [...new Set(pageRows.filter(r => SAMPLE_MODULES.has(r.module)).map(r => r.record_id))];
      const nos: Record<string, string> = {};
      if (sampleIds.length) {
        const { data: sRows, error: sErr } = await supabase.from('samples').select('id, sample_no').in('id', sampleIds);
        if (cancelled) return;
        if (sErr) console.error('Error loading sample numbers:', sErr);
        for (const s of (sRows ?? []) as { id: string; sample_no: string | null }[]) {
          if (s.sample_no?.trim()) nos[s.id] = s.sample_no.trim();
        }
      }
      setSampleNos(nos);
      setRows(pageRows);
      setTotalCount(count ?? 0);
      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [moduleFilter, staffFilter, fromDate, toDate, searchTerm, page]);

  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
  const hasFilters = moduleFilter || staffFilter || fromDate || toDate || searchTerm;

  const clearFilters = () => { setModuleFilter(''); setStaffFilter(''); setFromDate(''); setToDate(''); setSearchInput(''); };

  return (
    // Phones (max-md): the whole page scrolls in <main> (no small inner table scroller).
    <div className="flex flex-col h-full animate-in fade-in duration-300 max-md:h-auto">

      {/* Page header */}
      <div className="pt-5 px-6 max-md:px-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="font-mono text-[9px] font-bold tracking-[3px] uppercase text-red-mrt mb-1">System</div>
            <h1 className="font-serif text-2xl text-blk tracking-tight leading-tight">
              History <em className="italic text-red-mrt">Log</em>
            </h1>
            <p className="text-xs text-g500 mt-1 font-light">Every insert, edit, and delete across the entire system.</p>
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="flex items-center gap-2 px-6 py-2.5 bg-white border-b border-g200 flex-wrap mt-2 max-md:px-4">
        <div className="flex items-center gap-1.5 bg-white border border-g200 rounded px-2 h-7 min-w-[240px] transition-colors focus-within:border-red-mrt focus-within:ring-2 focus-within:ring-red-lt max-md:h-10 max-md:basis-full max-md:min-w-0">
          <Search size={11} className="text-g400 shrink-0" />
          <input
            type="text"
            placeholder="Customer name, order/quote/enquiry/sample no..."
            value={searchInput}
            onChange={e => setSearchInput(e.target.value)}
            className="bg-transparent border-none outline-none font-sans text-xs text-blk w-full placeholder:text-g400 max-md:text-[16px]"
          />
        </div>

        <select title="Filter by module" value={moduleFilter} onChange={e => setModuleFilter(e.target.value)}
          className="select-filter font-sans text-xs text-blk bg-white border border-g200 rounded py-1 pl-2 pr-6 cursor-pointer outline-none appearance-none max-md:h-10 max-md:grow max-md:basis-[calc(50%-4px)] max-md:min-w-0 max-md:text-[16px]">
          <option value="">All Modules</option>
          {modules.map(m => <option key={m} value={m}>{moduleLabel(m)}</option>)}
        </select>

        <select title="Filter by staff" value={staffFilter} onChange={e => setStaffFilter(e.target.value)}
          className="select-filter font-sans text-xs text-blk bg-white border border-g200 rounded py-1 pl-2 pr-6 cursor-pointer outline-none appearance-none max-md:h-10 max-md:grow max-md:basis-[calc(50%-4px)] max-md:min-w-0 max-md:text-[16px]">
          <option value="">All Staff</option>
          {staffOptions.map(n => <option key={n} value={n}>{n}</option>)}
        </select>

        <div className="flex items-center gap-1.5 max-md:grow max-md:basis-[calc(50%-4px)] max-md:min-w-0">
          <label className="font-mono text-[9px] font-bold uppercase tracking-[0.5px] text-g500 max-md:text-[11px]">From</label>
          <input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)}
            className="font-sans text-xs text-blk bg-white border border-g200 rounded py-1 px-2 outline-none focus:border-red-mrt max-md:h-10 max-md:min-w-0 max-md:flex-1 max-md:text-[16px]" />
        </div>
        <div className="flex items-center gap-1.5 max-md:grow max-md:basis-[calc(50%-4px)] max-md:min-w-0">
          <label className="font-mono text-[9px] font-bold uppercase tracking-[0.5px] text-g500 max-md:text-[11px]">To</label>
          <input type="date" value={toDate} onChange={e => setToDate(e.target.value)}
            className="font-sans text-xs text-blk bg-white border border-g200 rounded py-1 px-2 outline-none focus:border-red-mrt max-md:h-10 max-md:min-w-0 max-md:flex-1 max-md:text-[16px]" />
        </div>

        {hasFilters && (
          <button type="button" onClick={clearFilters}
            className="flex items-center gap-1 font-mono text-[10px] text-g500 hover:text-red-mrt border border-g200 hover:border-red-lt rounded px-2 h-7 transition-colors whitespace-nowrap max-md:h-10 max-md:text-[12px]">
            <X size={10} /> Clear filters
          </button>
        )}

        <div className="ml-auto font-mono text-[10px] text-g500 max-md:text-[12px]">{totalCount} records</div>
      </div>

      {/* Table */}
      <div className="px-6 pb-7 pt-[14px] flex-1 min-h-0 flex flex-col max-md:px-4 max-md:flex-none">
        {/* Phones: one card per log entry (tap = show the changes, like the row). */}
        <div className="md:hidden space-y-2">
          {loading ? (
            <div className="bg-white border border-g200 rounded-[4px] p-6 text-center text-g400 text-[13px]">Loading…</div>
          ) : rows.length === 0 ? (
            <div className="bg-white border border-g200 rounded-[4px] p-6 text-center text-g400 text-[13px]">No history matches</div>
          ) : rows.map(row => {
            const isExpanded = expandedId === row.id;
            return (
              <div key={row.id} className={`bg-white border rounded-[4px] ${isExpanded ? 'border-red-mrt' : 'border-g200'}`}>
                <button type="button" onClick={() => setExpandedId(isExpanded ? null : row.id)} className="w-full text-left p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[12px] text-g600">{fmtIST(new Date(row.created_at), 'MMM d, yyyy, hh:mm aa')}</span>
                    <ActionPill action={row.action} changes={row.changes} />
                  </div>
                  <div className="text-[14px] font-medium text-blk mt-1 leading-snug break-words">{row.record_label || '—'}</div>
                  <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 mt-1 text-[12px] text-g600">
                    <span className="font-semibold text-blk">{row.actor_name || '—'}</span>
                    <span className="text-g300">·</span>
                    <span>{moduleLabel(row.module)}</span>
                    {moduleNo(row, sampleNos) !== '—' && <span className="font-mono">{moduleNo(row, sampleNos)}</span>}
                    <span className="ml-auto inline-flex items-center gap-0.5 text-g400">{isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>
                  </div>
                </button>
                {isExpanded && (
                  <div className="border-t border-g100 p-3 overflow-x-auto">
                    {row.actor_email && <div className="font-mono text-[12px] text-g500 mb-2 break-all">{row.actor_email}</div>}
                    <ChangesDetail action={row.action} changes={row.changes} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div className="bg-white border border-g200 overflow-auto flex-1 min-h-0 max-md:hidden">
          <table className="min-w-full border-collapse text-[12.5px]">
            <thead>
              <tr>
                {['', 'When', 'Who', 'Email', 'Module', 'Customer Name', 'Module No.', 'Action'].map(label => (
                  <th key={label}
                    className="sticky top-0 z-10 bg-g100 font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase px-[13px] py-[9px] text-left whitespace-nowrap border-b border-g200 shadow-[0_1px_0_0_theme(colors.g200)] text-g500">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={8} className="text-center p-8 text-g400 text-[13px]">Loading…</td></tr>
              ) : rows.length === 0 ? (
                <tr><td colSpan={8} className="text-center p-8 text-g400 text-[13px]">No history matches</td></tr>
              ) : rows.map(row => {
                const isExpanded = expandedId === row.id;
                return (
                  <React.Fragment key={row.id}>
                    <tr
                      className={`transition-colors cursor-pointer border-b border-g100 last:border-b-0 hover:bg-red-mrt/5 ${isExpanded ? 'bg-red-mrt/5' : ''}`}
                      onClick={() => setExpandedId(isExpanded ? null : row.id)}
                    >
                      <td className="px-[13px] py-[11px] align-middle w-6">
                        {isExpanded ? <ChevronDown size={13} className="text-g400" /> : <ChevronRight size={13} className="text-g400" />}
                      </td>
                      <td className="px-[13px] py-[11px] align-middle whitespace-nowrap font-mono text-[11px] text-g600">
                        {fmtIST(new Date(row.created_at), 'MMM d, yyyy, hh:mm aa')}
                      </td>
                      <td className="px-[13px] py-[11px] align-middle font-medium text-blk">{row.actor_name || '—'}</td>
                      <td className="px-[13px] py-[11px] align-middle font-mono text-[10.5px] text-g500">{row.actor_email || '—'}</td>
                      <td className="px-[13px] py-[11px] align-middle text-g600">{moduleLabel(row.module)}</td>
                      <td className="px-[13px] py-[11px] align-middle text-blk font-medium">{row.record_label || '—'}</td>
                      <td className="px-[13px] py-[11px] align-middle font-mono text-[11px] text-g600">{moduleNo(row, sampleNos)}</td>
                      <td className="px-[13px] py-[11px] align-middle"><ActionPill action={row.action} changes={row.changes} /></td>
                    </tr>
                    {isExpanded && (
                      <tr className="bg-red-mrt/[0.02] border-b-2 border-red-mrt">
                        <td colSpan={8} className="p-0">
                          <div className="p-[12px_16px]">
                            <ChangesDetail action={row.action} changes={row.changes} />
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="flex items-center justify-between mt-3">
          <div className="font-mono text-[10px] text-g500 max-md:text-[12px]">
            Page {page + 1} of {totalPages}
          </div>
          <div className="flex items-center gap-2">
            <button type="button" disabled={page === 0} onClick={() => setPage(p => Math.max(0, p - 1))}
              className="font-mono text-[10.5px] px-3 h-7 border border-g200 rounded disabled:opacity-40 disabled:cursor-not-allowed hover:border-red-mrt hover:text-red-mrt transition-colors max-md:h-10 max-md:px-4 max-md:text-[13px]">
              Previous
            </button>
            <button type="button" disabled={page + 1 >= totalPages} onClick={() => setPage(p => p + 1)}
              className="font-mono text-[10.5px] px-3 h-7 border border-g200 rounded disabled:opacity-40 disabled:cursor-not-allowed hover:border-red-mrt hover:text-red-mrt transition-colors max-md:h-10 max-md:px-4 max-md:text-[13px]">
              Next
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
