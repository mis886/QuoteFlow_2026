import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { AppSettings, MergeResult, Customer, Site, Contact, DataStore, Enquiry, Order, OrderItem, Quote, FollowUp, FollowUpLog, AuthorizedSignatory, CompanyUnit, BankAccount, PipelineStage, PipelineOutcome, TeamMember, DoerRole, EnqStatus, DispatchEntry, DispatchFulfillmentType, Ticket, TicketNoteImage } from '../lib/types';
import { supabase, signOut, getSettings, APP_SETTINGS_COLUMNS } from '../lib/supabase';
import { fetchAllRows } from '../lib/fetchAll';
import { uploadToS3 } from '../lib/s3';
import { fetchLabelledEmails, fetchEmailAttachments } from '../lib/gmail';
import { setDoerPasswordRpc } from '../lib/doerAuth';
import { DispatchFormDetails, withDispatchFormDetails, calculateAgeHours, generateId, setIdFloors, canSendToDispatch, canDeleteRecords, isOrderStatusLocked, isLockedStatusChangeAllowed, isFullyDispatched, customerIdForSave, CONTACT_SLOTS, lockedOrderBlockedFields, orderLeavesDispatch, isOrderViewOnly, ORDER_VIEW_ONLY_MSG, ADVANCE_PAY, dispatchOrderView, hasClosedQty, DISPATCH_ONLY_STATUSES, DISPATCH_ONLY_STATUS_MSG, CANCEL_CLOSE_FIELDS, ORDER_CANCELLED, SHORT_CLOSED, canCancelCloseOrder, canReopenOrder, DO_EXISTS_CANCEL_MSG, DO_EXISTS_CLOSE_MSG, BALANCE_CLOSED_QTY_MSG, orderBalanceClosed, lowersEntryQty, canEditDispatchOrderCopy, DISPATCH_COPY_LOCKED_MSG, DispatchCopyChanges, orderFormTotals, sameJsonContent } from '../lib/utils';

// Minimal self-contained error toast for store-level refusals, so a blocked
// write is visible even from a caller that doesn't surface the error.
// (2026-11-19: moved to src/lib/flashToast.ts so pages can use it too.)
import { flashErrorToast } from '../lib/flashToast';
import { logActivity } from '../lib/activityLog';
import { clearActivePerson } from '../lib/loginPerson';
import { orderCompleteStatusInDb, orderDeliveredButPendingInDb, cancelCloseStateInDb } from '../lib/dispatchEntrySteps';
import { canMarkDeliveredManually, MANUAL_DELIVERED_ONLY_MSG } from '../lib/manualDelivered';
import { AUTO_DELIVERED_FROM_STATUSES, SHORT_CLOSED_LOG_NOTE } from '../lib/dispatchFlow';
import { writeOrderUpdate } from '../lib/orderStatusWrite';
import { User } from '@supabase/supabase-js';

// opts.adminOverride: set by the UI after an admin confirms changing the
// status of a locked (sent-to-Dispatch) order; ignored for non-admins.
// opts.fullyDispatchedInDb (2026-11-18, auto Delivered only): the caller just
// checked in the database that nothing is left to dispatch — used for the
// status lock instead of this screen's copy, which may not have the newest
// entry yet. opts.logNote: added to the History Log label.
// opts.onlyIfStatusIn (2026-11-18, auto Delivered only): write only while the
// order's status is still one of these (writeOrderUpdate) — otherwise nothing
// is changed or logged and updateOrder returns false.
// opts.step11Undone (2026-11-18, revertOrderDeliveredAfterStep11Undo only):
// lets Delivered → Order Confirmed through the status lock.
// fromOrderForm (2026-11-19): a save from the order form (NewOrder) — its status
// change passes the status lock for every login except the view-only ones.
// autoDelivered (2026-11-19): set ONLY by autoMarkOrderDeliveredFromDispatch —
// the automatic Delivered from Dispatch, which the manual-Delivered guard in
// updateOrder must never block.
// pendingAgain (2026-11-23): set ONLY by revertOrderDeliveredIfPendingAgain —
// lets Delivered → Order Confirmed through the status lock and the view-only
// OC guard (accounts@ editing an entry's qty is what triggers it).
// dispatchCancelClose (2026-12-21, TKT-2026-034): set ONLY by
// cancelOrderFromDispatch / closeBalanceFromDispatch / reopenOrderFromDispatch
// and the automatic Short Closed mark — the one way into or out of 'Order
// Cancelled' / 'Short Closed' and the only writer of the cancel/close columns.
// Passes the status lock and the view-only guard (accounts@ may Cancel / Close).
type UpdateOrderOpts = { adminOverride?: boolean; fullyDispatchedInDb?: boolean; logNote?: string; onlyIfStatusIn?: readonly string[]; step11Undone?: boolean; fromOrderForm?: boolean; autoDelivered?: boolean; pendingAgain?: boolean; dispatchCancelClose?: boolean };
export const AUTO_DELIVERED_LOG_NOTE = 'Auto-marked Delivered from Dispatch (fully dispatched, Step 11 done for every round)';
export const AUTO_DELIVERED_SAFETY_LOG_NOTE = 'Auto-marked Delivered from Dispatch (safety check)';
// 2026-11-18: the only ticket fields that can change after it is submitted
// (admins resolving it). See updateTicket.
export const TICKET_RESOLVER_FIELDS = ['status', 'resolutionNote', 'resolvedBy'] as const;
export type TicketResolverUpdate = Partial<Pick<Ticket, (typeof TICKET_RESOLVER_FIELDS)[number]>>;
export const STEP11_UNDO_LOG_NOTE = 'Moved back to Order Confirmed — Step 11 undone in Dispatch';
export const PENDING_AGAIN_LOG_NOTE = 'Moved back to Order Confirmed — barrels pending again in Dispatch';
// 2026-11-18: an admin picking "Delivered" by hand in a status dropdown.
export const manualDeliveredLogNote = (who: string) => `Manually marked Delivered by ${who}`;

// Separate, purpose-specific mapping for the Authorized Signatory panel
// (NewEnquiry/NewQuote/NewOrder) — deliberately NOT reused from/merged into
// the activeDoer resolution below, which is live-looked-up against
// data.roster for generic KPI "doer" attribution, unrelated to who a
// document's signatory should be.
// Names here match authorized_signatories rows as they actually exist in
// Supabase today (confirmed live, not guessed) — e.g. "Chaudhari" not
// "Chaudhary", "Agrawal" not "Agarwal". sales@ is intentionally absent: it
// resolves via the PIN-gated name picker (see resolveSalesIdentity /
// SalesIdentityGate) instead of a static mapping, since one login covers
// two different people.
const EMAIL_TO_SIGNATORY: Record<string, { name: string; preferSignatoryId?: string }> = {
  'accounts@himalayaterpene.com': { name: 'Saidas Chaudhari' },
  'anil@himalayaterpene.com':     { name: 'Anil Agarwal' },
  'mis@himalayaterpene.com':      { name: 'Mansi' },
  // Two authorized_signatories rows are both named "Samata Yadav" (Billing
  // Executive/+919987682255 and CRM/+918657000610) — preferSignatoryId pins
  // mum@ to the confirmed-correct one (Billing Executive) by id, since a
  // plain name match can't disambiguate between them.
  'mum@himalayaterpene.com':      { name: 'Samata Yadav', preferSignatoryId: 'sig-1782203400891' },
  'pc@himalayaterpene.com':       { name: 'Omkar' },
  'shishir@himalayaterpene.com':  { name: 'Shishir Agrawal' },
};

export interface ResolvedSignatoryInfo {
  name: string;
  designation: string;
  phone: string;
}

// 'resolved'   — a name is known (either from EMAIL_TO_SIGNATORY, or from the
//                sales@ PIN picker) and matched/attempted against
//                authorized_signatories.
// 'unmapped'   — the logged-in email has no signatory mapping at all (not one
//                of EMAIL_TO_SIGNATORY's entries, and not sales@).
// 'needs-picker' — logged in as sales@himalayaterpene.com but this session
//                hasn't picked+verified Nimisha Pawar / Ruby yet.
export type SignatoryResolution =
  | ({ status: 'resolved' } & ResolvedSignatoryInfo)
  | { status: 'unmapped' }
  | { status: 'needs-picker' };

export const SALES_EMAIL = 'sales@himalayaterpene.com';
// The one login the whole app is locked to view-only for (see isReadOnlyUser
// below) — everything except the LR document field in Dispatch → Sent
// (NewDispatchEntry.tsx), which stays editable for exactly this login.
export const BHIWANDI_EMAIL = 'bhiwandi@himalayaterpene.com';
// Tickets module admins — see the Ticket Resolver view in src/pages/Tickets.tsx.
// Compared against the logged-in Supabase Auth email (user?.email?.toLowerCase()),
// NOT the self-picked "doer" identity used for KPI attribution elsewhere.
export const ADMIN_EMAILS = ['mis@himalayaterpene.com', 'shishir@himalayaterpene.com', 'anil@himalayaterpene.com'];
// 2026-12-23 (user): who can add / change / remove a lot's COA in Stock Summary (canUploadCoa).
// Screen-only rule, no RLS.
export const COA_UPLOAD_EMAILS = [...ADMIN_EMAILS, 'mum@himalayaterpene.com', 'accounts@himalayaterpene.com'];
// Who sees Customer Intel's Product Dashboard + Customer Dashboard (Tally sales).
// Must match the RLS on tally_sales / customer_name_map / product_name_map — change both together.
export const DASHBOARD_EMAILS = ['mis@himalayaterpene.com'];
// Logins that don't get the Enquiries and Quotations modules (canSeeEnqQuote).
export const NO_ENQ_QUOTE_EMAILS = ['mum@himalayaterpene.com', 'accounts@himalayaterpene.com'];
export const ENQ_QUOTE_PATHS = ['/enquiries', '/quotes', '/followups', '/analytics'];
// 2026-12-03: logins that see ONLY the Bhiwandi module (isBhiwandiOnly). Every
// other path redirects to BHIWANDI_PATH (App.tsx AuthWrapper); Sidebar/Topbar
// hide everything else. Screen-only, no RLS change. See docs/bhiwandi_only_login.md.
export const BHIWANDI_ONLY_EMAILS = ['bhiwandi@himalayaterpene.com'];
export const BHIWANDI_PATH = '/bhiwandi';
export const SALES_SIGNATORY_NAMES = ['Nimisha Pawar', 'Ruby'] as const;
export type SalesSignatoryName = typeof SALES_SIGNATORY_NAMES[number];

// Case-insensitive name match against the live authorized_signatories list,
// preferring a specific row by id when the name alone is ambiguous (see
// EMAIL_TO_SIGNATORY's mum@ entry). Returns name-only (blank
// designation/phone) rather than null when the mapped name has no matching
// row yet — the signatory should still resolve, just without invented data,
// per the "don't fabricate designation/phone" requirement.
function resolveSignatoryByName(
  name: string,
  signatories: AuthorizedSignatory[],
  preferId?: string,
): ResolvedSignatoryInfo {
  const key = name.trim().toLowerCase();
  const matches = signatories.filter(s => s.name.trim().toLowerCase() === key);
  const match = (preferId && matches.find(s => s.id === preferId)) || matches[0];
  return { name, designation: match?.designation ?? '', phone: match?.phone ?? '' };
}

// The person identified after login (one Google login may be shared by several
// doers). Their display_name is what gets stamped on records this session.
export interface ActiveDoer {
  email: string;
  display_name: string;
  role: DoerRole;
}

// 2026-12-25: the opening load (sign-in check + all lists) gets this long before the
// "Authorized Access Only" spinner gives way to an error with a Retry button.
export const STARTUP_TIMEOUT_MS = 45_000;
export type StartupError = 'timeout' | 'failed';
// 2026-12-25: coming back to the tab reloads every list only if the last full load is older than this.
export const TAB_RETURN_RELOAD_MS = 10 * 60_000;

// A read that failed because the server or network did (statement timeout = 57014, a 5xx,
// no connection) — not an RLS / permission answer, which some logins get by design.
function isServerOrNetworkError(e: any): boolean {
  if (!e) return false;
  if (e.code === '57014') return true;
  return /fetch|network|timeout|timed out|gateway|unavailable|internal server/i.test(`${e.message || ''} ${e.details || ''}`);
}

interface AppContextType {
  data: DataStore;
  loading: boolean;
  /** 2026-12-25: the first load after opening the app hung or failed — App.tsx shows an error + Retry. */
  startupError: StartupError | null;
  user: User | null;
  authError: string | null;
  addEnquiry: (enquiry: Enquiry) => Promise<void>;
  updateEnquiry: (id: string, updates: Partial<Enquiry>) => Promise<void>;
  deleteEnquiry: (id: string) => Promise<void>;
  addQuote: (quote: Quote) => Promise<void>;
  updateQuote: (id: string, updates: Partial<Quote>) => Promise<void>;
  deleteQuote: (id: string) => Promise<void>;
  addOrder: (order: Order) => Promise<void>;
  // opts.adminOverride: set by the UI after an admin confirms changing the
  // status of a locked (sent-to-Dispatch) order; ignored for non-admins.
  // Resolves true if the order was written (false only for a conditional
  // write — opts.onlyIfStatusIn — that matched no row).
  updateOrder: (id: string, updates: Partial<Order>, opts?: UpdateOrderOpts) => Promise<boolean>;
  // 2026-11-18: status → Delivered (what the removed COMPLETE button did).
  // Used by the automatic mark from Dispatch.
  // opts.logNote: e.g. manualDeliveredLogNote(stampName()) from a dropdown.
  markOrderDelivered: (id: string, opts?: { adminOverride?: boolean; logNote?: string }) => Promise<boolean>;
  // 2026-11-18: Step 11 undone → Delivered order back to Order Confirmed
  // (conditional; true = this call moved it).
  revertOrderDeliveredAfterStep11Undo: (orderId: string) => Promise<boolean>;
  // 2026-11-23: an AUTO-Delivered order with barrels left again (entry qty
  // lowered / entry deleted) → back to Order Confirmed (conditional; true =
  // this call moved it). See orderDeliveredButPendingInDb.
  revertOrderDeliveredIfPendingAgain: (orderId: string) => Promise<boolean>;
  // 2026-11-18: after a Step 11 completes, and the Dispatch page's safety
  // check — marks the order Delivered if its whole dispatch is finished
  // (orderDispatchCompleteInDb). true = this call marked it.
  autoMarkOrderDeliveredFromDispatch: (orderId: string, logNote?: string) => Promise<boolean>;
  // 2026-12-21 (TKT-2026-034): Dispatch drawer's Cancel Order / Close Balance
  // Order (accounts@ / mis@ / shishir@) and the Cancelled / Closed tabs' Reopen
  // (mis@ / shishir@). Throw with the refusal.
  cancelOrderFromDispatch: (orderId: string, reason: string) => Promise<void>;
  closeBalanceFromDispatch: (orderId: string, reason: string) => Promise<{ closed: Record<string, number> }>;
  reopenOrderFromDispatch: (orderId: string) => Promise<void>;
  deleteOrder: (id: string) => Promise<void>;
  ensureSoNumbers: (orderIds: string[]) => Promise<void>;
  sendOrderToDispatch: (orderId: string) => Promise<string | null>;
  saveDispatchFormDetails: (orderId: string, changes: DispatchFormDetails) => Promise<void>;
  // Dispatch drawer's Edit popup (mis@ / shishir@ / mum@): Dispatch's copy only.
  // openedSnapshot = the copy the popup opened with. Throws with the refusal.
  saveDispatchOrderCopy: (orderId: string, openedSnapshot: Partial<Order>, changes: DispatchCopyChanges) => Promise<void>;
  // Dispatch (Order → Dispatch phase) — see src/pages/Dispatch.tsx. `type`
  // picks Self Pickup or Delivery for the new entry.
  addDispatchEntry: (orderId: string, type: DispatchFulfillmentType, extra?: Partial<DispatchEntry>) => Promise<DispatchEntry>;
  updateDispatchEntry: (id: string, updates: Partial<DispatchEntry>) => Promise<void>;
  deleteDispatchEntry: (id: string) => Promise<{ deletedSteps: any[]; restartStep?: number; deletedDoIds: string[] }>;
  markDispatchEmailSent: (id: string) => Promise<void>;
  markDispatchDocsSentWhatsApp: (id: string, at?: string) => Promise<string | null>;
  clearDispatchDocsSentWhatsApp: (id: string) => Promise<boolean>;
  markDispatchBhiwandiEmailSent: (id: string) => Promise<void>;
  setDispatchBhiwandiInvoiceYes: (id: string, yes: boolean, by: string | null) => Promise<boolean>;
  addCustomer: (customer: Customer) => Promise<Customer>;
  updateCustomer: (id: string, updates: Partial<Customer>) => Promise<void>;
  deleteCustomer: (id: string) => Promise<void>;
  deleteLead: (id: string) => Promise<void>;
  promoteLead: (id: string, fields: Partial<Customer>) => Promise<Customer>;
  mergeLeadIntoCustomer: (leadId: string, targetId: string) => Promise<MergeResult>;
  removeOrderFromDispatch: (orderId: string) => Promise<{ deletedSteps: any[]; deletedDoIds: string[] }>;
  addFollowUpLog: (quoteId: string, log: FollowUpLog, nextDate?: string | null, nextTime?: string | null, owner?: string, stageOverride?: string | null) => Promise<void>;
  addFollowUpLogBulk: (quoteIds: string[], log: FollowUpLog, nextDate?: string | null, nextTime?: string | null) => Promise<void>;
  closeFollowUp: (quoteId: string, outcome?: PipelineOutcome) => Promise<void>;
  reopenFollowUp: (quoteId: string) => Promise<void>;
  setFollowUpStage: (quoteId: string, stage: PipelineStage, outcome?: PipelineOutcome | null) => Promise<void>;
  addSignatory: (sig: AuthorizedSignatory) => Promise<void>;
  updateSignatory: (id: string, updates: Partial<AuthorizedSignatory>) => Promise<void>;
  deleteSignatory: (id: string) => Promise<void>;
  addUnit: (u: CompanyUnit) => Promise<void>;
  updateUnit: (id: string, updates: Partial<CompanyUnit>) => Promise<void>;
  deleteUnit: (id: string) => Promise<void>;
  addBankAccount: (b: BankAccount) => Promise<void>;
  updateBankAccount: (id: string, updates: Partial<BankAccount>) => Promise<void>;
  deleteBankAccount: (id: string) => Promise<void>;
  addTeamMember: (m: TeamMember) => Promise<void>;
  updateTeamMember: (email: string, role: DoerRole, displayName: string, updates: Partial<TeamMember>) => Promise<void>;
  deleteTeamMember: (email: string, role: DoerRole, displayName: string) => Promise<void>;
  setDoerPassword: (email: string, role: DoerRole, displayName: string, password: string) => Promise<void>;
  // Tickets (internal issue-tracking) — see src/pages/Tickets.tsx.
  addTicket: (t: Ticket) => Promise<void>;
  // 2026-11-18: resolver fields only — a ticket's content is never editable.
  updateTicket: (id: string, updates: TicketResolverUpdate) => Promise<void>;
  // 2026-12-03: add images to a ticket's note section (raiser or admin; add-only).
  addTicketNoteImages: (id: string, files: File[]) => Promise<void>;
  // Whether the logged-in Supabase Auth email is one of ADMIN_EMAILS.
  isAdmin: boolean;
  // Add / change / remove a lot's COA in Stock Summary: COA_UPLOAD_EMAILS.
  canUploadCoa: boolean;
  // Whole-app view-only mode: true only for BHIWANDI_EMAIL. Layout.tsx and
  // ProductionLayout.tsx use this to disable every form control app-wide,
  // except the LR document field in Dispatch → Sent, which handles its own
  // carve-out locally (see NewDispatchEntry.tsx).
  isReadOnlyUser: boolean;
  canSeeEnqQuote: boolean;
  // True only for BHIWANDI_ONLY_EMAILS: the app shows just the Bhiwandi page.
  isBhiwandiOnly: boolean;
  // True only for DASHBOARD_EMAILS: Customer Intel's Product / Customer Dashboard tabs.
  canSeeDashboards: boolean;
  roleForDoer: (nameOrEmail?: string | null) => DoerRole[];
  // Active doer (post-login identity on a possibly-shared Google login).
  activeDoer: ActiveDoer | null;
  setActiveDoer: (d: ActiveDoer | null) => void;
  clearActiveDoer: () => void;
  // The name to stamp on records this session: active doer's name, else email.
  stampName: () => string;
  // Locked Authorized Signatory for NewEnquiry/NewQuote/NewOrder, resolved
  // from the logged-in email (see EMAIL_TO_SIGNATORY / SignatoryResolution).
  resolvedSignatory: SignatoryResolution;
  // sales@'s PIN-picked identity this session (Nimisha Pawar / Ruby, or null
  // before picked) — set by SalesIdentityGate once the PIN is verified.
  salesIdentity: SalesSignatoryName | null;
  setSalesIdentity: (name: SalesSignatoryName | null) => void;
  globalSearchQuery: string;
  setGlobalSearchQuery: (query: string) => void;
  detailPanel: { type: 'enquiry' | 'quote' | 'order' | 'ticket' | null, id: string | null, dispatchView?: boolean };
  openDetailPanel: (type: 'enquiry' | 'quote' | 'order' | 'ticket', id: string, opts?: { dispatchView?: boolean }) => void;
  closeDetailPanel: () => void;
  attachmentModal: { type: 'enquiry' | 'quote' | 'order' | null, id: string | null };
  openAttachmentModal: (type: 'enquiry' | 'quote' | 'order', id: string) => void;
  closeAttachmentModal: () => void;
  /** Resolves false when a list failed on the server / network. */
  refreshData: () => Promise<boolean>;
  syncGmailEnquiries: () => Promise<void>;
  logout: () => Promise<void>;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

// Every value of one column, for the id retry below and the next SO number.
async function allColumnValues(table: string, column: string): Promise<string[]> {
  const { data } = await fetchAllRows(() => supabase.from(table).select(column).order(column));
  return data.map((r: any) => r[column]);
}

// 2026-12-19: id_counters → generateId's floors (numbers only go up, see utils.ts).
// A failed read just leaves the old floors; the DB trigger still refuses a reused number.
async function refreshIdFloors(): Promise<void> {
  const { data, error } = await supabase.from('id_counters').select('series, last_no');
  if (!error && data) setIdFloors(data as { series: string; last_no: number }[]);
}

// generateId() computes "next" as (max existing number + 1) from whatever's
// in local React state — if two tabs/people insert within the same window,
// before either's state has refreshed with the other's save, they compute
// the identical ID and race. quotes/enquiries/orders have `id` as PRIMARY
// KEY so a collision errors loudly; customers.customer_id now has a unique
// constraint too (added directly in Supabase), so it errors instead of
// silently duplicating. This retries on that specific error by re-fetching
// IDs fresh from the DB (not stale local state) and regenerating, so a
// collision self-heals instead of failing the user's save.
async function insertWithIdRetry<T extends { id: string }>(
  table: string,
  record: T,
  mapToDB: (r: T) => any,
  idPrefix: string,
  fetchExistingIds: () => Promise<string[]>,
  maxAttempts = 3,
): Promise<{ error: any; finalRecord: T }> {
  let current = record;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const { error } = await supabase.from(table).insert([mapToDB(current)]);
    if (!error) return { error: null, finalRecord: current };
    // 23505 = Postgres unique_violation. Only retry when the clash is on the
    // record's own ID — Postgres auto-names a primary key constraint
    // "<table>_pkey", which covers quotes/orders/enquiries/tickets/
    // dispatch_entries (id is PRIMARY KEY there). customers is the one
    // exception: its ID collision guard is the separate
    // "customers_customer_id_unique" constraint on customer_id, not a
    // primary key (see the comment above this function). Either of those
    // is a real ID collision that self-heals by regenerating. A violation
    // of any OTHER unique constraint (e.g. quotes_enq_ref_unique,
    // orders_quote_ref_root_unique) means the record itself is a genuine
    // duplicate; a new ID won't fix that, so surface it immediately
    // instead of burning retries.
    const msg = String(error.message || '');
    const isIdCollision = error.code === '23505' && (msg.includes(`${table}_pkey`) || msg.includes('customers_customer_id_unique'));
    if (!isIdCollision || attempt === maxAttempts - 1) {
      return { error, finalRecord: current };
    }
    // 2026-12-19: the clash can also be the DB refusing a number that was already given
    // out (deleted since) — re-read the counters too, so the next try is above them.
    const [freshIds] = await Promise.all([fetchExistingIds(), refreshIdFloors()]);
    const newId = generateId(idPrefix, freshIds);
    current = { ...current, id: newId } as T;
  }
  return { error: new Error('Could not generate a unique ID after retries'), finalRecord: current };
}


export function AppProvider({ children }: { children: React.ReactNode }) {
  const [data, setData] = useState<DataStore>({
    enquiries: [],
    quotes: [],
    orders: [],
    customers: [],
    followups: [],
    settings: null,
    signatories: [],
    units: [],
    bankAccounts: [],
    roster: [],
    dispatchEntries: [],
    tickets: [],
  });

  const [loading, setLoading] = useState(true);
  const [startupError, setStartupError] = useState<StartupError | null>(null);
  // 2026-12-25 (fewer full reloads): whose lists are loaded, when the last full load started,
  // and whether the opening sign-in check has finished. See the auth listener below.
  const loadedUserIdRef = useRef<string | null>(null);
  const lastFullLoadAtRef = useRef(0);
  const startupCheckedRef = useRef(false);
  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [activeDoer, setActiveDoerState] = useState<ActiveDoer | null>(() => {
    try { const s = sessionStorage.getItem('active_doer'); return s ? JSON.parse(s) : null; } catch { return null; }
  });
  // sales@'s PIN-picked identity — persisted in localStorage (not
  // sessionStorage) so it survives closing the browser/tab, not just SPA
  // navigation within one tab session. Without this, Ruby/Nimisha had to
  // re-enter their PIN every single time they reopened the site, since
  // sessionStorage is wiped on tab/browser close. Still cleared on explicit
  // sign-out (via the Topbar "sign out" control) or a real logout.
  const [salesIdentity, setSalesIdentityState] = useState<SalesSignatoryName | null>(() => {
    try { return (localStorage.getItem('sales_signatory_identity') as SalesSignatoryName | null) ?? null; } catch { return null; }
  });
  const [globalSearchQuery, setGlobalSearchQuery] = useState('');
  const [detailPanel, setDetailPanel] = useState<{ type: 'enquiry' | 'quote' | 'order' | 'ticket' | null, id: string | null, dispatchView?: boolean }>({ type: null, id: null });
  const [attachmentModal, setAttachmentModal] = useState<{ type: 'enquiry' | 'quote' | 'order' | null, id: string | null }>({ type: null, id: null });
  const syncIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const openDetailPanel = (type: 'enquiry' | 'quote' | 'order' | 'ticket', id: string, opts?: { dispatchView?: boolean }) => (!canSeeEnqQuote && (type === 'enquiry' || type === 'quote')) ? undefined : setDetailPanel({ type, id, ...opts });
  const closeDetailPanel = () => setDetailPanel({ type: null, id: null });

  const openAttachmentModal = (type: 'enquiry' | 'quote' | 'order', id: string) => (!canSeeEnqQuote && type !== 'order') ? undefined : setAttachmentModal({ type, id });
  const closeAttachmentModal = () => setAttachmentModal({ type: null, id: null });

  const checkUserDomain = (u: User | null) => {
    if (u && u.email && !u.email.endsWith('@himalayaterpene.com')) {
      setAuthError('Access restricted to @himalayaterpene.com users only.');
      signOut();
      return null;
    }
    setAuthError(null);
    return u;
  };

  useEffect(() => {
    let mounted = true;

    // 2026-12-25: time limit on the opening load. If the sign-in check or the lists
    // have not come back in STARTUP_TIMEOUT_MS, show the error screen (App.tsx).
    // A late success still clears it; a load where a list failed on the server shows it too.
    const startupTimer = setTimeout(() => { if (mounted) setStartupError('timeout'); }, STARTUP_TIMEOUT_MS);
    const finishStartup = (ok: boolean) => {
      clearTimeout(startupTimer);
      if (mounted) setStartupError(ok ? null : 'failed');
    };

    // Check active session
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!mounted) return;
      const validatedUser = checkUserDomain(session?.user ?? null);
      setUser(validatedUser);
      setAuthChecked(true);
      startupCheckedRef.current = true;
      loadedUserIdRef.current = validatedUser?.id ?? null;
      if (validatedUser) {
        refreshData().then(finishStartup).finally(() => {
          if (mounted) setLoading(false);
        });
      } else {
        finishStartup(true);
        setLoading(false);
      }
    }).catch(err => {
      console.error('Sign-in check failed:', err);
      startupCheckedRef.current = true;
      finishStartup(false);
    });

    // Listen for auth changes
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!mounted) return;
      // 2026-12-25: the opening load is getSession() above, and only that. INITIAL_SESSION
      // (and anything supabase-js sends while it is still starting up) used to start a
      // second full load of every list on each app open.
      if (event === 'INITIAL_SESSION' || !startupCheckedRef.current) return;
      const validatedUser = checkUserDomain(session?.user ?? null);
      setUser(validatedUser);
      // TOKEN_REFRESHED fires automatically in the background every time Supabase
      // silently renews the session (no user action, nothing on screen changed).
      // It used to trigger a full 10-table refreshData() reload here, which was
      // the main driver of our egress overage — skip it, nothing needs re-fetching.
      if (event === 'TOKEN_REFRESHED') return;
      if (validatedUser) {
        // 2026-12-25: supabase-js sends SIGNED_IN every time a tab becomes visible again.
        // For the user whose lists are already loaded, reload only if the last full
        // load is older than TAB_RETURN_RELOAD_MS. A real sign-in (no one loaded, or a
        // different user) still loads everything.
        const sameUser = loadedUserIdRef.current === validatedUser.id;
        if (event === 'SIGNED_IN' && sameUser && Date.now() - lastFullLoadAtRef.current < TAB_RETURN_RELOAD_MS) return;
        loadedUserIdRef.current = validatedUser.id;
        refreshData().finally(() => {
          if (mounted) setLoading(false);
        });
      } else {
        loadedUserIdRef.current = null;
        lastFullLoadAtRef.current = 0;
        setData({ enquiries: [], quotes: [], orders: [], customers: [], followups: [], settings: null, signatories: [], units: [], bankAccounts: [], roster: [], dispatchEntries: [], tickets: [] });
        setLoading(false);
      }
    });

    return () => {
      mounted = false;
      clearTimeout(startupTimer);
      subscription.unsubscribe();
    };
  }, []);

  // Auto-resolve the active doer from the authenticated email so no manual
  // "Who's working?" selection is needed after login. Looked up live against
  // data.roster (not a hardcoded map) so an edit in Settings → Team Roster
  // takes effect on next login without a code change. Re-runs whenever the
  // roster reloads/changes, not just on user change, since data.roster isn't
  // populated yet on the very first run (refreshData() is still in flight).
  useEffect(() => {
    const email = user?.email?.toLowerCase() ?? null;
    if (email) {
      const matches = data.roster.filter(m => m.active && m.email.toLowerCase() === email);
      // Exactly one active roster row for this login resolves directly. Zero
      // matches (unmapped login) or several matches (a shared login covering
      // more than one person, e.g. sales@) both leave activeDoer null — the
      // latter is handled by the SalesIdentityGate / salesIdentity picker,
      // unchanged by this.
      const doer = matches.length === 1
        ? { email, display_name: matches[0].display_name, role: matches[0].role }
        : null;
      setActiveDoerState(doer);
      try {
        if (doer) sessionStorage.setItem('active_doer', JSON.stringify(doer));
        else sessionStorage.removeItem('active_doer');
      } catch {}
    } else {
      setActiveDoerState(null);
      try { sessionStorage.removeItem('active_doer'); } catch {}
    }
    // sales@'s PIN-picked identity must clear on any sign-out path (explicit
    // logout, session expiry, domain-check failure) — cleared here alongside
    // active_doer rather than only in the logout() button handler, so every
    // path that lands here covers it. Also clears if a different, non-sales@
    // user is now logged in, in case a stale value ever lingered in
    // localStorage from an earlier session. It deliberately does NOT clear
    // just because this is a fresh page load while still logged in as
    // sales@ — that's what makes the PIN "stick" across browser restarts.
    if (authChecked && email !== SALES_EMAIL) {
      setSalesIdentityState(null);
      try { localStorage.removeItem('sales_signatory_identity'); } catch {}
    }
  }, [user, data.roster, authChecked]);

  // Authorized Signatory resolution for NewEnquiry/NewQuote/NewOrder's
  // locked signatory panel — derived on every render (cheap: a handful of
  // array scans over data.signatories) rather than its own
  // useState+useEffect, so it can never lag one render behind user/data.
  const email = user?.email?.toLowerCase() ?? null;
  const isAdmin = !!email && ADMIN_EMAILS.includes(email);
  const canUploadCoa = !!email && COA_UPLOAD_EMAILS.includes(email);
  const isReadOnlyUser = email === BHIWANDI_EMAIL;
  const canSeeEnqQuote = !email || !NO_ENQ_QUOTE_EMAILS.includes(email);
  const isBhiwandiOnly = !!email && BHIWANDI_ONLY_EMAILS.includes(email.trim());
  const canSeeDashboards = !!email && DASHBOARD_EMAILS.includes(email.trim());
  const resolvedSignatory: SignatoryResolution = (() => {
    if (!email) return { status: 'unmapped' };
    if (email === SALES_EMAIL) {
      if (!salesIdentity) return { status: 'needs-picker' };
      return { status: 'resolved', ...resolveSignatoryByName(salesIdentity, data.signatories) };
    }
    const mapped = EMAIL_TO_SIGNATORY[email];
    if (!mapped) return { status: 'unmapped' };
    return { status: 'resolved', ...resolveSignatoryByName(mapped.name, data.signatories, mapped.preferSignatoryId) };
  })();

  const setSalesIdentity = (name: SalesSignatoryName | null) => {
    setSalesIdentityState(name);
    try {
      if (name) localStorage.setItem('sales_signatory_identity', name);
      else localStorage.removeItem('sales_signatory_identity');
    } catch { /* localStorage unavailable — keep in-memory only */ }
  };

  const mapEnquiryFromDB = (e: any): Enquiry => {
    const obj: any = { ...e };
    obj.siteId = e.site_id;
    if (e.customer_id) obj.customerId = e.customer_id;
    delete obj.customer_id;
    obj.contactId = e.contact_id;
    obj.phone = e.contact_phone ?? undefined;
    obj.ageH = e.recv ? calculateAgeHours(e.recv) : (e.age_h || 0);
    obj.qRef = e.q_ref;
    if ('authorized_person' in e) {
      obj.authorizedPerson = e.authorized_person;
      delete obj.authorized_person;
    }
    if ('customer_tier' in e) {
      obj.customerTier = e.customer_tier;
      delete obj.customer_tier;
    }
    if ('management_notes' in e) {
      obj.managementNotes = e.management_notes;
      delete obj.management_notes;
    }

    delete obj.site_id;
    delete obj.contact_id;
    delete obj.contact_phone;
    delete obj.age_h;
    delete obj.q_ref;

    return obj;
  };

const mapEnquiryToDB = (e: any) => {
  const obj: any = {};
  // Always include these core fields
  if ('id' in e) obj.id = e.id;
  if ('recv' in e) obj.recv = e.recv;
  if ('src' in e) obj.src = e.src;
  if ('cust' in e) obj.cust = e.cust;
  // customer_id: only written when the caller sends it, so a partial update
  // (status change etc.) never clears the link.
  if ('customerId' in e) obj.customer_id = e.customerId || null;
  if ('contact' in e) obj.contact = e.contact;
  if ('email' in e) obj.email = e.email;
  if ('phone' in e) obj.contact_phone = e.phone || null;
  if ('urg' in e) obj.urg = e.urg;
  if ('status' in e) obj.status = e.status;
  if ('assigned' in e) obj.assigned = e.assigned;
  if ('doer' in e) obj.doer = e.doer;
  if ('created_by' in e) obj.created_by = e.created_by ?? null;
  if ('notes' in e) obj.notes = e.notes;
  if ('items' in e) obj.items = e.items;
  if ('attachments' in e) obj.attachments = e.attachments;
  if ('authorizedPerson' in e) obj.authorized_person = e.authorizedPerson || null;
  if ('customerTier' in e) obj.customer_tier = e.customerTier || null;
  if ('managementNotes' in e) obj.management_notes = e.managementNotes ?? null;

  // Only written when the caller sends them — a partial update (e.g. just
  // { status, qRef } when a quote is raised) must not wipe the enquiry's
  // site / contact / quote link.
  if ('siteId' in e || 'site_id' in e) obj.site_id = e.siteId || e.site_id || null;
  if ('contactId' in e || 'contact_id' in e) obj.contact_id = e.contactId || e.contact_id || null;
  if ('ageH' in e || 'age_h' in e) obj.age_h = Math.floor(Number(e.ageH ?? e.age_h ?? 0)) || 0;
  if ('qRef' in e || 'q_ref' in e) obj.q_ref = e.qRef || e.q_ref || null;
  
  return obj;
};



  const mapQuoteFromDB = (q: any): Quote => {
    const obj: any = { ...q };
    obj.enqRef = q.enq_ref;
    if (q.site_id) obj.siteId = q.site_id;
    if (q.customer_id) obj.customerId = q.customer_id;
    delete obj.customer_id;
    if (q.contact_id) obj.contactId = q.contact_id;
    if (q.unit_id) obj.unitId = q.unit_id;
    if (q.cust_enquiry_doc_no) obj.custEnquiryDocNo = q.cust_enquiry_doc_no;
    if (q.contact_phone) obj.phone = q.contact_phone;
    if ('authorized_person' in q) {
      obj.authorizedPerson = q.authorized_person;
      delete obj.authorized_person;
    }
    if ('customer_tier' in q) {
      obj.customerTier = q.customer_tier;
      delete obj.customer_tier;
    }
    if ('management_notes' in q) {
      obj.managementNotes = q.management_notes;
      delete obj.management_notes;
    }
    delete obj.enq_ref;
    delete obj.site_id;
    delete obj.contact_id;
    delete obj.unit_id;
    delete obj.cust_enquiry_doc_no;
    delete obj.contact_phone;
    return obj;
  };

  const mapQuoteToDB = (q: any) => {
    const obj: any = {};
    if ('id' in q) obj.id = q.id;
    if ('cust' in q) obj.cust = q.cust;
    if ('customerId' in q) obj.customer_id = q.customerId || null;
    if ('date' in q) obj.date = q.date;
    if ('validity' in q) obj.validity = q.validity;
    if ('status' in q) obj.status = q.status;
    if ('inco' in q) obj.inco = q.inco;
    if ('curr' in q) obj.curr = q.curr;
    if ('pay' in q) obj.pay = q.pay;
    if ('items' in q) obj.items = q.items;
    if ('attachments' in q) obj.attachments = q.attachments;
    if ('authorizedPerson' in q) obj.authorized_person = q.authorizedPerson;
    if ('customerTier' in q) obj.customer_tier = q.customerTier || null;
    if ('managementNotes' in q) obj.management_notes = q.managementNotes ?? null;
    if ('terms' in q) obj.terms = q.terms;

    if ('enqRef' in q) obj.enq_ref = q.enqRef || null;
    else if ('enq_ref' in q) obj.enq_ref = q.enq_ref || null;

    if ('siteId' in q) obj.site_id = q.siteId || null;
    else if ('site_id' in q) obj.site_id = q.site_id || null;

    if ('contactId' in q) obj.contact_id = q.contactId || null;
    if ('contact' in q) obj.contact = q.contact || null;
    if ('email' in q) obj.email = q.email || null;
    if ('phone' in q) obj.contact_phone = q.phone || null;

    if ('unitId' in q) obj.unit_id = q.unitId || null;
    if ('custEnquiryDocNo' in q) obj.cust_enquiry_doc_no = q.custEnquiryDocNo || null;
    if ('notes' in q) obj.notes = q.notes ?? [];
    if ('doer' in q) obj.doer = q.doer;
    if ('sent_at' in q) obj.sent_at = q.sent_at || null;
    if ('insurance' in q) obj.insurance = q.insurance ?? 0;
    if ('negotiations' in q) obj.negotiations = q.negotiations ?? [];

    return obj;
  };

  const mapOrderFromDB = (o: any): Order => {
    const obj: any = { ...o };
    obj.quoteRef = o.quote_ref;
    obj.enqRef = o.enq_ref;
    if (o.site_id) obj.siteId = o.site_id;
    if (o.customer_id) obj.customerId = o.customer_id;
    delete obj.customer_id;
    if (o.contact_id) obj.contactId = o.contact_id;
    if (o.contact_phone) obj.phone = o.contact_phone;
    if (o.cust_enquiry_doc_no) obj.custEnquiryDocNo = o.cust_enquiry_doc_no;
    obj.poNo = o.po_no;
    obj.poDate = o.po_date;
    obj.dlvDate = o.dlv_date;
    if (o.schedule_date) obj.scheduleDate = o.schedule_date;
    if (o.po_filename) obj.poFileName = o.po_filename;
    if (o.sheets_exported_at) obj.sheetsExportedAt = o.sheets_exported_at;
    if (o.company_unit_id) obj.unitId = o.company_unit_id;
    if (o.bank_account_id) obj.bankAccountId = o.bank_account_id;
    if (o.shipping_address) obj.shipToAddress = o.shipping_address;
    if (o.price_basis) obj.priceBasis = o.price_basis;
    if (o.country_of_origin) obj.countryOfOrigin = o.country_of_origin;
    if (o.exim_code) obj.eximCode = o.exim_code;
    if (o.custom_point) obj.customPoint = o.custom_point;
    if (o.pan) obj.pan = o.pan;
    if (o.hsn) obj.hsn = o.hsn;
    if (o.pay) obj.pay = o.pay;
    if (o.fulfillment_type) obj.fulfillmentType = o.fulfillment_type;
    if (o.transporter) obj.transporter = o.transporter;
    if (o.promised_delivery_date) obj.promisedDeliveryDate = o.promised_delivery_date;
    if (o.estimated_delivery_date) obj.estimatedDeliveryDate = o.estimated_delivery_date;
    if (o.remark) obj.remark = o.remark;
    if (o.split_from_order_id) obj.splitFromOrderId = o.split_from_order_id;
    if (o.dispatch_finalized) obj.dispatchFinalized = o.dispatch_finalized;
    if (o.so_number) obj.soNumber = o.so_number;
    if (o.sent_to_dispatch_at) obj.sentToDispatchAt = o.sent_to_dispatch_at;
    if (o.dispatch_snapshot) obj.dispatchSnapshot = o.dispatch_snapshot;
    delete obj.dispatch_snapshot;
    // 2026-12-21 (TKT-2026-034): Cancel Order / Close Balance Order.
    if (o.cancelled_at) obj.cancelledAt = o.cancelled_at;
    if (o.cancelled_by) obj.cancelledBy = o.cancelled_by;
    if (o.cancel_reason) obj.cancelReason = o.cancel_reason;
    if (o.closed_at) obj.closedAt = o.closed_at;
    if (o.closed_by) obj.closedBy = o.closed_by;
    if (o.close_reason) obj.closeReason = o.close_reason;
    if (o.closed_qty) obj.closedQty = o.closed_qty;
    for (const k of ['cancelled_at', 'cancelled_by', 'cancel_reason', 'closed_at', 'closed_by', 'close_reason', 'closed_qty']) delete obj[k];
    if ('authorized_person' in o) {
      obj.authorizedPerson = o.authorized_person;
      delete obj.authorized_person;
    }
    if ('customer_tier' in o) {
      obj.customerTier = o.customer_tier;
      delete obj.customer_tier;
    }
    if ('received_amount' in o) {
      obj.receivedAmount = o.received_amount;
      delete obj.received_amount;
    }
    if ('management_notes' in o) {
      obj.managementNotes = o.management_notes;
      delete obj.management_notes;
    }

    delete obj.quote_ref;
    delete obj.enq_ref;
    delete obj.site_id;
    delete obj.contact_id;
    delete obj.contact_phone;
    delete obj.cust_enquiry_doc_no;
    delete obj.po_no;
    delete obj.po_date;
    delete obj.dlv_date;
    delete obj.schedule_date;
    delete obj.po_filename;
    delete obj.sheets_exported_at;
    delete obj.company_unit_id;
    delete obj.bank_account_id;
    delete obj.shipping_address;
    delete obj.price_basis;
    delete obj.country_of_origin;
    delete obj.exim_code;
    delete obj.custom_point;
    delete obj.pan;
    delete obj.hsn;
    delete obj.fulfillment_type;
    delete obj.promised_delivery_date;
    delete obj.estimated_delivery_date;
    delete obj.split_from_order_id;
    delete obj.dispatch_finalized;

    return obj;
  };

  const mapOrderToDB = (o: any) => {
    const obj: any = {};
    if ('id' in o) obj.id = o.id;
    if ('cust' in o) obj.cust = o.cust;
    if ('customerId' in o) obj.customer_id = o.customerId || null;
    if ('status' in o) obj.status = o.status;
    if ('value' in o) obj.value = o.value;
    if ('insurance' in o) obj.insurance = o.insurance ?? null;
    if ('receivedAmount' in o) obj.received_amount = o.receivedAmount ?? 0;
    if ('items' in o) obj.items = o.items;
    if ('inco' in o) obj.inco = o.inco;
    if ('curr' in o) obj.curr = o.curr;
    // 2026-09-11: orders had no column for either field until the
    // 20260911120000_orders_add_adjustments_attachments.sql migration, so
    // buildOrderData()'s adjustments/attachments were silently dropped on
    // every save — mirrors mapQuoteToDB's existing attachments/negotiations
    // handling above.
    if ('adjustments' in o) obj.adjustments = o.adjustments ?? [];
    if ('attachments' in o) obj.attachments = o.attachments ?? [];

    if ('quoteRef' in o) obj.quote_ref = o.quoteRef || null;
    else if ('quote_ref' in o) obj.quote_ref = o.quote_ref || null;

    if ('enqRef' in o) obj.enq_ref = o.enqRef || null;
    else if ('enq_ref' in o) obj.enq_ref = o.enq_ref || null;

    if ('siteId' in o) obj.site_id = o.siteId || null;
    else if ('site_id' in o) obj.site_id = o.site_id || null;

    if ('poNo' in o) obj.po_no = o.poNo;
    else if ('po_no' in o) obj.po_no = o.po_no;

    if ('poDate' in o) obj.po_date = o.poDate;
    else if ('po_date' in o) obj.po_date = o.po_date;

    if ('dlvDate' in o) obj.dlv_date = o.dlvDate;
    else if ('dlv_date' in o) obj.dlv_date = o.dlv_date;

    if ('scheduleDate' in o) obj.schedule_date = o.scheduleDate || null;
    else if ('schedule_date' in o) obj.schedule_date = o.schedule_date || null;

    if ('poFileName' in o) obj.po_filename = o.poFileName;
    else if ('po_filename' in o) obj.po_filename = o.po_filename;

    // Fields added in migration add_missing_order_columns
    if ('contactId' in o) obj.contact_id = o.contactId || null;
    if ('contact' in o) obj.contact = o.contact || null;
    if ('phone' in o) obj.contact_phone = o.phone || null;
    if ('email' in o) obj.email = o.email || null;
    if ('shipToAddress' in o) obj.shipping_address = o.shipToAddress || null;
    if ('custEnquiryDocNo' in o) obj.cust_enquiry_doc_no = o.custEnquiryDocNo || null;
    if ('unitId' in o) obj.company_unit_id = o.unitId || null;
    if ('bankAccountId' in o) obj.bank_account_id = o.bankAccountId || null;
    if ('authorizedPerson' in o) obj.authorized_person = o.authorizedPerson || null;
    if ('customerTier' in o) obj.customer_tier = o.customerTier || null;
    if ('managementNotes' in o) obj.management_notes = o.managementNotes ?? null;
    if ('terms' in o) obj.terms = o.terms || null;
    if ('pay' in o) obj.pay = o.pay || null;
    if ('doer' in o) obj.doer = o.doer;
    if ('fulfillmentType' in o) obj.fulfillment_type = o.fulfillmentType || null;
    if ('transporter' in o) obj.transporter = o.transporter || null;
    if ('promisedDeliveryDate' in o) obj.promised_delivery_date = o.promisedDeliveryDate || null;
    if ('estimatedDeliveryDate' in o) obj.estimated_delivery_date = o.estimatedDeliveryDate || null;
    if ('remark' in o) obj.remark = o.remark || null;
    if ('splitFromOrderId' in o) obj.split_from_order_id = o.splitFromOrderId || null;
    if ('dispatchFinalized' in o) obj.dispatch_finalized = !!o.dispatchFinalized;
    // Only ever written when set — an order edit that doesn't carry soNumber
    // must never null out an already-assigned SO number.
    if (o.soNumber) obj.so_number = o.soNumber;
    // Same rule: only written when set, so a normal order save never clears
    // it (the one deliberate clear lives in updateOrder below).
    if (o.sentToDispatchAt) obj.sent_to_dispatch_at = o.sentToDispatchAt;
    // 2026-12-21 (TKT-2026-034): only the Cancel / Close Balance / Reopen
    // actions pass these (null = cleared by Reopen); updateOrder refuses them
    // from anywhere else.
    if ('cancelledAt' in o) obj.cancelled_at = o.cancelledAt ?? null;
    if ('cancelledBy' in o) obj.cancelled_by = o.cancelledBy ?? null;
    if ('cancelReason' in o) obj.cancel_reason = o.cancelReason ?? null;
    if ('closedAt' in o) obj.closed_at = o.closedAt ?? null;
    if ('closedBy' in o) obj.closed_by = o.closedBy ?? null;
    if ('closeReason' in o) obj.close_reason = o.closeReason ?? null;
    if ('closedQty' in o) obj.closed_qty = o.closedQty ?? null;
    // dispatchSnapshot is deliberately NOT mapped here: every order save goes
    // through this function and an order edit must never touch the snapshot.
    // Only sendOrderToDispatch / the two "leaves Dispatch" paths write it.

    return obj;
  };

  const mapDispatchEntryFromDB = (d: any): DispatchEntry => ({
    id: d.id,
    orderId: d.order_id,
    fulfillmentType: d.fulfillment_type,
    docLinkStatus: d.doc_link_status || 'not_uploaded',
    docLinkUrl: d.doc_link_url || undefined,
    vehicleNumber: d.vehicle_number || undefined,
    transporter: d.transporter || undefined,
    remark: d.remark || undefined,
    numUnits: d.num_units || undefined,
    unit: d.unit || undefined,
    promisedDeliveryDate: d.promised_delivery_date || undefined,
    estimatedDeliveryDate: d.estimated_delivery_date || undefined,
    sentAt: d.sent_at || undefined,
    emailSentAt: d.email_sent_at || undefined,
    docsSentVia: d.docs_sent_via === 'email' || d.docs_sent_via === 'whatsapp' ? d.docs_sent_via : undefined,
    bhiwandiEmailSentAt: d.bhiwandi_email_sent_at || undefined,
    bhiwandiInvoiceYesAt: d.bhiwandi_invoice_yes_at || undefined,
    bhiwandiInvoiceYesBy: d.bhiwandi_invoice_yes_by || undefined,
    formFilledBy: d.form_filled_by || undefined,
    createdBy: d.created_by || undefined,
    updatedBy: d.updated_by || undefined,
    created_at: d.created_at,
    updated_at: d.updated_at,
    items: (d.items || []) as OrderItem[],
    insurance: d.insurance ?? undefined,
    value: d.value ?? undefined,
    invoiceEwayBillUrl: d.invoice_eway_bill_url || undefined,
    invoiceEwayBillName: d.invoice_eway_bill_name || undefined,
    invoiceEwayBillFiles: Array.isArray(d.invoice_eway_bill_files) ? d.invoice_eway_bill_files : undefined,
    invoiceNumber: d.invoice_number || undefined,
    coaUrl: d.coa_url || undefined,
    coaName: d.coa_name || undefined,
    coaFiles: Array.isArray(d.coa_files) ? d.coa_files : undefined,
    lrUrl: d.lr_url || undefined,
    lrName: d.lr_name || undefined,
    lrFiles: Array.isArray(d.lr_files) ? d.lr_files : undefined,
    supplierPortalUrl: d.supplier_portal_url || undefined,
    supplierPortalName: d.supplier_portal_name || undefined,
    termCardAttachmentUrl: d.term_card_attachment_url || undefined,
    termCardAttachmentName: d.term_card_attachment_name || undefined,
  });

  const mapDispatchEntryToDB = (d: any) => {
    const obj: any = {};
    if ('id' in d) obj.id = d.id;
    if ('orderId' in d) obj.order_id = d.orderId;
    if ('fulfillmentType' in d) obj.fulfillment_type = d.fulfillmentType;
    if ('docLinkStatus' in d) obj.doc_link_status = d.docLinkStatus;
    if ('docLinkUrl' in d) obj.doc_link_url = d.docLinkUrl || null;
    if ('vehicleNumber' in d) obj.vehicle_number = d.vehicleNumber || null;
    if ('transporter' in d) obj.transporter = d.transporter || null;
    if ('remark' in d) obj.remark = d.remark || null;
    if ('numUnits' in d) obj.num_units = d.numUnits || null;
    if ('unit' in d) obj.unit = d.unit || null;
    if ('promisedDeliveryDate' in d) obj.promised_delivery_date = d.promisedDeliveryDate || null;
    if ('estimatedDeliveryDate' in d) obj.estimated_delivery_date = d.estimatedDeliveryDate || null;
    if ('sentAt' in d) obj.sent_at = d.sentAt || null;
    // Only written when present — a form Save never sends it (see markDispatchBhiwandiEmailSent).
    if ('bhiwandiEmailSentAt' in d) obj.bhiwandi_email_sent_at = d.bhiwandiEmailSentAt || null;
    if ('formFilledBy' in d) obj.form_filled_by = d.formFilledBy || null;
    if ('createdBy' in d) obj.created_by = d.createdBy || null;
    if ('updatedBy' in d) obj.updated_by = d.updatedBy || null;
    if ('items' in d) obj.items = d.items ?? [];
    if ('insurance' in d) obj.insurance = d.insurance ?? null;
    if ('value' in d) obj.value = d.value ?? null;
    if ('invoiceEwayBillUrl' in d) obj.invoice_eway_bill_url = d.invoiceEwayBillUrl || null;
    if ('invoiceEwayBillName' in d) obj.invoice_eway_bill_name = d.invoiceEwayBillName || null;
    if ('invoiceEwayBillFiles' in d) obj.invoice_eway_bill_files = d.invoiceEwayBillFiles ?? [];
    if ('invoiceNumber' in d) obj.invoice_number = d.invoiceNumber || null;
    if ('coaUrl' in d) obj.coa_url = d.coaUrl || null;
    if ('coaName' in d) obj.coa_name = d.coaName || null;
    if ('coaFiles' in d) obj.coa_files = d.coaFiles ?? [];
    if ('lrUrl' in d) obj.lr_url = d.lrUrl || null;
    if ('lrName' in d) obj.lr_name = d.lrName || null;
    if ('lrFiles' in d) obj.lr_files = d.lrFiles ?? [];
    if ('supplierPortalUrl' in d) obj.supplier_portal_url = d.supplierPortalUrl || null;
    if ('supplierPortalName' in d) obj.supplier_portal_name = d.supplierPortalName || null;
    if ('termCardAttachmentUrl' in d) obj.term_card_attachment_url = d.termCardAttachmentUrl || null;
    if ('termCardAttachmentName' in d) obj.term_card_attachment_name = d.termCardAttachmentName || null;
    // Only ever written when set — a normal form Save must never clear it.
    if (d.emailSentAt) obj.email_sent_at = d.emailSentAt;
    obj.updated_at = new Date().toISOString();
    return obj;
  };

  const mapTicketFromDB = (t: any): Ticket => ({
    id: t.id,
    raisedByEmail: t.raised_by_email,
    raisedByName: t.raised_by_name,
    module: t.module,
    subject: t.subject,
    description: t.description,
    priority: t.priority || 'Medium',
    status: t.status || 'Open',
    attachmentPath: t.attachment_path || undefined,
    attachmentName: t.attachment_name || undefined,
    resolvedBy: t.resolved_by || undefined,
    resolutionNote: t.resolution_note || undefined,
    noteImages: Array.isArray(t.note_images) ? t.note_images : [],
    created_at: t.created_at,
    updated_at: t.updated_at,
  });

  const mapTicketToDB = (t: any) => {
    const obj: any = {};
    if ('id' in t) obj.id = t.id;
    if ('raisedByEmail' in t) obj.raised_by_email = t.raisedByEmail;
    if ('raisedByName' in t) obj.raised_by_name = t.raisedByName;
    if ('module' in t) obj.module = t.module;
    if ('subject' in t) obj.subject = t.subject;
    if ('description' in t) obj.description = t.description;
    if ('priority' in t) obj.priority = t.priority;
    if ('status' in t) obj.status = t.status;
    if ('attachmentPath' in t) obj.attachment_path = t.attachmentPath || null;
    if ('attachmentName' in t) obj.attachment_name = t.attachmentName || null;
    if ('resolvedBy' in t) obj.resolved_by = t.resolvedBy || null;
    if ('resolutionNote' in t) obj.resolution_note = t.resolutionNote || null;
    obj.updated_at = new Date().toISOString();
    return obj;
  };

  /** Resolves false when a list failed on the server / network (2026-12-25: used by the startup error screen). */
  const refreshData = async (): Promise<boolean> => {
    // Any full load (opening, after a save, tab return) counts for the 10-minute tab-return rule;
    // a failed one is forgotten so the next tab return tries again.
    lastFullLoadAtRef.current = Date.now();
    try {
      const results = await Promise.all([
        fetchAllRows(() => supabase.from('enquiries').select('*').order('recv', { ascending: false }).order('id')),
        fetchAllRows(() => supabase.from('quotes').select('*').order('date', { ascending: false }).order('id')),
        fetchAllRows(() => supabase.from('orders').select('*').order('po_date', { ascending: false }).order('id')),
        fetchAllRows(() => supabase.from('customers').select('*').order('company_name').order('customer_id')),
        fetchAllRows(() => supabase.from('followups').select('*').order('id')),
        supabase.from('app_settings').select(APP_SETTINGS_COLUMNS).eq('id', 'config').single(),
        fetchAllRows(() => supabase.from('authorized_signatories').select('*').order('name').order('id')),
        fetchAllRows(() => supabase.from('company_units').select('*').order('name').order('id')),
        fetchAllRows(() => supabase.from('bank_accounts').select('*').order('id')),
        // Only these columns: the password hash and the saved Gmail permission never come to
        // the browser (2026-12-04 security fix; from Phase B the database refuses them anyway).
        fetchAllRows(() => supabase.from('team_roster').select('email, role, display_name, active, aliases, has_password').order('display_name').order('email').order('role')),
        fetchAllRows(() => supabase.from('dispatch_entries').select('*').order('created_at', { ascending: false }).order('id')),
        fetchAllRows(() => supabase.from('tickets').select('*').order('created_at', { ascending: false }).order('id')),
        // 2026-12-19: before the lists are set, so the forms' first generateId() sees the counters.
        refreshIdFloors(),
      ]);
      const [
        { data: enquiries },
        { data: quotes },
        { data: orders },
        { data: customers },
        { data: followups },
        { data: settings },
        { data: signatories },
        { data: units },
        { data: bankAccountsData },
        { data: rosterData },
        { data: dispatchEntriesData },
        { data: ticketsData },
      ] = results;
      const failed = results.filter(r => r && isServerOrNetworkError((r as { error?: unknown }).error));
      if (failed.length) console.error('Some lists did not load from Supabase:', failed.map(r => (r as { error?: unknown }).error));

      setData({
        enquiries: (enquiries || []).map(mapEnquiryFromDB),
        quotes: (quotes || []).map(mapQuoteFromDB),
        orders: (orders || []).map(mapOrderFromDB),
        customers: (customers || []).map(mapCustomerFromDB),
        followups: (followups || []).map((f: any) => ({
          ...f,
          // Backfill stage for rows created before the pipeline existed.
          stage: f.stage || (f.status === 'closed' ? 'Closed' : 'Sent Quotation'),
          stage_entered_at: f.stage_entered_at || f.updated_at || f.created_at,
        })),
        settings: (settings as any) || null,
        signatories: signatories || [],
        units: units || [],
        bankAccounts: bankAccountsData || [],
        roster: (rosterData as TeamMember[]) || [],
        dispatchEntries: (dispatchEntriesData || []).map(mapDispatchEntryFromDB),
        tickets: (ticketsData || []).map(mapTicketFromDB),
      });
      await linkPendingPOSubmissions();
      if (failed.length) lastFullLoadAtRef.current = 0;
      return failed.length === 0;
    } catch (error) {
      console.error('Error fetching data from Supabase:', error);
      lastFullLoadAtRef.current = 0;
      return false;
    } finally {
      setLoading(false);
    }
  };

  // customer_id safety net for every enquiry / quote / order save: a NEW doc
  // without one gets the unique exact-name match; an UPDATE whose stored row
  // (after these updates) has none gets it too. Otherwise unchanged.
  const withCustomerId = <D extends { cust?: string; customerId?: string }>(doc: D): D => {
    if (doc.customerId) return doc;
    const id = customerIdForSave(doc, data.customers);
    return id ? { ...doc, customerId: id } : doc;
  };
  const updatesWithCustomerId = <D extends { cust?: string; customerId?: string }>(before: D | undefined, updates: Partial<D>): Partial<D> => {
    const effective = 'customerId' in updates ? updates.customerId : before?.customerId;
    if (effective) return updates;
    const id = customerIdForSave({ cust: updates.cust ?? before?.cust }, data.customers);
    return id ? { ...updates, customerId: id } : updates;
  };

  const addEnquiry = async (enquiryIn: Enquiry) => {
    const enquiry = withCustomerId(enquiryIn);
    const { error, finalRecord } = await insertWithIdRetry<Enquiry>(
      'enquiries',
      enquiry,
      mapEnquiryToDB,
      'ENQ',
      () => allColumnValues('enquiries', 'id'),
    );
    if (!error) {
      setData(prev => ({ ...prev, enquiries: [finalRecord, ...prev.enquiries] }));
      logActivity({ module: 'enquiries', recordId: finalRecord.id, recordLabel: finalRecord.cust || finalRecord.id, action: 'insert', after: finalRecord });
    } else {
      console.error('Error adding enquiry:', error);
      throw new Error(error.message || 'Error adding enquiry');
    }
  };

  const updateEnquiry = async (id: string, updatesIn: Partial<Enquiry>) => {
    const before = data.enquiries.find(e => e.id === id);
    const updates = updatesWithCustomerId(before, updatesIn);
    const dbUpdates = mapEnquiryToDB(updates);
    const { error } = await supabase.from('enquiries').update(dbUpdates).eq('id', id);
    if (!error) {
      setData(prev => ({
        ...prev,
        enquiries: prev.enquiries.map(e => e.id === id ? { ...e, ...updates } : e)
      }));
      logActivity({ module: 'enquiries', recordId: id, recordLabel: before?.cust || id, action: 'update', before, after: before ? { ...before, ...updates } : updates });
    } else {
      console.error('Error updating enquiry:', error);
      throw error;
    }
  };

  const deleteEnquiry = async (id: string) => {
    // Deletes are independent per module — only this enquiry row is removed.
    // FK is ON DELETE SET NULL, not CASCADE: any quote/order that referenced
    // it survives in the DB with enqRef nulled, so mirror that in local state
    // (map, don't filter) rather than making them vanish from the UI.
    const before = data.enquiries.find(e => e.id === id);
    const { error } = await supabase.from('enquiries').delete().eq('id', id);
    if (error) throw error;

    setData(prev => ({
      ...prev,
      enquiries: prev.enquiries.filter(e => e.id !== id),
      quotes: prev.quotes.map(q => q.enqRef === id ? { ...q, enqRef: null } : q),
      orders: prev.orders.map(o => o.enqRef === id ? { ...o, enqRef: null } : o),
    }));
    logActivity({ module: 'enquiries', recordId: id, recordLabel: before?.cust || id, action: 'delete', before });
  };

  const addQuote = async (quoteIn: Quote) => {
    const quote = withCustomerId(quoteIn);
    const { error, finalRecord } = await insertWithIdRetry<Quote>(
      'quotes',
      quote,
      mapQuoteToDB,
      'HTP',
      () => allColumnValues('quotes', 'id'),
    );
    if (!error) {
      setData(prev => ({ ...prev, quotes: [finalRecord, ...prev.quotes] }));
      logActivity({ module: 'quotes', recordId: finalRecord.id, recordLabel: finalRecord.cust || finalRecord.id, action: 'insert', after: finalRecord });
    } else {
      console.error('Error adding quote:', error);
      throw error;
    }
  };

  const updateQuote = async (id: string, updatesIn: Partial<Quote>) => {
    const before = data.quotes.find(q => q.id === id);
    const updates = updatesWithCustomerId(before, updatesIn);
    const dbUpdates = mapQuoteToDB(updates);
    const { error } = await supabase.from('quotes').update(dbUpdates).eq('id', id);
    if (!error) {
      setData(prev => ({
        ...prev,
        quotes: prev.quotes.map(q => q.id === id ? { ...q, ...updates } : q)
      }));
      logActivity({ module: 'quotes', recordId: id, recordLabel: before?.cust || id, action: 'update', before, after: before ? { ...before, ...updates } : updates });
    } else {
      console.error('Error updating quote:', error);
      throw error;
    }
  };

  const deleteQuote = async (id: string) => {
    // Deletes are independent per module — only this quote row is removed.
    // FK is ON DELETE SET NULL, not CASCADE: any order/followup that
    // referenced it survives in the DB with its ref nulled, so mirror that
    // in local state (map, don't filter) rather than making them vanish.
    const before = data.quotes.find(q => q.id === id);
    const { error } = await supabase.from('quotes').delete().eq('id', id);
    if (error) { console.error('deleteQuote failed', error); throw error; }

    setData(prev => ({
      ...prev,
      quotes: prev.quotes.filter(q => q.id !== id),
      orders: prev.orders.map(o => o.quoteRef === id ? { ...o, quoteRef: null } : o),
      followups: prev.followups.map((f: any) => f.quote_id === id ? { ...f, quote_id: null } : f),
    }));
    logActivity({ module: 'quotes', recordId: id, recordLabel: before?.cust || id, action: 'delete', before });
  };

  // 2026-11-18: the view-only logins (mum@ / accounts@) can't create, edit or
  // delete orders, whatever page or URL the call comes from.
  const refuseOrderViewOnly = () => {
    flashErrorToast(ORDER_VIEW_ONLY_MSG);
    throw new Error(ORDER_VIEW_ONLY_MSG);
  };

  const addOrder = async (orderIn: Order) => {
    if (isOrderViewOnly(user?.email)) refuseOrderViewOnly();
    const order = withCustomerId(orderIn);
    const { error, finalRecord } = await insertWithIdRetry<Order>(
      'orders',
      order,
      mapOrderToDB,
      'ORD',
      () => allColumnValues('orders', 'id'),
    );
    if (!error) {
      setData(prev => ({ ...prev, orders: [finalRecord, ...prev.orders] }));
      logActivity({ module: 'orders', recordId: finalRecord.id, recordLabel: finalRecord.cust || finalRecord.id, action: 'insert', after: finalRecord });
    } else {
      console.error('Error adding order:', error);
      throw error;
    }
  };

  const updateOrder = async (id: string, updatesIn: Partial<Order>, opts?: UpdateOrderOpts) => {
    const before = data.orders.find(o => o.id === id);
    // 2026-12-21 (TKT-2026-034): 'Order Cancelled' / 'Short Closed' — and the
    // cancel / close columns — only through Dispatch's Cancel Order / Close
    // Balance Order / Reopen (opts.dispatchCancelClose). Any other change INTO
    // or OUT OF those two statuses is refused (order form, detail panel,
    // Orders list, anything else), same idea as the Delivered guard below.
    const cancelClose = !!opts?.dispatchCancelClose;
    if (!cancelClose) {
      const toDispatchOnly = !!updatesIn.status && DISPATCH_ONLY_STATUSES.includes(updatesIn.status) && updatesIn.status !== before?.status;
      const fromDispatchOnly = !!before && !!updatesIn.status && DISPATCH_ONLY_STATUSES.includes(before.status) && updatesIn.status !== before.status;
      const touchesColumns = Object.keys(updatesIn).some(k => CANCEL_CLOSE_FIELDS.includes(k));
      if (toDispatchOnly || fromDispatchOnly || touchesColumns) {
        flashErrorToast(DISPATCH_ONLY_STATUS_MSG);
        throw new Error(DISPATCH_ONLY_STATUS_MSG);
      }
    }
    // 2026-11-18: view-only logins may still write only what a locked order
    // may get (status — Payment Received / status dropdown / Dispatch's
    // auto-Delivered — and the Dispatch / Sheets stamps); never the details,
    // the attachments or anything else from the order form.
    // 2026-12-21: except Cancel Order / Close Balance Order (accounts@ may do
    // them — same kind of exception as Dispatch's Step 11 undo).
    if (isOrderViewOnly(user?.email) && !cancelClose && lockedOrderBlockedFields(updatesIn).length > 0) refuseOrderViewOnly();
    // 2026-11-18 (later): …and no OC for them — a move to Order Confirmed is
    // refused unless it is Payment Received (an Advance order pending for
    // payment), Dispatch's Step 11 undo, or the legacy Order Pending for
    // Dispatch → Order Confirmed flip.
    if (isOrderViewOnly(user?.email) && before && updatesIn.status === 'Order Confirmed' && before.status !== 'Order Confirmed'
        && !(ADVANCE_PAY.has(before.pay ?? '') && before.status === 'Processing')
        && !opts?.step11Undone && !opts?.pendingAgain && !cancelClose && before.status !== 'Order Pending for Dispatch') refuseOrderViewOnly();
    // 2026-11-19 (user rule): an order becomes Delivered ONLY automatically
    // from Dispatch (autoMarkOrderDeliveredFromDispatch → opts.autoDelivered)
    // or by hand by MANUAL_DELIVERED_EMAILS (mis@ / shishir@ — NOT
    // ADMIN_EMAILS, which has anil@). Any other change TO Delivered (order
    // form, detail panel, anything else) is refused. Keeping an already
    // Delivered order Delivered (same status) and moving it away are not affected.
    if (before && updatesIn.status === 'Delivered' && before.status !== 'Delivered'
        && !opts?.autoDelivered && !canMarkDeliveredManually(user?.email)) {
      flashErrorToast(MANUAL_DELIVERED_ONLY_MSG);
      throw new Error(MANUAL_DELIVERED_ONLY_MSG);
    }
    // 2026-11-19 (user rule): no detail lock any more — every login except the
    // view-only ones (refused above) may save every field of any order, also
    // one in Dispatch (the 2026-11-17 in-Dispatch lock is removed). Dispatch is
    // unaffected: the order form never writes dispatch_snapshot /
    // sent_to_dispatch_at, and orderLeavesDispatch below needs a real status
    // change. The status lock below still applies (except from the order form).
    const updates = updatesWithCustomerId(before, updatesIn);
    // Status lock: once an order is sent to Dispatch (or has a dispatch
    // entry) its status can't change — except the moves in
    // isLockedStatusChangeAllowed, or an admin who confirmed the override.
    // 2026-11-19 (user rule): or a change from the ORDER FORM (fromOrderForm)
    // by any login but the view-only ones (they are refused above anyway) —
    // any status, any order. The form confirms first when it leaves Dispatch.
    // The detail panel / list buttons / Dispatch keep the lock as before.
    if (before && updates.status && updates.status !== before.status
        && isOrderStatusLocked(before, data.dispatchEntries)) {
      const fullyDispatched = !!opts?.fullyDispatchedInDb || isFullyDispatched(before, data.dispatchEntries);
      const allowed = isLockedStatusChangeAllowed(before.status, updates.status, fullyDispatched)
        || (isAdmin && !!opts?.adminOverride)
        || (!!opts?.step11Undone && before.status === 'Delivered' && updates.status === 'Order Confirmed')
        || (!!opts?.pendingAgain && before.status === 'Delivered' && updates.status === 'Order Confirmed')
        || (!!opts?.fromOrderForm && !isOrderViewOnly(user?.email))
        || cancelClose;
      if (!allowed) throw new Error("This order was sent to Dispatch — status can't be changed.");
    }
    const dbUpdates = mapOrderToDB(updates);
    // An order that was sent to Dispatch but not yet dispatched, whose status
    // then moves off Order Confirmed / Order Pending for Dispatch (e.g. back
    // to Pending for Payment), leaves Dispatch — clear sent_to_dispatch_at so
    // it has to be sent again once re-confirmed. Its SO number is kept. The
    // Dispatch snapshot goes too, so the next send freezes the order as it is then.
    // 2026-11-18: only when the status actually CHANGES — a full-form save
    // (any login editing an order in Dispatch, 2026-11-19) re-sends the same
    // status and must never clear the Dispatch stamp / snapshot.
    // 2026-12-21: never for Cancel / Reopen — a cancelled order keeps its
    // Dispatch stamp + snapshot, so Reopen puts it back at its own step.
    const leavesDispatch = !cancelClose && orderLeavesDispatch(before, updates.status, data.dispatchEntries.some(e => e.orderId === id));
    if (leavesDispatch) {
      dbUpdates.sent_to_dispatch_at = null;
      dbUpdates.dispatch_snapshot = null;
    }
    const localUpdates: Partial<Order> = leavesDispatch ? { ...updates, sentToDispatchAt: undefined, dispatchSnapshot: undefined } : updates;
    let changed: boolean;
    try {
      changed = await writeOrderUpdate(supabase, id, dbUpdates, opts?.onlyIfStatusIn);
    } catch (error) {
      console.error('Error updating order:', error);
      throw error;
    }
    // 2026-11-18: a conditional write (onlyIfStatusIn) that matched no row —
    // someone else already moved the order on. Nothing changed: no local
    // update and, above all, no second History Log line.
    if (!changed) return false;
    setData(prev => ({
      ...prev,
      orders: prev.orders.map(o => o.id === id ? { ...o, ...localUpdates } : o)
    }));
    const after = before ? { ...before, ...localUpdates } : localUpdates;
    const orderCust = (after as Order).cust;
    const label = orderCust || id;
    logActivity({ module: 'orders', recordId: id, recordLabel: opts?.logNote ? `${label} · ${opts.logNote}` : label, action: 'update', before, after });
    return true;
  };

  // 2026-11-18: status → Delivered, nothing else (updateOrder: status lock +
  // History Log) — what the Orders COMPLETE button did (removed 2026-11-18).
  // Used by the automatic mark from Dispatch below.
  const markOrderDelivered = (id: string, opts?: UpdateOrderOpts) =>
    updateOrder(id, { status: 'Delivered' }, opts);

  // 2026-11-18: called after a dispatch entry's Step 11 is completed (Email to
  // Client / Send through WhatsApp / "Documents sent" on the board), and by
  // the Dispatch page's safety check (logNote = AUTO_DELIVERED_SAFETY_LOG_NOTE).
  // Marks the order Delivered — exactly like COMPLETE — only if its WHOLE
  // dispatch is finished, checked in the database (orderDispatchCompleteInDb:
  // still Order Confirmed, nothing left to dispatch, every round's documents
  // sent + Step 11 done). Writes only the status, and only WHERE the status is
  // still Order Confirmed / Order Pending for Dispatch — so when several open
  // tabs try at once, one wins and only that one writes a History Log line.
  // Returns true if THIS call marked the order.
  // 2026-12-21 (TKT-2026-034): an order whose balance was closed (Close
  // Balance Order → closed_qty) gets 'Short Closed' instead of 'Delivered' —
  // same moment, same conditional write, one History Log line.
  const autoMarkOrderDeliveredFromDispatch = async (orderId: string, logNote: string = AUTO_DELIVERED_LOG_NOTE): Promise<boolean> => {
    const target = await orderCompleteStatusInDb(orderId);
    if (!target) return false;
    if (target === SHORT_CLOSED) {
      return updateOrder(orderId, { status: SHORT_CLOSED }, { fullyDispatchedInDb: true, logNote: SHORT_CLOSED_LOG_NOTE, onlyIfStatusIn: AUTO_DELIVERED_FROM_STATUSES, dispatchCancelClose: true });
    }
    return markOrderDelivered(orderId, { fullyDispatchedInDb: true, logNote, onlyIfStatusIn: AUTO_DELIVERED_FROM_STATUSES, autoDelivered: true });
  };

  // ── Cancel Order / Close Balance Order / Reopen (2026-12-21, TKT-2026-034) ──
  // Dispatch drawer buttons (order rows only). Each re-checks the order in the
  // database first (cancelCloseStateInDb: which button applies NOW, pending qty
  // per line, DO already made) and writes only while the status is still
  // Order Confirmed / Order Pending for Dispatch — one History Log line from
  // the one tab that wins. Throws with the refusal.
  const cancelCloseWho = () => (user?.email || '').toLowerCase();
  const refuseCancelClose = (msg: string): never => { flashErrorToast(msg); throw new Error(msg); };
  const STALE_MSG = 'This order changed on another screen. Refresh the page and try again.';

  const cancelOrderFromDispatch = async (orderId: string, reason: string): Promise<void> => {
    if (!canCancelCloseOrder(user?.email)) refuseCancelClose("You don't have permission to cancel orders.");
    const why = reason.trim();
    if (!why) refuseCancelClose('Enter the reason for cancelling.');
    const st = await cancelCloseStateInDb(orderId);
    if (st.action !== 'cancel') refuseCancelClose(st.action === 'close'
      ? 'This order already has a dispatch entry — use Close Balance Order instead.' : STALE_MSG);
    if (st.doExists) refuseCancelClose(DO_EXISTS_CANCEL_MSG);
    const who = cancelCloseWho();
    const ok = await updateOrder(orderId, {
      status: ORDER_CANCELLED, cancelledAt: new Date().toISOString(), cancelledBy: who, cancelReason: why,
    }, { dispatchCancelClose: true, onlyIfStatusIn: AUTO_DELIVERED_FROM_STATUSES, logNote: `Order cancelled from Dispatch by ${who} — reason: ${why}` });
    if (!ok) refuseCancelClose(STALE_MSG);
  };

  const closeBalanceFromDispatch = async (orderId: string, reason: string): Promise<{ closed: Record<string, number> }> => {
    if (!canCancelCloseOrder(user?.email)) refuseCancelClose("You don't have permission to close order balances.");
    const why = reason.trim();
    if (!why) refuseCancelClose('Enter the reason for closing the balance.');
    const st = await cancelCloseStateInDb(orderId);
    if (st.action !== 'close') refuseCancelClose(st.action === 'cancel'
      ? 'This order has no dispatch entry yet — use Cancel Order instead.' : STALE_MSG);
    if (st.doExists) refuseCancelClose(DO_EXISTS_CLOSE_MSG);
    const before = data.orders.find(o => o.id === orderId);
    // Pending per line, added to anything closed before (there is none after a
    // Reopen, which clears closed_qty — kept additive to be safe).
    const closed: Record<string, number> = { ...(before?.closedQty || {}) };
    for (const [seq, qty] of st.remaining) if (qty > 0) closed[String(seq)] = (Number(closed[String(seq)]) || 0) + qty;
    const items = before ? dispatchOrderView(before).items : [];
    const list = [...st.remaining].filter(([, q]) => q > 0)
      .map(([seq, q]) => `${items.find(i => i.seq === seq)?.desc || `Line ${seq}`} ${q}`).join(', ');
    const who = cancelCloseWho();
    const ok = await updateOrder(orderId, {
      closedQty: closed, closedAt: new Date().toISOString(), closedBy: who, closeReason: why,
    }, { dispatchCancelClose: true, onlyIfStatusIn: AUTO_DELIVERED_FROM_STATUSES, logNote: `Balance closed from Dispatch by ${who} — closed: ${list} — reason: ${why}` });
    if (!ok) refuseCancelClose(STALE_MSG);
    return { closed };
  };

  const reopenOrderFromDispatch = async (orderId: string): Promise<void> => {
    if (!canReopenOrder(user?.email)) refuseCancelClose('Only mis@ and shishir@ can reopen orders.');
    const before = data.orders.find(o => o.id === orderId);
    if (!before) refuseCancelClose('Order not found.');
    const wasCancelled = before!.status === ORDER_CANCELLED || !!before!.cancelledAt;
    const wasClosed = before!.status === SHORT_CLOSED || hasClosedQty(before!);
    if (!wasCancelled && !wasClosed) refuseCancelClose('This order is not cancelled or closed.');
    const who = cancelCloseWho();
    // Closed but not Short Closed yet (entries still open): status stays as it
    // is — only the closed qty comes back. Cancelled / Short Closed → OC.
    const statusBack = before!.status === ORDER_CANCELLED || before!.status === SHORT_CLOSED ? { status: 'Order Confirmed' as const } : {};
    const ok = await updateOrder(orderId, {
      ...statusBack,
      cancelledAt: undefined, cancelledBy: undefined, cancelReason: undefined,
      closedAt: undefined, closedBy: undefined, closeReason: undefined, closedQty: undefined,
    }, { dispatchCancelClose: true, onlyIfStatusIn: [before!.status], logNote: `Reopened by ${who}` });
    if (!ok) refuseCancelClose(STALE_MSG);
  };

  // 2026-11-18: a round's Step 11 was undone on the board — an order that is
  // Delivered goes back to Order Confirmed (its dispatch is no longer
  // finished). Conditional: written only while the status is STILL Delivered,
  // and the History Log line only if that changed the row. Returns true if
  // this call moved it back.
  // 2026-12-21: a Short Closed order too (its entry is no longer finished) —
  // back to Order Confirmed with its balance STILL closed (closed_qty kept),
  // so it is marked Short Closed again once Step 11 is done again.
  const revertOrderDeliveredAfterStep11Undo = (orderId: string): Promise<boolean> =>
    data.orders.find(o => o.id === orderId)?.status === SHORT_CLOSED
      ? updateOrder(orderId, { status: 'Order Confirmed' }, { dispatchCancelClose: true, onlyIfStatusIn: [SHORT_CLOSED], logNote: `${STEP11_UNDO_LOG_NOTE} (balance stays closed)` })
      : updateOrder(orderId, { status: 'Order Confirmed' }, { step11Undone: true, onlyIfStatusIn: ['Delivered'], logNote: STEP11_UNDO_LOG_NOTE });

  // 2026-11-23: the opposite of the auto-Delivered mark. Called after every
  // dispatch entry save (qty edits), an entry delete, and the Dispatch page's
  // safety check. Moves the order back to Order Confirmed only if, in the
  // database right now, it is Delivered, has barrels left on the Dispatch
  // snapshot and was AUTO-marked Delivered (orderDeliveredButPendingInDb).
  // Conditional write (only while still Delivered) — one History Log line,
  // from the one tab that wins. Returns true if THIS call moved it.
  const revertOrderDeliveredIfPendingAgain = async (orderId: string): Promise<boolean> => {
    if (!(await orderDeliveredButPendingInDb(orderId))) return false;
    return updateOrder(orderId, { status: 'Order Confirmed' }, { pendingAgain: true, onlyIfStatusIn: ['Delivered'], logNote: PENDING_AGAIN_LOG_NOTE });
  };

  // "Order Pending for Dispatch" button in the Orders module: stamps
  // sent_to_dispatch_at on this ONE order, then assigns its SO number via
  // ensureSoNumbers (no-op if it already has one). The same update saves
  // dispatch_snapshot, a copy of the order read fresh from the DB, unless the
  // order already has one (it's never overwritten).
  // Returns the order's SO number, read fresh from the DB, for the toast.
  const sendOrderToDispatch = async (orderId: string): Promise<string | null> => {
    // Same allow-list as the button in Orders.tsx, so it can't be
    // triggered any other way by someone who isn't allowed.
    if (!canSendToDispatch(user?.email)) {
      throw new Error("You don't have permission to send orders to Dispatch.");
    }
    const { data: current, error: readError } = await supabase.from('orders').select('*').eq('id', orderId).maybeSingle();
    if (readError) throw readError;
    if (!current) throw new Error('Order not found.');
    const sentToDispatchAt = new Date().toISOString();
    const dbUpdates: Record<string, unknown> = { sent_to_dispatch_at: sentToDispatchAt };
    let dispatchSnapshot: Order['dispatchSnapshot'] = current.dispatch_snapshot;
    if (!dispatchSnapshot) {
      dispatchSnapshot = mapOrderFromDB(current);
      dbUpdates.dispatch_snapshot = dispatchSnapshot;
    }
    const { error } = await supabase.from('orders').update(dbUpdates).eq('id', orderId);
    if (error) {
      console.error('Error sending order to dispatch:', error);
      throw error;
    }
    setData(prev => ({
      ...prev,
      orders: prev.orders.map(o => o.id === orderId ? { ...o, sentToDispatchAt, dispatchSnapshot } : o)
    }));
    await ensureSoNumbers([orderId]);
    const { data: row } = await supabase.from('orders').select('so_number').eq('id', orderId).maybeSingle();
    return row?.so_number || null;
  };

  // Corrections from the dispatch form. Dispatch never writes order details to
  // the live order: only dispatch_snapshot changes, re-read fresh and with just
  // the corrected keys replaced (withDispatchFormDetails), so line items and
  // every other orders column stay as they are.
  const saveDispatchFormDetails = async (orderId: string, changes: DispatchFormDetails) => {
    const { data: current, error: readError } = await supabase.from('orders').select('*').eq('id', orderId).maybeSingle();
    if (readError) throw readError;
    if (!current) throw new Error('Order not found.');
    const base: Partial<Order> = current.dispatch_snapshot ?? mapOrderFromDB(current);
    const dispatchSnapshot = withDispatchFormDetails(base, changes);
    const { data: updated, error } = await supabase.from('orders').update({ dispatch_snapshot: dispatchSnapshot }).eq('id', orderId).select('id');
    if (error) {
      console.error('Error saving dispatch details:', error);
      throw error;
    }
    if (!updated || updated.length === 0) throw new Error("Nothing was changed — the order wasn't found or you don't have permission.");
    setData(prev => ({ ...prev, orders: prev.orders.map(o => o.id === orderId ? { ...o, dispatchSnapshot } : o) }));
    const fieldsBefore = Object.fromEntries(Object.keys(changes).map(k => [k, base[k as keyof Order] ?? null]));
    logActivity({
      module: 'dispatch_entries', recordId: orderId,
      recordLabel: `${current.so_number || orderId} · Dispatch details corrected`,
      action: 'update', before: fieldsBefore, after: changes,
    });
  };

  // Dispatch drawer's Edit popup: line items, value, transporter and delivery
  // dates of dispatch_snapshot, only while the order has no DO and no dispatch
  // entry. Never writes a live order column or dispatch_steps.
  const saveDispatchOrderCopy = async (orderId: string, openedSnapshot: Partial<Order>, changes: DispatchCopyChanges) => {
    if (!canEditDispatchOrderCopy(user?.email) || isReadOnlyUser) throw new Error("You don't have permission to edit Dispatch's copy of an order.");
    const { data: current, error: readError } = await supabase.from('orders').select('*').eq('id', orderId).maybeSingle();
    if (readError) throw readError;
    if (!current) throw new Error('Order not found.');
    if (!current.sent_to_dispatch_at || !AUTO_DELIVERED_FROM_STATUSES.includes(current.status)) throw new Error(STALE_MSG);
    const [dos, entries] = await Promise.all([
      supabase.from('stock_movements').select('id').eq('type', 'outward').eq('order_id', orderId).limit(1),
      supabase.from('dispatch_entries').select('id').eq('order_id', orderId).limit(1),
    ]);
    if (dos.error) throw dos.error;
    if (entries.error) throw entries.error;
    if (dos.data.length || entries.data.length) throw new Error(DISPATCH_COPY_LOCKED_MSG);
    const base: Partial<Order> | null = current.dispatch_snapshot;
    if (!base || !sameJsonContent(base, openedSnapshot)) throw new Error(STALE_MSG);
    const next: Record<string, unknown> = { ...base, items: changes.items };
    next.value = orderFormTotals({ ...base, items: changes.items }).grandTotal;
    for (const field of ['transporter', 'promisedDeliveryDate', 'estimatedDeliveryDate'] as const) {
      if ((changes[field] || '') === (base[field] || '')) continue;
      if (changes[field]) next[field] = changes[field];
      else delete next[field];
    }
    const dispatchSnapshot = next as Partial<Order>;
    const { data: updated, error } = await supabase.from('orders').update({ dispatch_snapshot: dispatchSnapshot })
      .eq('id', orderId).in('status', [...AUTO_DELIVERED_FROM_STATUSES]).select('id');
    if (error) {
      console.error('Error saving dispatch copy:', error);
      throw error;
    }
    if (!updated || updated.length === 0) throw new Error("Nothing was changed — the order's status changed or you don't have permission.");
    setData(prev => ({ ...prev, orders: prev.orders.map(o => o.id === orderId ? { ...o, dispatchSnapshot } : o) }));
    // logActivity keeps only the keys that differ.
    const logged = (s: Partial<Order>) => ({
      items: s.items, value: s.value, transporter: s.transporter,
      promisedDeliveryDate: s.promisedDeliveryDate, estimatedDeliveryDate: s.estimatedDeliveryDate,
    });
    logActivity({
      module: 'orders', recordId: orderId,
      recordLabel: `${current.so_number || orderId} · Dispatch copy edited`,
      action: 'update', before: logged(base), after: logged(dispatchSnapshot),
    });
  };

  // Assigns a Sales Order number (SO-YYYY-NNN) to each given order that
  // doesn't have one yet — oldest first, so older orders get smaller numbers.
  // Writes ONLY so_number, and only where it's still null (.is null guard),
  // so an already-assigned number is never overwritten. Numbers are computed
  // from a fresh DB read (not local state); a 23505 on
  // orders_so_number_unique means another tab took that number at the same
  // moment, so re-fetch and retry — same idea as insertWithIdRetry().
  const ensureSoNumbers = async (orderIds: string[]) => {
    const targets = data.orders
      .filter(o => orderIds.includes(o.id) && !o.soNumber)
      .sort((a, b) => (a.created_at || a.poDate || '').localeCompare(b.created_at || b.poDate || ''));
    for (const order of targets) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const { data: rows, error: fetchErr } = await fetchAllRows(() => supabase.from('orders').select('so_number').not('so_number', 'is', null).order('id'));
        if (fetchErr) { console.error('Error fetching SO numbers:', fetchErr); return; }
        const soNumber = generateId('SO', (rows || []).map((r: any) => r.so_number));
        const { data: updated, error } = await supabase
          .from('orders')
          .update({ so_number: soNumber })
          .eq('id', order.id)
          .is('so_number', null)
          .select('so_number');
        if (!error) {
          let finalSo: string | null = updated && updated.length > 0 ? soNumber : null;
          if (!finalSo) {
            // Nothing updated — another tab assigned one first; pick up theirs.
            const { data: cur } = await supabase.from('orders').select('so_number').eq('id', order.id).maybeSingle();
            finalSo = cur?.so_number || null;
          }
          if (finalSo) {
            setData(prev => ({ ...prev, orders: prev.orders.map(o => o.id === order.id ? { ...o, soNumber: finalSo! } : o) }));
          }
          break;
        }
        const isSoCollision = error.code === '23505' && String(error.message || '').includes('orders_so_number_unique');
        if (!isSoCollision || attempt === 2) {
          console.error('Error assigning SO number:', error);
          break;
        }
      }
    }
  };

  const deleteOrder = async (id: string) => {
    if (isOrderViewOnly(user?.email)) refuseOrderViewOnly();
    const before = data.orders.find(o => o.id === id);
    const { error } = await supabase.from('orders').delete().eq('id', id);
    if (!error) {
      setData(prev => ({ ...prev, orders: prev.orders.filter(o => o.id !== id) }));
      logActivity({ module: 'orders', recordId: id, recordLabel: before?.cust || id, action: 'delete', before });
    } else {
      console.error('Error deleting order:', error);
      throw error;
    }
  };

  // Dispatch (Order → Dispatch phase). One or more dispatch_entries rows per
  // order (partial dispatch keeps the same order), created manually via the
  // "+ New Dispatch Entry" flow — mirrors the
  // real-world manual Google Form fill for the HTPL Self Pickup FMS / HTPL
  // Delivery FMS.
  const addDispatchEntry = async (orderId: string, type: DispatchFulfillmentType, extra?: Partial<DispatchEntry>) => {
    const newEntry: DispatchEntry = {
      id: generateId('DSP', data.dispatchEntries.map(d => d.id)),
      orderId,
      fulfillmentType: type,
      docLinkStatus: 'not_uploaded',
      // 2026-09-19: who created this dispatch entry, at the user's request —
      // stamped here (not by the caller) so every entry gets it consistently,
      // same "acting person" identity used for Gmail sending (SendEmailModal.tsx).
      createdBy: activeDoer?.email ?? user?.email ?? undefined,
      ...extra,
    };
    const { error, finalRecord } = await insertWithIdRetry<DispatchEntry>(
      'dispatch_entries',
      newEntry,
      mapDispatchEntryToDB,
      'DSP',
      () => allColumnValues('dispatch_entries', 'id'),
    );
    if (!error) {
      setData(prev => ({ ...prev, dispatchEntries: [finalRecord, ...prev.dispatchEntries] }));
      const order = data.orders.find(o => o.id === orderId);
      logActivity({ module: 'dispatch_entries', recordId: finalRecord.id, recordLabel: order?.poNo || finalRecord.id, action: 'insert', after: finalRecord });
      return finalRecord;
    } else {
      console.error('Error adding dispatch entry:', error);
      throw error;
    }
  };

  const updateDispatchEntry = async (id: string, updates: Partial<DispatchEntry>) => {
    const before = data.dispatchEntries.find(d => d.id === id);
    // 2026-12-21: no lowering an entry's qty once its order's balance is
    // closed / Short Closed (BALANCE_CLOSED_QTY_MSG) — Reopen first.
    if (before && updates.items && orderBalanceClosed(data.orders.find(o => o.id === before.orderId))
        && lowersEntryQty(before.items, updates.items)) {
      flashErrorToast(BALANCE_CLOSED_QTY_MSG);
      throw new Error(BALANCE_CLOSED_QTY_MSG);
    }
    const dbUpdates = mapDispatchEntryToDB(updates);
    // 2026-09-19: who last edited this entry, at the user's request — stamped
    // here (not by the caller) so every update gets it consistently, same
    // "acting person" identity used for Gmail sending (SendEmailModal.tsx).
    // Deliberately NOT set on insert (addDispatchEntry has its own createdBy
    // stamp above) — updatedBy stays undefined until a real edit happens, so
    // the UI can tell "never edited" apart from "edited by the same person
    // who created it".
    dbUpdates.updated_by = activeDoer?.email ?? user?.email ?? null;
    const { error } = await supabase.from('dispatch_entries').update(dbUpdates).eq('id', id);
    if (!error) {
      const updatesWithStamp = { ...updates, updatedBy: dbUpdates.updated_by ?? undefined };
      setData(prev => ({
        ...prev,
        dispatchEntries: prev.dispatchEntries.map(d => d.id === id ? { ...d, ...updatesWithStamp } : d)
      }));
      const after = before ? { ...before, ...updatesWithStamp } : updatesWithStamp;
      const order = data.orders.find(o => o.id === (after as DispatchEntry).orderId);
      logActivity({ module: 'dispatch_entries', recordId: id, recordLabel: order?.poNo || id, action: 'update', before, after });
    } else {
      console.error('Error updating dispatch entry:', error);
      throw error;
    }
  };

  // Stamps email_sent_at on ONE dispatch entry after "Email to Client"
  // succeeds (SendEmailModal's onSent) — moves it to the Email Sent tab in
  // Dispatch.tsx. Writes only that column; re-sending just refreshes it.
  // 2026-11-03: also records docs_sent_via = 'email' (vs 'whatsapp').
  const markDispatchEmailSent = async (id: string) => {
    const emailSentAt = new Date().toISOString();
    const { error } = await supabase.from('dispatch_entries').update({ email_sent_at: emailSentAt, docs_sent_via: 'email' }).eq('id', id);
    if (error) {
      console.error('Error marking dispatch email sent:', error);
      throw error;
    }
    setData(prev => ({
      ...prev,
      dispatchEntries: prev.dispatchEntries.map(d => d.id === id ? { ...d, emailSentAt, docsSentVia: 'email' as const } : d)
    }));
  };

  // 2026-11-03: Dispatch Step 11 "Send through WhatsApp" — records that the
  // documents were sent on WhatsApp (outside the app; nothing is sent). Sets
  // email_sent_at too, so every "documents sent" check treats it like an
  // email. Only while the entry is not sent yet: returns null if it already
  // was (someone else, or a stale screen) — nothing is changed then.
  // `at`: the time to record (default now) — Undo uses it to put a mark back.
  const markDispatchDocsSentWhatsApp = async (id: string, at?: string): Promise<string | null> => {
    const sentAt = at || new Date().toISOString();
    const { data: rows, error } = await supabase.from('dispatch_entries')
      .update({ email_sent_at: sentAt, docs_sent_via: 'whatsapp' })
      .eq('id', id).is('email_sent_at', null).select('id');
    if (error) throw error;
    if (!rows || rows.length === 0) return null;
    setData(prev => ({
      ...prev,
      dispatchEntries: prev.dispatchEntries.map(d => d.id === id ? { ...d, emailSentAt: sentAt, docsSentVia: 'whatsapp' as const } : d)
    }));
    return sentAt;
  };

  // 2026-11-03: takes back a WhatsApp "documents sent" (Undo of Step 11, or a
  // failed Step 11 write right after the mark). Only a WhatsApp mark — an
  // emailed entry is never touched. Returns false if there was none.
  const clearDispatchDocsSentWhatsApp = async (id: string): Promise<boolean> => {
    const { data: rows, error } = await supabase.from('dispatch_entries')
      .update({ email_sent_at: null, docs_sent_via: null })
      .eq('id', id).eq('docs_sent_via', 'whatsapp').select('id');
    if (error) throw error;
    if (!rows || rows.length === 0) return false;
    setData(prev => ({
      ...prev,
      dispatchEntries: prev.dispatchEntries.map(d => d.id === id ? { ...d, emailSentAt: undefined, docsSentVia: undefined } : d)
    }));
    return true;
  };

  // 2026-10-30: stamps bhiwandi_email_sent_at on ONE dispatch entry after
  // the Bhiwandi email succeeds — Dispatch Step 9's proof. Same pattern as
  // markDispatchEmailSent: writes only that column.
  const markDispatchBhiwandiEmailSent = async (id: string) => {
    const bhiwandiEmailSentAt = new Date().toISOString();
    const { error } = await supabase.from('dispatch_entries').update({ bhiwandi_email_sent_at: bhiwandiEmailSentAt }).eq('id', id);
    if (error) {
      console.error('Error marking Bhiwandi email sent:', error);
      throw error;
    }
    setData(prev => ({
      ...prev,
      dispatchEntries: prev.dispatchEntries.map(d => d.id === id ? { ...d, bhiwandiEmailSentAt } : d)
    }));
    const before = data.dispatchEntries.find(d => d.id === id);
    const order = data.orders.find(o => o.id === before?.orderId);
    logActivity({
      module: 'dispatch_entries', recordId: id,
      recordLabel: `${order?.soNumber || before?.orderId || id} · ${before?.invoiceNumber ? `INV ${before.invoiceNumber} · ` : ''}Email sent to Bhiwandi`,
      action: 'update', before: { bhiwandi_email_sent_at: before?.bhiwandiEmailSentAt ?? null }, after: { bhiwandi_email_sent_at: bhiwandiEmailSentAt },
    });
  };

  // 2026-12-15: Dispatch Step 9 "Send invoice to Bhiwandi for this dispatch?"
  // yes = ✓ Yes (stamps bhiwandi_invoice_yes_at / _by, only if not answered
  // yet); !yes = "↶ Change answer" (clears both, only while no Bhiwandi email
  // was sent). Writes only those two columns. Returns false when the database
  // row no longer matched (answered / emailed elsewhere) — nothing changed.
  const setDispatchBhiwandiInvoiceYes = async (id: string, yes: boolean, by: string | null) => {
    const before = data.dispatchEntries.find(d => d.id === id);
    const patch = yes
      ? { bhiwandi_invoice_yes_at: new Date().toISOString(), bhiwandi_invoice_yes_by: by }
      : { bhiwandi_invoice_yes_at: null, bhiwandi_invoice_yes_by: null };
    let q = supabase.from('dispatch_entries').update(patch).eq('id', id);
    q = yes ? q.is('bhiwandi_invoice_yes_at', null) : q.is('bhiwandi_email_sent_at', null);
    const { data: rows, error } = await q.select('id');
    if (error) throw error;
    if (!rows?.length) return false;
    setData(prev => ({
      ...prev,
      dispatchEntries: prev.dispatchEntries.map(d => d.id === id
        ? { ...d, bhiwandiInvoiceYesAt: patch.bhiwandi_invoice_yes_at || undefined, bhiwandiInvoiceYesBy: patch.bhiwandi_invoice_yes_by || undefined }
        : d)
    }));
    const order = data.orders.find(o => o.id === before?.orderId);
    logActivity({
      module: 'dispatch_entries', recordId: id,
      recordLabel: `${order?.soNumber || before?.orderId || id} · ${before?.invoiceNumber ? `INV ${before.invoiceNumber} · ` : ''}Step 9 Send invoice to Bhiwandi? · ${yes ? 'Yes' : 'Answer changed (question asked again)'}`,
      action: 'update',
      before: { bhiwandi_invoice_yes_at: before?.bhiwandiInvoiceYesAt ?? null, bhiwandi_invoice_yes_by: before?.bhiwandiInvoiceYesBy ?? null },
      after: patch,
    });
    return true;
  };

  // 2026-10-26: deleting a dispatch entry RESETS its round on the Dispatch
  // board and deletes that round's DO(s), putting their stock back — all in
  // ONE database transaction, delete_dispatch_entry_reset (supabase/
  // migrations/20261026120000_dispatch_delete_with_dos.sql), so a failure
  // anywhere deletes nothing. For the entry's order + round it deletes the
  // linked Outward DOs (stock added back by delete_outward_movement, the same
  // function Stock Movements → Outward → Delete uses), every dispatch_steps
  // row (Steps 1–7 and the entry's 8–11) and the entry, so the order restarts
  // at the round's first step (Step 1 for round 1, Step 5 for a later round —
  // Steps 1–4 are once per order). A 'Delivered' order goes back to 'Order
  // Confirmed'. SO No., order id, sent_to_dispatch_at and uploaded files are
  // never touched. Only the order's LATEST entry can be deleted, and only
  // while the next round has no steps recorded (rounds are numbered by entry
  // order, see saveEntryStepRows). Imported entries: only the entry goes.
  const deleteDispatchEntry = async (id: string): Promise<{ deletedSteps: any[]; restartStep?: number; deletedDoIds: string[] }> => {
    // Same allow-list as the Delete buttons (mis@ / shishir@), so it can't
    // be triggered any other way by someone who isn't allowed (the database
    // function checks it again).
    if (!canDeleteRecords(user?.email)) throw new Error('Only MIS / Shishir can delete dispatch entries');
    const before = data.dispatchEntries.find(d => d.id === id);
    const order = data.orders.find(o => o.id === before?.orderId);
    // 2026-12-21 (TKT-2026-034): no deleting an entry of an order whose
    // balance is closed / Short Closed — it would leave barrels pending on a
    // closed order. This screen's copy first, then the database right now.
    const refuseClosed = () => { flashErrorToast(BALANCE_CLOSED_QTY_MSG); throw new Error(BALANCE_CLOSED_QTY_MSG); };
    if (orderBalanceClosed(order)) refuseClosed();
    {
      const { data: entryRow, error: entryErr } = await supabase.from('dispatch_entries').select('order_id').eq('id', id).maybeSingle();
      if (entryErr) throw entryErr;
      const orderId = entryRow?.order_id ?? before?.orderId;
      if (orderId) {
        const { data: od, error: odErr } = await supabase.from('orders').select('status, closed_qty').eq('id', orderId).maybeSingle();
        if (odErr) throw odErr;
        if (orderBalanceClosed({ status: od?.status, closedQty: od?.closed_qty })) refuseClosed();
      }
    }
    const actor = activeDoer?.email ?? user?.email ?? null;
    const { data: res, error } = await supabase.rpc('delete_dispatch_entry_reset', { p_entry_id: id, p_actor: actor });
    if (error) {
      console.error('Error deleting dispatch entry:', error);
      throw error;
    }
    const orderId: string = res?.order_id ?? before?.orderId;
    const deletedSteps: any[] = res?.deleted_steps ?? [];
    const dos: any[] = res?.dos ?? [];
    const restartStep: number | undefined = res?.restart_step ?? undefined;
    setData(prev => ({
      ...prev,
      dispatchEntries: prev.dispatchEntries.filter(d => d.id !== id),
      orders: res?.was_delivered ? prev.orders.map(o => o.id === orderId ? { ...o, status: 'Order Confirmed' } : o) : prev.orders,
    }));
    logActivity({ module: 'dispatch_entries', recordId: id, recordLabel: order?.poNo || id, action: 'delete', before });
    // Same History Log row Stock Movements writes when a DO is deleted there.
    for (const d of dos) {
      logActivity({
        module: 'stock_movements', recordId: d.id,
        recordLabel: `DO ${d.do_number || '—'} · ${d.product_name} · Lot ${d.wh_lot_no || '—'}`,
        action: 'delete', before: d.movement,
      });
    }
    if (restartStep !== undefined) {
      logActivity({
        module: 'dispatch_steps', recordId: orderId,
        recordLabel: `${order?.soNumber || '—'} · ${orderId} · Dispatch reset to Step ${restartStep}`,
        action: 'delete',
        before: {
          entry_id: id, round: res.round, steps: deletedSteps,
          dos: dos.map(d => ({
            do_number: d.do_number, lot_no: d.wh_lot_no, warehouse: d.warehouse,
            barrels_added_back: d.articles_added, quantity_added_back: d.qty_added,
            lot_unfinished: d.unfinished, was_emailed: !!d.email_sent_at,
          })),
          ...(res.was_delivered ? { status: 'Delivered' } : {}),
        },
      });
    }
    return { deletedSteps, restartStep, deletedDoIds: dos.map(d => d.id as string) };
  };

  // Tickets (internal issue-tracking). One row per ticket, no threaded
  // replies — see src/pages/TicketRaise.tsx / TicketResolver.tsx.
  const addTicket = async (t: Ticket) => {
    const { error, finalRecord } = await insertWithIdRetry<Ticket>(
      'tickets',
      t,
      mapTicketToDB,
      'TKT',
      () => allColumnValues('tickets', 'id'),
    );
    if (!error) {
      setData(prev => ({ ...prev, tickets: [finalRecord, ...prev.tickets] }));
      logActivity({ module: 'tickets', recordId: finalRecord.id, recordLabel: finalRecord.subject || finalRecord.id, action: 'insert', after: finalRecord });
    } else {
      console.error('Error adding ticket:', error);
      throw error;
    }
  };

  // 2026-11-18: a submitted ticket's content (subject, description, module,
  // priority, attachment, who raised it) is never editable — by anyone, admins
  // included. Only the resolver fields can be written: status, resolution
  // note, resolved by (the admin Resolution panel in DetailPanel.tsx). Any
  // other key is dropped here, whatever a caller passes.
  const updateTicket = async (id: string, updatesIn: TicketResolverUpdate) => {
    const updates: TicketResolverUpdate = {};
    for (const k of TICKET_RESOLVER_FIELDS) if (k in updatesIn) (updates as any)[k] = (updatesIn as any)[k];
    if (Object.keys(updates).length === 0) return;
    const before = data.tickets.find(t => t.id === id);
    const dbUpdates = mapTicketToDB(updates);
    const { error } = await supabase.from('tickets').update(dbUpdates).eq('id', id);
    if (!error) {
      setData(prev => ({
        ...prev,
        tickets: prev.tickets.map(t => t.id === id ? { ...t, ...updates } : t)
      }));
      const after = before ? { ...before, ...updates } : updates;
      logActivity({ module: 'tickets', recordId: id, recordLabel: (after as Ticket).subject || id, action: 'update', before, after });
    } else {
      console.error('Error updating ticket:', error);
      throw error;
    }
  };

  // 2026-12-03: note-section images. Separate from updateTicket (which only takes
  // resolver fields). Uploads the files, then appends them to note_images on the
  // latest copy of the row, so two people adding images at once don't wipe each
  // other. The database only lets the raiser or an admin do this, and only by adding.
  const addTicketNoteImages = async (id: string, files: File[]) => {
    if (files.length === 0) return;
    const added: TicketNoteImage[] = [];
    for (const f of files) {
      const safeName = f.name.replace(/[^a-zA-Z0-9.-]/g, '_');
      const path = await uploadToS3(f, `tickets/${id}/note/${Date.now()}_${safeName}`);
      if (!path) throw new Error(`Could not upload ${f.name}`);
      added.push({ path, name: f.name, by: stampName(), byEmail: user?.email || '', at: new Date().toISOString() });
    }
    const { data: row, error: readErr } = await supabase.from('tickets').select('note_images').eq('id', id).single();
    if (readErr) throw readErr;
    const noteImages = [...(Array.isArray(row?.note_images) ? row.note_images : []), ...added];
    const { error } = await supabase.from('tickets').update({ note_images: noteImages, updated_at: new Date().toISOString() }).eq('id', id);
    if (error) { console.error('Error adding ticket note images:', error); throw error; }
    setData(prev => ({ ...prev, tickets: prev.tickets.map(t => t.id === id ? { ...t, noteImages } : t) }));
    const before = data.tickets.find(t => t.id === id);
    logActivity({ module: 'tickets', recordId: id, recordLabel: before?.subject || id, action: 'update',
      before: { noteImages: before?.noteImages || [] }, after: { noteImages } });
  };

  const fixPhone =(v: any): string => {
    if (v == null) return '';
    const s = String(v).trim();
    if (/^[0-9.]+[eE][+\-]?[0-9]+$/.test(s)) return String(Math.round(Number(s)));
    return s;
  };

  const mapCustomerFromDB = (c: any): Customer => {
    const contacts: Contact[] = [];
    // Slots C1…C5 (CONTACT_SLOTS). A slot loads if ANY of its columns has a
    // value — a phone-only contact must load too, or saving the form would
    // clear it (the save writes every slot).
    CONTACT_SLOTS.forEach((col, i) => {
      const extraEmails = c[`${col}_extra_emails`], extraPhones = c[`${col}_extra_phones`];
      if (!(c[`${col}_name`] || c[`${col}_email`] || c[`${col}_phone`] || c[`${col}_designation`] || extraEmails?.length || extraPhones?.length)) return;
      contacts.push({
        id: `C${i + 1}`, name: c[`${col}_name`] || '', role: c[`${col}_designation`] || '', email: c[`${col}_email`] || '',
        extraEmails: extraEmails || undefined, phone: fixPhone(c[`${col}_phone`]), extraPhones: extraPhones || undefined,
        ...(i === 0 ? { isPrimary: true } : {}),
      });
    });
    if (contacts.length === 0) {
      contacts.push({ id: 'C1', name: '', role: 'Purchase', email: '', isPrimary: true });
    }

    const primarySite: Site = {
      id: 'S1',
      name: c.site_name || 'Main Office',
      city: c.city || '',
      state: c.state || '',
      address: c.billing_address || '',
      fullAddress: c.billing_address || '',
      dispatchAddress: c.dispatch_address || '',
      transporter: c.preferred_transporter || '',
      leadTimeNote: c.lead_time_note || '',
      pincode: c.pincode || '',
      gstin: c.site_gstin || '',
      isPrimary: true,
      contacts,
    };

    const toNum = (v: any, fallback = 0) => v != null && v !== '' ? Number(v) || fallback : fallback;
    const toNumOrUndef = (v: any) => v != null && v !== '' ? Number(v) || undefined : undefined;

    const nextOrder1 = c.next_order_product1
      ? { product: c.next_order_product1, qty: toNumOrUndef(c.next_order_qty1), date: c.next_order_date1 || undefined }
      : undefined;
    const nextOrder2 = c.next_order_product2
      ? { product: c.next_order_product2, qty: toNumOrUndef(c.next_order_qty2), date: c.next_order_date2 || undefined }
      : undefined;

    return {
      id: c.customer_id,
      code: c.customer_id,
      name: c.company_name || '',
      seg: c.industry_segment || '',
      gstin: c.gstin || '',
      pan: c.pan || '',
      inco: c.incoterms || 'Ex-Works',
      curr: c.currency || 'INR',
      pay: c.payment_terms || '',
      tier: c.tier ?? 'New',
      turnover: toNum(c.last_fy_turnover),
      revenue: toNum(c.revenue_ytd),
      ratingPayment: toNum(c.payment_rating) * 10,
      ratingOrders:  toNum(c.orders_rating)  * 10,
      ratingTrend:   toNum(c.trend_rating)   * 10,
      overallRating: toNumOrUndef(c.overall_rating),
      creditLimit: toNumOrUndef(c.credit_limit),
      crossSellOpportunities: c.cross_sell_opportunities || '',
      notes: c.notes || '',
      totalQuotes: toNum(c.total_quotes),
      createdBy: c.created_by || '',
      createdDate: c.created_date || '',
      modifiedBy: c.modified_by || '',
      modifiedDate: c.modified_date || '',
      nextOrder1,
      nextOrder2,
      nextOrders: [nextOrder1?.product, nextOrder2?.product].filter(Boolean) as string[],
      customerType: c.customer_type || '',
      crm: c.crm || '',
      fulfilmentType: c.fulfilment_type || '',
      customerStatus: c.customer_status === 'lead' ? 'lead' : 'customer',
      leadSource: c.lead_source || undefined,
      linkedEnquiryId: c.linked_enquiry_id || undefined,
      firstEnquiryDate: c.first_enquiry_date || undefined,
      productInterest: c.product_interest || undefined,
      promotedAt: c.promoted_at || undefined,
      promotedBy: c.promoted_by || undefined,
      reviewedAt: c.reviewed_at || undefined,
      reviewedBy: c.reviewed_by || undefined,
      reqDocInvoice: !!c.req_doc_invoice,
      reqDocLr: !!c.req_doc_lr,
      reqDocEwayBill: !!c.req_doc_eway_bill,
      reqDocCoa: !!c.req_doc_coa,
      reqDocSupplierPortal: !!c.req_doc_supplier_portal,
      reqDocTermCard: !!c.req_doc_term_card,
      // Main Office (S1) only — the customers row itself. Each branch / plant
      // is its own customer record.
      sites: [primarySite],
    };
  };

  const mapCustomerToDB = (c: Partial<Customer>) => {
    const primarySite = c.sites?.[0];
    const contacts = primarySite?.contacts ?? [];

    const obj: any = {};
    if ('id' in c || 'code' in c) obj.customer_id = c.id ?? c.code;
    if ('name' in c)   obj.company_name  = c.name;
    if ('seg' in c)    obj.industry_segment = c.seg;
    if ('gstin' in c)  obj.gstin         = c.gstin;
    if ('pan' in c)    obj.pan           = c.pan ?? null;
    if ('inco' in c)   obj.incoterms     = c.inco;
    if ('curr' in c)   obj.currency      = c.curr;
    if ('pay' in c)    obj.payment_terms  = c.pay;
    if ('tier' in c)   obj.tier          = (c.tier === 'New') ? null : c.tier;
    if ('turnover' in c)      obj.last_fy_turnover = c.turnover ?? null;
    if ('revenue' in c)       obj.revenue_ytd      = c.revenue ?? null;
    if ('ratingPayment' in c) obj.payment_rating = (c.ratingPayment ?? 0) / 10;
    if ('ratingOrders'  in c) obj.orders_rating  = (c.ratingOrders  ?? 0) / 10;
    if ('ratingTrend'   in c) obj.trend_rating   = (c.ratingTrend   ?? 0) / 10;
    if ('creditLimit' in c)   obj.credit_limit   = c.creditLimit ?? null;
    if ('crossSellOpportunities' in c) obj.cross_sell_opportunities = c.crossSellOpportunities ?? null;
    if ('notes' in c)  obj.notes = c.notes ?? null;
    if ('createdBy' in c)   obj.created_by   = c.createdBy;
    if ('createdDate' in c) obj.created_date  = c.createdDate ?? null;
    if ('modifiedBy' in c)  obj.modified_by   = c.modifiedBy ?? null;
    if ('modifiedDate' in c) obj.modified_date = c.modifiedDate ?? null;
    if ('customerType' in c) obj.customer_type = c.customerType ?? null;
    if ('crm' in c) obj.crm = c.crm || null;
    if ('fulfilmentType' in c) obj.fulfilment_type = c.fulfilmentType || null;
    // Customer Lead fields — only written when present on the object, so a
    // plain customer save never sends them (and never touches customer_status).
    if ('customerStatus' in c && c.customerStatus) obj.customer_status = c.customerStatus;
    if ('promotedAt' in c) obj.promoted_at = c.promotedAt || null;
    if ('leadSource' in c)       obj.lead_source        = c.leadSource || null;
    if ('linkedEnquiryId' in c)  obj.linked_enquiry_id  = c.linkedEnquiryId || null;
    if ('firstEnquiryDate' in c) obj.first_enquiry_date = c.firstEnquiryDate || null;
    if ('productInterest' in c)  obj.product_interest   = c.productInterest || null;
    // promoted_by is written only by the promote_lead DB function.
    // Review mode KEEP / Un-keep — only written when present.
    if ('reviewedAt' in c) obj.reviewed_at = c.reviewedAt || null;
    if ('reviewedBy' in c) obj.reviewed_by = c.reviewedBy || null;
    // Required dispatch documents — only written when present.
    if ('reqDocInvoice' in c)        obj.req_doc_invoice         = !!c.reqDocInvoice;
    if ('reqDocLr' in c)             obj.req_doc_lr              = !!c.reqDocLr;
    if ('reqDocEwayBill' in c)       obj.req_doc_eway_bill       = !!c.reqDocEwayBill;
    if ('reqDocCoa' in c)            obj.req_doc_coa             = !!c.reqDocCoa;
    if ('reqDocSupplierPortal' in c) obj.req_doc_supplier_portal = !!c.reqDocSupplierPortal;
    if ('reqDocTermCard' in c)       obj.req_doc_term_card       = !!c.reqDocTermCard;

    // Primary site → flat address columns
    if (primarySite) {
      obj.site_name             = primarySite.name || null;
      obj.city                  = primarySite.city || null;
      obj.state                 = primarySite.state || null;
      obj.billing_address       = primarySite.fullAddress || primarySite.address || null;
      obj.pincode               = primarySite.pincode || null;
      obj.site_gstin            = primarySite.gstin ?? null;
      obj.dispatch_address      = primarySite.dispatchAddress ?? null;
      obj.preferred_transporter = primarySite.transporter ?? null;
      obj.lead_time_note        = primarySite.leadTimeNote ?? null;
    }

    // Flat contact columns — the form's contacts in order fill slots C1…C5
    // (primary_contact, contact2 … contact5). Only when the Main Office is
    // being saved (sites present): then EVERY slot is written, and a slot with
    // no contact is cleared, so a contact removed in the form is removed here
    // too instead of lingering / duplicating after the others shift up.
    if (primarySite) {
      CONTACT_SLOTS.forEach((col, i) => {
        const ct = contacts[i];
        obj[`${col}_name`]         = ct?.name || null;
        obj[`${col}_designation`]  = ct?.role || null;
        obj[`${col}_email`]        = ct?.email || null;
        obj[`${col}_extra_emails`] = ct?.extraEmails?.length ? ct.extraEmails : null;
        obj[`${col}_phone`]        = ct?.phone || null;
        obj[`${col}_extra_phones`] = ct?.extraPhones?.length ? ct.extraPhones : null;
      });
    }

    // Next orders
    if ('nextOrder1' in c) {
      obj.next_order_product1 = c.nextOrder1?.product ?? null;
      obj.next_order_qty1     = c.nextOrder1?.qty ?? null;
      obj.next_order_date1    = c.nextOrder1?.date ?? null;
    }
    if ('nextOrder2' in c) {
      obj.next_order_product2 = c.nextOrder2?.product ?? null;
      obj.next_order_qty2     = c.nextOrder2?.qty ?? null;
      obj.next_order_date2    = c.nextOrder2?.date ?? null;
    }

    return obj;
  };

  const addCustomer = async (customer: Customer) => {
    // mapCustomerToDB derives customer_id from `c.id ?? c.code` — every call
    // site sets `id`, so `code` is never the value actually written or
    // constrained; regenerating `.id` alone (what insertWithIdRetry does) is
    // sufficient to resolve a customer_id collision. `code` has no DB
    // uniqueness constraint of its own and doesn't need parallel retry.
    const { error, finalRecord } = await insertWithIdRetry<Customer>(
      'customers',
      customer,
      mapCustomerToDB,
      // Leads are numbered LEAD-YYYY-NNN, so an id collision retries with the
      // same prefix instead of turning the lead into a CUST- id.
      customer.customerStatus === 'lead' ? 'LEAD' : 'CUST',
      () => allColumnValues('customers', 'customer_id'),
    );
    if (!error) {
      setData(prev => ({ ...prev, customers: [...prev.customers, finalRecord] }));
      logActivity({ module: 'customers', recordId: finalRecord.id, recordLabel: finalRecord.name, action: 'insert', after: finalRecord });
      // The saved record — its id can differ from the one passed in (id
      // collision retry), and callers store it on documents as customer_id.
      return finalRecord;
    } else {
      console.error('Error adding customer:', error);
      throw error;
    }
  };

  const updateCustomer = async (id: string, updatesIn: Partial<Customer>) => {
    const before = data.customers.find(c => c.id === id);
    // A customer can never be turned back into a lead from the app (an admin
    // corrects that in the database). An update only ever moves lead →
    // customer (Promote); a lead is only created by addCustomer. So
    // customerStatus 'lead' is never written by an update.
    const { customerStatus, ...rest } = updatesIn;
    const updates: Partial<Customer> = customerStatus === 'lead' ? rest : updatesIn;
    const { error } = await supabase.from('customers').update(mapCustomerToDB(updates)).eq('customer_id', id);
    if (!error) {
      setData(prev => ({
        ...prev,
        customers: prev.customers.map(c => c.id === id ? { ...c, ...updates } : c)
      }));
      const after = before ? { ...before, ...updates } : updates;
      logActivity({ module: 'customers', recordId: id, recordLabel: (after as Customer).name || id, action: 'update', before, after });
    } else {
      console.error('Error updating customer:', error);
      throw error;
    }
  };

  const deleteCustomer = async (id: string) => {
    const before = data.customers.find(c => c.id === id);
    const { error } = await supabase.from('customers').delete().eq('customer_id', id);
    if (!error) {
      setData(prev => ({
        ...prev,
        customers: prev.customers.filter(c => c.id !== id)
      }));
      logActivity({ module: 'customers', recordId: id, recordLabel: before?.name || id, action: 'delete', before });
    } else {
      console.error('Error deleting customer:', error);
    }
  };

  // Customer Lead page's Delete (admin only). Unlike deleteCustomer it can
  // only ever remove a LEAD row (customer_status = 'lead' is part of the
  // delete itself), and it throws on failure — including a delete that
  // removed nothing (RLS / no longer a lead) — so the page can show it.
  // Logged exactly like a customer delete.
  const deleteLead = async (id: string) => {
    const before = data.customers.find(c => c.id === id);
    const { data: rows, error } = await supabase
      .from('customers').delete()
      .eq('customer_id', id).eq('customer_status', 'lead')
      .select('customer_id');
    if (error) throw error;
    if (!rows || rows.length === 0) throw new Error('Nothing was deleted — this record is no longer a lead, or you don\'t have permission.');
    setData(prev => ({ ...prev, customers: prev.customers.filter(c => c.id !== id) }));
    logActivity({ module: 'customers', recordId: id, recordLabel: before?.name || id, action: 'delete', before });
  };

  // Save & Promote (lead → customer) in ONE DB transaction via the
  // promote_lead function (supabase/migrations/20261005_lead_promote_merge.sql):
  // saves the form's columns, flips customer_status, stamps promoted_at /
  // promoted_by and writes the History Log row itself — so no logActivity
  // here. Refuses a GSTIN already used in Customer Master (DUPLICATE_GSTIN:…).
  const promoteLead = async (id: string, fields: Partial<Customer>): Promise<Customer> => {
    const { customer_id: _id, customer_status: _status, promoted_at: _pa, reviewed_at: _ra, reviewed_by: _rb, ...pFields } = mapCustomerToDB(fields);
    const { data: row, error } = await supabase.rpc('promote_lead', {
      p_id: id, p_fields: pFields, p_actor_email: user?.email ?? null, p_actor_name: stampName(),
    });
    if (error) throw error;
    const promoted = mapCustomerFromDB(row);
    setData(prev => ({ ...prev, customers: prev.customers.map(c => c.id === id ? promoted : c) }));
    return promoted;
  };

  // Merge a lead into a Customer Master record — MIS only (canMerge; the DB
  // function checks the same email and raises MERGE_NOT_ALLOWED otherwise).
  // Moves the lead's enquiries / quotes / orders / samples / production rows
  // to the customer, fills the customer's EMPTY fields from the lead (never
  // overwrites — returned as details_added), deletes the lead and logs it, in
  // one DB transaction. Reloads everything afterwards, since document rows
  // changed, then refetches the customer row itself so the added contacts /
  // phones / emails / address show straight away.
  const mergeLeadIntoCustomer = async (leadId: string, targetId: string): Promise<MergeResult> => {
    const { data: result, error } = await supabase.rpc('merge_lead_into_customer', {
      p_lead_id: leadId, p_target_id: targetId, p_actor_email: user?.email ?? null, p_actor_name: stampName(),
    });
    if (error) throw error;
    await refreshData();
    const { data: row } = await supabase.from('customers').select('*').eq('customer_id', targetId).maybeSingle();
    if (row) {
      const fresh = mapCustomerFromDB(row);
      setData(prev => ({ ...prev, customers: prev.customers.filter(c => c.id !== leadId).map(c => c.id === targetId ? fresh : c) }));
    }
    return result ?? {};
  };

  // Dispatch Board "Delete" on an ORDER card (admins): takes the order OFF
  // the board — never deletes it. 2026-11-17: one DB transaction,
  // remove_order_from_dispatch (supabase/migrations/
  // 20261117120000_remove_order_from_dispatch.sql): deletes the order's
  // DO(s) and puts their stock back (same delete_outward_do as Stock
  // Movements → Outward → Delete), deletes its dispatch_steps rows, and
  // clears sent_to_dispatch_at + dispatch_snapshot (so the Orders "Order
  // Pending for Dispatch" button is clickable again; SO No. and status kept).
  // Refused if the order has any dispatch entries. Returns the deleted step
  // rows and the deleted DO line ids.
  const removeOrderFromDispatch = async (orderId: string): Promise<{ deletedSteps: any[]; deletedDoIds: string[] }> => {
    if (!canDeleteRecords(user?.email)) throw new Error('Only MIS / Shishir can remove orders from the Dispatch board');
    const before = data.orders.find(o => o.id === orderId);
    const entryCount = data.dispatchEntries.filter(e => e.orderId === orderId).length;
    if (entryCount > 0) throw new Error(`This order has ${entryCount} dispatch entr${entryCount === 1 ? 'y' : 'ies'}. Delete those entries first.`);
    const actor = activeDoer?.email ?? user?.email ?? null;
    const { data: res, error } = await supabase.rpc('remove_order_from_dispatch', { p_order_id: orderId, p_actor: actor });
    if (error) throw error;
    const deletedSteps: any[] = res?.deleted_steps ?? [];
    const dos: any[] = res?.dos ?? [];
    setData(prev => ({ ...prev, orders: prev.orders.map(o => o.id === orderId ? { ...o, sentToDispatchAt: undefined, dispatchSnapshot: undefined } : o) }));
    for (const d of dos) {
      logActivity({
        module: 'stock_movements', recordId: d.id,
        recordLabel: `DO ${d.do_number || '—'} · ${d.product_name} · Lot ${d.wh_lot_no || '—'}`,
        action: 'delete', before: d.movement,
      });
    }
    logActivity({
      module: 'dispatch_steps', recordId: orderId,
      recordLabel: `${before?.soNumber || orderId} · Removed from Dispatch board`,
      action: 'delete',
      before: {
        sent_to_dispatch_at: res?.sent_to_dispatch_at ?? before?.sentToDispatchAt ?? null, steps: deletedSteps,
        dos: dos.map(d => ({ do_number: d.do_number, lot_no: d.wh_lot_no, warehouse: d.warehouse, barrels_added_back: d.articles_added, qty_added_back: d.qty_added })),
      },
    });
    return { deletedSteps, deletedDoIds: dos.map(d => d.id) };
  };

  // Map real follow-up log count → pipeline stage (excludes quote-sent entries).
  const stageFromLogCount = (count: number): PipelineStage => {
    if (count <= 0) return 'Sent Quotation';
    if (count === 1) return 'Offer Acknowledged';
    if (count === 2) return '1st Follow-up';
    if (count === 3) return '2nd Follow-up';
    return 'Negotiation';
  };

  const addFollowUpLog = async (quoteId: string, log: any, nextDate: string | null = null, nextTime: string | null = null, owner: string = '', stageOverride: string | null = null) => {
    const existing = data.followups.find(f => f.quote_id === quoteId);
    const nowIso = new Date().toISOString();
    // A followup row has no customer name of its own — look it up via the
    // quote it belongs to so History Log's Customer Name column shows the
    // customer instead of falling back to the bare quote id.
    const followUpLabel = data.quotes.find(q => q.id === quoteId)?.cust || quoteId;

    if (existing) {
      const updatedLogs = [log, ...existing.logs];
      // If caller supplied an explicit stage, use it; otherwise auto-derive from log count.
      const newStage: PipelineStage = stageOverride
        ? (stageOverride as PipelineStage)
        : (() => {
            const realCount = updatedLogs.filter((l: any) => {
              const n: string = l.note ?? '';
              return !n.startsWith('Quote sent —') && !n.startsWith('Sent MRT-') && !n.startsWith('Sent ');
            }).length;
            return stageFromLogCount(realCount);
          })();
      const stageChanged = newStage !== existing.stage;

      const { error } = await supabase
        .from('followups')
        .update({
          logs: updatedLogs,
          next_date: nextDate,
          next_time: nextTime,
          status: 'open',
          owner: owner || existing.owner,
          stage: newStage,
          // Reset stage TAT clock only when advancing to a new stage
          ...(stageChanged ? { stage_entered_at: nowIso } : {}),
          updated_at: nowIso,
        })
        .eq('quote_id', quoteId);

      if (!error) {
        const after = {
          ...existing,
          logs: updatedLogs,
          next_date: nextDate,
          next_time: nextTime,
          status: 'open' as const,
          owner: owner || existing.owner,
          stage: newStage,
          ...(stageChanged ? { stage_entered_at: nowIso } : {}),
        };
        setData(prev => ({
          ...prev,
          followups: prev.followups.map(f => f.quote_id === quoteId ? { ...f, ...after } : f)
        }));
        logActivity({ module: 'followups', recordId: quoteId, recordLabel: followUpLabel, action: 'update', before: existing, after });
      } else {
        console.error('Error updating follow-up:', error);
        throw error;
      }
    } else {
      const nowIso = new Date().toISOString();
      const newFollowUp = {
        id: quoteId,
        quote_id: quoteId,
        owner: owner || stampName(),
        next_date: nextDate,
        next_time: nextTime,
        status: 'open' as const,
        stage: 'Sent Quotation' as PipelineStage,
        stage_entered_at: nowIso,
        outcome: null,
        logs: [log],
        created_at: nowIso,
        updated_at: nowIso
      };

      const { error } = await supabase.from('followups').insert([newFollowUp]);
      if (!error) {
        setData(prev => ({
          ...prev,
          followups: [...prev.followups, newFollowUp]
        }));
        logActivity({ module: 'followups', recordId: quoteId, recordLabel: followUpLabel, action: 'insert', after: newFollowUp });
      } else {
        console.error('Error creating follow-up:', error);
        throw error;
      }
    }
  };

  const addFollowUpLogBulk = async (quoteIds: string[], log: FollowUpLog, nextDate: string | null = null, nextTime: string | null = null) => {
    await Promise.all(quoteIds.map(qid => addFollowUpLog(qid, log, nextDate, nextTime)));
  };

  // Propagate a quote outcome to its parent enquiry so enquiry-based views
  // (Enquiries Won/Lost tabs, Analytics, funnel) stay consistent with the quote.
  // `enqStatus` null = no change. Updates both DB and local state.
  const syncEnquiryStatusForQuote = async (quoteId: string, enqStatus: EnqStatus | null) => {
    if (!enqStatus) return;
    const quote = data.quotes.find(q => q.id === quoteId);
    const enqId = quote?.enqRef;
    if (!enqId) return;
    const enq = data.enquiries.find(e => e.id === enqId);
    if (!enq || enq.status === enqStatus) return;
    const { error } = await supabase.from('enquiries').update({ status: enqStatus }).eq('id', enqId);
    if (error) { console.error('Error syncing enquiry status:', error); return; }
    setData(prev => ({
      ...prev,
      enquiries: prev.enquiries.map(e => e.id === enqId ? { ...e, status: enqStatus } : e),
    }));
    logActivity({ module: 'enquiries', recordId: enqId, recordLabel: enq.cust || enqId, action: 'update', before: enq, after: { ...enq, status: enqStatus } });
  };

  const closeFollowUp = async (quoteId: string, outcome: PipelineOutcome = 'Other') => {
    const existingFollowUp = data.followups.find(f => f.quote_id === quoteId);
    const followUpLabel = data.quotes.find(q => q.id === quoteId)?.cust || quoteId;
    const nowIso = new Date().toISOString();

    const { error } = await supabase
      .from('followups')
      .update({
        status: 'closed',
        stage: 'Closed',
        outcome,
        stage_entered_at: nowIso,
        next_date: null,
        next_time: null,
        updated_at: nowIso,
      })
      .eq('quote_id', quoteId);
    if (error) {
      console.error('Error closing follow-up:', error);
      throw error;
    }
    logActivity({
      module: 'followups', recordId: quoteId, recordLabel: followUpLabel, action: 'update',
      before: existingFollowUp,
      after: existingFollowUp ? { ...existingFollowUp, status: 'closed', stage: 'Closed', outcome, next_date: null, next_time: null } : undefined,
    });

    // Sync quote.status so Dashboard, pipeline counts, and filters all reflect the real state
    if (outcome === 'Won' || outcome === 'Lost') {
      const quoteBefore = data.quotes.find(q => q.id === quoteId);
      const { error: qErr } = await supabase
        .from('quotes')
        .update({ status: outcome })
        .eq('id', quoteId);
      if (qErr) console.error('Error updating quote status:', qErr);
      else logActivity({ module: 'quotes', recordId: quoteId, recordLabel: quoteBefore?.cust || quoteId, action: 'update', before: quoteBefore, after: quoteBefore ? { ...quoteBefore, status: outcome } : undefined });
      // Propagate to the parent enquiry so enquiry-based views stay in sync.
      await syncEnquiryStatusForQuote(quoteId, outcome);
    }

    setData(prev => ({
      ...prev,
      followups: prev.followups.map(f => f.quote_id === quoteId
        ? { ...f, status: 'closed' as const, stage: 'Closed' as PipelineStage, outcome, next_date: null, next_time: null }
        : f),
      quotes: (outcome === 'Won' || outcome === 'Lost')
        ? prev.quotes.map(q => q.id === quoteId ? { ...q, status: outcome } : q)
        : prev.quotes,
    }));
  };

  // Move a quote's card to a pipeline stage and reset its TAT clock.
  // Moving to 'Closed' also flips status to closed; moving out of Closed reopens.
  const setFollowUpStage = async (quoteId: string, stage: PipelineStage, outcome: PipelineOutcome | null = null) => {
    const nowIso = new Date().toISOString();
    const isClosed = stage === 'Closed';
    const existing = data.followups.find(f => f.quote_id === quoteId);
    const followUpLabel = data.quotes.find(q => q.id === quoteId)?.cust || quoteId;

    const update: Record<string, any> = {
      stage,
      stage_entered_at: nowIso,
      status: isClosed ? 'closed' : 'open',
      outcome: isClosed ? (outcome ?? 'Other') : null,
      updated_at: nowIso,
    };
    if (isClosed) { update.next_date = null; update.next_time = null; }

    if (existing) {
      const { error } = await supabase.from('followups').update(update).eq('quote_id', quoteId);
      if (error) { console.error('Error setting stage:', error); throw error; }
      logActivity({ module: 'followups', recordId: quoteId, recordLabel: followUpLabel, action: 'update', before: existing, after: { ...existing, ...update } });
    } else {
      // No follow-up row yet — create one.
      const row = {
        id: quoteId,
        quote_id: quoteId,
        owner: stampName(),
        next_date: null,
        next_time: null,
        logs: [],
        created_at: nowIso,
        ...update,
      };
      const { error } = await supabase.from('followups').insert([row]);
      if (error) { console.error('Error creating follow-up on stage move:', error); throw error; }
      logActivity({ module: 'followups', recordId: quoteId, recordLabel: followUpLabel, action: 'insert', after: row });
    }

    // Sync quote.status when closing as Won or Lost
    const resolvedOutcome = isClosed ? (outcome ?? 'Other') : null;
    if (isClosed && (resolvedOutcome === 'Won' || resolvedOutcome === 'Lost')) {
      const quoteBefore = data.quotes.find(q => q.id === quoteId);
      const { error: qErr } = await supabase.from('quotes').update({ status: resolvedOutcome }).eq('id', quoteId);
      if (qErr) console.error('Error updating quote status on stage close:', qErr);
      else logActivity({ module: 'quotes', recordId: quoteId, recordLabel: quoteBefore?.cust || quoteId, action: 'update', before: quoteBefore, after: quoteBefore ? { ...quoteBefore, status: resolvedOutcome } : undefined });
      await syncEnquiryStatusForQuote(quoteId, resolvedOutcome);
    }

    setData(prev => ({
      ...prev,
      followups: prev.followups.map(f => f.quote_id === quoteId
        ? { ...f, stage, stage_entered_at: nowIso, status: (isClosed ? 'closed' : 'open') as 'open' | 'closed',
            outcome: resolvedOutcome,
            ...(isClosed ? { next_date: null, next_time: null } : {}) }
        : f),
      quotes: (isClosed && (resolvedOutcome === 'Won' || resolvedOutcome === 'Lost'))
        ? prev.quotes.map(q => q.id === quoteId ? { ...q, status: resolvedOutcome as 'Won' | 'Lost' } : q)
        : prev.quotes,
    }));
  };

  const reopenFollowUp = async (quoteId: string) => {
    // Reopening pulls the card out of Closed back into Negotiation and
    // restarts that stage's TAT clock.
    const nowIso = new Date().toISOString();
    const existingFollowUp = data.followups.find(f => f.quote_id === quoteId);
    const followUpLabel = data.quotes.find(q => q.id === quoteId)?.cust || quoteId;
    const { error } = await supabase
      .from('followups')
      .update({ status: 'open', stage: 'Negotiation', outcome: null, stage_entered_at: nowIso, updated_at: nowIso })
      .eq('quote_id', quoteId);
    if (error) {
      console.error('Error reopening follow-up:', error);
      throw error;
    }
    logActivity({
      module: 'followups', recordId: quoteId, recordLabel: followUpLabel, action: 'update',
      before: existingFollowUp,
      after: existingFollowUp ? { ...existingFollowUp, status: 'open', stage: 'Negotiation', outcome: null, stage_entered_at: nowIso } : undefined,
    });
    // Reset quote status back to Sent so it re-enters the pipeline
    const quoteBefore = data.quotes.find(q => q.id === quoteId);
    const { error: qErr } = await supabase.from('quotes').update({ status: 'Sent' }).eq('id', quoteId);
    if (qErr) console.error('Error resetting quote status on reopen:', qErr);
    else logActivity({ module: 'quotes', recordId: quoteId, recordLabel: quoteBefore?.cust || quoteId, action: 'update', before: quoteBefore, after: quoteBefore ? { ...quoteBefore, status: 'Sent' } : undefined });
    // The enquiry had a quote, so it returns to 'Quoted' (not Won/Lost).
    await syncEnquiryStatusForQuote(quoteId, 'Quoted');

    setData(prev => ({
      ...prev,
      followups: prev.followups.map(f => f.quote_id === quoteId
        ? { ...f, status: 'open' as const, stage: 'Negotiation' as PipelineStage, outcome: null, stage_entered_at: nowIso }
        : f),
      quotes: prev.quotes.map(q => q.id === quoteId && (q.status === 'Won' || q.status === 'Lost')
        ? { ...q, status: 'Sent' as const }
        : q),
    }));
  };

  const addSignatory = async (sig: AuthorizedSignatory) => {
    const { error } = await supabase.from('authorized_signatories').insert([sig]);
    if (!error) {
      setData(prev => ({ ...prev, signatories: [...prev.signatories, sig] }));
      logActivity({ module: 'authorized_signatories', recordId: sig.id, recordLabel: sig.name, action: 'insert', after: sig });
    } else {
      console.error('Error adding signatory:', error);
      throw error;
    }
  };

  const updateSignatory = async (id: string, updates: Partial<AuthorizedSignatory>) => {
    const before = data.signatories.find(s => s.id === id);
    const { error } = await supabase.from('authorized_signatories').update(updates).eq('id', id);
    if (!error) {
      setData(prev => ({
        ...prev,
        signatories: prev.signatories.map(s => s.id === id ? { ...s, ...updates } : s)
      }));
      const after = before ? { ...before, ...updates } : updates;
      logActivity({ module: 'authorized_signatories', recordId: id, recordLabel: (after as AuthorizedSignatory).name || id, action: 'update', before, after });
    } else {
      console.error('Error updating signatory:', error);
      throw error;
    }
  };

  const deleteSignatory = async (id: string) => {
    const before = data.signatories.find(s => s.id === id);
    const { error } = await supabase.from('authorized_signatories').delete().eq('id', id);
    if (!error) {
      setData(prev => ({
        ...prev,
        signatories: prev.signatories.filter(s => s.id !== id)
      }));
      logActivity({ module: 'authorized_signatories', recordId: id, recordLabel: before?.name || id, action: 'delete', before });
    } else {
      console.error('Error deleting signatory:', error);
      throw error;
    }
  };

  // ── Team roster (people → process role) ──────────────────────────
  // The roster key is the (email, role, display_name) triple: one login can hold
  // several roles, one role can be covered by several people, and — since a
  // shared login (e.g. sales@) can now have two people covering the SAME role —
  // display_name disambiguates rows that would otherwise collide on (email, role).
  const addTeamMember = async (m: TeamMember) => {
    // has_password is worked out by the database (never written from here).
    const { has_password: _hp, ...rest } = m;
    const row = {
      ...rest,
      email: m.email.trim().toLowerCase(),
      aliases: (m.aliases ?? []).map(a => a.trim().toLowerCase()).filter(Boolean),
    };
    const { error } = await supabase.from('team_roster').insert([row]);
    if (!error) {
      setData(prev => ({ ...prev, roster: [...prev.roster, { ...row, has_password: false }] }));
      logActivity({ module: 'team_roster', recordId: `${row.email}::${row.role}::${row.display_name}`, recordLabel: row.display_name, action: 'insert', after: row });
    } else {
      console.error('Error adding team member:', error);
      throw error;
    }
  };

  const updateTeamMember = async (email: string, role: DoerRole, displayName: string, updates: Partial<TeamMember>) => {
    const key = email.trim().toLowerCase();
    const nameKey = displayName.trim();
    const before = data.roster.find(m => m.email === key && m.role === role && m.display_name === nameKey);
    const { has_password: _hp, ...safeUpdates } = updates;
    const normalized: Partial<TeamMember> = 'aliases' in safeUpdates
      ? { ...safeUpdates, aliases: (safeUpdates.aliases ?? []).map(a => a.trim().toLowerCase()).filter(Boolean) }
      : safeUpdates;
    const patch = { ...normalized, updated_at: new Date().toISOString() };
    const { error } = await supabase.from('team_roster').update(patch).eq('email', key).eq('role', role).eq('display_name', nameKey);
    if (!error) {
      setData(prev => ({
        ...prev,
        roster: prev.roster.map(m => (m.email === key && m.role === role && m.display_name === nameKey) ? { ...m, ...normalized } : m)
      }));
      logActivity({ module: 'team_roster', recordId: `${key}::${role}::${nameKey}`, recordLabel: nameKey, action: 'update', before, after: before ? { ...before, ...normalized } : normalized });
    } else {
      console.error('Error updating team member:', error);
      throw error;
    }
  };

  const deleteTeamMember = async (email: string, role: DoerRole, displayName: string) => {
    const key = email.trim().toLowerCase();
    const nameKey = displayName.trim();
    const before = data.roster.find(m => m.email === key && m.role === role && m.display_name === nameKey);
    const { error } = await supabase.from('team_roster').delete().eq('email', key).eq('role', role).eq('display_name', nameKey);
    if (!error) {
      setData(prev => ({ ...prev, roster: prev.roster.filter(m => !(m.email === key && m.role === role && m.display_name === nameKey)) }));
      logActivity({ module: 'team_roster', recordId: `${key}::${role}::${nameKey}`, recordLabel: nameKey, action: 'delete', before });
    } else {
      console.error('Error deleting team member:', error);
      throw error;
    }
  };

  // Settings → Team Roster key button. The database hashes and stores it (admins only —
  // set_doer_password refuses anyone else); only the yes/no has_password comes back.
  const setDoerPassword = async (email: string, role: DoerRole, displayName: string, password: string) => {
    const key = email.trim().toLowerCase();
    const nameKey = displayName.trim();
    const has = await setDoerPasswordRpc(key, role, nameKey, password);
    setData(prev => ({
      ...prev,
      roster: prev.roster.map(m => (m.email === key && m.role === role && m.display_name === nameKey) ? { ...m, has_password: has } : m),
    }));
    logActivity({ module: 'team_roster', recordId: `${key}::${role}::${nameKey}`, recordLabel: nameKey, action: 'update', after: { has_password: has } });
  };

  // Resolve a free-text doer/owner/who (email, display name, OR alias) to its
  // role(s). Case-insensitive; an identity may hold several roles → returns all.
  const roleForDoer = (nameOrEmail?: string | null): DoerRole[] => {
    if (!nameOrEmail) return [];
    const key = nameOrEmail.trim().toLowerCase();
    return data.roster
      .filter(m =>
        m.email.toLowerCase() === key ||
        m.display_name.trim().toLowerCase() === key ||
        (m.aliases ?? []).some(a => a.trim().toLowerCase() === key))
      .map(m => m.role);
  };

  // ── Active doer (post-login identity) ────────────────────────────
  const setActiveDoer = (d: ActiveDoer | null) => {
    setActiveDoerState(d);
    try {
      if (d) sessionStorage.setItem('active_doer', JSON.stringify(d));
      else sessionStorage.removeItem('active_doer');
    } catch { /* sessionStorage unavailable — keep in-memory only */ }
  };
  const clearActiveDoer = () => setActiveDoer(null);

  // Name stamped on records this session: sales@'s picked identity (Nimisha
  // Pawar / Ruby) takes priority since it's the real person behind that
  // shared login; else the identified doer; else the login.
  const stampName = (): string =>
    salesIdentity || activeDoer?.display_name || user?.email || user?.user_metadata?.full_name || 'Unknown';

  const addUnit = async (u: CompanyUnit) => {
    // Strip undefined keys so Supabase doesn't reject them; coerce empties to null
    const row: Record<string, any> = { id: u.id, name: u.name, is_default: !!u.is_default };
    if (u.gstin) row.gstin = u.gstin;
    if (u.address) row.address = u.address;
    if (u.signatory_id) row.signatory_id = u.signatory_id;
    if (u.header_url) row.header_url = u.header_url;
    if (u.sig_url) row.sig_url = u.sig_url;
    const { error } = await supabase.from('company_units').insert([row]);
    if (!error) {
      setData(prev => ({ ...prev, units: [...prev.units, u] }));
      logActivity({ module: 'company_units', recordId: u.id, recordLabel: u.name, action: 'insert', after: u });
    }
    else { console.error('Error adding unit:', error); throw new Error(error.message || 'Failed to add unit'); }
  };

  const updateUnit = async (id: string, updates: Partial<CompanyUnit>) => {
    const before = data.units.find(u => u.id === id);
    const row: Record<string, any> = { updated_at: new Date().toISOString() };
    for (const [k, v] of Object.entries(updates)) {
      if (v === undefined) continue;
      row[k] = v === '' ? null : v;
    }
    const { error } = await supabase.from('company_units').update(row).eq('id', id);
    if (!error) {
      setData(prev => ({ ...prev, units: prev.units.map(u => u.id === id ? { ...u, ...updates } : u) }));
      const after = before ? { ...before, ...updates } : updates;
      logActivity({ module: 'company_units', recordId: id, recordLabel: (after as CompanyUnit).name || id, action: 'update', before, after });
    }
    else { console.error('Error updating unit:', error); throw new Error(error.message || 'Failed to update unit'); }
  };

  const deleteUnit = async (id: string) => {
    const before = data.units.find(u => u.id === id);
    const { error } = await supabase.from('company_units').delete().eq('id', id);
    if (!error) {
      setData(prev => ({
        ...prev,
        units: prev.units.filter(u => u.id !== id),
        bankAccounts: prev.bankAccounts.filter(b => b.unit_id !== id),
      }));
      logActivity({ module: 'company_units', recordId: id, recordLabel: before?.name || id, action: 'delete', before });
    }
    else { console.error('Error deleting unit:', error); throw error; }
  };

  const addBankAccount = async (b: BankAccount) => {
    const { error } = await supabase.from('bank_accounts').insert([b]);
    if (!error) {
      setData(prev => ({ ...prev, bankAccounts: [...prev.bankAccounts, b] }));
      logActivity({ module: 'bank_accounts', recordId: b.id, recordLabel: b.bank_name, action: 'insert', after: b });
    }
    else { console.error('Error adding bank account:', error); throw error; }
  };

  const updateBankAccount = async (id: string, updates: Partial<BankAccount>) => {
    const before = data.bankAccounts.find(b => b.id === id);
    const { error } = await supabase.from('bank_accounts').update({ ...updates, updated_at: new Date().toISOString() }).eq('id', id);
    if (!error) {
      setData(prev => ({ ...prev, bankAccounts: prev.bankAccounts.map(b => b.id === id ? { ...b, ...updates } : b) }));
      const after = before ? { ...before, ...updates } : updates;
      logActivity({ module: 'bank_accounts', recordId: id, recordLabel: (after as BankAccount).bank_name || id, action: 'update', before, after });
    }
    else { console.error('Error updating bank account:', error); throw error; }
  };

  const deleteBankAccount = async (id: string) => {
    const before = data.bankAccounts.find(b => b.id === id);
    const { error } = await supabase.from('bank_accounts').delete().eq('id', id);
    if (!error) {
      setData(prev => ({ ...prev, bankAccounts: prev.bankAccounts.filter(b => b.id !== id) }));
      logActivity({ module: 'bank_accounts', recordId: id, recordLabel: before?.bank_name || id, action: 'delete', before });
    }
    else { console.error('Error deleting bank account:', error); throw error; }
  };

  const linkPendingPOSubmissions = async () => {
    const { data: pending } = await supabase
      .from('po_submissions').select('*').eq('linked', false);
    if (!pending?.length) return;
    setData(prev => {
      let orders = prev.orders;
      for (const sub of pending) {
        const order = orders.find(o => o.quoteRef === sub.quote_id);
        if (order) {
          supabase.from('orders').update({ po_filename: sub.storage_path }).eq('id', order.id);
          supabase.from('po_submissions').update({ linked: true }).eq('id', sub.id);
          orders = orders.map(o =>
            o.id === order.id ? { ...o, poFileName: sub.storage_path } : o
          );
        }
      }
      return { ...prev, orders };
    });
  };

  const syncGmailEnquiries = async (silent = false) => {
    const currentSettings = await supabase.from('app_settings').select(APP_SETTINGS_COLUMNS).eq('id', 'config').single();
    const s = currentSettings.data as unknown as AppSettings | null;
    if (!s?.gmail_enabled || !s.gmail_labels?.length) return;

    try {
      const emails = await fetchLabelledEmails(s.gmail_labels, s.gmail_last_sync, silent);
      const now = new Date().toISOString();

      for (const email of emails) {
        const alreadyExists = await supabase
          .from('enquiries').select('id').eq('gmail_message_id', email.messageId).maybeSingle();
        if (alreadyExists.data) continue;

        const newEnq: Enquiry = {
          id: `ENQ-${Date.now()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`,
          recv: email.date,
          src: 'Email',
          cust: email.from,
          contact: email.from,
          email: email.fromEmail,
          urg: 'Normal',
          status: 'New',
          assigned: '',
          notes: `Subject: ${email.subject}\n\n${email.body}`,
          ageH: 0,
          qRef: null,
          items: [],
          gmailMessageId: email.messageId,
        };

        // Fetch and upload email attachments to storage
        const emailAttachments: import('../lib/types').Attachment[] = [];
        try {
          const rawAttachments = await fetchEmailAttachments(email.messageId, email.payload, silent);
          for (const att of rawAttachments) {
            const attId = Math.random().toString(36).substr(2, 9);
            const safeName = att.fileName.replace(/[^a-zA-Z0-9.-]/g, '_');
            const path = `enquiries/${newEnq.id}/${attId}_${safeName}`;
            const file = new File([att.blob], att.fileName, { type: att.mimeType });
            const storagePath = await uploadToS3(file, path);
            if (storagePath) {
              emailAttachments.push({
                id: attId,
                fileName: att.fileName,
                storagePath,
                uploadedAt: new Date().toISOString(),
              });
            }
          }
        } catch {
          // attachment fetch/upload failure should not block enquiry creation
        }

        if (emailAttachments.length) newEnq.attachments = emailAttachments;

        const savedEnq = withCustomerId(newEnq);
        const dbPayload = { ...mapEnquiryToDB(savedEnq), gmail_message_id: email.messageId };
        const { error } = await supabase.from('enquiries').insert([dbPayload]);
        if (!error) {
          setData(prev => ({ ...prev, enquiries: [savedEnq, ...prev.enquiries] }));
        }
      }

      await supabase.from('app_settings').update({ gmail_last_sync: now }).eq('id', 'config');
      setData(prev => prev.settings ? { ...prev, settings: { ...prev.settings, gmail_last_sync: now } } : prev);
    } catch (err: any) {
      if (silent) return; // background sync: swallow all errors silently
      console.error('Gmail sync error:', err);
      throw err; // manual sync: let Settings UI catch and display the error
    }
  };

  useEffect(() => {
    const freq = data.settings?.gmail_sync_freq ?? 0;
    const enabled = data.settings?.gmail_enabled ?? false;
    if (syncIntervalRef.current) clearInterval(syncIntervalRef.current);
    // No background Gmail enquiry sync on a Bhiwandi-only login.
    if (enabled && freq > 0 && !isBhiwandiOnly) {
      syncIntervalRef.current = setInterval(() => syncGmailEnquiries(true), freq * 60 * 1000);
    }
    return () => { if (syncIntervalRef.current) clearInterval(syncIntervalRef.current); };
  }, [data.settings?.gmail_enabled, data.settings?.gmail_sync_freq, isBhiwandiOnly]);

  const logout = async () => {
    clearActivePerson(); // shared-login name + PIN (src/lib/loginPerson.ts) — asked again next sign-in
    await signOut();
    setUser(null);
  };

  return (
    <AppContext.Provider
      value={{
        data,
        loading,
        startupError,
        user,
        authError,
        addEnquiry,
        updateEnquiry,
        deleteEnquiry,
        addQuote,
        updateQuote,
        deleteQuote,
        addOrder,
        updateOrder,
        markOrderDelivered,
        autoMarkOrderDeliveredFromDispatch,
        cancelOrderFromDispatch,
        closeBalanceFromDispatch,
        reopenOrderFromDispatch,
        revertOrderDeliveredAfterStep11Undo,
        revertOrderDeliveredIfPendingAgain,
        deleteOrder,
        ensureSoNumbers,
        sendOrderToDispatch,
        saveDispatchFormDetails,
        saveDispatchOrderCopy,
        addDispatchEntry,
        updateDispatchEntry,
        deleteDispatchEntry,
        markDispatchEmailSent,
        markDispatchDocsSentWhatsApp,
        clearDispatchDocsSentWhatsApp,
        markDispatchBhiwandiEmailSent,
        setDispatchBhiwandiInvoiceYes,
        addCustomer,
        updateCustomer,
        deleteCustomer,
        deleteLead,
        promoteLead,
        mergeLeadIntoCustomer,
        removeOrderFromDispatch,
        addFollowUpLog,
        addFollowUpLogBulk,
        closeFollowUp,
        reopenFollowUp,
        setFollowUpStage,
        addSignatory,
        updateSignatory,
        deleteSignatory,
        addTeamMember,
        updateTeamMember,
        deleteTeamMember,
        setDoerPassword,
        addTicket,
        updateTicket,
        addTicketNoteImages,
        isAdmin,
        canUploadCoa,
        isReadOnlyUser,
        canSeeEnqQuote,
        isBhiwandiOnly,
        canSeeDashboards,
        roleForDoer,
        activeDoer,
        setActiveDoer,
        clearActiveDoer,
        stampName,
        resolvedSignatory,
        salesIdentity,
        setSalesIdentity,
        addUnit,
        updateUnit,
        deleteUnit,
        addBankAccount,
        updateBankAccount,
        deleteBankAccount,
        globalSearchQuery,
        setGlobalSearchQuery,
        detailPanel,
        openDetailPanel,
        closeDetailPanel,
        attachmentModal,
        openAttachmentModal,
        closeAttachmentModal,
        refreshData,
        syncGmailEnquiries,
        logout,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

// `data` for screens that only DISPLAY enquiries / quotes / follow-ups: logins
// without canSeeEnqQuote get those lists empty. Screens that act on them (PI,
// Export to Sheets, order email, delete checks) keep using the real data.
export function useVisibleData() {
  const { data, canSeeEnqQuote } = useAppStore();
  return useMemo(() => canSeeEnqQuote ? data : { ...data, enquiries: [], quotes: [], followups: [] }, [data, canSeeEnqQuote]);
}

export function useAppStore() {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useAppStore must be used within an AppProvider');
  }
  return context;
}
