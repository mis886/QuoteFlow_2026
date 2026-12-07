import React, { useEffect, useState } from 'react';
import { useAppStore, useVisibleData } from '../store';
import { supabase } from '../lib/supabase';
import { responseSamples, slaSummary } from '../lib/sla';
import { formatINR } from '../lib/utils';
import { Button } from '../components/ui';
import { useNavigate } from 'react-router-dom';
import { PieChart, ArrowRight, Download, Link as LinkIcon, Clock, Map, Layers, Mail, Server, Database, Code, ShieldCheck } from 'lucide-react';

export function Blueprint() {
  const { canSeeEnqQuote, canSeeDashboards } = useAppStore();
  const data = useVisibleData();
  const navigate = useNavigate();

  const totalEnq = data.enquiries.length;
  const totalQt = data.quotes.length;
  const totalOrd = data.orders.length;
  const totalCust = data.customers.length;
  
  const totalLI = data.enquiries.reduce((a, e) => a + e.items.length, 0);
  
  const pipeline = data.quotes.filter(q => q.status === 'Sent').reduce((a, q) => {
    return a + q.items.reduce((s, i) => s + i.total + (i.total * i.gst / 100), 0);
  }, 0);

  // SLA Compliance = enquiry → quotation response time vs the urgency target —
  // the shared calculation in lib/sla.ts (same numbers as Analytics).
  const { met: slaMet, total: slaTotal, rate: slaRate } = slaSummary(responseSamples(data.enquiries, data.quotes));

  // dispatchEntries and tickets ARE both exposed in useAppStore()'s central
  // `data` (fetched in the same initial load as enquiries/quotes/orders — see
  // src/store/index.tsx), unlike samples/product_catalog, so these get real
  // live counts, same convention as totalEnq/totalQt/totalOrd/totalCust above.
  const totalDispatch = data.dispatchEntries.length;
  const deliveryDispatch = data.dispatchEntries.filter(d => d.fulfillmentType === 'delivery').length;
  const selfPickupDispatch = data.dispatchEntries.filter(d => d.fulfillmentType === 'self_pickup').length;
  const totalTickets = data.tickets.length;
  const openTickets = data.tickets.filter(t => t.status === 'Open').length;

  // Live row counts for the Data Schema tables that are NOT in useAppStore()'s central
  // `data`. One head-only count query per table (no rows downloaded), all in parallel.
  // null = show "—" (still loading, or the count failed).
  // Not counted (always "—"): the FMS_* tables — RLS lets only the `fms` edge function
  // read them, so a browser count would wrongly say 0. The Tally tables are readable only
  // by DASHBOARD_EMAILS (RLS), so they're counted only for those logins (canSeeDashboards).
  const [liveCounts, setLiveCounts] = useState<Record<string, number | null>>({});
  const [countsLoaded, setCountsLoaded] = useState(false);
  useEffect(() => {
    let alive = true;
    const tables = ['followups', 'samples', 'sample_products', 'product_catalog', 'activity_log', 'stock_lots', 'stock_movements', 'dispatch_steps',
      'app_settings', 'packing_types', 'coa_document', 'sample_status_history', 'po_submissions',
      ...(canSeeDashboards ? ['tally_sales', 'customer_name_map', 'product_name_map', 'tally_sync_log'] : [])];
    // app_settings: signed-in users can't read its intel_pin_bcrypt column (2026-12-07 lock),
    // so `select *` is refused there — count by id only. Every other table here is fully readable.
    const countColumn = (table: string) => (table === 'app_settings' ? 'id' : '*');
    Promise.all(tables.map(async table => {
      try {
        const { count, error } = await supabase.from(table).select(countColumn(table), { count: 'exact', head: true });
        return [table, error || count == null ? null : count] as const;
      } catch { return [table, null] as const; }
    })).then(results => { if (alive) { setLiveCounts(Object.fromEntries(results)); setCountsLoaded(true); } });
    return () => { alive = false; };
  }, [canSeeDashboards]);
  const liveCount = (table: string): number | null => liveCounts[table] ?? null;

  // Module Registry as of Nov 30, 2026 (December work such as the Bhiwandi godown is left
  // out, like the rest of the page). Titles = the Nov 30 sidebar names. Each card is a short
  // `base` (what the module is now) plus one [month, text] note per month of changes, shown
  // like the timeline. `records` reuses counts already loaded: the central `data`, or
  // liveCount() from the Data Schema's head-only queries — never a new query. cnt() shows
  // "—" while those are loading or when this login can't count them.
  // Singular when the count is exactly 1 ("1 unit", "1 open"); `many` defaults to `one` for labels that
  // don't change ("delivery", "open").
  const plural = (n: number | null, one: string, many: string = one) => n === 1 ? one : many;
  const cnt = (n: number | null, one: string, many: string = one) => `${n == null ? '—' : n.toLocaleString('en-IN')} ${plural(n, one, many)}`;
  const modules: { id: string; name: string; icon: string; status: string; progress: number; base: string; notes: [string, string][]; entities: string; records: string; color: string; bg: string }[] = [
    { id: 'M01', name: 'Enquiries', icon: '📥', status: 'Live', progress: 100,
      base: "Formerly Enquiry Register. Multi-line-item enquiry logging with auto-numbering, SLA timer, urgency levels, source tracking, creator email tracking and inline item expansion. Line items: Product Name, No of Barrels, Packing, Total QTY, Packing Type. Authorized Signatory panel (replaces Assigned To). Customer Tier badge.",
      notes: [
        ['September', "new Not Qualified status/tab (alongside Won/Lost/Parked), Notes from Management field in Customer & Contact, Enquiry Documents and Technical Drawings upload sections removed, register list slimmed (Source, Product Name and Urgency columns hidden), per-module Entry Date filter, strict one-quote-per-enquiry rule."],
        ['October', "Notes from Management now carry from Enquiry to Quote to Order, and ENQ No. and Age share one line."],
        ['November', "Product Name is a strict pick from the product master list with HSN auto-fill, a Billing Name column and an optional Description per line were added, and Enquiries are hidden from mum@ and accounts@."],
      ],
      entities: 'ENQUIRIES, LINE_ITEMS', records: cnt(canSeeEnqQuote ? totalEnq : null, 'enquiry', 'enquiries') + ' · ' + cnt(canSeeEnqQuote ? totalLI : null, 'line item', 'line items'), color: 'text-red-mrt border-red-mrt', bg: 'bg-red-mrt' },
    { id: 'M02', name: 'Quotations', icon: '📄', status: 'Live', progress: 100,
      base: "Formerly Quotation Engine. One-click ENQ→Quote conversion; items auto-populate. Billing Name product search with HSN auto-fill. Insurance (0.15%), GST, Grand Total rounding. PDF/DOCX downloads with a hardcoded company header. Sent through Gmail with dynamic CC and signatory. Negotiation Rounds — per-line-item revised price/discount with full line-item detail (HSN/packing/GST), a dedicated Negotiation follow-up stage, included in PDF/DOCX exports. Customer Tier badge + snapshot.",
      notes: [
        ['September', "one quote per enquiry enforced by a unique index (duplicates HTP-2026-598/747 cleaned up), Create New Anyway removed from duplicate warnings, Notes from Management field, real Incoterms value on documents instead of a hardcoded Ex Godown Bhiwandi, Value (excl. GST) column hidden from the register."],
        ['October', "the Items column was removed and Quote No. and ENQ Ref sit on one line."],
        ['November', "the quotation email now carries the full quotation as an HTML body (no PDF) with COA/GC attachments, products come from the master list with Billing Name and HSN, a Description column prints on the PDF/DOCX/email, and Quotations are hidden from mum@ and accounts@."],
      ],
      entities: 'QUOTES, QUOTE_ITEMS', records: canSeeEnqQuote ? cnt(totalQt, 'quote', 'quotes') + ' · ' + formatINR(Math.round(pipeline)) + ' pipeline' : cnt(null, 'quote', 'quotes'), color: 'text-sQ border-sQ', bg: 'bg-sQ' },
    { id: 'M03', name: 'Orders', icon: '📦', status: 'Live', progress: 100,
      base: "Formerly Order Management. Convert Won quotes to orders. Insurance and GST calculations match the quotation; Order Value rounded. PO number tracking, pro-forma invoice, delivery scheduling. Payment Terms prefilled from the source quotation; Advance/100% Advance terms require Accounts to confirm payment before Order Confirmed and gate PI generation.",
      notes: [
        ['June', "Taxes & Charges (Freight/P&F/TDS/TCS) simplified and fully built."],
        ['September', "Received Amount field (advance deducted after GST/Insurance, full breakdown with Balance Due in PDF/DOCX/email), Won/Lost manually selectable, one root order per quote, search by Quote Ref, adjustment lines and attachments no longer dropped on save, green Order Pending for Dispatch button (sales@/mis@/shishir@) that hands a confirmed order to Dispatch with an SO number and then locks its status."],
        ['October', "order details are frozen into a dispatch snapshot when sent to Dispatch, partial-dispatch numbers are protected by an edit lock, Punched At shows date and time, and the Items and Schedule Date columns were removed."],
        ['November', "Direct Transporter and Warehouse Transfer fulfilment types, orders auto-marked Delivered when their whole dispatch is finished (and back to Order Confirmed if barrels become pending again), Complete button removed with manual Delivered for mis@/shishir@ only, mum@/accounts@ view-only with a VIEW button while everyone else can edit and upload Docs, and a Description column on the PI."],
      ],
      entities: 'ORDERS, ORDER_ITEMS', records: cnt(totalOrd, 'order', 'orders'), color: 'text-sW border-sW', bg: 'bg-sW' },
    { id: 'M04', name: 'Customers', icon: '👤', status: 'Live', progress: 100,
      base: "Formerly Customer Master (still the name of the main customer list). Single source of truth — GSTIN, Incoterms, currency, payment terms, segment. Auto-populates all downstream forms. created_by/modified_by tracking. Restricted delete (mis@/shishir@ only). Case-insensitive, ranked search — matches contact name/email too.",
      notes: [
        ['September', "Internal Notes renamed Notes from Management; new Customer Lead section (small/not-qualified buyers, admin delete, Lost orders excluded from the 1 lakh total) with a Promote to Customer Master flow that opens the customer form and moves the lead only on Save."],
        ['October', "multi-site removed so each branch is its own customer, Customer Lead source tracking with one-step Promote and an MIS-only Merge that fills missing details, the 1 lakh promote threshold removed, up to 5 contact persons, the same GSTIN allowed for a different unit, and per-customer required dispatch documents (Invoice, LR, Eway Bill, COA, Supplier Portal)."],
        ['November', "one valid email per box with every To/CC checked before sending; a duplicate email is now a warning, not a block."],
      ],
      entities: 'CUSTOMERS', records: cnt(totalCust, 'customer', 'customers'), color: 'text-sN border-sN', bg: 'bg-sN' },
    { id: 'M05', name: 'Analytics', icon: '📊', status: 'Live', progress: 100,
      base: "Formerly Analytics Engine. 5 KPI cards (Avg E2Q Time, SLA Compliance, Win Rate, Total Line Items, Total Pipeline) and 4 chart panels: E2Q time by customer, conversion funnel (Enquiries → Quoted → Won → Ordered), enquiry sources, and SLA compliance by urgency. All computed live.",
      notes: [
        ['November', "hidden from mum@ and accounts@."],
      ],
      entities: 'Computed from all modules', records: '5 KPI cards · 4 chart panels', color: 'text-sR border-sR', bg: 'bg-sR' },
    { id: 'M06', name: 'PDF Generator', icon: '🖨️', status: 'Live', progress: 100,
      base: "Hardcoded company header (no letterhead image). Auto-populated from quote data. Quotation line-item table with a dynamic INR/USD Rates column. DOCX download also supported for the Quotation and PI.",
      notes: [
        ['November', "the quotation email body reuses the same document helpers, the Order PI and Quotation print a Description column (the quotation table is now 10 columns), and Delivery Orders download as JPEG instead of DOCX."],
      ],
      entities: 'QUOTE_PDF_TEMPLATES', records: 'Hardcoded header · PDF + DOCX · DO JPEG', color: 'text-[#EA580C] border-[#EA580C]', bg: 'bg-[#EA580C]' },
    { id: 'M07', name: 'Settings', icon: '⚙️', status: 'Live', progress: 100,
      base: "Formerly App Settings. Tabs: Units & Bank (company units with GSTIN, address, default signatory, a signature image and bank accounts — the chosen unit + bank print on the Quotation and PI), Signatories (authorised signatories and the default PDF signatory), Product Catalog (the product master list), Pipeline TAT (days + hours and an owner role per Follow-Ups board lane), Team Roster (doers and roles for Doer KPI), Gmail Integration, Intelligence (the Customer Intel PIN, which also guards Team Roster, Pipeline TAT and Integrations), Integrations (Google Sheets export) and Pricing Mechanism (a coming-soon placeholder). Plus a Replay App Tour button.",
      notes: [
        ['Note', "Units & Bank still has a letterhead upload, but the PDFs don't use it: the header is hardcoded (M06)."],
        ['December (in progress)', "Save Settings works again (Dec 4): app_settings got the columns it was missing (Pipeline TAT lane owners, Gmail auto-import, Google Sheets URL / Drive folder), which used to make every save fail. Gmail auto-import and the Sheets export stay off by default. The Intelligence PIN has its own Set / Remove buttons, is stored only as a secure hash in the database, and only mis@ / shishir@ / anil@ can change it."],
      ],
      entities: 'APP_SETTINGS, COMPANY_UNITS, BANK_ACCOUNTS, AUTHORIZED_SIGNATORIES, TEAM_ROSTER', records: `${cnt(data.units.length, 'unit', 'units')} · ${cnt(data.bankAccounts.length, 'bank account', 'bank accounts')} · ${cnt(data.signatories.length, 'signatory', 'signatories')} · ${cnt(data.roster.length, 'on roster')}`, color: 'text-sW border-sW', bg: 'bg-sW' },
    { id: 'M08', name: 'Follow-Ups', icon: '📞', status: 'Live', progress: 100,
      base: "Formerly Follow-Up CRM. Queue view: a split-panel Command Centre for quote follow-ups — log activity, schedule next steps and track overdue responses. Board view: every quote in its pipeline lane, coloured against the lane TAT set in Settings → Pipeline TAT.",
      notes: [
        ['July', "new Negotiation stage (explicit, not auto-advanced; own quick-action chips and 7-day TAT), tied to Quotation Negotiation Rounds."],
        ['November', "hidden from mum@ and accounts@."],
      ],
      entities: 'FOLLOWUPS', records: cnt(liveCount('followups'), 'follow-up', 'follow-ups'), color: 'text-sW border-sW', bg: 'bg-sW' },
    { id: 'M09', name: 'Sampling', icon: '🧪', status: 'Live', progress: 100,
      base: "Formerly Sampling Module. Sample tracker and log form, linked to the ENQ / Quote ref: multi-product samples per record, POD/COA/Lot No file uploads, a single-status lifecycle (pending → dispatched → delivered → approved/rejected) driving tab membership, tracking number + Sent By autocomplete, and a standardized Email Sample Dispatch template.",
      notes: [
        ['June', "built from scratch in late June (tracker + log form)."],
        ['July', "expanded with POD/COA/Lot No file uploads, the single-status lifecycle, multi-product samples, tracking number + Sent By autocomplete and the Email Sample Dispatch template."],
        ['September', "Pending/Dispatched restored in the Edit Status dropdown, and a sample status history log so the Dashboard Daily Snapshot shows true point-in-time sample counts."],
        ['October', "thick scrollbar on the list."],
        ['November', "saved product names re-mapped to the product master list, and each sample now shows in exactly one status tab."],
      ],
      entities: 'SAMPLES, SAMPLE_PRODUCTS', records: cnt(liveCount('samples'), 'sample', 'samples') + ' · ' + cnt(liveCount('sample_products'), 'sample product', 'sample products'), color: 'text-[#0D9488] border-[#0D9488]', bg: 'bg-[#0D9488]' },
    { id: 'M10', name: 'Dispatch', icon: '🚚', status: 'Live', progress: 100,
      base: "Formerly Dispatch Control. Every order sent from Orders (with its SO number) runs through 11 steps, in rounds for partial dispatches, on a List view filtered by Delivery / Self Pickup / Direct Transporter / Warehouse Transfer. After pickup (Step 7) the drawer's Create Dispatch Entry button opens the full-page entry form, auto-filled with Customer & Contact, Delivery Terms and the lines still left to dispatch; an order can have several entries and keeps its Order No. and SO No. Each entry's line items, Insurance and Value are its own snapshot, independent of the order's confirmed totals. Click-to-expand line items with a Sub-Total/GST/Grand summary. Admin-only delete.",
      notes: [
        ['August', "launched with one manually created entry per order (a full-page '+ New Dispatch Entry' flow, moved off a modal) and partial dispatches that split the order, hidden once fully dispatched by a one-way dispatch_finalized flag — both replaced in September. The original stage-checklist (Progress / Next Action Due columns) was removed because no working 'Mark Done' was ever wired up, which left every entry stuck at 0% and falsely Overdue."],
        ['September', "reworked into a tabbed flow (Order Pending for Dispatch with auto SO-YYYY-NNN numbers, Dispatched, Email Sent, each split Delivery/Self Pickup); Dispatch to Sent with a Documents Attachment card (multi-file Invoice/Eway Bill, LR, COA), manual Invoice Number, Email to Client with multiple To/CC recipients; partial dispatch keeps the same Order No. and SO No.; Bhiwandi login made view-only except LR upload; Created/Updated By tracking; and on Sep 30 a read-only Dispatch Board (Table/Board switch, 11 step columns, step 1-7 buttons, hold/resume, rounds, TAT timers, detail drawer, admin Undo last step)."],
        ['October', "Step 6 opens the DO form as a full page and completes on the DO email; on Oct 19 the board became a List view (step tiles, progress dots, actions in a drawer) with Ordered/Dispatched/Remaining, Partially Dispatched and Delivered tabs; Steps 8 to 10 became manual with prerequisites (invoice no., LR, email), customers' required documents block Save, deleting an entry restarts its round and removes its DOs with stock put back, and a new Step 9 Send Invoice to Bhiwandi made it 11 steps."],
        ['November', "Undo of Step 6 deletes the round's DOs, Step 11 Send through WhatsApp, Direct Delivery (skips Step 7, LR optional), Direct Transporter and Warehouse Transfer types, Step 9 skipped for Wada DOs, order-card Delete removes an order from Dispatch, auto-Delivered orders, and an editable Notes from Management box in the drawer."],
      ],
      entities: 'DISPATCH_ENTRIES', records: cnt(totalDispatch, 'dispatch entry', 'dispatch entries') + ' · ' + cnt(deliveryDispatch, 'delivery') + ' · ' + cnt(selfPickupDispatch, 'self pickup'), color: 'text-[#4F46E5] border-[#4F46E5]', bg: 'bg-[#4F46E5]' },
    { id: 'M11', name: 'Tickets', icon: '🎫', status: 'Live', progress: 100,
      base: "Internal issue-tracking for staff to report problems with any module (Enquiry/Quotation/Order/Dispatch/Customer/Sampling/Other). Same /tickets route for everyone: a split-panel Raise a Ticket view (form + My Tickets) for regular staff, or the full Ticket Resolver register — sortable columns, status tabs (All/Open/In Progress/Resolved/Closed), free-text search — for admins, gated by email (ADMIN_EMAILS), independent of the doer identity used for KPI attribution. Optional attachment (PDF/JPEG/PNG/WEBP) with inline image preview and download in the slide-in Detail Panel. Resolution workflow: a resolution note, with resolvedBy stamped when a ticket is resolved.",
      notes: [
        ['August', "launched with a status dropdown and a Mark Resolved action."],
        ['November', "an owner-edit feature was added and removed the same day, so ticket content is never editable; status moves by one-click buttons in strict order (Open, In Progress, Resolved, Closed), the resolution note is optional, and the All tab is first with Open as the default."],
      ],
      entities: 'TICKETS', records: cnt(totalTickets, 'ticket', 'tickets') + ' · ' + cnt(openTickets, 'open'), color: 'text-[#DB2777] border-[#DB2777]', bg: 'bg-[#DB2777]' },
    { id: 'M12', name: 'History', icon: '📜', status: 'Live', progress: 100,
      base: "Formerly History Log. System-wide audit trail of every insert/update/delete performed through the app, written by application code (a shared logActivity() helper) rather than DB triggers — modeled directly on the WADA / Himalaya Terpene Quality & Lab System's own activity_log table. Hard-scoped to an allowlist of CRM modules (Enquiries, Quotations, Orders, Customers, Follow-Ups, Sampling, plus Signatories/Team Roster/Company Units/Bank Accounts, Dispatch Board step clicks and Stock Movements DO emails); the separate FMS workspace (formerly /production) is deliberately excluded. Server-side paginated (50/page) with Module and Staff filters, a From/To date range, and a debounced search across Customer Name and Module No. (e.g. 'ORD-2026-476'). Expandable row shows a field-by-field Old→New diff for updates, or a full-row snapshot for inserts/deletes.",
      notes: [
        ['September', "Record column split into Customer Name and Module No., both searchable; from Sep 30 Dispatch Board step clicks are logged."],
        ['October', "Outward DO Email to Client sends are logged under Stock Movements."],
        ['November', "Enquiry, Quotation and Follow-Up history hidden from mum@ and accounts@."],
      ],
      entities: 'ACTIVITY_LOG', records: cnt(liveCount('activity_log'), 'log entry', 'log entries'), color: 'text-[#475569] border-[#475569]', bg: 'bg-[#475569]' },
    { id: 'M13', name: 'Stock Register', icon: '🏷️', status: 'Live', progress: 100,
      base: "Lot-wise raw-material stock ledger by godown (Hariom / Reliable / Swastik / Balaji): Lot No, Factory Lot Number, Product Code/Name, Inward Date, Sample Off, COA (clickable PDFs from Supabase Storage), Opening Stock, per-godown barrel counts, Packing, MOU, Packing Type, Total Quantity, Make and Remark. Quantities are read-only — stock only changes through Stock Movements (Inward adds/updates a lot, Outward reduces it, a lot is removed when it reaches zero).",
      notes: [
        ['September', "migrated on Sep 1 from the Stock Lot Godown Wise tab of the HIMALAYA STOCK SUMMARY sheet and made read-only on Sep 5; legacy WADA/WADA-HE/HE columns dropped, S.No. computed Sheets-style, sticky headers, centred cells, and a re-sync with the sheet on Sep 10."],
        ['October', "on Oct 6 Stockbook was renamed Stock Summary, then became Stock Register with two tabs, Stock Summary (the lot ledger) and Stock Book (inward entries); old /stock-summary links redirect, and stock can no longer go below zero."],
        ['November', "COA-missing cards with an add-COA popup (admins can replace or remove a COA), warehouse filter pills with a totals row, COA not required for Tops/Residue, and a Download CSV button."],
      ],
      entities: 'STOCK_LOTS', records: cnt(liveCount('stock_lots'), 'lot', 'lots'), color: 'text-[#B45309] border-[#B45309]', bg: 'bg-[#B45309]' },
    { id: 'M14', name: 'Stock Movements', icon: '🔄', status: 'Live', progress: 100,
      base: "Inward, Outward (Delivery Orders) and Finished Lots tabs. Inward: full-page New Inward form (Inward Date, Warehouse, Product Name with auto Product Code, No of Barrels x Packing = auto Total Quantity, MOU, Packing Type, Factory Lot Number, Sample Off Yes/No, COA picker) that creates or updates the lot. Outward: Delivery Order form auto-filled from the lot, warehouse-prefixed unique DO Numbers, Party Name from customers with Transporter and Fulfilment Type auto-filled, and Email to Client with warehouse-specific pickup details.",
      notes: [
        ['September', "replaced the Stock Inward Google Form on Sep 3; Billing Name from the product catalog; Delivery Order PDF/DOCX matching the pre-printed pad (godown address, rubber-stamp terms, DISPATCH signatory); Finished Lots tab added Sep 12; Edit/Delete with labelled buttons, edits on full pages, latest-editor name shown on each row."],
        ['October', "Outward got Saved / Email Sent tabs, the DO form takes packing, type and MOU from the lot (only barrels editable), saves the order's Billing Name and links to the order and dispatch round, and never takes more stock than a warehouse has."],
        ['November', "one DO with many product lines (several lots per order line), DO numbers continue each warehouse's manual sequence, a Wada no-stock warehouse with W- numbers, one Outward row per DO, JPEG download and JPEG-only email, Direct Transporter and Warehouse Transfer types, and a lot picker that searches by Product Name."],
      ],
      entities: 'STOCK_MOVEMENTS', records: cnt(liveCount('stock_movements'), 'movement', 'movements'), color: 'text-[#0369A1] border-[#0369A1]', bg: 'bg-[#0369A1]' },
    { id: 'M15', name: 'FMS Workspace', icon: '🗂️', status: 'Live', progress: 100,
      base: "Its own workspace (route /fms, reached from the FMS pill in the topbar) with its own layout and sidebar: workflows (steps with what/how, TAT and owner), workflow runs, one-off and recurring tasks, a coordinator view, team and person pages, a weekly MIS score with green/amber limits, and admin pages for people and work-hour/holiday settings. People open FMS with their EnqBoss login — there is no separate PIN.",
      notes: [
        ['November', "replaced the unused Production workspace on Nov 13."],
      ],
      // FMS tables are readable only by the `fms` edge function (see the Data Schema).
      entities: 'FMS_USERS, FMS_WORKFLOWS, FMS_TASKS', records: '— (FMS data not countable here)', color: 'text-[#7C3AED] border-[#7C3AED]', bg: 'bg-[#7C3AED]' },
    { id: 'M16', name: 'Product Master List', icon: '📚', status: 'Live', progress: 100,
      base: "product_catalog is the one master product list, edited in Settings → Product Catalog. Product Name in Enquiry, Quotation and Order is a strict pick from it, with HSN auto-filled.",
      notes: [
        ['November', "became the master list on Nov 14; old saved names were re-mapped to the list and Grade/Spec were removed; strict again from Nov 19, when a Billing Name column was added to line items with HSN taken from it."],
      ],
      entities: 'PRODUCT_CATALOG', records: cnt(liveCount('product_catalog'), 'product', 'products'), color: 'text-[#65A30D] border-[#65A30D]', bg: 'bg-[#65A30D]' },
    { id: 'M17', name: 'Customer Intel', icon: '🧠', status: 'Live', progress: 100,
      base: "The Customer Intel Board, behind the PIN set in Settings → Intelligence. Three views: By Customer (Customer Master ranked by pipeline, win rate or enquiries, with KPIs, a conversion funnel and 6-month revenue; leads left out), By Product and All Quotations.",
      notes: [
        ['November', "new By Product view (Nov 28), built from Tally sales data and replacing the Product_Dashboard Google Sheet: pick a product to see every customer who buys it, with kg per financial year, buying pattern and status days. Tally company and product names are matched through name map tables. mum@ and accounts@ see only By Customer, with Won Revenue and GSTIN."],
      ],
      // tally_sales is readable only by DASHBOARD_EMAILS logins, so others see "—".
      entities: 'TALLY_SALES, CUSTOMER_NAME_MAP, PRODUCT_NAME_MAP', records: cnt(liveCount('tally_sales'), 'Tally sales row', 'Tally sales rows'), color: 'text-[#0F766E] border-[#0F766E]', bg: 'bg-[#0F766E]' },
    { id: 'M18', name: 'Dashboard', icon: '🏠', status: 'Live', progress: 100,
      base: "The home page. Overview tab: 5 KPI cards (Avg E2Q Time, Open Pipeline, Q→O Conversion, Quotes Sent, Quote Value), Needs Attention, Open Quote Value by Customer, Recent Enquiries and Recent Quotations, and the sales pipeline funnel. This Week tab: open enquiries, quotes pending PO and orders processing, the week's activity feed, and follow-ups due / overdue enquiries / quotes awaiting decision / orders due lists. Calendar tab: a week of follow-ups due, overdue enquiries, order deliveries and quotes awaiting PO. Today tab: the Daily Snapshot.",
      notes: [
        ['September', "Today tab with the Daily Snapshot (a date picker instead of vs-yesterday) and point-in-time Sampling status counts."],
        ['November', "the Overview tab and all enquiry/quote content hidden for mum@ and accounts@, who open on This Week."],
      ],
      entities: 'Computed from ENQUIRIES, QUOTES, ORDERS, FOLLOWUPS', records: 'Overview · This Week · Calendar · Today', color: 'text-[#2563EB] border-[#2563EB]', bg: 'bg-[#2563EB]' },
    { id: 'M19', name: 'Doer KPI', icon: '🎯', status: 'Live', progress: 100,
      base: "Per-person scorecards for the active doers on Settings → Team Roster (shared logins excluded), for the last 30 days against the 30 days before. Each role (Data Entry, Rate Entry, Sales Coord, Negotiation, PI Sender, Technical, Admin, Other) has its own main and secondary metric, and scored roles get a weighted composite. Team pulse strip (team volume, avg on-time, due next 7 days, avg win rate), Individual Performance cards with warning flags, a trend chart, a bulk-log side panel for due items, and a detail page per doer with their work history.",
      notes: [
        ['August', "full attribution audit across every role — live roster lookup, mis@ and shared logins excluded, and several roles' cards/deals no longer silently miscounted (PI Sender is no longer a copy of Data Entry)."],
        ['November', "mum@ and accounts@ see only an orders-per-person table."],
      ],
      entities: 'TEAM_ROSTER + computed from ENQUIRIES, QUOTES, FOLLOWUPS, ORDERS', records: cnt(data.roster.filter(m => m.active).length, 'active on Team Roster'), color: 'text-[#C026D3] border-[#C026D3]', bg: 'bg-[#C026D3]' },
    { id: 'M20', name: 'System Plan', icon: '🧭', status: 'Live', progress: 100,
      base: "This page (route /blueprint): KPI strip, implementation timeline by month, the Enter Once, Use Everywhere flow, this Module Registry, the Data Schema with live row counts, Integration Map, Phased Build Roadmap, functional requirements per module and the tech stack. Export System Plan prints it.",
      notes: [
        ['August', "month-by-week build history accordion added to the roadmap."],
        ['December (in progress)', "brought up to date through November, with live record counts, real column names and a corrected Integration Map."],
      ],
      entities: 'Computed from all modules', records: 'Timeline · Registry · Schema · Integrations · Roadmap', color: 'text-[#57534E] border-[#57534E]', bg: 'bg-[#57534E]' },
  ];

  // Detailed V3 Functional Requirements — audited against the code on Dec 4, 2026. Tile names =
  // sidebar names where the module has one. "(Dec)" marks what changed after Nov 30.
  const requirementsByModule = [
    { module: 'App Shell', status: '✅ Live', features: ['Dark Sidebar with Nav Groups', 'White logo area', 'Red left-border active state', 'Nav badges (Counts)', 'Topbar breadcrumb', 'Global Search Engine', 'User avatar & Logout', 'Slide-in Detail Panels', "New-version Reload bar (Nov)", "On-screen times in 12-hour AM/PM format (Oct)", "Thick, easy-to-grab scrollbars on the main lists (Oct)", "All tables load past Supabase's 1000-row limit (Nov)", "Enquiries, Quotations, Follow-Ups and Analytics hidden from mum@ / accounts@ (Nov)", "Breadcrumb shows the real page name on every route (Dec)", "Own browser tab title per page (Dec)", "Mobile layout: sidebar drawer + phone topbar (Dec)" ] },
    { module: 'Dashboard', status: '✅ Live', features: ['5 Live KPI Cards', 'Needs Attention (Age ≥4h)', 'Recent Enquiries Panel', "This Week tab: open enquiries, quotes pending PO, orders processing, the week's activity", "Calendar tab: follow-ups due, overdue enquiries, order deliveries, quotes awaiting PO", 'KPI Click-to-Navigate', "Today tab with Daily Snapshot (date picker instead of vs-yesterday, point-in-time Sampling status counts)", "Enquiry/quote content hidden for mum@ / accounts@ (Nov)", "Mobile layout (Dec)" ] },
    { module: 'Enquiries', status: '✅ Live', features: ['Status Tab Filter Bar', 'Source and Urgency filter dropdowns', 'Age Pulse Animation', 'Activity Timeline', 'ENQ→Quote Conversion', 'Creator Email Tracking (created_by saved and shown on list)', 'Role-based Delete (mis@ and shishir@ only)', 'Searchable Packing Type field', 'Authorized Signatory panel (replaces Assigned To)', 'Customer Tier badge', "Not Qualified status/tab", "Notes from Management field", "Documents/Technical Drawings upload sections removed", "Leaner register (Source/Product Name/Urgency columns hidden)", "Single-day Entry Date filter (replaces shared All Time picker)", "Notes from Management carried to Quote and Order (Oct)", "ENQ No. and Age on one line (Oct)", "Strict Product Name from the master list + HSN auto-fill (Nov)", "Billing Name column (Nov)", "Optional line Description (Nov)", "Mobile layout for the list and New Enquiry form (Dec)" ] },
    { module: 'Quotations', status: '✅ Live', features: ['Line Items Total Box', 'Live GST/Grand Total math', 'PDF Generation (jsPDF)', 'Sent through the Gmail API as the signed-in user', 'Draft / Sent / Won / Lost / Parked statuses', 'Insurance 0.15% row', 'Grand Total rounding', 'HTP- prefix quote refs', 'INR/USD currency only', 'Default CC shishir@ + anil@ (sales@ + anil@ when sent by sales@)', 'Hardcoded company header in PDF/DOCX', 'Dynamic signatory in email', 'Negotiation Rounds (per-line-item price/discount, own follow-up stage, in PDF/DOCX)', 'Customer Tier badge + snapshot', 'Camphor powder/isoborneol flakes + delivery term in letterhead/T&C', "One quote per enquiry (unique index, no Create New Anyway)", "Notes from Management field", "Real Incoterms value on PDF/DOCX (no hardcoded Ex Godown Bhiwandi)", "Items column removed; Quote No. + ENQ Ref on one line (Oct)", "Quotation email as HTML body, no PDF, COA/GC attachments (Nov)", "Description column on PDF/DOCX/email (Nov)", "Billing Name column + master-list products with HSN auto-fill (Nov)", "Emails sent through the gmail edge function; Google secret kept on the server (Dec)", "Mobile layout for the list (Dec)" ] },
    { module: 'Orders', status: '✅ Live', features: ['Won Quote → Order, pre-filled from the quote', 'Qty and rates editable per PO', 'PO Number/Date tracking', 'Pro-forma Invoice Gen', 'Insurance + GST matching quotation logic', 'Order Value rounded', 'Taxes & Charges (Freight/P&F/TDS/TCS) fully built', 'Payment Terms field (prefilled from quotation)', 'Order Confirmed status', 'PO upload now actually persists (Storage bucket fix)', "Received Amount with Balance Due (advance deducted after tax) in screen/PDF/DOCX/email", "Won/Lost manually selectable", "One root order per quote, search by Quote Ref", "Adjustment lines + attachments persist on save", "Order Pending for Dispatch button (sales@/mis@/shishir@) sends to Dispatch with SO number, then locks status", "18 Days payment term", "Order details frozen into a dispatch snapshot when sent to Dispatch (Oct)", "Punched At with date and time; Items + Schedule Date columns removed (Oct)", "Direct Transporter + Warehouse Transfer fulfilment types (Nov)", "Auto-Delivered when the whole dispatch is done, back to Order Confirmed if pending again (Nov)", "Complete button removed; manual Delivered for mis@ / shishir@ only (Nov)", "mum@ / accounts@ view-only (VIEW button); Edit and Docs open for everyone else (Nov)", "Description column on the PI (Nov)", "Mobile layout for the list (Dec)" ] },
    { module: 'Customers', status: '✅ Live', features: ['Segment Dropdown Filters', 'Customer Code Auto-gen', 'PAN auto-extracted from GSTIN', '750 customers imported at launch', 'Case-insensitive search, ranks starts-with before contains, matches contact name/email', 'created_by/modified_by tracking', 'Restricted delete (mis@/shishir@ only)', 'Segment dropdown updated', "Notes from Management (renamed from Internal Notes)", "Customer Lead section with admin delete", "Promote to Customer Master flow (moves only on Save)", "Multi-site removed: each branch is a separate customer (Oct)", "Lead source tracking, one-step Promote, MIS-only Merge (Oct)", "Up to 5 contact persons (Oct)", "Same GSTIN allowed for a different unit (Oct)", "Required dispatch documents per customer (req_doc_*) (Oct)", "One valid email per box; duplicate email is a warning (Nov)", "Mobile layout for Customers, Leads and New Customer (Dec)" ] },
    { module: 'Analytics', status: '✅ Live', features: ['5 KPI cards (Avg E2Q Time, SLA Compliance, Win Rate, Total Line Items, Total Pipeline)', 'E2Q Horizontal Bar Chart', 'Conversion Funnel SVG', 'Sources Donut Chart', 'SLA Urgency Bar Chart', "Hidden from mum@ / accounts@ (Nov)", "Response time measured from quote creation, one shared calculation with Dashboard and System Plan (Dec)", "Mobile layout (Dec)"] },
    { module: 'Search', status: '✅ Live', features: ['Topbar global search input', 'Cross-module results dropdown — Customers, Enquiries, Quotations, Orders, Sampling', 'Starts-with-ranked, case/punctuation-insensitive matching (shared nameTier/normalizeSearchText helper)', 'Click a result to jump straight to that record', 'Per-page filtering still applies within whichever module you have open', "Enquiry/quote results hidden for mum@ / accounts@ (Nov)" ] },
    { module: 'Follow-Ups', status: '✅ Live', features: ['Split-Panel CRM Layout (Queue view)', 'Board view: quotes in pipeline lanes, coloured against Settings → Pipeline TAT', 'Activity Logging Timeline', 'Follow-up Scheduling logic', "Saved in the Supabase followups table (no live push — others' changes show after a reload)", 'Negotiation stage — explicit dropdown (not auto-advanced), own quick-action chips + 7-day TAT', "Hidden from mum@ / accounts@ (Nov)", "Mobile layout (Dec)"] },
    { module: 'Sampling', status: '✅ Live', features: ['POD/COA/Lot No file uploads (Supabase Storage)', 'Status lifecycle: pending → dispatched → delivered → approved/rejected', 'Multi-product samples per record (sample_products child table)', 'Standardized Email Sample Dispatch template', 'Sample tab on Enquiry/Quotation registers', 'Tracking number + Sent By autocomplete', "Sample status history log", "Pending/Dispatched restored in Edit Status dropdown", "Product names re-mapped to the master list (Nov)", "Each sample in exactly one status tab (Nov)", "Mobile layout for the list and New Sample form (Dec)" ] },
    { module: 'Dispatch', status: '✅ Live', features: ['List of orders sent to Dispatch, filtered by Delivery / Self Pickup / Direct Transporter / Warehouse Transfer', 'Full-page Dispatch Entry form (moved off a modal), opened from the drawer after pickup; an order can have several entries', 'Auto-populates Customer & Contact / Delivery Terms / the lines still left to dispatch', "Editable line items with their own Insurance + Value snapshot, independent of the order's confirmed totals", 'Partial dispatch runs in rounds on the same order (the August order-splitting was replaced in September)', "Click-to-expand line items with Sub-Total/GST/Grand summary, matching Orders Register's column richness", 'Admin-only delete', 'Dead stage-checklist system (Progress/Next Action Due, no working Mark Done) removed end-to-end', "Auto SO-YYYY-NNN numbers; partial dispatch keeps same Order No. + SO No.", "Dispatch Entry: Documents Attachment card (multi-file Invoice/Eway Bill, LR, COA) + manual Invoice Number", "Email to Client with multi To/CC chips, INV NO. subject, document category labels", "Created/Updated By (latest editor) on each row", "Step buttons, hold/resume, rounds, TAT timers, detail drawer, admin Undo last step (from the Sep 30 Dispatch Board)", "Step 6 opens the DO form as a full page, completes on the DO email (Oct)", "List view replaces the board: step tiles, progress dots, drawer actions (Oct 19)", "Ordered / Dispatched / Remaining, Partially Dispatched and Delivered tabs (Oct)", "Steps 8-10 manual with prerequisites: invoice no., LR, email (Oct)", "Customer required documents block Save (Oct)", "Delete entry restarts the round, removes DOs, restores stock (Oct)", "Step 9 Send Invoice to Bhiwandi, 11 steps in all (Oct 30)", "Punched At + PO No. columns; Table view removed (Oct)", "Undo Step 6 deletes the round's DOs (Nov)", "Step 11 Send through WhatsApp (docs_sent_via) (Nov)", "Direct Delivery, Direct Transporter, Warehouse Transfer (Nov)", "Step 9 skipped for Wada DOs (Nov)", "Order-card Delete removes an order from Dispatch (Nov)", "Editable Notes from Management in the drawer (Nov)", "bhiwandi@ now sees only the Bhiwandi module — it was view-only here except LR upload (Dec)", "Step tiles fill the full width; mobile layout (Dec)" ] },
    { module: 'Tickets', status: '✅ Live', features: ['Internal issue-tracking for Enquiry/Quotation/Order/Dispatch/Customer/Sampling/Other', 'Same /tickets route for everyone — Raise a Ticket split-panel for staff, Ticket Resolver register for admins (email-based, ADMIN_EMAILS)', 'Subject, Priority (Low/Medium/High), Description, optional attachment (PDF/JPEG/PNG/WEBP)', 'Ticket Resolver: sortable columns, status tabs (All/Open/In Progress/Resolved/Closed), free-text search', 'Slide-in Detail Panel: inline image preview + download for attachments, resolution note, resolvedBy stamped on resolve', "Ticket content never editable, by anyone (Nov)", "One-click status buttons in strict order Open → In Progress → Resolved → Closed (Nov)", "Resolution note optional (Nov)", "All tab first, default tab Open (Nov)", "Raise a Ticket form keeps an unsaved draft per login (Dec)", "Images in the note section, for the raiser and admins (Dec)", "Mobile layout (Dec)" ] },
    { module: 'History', status: '✅ Live', features: ["Append-only activity_log table, written by application code (logActivity()), modeled on the WADA/Lab System's own audit trail", 'Hard-scoped to CRM modules only — Enquiries/Quotations/Orders/Customers/Follow-Ups/Sampling plus Signatories/Team Roster/Company Units/Bank Accounts, Dispatch Board steps and Stock Movements DO emails; the FMS workspace (formerly /production) is excluded by design', 'Server-side paginated (50/page), with Module + Staff filters and a From/To date range', 'Debounced search across Customer Name and Module No. (e.g. "ORD-2026-476")', 'Expandable row: field-by-field Old→New diff for updates, full-row snapshot for inserts/deletes', "Record column split into Customer Name and Module No., both searchable", "Inward creates and edits logged under Stock Movements (Dec)", "Mobile layout (Dec)" ] },
    { module: 'Stock Register', status: '✅ Live', features: ["Lot-wise stock by godown (Hariom/Reliable/Swastik/Balaji)", "Imported from the Stock Lot Godown Wise sheet, re-synced Sep 10", "Read-only - changes only via Stock Movements", "Clickable COA PDFs from Supabase Storage", "Opening Stock column, computed S.No.", "Zero quantities shown as a dash; a fully used lot gets a Finish button that moves it to Finished Lots", "Sticky headers + floating scrollbars", "Renamed Stock Summary, then Stock Register with Stock Summary + Stock Book tabs (Oct 6)", "Stock can never go below zero (Oct)", "COA-missing cards, filter and add-COA popup; admin replace/remove (Nov)", "Warehouse filter pills + totals row (Nov)", "COA not required for Tops / Residue (Nov)", "Download CSV (Nov)", "Mobile layout (Dec)" ] },
    { module: 'Stock Movements', status: '✅ Live', features: ["Inward tab (replaces the Stock Inward Google Form)", "Auto Product Code and Total Quantity (No of Barrels x Packing)", "Sample Off + COA picker", "Outward Delivery Order auto-filled from the stock lot", "Unique warehouse-prefixed DO Numbers", "Delivery Order PDF matching the pre-printed pad", "Email to Client with Fulfilment Type based To/CC defaults", "Finished Lots tab", "Full-page edit for Inward and Outward, labelled Edit/Delete", "Outward Saved / Email Sent tabs (Oct)", "DO from the lot: only barrels editable, order Billing Name saved, linked to order + round (Oct)", "Never takes more stock than a warehouse has (Oct)", "One DO with many product lines; several lots per order line (Nov)", "DO numbers continue each warehouse's manual sequence (Nov)", "Wada no-stock warehouse with W- DO numbers (Nov)", "One Outward row per DO, 12 columns (Nov)", "DO JPEG download + JPEG-only email; DOCX dropped (Nov)", "Lot picker by Product Name, grouped by product (Nov)", "Wada DO emails go to wadafactory@ instead of bhiwandi@ (Dec)", "Editing an Inward's Lot No moves its DOs with it — no double deduction (Dec)", "An Inward can't be deleted while DOs take stock from its lot (Dec)", "Inward creates and edits in the History log (Dec)", "Mobile layout for the lists and New Inward form (Dec)" ] },
    { module: "Bhiwandi", status: '✅ Live', features: ["Godown outward steps per DO, 9 steps with TAT and a late-steps badge (Dec)", "Self Pickup / Delivery tabs; read-only on the DOs themselves (Dec)", "Undo, and remove a DO from the module (Dec)", "Vehicle number at Step 3; own Step 3 title for Self Pickup (Dec)", "Step 4/5 Not OK → Step 6 → re-check the Not OK step (Dec)", "Step 5 sticker + full barrel photos (Dec)", "LR upload at Step 9 (Dec)", "bhiwandi@ login sees only this module (Dec)"] },
    { module: "FMS Workspace", status: '✅ Live', features: ["Replaced the Production workspace (Nov 13); own layout and sidebar at /fms", "Runs through the fms edge function; only it can read the fms_* tables", "Workflows with steps (what / how / TAT / owner) and who may start them", "Workflow runs, one-off tasks and recurring task templates", "Coordinator view, team and person pages", "Weekly MIS score with green / amber limits", "Admin: people (they open FMS with their EnqBoss login, no separate PIN), work hours, lunch, weekly offs, holidays", "Mobile layout (Dec)"] },
    { module: "Product Master List", status: '✅ Live', features: ["product_catalog is the one master product list (Nov 14)", "Strict Product Name pick in Enquiry / Quotation / Order (Nov 19)", "HSN auto-filled from the list", "Old saved product names re-mapped to the list", "Grade / Spec removed from screens and outputs", "Billing Name column on line items (Nov 19)", "Plain Pine Oil and Para Menthane 90 / 80 added (Dec)", "An exact name match shows first in the dropdown (Dec)"] },
    { module: "Customer Intel", status: '✅ Live', features: ["PIN gate (Settings → Intelligence): no PIN = open; once set, the PIN is checked by the database, 5 wrong tries → 5-minute wait (Dec)", "By Customer: ranked by pipeline / win rate / enquiries, KPIs, conversion funnel, 6-month revenue", "All Quotations view", "By Product view from Tally sales (Nov 28), replaces the Product_Dashboard sheet", "Pick a product, see every customer who buys it", "kg per financial year, buying pattern and status days", "Tally names matched via customer / product name maps", "mum@ / accounts@: By Customer only (Nov)", "By Product renamed Product Dashboard; new Customer Dashboard; both mis@ only (Dec)", "Mobile layout (Dec)"] },
    { module: "Settings", status: '✅ Live', features: ["Units & Bank: company units, signature image, bank accounts", "Signatories + default PDF signatory", "Product Catalog (product master list)", "Pipeline TAT: days + hours and owner role per lane", "Team Roster (doers + roles)", "Intelligence PIN, also guarding Team Roster / Pipeline TAT / Integrations", "Replay App Tour", "Pricing Mechanism placeholder", "Save Settings works again — the missing app_settings columns were added; a failed save shows a plain message (Dec)", "Gmail auto-import and Google Sheets export saveable but off by default (Dec)", "Intelligence PIN: own Set / Remove buttons, mis@ / shishir@ / anil@ only, stored hashed, checked by the database (Dec)", "Doer passwords set only by mis@ / shishir@ / anil@, hashed in the database (Dec)"] },
    { module: "Doer KPI", status: '✅ Live', features: ["Scorecards per active Team Roster doer, last 30 days vs the 30 before", "Role-specific main + secondary metrics, weighted composite", "Team pulse: volume, on-time, due next 7 days, win rate", "Warning flags, trend chart, bulk-log panel", "Detail page per doer with work history", "Shared logins excluded (Aug)", "mum@ / accounts@: orders-per-person table only (Nov)", "Rate Entry speed uses the real quote creation time (Dec)", "Period ranges use IST calendar days (Dec)", "Mobile layout (Dec)"] },
    { module: "System Plan", status: '✅ Live', features: ["KPI strip and monthly implementation timeline", "Core Principle flow (real Enquiry → Delivery flow, Dec)", "Module Registry (sidebar names, month-by-month cards, live record counts — Dec)", "Data Schema (every table, live row counts — Dec)", "Integration Map and Phased Build Roadmap", "Functional requirements per module (audited, Dec)", "Export System Plan (print; renamed from Export Blueprint, Dec)"] },
  ];

  const schema: { table: string; cols: string[]; pk: string; fk: string; rows: number | null }[] = [
    // Column names below are the real Supabase columns. Line items are NOT separate tables:
    // they are an `items` JSON array on enquiries / quotes / orders (keys shown as stored).
    { table: 'ENQUIRIES', cols: ['id', 'recv', 'src', 'cust', 'customer_id', 'contact', 'email', 'contact_phone', 'urg', 'status', 'assigned', 'authorized_person', 'customer_tier', 'notes', 'management_notes', 'items', 'attachments', 'age_h', 'q_ref', 'doer', 'created_by'], pk: 'id', fk: 'customer_id → CUSTOMERS.customer_id / q_ref → QUOTES.id', rows: totalEnq },
    { table: 'ENQUIRIES.items (JSON)', cols: ['seq', 'desc', 'billingName', 'productDetail', 'hsn', 'qty', 'packing', 'packingType', 'uom', 'mat'], pk: 'seq (within the enquiry)', fk: 'stored inside ENQUIRIES', rows: totalLI },
    { table: 'QUOTES', cols: ['id', 'enq_ref', 'cust', 'customer_id', 'date', 'validity', 'status', 'inco', 'curr', 'pay', 'terms', 'contact', 'email', 'contact_phone', 'authorized_person', 'customer_tier', 'items', 'insurance', 'negotiations', 'notes', 'management_notes', 'attachments', 'sent_at', 'doer'], pk: 'id', fk: 'enq_ref → ENQUIRIES.id / customer_id → CUSTOMERS.customer_id', rows: totalQt },
    { table: 'QUOTES.items (JSON)', cols: ['seq', 'desc', 'billingName', 'productDetail', 'hsn', 'qty', 'packing', 'packingType', 'uom', 'priceBasis', 'unitPrice', 'gst', 'total', 'rateOverride', 'rateText'], pk: 'seq (within the quote)', fk: 'stored inside QUOTES', rows: data.quotes.reduce((a, q) => a + q.items.length, 0) },
    { table: 'ORDERS', cols: ['id', 'quote_ref', 'enq_ref', 'cust', 'customer_id', 'po_no', 'po_date', 'dlv_date', 'status', 'pay', 'inco', 'curr', 'terms', 'authorized_person', 'customer_tier', 'items', 'value', 'insurance', 'adjustments', 'received_amount', 'fulfillment_type', 'transporter', 'schedule_date', 'management_notes', 'attachments', 'doer', 'split_from_order_id', 'dispatch_finalized', 'so_number', 'sent_to_dispatch_at', 'dispatch_snapshot'], pk: 'id', fk: 'quote_ref → QUOTES.id / customer_id → CUSTOMERS.customer_id / split_from_order_id → ORDERS.id', rows: totalOrd },
    { table: 'ORDERS.items (JSON)', cols: ['seq', 'desc', 'billingName', 'productDetail', 'hsn', 'qty', 'packing', 'packingType', 'uom', 'priceBasis', 'unitPrice', 'agreedRate', 'gst', 'total'], pk: 'seq (within the order)', fk: 'stored inside ORDERS', rows: data.orders.reduce((a, o) => a + o.items.length, 0) },
    { table: 'CUSTOMERS', cols: ['customer_id', 'company_name', 'customer_type', 'customer_status', 'industry_segment', 'tier', 'crm', 'gstin', 'pan', 'city', 'state', 'billing_address', 'dispatch_address', 'primary_contact_name', 'primary_contact_email', 'primary_contact_phone', 'contact2_name', 'contact3_name', 'contact4_name', 'contact5_name', 'incoterms', 'payment_terms', 'currency', 'credit_limit', 'fulfilment_type', 'preferred_transporter', 'notes', 'lead_source', 'promoted_at', 'promoted_by', 'req_doc_invoice', 'req_doc_lr', 'req_doc_eway_bill', 'req_doc_coa', 'req_doc_supplier_portal', 'created_by', 'modified_by'], pk: 'customer_id', fk: '—', rows: totalCust },
    { table: 'FOLLOWUPS', cols: ['id', 'quote_id', 'owner', 'stage', 'stage_entered_at', 'next_date', 'next_time', 'status', 'outcome', 'logs'], pk: 'id', fk: 'quote_id → QUOTES.id', rows: liveCount('followups') },
    // DISPATCH_ENTRIES/TICKETS counts come from useAppStore()'s central `data`
    // (totalDispatch/totalTickets above). Column list is the columns that
    // actually drive Dispatch.tsx today; stages/current_stage_index/
    // doc_link_status/doc_link_url/vehicle_number/num_units/unit/
    // form_filled_by are real columns on the live table but dead — the
    // stage-checklist UI they backed was fully removed (see M10's desc).
    { table: 'DISPATCH_ENTRIES', cols: ['id', 'order_id', 'fulfillment_type', 'items', 'insurance', 'value', 'transporter', 'invoice_number', 'sent_at', 'invoice_eway_bill_url', 'lr_url', 'coa_url', 'created_by', 'updated_by', 'bhiwandi_email_sent_at', 'docs_sent_via'], pk: 'id', fk: 'order_id → ORDERS.id', rows: totalDispatch },
    { table: 'TICKETS', cols: ['id', 'raised_by_email', 'raised_by_name', 'module', 'subject', 'description', 'priority', 'status', 'attachment_path', 'resolved_by', 'resolution_note', 'created_at'], pk: 'id', fk: '—', rows: totalTickets },
    // Tables below are not in the central `data` — their counts come from liveCount()
    // (head-only count queries above).
    { table: 'SAMPLES', cols: ['id', 'cust', 'customer_id', 'quote_ref', 'enq_ref', 'products', 'quantity', 'unit', 'status', 'sent_date', 'followup_due', 'outcome', 'pod_file', 'coa_file', 'lot_no', 'tracking_number', 'sent_by', 'created_by'], pk: 'id', fk: 'customer_id → CUSTOMERS.customer_id / quote_ref → QUOTES.id / enq_ref → ENQUIRIES.id', rows: liveCount('samples') },
    { table: 'SAMPLE_PRODUCTS', cols: ['id', 'sample_id', 'product_name', 'grade', 'lot_no', 'coa_url', 'quantity', 'unit', 'sort_order'], pk: 'id', fk: 'sample_id → SAMPLES.id', rows: liveCount('sample_products') },
    { table: 'PRODUCT_CATALOG', cols: ['id', 'product_name', 'hsn_code', 'created_by', 'updated_by', 'active'], pk: 'id', fk: '—', rows: liveCount('product_catalog') },
    { table: 'ACTIVITY_LOG', cols: ['id', 'actor_email', 'actor_name', 'module', 'record_id', 'record_label', 'action', 'changes', 'created_at'], pk: 'id', fk: '—', rows: liveCount('activity_log') },
    // September 2026 tables (STOCK_LOTS backs the Stock Register module, renamed from
    // Stockbook in Oct 2026).
    { table: 'STOCK_LOTS', cols: ['id', 'wh_lot_no', 'fact_lot_no', 'product_code', 'product_name', 'inward_date', 'sample_off', 'coa_file', 'coa_url', 'qty_hariom', 'qty_reliable', 'qty_swastik', 'qty_balaji', 'no_of_barrels', 'mou', 'packing_type', 'quantity', 'make', 'remark', 'is_finished'], pk: 'id', fk: '—', rows: liveCount('stock_lots') },
    { table: 'STOCK_MOVEMENTS', cols: ['id', 'type', 'warehouse', 'wh_lot_no', 'fact_lot_no', 'product_name', 'inward_date', 'no_of_barrels', 'mou', 'packing_type', 'total_qty', 'do_number', 'party_name', 'transporter', 'fulfilment_type', 'sample_off', 'coa_url', 'created_by', 'updated_by', 'email_sent_at', 'billing_name', 'order_id', 'dispatch_round', 'do_line_no', 'order_line_seq', 'product_code'], pk: 'id', fk: 'wh_lot_no → STOCK_LOTS.wh_lot_no / order_id → ORDERS.id', rows: liveCount('stock_movements') },
    { table: 'DISPATCH_STEPS', cols: ['id', 'order_id', 'round', 'step_no', 'status', 'planned_at', 'done_at', 'done_by', 'remark', 'entry_id'], pk: 'id', fk: 'order_id → ORDERS.id / entry_id → DISPATCH_ENTRIES.id', rows: liveCount('dispatch_steps') },
    // Settings, reference and supporting tables (all in use by Nov 30, 2026; columns as in the
    // live database). Signatories / units / bank accounts / roster are loaded in full by the
    // central store, so their counts come from `data`; the rest use liveCount() above.
    { table: 'APP_SETTINGS', cols: ['id', 'header_url', 'sig_name', 'sig_des', 'sig_phone', 'sig_url', 'bank_name', 'bank_acc', 'bank_ifsc', 'bank_swift', 'updated_at', 'pipeline_tat', 'pipeline_tat_h', 'signatory_name', 'signatory_title', 'signatory_phone', 'pipeline_roles', 'gmail_enabled', 'gmail_labels', 'gmail_sync_freq', 'gmail_last_sync', 'sheets_webhook_url', 'sheets_drive_folder_id', 'has_intel_pin'], pk: 'id', fk: '—', rows: liveCount('app_settings') },
    { table: 'AUTHORIZED_SIGNATORIES', cols: ['id', 'name', 'designation', 'phone', 'is_default', 'created_at', 'updated_at'], pk: 'id', fk: '—', rows: data.signatories.length },
    { table: 'COMPANY_UNITS', cols: ['id', 'name', 'gstin', 'address', 'signatory_id', 'header_url', 'sig_url', 'is_default', 'created_at', 'updated_at'], pk: 'id', fk: 'signatory_id → AUTHORIZED_SIGNATORIES.id', rows: data.units.length },
    { table: 'BANK_ACCOUNTS', cols: ['id', 'unit_id', 'beneficiary', 'bank_name', 'branch_address', 'account_no', 'ifsc', 'branch_code', 'micr', 'swift', 'is_default', 'created_at', 'updated_at'], pk: 'id', fk: 'unit_id → COMPANY_UNITS.id', rows: data.bankAccounts.length },
    { table: 'TEAM_ROSTER', cols: ['email', 'role', 'display_name', 'active', 'aliases', 'has_password', 'created_at', 'updated_at'], pk: 'email + role + display_name', fk: '—', rows: data.roster.length },
    { table: 'PACKING_TYPES', cols: ['id', 'name', 'created_at', 'sort_order'], pk: 'id', fk: '—', rows: liveCount('packing_types') },
    { table: 'COA_DOCUMENT', cols: ['id', 'product_name', 'lot_no', 'doc_type', 'file_name', 'storage_path', 'file_size', 'uploaded_by', 'notes', 'created_at'], pk: 'id', fk: '— (matched by product_name + lot_no)', rows: liveCount('coa_document') },
    { table: 'SAMPLE_STATUS_HISTORY', cols: ['id', 'sample_id', 'status', 'changed_at'], pk: 'id', fk: 'sample_id → SAMPLES.id', rows: liveCount('sample_status_history') },
    { table: 'PO_SUBMISSIONS', cols: ['id', 'quote_id', 'storage_path', 'linked', 'created_at'], pk: 'id', fk: '— (quote_id holds a QUOTES.id, no constraint)', rows: liveCount('po_submissions') },
    // Dec 4: failed Intelligence-PIN tries per login; only check_intel_pin / set_intel_pin read it.
    { table: 'PIN_ATTEMPTS', cols: ['scope', 'email', 'failed_count', 'locked_until', 'updated_at'], pk: 'scope + email', fk: '—', rows: null },
    // October/November 2026 tables. FMS_* rows: null ("—") — only the `fms` edge function
    // can read them. Tally tables: counted for DASHBOARD_EMAILS logins only (RLS).
    { table: 'FMS_USERS', cols: ['id', 'emp_code', 'name', 'email', 'role', 'is_coordinator', 'can_create_workflows', 'manager_id', 'active', 'must_change_pin', 'last_login_at'], pk: 'id', fk: 'manager_id → FMS_USERS.id', rows: null },
    { table: 'FMS_WORKFLOWS', cols: ['id', 'name', 'description', 'status', 'start_access', 'created_by', 'created_at', 'updated_at'], pk: 'id', fk: 'created_by → FMS_USERS.id', rows: null },
    { table: 'FMS_WORKFLOW_STEPS', cols: ['id', 'workflow_id', 'position', 'what', 'how', 'tat_minutes', 'owner_id'], pk: 'id', fk: 'workflow_id → FMS_WORKFLOWS.id', rows: null },
    { table: 'FMS_WORKFLOW_STARTERS', cols: ['workflow_id', 'user_id'], pk: 'workflow_id + user_id', fk: 'workflow_id → FMS_WORKFLOWS.id / user_id → FMS_USERS.id', rows: null },
    { table: 'FMS_WORKFLOW_INSTANCES', cols: ['id', 'workflow_id', 'workflow_name', 'reference', 'status', 'started_by', 'started_at', 'completed_at', 'cancelled_reason'], pk: 'id', fk: 'workflow_id → FMS_WORKFLOWS.id', rows: null },
    { table: 'FMS_TASKS', cols: ['id', 'source', 'title', 'instructions', 'owner_id', 'scored_owner_id', 'assigned_by', 'status', 'counts_in_mis', 'tat_minutes', 'released_at', 'due_at', 'completed_at', 'remarks', 'instance_id', 'step_id', 'seq', 'template_id', 'occurrence_date'], pk: 'id', fk: 'instance_id → FMS_WORKFLOW_INSTANCES.id / template_id → FMS_RECURRING_TEMPLATES.id', rows: null },
    { table: 'FMS_RECURRING_TEMPLATES', cols: ['id', 'title', 'instructions', 'owner_id', 'created_by', 'weekdays', 'due_minute', 'active', 'created_at'], pk: 'id', fk: 'owner_id → FMS_USERS.id', rows: null },
    { table: 'FMS_APP_SETTINGS', cols: ['id', 'work_start', 'work_end', 'lunch_start', 'lunch_end', 'weekly_offs', 'mis_green_limit', 'mis_amber_limit', 'updated_at'], pk: 'id', fk: '—', rows: null },
    { table: 'FMS_HOLIDAYS', cols: ['day', 'name'], pk: 'day', fk: '—', rows: null },
    { table: 'FMS_ACTIVITY_LOG', cols: ['id', 'at', 'actor_id', 'action', 'entity', 'entity_id', 'detail'], pk: 'id', fk: 'actor_id → FMS_USERS.id', rows: null },
    { table: 'TALLY_SALES', cols: ['id', 'upload_id', 'row_no', 'company_name', 'product_name', 'quantity_text', 'qty_num', 'unit', 'invoice_date', 'price', 'value', 'credit_period', 'norm_company', 'norm_product', 'created_at'], pk: 'id', fk: 'upload_id → TALLY_SYNC_LOG.id', rows: liveCount('tally_sales') },
    { table: 'CUSTOMER_NAME_MAP', cols: ['tally_name_key', 'tally_name', 'customer_label', 'customer_id', 'ignored', 'updated_at', 'updated_by'], pk: 'tally_name_key', fk: 'customer_id → CUSTOMERS.customer_id', rows: liveCount('customer_name_map') },
    { table: 'PRODUCT_NAME_MAP', cols: ['tally_name_key', 'tally_name', 'product_label', 'product_id', 'ignored', 'updated_at', 'updated_by'], pk: 'tally_name_key', fk: 'product_id → PRODUCT_CATALOG.id', rows: liveCount('product_name_map') },
    { table: 'TALLY_SYNC_LOG', cols: ['id', 'uploaded_at', 'uploaded_by', 'file_name', 'row_count', 'min_date', 'max_date', 'notes'], pk: 'id', fk: '—', rows: liveCount('tally_sync_log') },
  ];

  // What the Data Schema table shows for a row: null = "—" (can't be counted for this
  // login, still loading, or Enq/Quote rows hidden from mum@ / accounts@).
  const shownRows = (s: (typeof schema)[number]): number | null =>
    (!canSeeEnqQuote && /^(ENQ|QUOTE)/.test(s.table)) ? null : s.rows;
  // Why a row shows "—" (tooltip on the dash; the same text sits under the table).
  const FMS_DASH_NOTE = "FMS tables are only readable by the FMS server, so they can't be counted here.";
  const TALLY_DASH_NOTE = "Tally tables are readable only by the logins that can see the Tally dashboards, so this login can't count them.";
  const isTallyTable = (t: string) => /^(TALLY_|CUSTOMER_NAME_MAP|PRODUCT_NAME_MAP)/.test(t);
  const dashReason = (s: (typeof schema)[number]): string =>
    s.table.startsWith('FMS_') ? FMS_DASH_NOTE
      : s.table === 'PIN_ATTEMPTS' ? "Only the Intelligence PIN check can read this table, so it can't be counted here."
      : isTallyTable(s.table) && !canSeeDashboards ? TALLY_DASH_NOTE
      : !canSeeEnqQuote && /^(ENQ|QUOTE)/.test(s.table) ? 'Enquiry and quotation data is hidden for this login.'
      : 'Still loading, or the count could not be read.';
  // Data Entities KPI: real tables only — the 3 "items (JSON)" rows are lists stored
  // inside enquiries / quotes / orders (they're in Line Items Tracked instead).
  const realTables = schema.filter(s => !s.table.endsWith('(JSON)'));
  const jsonLists = schema.length - realTables.length;
  const countedTables = realTables.filter(s => shownRows(s) !== null);
  const totalRecords = countedTables.reduce((a, s) => a + (shownRows(s) ?? 0), 0);
  const notCounted = realTables.length - countedTables.length;
  // Short enough for one line, like the other KPI cards. "not countable" = tables this
  // login can't count (FMS always; Tally for non-DASHBOARD_EMAILS; Enq/Quote for mum@/accounts@).
  const dataEntitiesDelta = !countsLoaded
    ? '— records'
    : `${cnt(totalRecords, 'record', 'records')}${notCounted ? ` · ${notCounted} not countable` : ''}`;

  const integrations = [
    // Integration Map as of Nov 30, 2026 — checked against the code and package.json (unused
    // packages such as @aws-sdk/*, @google/genai, express and canvas-confetti are left out).
    { name: "Browser Local Storage", icon: "💾", role: "Browser Settings Cache", status: 'Active', desc: "Small per-browser settings only (all business data lives in Supabase): the sales@ PIN-picked identity, the app-tour-done and milestone-confetti flags, the beta flag, and a fallback signature image and bank details used on PDFs when Settings has none.", health: 100 },
    { name: "React Context", icon: "⚡", role: "State Management", status: 'Active', desc: "One central store (src/store/index.tsx): loads all CRM data from Supabase at sign-in (past the 1000-row limit), updates every screen straight after each save, and holds per-login access flags. There is no live push from the database — other people's changes appear after a reload.", health: 100 },
    { name: "jsPDF + AutoTable", icon: "📄", role: "PDF Generation", status: 'Active', desc: "Builds every PDF in the browser: Quotation, Proforma Invoice (PI), the Order PDF attached to order emails, and the Delivery Order PDF (which is also the source of the DO JPEG).", health: 100 },
    { name: "docx", icon: "📝", role: "Word Documents", status: 'Active', desc: "Builds the Quotation DOCX and Proforma Invoice DOCX downloads in the browser. (The DO DOCX was replaced by a JPEG on Nov 14.)", health: 100 },
    { name: "pdf.js (pdfjs-dist)", icon: "🖼️", role: "PDF Reading & Rendering", status: 'Active', desc: "Renders the Delivery Order PDF into the DO JPEG (download + email attachment), and reads an uploaded RFQ / quote PDF in New Quotation to pull out its line items. Runs in the browser, no server.", health: 100 },
    { name: 'Supabase PostgreSQL', icon: '🗄️', role: 'Primary Database', status: 'Active', desc: 'Secure production database via Supabase. Authenticated access only. Skips full data reloads on silent TOKEN_REFRESHED auth events to reduce Supabase egress. Since November every table loads past the 1000-row page limit, and Delivery Orders and dispatch deletes run as database functions (save_outward_do, delete_dispatch_entry_reset, undo_step6_with_dos, remove_order_from_dispatch) so stock always stays in step.', health: 100 },
    { name: 'Supabase Storage', icon: '📦', role: 'File Storage', status: 'Active', desc: 'S3-compatible bucket for enquiry attachments and drawing storage. Also backs Sampling\'s POD/COA file uploads (sample-attachments bucket) and Order PO uploads (order-documents bucket). Since September also backs Dispatch documents (dispatch-documents bucket: Invoice/Eway Bill, LR, COA) and Stockbook COA PDFs. In October/November it also holds the customer-required dispatch documents and replaced or added lot COAs from Stock Summary.', health: 100 },
    { name: 'Google Sign-In (Supabase Auth)', icon: '🔐', role: 'Staff Login', status: 'Active', desc: "Staff sign in with their Google account (Google OAuth through Supabase Auth, \"Sign in with Google\" on the login page). After sign-in the app checks the email ends in @himalayaterpene.com and signs anyone else straight out. The shared sales@ login then picks Ruby or Nimisha with a PIN, and the signed-in email decides each login's access (e.g. Enquiries / Quotations hidden and Orders view-only for mum@ / accounts@).", health: 100 },
    { name: 'Supabase Edge Functions', icon: '🧩', role: 'Server Functions', status: 'Active', desc: "Since Nov 13 the \"fms\" function is the FMS workspace's server: every FMS page and action (workflows, runs, tasks, recurring tasks, weekly MIS score, team, coordinator, people, hours and holidays) goes through it. It identifies the person from their signed-in email and is the only thing that can read the fms_* tables.", dec: "a \"gmail\" function now sends the app's emails (since Dec 4), keeping the Google client secret and saved Gmail permissions on the server.", health: 100 },
    { name: 'Gmail API', icon: '✉️', role: 'Email Automation', status: 'Active', desc: 'Per-user OAuth2 (Google Identity Services) — sends directly via the Gmail API as the signed-in user, not a mailto: link. Powers Quotation, Order, and Sample dispatch emails. Since September also sends Dispatch and Outward (Delivery Order) emails to clients. October: the Bhiwandi email was merged into Email to Client, with formal wording and one shared signature on dispatch and DO emails. November: the quotation is sent as an HTML email body (no PDF) with COA/GC attachments, DO emails attach a JPEG, subjects follow fixed formats (INV NO : <no> <customer>, Delivery Order <DO> <party> <type>), and every To/CC address is checked before sending. Auto-importing enquiries from Gmail labels is in the code but switched off (it could not be switched on before Dec 4, when the Gmail-sync columns were finally added).', dec: "since Dec 4, emails are sent through the new gmail edge function: the Google client secret and saved Gmail permissions stay on the server, and it only sends from the signed-in user's own mailbox.", health: 100 },
    { name: "Tally Sales Import", icon: "📊", role: "Sales Data (manual CSV)", status: 'Active', desc: "Tally sales exported to CSV and loaded into tally_sales through the Supabase Table Editor (first load Nov 28: 11,849 rows, logged in tally_sync_log). customer_name_map / product_name_map match Tally names to the app, and the data feeds Customer Intel's By Product view. No upload screen in the app yet.", health: 100 },
    { name: "Google Sheets (Apps Script)", icon: "📗", role: "Order Export", status: 'Planned', desc: "An \"Export to Google Sheets\" button in Orders posts to an Apps Script Web App URL set in Settings → Integrations. It is off: no URL is set. (Until Dec 4 it couldn't be switched on at all — app_settings had no column for that URL; now it can be saved.)", health: 20 },
    { name: 'WhatsApp Business', icon: '💬', role: 'Notifications', status: 'Planned', desc: 'Alerts for SLA breaches and quote confirmations. Since November, Dispatch Step 11 can record that documents were sent through WhatsApp (sent by hand, no API yet).', health: 10 },
    { name: 'Cloudflare Builds from GitHub main', icon: '⚙️', role: 'CI/CD Pipeline', status: 'Active', desc: "Since Oct 13, Cloudflare builds and deploys the app automatically on every push to GitHub main. Manual wrangler deploys and the GitHub Actions deploy workflow are no longer used (its push trigger was removed). The November build fix limited parallel file opens (EMFILE).", health: 100 },
    { name: 'Daily MIS Report (Cloudflare Worker)', icon: '⏰', role: 'Scheduled Report', status: 'Active', desc: "Since Nov 4 a scheduled Cloudflare Worker job runs Mon–Sat at 7 PM IST, reads the day's enquiries, quotations, orders and samples from Supabase and emails a table report to shishir@ (CC mis@) through mis@'s Gmail.", health: 100 },
  ];

  interface PhaseWeek { label: string; items: string[]; }
  interface Phase {
    tag: string; week: string; title: string; progress: number; status: string;
    tasks: string[]; weeklyDetail?: PhaseWeek[];
  }
  const phases: Phase[] = [
    { tag: 'Phase 0', week: 'Week 1', title: 'Enquiry Capture + React Setup', progress: 100, status: 'Complete', tasks: ['Multi-line-item entry form', 'Auto ENQ-YYYY-NNN numbering', 'React Context State logic'] },
    { tag: 'Phase 1', week: 'Week 2', title: 'Customer Master & Shell', progress: 100, status: 'Complete', tasks: ['CRUD customer master', 'Sidebar navigation', 'Global search', 'Responsive layout'] },
    { tag: 'Phase 2', week: 'Week 3–4', title: 'Quote Generator + PDF', progress: 100, status: 'Complete', tasks: ['ENQ→Quote conversion', 'Items auto-populate (zero re-entry)', 'Pricing + HSN entry', 'PDF generation'] },
    { tag: 'Phase 3', week: 'Week 5', title: 'Analytics Dashboard', progress: 100, status: 'Complete', tasks: ['E2Q time distribution', 'Conversion funnel', 'SLA compliance by urgency'] },
    { tag: 'Phase 4', week: 'Week 6', title: 'Order Module', progress: 100, status: 'Complete', tasks: ['Won quote → Order conversion', 'Amend MOC/rates per PO', 'PO number tracking', 'Delivery date scheduling'] },
    { tag: 'Phase 5', week: 'Week 7', title: 'Cloud & API Integration', progress: 100, status: 'Complete', tasks: ['Supabase Storage for attachments', 'Authenticated data syncing', 'Real-time database mirroring'] },
    { tag: 'Phase 6', week: 'Week 8', title: 'Follow-Up Command Centre', progress: 100, status: 'Complete', tasks: ['Split-panel CRM view', 'Activity logging timeline', 'Overdue scheduling logic'] },
    { tag: 'Phase 7', week: 'June–July 2026', title: 'Sampling Module & Negotiation Rounds', progress: 100, status: 'Complete', tasks: ['Sampling module: status lifecycle, POD/COA/Lot No uploads, multi-product records', 'Quotation Negotiation Rounds (form → register → PDF/DOCX)', 'Customer Tier + Authorized Signatory rollout (Enquiry/Quotation/Order)', 'Packing Types finalized to fixed 26-item list', 'CI/CD moved to GitHub Actions + Wrangler'],
      weeklyDetail: [
        { label: 'Week 3 (Jun 15–21)', items: [
          'V3 Launched — May 20, 2026. All core modules live, Supabase-backed, deployed to Cloudflare.',
          'Initial commit; migrated to new Supabase project',
          'Sidebar rebrand (MANGLA → Himalaya Terpenes)',
          'Product Catalog + HSN auto-fill introduced; Packing Type dropdown introduced',
          'Customer/Enquiry schema alignment fixes',
          'Quotation UX overhaul: Billing Name/HSN auto-fill, TOTAL QTY auto-calc, Insurance row, Payment Terms/Incoterms dropdowns with customer auto-fill, searchable product fields',
          'Price Basis dropdown; currency-aware UI (hide GST/Insurance for USD)',
          'Google OAuth email; PAN auto-extract from GSTIN; role-restricted delete buttons introduced',
        ] },
        { label: 'Week 4 (Jun 22–28)', items: [
          'GST/Insurance calc order fixed & matched across Quote↔Order',
          'PDF/DOCX letterhead overhaul with default signatory',
          'Order form auto-populate from customer/quote-to-order; line items matched to Quotation format; Incoterms/Currency fields added',
          'Role-restricted delete extended to Quotations/Orders; cascade-delete FK fixes',
          'DOCX overhaul; email CC improvements; per-user Gmail OAuth',
          'Auto-resolve identity from Supabase auth; grand total roundoff fixes; created_by tracking begins',
          'Packing Type persistence shipped (DB-backed, across Enquiry/Quotation/Order)',
        ] },
        { label: 'Week 5 (Jun 29–30)', items: [
          'Sampling module built from scratch (tracker, log form, feedback recording, full /sampling/new route)',
          'Taxes & Charges section built in Orders (Freight/Other)',
          'Request Sample buttons on Enquiry/Quotation; Convert to Order from approved samples',
          'Full auto-populate on customer select; packing types persisted with dedup + normalization; unified PDF bank details/greeting logic',
        ] },
        { label: 'Week 1 (Jul 1–7)', items: [
          'Order schema persistence fix — contact/company unit/bank/signatory/terms fields were silently dropped, now actually saved',
          'Packing types finalized to a fixed 26-item list (free-text add removed)',
          'Sampling: POD/COA uploads + Lot No field, default follow-up 3 days, Email to Client button, Edit/Delete actions, email_sent_at tracking + Sent filter tab',
          'Product Catalog moved to a real DB-backed table (was hardcoded)',
          'PO upload actually persists (storage bucket fix); Sample tab added to Enquiry/Quotation registers',
          'Customer Master: created_by/modified_by tracking, restricted delete, Segment dropdown updated',
        ] },
        { label: 'Week 2 (Jul 8–14)', items: [
          'View/download links for PO/COA/POD files',
          'CI/CD: GitHub Actions workflow added to auto-rebuild dist/ and deploy via Wrangler',
          'PDF/DOCX signatory fix',
          'Standardized Email Sample Dispatch template; Tracking Number field + Sent By autocomplete on Sampling',
        ] },
        { label: 'Week 3 (Jul 15–21)', items: [
          'Customer search improvements (case-insensitive, ranked); global search wired to Sampling/Customers',
          'Payment Terms field on Orders; Order Confirmed status (OC/PI gated by payment terms)',
          'Authorized Signatory panel rolled out (replaces Assigned To) on Enquiry, prefilled across Quotation/Order',
          'Customer Tier badge added to Enquiry/Quotation/Order',
          'Phone numbers normalized to +91 format across all modules',
          'Cascading delete added (Enquiry/Quotation/Order, with confirmation)',
        ] },
        { label: 'Week 4 (Jul 22–28)', items: [
          'Tanker packing type option added',
          'Doer KPI negotiation-stage deals count fix',
          'Negotiation Rounds shipped: per-line-item price/discount, full line-item detail, own follow-up stage, PDF/DOCX export wiring',
          'Camphor powder/isoborneol flakes + delivery term added to letterhead/T&C',
          'Cascading delete reverted back to independent per-module deletes (UI got stuck)',
        ] },
        { label: 'Week 5 (Jul 29–31)', items: [
          'Add Negotiation Round button fix',
          'Supabase egress optimization — skip full data reload on silent token refresh',
        ] },
      ],
    },
    { tag: 'Phase 8', week: 'August 2026', title: 'Dispatch Control, Ticketing & Doer KPI Overhaul', progress: 100, status: 'Complete', tasks: [
        'Dispatch Control module: Order → Dispatch tracking, split Self Pickup / Delivery, own line-item/insurance/value snapshot',
        'Tickets module: internal issue tracking, Raise/Resolver views gated by admin email, attachments, resolution workflow',
        'History Log module: system-wide activity_log audit trail, CRM-scoped',
        'Doer KPI overhaul: live roster attribution, exclude mis@/shared logins, fixed double-counted and invisible-in-history bugs',
        'Order admin-action restrictions (Payment Received/Complete gated per role) and automatic order splitting on partial dispatch',
      ],
      weeklyDetail: [
        { label: 'Week 1 (Aug 1–7)', items: [
          'Negotiation Rounds: fixed a native <select> race condition dropping priceBasis/src updates across several diagnostic + fix rounds, plus stopped in-place mutation of line-item objects in updateItem',
          'Payment Received button added for advance-payment orders, restricted to accounts@, later extended to accounts@ + mum@',
          'Complete button restricted to mum@ only, then to accounts@; disabled-button contrast and not-allowed cursor fixes',
          'GSTIN added to the document letterhead (PDF/DOCX/email attachments)',
          'Schedule tab, Delivery Date column, and Scheduled filter tab added to Orders — then fully reverted the same week',
          'Standalone Schedule Date field added to Orders (separate from Required Delivery By), replacing the reverted Schedule tab approach',
        ] },
        { label: 'Week 2 (Aug 8–14)', items: [
          'accounts@ and mum@ added to default CC on Order emails',
          "Negotiation Rounds: baseline now uses current effective price (not original quote price), carried-forward items shown in each round's table, per-round totals now cumulative",
          'Search: exact ref/PO/ID matches now rank above loose customer-name matches; Customer Master search narrowed to company name only, then punctuation-normalized ("ak" matches "A.K...") and extended to Enquiries/Quotes/Orders/Sampling',
          'Sticky Actions column saga on Orders/Sampling/Enquiries — pinned right, several border-collapse/table-fixed overlap fixes, ultimately reverted to plain last-column styling',
          "Customers: multi-email/multi-phone chips per contact; unique constraint on customer_id with auto-retry-with-fresh-ID, fixing a race condition that silently created duplicate customers",
          'Quotations: searchable COA/GC document library wired into AttachmentModal and email attachments',
        ] },
        { label: 'Week 3 (Aug 15–21)', items: [
          'COA document type finalized (GC document type removed); table-rename fix (coa_document) and debounced COA attachment search',
          "Fixed COA attachment corruption — bare storage_path was resolving against the app's own origin instead of Supabase",
          'sales@ shared-login hardened: flaky per-role PINs and a race condition in the PIN gate fixed, sign-out added, identity-wiped-on-page-load bug fixed',
          'Gmail token lookup fixed for shared mailboxes; actions now stamped with the resolved sales@ identity',
          "Doer KPI: live roster lookup for attribution, orders.doer persisted, mis@ and shared logins excluded from tracking, and a date-scope mismatch fixed (SC_1/Negotiation/Other work history vs. lifetime summary)",
          'Customer form: CRM field + Pricing Mechanism settings placeholder added',
        ] },
        { label: 'Week 4 (Aug 22–28)', items: [
          "Doer KPI: full audit across every role (PI Sender, Other) — fixed cards/deals counted in Volume/win-rate but invisible in history, PI Sender volume no longer silently duplicating DEO",
          'Payment Terms: 10-day and 1-day options recognized/added app-wide; new Quotations/Customers default to a placeholder instead of pre-selecting 30 Days Net',
          'Cross-module global search dropdown added (Customers/Enquiries/Quotations/Orders/Sampling)',
          'Customer Tier: auto-derive from total order value attempted (plus a backfill script), then reverted back to the manual Tier dropdown',
          'System Plan: month-by-week build history accordion added, later folded into the Phase 7 roadmap entry as a nested expandable',
          'History Log module shipped: activity_log table, app-code instrumented, hard-scoped to CRM modules (Production excluded), covering Follow-Ups pipeline actions and Sampling email/dispatch updates',
          'Customer form: CRM (Nimisha/Ruby/Shishir/Anil) and Tier (Bronze/Silver/Gold) dropdowns added, grouped with GSTIN/PAN into one row',
          'Dispatch Control module shipped: Order → Dispatch tracking split Self Pickup/Delivery, redesigned New Dispatch Entry (auto-populated from the order, full page instead of modal), its own editable line-item/insurance/value snapshot, admin-only delete',
          "Dispatch: automatic order splitting on partial dispatch (\"Order Pending for Dispatch\"), permanently hidden via a one-way dispatch_finalized flag once fully dispatched; dead stage-checklist system (Progress/Next Action Due — no working Mark Done ever existed) removed end-to-end",
          '"Processing" order status renamed to "Order Pending for Payment"; Dispatch table expanded to match Orders Register\'s column richness with click-to-expand line items and a Sub-Total/GST/Grand summary; standalone dispatch-entry creation flow removed (per-order only)',
          'Fulfillment Type and Transporter now auto-fill from the customer record on new Orders (fixed stale defaults when switching customers)',
        ] },
        { label: 'Week 5 (Aug 29–31)', items: [
          'Tickets module shipped: internal issue-tracking (Enquiry/Quotation/Order/Dispatch/Customer/Sampling/Other), Raise-a-Ticket + Ticket Resolver views gated by admin email, attachment upload/preview/download, resolution workflow',
          "Fixed Ticket Resolver's raise affordance and a missing-attachment-display bug",
        ] },
      ],
    },
    { tag: 'Phase 9', week: 'September 2026', title: 'Stock Management, Dispatch Rework & Customer Leads', progress: 100, status: 'Complete', tasks: [
        "Stockbook module: lot-wise godown stock ledger migrated from the Stock Lot Godown Wise sheet, read-only, driven by Stock Movements",
        "Stock Movements module: Inward / Outward (Delivery Order PDF/DOCX + email) / Finished Lots, replacing the Stock Inward Google Form",
        "Dispatch rework: SO numbering, Pending / Dispatched / Email Sent tabs, Documents Attachment, Email to Client, and the new Dispatch Board",
        "Orders: Received Amount + Balance Due, Won/Lost, strict 1:1 enquiry→quote→order, Order Pending for Dispatch hand-off",
        "Customer Lead section, Notes from Management, Not Qualified enquiries, Daily Snapshot, per-module Entry Date filter",
      ],
      weeklyDetail: [
        { label: "Week 1 (Sep 1–7)", items: [
          "Stockbook module shipped: lot-wise stock ledger by godown, migrated from the Stock Lot Godown Wise sheet, with S.No., COA PDFs linked from Supabase Storage",
          "Floating horizontal + vertical scrollbars added to Enquiries, Orders, Stockbook and Sampling tables",
          "Stock Movements module shipped (replaces the Stock Inward Google Form): Inward tab with a full-page New Inward form, then an Outward tab mirroring the Delivery Order Sale form",
          "New Inward form reworked: Product Name list with auto Product Code, Total Quantity auto-calculated from No of Barrels x Packing, Sample Off + COA picker, Inward Date label, 4-row layout",
          "Stockbook cleaned up: Type/Tanker Unload dropped, columns unified with Inward, made read-only (stock changes only via Stock Movements), lot deleted automatically when it reaches zero, duplicate-row-on-edit bug fixed",
          "Outward form: Inward-style Quantity section, Product Code, Party Name from customers with transporter, Transporter auto-fill",
          "History Log: Record column split into Customer Name and Module No., both searchable",
          "Enquiries: Not Qualified status/tab added",
        ] },
        { label: "Week 2 (Sep 8–14)", items: [
          "System Plan updated with the August modules and Phase 8",
          "Outward auto-fills from the matching Stockbook lot; edit moved to a full page; unique warehouse-prefixed DO Numbers (HARI/RELI/SWAS/BALA)",
          "Stockbook: Opening Stock column, re-synced with the sheet (21 missing lots added), computed S.No., WADA/WADA-HE/HE columns removed",
          "Quotation/Order documents now show the real Incoterms value instead of a hardcoded Ex Godown Bhiwandi",
          "Enquiry→Quotation→Order data-flow audit: contact live-join and multi-site auto-pick fixed; Orders no longer drop adjustment lines/attachments on save; Packing Type typed edits no longer lost",
          "Stock Movements: Finished Lots tab; Outward gets PDF/DOCX/Email to Client and a Fulfilment Type field auto-filled from the customer",
          "Dashboard: Today tab with Daily Snapshot and a date picker; sample status history log for true point-in-time sample counts",
        ] },
        { label: "Week 3 (Sep 15–21)", items: [
          "Per-module single-day Entry Date filter replaces the shared All Time date-range picker",
          "Outward Delivery Order PDF/DOCX reworked to match the pre-printed pad: godown addresses, rubber-stamp/terms footer, DISPATCH signatory, Billing Name and Product Code, dd/mm/yyyy dates",
          "Outward email To/CC defaults by Fulfilment Type, warehouse-specific pickup contact for Self Pickup",
          "Dispatch: explicit Fulfilment Type required, Dispatch → Sent tab (sent_at) with a Status dropdown in the header",
          "Dispatch → Sent: Documents Attachment card (multi-file Invoice/Eway Bill, LR, COA), manual Invoice Number, Email to Client with fixed greeting, INV NO. subject and signature",
          "Bhiwandi login locked to view-only except LR upload in Dispatch",
          "Orders: Won/Lost added as manually selectable statuses",
          "Created/Updated By tracking on Stock Movements, Finished Lots and Dispatch (latest editor name under row actions); labelled Edit/Delete buttons",
        ] },
        { label: "Week 4 (Sep 22–28)", items: [
          "18 Days payment term option added",
          "Notes from Management: renamed from Internal Notes in Customers, added to Enquiry/Quotation/Order Customer & Contact; Enquiry Documents and Technical Drawings uploads removed",
          "Orders: Received Amount field — GST/Insurance on the full amount, advance deducted after tax, full breakdown with Balance Due in PDF/DOCX/email",
          "Strict 1:1 rules: one quote per enquiry (unique index, duplicates cleaned up) and one root order per quote; Create New Anyway removed; search Orders by Quote Ref",
          "Dispatch: Order Pending for Dispatch tab with auto SO-YYYY-NNN numbers, Dispatched and Email Sent tabs, order details split into separate fields, old Order → Dispatch stage removed",
          "Orders: green Order Pending for Dispatch button (sales@/mis@/shishir@) sends a confirmed order to Dispatch, then locks its status",
          "Leaner registers: hidden columns in Enquiries (Source, Product Name, Urgency), Quotations (Value excl. GST) and Orders (PO Date); fixed column widths in Orders",
        ] },
        { label: "Week 5 (Sep 29–30)", items: [
          "Dispatch: partial dispatch keeps the same Order No. and SO No.; unused Order Pending for Dispatch tab/status removed from Orders",
          "Dispatch Board (read-only) shipped: Table/Board switch, 11 step columns, order + entry cards, step 1–7 buttons, hold/resume, rounds, TAT timers, detail drawer, admin-only Undo last step",
          "Customer Lead section added to Customers: compact table, admin delete, Lost orders excluded from the 1 lakh total, Promote to Customer Master flow",
        ] },
      ],
    },
    { tag: "Phase 10", week: "October 2026", title: "Dispatch List & Steps, Stock Register, Customer Cleanup", progress: 100, status: 'Complete', tasks: [
        "Dispatch Board replaced by the List view (step tiles, progress dots, drawer actions) with Partially Dispatched and Delivered tabs",
        "Dispatch Steps 8–11 made manual with prerequisites, per-customer required documents, and a new Step 9 Send Invoice to Bhiwandi",
        "Stockbook renamed and reshaped into Stock Register (Stock Summary + Stock Book tabs); stock can never go negative",
        "DO form driven by the lot and the order (barrels only, Billing Name, order + round link), Saved / Email Sent tabs",
        "Customers: multi-site removed, Lead Promote / MIS-only Merge, 5 contacts; order details frozen when sent to Dispatch",
        "Deploys moved to Cloudflare's own build from GitHub main (no more manual wrangler deploy)",
      ],
      weeklyDetail: [
        { label: "Week 1 (Oct 1–7)", items: [
          "Customer Lead: source tracking, one-step Promote, MIS-only Merge that fills missing details; 1 lakh threshold and Move to Lead removed",
          "Multi-site removed — each branch is a separate customer; up to 5 contact persons; same GSTIN allowed for a different unit",
          "Dispatch Step 6 (DO issued) opens the Outward form as a full page; board step buttons shown to all, clickable only for allowed users",
          "Stockbook renamed Stock Summary everywhere, then Stock Register with Stock Summary + Stock Book (inward entries) tabs",
        ] },
        { label: "Week 2 (Oct 8–14)", items: [
          "Dispatch: View & Download buttons for saved documents; Step 6 Transporter & DO applies to Self Pickup too; Undo on the card for board users, full order details in the drawer",
          "Outward: Saved / Email Sent tabs split Delivery / Self Pickup; No of Barrels from lot stock with an order-quantity check and remaining qty per order line",
          "Delete of DO / Inward / dispatch entries limited to mis@ and shishir@",
          "Order Pending for Dispatch button shown to all, clickable only for sales@ / mis@ / shishir@",
          "Manual wrangler deploys stopped — Cloudflare builds and deploys from GitHub main",
        ] },
        { label: "Week 3 (Oct 15–21)", items: [
          "Notes from Management carried Enquiry → Quote → Order",
          "Partial-dispatch numbers protected: Ordered / Dispatched / Remaining, Partly dispatched filter, order edit lock and save-time re-check",
          "DO form: packing, type and MOU fixed from the lot (only barrels editable), Billing Name from the order saved with the DO, Fulfilment Type from the order; Step 6 completes on the DO email",
          "Packing Type: pick-only dropdown ordered by a new sort_order column",
          "Oct 19: Dispatch board replaced by a List view with step tiles, progress dots and drawer actions; Partially Dispatched and Delivered tabs; accounts@ can act on steps",
        ] },
        { label: "Week 4 (Oct 22–28)", items: [
          "Dispatch List tuning: expandable line items in Delivered, per-tab columns, Invoice No column, centred layout",
          "Steps 8–10 made manual and blocked until the invoice no. / LR / email exist, with existing progress backfilled",
          "Required documents per customer block Save (only from their own step); flags recorded for 12 customers",
          "Deleting a dispatch entry restarts its round from Step 1, deletes the round's DO(s) and puts stock back",
          "DO email names the transporter for Delivery (Transporter required); Stock Outward can never take more stock than a warehouse has",
        ] },
        { label: "Week 5 (Oct 29–31)", items: [
          "New Step 9 Send Invoice to Bhiwandi (LR moves to Step 10, Send Documents to Step 11); Bhiwandi email merged into Email to Client with formal wording and one shared signature",
          "Dispatch List: Punched At and PO No. columns, step tiles toggle, Table view removed, a new entry needs Step 7 done",
          "Order details frozen into a dispatch snapshot when sent to Dispatch; entry edits never change the order",
          "Leaner registers: Items removed from Quotations and Orders, Schedule Date removed, refs on one line",
          "On-screen times in 12-hour AM/PM format app-wide; thick scrollbars on Dispatch, Enquiries, Quotes, Orders and Sampling",
        ] },
      ],
    },
    { tag: "Phase 11", week: "November 2026", title: "Multi-line DOs, FMS Workspace, Product Master & Auto-Delivered Orders", progress: 100, status: 'Complete', tasks: [
        "One DO with many product lines (several lots per order line), Wada no-stock warehouse, JPEG DO download and email",
        "FMS workspace replaces Production; daily MIS report emailed by a scheduled Cloudflare Worker",
        "Product master list: strict Product Name with HSN auto-fill, Billing Name column, optional Description printed on PI and Quotation",
        "Dispatch: Direct Delivery / Direct Transporter / Warehouse Transfer, Step 11 WhatsApp, auto-Delivered orders",
        "Access rules: Enquiries / Quotations hidden and Orders view-only for mum@ / accounts@; tickets never editable with step-by-step status",
        "Customer Intel By Product view from Tally sales; Stock Summary COA cards, totals and CSV",
      ],
      weeklyDetail: [
        { label: "Week 1 (Nov 1–7)", items: [
          "All tables load past Supabase's 1000-row limit; DO numbers continue each warehouse's manual sequence",
          "Enquiries, Quotations, Follow-Ups, Analytics and their content hidden from mum@ and accounts@",
          "Stock Summary: COA-missing cards, filter and add-COA popup; admins can replace or remove a lot's COA",
          "One DO, many products: product lines table, save_outward_do database function, every line printed on PDF/email, one Outward row per DO; Undo of Step 6 deletes the round's DOs and restores stock",
          "Wada no-stock warehouse with W- DO numbers; Step 11 Send through WhatsApp on the entry page",
          "Quotation email sent as an HTML body (no PDF) with COA/GC attachments; daily MIS report worker set up (shishir@, CC mis@, 7 PM Mon–Sat); Cloudflare build EMFILE fix",
        ] },
        { label: "Week 2 (Nov 8–14)", items: [
          "FMS workspace replaces the Production workspace",
          "Stock Summary warehouse filter pills + totals row; COA not required for Tops / Residue products",
          "Direct Delivery option on Issue DO (skips Step 7 Pickup, LR optional); Direct Transporter fulfilment type on DO, Order and Dispatch entry",
          "DO JPEG download replaces DOCX, and the DO email attaches the JPEG only",
          "Product Name: strict master-list dropdown with HSN auto-fill, old saved names re-mapped, Grade / Spec removed; clearer per-row save errors",
        ] },
        { label: "Week 3 (Nov 15–21)", items: [
          "Email checks: one valid address per box on customers, every To/CC checked before sending",
          "Dispatch: order-card Delete removes the order with its DOs and restores stock; Step 9 skipped for Wada DOs",
          "Orders auto-marked Delivered when the whole dispatch is finished; Complete button removed; manual Delivered only for mis@ / shishir@; new-version Reload bar",
          "Orders: mum@ / accounts@ view-only with a VIEW button; Edit and Docs upload open for everyone else",
          "Tickets: owner edit added and removed — content never editable; one-click step-by-step status buttons; optional resolution note; All tab restored first",
          "Billing Name column on line items; DO lot picker by Product Name grouped by product; Warehouse Transfer fulfilment type; several lots per order line (+ Lot)",
        ] },
        { label: "Week 4 (Nov 22–28)", items: [
          "Data fixes: refreshed the Dispatch snapshot of ORD-2026-926 and imported ORD-2026-743 into Dispatch as delivered",
          "An auto-Delivered order goes back to Order Confirmed when barrels are pending again; Delivered orders that never went through Dispatch are hidden there",
          "Sampling: each sample shows in exactly one status tab",
          "Stock Summary Download CSV; wider Product Name columns on the forms",
          "Customer Intel: By Product view built from Tally sales, replacing the Product_Dashboard sheet",
        ] },
        { label: "Week 5 (Nov 29–30)", items: [
          "Optional line Description on Enquiry, Quote and Order, printed in its own column on the Order PI and the Quotation PDF/DOCX/email",
          "Dispatch drawer: editable Notes from Management box",
          "Line-item column widths rebalanced to fit a 1360px screen with the full HSN code",
        ] },
      ],
    },
    // Phase 12 = December 2026, in progress. Tasks = the Timeline's December items; progress is
    // the share of them already shipped (PHASE12_PENDING lists what isn't finished yet).
    { tag: "Phase 12", week: "December 2026", title: "Bhiwandi Godown, Mobile Layout, Accuracy & Security Fixes", progress: 0, status: 'In progress', tasks: [
        "Bhiwandi godown module (bhiwandi@ sees only it)",
        "Mobile layout across the app",
        "Product & Customer Dashboards in Customer Intel (mis@ only)",
        "Ticket drafts and note images",
        "Wada DO emails to wadafactory@",
        "Product list additions (plain Pine Oil, Para Menthane 90 / 80)",
        "SLA & Doer KPI accuracy fixes",
        "Stock: lot-number edit fix, Inward delete guard, Inward History log",
        "Security Round 1: emails through the gmail edge function, PINs checked in the database",
        "System Plan updates",
      ],
      weeklyDetail: [
        { label: "Week 1 (Dec 1–4, so far)", items: [
          "Dec 1: Bhiwandi module — godown outward steps per DO, Undo and remove from module, vehicle number at Step 3, full-width step tiles (Dispatch too)",
          "Dec 2: Bhiwandi Self Pickup / Delivery tabs and list columns; mobile layout in two batches (sidebar drawer, login, every list, the main forms, Dashboard, Dispatch, Customers, Stock, Doer KPI, Customer Intel, Analytics, FMS); real page name in the breadcrumb on every route; plain Pine Oil added, exact product match first",
          "Dec 3: bhiwandi@ sees only Bhiwandi; Step 4/5 Not OK → Step 6 → re-check, Step 5 sticker + barrel photos, Self Pickup Step 3 title; ticket drafts and note images; Para Menthane 90 / 80; Wada DO emails to wadafactory@; Product Dashboard + new Customer Dashboard (mis@ only); one shared SLA calculation, Rate Entry speed from quote creation, KPI periods in IST days; System Plan brought up to Nov 30",
          "Dec 4: System Plan Module Registry, Data Schema and Integration Map completed, heading renamed, singular counts; own browser tab title per page; stock lot-number edit no longer double-deducts, Inward delete blocked while DOs use the lot, Inward creates and edits in the History log; security Round 1 live (gmail edge function, PINs in the database — locking the roster's secret columns still pending)",
        ] },
      ],
    },
  ];
  // Phase 12 tasks not finished yet → its progress bar (derived, not typed in).
  const PHASE12_PENDING = ["Security Round 1: emails through the gmail edge function, PINs checked in the database"];
  for (const p of phases) {
    if (p.tag === 'Phase 12') p.progress = Math.round(100 * (p.tasks.length - PHASE12_PENDING.length) / p.tasks.length);
  }

  // Timeline entries: `done` = completed month (✅, used for the header badge); `parts` =
  // one line per module (bold module name), `desc` = a single line for short entries.
  interface TimelineEntry { date: string; done: boolean; event: string; desc?: string; parts?: { module: string; text: string }[] }
  const timeline: TimelineEntry[] = [
    { date: "May 20, 2026", done: true, event: "V3 Launched", desc: "All core modules live. Supabase-backed, authenticated, deployed to Cloudflare." },
    { date: "June 2026", done: true, event: "V3 Stabilization Sprint — All Core Modules", parts: [
      { module: "Enquiries", text: "schema alignment with Supabase, created_by tracking." },
      { module: "Quotations", text: "Billing Name/HSN auto-fill, Insurance row, Payment Terms/Incoterms auto-fill, PDF/DOCX letterhead overhaul with default signatory, per-user Gmail OAuth." },
      { module: "Orders", text: "GST/Insurance calc matched to quotation, Taxes & Charges section built, full auto-populate from customer/quote." },
      { module: "Customers", text: "PAN auto-extract from GSTIN, dynamic segment dropdown, auto-save contact details." },
      { module: "Sampling", text: "module built from scratch (tracker + log form + feedback recording)." },
      { module: "Packing Types", text: "DB-backed persistence shipped across all 3 modules." },
      { module: "Deletes", text: "Role-restricted deletes (mis@/shishir@) added across Enquiry/Quotation/Order." },
    ] },
    { date: "July 2026", done: true, event: "Phase 7 — Sampling, Negotiation & Cross-Module Rollout", parts: [
      { module: "Sampling", text: "full status lifecycle, POD/COA/Lot No uploads, multi-product records, tracking number, email dispatch template." },
      { module: "Quotations", text: "Negotiation Rounds shipped end-to-end (form → register → PDF/DOCX), Authorized Signatory panel, Customer Tier badge." },
      { module: "Enquiries", text: "Authorized Signatory panel, Customer Tier badge." },
      { module: "Orders", text: "Payment Terms field, Order Confirmed status, PO upload fix, Customer Tier badge." },
      { module: "Customers", text: "created_by/modified_by tracking, restricted delete, improved search." },
      { module: "Follow-Ups", text: "new Negotiation stage with quick-action chips and 7-day TAT." },
      { module: "Packing Types", text: "finalized to a fixed 26-item list." },
      { module: "Deletes", text: "Enquiry→Quotation→Order cascade-delete FKs added then reverted to independent per-module deletes (SET NULL) after the cascade UI got stuck." },
      { module: "CI/CD", text: "moved to GitHub Actions + direct Wrangler deploy." },
    ] },
    { date: "August 2026", done: true, event: "Phase 8 — Dispatch Control, Ticketing & Doer KPI Overhaul", parts: [
      { module: "Dispatch (new; then Dispatch Control)", text: "Order → Dispatch tracking split Self Pickup/Delivery, auto-populated New Dispatch Entry, its own line-item/insurance/value snapshot, automatic order splitting on partial dispatch via a one-way dispatch_finalized flag, dead stage-checklist system fully removed." },
      { module: "Tickets (new)", text: "internal issue-tracking, Raise/Resolver views gated by admin email, attachments, resolution workflow." },
      { module: "History Log (new)", text: "system-wide activity_log audit trail, app-code instrumented, hard-scoped to CRM modules." },
      { module: "Orders", text: "Payment Received/Complete buttons restricted per role (accounts@/mum@), GSTIN added to the letterhead, Fulfillment Type/Transporter auto-fill from the customer record, \"Processing\" status renamed to \"Order Pending for Payment\"." },
      { module: "Quotations", text: "Negotiation Rounds' price carry-forward and running-total math fixed across four rounds of bugs; a searchable COA/GC document library was added then narrowed to COA only." },
      { module: "Customers", text: "multi-email/multi-phone chips per contact, a unique customer_id constraint with auto-retry fixing a duplicate-customer race condition, CRM/Tier dropdowns, and search narrowed to company name then punctuation-normalized and extended to Enquiries/Quotes/Orders/Sampling. Customer Tier auto-derivation from order value was tried and reverted back to the manual dropdown." },
      { module: "Doer KPI", text: "a full attribution audit across every role — live roster lookup, mis@/shared logins excluded, and several roles' cards/deals no longer silently miscounted." },
      { module: "sales@ login", text: "shared-login PIN gate hardened (race condition, flaky per-role PINs, sign-out)." },
      { module: "System Plan", text: "month-by-week build history accordion added, folded into the Phase 7 roadmap entry." },
    ] },
    { date: "September 2026", done: true, event: "Phase 9 — Stock Management, Dispatch Rework & Customer Leads", parts: [
      { module: "Stock Register (new; then Stockbook)", text: "lot-wise godown stock migrated from the Stock Lot Godown Wise sheet, made read-only so stock only changes through movements, COA PDFs linked, Opening Stock column, WADA columns dropped." },
      { module: "Stock Movements (new)", text: "replaces the Stock Inward Google Form - Inward with auto Product Code and Total Quantity, Outward Delivery Orders auto-filled from the lot with unique warehouse-prefixed DO Numbers and a PDF/DOCX matching the pre-printed pad plus Email to Client, and a Finished Lots tab." },
      { module: "Dispatch", text: "reworked into Order Pending for Dispatch / Dispatched / Email Sent tabs with auto SO numbers, a Documents Attachment card (Invoice/Eway Bill, LR, COA), manual Invoice Number and Email to Client, partial dispatch keeping the same Order and SO No., Bhiwandi login view-only except LR, and on Sep 30 the new Dispatch Board with step columns, TAT timers and a detail drawer." },
      { module: "Orders", text: "Received Amount with Balance Due, Won/Lost statuses, strict one-quote-per-enquiry and one-order-per-quote rules, and an Order Pending for Dispatch hand-off button." },
      { module: "Customers", text: "Notes from Management and a Customer Lead section with Promote to Customer Master." },
      { module: "Enquiries", text: "Not Qualified status and leaner register." },
      { module: "Dashboard", text: "Today tab with Daily Snapshot." },
      { module: "All modules", text: "per-module Entry Date filter, floating scrollbars, and Created/Updated By on stock and dispatch rows." },
    ] },
    { date: "October 2026", done: true, event: "Phase 10 — Dispatch List & Steps, Stock Register, Customer Cleanup", parts: [
      { module: "Dispatch", text: "the board was replaced on Oct 19 by a List view with step tiles, progress dots and drawer actions, plus Partially Dispatched and Delivered tabs and Ordered / Dispatched / Remaining columns; Step 6 opens the DO form as a full page and completes on the DO email; Steps 8–10 became manual and blocked until the invoice no., LR and email exist; customers' required documents block Save; deleting an entry restarts its round and removes its DOs with stock put back; a new Step 9 Send Invoice to Bhiwandi made it 11 steps, with the Bhiwandi email merged into Email to Client; order details are frozen into a dispatch snapshot when sent." },
      { module: "Stock Register", text: "Stockbook renamed to Stock Register with Stock Summary and Stock Book tabs, and stock can never go below zero." },
      { module: "Stock Movements", text: "Saved / Email Sent tabs and a DO form driven by the lot and the order (barrels only, Billing Name, order and round link)." },
      { module: "Customers", text: "multi-site removed so each branch is its own customer, Lead Promote and MIS-only Merge, up to 5 contacts." },
      { module: "All modules", text: "Registers slimmed, Notes from Management carried Enquiry → Quote → Order, 12-hour times and thick scrollbars app-wide." },
      { module: "Deploys", text: "moved to Cloudflare's own build from GitHub main." },
    ] },
    { date: "November 2026", done: true, event: "Phase 11 — Multi-line DOs, FMS Workspace, Product Master & Auto-Delivered Orders", parts: [
      { module: "FMS Workspace (new)", text: "workflows, runs, tasks, recurring tasks and a weekly MIS score — replaced Production." },
      { module: "Customer Intel", text: "got a By Product view built from Tally sales." },
      { module: "Product list", text: "strict Product Name with HSN auto-fill, old names re-mapped, Grade / Spec removed, a Billing Name column and an optional Description printed on the PI and Quotation." },
      { module: "Stock Movements", text: "one DO with many product lines and several lots per order line, a Wada no-stock warehouse with W- numbers, JPEG download and email, and continuing manual DO sequences." },
      { module: "Dispatch", text: "Direct Delivery, Direct Transporter and Warehouse Transfer, Step 11 Send through WhatsApp, Undo and order-card Delete that remove DOs and restore stock, and orders auto-marked Delivered when dispatch finishes (back to Order Confirmed if barrels become pending again)." },
      { module: "Access", text: "Enquiries / Quotations hidden and Orders view-only for mum@ / accounts@; ticket content never editable, with step-by-step status buttons." },
      { module: "Quotations", text: "emails now carry the quotation as an HTML body." },
      { module: "Daily MIS report", text: "emailed Mon–Sat at 7 PM." },
      { module: "Stock Register", text: "got COA cards, totals and CSV." },
      { module: "Data loading", text: "every table now loads past the 1000-row limit." },
    ] },
    { date: "December 2026", done: false, event: "In progress — Bhiwandi Godown, Mobile Layout & Accuracy Fixes", parts: [
      { module: "Bhiwandi (new)", text: "godown outward steps per DO (9 steps with TAT and a late-steps badge), Self Pickup / Delivery tabs, Undo and remove-from-module, vehicle number at Step 3 (own Step 3 title for Self Pickup), Step 4/5 Not OK → Step 6 → re-check, Step 5 sticker + full barrel photos, LR upload at Step 9; the bhiwandi@ login sees only this module." },
      { module: "Mobile layout", text: "mobile layouts across the app — sidebar drawer and topbar, login, Dashboard, Enquiries / Quotations / Orders, Dispatch, Customers and Leads, Stock Register / Movements, Sampling, Follow-Ups, Tickets, History, Doer KPI, Customer Intel, Analytics, the main forms and the FMS workspace." },
      { module: "Customer Intel", text: "By Product renamed Product Dashboard, a new Customer Dashboard, both visible to mis@ only." },
      { module: "Tickets", text: "the Raise Ticket form keeps an unsaved draft per login; images can be added in the note section by the raiser and admins." },
      { module: "Stock Movements", text: "Wada DO emails go to wadafactory@ instead of bhiwandi@; editing an Inward's lot number moves its DOs with it (no more double deduction), an Inward can't be deleted while DOs use its lot, and Inward creates and edits are in the History log." },
      { module: "Security", text: "emails go through a new gmail edge function (Google secret and saved Gmail permissions kept on the server) and the sales@ PIN is checked in the database (salted, 5-try lock); locking the roster's secret columns is still pending." },
      { module: "Product list", text: "plain Pine Oil and Para Menthane 90 / 80 added; an exact name match shows first." },
      { module: "SLA & Doer KPI", text: "response time measured from quote creation (one shared calculation for System Plan, Analytics and Dashboard); Rate Entry speed uses it, and KPI periods use IST calendar days." },
      { module: "System Plan", text: "brought up to date through November, with live record counts, real column names and a corrected Integration Map." },
    ] },
  ];

  const [expandedWeeks, setExpandedWeeks] = useState<Set<string>>(new Set());
  const toggleWeek = (key: string) => {
    setExpandedWeeks(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };

  // Derived from `phases` instead of hardcoded, so this doesn't go stale the
  // next time a phase is added/completed the way "Phase 6 in pipeline" did.
  const nextPhase = phases.find(p => p.status !== 'Complete');
  const buildProgressDelta = nextPhase
    ? `${nextPhase.tag} in pipeline`
    : `${phases.length}/${phases.length} ${plural(phases.length, 'phase', 'phases')} complete`;

  // Fixes the trailing-row gap in the Functional Requirements 4-col grid when
  // requirementsByModule.length isn't a multiple of 4 (see render below).
  const remainder = requirementsByModule.length % 4;

  const buildPct = Math.round((modules.filter(m => m.status === 'Live').length / modules.length) * 100);
  // Timeline header badge = the latest completed (✅) timeline entry, e.g. "November 2026 ✓".
  const latestDone = [...timeline].reverse().find(t => t.done);
  const latestMilestone = latestDone ? `${latestDone.date} ✓` : '';

  const KpiCard = ({ title, value, delta, up }: { title: string, value: string | React.ReactNode, delta: string, up?: boolean }) => (
    <div className="bg-white border border-g200 p-[16px_18px] relative overflow-hidden transition-all duration-300 hover:border-red-mrt hover:shadow-[0_4px_18px_rgba(0,0,0,0.05)] group">
      <div className="absolute bottom-0 left-0 right-0 h-[2px] bg-red-mrt transform scale-x-0 origin-left transition-transform duration-400 group-hover:scale-x-100" />
      <div className="font-mono text-[8.5px] font-bold tracking-[2px] uppercase text-g500 mb-2">{title}</div>
      <div className={"font-serif text-[28px] text-blk leading-none mb-1"}>{value}</div>
      <div className={`text-[11px] font-mono ${up === true ? 'text-sW' : up === false ? 'text-red-mrt' : 'text-g500'}`}>{delta}</div>
    </div>
  );

  return (
    <div className="flex flex-col h-full animate-in fade-in duration-300 overflow-y-auto pb-10">
      <div className="pt-5 px-6 pb-4">
        <div className="flex justify-between items-start">
          <div>
            <div className="font-mono text-[9px] font-bold tracking-[3px] uppercase text-red-mrt mb-1">System Architecture</div>
            <h1 className="font-serif text-2xl text-blk tracking-tight leading-tight mb-2">System <em className="italic text-red-mrt">Plan</em></h1>
            <p className="text-xs text-g500 font-light max-w-2xl">Complete module registry, React architecture, integrations, SLA engine, and phased roadmap for the Himalaya TerpenesEQ System.</p>
          </div>
          <div className="flex gap-2">
            <Button variant="secondary" className={canSeeEnqQuote ? undefined : 'hidden'} onClick={() => navigate('/analytics')}>← Analytics</Button>
            <Button variant="primary" onClick={() => window.print()}>Export System Plan</Button>
          </div>
        </div>
      </div>

      <div className="px-6 space-y-4">

        {/* KPIs */}
        <div className="grid grid-cols-5 gap-2.5">
          <KpiCard title="Modules Live" value={<>{modules.filter(m => m.status === 'Live').length}<span className={`text-[15px] ${modules.every(m => m.status === 'Live') ? 'text-sW' : 'text-red-mrt'}`}>/{modules.length}</span></>} delta={`${modules.filter(m => m.status !== 'Live').length} planned for future`} up={true} />
          <KpiCard title="Data Entities" value={<>{realTables.length}<span className="text-[15px] text-sW"> +{jsonLists} JSON</span></>} delta={dataEntitiesDelta} />
          <KpiCard title="Line Items Tracked" value={totalLI + data.quotes.reduce((a,q) => a+q.items.length,0) + data.orders.reduce((a,o) => a+o.items.length,0)} delta="Enquiry + Quote + Order items" />
          {canSeeEnqQuote && (
          <KpiCard title="SLA Compliance" value={<>{slaRate}<span className={`text-[15px] ${slaRate >= 70 ? 'text-sW' : 'text-red-mrt'}`}>%</span></>} delta={`${slaMet}/${slaTotal} within target`} up={slaRate >= 70} />
          )}
          <KpiCard title="Build Progress" value={<>{buildPct}<span className={`text-[15px] ${buildPct === 100 ? 'text-sW' : 'text-red-mrt'}`}>%</span></>} delta={buildProgressDelta} up={buildPct === 100} />
        </div>
        
        {/* PROJECTED TIMELINE */}
        <div className="bg-white border border-g200">
          <div className="p-[11px_18px] border-b border-g200 flex justify-between items-center">
            <span className="font-mono text-[9px] font-bold tracking-[2.5px] uppercase text-g500">📅 Projected Implementation Timeline</span>
            <span className="font-mono text-[10px] text-sW font-bold">{latestMilestone}</span>
          </div>
          <div className="p-4">
            <div className="space-y-4">
              {timeline.map((item, i) => (
                // Phones: the date badge stacks above the text.
                <div key={i} className="flex gap-4 group max-md:flex-col max-md:gap-1.5">
                  <div className="w-[150px] shrink-0 max-md:w-auto">
                    <div className={`font-mono text-[11px] font-bold rounded px-2 py-1 inline-block whitespace-nowrap ${item.done ? 'text-red-mrt bg-red-lt' : 'text-amber-700 bg-amber-50 border border-amber-200'}`}>
                      {item.done ? `✅ ${item.date}` : `⏳ ${item.date}`}
                    </div>
                  </div>
                  <div className="flex-1 min-w-0 pb-4 border-b border-g100 group-last:border-0 border-dashed">
                    <div className="text-[13.5px] font-bold text-blk">{item.event}</div>
                    {item.parts ? (
                      <div className="mt-1 space-y-1">
                        {item.parts.map((p, j) => (
                          <div key={j} className="text-[12px] text-g500 leading-snug">
                            <strong className="font-bold">{p.module}:</strong> {p.text}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="text-[12px] text-g500 mt-0.5">{item.desc}</div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* CORE PRINCIPLE */}
        <div className="bg-white border border-g200">
          <div className="p-[11px_18px] border-b border-g200 flex items-center gap-2">
            <span className="font-mono text-[9px] font-bold tracking-[2.5px] uppercase text-g500">🏗️ Core Principle — Enter Once, Use Everywhere</span>
          </div>
          <div className="p-4 space-y-4">
            {/* The real flow as of Nov 30, 2026 (the Bhiwandi godown module came in December).
                link = where the stock side joins Dispatch: Step 6 opens the Outward DO form for the
                order + round, and the DO email completes Step 6. Box classes = the original box styles. */}
            {([
              { label: "Sales → Delivery", boxes: [
                { title: "👤 Customer / Lead", sub: "Entered once · Lead → Promote", tone: 'green' },
                { title: "📥 Enquiry", sub: "Customer auto-fill · product list + HSN", tone: 'grey' },
                { title: "📄 Quotation", sub: "Items auto-fill · PDF + HTML email", tone: 'red' },
                { title: "📞 Follow-Up & Negotiation", sub: "Stages → Mark Won / Lost", tone: 'grey' },
                { title: "📦 Order Confirmed", sub: "Quote auto-fill · advance: Payment Received", tone: 'green' },
                { title: "🚚 Sent to Dispatch", sub: "SO no. auto · order details frozen", tone: 'grey' },
                { title: "✅ Steps 1–5", sub: "Payment, overdue bills, material", tone: 'grey' },
                { title: "🏷️ Step 6 · Transporter & DO", sub: "⤵ DO from stock · done on DO email", tone: 'link' },
                { title: "🚛 Step 7 · Pickup", sub: "Dispatch entry opens after pickup", tone: 'grey' },
                { title: "🧾 Steps 8–10", sub: "Invoice no. · to Bhiwandi · LR", tone: 'grey' },
                { title: "✉️ Step 11 · Email to Client", sub: "Documents attached · or WhatsApp", tone: 'grey' },
                { title: "🏁 Delivered", sub: "Automatic when every round is sent", tone: 'green' },
              ] },
              { label: "Stock side", boxes: [
                { title: "📦 Stock Inward", sub: "Adds / updates the lot", tone: 'green' },
                { title: "🏷️ Stock Register", sub: "Lots by godown", tone: 'grey' },
                { title: "🚛 Outward DO", sub: "Lot picked by product · order line linked", tone: 'link' },
                { title: "📉 Stock reduced", sub: "Lot barrels go down automatically", tone: 'grey' },
                { title: "⤴ Dispatch Step 6", sub: "DO email completes the step", tone: 'link' },
              ] },
              { label: "Side branch — Sampling", boxes: [
                { title: "📥 Enquiry / 📄 Quotation", sub: "+ Sample: customer + product filled", tone: 'grey' },
                { title: "🧪 Sample", sub: "Linked to the ENQ / Quote ref", tone: 'grey' },
                { title: "📦 Convert to Order", sub: "From an approved sample", tone: 'green' },
              ] },
            ] as { label: string; boxes: { title: string; sub: string; tone: 'green' | 'grey' | 'red' | 'link' }[] }[]).map(row => (
              <div key={row.label}>
                <div className="font-mono text-[8.5px] font-bold tracking-[2px] uppercase text-g400 mb-1.5">{row.label}</div>
                <div className="flex items-center gap-2 flex-wrap">
                  {row.boxes.map((b, i) => {
                    const box = b.tone === 'green' ? 'bg-sW/10 border border-sW/20 text-sW'
                      : b.tone === 'red' ? 'bg-red-mrt border border-red-mrt text-white'
                      : b.tone === 'link' ? 'bg-sQ/10 border border-sQ/30 text-sQ'
                      : 'bg-g100 border border-g200 text-blk';
                    // Subtext: g700, not g500. The app has no dark theme — the browser recolours these
                    // light values, so a darker grey here reads as a lighter, higher-contrast grey in dark mode.
                    const sub = b.tone === 'red' ? 'text-white/85' : 'text-g700';
                    return (
                      <React.Fragment key={b.title}>
                        {i > 0 && <ArrowRight size={16} className="text-g400" />}
                        <div className={`${box} p-[7px_12px] rounded-[3px] text-[11.5px] font-medium whitespace-nowrap`}>
                          <strong>{b.title}</strong><br/><span className={`text-[11px] ${sub} font-normal`}>{b.sub}</span>
                        </div>
                      </React.Fragment>
                    );
                  })}
                </div>
              </div>
            ))}
            <div className="text-[12px] text-g500">Total data entry per cycle: <strong className="text-blk font-semibold">One time only.</strong> Customer, items and prices are entered once and flow from Enquiry to Delivery automatically; the DO takes its product and barrels from the stock lot and the order line.</div>
          </div>
        </div>

        {/* MODULE REGISTRY */}
        <div className="bg-white border border-g200">
          <div className="p-[11px_18px] border-b border-g200 flex justify-between items-center">
            <span className="font-mono text-[9px] font-bold tracking-[2.5px] uppercase text-g500">📦 Module Registry — {cnt(modules.length, 'Module', 'Modules')}</span>
            <span className="text-[11px] text-g500">{modules.filter(m => m.status === 'Live').length} Live · {modules.filter(m => m.status !== 'Live').length} Planned</span>
          </div>
          <div className="p-4 grid grid-cols-2 gap-3">
            {modules.map(m => {
              // Long cards are clamped to ~10 lines with a Show more toggle, so the grid stays
              // even. Rough line estimate (~85 chars per line at this width); a card that's
              // only just over shows a short toggle, never cut-off text without one.
              const estLines = Math.ceil(m.base.length / 85) + m.notes.reduce((a, [label, text]) => a + Math.ceil((label.length + text.length + 2) / 85), 0);
              const long = estLines > 10;
              const moreKey = `module-more::${m.id}`;
              const open = expandedWeeks.has(moreKey);
              return (
              <div key={m.id} className={`border ${m.status === 'Live' ? 'border-g200' : 'border-g200/50 opacity-80'} rounded-[5px] p-4 relative overflow-hidden flex flex-col hover:shadow-md transition-all duration-300`}>
                <div className={`absolute bottom-0 left-0 right-0 h-[2px] ${m.bg} origin-left transition-all duration-300`} style={{ transform: `scaleX(${m.progress / 100})` }} />
                
                <div className="flex justify-between items-start mb-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[18px]">{m.icon}</span>
                    <div>
                      <div className={`font-mono text-[8.5px] font-bold tracking-[2px] uppercase ${m.color.split(' ')[0]}`}>{m.id}</div>
                      <div className="text-[13.5px] font-semibold text-blk">{m.name}</div>
                    </div>
                  </div>
                  {/* Module status pill: same look as the shared Badge, but shows the module's own
                      status (Live) — Badge only knows Enquiry/Quote/Order/Ticket statuses. */}
                  <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[3px] text-[10.5px] font-semibold whitespace-nowrap ${m.status === 'Live' ? 'bg-sW/10 text-sW' : 'bg-sR/10 text-sR'}`}>
                    <span className={`w-[5px] h-[5px] rounded-full shrink-0 ${m.status === 'Live' ? 'bg-sW' : 'bg-sR'}`} />
                    {m.status}
                  </span>
                </div>
                
                <div className="mb-3 flex-1">
                  <div className={long && !open ? 'relative max-h-[180px] overflow-hidden print:max-h-none' : 'relative'}>
                    <p className="text-[11.5px] text-g600 leading-[1.55]">{m.base}</p>
                    {m.notes.length > 0 && (
                      <div className="mt-1.5 space-y-1">
                        {m.notes.map(([label, text]) => (
                          <p key={label} className="text-[11.5px] text-g600 leading-[1.55]">
                            <strong className="font-semibold text-g700">{label}:</strong> {text}
                          </p>
                        ))}
                      </div>
                    )}
                    {long && !open && <div className="absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-white to-transparent pointer-events-none print:hidden" />}
                  </div>
                  {long && (
                    <button type="button" onClick={() => toggleWeek(moreKey)} aria-expanded={open}
                      className="mt-1 text-[11px] font-semibold text-red-mrt hover:underline print:hidden">
                      {open ? 'Show less ↑' : 'Show more ↓'}
                    </button>
                  )}
                </div>
                
                <div className="flex justify-between items-center gap-3 mt-auto">
                  <span className="font-mono text-[9px] text-g500 min-w-0">{m.records}</span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <div className="w-[60px] h-[4px] bg-g100 rounded-[3px] overflow-hidden">
                      <div className={`h-full ${m.bg} rounded-[3px]`} style={{ width: `${m.progress}%` }}></div>
                    </div>
                    <span className={`font-mono text-[9px] font-bold ${m.color.split(' ')[0]}`}>{m.progress}%</span>
                  </div>
                </div>
              </div>
              );
            })}
          </div>
        </div>

        {/* DATA SCHEMA */}
        <div className="bg-white border border-g200">
          <div className="p-[11px_18px] border-b border-g200 flex justify-between items-center">
            <span className="font-mono text-[9px] font-bold tracking-[2.5px] uppercase text-g500">🗄️ Data Schema — {cnt(realTables.length, 'table', 'tables')} + {cnt(jsonLists, 'JSON list', 'JSON lists')}</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px] border-collapse">
              <thead className="bg-g100">
                <tr>
                  <th className="font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase text-g500 text-left p-[9px_13px]">Entity</th>
                  <th className="font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase text-g500 text-left p-[9px_13px]">Columns</th>
                  <th className="font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase text-g500 text-left p-[9px_13px]">Primary Key</th>
                  <th className="font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase text-g500 text-left p-[9px_13px]">Foreign Key</th>
                  <th className="font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase text-g500 text-right p-[9px_13px]">Records</th>
                </tr>
              </thead>
              <tbody>
                {schema.map((s, i) => (
                  <tr key={i} className="border-b border-g100">
                    <td className="p-[10px_13px]">
                      <span className={`font-mono text-[11px] font-bold text-red-mrt bg-red-lt px-1.5 py-0.5 rounded-[2px]`}>
                        {s.table}
                      </span>
                    </td>
                    <td className="p-[10px_13px]">
                      <div className="flex flex-wrap gap-1">
                        {s.cols.map(c => (
                          <span key={c} className="font-mono text-[9.5px] bg-g100 text-g700 px-1.5 py-px rounded-[2px]">{c}</span>
                        ))}
                      </div>
                    </td>
                    <td className="p-[10px_13px] font-mono text-[10px] text-sQ font-bold">{s.pk}</td>
                    <td className="p-[10px_13px] font-mono text-[10px] text-g500">{s.fk}</td>
                    <td className="p-[10px_13px] text-right font-mono font-bold">
                      {shownRows(s) == null
                        ? <span title={dashReason(s)} className="cursor-help">—</span>
                        : shownRows(s)!.toLocaleString('en-IN')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="px-[13px] py-2.5 border-t border-g100 text-[11px] text-g500 leading-snug space-y-0.5">
            <div><strong className="font-mono text-g700">—</strong> {FMS_DASH_NOTE}</div>
            <div><strong className="font-mono text-g700">—</strong> {TALLY_DASH_NOTE.replace('this login', 'other logins')} (TALLY_SALES, the two name maps and TALLY_SYNC_LOG)</div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3.5">
          {/* INTEGRATIONS */}
          <div className="bg-white border border-g200">
            <div className="p-[11px_18px] border-b border-g200">
              <span className="font-mono text-[9px] font-bold tracking-[2.5px] uppercase text-g500">🔗 Integration Map</span>
            </div>
            <div className="p-4 flex flex-col gap-2">
              {integrations.map(ig => (
                <div key={ig.name} className="flex items-center gap-3 pb-2 border-b border-g100 last:border-0 last:pb-0">
                  <span className="text-[20px] shrink-0">{ig.icon}</span>
                  <div className="flex-1 min-w-0">
                    <div className="text-[12.5px] font-bold">{ig.name} <span className="font-normal text-[10px] text-g500 ml-1">— {ig.role}</span></div>
                    <div className="text-[11px] text-g500 mt-px">{ig.desc}</div>
                    {ig.dec && (
                      <div className="text-[11px] text-g500 mt-0.5"><strong className="font-semibold text-g700">December (in progress):</strong> {ig.dec}</div>
                    )}
                  </div>
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    {/* Integration status pill — same look as the module-card pill above:
                        green for Active, amber for anything else (e.g. Planned). */}
                    <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[3px] text-[10.5px] font-semibold whitespace-nowrap ${ig.status === 'Active' ? 'bg-sW/10 text-sW' : 'bg-sR/10 text-sR'}`}>
                      <span className={`w-[5px] h-[5px] rounded-full shrink-0 ${ig.status === 'Active' ? 'bg-sW' : 'bg-sR'}`} />
                      {ig.status}
                    </span>
                    <div className="w-[40px] h-[3px] bg-g100 rounded-[2px] overflow-hidden mt-0.5">
                      <div className={`h-full rounded-[2px] ${ig.status.includes('Active') ? 'bg-sW' : 'bg-sR'}`} style={{ width: `${ig.health}%` }} />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* ROADMAP */}
          <div className="bg-white border border-g200">
            <div className="p-[11px_18px] border-b border-g200 flex justify-between items-center">
              <span className="font-mono text-[9px] font-bold tracking-[2.5px] uppercase text-g500">🗺️ Phased Build Roadmap</span>
              <span className="font-mono text-[10px] text-sW font-bold">{phases.filter(p => p.status === 'Complete').length}/{phases.length} complete</span>
            </div>
            <div className="p-4">
              <div className="relative pl-6 border-l-2 border-g200">
                {phases.map((p, i) => {
                  const isDone = p.status === 'Complete';
                  // "In progress" (the current month) is amber, like the Timeline's ⏳ entry; no ✓.
                  const isActive = !isDone && p.status === 'In progress';
                  const hasWeekly = !!p.weeklyDetail && p.weeklyDetail.length > 0;
                  const weeklyKey = `phase-weekly::${p.tag}`;
                  const weeklyOpen = expandedWeeks.has(weeklyKey);

                  return (
                    <div key={i} className="relative pb-5 last:pb-0">
                      <div className={`absolute -left-[31px] top-1 w-3 h-3 rounded-full border-[3px] border-cream shadow-[0_0_0_2px] ${isDone ? 'bg-sW shadow-sW/50' : isActive ? 'bg-amber-500 shadow-amber-500/50' : 'bg-g400 shadow-g400/50'}`}></div>

                      <div className="flex justify-between items-start">
                        <div className="flex-1">
                          <div className="flex items-center gap-2 mb-1">
                            <span className={`font-mono text-[8.5px] font-bold tracking-[2px] uppercase ${isDone ? 'text-sW' : isActive ? 'text-amber-700' : 'text-g400'}`}>{p.tag} — {p.week}</span>
                            <span className={`text-[9px] px-1.5 py-px rounded font-medium ${isDone ? 'bg-sW/10 text-sW' : isActive ? 'bg-amber-50 text-amber-700 border border-amber-200' : 'bg-g100 text-g500'}`}>{isActive ? `⏳ ${p.status}` : p.status}</span>
                          </div>
                          <div className="text-[14px] font-semibold text-blk mb-1">{p.title}</div>
                          <div className="flex flex-wrap gap-1 mt-2">
                            {p.tasks.map(t => (
                              <span key={t} className={`text-[10.5px] px-2 py-0.5 rounded-[2px] font-medium ${isDone ? 'bg-sW/10 text-sW' : isActive ? 'bg-amber-50 text-amber-800' : 'bg-g100 text-g600'}`}>
                                {isDone ? '✓ ' : ''}{t}
                              </span>
                            ))}
                          </div>

                          {hasWeekly && (
                            <div className="mt-2">
                              <button
                                type="button"
                                onClick={() => toggleWeek(weeklyKey)}
                                className={`inline-flex items-center gap-1 text-[10.5px] px-2 py-0.5 rounded-[2px] font-medium transition-colors ${isActive
                                  ? (weeklyOpen ? 'bg-amber-600 text-white' : 'bg-amber-50 text-amber-800 hover:bg-amber-100')
                                  : (weeklyOpen ? 'bg-sW text-white' : 'bg-sW/10 text-sW hover:bg-sW/20')}`}
                              >
                                {weeklyOpen ? 'Hide' : 'Show'} week-by-week breakdown
                                <ArrowRight size={10} className={`transition-transform duration-200 ${weeklyOpen ? 'rotate-90' : ''}`} />
                              </button>

                              {weeklyOpen && (
                                <div className="mt-2.5 pt-2.5 border-t border-g100 space-y-2.5">
                                  {p.weeklyDetail!.map(w => (
                                    <div key={w.label}>
                                      <div className="font-mono text-[9px] font-bold tracking-[1px] uppercase text-g500 mb-1">{w.label}</div>
                                      <div className="space-y-1">
                                        {w.items.map((item, ii) => (
                                          <div key={ii} className="flex items-start gap-1.5">
                                            <div className="w-1 h-1 rounded-full mt-1.5 bg-sW shrink-0" />
                                            <span className="text-[11.5px] text-g600 leading-snug">{item}</span>
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </div>

                        <div className="flex flex-col items-end gap-1 min-w-[70px]">
                          <div className="w-full h-[5px] bg-g100 rounded-[3px] overflow-hidden">
                            <div className={`h-full ${isDone ? 'bg-sW' : isActive ? 'bg-amber-500' : 'bg-g400'} rounded-[3px]`} style={{ width: `${p.progress}%` }}></div>
                          </div>
                          <span className={`font-mono text-[10px] font-bold ${isDone ? 'text-sW' : isActive ? 'text-amber-700' : 'text-g400'}`}>{p.progress}%</span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        {/* SYSTEM REQUIREMENTS CHECKLIST */}
        <div className="bg-white border border-g200">
          <div className="p-[11px_18px] border-b border-g200 flex justify-between items-center">
            <span className="font-mono text-[9px] font-bold tracking-[2.5px] uppercase text-g500">📋 Detailed V3 Functional Requirements</span>
            <span className="font-mono text-[10px] text-sW font-bold">Comprehensive Parity Check</span>
          </div>
          <div className="p-4">
            <div className="grid grid-cols-4 gap-4">
              {requirementsByModule.map((mod, idx) => {
                const isTrailing = idx >= requirementsByModule.length - remainder;
                const colSpan = remainder === 2 && isTrailing ? 'col-span-2'
                  : remainder === 1 && isTrailing ? 'col-span-4'
                  : '';
                return (
                <div key={idx} className={`border border-g200 p-3 rounded-[3px] ${colSpan}`}>
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[12.5px] font-bold text-blk">{mod.module}</span>
                    <span className="text-[12px]">{mod.status}</span>
                  </div>
                    <div className="space-y-1">
                      {mod.features.map((feat, fIdx) => (
                        <div key={fIdx} className="flex items-start gap-1.5">
                          <div className={`w-1 h-1 rounded-full mt-1.5 ${mod.status.includes('✅') ? 'bg-sW' : mod.status.includes('⚠') ? 'bg-sR' : 'bg-red-mrt'}`} />
                          <span className="text-[10px] text-g600 leading-tight">{feat}</span>
                        </div>
                      ))}
                    </div>
                </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* TECH STACK */}
        <div className="grid grid-cols-3 gap-3.5">
          <div className="bg-white border border-g200 p-[16px_18px]">
            {/* Checked against package.json, src/index.css and the code on Dec 4, 2026 — same
                facts as the Integration Map above. "(Dec)" = after Nov 30. */}
            <div className="font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-red-mrt mb-[10px]">Frontend</div>
            <div className="text-[12px] text-g600 leading-[1.8]">
              <div><strong className="text-blk">Display:</strong> El Messiri (headings)</div>
              <div><strong className="text-blk">Body:</strong> Outfit</div>
              <div><strong className="text-blk">Mono:</strong> JetBrains Mono</div>
              <div className="mt-2 border-t border-g100 pt-2"><strong className="text-blk">React 19</strong> + Vite 6, TypeScript 5.8</div>
              <div><strong className="text-blk">Tailwind CSS 4</strong></div>
              <div><strong className="text-blk">Recharts</strong> — charts · <strong className="text-blk">Lucide</strong> — icons</div>
              <div><strong className="text-blk">Mobile layout</strong> — across the app (Dec); desktop-first before</div>
            </div>
          </div>
          <div className="bg-white border border-g200 p-[16px_18px]">
            <div className="font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-sQ mb-[10px]">Backend & Storage</div>
            <div className="text-[12px] text-g600 leading-[1.8]">
              <div><strong className="text-blk">Supabase PostgreSQL</strong> — all business data; DO and dispatch-delete logic as database functions</div>
              <div><strong className="text-blk">Supabase Auth</strong> — Google sign-in, company-domain check</div>
              <div><strong className="text-blk">Supabase Storage</strong> — attachments, POD / COA, PO and dispatch documents</div>
              <div><strong className="text-blk">Supabase Edge Functions</strong> — fms (FMS workspace); gmail (email sending, Dec)</div>
              <div><strong className="text-blk">product_catalog</strong> — the master product list, a Supabase table</div>
              <div className="mt-2 border-t border-g100 pt-2"><strong className="text-blk">Cloudflare</strong> — builds and deploys from GitHub main on every push (since Oct 13)</div>
              <div><strong className="text-blk">Cloudflare Worker</strong> — daily MIS report, Mon–Sat 7 PM</div>
              <div><strong className="text-blk">Browser storage</strong> — only small per-browser settings (sales@ pick, tour flag, ticket draft)</div>
            </div>
          </div>
          <div className="bg-white border border-g200 p-[16px_18px]">
            <div className="font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-sW mb-[10px]">Architecture</div>
            <div className="text-[12px] text-g600 leading-[1.8]">
              <div><strong className="text-blk">React Router 7</strong> — single-page app; /fms has its own layout</div>
              <div><strong className="text-blk">Central store</strong> (React Context) — loads all CRM data at sign-in, updates screens after each save; no realtime push</div>
              <div><strong className="text-blk">Documents in the browser</strong> — jsPDF + AutoTable (PDFs), docx (Word), pdf.js (DO JPEG, RFQ reading)</div>
              <div><strong className="text-blk">SLA rules</strong> — urgency targets and one shared response-time calculation (lib/sla.ts), worked out in the browser</div>
              <div><strong className="text-blk">Migrations</strong> — supabase/migrations: a written record of every schema change, applied by hand (no CLI runner)</div>
            </div>
          </div>
        </div>

      </div>
    </div>
  );
}

