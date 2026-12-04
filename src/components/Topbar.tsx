import { fmtIST } from '../lib/utils';
import React, { useEffect, useState } from 'react';
import { Search, RefreshCw, UserCircle2, X, LogOut, Menu } from 'lucide-react';
import { SlaNotificationBell } from './SlaNotificationBell';
import { GlobalSearchResults } from './GlobalSearchResults';
import { useLocation } from 'react-router-dom';
import { useAppStore, SALES_EMAIL } from '../store';
import { hasActiveToken } from '../lib/gmail';
import { WorkspaceSwitcher } from '../fms/components/WorkspaceSwitcher';

// Breadcrumb page name = the sidebar menu name of the route's first segment
// (2026-12-02: every route, not just a few — pages used to fall back to "Dashboard").
const PATH_TITLES: Record<string, string> = {
  '/': 'Dashboard',
  '/enquiries': 'Enquiries',
  '/quotes': 'Quotations',
  '/orders': 'Orders',
  '/stock-register': 'Stock Register',
  '/stock-summary': 'Stock Register',
  '/stock-movements': 'Stock Movements',
  '/dispatch': 'Dispatch',
  '/bhiwandi': 'Bhiwandi',
  '/followups': 'Follow-Ups',
  '/sampling': 'Sampling',
  '/customers': 'Customers',
  '/tickets': 'Tickets',
  '/analytics': 'Analytics',
  '/doer-kpi': 'Doer KPI',
  '/intelligence': 'Customer Intel',
  '/blueprint': 'System Plan',
  '/settings': 'Settings',
  '/history': 'History',
  '/fms': 'FMS',
};
// Known sub-pages get a suffix ("Orders / New", "Customers / Leads / New").
// Anything else after the first segment (ids etc.) is not shown.
const SUB_TITLES: Record<string, string> = { new: 'New', 'new-outward': 'New Outward', leads: 'Leads' };
function pageTitle(pathname: string): string {
  const [first, ...rest] = pathname.split('/').filter(Boolean);
  const base = PATH_TITLES['/' + (first ?? '')] ?? 'Dashboard';
  const subs = rest.map(s => SUB_TITLES[s]).filter(Boolean);
  return [base, ...subs].join(' / ');
}

// Browser tab title: "<Page> · EnqBoss" (FMS: "<FMS page> · FMS · EnqBoss"). Same page
// names as PATH_TITLES above. Known sub-pages get their own name; anything this doesn't
// know (an unknown route) keeps the default from index.html, as does the login screen
// (no Topbar there — the effect below puts the default back when Topbar unmounts).
export const DEFAULT_TAB_TITLE = 'EnqBoss — Himalaya Terpenes Pvt Ltd';
const SUB_PAGE_TABS: Record<string, string> = {
  'enquiries/new': 'New Enquiry',
  'quotes/new': 'New Quotation',
  'orders/new': 'New Order',
  'stock-movements/new': 'New Inward',
  'stock-movements/new-outward': 'New Outward',
  'dispatch/new': 'Dispatch Entry',
  'customers/new': 'New Customer',
  'customers/leads': 'Customer Leads',
  'customers/leads/new': 'New Lead',
  'sampling/new': 'New Sample',
};
// FMS sidebar names (FmsLayout.tsx); ':id' = any one segment.
const FMS_TABS: [RegExp, string][] = [
  [/^(dashboard)?$/, 'My dashboard'],
  [/^score$/, 'My score'],
  [/^tasks\/new$/, 'New task'],
  [/^tasks\/[^/]+$/, 'Task'],
  [/^workflows$/, 'Workflows'],
  [/^workflows\/new$/, 'New workflow'],
  [/^workflows\/[^/]+\/edit$/, 'Edit workflow'],
  [/^workflows\/[^/]+$/, 'Workflow'],
  [/^runs$/, 'Workflow runs'],
  [/^runs\/[^/]+$/, 'Workflow run'],
  [/^recurring$/, 'Recurring tasks'],
  [/^coordinator$/, 'Coordinator board'],
  [/^team$/, 'Team scores'],
  [/^team\/[^/]+$/, 'Team scores'],
  [/^admin\/users$/, 'People'],
  [/^admin\/users\/[^/]+$/, 'People'],
  [/^admin\/settings$/, 'Hours and holidays'],
];
export function tabTitle(pathname: string): string {
  const [first = '', ...rest] = pathname.split('/').filter(Boolean);
  if (first === 'fms') {
    const sub = rest.join('/');
    const hit = FMS_TABS.find(([re]) => re.test(sub));
    return hit ? `${hit[1]} · FMS · EnqBoss` : DEFAULT_TAB_TITLE;
  }
  const base = PATH_TITLES['/' + first];
  if (!base) return DEFAULT_TAB_TITLE;
  if (!rest.length) return `${base} · EnqBoss`;
  const sub = SUB_PAGE_TABS[[first, ...rest].join('/')];
  if (sub) return `${sub} · EnqBoss`;
  // Doer KPI person page (/doer-kpi/:key) → the parent name.
  if (first === 'doer-kpi' && rest.length === 1) return `${base} · EnqBoss`;
  return DEFAULT_TAB_TITLE;
}

export function Topbar({ onOpenMenu }: { onOpenMenu?: () => void }) {
  const location = useLocation();
  const { globalSearchQuery, setGlobalSearchQuery, syncGmailEnquiries, data, activeDoer, user, salesIdentity, setSalesIdentity, canSeeEnqQuote, isBhiwandiOnly } = useAppStore();
  const [isSyncing, setIsSyncing] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  // Phones: the search box is a 🔍 button that opens a full-width search row.
  const [phoneSearchOpen, setPhoneSearchOpen] = useState(false);
  const closePhoneSearch = () => { setPhoneSearchOpen(false); setSearchFocused(false); };

  const title = pageTitle(location.pathname);

  // Topbar is on every signed-in CRM and FMS page, so the tab title is set here once.
  useEffect(() => { document.title = tabTitle(location.pathname); }, [location.pathname]);
  useEffect(() => () => { document.title = DEFAULT_TAB_TITLE; }, []);

  const gmailEnabled = data.settings?.gmail_enabled ?? false;

  const handleSync = async () => {
    if (isSyncing) return;
    setIsSyncing(true);
    try { await syncGmailEnquiries(); } catch {}
    setIsSyncing(false);
  };

  const lastSync = data.settings?.gmail_last_sync
    ? fmtIST(new Date(data.settings.gmail_last_sync), 'hh:mm a')
    : null;

  return (
    <header className="h-[50px] bg-white border-b border-g200 flex items-center px-5 gap-2.5 shrink-0 max-md:px-2 max-md:gap-1.5 max-md:relative">
      {/* Phones: ☰ opens the sidebar drawer. */}
      <button type="button" onClick={onOpenMenu} aria-label="Open menu" title="Menu"
        className="md:hidden w-10 h-10 -ml-0.5 flex items-center justify-center rounded-[5px] text-blk hover:bg-g100 shrink-0">
        <Menu size={20} />
      </button>
      <div className="text-[13px] text-g500 max-md:min-w-0 max-md:truncate max-md:text-[15px]">
        <span className="max-md:hidden">Himalaya TerpenesEQ <span className="text-g300 mx-1">/</span> </span><strong className="text-blk font-semibold">{title}</strong>
      </div>

      {/* Bhiwandi-only login: no search, Gmail sync, FMS switch or bell — they all lead to other modules. */}
      {!isBhiwandiOnly && (<>
      {/* Phones: 🔍 button instead of the search box. */}
      <button type="button" onClick={() => setPhoneSearchOpen(true)} aria-label="Search" title="Search everywhere"
        className="md:hidden ml-auto w-10 h-10 flex items-center justify-center rounded-[5px] text-g600 hover:bg-g100 shrink-0">
        <Search size={18} />
      </button>
      {phoneSearchOpen && (
        <div className="md:hidden absolute inset-0 z-[80] bg-white flex items-center gap-1.5 px-2">
          <div className="relative flex-1 flex items-center gap-2 bg-g100 border border-g200 rounded-[5px] px-2.5 h-[40px] focus-within:bg-white focus-within:border-g400">
            <Search size={14} className="text-g400 shrink-0" />
            <input
              type="text"
              autoFocus
              placeholder="Search everywhere..."
              value={globalSearchQuery}
              onChange={(e) => setGlobalSearchQuery(e.target.value)}
              onFocus={() => setSearchFocused(true)}
              className="bg-transparent border-none outline-none font-sans text-[15px] text-blk w-full placeholder:text-g400"
            />
            {searchFocused && globalSearchQuery.trim() && (
              <GlobalSearchResults query={globalSearchQuery} onNavigate={() => { setGlobalSearchQuery(''); closePhoneSearch(); }} />
            )}
          </div>
          <button type="button" onClick={() => { setGlobalSearchQuery(''); closePhoneSearch(); }} aria-label="Close search"
            className="w-10 h-10 flex items-center justify-center rounded-[5px] text-g600 hover:bg-g100 shrink-0">
            <X size={20} />
          </button>
        </div>
      )}

      <div className="relative ml-auto flex items-center gap-2 bg-g100 border border-g200 rounded-[5px] px-2.5 h-[30px] w-[200px] transition-all focus-within:bg-white focus-within:border-g400 focus-within:ring-[3px] focus-within:ring-red-lt max-md:hidden">
        <Search size={12} className="text-g400 shrink-0" />
        <input
          type="text"
          placeholder="Search everywhere..."
          value={globalSearchQuery}
          onChange={(e) => setGlobalSearchQuery(e.target.value)}
          onFocus={() => setSearchFocused(true)}
          onBlur={() => setSearchFocused(false)}
          className="bg-transparent border-none outline-none font-sans text-[12.5px] text-blk w-full placeholder:text-g400"
        />
        {globalSearchQuery && (
          <button
            type="button"
            onClick={() => setGlobalSearchQuery('')}
            className="text-g400 hover:text-blk transition-colors shrink-0"
            title="Clear search"
          >
            <X size={11} />
          </button>
        )}
        {searchFocused && globalSearchQuery.trim() && (
          <GlobalSearchResults query={globalSearchQuery} onNavigate={() => { setGlobalSearchQuery(''); setSearchFocused(false); }} />
        )}
      </div>

      </>)}

      {/* Gmail sync pill — only shown when gmail is enabled */}
      {gmailEnabled && canSeeEnqQuote && !isBhiwandiOnly && (
        <button
          onClick={handleSync}
          disabled={isSyncing}
          title={lastSync ? `Last synced ${lastSync}` : 'Sync Gmail enquiries'}
          className={`h-[30px] flex items-center gap-1.5 px-2.5 rounded-[5px] border text-[11px] font-medium transition-colors disabled:opacity-60 max-md:hidden ${
            hasActiveToken()
              ? 'bg-green-50 border-green-200 text-green-700 hover:bg-green-100'
              : 'bg-g100 border-g200 text-g500 hover:bg-g200'
          }`}
        >
          <RefreshCw size={11} className={isSyncing ? 'animate-spin' : ''} />
          <span className="hidden sm:inline">{isSyncing ? 'Syncing…' : lastSync ? `Synced ${lastSync}` : 'Sync Gmail'}</span>
        </button>
      )}

      {/* Active doer — identity resolved automatically from login email */}
      {activeDoer && (
        <div
          title={`Signed in as ${activeDoer.display_name} (${activeDoer.role})`}
          className="h-[30px] flex items-center gap-1.5 px-2.5 rounded-[5px] border border-g200 bg-g100 text-[11px] font-medium text-g600 max-md:hidden"
        >
          <UserCircle2 size={13} className="text-red-mrt shrink-0" />
          <span className="hidden md:inline max-w-[120px] truncate">{activeDoer.display_name}</span>
        </div>
      )}

      {/* sales@ shared login — identity picked via PIN gate, since activeDoer
          can't resolve (two people share this one login). This persists
          across browser restarts (see store's salesIdentity/localStorage),
          so this button is the only way to deliberately re-prompt the PIN
          for a different person on this machine without signing out of
          Google entirely. */}
      {!activeDoer && salesIdentity && user?.email?.toLowerCase() === SALES_EMAIL && (
        <div
          title={`Signed in as ${salesIdentity}`}
          className="h-[30px] flex items-center gap-1 pl-2.5 pr-1.5 rounded-[5px] border border-g200 bg-g100 text-[11px] font-medium text-g600 max-md:hidden"
        >
          <UserCircle2 size={13} className="text-red-mrt shrink-0" />
          <span className="hidden md:inline max-w-[120px] truncate">{salesIdentity}</span>
          <button
            type="button"
            title="Sign out — you'll need your PIN again to continue as this person"
            onClick={() => {
              if (confirm(`Sign out ${salesIdentity}? You'll need to enter your PIN again to continue.`)) {
                setSalesIdentity(null);
              }
            }}
            className="ml-0.5 p-1 rounded text-g400 hover:text-red-mrt hover:bg-white transition-colors"
          >
            <LogOut size={12} />
          </button>
        </div>
      )}

      {!isBhiwandiOnly && <WorkspaceSwitcher />}

      {!isBhiwandiOnly && <SlaNotificationBell />}
    </header>
  );
}
