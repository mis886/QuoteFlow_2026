import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAppStore } from '../store';
import { Button } from '../components/ui';
import { customerOfDoc, dispatchOrderView, DispatchFormDetails, mainOffice, formatINR, siteLabel, PAY_OPTIONS, canDeleteRecords, resolveAdjustments, maxItemGstRate, fmtDate, fmtIST, remainingByLine, totalRemaining, canActOnDispatchBoard, DISPATCH_FULFILLMENT_TYPES, fulfillmentLabel, loadingChargesFor, doerLabel, orderBalanceClosed, lowersEntryQty, BALANCE_CLOSED_QTY_MSG } from '../lib/utils';
import { DispatchFulfillmentType, DispatchEntry, DispatchLrFile, Order, OrderItem, CustomerTier } from '../lib/types';
import { BHIWANDI_LR_REMOVED_LABEL, canRemoveBhiwandiLr, isBhiwandiLr, syncBhiwandiLrsForEntry } from '../lib/bhiwandiDispatchLink';
import { lineItemProblem } from '../components/ProductSelect';
import { orderLineBillingName } from '../lib/lineItemProducts';
import { PackingTypeSelect } from '../components/PackingTypeSelect';
import { usePackingTypes } from '../hooks/usePackingTypes';
import { useLineItemProducts } from '../hooks/useLineItemProducts';
import { Upload, ExternalLink, Loader2, Search, X, Mail, MessageCircle } from 'lucide-react';
import { supabase, uploadPublicFile, resolveCoaStorageUrl } from '../lib/supabase';
import { logActivity } from '../lib/activityLog';
import { SendEmailModal, DispatchEmailAttachment } from '../components/SendEmailModal';
import { DocFileActions } from '../components/DocFileActions';
import { DispatchStepRecord, FINISH_STEPS_FIRST, entryPosition, isImportedEntry, needsBhiwandiEmail, orderFulfillmentFor, readyForNewEntry, STEP11_WHATSAPP_LABEL, showStep11WhatsApp, step11WhatsAppBlock, entryIsDirectDelivery, entryRoundOf, doBarrelsByLine } from '../lib/dispatchFlow';
import { autoCompleteEntrySteps, loadEntryStepRecords, loadOrderStepRecords, markEntryDocsSentWhatsApp, roundIsDirectDeliveryInDb, roundIsWadaInDb } from '../lib/dispatchEntrySteps';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { searchCoaDocuments, uploadCoaDocument } from '../lib/coaDocuments';
import { coaNotRequiredForItems } from '../lib/coaAge';
import { STEP_BUTTONS_LOCKED_TIP } from '../components/DispatchBoard';

// "Documents Attachment" fields shown in this form once an existing dispatch
// entry is being saved as "Dispatch → Sent" (every save is one now — see
// below). Mirrors the "PO Document" field on the Order form (NewOrder.tsx):
// a file picked here is only uploaded when the whole form is saved, not
// immediately on selection. COA is handled separately below (see the COA
// picker state further down) — it reuses the shared coa_document library
// (search-and-attach, or upload-new-and-attach) the same way
// NewStockInward.tsx's "COA" section does, rather than a plain file input.
type DispatchDocKey = 'invoiceEwayBill' | 'lr' | 'supplierPortal' | 'termCardAttachment';
// 2026-09-19: Invoice/Eway Bill and LR now accept any number of documents
// (multi-file), matching the "+ Add Email" / "+ Add Contact Number" pattern
// on the Customer form — see MULTI_DOC_FIELDS/multiDocSlots below. Supplier
// Portal and Term Card Attachment are unchanged, still single-file.
type MultiDocKey = 'invoiceEwayBill' | 'lr';
type SingleDocKey = 'supplierPortal' | 'termCardAttachment';
// 2026-10-26: the Documents Attachment fields a customer can require with
// every dispatch (customers.req_doc_*). Invoice and Eway Bill share the one
// "Invoice / Eway Bill" upload. 2026-12-17: Term Card Attachment can be
// required too (customers.req_doc_term_card), attached at Step 8.
type RequiredDocKey = MultiDocKey | 'coa' | 'supplierPortal' | 'termCardAttachment';
const REQUIRED_DOC_LABELS: Record<RequiredDocKey, string> = { invoiceEwayBill: 'Invoice / Eway Bill', lr: 'LR', coa: 'COA', supplierPortal: 'Supplier Portal', termCardAttachment: 'Term Card Attachment' };
// The Dispatch step from which each one blocks Save (that step or later,
// incl. Done = 12). Before it the field only shows its red *. 2026-10-30:
// LR / COA / Supplier Portal moved one step on with the new Step 9 (Bhiwandi).
// 2026-12-17 (user): every required document except the LR is attached at
// Step 8 (Step 11 is then just Email to Client) — COA / Supplier Portal → 8.
const REQUIRED_DOC_STEP: Record<RequiredDocKey, number> = { invoiceEwayBill: 8, lr: 10, coa: 8, supplierPortal: 8, termCardAttachment: 8 };

const DISPATCH_DOC_FIELDS: { key: DispatchDocKey; label: string; urlKey: keyof DispatchEntry; nameKey: keyof DispatchEntry; filesKey?: keyof DispatchEntry; slug: string; multi: boolean }[] = [
  { key: 'invoiceEwayBill', label: 'Invoice / Eway Bill', urlKey: 'invoiceEwayBillUrl', nameKey: 'invoiceEwayBillName', filesKey: 'invoiceEwayBillFiles', slug: 'invoice-eway-bill', multi: true },
  { key: 'lr', label: 'LR', urlKey: 'lrUrl', nameKey: 'lrName', filesKey: 'lrFiles', slug: 'lr', multi: true },
  { key: 'supplierPortal', label: 'Supplier Portal', urlKey: 'supplierPortalUrl', nameKey: 'supplierPortalName', slug: 'supplier-portal', multi: false },
  { key: 'termCardAttachment', label: 'Term Card Attachment', urlKey: 'termCardAttachmentUrl', nameKey: 'termCardAttachmentName', slug: 'term-card-attachment', multi: false },
];
const SINGLE_DOC_FIELDS = DISPATCH_DOC_FIELDS.filter(f => !f.multi) as (Omit<typeof DISPATCH_DOC_FIELDS[number], 'key'> & { key: SingleDocKey })[];
const MULTI_DOC_FIELDS = DISPATCH_DOC_FIELDS.filter(f => f.multi) as (Omit<typeof DISPATCH_DOC_FIELDS[number], 'key' | 'filesKey'> & { key: MultiDocKey; filesKey: keyof DispatchEntry })[];

// One row in a multi-document field's list — either a file already saved on
// this entry (kind: 'existing') or a freshly-picked file not yet uploaded
// (kind: 'new'). Unlike the Customer form's "+ Add Email" (which adds a
// blank row to type into), a file field has nothing to add until a file is
// actually chosen — so both the primary "Upload" control (when the field is
// still empty) and the "+ Add" link (once it has files) open the same OS
// file picker and append a filled 'new' slot the instant something is
// picked. There's no empty/unfilled slot state to render.
// 2026-12-19: `meta` = the extra keys of an LR that came from Bhiwandi
// (source / do_number / by / at — DispatchLrFile); kept as they are on Save.
type DocSlotMeta = Omit<DispatchLrFile, 'url' | 'name'>;
type DocSlot =
  | { id: string; kind: 'existing'; url: string; name: string; meta?: DocSlotMeta }
  | { id: string; kind: 'new'; file: File; localUrl: string };

let docSlotSeq = 0;
const newDocSlotId = () => `slot-${Date.now()}-${++docSlotSeq}`;
const existingSlot = ({ url, name, ...meta }: DispatchLrFile): DocSlot =>
  ({ id: newDocSlotId(), kind: 'existing', url, name, ...(Object.keys(meta).length ? { meta } : {}) });
const slotIsBhiwandi = (s: DocSlot) => s.kind === 'existing' && isBhiwandiLr(s.meta);

// Builds a multi-doc field's initial slot list from its saved files array,
// falling back to the legacy single url/name columns for any entry that
// predates this feature (or the migration backfill, as a safety net).
const buildDocSlots = (files: DispatchLrFile[] | undefined, legacyUrl?: string, legacyName?: string): DocSlot[] => {
  if (files && files.length) return files.map(existingSlot);
  if (legacyUrl) return [{ id: newDocSlotId(), kind: 'existing' as const, url: legacyUrl, name: legacyName || 'Document' }];
  return [];
};

const inputCls = "w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt transition-shadow disabled:bg-g50 disabled:cursor-not-allowed disabled:text-g500";
const selectCls = "w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none appearance-none bg-[url('data:image/svg+xml,%3Csvg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'10\\' height=\\'6\\'%3E%3Cpath d=\\'M1 1l4 4 4-4\\' stroke=\\'%23888\\' stroke-width=\\'1.5\\' fill=\\'none\\' stroke-linecap=\\'round\\'/%3E%3C/svg%3E')] bg-no-repeat bg-[right_9px_center] pr-[26px] cursor-pointer focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt disabled:opacity-60 disabled:cursor-not-allowed";
const labelCls = "block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]";
const sectionHeaderCls = "font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-red-mrt p-[11px_16px] border-b border-g200";

// Direct-link guard for creating a NEW dispatch entry: the order must exist,
// have been sent to Dispatch (sentToDispatchAt — the "Order Pending for
// Dispatch" button in Orders), still be in a dispatchable status, and still
// have barrels left to dispatch. Returns the reason it's blocked, or null if
// allowed. Never applied when editing an existing entry.
function newDispatchBlockReason(order: Order | undefined, orderRef: string, entries: DispatchEntry[]): string | null {
  if (!order) return 'Order not found.';
  if (!order.sentToDispatchAt) return `${order.id} hasn't been sent to Dispatch. In the Orders module, click 'Order Pending for Dispatch' first.`;
  if (order.status !== 'Order Confirmed' && order.status !== 'Order Pending for Dispatch') {
    return `${order.id || orderRef} is '${order.status}'. Only Order Confirmed orders can be dispatched.`;
  }
  if (totalRemaining(order, entries) <= 0) return 'Already fully dispatched.';
  return null;
}

// A line with its "No of Barrels" set to qty, Amount recomputed the same way
// as updateItem below.
function withQty(item: OrderItem, qty: number): OrderItem {
  const packingNum = parseFloat(item.packing || '') || 0;
  const totalQty = qty * (packingNum || 1);
  const conv = Number(item.priceBasisConv) || 1;
  return { ...item, qty, total: totalQty * conv * Number(item.agreedRate) };
}

// One read-only box in the "Order Details" card — grey '—' when empty,
// truncated with a tooltip so long values never overflow the box.
function ReadOnlyBox({ label, value, className = 'text-[12.5px]', children }: { label: string; value?: string | null; className?: string; children?: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <label className={labelCls}>{label}</label>
      <div className="flex items-center border border-g200 rounded-[3px] px-3 h-[38px] bg-g50 min-w-0" title={value || undefined}>
        {value
          ? <span className={`truncate min-w-0 ${className}`}>{children ?? value}</span>
          : <span className="text-g400 text-[12.5px]">—</span>}
      </div>
    </div>
  );
}

const INCO_OPTIONS = [
  'EXW', 'FOB', 'CIF', 'CFR', 'DAP', 'DDP', 'FCA',
  'Ex Bhiwandi Warehouse', 'Ex Bhiwandi Warehouse Self Pickup',
  'Ex Factory Warehouse', 'Delivered', 'Free Delivery till Transport', 'Ex-Port',
];

// Full-page "New Dispatch Entry" form — mirrors the page chrome + bordered
// card sections used by NewOrder.tsx (Customer & Contact / Delivery Terms
// panels) rather than a small modal, since this form carries the full order
// summary + line items. Two entry points:
//   /dispatch/new?orderRef=<ORD>&toSent=1 — ALWAYS a new dispatch entry for
//     that order (an order can have many; a partial dispatch keeps the same
//     Order No. + SO No.), lines pre-filled with what's still left to dispatch.
//     Only once the order's open dispatch has finished Step 7 (readyForNewEntry).
//   /dispatch/new?entryId=<DSP> — edits exactly that entry (updateDispatchEntry).
export function NewDispatchEntry() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const orderRef = searchParams.get('orderRef');
  const entryIdParam = searchParams.get('entryId');
  // &pill=delivered (opened from List → Delivered) → Save / Email / Back
  // return to that pill.
  const boardPill = searchParams.get('pill');
  const dispatchHome = `/dispatch${boardPill && /^[a-z]+$/.test(boardPill) ? `?pill=${boardPill}` : ''}`;
  const { data, user, loading, addDispatchEntry, updateDispatchEntry, saveDispatchFormDetails, isReadOnlyUser, isAdmin, markDispatchEmailSent, markDispatchBhiwandiEmailSent, markDispatchDocsSentWhatsApp, clearDispatchDocsSentWhatsApp, autoMarkOrderDeliveredFromDispatch, revertOrderDeliveredIfPendingAgain, canSeeEnqQuote, refreshData } = useAppStore();
  // Dispatch never reads the live order: see dispatchOrderView.
  const dispatchOrders = useMemo(() => data.orders.map(dispatchOrderView), [data.orders]);
  const canEditTier = canDeleteRecords(user?.email);
  // This whole page is locked to view-only for isReadOnlyUser (the Bhiwandi
  // warehouse login) — see the <fieldset> wraps below — with one deliberate
  // exception: the LR document field, which is the one thing that login is
  // allowed to upload/replace/remove. Every other logged-in user gets the
  // opposite: LR is view-only for them, everything else on this page is
  // normal. See isReadOnlyUser usage throughout this file.
  // mum@himalayaterpene.com and every ADMIN_EMAILS login (mis@, shishir@,
  // anil@ — see isAdmin in store/index.tsx) get the same LR edit access as
  // isReadOnlyUser (the Bhiwandi login) — but ONLY for LR. Unlike Bhiwandi,
  // none of these logins are read-only anywhere else in the app; this is
  // purely an added exception to who can edit the LR field, computed with
  // canEditLr below. 2026-12-15: accounts@ added — same LR access as mum@.
  const LR_EDIT_EMAILS = ['mum@himalayaterpene.com', 'accounts@himalayaterpene.com'];
  const canEditLr = isReadOnlyUser || isAdmin || LR_EDIT_EMAILS.includes((user?.email ?? '').trim().toLowerCase());
  const packingTypeOptions = usePackingTypes();
  // 2026-11-19: Product Name / Billing Name are read-only here (order line's);
  // `names` only feeds the Save check (lineItemProblem).
  const { names: productNames } = useLineItemProducts();

  const [type, setType] = useState<'' | DispatchFulfillmentType>('');
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [existingEntryId, setExistingEntryId] = useState<string | null>(null);

  // Order-derived fields — auto-fetched from the order, but editable here so
  // a typo or trading-term change can be corrected without leaving this page.
  // Saved into the Dispatch snapshot, never the live order (Customer + Unit
  // stay read-only since changing them has knock-on effects on
  // site/contact/GST elsewhere).
  const [contact, setContact] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [customerTier, setCustomerTier] = useState<CustomerTier | ''>('');
  const [inco, setInco] = useState('');
  const [curr, setCurr] = useState('INR');
  const [pay, setPay] = useState('');
  const [shipAddr, setShipAddr] = useState('');
  const [custEnquiryDocNo, setCustEnquiryDocNo] = useState('');
  // Order Line Items — editable copy of the order's saved items: corrections
  // here are saved on the dispatch entry only (its own items), never on the
  // order or the Dispatch snapshot.
  const [items, setItems] = useState<OrderItem[]>([]);
  const [insurance, setInsurance] = useState(0);

  // Dispatch-specific fields
  const [transporter, setTransporter] = useState('');
  const [remark, setRemark] = useState('');
  const [promisedDeliveryDate, setPromisedDeliveryDate] = useState('');
  const [estimatedDeliveryDate, setEstimatedDeliveryDate] = useState('');
  // The old "Order → Dispatch" stage is retired: every save here is a
  // "Dispatch → Sent" save (sentAt always set — see handleSubmit), so the
  // Documents Attachment section below is always shown.

  // "Documents Attachment".
  // Single-file fields (Supplier Portal, Term Card Attachment) — unchanged
  // from before: docFiles/docLocalUrls hold a freshly-picked, not-yet-
  // uploaded file; existingDocUrls/Names hold what's already saved.
  // touchedDocs tracks which of these two fields the user actually changed
  // this session, so handleSubmit only overwrites those.
  const [docFiles, setDocFiles] = useState<Partial<Record<SingleDocKey, File>>>({});
  const [docLocalUrls, setDocLocalUrls] = useState<Partial<Record<SingleDocKey, string>>>({});
  const [existingDocUrls, setExistingDocUrls] = useState<Partial<Record<SingleDocKey, string>>>({});
  const [existingDocNames, setExistingDocNames] = useState<Partial<Record<SingleDocKey, string>>>({});
  const [touchedDocs, setTouchedDocs] = useState<Set<SingleDocKey>>(new Set());

  // Multi-file fields (Invoice/Eway Bill, LR) — one list of DocSlot rows per
  // field; see the DocSlot type above. multiDocTouched mirrors touchedDocs:
  // only fields the user actually added/picked/removed something in get
  // written back on Save, leaving every other field's saved list untouched.
  const [multiDocSlots, setMultiDocSlots] = useState<Record<MultiDocKey, DocSlot[]>>({ invoiceEwayBill: [], lr: [] });
  const [multiDocTouched, setMultiDocTouched] = useState<Set<MultiDocKey>>(new Set());

  // Invoice Number — a plain manually-typed value, shown next to Remark in
  // the Customer & Contact card (not gated behind Status, same as Remark).
  const [invoiceNumber, setInvoiceNumber] = useState('');
  // 2026-10-23: while an existing entry sits at Dispatch Step 8 its Invoice
  // Number is required; at Step 10 (Delivery) its LR. Saving the proof — or
  // sending to Bhiwandi for Step 9 / Email to Client for Step 11 — completes that step
  // (autoCompleteEntrySteps). entrySteps = that entry's dispatch_steps rows
  // (null until loaded / for a new entry).
  const [entrySteps, setEntrySteps] = useState<DispatchStepRecord[] | null>(null);
  const [invoiceError, setInvoiceError] = useState('');
  const [lrError, setLrError] = useState('');
  const [stepWarning, setStepWarning] = useState('');
  const invoiceInputRef = useRef<HTMLInputElement>(null);
  const lrFieldRef = useRef<HTMLDivElement>(null);
  // Required-documents check (see enforcedDocs) — the fields a Save was blocked on.
  const [blockedDocs, setBlockedDocs] = useState<Set<RequiredDocKey>>(new Set());
  const docsCardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!existingEntryId) { setEntrySteps(null); return; }
    let live = true;
    loadEntryStepRecords(existingEntryId).then(rows => { if (live) setEntrySteps(rows); }, () => {});
    return () => { live = false; };
  }, [existingEntryId]);

  // New entry: the order's step rows, to check Step 7 is done (null until loaded).
  const [orderSteps, setOrderSteps] = useState<DispatchStepRecord[] | null>(null);
  const [orderStepsError, setOrderStepsError] = useState('');
  useEffect(() => {
    if (entryIdParam || !orderRef) return;
    let live = true;
    setOrderSteps(null);
    setOrderStepsError('');
    loadOrderStepRecords(orderRef).then(
      rows => { if (live) setOrderSteps(rows); },
      err => { if (live) setOrderStepsError(err?.message || 'check your connection'); },
    );
    return () => { live = false; };
  }, [orderRef, entryIdParam]);

  const handleDocFileChange = (key: SingleDocKey, file: File) => {
    setDocFiles(prev => ({ ...prev, [key]: file }));
    setDocLocalUrls(prev => ({ ...prev, [key]: URL.createObjectURL(file) }));
    setTouchedDocs(prev => new Set(prev).add(key));
  };

  const handleDocRemove = (key: SingleDocKey) => {
    setDocFiles(prev => { const n = { ...prev }; delete n[key]; return n; });
    setDocLocalUrls(prev => { const n = { ...prev }; delete n[key]; return n; });
    setExistingDocUrls(prev => ({ ...prev, [key]: undefined }));
    setExistingDocNames(prev => ({ ...prev, [key]: undefined }));
    setTouchedDocs(prev => new Set(prev).add(key));
  };

  // Picking a file for a multi-doc field — via either the primary "Upload"
  // control (field still empty) or the "+ Add" link (field already has
  // files) — appends it as a new, already-filled slot in one step.
  const pickAndAddMultiDocFile = (key: MultiDocKey, file: File) => {
    setMultiDocSlots(prev => ({ ...prev, [key]: [...prev[key], { id: newDocSlotId(), kind: 'new', file, localUrl: URL.createObjectURL(file) }] }));
    setMultiDocTouched(prev => new Set(prev).add(key));
    if (key === 'lr') setLrError('');
  };

  // 2026-12-19: LRs from Bhiwandi removed in this session (only mis@ / shishir@
  // can) — logged after Save, so they're never added back (syncBhiwandiLrsForEntry).
  const removedBhiwandiLrs = useRef<DispatchLrFile[]>([]);
  // LRs syncBhiwandiLrsForEntry just saved on the entry → shown as saved files
  // (the field is not marked changed: they're already in the database).
  // 2026-12-21: + the Bhiwandi LRs the sync replaced / took off are dropped from the list.
  const addSyncedLrSlots = (added: DispatchLrFile[], dropped: string[] = []) =>
    setMultiDocSlots(prev => {
      const gone = new Set(dropped);
      const kept = prev.lr.filter(s => !(s.kind === 'existing' && slotIsBhiwandi(s) && gone.has(s.url)));
      const have = new Set(kept.map(s => (s.kind === 'existing' ? s.url : '')));
      return { ...prev, lr: [...kept, ...added.filter(f => !have.has(f.url)).map(existingSlot)] };
    });
  // Entry page opened: make the Bhiwandi LRs of this order + round match Bhiwandi (one per DO).
  const syncedForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!existingEntryId || syncedForRef.current === existingEntryId) return;
    syncedForRef.current = existingEntryId;
    let live = true;
    syncBhiwandiLrsForEntry(existingEntryId, user?.email ?? null).then(async ({ added, dropped }) => {
      if (!live || (!added.length && !dropped.length)) return;
      addSyncedLrSlots(added, dropped);
      setLrError('');
      loadEntryStepRecords(existingEntryId).then(rows => { if (live) setEntrySteps(rows); }, () => {});
      void refreshData();
    }, err => { if (live) setStepWarning(`The LR from Bhiwandi could not be added to this entry (${err?.message || 'check your connection'}).`); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [existingEntryId]);
  const removeMultiDocSlot = (key: MultiDocKey, slotId: string) => {
    const slot = multiDocSlots[key].find(s => s.id === slotId);
    if (slot && slotIsBhiwandi(slot)) {
      if (!canRemoveBhiwandiLr(user?.email)) return;
      if (slot.kind === 'existing') removedBhiwandiLrs.current.push({ url: slot.url, name: slot.name, ...slot.meta });
    }
    setMultiDocSlots(prev => ({ ...prev, [key]: prev[key].filter(s => s.id !== slotId) }));
    setMultiDocTouched(prev => new Set(prev).add(key));
  };

  // COA — search the shared coa_document library (by product name or lot no.)
  // and attach one, or upload a brand-new certificate there. Adapted from the
  // identical picker in NewStockInward.tsx's "COA" section. 2026-09-19:
  // multi-document, like Invoice/Eway Bill and LR — coaFiles holds every
  // attached {url,name}, each already fully resolved the moment it's picked
  // (a library search-select just references an existing storage URL, and
  // "Upload New" both stores the file and inserts it into coa_document
  // immediately) — unlike LR/Invoice there's no deferred-upload File object
  // to track here, only the final list written to this dispatch entry on
  // Save (via coaTouched, same as every other Documents Attachment field).
  const [coaFiles, setCoaFiles] = useState<{ url: string; name: string }[]>([]);
  const [coaTouched, setCoaTouched] = useState(false);
  // 2026-10-10: the COA urls that were on the entry when it was loaded — i.e.
  // SAVED ones. A COA attached in this session is in coaFiles straight away
  // but is not saved until Save, so it gets no View / Download buttons.
  const [savedCoaUrls, setSavedCoaUrls] = useState<Set<string>>(new Set());

  // 2026-10-10: View + Download buttons on saved documents — ONLY when this
  // page is showing an entry that is already saved, i.e. one that sits in the
  // Dispatched or Email Sent tab. Decided from the loaded record, never from
  // the URL: existingEntryId is set only once a saved dispatch entry has been
  // loaded (Create Dispatch = ?orderRef=, no saved entry → 'create'), and
  // every saved entry is Email Sent when emailSentAt is set, else Dispatched
  // (same rule as the two tabs in Dispatch.tsx).
  const savedDispatchEntry = existingEntryId ? data.dispatchEntries.find(e => e.id === existingEntryId) : undefined;
  const docStage: 'create' | 'dispatched' | 'emailSent' = !savedDispatchEntry ? 'create' : savedDispatchEntry.emailSentAt ? 'emailSent' : 'dispatched';
  const showDocActions = docStage === 'dispatched' || docStage === 'emailSent';
  // Once at least one COA is attached, the search/upload panel hides behind
  // a "+ Add COA" link (mirroring Invoice/Eway Bill and LR) and this toggles
  // it back open to attach another. With nothing attached yet, the panel is
  // always shown directly — see the render below.
  const [showCoaPicker, setShowCoaPicker] = useState(false);
  const [coaSearch, setCoaSearch] = useState('');
  const [coaSearchDebounced, setCoaSearchDebounced] = useState('');
  const [coaResults, setCoaResults] = useState<any[]>([]);
  const [coaSearchLoading, setCoaSearchLoading] = useState(false);
  const [newCoaFile, setNewCoaFile] = useState<File | null>(null);
  const [coaUploading, setCoaUploading] = useState(false);
  const [coaUploadError, setCoaUploadError] = useState('');

  useEffect(() => {
    const t = setTimeout(() => setCoaSearchDebounced(coaSearch.trim()), 350);
    return () => clearTimeout(t);
  }, [coaSearch]);

  useEffect(() => {
    const controller = new AbortController();
    setCoaSearchLoading(true);
    // 2026-11-04: the shared helper (lib/coaDocuments.ts) — same query as before.
    searchCoaDocuments(coaSearchDebounced, { signal: controller.signal, limit: 20 }).then(({ data: rows, error }) => {
      if (controller.signal.aborted) return;
      if (error) { console.error(error); setCoaResults([]); setCoaSearchLoading(false); return; }
      setCoaResults(rows ?? []);
      setCoaSearchLoading(false);
    });
    return () => controller.abort();
  }, [coaSearchDebounced]);

  const selectCoaDoc = (doc: any) => {
    setCoaFiles(prev => [...prev, { url: resolveCoaStorageUrl(doc.storage_path), name: doc.file_name }]);
    setCoaTouched(true);
    setShowCoaPicker(false);
    setCoaSearch('');
  };

  const removeCoaFile = (url: string) => {
    setCoaFiles(prev => prev.filter(f => f.url !== url));
    setCoaTouched(true);
  };

  const handleUploadNewCoa = async () => {
    setCoaUploadError('');
    if (!newCoaFile) { setCoaUploadError('Choose a file to upload.'); return; }
    setCoaUploading(true);
    try {
      // No single "product name" field applies to a dispatch (an order can
      // carry several line items) — fall back through the first line item's
      // product, then the customer name, so the shared library still gets a
      // meaningful, searchable label instead of a blank one.
      const coaProductName = (items[0]?.desc || selectedOrder?.cust || existingEntryId || selectedOrderId || 'Dispatch').trim();
      // 2026-11-04: the shared helper (lib/coaDocuments.ts) — same upload + row as before.
      const row = await uploadCoaDocument({
        file: newCoaFile, productName: coaProductName, lotNo: null, docType: 'COA',
        uploadedBy: user?.email ?? null, notes: `Dispatch ${existingEntryId || selectedOrderId || ''}`.trim(),
      });

      selectCoaDoc(row);
      setCoaResults(prev => [row, ...prev]);
      setNewCoaFile(null);
    } catch (e: any) {
      console.error(e);
      setCoaUploadError(e?.message || 'Failed to upload document.');
    }
    setCoaUploading(false);
  };

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [productErrorRow, setProductErrorRow] = useState<number | null>(null);  // row whose Product Name box is red
  const [emailMode, setEmailMode] = useState<'client' | 'bhiwandi' | null>(null);
  // 2026-11-17: this entry's round has only Wada DO(s) → Step 9 skipped
  // (roundIsWadaInDb). Loaded with the entry; false until known.
  const [entryWada, setEntryWada] = useState(false);
  // 2026-12-15: the entry id the Wada check above last finished for — the
  // "Email to Bhiwandi Warehouse" label waits for it (never shown on a Wada round).
  const [entryWadaFor, setEntryWadaFor] = useState<string | null>(null);

  // Email to Client needs a saved entry — its attachments come from saved
  // documents, and onSent stamps email_sent_at on that entry's id.
  // 2026-10-31: the button also sends Step 9's Bhiwandi email — it goes out
  // first, while the entry still needs it (needsBhiwandiEmail, checked here
  // against the step rows saved right now); the next click is the client
  // email. The modal only ever opens from this button.
  const openEmailModal = async () => {
    if (!existingEntryId) { setError('Please save the dispatch entry first'); return; }
    setError('');
    const entry = data.dispatchEntries.find(e => e.id === existingEntryId);
    let records: DispatchStepRecord[];
    // 2026-11-17: a Wada DO round has no Step 9 → always the client email.
    let skipStep9 = false;
    try {
      [records, skipStep9] = await Promise.all([
        loadEntryStepRecords(existingEntryId),
        entry ? roundIsWadaInDb(entry.orderId, entryRoundOf(entry, data.dispatchEntries.filter(x => x.orderId === entry.orderId)) || 1) : Promise.resolve(false),
      ]);
    } catch (err: any) {
      setError(`Could not check the Dispatch step: ${err?.message || 'check your connection'}.`);
      return;
    }
    setEntrySteps(records);
    setEntryWada(skipStep9);
    setEmailMode(entry && needsBhiwandiEmail(entry, records, { skipStep9 }) ? 'bhiwandi' : 'client');
  };

  const hydrateFromOrder = (order: Order) => {
    setContact(order.contact || '');
    setPhone(order.phone || '');
    setEmail(order.email || '');
    setCustomerTier(order.customerTier || '');
    setInco(order.inco || '');
    setCurr(order.curr || 'INR');
    setPay(order.pay || '');
    // Order's own ship-to first; else the customer's Main Office dispatch address.
    setShipAddr(order.shipToAddress || mainOffice(customerOfDoc(order, data.customers))?.dispatchAddress || '');
    setCustEnquiryDocNo(order.custEnquiryDocNo || '');
    // 2026-11-19: Billing Name = the order line's (saved, else from the product
    // list by product name, else the product name — orderLineBillingName).
    setItems(order.items.map(i => ({ ...i, billingName: orderLineBillingName(i) })));
    setInsurance(order.insurance ?? 0);
    // Carried forward from the order (now fillable there at creation time) —
    // overridden below by the dispatch entry's own saved values, if one exists.
    if (order.fulfillmentType) setType(order.fulfillmentType);
    setTransporter(order.transporter || '');
    setRemark(order.remark || '');
    setPromisedDeliveryDate(order.promisedDeliveryDate || '');
    setEstimatedDeliveryDate(order.estimatedDeliveryDate || '');
  };

  // Mirrors NewOrder.tsx's updateItem — recomputes an item's Amount whenever
  // qty, rate, or packing (which feeds Total Qty) changes.
  // 2026-11-21: set once the user changes a line (the DO prefill below never overwrites them).
  const itemsTouched = useRef(false);
  const updateItem = (idx: number, field: keyof OrderItem, value: any) => {
    itemsTouched.current = true;
    const ni = [...items];
    const updated = { ...ni[idx], [field]: value };
    if (field === 'qty' || field === 'agreedRate' || field === 'priceBasisConv' || field === 'packing') {
      const packingNum = parseFloat(updated.packing || '') || 0;
      const totalQty = Number(updated.qty) * (packingNum || 1);
      const conv = Number(updated.priceBasisConv) || 1;
      updated.total = totalQty * conv * Number(updated.agreedRate);
    }
    ni[idx] = updated;
    setItems(ni);
  };

  // Unlike NewOrder.tsx's removeItem, this deliberately does NOT renumber the
  // remaining items' `seq` after a removal — each line's seq is the ORDER's
  // line seq, which remainingByLine and handleSubmit's remaining-qty check
  // match on. This form (unlike NewOrder.tsx) never adds new lines, only
  // removes existing ones; renumbering would shift a later item onto an
  // earlier line's seq and misattribute quantities.
  const removeItem = (idx: number) => { if (items.length === 1) return; itemsTouched.current = true; setItems(items.filter((_, i) => i !== idx)); };

  // Preload from ?entryId= (edit that exact entry) or ?orderRef= (new entry
  // for that order). Waits for the store to load so remaining quantities are
  // computed off every saved entry. Guarded to run once so it never
  // clobbers in-progress edits.
  const hydratedRef = useRef(false);
  useEffect(() => {
    if (hydratedRef.current || loading) return;
    const existing = entryIdParam ? data.dispatchEntries.find(e => e.id === entryIdParam) : undefined;
    if (entryIdParam && !existing) return;
    const order = dispatchOrders.find(o => o.id === (existing ? existing.orderId : orderRef));
    if (!order) return;
    hydratedRef.current = true;
    setSelectedOrderId(order.id);
    hydrateFromOrder(order);
    if (existing) {
      setExistingEntryId(existing.id);
      // Entry's own saved value wins; fall back to what hydrateFromOrder just
      // set from the order rather than blanking it when the entry has none.
      setType(existing.fulfillmentType || order.fulfillmentType || '');
      setTransporter(existing.transporter || order.transporter || '');
      setRemark(existing.remark || order.remark || '');
      setPromisedDeliveryDate(existing.promisedDeliveryDate || order.promisedDeliveryDate || '');
      setEstimatedDeliveryDate(existing.estimatedDeliveryDate || order.estimatedDeliveryDate || '');
      setExistingDocUrls({
        supplierPortal: existing.supplierPortalUrl,
        termCardAttachment: existing.termCardAttachmentUrl,
      });
      setExistingDocNames({
        supplierPortal: existing.supplierPortalName,
        termCardAttachment: existing.termCardAttachmentName,
      });
      setMultiDocSlots({
        invoiceEwayBill: buildDocSlots(existing.invoiceEwayBillFiles, existing.invoiceEwayBillUrl, existing.invoiceEwayBillName),
        lr: buildDocSlots(existing.lrFiles, existing.lrUrl, existing.lrName),
      });
      const loadedCoaFiles = existing.coaFiles && existing.coaFiles.length ? existing.coaFiles : (existing.coaUrl ? [{ url: existing.coaUrl, name: existing.coaName || 'COA' }] : []);
      setCoaFiles(loadedCoaFiles);
      setSavedCoaUrls(new Set(loadedCoaFiles.map(f => f.url)));
      setInvoiceNumber(existing.invoiceNumber || '');
      // Reopening a saved dispatch entry must show what was actually
      // dispatched, not the order's own (unchanged) confirmed quantities —
      // the entry carries its own items/insurance snapshot for exactly this.
      if (existing.items && existing.items.length) setItems(existing.items.map(i => ({ ...i })));
      if (typeof existing.insurance === 'number') setInsurance(existing.insurance);
    } else {
      // Brand-new entry ("Create Dispatch Entry" on the drawer's Step 8): each line's No of Barrels starts at what's still left
      // to dispatch across all of this order's entries; fully dispatched
      // lines are hidden. Then fill any blanks hydrateFromOrder left from the
      // customer/site defaults.
      const remaining = remainingByLine(order, data.dispatchEntries);
      setItems(order.items
        .filter(i => (remaining.get(i.seq) || 0) > 0)
        .map(i => withQty({ ...i, billingName: orderLineBillingName(i) }, remaining.get(i.seq) || 0)));
      // 2026-11-21: when this round already has DO(s), each line starts at the
      // barrels on them — the SUM of every DO row (one per lot) of that line,
      // capped at what's left; a line on no DO starts at 0 (not saved unless
      // filled in). No DO yet → the remaining, as above. Still editable.
      const round = data.dispatchEntries.filter(e => e.orderId === order.id && !isImportedEntry(e)).length + 1;
      supabase.from('stock_movements').select('order_line_seq, billing_name, num_articles')
        .eq('type', 'outward').eq('order_id', order.id).eq('dispatch_round', round)
        .then(({ data: rows, error: doErr }) => {
          if (doErr || !rows?.length || itemsTouched.current) return;
          const onDo = doBarrelsByLine(order, rows.map(r => ({
            orderLineSeq: r.order_line_seq ?? undefined, billingName: r.billing_name ?? undefined, articles: Number(r.num_articles) || 0 })));
          setItems(prev => prev.map(i => withQty(i, Math.min(remaining.get(i.seq) || 0, onDo.get(i.seq) ?? 0))));
        });
      // Insurance is charged once, on the order's first dispatch — same as
      // the old leftover orders, which always carried insurance 0.
      if (data.dispatchEntries.some(e => e.orderId === order.id)) setInsurance(0);
      const cust = customerOfDoc(order, data.customers);
      if (!order.fulfillmentType) {
        if (cust?.fulfilmentType === 'Delivery') setType('delivery');
        else if (cust?.fulfilmentType === 'Self Pickup') setType('self_pickup');
      }
      if (!order.transporter) {
        const site = mainOffice(cust);
        if (site?.transporter) setTransporter(site.transporter);
      }
      if (!order.promisedDeliveryDate) {
        const fallbackDate = order.dlvDate || order.scheduleDate;
        if (fallbackDate) setPromisedDeliveryDate(fallbackDate.slice(0, 10));
      }
    }
  }, [loading, orderRef, entryIdParam, dispatchOrders, data.dispatchEntries]);

  // This page only supports the ?orderRef= / ?entryId= entry points (the
  // standalone "search any order" mode has been removed) — once the store
  // has finished loading, with neither param present, bounce back to the
  // Dispatch list. Guarded on `loading` so this doesn't fire prematurely on
  // a fresh page load. (A stale/invalid orderRef or entryId shows the
  // "not found" card below instead of bouncing.)
  useEffect(() => {
    if (loading) return;
    if (hydratedRef.current) return;
    if (orderRef || entryIdParam) return;
    navigate('/dispatch', { replace: true });
  }, [loading, orderRef, entryIdParam, dispatchOrders]);

  const selectedOrder = selectedOrderId ? dispatchOrders.find(o => o.id === selectedOrderId) : null;
  const isEditMode = !!existingEntryId;
  const selectedCustomer = selectedOrder ? customerOfDoc(selectedOrder, data.customers) : undefined;

  // "Email to Client" attachments — every document already saved on this
  // entry (the 4 Documents Attachment fields + COA), whichever of those are
  // actually present. Built from existingDocUrls/Names + multiDocSlots'
  // 'existing' rows + coaFiles (what's persisted), not docFiles / freshly-
  // picked multiDocSlots rows — a file has to actually be uploaded before it
  // can be emailed. Invoice/Eway Bill, LR, and now COA can each contribute
  // more than one attachment under the same label since they're multi-file
  // (coaFiles entries are always already-resolved, so every one of them
  // counts as "saved" here — see the coaFiles comment above).
  const dispatchEmailAttachments: DispatchEmailAttachment[] = useMemo(() => {
    const list: DispatchEmailAttachment[] = [];
    for (const field of SINGLE_DOC_FIELDS) {
      const url = existingDocUrls[field.key];
      if (url) list.push({ label: field.label, url, fileName: existingDocNames[field.key] || field.label });
    }
    for (const field of MULTI_DOC_FIELDS) {
      for (const slot of multiDocSlots[field.key]) {
        if (slot.kind === 'existing') list.push({ label: field.label, url: slot.url, fileName: slot.name || field.label });
      }
    }
    for (const f of coaFiles) list.push({ label: 'COA', url: f.url, fileName: f.name || 'COA' });
    return list;
  }, [existingDocUrls, existingDocNames, multiDocSlots, coaFiles]);

  // Order totals — mirrors the exact Subtotal/Insurance/Taxable Value/GST
  // Total/Order Value math used on the Order form itself, now recomputed
  // live off the editable `items` state above (not the frozen order.items)
  // so corrections here are reflected immediately, before Save.
  const orderTotals = useMemo(() => {
    if (!selectedOrder) return null;
    const isINR = (curr || 'INR') === 'INR';
    const subTotal = items.reduce((s, i) => s + i.total, 0);
    const ins = isINR ? insurance : 0;
    const itemGst = items.reduce((s, i) => s + (i.total * i.gst / 100), 0);
    const scaledItemGst = isINR && subTotal > 0 ? itemGst * (subTotal + ins) / subTotal : 0;
    const maxGstRate = isINR ? maxItemGstRate(items) : 0;
    const adj = resolveAdjustments(selectedOrder.adjustments, subTotal, scaledItemGst, maxGstRate);
    const gstTotal = isINR ? adj.gstTotal : 0;
    const grandTotal = Math.round(subTotal + ins + adj.preNet + gstTotal + adj.postNet);
    return { isINR, subTotal, ins, adj, gstTotal, grandTotal };
  }, [selectedOrder, items, curr, insurance]);

  // Direct-link guard (new entries only — editing an existing entry skips
  // it). Waits for the store to load so the card never flashes while
  // loading; the form's own "Loading…" shows until then.
  // Skipped while saving so the card never flashes in the moment between a
  // new entry landing in the store (which can bring remaining to 0) and the
  // navigate away.
  const fulfillmentOf = (order: Order) => orderFulfillmentFor(order, customerOfDoc(order, data.customers)?.fulfilmentType);
  // Fails closed: no answer from the database = no new entry.
  const newEntryStepBlock = () => {
    if (existingEntryId) return null;
    if (orderStepsError) return `Could not check the Dispatch steps: ${orderStepsError}. Nothing was saved.`;
    const order = dispatchOrders.find(o => o.id === orderRef);
    if (!order || orderSteps === null) return null;
    return readyForNewEntry(order, data.dispatchEntries.filter(e => e.orderId === order.id), orderSteps, fulfillmentOf(order)) ? null : FINISH_STEPS_FIRST;
  };
  const entryParamOrder = entryIdParam
    ? dispatchOrders.find(o => o.id === data.dispatchEntries.find(e => e.id === entryIdParam)?.orderId)
    : undefined;
  const blockReason = loading || saving ? null
    : entryIdParam
      ? (!data.dispatchEntries.some(e => e.id === entryIdParam) ? 'Dispatch entry not found.' : !entryParamOrder ? 'Order not found.' : null)
      : orderRef
        ? newDispatchBlockReason(dispatchOrders.find(o => o.id === orderRef), orderRef, data.dispatchEntries) || newEntryStepBlock()
        : null;
  // True while a new entry's Step 7 check hasn't answered yet: no form until it has.
  const checkingSteps = !entryIdParam && !!orderRef && !existingEntryId && !saving && orderSteps === null && !orderStepsError;

  // The Step 8 / 10 rules apply to real entries only — not old imported ones —
  // and only to a login that can fill that field in: Step 8 not for the
  // Bhiwandi login (isReadOnlyUser, can't type an invoice no. but must still
  // save its LR upload); Step 10 (LR) only for logins that can edit LR (canEditLr).
  const invoiceRuleApplies = (e: DispatchEntry) => !isImportedEntry(e) && !isReadOnlyUser;
  const lrRuleApplies = (e: DispatchEntry) => !isImportedEntry(e) && canEditLr;
  const currentEntry = existingEntryId ? data.dispatchEntries.find(e => e.id === existingEntryId) : undefined;
  // Position as the form stands (Delivery / Self Pickup decides Step 10).
  const currentStep = currentEntry && entrySteps !== null
    ? entryPosition({ ...currentEntry, fulfillmentType: type || currentEntry.fulfillmentType }, entrySteps, { skipStep9: entryWada }).column
    : undefined;
  const invoiceRequired = !!currentEntry && invoiceRuleApplies(currentEntry) && currentStep === 8;
  // 2026-11-13: Direct Delivery entry (its round's Step 6 was issued as Direct
  // Delivery) — the LR is optional at Step 10. null = not known yet.
  const [entryDirectDelivery, setEntryDirectDelivery] = useState<boolean | null>(null);
  // True while that check runs — Save waits for it (shows "Loading…"), so it
  // never asks for an LR a Direct Delivery entry doesn't need. A failed check
  // ends the wait and the LR rules apply as for a normal entry.
  const [ddChecking, setDdChecking] = useState(false);
  useEffect(() => {
    if (!currentEntry || isImportedEntry(currentEntry)) { setEntryDirectDelivery(null); setDdChecking(false); return; }
    let live = true;
    setDdChecking(true);
    loadOrderStepRecords(currentEntry.orderId).then(
      recs => { if (live) { setEntryDirectDelivery(entryIsDirectDelivery(currentEntry, data.dispatchEntries, recs)); setDdChecking(false); } },
      () => { if (live) { setEntryDirectDelivery(null); setDdChecking(false); } },
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentEntry?.id, currentEntry?.orderId]);
  // 2026-11-17: Wada DO round? (Step 9 skipped). A failed check keeps Step 9.
  useEffect(() => {
    if (!currentEntry || isImportedEntry(currentEntry)) { setEntryWada(false); return; }
    let live = true;
    const round = entryRoundOf(currentEntry, data.dispatchEntries.filter(x => x.orderId === currentEntry.orderId)) || 1;
    roundIsWadaInDb(currentEntry.orderId, round).then(
      wada => { if (live) { setEntryWada(wada); setEntryWadaFor(currentEntry.id); } },
      () => { if (live) setEntryWada(false); },
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentEntry?.id, currentEntry?.orderId]);
  const lrRequired = !!currentEntry && lrRuleApplies(currentEntry) && currentStep === 10 && !entryDirectDelivery;

  // 2026-10-31: Bhiwandi mode of Email to Client attached only the Invoice /
  // Eway Bill. 2026-12-17 (user): it now attaches EVERY uploaded document,
  // same as the client email (Invoice / Eway Bill, LR, Supplier Portal, Term
  // Card, COA).
  const bhiwandiAttachments = dispatchEmailAttachments;

  // 2026-10-26: documents this customer needs with every dispatch. Each one
  // blocks Save only from its own step on (REQUIRED_DOC_STEP) until it has
  // at least one file (saved or freshly picked) — so creating a new entry
  // never blocks. Only for fields this login can edit (LR → canEditLr, the
  // rest → not isReadOnlyUser), not for old imported entries (same as
  // Step 8 / 10), and never LR for Self Pickup (it skips Step 10).
  // Customer not found / no flags → nothing required, same as before.
  const canEditDoc = (key: RequiredDocKey) => key === 'lr' ? canEditLr : !isReadOnlyUser;
  const requiredDocs: RequiredDocKey[] = [];
  if (selectedCustomer && !(currentEntry && isImportedEntry(currentEntry))) {
    const c = selectedCustomer;
    if (c.reqDocInvoice || c.reqDocEwayBill) requiredDocs.push('invoiceEwayBill');
    // 2026-11-13: not for a Direct Delivery entry (entryDirectDelivery).
    if (c.reqDocLr && type !== 'self_pickup' && !entryDirectDelivery) requiredDocs.push('lr');
    // 2026-11-13: Tops / Residue products need no COA — skipped when every
    // product line on this entry is one (coaNotRequiredForItems).
    if (c.reqDocCoa && !coaNotRequiredForItems(items)) requiredDocs.push('coa');
    if (c.reqDocSupplierPortal) requiredDocs.push('supplierPortal');
    if (c.reqDocTermCard) requiredDocs.push('termCardAttachment');
  }
  const enforcedDocs = requiredDocs.filter(canEditDoc);
  const isDocRequired = (key: RequiredDocKey) => enforcedDocs.includes(key);
  const hasDoc = (key: RequiredDocKey) =>
    key === 'coa' ? coaFiles.length > 0
    : key === 'supplierPortal' || key === 'termCardAttachment' ? !!docFiles[key] || !!existingDocUrls[key]
    : multiDocSlots[key].length > 0;
  // Red border only on fields a Save was blocked on, until a file is attached.
  const isDocMissing = (key: RequiredDocKey) => blockedDocs.has(key) && isDocRequired(key) && !hasDoc(key);

  // After a save (or an email): completes Steps 8 → 9 → 10 → 11 whose
  // proof now exists, with the same row the board buttons write. Returns a
  // warning if a step couldn't be saved ('' = fine); the save itself stands.
  // 2026-11-18: then the auto-Delivered check runs after EVERY save / email
  // here, not only when Step 11 was just written — an entry whose qty is
  // changed after all its steps are done can finish the order too (the
  // check itself decides; it only reads unless the order is finished).
  // 2026-11-23: and first the opposite check — an auto-Delivered order whose
  // barrels are pending again (this entry's qty lowered) goes back to Order
  // Confirmed. It runs even when a step write failed: the qty change stands.
  const completeEntrySteps = async (saved: DispatchEntry, what = 'Saved', step10WithoutLr = false): Promise<string> => {
    // Its failure is only a warning: the steps below still run as before.
    const pendingWarning = await revertIfPendingAgain(saved.orderId, what);
    try {
      await autoCompleteEntrySteps({
        entry: saved, entries: data.dispatchEntries,
        doneBy: user?.email ?? null,
        orderLabel: selectedOrder?.soNumber || saved.orderId,
        // The Bhiwandi login never completes Step 8 (see invoiceRuleApplies).
        skipSteps: isReadOnlyUser ? [8] : [],
        // 2026-11-13: Direct Delivery entry saved AT Step 10 without an LR.
        step10WithoutLr,
      });
    } catch (err: any) {
      return [pendingWarning, `${what} — but ${err?.message || 'a Dispatch step was not marked done'}.`].filter(Boolean).join(' ');
    }
    return pendingWarning || autoDeliverOrder(saved.orderId, what);
  };

  // 2026-11-18: after this entry's Step 11 is done — if that finished the
  // whole order (every round sent + Step 11 done, nothing left), the order is
  // marked Delivered in Orders (markOrderDelivered). Returns a warning if that
  // write failed ('' = fine or not finished yet); Step 11 stands either way.
  const autoDeliverOrder = async (orderId: string, what: string): Promise<string> => {
    // Not from the read-only login (same as the Dispatch safety check).
    if (isReadOnlyUser) return '';
    try {
      await autoMarkOrderDeliveredFromDispatch(orderId);
      return '';
    } catch (err: any) {
      return `${what} — but the order could not be marked Delivered in Orders (${err?.message || 'check your connection'}). It will be retried when Dispatch is opened again.`;
    }
  };

  // 2026-11-23: Delivered → Order Confirmed when barrels are pending again
  // (store's revertOrderDeliveredIfPendingAgain re-checks everything in the
  // database). Returns a warning if that failed ('' = fine / nothing to do);
  // the save stands either way and the Dispatch safety check retries.
  const revertIfPendingAgain = async (orderId: string, what: string): Promise<string> => {
    if (isReadOnlyUser) return '';
    try {
      await revertOrderDeliveredIfPendingAgain(orderId);
      return '';
    } catch (err: any) {
      return `${what} — but the order could not be moved back to Order Confirmed in Orders (${err?.message || 'check your connection'}). It will be retried when Dispatch is opened again.`;
    }
  };

  // 2026-11-04 (user decision): Step 11 "Send through WhatsApp" lives HERE,
  // first button of the bottom bar (moved from the Dispatch drawer). Same
  // rules as before: a saved, non-imported entry AT Step 11 (8–10 done /
  // skipped), not sent yet, the customer's required documents saved, board
  // logins only — otherwise greyed with the reason as its tooltip. Hidden once
  // the entry is sent (either way). Unsaved form changes → "Save the entry
  // first" and nothing else. The writes are markEntryDocsSentWhatsApp's
  // (dispatchEntrySteps.ts — the code the drawer used).
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = (type: 'ok' | 'err', msg: string) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ type, msg });
    toastTimer.current = setTimeout(() => setToast(null), 5000);
  };
  // Unsaved changes: everything Save writes, compared with how it was when
  // the saved entry was loaded (or switched to after a Save).
  const formSig = JSON.stringify([
    type, contact, phone, email, customerTier, inco, curr, pay, shipAddr, custEnquiryDocNo, items, insurance,
    transporter, remark, promisedDeliveryDate, estimatedDeliveryDate, invoiceNumber,
    [...touchedDocs], [...multiDocTouched], coaTouched,
  ]);
  const savedSigRef = useRef<{ id: string; sig: string } | null>(null);
  useEffect(() => {
    if (existingEntryId && savedSigRef.current?.id !== existingEntryId) savedSigRef.current = { id: existingEntryId, sig: formSig };
  });
  const [whatsAppConfirm, setWhatsAppConfirm] = useState(false);
  const [whatsAppBusy, setWhatsAppBusy] = useState(false);
  // After it succeeds, Back / Cancel go to the List's Delivered pill.
  const [sentOnWhatsApp, setSentOnWhatsApp] = useState(false);
  const backHome = sentOnWhatsApp ? '/dispatch?pill=delivered' : dispatchHome;
  const showWhatsApp = !currentEntry?.emailSentAt;
  const whatsAppReason = ((): string | undefined => {
    if (!currentEntry) return 'Save the dispatch entry first';
    if (!canActOnDispatchBoard(user?.email) || isReadOnlyUser) return STEP_BUTTONS_LOCKED_TIP;
    if (isImportedEntry(currentEntry)) return 'Imported entries are not tracked through the Dispatch steps';
    if (entrySteps === null) return 'Checking the Dispatch steps…';
    const col = entryPosition(currentEntry, entrySteps, { skipStep9: entryWada }).column;
    if (!showStep11WhatsApp(currentEntry, col)) return `Finish Step ${col} first — Steps 8–10 must be done (Step 9 Bhiwandi, LR or Self Pickup) before Step 11`;
    return step11WhatsAppBlock(currentEntry, selectedCustomer, { directDelivery: !!entryDirectDelivery });
  })();
  const requestWhatsApp = () => {
    if (whatsAppReason || whatsAppBusy) return;
    if (savedSigRef.current && savedSigRef.current.sig !== formSig) { showToast('err', 'Save the entry first'); return; }
    setWhatsAppConfirm(true);
  };
  const confirmWhatsApp = async () => {
    if (!currentEntry || whatsAppReason || whatsAppBusy) return;
    setWhatsAppBusy(true);
    try {
      await markEntryDocsSentWhatsApp({
        entry: currentEntry, entries: data.dispatchEntries, customer: selectedCustomer,
        doneBy: user?.email ?? null, orderLabel: selectedOrder?.soNumber || currentEntry.orderId,
        markSent: markDispatchDocsSentWhatsApp, clearMark: clearDispatchDocsSentWhatsApp,
      });
      setSentOnWhatsApp(true);
      const deliverWarning = await autoDeliverOrder(currentEntry.orderId, 'Documents marked as sent on WhatsApp');
      if (deliverWarning) showToast('err', deliverWarning);
      else showToast('ok', 'Documents marked as sent on WhatsApp');
    } catch (err: any) {
      showToast('err', err?.message || `Could not save: ${JSON.stringify(err)}`);
    } finally {
      setWhatsAppBusy(false);
      setWhatsAppConfirm(false);
      loadEntryStepRecords(currentEntry.id).then(setEntrySteps, () => {});
    }
  };

  const scrollToField = (el: HTMLElement | null, focus?: HTMLElement | null) => requestAnimationFrame(() => {
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    focus?.focus({ preventScroll: true });
  });

  const handleSubmit = async () => {
    // 2026-11-13: not while the Direct Delivery check is still running.
    if (!selectedOrderId || !selectedOrder || saving || ddChecking) return;
    setStepWarning('');
    // Re-check at Save time, in case the order's status / sent-to-Dispatch
    // flag / remaining qty changed while this page was open.
    if (!existingEntryId) {
      const reason = newDispatchBlockReason(dispatchOrders.find(o => o.id === selectedOrderId), selectedOrderId, data.dispatchEntries);
      if (reason) { setError(reason); return; }
    }
    if (!type) { setError('Please select a Fulfillment Type'); return; }
    // 2026-11-14: every row being dispatched (No of Barrels > 0 — rows with 0
    // aren't saved) needs a master-list product. Quantity per row isn't
    // required here: 0 = that line isn't in this dispatch.
    const itemProblem = lineItemProblem(items, productNames, { include: r => (Number(r.qty) || 0) > 0 });
    if (itemProblem) { setError(itemProblem.message); setProductErrorRow(itemProblem.row); return; }
    setProductErrorRow(null);
    const existingEntry = existingEntryId ? data.dispatchEntries.find(e => e.id === existingEntryId) : null;
    // Each line's No of Barrels can't exceed what's still left to dispatch
    // for that order line across ALL of the order's entries — plus, when
    // editing, this entry's own saved qty (already counted in that total).
    const remaining = remainingByLine(selectedOrder, data.dispatchEntries);
    const ownSaved = new Map<number, number>();
    if (existingEntry) {
      // An entry with no line items counts as 0 (same rule as remainingByLine).
      for (const l of existingEntry.items || []) ownSaved.set(l.seq, (ownSaved.get(l.seq) || 0) + (Number(l.qty) || 0));
    }
    for (const i of items) {
      const qty = Number(i.qty) || 0;
      const allowed = (remaining.get(i.seq) || 0) + (ownSaved.get(i.seq) || 0);
      if (qty < 0) { setError(`${i.desc || 'Item'}: No of Barrels can't be negative.`); return; }
      if (qty > allowed) { setError(`${i.desc || 'Item'}: only ${allowed} left to dispatch.`); return; }
    }
    if (!items.some(i => (Number(i.qty) || 0) > 0)) { setError('Enter No of Barrels for at least one line.'); return; }
    // 2026-12-21: balance closed / Short Closed → no lowering this entry's qty.
    const itemQty = items.map(i => ({ seq: i.seq, qty: Number(i.qty) || 0 }));
    if (existingEntry && orderBalanceClosed(selectedOrder) && lowersEntryQty(existingEntry.items, itemQty)) {
      setError(BALANCE_CLOSED_QTY_MSG);
      return;
    }
    setSaving(true);
    setError('');
    setBlockedDocs(new Set());
    // 2026-10-23: an entry still at Step 8 can't be saved without its
    // invoice no., one at Step 10 without an LR file — checked against its
    // step rows in the database right now. 2026-10-26: same for the
    // customer's required documents (REQUIRED_DOC_STEP).
    const noInvoice = !invoiceNumber.trim();
    const noLr = multiDocSlots.lr.length === 0;
    const docsWithoutFile = existingEntry ? enforcedDocs.filter(k => !hasDoc(k)) : [];
    // 2026-11-13: a Direct Delivery entry saved at Step 10 with no LR —
    // not blocked, and Step 10 completes without the LR.
    let step10WithoutLr = false;
    if (existingEntry && (docsWithoutFile.length || (noInvoice && invoiceRuleApplies(existingEntry)) || (noLr && lrRuleApplies(existingEntry)))) {
      let records: DispatchStepRecord[];
      try {
        records = await loadEntryStepRecords(existingEntry.id);
      } catch (err: any) {
        setError(`Could not check the Dispatch step: ${err?.message || 'check your connection'}. Nothing was saved.`);
        setSaving(false);
        return;
      }
      setEntrySteps(records);
      const step = entryPosition({ ...existingEntry, fulfillmentType: type as DispatchFulfillmentType }, records, { skipStep9: entryWada }).column;
      if (step === 8 && noInvoice && invoiceRuleApplies(existingEntry)) {
        setInvoiceError('Enter invoice no. to complete Step 8');
        setSaving(false);
        scrollToField(invoiceInputRef.current, invoiceInputRef.current);
        return;
      }
      if (step === 10 && noLr && lrRuleApplies(existingEntry)) {
        // Direct Delivery? Checked in the database now; if the check fails, the LR is required as usual.
        const round = entryRoundOf(existingEntry, data.dispatchEntries.filter(x => x.orderId === existingEntry.orderId));
        step10WithoutLr = await roundIsDirectDeliveryInDb(existingEntry.orderId, round).catch(() => false);
        if (!step10WithoutLr) {
          setLrError('Attach LR to complete Step 10');
          setSaving(false);
          scrollToField(lrFieldRef.current);
          return;
        }
      }
      const missingDocs = docsWithoutFile.filter(k => step >= REQUIRED_DOC_STEP[k]);
      if (missingDocs.length) {
        setBlockedDocs(new Set(missingDocs));
        setError(`Please attach: ${missingDocs.map(k => REQUIRED_DOC_LABELS[k]).join(', ')} (required for this customer)`);
        setSaving(false);
        scrollToField(docsCardRef.current);
        return;
      }
    }
    // 2026-10-15: save-time re-check against the DATABASE, not this page's
    // copy — another dispatch for the same order may have been saved since
    // the page loaded. Blocks if any line no longer has enough barrels left.
    try {
      const { data: freshRows, error: freshErr } = await supabase
        .from('dispatch_entries').select('id, order_id, items, created_at, created_by').eq('order_id', selectedOrderId);
      if (freshErr) throw freshErr;
      // 2026-12-21: the balance may have been closed on another screen.
      if (existingEntry) {
        const { data: od, error: odErr } = await supabase.from('orders').select('status, closed_qty').eq('id', selectedOrderId).maybeSingle();
        if (odErr) throw odErr;
        const savedRow = (freshRows || []).find(r => r.id === existingEntry.id);
        if (orderBalanceClosed({ status: od?.status, closedQty: od?.closed_qty })
            && lowersEntryQty((savedRow?.items as { seq: number; qty: number }[] | undefined) ?? existingEntry.items, itemQty)) {
          setError(BALANCE_CLOSED_QTY_MSG);
          setSaving(false);
          return;
        }
      }
      // A new entry: Step 7 may have been undone while this page was open.
      if (!existingEntryId) {
        const rows = await loadOrderStepRecords(selectedOrderId);
        setOrderSteps(rows);
        const saved = (freshRows || []).map(r => ({ id: r.id, orderId: r.order_id, created_at: r.created_at, createdBy: r.created_by })) as DispatchEntry[];
        if (!readyForNewEntry(selectedOrder, saved, rows, fulfillmentOf(selectedOrder))) {
          setError(FINISH_STEPS_FIRST);
          setSaving(false);
          return;
        }
      }
      const fresh = (freshRows || [])
        .filter(r => r.id !== existingEntryId)   // this entry's own saved qty is being replaced
        .map(r => ({ id: r.id as string, orderId: r.order_id as string, items: (r.items || []) as { seq: number; qty: number }[] }));
      const freshRemaining = remainingByLine(selectedOrder, fresh);
      for (const i of items) {
        const qty = Number(i.qty) || 0;
        const left = freshRemaining.get(i.seq) || 0;
        if (qty > left) {
          setError(`${i.desc || 'Item'}: Only ${left} barrels left now — another dispatch was saved. Please refresh.`);
          setSaving(false);
          return;
        }
      }
    } catch (err: any) {
      setError(`Could not re-check the Dispatch steps and remaining barrels: ${err?.message || 'check your connection'}. Nothing was saved.`);
      setSaving(false);
      return;
    }
    try {
      // A dispatch never creates an order or changes an order's items or
      // status — a partial dispatch keeps the same order (Order No. + SO No.)
      // and whatever's left stays in Dispatch → Order Pending for Dispatch
      // (see totalRemaining). What's actually being dispatched now lives on
      // the dispatch entry itself (below).
      // 2026-10-31: Dispatch never writes order details to the live order.
      // Corrections to the trading/contact details made on this form go into
      // the Dispatch snapshot, only the fields actually changed.
      const formDetails: DispatchFormDetails = {
        contact: contact || undefined,
        phone: phone || undefined,
        email: email || undefined,
        customerTier: customerTier || undefined,
        inco: inco || undefined,
        curr: curr || undefined,
        pay: pay || undefined,
        shipToAddress: shipAddr || undefined,
        custEnquiryDocNo: custEnquiryDocNo || undefined,
      };
      const changedDetails: DispatchFormDetails = Object.fromEntries(
        Object.entries(formDetails).filter(([k, v]) => v !== (selectedOrder[k as keyof Order] || undefined)),
      );
      if (Object.keys(changedDetails).length) await saveDispatchFormDetails(selectedOrderId, changedDetails);

      // Every save is a "Dispatch → Sent" save: keep the original sentAt
      // if this entry already has one, else stamp it now.
      const sentAt = existingEntry?.sentAt || new Date().toISOString();

      // Documents Attachment — upload only the fields the user actually
      // touched this session, only now on Save, exactly like the Order
      // form's PO Document field.
      // A new entry has no id yet, and an order can now have several entries —
      // give each new entry its own folder so a same-named file never
      // overwrites another entry's upload (uploadPublicFile upserts).
      const uploadPrefix = existingEntryId || `${selectedOrderId}/${Date.now()}`;
      const docUpdates: Partial<DispatchEntry> = {};
      // Single-file fields (Supplier Portal, Term Card Attachment) —
      // unchanged: a freshly-picked file uploads and records its public URL
      // + original name; cleared via "×" with nothing re-picked writes
      // undefined so mapDispatchEntryToDB nulls out both columns.
      for (const field of SINGLE_DOC_FIELDS) {
        if (!touchedDocs.has(field.key)) continue;
        const file = docFiles[field.key];
        if (file) {
          const safeName = file.name.replace(/[^a-zA-Z0-9.-]/g, '_');
          const pathPrefix = uploadPrefix;
          const { data: publicUrl, error: uploadError } = await uploadPublicFile('dispatch-documents', `${pathPrefix}/${field.slug}/${safeName}`, file);
          if (uploadError || !publicUrl) throw uploadError || new Error(`Could not upload ${field.label}`);
          (docUpdates as any)[field.urlKey] = publicUrl;
          (docUpdates as any)[field.nameKey] = file.name;
        } else {
          (docUpdates as any)[field.urlKey] = undefined;
          (docUpdates as any)[field.nameKey] = undefined;
        }
      }
      // Multi-file fields (Invoice/Eway Bill, LR) — upload every freshly-
      // picked ('new') slot, keep every already-saved ('existing') slot,
      // and drop removed slots (they're just not in the array anymore),
      // then save the resulting list as this field's files array. Each new
      // file's storage path includes its slot id so multiple files picked
      // for the same field in the same session never collide with each
      // other.
      for (const field of MULTI_DOC_FIELDS) {
        if (!multiDocTouched.has(field.key)) continue;
        const files: DispatchLrFile[] = [];
        for (const slot of multiDocSlots[field.key]) {
          if (slot.kind === 'existing') {
            files.push({ url: slot.url, name: slot.name, ...slot.meta });
          } else {
            const safeName = slot.file.name.replace(/[^a-zA-Z0-9.-]/g, '_');
            const pathPrefix = uploadPrefix;
            const { data: publicUrl, error: uploadError } = await uploadPublicFile('dispatch-documents', `${pathPrefix}/${field.slug}/${slot.id}-${safeName}`, slot.file);
            if (uploadError || !publicUrl) throw uploadError || new Error(`Could not upload ${field.label}`);
            files.push({ url: publicUrl, name: slot.file.name });
          }
        }
        // 2026-12-19 / 2026-12-21: Bhiwandi LRs come from the DATABASE, not from
        // this page's list — Bhiwandi may have replaced or taken one off (Undo)
        // while the page was open, and Save must not bring the old one back. An
        // LR Bhiwandi added meanwhile is kept. Only the ones removed here on
        // purpose (mis@ / shishir@) are left out. Hand-uploaded LRs: this page's list.
        let lrFiles = files;
        if (field.key === 'lr' && existingEntryId) {
          const { data: cur, error: curErr } = await supabase.from('dispatch_entries').select('lr_files').eq('id', existingEntryId).single();
          if (curErr) throw curErr;
          const removed = new Set(removedBhiwandiLrs.current.map(f => f.url));
          const dbBhiwandi = ((Array.isArray(cur?.lr_files) ? cur.lr_files : []) as DispatchLrFile[])
            .filter(f => isBhiwandiLr(f) && f.url && !removed.has(f.url));
          const dbUrls = new Set(dbBhiwandi.map(f => f.url));
          // Page order kept for what is still there; anything new from Bhiwandi goes after.
          lrFiles = files.filter(f => !isBhiwandiLr(f) || dbUrls.has(f.url));
          const have = new Set(lrFiles.map(f => f.url));
          for (const f of dbBhiwandi) if (!have.has(f.url)) lrFiles.push(f);
          // The database copy carries the latest LR No.
          const byUrl = new Map(dbBhiwandi.map(f => [f.url, f]));
          lrFiles = lrFiles.map(f => (isBhiwandiLr(f) && byUrl.has(f.url) ? byUrl.get(f.url)! : f));
        }
        (docUpdates as any)[field.filesKey] = field.key === 'lr' ? lrFiles : files;
      }
      // COA is attached via the search/upload picker above, not a raw file
      // input, so every entry in coaFiles is already fully resolved by the
      // time we get here — just persist the current list if touched, same
      // as the multi-file fields above.
      if (coaTouched) {
        (docUpdates as any).coaFiles = coaFiles;
      }

      const extra = {
        transporter: transporter || undefined,
        remark: remark || undefined,
        invoiceNumber: invoiceNumber || undefined,
        promisedDeliveryDate: promisedDeliveryDate || undefined,
        estimatedDeliveryDate: estimatedDeliveryDate || undefined,
        sentAt,
        // This dispatch's own line items/insurance/value — what's actually
        // being dispatched right now, independent of the order's own totals.
        items: items.filter(i => (Number(i.qty) || 0) > 0),
        insurance: curr === 'INR' ? insurance : 0,
        value: orderTotals ? orderTotals.grandTotal : selectedOrder.value,
        ...docUpdates,
      };

      let saved: DispatchEntry;
      if (existingEntryId) {
        await updateDispatchEntry(existingEntryId, { fulfillmentType: type as DispatchFulfillmentType, ...extra });
        saved = { ...(existingEntry ?? { id: existingEntryId, orderId: selectedOrderId } as DispatchEntry), fulfillmentType: type as DispatchFulfillmentType, ...extra };
      } else {
        saved = await addDispatchEntry(selectedOrderId, type as DispatchFulfillmentType, extra);
      }
      // 2026-12-19: Bhiwandi LRs removed by mis@ / shishir@ — logged, so they're never re-added.
      if (multiDocTouched.has('lr')) {
        const orderLabel = selectedOrder?.soNumber || saved.orderId;
        for (const f of removedBhiwandiLrs.current) {
          await logActivity({
            module: 'dispatch_entries', recordId: saved.id,
            recordLabel: `${orderLabel} · ${BHIWANDI_LR_REMOVED_LABEL} DO ${f.do_number || '—'}`,
            action: 'update', before: { bhiwandi_lr_url: f.url }, after: { bhiwandi_lr_url: null },
          });
        }
      }
      removedBhiwandiLrs.current = [];
      // 2026-12-19: any Bhiwandi Step 12 LR of this order + round not on the entry yet
      // (e.g. uploaded before the entry existed). Runs Step 10 itself when it adds one.
      let syncWarning = '';
      try {
        const { added, dropped } = await syncBhiwandiLrsForEntry(saved.id, user?.email ?? null);
        if (added.length || dropped.length) { addSyncedLrSlots(added, dropped); await refreshData(); }
      } catch (err: any) {
        syncWarning = `Saved — but the LR from Bhiwandi could not be added (${err?.message || 'check your connection'}).`;
      }
      // 2026-10-23: saved with an invoice no. + file / LR → complete Step 8 / 10 (edit
      // or new entry).
      const warning = [syncWarning, await completeEntrySteps(saved, 'Saved', step10WithoutLr)].filter(Boolean).join(' ');
      if (warning) {
        // Stay on the saved entry so the warning can be read; a new entry
        // switches to edit mode so a second Save never creates another one.
        setStepWarning(warning);
        // The form is saved now — "unsaved changes" start again from here.
        savedSigRef.current = null;
        if (!existingEntryId) {
          setExistingEntryId(saved.id);
          navigate(`/dispatch/new?${new URLSearchParams({ entryId: saved.id, ...(boardPill ? { pill: boardPill } : {}) })}`, { replace: true });
        }
        return;
      }
      navigate(dispatchHome);
    } catch (err: any) {
      setError(err?.message || 'Could not save — check your connection.');
    } finally {
      setSaving(false);
    }
  };

  if (blockReason) {
    return (
      <div className="flex flex-col h-full animate-in fade-in duration-300">
        <div className="pt-4 px-5 pb-3 border-b border-g200">
          <div className="font-mono text-[9px] font-bold tracking-[3px] uppercase text-red-mrt mb-0.5">Module 04</div>
          <h1 className="font-serif text-[22px] text-blk tracking-tight leading-tight">
            New <em className="italic text-red-mrt">Dispatch Entry</em>
          </h1>
        </div>
        <div className="p-5">
          <div className="max-w-[560px] bg-white border border-g200">
            <div className={sectionHeaderCls}>Not available</div>
            <div className="p-[16px]">
              <div className="text-[14px] font-semibold text-blk mb-1.5">This order can't be dispatched yet</div>
              <p className="text-[12.5px] text-g600 leading-relaxed">{blockReason}</p>
              <div className="flex items-center gap-2 mt-4">
                <Button variant="dark" onClick={() => navigate('/orders')}>Go to Orders</Button>
                <Button variant="secondary" onClick={() => navigate(dispatchHome)}>Back to Dispatch</Button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (checkingSteps) return <div className="p-5 text-g400 text-[12.5px]">Loading…</div>;

  return (
    <div className="flex flex-col h-full animate-in fade-in duration-300">
      {/* Header */}
      <div className="pt-4 px-5 pb-3 border-b border-g200 max-md:px-4">
        <div className="flex items-center justify-between gap-4 max-md:flex-wrap max-md:gap-2">
          <div>
            <div className="font-mono text-[9px] font-bold tracking-[3px] uppercase text-red-mrt mb-0.5">Module 04</div>
            <h1 className="font-serif text-[22px] text-blk tracking-tight leading-tight">
              New <em className="italic text-red-mrt">Dispatch Entry</em>
            </h1>
            <p className="text-xs text-g500 mt-0.5 font-light">
              {type === 'self_pickup' ? 'Self Pickup Form' : 'HTPL Delivery FMS Form'}
            </p>
          </div>
          <div className="flex items-center gap-3 shrink-0 max-md:w-full max-md:justify-between max-md:[&>button]:h-10">

            {/* Fixed status — the old "Order → Dispatch" stage is retired,
                so every save here is a "Dispatch → Sent" save. */}
            <div className="flex items-center gap-2">
              <label className="text-[10px] font-bold text-g500 uppercase tracking-wide">Status</label>
              <span className="font-mono text-[11px] font-bold border border-g300 rounded-[3px] p-[5px_10px] bg-g50 text-g700">Dispatch → Sent</span>
            </div>
            <Button variant="secondary" onClick={() => navigate(backHome)}>Back</Button>
          </div>
        </div>
      </div>

      {/* Content */}
      {/* Phones (max-md): one column (order-detail boxes stay two-up), readable labels,
          16px / 44px inputs, line items as cards, document areas full width. */}
      <div className="px-5 pb-8 pt-3 flex-1 overflow-y-auto max-md:px-4 phone-readable phone-inputs max-md:[&_.grid:not(.phone-keep-cols)]:grid-cols-1 max-md:[&_[class*=col-span-]]:col-span-full">
        <div className="flex flex-col gap-[12px]">

          {/* Everything down to Documents Attachment is locked for
              isReadOnlyUser (the Bhiwandi login) — LR is their one carved-out
              exception, handled field-by-field inside that section instead
              of being wrapped by this fieldset. */}
          <fieldset disabled={isReadOnlyUser} className="contents">

          {isEditMode && selectedOrder && (
            <div className="bg-sW/5 border border-sW/20 rounded-[3px] p-[9px_14px] flex items-center gap-[10px] text-[12px]">
              <span className="text-sW text-[14px]">✓</span>
              <div><strong className="text-sW">Loaded from {selectedOrder.id} ({selectedOrder.cust})</strong> — customer & trading details auto-filled below. Just confirm Delivery or Self Pickup.</div>
            </div>
          )}

          {/* Order selection — Fulfillment Type now lives in the Customer & Contact card below, alongside the rest of the dispatch-specific fields */}
          <div className="bg-white border border-g200">
            <div className={sectionHeaderCls}>Order Details</div>
            {selectedOrder ? (
              // Read-only, one box per field — mirrors the header row on
              // the Edit Order page. Customer lives in the card below.
              <div className="p-[14px_16px] grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-[12px] phone-keep-cols max-md:grid-cols-2">
                {/* SO No. — assigned automatically on the Dispatch page */}
                <ReadOnlyBox label="SO No." value={selectedOrder.soNumber} className="font-mono text-[12px] font-bold text-sW" />
                <ReadOnlyBox
                  label="Order Ref"
                  value={canSeeEnqQuote && selectedOrder.quoteRef ? `${selectedOrder.id}  ${selectedOrder.quoteRef}` : selectedOrder.id}
                  className="text-[12.5px]"
                >
                  <span className="font-mono font-bold text-sQ">{selectedOrder.id}</span>
                  {canSeeEnqQuote && selectedOrder.quoteRef && <span className="font-mono text-[10px] text-g500 ml-2">{selectedOrder.quoteRef}</span>}
                </ReadOnlyBox>
                {canSeeEnqQuote && (
                <ReadOnlyBox label="Enq Reference" value={selectedOrder.enqRef} className="font-mono text-[12px]" />
                )}
                <ReadOnlyBox label="PO Number" value={selectedOrder.poNo} className="font-mono text-[12px]" />
                <ReadOnlyBox label="PO Date" value={selectedOrder.poDate ? fmtDate(selectedOrder.poDate) : ''} />
                <ReadOnlyBox label="Required Delivery By" value={selectedOrder.dlvDate ? fmtDate(selectedOrder.dlvDate) : ''} />
                <ReadOnlyBox label="Schedule Date" value={selectedOrder.scheduleDate ? fmtDate(selectedOrder.scheduleDate) : ''} />
              </div>
            ) : (
              // Only visible for a single render tick before the
              // redirect effect above sends us back to /dispatch.
              <div className="p-[14px_16px] text-g400 text-[12.5px]">Loading…</div>
            )}
          </div>

          {/* Customer & Contact / Delivery & Trading Terms — auto-fetched, editable */}
          {selectedOrder && (
            <div className="grid grid-cols-12 gap-[12px]">
              <div className="col-span-12 lg:col-span-8 bg-white border border-g200">
                <div className={sectionHeaderCls}>Customer & Contact</div>
                <div className="p-[14px_16px] grid grid-cols-2 gap-[12px]">
                  <div>
                    <label className={labelCls}>Customer</label>
                    <input className={inputCls} value={selectedOrder.cust} disabled />
                  </div>
                  <div>
                    <label className={labelCls}>Unit</label>
                    <input className={inputCls} value={siteLabel(selectedCustomer, selectedOrder.siteId) || '—'} disabled />
                  </div>
                </div>
                <div className="p-[0_16px_14px] grid grid-cols-3 gap-[12px]">
                  <div>
                    <label className={labelCls}>Contact Person</label>
                    <input className={inputCls} value={contact} onChange={e => setContact(e.target.value)} placeholder="Contact name" />
                  </div>
                  <div>
                    <label className={labelCls}>Phone</label>
                    <input className={inputCls} value={phone} onChange={e => setPhone(e.target.value)} placeholder="+91 98XXX XXXXX" />
                  </div>
                  <div>
                    <label className={labelCls}>Email</label>
                    <input type="email" className={inputCls} value={email} onChange={e => setEmail(e.target.value)} placeholder="contact@company.com" />
                  </div>
                </div>
                <div className="p-[0_16px_14px]">
                  <label className={labelCls}>
                    Customer Tier
                    {!canEditTier && <span className="ml-1 text-g400 font-normal normal-case text-[10px]">(view only)</span>}
                  </label>
                  <select value={customerTier} disabled={!canEditTier} onChange={e => setCustomerTier(e.target.value as CustomerTier | '')} className={selectCls + ' w-40 max-md:w-full'}>
                    <option value="">— No tier —</option>
                    <option>New</option>
                    <option>Bronze</option>
                    <option>Silver</option>
                    <option>Gold</option>
                    <option>Platinum</option>
                  </select>
                </div>

                {/* Dispatch Details — fulfillment type + the fields filled in by the customer-facing form, folded into Customer & Contact */}
                <div className="p-[0_16px_14px]">
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-[12px]">
                    <div>
                      <label className={labelCls}>Fulfillment Type</label>
                      <select value={type} onChange={e => setType(e.target.value as '' | DispatchFulfillmentType)} className={selectCls}>
                        <option value="">Select...</option>
                        {DISPATCH_FULFILLMENT_TYPES.map(t => <option key={t} value={t}>{fulfillmentLabel(t)}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className={labelCls}>Loading Charges</label>
                      <input className={`${inputCls} cursor-default`} readOnly value={loadingChargesFor(type)} placeholder="Select Fulfillment Type" title="Set by Fulfillment Type" />
                    </div>
                    <div>
                      <label className={labelCls}>Transporter</label>
                      <input className={inputCls} value={transporter} onChange={e => setTransporter(e.target.value)} placeholder="Transporter name" />
                    </div>
                    <div>
                      <label className={labelCls}>Promised Delivery Date</label>
                      <input type="date" className={inputCls} value={promisedDeliveryDate} onChange={e => setPromisedDeliveryDate(e.target.value)} />
                    </div>
                    <div>
                      <label className={labelCls}>Estimated Delivery Date</label>
                      <input type="date" className={inputCls} value={estimatedDeliveryDate} onChange={e => setEstimatedDeliveryDate(e.target.value)} />
                    </div>
                    <div>
                      <label className={labelCls}>Remark</label>
                      <input className={inputCls} value={remark} onChange={e => setRemark(e.target.value)} placeholder="Optional remark" />
                    </div>
                    <div>
                      <label className={labelCls}>Invoice Number{invoiceRequired && <> <span className="text-red-mrt">*</span></>}</label>
                      <input ref={invoiceInputRef} className={inputCls} value={invoiceNumber} onChange={e => { setInvoiceNumber(e.target.value); if (invoiceError) setInvoiceError(''); }} placeholder="Enter Invoice Number" />
                      {invoiceError && <div className="mt-1 text-[11px] font-semibold text-red-600">{invoiceError}</div>}
                    </div>
                  </div>
                </div>
              </div>

              <div className="col-span-12 lg:col-span-4 bg-white border border-g200 self-start">
                <div className={sectionHeaderCls}>Delivery / Trading Terms</div>
                <div className="p-[14px_16px] flex flex-col gap-[12px]">
                  <div>
                    <label className={labelCls}>Incoterms</label>
                    <select value={inco} onChange={e => setInco(e.target.value)} className={selectCls}>
                      <option value="">— Select —</option>
                      {INCO_OPTIONS.map(opt => <option key={opt} value={opt}>{opt}</option>)}
                      {inco && !INCO_OPTIONS.includes(inco) && <option value={inco}>{inco}</option>}
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>Currency</label>
                    <select value={curr} onChange={e => setCurr(e.target.value)} className={selectCls + ' font-bold'}>
                      <option>INR</option><option>USD</option>
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>Payment Terms</label>
                    <select value={pay} onChange={e => setPay(e.target.value)} className={selectCls}>
                      <option value="">— Select —</option>
                      {(PAY_OPTIONS as readonly string[]).map(opt => <option key={opt} value={opt}>{opt}</option>)}
                      {pay && !(PAY_OPTIONS as readonly string[]).includes(pay) && <option value={pay}>{pay}</option>}
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>Shipping Address</label>
                    <input className={inputCls} value={shipAddr} onChange={e => setShipAddr(e.target.value)} placeholder="Delivery address" />
                  </div>
                  <div>
                    <label className={labelCls}>Cust. Enquiry Doc No.</label>
                    <input className={inputCls} value={custEnquiryDocNo} onChange={e => setCustEnquiryDocNo(e.target.value)} placeholder="Ref/2024/01..." />
                  </div>
                </div>
              </div>
            </div>
          )}

          </fieldset>

          {/* Documents Attachment — always shown now (every save is a "Dispatch →
              Sent" save). Uploads are deferred to Save, same as PO Document. */}
          {selectedOrder && (
            <div ref={docsCardRef} className="bg-white border border-g200 max-md:[&_button]:min-h-11 max-md:[&_label:has(input[type=file])]:min-h-11">

              <div className={sectionHeaderCls}>Documents Attachment</div>
              <div className="p-[14px_16px] grid grid-cols-2 sm:grid-cols-4 gap-[12px]">
                {/* Invoice/Eway Bill and LR — multi-document. With no files
                    yet, this looks and behaves exactly like Supplier Portal/
                    Term Card Attachment's single upload button below — one
                    click opens the file picker and attaches it. Once it has
                    a file, that same picker (now reached via a "+ Add" link
                    under the list) is used to attach more; a picked file is
                    never a separate two-step "empty row" — see the DocSlot
                    comment above. LR is the one field exempt from the
                    page-wide read-only lock for isReadOnlyUser (the Bhiwandi
                    login) — canEditLr also lets mum@, accounts@ and every ADMIN_EMAILS
                    login edit it. Everyone else is locked out of LR.
                    Invoice/Eway Bill locks the normal way, for isReadOnlyUser
                    only. Either way every already-saved file's Open link
                    still works, so viewing is never blocked. */}
                {MULTI_DOC_FIELDS.map(field => {
                  const slots = multiDocSlots[field.key];
                  const isFieldLocked = field.key === 'lr' ? !canEditLr : isReadOnlyUser;
                  const inputId = `dispatch-doc-${field.key}-picker`;
                  return (
                    <div key={field.key} ref={field.key === 'lr' ? lrFieldRef : undefined}>
                      <label className="block text-[10px] font-bold text-g500 uppercase tracking-[0.5px] mb-[3px]">{field.label}{((field.key === 'lr' && lrRequired) || isDocRequired(field.key)) && <> <span className="text-red-mrt">*</span></>}</label>
                      <div className="flex flex-col gap-1.5">
                        <input type="file" id={inputId} className="hidden" disabled={isFieldLocked}
                          onChange={e => { if (e.target.files?.length) { pickAndAddMultiDocFile(field.key, e.target.files[0]); e.target.value = ''; } }}
                          accept=".pdf,.jpeg,.jpg,.png,.webp" />
                        {slots.length === 0 ? (
                          <label htmlFor={inputId}
                            className={`font-sans text-[11px] font-medium rounded-[3px] p-[7px_10px] flex items-center gap-2 h-[36px] flex-1 min-w-0 border ${isFieldLocked ? 'cursor-not-allowed bg-g50 text-g500 border-g200' : `cursor-pointer text-blk bg-white ${isDocMissing(field.key) ? 'border-red-500' : 'border-g300'} hover:bg-g50 transition-colors`}`}>
                            <Upload size={13} className="text-g500 shrink-0" />
                            <span className="truncate">{isFieldLocked ? 'Not uploaded' : `Upload ${field.label}`}</span>
                          </label>
                        ) : (
                          <>
                            {slots.map(slot => (
                              <div key={slot.id}>
                              <div className="flex items-center gap-1.5">
                                <div className="font-sans text-[11px] font-medium rounded-[3px] p-[7px_10px] flex items-center gap-2 h-[36px] flex-1 min-w-0 border text-blk bg-white border-g300">
                                  <Upload size={13} className="text-g500 shrink-0" />
                                  <span className={`truncate ${slot.kind === 'new' ? '' : 'text-emerald-600'}`}>{slot.kind === 'new' ? slot.file.name : slot.name}</span>
                                </div>
                                {/* 2026-10-10: a SAVED file of a Dispatched / Email Sent
                                    entry gets View + Download (in place of the open
                                    icon). Create Dispatch, and a file picked but not
                                    saved yet, keep the open icon exactly as before. */}
                                {showDocActions && slot.kind === 'existing' ? (
                                  <DocFileActions url={slot.url} name={slot.name} />
                                ) : (
                                  <a href={slot.kind === 'new' ? slot.localUrl : slot.url} target="_blank" rel="noopener noreferrer" title={`Open ${field.label}`}
                                    className="p-1.5 text-g400 hover:text-blue-600 transition-colors shrink-0" onClick={e => e.stopPropagation()}>
                                    <ExternalLink size={14} />
                                  </a>
                                )}
                                {/* 2026-12-19: an LR from Bhiwandi can only be removed by mis@ / shishir@. */}
                                {!isFieldLocked && (!slotIsBhiwandi(slot) || canRemoveBhiwandiLr(user?.email)) && (
                                  <button type="button" title="Remove" onClick={() => removeMultiDocSlot(field.key, slot.id)} className="text-g400 hover:text-red-mrt text-[16px] shrink-0">×</button>
                                )}
                              </div>
                              {slot.kind === 'existing' && isBhiwandiLr(slot.meta) && (
                                <div className="text-[10.5px] text-blue-600 mt-0.5 pl-0.5">
                                  {['From Bhiwandi', slot.meta?.do_number, slot.meta?.lr_number ? `LR No ${slot.meta.lr_number}` : '', slot.meta?.by ? doerLabel(slot.meta.by, data.roster) : '', slot.meta?.at ? fmtIST(new Date(slot.meta.at), 'dd MMM yyyy, hh:mm a') : ''].filter(Boolean).join(' · ')}
                                </div>
                              )}
                              </div>
                            ))}
                            {!isFieldLocked && (
                              <label htmlFor={inputId} className="text-[11px] text-blue-600 hover:text-blue-800 font-medium cursor-pointer mt-0.5">
                                + Add {field.label}
                              </label>
                            )}
                          </>
                        )}
                      </div>
                      {field.key === 'lr' && lrError && <div className="mt-1 text-[11px] font-semibold text-red-600">{lrError}</div>}
                    </div>
                  );
                })}
                {/* Supplier Portal / Term Card Attachment — unchanged single-file fields. */}
                {SINGLE_DOC_FIELDS.map(field => {
                  const file = docFiles[field.key];
                  const localUrl = docLocalUrls[field.key];
                  const existingUrl = existingDocUrls[field.key];
                  const existingName = existingDocNames[field.key];
                  const inputId = `dispatch-doc-${field.key}`;
                  const isFieldLocked = isReadOnlyUser;
                  // Both single-file fields (Supplier Portal, Term Card Attachment) can be required per customer.
                  const docMissing = isDocMissing(field.key);
                  return (
                    <div key={field.key}>
                      <label className="block text-[10px] font-bold text-g500 uppercase tracking-[0.5px] mb-[3px]">{field.label}{isDocRequired(field.key) && <> <span className="text-red-mrt">*</span></>}</label>
                      <div className="flex items-center gap-1.5">
                        <input type="file" id={inputId} className="hidden" disabled={isFieldLocked}
                          onChange={e => { if (e.target.files?.length) handleDocFileChange(field.key, e.target.files[0]); }}
                          accept=".pdf,.jpeg,.jpg,.png,.webp" />
                        <label htmlFor={inputId}
                          className={`font-sans text-[11px] font-medium rounded-[3px] p-[7px_10px] flex items-center gap-2 h-[36px] flex-1 min-w-0 border ${isFieldLocked ? 'cursor-not-allowed bg-g50 text-g500 border-g200' : `cursor-pointer text-blk bg-white ${docMissing ? 'border-red-500' : 'border-g300'} hover:bg-g50 transition-colors`}`}>
                          <Upload size={13} className="text-g500 shrink-0" />
                          {file
                            ? <span className="truncate">{file.name}</span>
                            : existingName
                            ? <span className={`truncate ${isFieldLocked ? '' : 'text-emerald-600'}`}>{isFieldLocked ? existingName : 'Existing (click to replace)'}</span>
                            : <span className="truncate">{isFieldLocked ? 'Not uploaded' : `Upload ${field.label}`}</span>}
                        </label>
                        {file && localUrl && (
                          <a href={localUrl} target="_blank" rel="noopener noreferrer" title="Preview selected file"
                            className="p-1.5 text-g400 hover:text-blue-600 transition-colors" onClick={e => e.stopPropagation()}>
                            <ExternalLink size={14} />
                          </a>
                        )}
                        {/* 2026-10-10: saved file of a Dispatched / Email Sent entry →
                            View + Download; otherwise the open icon as before. */}
                        {!file && existingUrl && (showDocActions ? (
                          <DocFileActions url={existingUrl} name={existingName || field.label} />
                        ) : (
                          <a href={existingUrl} target="_blank" rel="noopener noreferrer" title={`Open ${field.label}`}
                            className="p-1.5 text-g400 hover:text-blue-600 transition-colors" onClick={e => e.stopPropagation()}>
                            <ExternalLink size={14} />
                          </a>
                        ))}
                        {(file || existingUrl || existingName) && !isFieldLocked && (
                          <button type="button" title="Remove" onClick={() => handleDocRemove(field.key)} className="text-g400 hover:text-red-mrt text-[16px]">×</button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* COA — search the shared coa_document library (same widget as the
                  Stock Movement "Log New Inward" form's COA section) and attach an
                  existing certificate, or upload a brand-new one to the library.
                  2026-09-19: multi-document, same idea as Invoice/Eway Bill and
                  LR — once at least one COA is attached, the search/upload panel
                  collapses behind a "+ Add COA" link; with none attached, the
                  panel is shown directly, same as before this change. Unlike LR,
                  COA still has no per-user carve-out — every control in this
                  section is locked for isReadOnlyUser same as everything else on
                  the page, via the fieldset wrap below (native <fieldset disabled>
                  auto-disables every button/input inside it, so no per-control
                  lock check is needed here). */}
              <fieldset disabled={isReadOnlyUser} className="contents">
              <div className="px-[16px] pb-[14px] pt-[2px] border-t border-g200 mt-[2px]">
                <label className="block text-[10px] font-bold text-g500 uppercase tracking-[0.5px] mb-[6px]">COA{isDocRequired('coa') && <> <span className="text-red-mrt">*</span></>}</label>
                {coaFiles.length > 0 && (
                  <div className="flex flex-col gap-1.5 mb-2">
                    {coaFiles.map(f => {
                      // 2026-10-10: saved COA of a Dispatched / Email Sent entry →
                      // [name] [View] [Download] [Remove]. The two are links, so
                      // this fieldset's read-only lock doesn't disable them. A COA
                      // attached but not saved yet, and Create Dispatch, keep the
                      // old "View PDF" row.
                      const withActions = showDocActions && savedCoaUrls.has(f.url);
                      return (
                      <div key={f.url} className="flex items-center justify-between gap-2 bg-g100 border border-g200 rounded-[3px] px-2.5 py-2">
                        <div className="min-w-0">
                          <div className="text-[12px] font-semibold text-blk truncate">{f.name}</div>
                          {!withActions && <a href={f.url} target="_blank" rel="noopener noreferrer" className="text-[10.5px] text-red-mrt hover:underline">View PDF</a>}
                        </div>
                        <div className="flex items-center gap-0.5 shrink-0">
                          {withActions && <DocFileActions url={f.url} name={f.name} />}
                          <button type="button" onClick={() => removeCoaFile(f.url)} className="p-1 text-g400 hover:text-red-mrt shrink-0" title="Remove"><X size={14} /></button>
                        </div>
                      </div>
                      );
                    })}
                    {!showCoaPicker && (
                      <button type="button" onClick={() => setShowCoaPicker(true)} className="text-[11px] text-blue-600 hover:text-blue-800 font-medium text-left">
                        + Add COA
                      </button>
                    )}
                  </div>
                )}
                {(coaFiles.length === 0 || showCoaPicker) && (
                  <>
                    <div className={`relative mb-2 ${isDocMissing('coa') ? 'rounded-[3px] ring-1 ring-red-500' : ''}`}>
                      <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-g400 pointer-events-none" />
                      <input
                        type="text" value={coaSearch} onChange={e => setCoaSearch(e.target.value)}
                        placeholder="Search existing COA by product or lot no."
                        className={`${inputCls} pl-8 pr-8`}
                      />
                      {coaSearchLoading && <Loader2 size={13} className="absolute right-3 top-1/2 -translate-y-1/2 text-g400 animate-spin" />}
                    </div>
                    <div className="max-h-[160px] overflow-y-auto border border-g200 rounded-[3px] divide-y divide-g100 mb-3">
                      {coaResults.length === 0 ? (
                        <div className="text-center py-4 text-g400 text-xs italic">
                          {coaSearchLoading ? 'Searching…' : 'No matching COA documents found.'}
                        </div>
                      ) : (
                        coaResults.map(doc => (
                          <button
                            type="button" key={doc.id} onClick={() => selectCoaDoc(doc)}
                            className="w-full text-left flex items-center gap-3 p-2 hover:bg-g50"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="text-[12px] font-semibold text-blk truncate">{doc.product_name}{doc.lot_no ? ` — Lot ${doc.lot_no}` : ''}</div>
                              <div className="text-[10px] text-g500 truncate">{doc.file_name}</div>
                            </div>
                          </button>
                        ))
                      )}
                    </div>
                    <div className="pt-2 border-t border-g200">
                      <div className="text-[10px] font-medium text-g500 mb-2 uppercase tracking-wider font-mono">Or Upload New COA</div>
                      <input
                        type="file" accept=".pdf,.jpg,.jpeg,.png,.webp"
                        onChange={e => setNewCoaFile(e.target.files?.[0] ?? null)}
                        className="w-full font-sans text-xs text-blk bg-white border border-g300 rounded-[3px] p-[6px_10px] outline-none file:mr-3 file:py-1 file:px-2 file:rounded file:border-0 file:text-[10px] file:font-semibold file:bg-g100 file:text-g700 hover:file:bg-g200"
                      />
                      {coaUploadError && <p className="mt-2 text-[10.5px] text-red-mrt font-medium">{coaUploadError}</p>}
                      <div className="flex justify-end items-center mt-2 gap-3">
                        {coaFiles.length > 0 && (
                          <button type="button" onClick={() => setShowCoaPicker(false)} className="text-g500 hover:text-blk text-xs font-medium">
                            Cancel
                          </button>
                        )}
                        <button
                          type="button" onClick={handleUploadNewCoa} disabled={coaUploading}
                          className="bg-blk hover:bg-g700 text-white text-xs font-semibold px-4 py-2 rounded shadow-sm disabled:opacity-50 transition-colors inline-flex items-center gap-2"
                        >
                          {coaUploading ? <><Loader2 size={14} className="animate-spin"/> Uploading...</> : 'Upload & Attach'}
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
              </fieldset>
            </div>
          )}

          {/* Order line items — read-only reference styled exactly like the Order form's table, through Order Value.
              Locked for isReadOnlyUser like the rest of the page — no LR-style exception here. */}
          {selectedOrder && orderTotals && (
            <fieldset disabled={isReadOnlyUser} className="contents">
            <div className="bg-white border border-g200">
              <div className="p-[11px_16px] border-b border-g200">
                <span className="font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-g500">Order Line Items</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse border border-g400 text-[12px] phone-card-table">
                  <thead className="bg-g100">
                    <tr>
                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-3 py-1.5 text-left border border-g400 w-8">#</th>
                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-3 py-1.5 text-left border border-g400 min-w-[340px]">Product Name</th>
                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-3 py-1.5 text-left border border-g400 w-44">Billing Name</th>
                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-3 py-1.5 text-left border border-g400 w-24">HSN Code</th>
                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-3 py-1.5 text-center border border-g400 w-32 whitespace-nowrap">No of Barrels</th>
                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-3 py-1.5 text-center border border-g400 w-24">Packing</th>
                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-3 py-1.5 text-center border border-g400 w-24 whitespace-nowrap">Total Qty</th>
                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-3 py-1.5 text-center border border-g400 w-64 whitespace-nowrap">Packing Type</th>
                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-3 py-1.5 text-center border border-g400 w-28">Price Basis</th>
                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-3 py-1.5 text-right border border-g400 w-28">Unit Rate ({orderTotals.isINR ? '₹' : '$'})</th>
                      {orderTotals.isINR && <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-3 py-1.5 text-center border border-g400 w-20">GST %</th>}
                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-3 py-1.5 text-right border border-g400 w-28">Amount ({orderTotals.isINR ? '₹' : '$'})</th>
                      <th className="w-8 border border-g400"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((i, idx) => {
                      const packNum = parseFloat(i.packing || '');
                      const totalQty = i.qty > 0 && packNum > 0 ? i.qty * packNum : null;
                      return (
                        <tr key={i.seq} className="hover:bg-g50/50">
                          <td className="px-3 py-[5px] border border-g400 align-middle font-mono font-bold text-g400 text-[11px] pc-seq">{i.seq}</td>
                          {/* 2026-11-19 (user rule): every line here comes from the order
                              (this form never adds lines). Product Name and Billing Name are
                              READ-ONLY — the order line's names exactly as saved (a saved
                              entry: its own saved names, unchanged). */}
                          <td data-label="Product Name" className={`px-3 py-[5px] border border-g400 align-middle pc-wide ${productErrorRow === idx ? 'ring-1 ring-red-mrt bg-red-lt/40' : ''}`}>
                            <input type="text" value={i.desc || ''} readOnly tabIndex={-1} title="Product Name from the order line — can't be changed here"
                              className="w-full bg-transparent outline-none text-[12px] font-sans text-blk cursor-default" />
                          </td>
                          <td className="px-3 py-[5px] border border-g400 align-middle pc-wide" data-label="Billing Name">
                            <input type="text" value={i.billingName || ''} readOnly tabIndex={-1} placeholder="—" title="Billing Name from the order line — can't be changed here"
                              className="w-full bg-transparent outline-none text-[12px] font-sans text-blk cursor-default placeholder:text-g300" />
                          </td>
                          {/* HSN — from the order line (read-only), blank when none. */}
                          <td className="px-3 py-[5px] border border-g400 align-middle bg-g100" data-label="HSN Code">
                            <input type="text" title="HSN Code (from the Billing Name)" value={i.hsn || ''} readOnly tabIndex={-1}
                              className="w-full bg-transparent outline-none font-mono text-[11px] text-g500 cursor-default" />
                          </td>
                          <td className="px-3 py-[5px] border border-g400 align-middle" data-label="No of Barrels">
                            <input type="number" min="1" value={i.qty || ''} onChange={e => updateItem(idx, 'qty', Number(e.target.value))}
                              className={`w-full bg-transparent outline-none font-mono text-[12px] text-center ${Number(i.qty) <= 0 ? 'text-red-mrt' : 'text-blk'}`} />
                          </td>
                          <td className="px-3 py-[5px] border border-g400 align-middle" data-label="Packing">
                            <input type="text" value={i.packing || ''} onChange={e => updateItem(idx, 'packing', e.target.value)} className="w-full bg-transparent outline-none text-[12px] font-sans text-center text-blk" />
                          </td>
                          <td className="px-3 py-[5px] border border-g400 align-middle bg-g100 text-center font-mono text-[11px] text-g500" data-label="Total Qty">{totalQty ?? '—'}</td>
                          <td className="px-3 py-[5px] border border-g400 align-middle pc-wide" data-label="Packing Type">
                            <PackingTypeSelect
                              options={packingTypeOptions}
                              value={i.packingType || ''}
                              onChange={val => updateItem(idx, 'packingType', val)}
                            />
                          </td>
                          <td className="px-1 py-[3px] border border-g400 align-middle" data-label="Price Basis">
                            <select value={i.priceBasis || 'Per kg'} onChange={e => updateItem(idx, 'priceBasis', e.target.value)} className="w-full bg-transparent outline-none font-sans text-[11px] text-blk text-center cursor-pointer">
                              {['Per kg', 'Per MT', 'Per Ltr', 'Per KL', 'Per Unit', 'Per Drum', 'Per Can'].map(o => <option key={o} value={o}>{o}</option>)}
                            </select>
                          </td>
                          <td className="px-[6px] py-[5px] border border-g400 align-middle" data-label={`Unit Rate (${orderTotals.isINR ? '₹' : '$'})`}>
                            <div className="flex items-center gap-1 max-md:gap-2">
                              <input
                                type="checkbox"
                                checked={!!i.rateOverride}
                                onChange={e => updateItem(idx, 'rateOverride', e.target.checked)}
                                title="Override rate with text"
                                className="accent-red-600 shrink-0 cursor-pointer"
                              />
                              {i.rateOverride ? (
                                <input
                                  type="text"
                                  value={i.rateText || ''}
                                  placeholder="Regret"
                                  onChange={e => updateItem(idx, 'rateText', e.target.value)}
                                  className="flex-1 bg-transparent outline-none font-mono text-[11px] text-red-mrt placeholder:text-g400 min-w-0"
                                />
                              ) : (
                                <input type="number" step="any" min="0" value={i.agreedRate || ''} placeholder="0.00" onChange={e => updateItem(idx, 'agreedRate', Number(e.target.value))}
                                  className="flex-1 bg-transparent outline-none font-mono text-[12px] text-right text-blk placeholder:text-g300 min-w-0" />
                              )}
                            </div>
                          </td>
                          {orderTotals.isINR && (
                            <td className="px-3 py-[5px] border border-g400 align-middle" data-label="GST %">
                              <select value={i.gst} onChange={e => updateItem(idx, 'gst', Number(e.target.value))} className="w-full bg-transparent outline-none text-[12px] text-center font-mono text-blk appearance-none cursor-pointer">
                                <option value={18}>18%</option><option value={12}>12%</option><option value={5}>5%</option><option value={0}>0%</option>
                              </select>
                            </td>
                          )}
                          <td className="px-3 py-[5px] border border-g400 align-middle text-right font-mono text-[12px] font-bold text-blk" data-label={`Amount (${orderTotals.isINR ? '₹' : '$'})`}>{formatINR(i.total)}</td>
                          <td className="px-1 py-[5px] border border-g400 align-middle pc-remove">
                            <button type="button" onClick={() => removeItem(idx)} disabled={items.length === 1} className="text-g400 hover:text-red-mrt p-1 transition-colors disabled:opacity-30" title="Remove">
                              <svg viewBox="0 0 16 16" width="13" height="13" className="fill-current"><path d="M5.5 1h5v1h-5V1zM3 3v1h10V3H3zm1 2v9h8V5H4zm2 1h1v7H6V6zm3 0h1v7H9V6z" /></svg>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-g200 bg-g50/50">
                      <td colSpan={orderTotals.isINR ? 12 : 11} className="px-3 py-2 text-right text-[11px] text-g500">Subtotal (before tax)</td>
                      <td className="px-3 py-2 text-right font-mono text-[12px] font-bold text-blk">{formatINR(orderTotals.subTotal)}</td>
                    </tr>
                    {orderTotals.isINR && (
                      <tr className="border-b border-g200 bg-g50/50">
                        <td colSpan={12} className="px-3 py-2 text-right">
                          <span className="text-[11px] text-g500">Insurance</span>
                          <button
                            type="button"
                            onClick={() => setInsurance(Math.round(orderTotals.subTotal * 0.0015 * 100) / 100)}
                            className="block ml-auto text-[10px] text-blue-600 hover:text-blue-800 underline underline-offset-2 leading-tight"
                          >Apply 0.15%</button>
                        </td>
                        <td className="px-3 py-1 text-right">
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
                      </tr>
                    )}
                    {orderTotals.adj.lines.filter(l => l.taxable).map(l => (
                      <tr key={l.id} className="bg-g50/50">
                        <td colSpan={orderTotals.isINR ? 12 : 11} className="px-3 py-2 text-right text-[11px] text-g500 truncate">
                          {l.label || '(unnamed)'}{l.mode === 'percent' ? ` (${l.rate}%)` : ''}{l.direction === 'deduct' ? ' −' : ''}
                        </td>
                        <td className={`px-3 py-2 text-right font-mono text-[12px] font-bold ${l.amount < 0 ? 'text-red-mrt' : 'text-blk'}`}>
                          {l.amount < 0 ? '−' : ''}{formatINR(Math.abs(l.amount))}
                        </td>
                      </tr>
                    ))}
                    {orderTotals.isINR && (orderTotals.adj.preNet !== 0 || orderTotals.ins > 0) && (
                      <tr className="bg-g50/50">
                        <td colSpan={12} className="px-3 py-2 text-right text-[11px] text-g600 border-t border-g100">Taxable Value</td>
                        <td className="px-3 py-2 text-right font-mono text-[12px] font-bold text-blk border-t border-g100">{formatINR(orderTotals.subTotal + orderTotals.ins + orderTotals.adj.preNet)}</td>
                      </tr>
                    )}
                    {orderTotals.isINR && (
                      <tr className="border-b border-g200 bg-g50/50">
                        <td colSpan={12} className="px-3 py-2 text-right text-[11px] text-g500">GST Total</td>
                        <td className="px-3 py-2 text-right font-mono text-[12px] font-bold text-blk">{formatINR(orderTotals.gstTotal)}</td>
                      </tr>
                    )}
                    {orderTotals.adj.lines.filter(l => !l.taxable).map(l => (
                      <tr key={l.id} className="bg-g50/50">
                        <td colSpan={orderTotals.isINR ? 12 : 11} className="px-3 py-2 text-right text-[11px] text-g500">
                          {l.label || '(unnamed)'}{l.mode === 'percent' ? ` (${l.rate}%)` : ''}{l.direction === 'deduct' ? ' −' : ''}
                        </td>
                        <td className={`px-3 py-2 text-right font-mono text-[12px] font-bold ${l.amount < 0 ? 'text-red-mrt' : 'text-blk'}`}>
                          {l.amount < 0 ? '−' : ''}{formatINR(Math.abs(l.amount))}
                        </td>
                      </tr>
                    ))}
                    <tr className="bg-[#1e293b]">
                      <td colSpan={orderTotals.isINR ? 12 : 11} className="px-3 py-2.5 text-right text-[12px] font-bold text-white">Order Value</td>
                      <td className="px-3 py-2.5 text-right font-mono text-[13px] font-bold text-white">{formatINR(orderTotals.grandTotal)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
            </fieldset>
          )}

          {error && (
            <div className="bg-red-50 border border-red-200 rounded-[3px] p-[10px_14px] text-[12.5px] text-red-600 font-medium">{error}</div>
          )}
          {stepWarning && (
            <div className="bg-amber-50 border border-amber-300 rounded-[3px] p-[10px_14px] text-[12.5px] text-amber-800 font-medium">{stepWarning}</div>
          )}

          {/* Phones: every action is a full-width 44px button (Save, Email to Client, Cancel …). */}
          <div className="flex items-center justify-end gap-2 pt-1 pb-2 max-md:flex-col max-md:items-stretch max-md:[&>button]:h-11 max-md:[&>button]:justify-center max-md:[&>span>button]:w-full max-md:[&>span>button]:h-11 max-md:[&>span>button]:justify-center max-md:[&>span]:whitespace-normal max-md:[&>span]:text-center max-md:[&>div.w-px]:hidden">
            {/* Save is deliberately NOT disabled for isReadOnlyUser: LR uploads on
                this page are only persisted when the form is saved (see the
                Documents Attachment comment above), so blocking Save would also
                block the one LR exception that's supposed to keep working. Every
                other field on this page is locked, so Save can only ever persist
                an LR change for this user — nothing else can have changed. */}
            {/* 2026-11-04: Step 11 "Send through WhatsApp" — first, before Save
                (rules + reasons: whatsAppReason). The span carries the tooltip
                because a disabled Button gets no mouse events. */}
            {showWhatsApp && (
              <span title={whatsAppReason} className={whatsAppReason ? 'cursor-not-allowed' : undefined}>
                <Button variant="dark" disabled={!!whatsAppReason || whatsAppBusy || saving} onClick={requestWhatsApp}>
                  <MessageCircle size={12} />
                  {whatsAppBusy ? 'Saving…' : STEP11_WHATSAPP_LABEL}
                </Button>
              </span>
            )}
            <Button variant="dark" disabled={!selectedOrderId || saving || ddChecking} onClick={handleSubmit}>{saving ? 'Saving…' : ddChecking ? 'Loading…' : 'Save'}</Button>
            {currentEntry?.bhiwandiEmailSentAt && (
              <span className="text-[11px] text-g500 whitespace-nowrap">
                Sent to Bhiwandi on {fmtIST(new Date(currentEntry.bhiwandiEmailSentAt), 'dd MMM yyyy, hh:mm a')}
              </span>
            )}
            <Button
              variant="dark"
              disabled={!selectedOrderId || isReadOnlyUser}
              title={!existingEntryId ? 'Please save the dispatch entry first' : undefined}
              onClick={openEmailModal}
            >
              <Mail size={12} />
              {/* 2026-12-15: in Bhiwandi mode (Step 9 still needs the Bhiwandi
                  email — the same rule openEmailModal uses) the button says what
                  it sends; otherwise (Step 11) it stays "Email to Client". */}
              {currentEntry && entrySteps && entryWadaFor === currentEntry.id
                && needsBhiwandiEmail(currentEntry, entrySteps, { skipStep9: entryWada })
                ? 'Email to Bhiwandi Warehouse' : 'Email to Client'}
            </Button>
            <div className="h-5 w-px bg-g200 mx-1" />
            <Button variant="secondary" onClick={() => navigate(backHome)}>Cancel</Button>
          </div>
        </div>
      </div>

      {emailMode === 'client' && selectedOrder && (
        <SendEmailModal
          mode="dispatch"
          doc={{ id: existingEntryId || selectedOrderId || '', invoiceNumber } as any}
          attachments={dispatchEmailAttachments}
          customer={selectedCustomer}
          settings={data.settings}
          defaultSignatory={data.signatories.find((s: any) => s.is_default)}
          onClose={() => setEmailMode(null)}
          onSent={async () => {
            // Fires only after the email actually went out — stamps the entry
            // so it moves to the Email Sent tab. A failed send never gets here.
            if (!existingEntryId) return;
            try {
              await markDispatchEmailSent(existingEntryId);
            } catch (err: any) {
              setError(`Email was sent, but it could not be recorded: ${err?.message || 'unknown error'}`);
              return;
            }
            // 2026-10-23: the email is Step 11's proof — complete it (and any
            // earlier step whose proof is saved). A failed step write leaves
            // the email recorded and shows the warning here.
            const entry = data.dispatchEntries.find(e => e.id === existingEntryId);
            const warning = entry ? await completeEntrySteps(entry, 'Email sent') : '';
            if (warning) { setEmailMode(null); setStepWarning(warning); return; }
            navigate(dispatchHome);
          }}
        />
      )}

      {emailMode === 'bhiwandi' && selectedOrder && currentEntry && (
        <SendEmailModal
          mode="dispatch"
          doc={{ id: existingEntryId || '', invoiceNumber } as any}
          attachments={bhiwandiAttachments}
          bhiwandi={{ invoiceNumber: currentEntry.invoiceNumber || '', customer: selectedOrder.cust }}
          settings={data.settings}
          defaultSignatory={data.signatories.find((s: any) => s.is_default)}
          onClose={() => setEmailMode(null)}
          onSent={async () => {
            // Fires only after the email actually went out — stamps
            // bhiwandi_email_sent_at (Step 9's proof), then completes Step 9
            // (and any later step whose proof is already saved). Never touches
            // email_sent_at. Stays on this page so the next Email to Client
            // click is the client email.
            if (!existingEntryId) return;
            try {
              await markDispatchBhiwandiEmailSent(existingEntryId);
            } catch (err: any) {
              setError(`Email was sent to Bhiwandi, but it could not be recorded: ${err?.message || 'unknown error'}`);
              return;
            }
            const entry = data.dispatchEntries.find(e => e.id === existingEntryId);
            const warning = entry ? await completeEntrySteps(entry, 'Sent to Bhiwandi') : '';
            if (warning) setStepWarning(warning);
            loadEntryStepRecords(existingEntryId).then(setEntrySteps, () => {});
          }}
        />
      )}

      {whatsAppConfirm && currentEntry && (
        <ConfirmDialog
          title="Mark documents as sent on WhatsApp?"
          confirmLabel="Yes, mark sent"
          busy={whatsAppBusy}
          onConfirm={confirmWhatsApp}
          onCancel={() => setWhatsAppConfirm(false)}
        >
          <div className="font-semibold text-blk">
            {selectedOrder?.soNumber || currentEntry.orderId} · {selectedOrder?.cust || ''}{currentEntry.invoiceNumber ? ` · INV ${currentEntry.invoiceNumber}` : ''}
          </div>
          <div className="mt-2">This completes Step 11 and moves this entry to Delivered. Nothing is sent from the app.</div>
        </ConfirmDialog>
      )}

      {toast && (
        <div className={`fixed bottom-5 right-5 z-50 max-w-[560px] flex items-start gap-2 px-4 py-2.5 rounded-[4px] shadow-lg text-[12.5px] font-medium text-white animate-in slide-in-from-bottom-2 ${toast.type === 'ok' ? 'bg-sW' : 'bg-red-mrt'}`}>
          {toast.msg}
        </div>
      )}
    </div>
  );
}
