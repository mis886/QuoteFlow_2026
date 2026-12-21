import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useAppStore } from '../store';
import { Badge, Button } from '../components/ui';
import { EntryDateFilter } from '../components/EntryDateFilter';
import FloatingHorizontalScrollbar from '../components/FloatingHorizontalScrollbar';
import { Search, Loader2, Mail, ChevronsUpDown, ChevronUp, ChevronDown, Star } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { customerOfDoc, formatINR, fmtIST, isInDateRange, resolveAdjustments, maxItemGstRate, siteLabel, canDeleteRecords, canConfirmPayment, canSendToDispatch, isOrderStatusLocked, orderEditBlockedMsg, isOrderViewOnly, isLockedStatusChangeAllowed, isFullyDispatched, nameTier, normalizeSearchText, ADVANCE_PAY, DISPATCH_ONLY_STATUSES } from '../lib/utils';
import { generatePIPDF } from '../lib/pdfGenerator';
import { exportOrderToSheets, buildSheetsPayload } from '../lib/sheets';
import { getS3SignedUrl } from '../lib/s3';
import { Order } from '../lib/types';
import { SendEmailModal } from '../components/SendEmailModal';

// Colour the "Delivery By" date by urgency, mirroring the SLA colouring used in
// Enquiries. Delivered orders show neutral (the clock has stopped).
function dlvDateClass(dlvDate: string, status: string): { text: string; title?: string } {
  if (status === 'Delivered') return { text: 'text-g600' };
  const now = new Date(); now.setHours(0, 0, 0, 0);
  const due = new Date(dlvDate); due.setHours(0, 0, 0, 0);
  const days = Math.round((due.getTime() - now.getTime()) / 86400000);
  if (days < 0) return { text: 'text-red-mrt font-bold', title: `Past due by ${Math.abs(days)} day(s)` };
  if (days <= 7) return { text: 'text-amber-600 font-semibold', title: days === 0 ? 'Due today' : `Due in ${days} day(s)` };
  return { text: 'text-emerald-600', title: `Due in ${days} day(s)` };
}

export function Orders() {
  const store = useAppStore();
  const { canSeeEnqQuote } = store;
  const { data, user, updateOrder, deleteOrder, openAttachmentModal, sendOrderToDispatch, isAdmin, isReadOnlyUser } = store;
  const canDelete = canDeleteRecords(user?.email);
  const canConfirmPmt = canConfirmPayment(user?.email);
  const canSendDispatch = canSendToDispatch(user?.email);
  const viewOnly = isOrderViewOnly(user?.email);
  const { globalSearchQuery } = store as any;
  const navigate = useNavigate();
  const [localSearch, setLocalSearch] = useState(() => new URLSearchParams(window.location.search).get('q') ?? '');
  const [entryDate, setEntryDate] = useState<string | null>(null);
  const [tab, setTab] = useState<'All' | 'Order Confirmed' | 'Processing' | 'Delivered' | 'Won' | 'Lost' | 'Short Closed' | 'Order Cancelled'>('All');
  const [expandedRow, setExpandedRow] = useState<string | null>(null);
  const [downloadingPOId, setDownloadingPOId] = useState<string | null>(null);
  const [siteQuery, setSiteQuery] = useState('');
  const [siteDebounced, setSiteDebounced] = useState('');
  const [sortCol, setSortCol] = useState('created_at');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const tableScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = setTimeout(() => setSiteDebounced(siteQuery), 250);
    return () => clearTimeout(t);
  }, [siteQuery]);

  // Seed/sync local search from global Topbar query (one-way: global → local only)
  useEffect(() => { setLocalSearch(globalSearchQuery); }, [globalSearchQuery]);

  const [sendModalOrder, setSendModalOrder] = useState<Order | null>(null);
  const [exportingSheets, setExportingSheets] = useState<string | null>(null);
  const [sendingToDispatchId, setSendingToDispatchId] = useState<string | null>(null);
  const [sheetsToast, setSheetsToast] = useState<{type: "ok"|"warn"|"err"; msg: string} | null>(null);

  // A leftover order split off a partial dispatch (splitFromOrderId set) is
  // only a temporary placeholder for its undispatched remainder. Once it's
  // ever been dispatched — dispatched in full, or partially with yet another
  // remainder split off — it's done its job and should stop showing as its
  // own order row anywhere in this module, permanently (dispatchFinalized is
  // a one-way flag, never reset — even deleting its dispatch entry later
  // doesn't bring it back). It still exists as a real Order record
  // (Dispatch.tsx looks it up by id from data.orders directly), so this only
  // hides it here, it doesn't delete it.
  const isRetiredSplitOrder = (o: Order) =>
    !!o.splitFromOrderId && !!o.dispatchFinalized;

  const visibleOrders = useMemo(
    () => data.orders.filter(o => !isRetiredSplitOrder(o)),
    [data.orders]
  );

  const statusCounts = {
    'Order Confirmed': visibleOrders.filter(o => o.status === 'Order Confirmed').length,
    Processing: visibleOrders.filter(o => o.status === 'Processing').length,
    Delivered: visibleOrders.filter(o => o.status === 'Delivered').length,
    Won: visibleOrders.filter(o => o.status === 'Won').length,
    Lost: visibleOrders.filter(o => o.status === 'Lost').length,
    'Short Closed': visibleOrders.filter(o => o.status === 'Short Closed').length,
    'Order Cancelled': visibleOrders.filter(o => o.status === 'Order Cancelled').length,
    All: visibleOrders.length
  };

  const handleDownloadPO = async (poFileName: string, orderId: string, poNo: string) => {
    setDownloadingPOId(orderId);
    const url = await getS3SignedUrl(poFileName, true);
    setDownloadingPOId(null);
    if (url) {
      const a = document.createElement('a');
      a.href = url;
      a.download = `PO_${poNo}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }
  };


  const showToast = (type: 'ok'|'warn'|'err', msg: string) => {
    setSheetsToast({ type, msg });
    setTimeout(() => setSheetsToast(null), 5000);
  };

  // Row-button status changes. A locked order (sent to Dispatch / has a
  // dispatch entry) only gets here for an admin — non-admins don't see those
  // buttons. Admins confirm first; the store's updateOrder enforces the lock too.
  const changeStatus = async (o: Order, status: Order['status']) => {
    const fullyDispatched = isFullyDispatched(o, data.dispatchEntries);
    const needsOverride = isOrderStatusLocked(o, data.dispatchEntries)
      && status !== o.status && !isLockedStatusChangeAllowed(o.status, status, fullyDispatched);
    if (needsOverride) {
      if (!isAdmin) return;
      if (!confirm(`This order is in Dispatch${o.soNumber ? ` (${o.soNumber})` : ''}. Change status anyway?`)) return;
    }
    try {
      await updateOrder(o.id, { status }, needsOverride ? { adminOverride: true } : undefined);
    } catch (err) {
      showToast('err', (err as Error)?.message || 'Could not change status');
    }
  };

  const handleExportSheets = async (o: Order) => {
    const url = data.settings?.sheets_webhook_url;
    if (!url) { showToast('err', 'Set the Sheets Web App URL in Settings → Integrations first.'); return; }
    setExportingSheets(o.id);
    try {
      const qt = data.quotes.find(q => q.id === o.quoteRef);
      const warnings = await exportOrderToSheets(url, await buildSheetsPayload(o, qt, user?.email ?? '', data.settings?.sheets_drive_folder_id));
      await updateOrder(o.id, { sheetsExportedAt: new Date().toISOString() });
      if (warnings.length) showToast('warn', 'Exported with issues: ' + warnings.join('; '));
      else showToast('ok', 'Exported to Google Sheets ✓');
    } catch (err) {
      showToast('err', 'Export failed: ' + (err as Error).message);
    } finally {
      setExportingSheets(null);
    }
  };

  const filteredOrders = useMemo(() => {
    const qs = localSearch.toLowerCase();
    const sq = siteDebounced.toLowerCase();
    const list = visibleOrders.filter(o => {
      if (!qs && tab !== 'All' && o.status !== tab) return false;
      if (qs) {
        const qsNorm = normalizeSearchText(qs);
        const match = normalizeSearchText(o.cust).includes(qsNorm) || o.id.toLowerCase().includes(qs) || o.poNo.toLowerCase().includes(qs) ||
          (canSeeEnqQuote && (o.quoteRef || '').toLowerCase().includes(qs)) ||
          o.items.some(i => i.desc.toLowerCase().includes(qs));
        if (!match) return false;
      }
      if (!isInDateRange(o.created_at, entryDate ? { startDate: entryDate, endDate: entryDate } : null)) return false;
      if (sq) {
        const cust = customerOfDoc(o, data.customers);
        const sl = siteLabel(cust, (o as any).siteId) || '';
        const site = (cust?.sites ?? []).find((s: any) => s.id === (o as any).siteId);
        const city = (site as any)?.city || '';
        if (!sl.toLowerCase().includes(sq) && !city.toLowerCase().includes(sq)) return false;
      }
      return true;
    });
    list.sort((a, b) => {
      let av: any, bv: any;
      if (sortCol === 'cust') { av = a.cust.toLowerCase(); bv = b.cust.toLowerCase(); }
      else if (sortCol === 'status') { av = a.status; bv = b.status; }
      else if (sortCol === 'value') { av = a.items.reduce((s, i) => s + i.total, 0); bv = b.items.reduce((s, i) => s + i.total, 0); }
      else if (sortCol === 'dlvDate') { av = a.dlvDate || ''; bv = b.dlvDate || ''; }
      else if (sortCol === 'created_at') { av = a.created_at || ''; bv = b.created_at || ''; }
      // Fallback = Punched At (the PO Date column/sort was removed from the list).
      else { av = a.created_at || ''; bv = b.created_at || ''; }
      if (av < bv) return sortDir === 'asc' ? -1 : 1;
      if (av > bv) return sortDir === 'asc' ? 1 : -1;
      return 0;
    });
    if (qs) list.sort((a, b) => nameTier(a.cust, qs, [a.id, a.poNo]) - nameTier(b.cust, qs, [b.id, b.poNo]));
    return list;
  }, [visibleOrders, data.customers, localSearch, siteDebounced, tab, entryDate, sortCol, sortDir]);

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
  const SortTh = ({ col, children, right, width }: { col: string; children: React.ReactNode; right?: boolean; width?: number }) => {
    const active = sortCol === col;
    return (
      <th
        className={`font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase text-g500 px-[13px] py-[9px] whitespace-nowrap border-b border-g200 cursor-pointer select-none hover:text-blk group ${right ? 'text-right' : 'text-left'}`}
        style={width ? { width } : undefined}
        onClick={() => toggleSort(col)}
      >
        <span className="inline-flex items-center gap-1">
          {children}
          {active ? (sortDir === 'asc' ? <ChevronUp size={10} className="text-red-mrt" /> : <ChevronDown size={10} className="text-red-mrt" />) : <ChevronsUpDown size={10} className="text-g300 group-hover:text-g400" />}
        </span>
      </th>
    );
  };

  // Row action buttons — moved verbatim from the table cell so the desktop table and the
  // phone cards render the same buttons with the same rules (2026-12-02, mobile step 5).
  const orderActions = (o: typeof data.orders[number]) => {
    const hasDispatchEntry = data.dispatchEntries.some(e => e.orderId === o.id);
    const statusLocked = isOrderStatusLocked(o, data.dispatchEntries);
    // 2026-11-19 (user rule): Edit is always clickable for every login except
    // mum@ / accounts@ (ORDER_VIEW_ONLY_EMAILS, who get VIEW) — any status,
    // in Dispatch or not. editBlockedMsg is only ever set for them.
    const editBlockedMsg = orderEditBlockedMsg(o, data.dispatchEntries, user?.email);
    const editLocked = !!editBlockedMsg;
    return (
      <>
      {/* 2026-11-18: no Complete button — an order becomes Delivered
          by itself once its whole dispatch is finished
          (store's autoMarkOrderDeliveredFromDispatch). */}
      {/* 2026-11-19: Edit for everyone (no Dispatch / status lock);
          the view-only logins (mum@ / accounts@) get a
          VIEW button instead — the same form, read-only (NewOrder's
          viewOnly mode: no Save, no Email; the store guards refuse writes). */}
      {viewOnly ? (
        <Button
          size="sm"
          variant="secondary"
          title="Open this order read-only"
          onClick={(e) => { e.stopPropagation(); navigate(`/orders/new?orderId=${o.id}`); }}
        >View</Button>
      ) : (
      <Button
        size="sm"
        variant="secondary"
        disabled={editLocked}
        title={editBlockedMsg ?? undefined}
        className={editLocked ? 'bg-g100 text-g400 cursor-not-allowed disabled:pointer-events-auto disabled:opacity-100' : ''}
        onClick={(e) => { e.stopPropagation(); if (editLocked) return; navigate(`/orders/new?orderId=${o.id}`); }}
      >Edit</Button>
      )}
      {(() => {
        // Orders only reach Dispatch → Order Pending for Dispatch
        // once sent from here (sentToDispatchAt). From there on,
        // "Create Dispatch" in the Dispatch module takes over.
        // Only Order Confirmed orders show anything here — any
        // other status renders nothing at all.
        if (o.status !== 'Order Confirmed') return null;
        // Already sent / dispatched → grey disabled button for
        // everyone (status itself stays Order Confirmed).
        if (o.sentToDispatchAt || hasDispatchEntry) {
          return (
            <Button
              size="sm"
              variant="secondary"
              disabled
              className="bg-g100 text-g400 cursor-not-allowed disabled:pointer-events-auto disabled:opacity-100"
              title={o.soNumber ? `Already sent to Dispatch — ${o.soNumber}` : 'Already sent to Dispatch'}
            >
              Order Pending for Dispatch
            </Button>
          );
        }
        // Green button: shown to every login, clickable only for
        // allowed ones (sales@/mis@/shishir@). Everyone else (and
        // the read-only login) gets it faded + disabled with a
        // tooltip. sendOrderToDispatch in the store stays the real lock.
        const canSend = canSendDispatch && !isReadOnlyUser;
        const sending = sendingToDispatchId === o.id;
        return (
          <Button
            size="sm"
            variant="success"
            disabled={sending || !canSend}
            title={canSend ? undefined : 'Only Sales / MIS / Shishir can send to Dispatch'}
            className={canSend ? 'active:scale-95 transition-transform' : 'cursor-not-allowed disabled:pointer-events-auto disabled:opacity-60'}
            onClick={async (e) => {
              e.stopPropagation();
              if (sending || !canSend) return;
              setSendingToDispatchId(o.id);
              try {
                const so = await sendOrderToDispatch(o.id);
                showToast('ok', so ? `Sent to Dispatch — ${so}` : 'Sent to Dispatch');
              } catch (err) {
                showToast('err', 'Could not send to Dispatch: ' + ((err as Error)?.message || 'unknown error'));
              } finally {
                setSendingToDispatchId(null);
              }
            }}
          >
            {sending ? <Loader2 size={11} className="animate-spin" /> : null}
            Order Pending for Dispatch
          </Button>
        );
      })()}
      {/* Payment Received / OC change status — hidden on a locked
          order for non-admins. */}
      {/* 2026-12-21: never on Order Cancelled / Short Closed (only Reopen in Dispatch). */}
      {(!statusLocked || isAdmin) && !DISPATCH_ONLY_STATUSES.includes(o.status) && (ADVANCE_PAY.has(o.pay ?? '') && o.status === 'Processing' ? (
        <Button
          size="sm"
          variant="success"
          disabled={!canConfirmPmt}
          className={!canConfirmPmt ? 'cursor-not-allowed disabled:pointer-events-auto disabled:opacity-100' : ''}
          title={!canConfirmPmt ? 'Only Accounts can confirm payment' : undefined}
          onClick={(e) => {
            e.stopPropagation();
            if (!canConfirmPmt) return;
            changeStatus(o, 'Order Confirmed');
          }}
        >Payment Received</Button>
      ) : viewOnly ? null : (
        // 2026-11-18: OC is hidden for the view-only logins
        // (mum@ / accounts@); the store refuses it too.
        <Button
          size="sm"
          variant="secondary"
          disabled={ADVANCE_PAY.has(o.pay ?? '')}
          className={ADVANCE_PAY.has(o.pay ?? '') ? 'bg-g100 text-g400 cursor-not-allowed' : ''}
          onClick={(e) => { e.stopPropagation(); changeStatus(o, 'Order Confirmed'); }}
        >OC</Button>
      ))}
      <Button
        size="sm"
        variant="secondary"
        disabled={!ADVANCE_PAY.has(o.pay ?? '')}
        className={!ADVANCE_PAY.has(o.pay ?? '') ? 'bg-g100 text-g400 cursor-not-allowed disabled:pointer-events-auto disabled:opacity-100' : ''}
        title={!ADVANCE_PAY.has(o.pay ?? '') ? 'PI is only available for Advance / 100% Advance payment terms' : undefined}
        onClick={(e) => {
        e.stopPropagation();
        const qt = data.quotes.find(q => q.id === o.quoteRef);
        const cust = customerOfDoc(o, data.customers);
        const unit = o.unitId ? data.units.find(u => u.id === o.unitId) : data.units.find(u => u.is_default);
        const bank = o.bankAccountId ? data.bankAccounts.find(b => b.id === o.bankAccountId)
          : data.bankAccounts.find(b => b.unit_id === unit?.id && b.is_default);
        const sig = data.signatories.find(s => s.is_default);
        generatePIPDF(o, qt, cust, data.settings, sig, true, unit, bank);
      }}>PI</Button>
      {false && (
        <Button size="sm" variant="secondary" onClick={(e) => { e.stopPropagation(); setSendModalOrder(o); }}>
          <Mail size={11} className="mr-1" />Email
        </Button>
      )}
      <Button size="sm" variant="secondary" onClick={(ev) => { ev.stopPropagation(); openAttachmentModal('order', o.id); }}>Docs</Button>
      {data.settings?.sheets_webhook_url && (
        o.sheetsExportedAt ? (
          <button type="button" disabled title={`Exported ${fmtIST(new Date(o.sheetsExportedAt!), 'dd-MMM-yyyy')}`} className="w-[26px] h-[26px] inline-flex items-center justify-center rounded-[3px] border border-[#A2DEBD] bg-[#EAF8F1] cursor-not-allowed shrink-0">
            <svg viewBox="0 0 16 16" className="w-3.5 h-3.5" fill="none"><path d="M3 8l3.5 3.5L13 5" stroke="#0F9D58" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/></svg>
          </button>
        ) : (
          <button type="button" title="Export to Google Sheets" onClick={e => { e.stopPropagation(); handleExportSheets(o); }} disabled={exportingSheets === o.id} className="w-[26px] h-[26px] inline-flex items-center justify-center rounded-[3px] border border-g200 bg-white hover:border-[#0F9D58] hover:bg-green-50 disabled:opacity-40 disabled:pointer-events-none transition-all shrink-0">{exportingSheets === o.id ? <Loader2 size={12} className="animate-spin text-g400" /> : <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none"><rect x="3" y="2" width="13" height="17" rx="1.5" fill="#0F9D58"/><rect x="7" y="2" width="9" height="2.5" rx="0.8" fill="#87D8AF"/><line x1="6" y1="9.5" x2="14" y2="9.5" stroke="white" strokeWidth="1.2"/><line x1="6" y1="12.5" x2="14" y2="12.5" stroke="white" strokeWidth="1.2"/><line x1="6" y1="15.5" x2="11" y2="15.5" stroke="white" strokeWidth="1.2"/></svg>}</button>
        )
      )}
      {canDelete && !viewOnly && (
        <Button size="sm" variant="ghost" className="text-red-500 hover:text-red-700 hover:bg-red-50" onClick={async (ev) => {
          ev.stopPropagation();
          if (!confirm(`Are you sure you want to delete ${o.id}? This action cannot be undone.`)) return;
          try {
            await deleteOrder(o.id);
          } catch (err: any) {
            alert(`Delete failed: ${err?.message || JSON.stringify(err)}`);
          }
        }}>Delete</Button>
      )}
      </>
    );
  };

  // Bigger tap targets for the shared Buttons inside phone cards.
  const phoneBtns = 'flex gap-2 flex-wrap [&_button]:h-10 [&_button]:px-3 [&_button]:text-[11px]';

  return (
    // Phones (max-md): the whole page scrolls in <main> (no small inner list scroller).
    <div className="flex flex-col h-full animate-in fade-in duration-300 max-md:h-auto">
      {sheetsToast && (
        <div className={`fixed bottom-6 right-6 z-50 flex items-center gap-2.5 px-4 py-3 rounded-[4px] shadow-lg text-[12.5px] font-medium animate-in slide-in-from-bottom-2 ${sheetsToast.type === 'ok' ? 'bg-[#0F9D58] text-white' : sheetsToast.type === 'warn' ? 'bg-amber-500 text-white' : 'bg-red-600 text-white'}`}>
          {(sheetsToast.type === 'ok' || sheetsToast.type === 'warn')
            ? <svg viewBox="0 0 16 16" className="w-4 h-4 shrink-0" fill="none"><path d="M3 8l3.5 3.5L13 5" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>
            : <svg viewBox="0 0 16 16" className="w-4 h-4 shrink-0" fill="none"><path d="M4 4l8 8M12 4l-8 8" stroke="white" strokeWidth="2" strokeLinecap="round"/></svg>
          }
          {sheetsToast.msg}
        </div>
      )}
      <div className="pt-5 px-6 max-md:px-4">
        <div className="flex items-start justify-between gap-3 max-md:flex-col max-md:items-stretch">
          <div>
            <div className="font-mono text-[9px] font-bold tracking-[3px] uppercase text-red-mrt mb-1">
              Module 03
            </div>
            <h1 className="font-serif text-2xl text-blk tracking-tight leading-tight">
              Orders <em className="italic text-red-mrt">Register</em>
            </h1>
            <p className="text-xs text-g500 mt-1 font-light">Orders converted from Won quotations.</p>
          </div>
          <div className="flex items-center gap-2 mt-1 shrink-0 max-md:[&>button]:flex-1 max-md:[&>button]:justify-center max-md:[&>button]:h-11">
            {canSeeEnqQuote && (
              <Button onClick={() => navigate('/quotes')} variant="secondary">
                Quotations
              </Button>
            )}
            {/* 2026-11-18: greyed out for the view-only logins (mum@ / accounts@). */}
            <Button
              onClick={() => { if (!viewOnly) navigate('/orders/new'); }}
              disabled={viewOnly}
              title={viewOnly ? "View only — you can't create orders" : undefined}
              className={viewOnly
                ? 'gap-2 bg-g100 border-[1.5px] border-g200 text-g400 font-bold tracking-[2.5px] px-4 cursor-not-allowed disabled:pointer-events-auto disabled:opacity-100'
                : 'gap-2 bg-[#EAF8F1] border-[1.5px] border-[#A2DEBD] text-[#229A58] hover:bg-[#D5F2E1] font-bold tracking-[2.5px] px-4'}
            >
              <span className="font-mono pt-[1px] font-bold">→</span> ORDER
            </Button>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 px-6 py-2.5 bg-white border-b border-g200 flex-wrap mt-0 max-md:px-4 max-md:mt-3">
        {/* Phones: status tabs = one sideways-scrolling row. */}
        <div className="flex gap-[1px] bg-g100 border border-g200 rounded p-[2px] max-md:w-full max-md:overflow-x-auto">
          <TabSelect current="All" label="All" count={statusCounts.All} />
          <TabSelect current="Order Confirmed" label="Order Confirmed" count={statusCounts['Order Confirmed']} />
          <TabSelect current="Processing" label="Order Pending for Payment" count={statusCounts.Processing} />
          <TabSelect current="Delivered" label="Delivered" count={statusCounts.Delivered} />
          <TabSelect current="Won" label="Won" count={statusCounts.Won} />
          <TabSelect current="Lost" label="Lost" count={statusCounts.Lost} />
          <TabSelect current="Short Closed" label="Short Closed" count={statusCounts['Short Closed']} />
          <TabSelect current="Order Cancelled" label="Order Cancelled" count={statusCounts['Order Cancelled']} />
        </div>
        
        <div className="w-px h-[18px] bg-g200 shrink-0 mx-1 max-md:hidden"></div>

        <div className="flex items-center gap-1.5 bg-white border border-g200 rounded px-2 h-7 min-w-[160px] transition-colors focus-within:border-red-mrt focus-within:ring-2 focus-within:ring-red-lt max-md:h-10 max-md:basis-full">
          <Search size={11} className="text-g400 shrink-0" />
          <input
            type="text"
            placeholder={canSeeEnqQuote ? 'Company, item, PO No, Order No, Quote Ref...' : 'Company, item, PO No, Order No...'}
            value={localSearch}
            onChange={(e) => setLocalSearch(e.target.value)}
            className="bg-transparent border-none outline-none font-sans text-xs text-blk w-full placeholder:text-g400 max-md:text-[16px]"
          />
        </div>

        <div className="flex items-center gap-1.5 bg-white border border-g200 rounded px-2 h-7 min-w-[140px] transition-colors focus-within:border-red-mrt focus-within:ring-2 focus-within:ring-red-lt max-md:h-10 max-md:basis-full">
          <Search size={11} className="text-g400 shrink-0" />
          <input
            type="text"
            placeholder="Unit / city..."
            value={siteQuery}
            onChange={e => setSiteQuery(e.target.value)}
            className="bg-transparent border-none outline-none font-sans text-xs text-blk w-full placeholder:text-g400 max-md:text-[16px]"
          />
        </div>

        <EntryDateFilter value={entryDate} onChange={setEntryDate} />

        <div className="ml-auto font-mono text-[10px] text-g500 max-md:text-[12px]">
          {filteredOrders.length} order(s)
        </div>
      </div>

      <div className="thick-scroll px-6 pb-7 pt-[14px] flex-1 overflow-y-auto max-md:px-4 max-md:flex-none max-md:overflow-visible">
        {/* Phones: one card per order. Tap = expand line items + actions, like tapping the table row. */}
        <div className="md:hidden space-y-2">
          {filteredOrders.length === 0 ? <div className="bg-white border border-g200 rounded-[4px] p-6 text-center text-g400 text-[13px]">No orders yet</div>
          : filteredOrders.map(o => {
            const subTotal = o.items.reduce((s, i) => s + i.total, 0);
            const itemGst = o.items.reduce((s, i) => s + (i.total * i.gst / 100), 0);
            const grandTotal = resolveAdjustments(o.adjustments, subTotal, itemGst, maxItemGstRate(o.items)).grand;
            const isExpanded = expandedRow === o.id;
            const sl = siteLabel(customerOfDoc(o, data.customers), (o as any).siteId || data.enquiries.find(e => e.id === o.enqRef)?.siteId);
            return (
              <div key={o.id} className={`bg-white border rounded-[4px] ${isExpanded ? 'border-sW' : 'border-g200'}`}>
                <button type="button" onClick={() => setExpandedRow(isExpanded ? null : o.id)} className="w-full text-left p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[12px] font-bold text-sW">{o.id}</span>
                    <Badge status={o.status} />
                  </div>
                  <div className="text-[14px] font-semibold text-blk mt-1 leading-snug break-words">{o.cust}{sl ? <span className="font-normal text-g500"> — {sl}</span> : null}</div>
                  <div className="text-[13px] text-g600 mt-0.5 break-words">{o.items.map(i => i.desc).filter(Boolean).join(', ') || '—'}</div>
                  <div className="flex items-center flex-wrap gap-x-3 gap-y-1 mt-1.5 text-[12px] text-g600">
                    <span>{(o as any).created_at ? fmtIST(new Date((o as any).created_at), 'dd MMM hh:mm a') : '--'}</span>
                    {o.poNo && <span className="font-mono font-bold text-g700 break-all">PO {o.poNo}</span>}
                    <span className="ml-auto font-mono text-[13px] font-bold text-blk">{formatINR(Math.round(grandTotal))}</span>
                  </div>
                </button>
                {isExpanded && (
                  <div className="border-t border-g100 p-3 space-y-2.5">
                    <div className="space-y-1.5">
                      {o.items.map(i => (
                        <div key={i.seq} className="text-[13px] flex gap-2">
                          <span className="font-mono text-[12px] text-g400 w-4 shrink-0">{i.seq}</span>
                          <span className="min-w-0 flex-1 break-words"><span className="font-medium text-blk">{i.desc}</span>
                            <span className="text-g600"> · {i.qty}{i.packing ? ` × ${i.packing}` : ''} @ {formatINR(i.agreedRate)} · GST {i.gst}%</span></span>
                          <span className="font-mono font-bold text-blk shrink-0">{formatINR(i.total)}</span>
                        </div>
                      ))}
                    </div>
                    <div className="flex flex-wrap justify-end gap-x-4 gap-y-1 pt-2 border-t border-g200 text-[12px] text-g600">
                      <span>Sub-Total <strong className="text-blk font-mono">{formatINR(subTotal)}</strong></span>
                      <span>GST <strong className="text-blk font-mono">{formatINR(Math.round(itemGst))}</strong></span>
                      <span className="text-[13px] text-red-mrt font-bold font-mono">Grand {formatINR(Math.round(grandTotal))}</span>
                    </div>
                    <div className={phoneBtns}>{orderActions(o)}</div>
                    <div className="text-[12px] text-g500">
                      {canSeeEnqQuote && o.quoteRef ? <span className="font-mono font-bold text-sQ">{o.quoteRef}</span> : null}
                      {o.authorizedPerson?.name ? `${canSeeEnqQuote && o.quoteRef ? ' · ' : ''}${o.authorizedPerson.name}` : ''}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div ref={tableScrollRef} className="bg-white border border-g200 overflow-x-auto m-0 max-md:hidden">
          {/* Fixed layout + fixed column widths: no big gaps between the
              narrow columns, and Actions always gets enough room. */}
          <table className="w-full table-fixed border-collapse text-[12.5px]">
            <colgroup>
              <col style={{ width: 110 }} />{/* Order No. */}
              {canSeeEnqQuote && (
              <col style={{ width: 105 }} />
              )}
              <col style={{ width: 202 }} />{/* Customer - Unit */}
              <col style={{ width: 130 }} />{/* PO Number */}
              <col style={{ width: 120 }} />{/* Order Value */}
              <col style={{ width: 118 }} />{/* Punched At */}
              <col style={{ width: 170 }} />{/* Status */}
              <col style={{ width: 290 }} />{/* Actions */}
            </colgroup>
            <thead className="bg-g100">
              <tr>
                <th className="font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase text-g500 px-[13px] py-[9px] text-left whitespace-nowrap border-b border-g200">Order No.</th>
                {canSeeEnqQuote && (
                <th className="font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase text-g500 px-[13px] py-[9px] text-left whitespace-nowrap border-b border-g200">Quote Ref</th>
                )}
                <SortTh col="cust">Customer - Unit</SortTh>
                <th className="font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase text-g500 px-[13px] py-[9px] text-left whitespace-nowrap border-b border-g200">PO Number</th>
                <SortTh col="value" right>Order Value</SortTh>
                <SortTh col="created_at">Punched At</SortTh>
                <SortTh col="status">Status</SortTh>
                <th className="font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase text-g500 px-[13px] py-[9px] text-left whitespace-nowrap border-b border-g200">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredOrders.length === 0 ? (
                <tr><td colSpan={canSeeEnqQuote ? 8 : 7} className="text-center p-8 text-g400 text-[13px]">No orders yet</td></tr>
              ) : (
                filteredOrders.map(o => {
                  const subTotal = o.items.reduce((s, i) => s + i.total, 0);
                  const itemGst = o.items.reduce((s, i) => s + (i.total * i.gst / 100), 0);
                  const grandTotal = resolveAdjustments(o.adjustments, subTotal, itemGst, maxItemGstRate(o.items)).grand;
                  const isExpanded = expandedRow === o.id;
                  // Edit / dispatch / status rules for the buttons live in orderActions(o).

                  return (
                    <React.Fragment key={o.id}>
                      <tr
                        className={`group transition-colors cursor-pointer border-b border-g100 last:border-b-0 hover:bg-sW/5 ${isExpanded ? 'bg-sW/5' : ''}`}
                        onClick={() => setExpandedRow(isExpanded ? null : o.id)}
                      >
                        <td className="px-[13px] py-[10px] align-top whitespace-nowrap"><span className="font-mono text-[10.5px] font-bold text-sW">{o.id}</span></td>
                        {canSeeEnqQuote && (
                        <td className="px-[13px] py-[10px] align-top whitespace-nowrap"><span className="font-mono text-[10px] font-bold text-sQ">{o.quoteRef}</span></td>
                        )}
                        <td className="px-[13px] py-[10px] align-top break-words">
                          <div className="font-semibold">{o.cust}{(() => { const sl = siteLabel(customerOfDoc(o, data.customers), (o as any).siteId || data.enquiries.find(e => e.id === o.enqRef)?.siteId); return sl ? <span className="font-normal text-g500"> — {sl}</span> : null; })()}</div>
                          {(() => { const saved = (o as any).customerTier as string; const t = saved || (() => { const ct = customerOfDoc(o, data.customers)?.tier; return ct || ''; })(); if (!t) return null; const cls = t === 'Gold' ? 'bg-amber-50 text-amber-700 border-amber-300' : t === 'Silver' ? 'bg-slate-100 text-slate-600 border-slate-300' : t === 'Bronze' ? 'bg-orange-50 text-orange-700 border-orange-300' : 'bg-g100 text-g500 border-g300'; return <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[9.5px] font-bold uppercase tracking-wide ${cls}`}>{t === 'Gold' && <Star size={8} className="fill-amber-500 stroke-amber-500" />}{t}</span>; })()}
                        </td>
                        <td className="px-[13px] py-[10px] align-top font-mono text-[11px] font-bold text-g700 [overflow-wrap:anywhere]">
                          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                            {o.poNo}
                            {o.poFileName && o.poFileName.startsWith('http') && (
                              <a href={o.poFileName} target="_blank" rel="noopener noreferrer" className="ml-1 text-red-mrt hover:text-red-900">
                                <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" /></svg>
                              </a>
                            )}
                            {o.poFileName && !o.poFileName.startsWith('http') && (
                              <button 
                                disabled={downloadingPOId === o.id}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDownloadPO(o.poFileName!, o.id, o.poNo);
                                }} 
                                className="ml-1 text-red-mrt hover:text-red-900 disabled:opacity-50 inline-flex items-center"
                              >
                                {downloadingPOId === o.id ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" /></svg>
                                )}
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="px-[13px] py-[10px] align-top text-right font-mono text-[12px] font-bold whitespace-nowrap">{formatINR(Math.round(grandTotal))}</td>
                        {/* <td className="px-[13px] py-[10px] align-top text-[11.5px] whitespace-nowrap">
                          {o.dlvDate ? (() => {
                            // Colour the due date only while the order is still open:
                            // red = past due, amber = within 7 days, green = safe.
                            const cls = dlvDateClass(o.dlvDate, o.status);
                            return <span className={cls.text} title={cls.title}>{fmtIST(new Date(o.dlvDate), 'dd-MMM-yyyy')}</span>;
                          })() : <span className="text-g600">--</span>}
                        </td> */}
                        {/* Punched At — date + time, plain, same as Enquiries. */}
                        <td className="px-[13px] py-[10px] align-top text-[11.5px] text-g600 whitespace-nowrap">
                          {(o as any).created_at ? fmtIST(new Date((o as any).created_at), 'dd MMM hh:mm a') : '--'}
                        </td>
                        <td className="px-[13px] py-[10px] align-top"><Badge status={o.status} /></td>
                        <td className="px-[13px] py-[10px] align-top" onClick={ev => ev.stopPropagation()}>
                          <div className="flex gap-1.5 flex-wrap">
                            {orderActions(o)}
                          </div>
                          {/* Doer name on its own line under the buttons */}
                          {o.authorizedPerson?.name && (
                            <div className="mt-1 text-[10px] font-mono text-g400 whitespace-nowrap">{o.authorizedPerson.name}</div>
                          )}
                          {/* // hide temporaryly to prevent unnecessary entries in google sheet otherwise its most useful button */}
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr className="bg-sW/[0.02] border-b-2 border-sW">
                          <td colSpan={canSeeEnqQuote ? 8 : 7} className="p-0">
                            <div className="p-[10px_16px]">
                              <div className="font-mono text-[8px] font-bold tracking-[2px] uppercase text-sW mb-[7px]">Order Line Items -- {o.id}</div>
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
                                  {o.items.map(i => {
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
                                      <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-mono text-right">{formatINR(i.agreedRate)}</td>
                                      <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-mono text-right">{i.gst}%</td>
                                      <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-mono font-bold text-right">{formatINR(i.total)}</td>
                                    </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                              <div className="flex justify-end pt-2 border-t border-g200 gap-5 items-center">
                                <span className="text-[12px] text-g600">Sub-Total: <strong className="text-blk font-bold font-mono">{formatINR(subTotal)}</strong></span>
                                <span className="text-[12px] text-g600">GST: <strong className="text-blk font-bold font-mono">{formatINR(Math.round(itemGst))}</strong></span>
                                <span className="text-[13px] text-red-mrt font-bold font-mono tracking-tight">Grand: {formatINR(Math.round(grandTotal))}</span>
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
      </div>
      <FloatingHorizontalScrollbar containerRef={tableScrollRef} />
      {sendModalOrder && (
        <SendEmailModal
          mode="order"
          doc={sendModalOrder}
          relatedQuote={data.quotes.find(q => q.id === sendModalOrder.quoteRef)}
          customer={customerOfDoc(sendModalOrder, data.customers)}
          settings={data.settings}
          defaultSignatory={data.signatories.find((s: any) => s.is_default)}
          onClose={() => setSendModalOrder(null)}
          onSent={() => setSendModalOrder(null)}
        />
      )}
    </div>
  );
}
