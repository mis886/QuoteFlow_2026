import React, { useState, useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { LayoutDashboard, FileText, FileSignature, ShoppingCart, Users, LineChart, Settings, Boxes, LogOut, Phone, Brain, ChevronRight, ChevronLeft, Gauge, FlaskConical, History, Truck, LifeBuoy, Warehouse, ArrowLeftRight, UserRoundCog } from 'lucide-react';
import { clearActivePerson, needsLoginPerson, personFor, useActivePerson } from '../lib/loginPerson';
import { cn } from '../lib/utils';
import { useAppStore } from '../store';
import { supabase } from '../lib/supabase';
import { canViewBhiwandi, countLateSteps } from '../lib/bhiwandiFlow';
import { useIsPhone } from '../hooks/useIsPhone';

export function useSidebarCollapse() {
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(location.pathname === '/followups');
  useEffect(() => {
    if (location.pathname === '/followups') setCollapsed(true);
  }, [location.pathname]);
  return { collapsed, setCollapsed };
}

export function Sidebar({ collapsed: collapsedSetting, onToggle, mobileOpen = false, onMobileClose }: {
  collapsed: boolean; onToggle: () => void;
  // Phones (< md): slide-in drawer state, owned by Layout (☰ in the Topbar opens it).
  mobileOpen?: boolean; onMobileClose?: () => void;
}) {
  const location = useLocation();
  // On a phone the drawer always shows full labels (never the 48px icon rail).
  const isPhone = useIsPhone();
  const collapsed = isPhone ? false : collapsedSetting;
  const { data, user, logout, isAdmin, canSeeEnqQuote, isBhiwandiOnly } = useAppStore();
  const [logoError, setLogoError] = useState(false);

  const [overdueSamplesCount, setOverdueSamplesCount] = useState(0);
  useEffect(() => {
    if (isBhiwandiOnly) return; // Sampling isn't shown to a Bhiwandi-only login.
    const today = new Date().toISOString().slice(0, 10);
    supabase
      .from('samples')
      .select('id', { count: 'exact', head: true })
      .lt('followup_due', today)
      .is('outcome', null)
      .then(({ count }) => { if (count) setOverdueSamplesCount(count); });
  }, [isBhiwandiOnly]);

  // Bhiwandi: number of DOs whose current step is late (refreshed on every page change + every 5 min).
  const showBhiwandi = isBhiwandiOnly || canViewBhiwandi(user?.email);
  const [bhiwandiLate, setBhiwandiLate] = useState(0);
  useEffect(() => {
    if (!showBhiwandi) return;
    let alive = true;
    const tick = () => { countLateSteps().then(n => { if (alive) setBhiwandiLate(n); }); };
    tick();
    const t = setInterval(tick, 5 * 60_000);
    return () => { alive = false; clearInterval(t); };
  }, [showBhiwandi, location.pathname]);

  const newEnqCount =data.enquiries.filter(e => e.status === 'New' || e.status === 'In Review').length;
  const sentQuotesCount = data.quotes.filter(q => q.status === 'Sent').length;
  const activeOrdersCount = data.orders.filter(o => o.status === 'Processing').length;

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const overdueFollowUpsCount = data.followups.filter(f => {
    const quote = data.quotes.find(q => q.id === f.quote_id);
    if (!quote || quote.status !== 'Sent') return false;
    return f.next_date && new Date(f.next_date) < today;
  }).length;

  const openTicketsCount = isAdmin
    ? data.tickets.filter(t => t.status === 'Open').length
    : data.tickets.filter(t => t.raisedByEmail?.toLowerCase() === user?.email?.toLowerCase() && t.status === 'Open').length;

  const isActive = (path: string) => location.pathname === path;

  const userInitials = user?.user_metadata?.full_name
    ? user.user_metadata.full_name.split(' ').map((n: string) => n[0]).join('').slice(0, 2).toUpperCase()
    : user?.email?.slice(0, 2).toUpperCase() || '??';

  // Shared login (bhiwandi@): the name picked on the PIN screen; "Switch user" goes back to it.
  const sharedLogin = needsLoginPerson(user?.email);
  const person = personFor(user?.email, useActivePerson());
  const userName = (sharedLogin && person?.name) || user?.user_metadata?.full_name || user?.email?.split('@')[0] || 'User';

  return (
    <>
    {/* Phones: dark see-through backdrop behind the open drawer; a tap closes it. */}
    {mobileOpen && <div className="md:hidden fixed inset-0 z-[90] bg-black/45" onClick={onMobileClose} aria-hidden="true" />}
    <aside
      // Phones: tapping any menu item closes the drawer (also on the page you're already on).
      onClick={e => { if (isPhone && (e.target as HTMLElement).closest('a')) onMobileClose?.(); }}
      className={cn(
      "bg-dark flex flex-col border-r border-white/5 transition-all duration-300 shrink-0 overflow-hidden h-full",
      collapsed ? "w-[48px] min-w-[48px]" : "w-[220px] min-w-[220px]",
      // Phones only (max-md): fixed slide-in drawer from the left, hidden until ☰ is tapped.
      "max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-[95] max-md:w-[272px] max-md:min-w-[272px] max-md:max-w-[85vw] max-md:shadow-2xl",
      mobileOpen ? "max-md:translate-x-0" : "max-md:-translate-x-full max-md:invisible"
    )}>
      {/* Header */}
      <div className={cn(
        "bg-white border-b border-g200 flex items-center shrink-0 overflow-hidden transition-all duration-300",
        collapsed ? "px-0 py-3.5 justify-center h-[57px]" : "px-4 py-3.5 gap-3 h-[57px]"
      )}>
        {collapsed ? (
          <span className="font-serif font-bold text-[13px] text-red-mrt tracking-wide">HT</span>
        ) : (
          <div className="flex flex-col justify-center min-w-0">
            {logoError ? (
              <span className="font-serif font-bold text-[15px] text-red-mrt tracking-tight whitespace-nowrap">Himalaya Terpenes Pvt Ltd</span>
            ) : (
              <img
                src="/mangla-logo.png"
                alt="Himalaya Terpenes Pvt Ltd"
                className="h-8"
                onError={() => setLogoError(true)}
              />
            )}
            <span className="font-mono text-[7.5px] font-bold tracking-[2px] uppercase text-g400 mt-0.5">EQ System v2.0</span>
          </div>
        )}
      </div>

      {/* Nav — a Bhiwandi-only login gets just the Bhiwandi item (docs/bhiwandi_only_login.md). */}
      {isBhiwandiOnly ? (
      <div className="flex-1 py-3 overflow-y-auto overflow-x-hidden">
        <div className={cn("mb-4", collapsed && "mt-1")}>
          <NavItem to="/bhiwandi" icon={<Warehouse size={15} />} label="Bhiwandi" active={isActive('/bhiwandi')} collapsed={collapsed}
            badge={bhiwandiLate > 0 ? { text: bhiwandiLate.toString(), className: 'bg-red-mrt' } : undefined} />
        </div>
      </div>
      ) : (
      <div className="flex-1 py-3 overflow-y-auto overflow-x-hidden">
        {/* Section label — hidden when collapsed */}
        {!collapsed && (
          <div className="font-mono text-[8px] font-bold tracking-[2.5px] uppercase text-white/20 px-2.5 mb-1">Main</div>
        )}
        <div className={cn("mb-4", collapsed && "mt-1")}>
          <NavItem to="/" icon={<LayoutDashboard size={15} />} label="Dashboard" active={isActive('/')} collapsed={collapsed} dataTour="nav-dashboard" />
          {canSeeEnqQuote && (
            <>
              <NavItem to="/enquiries" icon={<FileText size={15} />} label="Enquiries" active={isActive('/enquiries')} collapsed={collapsed}
                badge={newEnqCount > 0 ? { text: newEnqCount.toString(), className: 'bg-red-mrt' } : undefined} dataTour="nav-enquiries" />
              <NavItem to="/quotes" icon={<FileSignature size={15} />} label="Quotations" active={isActive('/quotes')} collapsed={collapsed}
                badge={sentQuotesCount > 0 ? { text: sentQuotesCount.toString(), className: 'bg-sR' } : undefined} dataTour="nav-quotations" />
            </>
          )}
          <NavItem to="/orders" icon={<ShoppingCart size={15} />} label="Orders" active={isActive('/orders')} collapsed={collapsed}
            badge={activeOrdersCount > 0 ? { text: activeOrdersCount.toString(), className: 'bg-sW' } : undefined} dataTour="nav-orders" />
          <NavItem to="/stock-register" icon={<Warehouse size={15} />} label="Stock Register" active={isActive('/stock-register')} collapsed={collapsed} dataTour="nav-stock-register" />
          <NavItem to="/stock-movements" icon={<ArrowLeftRight size={15} />} label="Stock Movements" active={isActive('/stock-movements')} collapsed={collapsed} dataTour="nav-stock-movements" />
          <NavItem to="/dispatch" icon={<Truck size={15} />} label="Dispatch" active={isActive('/dispatch')} collapsed={collapsed} dataTour="nav-dispatch" />
          {showBhiwandi && <NavItem to="/bhiwandi" icon={<Warehouse size={15} />} label="Bhiwandi" active={isActive('/bhiwandi')} collapsed={collapsed}
            badge={bhiwandiLate > 0 ? { text: bhiwandiLate.toString(), className: 'bg-red-mrt' } : undefined} />}
          {canSeeEnqQuote && <NavItem to="/followups" icon={<Phone size={15} />} label="Follow-Ups" active={isActive('/followups')} collapsed={collapsed}
            badge={overdueFollowUpsCount > 0 ? { text: overdueFollowUpsCount.toString(), className: 'bg-red-mrt' } : undefined} dataTour="nav-followups" />}
          <NavItem to="/sampling" icon={<FlaskConical size={15} />} label="Sampling" active={isActive('/sampling')} collapsed={collapsed}
            badge={overdueSamplesCount > 0 ? { text: overdueSamplesCount.toString(), className: 'bg-amber-500' } : undefined} />
          <NavItem to="/customers" icon={<Users size={15} />} label="Customers" active={isActive('/customers')} collapsed={collapsed} dataTour="nav-customers" />
          <NavItem to="/tickets" icon={<LifeBuoy size={15} />} label="Tickets" active={isActive('/tickets')} collapsed={collapsed}
            badge={openTicketsCount > 0 ? { text: openTicketsCount.toString(), className: 'bg-red-mrt' } : undefined} />
        </div>

        {!collapsed && (
          <div className="font-mono text-[8px] font-bold tracking-[2.5px] uppercase text-white/20 px-2.5 mb-1">Insights</div>
        )}
        {collapsed && <div className="mx-2 h-px bg-white/10 mb-2" />}
        <div className="mb-4">
          {canSeeEnqQuote && <NavItem to="/analytics" icon={<LineChart size={15} />} label="Analytics" active={isActive('/analytics')} collapsed={collapsed} dataTour="nav-analytics" />}
          <NavItem to="/doer-kpi" icon={<Gauge size={15} />} label="Doer KPI" active={isActive('/doer-kpi')} collapsed={collapsed} />
          <NavItem to="/intelligence" icon={<Brain size={15} />} label="Customer Intel" active={isActive('/intelligence')} collapsed={collapsed} />
          <NavItem to="/blueprint" icon={<Boxes size={15} />} label="System Plan" active={isActive('/blueprint')} collapsed={collapsed} />
          <NavItem to="/settings" icon={<Settings size={15} />} label="Settings" active={isActive('/settings')} collapsed={collapsed} />
          <NavItem to="/history" icon={<History size={15} />} label="History" active={isActive('/history')} collapsed={collapsed} />
        </div>
      </div>
      )}

      {/* Footer */}
      <div className={cn(
        "border-t border-white/5 flex flex-col shrink-0 transition-all duration-300",
        collapsed ? "p-2 items-center gap-2" : "p-3 gap-3"
      )}>
        {collapsed ? (
          <>
            <div className="w-8 h-8 rounded-full bg-red-mrt flex items-center justify-center font-mono text-[10px] font-bold text-white shrink-0" title={userName}>
              {userInitials}
            </div>
            {sharedLogin && (
              <button type="button" onClick={clearActivePerson} title={`Switch user (now: ${person?.name ?? '—'})`}
                className="w-8 h-8 flex items-center justify-center rounded-[5px] text-white/40 hover:bg-white/5 hover:text-white/80 transition-colors">
                <UserRoundCog size={14} strokeWidth={2} />
              </button>
            )}
            <button
              type="button"
              onClick={() => { if (confirm('Logout from Himalaya TerpenesEQ?')) logout(); }}
              title="Sign Out"
              className="w-8 h-8 flex items-center justify-center rounded-[5px] text-white/40 hover:bg-white/5 hover:text-white/80 transition-colors"
            >
              <LogOut size={14} strokeWidth={2} />
            </button>
          </>
        ) : (
          <>
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-full bg-red-mrt flex items-center justify-center font-mono text-[10px] font-bold text-white shrink-0">
                {userInitials}
              </div>
              <div className="min-w-0">
                <div className="text-xs text-white/80 font-medium truncate">{userName}</div>
                <div className="text-[10px] text-white/20 truncate">{user?.email}</div>
              </div>
            </div>
            {sharedLogin && (
              <button type="button" onClick={clearActivePerson}
                className="flex items-center gap-2 px-2.5 py-2 rounded-[5px] text-[12px] text-white/40 hover:bg-white/5 hover:text-white/80 transition-colors max-md:py-3">
                <UserRoundCog size={14} strokeWidth={2} />
                <span>Switch user</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => { if (confirm('Logout from Himalaya TerpenesEQ?')) logout(); }}
              className="flex items-center gap-2 px-2.5 py-2 rounded-[5px] text-[12px] text-white/40 hover:bg-white/5 hover:text-white/80 transition-colors"
            >
              <LogOut size={14} strokeWidth={2} />
              <span>Sign Out</span>
            </button>
          </>
        )}

        {/* Collapse toggle at bottom of rail (desktop only — phones use the drawer) */}
        <button
          onClick={onToggle}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className="w-8 h-8 flex items-center justify-center rounded-[5px] text-white/30 hover:bg-white/5 hover:text-white/70 transition-colors max-md:hidden"
        >
          {collapsed ? <ChevronRight size={13} /> : <ChevronLeft size={13} />}
        </button>
      </div>
    </aside>
    </>
  );
}

function NavItem({
  to, icon, label, active, collapsed, badge, dataTour,
}: {
  to: string;
  icon: React.ReactNode;
  label: string;
  active: boolean;
  collapsed: boolean;
  badge?: { text: string; className?: string };
  dataTour?: string;
}) {
  return (
    <Link
      to={to}
      data-tour={dataTour}
      title={collapsed ? label : undefined}
      className={cn(
        "flex items-center gap-2.5 py-2 rounded-[5px] text-[13px] transition-colors relative mb-px group overflow-hidden max-md:py-[11px] max-md:text-[14px]",
        collapsed ? "justify-center px-0 mx-2" : "px-2.5 mx-0",
        active ? "bg-red-mrt/15 text-white" : "text-white/40 hover:bg-white/5 hover:text-white/80"
      )}
    >
      {active && <div className="absolute left-0 top-2 bottom-2 w-[3px] bg-red-mrt rounded-r-sm" />}
      <div className="relative shrink-0 [&>svg]:stroke-[1.7px]">
        {icon}
        {/* Dot badge in collapsed mode */}
        {collapsed && badge && (
          <span className={cn("absolute -top-1 -right-1 w-[14px] h-[14px] flex items-center justify-center rounded-full text-white font-mono text-[7px] font-bold", badge.className)}>
            {badge.text}
          </span>
        )}
      </div>
      {!collapsed && <span className="truncate">{label}</span>}
      {!collapsed && badge && (
        <span className={cn("ml-auto text-white font-mono text-[9px] font-bold px-1.5 py-px rounded-full min-w-[18px] text-center shrink-0", badge.className)}>
          {badge.text}
        </span>
      )}
    </Link>
  );
}
