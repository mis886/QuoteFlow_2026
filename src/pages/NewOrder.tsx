import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAppStore, manualDeliveredLogNote, SALES_EMAIL } from '../store';
import { showDeliveredOption, canPickDelivered, confirmManualDelivered, canMarkDeliveredManually } from '../lib/manualDelivered';
import { dispatchedByLine, generateId, customerOfDoc, findCustomerByName, mainOffice, MAIN_OFFICE_ID, leadForUnknownCompany, LEAD_SOURCES_AUTO, formatINR, parseQuoteTerms, localDateStr, resolveAdjustments, maxItemGstRate, PAY_OPTIONS, normalizePayTerms, getCurrentQuoteItems, isOrderStatusLocked, orderLeavesDispatch, isOrderViewOnly, ORDER_VIEW_ONLY_MSG, customerIdForSave, sameCompanyName, DISPATCH_FULFILLMENT_TYPES, fulfillmentLabel, dispatchOrderView, DISPATCH_FORM_FIELDS, DispatchFormDetails, fmtIST, canActOnDispatchBoard, loadingChargesFor, DISPATCH_ONLY_STATUSES, DISPATCH_ONLY_STATUS_MSG } from '../lib/utils';
import { normalizeIndianPhone } from '../lib/phone';
import { OrderItem, Order, OrderStatus, OrderAdjustment, OrderAdjustmentKind, CustomerTier, DispatchFulfillmentType } from '../lib/types';
import { Button } from '../components/ui';
import { CustomerSearch } from '../components/CustomerSearch';
import { ProductSelect, BillingNameInput, lineItemProblem } from '../components/ProductSelect';
import { PackingTypeSelect } from '../components/PackingTypeSelect';
import { usePackingTypes } from '../hooks/usePackingTypes';
import { useLineItemProducts } from '../hooks/useLineItemProducts';
import { flashErrorToast } from '../lib/flashToast';
import { generateOrderPDF } from '../lib/pdfGenerator';
import { downloadPIDOCX } from '../lib/quoteDocx';
import { uploadPublicFile } from '../lib/supabase';
import { Upload, ExternalLink } from 'lucide-react';
import { SendEmailModal } from '../components/SendEmailModal';
import { useContactSyncPrompt } from '../components/ContactSyncPrompt';
import { ConfirmDialog } from '../components/ConfirmDialog';

const STEPS = ['Form', 'Preview'];



const selectCls = "w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none appearance-none bg-[url('data:image/svg+xml,%3Csvg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'10\\' height=\\'6\\'%3E%3Cpath d=\\'M1 1l4 4 4-4\\' stroke=\\'%23888\\' stroke-width=\\'1.5\\' fill=\\'none\\' stroke-linecap=\\'round\\'/%3E%3C/svg%3E')] bg-no-repeat bg-[right_9px_center] pr-[26px] cursor-pointer focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt";

const INCO_OPTIONS = [
  'EXW', 'FOB', 'CIF', 'CFR', 'DAP', 'DDP', 'FCA',
  'Ex Bhiwandi Warehouse', 'Ex Bhiwandi Warehouse Self Pickup',
  'Ex Factory Warehouse', 'Delivered', 'Free Delivery till Transport', 'Ex-Port',
];

const normalizeInco = (raw: string | undefined): string => {
  if (!raw) return '';
  const lower = raw.toLowerCase().trim();
  const exact = INCO_OPTIONS.find(o => o.toLowerCase() === lower);
  if (exact) return exact;
  if (/bhiwandi.*self|self.*pickup/.test(lower)) return 'Ex Bhiwandi Warehouse Self Pickup';
  if (/bhiwandi/.test(lower)) return 'Ex Bhiwandi Warehouse';
  if (/ex.*factory|factory.*wh/.test(lower)) return 'Ex Factory Warehouse';
  if (/free.*del|del.*transport/.test(lower)) return 'Free Delivery till Transport';
  if (/delivered/.test(lower)) return 'Delivered';
  if (/ex.*port/.test(lower)) return 'Ex-Port';
  if (/^exw|ex.?work/.test(lower)) return 'EXW';
  if (/^fob/.test(lower)) return 'FOB';
  if (/^cif/.test(lower)) return 'CIF';
  if (/^cfr|^c&f/.test(lower)) return 'CFR';
  if (/^dap/.test(lower)) return 'DAP';
  if (/^ddp/.test(lower)) return 'DDP';
  if (/^fca/.test(lower)) return 'FCA';
  return '';
};

export function NewOrder() {
  const [searchParams, setSearchParams] = useSearchParams();
  const quoteRef = searchParams.get('quoteRef');
  const editOrderId = searchParams.get('orderId');
  // Opened from the Dispatch Board drawer's Edit (&from=board) → Save / Back
  // return to the board instead of the Orders list.
  // 2026-12-12: the Dispatch drawer's VIEW opens &copy=dispatch → the form shows
  // DISPATCH'S copy of the order (dispatch_snapshot via dispatchOrderView), not
  // the live order. Only DISPATCH_FORM_FIELDS can change here, saved with
  // saveDispatchFormDetails (dispatch_snapshot + one History Log row) — never
  // updateOrder. (Line items etc. are corrected by the drawer's Edit popup.)
  // Back returns to /dispatch with this order's drawer open.
  const dispatchCopyMode = !!editOrderId && searchParams.get('copy') === 'dispatch';
  const ordersHome = dispatchCopyMode ? `/dispatch?drawer=${encodeURIComponent(editOrderId!)}`
    : searchParams.get('from') === 'board' ? '/dispatch' : '/orders';
  const custParam = searchParams.get('cust');
  const navigate = useNavigate();
  const { data, user, addOrder, updateOrder, updateQuote, addCustomer, closeFollowUp, stampName, resolvedSignatory, canSeeEnqQuote, saveDispatchFormDetails, isBhiwandiOnly } = useAppStore();
  // In Dispatch (sent, or has a dispatch entry) — only for the info banner now.
  const editingOrder = editOrderId ? data.orders.find(o => o.id === editOrderId) : undefined;
  // Dispatch copy: saved snapshot (same test as dispatchOrderView). Without one
  // the live order is shown, fully read-only.
  const hasDispatchCopy = !!editingOrder?.dispatchSnapshot && Array.isArray(editingOrder.dispatchSnapshot.items);
  const statusLocked = !!editingOrder && isOrderStatusLocked(editingOrder, data.dispatchEntries);
  // 2026-11-19 (user rule): every order opens in normal edit mode, Save works,
  // whatever its status and even in Dispatch — for every login except the
  // view-only ones (mum@ / accounts@, ORDER_VIEW_ONLY_EMAILS), who get the
  // read-only form for every order and can't create one. An edit never
  // changes Dispatch's copy (no dispatch_snapshot write). 2026-11-19 (later):
  // the STATUS dropdown is open too (any status, any order); a change that
  // takes the order out of Dispatch asks first (persistOrder).
  // (2026-11-17 → 11-18: an order in Dispatch was read-only except for mis@.)
  const viewOnly = isOrderViewOnly(user?.email);
  // Dispatch copy: the 9 DISPATCH_FORM_FIELDS are editable (everything else is
  // read-only) for the Dispatch Board logins (canActOnDispatchBoard — mum@,
  // accounts@, mis@, shishir@, anil@) plus sales@. Everyone else, bhiwandi@,
  // and an order with no saved copy: the whole form read-only, no Save.
  const loginEmail = (user?.email ?? '').trim().toLowerCase();
  const canEditDispatchCopy = canActOnDispatchBoard(loginEmail) || loginEmail === SALES_EMAIL;
  const dispatchEdit = dispatchCopyMode && hasDispatchCopy && canEditDispatchCopy && !isBhiwandiOnly;
  // In Dispatch copy mode only the check above decides (mum@ / accounts@ are
  // view-only in Orders but may correct Dispatch's copy); elsewhere unchanged.
  const orderLocked = dispatchCopyMode ? !dispatchEdit : viewOnly;
  const lockRest = dispatchEdit;   // inner fieldsets: every non-Dispatch field read-only
  const blockNewOrder = viewOnly && !editOrderId;
  // 2026-11-18: the order's status as saved (not the form's pick) — decides
  // whether "Delivered" shows in the dropdown and if a pick is a manual mark.
  const savedOrderStatus = editOrderId ? data.orders.find(o => o.id === editOrderId)?.status : undefined;
  // 2026-12-21: Order Cancelled / Short Closed — status locked in the form.
  const dispatchOnlyStatus = !!savedOrderStatus && DISPATCH_ONLY_STATUSES.includes(savedOrderStatus);
  // 2026-11-19 (user rule, later the same day — undoes 5ba62d7's "everyone"):
  // Delivered by hand ONLY for MANUAL_DELIVERED_EMAILS (mis@ / shishir@), same
  // as the detail panel; otherwise an order is Delivered only automatically
  // from Dispatch. An already-Delivered order still shows Delivered for
  // everyone (showDeliveredOption). The store's updateOrder enforces it too.
  const formCanDeliver = canMarkDeliveredManually(user?.email);
  // Leave-Dispatch confirmation (persistOrder): resolved by the ConfirmDialog.
  const [leaveDispatchAsk, setLeaveDispatchAsk] = useState<{ status: OrderStatus; resolve: (ok: boolean) => void } | null>(null);
  const packingTypeOptions = usePackingTypes();
  const { names: productNames, hintMap: productHintMap, withProduct, withBilling, allowedName } = useLineItemProducts();

  // Linked quote / enquiry references. Seeded from the URL when converting a
  // quote, and re-hydrated from the saved order when editing — so editing never
  // wipes the original references. Always written through on save.
  const [linkedQuoteRef, setLinkedQuoteRef] = useState<string>(quoteRef || '');
  const [linkedEnqRef, setLinkedEnqRef] = useState<string>('');



  const [step, setStep] = useState(1);
  const [showEmailModal, setShowEmailModal] = useState(false);
  const [dupOrderAlert, setDupOrderAlert] = useState<{ existingId: string } | null>(null);

  const [poNo, setPoNo] = useState('');
  const [poFile, setPoFile] = useState<File | null>(null);
  const [poLocalUrl, setPoLocalUrl] = useState<string | null>(null);
  const [existingPoFileName, setExistingPoFileName] = useState<string | null>(null);
  const [poDate, setPoDate] = useState(localDateStr(new Date()));
  const [dlvDate, setDlvDate] = useState(localDateStr(new Date(Date.now() + 86400000)));
  const [scheduleDate, setScheduleDate] = useState('');
  const [inco, setInco] = useState('EXW');
  const [customInco, setCustomInco] = useState('');
  const [curr, setCurr] = useState('INR');
  const [pay, setPay] = useState('');
  const [dlvPriority, setDlvPriority] = useState('Standard');
  const [shipAddr, setShipAddr] = useState('');
  const [contact, setContact] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [phoneAnomaly, setPhoneAnomaly] = useState(false);
  const [custEnquiryDocNo, setCustEnquiryDocNo] = useState('');
  const [managementNotes, setManagementNotes] = useState('');
  const [contactManual, setContactManual] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const contactRef = useRef<HTMLDivElement>(null);
  const [custName, setCustName] = useState(custParam ?? '');
  // customer_id of the picked customer / lead ('' = not linked yet). The
  // customer is resolved by this id first, then by name (old documents).
  const [customerId, setCustomerId] = useState('');
  const pickedCustomer = customerOfDoc({ cust: custName, customerId }, data.customers);
  const [siteId, setSiteId] = useState('');
  const [contactId, setContactId] = useState('');
  // Auto-derived from resolvedSignatory for a new order, or hydrated
  // read-only from the saved order / linked quote when editing/converting —
  // see the effects below. No longer user-editable.
  const [authName, setAuthName] = useState('');
  const [authDesignation, setAuthDesignation] = useState('');
  const [authPhone, setAuthPhone] = useState('');
  const [customTerms, setCustomTerms] = useState('');
  const [orderStatus, setOrderStatus] = useState<OrderStatus>('Processing');
  const [customerTier, setCustomerTier] = useState<CustomerTier | ''>('');
  const [items, setItems] = useState<OrderItem[]>([]);
  const [adjustments, setAdjustments] = useState<OrderAdjustment[]>([]);
  const [insurance, setInsurance] = useState(0);
  const [receivedAmount, setReceivedAmount] = useState(0);
  // Dispatch-related fields — capturable here so they're already on the order
  // by the time a dispatch entry gets created for it (NewDispatchEntry.tsx
  // carries these forward as defaults, overridden by the entry's own values).
  // 2026-11-14: + 'direct_transporter' (behaves like delivery).
  const [fulfillmentType, setFulfillmentType] = useState<'' | DispatchFulfillmentType>('');
  const [transporter, setTransporter] = useState('');
  // Tracks the value we last auto-filled from the customer master, so switching
  // to a different customer can safely re-derive these two fields — but only
  // when the field still holds what we auto-filled (i.e. the user hasn't typed
  // their own value over it). See the customer cascade effect below.
  const autoFulfillmentTypeRef = useRef<'' | 'delivery' | 'self_pickup'>('');
  const autoTransporterRef = useRef('');
  const [promisedDeliveryDate, setPromisedDeliveryDate] = useState('');
  const [estimatedDeliveryDate, setEstimatedDeliveryDate] = useState('');
  const [dispatchRemark, setDispatchRemark] = useState('');
  const [orderId, setOrderId] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isSaving, setIsSaving] = useState(false);
  const [contactSyncMsg, setContactSyncMsg] = useState<string | null>(null);
  const contactSync = useContactSyncPrompt();
  useEffect(() => {
    if (!contactSyncMsg) return;
    const t = setTimeout(() => setContactSyncMsg(null), 6000);
    return () => clearTimeout(t);
  }, [contactSyncMsg]);
  const [unitId, setUnitId] = useState<string>('');
  const [bankAccountId, setBankAccountId] = useState<string>('');
  const [priceBasis, setPriceBasis] = useState<string>('');
  const [eximCode, setEximCode] = useState<string>('');
  const [customPoint, setCustomPoint] = useState<string>('');
  const [pan, setPan] = useState<string>('');
  const [defaultHsn, setDefaultHsn] = useState<string>('');
  const [showExim, setShowExim] = useState(false);

  // New order only (fresh, or converting from a linked quote): keep the
  // (locked, read-only) Authorized Signatory fields in sync with the
  // logged-in user's resolved signatory — replaces the old app_settings
  // global-default / is_default-row / carry-forward-from-the-linked-quote's-
  // own-signatory fallback chain entirely. A new order always shows who is
  // CURRENTLY logged in, never a historical value inherited from another
  // record. Separate from the edit-mode hydrate effect below since
  // resolvedSignatory can settle after mount.
  useEffect(() => {
    if (editOrderId) return;
    if (resolvedSignatory.status === 'resolved') {
      setAuthName(resolvedSignatory.name);
      setAuthDesignation(resolvedSignatory.designation);
      setAuthPhone(resolvedSignatory.phone);
    } else {
      setAuthName('');
      setAuthDesignation('');
      setAuthPhone('');
    }
  }, [editOrderId, resolvedSignatory]);

  // Auto-load default unit (when not editing an existing order that already has one)
  useEffect(() => {
    if (unitId || editOrderId) return;
    const def = data.units.find(u => u.is_default) ?? data.units[0];
    if (def) setUnitId(def.id);
  }, [data.units, unitId, editOrderId]);

  // When unit changes, pick that unit's default bank account
  useEffect(() => {
    if (!unitId) { setBankAccountId(''); return; }
    if (bankAccountId && data.bankAccounts.find(b => b.id === bankAccountId)?.unit_id === unitId) return;
    const banks = data.bankAccounts.filter(b => b.unit_id === unitId);
    const def = banks.find(b => b.is_default) ?? banks[0];
    setBankAccountId(def?.id ?? '');
  }, [unitId, data.bankAccounts]);

  // Load / init — hydrate the form ONCE per order/quote. Without this guard a
  // background data refresh (e.g. Supabase token refresh on tab focus changes
  // data.orders' reference) would re-run this effect and silently overwrite the
  // user's unsaved edits — exactly the "switch tab → rates revert" bug.
  const hydratedKey = useRef<string | null>(null);
  const dispatchBaseline = useRef<Record<string, string>>({});
  useEffect(() => {
    const key = editOrderId ? `edit:${editOrderId}${dispatchCopyMode ? ':dispatch' : ''}` : quoteRef ? `quote:${quoteRef}` : 'new';
    if (hydratedKey.current === key) return;   // already initialised this target

    if (editOrderId) {
      const live = data.orders.find(ord => ord.id === editOrderId);
      // Dispatch copy: every field from the snapshot (live order if none).
      const o = live && dispatchCopyMode ? dispatchOrderView(live) : live;
      if (o) {
        hydratedKey.current = key;             // mark hydrated only once data is present
        if (dispatchCopyMode) {
          // The 9 fields exactly as the form will show them — Save sends only
          // the ones that differ from this.
          const tier = o.customerTier || (o.cust ? customerOfDoc(o, data.customers)?.tier : '') || '';
          dispatchBaseline.current = {
            contact: o.contact || '', phone: o.phone || '', email: o.email || '', customerTier: tier,
            inco: o.inco ? (normalizeInco(o.inco) || o.inco) : 'EXW', curr: o.curr || 'INR', pay: o.pay || '',
            shipToAddress: o.shipToAddress || '', custEnquiryDocNo: o.custEnquiryDocNo || '',
          };
        }
        if (o.quoteRef) setLinkedQuoteRef(o.quoteRef);
        if (o.enqRef) setLinkedEnqRef(o.enqRef);
        else if (o.quoteRef) { const q = data.quotes.find(x => x.id === o.quoteRef); if (q?.enqRef) setLinkedEnqRef(q.enqRef); }
        setOrderId(o.id); setPoNo(o.poNo); setPoDate(o.poDate); setDlvDate(o.dlvDate); setScheduleDate(o.scheduleDate || '');
        if (o.inco) { const _n = normalizeInco(o.inco); setInco(_n || 'OVERRIDE'); setCustomInco(_n ? '' : o.inco); }
        setCurr(o.curr || 'INR');
        if (o.pay) setPay(o.pay);
        setCustName(o.cust); setCustomerId(o.customerId ?? ''); setAuthName(o.authorizedPerson?.name || '');
        setAuthDesignation(o.authorizedPerson?.designation || ''); setAuthPhone(o.authorizedPerson?.phone || '');
        setCustomerTier(o.customerTier || '');
        if (!o.customerTier && o.cust) { const _oc = customerOfDoc(o, data.customers); if (_oc?.tier) setCustomerTier(_oc.tier); }
        setOrderStatus(o.status as OrderStatus); setCustomTerms(parseQuoteTerms(o.terms)); setItems(o.items);
        setInsurance(o.insurance ?? 0);
        setReceivedAmount(o.receivedAmount ?? 0);
        if (Array.isArray(o.adjustments)) setAdjustments(o.adjustments);
        if (o.unitId) setUnitId(o.unitId);
        if (o.bankAccountId) setBankAccountId(o.bankAccountId);
        if (o.priceBasis) setPriceBasis(o.priceBasis);
        if (o.eximCode) setEximCode(o.eximCode);
        if (o.customPoint) setCustomPoint(o.customPoint);
        if (o.pan) setPan(o.pan);
        if (o.hsn) setDefaultHsn(o.hsn);
        if (o.priceBasis || o.eximCode || o.customPoint || o.pan || o.hsn) setShowExim(true);
        if (o.poFileName) setExistingPoFileName(o.poFileName);
        if (o.shipToAddress) setShipAddr(o.shipToAddress);
        if (o.fulfillmentType) setFulfillmentType(o.fulfillmentType);
        if (o.transporter) setTransporter(o.transporter);
        if (o.promisedDeliveryDate) setPromisedDeliveryDate(o.promisedDeliveryDate);
        if (o.estimatedDeliveryDate) setEstimatedDeliveryDate(o.estimatedDeliveryDate);
        if (o.remark) setDispatchRemark(o.remark);
        // Every document uses the Main Office; an old extra-site id is
        // dropped here and the auto-fill below picks the Main Office.
        if (o.siteId === MAIN_OFFICE_ID) setSiteId(MAIN_OFFICE_ID);
        if (o.contactId) setContactId(o.contactId);
        if (o.contact) setContact(o.contact);
        if (o.email) setEmail(o.email);
        if (o.phone) setPhone(o.phone);
        if (o.custEnquiryDocNo) setCustEnquiryDocNo(o.custEnquiryDocNo);
        if (o.managementNotes) setManagementNotes(o.managementNotes);
        setContactManual(!o.contactId && !!(o.contact || o.email));
      }
    } else if (quoteRef) {
      // Duplicate guard: warn if this quote was already converted to an order
      const existing = data.orders.find(o => o.quoteRef === quoteRef);
      if (existing) { setDupOrderAlert({ existingId: existing.id }); return; }
      const q = data.quotes.find(e => e.id === quoteRef);
      if (q) {
        hydratedKey.current = key;             // hydrate from quote only once
        setLinkedQuoteRef(q.id);
        if (q.enqRef) setLinkedEnqRef(q.enqRef);
        setOrderId(generateId('ORD', data.orders.map(o => o.id)));
        setCustName(q.cust); setCustomerId(q.customerId ?? '');
        // Ship-to = the customer's Main Office.
        const qSite = mainOffice(customerOfDoc(q, data.customers));
        if (qSite) {
          setSiteId(qSite.id);
          setShipAddr(qSite.dispatchAddress || qSite.fullAddress || qSite.address || '');
        }
        if (q.contactId) setContactId(q.contactId);
        if (q.contact) setContact(q.contact);
        if (q.email) setEmail(q.email);
        if (q.phone) setPhone(q.phone);
        // Carry the customer's enquiry doc number forward (editable).
        if (q.custEnquiryDocNo) setCustEnquiryDocNo(q.custEnquiryDocNo);
        // Carry "Notes from Management" forward (editable): the quote's own
        // note, else its linked enquiry's — never over something already typed.
        const enqNote = q.enqRef ? data.enquiries.find(e => e.id === q.enqRef)?.managementNotes : undefined;
        const carriedNote = q.managementNotes || enqNote || '';
        if (carriedNote) setManagementNotes(prev => prev || carriedNote);
        // Preserve manual contact if quote had no contactId
        setContactManual(!q.contactId && !!(q.contact || q.email));
        // Authorized Signatory is intentionally NOT carried forward from the
        // quote here — a new order always shows the current logged-in
        // user's resolved signatory (see the resolvedSignatory effect
        // above), regardless of who was on the linked quote.
        if (q.inco) { const _n = normalizeInco(q.inco); setInco(_n || 'OVERRIDE'); setCustomInco(_n ? '' : q.inco); }
        setCurr(q.curr || 'INR');
        if (q.pay) setPay(q.pay);
        setItems(getCurrentQuoteItems(q.items, q.negotiations).map(i => ({ ...i, agreedRate: i.unitPrice })));
        setInsurance(q.insurance ?? 0);
        setCustomerTier(q.customerTier || customerOfDoc(q, data.customers)?.tier || '');
      }
    } else {
      hydratedKey.current = key;
      setOrderId(generateId('ORD', data.orders.map(o => o.id)));
      setItems([{ seq: 1, desc: '', productDetail: '', mat: '', qty: 1, uom: 'pcs', agreedRate: 0, gst: 18, total: 0, remarks: '' }]);
    }
  }, [quoteRef, editOrderId, dispatchCopyMode, data.orders, data.quotes]);

  // Cascading customer → site → contact auto-fill
  useEffect(() => {
    if (!custName) return;
    const customer = pickedCustomer;
    if (!customer) return;
    if (!editOrderId) {
      const ci = customer.inco || '';
      const _n = normalizeInco(ci);
      setInco(_n || 'OVERRIDE'); setCustomInco(_n ? '' : (ci || ''));
      setCurr(customer.curr || 'INR');
      if (!priceBasis) setPriceBasis(ci || '');
      if (!quoteRef) setCustomerTier(customer.tier || '');
      // Default Fulfillment Type + Transporter from the customer master (their
      // typical order-history pattern). Re-derives whenever the customer
      // changes, but only overwrites the field if it still holds whatever we
      // auto-filled last time — so switching customers updates the default
      // instead of leaving the previous customer's stale value behind, while
      // a value the user typed/picked themselves is never touched.
      // 'Both' is ambiguous so it's left for the user to choose explicitly.
      const derivedFulfillmentType: '' | 'delivery' | 'self_pickup' =
        customer.fulfilmentType === 'Self Pickup' ? 'self_pickup'
        : customer.fulfilmentType === 'Delivery' ? 'delivery'
        : '';
      if (fulfillmentType === '' || fulfillmentType === autoFulfillmentTypeRef.current) {
        setFulfillmentType(derivedFulfillmentType);
        autoFulfillmentTypeRef.current = derivedFulfillmentType;
      }
      const derivedTransporter = (customer.sites ?? [])[0]?.transporter || '';
      if (transporter === '' || transporter === autoTransporterRef.current) {
        setTransporter(derivedTransporter);
        autoTransporterRef.current = derivedTransporter;
      }
    }
    const sites = customer.sites ?? [];
    if (siteId) {
      const site = sites.find((s: any) => s.id === siteId);
      if (site) {
        if (!editOrderId && !quoteRef) setShipAddr((site as any).dispatchAddress || site.address || (site as any).fullAddress || '');
        const contacts = site.contacts ?? [];
        // 2026-09-11: removed a "re-resolve contact by id" branch that used
        // to live here (`if (contactId && !contactManual) { ...overwrite
        // contact/email/phone from data.customers... }`) — a live-join, not
        // a snapshot. It ran on every render where custName/siteId/contactId
        // change, which includes BOTH the edit-mode hydrate effect above
        // (setting them from the saved order's own contactId) AND the
        // quoteRef-conversion hydrate branch (setting them from the linked
        // quote's own contactId) — so opening an existing order for edit, or
        // converting a quote into an order, would silently overwrite the
        // just-hydrated contact/email/phone with whatever the CUSTOMER
        // record currently holds instead of the quote/order's own saved
        // snapshot. Same bug, same fix as NewQuote.tsx's cascading effect.
        // Fully redundant for the interactive case too — the contact-picker
        // dropdown further down already sets contact/email/phone directly on
        // click, same as the "auto-pick primary contact" branch below
        // already does when setting contactId for the first time.
        if (!editOrderId && !contactId && !contactManual) {
          const pc = (contacts as any[]).find((ct: any) => ct.isPrimary) || (contacts as any[]).find((ct: any) => ct.email || ct.phone || ct.name) || contacts[0];
          if (pc && (pc.name || pc.email || pc.phone)) { setContactId(pc.id); setContact(pc.name || ''); setEmail(pc.email || ''); setPhone(pc.phone || ''); }
        }
      }
    } else if (sites.length) {
      // Main Office is the only site — pick it automatically.
      setSiteId(sites[0].id);
    }
  }, [custName, siteId, contactId, contactManual, data.customers, editOrderId, quoteRef]);

  // T&C from incoterms
  useEffect(() => {
    if (editOrderId) return;
    const sel = inco === 'OVERRIDE' ? customInco : inco;
    let t = '';
    if (sel.includes('FOB')) t = '1. Delivery: FOB Port of Loading.\n2. Packing & Forwarding: Included.\n3. Freight: Payable by buyer from port.\n4. Payment: As per agreement.';
    else if (sel.includes('DDP') || sel.includes('DAP') || sel.includes('CIF')) t = `1. Delivery: ${sel} Destination.\n2. Insurance & Freight: Included.\n3. Taxes/Duties: As per quotation.\n4. Payment: As per agreement.`;
    if (t && !customTerms) setCustomTerms(t);
  }, [inco, customInco, editOrderId]);

  // ── Unsaved-changes guard ──
  // `dirty` flips true on the first edit after the form hydrates, and is cleared
  // on a successful save. While dirty, refreshing/closing the tab or leaving the
  // page prompts a confirmation so in-progress rate edits aren't lost.
  const [dirty, setDirty] = useState(false);
  const markDirty = () => { if (!dirty) setDirty(true); };

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  // Confirm before in-app navigation away (Back / Cancel) when there are edits.
  const confirmLeave = () =>
    !dirty || window.confirm('You have unsaved changes. Leave without saving?');

  // 2026-10-15: partial-dispatch edit lock. Once an order has a dispatch
  // entry, a line's No of Barrels can't go below what is already dispatched
  // for it, lines with dispatched barrels can't be removed, and no line is
  // renumbered (each dispatch entry points at the order line by its seq).
  // New lines can still be added. No admin override.
  const dispatchedForLine = useMemo(
    () => (editOrderId ? dispatchedByLine(editOrderId, data.dispatchEntries) : new Map<number, number>()),
    [editOrderId, data.dispatchEntries],
  );
  const orderHasDispatch = !!editOrderId && data.dispatchEntries.some(e => e.orderId === editOrderId);

  // Item helpers
  const updateItem = (idx: number, field: keyof OrderItem, value: any) => {
    const ni = [...items];
    const updated = { ...ni[idx], [field]: value };
    if (field === 'qty' || field === 'agreedRate' || field === 'priceBasisConv' || field === 'packing') {
      const packingNum = parseFloat(updated.packing || '') || 0;
      const totalQty = Number(updated.qty) * (packingNum || 1);
      const conv = Number(updated.priceBasisConv) || 1;
      updated.total = totalQty * conv * Number(updated.agreedRate);
    }
    if (field === 'priceBasis' && !value) {
      updated.priceBasisConv = undefined;
      const packingNum = parseFloat(updated.packing || '') || 0;
      const totalQty = Number(updated.qty) * (packingNum || 1);
      updated.total = totalQty * Number(updated.agreedRate);
    }
    ni[idx] = updated;
    setItems(ni);
  };
  const addItem = () => setItems([...items, { seq: items.reduce((m, it) => Math.max(m, Number(it.seq) || 0), 0) + 1, desc: '', productDetail: '', mat: '', hsn: '', qty: 1, uom: 'pcs', packing: '', packingType: '', priceBasis: 'Per kg', agreedRate: 0, gst: 18, total: 0 }]);
  const removeItem = (idx: number) => {
    if (items.length === 1) return;
    if ((dispatchedForLine.get(items[idx].seq) || 0) > 0) return;   // has dispatched barrels — locked
    const left = items.filter((_, i) => i !== idx);
    // Renumbering would point existing dispatch entries at the wrong line.
    setItems(orderHasDispatch ? left : left.map((it, i) => ({ ...it, seq: i + 1 })));
  };

  const subTotal = items.reduce((s, i) => s + i.total, 0);
  // GST (and Insurance, if the customer wants it) is calculated on the FULL
  // order amount — it is NOT reduced by any advance/token payment received.
  // Only after GST is applied does the Received Amount get subtracted, from
  // the GST-inclusive total, to arrive at the Balance Due still owed.
  const ins = curr === 'INR' ? insurance : 0;
  // GST base = full subtotal + insurance (insurance contributes to taxable amount) — mirrors NewQuote.tsx
  const scaledItemGst = curr === 'INR' && subTotal > 0
    ? items.reduce((s, i) => s + i.total * i.gst / 100, 0) * (subTotal + ins) / subTotal
    : 0;
  const maxGstRate = curr === 'INR' ? maxItemGstRate(items) : 0;
  const adj = resolveAdjustments(adjustments, subTotal, scaledItemGst, maxGstRate);
  const adjLines = adj.lines;
  const gstTotal = curr === 'INR' ? adj.gstTotal : 0;
  // Order Total = the full GST-inclusive amount the customer owes for this
  // order, before any advance/token payment is deducted. This is what gets
  // saved as the order's value for dashboards/reporting.
  const grandTotal = Math.round(subTotal + ins + adj.preNet + gstTotal + adj.postNet);
  // Balance Due = Order Total minus whatever's already been received as an
  // advance/token payment. Can go negative if the advance exceeds the order
  // total (i.e. the customer is in credit) — that's intentional, it flags
  // an overpayment rather than silently floors at zero.
  const balanceDue = curr === 'INR' ? Math.round(grandTotal - receivedAmount) : grandTotal;

  // Adjustment row helpers
  const addAdjustment = (_kind: OrderAdjustmentKind, label = '') => {
    setAdjustments(a => [...a, {
      id: 'adj-' + Date.now() + '-' + Math.random().toString(36).slice(2, 5),
      kind: 'charge', label, mode: 'percent', rate: 0,
      direction: 'add',
      taxable: true,
    }]);
  };
  const updateAdjustment = (id: string, patch: Partial<OrderAdjustment>) =>
    setAdjustments(a => a.map(x => x.id === id ? { ...x, ...patch } : x));
  const removeAdjustment = (id: string) => setAdjustments(a => a.filter(x => x.id !== id));

  const validateStep1 = () => {
    const e: Record<string, string> = {};
    // PO number: required, and at least 3 characters to catch stray/test input.
    const poTrimmed = poNo.trim();
    if (!poTrimmed) e.poNo = 'PO Number is required';
    else if (poTrimmed.length < 3) e.poNo = 'PO Number looks too short — enter the customer PO reference';
    if (!custName) e.custName = 'Customer is required';
    // 2026-11-19: Product Name must be a product-list name (or an old saved one).
    const itemProblem = lineItemProblem(items, productNames, { checkQty: true, allowedName });
    if (itemProblem) {
      e.items = itemProblem.message; e.itemsRow = String(itemProblem.row); e.itemsField = itemProblem.field;
      if (itemProblem.field === 'product') flashErrorToast(itemProblem.message);
    }
    else {
      const below = items.find(i => Number(i.qty) < (dispatchedForLine.get(i.seq) || 0));
      if (below) e.items = `${below.desc || `Line ${below.seq}`}: already dispatched ${dispatchedForLine.get(below.seq)} — No of Barrels can't go below this`;
    }
    // Quote ref is compulsory when this order was converted from a quote.
    // Without it the attachment chain (ENQ → Quote → Order) is broken.
    if (quoteRef && !linkedQuoteRef) e.quoteRef = 'Quote reference is missing — cannot save without it';
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const buildOrderData = (): Order => {
    const effQuoteRef = linkedQuoteRef || quoteRef || '';
    const effEnqRef = linkedEnqRef || (effQuoteRef ? (data.quotes.find(q => q.id === effQuoteRef)?.enqRef || '') : '');
    return {
    id: orderId, quoteRef: effQuoteRef,
    enqRef: effEnqRef,
    cust: custName, siteId: siteId || undefined,
    contactId: contactId || undefined,
    contact: contact || undefined,
    email: email || undefined,
    phone: normalizeIndianPhone(phone).value || undefined,
    custEnquiryDocNo: custEnquiryDocNo.trim() || undefined,
    managementNotes: managementNotes.trim() || undefined,
    poNo: poNo.trim(), poDate, dlvDate,
    scheduleDate: scheduleDate || undefined,
    status: editOrderId ? orderStatus : 'Processing',
    value: grandTotal,
    insurance: curr === 'INR' ? ins : 0,
    receivedAmount: curr === 'INR' ? receivedAmount : 0,
    inco: inco === 'OVERRIDE' ? customInco : inco,
    curr,
    ...(pay ? { pay } : {}),
    items, adjustments,
    poFileName: existingPoFileName || undefined,
    authorizedPerson: { name: authName, designation: authDesignation, phone: authPhone },
    customerTier: customerTier || undefined,
    terms: customTerms,
    unitId: unitId || undefined,
    bankAccountId: bankAccountId || undefined,
    priceBasis: priceBasis || undefined,
    eximCode: eximCode || undefined,
    customPoint: customPoint || undefined,
    pan: pan || undefined,
    hsn: defaultHsn || undefined,
    shipToAddress: shipAddr || undefined,
    fulfillmentType: fulfillmentType === '' ? undefined : fulfillmentType,
    transporter: transporter || undefined,
    promisedDeliveryDate: promisedDeliveryDate || undefined,
    estimatedDeliveryDate: estimatedDeliveryDate || undefined,
    remark: dispatchRemark || undefined,
    // Preserve original doer on edit; stamp submitter email on new
    doer: editOrderId ? (data.orders.find(o => o.id === editOrderId)?.doer) : stampName(),
    };
  };

  // Persist the order (with PO upload if any). Returns the orderPayload used,
  // so callers like Generate-PI can pass the same object straight to the PDF.
  const persistOrder = async (): Promise<Order | null> => {
    // View-only logins: never write — PDF / DOCX get the order exactly as saved.
    if (orderLocked) return editingOrder ?? null;
    // Dispatch copy: NEVER writes the live order (handleSaveDispatchCopy saves).
    if (dispatchCopyMode) return null;
    if (!validateStep1()) { setStep(1); return null; }
    // 2026-11-19: a status change that takes the order out of Dispatch (sent to
    // Dispatch, no dispatch entry yet, status really changes to something other
    // than Order Confirmed / Order Pending for Dispatch — orderLeavesDispatch)
    // asks first. No → nothing is saved and the form stays open. An order with
    // dispatch entries never asks: it stays on the Dispatch board.
    if (editingOrder && orderLeavesDispatch(editingOrder, orderStatus, data.dispatchEntries.some(e => e.orderId === editingOrder.id))) {
      const ok = await new Promise<boolean>(resolve => setLeaveDispatchAsk({ status: orderStatus, resolve }));
      if (!ok) return null;
    }
    setErrors({});
    let finalPoFileName = poFile ? poFile.name : existingPoFileName || undefined;
    if (poFile) {
      try {
        const safeName = poFile.name.replace(/[^a-zA-Z0-9.-]/g, '_');
        const { data: publicUrl } = await uploadPublicFile('order-documents', `orders/${orderId}/${safeName}`, poFile);
        if (publicUrl) finalPoFileName = publicUrl;
      } catch { /* use local name as fallback */ }
    }
    const orderPayload: Order = { ...buildOrderData(), poFileName: finalPoFileName };
    // Link by customer_id (also fills it on an old order saved again). A NEW
    // order for a company that isn't a customer or a lead (and doesn't look
    // like one) first creates a LEAD — never a Customer Master record — so
    // its id can be saved on the order.
    // The linked quote's customer_id is always copied while the order is still
    // for the quote's company — even if that customer isn't in the loaded
    // list (pickedCustomer would then miss it and drop the id).
    const sourceQuote = data.quotes.find(q => q.id === (linkedQuoteRef || quoteRef));
    const quoteCustomerId = sourceQuote?.customerId && sameCompanyName(sourceQuote.cust, custName) ? sourceQuote.customerId : '';
    orderPayload.customerId = customerIdForSave({ cust: custName, customerId: customerId || pickedCustomer?.id || quoteCustomerId }, data.customers);
    if (!editOrderId && !orderPayload.customerId) {
      // Lead source: the linked enquiry's Source (and link it), else 'Order'.
      const enq = orderPayload.enqRef ? data.enquiries.find(e => e.id === orderPayload.enqRef) : undefined;
      const lead = leadForUnknownCompany(custName, data.customers, { name: contact, phone, email }, enq
        ? { source: enq.src, enquiryId: enq.id, productInterest: orderPayload.items[0]?.desc }
        : { source: LEAD_SOURCES_AUTO.order, productInterest: orderPayload.items[0]?.desc });
      if (lead) orderPayload.customerId = (await addCustomer({ ...lead, createdBy: user?.email ?? undefined, createdDate: new Date().toISOString() })).id;
    }
    if (editOrderId) {
      // 2026-11-19 (user rule): any login but the view-only ones saves here, on
      // any order — and its status too, even on an order in Dispatch / with
      // dispatch entries (fromOrderForm lets the store's status lock through;
      // the store still refuses the view-only logins). Leaving Dispatch was
      // confirmed above; the store clears the Dispatch stamp / copy as before.
      // Delivered: the manual-Delivered path (mis@ / shishir@ only — the store
      // refuses anyone else) — "Manually marked Delivered by …" in the History
      // Log, same write as the detail panel's markOrderDelivered.
      const manualDelivered = orderPayload.status === 'Delivered' && savedOrderStatus !== 'Delivered';
      await updateOrder(editOrderId, orderPayload, {
        fromOrderForm: true,
        ...(manualDelivered ? { logNote: manualDeliveredLogNote(stampName()) } : {}),
      });
    } else {
      await addOrder(orderPayload);
      if (quoteRef) {
        await updateQuote(quoteRef, { status: 'Won' });
        // Converting to an order wins the quote → close its follow-up process.
        try { await closeFollowUp(quoteRef, 'Won'); } catch { /* no follow-up row — ignore */ }
      }
    }
    return orderPayload;
  };

  // Run contact sync after save — silently for cases 1/2, brief toast for case 3.
  const doContactSync = async (): Promise<boolean> => {
    if (orderLocked || dispatchCopyMode) return false;
    try {
      const fullMsg = await contactSync.run(custName, contact, phone, email, `Order ${editOrderId || orderId}`, { customerId: pickedCustomer?.id });
      if (fullMsg) { setContactSyncMsg(fullMsg); return true; }
    } catch (e) { console.error('Contact sync failed:', e); }
    return false;
  };

  // Save only: persist + navigate back to /orders. No PDF.
  const handleSave = async () => {
    setIsSaving(true);
    try {
      const payload = await persistOrder();
      if (!payload) return;
      setDirty(false);
      const delayed = await doContactSync();
      if (delayed) setTimeout(() => navigate(ordersHome), 4000);
      else navigate(ordersHome);
    } catch (err: any) {
      const isDupOrder = err?.code === '23505' && String(err?.message || '').includes('orders_quote_ref_root_unique');
      setErrors({ global: isDupOrder
        ? 'This quote was just converted to an order by someone else. Please refresh the page and edit the existing order instead.'
        : `Failed to save: ${err?.message || 'Check connection'}` });
    } finally { setIsSaving(false); }
  };

  // Dispatch copy Save: only the DISPATCH_FORM_FIELDS that changed, through
  // saveDispatchFormDetails (dispatch_snapshot + one History Log row). The
  // live order in Orders is never written. Nothing changed → just go back.
  const handleSaveDispatchCopy = async () => {
    if (!dispatchEdit || !editOrderId || isSaving) return;
    const current: Record<string, string> = {
      contact, phone, email, customerTier, inco: inco === 'OVERRIDE' ? customInco : inco, curr, pay,
      shipToAddress: shipAddr, custEnquiryDocNo,
    };
    const changes: Record<string, string> = {};
    for (const f of DISPATCH_FORM_FIELDS) {
      const now = (current[f] ?? '').trim();
      if (now !== (dispatchBaseline.current[f] ?? '').trim()) changes[f] = now;
    }
    if (!Object.keys(changes).length) { setDirty(false); navigate(ordersHome); return; }
    setIsSaving(true);
    try {
      await saveDispatchFormDetails(editOrderId, changes as DispatchFormDetails);
      setDirty(false);
      navigate(ordersHome);
    } catch (err: any) {
      setErrors({ global: `Failed to save: ${err?.message || 'Check connection'}` });
    } finally { setIsSaving(false); }
  };

  // Generate PI: persist (if needed) + download the PDF. Stays on the page
  // so the doer can review and re-tweak before final exit.
  const handleGeneratePI = async () => {
    setIsSaving(true);
    try {
      const payload = await persistOrder();
      if (!payload) return;
      setDirty(false);
      await doContactSync();
      const qt = quoteRef ? data.quotes.find(q => q.id === quoteRef) : undefined;
      const unit = unitId ? data.units.find(u => u.id === unitId) : data.units.find(u => u.is_default);
      const sig = data.signatories.find((s: any) => s.is_default);
      await generateOrderPDF(payload, qt, pickedCustomer, data.settings, sig, unit, true);
    } catch (err) {
      setErrors({ global: `Failed to generate PI: ${(err as any)?.message || 'Check connection'}` });
    } finally { setIsSaving(false); }
  };

  const handleGeneratePIDOCX = async () => {
    setIsSaving(true);
    try {
      const payload = await persistOrder();
      if (!payload) return;
      setDirty(false);
      await doContactSync();
      const qt = quoteRef ? data.quotes.find(q => q.id === quoteRef) : undefined;
      const unit = unitId ? data.units.find(u => u.id === unitId) : data.units.find(u => u.is_default);
      const bank = bankAccountId ? data.bankAccounts.find(b => b.id === bankAccountId)
        : data.bankAccounts.find(b => b.unit_id === unit?.id && b.is_default);
      const sig = data.signatories.find((s: any) => s.is_default);
      await downloadPIDOCX(payload, qt, pickedCustomer, data.settings, sig, unit, bank);
    } catch (err) {
      setErrors({ global: `Failed to generate DOCX: ${(err as any)?.message || 'Check connection'}` });
    } finally { setIsSaving(false); }
  };

  // A locked order is read-only, so nothing to validate — just show it.
  const goPreview = () => { if (orderLocked || validateStep1()) setStep(2); };

  const Stepper = () => (
    <div className="flex items-center flex-1 px-6">
      {STEPS.map((label, i) => {
        const n = i + 1; const active = step === n; const done = step > n;
        return (
          <React.Fragment key={n}>
            <button type="button" onClick={() => done ? setStep(n) : undefined}
              className={`flex flex-col items-center gap-1 ${done ? 'cursor-pointer' : 'cursor-default'}`}>
              <div className={`w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-bold transition-all ${active ? 'bg-red-mrt text-white shadow-sm' : done ? 'bg-green-500 text-white' : 'bg-g200 text-g400'}`}>
                {done ? '✓' : n}
              </div>
              <span className={`text-[9px] font-bold uppercase tracking-wider whitespace-nowrap ${active ? 'text-red-mrt' : done ? 'text-green-600' : 'text-g400'}`}>{label}</span>
            </button>
            {i < STEPS.length - 1 && <div className={`flex-1 h-px mx-3 transition-all ${step > n ? 'bg-green-400' : 'bg-g200'}`} />}
          </React.Fragment>
        );
      })}
    </div>
  );

  const customer = pickedCustomer;
  const relatedQuote = quoteRef ? data.quotes.find(q => q.id === quoteRef) : undefined;

  if (dupOrderAlert) {
    return (
      <div className="flex flex-col h-full items-center justify-center bg-g50 animate-in fade-in duration-200">
        <div className="bg-white border border-amber-200 rounded-[8px] shadow-lg p-7 max-w-[420px] w-full mx-4">
          <div className="flex items-start gap-3 mb-4">
            <div className="w-9 h-9 rounded-full bg-amber-50 border border-amber-200 flex items-center justify-center shrink-0">
              <svg viewBox="0 0 20 20" fill="none" className="w-5 h-5 text-amber-500"><path d="M10 2L2 17h16L10 2z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"/><path d="M10 8v4M10 14.5v.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/></svg>
            </div>
            <div>
              <div className="font-bold text-[14px] text-blk mb-1">Quote Already Converted</div>
              <div className="text-[12.5px] text-g600 leading-relaxed">
                <span className="font-mono font-bold text-sQ">{canSeeEnqQuote ? quoteRef : 'This order'}</span> has already been converted to order{' '}
                <span className="font-mono font-bold text-sW">{dupOrderAlert.existingId}</span>.
              </div>
              <div className="text-[12px] text-g500 mt-2">Open the existing order to make changes. A second order can't be created for the same quote.</div>
            </div>
          </div>
          <div className="flex gap-2 mt-5">
            <Button variant="primary" onClick={() => {
              // Clear the alert and switch this page to edit the existing order.
              // The hydrate effect keys on editOrderId and re-runs to load it.
              const id = dupOrderAlert.existingId;
              setDupOrderAlert(null);
              setSearchParams({ orderId: id });
            }} className="flex-1">
              Edit {dupOrderAlert.existingId}
            </Button>
          </div>
          <button type="button" onClick={() => navigate(-1)} className="mt-3 w-full text-center text-[11px] text-g400 hover:text-g600">← Go back</button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full animate-in fade-in duration-300">

      {/* Header */}
      <div className="pt-4 px-5 pb-3 border-b border-g200">
        <div className="flex items-center justify-between gap-4">
          <div className="shrink-0">
            <div className="font-mono text-[9px] font-bold tracking-[3px] uppercase text-red-mrt mb-0.5">Module 03</div>
            <h1 className="font-serif text-[22px] text-blk tracking-tight leading-tight">
              {dispatchCopyMode ? 'Dispatch Copy ·' : editOrderId ? 'Edit' : 'Create'} <em className="italic text-red-mrt">Order</em>
            </h1>
          </div>
          {dispatchCopyMode ? <div className="flex-1" /> : <Stepper />}
          <div className="flex items-center gap-3 shrink-0">
            {editOrderId && !dispatchCopyMode && (
              <div className="flex items-center gap-2">
                <label className="text-[10px] font-bold text-g500 uppercase tracking-wide">Status</label>
                {/* 2026-11-19 (user rule): changeable by every login except the
                    view-only ones (mum@ / accounts@), on ANY order — also one in
                    Dispatch or with dispatch entries; any status. A change that
                    takes the order out of Dispatch asks first (persistOrder). */}
                {/* 2026-12-21: Order Cancelled / Short Closed are set only from
                    Dispatch and undone only by Reopen — shown here, locked. */}
                <select title={dispatchOnlyStatus ? DISPATCH_ONLY_STATUS_MSG : viewOnly ? `${ORDER_VIEW_ONLY_MSG} — change its status from the Orders list or the order's detail panel` : 'Order status'} value={orderStatus}
                  disabled={viewOnly || dispatchOnlyStatus}
                  onChange={async (e: React.ChangeEvent<HTMLSelectElement>) => {
                    const next = e.target.value as OrderStatus;
                    // Delivered by hand: the existing manual-Delivered path — its
                    // confirmation here, and "Manually marked Delivered by …" in
                    // the History Log on Save (persistOrder). Only mis@ / shishir@
                    // (formCanDeliver = MANUAL_DELIVERED_EMAILS, 2026-11-19). Going
                    // back to an already-Delivered order's own status is not a mark.
                    if (next === 'Delivered' && savedOrderStatus !== 'Delivered') {
                      if (!canPickDelivered(formCanDeliver, orderStatus)) return;
                      if (editOrderId && !(await confirmManualDelivered(editOrderId))) return;
                    }
                    setOrderStatus(next);
                  }}
                  className="font-mono text-[11px] font-bold border border-g300 rounded-[3px] p-[5px_10px] outline-none focus:border-red-mrt bg-white cursor-pointer disabled:cursor-not-allowed disabled:opacity-60">
                  <option value="Order Confirmed">Order Confirmed</option>
                  <option value="Processing">Order Pending for Payment</option>
                  <option value="Order Pending for Dispatch">Order Pending for Dispatch</option>
                  {/* 2026-11-19: only mis@ / shishir@ (MANUAL_DELIVERED_EMAILS), same as
                      the detail panel; for everyone else only when the order already IS
                      Delivered, so it still displays. */}
                  {showDeliveredOption(formCanDeliver, savedOrderStatus) && <option value="Delivered">Delivered</option>}
                  {/* 2026-09-19: Won/Lost — user can move an order into either from here, same as the other statuses */}
                  <option value="Won">Won</option>
                  <option value="Lost">Lost</option>
                  {dispatchOnlyStatus && <option value={savedOrderStatus}>{savedOrderStatus}</option>}
                </select>
              </div>
            )}
            <Button variant="secondary" onClick={() => { if (confirmLeave()) navigate(ordersHome); }}>Back</Button>
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="px-5 pb-6 pt-3 flex-1 overflow-y-auto" onChange={markDirty}>

        {/* ══ STEP 1: Form ══ */}
        {step === 1 && (
          // View-only logins: a disabled fieldset disables every input, select,
          // date, file upload and button inside it.
          <fieldset disabled={orderLocked} className="flex flex-col gap-[12px] min-w-0 border-0 p-0 m-0">

            {dispatchCopyMode ? (
              <div className="bg-amber-50 border border-amber-200 rounded-[3px] p-[9px_14px] text-[12px] font-semibold text-amber-700">
                {hasDispatchCopy
                  ? <>Dispatch copy of {editOrderId}{editingOrder?.soNumber ? ` / ${editingOrder.soNumber}` : ''}, saved when sent to Dispatch
                      {editingOrder?.sentToDispatchAt ? ` on ${fmtIST(new Date(editingOrder.sentToDispatchAt), 'dd-MMM-yyyy hh:mm a')} IST` : ''}. Changes here do not change the order in Orders.
                      {dispatchEdit
                        ? <span className="block font-normal mt-0.5">Only Contact, Phone, Email, Customer Tier, Incoterms, Currency, Payment Terms, Shipping Address and Cust. Enquiry Doc No. can be changed here.</span>
                        : <span className="block font-normal mt-0.5">This form is read-only.</span>}</>
                  : <>No Dispatch copy saved for this order — showing the order. This form is read-only.</>}
              </div>
            ) : viewOnly ? (
              <div className="bg-amber-50 border border-amber-200 rounded-[3px] p-[9px_14px] text-[12px] font-semibold text-amber-700">
                {blockNewOrder ? "View only — you can't create orders." : `${ORDER_VIEW_ONLY_MSG}. This form is read-only.`}
              </div>
            ) : statusLocked && (
              <div className="bg-amber-50 border border-amber-200 rounded-[3px] p-[9px_14px] text-[12px] font-semibold text-amber-700">
                This order is already in Dispatch. You can edit it here, but Dispatch keeps its own copy and will not change.
              </div>
            )}

            {canSeeEnqQuote && quoteRef && !editOrderId && (
              <div className="bg-sW/5 border border-sW/20 rounded-[3px] p-[9px_14px] flex items-center gap-[10px] text-[12px]">
                <span className="text-sW text-[14px]">✓</span>
                <div><strong className="text-sW">Converted from {quoteRef} ({custName})</strong> — Line items loaded.</div>
              </div>
            )}

            {/* Order ID + PO dates row (Dispatch copy: read-only) */}
            <fieldset disabled={lockRest} className="min-w-0 border-0 p-0 m-0">
            <div className="flex items-center gap-4 flex-wrap">
              <div className="bg-blk p-[9px_16px] rounded-[3px] shrink-0">
                <div className="font-mono text-[8px] font-bold tracking-[2px] uppercase text-white/40 mb-0.5">Order No.</div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[15px] font-bold text-white">{orderId}</span>
                  {canSeeEnqQuote && (linkedQuoteRef || quoteRef) && (
                    <span className="font-mono text-[9px] text-white/40 border-l border-white/10 pl-2">{linkedQuoteRef || quoteRef}</span>
                  )}
                </div>
              </div>
              {/* Quote Ref — shown as required field when converting from a quote */}
              {canSeeEnqQuote && quoteRef && (
                <div>
                  <label className="block text-[10px] font-bold tracking-[0.5px] uppercase mb-[3px] text-g500">
                    Quote Reference <span className="text-red-mrt">*</span>
                  </label>
                  <div className={`font-mono text-[13px] font-bold px-[10px] py-[7px] rounded-[3px] border ${errors.quoteRef ? 'border-red-mrt bg-red-lt text-red-mrt' : 'border-g200 bg-g50 text-blk'}`}>
                    {linkedQuoteRef || <span className="text-red-mrt">MISSING</span>}
                  </div>
                  {errors.quoteRef && <p className="text-red-mrt text-[10px] mt-1">{errors.quoteRef}</p>}
                </div>
              )}
              {/* ENQ Ref — read-only, traced from the quote */}
              {canSeeEnqQuote && linkedEnqRef && (
                <div>
                  <label className="block text-[10px] font-bold tracking-[0.5px] uppercase mb-[3px] text-g500">ENQ Reference</label>
                  <div className="font-mono text-[13px] font-bold px-[10px] py-[7px] rounded-[3px] border border-g200 bg-g50 text-blk">
                    {linkedEnqRef}
                  </div>
                </div>
              )}
              <div>
                <label className="block text-[10px] font-bold text-g500 uppercase tracking-[0.5px] mb-[3px]">PO Number <span className="text-red-mrt">*</span></label>
                <input type="text" value={poNo} placeholder="Customer PO reference"
                  onChange={e => { setPoNo(e.target.value); setErrors({ ...errors, poNo: '' }); }}
                  className={`font-sans text-[13px] text-blk bg-white border ${errors.poNo ? 'border-red-mrt' : 'border-g300 focus:border-red-mrt'} rounded-[3px] p-[7px_10px] outline-none focus:ring-[3px] focus:ring-red-lt w-[180px]`} />
                {errors.poNo && <p className="text-red-mrt text-[10px] mt-1">{errors.poNo}</p>}
              </div>
              <div>
                <label className="block text-[10px] font-bold text-g500 uppercase tracking-[0.5px] mb-[3px]">PO Date</label>
                <input type="date" value={poDate} onChange={e => { setPoDate(e.target.value); setDlvDate(localDateStr(new Date(new Date(e.target.value).getTime() + 86400000))); }}
                  className="font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[7px_10px] outline-none focus:border-red-mrt" />
              </div>
              <div>
                <label className="block text-[10px] font-bold text-g500 uppercase tracking-[0.5px] mb-[3px]">Priority</label>
                <select title="Priority" value={dlvPriority} onChange={e => setDlvPriority(e.target.value)} className={selectCls + ' w-[160px]'}>
                  <option>Standard</option><option>Priority</option><option>Critical - Expedite</option>
                </select>
              </div>
              <div>
                <label className="block text-[10px] font-bold text-red-mrt uppercase tracking-[0.5px] mb-[3px]">Required Delivery By</label>
                <input type="date" value={dlvDate} onChange={e => setDlvDate(e.target.value)}
                  className="font-mono text-[13px] font-bold text-blk bg-white border-2 border-red-mrt/30 rounded-[3px] p-[7px_10px] outline-none focus:border-red-mrt" />
              </div>
              <div>
                <label className="block text-[10px] font-bold text-g500 uppercase tracking-[0.5px] mb-[3px]">Schedule Date</label>
                <input type="date" value={scheduleDate} onChange={e => setScheduleDate(e.target.value)}
                  className="font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[7px_10px] outline-none focus:border-red-mrt" />
              </div>
              <div>
                <label className="block text-[10px] font-bold text-g500 uppercase tracking-[0.5px] mb-[3px]">PO Document</label>
                <div className="flex items-center gap-1.5">
                  <input type="file" id="po-upload" className="hidden" onChange={e => { if (e.target.files?.length) { const f = e.target.files[0]; setPoFile(f); setPoLocalUrl(URL.createObjectURL(f)); } }} accept=".pdf,.jpeg,.jpg,.png" />
                  <label htmlFor="po-upload" className="cursor-pointer font-sans text-[11px] font-medium text-blk bg-white border border-g300 rounded-[3px] p-[7px_10px] flex items-center gap-2 hover:bg-g50 transition-colors h-[36px] w-[140px]">
                    <Upload size={13} className="text-g500 shrink-0" />
                    {poFile
                      ? <span className="truncate">{poFile.name}</span>
                      : existingPoFileName
                      ? <span className="truncate text-emerald-600">Existing (click to replace)</span>
                      : 'Upload PO'}
                  </label>
                  {poFile && poLocalUrl && (
                    <a href={poLocalUrl} target="_blank" rel="noopener noreferrer" title="Preview selected file"
                      className="p-1.5 text-g400 hover:text-blue-600 transition-colors" onClick={e => e.stopPropagation()}>
                      <ExternalLink size={14} />
                    </a>
                  )}
                  {!poFile && existingPoFileName && (
                    <a href={existingPoFileName.startsWith('https://')
                        ? existingPoFileName
                        : `https://nheujyknkqeimgpdfyiw.supabase.co/storage/v1/object/public/order-documents/orders/${orderId}/${encodeURIComponent(existingPoFileName)}`}
                      target="_blank" rel="noopener noreferrer" title="Open PO document"
                      className="p-1.5 text-g400 hover:text-blue-600 transition-colors" onClick={e => e.stopPropagation()}>
                      <ExternalLink size={14} />
                    </a>
                  )}
                  {(poFile || existingPoFileName) && (
                    <button type="button" title="Remove" onClick={() => { setPoFile(null); setPoLocalUrl(null); setExistingPoFileName(null); }} className="text-g400 hover:text-red-mrt text-[16px]">×</button>
                  )}
                </div>
              </div>
            </div>
            </fieldset>

            {/* Customer & Contact + Delivery Terms */}
            <div className="grid grid-cols-12 gap-[12px]">
              <div className="col-span-8 bg-white border border-g200">
                <div className="font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-red-mrt p-[11px_16px] border-b border-g200">Customer & Contact</div>
                <div className="p-[12px_16px] grid grid-cols-3 gap-[10px]">
                  <div>
                    <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Customer <span className="text-red-mrt">*</span></label>
                    <fieldset disabled={lockRest} className="min-w-0 border-0 p-0 m-0">
                    <CustomerSearch
                      customers={data.customers}
                      value={custName}
                      onChange={(name, picked) => {
                        setCustName(name); setCustomerId(picked?.id ?? ''); setSiteId(''); setContactId(''); setContact(''); setEmail(''); setPhone(''); setContactManual(false); setErrors({ ...errors, custName: '' });
                        // Auto-fill primary site and primary named contact immediately (mirrors enquiry→quote hydration)
                        if (name) {
                          const cust = picked;
                          setCustomerTier(cust?.tier || '');
                          if (cust) {
                            const ps = mainOffice(cust);
                            if (ps) {
                              setSiteId(ps.id);
                              if (!quoteRef && !editOrderId) setShipAddr((ps as any).dispatchAddress || (ps as any).fullAddress || ps.address || '');
                              const contacts = (ps.contacts ?? []) as any[];
                              const pc = contacts.find((ct: any) => ct.isPrimary) || contacts.find((ct: any) => ct.email || ct.phone || ct.name) || contacts[0];
                              if (pc && (pc.name || pc.email || pc.phone)) { setContactId(pc.id); setContact(pc.name || ''); setEmail(pc.email || ''); setPhone(pc.phone || ''); }
                            }
                          }
                        }
                      }}
                      error={!!errors.custName}
                    />
                    </fieldset>
                    {errors.custName && <p className="text-red-mrt text-[10px] mt-1">{errors.custName}</p>}
                  </div>
                  {/* No Unit picker — every order uses the customer's Main Office. */}
                  {(() => {
                    const canEditTier = ['mis@himalayaterpene.com', 'shishir@himalayaterpene.com'].includes((user?.email ?? '').toLowerCase());
                    return (
                      <div>
                        <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">
                          Customer Tier
                          {!canEditTier && <span className="ml-1 text-g400 font-normal normal-case text-[10px]">(view only)</span>}
                        </label>
                        <select
                          title="Customer Tier"
                          value={customerTier}
                          disabled={!canEditTier}
                          onChange={e => setCustomerTier(e.target.value as CustomerTier | '')}
                          className={`w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none appearance-none bg-[url('data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'10\' height=\'6\'%3E%3Cpath d=\'M1 1l4 4 4-4\' stroke=\'%23888\' stroke-width=\'1.5\' fill=\'none\' stroke-linecap=\'round\'/%3E%3C/svg%3E')] bg-no-repeat bg-[right_9px_center] pr-[26px] cursor-pointer focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt disabled:opacity-60 disabled:cursor-not-allowed`}
                        >
                          <option value="">— No tier —</option>
                          <option>New</option>
                          <option>Bronze</option>
                          <option>Silver</option>
                          <option>Gold</option>
                        </select>
                      </div>
                    );
                  })()}
                </div>
                <div className="p-[0_16px_12px] grid grid-cols-3 gap-[10px]">
                  <div ref={contactRef} className="relative">
                    <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Contact Person</label>
                    {(() => {
                      const siteContacts = ((pickedCustomer?.sites ?? []).find((s: any) => s.id === siteId)?.contacts ?? []) as any[];
                      const filtered = siteContacts.filter((ct: any) => !contact || ct.name.toLowerCase().includes(contact.toLowerCase()));
                      return (
                        <>
                          <input
                            type="text"
                            placeholder={siteId ? 'Type or search contact...' : 'Select customer first'}
                            value={contact}
                            disabled={!siteId}
                            onChange={e => { setContact(e.target.value); setContactId(''); setContactManual(true); setContactOpen(true); }}
                            onFocus={() => { if (siteId) setContactOpen(true); }}
                            onBlur={() => setTimeout(() => setContactOpen(false), 150)}
                            className={`w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt disabled:bg-g50 disabled:cursor-not-allowed`}
                          />
                          {contactOpen && siteContacts.length > 0 && (
                            <div className="absolute z-50 left-0 right-0 top-full mt-0.5 bg-white border border-g200 rounded-[4px] shadow-lg max-h-[160px] overflow-y-auto">
                              {filtered.length === 0 ? (
                                <div className="px-3 py-2 text-[11px] text-g400 italic">No match — name will be saved as typed</div>
                              ) : (
                                filtered.map((ct: any) => (
                                  <button key={ct.id} type="button" onMouseDown={() => { setContactId(ct.id); setContact(ct.name); setEmail(ct.email || ''); setPhone(ct.phone || ''); setContactManual(false); setContactOpen(false); }} className="w-full text-left px-3 py-2 text-[12px] hover:bg-g50 flex items-center justify-between gap-2">
                                    <span className="font-medium text-blk">{ct.name}</span>
                                    {ct.role && <span className="text-[10px] text-g400 font-mono">{ct.role}</span>}
                                  </button>
                                ))
                              )}
                            </div>
                          )}
                        </>
                      );
                    })()}
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Phone</label>
                    <input type="tel" placeholder="+91 98XXX XXXXX" value={phone}
                      onChange={e => { setContactManual(true); setPhone(e.target.value); setPhoneAnomaly(false); }}
                      onBlur={() => { if (phone) { const { value, anomaly } = normalizeIndianPhone(phone); setPhone(value); setPhoneAnomaly(anomaly); } }}
                      className="w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt" />
                    {phoneAnomaly && <p className="text-amber-600 text-[11px] mt-1">Doesn't look like a standard Indian mobile number — saved as entered</p>}
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Email</label>
                    <input type="email" placeholder="contact@company.com" value={email} onChange={e => { setContactManual(true); setEmail(e.target.value); }}
                      className="w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt" />
                  </div>
                </div>
                {/* Notes + dispatch details (Dispatch copy: read-only) */}
                <fieldset disabled={lockRest} className="min-w-0 border-0 p-0 m-0">
                <div className="p-[0_16px_12px]">
                  <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Notes from Management</label>
                  <textarea
                    placeholder="Any notes from management about this customer..."
                    value={managementNotes}
                    onChange={e => setManagementNotes(e.target.value)}
                    className="w-full min-h-[68px] font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt"
                  />
                </div>

                {/* Dispatch details — captured here so they're already on the order by the time a dispatch entry is created for it */}
                <div className="p-[0_16px_12px]">
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-[10px]">
                    <div>
                      <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Fulfillment Type</label>
                      <select value={fulfillmentType} onChange={e => setFulfillmentType(e.target.value as '' | DispatchFulfillmentType)} className={selectCls}>
                        <option value="">— Select —</option>
                        {DISPATCH_FULFILLMENT_TYPES.map(t => <option key={t} value={t}>{fulfillmentLabel(t)}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Loading Charges</label>
                      <input type="text" readOnly value={loadingChargesFor(fulfillmentType)} placeholder="Select Fulfillment Type"
                        title="Set by Fulfillment Type"
                        className="w-full font-sans text-[13px] text-blk bg-g100 border border-g300 rounded-[3px] p-[8px_10px] outline-none cursor-default" />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Transporter</label>
                      <input type="text" value={transporter} onChange={e => setTransporter(e.target.value)} placeholder="Transporter name"
                        className="w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt" />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Promised Delivery Date</label>
                      <input type="date" value={promisedDeliveryDate} onChange={e => setPromisedDeliveryDate(e.target.value)}
                        className="w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt" />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Estimated Delivery Date</label>
                      <input type="date" value={estimatedDeliveryDate} onChange={e => setEstimatedDeliveryDate(e.target.value)}
                        className="w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt" />
                    </div>
                    <div className="col-span-2 sm:col-span-1">
                      <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Remark</label>
                      <input type="text" value={dispatchRemark} onChange={e => setDispatchRemark(e.target.value)} placeholder="Optional remark"
                        className="w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt" />
                    </div>
                  </div>
                </div>
                </fieldset>
              </div>

              <div className="col-span-4 bg-white border border-g200">
                <div className="font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-g600 p-[11px_16px] border-b border-g200">Delivery / Trading Terms</div>
                <div className="p-[12px_16px] flex flex-col gap-[10px]">
                  <div>
                    <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Incoterms</label>
                    <select title="Incoterms" value={inco} onChange={e => { const v = e.target.value; setInco(v); if (v !== 'OVERRIDE') setCustomInco(''); }} className={selectCls}>
                      {INCO_OPTIONS.map(opt => <option key={opt} value={opt}>{opt}</option>)}
                      <option value="OVERRIDE">Other / Override...</option>
                    </select>
                    {inco === 'OVERRIDE' && (
                      <input type="text" value={customInco} placeholder="Specify custom incoterm..." onChange={e => setCustomInco(e.target.value)} className="w-full mt-2 font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt" />
                    )}
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Currency</label>
                    <select value={curr} onChange={e => setCurr(e.target.value)} className={selectCls + ' font-bold'}>
                      <option>INR</option><option>USD</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Payment Terms</label>
                    <select value={pay} onChange={e => setPay(e.target.value)} className={selectCls}>
                      <option value="">— Select —</option>
                      {(PAY_OPTIONS as readonly string[]).map(opt => <option key={opt} value={opt}>{opt}</option>)}
                      {pay && !(PAY_OPTIONS as readonly string[]).includes(pay) && <option value={pay}>{pay}</option>}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Shipping Address</label>
                    <input type="text" value={shipAddr} onChange={e => setShipAddr(e.target.value)} placeholder="Delivery address"
                      className="w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt" />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Cust. Enquiry Doc No.</label>
                    <input type="text" value={custEnquiryDocNo} onChange={e => setCustEnquiryDocNo(e.target.value)} placeholder="Ref/2024/01..."
                      className="w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt" />
                  </div>
                </div>
              </div>
            </div>

            {/* Line items → signatory (Dispatch copy: read-only) */}
            <fieldset disabled={lockRest} className="flex flex-col gap-[12px] min-w-0 border-0 p-0 m-0">
            {/* Line Items */}
            <div className="bg-white border border-g200">
              <div className="p-[11px_16px] border-b border-g200 flex items-center justify-between">
                <span className="font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-g500">Order Line Items</span>
                {errors.items && <span className="text-red-mrt text-[11px] font-medium">{errors.items}</span>}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse border border-g400 text-[12px]">
                    <thead className="bg-g100">
                      <tr>
                        <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-2 py-1.5 text-left border border-g400 w-8">#</th>
                        <th className="font-mono text-[8px] tracking-[1px] uppercase text-red-mrt px-2 py-1.5 text-left border border-g400 min-w-[249px]">Product Name *</th>
                        <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-2 py-1.5 text-left border border-g400 w-[134px] min-w-[134px]">Description</th>
                        <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-2 py-1.5 text-left border border-g400 w-[160px] min-w-[160px]">Billing Name</th>
                        <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-2 py-1.5 text-left border border-g400 w-[72px] min-w-[72px] whitespace-nowrap">HSN Code</th>
                        <th className="font-mono text-[8px] tracking-[1px] uppercase text-red-mrt px-2 py-1.5 text-center border border-g400 w-20 min-w-[80px]">No of Barrels *</th>
                        <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-2 py-1.5 text-center border border-g400 w-24">Packing</th>
                        <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-2 py-1.5 text-center border border-g400 w-24 whitespace-nowrap">Total Qty</th>
                        <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-2 py-1.5 text-center border border-g400 w-[150px] min-w-[150px] whitespace-nowrap">Packing Type</th>
                        <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-2 py-1.5 text-center border border-g400 w-28 min-w-[61px]">Price Basis</th>
                        <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-2 py-1.5 text-right border border-g400 w-32 min-w-[128px] whitespace-nowrap">Unit Rate ({curr === 'USD' ? '$' : '₹'})</th>
                        {curr === 'INR' && <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-2 py-1.5 text-center border border-g400 w-20">GST %</th>}
                        <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-2 py-1.5 text-right border border-g400 w-28">Amount ({curr === 'USD' ? '$' : '₹'})</th>
                        <th className="w-8 border border-g400"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((item, idx) => (
                        <tr key={item.seq} className="hover:bg-g50/50">
                          <td className="px-2 py-[5px] border border-g400 align-middle font-mono font-bold text-g400 text-[11px]">{item.seq}</td>
                          <td className="px-2 py-[5px] border border-g400 align-middle">
                            <ProductSelect
                              value={item.desc}
                              names={productNames}
                              hsnMap={productHintMap}
                              strict
                              onChange={desc => {
                                const ni = [...items];
                                ni[idx] = withProduct(ni[idx], desc);
                                setItems(ni);
                                setErrors({ ...errors, items: '', itemsRow: '', itemsField: '' });
                              }}
                              error={errors.itemsField === 'product' && errors.itemsRow === String(idx)}
                            />
                          </td>
                          <td className="px-2 py-[5px] border border-g400 align-middle">
                            <input type="text" value={item.productDetail || ''} title={item.productDetail || undefined} onChange={e => updateItem(idx, 'productDetail', e.target.value)} placeholder="Details (optional)" className="w-full bg-transparent outline-none text-[12px] font-sans text-blk" />
                          </td>
                          <td className="px-2 py-[5px] border border-g400 align-middle">
                            <BillingNameInput value={item.billingName} onChange={v => setItems(prev => prev.map((it, i) => i === idx ? withBilling(it, v) : it))} />
                          </td>
                          {/* HSN comes from the Billing Name (product_catalog) — read-only, blank when none. */}
                          <td className="px-2 py-[5px] border border-g400 align-middle bg-g100">
                            <input type="text" title="HSN Code (from the Billing Name)" value={item.hsn || ''} readOnly tabIndex={-1}
                              className="w-full bg-transparent outline-none font-mono text-[11px] text-g500 cursor-default" />
                          </td>
                          <td className="px-2 py-[5px] border border-g400 align-middle">
                            <input type="number" min={Math.max(1, dispatchedForLine.get(item.seq) || 0)} value={item.qty || ''} onChange={e => { updateItem(idx, 'qty', Number(e.target.value)); setErrors({ ...errors, items: '', itemsRow: '', itemsField: '' }); }}
                              className={`w-0 min-w-full bg-transparent outline-none font-mono text-[12px] text-center ${errors.itemsField === 'qty' && errors.itemsRow === String(idx) ? 'text-red-mrt ring-1 ring-red-mrt rounded-[2px]' : Number(item.qty) < (dispatchedForLine.get(item.seq) || 0) ? 'text-red-mrt' : 'text-blk'}`} />
                            {(dispatchedForLine.get(item.seq) || 0) > 0 && (
                              <div className={`text-[10px] leading-tight mt-0.5 text-center ${Number(item.qty) < (dispatchedForLine.get(item.seq) || 0) ? 'text-red-mrt font-semibold' : 'text-g500'}`}>
                                Already dispatched: {dispatchedForLine.get(item.seq)} — can't go below this
                              </div>
                            )}
                          </td>
                          <td className="px-2 py-[5px] border border-g400 align-middle">
                            <input type="text" value={item.packing || ''} onChange={e => updateItem(idx, 'packing', e.target.value)} className="w-full bg-transparent outline-none text-[12px] font-sans text-blk" />
                          </td>
                          <td className="px-2 py-[5px] border border-g400 align-middle bg-g100 text-center">
                            {(() => { const p = parseFloat(item.packing || ''); const t = item.qty * p; return (p > 0 && item.qty > 0) ? <span className="font-mono text-[11px] text-g500">{t}</span> : <span className="text-g300 text-[11px]">—</span>; })()}
                          </td>
                          <td className="px-2 py-[5px] border border-g400 align-middle">
                            <PackingTypeSelect
                              options={packingTypeOptions}
                              value={item.packingType || ''}
                              onChange={val => updateItem(idx, 'packingType', val)}
                            />
                          </td>
                          <td className="px-1 py-[3px] border border-g400 align-middle">
                            <select value={item.priceBasis || 'Per kg'} onChange={e => updateItem(idx, 'priceBasis', e.target.value)}
                              className="w-full bg-transparent outline-none font-sans text-[11px] text-blk text-center cursor-pointer">
                              {['Per kg','Per MT','Per Ltr','Per KL','Per Unit','Per Drum','Per Can'].map(o => <option key={o} value={o}>{o}</option>)}
                            </select>
                          </td>
                          <td className="px-[6px] py-[5px] border border-g400 align-middle">
                            <div className="flex items-center gap-1">
                              <input
                                type="checkbox"
                                checked={!!item.rateOverride}
                                onChange={e => updateItem(idx, 'rateOverride', e.target.checked)}
                                title="Override rate with text"
                                className="accent-red-600 shrink-0 cursor-pointer"
                              />
                              {item.rateOverride ? (
                                <input
                                  type="text"
                                  value={item.rateText || ''}
                                  placeholder="Regret"
                                  onChange={e => updateItem(idx, 'rateText', e.target.value)}
                                  className="flex-1 w-0 bg-transparent outline-none font-mono text-[11px] text-red-mrt placeholder:text-g400 min-w-0"
                                />
                              ) : (
                                <input type="number" step="any" min="0" value={item.agreedRate || ''} placeholder="0.00" onChange={e => updateItem(idx, 'agreedRate', Number(e.target.value))}
                                  className="flex-1 w-0 bg-transparent outline-none font-mono text-[12px] text-right text-blk placeholder:text-g300 min-w-0" />
                              )}
                            </div>
                          </td>
                          {curr === 'INR' && (
                            <td className="px-1 py-[5px] border border-g400 align-middle">
                              <select title="GST rate" value={item.gst} onChange={e => updateItem(idx, 'gst', Number(e.target.value))} className="w-full bg-transparent outline-none text-[12px] text-center font-mono text-blk appearance-none cursor-pointer">
                                <option value={18}>18%</option><option value={12}>12%</option><option value={5}>5%</option><option value={0}>0%</option>
                              </select>
                            </td>
                          )}
                          <td className="px-2 py-[5px] border border-g400 align-middle text-right font-mono text-[12px] font-bold text-blk">{formatINR(item.total)}</td>
                          <td className="px-1 py-[5px] border border-g400 align-middle">
                            <button type="button" onClick={() => removeItem(idx)} disabled={items.length === 1 || (dispatchedForLine.get(item.seq) || 0) > 0} className="text-g400 hover:text-red-mrt p-1 transition-colors disabled:opacity-30"
                              title={(dispatchedForLine.get(item.seq) || 0) > 0 ? 'Barrels of this line are already dispatched — it cannot be removed' : 'Remove'}>
                              <svg viewBox="0 0 16 16" width="13" height="13" className="fill-current"><path d="M5.5 1h5v1h-5V1zM3 3v1h10V3H3zm1 2v9h8V5H4zm2 1h1v7H6V6zm3 0h1v7H9V6z" /></svg>
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="border-t border-g200 bg-g50/50">
                        <td colSpan={curr === 'INR' ? 12 : 11} className="px-2 py-2 text-right text-[11px] text-g500">Subtotal (before tax)</td>
                        <td className="px-2 py-2 text-right font-mono text-[12px] font-bold text-blk">{formatINR(subTotal)}</td>
                        <td></td>
                      </tr>
                      {curr === 'INR' && (
                        <tr className="border-b border-g200 bg-g50/50">
                          <td colSpan={12} className="px-2 py-2 text-right">
                            <span className="text-[11px] text-g500">Insurance</span>
                            <button
                              type="button"
                              onClick={() => setInsurance(Math.round(subTotal * 0.0015 * 100) / 100)}
                              className="block ml-auto text-[10px] text-blue-600 hover:text-blue-800 underline underline-offset-2 leading-tight"
                            >Apply 0.15%</button>
                          </td>
                          <td className="px-2 py-1 text-right">
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              value={insurance === 0 ? '' : insurance}
                              onChange={e => setInsurance(e.target.value === '' ? 0 : Math.round(parseFloat(e.target.value) * 100) / 100)}
                              placeholder="0.00"
                              className="w-full text-right font-mono text-[12px] font-bold text-blk bg-transparent border-b border-g300 focus:border-blue-500 outline-none py-0.5 pr-0"
                            />
                          </td>
                          <td></td>
                        </tr>
                      )}
                      {adjLines.filter(l => l.taxable).map(l => (
                        <tr key={l.id} className="bg-g50/50">
                          <td colSpan={curr === 'INR' ? 12 : 11} className="px-2 py-2 text-right text-[11px] text-g500 truncate">
                            {l.label || '(unnamed)'}{l.mode === 'percent' ? ` (${l.rate}%)` : ''}{l.direction === 'deduct' ? ' −' : ''}
                          </td>
                          <td className={`px-2 py-2 text-right font-mono text-[12px] font-bold ${l.amount < 0 ? 'text-red-mrt' : 'text-blk'}`}>
                            {l.amount < 0 ? '−' : ''}{formatINR(Math.abs(l.amount))}
                          </td>
                          <td></td>
                        </tr>
                      ))}
                      {curr === 'INR' && (adj.preNet !== 0 || insurance > 0) && (
                        <tr className="bg-g50/50">
                          <td colSpan={12} className="px-2 py-2 text-right text-[11px] text-g600 border-t border-g100">Taxable Value</td>
                          <td className="px-2 py-2 text-right font-mono text-[12px] font-bold text-blk border-t border-g100">{formatINR(subTotal + insurance + adj.preNet)}</td>
                          <td></td>
                        </tr>
                      )}
                      {curr === 'INR' && (
                        <tr className="border-b border-g200 bg-g50/50">
                          <td colSpan={12} className="px-2 py-2 text-right text-[11px] text-g500">GST Total</td>
                          <td className="px-2 py-2 text-right font-mono text-[12px] font-bold text-blk">{formatINR(gstTotal)}</td>
                          <td></td>
                        </tr>
                      )}
                      {adjLines.filter(l => !l.taxable).map(l => (
                        <tr key={l.id} className="bg-g50/50">
                          <td colSpan={curr === 'INR' ? 12 : 11} className="px-2 py-2 text-right text-[11px] text-g500">
                            {l.label || '(unnamed)'}{l.mode === 'percent' ? ` (${l.rate}%)` : ''}{l.direction === 'deduct' ? ' −' : ''}
                          </td>
                          <td className={`px-2 py-2 text-right font-mono text-[12px] font-bold ${l.amount < 0 ? 'text-red-mrt' : 'text-blk'}`}>
                            {l.amount < 0 ? '−' : ''}{formatINR(Math.abs(l.amount))}
                          </td>
                          <td></td>
                        </tr>
                      ))}
                      {curr === 'INR' && (
                        <tr className="border-b border-g200 bg-g100/60">
                          <td colSpan={12} className="px-2 py-2 text-right text-[11px] text-g600 font-bold">Order Total (incl. GST)</td>
                          <td className="px-2 py-2 text-right font-mono text-[12px] font-bold text-blk">{formatINR(grandTotal)}</td>
                          <td></td>
                        </tr>
                      )}
                      {curr === 'INR' && (
                        <tr className="bg-g50/50">
                          <td colSpan={12} className="px-2 py-2 text-right text-[11px] text-g500">Received Amount</td>
                          <td className="px-2 py-1 text-right">
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              value={receivedAmount === 0 ? '' : receivedAmount}
                              onChange={e => setReceivedAmount(e.target.value === '' ? 0 : Math.max(0, Math.round(parseFloat(e.target.value) * 100) / 100))}
                              placeholder="0.00"
                              className="w-full text-right font-mono text-[12px] font-bold text-blk bg-transparent border-b border-g300 focus:border-blue-500 outline-none py-0.5 pr-0"
                            />
                          </td>
                          <td></td>
                        </tr>
                      )}
                      <tr className="bg-[#1e293b]">
                        <td colSpan={curr === 'INR' ? 12 : 11} className="px-2 py-2.5 text-right text-[12px] font-bold text-white">Balance Due</td>
                        <td className="px-2 py-2.5 text-right font-mono text-[13px] font-bold text-white">{formatINR(balanceDue)}</td>
                        <td className="bg-[#1e293b]"></td>
                      </tr>
                    </tfoot>
                  </table>
              </div>
              <div className="p-[8px_12px] flex items-start gap-3 flex-wrap">
                <div className="inline-flex items-center gap-[6px] p-[7px_9px] text-red-mrt cursor-pointer text-[12px] font-semibold border border-dashed border-red-mrt/25 rounded-[3px] transition-colors hover:bg-red-lt" onClick={() => { if (!orderLocked) addItem(); }}>
                  <svg viewBox="0 0 16 16" className="w-[13px] h-[13px] stroke-red-mrt fill-none stroke-2"><path d="M8 3v10M3 8h10"/></svg>
                  Add Another Line Item
                </div>
              </div>
            </div>

            {/* Taxes & Charges (VAT/TDS/TCS, Freight, P&F, Other) */}
            <div className="bg-white border border-g200">
              <div className="p-[11px_16px] border-b border-g200 flex items-center justify-between flex-wrap gap-2">
                <span className="font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-g500">Taxes &amp; Charges (added to / deducted from total)</span>
                <div className="flex items-center gap-1.5">
                  {([['charge', 'Freight'], ['other', '']] as [OrderAdjustmentKind, string][]).map(([k, label], i) => (
                    <button key={i} type="button" onClick={() => addAdjustment(k, label)}
                      className="text-[10px] font-semibold text-red-mrt border border-red-mrt/25 rounded-[3px] px-2 py-1 hover:bg-red-lt transition-colors">
                      + {label || 'Other'}
                    </button>
                  ))}
                </div>
              </div>
              {adjustments.length === 0 ? (
                <div className="p-[12px_16px] text-[11px] text-g400 italic">No extra taxes or charges. Use the buttons above to add Freight or Other charges.</div>
              ) : (
                <div className="p-[10px_12px] space-y-2">
                  {adjustments.map(a => {
                    const resolved = adjLines.find(l => l.id === a.id);
                    return (
                      <div key={a.id} className="grid grid-cols-[100px_1fr_96px_92px_96px_110px_28px] gap-2 items-center">
                        <div className="font-mono text-[11px] border border-g300 rounded-[3px] px-2 py-[6px] bg-g50 text-g500 select-none">Charge</div>
                        <input type="text" value={a.label} placeholder="Label (e.g. Freight, Other)"
                          onChange={e => updateAdjustment(a.id, { label: e.target.value })}
                          className="text-[12px] border border-g300 rounded-[3px] px-2 py-[6px] outline-none focus:border-red-mrt" />
                        <div className="flex">
                          <button type="button" onClick={() => updateAdjustment(a.id, { mode: 'percent' })}
                            className={`flex-1 text-[11px] font-semibold py-[6px] border rounded-l-[3px] ${a.mode === 'percent' ? 'bg-blk text-white border-blk' : 'bg-white text-g500 border-g300'}`}>%</button>
                          <button type="button" onClick={() => updateAdjustment(a.id, { mode: 'value' })}
                            className={`flex-1 text-[11px] font-semibold py-[6px] border -ml-px rounded-r-[3px] ${a.mode === 'value' ? 'bg-blk text-white border-blk' : 'bg-white text-g500 border-g300'}`}>₹</button>
                        </div>
                        <input type="number" step="any" min="0" value={a.rate || ''} placeholder={a.mode === 'percent' ? '%' : 'amount'}
                          onChange={e => updateAdjustment(a.id, { rate: Number(e.target.value) })}
                          className="font-mono text-[12px] text-right border border-g300 rounded-[3px] px-2 py-[6px] outline-none focus:border-red-mrt" />
                        <button type="button" title={a.taxable ? 'Added before GST (GST applies on it)' : 'Applied after GST'}
                          onClick={() => updateAdjustment(a.id, { taxable: !a.taxable })}
                          className={`text-[10px] font-semibold py-[6px] rounded-[3px] border ${a.taxable ? 'bg-amber-50 text-amber-700 border-amber-300' : 'bg-white text-g500 border-g300'}`}>
                          {a.taxable ? 'Pre-GST' : 'Post-GST'}
                        </button>
                        <div className="flex items-center gap-1.5">
                          <button type="button" title="Add or deduct" onClick={() => updateAdjustment(a.id, { direction: a.direction === 'add' ? 'deduct' : 'add' })}
                            className={`text-[11px] font-bold w-7 py-[6px] rounded-[3px] border ${a.direction === 'deduct' ? 'bg-red-lt text-red-mrt border-red-mrt/30' : 'bg-green-50 text-green-700 border-green-300'}`}>
                            {a.direction === 'deduct' ? '−' : '+'}
                          </button>
                          <span className={`font-mono text-[11px] font-bold ${resolved && resolved.amount < 0 ? 'text-red-mrt' : 'text-blk'}`}>
                            {resolved ? `${resolved.amount < 0 ? '−' : ''}${formatINR(Math.abs(resolved.amount))}` : '—'}
                          </span>
                        </div>
                        <button type="button" onClick={() => removeAdjustment(a.id)} title="Remove" className="text-g400 hover:text-red-mrt p-1">
                          <svg viewBox="0 0 16 16" width="13" height="13" className="fill-current"><path d="M5.5 1h5v1h-5V1zM3 3v1h10V3H3zm1 2v9h8V5H4zm2 1h1v7H6V6zm3 0h1v7H9V6z" /></svg>
                        </button>
                      </div>
                    );
                  })}
                  <div className="text-[10px] text-g400 pt-1">Percentages apply on the items sub-total (excl. GST). <strong className="text-amber-700">Pre-GST</strong> charges (e.g. P&amp;F, Freight) are added to the taxable value and GST is charged on the combined amount{maxGstRate ? ` (@ ${maxGstRate}%)` : ''}; <strong>Post-GST</strong> lines (e.g. TDS) apply after GST.</div>
                </div>
              )}
            </div>

            {/* Export / Tax Details for PI */}
            <div className="bg-white border border-g200">
              <button
                type="button"
                onClick={() => setShowExim(v => !v)}
                className="w-full flex items-center justify-between p-[11px_16px] hover:bg-g50 transition-colors"
              >
                <div className="flex items-center gap-3">
                  <input
                    type="checkbox"
                    checked={showExim}
                    onChange={e => setShowExim(e.target.checked)}
                    onClick={e => e.stopPropagation()}
                    className="accent-red-mrt w-3.5 h-3.5 cursor-pointer"
                  />
                  <span className="font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-g600">Export / Tax Details (for Proforma Invoice)</span>
                  {!showExim && (priceBasis || eximCode || customPoint || pan) && (
                    <span className="text-[9px] text-amber-600 font-bold">● has data</span>
                  )}
                </div>
                <svg viewBox="0 0 16 16" width="14" height="14" className={`fill-g400 transition-transform duration-200 ${showExim ? 'rotate-180' : ''}`}>
                  <path d="M8 10.5L2 4.5h12z" />
                </svg>
              </button>
              {showExim && (
                <div className="p-[12px_16px] grid grid-cols-3 gap-3 border-t border-g200">
                  <div>
                    <label className="block text-[10px] font-bold text-g500 uppercase tracking-[0.5px] mb-[4px]">Price Basis (Incoterms)</label>
                    <input type="text" value={priceBasis} onChange={e => setPriceBasis(e.target.value)} placeholder="EXW - Ex Works"
                      className="w-full font-sans text-[13px] text-blk border border-g300 rounded-[3px] p-[7px_10px] outline-none focus:border-red-mrt" />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-g500 uppercase tracking-[0.5px] mb-[4px]">Exim Code</label>
                    <input type="text" value={eximCode} onChange={e => setEximCode(e.target.value.toUpperCase())} placeholder="IEC0123456789"
                      className="w-full font-mono text-[13px] text-blk border border-g300 rounded-[3px] p-[7px_10px] outline-none focus:border-red-mrt uppercase" />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-g500 uppercase tracking-[0.5px] mb-[4px]">Custom Point</label>
                    <input type="text" value={customPoint} onChange={e => setCustomPoint(e.target.value)} placeholder="ICD Tughlakabad, New Delhi"
                      className="w-full font-sans text-[13px] text-blk border border-g300 rounded-[3px] p-[7px_10px] outline-none focus:border-red-mrt" />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-g500 uppercase tracking-[0.5px] mb-[4px]">Company PAN No.</label>
                    <input type="text" value={pan} onChange={e => setPan(e.target.value.toUpperCase())} placeholder="ABMFM1195K"
                      className="w-full font-mono text-[13px] text-blk border border-g300 rounded-[3px] p-[7px_10px] outline-none focus:border-red-mrt uppercase" />
                  </div>
                  {/* 2026-11-14: "Default HSN Code" removed (user decision) — a row's
                      HSN comes only from its product; blank prints blank. An old
                      order's saved value is kept but never printed. */}
                </div>
              )}
            </div>

            {/* Company Unit & Bank Account for PI */}
            <div className="bg-white border border-g200">
              <div className="p-[11px_16px] border-b border-g200 flex items-center justify-between">
                <span className="font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-g600">Company Unit & Bank Account (for Proforma Invoice)</span>
                {data.units.length === 0 && (
                  <button type="button" onClick={() => navigate('/settings')} className="text-[9px] font-bold text-red-mrt uppercase hover:underline">Configure in Settings →</button>
                )}
              </div>
              <div className="p-[12px_16px] grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[10px] font-bold text-g500 uppercase tracking-[0.5px] mb-[4px]">Company Unit</label>
                  <select title="Select unit" value={unitId} onChange={e => setUnitId(e.target.value)} className={selectCls} disabled={data.units.length === 0}>
                    <option value="">{data.units.length === 0 ? '— No units configured —' : '— Select unit —'}</option>
                    {data.units.map(u => (
                      <option key={u.id} value={u.id}>{u.name}{u.is_default ? ' (default)' : ''}</option>
                    ))}
                  </select>
                  {unitId && (() => {
                    const u = data.units.find(x => x.id === unitId);
                    return u ? (
                      <div className="text-[10px] text-g400 mt-1.5 font-mono leading-relaxed">
                        {u.gstin && <div>GSTIN: <span className="text-g600 font-semibold">{u.gstin}</span></div>}
                        {u.address && <div className="truncate" title={u.address}>{u.address}</div>}
                      </div>
                    ) : null;
                  })()}
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-g500 uppercase tracking-[0.5px] mb-[4px]">Bank Account</label>
                  <select title="Select bank account" value={bankAccountId} onChange={e => setBankAccountId(e.target.value)} className={selectCls} disabled={!unitId}>
                    <option value="">{!unitId ? '— Select unit first —' : '— Select bank account —'}</option>
                    {data.bankAccounts.filter(b => b.unit_id === unitId).map(b => (
                      <option key={b.id} value={b.id}>{b.bank_name} · ****{b.account_no.slice(-4)}{b.is_default ? ' (default)' : ''}</option>
                    ))}
                  </select>
                  {bankAccountId && (() => {
                    const b = data.bankAccounts.find(x => x.id === bankAccountId);
                    return b ? (
                      <div className="text-[10px] text-g400 mt-1.5 font-mono leading-relaxed">
                        <div>A/c: <span className="text-g600 font-semibold">{b.account_no}</span> · IFSC: <span className="text-g600 font-semibold">{b.ifsc}</span></div>
                      </div>
                    ) : null;
                  })()}
                </div>
              </div>
            </div>

            {/* Signatory & T&C */}
            <div className="grid grid-cols-12 gap-[12px]">
              <div className="col-span-8 bg-white border border-g200">
                <div className="p-[11px_16px] border-b border-g200 flex items-center justify-between">
                  <span className="font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-red-mrt">Terms & Conditions (Proforma)</span>
                  <button type="button" onClick={() => setCustomTerms('')} className="text-[9px] font-bold text-g400 uppercase hover:text-red-mrt hover:underline">Reset</button>
                </div>
                <div className="p-[12px_16px]">
                  <textarea value={customTerms} onChange={e => setCustomTerms(e.target.value)}
                    placeholder="Enter terms &amp; conditions..."
                    className="w-full min-h-[200px] font-sans text-[12.5px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt resize-none" />
                </div>
              </div>

              <div className="col-span-4 bg-white border border-g200">
                <div className="p-[11px_16px] border-b border-g200"><span className="font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-g600">Authorized Signatory</span></div>
                <div className="p-[12px_16px] flex flex-col gap-3">
                  {/* Auto-derived from the logged-in user (resolvedSignatory) for a
                      new order, or the saved order's own value when editing —
                      never manually editable, see store/index.tsx. */}
                  {!editOrderId && resolvedSignatory.status === 'unmapped' ? (
                    <div className="text-[12px] text-red-mrt bg-red-lt border border-red-mrt/20 rounded-[3px] px-3 py-2.5">
                      No signatory mapped for this account — contact MIS.
                    </div>
                  ) : !editOrderId && resolvedSignatory.status === 'needs-picker' ? (
                    <div className="text-[12px] text-g500 bg-g50 border border-g200 rounded-[3px] px-3 py-2.5">
                      Waiting for identity selection…
                    </div>
                  ) : authName ? (
                    <div className="text-[13px] bg-g50 border border-g200 rounded-[3px] px-3 py-2.5 space-y-0.5">
                      <div className="font-bold text-blk">{authName}</div>
                      {authDesignation && <div className="text-g500">{authDesignation}</div>}
                      {authPhone && <div className="text-g400">{authPhone}</div>}
                    </div>
                  ) : (
                    <div className="text-[12px] text-g400 italic bg-g50 border border-dashed border-g200 rounded-[3px] px-3 py-2.5">
                      No signatory on record
                    </div>
                  )}
                </div>
              </div>
            </div>
            </fieldset>
          </fieldset>
        )}

        {/* ══ STEP 2: Preview ══ */}
        {step === 2 && (
          <div className="space-y-[12px]">
            <div className="grid grid-cols-3 gap-[12px]">
              <div className="bg-white border border-g200 rounded-[3px] p-4">
                <div className="font-mono text-[8px] font-bold tracking-[2px] uppercase text-red-mrt pb-2 border-b border-g200 mb-3">Order Info</div>
                <div className="space-y-1.5 text-[12px]">
                  <div className="flex justify-between"><span className="text-g500">Order No.</span><span className="font-mono font-bold text-blk">{orderId}</span></div>
                  <div className="flex justify-between"><span className="text-g500">PO No.</span><span className="font-medium">{poNo}</span></div>
                  <div className="flex justify-between"><span className="text-g500">PO Date</span><span>{poDate}</span></div>
                  <div className="flex justify-between"><span className="text-g500">Delivery By</span><span className="text-red-mrt font-medium">{dlvDate}</span></div>
                  {editOrderId && <div className="flex justify-between"><span className="text-g500">Status</span><span className="font-bold uppercase text-[10px] px-2 py-0.5 bg-g100 rounded">{orderStatus}</span></div>}
                </div>
              </div>
              <div className="bg-white border border-g200 rounded-[3px] p-4">
                <div className="font-mono text-[8px] font-bold tracking-[2px] uppercase text-red-mrt pb-2 border-b border-g200 mb-3">Customer</div>
                <div className="text-[12px] space-y-1">
                  <div className="font-bold text-[14px] text-blk">{custName || '—'}</div>
                  {contact && <div className="text-g500">{contact}</div>}
                  {email && <div className="text-g400 text-[11px] break-all">{email}</div>}
                  {shipAddr && <div className="text-g400 text-[11px] mt-1 border-t border-g100 pt-1">{shipAddr}</div>}
                </div>
              </div>
              <div className="bg-white border border-g200 rounded-[3px] p-4">
                <div className="font-mono text-[8px] font-bold tracking-[2px] uppercase text-red-mrt pb-2 border-b border-g200 mb-3">Delivery</div>
                <div className="text-[12px] space-y-1.5">
                  <div className="flex justify-between"><span className="text-g500">Incoterms</span><span>{inco === 'OVERRIDE' ? customInco : inco}</span></div>
                  <div className="flex justify-between"><span className="text-g500">Currency</span><span className="font-bold">{curr}</span></div>
                  {pay && <div className="flex justify-between"><span className="text-g500">Payment Terms</span><span>{pay}</span></div>}
                  <div className="flex justify-between"><span className="text-g500">Priority</span><span>{dlvPriority}</span></div>
                  {(poFile || existingPoFileName) && <div className="flex justify-between"><span className="text-g500">PO Doc</span><span className="text-green-600 text-[11px]">✓ Attached</span></div>}
                </div>
              </div>
            </div>

            <div className="bg-white border border-g200 rounded-[3px]">
              <div className="p-[11px_16px] border-b border-g200 flex justify-between items-center">
                <span className="font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-g600">{items.length} Line Item{items.length !== 1 ? 's' : ''}</span>
                <span className="font-mono text-[12px] font-bold text-red-mrt">{formatINR(balanceDue)}</span>
              </div>
              <table className="w-full text-[12px]">
                <tbody>
                  {items.map(item => (
                    <tr key={item.seq} className="border-b border-g200 last:border-0">
                      <td className="px-4 py-2 font-mono text-g400 text-[10px] w-8">{item.seq}</td>
                      <td className="px-4 py-2 text-blk">
                        {item.desc || <span className="text-g300 italic">No description</span>}
                        {item.productDetail?.trim() && <span className="block text-[11px] text-g600 mt-0.5 whitespace-pre-wrap break-words">{item.productDetail.trim()}</span>}
                        {item.packingType &&<span className="block text-[10px] text-g400 mt-0.5">{item.packingType}</span>}
                      </td>
                      <td className="px-4 py-2 text-g500 text-right w-24">
                        {item.qty}{item.packing ? ` × ${item.packing}` : ''} {item.priceBasis || 'Per kg'}
                      </td>
                      <td className="px-4 py-2 font-mono text-right w-36">
                        {item.rateOverride ? <span className="text-red-mrt font-bold">{item.rateText || 'Regret'}</span> : formatINR(item.agreedRate)}
                      </td>
                      <td className="px-4 py-2 font-mono font-bold text-right w-28 text-blk">{formatINR(item.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="flex justify-end p-4">
                <div className="w-[300px] text-[12px] space-y-1.5">
                  <div className="flex justify-between text-g500"><span>Sub-Total</span><span className="font-mono">{formatINR(subTotal)}</span></div>
                  {curr === 'INR' && insurance > 0 && <div className="flex justify-between text-g500"><span>Insurance</span><span className="font-mono">{formatINR(insurance)}</span></div>}
                  {adjLines.filter(l => l.taxable).map(l => (
                    <div key={l.id} className="flex justify-between text-g500">
                      <span className="truncate pr-2">{l.label || '(unnamed)'}{l.mode === 'percent' ? ` (${l.rate}%)` : ''}</span>
                      <span className={`font-mono ${l.amount < 0 ? 'text-red-mrt' : ''}`}>{l.amount < 0 ? '−' : ''}{formatINR(Math.abs(l.amount))}</span>
                    </div>
                  ))}
                  {curr === 'INR' && (adj.preNet !== 0 || insurance > 0) && <div className="flex justify-between text-g600 border-t border-g100 pt-1"><span>Taxable Value</span><span className="font-mono">{formatINR(subTotal + insurance + adj.preNet)}</span></div>}
                  {curr === 'INR' && <div className="flex justify-between text-g500"><span>GST Total</span><span className="font-mono">{formatINR(gstTotal)}</span></div>}
                  {adjLines.filter(l => !l.taxable).map(l => (
                    <div key={l.id} className="flex justify-between text-g500">
                      <span className="truncate pr-2">{l.label || '(unnamed)'}{l.mode === 'percent' ? ` (${l.rate}%)` : ''}</span>
                      <span className={`font-mono ${l.amount < 0 ? 'text-red-mrt' : ''}`}>{l.amount < 0 ? '−' : ''}{formatINR(Math.abs(l.amount))}</span>
                    </div>
                  ))}
                  {curr === 'INR' && <div className="flex justify-between font-bold text-g600 border-t border-g100 pt-1"><span>Order Total (incl. GST)</span><span className="font-mono">{formatINR(grandTotal)}</span></div>}
                  {curr === 'INR' && receivedAmount > 0 && <div className="flex justify-between text-g500"><span>Received Amount</span><span className="font-mono">−{formatINR(receivedAmount)}</span></div>}
                  <div className="flex justify-between font-bold text-blk border-t border-g200 pt-2 text-[14px]"><span>Balance Due</span><span className="font-mono text-red-mrt">{formatINR(balanceDue)}</span></div>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-[12px]">
              <div className="bg-white border border-g200 rounded-[3px] p-4">
                <div className="font-mono text-[8px] font-bold tracking-[2px] uppercase text-g500 pb-2 border-b border-g200 mb-3">Authorized Signatory</div>
                {authName ? (
                  <div className="text-[12px] space-y-1"><div className="font-bold text-[14px] text-blk">{authName}</div><div className="text-g500">{authDesignation}</div>{authPhone && <div className="text-g400">{authPhone}</div>}</div>
                ) : <div className="text-[11px] text-g400 italic">No signatory set</div>}
              </div>
              <div className="bg-white border border-g200 rounded-[3px] p-4">
                <div className="font-mono text-[8px] font-bold tracking-[2px] uppercase text-g500 pb-2 border-b border-g200 mb-3">Terms & Conditions</div>
                <div className="text-[11px] text-g500 whitespace-pre-wrap leading-relaxed line-clamp-6">{customTerms || <span className="italic">No terms set</span>}</div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Sticky footer */}
      <div className="flex items-center justify-between p-[12px_20px] bg-white border-t border-g200 sticky bottom-0 z-50 shadow-[0_-4px_10px_rgba(0,0,0,0.03)]">
        <div>
          {step > 1 && (
            <button type="button" onClick={() => setStep(1)} className="bg-white border border-g300 text-g600 font-mono text-[10px] font-bold tracking-widest uppercase px-[16px] py-[9px] rounded-[3px] hover:bg-g50 flex items-center gap-2">
              ← Back
            </button>
          )}
        </div>
        <div className="flex items-center gap-[10px]">
          {dispatchCopyMode ? (
            // Dispatch copy: Save (the 9 fields → dispatch_snapshot) + Back only —
            // no Preview / PI / email / status change here.
            <>
              {dispatchEdit && (
                <button type="button" onClick={handleSaveDispatchCopy} disabled={isSaving}
                  className="bg-red-mrt text-white font-mono text-[11px] font-bold tracking-widest uppercase px-[20px] py-[10px] rounded-[3px] shadow-sm hover:bg-red-h disabled:opacity-50 flex items-center gap-2">
                  {isSaving ? 'Saving...' : 'Save Dispatch Copy'}
                </button>
              )}
              <button type="button" onClick={() => { if (confirmLeave()) navigate(ordersHome); }} disabled={isSaving} className="bg-white border border-g300 text-g600 font-mono text-[10px] font-bold tracking-widest uppercase px-[16px] py-[9px] rounded-[3px] hover:bg-g50 disabled:opacity-50">
                Back
              </button>
            </>
          ) : step === 1 ? (blockNewOrder ? null :
            <button type="button" onClick={goPreview} className="bg-red-mrt text-white font-mono text-[11px] font-bold tracking-widest uppercase px-[20px] py-[10px] rounded-[3px] shadow-sm hover:bg-red-h hover:-translate-y-0.5 active:translate-y-0 flex items-center gap-2">
              Preview →
            </button>
          ) : (
            <>
              {!orderLocked && (
              <button type="button" onClick={handleSave} disabled={isSaving}
                className="bg-white border border-g300 text-blk font-mono text-[11px] font-bold tracking-widest uppercase px-[20px] py-[10px] rounded-[3px] shadow-sm hover:bg-g50 hover:border-blk disabled:opacity-50 flex items-center gap-2">
                <svg viewBox="0 0 16 16" width="12" height="12" className="fill-current"><path d="M4 2v12h8V6l-4-4H4zm1 1h2v3h2V3h1.172L11 3.828V13H5V3zm2 6v3h2v-3H7z" /></svg>
                {isSaving ? 'Saving...' : (editOrderId ? 'Save Amendments' : 'Save Order')}
              </button>
              )}
              <button type="button" onClick={handleGeneratePI} disabled={isSaving}
                className="bg-g700 text-white font-mono text-[11px] font-bold tracking-widest uppercase px-[20px] py-[10px] rounded-[3px] shadow-sm hover:bg-blk disabled:opacity-50 flex items-center gap-2">
                <svg viewBox="0 0 16 16" width="12" height="12" className="fill-current"><path d="M4 2v12h8V6l-4-4H4zm1 1h2v3h2V3h1.172L11 3.828V13H5V3zm2 6v3h2v-3H7z" /></svg>
                {isSaving ? 'Working...' : 'PDF'}
              </button>
              <button type="button" onClick={handleGeneratePIDOCX} disabled={isSaving}
                className="bg-blue-600 text-white font-mono text-[11px] font-bold tracking-widest uppercase px-[20px] py-[10px] rounded-[3px] shadow-sm hover:bg-blue-700 disabled:opacity-50 flex items-center gap-2">
                <svg viewBox="0 0 16 16" width="12" height="12" className="fill-current"><path d="M4 2v12h8V6l-4-4H4zm1 1h2v3h2V3h1.172L11 3.828V13H5V3zm2 6v3h2v-3H7z" /></svg>
                {isSaving ? 'Working...' : 'DOCX'}
              </button>
              {/* 2026-11-18: hidden for the view-only logins (mum@ / accounts@). */}
              {!viewOnly && (
              <button type="button" onClick={() => setShowEmailModal(true)} disabled={isSaving}
                className="bg-blk text-white font-mono text-[11px] font-bold tracking-widest uppercase px-[20px] py-[10px] rounded-[3px] shadow-sm hover:bg-g700 hover:-translate-y-0.5 active:translate-y-0 disabled:opacity-50 flex items-center gap-2">
                <svg viewBox="0 0 16 16" width="12" height="12" className="fill-current"><path d="M2 4h12v8H2zM3 5l5 3.5L13 5v-.5L8 8 3 4.5V5z" /></svg>
                Email to Client
              </button>
              )}
              <div className="h-5 w-px bg-g200" />
              <button type="button" onClick={() => { if (confirmLeave()) navigate(ordersHome); }} disabled={isSaving} className="bg-white border border-g300 text-g600 font-mono text-[10px] font-bold tracking-widest uppercase px-[16px] py-[9px] rounded-[3px] hover:bg-g50 disabled:opacity-50">
                Cancel
              </button>
            </>
          )}
          {errors.global && <span className="text-red-mrt text-[11px] font-bold">{errors.global}</span>}
        </div>
      </div>

      {/* 2026-11-19: confirm before a status change takes the order out of Dispatch. */}
      {leaveDispatchAsk && (
        <ConfirmDialog
          title="Remove from Dispatch?"
          confirmLabel="Continue"
          onConfirm={() => { leaveDispatchAsk.resolve(true); setLeaveDispatchAsk(null); }}
          onCancel={() => { leaveDispatchAsk.resolve(false); setLeaveDispatchAsk(null); }}
        >
          This order is in Dispatch. Changing the status to <strong>{leaveDispatchAsk.status === 'Processing' ? 'Order Pending for Payment' : leaveDispatchAsk.status}</strong> will remove it from the Dispatch board. Continue?
        </ConfirmDialog>
      )}

      {/* Email modal */}
      {showEmailModal && !viewOnly && (
        <SendEmailModal
          mode="order"
          doc={buildOrderData()}
          relatedQuote={relatedQuote}
          customer={customer}
          settings={data.settings}
          defaultSignatory={data.signatories.find((s: any) => s.is_default)}
          onClose={() => setShowEmailModal(false)}
          onSent={async () => {
            setShowEmailModal(false);
            if (!orderLocked) await handleSave();
          }}
        />
      )}

      {contactSync.dialog}

      {/* Contact sync — Case 3 toast (all slots full) */}
      {contactSyncMsg && (
        <div className="fixed bottom-5 right-5 z-50 max-w-[360px] bg-amber-50 border border-amber-300 rounded-[4px] shadow-lg p-[12px_14px] flex items-start gap-2.5 animate-in slide-in-from-bottom-2 duration-300">
          <svg viewBox="0 0 20 20" fill="none" className="w-4 h-4 text-amber-500 shrink-0 mt-0.5"><path d="M10 2L2 17h16L10 2z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"/><path d="M10 8v4M10 14.5v.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/></svg>
          <p className="text-[11.5px] text-amber-800 leading-relaxed flex-1">{contactSyncMsg}</p>
          <button type="button" onClick={() => setContactSyncMsg(null)} className="shrink-0 text-amber-400 hover:text-amber-700 ml-1 font-bold text-[16px] leading-none">×</button>
        </div>
      )}
    </div>
  );
}