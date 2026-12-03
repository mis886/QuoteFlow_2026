import { useEffect, useState } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { Sidebar, useSidebarCollapse } from './Sidebar';
import { Topbar } from './Topbar';
import { DetailPanel } from './DetailPanel';
import { AttachmentModal } from './AttachmentModal';
import { AppTour } from './AppTour';
import { MilestoneConfetti } from './MilestoneConfetti';
import { SalesIdentityGate } from './SalesIdentityGate';
import { useAppStore, ENQ_QUOTE_PATHS } from '../store';
import { Loader2 } from 'lucide-react';

export function Layout() {
  const { loading, attachmentModal, closeAttachmentModal, isReadOnlyUser, canSeeEnqQuote, isBhiwandiOnly } = useAppStore();
  const { collapsed, setCollapsed } = useSidebarCollapse();
  const location = useLocation();
  // Phones (< md): the sidebar is a slide-in drawer opened from the Topbar's ☰,
  // closed again on any page change. Desktop never uses this state.
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  useEffect(() => { setMobileNavOpen(false); }, [location.pathname, location.search]);
  // Whole-app view-only mode is enforced here for every routed page in one
  // place — except New Dispatch Entry, which contains the one field
  // (LR, in Dispatch → Sent) that stays editable for this same read-only
  // login. That page locks down everything else about itself internally
  // instead (see NewDispatchEntry.tsx), so it's excluded from this blanket
  // lock rather than being doubly-locked.
  // 2026-12-01: also the Bhiwandi page — it is this login's (Kiran's) own
  // module. Who can act there comes only from canActBhiwandi /
  // canDeleteBhiwandi in lib/bhiwandiFlow.ts (no Delete for bhiwandi@).
  const onBhiwandiPage = location.pathname === '/bhiwandi' || location.pathname.startsWith('/bhiwandi/');
  const lockThisRoute = isReadOnlyUser && location.pathname !== '/dispatch/new' && !onBhiwandiPage;
  const blockedEnqQuote = !canSeeEnqQuote && ENQ_QUOTE_PATHS.some(
    p => location.pathname === p || location.pathname.startsWith(p + '/')
  );
  if (blockedEnqQuote) return <Navigate to="/" replace />;

  return (
    <div className="flex w-full h-screen overflow-hidden">
      <Sidebar collapsed={collapsed} onToggle={() => setCollapsed(c => !c)} mobileOpen={mobileNavOpen} onMobileClose={() => setMobileNavOpen(false)} />
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden bg-cream relative">
        <Topbar onOpenMenu={() => setMobileNavOpen(true)} />
        {isReadOnlyUser && !onBhiwandiPage && (
          <div className="shrink-0 bg-amber-50 border-b border-amber-200 text-amber-800 text-[11px] font-semibold px-4 py-1.5 text-center max-md:text-[12px] max-md:px-3 max-md:leading-snug max-md:break-words">
            View-only access — changes can't be saved here (except the LR document in Dispatch → Sent and the Bhiwandi steps)
          </div>
        )}
        <main className="flex-1 overflow-y-auto">
          <fieldset disabled={lockThisRoute} className="contents">
            <Outlet />
          </fieldset>
        </main>

        {loading && (
          <div className="absolute inset-0 bg-white/60 backdrop-blur-[1px] flex items-center justify-center z-[100] animate-in fade-in duration-200">
            <div className="flex flex-col items-center gap-3">
              <Loader2 className="w-8 h-8 text-blk opacity-20 animate-spin" />
              <div className="font-mono text-[9px] font-bold tracking-[3px] uppercase text-blk opacity-50">Synchronizing...</div>
            </div>
          </div>
        )}
      </div>
      <DetailPanel />
      <AttachmentModal
        entityType={attachmentModal.type as any}
        entityId={attachmentModal.id as any}
        isOpen={!!attachmentModal.type}
        onClose={closeAttachmentModal}
      />
      {/* Bhiwandi-only login: no app tour or milestone confetti (both are about other modules). */}
      {!isBhiwandiOnly && <AppTour />}
      {!isBhiwandiOnly && <MilestoneConfetti />}
      <SalesIdentityGate />
    </div>
  );
}
