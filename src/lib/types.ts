// 2026-09-07: added 'Not Qualified' at the user's request, as its own
// status/tab on the Enquiries page (like Won/Lost/Parked) — for enquiries
// that were never a real sales opportunity, distinct from 'Lost' (which
// implies a genuine, competed-for opportunity that didn't convert). No DB
// migration needed — enquiries.status is a plain unconstrained text column.
export type EnqStatus = 'New' | 'In Review' | 'Quoted' | 'Won' | 'Lost' | 'Parked' | 'Not Qualified';
export type Urgency = 'Hot' | 'Urgent' | 'Normal' | 'Low';
export type QuoteStatus = 'Draft' | 'Sent' | 'Won' | 'Lost' | 'Parked';
// 2026-09-19: added 'Won' | 'Lost' at the user's request — manually
// selectable from the Edit Order status dropdown, each with its own tab in
// the Orders register (like Won/Lost already work for Enquiries/Quotes).
// 2026-12-21 (TKT-2026-034): 'Order Cancelled' / 'Short Closed' — set ONLY by
// Dispatch's Cancel Order / Close Balance Order (store guard), see utils.ts.
export type OrderStatus = 'Order Confirmed' | 'Processing' | 'Delivered' | 'Order Pending for Dispatch' | 'Won' | 'Lost' | 'Order Cancelled' | 'Short Closed';

export interface LineItem {
  seq: number;
  desc: string;   // Product Name — typed, or picked from PRODUCTS (src/lib/lineItemProducts.ts)
  // 2026-11-19: Billing Name — filled from PRODUCTS when the Product Name
  // matches, else blank; editable. HSN comes from it. Printed on the Quotation
  // and the Order PI instead of the Product Name. Old items have none.
  billingName?: string;
  // 2026-11-30: Description — optional free text about the product (spec,
  // purity, customer requirement…). App only, not printed. Old items have none.
  productDetail?: string;
  // (2026-11-14: the "Grade / Spec" field was removed from the app. Old items
  // may still carry a `grade` key in the saved JSON. It is kept as-is,
  // never shown or printed.)
  mat: string;
  qty: number;
  uom: string;
  drwg?: string;
  hsn?: string;
  packing?: string;
  packingType?: string;
}

export interface QuoteItem extends LineItem {
  hsn: string;
  unitPrice: number;
  gst: number;
  total: number;
  rateOverride?: boolean;     // when true, rate cell shows rateText (or "Regret") instead of numeric
  rateText?: string;          // custom text for rate cell when rateOverride is on
  priceBasis?: string;        // unit the rate is quoted per (e.g. "Mtr") — when different from qty UOM
  priceBasisConv?: number;    // conversion: 1 qty-UOM = N priceBasis units (e.g. 1 Nos = 3.2 Mtr)
}

export interface OrderItem extends LineItem {
  hsn?: string;
  agreedRate: number;
  gst: number;
  total: number;
  remarks?: string;
  priceBasis?: string;
  priceBasisConv?: number;
  rateOverride?: boolean;
  rateText?: string;
}

// Extra taxes (VAT/TDS/TCS…) and charges (Freight/P&F…) on an order.
// Percentage lines are computed on the items sub-total (excl. GST).
export type OrderAdjustmentKind = 'tax' | 'charge' | 'other';
export interface OrderAdjustment {
  id: string;
  kind: OrderAdjustmentKind;       // grouping/label hint
  label: string;                   // e.g. 'Freight', 'TDS', 'Packing & Forwarding'
  mode: 'percent' | 'value';       // % of sub-total, or fixed amount
  rate: number;                    // the % or the fixed amount, as entered
  direction: 'add' | 'deduct';     // add (charges) or deduct (e.g. TDS withheld)
  taxable?: boolean;               // true = added to taxable value BEFORE GST (e.g. P&F, Freight);
                                   // false/undefined = applied to the total AFTER GST (e.g. TDS, TCS)
}

export interface Contact {
  id: string;
  name: string;
  role: string;
  email: string;
  extraEmails?: string[];
  phone?: string;
  extraPhones?: string[];
  isPrimary?: boolean;
}

export interface Site {
  id: string;
  name: string;
  city: string;
  state?: string;
  country?: string;
  address?: string;
  fullAddress?: string;
  dispatchAddress?: string;
  transporter?: string;
  leadTimeNote?: string;
  gstin?: string;
  pincode?: string;
  isPrimary?: boolean;
  contacts: Contact[];
}

export interface NextOrder {
  product: string;
  qty?: number;
  date?: string; // ISO date YYYY-MM-DD
}

export interface Attachment {
  id: string;
  fileName: string;
  storagePath: string;
  uploadedAt: string;
  docType?: string;   // AttachmentModal's type ('PO Doc', 'COA', …); 'COA' / 'GC' = from coa_document
}

export interface Enquiry {
  id: string;
  recv: string;
  src: string;
  cust: string;              // printed company-name snapshot
  customerId?: string;       // customer_id — the customers row this belongs to (id first, name is the fallback)
  custEnqDocNo?: string;
  siteId?: string;
  contactId?: string;
  contact: string;
  email: string;
  phone?: string;          // customer contact phone
  urg: Urgency;
  status: EnqStatus;
  assigned: string;
  doer?: string;
  created_by?: string;     // display name of the user who created the enquiry
  notes: string;
  managementNotes?: string;
  ageH: number;
  qRef: string | null;
  items: LineItem[];
  attachments?: Attachment[];
  authorizedPerson?: {
    name: string;
    designation: string;
    phone?: string;
  };
  customerTier?: CustomerTier;
  gmailMessageId?: string;
  created_at?: string;     // when the enquiry was punched into the system
}

export interface Quote {
  id: string;
  enqRef: string | null; // ON DELETE SET NULL if the enquiry it was raised from is deleted
  cust: string;
  customerId?: string;        // customer_id — see Enquiry.customerId
  siteId?: string;
  contactId?: string;
  contact?: string;
  email?: string;
  phone?: string;             // customer contact phone (carried from enquiry)
  date: string;
  validity: string;
  status: QuoteStatus;
  inco: string;
  curr: string;
  pay: string;
  items: QuoteItem[];
  notes?: string[];           // numbered notes printed below item table in PDF
  managementNotes?: string;
  attachments?: Attachment[];
  authorizedPerson?: {
    name: string;
    designation: string;
    phone?: string;
  };
  customerTier?: CustomerTier;
  terms?: string;
  insurance?: number;         // INR only; user-applied 0.15% charge on subtotal
  unitId?: string;
  custEnquiryDocNo?: string;
  doer?: string;
  created_at?: string;        // when the quote was punched into the system
  sent_at?: string;           // when "Mark Sent" was clicked (sent to customer)
  negotiations?: NegotiationRound[];
}

// One round of price/terms negotiation on a quote. Keys match the jsonb shape
// stored in quotes.negotiations exactly — no camelCase translation layer.
export interface NegotiationRound {
  round: number;
  date: string;
  requested_by: 'customer' | 'internal';
  notes?: string;
  doer: string;
  created_at: string;
  items: NegotiationRoundItem[];
}

// Snapshot of one quote line item as it stood when this round was added —
// copied at save time, not live-joined back to quotes.items later (items
// can themselves be edited/reordered after). Mirrors the fields shown in
// the quote's own Line Items table so the historical record is self-
// contained (same HSN/packing/GST/etc. detail the doer saw when negotiating).
export interface NegotiationRoundItem {
  seq: number;
  desc: string;
  billingName?: string;   // 2026-11-19 (rounds saved before have none)
  hsn: string;
  qty: number;
  packing?: string;
  packingType?: string;
  priceBasis?: string;
  gst: number;
  original_unit_price: number;
  revised_unit_price: number | null;
  discount_pct: number | null;
}

export interface Order {
  id: string;
  quoteRef: string | null; // ON DELETE SET NULL if the source quotation is deleted
  enqRef: string | null;   // ON DELETE SET NULL if the source enquiry is deleted
  cust: string;
  customerId?: string;     // customer_id — see Enquiry.customerId
  siteId?: string;
  contactId?: string;
  contact?: string;
  email?: string;
  phone?: string;             // customer contact phone (carried from quote)
  custEnquiryDocNo?: string;  // carried enquiry → quote → order
  managementNotes?: string;
  poNo: string;
  poDate: string;
  dlvDate: string;
  scheduleDate?: string;
  status: OrderStatus;
  value: number;
  insurance?: number;      // INR only; user-applied 0.15% charge on subtotal
  receivedAmount?: number; // INR only; advance/token payment already collected against this order
  inco?: string;
  curr?: string;
  pay?: string;
  items: OrderItem[];
  created_at?: string;
  updated_at?: string;
  adjustments?: OrderAdjustment[];   // line taxes & charges applied between GST and Grand Total
  poFileName?: string;
  attachments?: Attachment[];
  authorizedPerson?: {
    name: string;
    designation: string;
    phone?: string;
  };
  customerTier?: CustomerTier;
  terms?: string;
  bankingDetails?: {
    bankName: string;
    accountNo: string;
    ifscCode: string;
    branchName?: string;
    swiftCode?: string;
  };
  unitId?: string;
  bankAccountId?: string;
  priceBasis?: string;
  countryOfOrigin?: string;
  eximCode?: string;
  customPoint?: string;
  pan?: string;
  hsn?: string;
  shipToAddress?: string;
  sheetsExportedAt?: string;
  doer?: string;
  // Dispatch-related fields, capturable at order-creation time and carried
  // forward as defaults when a dispatch entry is later created for this order.
  fulfillmentType?: DispatchFulfillmentType;
  transporter?: string;
  promisedDeliveryDate?: string;
  estimatedDeliveryDate?: string;
  remark?: string;
  // Sales Order number (SO-YYYY-NNN), auto-assigned once by ensureSoNumbers()
  // when the order first shows in Dispatch → "Order Pending for Dispatch".
  // Never changes after that.
  soNumber?: string;
  // Set when the user clicks "Order Pending for Dispatch" in the Orders
  // module (or automatically for a partial-dispatch leftover) — only orders
  // with this set appear in Dispatch → Order Pending for Dispatch. Cleared
  // by updateOrder if the order's status leaves Order Confirmed / Order
  // Pending for Dispatch before it has a dispatch entry.
  sentToDispatchAt?: string;
  // Full copy of this order saved when it was sent to Dispatch. Dispatch reads
  // it through dispatchOrderView (utils.ts), so edits in the Orders module
  // don't change Dispatch. Written once by sendOrderToDispatch, cleared only
  // when the order leaves Dispatch with no dispatch entries.
  dispatchSnapshot?: Partial<Order> | null;
  // Set on the leftover order automatically created by a partial dispatch —
  // points back to the order it was split off from, for traceability.
  splitFromOrderId?: string;
  // One-way flag: set true the first time a dispatch entry is created for a
  // split order, and never reset — used to permanently hide it from the
  // Orders module even after that dispatch entry is later deleted.
  dispatchFinalized?: boolean;
  // 2026-12-21 (TKT-2026-034): Cancel Order / Close Balance Order from
  // Dispatch. closedQty = barrels closed per line, keyed by line seq
  // ({ "1": 40 }) — remaining = ordered − dispatched − closed (remainingByLine).
  // All cleared by Reopen.
  cancelledAt?: string;
  cancelledBy?: string;
  cancelReason?: string;
  closedAt?: string;
  closedBy?: string;
  closeReason?: string;
  closedQty?: Record<string, number> | null;
}

export interface CompanyUnit {
  id: string;
  name: string;
  gstin?: string;
  address?: string;
  signatory_id?: string;
  header_url?: string | null;
  sig_url?: string | null;
  is_default?: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface BankAccount {
  id: string;
  unit_id: string;
  beneficiary: string;
  bank_name: string;
  branch_address?: string;
  account_no: string;
  ifsc: string;
  branch_code?: string;
  micr?: string;
  swift?: string;
  is_default?: boolean;
  created_at?: string;
  updated_at?: string;
}

export type CustomerTier = 'New' | 'Bronze' | 'Silver' | 'Gold' | 'Platinum';

export interface Customer {
  id: string;            // = customer_id in DB
  code: string;          // same as id (customer_id)
  name: string;          // company_name
  seg: string;           // industry_segment
  gstin: string;
  pan?: string;
  inco: string;          // incoterms
  curr: string;          // currency
  pay: string;           // payment_terms
  sites: Site[];         // primary site maps to city/billing_address/state/pincode + contacts
  tier?: CustomerTier;
  turnover?: number;     // last_fy_turnover
  revenue?: number;      // revenue_ytd
  ratingPayment?: number;    // payment_rating
  ratingOrders?: number;     // orders_rating
  ratingTrend?: number;      // trend_rating
  overallRating?: number;    // overall_rating (DB computed, read-only)
  creditLimit?: number;      // credit_limit
  nextOrder1?: NextOrder;    // next_order_product1 / qty1 / date1
  nextOrder2?: NextOrder;    // next_order_product2 / qty2 / date2
  crossSellOpportunities?: string;
  notes?: string;
  totalQuotes?: number;  // total_quotes (read-only from DB)
  createdBy?: string;    // created_by
  createdDate?: string;  // created_date
  modifiedBy?: string;   // modified_by
  modifiedDate?: string; // modified_date
  nextOrders?: string[]; // derived display list (product names from nextOrder1/2)
  customerType?: string; // customer_type
  crm?: string; // crm (DB column) — name of the person/CRM owner handling this customer
  fulfilmentType?: string; // fulfilment_type — customer's typical pattern: 'Self Pickup' | 'Delivery' | 'Both', derived from order history. Used to default Order/Dispatch fulfillment type + transporter.
  // Customer Master vs Customer Lead (small / IndiaMART buyers). Same table,
  // same id — promoting a lead (any time, no amount limit) just flips this to
  // 'customer' (see src/pages/CustomerLeads.tsx). Undefined = 'customer'.
  customerStatus?: CustomerStatus;
  // Set once when a lead is created (auto from an enquiry / quote / order /
  // sample, or the Add Lead form) — see LEAD_SOURCES in utils.ts.
  leadSource?: string;        // lead_source — enquiry src, or 'Quotation' / 'Order' / 'Sample'
  linkedEnquiryId?: string;   // linked_enquiry_id — only when created from an enquiry
  firstEnquiryDate?: string;  // first_enquiry_date (YYYY-MM-DD)
  productInterest?: string;   // product_interest — first item description
  promotedAt?: string;        // promoted_at — when the lead was moved to Customer Master
  promotedBy?: string;        // promoted_by (email) — set by the promote_lead DB function
  // Review mode KEEP (admins): reviewed and deliberately left in Customer
  // Master. Both empty = not reviewed.
  reviewedAt?: string;        // reviewed_at
  reviewedBy?: string;        // reviewed_by (email)
  // Documents this customer needs with every dispatch (MIS sheet, 2026-10-26).
  // Enforced on Save in Dispatch → Sent (NewDispatchEntry.tsx).
  reqDocInvoice?: boolean;          // req_doc_invoice
  reqDocLr?: boolean;               // req_doc_lr
  reqDocEwayBill?: boolean;         // req_doc_eway_bill
  reqDocCoa?: boolean;              // req_doc_coa
  reqDocSupplierPortal?: boolean;   // req_doc_supplier_portal
  reqDocTermCard?: boolean;         // req_doc_term_card (2026-12-17)
}

// What the merge_lead_into_customer DB function returns: documents moved to
// the customer, plus the customer's EMPTY fields it filled from the lead
// (existing details are never overwritten; [] when nothing was added).
export interface MergeResult {
  target?: string;
  enquiries?: number; quotes?: number; orders?: number; samples?: number;
  prod_jobs?: number; prod_products?: number;
  details_added?: { field: string; value: string }[];
}

export type CustomerStatus = 'customer' | 'lead';

export interface FollowUpLog {
  ts: string;
  who: string;
  channel: 'Called' | 'To Call' | 'WhatsApp' | 'Email' | 'Meeting' | 'Visit' | 'Internal';
  note: string;
  nextDate?: string;
  nextTime?: string;
  nextChannel?: string;
  nextNote?: string;
}

// ── Pipeline / Kanban ──────────────────────────────────────────────
// The board tracks an enquiry all the way to won. The first two lanes are
// derived from enquiry status (no quote yet); the rest are quote stages
// stored on the FollowUp record.

// Quote-stage values persisted on FollowUp.stage. 'Closed' is one lane;
// the actual result lives in `outcome`.
export type PipelineStage =
  | 'Sent Quotation'
  | 'Offer Acknowledged'
  | '1st Follow-up'
  | '2nd Follow-up'
  | 'Negotiation'
  | 'Closed';

export type PipelineOutcome = 'Won' | 'Lost' | 'Rejected' | 'Other';

// All board lanes left→right. 'New Enquiry' and 'To Quote' are enquiry-backed
// (pre-quote); the remainder map 1:1 to PipelineStage.
export type BoardLane = 'New Enquiry' | 'To Quote' | PipelineStage;

export const PIPELINE_STAGES: PipelineStage[] = [
  'Sent Quotation',
  'Offer Acknowledged',
  '1st Follow-up',
  '2nd Follow-up',
  'Negotiation',
  'Closed',
];

export const BOARD_LANES: BoardLane[] = ['New Enquiry', 'To Quote', ...PIPELINE_STAGES];

// Default turnaround time (in days) allowed in each lane before a TAT warning.
// 'Closed' has no TAT — the clock stops once closed.
// Kept for backward-compat with configs saved before TAT became hour-precise.
export const DEFAULT_STAGE_TAT: Record<BoardLane, number> = {
  'New Enquiry': 1,
  'To Quote': 2,
  'Sent Quotation': 1,
  'Offer Acknowledged': 2,
  '1st Follow-up': 3,
  '2nd Follow-up': 4,
  'Negotiation': 7,
  'Closed': 0,
};

// Default TAT in HOURS — the canonical unit. Derived from the day defaults.
export const DEFAULT_STAGE_TAT_H: Record<BoardLane, number> = {
  'New Enquiry': 24,
  'To Quote': 48,
  'Sent Quotation': 24,
  'Offer Acknowledged': 48,
  '1st Follow-up': 72,
  '2nd Follow-up': 96,
  'Negotiation': 168,
  'Closed': 0,
};

export interface FollowUp {
  id: string; // quote_id
  quote_id: string | null; // ON DELETE SET NULL if the quote is deleted — row survives, orphaned
  owner: string;
  next_date: string | null;
  next_time?: string | null;
  status?: 'open' | 'closed';
  stage?: PipelineStage;            // current quote-stage lane
  stage_entered_at?: string;        // ISO ts the card entered `stage` (TAT clock)
  outcome?: PipelineOutcome | null; // result when stage === 'Closed'
  logs: FollowUpLog[];
  created_at?: string;
  updated_at?: string;
}

// ── Team roster / doer KPI ─────────────────────────────────────────
// Maps a free-text doer/owner/who identity to the process role that person
// owns, so the Doer KPI page can aggregate per-role scores. Stored in the
// `team_roster` table; see migrations/2026-06-08_team_roster.sql.
export type DoerRole =
  | 'DEO'          // enters enquiries; converts quote→order on PO
  | 'Rate Entry'   // enters rates, turns enquiry into quote, marks sent
  | 'SC_1'         // runs follow-ups per the TAT pipeline after quote sent
  | 'Negotiation'  // handles cards in the Negotiation lane
  | 'PI Sender'    // Accounts; issues the Proforma Invoice (scoring deferred)
  | 'Technical'    // MIS / system administration
  | 'Admin'        // full-access administrator
  | 'Other';

export const DOER_ROLES: DoerRole[] = ['DEO', 'Rate Entry', 'SC_1', 'Negotiation', 'PI Sender', 'Technical', 'Admin', 'Other'];

// Default role that owns each board lane. Editable per lane in Settings →
// Pipeline TAT (persisted as AppSettings.pipeline_roles). Used to show each
// doer the cards sitting in the stages their role owns.
export const DEFAULT_STAGE_ROLE: Record<BoardLane, DoerRole> = {
  'New Enquiry': 'DEO',
  'To Quote': 'Rate Entry',
  'Sent Quotation': 'SC_1',
  'Offer Acknowledged': 'SC_1',
  '1st Follow-up': 'SC_1',
  '2nd Follow-up': 'SC_1',
  'Negotiation': 'Negotiation',
  'Closed': 'Other',
};

export interface TeamMember {
  email: string;          // join key; matched case-insensitively to doer/owner/who
  display_name: string;
  role: DoerRole;
  active: boolean;
  // Extra identities this login appears under in older records (e.g. an old
  // Google profile name from before a rename). Also matched to doer/owner/who
  // so historical data attributes correctly. Lowercased.
  aliases?: string[];
  // Read-only yes/no: does this doer have a password / PIN? The hash itself stays in
  // the database (checked by check_doer_pin / set by set_doer_password, 2026-12-04).
  has_password?: boolean;
}

// Minimal date-range shape used by KPI aggregation (mirrors the store's
// GlobalDateRange without importing from the store, to avoid a cycle).
export interface GlobalDateRangeLike {
  startDate?: string;
  endDate?: string;
}

export interface DataStore {
  enquiries: Enquiry[];
  quotes: Quote[];
  orders: Order[];
  customers: Customer[];
  followups: FollowUp[];
  settings: AppSettings | null;
  signatories: AuthorizedSignatory[];
  units: CompanyUnit[];
  bankAccounts: BankAccount[];
  roster: TeamMember[];
  dispatchEntries: DispatchEntry[];
  tickets: Ticket[];
}

// ── Dispatch (Order → Dispatch) ────────────────────────────────────
// One or more dispatch_entries rows per order — a partial dispatch keeps the
// same order (Order No. + SO No.), each entry told apart by its Invoice No.
// Created manually (mirrors the
// real-world manual Google Form fill for the HTPL Self Pickup FMS / HTPL
// Delivery FMS). See src/pages/Dispatch.tsx and src/pages/NewDispatchEntry.tsx
// for the UI.
// 2026-11-14: + 'direct_transporter' — behaves exactly like 'delivery'
// (isDeliveryLike in utils.ts). DB CHECK widened in
// 20261114120000_fulfillment_type_direct_transporter.sql.
// 2026-11-21: + 'warehouse_transfer' — behaves like 'delivery' for now.
// 2026-12-17: + 'portal' — behaves exactly like 'delivery'. 'direct_transporter'
// is shown as "Direct Vehicle" (code unchanged).
// 2026-12-21: 'portal' renamed 'porter' ("Porter") — data + CHECK moved over
// (20261221160000). A stray old 'portal' is read as Porter (isPorterCode).
export type DispatchFulfillmentType = 'self_pickup' | 'delivery' | 'porter' | 'direct_transporter' | 'warehouse_transfer';

/** One LR file on a dispatch entry (dispatch_entries.lr_files). The extra keys are only on LRs from Bhiwandi. */
export interface DispatchLrFile {
  url: string;
  name: string;
  source?: 'bhiwandi';
  do_number?: string;   // the Bhiwandi DO it came from
  lr_number?: string;   // LR number Kiran entered at Bhiwandi Step 13 (2026-12-19)
  by?: string;          // login that completed Bhiwandi Step 12
  at?: string;          // when (ISO)
}

export interface DispatchEntry {
  id: string;
  orderId: string;
  fulfillmentType: DispatchFulfillmentType;
  docLinkStatus: 'attached' | 'not_uploaded';
  docLinkUrl?: string;
  vehicleNumber?: string;    // self pickup (SP7)
  transporter?: string;      // delivery (DO8), optional
  remark?: string;
  numUnits?: string;         // "Number of Drum/Bag" from the intake form
  unit?: string;             // kgs / lts / ml / gm
  promisedDeliveryDate?: string;
  estimatedDeliveryDate?: string;
  // Set once this entry is moved from "Order → Dispatch" to "Dispatch →
  // Sent" (see src/pages/Dispatch.tsx's "Dispatch → Sent" button). Null/
  // undefined = still in Order → Dispatch.
  sentAt?: string;
  // Set by markDispatchEmailSent() when "Email to Client" succeeds — moves
  // the entry from Dispatched to Email Sent. Never cleared by a form Save.
  // 2026-11-03: also set by "Send through WhatsApp" (Step 11) — it means
  // "documents sent", by either way; docsSentVia says which.
  emailSentAt?: string;
  // 2026-11-03: dispatch_entries.docs_sent_via — how the documents went out.
  // Undefined = not sent (or saved before this existed and never sent).
  docsSentVia?: 'email' | 'whatsapp';
  // 2026-10-30: set by markDispatchBhiwandiEmailSent() when the Bhiwandi
  // email (Step 9 mode of Email to Client) succeeds — the proof for Dispatch
  // Step 9. Never cleared by a form Save.
  bhiwandiEmailSentAt?: string;
  // 2026-12-15: Step 9 "Send invoice to Bhiwandi for this dispatch?" answered
  // ✓ Yes (when / which login). Cleared by "↶ Change answer". A No is not
  // stored here — it is the Step 9 'skipped' row ("Not needed – <reason>").
  bhiwandiInvoiceYesAt?: string;
  bhiwandiInvoiceYesBy?: string;
  formFilledBy?: string;
  createdBy?: string;
  // 2026-09-19: who last edited this entry, at the user's request — stamped
  // centrally in store/index.tsx's updateDispatchEntry (not by callers),
  // same pattern as stock_lots.updated_by. Undefined until the entry is
  // edited at least once (never set at insert time).
  updatedBy?: string;
  created_at?: string;
  updated_at?: string;
  // The line items actually being dispatched in this specific dispatch
  // action — captured here, independent of the order's own (unchanged)
  // items, so a partial dispatch doesn't overwrite the order's confirmed
  // total. Any undispatched remainder gets split into a separate order
  // instead. insurance/value are this dispatch's own totals, same idea.
  items?: OrderItem[];
  insurance?: number;
  value?: number;
  // "Documents Attachment" card shown in the "Dispatch → Sent" view (see
  // src/pages/Dispatch.tsx). Each pair is a public Supabase Storage URL +
  // the original file name, uploaded to the 'dispatch-documents' bucket.
  // invoiceEwayBillUrl/Name are the legacy single-file columns — kept for
  // backward compatibility with any code path that still reads them, but no
  // longer written to going forward. Invoice/Eway Bill now supports multiple
  // documents, saved in invoiceEwayBillFiles below.
  invoiceEwayBillUrl?: string;
  invoiceEwayBillName?: string;
  // 2026-09-19: multi-document support for Invoice/Eway Bill — array of
  // every uploaded file under this field (replaces the single-file
  // invoiceEwayBillUrl/Name above going forward; those are left populated
  // from the pre-migration data but no longer updated on save).
  invoiceEwayBillFiles?: { url: string; name: string }[];
  // Manually-typed invoice number (not a file) — entered alongside the
  // Invoice / Eway Bill upload in the same "Documents Attachment" card.
  invoiceNumber?: string;
  // Legacy single-file COA columns — see invoiceEwayBillUrl/Name above; same
  // deal, superseded by coaFiles below.
  coaUrl?: string;
  coaName?: string;
  // 2026-09-19: multi-document support for COA — see invoiceEwayBillFiles above.
  coaFiles?: { url: string; name: string }[];
  // Legacy single-file LR columns — see invoiceEwayBillUrl/Name above; same
  // deal, superseded by lrFiles below.
  lrUrl?: string;
  lrName?: string;
  // 2026-09-19: multi-document support for LR — see invoiceEwayBillFiles above.
  // 2026-12-19: an LR uploaded by Bhiwandi (Step 12) carries source 'bhiwandi'
  // + do_number / by / at (src/lib/bhiwandiDispatchLink.ts); office uploads
  // stay plain {url, name}.
  lrFiles?: DispatchLrFile[];
  supplierPortalUrl?: string;
  supplierPortalName?: string;
  termCardAttachmentUrl?: string;
  termCardAttachmentName?: string;
}

// ── Tickets (internal issue-tracking) ──────────────────────────────
// One row per ticket, no threaded replies — a single description in, a
// single resolution note out, plus a status field. Raised by any staff
// member (src/pages/TicketRaise.tsx), triaged/resolved by admins
// (src/pages/TicketResolver.tsx). See supabase/migrations/20260831060000_add_tickets_table.sql.
export type TicketModule = 'Enquiry' | 'Quotation' | 'Order' | 'Dispatch' | 'Customer' | 'Sampling' | 'Other';
export type TicketPriority = 'Low' | 'Medium' | 'High';
export type TicketStatus = 'Open' | 'In Progress' | 'Resolved' | 'Closed';

export interface Ticket {
  id: string;
  raisedByEmail: string;
  raisedByName: string;
  module: TicketModule;
  subject: string;
  description: string;
  priority: TicketPriority;
  status: TicketStatus;
  attachmentPath?: string;
  attachmentName?: string;
  resolvedBy?: string;
  resolutionNote?: string;
  // 2026-12-03: images added in the note section by the raiser or an admin (add-only).
  noteImages?: TicketNoteImage[];
  created_at?: string;
  updated_at?: string;
}

export interface TicketNoteImage {
  path: string;      // Docs bucket path: tickets/<ticket id>/note/<time>_<file name>
  name: string;      // original file name
  by: string;        // display name of who uploaded it
  byEmail: string;
  at: string;        // ISO time
}

// Stock Summary module — lot-wise raw-material stock ledger, migrated from the
// "Stock Lot Godown Wise" tab of the HIMALAYA STOCK SUMMARY Google Sheet.
// Quantity is split across whichever party/godown currently holds it.
// See supabase/migrations/20260901060000_create_stock_lots_table.sql.
// 2026-09-04: lot_type ("Type") and tanker_unload ("Tanker Unload") were
// dropped from the table entirely. op_qty/unit/packaging_type were also
// dropped and merged into no_of_barrels/mou/packing_type — the same
// columns the Stock Inward form (NewStockInward.tsx) writes to — so data
// entered via Inward now shows up in Stock Summary instead of landing in
// columns nobody displayed. See
// supabase/migrations/20260904130000_stock_summary_drop_type_tanker_merge_columns.sql.
export interface StockLot {
  id: string;
  serialNo?: number;          // running S.No. — matches the original sheet's row order for migrated lots
  whLotNo?: string;
  factLotNo?: string;
  productCode?: string;
  productName: string;
  inwardDate?: string;        // ISO date
  sampleOff: boolean;
  // No of Barrels used to be its own field here — removed from the Stock Summary
  // UI 2026-09-05 (see StockLotModal.tsx's comment): it was editable
  // independently of the qty_* party columns below and could silently
  // diverge from the real per-warehouse barrel count that Stock Movements'
  // Inward/Outward forms track. The stock_lots.no_of_barrels column still
  // exists and is still written once at lot creation (NewStockInward.tsx).
  // 2026-09-10: re-added below (read-only) as "Opening Stock" — a historical
  // snapshot of what the lot started with, distinct from the live qty_*
  // running balances, not a re-litigation of the 2026-09-05 removal.
  noOfBarrels?: string;      // stock_lots.no_of_barrels — set once at lot creation, never edited after; read-only in the UI
  coaFile?: string;
  coaUrl?: string;             // public Supabase Storage URL for the actual COA PDF, when one has been uploaded/matched
  qtyHariom?: number;
  qtyReliable?: number;
  qtySwastik?: number;
  qtyBalaji?: number;
  packing?: number;             // legacy numeric "pack size per unit" — set via StockLotModal's manual edit, NOT by Inward
  packingDetail?: string;       // packing_detail column — Inward's own "Packing" field (text); the value a lot created via
                                 // New Inward actually has, since Inward never writes the legacy numeric `packing` above
  mou?: string;                 // mou column (Measure of Unit) — shared with the Stock Inward form
  packingType?: string;         // packing_type column — shared with the Stock Inward form
  quantity?: number;
  make?: string;
  remark?: string;
  created_by?: string;
  updated_by?: string;
  created_at?: string;
  updated_at?: string;
  isFinished?: boolean;   // stock_lots.is_finished — true once the lot is fully depleted and moved to the Finished Lots tab
  finishedAt?: string;    // stock_lots.finished_at — when "Finished Lot" was clicked
}

// Stock Movements module — append-only inward/outward ledger, replacing the
// "Stock Inward" Google Form. Saving an inward entry also upserts the
// matching stock_lots row (by wh_lot_no) so Stock Summary's running balances
// stay correct — this table is the immutable transaction log, stock_lots
// is the current-balance view. See src/pages/StockMovements.tsx and
// supabase/migrations/20260903060000_create_stock_movements_table.sql.
export type StockMovementType = 'inward' | 'outward';
// The Inward form's Warehouse dropdown only ever offers these 4 parties/
// godowns. Outward has its own separate list (adds WADA + free-text
// "Other") defined locally in NewStockOutward.tsx.
export type StockMovementWarehouse = 'Hariom' | 'Reliable' | 'Swastik' | 'Balaji';

export interface StockMovement {
  id: string;
  type: StockMovementType;
  warehouse: string;
  whLotNo?: string;          // required for inward; optional for outward (a DO can be logged with no known lot)
  stockCategory?: string;
  factLotNo?: string;        // stock_movements.fact_lot_no — inward, and DO lines since 2026-12-23
  productName: string;
  billingName?: string;      // outward only — stock_movements.billing_name (2026-10-16); printed on the DO PDF/DOCX
  inwardDate?: string;       // stock_movements.inward_date — Inward's "Inward Date"; also holds Outward's own "Lot Date" (shared DB column)
  lotQty?: number;
  packing?: number;          // outward's own "Packing" field (stock_movements.packing) — NOT the same as packingDetail below
  weightType?: string;       // outward's own "Weight Type" field (stock_movements.weight_type)
  packagingType?: string;    // outward's own "Type" field (stock_movements.packaging_type)
  totalQty?: number;
  make?: string;
  remark?: string;
  // Inward-only fields — exclusive columns added for the Stock Inward form
  // (see supabase/migrations/20260903120400_stock_inward_exclusive_columns.sql).
  // Deliberately separate from packing/weightType/packagingType above, which
  // Inward does NOT write to — do not conflate the two sets.
  noOfBarrels?: string;      // stock_movements.no_of_barrels
  mou?: string;              // stock_movements.mou (Measure of Unit — KG/LTR)
  packingType?: string;      // stock_movements.packing_type (16-option Packing Type list)
  packingDetail?: string;    // stock_movements.packing_detail (Inward's own "Packing" field)
  sampleOff?: boolean;       // stock_movements.sample_off — mirrors stock_lots.sample_off
  coaFile?: string;          // stock_movements.coa_file — mirrors stock_lots.coa_file
  coaUrl?: string;           // stock_movements.coa_url — mirrors stock_lots.coa_url
  // Outward-only fields (Delivery Order Sale form) — see src/pages/NewStockOutward.tsx
  // and supabase/migrations/20260903120000_stock_movements_add_outward_columns.sql.
  doNumber?: string;
  doDate?: string;
  numArticles?: string;
  partyName?: string;
  otherParty?: string;
  transporter?: string;
  otherTransporter?: string;
  fulfilmentType?: string;
  // 2026-10-12: stock_movements.email_sent_at — set when Outward's "Email to
  // Client" succeeds; moves the entry from Saved to Email Sent in
  // StockMovements.tsx's Outward tab.
  emailSentAt?: string;
  // 2026-10-16: stock_movements.order_id / dispatch_round — a DO issued from
  // the Dispatch Board's Step 6 is linked to its order + round (null for a
  // plain New Outward). Step 6 completes when the linked DO is emailed.
  orderId?: string;
  dispatchRound?: number;
  note?: string;
  created_by?: string;
  created_at?: string;
  // 2026-09-19: who last edited this entry, at the user's request — same
  // pattern as stock_lots.updated_by. Undefined until the entry is edited
  // at least once (never set at insert time).
  updated_by?: string;
  updated_at?: string;
  // 2026-11-03: one DO, many products — stock_movements.do_line_no (1, 2, …
  // within the DO; old rows are all 1) and order_line_seq (the order line the
  // product line is for, null when unknown / plain New Outward).
  doLineNo?: number;
  orderLineSeq?: number;
}

// 2026-11-03: one product line of a DO (one stock_movements row).
export interface OutwardDoLine {
  whLotNo?: string;
  inwardDate?: string;       // the lot's date ("Lot Date")
  productName: string;
  productCode?: string;
  billingName?: string;
  numArticles?: string;
  packing?: number;
  totalQty?: number;
  packagingType?: string;
  weightType?: string;
}

// The whole DO as PDF / DOCX / Email take it: the header (and line 1's
// fields, for older callers) plus every product line in `lines`. A DO with
// no `lines` is printed from its own single-line fields, as before.
export type OutwardDO = StockMovement & { productCode?: string; lines?: OutwardDoLine[] };

export interface AuthorizedSignatory {
  id: string;
  name: string;
  designation: string;
  phone: string;
  is_default: boolean;
}

export interface AppSettings {
  id: string;
  header_url: string | null;
  sig_url: string | null;
  bank_name: string;
  bank_acc: string;
  bank_ifsc: string;
  bank_swift: string;
  gmail_enabled: boolean;
  gmail_labels: string[];
  gmail_sync_freq: number;
  gmail_last_sync: string | null;
  // Is an Intelligence PIN set? The PIN itself is only a bcrypt hash in the database,
  // checked by check_intel_pin / set by set_intel_pin (2026-12-04); never sent to the browser.
  has_intel_pin?: boolean;
  sheets_webhook_url?: string;
  sheets_drive_folder_id?: string;
  signatory_name?: string;
  signatory_title?: string;
  signatory_phone?: string;
  // Per-lane TAT in days (legacy). Superseded by pipeline_tat_h.
  pipeline_tat?: Partial<Record<BoardLane, number>>;
  // Per-lane TAT in HOURS, editable in Settings. Falls back to pipeline_tat
  // (×24) then DEFAULT_STAGE_TAT_H.
  pipeline_tat_h?: Partial<Record<BoardLane, number>>;
  // Which role owns each board lane. Drives the per-doer stage workload on the
  // Doer KPI page. Missing lanes fall back to DEFAULT_STAGE_ROLE.
  pipeline_roles?: Partial<Record<BoardLane, DoerRole>>;
}
