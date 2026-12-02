import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Papa from 'papaparse';
import { ArrowLeft, ArrowUp, CheckCircle2, Loader2, Plus, Search, Upload, X } from 'lucide-react';
import { useAppStore } from '../store';
import { Button } from '../components/ui';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Customer, Enquiry, Order } from '../lib/types';
import { formatINR, isLead, groupDocsByCustomer, isDocOfCustomer, LEAD_EXCLUDED_ORDER_STATUSES, normalizeSearchText, nameTier, canDeleteRecords, canMerge, contactMatchesQuery, DEFAULT_LEAD_SOURCE } from '../lib/utils';
import { CustomerMasterPicker, MergeConfirmDialog, mergeSummary, mergeErrorText } from '../components/LeadMerge';
import { friendlyDeleteError } from '../lib/cascadeDelete';
import { CustomerPanel, InitialAvatar, TierBadge, getPrimaryContact, importCustomerCsvRows } from './Customers';

// Customer Lead — small / not-qualified buyers (mostly IndiaMART). Same
// customers table as Customer Master, customer_status 'lead'. A lead's order
// total isn't stored: it's summed live from orders. Any lead can be promoted
// at any time (no amount limit) — same row, same id, status → 'customer'.
// Same look as Customer Master (Customers.tsx) with amber instead of red.

const COLUMNS = ['Company', 'Source', 'Contact', 'Mobile', 'City / State', 'Enq / Orders', 'Order Value (Total)', 'CRM', 'Actions'];
// Long headers allowed to wrap onto two lines when space is tight (1366px),
// so the table never needs a sideways scroll bar.
const WRAPPABLE_HEADERS = new Set(['Enq / Orders', 'Order Value (Total)']);

const selectCls = 'select-filter font-sans text-xs text-blk bg-white border border-g200 rounded py-1 pl-2 pr-6 cursor-pointer outline-none appearance-none max-md:h-10 max-md:grow max-md:basis-[calc(50%-4px)] max-md:min-w-0 max-md:text-[16px]';

// orders = every order (Enq / Orders column); countedOrders + orderValue skip
// Lost orders (LEAD_EXCLUDED_ORDER_STATUSES) — they drive the Order Value
// total and "Ordered at least once".
interface LeadStats { enquiries: number; orders: number; countedOrders: number; orderValue: number; }

export function CustomerLeads() {
  const navigate = useNavigate();
  const { data, user, addCustomer, deleteLead, mergeLeadIntoCustomer, globalSearchQuery, canSeeEnqQuote } = useAppStore() as any;
  // Same delete permission as Enquiries / Quotes / Orders.
  const canDelete = canDeleteRecords(user?.email);
  const [deleteTarget, setDeleteTarget] = useState<Customer | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [stateFilter, setStateFilter] = useState('');
  const [crmFilter, setCrmFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  // Merge into a Customer Master record — MIS only (canMerge), hidden for
  // everyone else. Picker → confirm → merge_lead_into_customer.
  const mayMerge = canMerge(user?.email);
  const [mergeLead, setMergeLead] = useState<Customer | null>(null);
  const [mergeTarget, setMergeTarget] = useState<Customer | null>(null);
  const [merging, setMerging] = useState(false);
  const runMerge = async () => {
    if (!mergeLead || !mergeTarget || !mayMerge) return;
    setMerging(true);
    try {
      const result = await mergeLeadIntoCustomer(mergeLead.id, mergeTarget.id);
      navigate('/customers', { state: { toast: mergeSummary(result), openProfile: mergeTarget.id } });
    } catch (err) {
      setMerging(false);
      setMergeTarget(null);
      setMergeLead(null);
      showToast('err', mergeErrorText(err));
    }
  };
  const [importing, setImporting] = useState(false);
  const [selectedLead, setSelectedLead] = useState<Customer | null>(null);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);

  // Seed/sync local search from the global Topbar query, same as Customer Master.
  useEffect(() => { if (globalSearchQuery) setSearchQuery(globalSearchQuery); }, [globalSearchQuery]);

  const showToast = (type: 'ok' | 'err', msg: string) => {
    setToast({ type, msg });
    setTimeout(() => setToast(null), 4000);
  };

  const leads: Customer[] = useMemo(() => data.customers.filter((c: Customer) => isLead(c)), [data.customers]);

  // Enquiry / order counts and total order value per lead. Documents are
  // matched by customer_id first; only a document without one falls back to
  // the company name (trimmed, case-insensitive).
  const statsById = useMemo(() => {
    const m = new Map<string, LeadStats>();
    const enqsBy = groupDocsByCustomer(data.enquiries as Enquiry[], leads);
    const ordersBy = groupDocsByCustomer(data.orders as Order[], leads);
    for (const l of leads) {
      const s: LeadStats = { enquiries: (enqsBy.get(l.id) ?? []).length, orders: 0, countedOrders: 0, orderValue: 0 };
      for (const o of ordersBy.get(l.id) ?? []) {
        s.orders++;
        if (LEAD_EXCLUDED_ORDER_STATUSES.includes(o.status)) continue;
        s.countedOrders++;
        s.orderValue += Number(o.value) || 0;
      }
      m.set(l.id, s);
    }
    return m;
  }, [leads, data.enquiries, data.orders]);
  const statsFor = (c: Customer): LeadStats => statsById.get(c.id) ?? { enquiries: 0, orders: 0, countedOrders: 0, orderValue: 0 };

  const states = Array.from(new Set(leads.map(l => l.sites?.[0]?.state?.trim()).filter(Boolean) as string[])).sort();
  const crms = Array.from(new Set(leads.map(l => l.crm).filter(Boolean) as string[])).sort();
  const sources = Array.from(new Set(leads.map(l => l.leadSource?.trim()).filter(Boolean) as string[])).sort();
  const NO_SOURCE = '__none__';

  const filtered = leads.filter(c => {
    if (searchQuery) {
      const q = normalizeSearchText(searchQuery);
      // Company name, or any of its contacts (all 5) by name / email / mobile.
      const hit = normalizeSearchText(c.name ?? '').includes(q) || contactMatchesQuery(c, searchQuery);
      if (!hit) return false;
    }
    if (stateFilter && (c.sites?.[0]?.state?.trim() || '') !== stateFilter) return false;
    if (crmFilter && (c.crm || '') !== crmFilter) return false;
    if (sourceFilter && (c.leadSource?.trim() || NO_SOURCE) !== sourceFilter) return false;
    return true;
  }).sort((a, b) => (a.name || '').localeCompare(b.name || '', 'en', { sensitivity: 'base' }));
  if (searchQuery) filtered.sort((a, b) => nameTier(a.name ?? '', searchQuery) - nameTier(b.name ?? '', searchQuery));

  const stats = {
    total: leads.length,
    ordered: leads.filter(l => statsFor(l).countedOrders > 0).length,
  };
  const hasFilters = !!(searchQuery || stateFilter || crmFilter || sourceFilter);

  const handleImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImporting(true);
    Papa.parse(file, {
      header: true,
      skipEmptyLines: true,
      complete: async (results) => {
        try {
          const { imported, skipped, invalidGstins } = await importCustomerCsvRows(results.data as Record<string, string>[], { customers: data.customers, addCustomer, status: 'lead' });
          showToast('ok', `Import complete: ${imported} lead${imported === 1 ? '' : 's'} added, ${skipped} skipped (already exist).`);
          // Too long for a toast — the list has to stay on screen until read.
          if (invalidGstins.length) alert(`${invalidGstins.length} invalid GSTIN${invalidGstins.length === 1 ? '' : 's'} imported BLANK — please correct in the lead form:\n${invalidGstins.join('\n')}`);
        } catch (err) {
          showToast('err', 'Import failed: ' + (err as Error).message);
        } finally {
          setImporting(false);
          e.target.value = '';
        }
      },
    });
  };
  // Delete (admins only): deleteLead removes the row ONLY if it's still a
  // lead, throws on any failure (FK / permission / nothing deleted) and logs
  // to activity_log like a customer delete. Linked enquiries / quotes /
  // orders are left as they are.
  const linkedCounts = (c: Customer) => ({
    enquiries: data.enquiries.filter((e: any) => isDocOfCustomer(e, c)).length,
    quotes: data.quotes.filter((q: any) => isDocOfCustomer(q, c)).length,
    orders: data.orders.filter((o: any) => isDocOfCustomer(o, c)).length,
  });
  const handleDelete = async () => {
    if (!deleteTarget || !canDelete) return;
    const { id, name } = deleteTarget;
    setDeleting(true);
    try {
      await deleteLead(id);
      setDeleteTarget(null);
      if (selectedLead?.id === id) setSelectedLead(null);
      showToast('ok', `Lead ${name} deleted.`);
    } catch (err) {
      setDeleteTarget(null);
      showToast('err', `Delete failed: ${friendlyDeleteError(err)}`);
    } finally {
      setDeleting(false);
    }
  };

  // Row actions — shared by the desktop table and the phone cards (same buttons, same handlers).
  const leadActions = (c: Customer) => (
    <>
      {/* Same on every lead — any lead can be promoted at any time.
          Opens the customer form in promote mode — nothing
          changes until Save & Promote. */}
      <Button size="sm" variant="secondary"
        className="h-[26px] gap-1 border-sW hover:border-sW bg-white text-sW hover:bg-sW/10"
        title="Move to Customer Master"
        onClick={() => navigate(`/customers/new?id=${encodeURIComponent(c.id)}&promote=1`)}>
        <ArrowUp size={10} className="stroke-[2.5]" /> Promote
      </Button>
      <Button size="sm" variant="secondary" className="h-[26px] gap-1" title="Edit lead" onClick={() => navigate(`/customers/leads/new?id=${c.id}`)}>
        <svg viewBox="0 0 24 24" width="10" height="10" stroke="currentColor" strokeWidth="2.5" fill="none"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
        Edit
      </Button>
      {/* Same Delete as Enquiries / Quotes / Orders (canDeleteRecords). */}
      {canDelete && (
        <Button size="sm" variant="ghost" className="h-[26px] text-red-500 hover:text-red-700 hover:bg-red-50" onClick={() => setDeleteTarget(c)}>Delete</Button>
      )}
      {/* MIS only — not rendered at all for anyone else. */}
      {mayMerge && (
        <Button size="sm" variant="secondary" className="h-[26px] border-lead text-lead-text bg-white hover:bg-lead/10" title="Merge this lead into a Customer Master record" onClick={() => setMergeLead(c)}>Merge into customer…</Button>
      )}
    </>
  );

  return (
    // Phones (max-md): the whole page scrolls in <main> (no small inner table scroller).
    <div className="flex flex-col h-full animate-in fade-in duration-300 max-md:h-auto">

      {/* Page header */}
      <div className="pt-5 px-6 max-md:px-4">
        <button type="button" onClick={() => navigate('/customers')}
          className="inline-flex items-center gap-1.5 font-mono text-[9px] font-bold tracking-[1.5px] uppercase text-g600 border border-g200 bg-white rounded-[3px] px-2.5 py-1 mb-3 hover:border-lead hover:text-lead-text transition-colors max-md:h-10 max-md:text-[11px] max-md:px-3">
          <ArrowLeft size={11} /> Back to Customer Master
        </button>
        <div className="flex items-start justify-between gap-3 max-md:flex-col max-md:items-stretch">
          <div>
            <div className="font-mono text-[9px] font-bold tracking-[3px] uppercase text-lead-text mb-1">Customer Relation Management</div>
            <h1 className="font-serif text-2xl text-blk tracking-tight leading-tight">
              Customer <em className="italic text-lead-text">Lead</em>
            </h1>
            <p className="text-xs text-g500 mt-1 font-light">Small-order &amp; IndiaMART buyers · Promote to Customer Master at any time</p>
          </div>
          <div className="flex items-center gap-2 mt-1 shrink-0 max-md:[&>button]:flex-1 max-md:[&>button]:justify-center max-md:[&>button]:h-11">
            <Button variant="dark" className="gap-2 relative" disabled={importing}>
              <input type="file" accept=".csv" className="absolute inset-0 opacity-0 cursor-pointer w-full" onChange={handleImport} title="Import CSV" />
              {importing ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} className="stroke-2" />}
              Import CSV
            </Button>
            <Button variant="primary" className="gap-2 bg-lead hover:bg-lead-strong hover:shadow-none" onClick={() => navigate('/customers/leads/new')}>
              <Plus size={14} className="stroke-2" /> Add Lead
            </Button>
          </div>
        </div>

        {/* Stat boxes */}
        <div className="grid grid-cols-2 gap-3 mt-4">
          {([
            ['Total Leads', stats.total, 'text-blk'],
            ['Ordered at least once', stats.ordered, 'text-blk'],
          ] as const).map(([label, value, cls]) => (
            <div key={label} className="bg-white border border-g200 rounded-[3px] px-4 py-3">
              <div className="font-mono text-[8.5px] font-bold uppercase tracking-[1.5px] text-g400 max-md:text-[10.5px] max-md:tracking-[0.5px]">{label}</div>
              <div className={`text-[22px] font-bold leading-tight mt-0.5 ${cls}`}>{value}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Filters */}
      <div className="flex items-center gap-2 px-6 py-2.5 bg-white border-b border-g200 flex-wrap mt-3 max-md:px-4">
        <div className="flex items-center gap-1.5 bg-white border border-g200 rounded px-2 h-7 min-w-[240px] focus-within:border-lead focus-within:ring-2 focus-within:ring-lead/20 max-md:h-10 max-md:basis-full max-md:min-w-0">
          <Search size={11} className="text-g400 shrink-0" />
          <input type="text" placeholder="Company, contact, mobile…" value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            className="bg-transparent border-none outline-none font-sans text-xs text-blk w-full placeholder:text-g400 max-md:text-[16px]" />
          {searchQuery && (
            <button type="button" title="Clear search" onClick={() => setSearchQuery('')} className="text-g400 hover:text-blk transition-colors shrink-0">
              <X size={11} />
            </button>
          )}
        </div>
        <select title="Filter by state" value={stateFilter} onChange={e => setStateFilter(e.target.value)} className={selectCls}>
          <option value="">All States</option>
          {states.map(s => <option key={s}>{s}</option>)}
        </select>
        <select title="Filter by CRM" value={crmFilter} onChange={e => setCrmFilter(e.target.value)} className={selectCls}>
          <option value="">All CRM</option>
          {crms.map(s => <option key={s}>{s}</option>)}
        </select>
        <select title="Filter by source" value={sourceFilter} onChange={e => setSourceFilter(e.target.value)} className={selectCls}>
          <option value="">All Sources</option>
          {sources.map(s => <option key={s}>{s}</option>)}
          <option value={NO_SOURCE}>No source</option>
        </select>
        {hasFilters && (
          <button type="button" onClick={() => { setSearchQuery(''); setStateFilter(''); setCrmFilter(''); setSourceFilter(''); }}
            className="flex items-center gap-1 font-mono text-[10px] text-g500 hover:text-lead-text border border-g200 hover:border-lead rounded px-2 h-7 transition-colors whitespace-nowrap max-md:h-10 max-md:text-[12px]">
            <X size={10} /> Clear filters
          </button>
        )}
        <div className="ml-auto font-mono text-[10px] text-g500 max-md:text-[12px] max-md:basis-full max-md:text-right">{filtered.length} records</div>
      </div>

      {/* Table — laid out like Quotes (auto column widths, same header and
          cell padding), so columns sit close to their content. Contact is
          capped and truncates; the two longest headers may wrap to a second
          line on narrow screens so nothing scrolls sideways at 1366px. */}
      <div className="px-6 pb-7 pt-[14px] flex-1 min-h-0 flex flex-col max-md:px-4 max-md:flex-none">
        {/* Phones: one card per lead (tap = open the profile, like the row); buttons below. */}
        <div className="md:hidden space-y-2">
          {filtered.length === 0 ? (
            <div className="bg-white border border-g200 rounded-[4px] p-6 text-center text-g400 text-[13px]">{leads.length === 0 ? 'No leads yet — click "+ Add Lead" or import a CSV' : 'No leads match'}</div>
          ) : filtered.map(c => {
            const contact = getPrimaryContact(c);
            const st = statsFor(c);
            const site = c.sites?.[0];
            return (
              <div key={c.id} className="bg-white border border-g200 rounded-[4px]">
                <button type="button" onClick={() => setSelectedLead(c)} className="w-full text-left p-3 flex gap-2.5">
                  <InitialAvatar name={c.name} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-[14px] font-semibold text-blk leading-snug [overflow-wrap:anywhere]">{c.name}</div>
                      {c.leadSource && (
                        <span className={`shrink-0 inline-block px-1.5 py-0.5 rounded-full border text-[11px] font-bold ${c.leadSource === DEFAULT_LEAD_SOURCE ? 'bg-lead-bg text-lead-text border-lead/50' : 'bg-g100 text-g600 border-g200'}`}>{c.leadSource}</span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 mt-0.5"><TierBadge tier={c.tier} />{c.firstEnquiryDate && <span className="text-[12px] text-g500">Since {c.firstEnquiryDate}</span>}</div>
                    <div className="text-[13px] text-g700 mt-1 break-words">
                      {contact?.name || '—'}{contact?.phone ? <span className="font-mono text-[12.5px] text-g600"> · {contact.phone}</span> : null}
                    </div>
                    <div className="flex items-center flex-wrap gap-x-3 gap-y-1 mt-1 text-[12px] text-g600">
                      {[site?.city, site?.state].filter(Boolean).join(', ') && <span>{[site?.city, site?.state].filter(Boolean).join(', ')}</span>}
                      <span className="font-mono">{canSeeEnqQuote ? `Enq ${st.enquiries} / Ord ${st.orders}` : `Orders ${st.orders}`}</span>
                      <span className="font-mono font-bold text-blk">{formatINR(Math.round(st.orderValue))}</span>
                      {c.crm && <span>CRM {c.crm}</span>}
                    </div>
                  </div>
                </button>
                <div className="flex gap-2 flex-wrap px-3 pb-3 [&_button]:h-10 [&_button]:px-3 [&_button]:text-[11px]">{leadActions(c)}</div>
              </div>
            );
          })}
        </div>
        <div className="bg-white border border-g200 overflow-auto flex-1 min-h-0 max-md:hidden">
          <table className="w-full border-collapse text-[12.5px]">
            <thead className="bg-g100">
              <tr>
                {COLUMNS.map(label => (
                  <th key={label} className={`sticky top-0 z-10 bg-g100 font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase text-g500 px-[13px] py-[9px] text-left border-b border-g200 shadow-[0_1px_0_0_theme(colors.g200)] ${WRAPPABLE_HEADERS.has(label) ? '' : 'whitespace-nowrap'}`}>
                    {!canSeeEnqQuote && label === 'Enq / Orders' ? 'Orders' : label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr><td colSpan={COLUMNS.length} className="text-center p-8 text-g400 text-[13px]">{leads.length === 0 ? 'No leads yet — click "+ Add Lead" or import a CSV' : 'No leads match'}</td></tr>
              ) : filtered.map(c => {
                const contact = getPrimaryContact(c);
                const st = statsFor(c);
                const site = c.sites?.[0];
                return (
                  <tr key={c.id} className="transition-colors cursor-pointer border-b border-g100 last:border-b-0 hover:bg-lead/5" onClick={() => setSelectedLead(c)}>
                    {/* Company */}
                    <td className="px-[13px] py-[10px] align-middle">
                      <div className="flex items-center gap-2.5">
                        <InitialAvatar name={c.name} />
                        <div className="min-w-0">
                          <div className="font-semibold text-blk leading-snug [overflow-wrap:anywhere]">{c.name}</div>
                          <TierBadge tier={c.tier} />
                        </div>
                      </div>
                    </td>
                    {/* Source — compact pill, amber for IndiaMART */}
                    <td className="px-[13px] py-[10px] align-middle whitespace-nowrap">
                      {c.leadSource ? (
                        <span className={`inline-block px-1.5 py-0.5 rounded-full border text-[9.5px] font-bold ${c.leadSource === DEFAULT_LEAD_SOURCE ? 'bg-lead-bg text-lead-text border-lead/50' : 'bg-g100 text-g600 border-g200'}`}>
                          {c.leadSource}
                        </span>
                      ) : <span className="text-g300">—</span>}
                    </td>
                    {/* Contact — capped width, long names / emails truncate */}
                    <td className="px-[13px] py-[10px] align-middle">
                      {contact?.name ? (
                        <div className="max-w-[150px]">
                          <div className="font-medium text-blk truncate" title={contact.name}>{contact.name}</div>
                          {contact.email && <div className="text-[10.5px] text-g400 font-mono truncate" title={contact.email}>{contact.email}</div>}
                        </div>
                      ) : <span className="text-g300">—</span>}
                    </td>
                    {/* Mobile */}
                    <td className="px-[13px] py-[10px] align-middle whitespace-nowrap">
                      {contact?.phone ? <span className="font-mono text-[11px] text-g600">{contact.phone}</span> : <span className="text-g300">—</span>}
                    </td>
                    {/* City / State */}
                    <td className="px-[13px] py-[10px] align-middle text-g600">
                      {[site?.city, site?.state].filter(Boolean).join(', ') || <span className="text-g300">—</span>}
                    </td>
                    {/* Enq / Orders */}
                    <td className="px-[13px] py-[10px] align-middle font-mono text-[11px] text-g600 whitespace-nowrap">
                      {canSeeEnqQuote ? `${st.enquiries} / ${st.orders}` : st.orders}
                    </td>
                    {/* Order Value (Total) — Lost orders excluded */}
                    <td className="px-[13px] py-[10px] align-middle">
                      <div className="font-mono text-[11.5px] font-bold whitespace-nowrap text-blk">{formatINR(Math.round(st.orderValue))}</div>
                    </td>
                    {/* CRM */}
                    <td className="px-[13px] py-[10px] align-middle text-g600 whitespace-nowrap">{c.crm || '—'}</td>
                    {/* Actions */}
                    <td className="px-[13px] py-[10px] align-middle" onClick={e => e.stopPropagation()}>
                      {/* One line: Promote, Edit, Delete (admins), Merge (MIS) — all 26px tall.
                          (The profile still opens by clicking the row.) */}
                      <div className="flex items-center gap-[6px] flex-nowrap whitespace-nowrap">
                        {leadActions(c)}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Profile panel — the same one Customer Master uses */}
      {selectedLead && (
        <CustomerPanel
          customer={data.customers.find((c: Customer) => c.id === selectedLead.id) ?? selectedLead}
          onClose={() => setSelectedLead(null)}
        />
      )}

      {deleteTarget && (() => {
        const n = linkedCounts(deleteTarget);
        const hasLinked = n.enquiries + n.quotes + n.orders > 0;
        return (
          <ConfirmDialog
            title={`Delete lead ${deleteTarget.name}?`}
            confirmLabel="Delete"
            busy={deleting}
            onConfirm={handleDelete}
            onCancel={() => setDeleteTarget(null)}
          >
            This cannot be undone.
            {hasLinked && (
              <div className="mt-2 text-[12px] text-lead-text bg-lead-bg border border-lead/50 rounded-[3px] px-2.5 py-1.5">
                This lead has {n.enquiries} enquir{n.enquiries === 1 ? 'y' : 'ies'} / {n.quotes} quote{n.quotes === 1 ? '' : 's'} / {n.orders} order{n.orders === 1 ? '' : 's'} linked. They will NOT be deleted but will no longer be linked to a lead.
              </div>
            )}
          </ConfirmDialog>
        );
      })()}


      {mayMerge && mergeLead && !mergeTarget && (
        <CustomerMasterPicker
          customers={data.customers}
          leadName={mergeLead.name}
          onPick={setMergeTarget}
          onCancel={() => setMergeLead(null)}
        />
      )}
      {mayMerge && mergeLead && mergeTarget && (
        <MergeConfirmDialog
          lead={mergeLead}
          target={mergeTarget}
          busy={merging}
          onConfirm={runMerge}
          onCancel={() => setMergeTarget(null)}
        />
      )}

      {toast && (
        <div className={`fixed bottom-5 right-5 z-50 flex items-center gap-2 px-4 py-2.5 rounded-[4px] shadow-lg text-[12.5px] font-medium text-white animate-in slide-in-from-bottom-2 ${toast.type === 'ok' ? 'bg-sW' : 'bg-red-mrt'}`}>
          {toast.type === 'ok' && <CheckCircle2 size={14} />}
          {toast.msg}
        </div>
      )}
    </div>
  );
}
