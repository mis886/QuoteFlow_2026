// Full-page "New Outward" entry form for the Stock Movements module —
// mirrors the "Delivery Order Sale" Google Form the team currently uses.
// Page chrome, section-card pattern, and single-column full-width layout
// are copied exactly from the finalized src/pages/NewStockInward.tsx (see
// that file's own header comment for the page-shell rationale).
//
// Save logic does two things client-side, no DB trigger:
//   1. Inserts one row into stock_movements (type: 'outward') — the
//      immutable audit trail.
//   2. IF a Lot No was given and it matches an existing stock_lots row
//      AND the Warehouse is one of the 5 known parties (not "Other"),
//      decrements stock_lots.quantity by Total Quantity and that party's
//      qty_* column by Number of Articles (barrel/article count — same
//      "party column tracks count, not quantity" rule as Inward's
//      no_of_barrels; see NewStockInward.tsx's 2026-09-05 comment).
//      Otherwise (no Lot No, no match, or Warehouse "Other") the movement
//      is still logged — the stock_lots side is best-effort and never
//      blocks the save.
// See src/pages/StockMovements.tsx for the list view and
// supabase/migrations/20260903120000_stock_movements_add_outward_columns.sql /
// 20260903120100_stock_movements_lot_no_nullable.sql /
// 20260903120200_stock_movements_add_do_date.sql for the schema.
//
// Party Name and Transporter option lists are placeholders (small seed
// lists, marked TODO below) pending the full 533-entry / 193-entry lists
// from the real Delivery Order Sale form.
//
// 2026-09-07: the "Quantity & Packing" section was replaced with a copy of
// NewStockInward.tsx's "Quantity" section, field-for-field, at the user's
// request (they compared the two forms directly). What changed, underlying
// state keys unchanged (still `numArticles`/`packing`/`totalQty`/
// `weightType`/`packagingType`, still writing the same stock_movements
// columns — this was a UI/behavior change, not a schema change):
//   - "Number of Articles" relabeled "No of Barrels", now REQUIRED (was
//     optional), and got the same barrels×packing→Total Quantity auto-calc
//     Inward's No of Barrels field has (see onNumArticlesChange/
//     onPackingChange below) — previously these three fields were
//     independent and all optional.
//   - "Total Quantity" is now also REQUIRED (was optional).
//   - "Packing" lost its `type="number"` (Inward's own Packing field is
//     plain text) — purely cosmetic, values are handled as strings either
//     way.
//   - "Weight Type" (a KG/LTR radio-button pair) became "MOU (Measure of
//     Unit)", a KG/LTR **select** — same two choices, same underlying
//     `weightType` field/DB column, just a different widget matching
//     Inward's MOU field exactly.
//   - "Type" (a PACKAGING_TYPES select) was simply relabeled "Packing
//     Type" — same select, same options, same `packagingType` field.
// This means an Outward entry that used to skip Number of Articles no
// longer can — see this file's PARTY_COLUMN-decrement comment above, which
// is now accurate unconditionally rather than only "when filled in".
//
// 2026-09-07 (later, same day): "DO & Lot Details" reflowed to one line of
// Warehouse/DO Number/DO Date/Lot No/Lot Date followed by a second line of
// Product Name/Product Code, at the user's request (grid-cols-4 → -5, no
// field order change was needed). This ALSO added a Product Code field to
// Outward for the first time, matching Inward's own read-only auto-derived
// field — which required a real decision, asked via AskUserQuestion (user
// chose "add it, matching Inward"): Product Name here previously drew its
// options from PRODUCT_NAMES (stockMovementOptions.ts, plain strings, no
// codes) while Product Code only exists tied to PRODUCTS
// (stockInwardProducts.ts, {name, code} pairs) — the two lists' name
// strings don't reliably match each other (e.g. "Alpha Pinene 95 +ve" here
// vs. "Alpha Pinene 95 +ve 30-35" in PRODUCTS), so a code lookup against the
// old list would come back blank most of the time. Fixed by switching
// Product Name's own source to PRODUCTS too — same list Inward's dropdown
// offers, same code lookup on selection (see onChange below). This is a
// real, deliberate side effect worth knowing about: the exact option
// strings in Outward's Product Name dropdown changed (some old
// PRODUCT_NAMES entries have no exact match in PRODUCTS and vice versa) —
// flag if the user reports a product they used to be able to pick is now
// missing from the list. PRODUCT_NAMES/stockMovementOptions.ts itself is
// untouched and no longer imported here (still used elsewhere? — grep
// before removing it outright if that's ever asked).
// Product Code itself is UI-only here, same as it effectively is for
// Inward's own "existing lot" path: it's derived locally for the user's
// reference and is never written to stock_lots, because Outward's
// stock_lots decrement below only ever UPDATEs an existing lot's party
// column + quantity (never descriptive fields, never an INSERT) — the same
// "insert-only" convention documented for Inward (see PARTY_COLUMN comment
// above). There is no stock_movements.product_code column either (Inward
// doesn't write one there), so nothing about the save() logic changed.
//
// 2026-09-07 (still later): Party Name and Transporter switched from the
// two small hardcoded placeholder lists (PARTY_NAMES/TRANSPORTERS below —
// TODO'd since this module was first built, meant to eventually hold the
// real 533/193-entry lists) to a live query against the `customers` table,
// at the user's request. Only customers with a preferred_transporter on
// file appear in Party Name now (fulfilment_type — Self Pickup / Delivery
// / Both — is deliberately NOT filtered on, per the user's explicit ask to
// include both). Selecting a Party Name auto-fills Transporter with that
// customer's preferred_transporter (still a normal editable combobox
// afterward — this is a convenience prefill, not a lock, since the "Other"
// escape hatch and manual correction both still need to work). Transporter's
// own dropdown options are now the distinct preferred_transporter values
// found across those same customers, instead of the old short hardcoded
// list. See loadPartyTransporters() below. PARTY_NAMES/TRANSPORTERS consts
// are left in place, unused, per this module's "don't delete superseded
// code" convention — nothing in this file references them anymore.
//
// 2026-09-09: this page now also handles EDITING an existing Outward entry,
// via ?movementId=<id> in the URL — same conversion Inward went through on
// 2026-09-05 (see NewStockInward.tsx's own comment), for the same reason:
// src/components/OutwardEditModal.tsx (the old popup) was never updated
// when this create form's fields changed (No of Barrels required+auto-calc,
// MOU/Packing Type selects, trimmed Warehouse list, live customers-backed
// Party Name/Transporter), so editing an entry showed a visibly stale form.
// Rather than update the modal a second time, it's retired the same way
// InwardEditModal.tsx was — left on disk unused (src/pages/StockMovements.tsx
// no longer imports or renders it) rather than deleted, in case anything
// still references it. When movementId is present, this page fetches that
// one stock_movements row directly (self-contained, no store cache), pre-
// fills every field, and save() ports OutwardEditModal.tsx's own
// reconciliation logic: reverse the OLD entry's stock_lots decrement (add
// its quantity/barrels back to whichever lot the OLD warehouse+lot no
// matched), then re-apply the NEW (edited) decrement against whichever lot
// the NEW warehouse+lot no matches — both steps via adjustLotStock() (since
// 2026-10-26 the adjust_lot_stock database function: locked, never below 0,
// a refusal stops the save; was a best-effort adjustLot()), ported from
// the modal rather than upgraded to Inward's lotId-pinning fix, since
// Outward's decrement has no insert branch for that fix to matter to (a
// lot that isn't found is just skipped, on both the reversal and re-apply
// side — no way to spin off a duplicate row the way Inward's insert-or-
// update branch could). The plain "create a new entry" path (no
// movementId) is untouched by any of this.
// The Lot No auto-fill effect below is skipped entirely while editing
// (isEditing) — it exists to help populate a blank create-mode form from a
// lot the user is drawing down, which doesn't apply once every field is
// already populated from the movement being edited; running it anyway
// could also show a spurious "No stock found" warning purely because THIS
// SAME movement's own not-yet-reversed decrement is what's currently
// keeping that party column low.
//
// 2026-09-09 (later, same day): DO Number is no longer hand-typed — it's
// auto-generated, warehouse-prefixed (first 4 letters, uppercase — HARI/
// RELI/SWAS/BALA), sequential per warehouse, e.g. HARI-0001, HARI-0002, ...,
// never resetting. See DO_NUMBER_PREFIX/generateNextDoNumber below and the
// Warehouse-select effect that calls it the moment a Warehouse is picked
// (and regenerates on a Warehouse change, in create mode only — editing
// never regenerates, see that effect's own comment). Existing legacy plain-
// numeric DO Numbers (e.g. "90") are untouched and don't collide with or
// affect the new sequence — they simply never match a "<PREFIX>-####"
// pattern, so generateNextDoNumber ignores them entirely. A DB-level unique
// constraint (stock_movements_do_number_unique migration) guarantees no two
// entries ever share a DO Number even under concurrent saves for the same
// warehouse; save()'s create-mode path uses insertOutwardWithRetry to catch
// that constraint's 23505 violation and retry with a freshly-generated
// number rather than surfacing a raw DB error.
//
// 2026-09-12: added PDF/DOCX/Email to Client buttons, matching how
// NewQuote.tsx/NewOrder.tsx already do this. Outward entries carry no
// price/GST/bank data, so the generated document is a plain "Delivery
// Order" (see generateOutwardPDF in src/lib/pdfGenerator.ts; 2026-11-14 the
// DOCX button became JPEG — src/lib/outwardJpeg.ts), not a Proforma
// Invoice — no pricing table anywhere. buildOutwardData() assembles a
// StockMovement straight from current form state (mirroring
// movementPayload's own field mapping below) so all three work even
// before Save is clicked. Customer is resolved for the Email modal by
// matching Party Name against data.customers — a non-match (e.g. "Other")
// just leaves the To field blank, an expected fallback.
//
// 2026-11-03 (user decision): ONE DO, MANY PRODUCTS. One DO = ONE warehouse +
// ONE DO number + ONE OR MORE product lines, saved, printed (PDF / JPEG) and
// emailed as ONE document. Products in another warehouse need another DO (the
// DO number's prefix comes from the warehouse). The form is now:
//   1. Header, filled once — Warehouse → DO Number (generated as before,
//      never regenerated in edit mode), DO Date.
//   2. Product lines table — per row: Lot No, Lot Date, Product Name / Code
//      (from the lot), Billing Name, No of Barrels, Packing, Total Quantity,
//      Packing Type, MOU. Each row keeps the old single-lot behaviour: the lot
//      is looked up in the HEADER warehouse (findOutwardLot + that
//      warehouse's column), "Available at …", "From lot …", the barrels
//      auto-fill, the 25231ee rule (the lot's product picks the order line;
//      not in the order → red note, Save blocked) and the b14a218 rule (empty
//      or unknown Lot No clears that row's lot fields). "+ Add product" adds a
//      row, ✕ removes one (at least one stays). Totals under the table. The
//      old "Product (from order)" picker is gone — a row's order line comes
//      from its lot; two rows may not share a lot. (Later 2026-11-03, user
//      decision: they MAY share an order line — one product from 2+ lots;
//      that line's rows together must stay ≤ its remaining. "+ Add product"
//      can pick the line.)
//   3. Party, Transporter, Fulfilment Type, Note — once, as before.
// Changing the Warehouse clears every row's lot fields (they refill from the
// new warehouse's stock) and, for a new DO, regenerates the DO number.
// From the Dispatch board the form opens with one row per order line that
// still has barrels left (or the lines in ?lines=, for "+ New DO (another
// warehouse)"), Billing Name prefilled, lot fields empty.
// Save goes through the save_outward_do database function (supabase/
// migrations/20261103120000_outward_do_multi_line.sql): ONE transaction that
// writes one stock_movements row per line and changes every line's stock
// (edit: puts back every old line first). Any refusal saves nothing. This
// replaces the browser-side adjustLotStock() + insertOutwardWithRetry() /
// row update of 2026-10-26; the DO-number retry on 23505 is kept
// (saveOutwardDoWithRetry). See docs/dispatch_do_order_line.md.
//
// 2026-11-03 (later): "Wada" warehouse, NOT linked to stock (its lots are in
// another system). DO numbers W-0001…; every row field is typed (no lot
// lookup, no stock checks); from the Board the typed Billing Name picks the
// order line and the order rules still apply (wadaRowInfo / onBillingChange).
// Saving / deleting never touches stock_lots (20261103170000 migration). A
// saved DO can't be switched between Wada and a stock warehouse.
// 2026-11-18: stock warehouses — a row's lot can be picked by PRODUCT NAME:
// Product Name (now first) searches the products with barrels > 0 at the
// header warehouse; Lot No then lists that product's lots (oldest first,
// barrels after this DO's other rows, total). Picking a lot = typing its Lot
// No (same lookup / fill / checks). From the Board the search box starts with
// the order line's product name. Typing a Lot No still works. Wada unchanged.
// Helpers: src/lib/doLotPicker.ts.

import React, { useState, useEffect, useMemo, useRef } from 'react';
import ReactDOM from 'react-dom';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAppStore } from '../store';
import { supabase } from '../lib/supabase';
import { fetchAllRows } from '../lib/fetchAll';
import { Button } from '../components/ui';
import { SearchableCombobox } from '../components/SearchableCombobox';
// 2026-09-07: Product Name now draws from the same PRODUCTS list Inward
// uses (instead of stockMovementOptions.ts's plain-string PRODUCT_NAMES),
// so a Product Code can be looked up on selection — see the file-header
// comment above for why the two lists couldn't stay separate once Product
// Code was added.
import { PRODUCTS } from '../lib/stockInwardProducts';
import { lotBillingName, orderLineForRow, billingNameForRow, barrelsByOrderLine, orderOverMessage, orderLineLabel } from '../lib/doOrderLine';
import { billingNameFor, orderLineBillingName, LINE_ITEM_PRODUCT_NAMES } from '../lib/lineItemProducts';
import { ProductSelect } from '../components/ProductSelect';
import { PackingTypeSelect } from '../components/PackingTypeSelect';
import { usePackingTypes } from '../hooks/usePackingTypes';
import { StockLotOption, productMatches, dedupeLots, lotsContaining, groupLotsByProduct, sameName } from '../lib/doLotPicker';
import { isImportedEntry, orderLinesWithoutDo, doBarrelsByLine, DIRECT_DELIVERY, DIRECT_DELIVERY_STEP7_REMARK, isDirectDeliveryRemark } from '../lib/dispatchFlow';
import { Loader2, Plus, X, ImageIcon } from 'lucide-react';
import { Order, OrderItem, DispatchEntry, OutwardDO, OutwardDoLine } from '../lib/types';
import { fmtIST, canActOnDispatchBoard, dispatchOrderView, remainingByLine, outwardTransporterName, friendlyStockError, isNoStockWarehouse, DIRECT_TRANSPORTER, isDirectVehicle, PORTER, isPorter, WAREHOUSE_TRANSFER, OUTWARD_FULFILMENT_TYPES, TRANSFER_PARTIES, isTransferParty, isOutwardDeliveryType, fulfillmentLabel, loadingChargesFor } from '../lib/utils';
import { logActivity } from '../lib/activityLog';
import { packingTotalText } from '../lib/packingText';
import { generateOutwardPDF } from '../lib/pdfGenerator';
import { downloadOutwardJPEG } from '../lib/outwardJpeg';
import { SendEmailModal } from '../components/SendEmailModal';

// Combobox options — derived from PRODUCTS, the single source of truth also
// used for the Product Code auto-fill lookup below (same pattern as
// NewStockInward.tsx's own PRODUCT_NAME_OPTIONS).
const PRODUCT_NAME_OPTIONS = PRODUCTS.map(p => p.name);

// Single source of truth for "given a Product Name, what's its Product
// Code" — used by both the Product Name combobox's own onChange AND the
// Lot No auto-fill lookup below, so there's only ever one code-lookup path
// (2026-09-08: the Lot No auto-fill feature reuses this instead of matching
// against PRODUCTS a second time).
const codeForProductName = (name: string): string => PRODUCTS.find(p => p.name === name)?.code ?? '';
// 2026-11-19: ignores capitals / extra spaces and trims (lineItemProducts.ts).
const billingNameForProductName = (name: string): string => billingNameFor(name);

// MOU's own fixed option pair — pulled out to a const (was inline <option>s)
// so the component below can widen it with an out-of-list auto-filled value
// the same way it already does for Packing Type.
const MOU_OPTIONS = ['KG', 'LTR'];

const inputCls = "w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt transition-shadow";
const selectCls = "w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none appearance-none bg-[url('data:image/svg+xml,%3Csvg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'10\\' height=\\'6\\'%3E%3Cpath d=\\'M1 1l4 4 4-4\\' stroke=\\'%23888\\' stroke-width=\\'1.5\\' fill=\\'none\\' stroke-linecap=\\'round\\'/%3E%3C/svg%3E')] bg-no-repeat bg-[right_9px_center] pr-[26px] cursor-pointer focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt";
const labelCls = "block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]";
const sectionHeaderCls = "font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-red-mrt mb-[12px] pb-[7px] border-b border-g200";
const cardCls = "bg-white border border-g200 p-[18px_20px]";

// Outward's own Warehouse list. Originally also offered WADA and a
// free-text "Other" (distinct from Inward's 4-option list); both were
// removed from the dropdown 2026-09-07 at the user's request. The
// isOtherWarehouse/otherWarehouse form logic below is left in place but is
// now unreachable (form.warehouse can never be 'Other' again) rather than
// torn out, in case "Other" is ever wanted back — same "leave it, don't
// delete" convention used elsewhere in this module (StockLotModal.tsx,
// InwardEditModal.tsx). PARTY_COLUMN's WADA entry was removed outright
// (2026-09-11) rather than kept as dead data, since qty_wada no longer
// exists as a stock_lots column at all — see
// supabase/migrations/20260911150000_stock_summary_drop_wada_columns.sql.
// 2026-11-03: "Wada" is back, as a NO-STOCK warehouse (Outward / DO only):
// its lots live in another system, so a Wada DO never touches stock_lots —
// see isNoStockWarehouse below and docs/dispatch_do_order_line.md.
const WAREHOUSES = ['Hariom', 'Reliable', 'Swastik', 'BALAJI', 'Wada'];
// Wada rows are fully manual — Lot No is free text (no lot lookup, no stock
// checks, nothing cleared when it changes) and every field is typed.

// Party/godown → the stock_lots quantity column it feeds. Only the 4 known
// parties have an entry — "Other" (and any custom typed name) intentionally
// has none, so the decrement step below skips it.
const PARTY_COLUMN: Record<string, string> = {
  Hariom: 'qty_hariom',
  Reliable: 'qty_reliable',
  Swastik: 'qty_swastik',
  BALAJI: 'qty_balaji',
};

// Superseded 2026-09-07 — Party Name/Transporter now come live from the
// `customers` table (see loadPartyTransporters() in the component below).
// Left here unused rather than deleted, per this module's convention.
const PARTY_NAMES = [
  'A P INK', 'AARAV FRAGRANCES & FLAVOURS PVT. LTD.', 'ASIAN PAINTS LTD', 'BERGER PAINTS INDIA LTD',
  'GRASIM INDUSTRIES LIMITED', 'ITC LIMITED', 'ROBERTET INDIA PRIVATE LIMITED', 'SHALIMAR PAINTS LTD', 'Other',
];
const TRANSPORTERS = [
  'A H TRANSPORT', 'AASHIRWAD GOODS CARRIES', 'ABHINAV TRANSPORT (INDIA) PVT. LTD.', 'VRL LOGISTICS',
  'YASHWANT TRANSPORT', 'Other',
];

// THE lot an Outward entry draws from: wh_lot_no matched case-insensitively
// (ilike), first row in a FIXED order — stock_lots has duplicate wh_lot_no
// rows, so without one, save and delete could pick different rows.
// 2026-10-26: keep in sync with delete_outward_movement (supabase/migrations/
// 20261026120000_dispatch_delete_with_dos.sql), which puts the stock back.
const findOutwardLot = (lotNo: string) => supabase.from('stock_lots').select('*').ilike('wh_lot_no', lotNo)
  .order('serial_no', { ascending: true, nullsFirst: false })
  .order('created_at', { ascending: true })
  .order('id', { ascending: true })
  .limit(1);

// 2026-09-09: DO Number auto-generation, replacing free-hand entry.
// 2026-09-19: prefix shortened from each warehouse's first 4 letters to just
// its first letter (e.g. Reliable -> "R-0001") — a literal map (not derived
// via .slice(0,1).toUpperCase()) so the exact prefixes stay obvious and
// stable even if a warehouse's display name ever changes. The 4 warehouses
// below happen to all start with a different letter, so single-letter
// prefixes can't collide with each other today — if a future warehouse is
// added whose name starts with H/R/S/B, give it a different prefix letter
// here rather than relying on .slice(0,1). No entry for 'Other' — DO Number
// generation only applies to the 4 known warehouses this form's own dropdown
// offers (isOtherWarehouse is otherwise unreachable, see the WAREHOUSES
// comment above). Existing entries saved under the old 4-letter prefixes
// (e.g. "BALA-0002") are untouched — they simply don't match the new
// single-letter pattern, so the per-warehouse sequence below starts fresh at
// -0001 under the new prefix rather than continuing the old one.
const DO_NUMBER_PREFIX: Record<string, string> = {
  Hariom: 'H',
  Reliable: 'R',
  Swastik: 'S',
  BALAJI: 'B',
  // 2026-11-03: W-0001, W-0002 … (no hand-typed history, so no start number).
  Wada: 'W',
};

// 2026-11-02 (user decision): each warehouse's sequence continues from the
// number the team had reached when DO numbers were typed by hand. The next
// DO is never lower than these (e.g. first auto number for BALAJI = B-0810);
// once saved DOs go past it, the normal "highest + 1" rule takes over.
const DO_NUMBER_START: Record<string, number> = {
  BALAJI: 810,
  Swastik: 12,
  Reliable: 70,
  Hariom: 179,
};

// Next DO Number for `warehouse`: "<PREFIX>-0001", zero-padded to 4 digits,
// sequential per warehouse, never resets. Fetches every do_number starting
// with "<PREFIX>-" (cheap ilike prefix filter, scoped to Outward rows —
// Inward has no DO Number concept and always writes null), then validates
// each against the exact ^PREFIX-\d{4}$ shape in JS before taking the
// highest numeric suffix — guards against a near-miss value (extra digits,
// non-numeric suffix) being misread as part of the sequence. Existing
// legacy plain-numeric DO Numbers (e.g. "90") never match this prefix
// pattern at all, so they're ignored automatically — no separate filtering
// needed for them, exactly as intended.
async function generateNextDoNumber(warehouse: string): Promise<string> {
  const prefix = DO_NUMBER_PREFIX[warehouse];
  if (!prefix) return '';
  // 2026-12-19: numbers only go up — id_counters 'DO-<prefix>' is the last DO number handed
  // out (a DB trigger refuses any new DO number not above it), so a deleted DO's number is
  // never given out again. The saved DOs are still read in case the counter can't be.
  const [{ data }, counter] = await Promise.all([
    fetchAllRows(() => supabase
      .from('stock_movements')
      .select('do_number')
      .eq('type', 'outward')
      .ilike('do_number', `${prefix}-%`)
      .order('id')),
    supabase.from('id_counters').select('last_no').eq('series', `DO-${prefix}`).maybeSingle(),
  ]);
  const pattern = new RegExp(`^${prefix}-(\\d{4})$`);
  let max = Number(counter.data?.last_no) || 0;
  for (const row of (data ?? []) as { do_number: string | null }[]) {
    const match = pattern.exec(row.do_number || '');
    if (match) {
      const n = parseInt(match[1], 10);
      if (n > max) max = n;
    }
  }
  const next = Math.max(max + 1, DO_NUMBER_START[warehouse] ?? 1);
  return `${prefix}-${String(next).padStart(4, '0')}`;
}

// 2026-11-03: saves the WHOLE DO (every line + its stock) in one database
// transaction — save_outward_do. A new DO whose number someone else just
// took fails with 23505 (unique do_number + do_line_no, see the migration):
// retried with a freshly generated number, as insertOutwardWithRetry did.
// onRetryDoNumber keeps the visible DO Number in step with the number tried.
// An edit never changes the DO number, so it is never retried.
type SaveDoResult = { do_number: string; ids: string[]; before: any[]; after: any[] };
async function saveOutwardDoWithRetry(
  movementId: string | null,
  header: Record<string, any>,
  lines: Record<string, any>[],
  actor: string | null,
  onRetryDoNumber: (doNumber: string) => void,
  maxAttempts = 3,
): Promise<{ error: any; result?: SaveDoResult }> {
  let attemptHeader = header;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const { data, error } = await supabase.rpc('save_outward_do', {
      p_movement_id: movementId, p_header: attemptHeader, p_lines: lines, p_actor: actor,
    });
    if (!error) return { error: null, result: data as SaveDoResult };
    if (movementId || error.code !== '23505' || attempt === maxAttempts - 1) return { error };
    const nextDoNumber = await generateNextDoNumber(header.warehouse);
    attemptHeader = { ...attemptHeader, do_number: nextDoNumber };
    onRetryDoNumber(nextDoNumber);
  }
  return { error: new Error('Could not save the DO after several attempts — please try again.') };
}

// 2026-10-05: the same form can also be opened from the Dispatch board
// (Step 6 "Transporter & DO" → "DO issued ✓" button).
// 2026-10-06: that no longer happens in a popup. Dispatch.tsx now navigates
// to this same page as a normal full page (like New Enquiry):
//   /stock-movements/new-outward?fromDispatch=1&orderRef=<order id>&round=<n>&plannedAt=<iso>
// The page finds the order in the store and prefills the form once.
// 2026-11-03: &lines=<seq,seq> = "+ New DO (another warehouse)" — rows only
// for those order lines.
const DISPATCH_BOARD_PATH = '/dispatch';

// Warehouse + Lot No as one comparable key (lot match is case-insensitive).
const lotKeyOf = (warehouse: string, lotNo: string) => `${warehouse}|${lotNo.trim().toLowerCase()}`;
const sameLot = (a: string, b: string) => !!a.trim() && a.trim().toLowerCase() === b.trim().toLowerCase();

// 2026-10-12: Fulfilment Type is now required and must be one of these two
// ("Both" is a customer-level value, not something one Outward entry can be).
// 2026-11-14: + "Direct Transporter" — works exactly like Delivery (see
// isOutwardDeliveryType in utils.ts).
// 2026-11-21: + "Warehouse Transfer" — works like Delivery for now. The list
// lives in utils.ts (OUTWARD_FULFILMENT_TYPES).
const FULFILMENT_TYPES = OUTWARD_FULFILMENT_TYPES;

// The Outward list view (StockMovements.tsx) an entry belongs in — Saved or
// Email Sent sub-tab, Delivery / Self Pickup / Direct Transporter pill. Same
// URL params that page reads on load.
const outwardListPath = (emailSent: boolean, fulfilmentType?: string | null) => {
  const type = fulfilmentType === 'Self Pickup' ? 'self_pickup'
    : fulfilmentType === 'Delivery' ? 'delivery'
    : isPorter(fulfilmentType) ? 'porter'
    : isDirectVehicle(fulfilmentType) ? 'direct_transporter'
    : fulfilmentType === WAREHOUSE_TRANSFER ? 'warehouse_transfer'
    : 'not_set';
  return `/stock-movements?tab=outward&sub=${emailSent ? 'emailSent' : 'saved'}&type=${type}`;
};

// 2026-10-15: the "unsaved draft" (added 2026-10-13) was removed at the
// user's request — leaving the form without Save keeps NOTHING, and the form
// always opens clean: the order prefill (from the Dispatch board), an empty
// form (plain New Outward) or the saved record (Edit). Old drafts the
// previous version left in localStorage ("outwardDraft:…") are deleted here
// so they can never come back.
function clearOldOutwardDrafts() {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('outwardDraft:')) keys.push(k);
    }
    keys.forEach(k => localStorage.removeItem(k));
  } catch { /* storage unavailable — nothing to clean */ }
}

// ── The DO: header (once) + product lines ──────────────────────────────────
const emptyHeader = {
  warehouse: '', otherWarehouse: '', doNumber: '', doDate: '',
  partyName: '', otherParty: '', transporter: '', otherTransporter: '', fulfilmentType: '', note: '',
};
type Header = typeof emptyHeader;

// One product line (one stock_movements row). Total Quantity is never stored
// here — it is always No of Barrels × Packing (lineTotal).
type Line = {
  key: string;
  lotNo: string; lotDate: string; productName: string; productCode: string; billingName: string;
  // 2026-12-23 (user): Factory Lot No, as on the Inward form — filled from the lot (stock_lots.fact_lot_no),
  // editable, optional; Wada: typed. Saved on the DO line only (stock_movements.fact_lot_no), never on the lot.
  factLotNo: string;
  numArticles: string; packing: string; packagingType: string; weightType: string;
  orderLineSeq: number | null;     // the order line this row is for (from its lot)
  billingTyped: boolean;           // plain New Outward: the user typed their own Billing Name
  userBarrelsKey: string | null;   // Warehouse + Lot No the user typed their own No of Barrels for
  autoBarrels: string | null;      // what the barrels auto-fill last put in
  lotTouched: boolean;             // false = a saved row whose Lot No / Warehouse wasn't changed yet
  lotFilled: boolean;              // a lot has filled this row (so there is something to clear)
  savedTotal?: number | null;      // edit: total_qty as saved
  // 2026-11-03: the order line the user picked for this row with "+ Add
  // product" (Board / linked DO). Wins over the matcher whenever the row's lot
  // (or, for Wada, its Billing Name) matches it, and survives a lot clear.
  // billingName = the line's billing name (orderLineBillingName, 2026-11-19).
  pin: { seq: number; billingName: string } | null;
  // 2026-11-21 (user rule — replaces the 2026-11-19 read-only order name):
  // productName is the Product Name box's own text — typeable on every row,
  // the Lot No list shows the lots whose stock product name CONTAINS it
  // (lotsContaining, grouped by product), and a lot (picked or typed) sets it
  // to the lot's exact stock product name. Saved as typed / picked.
  // productSeed = the ORDER LINE's Product Name the row was prefilled with
  // (Board prefill / "+ Add product" for a line; null otherwise) — such a row
  // keeps its Billing Name and order line when a lot is picked.
  productSeed: string | null;
  // 2026-11-19: the order line a Board-prefilled / "+ Add product" row started
  // with (seededLine). Emptying the Lot No puts the row back to it (clearedLine)
  // — its billing name, not blank. Unlike `pin` it never wins a match.
  seed: { seq: number; billingName: string } | null;
  // 2026-12-15 (Wada dropdowns): what Product Name / Code / Billing Name were
  // last filled with automatically (from the order or from a pick in another
  // of the three boxes). A pick may replace a box that is empty or still holds
  // that value — never one the user chose themself.
  wadaAuto: WadaAuto;
};
type WadaAuto = { productName: string; productCode: string; billingName: string };
const NO_WADA_AUTO: WadaAuto = { productName: '', productCode: '', billingName: '' };
let lineCounter = 0;
const newLine = (p: Partial<Line> = {}): Line => ({
  key: `line${++lineCounter}`,
  lotNo: '', lotDate: '', factLotNo: '', productName: '', productCode: '', billingName: '',
  numArticles: '', packing: '', packagingType: '', weightType: '',
  orderLineSeq: null, billingTyped: false, userBarrelsKey: null, autoBarrels: null,
  lotTouched: true, lotFilled: false, pin: null,
  productSeed: null, seed: null, wadaAuto: NO_WADA_AUTO,
  ...p,
});
// A row prefilled from an order line (Board prefill / "+ Add product"):
// Billing Name = the line's billing name, Product Name = the line's Product
// Name exactly as saved (editable, 2026-11-21), the order line and `seed`.
const seededLine = (p: Partial<Line> & { billingName: string; productSeed: string }): Line =>
  newLine({
    ...p, productName: p.productSeed,
    seed: p.orderLineSeq != null ? { seq: p.orderLineSeq, billingName: p.billingName } : null,
  });

// ── Product / lot pickers (2026-11-18) ───────────────────────────────────────

// A dropdown in a portal under its input (the products table scrolls
// sideways, which would clip an absolute one) — same approach as
// SearchableCombobox. Closes on a click outside, page scroll or resize.
function useCellPopover() {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const anchorRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const show = () => {
    const r = anchorRef.current?.getBoundingClientRect();
    if (r) setPos({ top: r.bottom + 2, left: r.left, width: r.width });
    setOpen(true);
  };
  useEffect(() => {
    if (!open) return;
    const inside = (t: EventTarget | null) => !!t && (anchorRef.current?.contains(t as Node) || popRef.current?.contains(t as Node));
    const outside = (e: MouseEvent) => { if (!inside(e.target)) setOpen(false); };
    // 2026-11-19: a text box scrolling its OWN text (a long product name
    // scrolls back to its start when another box takes focus) never moves the
    // anchor — ignore it, or clicking from one row's box into another's
    // closes the popup it just opened.
    const isTextField = (t: EventTarget | null) => t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement;
    const scroll = (e: Event) => { if (!inside(e.target) && !isTextField(e.target)) setOpen(false); };
    const resize = () => setOpen(false);
    document.addEventListener('mousedown', outside);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', resize);
    return () => {
      document.removeEventListener('mousedown', outside);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', resize);
    };
  }, [open]);
  return { open, setOpen, show, pos, anchorRef, popRef };
}

type ProductOption = { name: string; code: string; barrels: number; lots: number };
// 2026-11-21: the Product Name box is plain text the user can type (every row,
// Board rows too); while typing it suggests the products in stock at the
// warehouse that match. Its text is what the Lot No list filters on.
function ProductPickerCell({ value, options, warehouse, loading, className, title, onType, onPick }: {
  value: string; options: ProductOption[]; warehouse: string; loading: boolean; className: string; title?: string;
  onType: (v: string) => void; onPick: (name: string) => void;
}) {
  const p = useCellPopover();
  return (
    <div ref={p.anchorRef} className="relative">
      <input className={className} value={value} title={title} placeholder="Type product…" autoComplete="off"
        onFocus={p.show}
        // 2026-11-19: a click opens it too — e.g. after Escape, the box still has focus.
        onClick={() => { if (!p.open) p.show(); }}
        onChange={e => { onType(e.target.value); if (!p.open) p.show(); }}
        onKeyDown={e => { if (e.key === 'Escape') p.setOpen(false); }} />
      {p.open && p.pos && ReactDOM.createPortal(
        <div ref={p.popRef} style={{ position: 'fixed', top: p.pos.top, left: p.pos.left, minWidth: Math.max(p.pos.width, 300), zIndex: 9999 }}
          className="bg-white border border-g200 rounded-[3px] shadow-lg max-h-[260px] overflow-y-auto">
          {options.length === 0
            ? <div className="px-2.5 py-2 text-[12px] text-g500">
                {!warehouse ? 'Select a Warehouse first.' : loading ? 'Loading stock…' : `No product with stock at ${warehouse} matches “${value.trim()}”.`}
              </div>
            : options.map(o => (
              <div key={o.name} onMouseDown={e => { e.preventDefault(); onPick(o.name); p.setOpen(false); }}
                className="px-2.5 py-1.5 cursor-pointer text-[12px] text-blk hover:bg-g100 flex items-baseline gap-3">
                <span className="flex-1">{o.name}{o.code && <span className="ml-1.5 font-mono text-[10.5px] text-g500">{o.code}</span>}</span>
                <span className="text-[11px] text-g600 whitespace-nowrap">{o.barrels} brl · {o.lots} lot{o.lots === 1 ? '' : 's'}</span>
              </div>
            ))}
        </div>,
        document.body,
      )}
    </div>
  );
}

type LotPickRow = StockLotOption & { left: number; usedRows: number[]; usedBarrels: number };
// The Lot No list: 2026-11-21 grouped by stock product name (a header row
// with the full name, then its lots: Lot No | Barrels, oldest first), lots on
// another row greyed, "Total in <warehouse>".
function LotListPanel({ popRef, pos, lots, value, warehouse, onPick }: {
  popRef: React.RefObject<HTMLDivElement | null>; pos: { top: number; left: number; width: number };
  lots: LotPickRow[]; value: string; warehouse: string; onPick: (lotNo: string) => void;
}) {
  const groups = groupLotsByProduct(lots);
  const total = lots.reduce((s, l) => s + l.left, 0);
  return (
    <div ref={popRef} style={{ position: 'fixed', top: pos.top, left: pos.left, minWidth: Math.max(pos.width, 280), zIndex: 9999 }}
      className="bg-white border border-g200 rounded-[3px] shadow-lg">
      <div className="grid grid-cols-[1fr_90px] gap-2 px-2.5 py-1 border-b border-g200 font-mono text-[8.5px] font-bold tracking-[1px] uppercase text-g500">
        <span>Lot No</span><span className="text-right">Barrels</span>
      </div>
      <div className="max-h-[300px] overflow-y-auto">
        {groups.map(g => <React.Fragment key={g.name}>
        <div data-lot-group className="px-2.5 pt-1.5 pb-1 bg-g100 border-y border-g200 text-[11px] font-semibold text-blk">{g.name}</div>
        {g.lots.map(o => {
          const usedTip = o.usedRows.length ? `Row ${o.usedRows.join(' + ')} of this DO uses ${o.usedBarrels} — ${o.left} left` : undefined;
          const blocked = o.usedRows.length > 0;
          return (
            <div key={o.lotNo} title={blocked ? `${usedTip}. A lot can be on one row only — change that row's barrels instead.` : undefined}
              onMouseDown={e => { e.preventDefault(); if (blocked) return; onPick(o.lotNo); }}
              className={`grid grid-cols-[1fr_90px] gap-2 px-2.5 py-1.5 text-[12px] ${blocked ? 'text-g400 cursor-not-allowed' : 'text-blk cursor-pointer hover:bg-g100'} ${sameLot(o.lotNo, value) ?'bg-red-lt/40' : ''}`}>
              <span className="font-mono pl-2">{o.lotNo}</span>
              <span className="text-right">
                {blocked ? <><s className="text-g400">{o.barrels}</s> {o.left} left</> : o.left}
              </span>
            </div>
          );
        })}
        </React.Fragment>)}
      </div>
      <div className="px-2.5 py-1.5 border-t border-g200 text-[11.5px] text-g600">
        Total in {warehouse}: <strong className="text-blk">{total} barrel{total === 1 ? '' : 's'}</strong>
      </div>
    </div>
  );
}

// 2026-11-21: opens on focus / click even when there is nothing to list, to
// say why (`emptyMsg`: no warehouse, loading, no stock matching the name).
// Typing a Lot No by hand still works.
function LotPickerCell({ id, value, lots, emptyMsg, warehouse, className, title, onType, onPick }: {
  id: string; value: string; lots: LotPickRow[]; emptyMsg: string; warehouse: string; className: string; title?: string;
  onType: (v: string) => void; onPick: (lotNo: string) => void;
}) {
  const p = useCellPopover();
  return (
    <div ref={p.anchorRef} className="relative">
      <input id={id} className={className} value={value} title={title} autoComplete="off"
        placeholder="Pick or type…"
        onFocus={p.show}
        onClick={() => { if (!p.open) p.show(); }}
        onChange={e => { onType(e.target.value); }}
        onKeyDown={e => { if (e.key === 'Escape') p.setOpen(false); }} />
      {p.open && p.pos && ReactDOM.createPortal(
        lots.length > 0
          ? <LotListPanel popRef={p.popRef} pos={p.pos} lots={lots} value={value} warehouse={warehouse}
              onPick={lotNo => { onPick(lotNo); p.setOpen(false); }} />
          : <div ref={p.popRef} style={{ position: 'fixed', top: p.pos.top, left: p.pos.left, minWidth: Math.max(p.pos.width, 260), zIndex: 9999 }}
              className="bg-white border border-g200 rounded-[3px] shadow-lg px-2.5 py-2 text-[12px] text-g500">
              {emptyMsg}
            </div>,
        document.body,
      )}
    </div>
  );
}
// b14a218 for one row: every lot field emptied (Lot No itself stays). A row
// pinned to an order line goes back to that line; 2026-11-19: so does a Board-
// prefilled row (its seed) — with the line's BILLING name.
// 2026-11-21: the Product Name text stays (it is the user's own text now, and
// what the Lot No list filters on).
const clearedLine = (l: Line): Line => {
  const back = l.pin ?? l.seed;
  return {
    ...l, lotDate: '', factLotNo: '', productCode: '', billingName: back?.billingName ?? '',
    numArticles: '', packing: '', packagingType: '', weightType: '',
    orderLineSeq: back?.seq ?? null, billingTyped: false, userBarrelsKey: null, autoBarrels: null, lotFilled: false,
  };
};

// Returns a finite number, or null if v is empty/not a valid number (never NaN, never "" as 0).
const parseNum = (v: string): number | null => {
  const t = (v ?? '').trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};
// 2026-11-03 (later, user's rule): No of Barrels when a row's lot is entered
// (or its Lot No / the header Warehouse changes) = EXACTLY the lot's barrels
// at the header warehouse in Stock Summary (the stock_lots party column, the
// "Available at …" figure) — NOT capped by what the order still needs (the
// cap added in c168940 is removed). The user then edits it down; an order
// over-dispatch is a row problem that blocks Save, never changed for them.
// No stock there → empty (the "No stock found" note blocks Save). Edit mode,
// the DO's own saved lot back → its saved barrels (that lot's Stock Summary
// figure already has this DO taken off).
export const barrelsForLot = (available: number, ownSaved: number | null): string =>
  ownSaved !== null ? String(ownSaved) : available > 0 ? String(available) : '';

const lineTotal = (l: Line): number | null => {
  const b = parseNum(l.numArticles), p = parseNum(l.packing);
  return b !== null && p !== null ? b * p : null;
};

// What the Lot No lookup found: the lot's own details and its barrels at the
// header warehouse. key = the Warehouse + Lot No it was looked up for.
type LotDetails = {
  lotNo: string; productName: string; productCode: string; packing: string;
  packagingType: string; weightType: string; inwardDate: string; factLotNo: string; available: number;
};
type Lookup = { key: string; lot: LotDetails | null };

// Board prefill: one row per order line (the given seqs, else every line
// with barrels left), Billing Name = the line's billing name (2026-11-19:
// orderLineBillingName — never the full product name), Product Name box = the
// line's Product Name exactly as saved (productSeed), lot fields empty.
function dispatchRowsFor(o: Order, entries: DispatchEntry[], seqs: number[] | null): Line[] {
  const remaining = remainingByLine(o, entries);
  const items = seqs ? o.items.filter(i => seqs.includes(i.seq)) : o.items.filter(i => (remaining.get(i.seq) ?? 0) > 0);
  const rows = items.map(i => seededLine({ billingName: orderLineBillingName(i), productSeed: i.desc ?? '', orderLineSeq: i.seq }));
  return rows.length ? rows : [newLine()];
}

// 2026-12-15 (user rule): the MOU for an order line's rate basis — the order
// form's default is "Per kg". MOU offers KG / LTR only, so any other basis
// (Per Unit / Drum / Can) leaves it blank.
export const mouForPriceBasis = (basis: string | null | undefined): string => {
  const b = (basis || 'Per kg').trim().toLowerCase();
  if (b === 'per kg' || b === 'per mt') return 'KG';
  if (b === 'per ltr' || b === 'per kl') return 'LTR';
  return '';
};
const normProduct = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
const productCodeFor = (name: string): string => {
  const n = normProduct(name);
  return n ? PRODUCTS.find(p => normProduct(p.name) === n)?.code ?? '' : '';
};

// 2026-12-15 (user rule): Warehouse = Wada on a DO from the Board — each row
// for an order line is filled from Dispatch's copy of that line (rowsOrder):
// Product Name, Product Code (product master), Billing Name, No of Barrels =
// what the line still needs (split across its rows, first row first),
// Packing, Packing Type, MOU. Lot No / Lot Date stay for the user. Only EMPTY
// fields are filled — anything already typed is kept. Rows with no order line
// are left alone. Leaving Wada clears these (onWarehouseChange → clearedLine).
export function wadaPrefillRows<L extends {
  orderLineSeq: number | null; productName: string; productCode: string; billingName: string;
  numArticles: string; packing: string; packagingType: string; weightType: string;
}>(lines: L[], items: OrderItem[], remaining: Map<number, number>, onlyIndex?: number): L[] {
  const left = new Map(remaining);
  // Barrels the user already typed on a row count against its line first.
  for (const l of lines) {
    const n = Number(l.numArticles);
    if (l.orderLineSeq != null && l.numArticles.trim() && Number.isFinite(n)) left.set(l.orderLineSeq, Math.max(0, (left.get(l.orderLineSeq) ?? 0) - n));
  }
  // 2026-12-15 (later): onlyIndex = fill just that row (a row added with
  // "+ Add product" / "+ Lot" while Wada is selected); its barrels = what the
  // line needs after every other row's barrels. The other rows stay as they are.
  return lines.map((l, idx) => {
    if (onlyIndex != null && idx !== onlyIndex) return l;
    const item = l.orderLineSeq == null ? undefined : items.find(i => i.seq === l.orderLineSeq);
    if (!item) return l;
    const fill = (cur: string, v: string) => (cur.trim() ? cur : v);
    const productName = fill(l.productName, (item.desc ?? '').trim());
    let numArticles = l.numArticles;
    if (!numArticles.trim()) {
      const n = left.get(item.seq) ?? 0;
      numArticles = n > 0 ? String(n) : '';
      left.set(item.seq, 0);
    }
    return {
      ...l, productName,
      productCode: fill(l.productCode, productCodeFor(productName) || productCodeFor(item.desc ?? '')),
      billingName: fill(l.billingName, orderLineBillingName(item)),
      numArticles,
      packing: fill(l.packing, (item.packing ?? '').toString().trim()),
      packagingType: fill(l.packagingType, (item.packingType ?? '').trim()),
      weightType: fill(l.weightType, mouForPriceBasis((item as OrderItem).priceBasis)),
    };
  });
}

// 2026-12-15 (Wada dropdowns): Product Name / Code / Billing Name that still
// hold the order line's own values count as automatic (a pick may replace them).
const withOrderAuto = (l: Line, items: OrderItem[]): Line => {
  const item = l.orderLineSeq == null ? undefined : items.find(i => i.seq === l.orderLineSeq);
  if (!item) return l;
  const name = (item.desc ?? '').trim();
  const same = (a: string, b: string) => !!a.trim() && normProduct(a) === normProduct(b);
  return {
    ...l,
    wadaAuto: {
      productName: same(l.productName, name) ? l.productName : l.wadaAuto.productName,
      productCode: same(l.productCode, productCodeFor(name)) ? l.productCode : l.wadaAuto.productCode,
      billingName: same(l.billingName, orderLineBillingName(item)) ? l.billingName : l.wadaAuto.billingName,
    },
  };
};

// Wada dropdown lists — the ONE product master (PRODUCTS), as in Orders /
// Dispatch: names (hint = code), codes (hint = name), distinct billing names.
const WADA_NAME_HINT: Record<string, string> = Object.fromEntries(LINE_ITEM_PRODUCT_NAMES.map(n => [n, productCodeFor(n)]));
const WADA_CODES: string[] = PRODUCTS.map(p => p.code).filter((c, i, a) => !!c && a.indexOf(c) === i);
const WADA_CODE_HINT: Record<string, string> = Object.fromEntries(PRODUCTS.map(p => [p.code, p.name]));
const WADA_BILLING_NAMES: string[] = [...new Map(PRODUCTS.filter(p => p.billingName?.trim()).map(p => [normProduct(p.billingName), p.billingName.trim()])).values()]
  .sort((a, b) => a.localeCompare(b));

// The page itself is a thin shell: the form below is re-created from scratch
// (fresh state, fresh prefill / saved record) whenever the thing being filled
// in changes (another order / round, another entry, or plain New Outward).
export function NewStockOutward() {
  const [searchParams] = useSearchParams();
  const movementId = searchParams.get('movementId');
  const orderRef = searchParams.get('orderRef') || '';
  const fromDispatch = !movementId && searchParams.get('fromDispatch') === '1' && !!orderRef;
  // 2026-10-16: `saved` changes after every save from the Board, so the form
  // reloads the entry fresh (edit mode) instead of keeping stale state.
  const formKey = movementId ? `edit:${movementId}:${searchParams.get('saved') || ''}:${searchParams.get('view') === '1' ? 'view' : ''}`
    : fromDispatch ? `dispatch:${orderRef}:${Number(searchParams.get('round')) || 1}:${searchParams.get('lines') || ''}`
    : 'new';
  useEffect(() => { clearOldOutwardDrafts(); }, []);
  return <OutwardForm key={formKey} />;
}

function OutwardForm() {
  const navigate = useNavigate();
  const { user, activeDoer, data, isReadOnlyUser } = useAppStore();
  const [searchParams] = useSearchParams();
  const movementId = searchParams.get('movementId');
  const isEditing = !!movementId;
  // 2026-12-19: ?view=1 (the DO number link on /bhiwandi) — the saved DO, read-only:
  // every field locked (one disabled <fieldset>), no add / remove rows, and only
  // PDF / JPEG / Back. Loading a saved DO writes nothing, so neither does this view.
  // Stock Movements' Edit (no view=1) is unchanged.
  const viewOnly = isEditing && searchParams.get('view') === '1';

  // 2026-10-06: opened from the Dispatch board's Step 6 "DO issued ✓".
  const orderRef = searchParams.get('orderRef') || '';
  // 2026-10-16: boardLink = opened from the Board, new DO OR an existing one
  // ("Open DO → Email to Client") — Back goes to the board. fromDispatch
  // stays "new DO from the Board" only (order prefill, Billing Name rules…).
  const boardLink = searchParams.get('fromDispatch') === '1' && !!orderRef;
  const fromDispatch = !isEditing && boardLink;
  const dispatchRound = Number(searchParams.get('round')) || 1;
  const dispatchPlannedAt = searchParams.get('plannedAt') || '';
  const dispatchRemark = searchParams.get('remark') || '';
  const linesParam = searchParams.get('lines');
  const prefillSeqs = linesParam ? linesParam.split(',').map(Number).filter(n => Number.isFinite(n)) : null;
  // 2026-10-12: a Self Pickup card's Step 6 opens this form with Fulfilment
  // Type prefilled as Self Pickup (still editable).
  // 2026-11-14: 'direct_transporter' comes from "Open new DO for the rest" on a
  // Direct Transporter DO (that link always sets fromDispatch=1 + orderRef).
  const fulfilmentParam = fromDispatch ? searchParams.get('fulfilment') : null;
  const dispatchFulfilment = fulfilmentParam === 'self_pickup' ? 'Self Pickup'
    : fulfilmentParam === 'porter' || fulfilmentParam === 'portal' ? PORTER
    : fulfilmentParam === 'direct_transporter' ? DIRECT_TRANSPORTER
    : fulfilmentParam === 'warehouse_transfer' ? WAREHOUSE_TRANSFER : '';

  const [header, setHeader] = useState<Header>(emptyHeader);
  const [lines, setLines] = useState<Line[]>(() => [newLine()]);
  const headerRef = useRef(header); headerRef.current = header;
  const linesRef = useRef(lines); linesRef.current = lines;
  const [lookups, setLookups] = useState<Record<string, Lookup>>({});
  const lookupsRef = useRef(lookups); lookupsRef.current = lookups;

  // 2026-10-12: stock_movements.email_sent_at of the DO being edited (null =
  // still in the Saved sub-tab). Set by markOutwardEmailSent below.
  const [emailSentAt, setEmailSentAt] = useState<string | null>(null);
  const [fulfilmentError, setFulfilmentError] = useState(false);
  // 2026-10-26: Transporter is required for Delivery (the DO email names it).
  const [transporterError, setTransporterError] = useState(false);

  // Where to go on Back / Cancel.
  const goBack = () => navigate(boardLink ? DISPATCH_BOARD_PATH : outwardListPath(!!emailSentAt, header.fulfilmentType || 'Delivery'));
  // 2026-10-16: the order + round this DO belongs to (stock_movements.order_id /
  // dispatch_round) — from the saved row in edit mode, else from the Board URL.
  const [linkedOrder, setLinkedOrder] = useState<{ orderId: string; round: number } | null>(
    fromDispatch ? { orderId: orderRef, round: dispatchRound } : null);
  // Green note after Email to Client completed Step 6 (or why it didn't).
  const [emailResult, setEmailResult] = useState<{ ok: boolean; msg: string; retry?: boolean } | null>(null);

  // The order the DO's rows are checked against (order lines, "Order needs"):
  // a new DO from the Board, or a saved DO linked to an order. Dispatch's
  // copy of the order (see dispatchOrderView).
  const rowsOrder = useMemo(() => {
    const id = linkedOrder?.orderId;
    const order = id ? data.orders.find(o => o.id === id) : undefined;
    return order && dispatchOrderView(order);
  }, [linkedOrder, data.orders]);
  // The order's dispatch entries BEFORE this DO's round — "remaining" for a
  // saved DO whose round already has its entry must not count that entry.
  const orderEntries = useMemo(() => {
    if (!rowsOrder || !linkedOrder) return [] as DispatchEntry[];
    const all = data.dispatchEntries.filter(e => e.orderId === rowsOrder.id);
    const real = all.filter(e => !isImportedEntry(e))
      .sort((a, b) => new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime());
    const later = new Set(real.slice(linkedOrder.round - 1).map(e => e.id));
    return all.filter(e => !later.has(e.id));
  }, [rowsOrder, linkedOrder, data.dispatchEntries]);
  // Every DO row of this order + round (saved), for "+ New DO for the rest"
  // and (2026-11-21) the barrels OTHER DOs of the round already put on each
  // order line.
  const [roundDoLines, setRoundDoLines] = useState<{ doNumber: string; orderLineSeq?: number; billingName?: string; articles: number }[] | null>(null);
  useEffect(() => {
    if (!linkedOrder) return;
    let cancelled = false;
    supabase.from('stock_movements').select('do_number, order_line_seq, billing_name, num_articles')
      .eq('type', 'outward').eq('order_id', linkedOrder.orderId).eq('dispatch_round', linkedOrder.round)
      .then(({ data: rows, error: e }) => {
        if (cancelled || e) return;
        setRoundDoLines((rows || []).map(r => ({ doNumber: r.do_number || '', orderLineSeq: r.order_line_seq ?? undefined,
          billingName: r.billing_name ?? undefined, articles: Number(r.num_articles) || 0 })));
      });
    return () => { cancelled = true; };
  }, [linkedOrder]);
  // 2026-11-21: what each order line still needs for THIS DO = remaining at
  // the start of the round (orderEntries) minus the barrels the round's OTHER
  // DOs (not this DO number) have on it — summed over all their lot rows. So
  // after a 4-barrel DO on a 10-barrel line, a second DO may take 6.
  const orderRemaining = useMemo(() => {
    if (!rowsOrder) return new Map<number, number>();
    const rem = remainingByLine(rowsOrder, orderEntries);
    const ownDo = header.doNumber.trim().toLowerCase();
    const others = (roundDoLines ?? []).filter(l => !ownDo || l.doNumber.trim().toLowerCase() !== ownDo);
    const onOtherDos = doBarrelsByLine(rowsOrder, others);
    for (const [seq, left] of rem) rem.set(seq, Math.max(0, left - (onOtherDos.get(seq) ?? 0)));
    return rem;
  }, [rowsOrder, orderEntries, roundDoLines, header.doNumber]);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // 2026-11-03 (UI cleanup): Save with a row problem shows it as ONE toast
  // (same toast pattern as Customers.tsx) instead of text under the rows.
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = (type: 'ok' | 'err', msg: string, ms = 6000) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ type, msg });
    toastTimer.current = setTimeout(() => setToast(null), ms);
  };
  const [showEmailModal, setShowEmailModal] = useState(false);
  const [loadingMovement, setLoadingMovement] = useState(isEditing);
  // Edit: every saved line as loaded — what stock_lots was last changed by
  // (its lots' "Available" already excludes these barrels), and the activity
  // log's "before". savedIds = the DO's rows (Email to Client stamps them all).
  const originalLines = useRef<{ warehouse: string; lotNo: string; numArticles: string }[]>([]);
  const originalRows = useRef<any[]>([]);
  const [savedIds, setSavedIds] = useState<string[]>([]);

  useEffect(() => {
    if (!movementId) return;
    let cancelled = false;
    setLoadingMovement(true);
    (async () => {
      const { data: first, error: fetchErr } = await supabase.from('stock_movements').select('*').eq('id', movementId).single();
      if (cancelled) return;
      if (fetchErr || !first) {
        setError(fetchErr?.message || 'Could not load this Outward entry.');
        setLoadingMovement(false);
        return;
      }
      // 2026-11-03: the whole DO — every line with this DO number.
      let rows: any[] = [first];
      if (first.do_number) {
        const { data: all, error: allErr } = await supabase.from('stock_movements').select('*')
          .eq('type', 'outward').eq('do_number', first.do_number)
          .order('do_line_no', { ascending: true }).order('created_at', { ascending: true });
        if (cancelled) return;
        if (allErr) { setError(allErr.message); setLoadingMovement(false); return; }
        if (all && all.length) rows = all;
      }
      const isKnownWarehouse = WAREHOUSES.includes(first.warehouse);
      setHeader({
        warehouse: isKnownWarehouse ? first.warehouse : (first.warehouse ? 'Other' : ''),
        otherWarehouse: isKnownWarehouse ? '' : (first.warehouse || ''),
        doNumber: first.do_number || '',
        doDate: first.do_date || '',
        partyName: first.party_name || '',
        otherParty: first.other_party || '',
        transporter: first.transporter || '',
        otherTransporter: first.other_transporter || '',
        fulfilmentType: first.fulfilment_type || '',
        note: first.note || '',
      });
      setLines(rows.map(r => newLine({
        lotNo: r.wh_lot_no || '',
        lotDate: r.inward_date || '',
        factLotNo: r.fact_lot_no || '',
        productName: r.product_name || '',
        // Stock lines have no saved product_code — same exact-match
        // derivation as before. 2026-11-03: a Wada line keeps the code typed.
        productCode: r.product_code || codeForProductName(r.product_name || ''),
        // 2026-10-16: the saved billing_name; entries saved before it existed
        // fall back to the catalogue lookup.
        billingName: r.billing_name || billingNameForProductName(r.product_name || ''),
        numArticles: r.num_articles || '',
        packing: r.packing?.toString() ?? '',
        packagingType: r.packaging_type || '',
        weightType: r.weight_type || '',
        orderLineSeq: r.order_line_seq ?? null,
        lotTouched: false,
        lotFilled: true,
        savedTotal: r.total_qty ?? null,
      })));
      originalRows.current = rows;
      originalLines.current = rows.map(r => ({ warehouse: r.warehouse || '', lotNo: (r.wh_lot_no || '').trim(), numArticles: r.num_articles || '' }));
      setSavedIds(rows.map(r => r.id));
      setLinkedOrder(first.order_id && first.dispatch_round ? { orderId: first.order_id, round: first.dispatch_round } : null);
      setEmailSentAt(rows.every(r => !!r.email_sent_at) ? first.email_sent_at : null);
      setLoadingMovement(false);
    })();
    return () => { cancelled = true; };
  }, [movementId]);

  // Edit: barrels this DO already took from that lot at that warehouse (its
  // lot's "Available" is after this DO, so they count as available again).
  const originalBarrelsFor = (warehouse: string, lotNo: string): number | null => {
    const o = originalLines.current.find(x => PARTY_COLUMN[x.warehouse] && PARTY_COLUMN[x.warehouse] === PARTY_COLUMN[warehouse] && sameLot(x.lotNo, lotNo));
    return o ? (parseNum(o.numArticles) ?? 0) : null;
  };

  // 2026-09-07: Party Name options + the customer->transporter lookup used
  // to auto-fill Transporter, both sourced live from `customers` — see the
  // file-header comment. Only customers with a preferred_transporter on
  // file are included (fulfilment_type is not filtered on). 'Other' is
  // appended so a party not yet in the customers table can still be typed in.
  const [partyNameOptions, setPartyNameOptions] = useState<string[]>([]);
  const [transporterOptions, setTransporterOptions] = useState<string[]>([]);
  const [transporterByParty, setTransporterByParty] = useState<Record<string, string>>({});
  const [fulfilmentTypeByParty, setFulfilmentTypeByParty] = useState<Record<string, string>>({});
  // 2026-11-21: the fixed Transfer parties always come first (not customers).
  const partyOptionsWithTransfers = useMemo(
    () => [...TRANSFER_PARTIES, ...partyNameOptions.filter(n => !TRANSFER_PARTIES.includes(n))],
    [partyNameOptions]);

  useEffect(() => {
    let cancelled = false;
    const loadPartyTransporters = async () => {
      const { data, error: fetchErr } = await fetchAllRows(() => supabase
        .from('customers')
        .select('company_name, preferred_transporter, fulfilment_type')
        .not('preferred_transporter', 'is', null)
        .neq('preferred_transporter', '')
        .order('company_name', { ascending: true })
        .order('customer_id'));
      if (fetchErr || !data || cancelled) return;
      const names: string[] = [];
      const map: Record<string, string> = {};
      const fulfilmentMap: Record<string, string> = {};
      const transporterSet = new Set<string>();
      for (const row of data as { company_name: string | null; preferred_transporter: string | null; fulfilment_type: string | null }[]) {
        const name = (row.company_name || '').trim();
        const transporter = (row.preferred_transporter || '').trim();
        const fulfilmentType = (row.fulfilment_type || '').trim();
        // 2026-10-12: only Delivery / Self Pickup are auto-filled — a "Both"
        // customer leaves the (now required) field empty for the user to pick.
        if (name && (fulfilmentType === 'Delivery' || fulfilmentType === 'Self Pickup')) fulfilmentMap[name] = fulfilmentType;
        if (!name || !transporter) continue;
        if (!(name in map)) { map[name] = transporter; names.push(name); }
        transporterSet.add(transporter);
      }
      setPartyNameOptions([...names, 'Other']);
      setTransporterByParty(map);
      setFulfilmentTypeByParty(fulfilmentMap);
      setTransporterOptions([...Array.from(transporterSet).sort(), 'Other']);
      // Prefilled Party Name (Dispatch board) never goes through the
      // combobox onChange, so fill Transporter / Fulfilment Type here the
      // same way picking the party by hand would — only if still empty.
      setHeader(h => h.partyName ? {
        ...h,
        transporter: h.transporter || map[h.partyName] || '',
        fulfilmentType: h.fulfilmentType || fulfilmentMap[h.partyName] || '',
      } : h);
    };
    loadPartyTransporters();
    return () => { cancelled = true; };
  }, []);

  // 2026-10-06: Dispatch prefill. Runs ONCE, as soon as the order is found
  // in the store (orders may still be loading on a direct page open).
  // 2026-11-03: one row per order line with barrels left (or the ?lines= ones).
  const dispatchPrefilled = useRef(false);
  useEffect(() => {
    if (!fromDispatch || !rowsOrder || dispatchPrefilled.current) return;
    dispatchPrefilled.current = true;
    const party = rowsOrder.cust || '';
    // 'delivery' → 'Delivery', 'self_pickup' → 'Self Pickup',
    // 'direct_transporter' → 'Direct Transporter' (2026-11-14).
    const orderFulfilment = fulfillmentLabel(rowsOrder.fulfillmentType);
    setLines(dispatchRowsFor(rowsOrder, orderEntries, prefillSeqs));
    setHeader(h => ({
      ...h,
      doDate: fmtIST(new Date(), 'yyyy-MM-dd'),
      partyName: party,
      note: `${rowsOrder.soNumber || ''}${rowsOrder.soNumber ? ' · ' : ''}${rowsOrder.id}`,
      transporter: h.transporter || transporterByParty[party] || '',
      // 2026-10-16: the ORDER's own Fulfilment Type wins, then the Board URL,
      // then whatever is already in. Still editable.
      // 2026-11-14: except Direct Transporter from the URL, which beats the
      // order ("Open new DO for the rest" on a Direct Transporter DO).
      fulfilmentType: (dispatchFulfilment === PORTER || dispatchFulfilment === DIRECT_TRANSPORTER || dispatchFulfilment === WAREHOUSE_TRANSFER ? dispatchFulfilment : '')
        || orderFulfilment || dispatchFulfilment || h.fulfilmentType || fulfilmentTypeByParty[party] || '',
    }));
  }, [rowsOrder]);

  // Marks Dispatch Step 6 done — same dispatch_steps row + activity log
  // runStepAction in Dispatch.tsx writes.
  // 2026-10-16: called when the DO is EMAILED, with the DO's own order + round
  // and the email time. Step 6 is written only once EVERY DO linked to that
  // order + round has been emailed, and never twice.
  // 2026-11-03: DOs are counted by DO number (a DO with 3 lines is one DO);
  // this DO's own lines don't count.
  type StepResult = { kind: 'done' } | { kind: 'waiting'; notEmailed: number } | { kind: 'error'; msg: string };
  // 2026-11-13: `opts` = Direct Delivery: its own remark + History text, and
  // Step 7 Pickup is completed in the SAME insert (remark "Direct Delivery –
  // no pickup"), so the order goes straight to Step 8 and one Undo takes
  // both rows back (the board groups a click's rows by created_at).
  const markDispatchStepDone = async (link: { orderId: string; round: number }, doneAt: string, opts?: { remark: string; logWhat: string }): Promise<StepResult> => {
    const step7Row = {
      order_id: link.orderId, round: link.round, step_no: 7, status: 'done',
      planned_at: null, done_at: doneAt, done_by: user?.email ?? null, remark: DIRECT_DELIVERY_STEP7_REMARK,
    };
    const so = data.orders.find(o => o.id === link.orderId)?.soNumber;
    const logStep7 = (row: any) => logActivity({
      module: 'dispatch_steps', recordId: link.orderId,
      recordLabel: `${so || link.orderId} · Step 7 Pickup · Done (${DIRECT_DELIVERY_STEP7_REMARK})`,
      action: 'insert', after: row,
    });
    if (!canActOnDispatchBoard(user?.email) || isReadOnlyUser) return { kind: 'error', msg: 'you do not have permission to act on the Dispatch board' };
    try {
      const { data: others, error: othersErr } = await supabase.from('stock_movements').select('id, do_number')
        .eq('order_id', link.orderId).eq('dispatch_round', link.round).is('email_sent_at', null);
      if (othersErr) throw othersErr;
      const notEmailedDos = new Set((others || [])
        .filter(r => !savedIds.includes(r.id) && !(r.do_number && r.do_number === header.doNumber))
        .map(r => r.do_number || r.id));
      const notEmailed = notEmailedDos.size;
      if (notEmailed > 0) return { kind: 'waiting', notEmailed };
      // Already marked (page opened twice / email sent again)? Don't add a second row.
      const { data: already, error: checkErr } = await supabase.from('dispatch_steps').select('id, remark')
        .eq('order_id', link.orderId).eq('round', link.round).eq('step_no', 6).eq('status', 'done').limit(1);
      if (checkErr) throw checkErr;
      if (already && already.length > 0) {
        // Step 6 already issued as Direct Delivery (e.g. before Step 7 was
        // added to it) but Step 7 not done yet → finish Step 7 now.
        if (opts && isDirectDeliveryRemark(already[0].remark)) {
          const { data: s7, error: s7Err } = await supabase.from('dispatch_steps').select('id')
            .eq('order_id', link.orderId).eq('round', link.round).eq('step_no', 7).in('status', ['done', 'skipped']).limit(1);
          if (s7Err) throw s7Err;
          if (!s7?.length) {
            const { data: ins7, error: ins7Err } = await supabase.from('dispatch_steps').insert(step7Row).select('*');
            if (ins7Err) throw ins7Err;
            logStep7(ins7?.[0]);
          }
        }
        return { kind: 'done' };
      }
      const step6Row = {
        order_id: link.orderId,
        round: link.round,
        step_no: 6,
        status: 'done',
        planned_at: dispatchPlannedAt || null,
        done_at: doneAt,
        done_by: user?.email ?? null,
        remark: opts ? opts.remark : (dispatchRemark.trim() || null),
      };
      const { data: inserted, error: stepErr } = await supabase.from('dispatch_steps')
        .insert(opts ? [step6Row, step7Row] : [step6Row]).select('*');
      if (stepErr) throw stepErr;
      logActivity({
        module: 'dispatch_steps', recordId: link.orderId,
        recordLabel: `${so || link.orderId} · Step 6 Transporter & DO · ${opts ? opts.logWhat : `Done (DO ${header.doNumber || '—'} emailed)`}`,
        action: 'insert', after: inserted?.find(r => r.step_no === 6) ?? inserted?.[0],
      });
      if (opts) logStep7(inserted?.find(r => r.step_no === 7));
      return { kind: 'done' };
    } catch (err: any) {
      return { kind: 'error', msg: err?.message || JSON.stringify(err) };
    }
  };

  // 2026-11-13: Direct Delivery "Issue DO" — writes the round's Step 6 row
  // (remark "Direct Delivery", plus the drawer remark if one was typed), logs
  // "DO issued · Direct Delivery" and goes back to the Board. Nothing is
  // written to stock_movements / stock_lots. Same checks as a DO email: every
  // other DO of this round must be emailed first, and never a second row.
  const issueDirectDelivery = async () => {
    if (viewOnly || !isDirectDelivery || saving) return;
    setSaving(true);
    setError('');
    const remark = [DIRECT_DELIVERY, dispatchRemark.trim()].filter(Boolean).join(' · ');
    const res = await markDispatchStepDone({ orderId: orderRef, round: dispatchRound }, new Date().toISOString(),
      { remark, logWhat: 'DO issued · Direct Delivery' });
    setSaving(false);
    if (res.kind === 'done') { navigate(DISPATCH_BOARD_PATH); return; }
    const msg = res.kind === 'waiting'
      ? `${res.notEmailed} DO${res.notEmailed === 1 ? '' : 's'} of this dispatch ${res.notEmailed === 1 ? 'is' : 'are'} not emailed yet — email ${res.notEmailed === 1 ? 'it' : 'them'} first, then Issue DO.`
      : `Could not issue DO: ${res.msg}`;
    setError(msg);
    showToast('err', msg);
  };

  // The Board URL for this DO in edit mode — where a Board save lands, and
  // what "Open DO → Email to Client" opens.
  const boardEditUrl = (id: string) => {
    const p = new URLSearchParams({ movementId: id, fromDispatch: '1', orderRef, round: String(dispatchRound) });
    if (dispatchPlannedAt) p.set('plannedAt', dispatchPlannedAt);
    if (dispatchRemark.trim()) p.set('remark', dispatchRemark.trim());
    p.set('saved', String(Date.now()));
    return `/stock-movements/new-outward?${p.toString()}`;
  };

  // After a successful save: plain Stock Movements goes back to its list.
  // 2026-10-16: from the Board the form stays open on the saved DO (edit
  // mode); Step 6 completes when the DO is emailed (markOutwardEmailSent).
  const afterSave = async (savedId?: string) => {
    if (boardLink) {
      const id = savedId || movementId;
      navigate(id ? boardEditUrl(id) : DISPATCH_BOARD_PATH, { replace: true });
      return;
    }
    navigate(outwardListPath(!!emailSentAt, header.fulfilmentType));
  };

  const retryDispatchStep = async () => {
    if (!linkedOrder || !emailSentAt) return;
    setSaving(true);
    const r = await markDispatchStepDone(linkedOrder, emailSentAt);
    setSaving(false);
    setEmailResult(stepResultNote(r));
  };

  const stepResultNote = (r: StepResult): { ok: boolean; msg: string; retry?: boolean } =>
    r.kind === 'done' ? { ok: true, msg: 'Email sent — Step 6 completed.' }
    : r.kind === 'waiting' ? { ok: false, msg: `Email sent. ${r.notEmailed} other DO${r.notEmailed === 1 ? '' : 's'} for this order ${r.notEmailed === 1 ? 'is' : 'are'} not emailed yet — Step 6 completes when every DO is emailed.` }
    : { ok: false, msg: `Email sent, but Dispatch Step 6 could not be marked done: ${r.msg}.`, retry: true };

  const setH = (k: keyof Header) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setHeader(h => ({ ...h, [k]: e.target.value }));
  const updateLine = (key: string, patch: Partial<Line>) => setLines(ls => ls.map(l => l.key === key ? { ...l, ...patch } : l));

  const isOtherWarehouse = header.warehouse === 'Other';
  // 2026-11-13: Direct Delivery — only on a new DO from the Board (Step 6).
  // The product is bought from another company's warehouse and they deliver
  // it straight to the customer: no DO form, no stock_movements row, no stock
  // change. "Issue DO" only completes Step 6 (see issueDirectDelivery).
  const isDirectDelivery = fromDispatch && header.warehouse === DIRECT_DELIVERY;
  const isOtherParty = header.partyName === 'Other';
  const isOtherTransporter = header.transporter === 'Other';

  // 2026-11-03: a Warehouse change clears every row's lot fields (b14a218) —
  // the lots are then looked up again at the new warehouse and refill.
  // 2026-11-03 (Wada): a switch to / from Wada (no stock) — a saved DO may not
  // make it (its stock would go out of step; save_outward_do refuses it too).
  // A new DO keeps every header field and each row's Lot No, Billing Name and
  // order line; the other row fields are cleared (they belonged to a stock lot,
  // or were typed for Wada) and the new warehouse's rules take over.
  const onWarehouseChange = (warehouse: string) => {
    const crossesWada = isNoStockWarehouse(warehouse) !== isNoStockWarehouse(headerRef.current.warehouse);
    if (crossesWada && isEditing) {
      showToast('err', 'Make a new DO instead — a saved DO cannot be moved between Wada and a stock warehouse.');
      return;
    }
    setHeader(h => ({ ...h, warehouse }));
    // 2026-11-19 (user rule): a Board row (productSeed) between stock
    // warehouses also drops its picked lot (Lot No + the fields it filled), so
    // the same Lot No is not looked up again at the new warehouse.
    // 2026-11-21: the Product Name text is kept on every row (clearedLine).
    // 2026-12-15: into Wada on a DO for an order → rows filled from the order
    // lines (wadaPrefillRows); out of Wada the clear above removes that fill.
    const prefillWada = crossesWada && isNoStockWarehouse(warehouse) && !!rowsOrder;
    setLines(ls => {
      const next = ls.map(l => crossesWada
        ? { ...clearedLine(l), billingName: l.billingName, billingTyped: l.billingTyped, orderLineSeq: l.orderLineSeq, lotTouched: true }
        : l.productSeed
          ? { ...(l.lotFilled ? clearedLine({ ...l, lotTouched: true }) : { ...l, lotTouched: true }), lotNo: '', userBarrelsKey: null }
          : (l.lotFilled ? clearedLine({ ...l, lotTouched: true }) : { ...l, lotTouched: true }));
      if (!prefillWada) return next;
      const items = rowsOrder!.items as OrderItem[];
      return wadaPrefillRows(next, items, orderRemaining).map(l => withOrderAuto(l, items));
    });
    setLookups({});
  };

  // 2026-09-09: auto-generates the DO Number the moment a Warehouse is
  // picked, and regenerates it if the Warehouse changes again before saving
  // — see generateNextDoNumber() above. Never while editing: an existing DO's
  // number is saved and must never change.
  useEffect(() => {
    if (isEditing) return;
    const warehouse = header.warehouse;
    if (!DO_NUMBER_PREFIX[warehouse]) {
      setHeader(h => (h.doNumber ? { ...h, doNumber: '' } : h));
      return;
    }
    let cancelled = false;
    generateNextDoNumber(warehouse).then(doNumber => {
      if (cancelled) return;
      setHeader(h => (h.warehouse === warehouse ? { ...h, doNumber } : h));
    });
    return () => { cancelled = true; };
  }, [header.warehouse, isEditing]);

  // ── Lot No lookup, per row ────────────────────────────────────────────────
  // Each row's lot is looked up in the HEADER warehouse, 400ms after the last
  // keystroke (same findOutwardLot the database functions use), and the row
  // is filled from it exactly as the single-lot form did (see the 2026-09-08 …
  // 2026-11-03 notes in git history / docs): Product Name / Code, Packing,
  // Packing Type, MOU, Lot Date always from the lot (and locked); No of
  // Barrels = the lot's barrels at the warehouse (barrelsForLot — no cap by
  // the order since 2026-11-03 later) unless the user typed their own for
  // this Warehouse + Lot No; Billing Name = the catalogue billing name (Board
  // / linked DO: only when the lot's product matches the row's line, else the
  // order line's product name — 2026-11-04; plain New Outward: unless typed).
  // From the Board / a linked DO, the lot's product picks the
  // row's order line (pickOrderLine: a picked line wins, then lines other rows
  // don't use; a line already on another row still matches — 2+ lots of one
  // product are fine).
  // Empty or unknown Lot No → that row's lot fields are cleared (b14a218).
  // A saved row in edit mode keeps its saved values until its Lot No (or the
  // Warehouse) is changed — the lookup only records the lot (locked fields,
  // "Available (after this DO)").
  // The order line for a row whose product (lot's billing name, or Wada's
  // typed Billing Name) is `productBilling`. 2026-11-03: the same order line
  // may be on several rows (one per lot), so a line other rows use still
  // matches, and a line the user picked with "+ Add product" (pin) wins when
  // it matches. 2026-11-04: otherwise a line with barrels left after the other
  // rows of this DO wins (orderLineForRow) — never one with 0 left while
  // another matching line has some (ORD-2026-869, two "Camphor Powder" lines).
  // 2026-11-04 (user decision): a product NOT in the order is allowed — the
  // row keeps its "+ Add product" line, else its own line, else the default
  // (orderLineForRow); `matched` = the product matched that line.
  const pickOrderLine = (l: Line, productBilling: string, othersCount: (o: Line) => boolean): { seq: number | null; matched: boolean } => {
    if (!rowsOrder) return { seq: null, matched: false };
    const onDo = new Map<number, number>();
    for (const o of linesRef.current) {
      if (o.key === l.key || !othersCount(o) || o.orderLineSeq == null) continue;
      onDo.set(o.orderLineSeq, (onDo.get(o.orderLineSeq) ?? 0) + (parseNum(o.numArticles) ?? 0));
    }
    return orderLineForRow(rowsOrder, orderEntries, productBilling, { pinSeq: l.pin?.seq ?? null, currentSeq: l.orderLineSeq }, onDo);
  };

  const fillFromLot = (l: Line, lot: LotDetails, key: string): Line => {
    // A saved row keeps its fields; a DO saved without a Factory Lot No (before 2026-12-23) shows the lot's.
    if (!l.lotTouched) return l.factLotNo || !lot.factLotNo ? l : { ...l, factLotNo: lot.factLotNo };
    let orderLineSeq = l.orderLineSeq;
    let billingName = l.billingName;
    // 2026-11-21 (user rule — replaces 2026-11-19): a lot (picked or typed)
    // sets Product Name to the lot's exact stock product name on EVERY row.
    // A Board row (made from an order line — productSeed) keeps its Billing
    // Name and its own order line (never moved to another line); so does a
    // saved row of a DO linked to an order (edit), which is a Board row too.
    // Stock still moves by Lot No.
    const fromOrderLine = !!l.productSeed || (isEditing && !!rowsOrder && l.orderLineSeq != null);
    if (rowsOrder && !fromOrderLine) {
      // 2026-11-04: Billing Name = the lot's catalogue billing name (a lot not
      // in the catalogue: its own product name) when the lot's product matches
      // the line, else the ORDER LINE's product name. Still editable.
      const lotBilling = lotBillingName(lot.productName, billingNameForProductName);
      const pick = pickOrderLine(l, lotBilling, o => o.lotFilled);
      orderLineSeq = pick.seq;
      billingName = billingNameForRow(rowsOrder, pick, lotBilling, billingName);
    } else if (!rowsOrder && !l.billingTyped) {
      billingName = billingNameForProductName(lot.productName);
    }
    let numArticles = l.numArticles;
    let autoBarrels = l.autoBarrels;
    const own = isEditing ? originalBarrelsFor(headerRef.current.warehouse, lot.lotNo) : null;
    if (l.userBarrelsKey !== key) {
      numArticles = barrelsForLot(lot.available, own);
      autoBarrels = numArticles || null;
    }
    return {
      ...l,
      productName: lot.productName, productCode: lot.productCode,
      packing: lot.packing, packagingType: lot.packagingType, weightType: lot.weightType,
      lotDate: lot.inwardDate || l.lotDate,
      factLotNo: lot.factLotNo,
      billingName, orderLineSeq, numArticles, autoBarrels, lotFilled: true,
    };
  };

  // ── Stock at the header warehouse, for the product / lot pickers ─────────
  // 2026-11-18: every stock_lots row once per warehouse (a small table), in
  // findOutwardLot's order so dedupeLots keeps the row a typed Lot No finds.
  const [stockLots, setStockLots] = useState<{ warehouse: string; lots: StockLotOption[] } | null>(null);
  useEffect(() => {
    const warehouse = header.warehouse;
    const partyCol = PARTY_COLUMN[warehouse];
    if (!partyCol || isNoStockWarehouse(warehouse)) { setStockLots(null); return; }
    let cancelled = false;
    (async () => {
      const { data: rows, error: lotsErr } = await fetchAllRows(() => supabase.from('stock_lots')
        .select(`wh_lot_no, product_name, product_code, inward_date, ${partyCol}`)
        .order('serial_no', { ascending: true, nullsFirst: false })
        .order('created_at', { ascending: true })
        .order('id', { ascending: true }));
      if (cancelled || lotsErr) return;
      const lots = dedupeLots(((rows ?? []) as any[]).map(r => ({ ...r, qty: r[partyCol] })), codeForProductName);
      setStockLots({ warehouse, lots });
    })();
    return () => { cancelled = true; };
  }, [header.warehouse]);

  // Barrels of `lotNo` a row can take: its stock here + (edit) what this DO
  // already took from it (that lot's figure is after this DO).
  const lotStockFor = (o: StockLotOption) => o.barrels + (isEditing ? (originalBarrelsFor(header.warehouse, o.lotNo) ?? 0) : 0);
  const pickerReady = !!stockLots && stockLots.warehouse === header.warehouse;
  const pickerLots = pickerReady ? stockLots!.lots.filter(o => lotStockFor(o) > 0) : [];
  const productOptions = (query: string): ProductOption[] => {
    const by = new Map<string, ProductOption>();
    for (const o of pickerLots) {
      const name = o.productName.trim();
      if (!name || !productMatches(query, name, o.productCode, billingNameForProductName(name))) continue;
      const cur = by.get(name.toLowerCase()) ?? { name, code: o.productCode, barrels: 0, lots: 0 };
      cur.barrels += lotStockFor(o); cur.lots += 1;
      by.set(name.toLowerCase(), cur);
    }
    return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
  };
  // The Lot No list for a row (2026-11-21): every lot at the warehouse whose
  // stock product name CONTAINS the row's Product Name text (lotsContaining —
  // empty text = all), lots with 0 barrels left out (pickerLots). Grouped by
  // product in LotListPanel; barrels after other rows of this DO.
  const lotOptionsFor = (l: Line): LotPickRow[] => {
    return lotsContaining(pickerLots, l.productName)
      .map(o => {
        const usedRows: number[] = [];
        let usedBarrels = 0;
        lines.forEach((x, i) => {
          if (x.key === l.key || !sameLot(x.lotNo, o.lotNo)) return;
          usedRows.push(i + 1);
          usedBarrels += parseNum(x.numArticles) ?? 0;
        });
        const stock = lotStockFor(o);
        return { ...o, barrels: stock, usedRows, usedBarrels, left: Math.max(0, stock - usedBarrels) };
      });
  };
  const lotEmptyMsg = (l: Line) => !header.warehouse ? 'Select a warehouse first'
    : !pickerReady ? 'Loading stock…'
    : l.productName.trim() ? `No stock of ${l.productName.trim()} in ${header.warehouse}`
    : `No stock in ${header.warehouse}`;
  // Picking a product from the suggestions: a lot of another product on this
  // row is taken off (empty Lot No → the lookup clears the row, as typing would).
  const onPickProduct = (l: Line, name: string) => {
    const lotProduct = lookups[l.key]?.lot?.productName ?? (l.lotFilled ? l.productName : '');
    const keepLot = !!l.lotNo.trim() && sameName(lotProduct) === sameName(name);
    updateLine(l.key, keepLot
      ? { productName: name }
      : { productName: name, lotNo: '', lotTouched: true, userBarrelsKey: null });
    // Straight on to its lots.
    setTimeout(() => document.getElementById(`lot-${l.key}`)?.focus(), 0);
  };
  // Picking a lot = typing that Lot No (same lookup + fill path).
  const onLotNoChange = (l: Line, lotNo: string) => updateLine(l.key, { lotNo, lotTouched: true, userBarrelsKey: null });

  const lookupSig = `${header.warehouse}#${lines.map(l => `${l.key}=${l.lotNo.trim().toLowerCase()}`).join(',')}`;
  useEffect(() => {
    const warehouse = header.warehouse;
    // 2026-11-03: Wada — Lot No is free text: no lookup, nothing cleared.
    if (isNoStockWarehouse(warehouse)) return;
    const partyCol = PARTY_COLUMN[warehouse];
    // No Lot No / no stock warehouse → clear straight away.
    const empty = linesRef.current.filter(l => !l.lotNo.trim() || !partyCol).map(l => l.key);
    if (empty.length) {
      setLines(ls => ls.map(l => empty.includes(l.key) && l.lotTouched && l.lotFilled ? clearedLine(l) : l));
      setLookups(p => {
        const next = { ...p };
        empty.forEach(k => delete next[k]);
        return next;
      });
    }
    if (!partyCol) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      for (const l of linesRef.current) {
        const lotNo = l.lotNo.trim();
        if (!lotNo) continue;
        const key = lotKeyOf(warehouse, lotNo);
        if (lookupsRef.current[l.key]?.key === key) continue;
        (async () => {
          const { data: found } = await findOutwardLot(lotNo);
          if (cancelled) return;
          const existing = found?.[0];
          // Same packing/packingDetail fallback as Stock Summary; the lot's own
          // product_code wins over a name lookup (2026-09-08).
          const lot: LotDetails | null = existing ? {
            lotNo,
            productName: existing.product_name || '',
            productCode: existing.product_code || codeForProductName(existing.product_name || ''),
            packing: existing.packing != null ? String(existing.packing) : (existing.packing_detail || ''),
            packagingType: existing.packing_type || '',
            weightType: existing.mou || '',
            inwardDate: existing.inward_date || '',
            factLotNo: existing.fact_lot_no || '',
            // The party qty_* column — never no_of_barrels (see 2026-09-08).
            available: Number(existing[partyCol]) || 0,
          } : null;
          setLookups(p => ({ ...p, [l.key]: { key, lot } }));
          setLines(ls => ls.map(x => {
            // The row may have moved on while this lookup was in flight.
            if (x.key !== l.key || lotKeyOf(headerRef.current.warehouse, x.lotNo) !== key) return x;
            if (!lot) return x.lotTouched && x.lotFilled ? clearedLine(x) : x;
            return fillFromLot(x, lot, key);
          }));
        })();
      }
    }, 400);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [lookupSig]);

  // 2026-11-03 (Wada): no lot, so the typed Billing Name picks the row's order
  // line (same matcher and tie-break as a lot's product, fillFromLot).
  const onBillingChange = (l: Line, billingName: string) => {
    if (isNoStockWarehouse(header.warehouse) && rowsOrder) {
      // 2026-11-04: a Billing Name not in the order keeps the row's line.
      const orderLineSeq = pickOrderLine(l, billingName, () => true).seq;
      updateLine(l.key, { billingName, billingTyped: true, orderLineSeq, lotTouched: true });
      return;
    }
    updateLine(l.key, { billingName, billingTyped: true });
  };

  // 2026-12-15 (user rule): Wada rows' Product Name / Product Code / Billing
  // Name are dropdowns over the product master. Picking one fills the other
  // two from the master — only a box that is empty or still holds what was
  // filled automatically (wadaAuto: from the order, or from the previous
  // pick); what the user picked themself stays. A Billing Name change picks
  // the row's order line as typing it did (onBillingChange).
  const packingTypeOptions = usePackingTypes();
  // 2026-12-15 (fix): the order's own Product / Billing Names are on the Wada
  // lists too (first, hint "order"), so a name like "Beta Pinene" that is not
  // in the master can be typed / picked back instead of the strict box
  // emptying it on leaving (which turned it red).
  const wadaLists = useMemo(() => {
    const items = rowsOrder?.items ?? [];
    const inList = (list: readonly string[], v: string) => list.some(n => normProduct(n) === normProduct(v));
    const orderNames = [...new Set(items.map(i => (i.desc ?? '').trim()).filter(n => n && !inList(LINE_ITEM_PRODUCT_NAMES, n)))];
    const orderBilling = [...new Set(items.map(i => orderLineBillingName(i)).filter(n => n && !inList(WADA_BILLING_NAMES, n)))];
    return {
      names: [...orderNames, ...LINE_ITEM_PRODUCT_NAMES],
      nameHint: { ...WADA_NAME_HINT, ...Object.fromEntries(orderNames.map(n => [n, 'order'])) },
      billing: [...orderBilling, ...WADA_BILLING_NAMES],
      billingHint: Object.fromEntries(orderBilling.map(n => [n, 'order'])) as Record<string, string>,
    };
  }, [rowsOrder]);
  const onWadaPick = (l: Line, field: 'productName' | 'productCode' | 'billingName', value: string) => {
    const p = field === 'productName' ? PRODUCTS.find(x => normProduct(x.name) === normProduct(value))
      : field === 'productCode' ? PRODUCTS.find(x => x.code === value) : undefined;
    const canFill = (f: keyof WadaAuto) => !l[f].trim() || l[f] === l.wadaAuto[f];
    const patch: Partial<Line> = { [field]: value };
    const auto: WadaAuto = { ...l.wadaAuto, [field]: '' };
    const fill = (f: keyof WadaAuto, v: string) => {
      if (f === field || !v || !canFill(f)) return;
      (patch as any)[f] = v; auto[f] = v;
    };
    if (p) {
      fill('productName', p.name);
      fill('productCode', p.code);
      fill('billingName', (p.billingName || '').trim());
    }
    const billing = patch.billingName ?? l.billingName;
    if (patch.billingName !== undefined) {
      patch.billingTyped = true;
      if (rowsOrder) { patch.orderLineSeq = pickOrderLine(l, billing, () => true).seq; patch.lotTouched = true; }
    }
    if (field === 'billingName') {
      onBillingChange(l, value);
      updateLine(l.key, { wadaAuto: auto });
      return;
    }
    updateLine(l.key, { ...patch, wadaAuto: auto });
  };

  // 2026-11-03: "+ Add product" from the Board / a linked DO can add a row for
  // a chosen order line — also one already on the DO (one product filled from
  // 2+ lots). '' = no choice: the row's lot (Wada: Billing Name) picks the line.
  const [addForSeq, setAddForSeq] = useState('');
  // 2026-12-15 (later, user rule): a row added while Wada is selected is
  // pre-filled from its order line like the rest (wadaPrefillRows, that row only).
  const withWadaFill = (ls: Line[], idx: number): Line[] =>
    isNoStockWarehouse(headerRef.current.warehouse) && rowsOrder && ls[idx]?.orderLineSeq != null
      ? wadaPrefillRows(ls, rowsOrder.items as OrderItem[], orderRemaining, idx).map((l, i) => i === idx ? withOrderAuto(l, rowsOrder.items as OrderItem[]) : l) : ls;
  const addLine = () => {
    const item = rowsOrder && addForSeq ? rowsOrder.items.find(i => String(i.seq) === addForSeq) : undefined;
    const billingName = item ? orderLineBillingName(item) : '';
    setLines(ls => withWadaFill([...ls, item
      ? seededLine({ billingName, productSeed: item.desc ?? '', orderLineSeq: item.seq, pin: { seq: item.seq, billingName } })
      : newLine()], ls.length));
  };
  // 2026-11-21: "+ Lot" on a row linked to an order line — a new row right
  // under it for the SAME line (pinned to it), Product Name = the line's name,
  // Billing Name = the line's billing name. Its own lot / stock_movements row.
  const addLotRowAfter = (l: Line) => {
    const item = rowsOrder && l.orderLineSeq != null ? rowsOrder.items.find(i => i.seq === l.orderLineSeq) : undefined;
    if (!item) return;
    const billingName = orderLineBillingName(item);
    const row = seededLine({ billingName, productSeed: item.desc ?? '', orderLineSeq: item.seq, pin: { seq: item.seq, billingName } });
    setLines(ls => { const i = ls.findIndex(x => x.key === l.key); return withWadaFill([...ls.slice(0, i + 1), row, ...ls.slice(i + 1)], i + 1); });
  };
  const removeLine = (key: string) => setLines(ls => ls.length > 1 ? ls.filter(l => l.key !== key) : ls);

  // ── Per-row checks ────────────────────────────────────────────────────────
  // Save is blocked while ANY row has a problem; the problem shows on its row.
  type RowInfo = {
    lot: LotDetails | null; lookedUp: boolean; total: number | null; maxBarrels: number | null;
    orderNeeds: number | null; orderPacking: string; packingMismatch: boolean;
    problem: string; problemSoft: boolean;   // soft = not filled in yet (no red border)
    problemField: 'lot' | 'barrels' | 'packing' | 'product' | 'billing' | null;   // the box that gets the red border + tooltip
    lineOnDo: { sum: number; rows: number[] } | null;   // this row's order line on 2+ rows of this DO: their barrels / row numbers
  };
  const isWada = isNoStockWarehouse(header.warehouse);
  // 2026-11-03 (user decision): one order line may be on several rows of a DO
  // (one product filled from 2+ lots — each row its own lot; the same lot
  // twice is still blocked). The order check is per LINE: the barrels of all
  // its rows together must be ≤ what the line still needs. Too many → every
  // row of that line gets the red No of Barrels box + the total in its tooltip.
  const lineSums = barrelsByOrderLine(lines);
  const lineOnDoOf = (l: Line) => {
    const s = l.orderLineSeq != null ? lineSums.get(l.orderLineSeq) : undefined;
    return s && s.rows.length > 1 ? s : null;
  };
  // 2026-11-04: messages name the order line ("Line 2 – Camphor Powder 50 × 30").
  const overOrder = (l: Line, barrels: number, orderNeeds: number | null) =>
    orderOverMessage(barrels, orderNeeds, rowsOrder && l.orderLineSeq != null ? orderLineLabel(rowsOrder, l.orderLineSeq) : 'this product', lineOnDoOf(l));
  // 2026-11-03 (Wada): no lot, so a row's order line comes from its typed
  // Billing Name — same matcher as a lot's product (orderLinesForLot), and the
  // order rules (one lot per row, line's barrels ≤ remaining) apply.
  // 2026-11-04 (user decision): a Billing Name not in the order is allowed.
  const wadaRowInfo = (l: Line): RowInfo => {
    const barrels = parseNum(l.numArticles);
    const total = lineTotal(l);
    const item = rowsOrder && l.orderLineSeq != null ? rowsOrder.items.find(i => i.seq === l.orderLineSeq) : undefined;
    const orderNeeds = item ? (orderRemaining.get(item.seq) ?? 0) : null;
    const orderPacking = item ? String(item.packing ?? '').trim() : '';
    const billing = l.billingName.trim();
    const dupLot = !!l.lotNo.trim() && lines.some(o => o.key !== l.key && sameLot(o.lotNo, l.lotNo));
    let problem = '';
    let problemSoft = false;
    let problemField: RowInfo['problemField'] = null;
    if (!l.lotNo.trim()) { problem = 'Enter a Lot No.'; problemSoft = true; problemField = 'lot'; }
    else if (!l.productName.trim()) { problem = 'Enter a Product Name.'; problemSoft = true; problemField = 'product'; }
    else if (!billing) { problem = 'Enter a Billing Name.'; problemSoft = true; problemField = 'billing'; }
    else if (dupLot) { problem = `Lot ${l.lotNo.trim()} is on another row of this DO — use one row per lot.`; problemField = 'lot'; }
    else if (barrels === null || barrels <= 0) { problem = 'Enter No of Barrels.'; problemSoft = true; problemField = 'barrels'; }
    else if (parseNum(l.packing) === null) { problem = l.packing.trim() ? 'Packing must be a number.' : 'Enter Packing.'; problemSoft = !l.packing.trim(); problemField = 'packing'; }
    else if ((problem = overOrder(l, barrels, orderNeeds))) problemField = 'barrels';
    return { lot: null, lookedUp: false, total, maxBarrels: null, orderNeeds, orderPacking, packingMismatch: false, problem, problemSoft, problemField, lineOnDo: lineOnDoOf(l) };
  };
  const rowInfos: RowInfo[] = lines.map(l => {
    if (isWada) return wadaRowInfo(l);
    const key = lotKeyOf(header.warehouse, l.lotNo);
    const lk = lookups[l.key];
    const lookedUp = !!lk && lk.key === key;
    const lot = lookedUp ? lk.lot : null;
    const barrels = parseNum(l.numArticles);
    const total = lineTotal(l);
    const own = isEditing ? originalBarrelsFor(header.warehouse, l.lotNo) : null;
    const maxBarrels = lot ? lot.available + (own ?? 0) : null;
    const item = rowsOrder && l.orderLineSeq != null ? rowsOrder.items.find(i => i.seq === l.orderLineSeq) : undefined;
    const orderNeeds = item ? (orderRemaining.get(item.seq) ?? 0) : null;
    const orderPacking = item ? String(item.packing ?? '').trim() : '';
    const packingMismatch = (() => {
      if (!lot || !orderPacking || !lot.packing.trim()) return false;
      const a = parseNum(orderPacking), b = parseNum(lot.packing);
      return a !== null && b !== null ? a !== b : orderPacking.toLowerCase() !== lot.packing.trim().toLowerCase();
    })();
    // 2026-11-04 (user decision): the 25231ee "lot's product must be in the
    // order" block is removed — another product may be sent from a lot on
    // purpose; the row keeps its order line (pickOrderLine) and its checks.
    const dupLot = !!lot && lines.some(o => o.key !== l.key && sameLot(o.lotNo, l.lotNo));
    // 2026-11-03 (UI cleanup, user's rule): no text under the row any more.
    // The problem's box (problemField) gets a red border and the message as
    // its tooltip; Save shows the first problem as a toast. Soft problems
    // (row not filled in yet) block Save but don't turn a box red.
    let problem = '';
    let problemSoft = false;
    let problemField: RowInfo['problemField'] = null;
    if (!header.warehouse) { problem = 'Select a Warehouse first.'; problemSoft = true; }
    else if (!PARTY_COLUMN[header.warehouse]) problem = 'Select a Warehouse that exists in Stock Summary.';
    else if (!lot) {
      problemSoft = !l.lotNo.trim() || !lookedUp;
      problemField = 'lot';
      problem = !l.lotNo.trim() ? 'Enter a Lot No.' : !lookedUp ? 'Looking up lot…' : `Lot ${l.lotNo.trim()} is not in Stock Summary.`;
    }
    else if (dupLot) { problem = `Lot ${lot.lotNo} is on another row of this DO — use one row per lot.`; problemField = 'lot'; }
    // 2026-11-21: Product Name is typeable now — it can't be left empty.
    else if (!l.productName.trim()) { problem = 'Enter a Product Name.'; problemField = 'product'; }
    else if (parseNum(l.packing) === null) { problem = `Packing missing for lot ${lot.lotNo} — update the lot's packing in Stock Summary first.`; problemField = 'packing'; }
    else if (maxBarrels !== null && maxBarrels <= 0) { problem = `No stock found for this lot at ${header.warehouse}.`; problemField = 'lot'; }
    else if (barrels === null || barrels <= 0) { problem = 'Enter No of Barrels.'; problemSoft = true; problemField = 'barrels'; }
    else if (maxBarrels !== null && barrels > maxBarrels) { problem = `Only ${maxBarrels} barrels available at ${header.warehouse} (Lot ${lot.lotNo}) — you entered ${barrels}.`; problemField = 'barrels'; }
    // 2026-11-03 (later): barrels start at the lot's full stock, so this is
    // the usual first problem on a Board row — never corrected automatically.
    // 2026-11-03: per order line — the sum of all its rows on this DO.
    else if ((problem = overOrder(l, barrels, orderNeeds))) problemField = 'barrels';
    return { lot, lookedUp, total, maxBarrels, orderNeeds, orderPacking, packingMismatch, problem, problemSoft, problemField, lineOnDo: lineOnDoOf(l) };
  });
  const firstProblem = rowInfos.findIndex(r => !!r.problem);
  // "Row 1 (Lot 101010): order needs only 20 barrels of Alpha Pinene — you entered 30."
  const saveBlock = (() => {
    if (firstProblem < 0) return '';
    const p = rowInfos[firstProblem].problem;
    const lotNo = lines[firstProblem].lotNo.trim();
    return `Row ${firstProblem + 1}${lotNo ? ` (Lot ${lotNo})` : ''}: ${p.charAt(0).toLowerCase()}${p.slice(1)}`;
  })();
  const totalPacking = packingTotalText(lines.map(l => ({ qty: parseNum(l.numArticles) ?? 0, type: l.packagingType })));
  const totalQty = rowInfos.reduce((s, r) => s + (r.total ?? 0), 0);

  const isValid = !!(header.warehouse && (!isOtherWarehouse || header.otherWarehouse.trim()) && header.doNumber.trim());

  // "+ New DO (another warehouse)" (a saved DO opened from the Board): order
  // lines with barrels left after every DO of this round (2026-11-21: summed
  // per line — see orderLinesWithoutDo). roundDoLines is loaded above.
  const linesWithoutDo = isEditing && boardLink && rowsOrder && roundDoLines
    ? orderLinesWithoutDo(rowsOrder, orderEntries, [{ lines: roundDoLines.map((l, i) => ({ id: String(i), ...l })) }])
    : [];
  const openNewDoForRest = () => {
    if (!linkedOrder || !linesWithoutDo.length) return;
    const p = new URLSearchParams({ fromDispatch: '1', orderRef: linkedOrder.orderId, round: String(linkedOrder.round) });
    if (dispatchPlannedAt) p.set('plannedAt', dispatchPlannedAt);
    if (dispatchRemark.trim()) p.set('remark', dispatchRemark.trim());
    if (header.fulfilmentType === 'Self Pickup') p.set('fulfilment', 'self_pickup');
    else if (isPorter(header.fulfilmentType)) p.set('fulfilment', 'porter');
    else if (isDirectVehicle(header.fulfilmentType)) p.set('fulfilment', 'direct_transporter');
    else if (header.fulfilmentType === WAREHOUSE_TRANSFER) p.set('fulfilment', 'warehouse_transfer');
    p.set('lines', linesWithoutDo.map(l => l.seq).join(','));
    navigate(`/stock-movements/new-outward?${p.toString()}`);
  };

  // The whole DO for PDF / JPEG / Email — from the form as it is now, even
  // before Save. Line 1's fields are also on the top level for older readers;
  // generateOutwardPDF (and the JPEG built from it) print every line in `lines`.
  // In Edit mode the rows hold the SAVED billing_name (see the load effect).
  const num = (v: string) => (v.trim() === '' ? null : Number(v));
  const buildOutwardData = (): OutwardDO => {
    const doLines: OutwardDoLine[] = lines.map(l => ({
      whLotNo: l.lotNo.trim() || undefined,
      inwardDate: l.lotDate || undefined,
      productName: l.productName.trim(),
      productCode: l.productCode || undefined,
      billingName: l.billingName.trim() || undefined,
      numArticles: l.numArticles.trim() || undefined,
      packing: num(l.packing) ?? undefined,
      totalQty: lineTotal(l) ?? undefined,
      packagingType: l.packagingType || undefined,
      weightType: l.weightType || undefined,
    }));
    const first = doLines[0];
    return {
      id: movementId || '',
      type: 'outward',
      warehouse: isOtherWarehouse ? header.otherWarehouse.trim() : header.warehouse,
      ...first,
      doNumber: header.doNumber.trim() || undefined,
      doDate: header.doDate || undefined,
      partyName: header.partyName || undefined,
      otherParty: isOtherParty ? (header.otherParty.trim() || undefined) : undefined,
      transporter: header.transporter || undefined,
      otherTransporter: isOtherTransporter ? (header.otherTransporter.trim() || undefined) : undefined,
      fulfilmentType: header.fulfilmentType || undefined,
      note: header.note.trim() || undefined,
      created_by: user?.email ?? undefined,
      lines: doLines,
    };
  };

  // Cheap customer resolution for the Email modal — a Party Name that isn't
  // a customer just leaves the To field blank (expected fallback).
  // 2026-11-21: a Transfer party (TRANSFER_PARTIES) is never a customer.
  const customer = isTransferParty(header.partyName) ? undefined : data.customers.find(c => c.name === header.partyName);

  const handleGeneratePDF = async () => {
    const unit = data.units.find(u => u.is_default);
    await generateOutwardPDF(buildOutwardData(), customer, data.settings, data.signatories.find(s => s.is_default), unit, true);
  };

  // 2026-11-14: JPEG replaces DOCX — the DO PDF rendered as one image
  // (src/lib/outwardJpeg.ts); the Email to Client attachment uses the same.
  const [jpegBusy, setJpegBusy] = useState(false);
  const handleGenerateJPEG = async () => {
    if (jpegBusy) return;
    setJpegBusy(true);
    try {
      const unit = data.units.find(u => u.is_default);
      await downloadOutwardJPEG(buildOutwardData(), customer, data.settings, data.signatories.find(s => s.is_default), unit);
    } catch (err: any) {
      showToast('err', `Could not create the JPEG: ${err?.message || err}`);
    } finally {
      setJpegBusy(false);
    }
  };

  // 2026-10-12: "Email to Client" only works on a saved DO.
  // 2026-10-26: a Delivery DO's email names its transporter, so it must be
  // SAVED — checked against the database, and the form must not hold unsaved
  // Transporter / Fulfilment Type changes.
  const openEmailModal = async () => {
    if (viewOnly) return;
    if (!movementId) { setError('Please save the outward entry first'); return; }
    setError('');
    const { data: saved, error: loadErr } = await supabase.from('stock_movements')
      .select('transporter, other_transporter, fulfilment_type').eq('id', movementId).maybeSingle();
    if (loadErr || !saved) { setError(`Could not check this DO: ${loadErr?.message || 'entry not found'}`); return; }
    const savedTransporter = outwardTransporterName({ transporter: saved.transporter, otherTransporter: saved.other_transporter });
    const formTransporter = outwardTransporterName({ transporter: header.transporter, otherTransporter: isOtherTransporter ? header.otherTransporter : '' });
    if ((saved.fulfilment_type || '') !== header.fulfilmentType || (isOutwardDeliveryType(header.fulfilmentType) && savedTransporter !== formTransporter)) {
      setError('Please save your changes first.');
      return;
    }
    if (isOutwardDeliveryType(saved.fulfilment_type) && !savedTransporter) {
      setTransporterError(true);
      setError('Please select a transporter and save first.');
      return;
    }
    setShowEmailModal(true);
  };

  // 2026-10-12: stamps email_sent_at after "Email to Client" succeeds.
  // 2026-11-03: on EVERY line of the DO (one email, one PDF), logged once.
  // 2026-10-16: a DO linked to a Board order also completes Dispatch Step 6
  // here (once every DO of the round is emailed).
  const markOutwardEmailSent = async () => {
    if (viewOnly || !movementId) return;
    const sentAt = new Date().toISOString();
    try {
      const ids = savedIds.length ? savedIds : [movementId];
      let q = supabase.from('stock_movements').update({ email_sent_at: sentAt }).eq('type', 'outward');
      q = header.doNumber ? q.eq('do_number', header.doNumber) : q.in('id', ids);
      const { data: rows, error: updErr } = await q.select('id, do_number, fulfilment_type');
      if (updErr) throw updErr;
      if (!rows || rows.length === 0) throw new Error('entry not found');
      logActivity({
        module: 'stock_movements', recordId: movementId,
        recordLabel: `${rows[0].do_number || header.doNumber || movementId} · Outward · Email to Client sent${rows.length > 1 ? ` (${rows.length} products)` : ''}`,
        action: 'update', before: { email_sent_at: emailSentAt }, after: { email_sent_at: sentAt },
      });
      setEmailSentAt(sentAt);
      if (linkedOrder) {
        if (!canActOnDispatchBoard(user?.email) || isReadOnlyUser) {
          setEmailResult({ ok: false, msg: 'Email sent. Step 6 will be completed by MIS / Samata.' });
          return;
        }
        setEmailResult(stepResultNote(await markDispatchStepDone(linkedOrder, sentAt)));
        return;
      }
      navigate(outwardListPath(true, rows[0].fulfilment_type));
    } catch (err: any) {
      setError(`Email was sent, but it could not be recorded: ${err?.message || 'unknown error'}`);
    }
  };

  // The History Log's view of a DO: header once, one readable line per product.
  const doLogShape = (rows: any[]) => {
    const r0 = rows[0] || {};
    const shape: Record<string, any> = {
      do_number: r0.do_number, warehouse: r0.warehouse, do_date: r0.do_date, party_name: r0.party_name,
      transporter: r0.transporter, fulfilment_type: r0.fulfilment_type, note: r0.note,
    };
    rows.forEach((r, i) => {
      shape[`line_${i + 1}`] = `Lot ${r.wh_lot_no || '—'}${r.fact_lot_no ? ` (Factory ${r.fact_lot_no})` : ''} · ${r.product_name || '—'} · ${r.billing_name || '—'} · ${r.num_articles || 0} × ${r.packing ?? '—'} = ${r.total_qty ?? '—'}`;
    });
    return shape;
  };

  const save = async () => {
    if (viewOnly) return;
    if (!isValid) { setError('Please select a Warehouse (DO Number is generated from it).'); return; }
    if (saveBlock) { setError(''); showToast('err', saveBlock); return; }
    if (!FULFILMENT_TYPES.includes(header.fulfilmentType)) {
      setFulfilmentError(true);
      setError('Please select a Fulfilment Type.');
      return;
    }
    if (isOutwardDeliveryType(header.fulfilmentType)
      && !outwardTransporterName({ transporter: header.transporter, otherTransporter: isOtherTransporter ? header.otherTransporter : '' })) {
      setTransporterError(true);
      setError(`Please select a transporter for ${header.fulfilmentType}.`);
      return;
    }
    setSaving(true);
    setError('');
    // 2026-09-19: activeDoer (the person acting right now), else the login.
    const actingEmail = activeDoer?.email ?? user?.email ?? null;
    const headerPayload = {
      warehouse: isOtherWarehouse ? header.otherWarehouse.trim() : header.warehouse,
      do_number: header.doNumber.trim(),
      do_date: header.doDate || null,
      party_name: header.partyName || null,
      other_party: isOtherParty ? (header.otherParty.trim() || null) : null,
      transporter: header.transporter || null,
      other_transporter: isOtherTransporter ? (header.otherTransporter.trim() || null) : null,
      fulfilment_type: header.fulfilmentType || null,
      note: header.note.trim() || null,
      // 2026-10-16: a DO made from the Board is linked to its order + round.
      order_id: fromDispatch ? orderRef : null,
      dispatch_round: fromDispatch ? dispatchRound : null,
    };
    const linesPayload = lines.map(l => ({
      wh_lot_no: l.lotNo.trim(),
      product_name: l.productName.trim(),
      // 2026-11-03: stored for Wada lines only (save_outward_do).
      product_code: l.productCode.trim() || null,
      billing_name: l.billingName.trim() || null,
      inward_date: l.lotDate || null,
      fact_lot_no: l.factLotNo.trim() || null,
      num_articles: l.numArticles.trim(),
      packing: l.packing.trim(),
      weight_type: l.weightType || null,
      packaging_type: l.packagingType || null,
      order_line_seq: l.orderLineSeq,
    }));
    const { error: saveErr, result } = await saveOutwardDoWithRetry(
      isEditing ? movementId : null, headerPayload, linesPayload, actingEmail,
      doNumber => setHeader(h => ({ ...h, doNumber })),
    );
    if (saveErr || !result) {
      // Nothing was saved and no stock changed (one database transaction).
      setError(friendlyStockError(saveErr) || 'Failed to save the DO.');
      setSaving(false);
      return;
    }
    const products = lines.map(l => l.productName.trim()).filter(Boolean).join(', ');
    logActivity({
      module: 'stock_movements', recordId: result.ids[0],
      recordLabel: `DO ${result.do_number || '—'} · ${products} · Lot ${lines.map(l => l.lotNo.trim() || '—').join(', ')}`,
      action: isEditing ? 'update' : 'insert',
      before: isEditing ? doLogShape(result.before) : undefined,
      after: doLogShape(result.after),
    });
    await afterSave(result.ids[0]);
    setSaving(false);
  };

  if (loadingMovement) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3 text-g400">
        <Loader2 size={28} className="animate-spin" />
        <div className="font-mono text-[10px] font-bold tracking-[2px] uppercase">Loading Outward Entry…</div>
      </div>
    );
  }

  // 2026-10-06: a login that isn't allowed to act on the board could still
  // type this URL — no form for them, just a way back.
  if (fromDispatch && (!canActOnDispatchBoard(user?.email) || isReadOnlyUser)) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3 px-6 text-center">
        <div className="font-serif text-xl text-blk">You don't have permission to issue DO from Dispatch</div>
        <Button variant="secondary" onClick={goBack}>Back to Dispatch board</Button>
      </div>
    );
  }

  // 2026-10-16: the order this DO belongs to (header line).
  const headerOrder = rowsOrder || (boardLink ? data.orders.find(o => o.id === orderRef) : undefined);
  // A saved DO linked to a Board order that isn't emailed yet.
  const awaitingEmail = isEditing && !viewOnly && !!linkedOrder && !emailSentAt && !emailResult;
  const canNewDo = isEditing && !viewOnly && boardLink && !!linkedOrder && linesWithoutDo.length > 0
    && canActOnDispatchBoard(user?.email) && !isReadOnlyUser;
  const cellInput = 'w-full font-sans text-[12.5px] text-blk bg-white border border-g300 rounded-[3px] px-[7px] py-[6px] outline-none focus:border-red-mrt focus:ring-[2px] focus:ring-red-lt';
  const cellLocked = `${cellInput} bg-g100 text-g600 cursor-not-allowed`;
  // 2026-12-15: the same box around a dropdown component (Wada rows).
  const cellBox = 'w-full font-sans text-[12.5px] text-blk bg-white border border-g300 rounded-[3px] px-[7px] py-[6px] focus-within:border-red-mrt focus-within:ring-[2px] focus-within:ring-red-lt';
  const thCls = 'font-mono text-[8.5px] font-bold tracking-[1px] uppercase text-g500 text-left px-[5px] py-[6px] whitespace-nowrap border-b border-g200';

  return (
    <div className="flex flex-col h-full animate-in fade-in duration-300">
      <div className="pt-5 px-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="font-mono text-[9px] font-bold tracking-[3px] uppercase text-red-mrt mb-1">{boardLink ? 'Dispatch · Step 06 · Issue DO' : 'Stock Movements Module'}</div>
            <h1 className="font-serif text-2xl text-blk tracking-tight leading-tight">
              {viewOnly ? <>View <em className="italic text-red-mrt">Outward Entry</em></>
                : isEditing ? <>Edit <em className="italic text-red-mrt">Outward Entry</em></> : <>Log <em className="italic text-red-mrt">New Outward</em></>}
              {viewOnly && <span className="ml-2 align-middle font-sans not-italic text-[10.5px] font-semibold tracking-normal text-g600 bg-g100 border border-g200 rounded px-1.5 py-[2px]">View only</span>}
            </h1>
            <p className="text-xs text-g500 mt-1 font-light">
              {viewOnly ? 'A saved Delivery Order stock outward — nothing can be changed here.'
                : isEditing ? 'Update a previously logged Delivery Order stock outward.' : 'Record a Delivery Order stock outward — one warehouse, one or more products.'}
            </p>
            {(boardLink || linkedOrder) && headerOrder && (
              <p className="text-[12px] text-blk mt-1 font-semibold">
                <span className="font-mono">{headerOrder.soNumber || headerOrder.id}</span> · {headerOrder.cust}
              </p>
            )}
          </div>
          <Button variant="secondary" onClick={goBack}>Back</Button>
        </div>
        {/* 2026-10-16: Step 6 completes when the DO is EMAILED, not on save. */}
        {awaitingEmail && (
          <div className="mt-3 border border-amber-300 bg-amber-50 text-amber-800 rounded-[4px] px-3 py-2 text-[12.5px] font-semibold">
            DO {header.doNumber || '—'} saved. Click Email to Client to complete Step 6.
          </div>
        )}
        {/* Opened from the Board after Step 6 was undone — the DO was already emailed once. */}
        {boardLink && isEditing && !viewOnly && !!linkedOrder && !!emailSentAt && !emailResult && (
          <div className="mt-3 border border-amber-300 bg-amber-50 text-amber-800 rounded-[4px] px-3 py-2 text-[12.5px] font-semibold">
            DO {header.doNumber || '—'} was emailed {fmtIST(new Date(emailSentAt), 'dd-MMM-yyyy hh:mm a')}. Click Email to Client again to complete Step 6.
          </div>
        )}
        {emailResult && (
          <div className={`mt-3 border rounded-[4px] px-3 py-2 text-[12.5px] font-semibold flex flex-wrap items-center gap-2 ${emailResult.ok ? 'border-green-300 bg-green-50 text-green-800' : 'border-amber-300 bg-amber-50 text-amber-800'}`}>
            <span className="flex-1 min-w-[200px]">{emailResult.msg}</span>
            {emailResult.retry && (
              <Button size="sm" variant="secondary" onClick={retryDispatchStep} disabled={saving}>{saving ? 'Trying…' : 'Try again'}</Button>
            )}
            <Button size="sm" variant="primary" onClick={() => navigate(DISPATCH_BOARD_PATH)}>Back to Board</Button>
          </div>
        )}
        {/* 2026-11-03: products of this order not on any DO of this round yet
            (e.g. stock in another warehouse) — they need their own DO. */}
        {canNewDo && (
          <div className="mt-3 border border-g200 bg-g50 rounded-[4px] px-3 py-2 text-[12.5px] flex flex-wrap items-center gap-2">
            <span className="flex-1 min-w-[200px] text-g700">
              Not on any DO yet: <strong className="text-blk">{linesWithoutDo.map(l => `${l.desc || 'Item'} (${l.left})`).join(', ')}</strong>
            </span>
            <Button size="sm" variant="secondary" onClick={openNewDoForRest}>+ New DO (another warehouse)</Button>
          </div>
        )}
      </div>

      <div className="px-6 pb-7 pt-[14px] flex-1 overflow-y-auto">
        <fieldset disabled={viewOnly} className="min-w-0 m-0 p-0 border-0">
        <div className="flex flex-col gap-[14px]">
          <div className={cardCls}>
            <div className={sectionHeaderCls}>DO Details</div>
            <div className="grid grid-cols-4 gap-[12px]">
              <div>
                <label className={labelCls}>Warehouse <span className="text-red-mrt">*</span></label>
                <select className={selectCls} value={header.warehouse} onChange={e => onWarehouseChange(e.target.value)}>
                  <option value="">Select...</option>
                  {WAREHOUSES.map(w => <option key={w} value={w}>{w}</option>)}
                  {/* 2026-11-13: Direct Delivery — Board (Step 6) only, always last. */}
                  {fromDispatch && <option value={DIRECT_DELIVERY}>{DIRECT_DELIVERY}</option>}
                  {header.warehouse && !WAREHOUSES.includes(header.warehouse) && !isDirectDelivery && <option value={header.warehouse}>{header.warehouse}</option>}
                </select>
                {isWada && <p className="text-[11px] text-g500 mt-1">Wada: not linked to stock — type every product field.</p>}
              </div>
              {isOtherWarehouse && (
                <div>
                  <label className={labelCls}>Other Warehouse <span className="text-red-mrt">*</span></label>
                  <input className={inputCls} value={header.otherWarehouse} onChange={setH('otherWarehouse')} />
                </div>
              )}
              {!isDirectDelivery && (<>
              <div>
                <label className={labelCls}>DO Number <span className="text-red-mrt">*</span></label>
                {/* 2026-09-09: auto-generated from the Warehouse, never typed;
                    never changes once saved. */}
                <input className={`${inputCls} bg-g100 text-g600 cursor-not-allowed`} value={header.doNumber} readOnly />
              </div>
              <div>
                <label className={labelCls}>DO Date</label>
                <input type="date" className={inputCls} value={header.doDate} onChange={setH('doDate')} />
              </div>
              {/* 2026-12-23 (user): Factory Lot No sits next to DO Date, not in the Products
                  table. It belongs to each product's lot, so a DO with more than one product
                  shows one box per product, numbered like the # in the table. */}
              <div>
                <label className={labelCls}>Factory Lot No</label>
                <div className="flex flex-col gap-[6px]">
                  {lines.map((l, idx) => (
                    <div key={l.key} className="flex items-center gap-[8px]">
                      {lines.length > 1 && <span className="font-mono text-[11px] text-g500 w-[16px] shrink-0">{idx + 1}</span>}
                      <input className={inputCls} value={l.factLotNo} maxLength={40}
                        aria-label={lines.length > 1 ? `Factory Lot No, product ${idx + 1}` : 'Factory Lot No'}
                        title={l.lotNo.trim() ? `Lot ${l.lotNo.trim()}` : undefined}
                        onChange={e => updateLine(l.key, { factLotNo: e.target.value })} />
                    </div>
                  ))}
                </div>
              </div>
              </>)}
            </div>
          </div>

          {!isDirectDelivery && (<>
          <div className={cardCls}>
            <div className={sectionHeaderCls}>Products</div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse min-w-[1100px]">
                <thead>
                  <tr>
                    <th className={thCls}>#</th>
                    {/* 2026-11-18: stock warehouses — Product Name (search)
                        first, then Lot No (pick from its lots, or type). Wada
                        keeps the old order (every field typed). */}
                    {!isWada && <th className={thCls}>Product Name</th>}
                    <th className={thCls}>Lot No *</th>
                    <th className={thCls}>Lot Date</th>
                    {isWada && <th className={thCls}>Product Name *</th>}
                    <th className={thCls}>Product Code</th>
                    <th className={thCls}>Billing Name{isWada && ' *'}</th>
                    <th className={thCls}>No of Barrels *</th>
                    <th className={thCls}>Packing{isWada && ' *'}</th>
                    <th className={thCls}>Total Qty</th>
                    <th className={thCls}>Packing Type</th>
                    <th className={thCls}>MOU</th>
                    <th className={thCls}></th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l, idx) => {
                    const info = rowInfos[idx];
                    const lot = info.lot;
                    // 2026-11-03 (UI cleanup, user's rule): no text under the
                    // row. A real problem turns its box red with the message as
                    // the box's tooltip; stock / order figures are tooltips too.
                    const bad = (f: RowInfo['problemField']) => !!info.problem && !info.problemSoft && info.problemField === f;
                    const tip = (f: RowInfo['problemField'], normal?: string) => (info.problem && info.problemField === f ? info.problem : normal) || undefined;
                    const redCls = 'border-red-mrt ring-[2px] ring-red-lt';
                    const fromLot = lot ? `From lot ${lot.lotNo}` : undefined;
                    // 2026-11-04: the row's order-line label (tooltip — no text under rows).
                    const lineTip = rowsOrder && l.orderLineSeq != null
                      ? `Order line: ${orderLineLabel(rowsOrder, l.orderLineSeq, orderRemaining.get(l.orderLineSeq) ?? 0)}` : undefined;
                    const stockTip = [
                      lot && (isEditing && !l.lotTouched
                        ? `Available (after this DO): ${lot.available}`
                        : `Available at ${header.warehouse} (Lot ${lot.lotNo}): ${info.maxBarrels ?? lot.available} barrels`),
                      info.orderNeeds !== null && `Order needs (remaining): ${info.orderNeeds} barrels`,
                      lineTip,
                      info.lineOnDo && `This DO (rows ${info.lineOnDo.rows.join(' + ')}): ${info.lineOnDo.sum} barrels`,
                    ].filter(Boolean).join(' · ');
                    const packingTip = info.packingMismatch && lot
                      ? `Order packing is ${info.orderPacking} per barrel, but lot ${lot.lotNo} is ${lot.packing} — the lot's packing is used.`
                      : fromLot;
                    const totalTip = isEditing && !l.lotTouched && l.savedTotal != null && info.total !== null && Number(l.savedTotal) !== info.total
                      ? `Recalculated from barrels × packing (saved: ${String(l.savedTotal)})` : '= No of Barrels × Packing';
                    return (
                      <tr key={l.key} className="align-top border-b border-g100">
                        <td className="px-[5px] py-[11px] font-mono text-[11px] text-g500">{idx + 1}</td>
                        {!isWada && (
                          <td className="px-[5px] py-[5px] min-w-[190px]">
                            {/* 2026-11-21 (user rule): typeable on every row
                                (Board rows start with the order line's name).
                                The Lot No list shows the lots whose product
                                name contains this text; picking a lot sets it
                                to the lot's full stock product name. Saved as is. */}
                            <ProductPickerCell
                              className={`${cellInput} ${bad('product') ? redCls : ''}`}
                              value={l.productName}
                              options={pickerReady ? productOptions(l.productName) : []}
                              warehouse={header.warehouse}
                              loading={!pickerReady && !!header.warehouse}
                              title={tip('product', !header.warehouse ? 'Select a Warehouse first'
                                : 'Type a product name — the Lot No list shows the lots whose product contains it')}
                              onType={v => updateLine(l.key, { productName: v })}
                              onPick={name => onPickProduct(l, name)} />
                          </td>
                        )}
                        <td className="px-[5px] py-[5px] w-[120px]">
                          {isWada
                            ? <input className={`${cellInput} ${bad('lot') ? redCls : ''}`} value={l.lotNo} title={tip('lot', fromLot)}
                                onChange={e => onLotNoChange(l, e.target.value)} />
                            : <LotPickerCell id={`lot-${l.key}`} className={`${cellInput} ${bad('lot') ? redCls : ''}`} value={l.lotNo}
                                title={tip('lot', fromLot)} lots={pickerReady ? lotOptionsFor(l) : []} emptyMsg={lotEmptyMsg(l)} warehouse={header.warehouse}
                                onType={v => onLotNoChange(l, v)} onPick={v => onLotNoChange(l, v)} />}
                        </td>
                        <td className="px-[5px] py-[5px] w-[130px]">
                          <input type="date" className={cellInput} value={l.lotDate} onChange={e => updateLine(l.key, { lotDate: e.target.value })} />
                        </td>
                        {isWada && (
                          <td className="px-[5px] py-[5px] min-w-[170px]">
                            {/* 2026-11-03: Wada (no lot) — every field is the user's.
                                2026-12-15: a searchable product-master dropdown; a
                                pre-filled order name not in the master still shows. */}
                            <div title={tip('product')}>
                              <ProductSelect className={`${cellBox} ${bad('product') ? redCls : ''}`} value={l.productName}
                                names={wadaLists.names} hsnMap={wadaLists.nameHint} strict
                                onChange={name => onWadaPick(l, 'productName', name)} />
                            </div>
                          </td>
                        )}
                        <td className="px-[5px] py-[5px] w-[100px]">
                          {isWada
                            ? <ProductSelect className={cellBox} value={l.productCode} placeholder="Search code…"
                                names={WADA_CODES} hsnMap={WADA_CODE_HINT} strict
                                onChange={code => onWadaPick(l, 'productCode', code)} />
                            : <input className={cellLocked} value={l.productCode} readOnly title={fromLot} />}
                        </td>
                        <td className="px-[5px] py-[5px] min-w-[150px]">
                          {/* 2026-10-16: editable. From the Board (2026-11-19): the order line's billing
                              name (orderLineBillingName) — a lot never changes it. */}
                          {isWada
                            // 2026-12-15: Wada — dropdown of the master's billing names (the list the
                            // Order form fills Billing Name from). Typing is still allowed: the
                            // order line's own billing name may not be in the master.
                            ? <div title={tip('billing', lineTip)}>
                                <ProductSelect className={`${cellBox} ${bad('billing') ? redCls : ''}`} value={l.billingName}
                                  names={wadaLists.billing} hsnMap={wadaLists.billingHint} placeholder="Search billing name…"
                                  onChange={v => onWadaPick(l, 'billingName', v)} />
                              </div>
                            : <input className={`${cellInput} ${bad('billing') ? redCls : ''}`} value={l.billingName} title={tip('billing', lineTip)}
                                onChange={e => onBillingChange(l, e.target.value)} />}
                        </td>
                        <td className="px-[5px] py-[5px] w-[90px]">
                          <input type="number" className={`${cellInput} ${bad('barrels') ? redCls : ''}`} value={l.numArticles} title={tip('barrels', stockTip)}
                            onChange={e => updateLine(l.key, { numArticles: e.target.value, userBarrelsKey: lotKeyOf(header.warehouse, l.lotNo) })} />
                        </td>
                        <td className="px-[5px] py-[5px] w-[75px]">
                          {isWada
                            ? <input className={`${cellInput} ${bad('packing') ? redCls : ''}`} value={l.packing} title={tip('packing')}
                                onChange={e => updateLine(l.key, { packing: e.target.value })} />
                            : <input className={`${cellLocked} ${bad('packing') ? redCls : ''}`} value={l.packing} readOnly title={tip('packing', packingTip)} />}
                        </td>
                        <td className="px-[5px] py-[5px] w-[95px]">
                          <input className={`${cellLocked} font-semibold`} value={info.total === null ? '' : String(info.total)} readOnly title={totalTip} />
                        </td>
                        <td className="px-[5px] py-[5px] w-[130px]">
                          {isWada
                            ? <div className={cellBox}>
                                {/* 2026-12-15: the packing_types dropdown of Order / Dispatch. */}
                                <PackingTypeSelect options={packingTypeOptions} value={l.packagingType}
                                  onChange={v => updateLine(l.key, { packagingType: v })} />
                              </div>
                            : <input className={cellLocked} value={l.packagingType} readOnly title={l.packagingType} />}
                        </td>
                        <td className="px-[5px] py-[5px] w-[60px]">
                          {isWada
                            ? <select className={cellInput} value={l.weightType} onChange={e => updateLine(l.key, { weightType: e.target.value })}>
                                <option value=""></option>
                                {MOU_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                                {l.weightType && !MOU_OPTIONS.includes(l.weightType) && <option value={l.weightType}>{l.weightType}</option>}
                              </select>
                            : <input className={cellLocked} value={l.weightType} readOnly />}
                        </td>
                        <td className="px-[5px] py-[9px] w-[28px] whitespace-nowrap">
                          {/* 2026-11-21: another lot for the SAME order line, in a new row right under this one. */}
                          {!viewOnly && rowsOrder && l.orderLineSeq != null && rowsOrder.items.some(i => i.seq === l.orderLineSeq) && (
                            <button type="button" onClick={() => addLotRowAfter(l)}
                              title={`Add another lot for ${orderLineLabel(rowsOrder, l.orderLineSeq)}`}
                              className="mr-1 px-1.5 py-[1px] rounded-[3px] border border-g200 text-[10.5px] font-semibold text-g600 hover:text-blk hover:border-g400">
                              + Lot
                            </button>
                          )}
                          {!viewOnly && (
                          <button type="button" onClick={() => removeLine(l.key)} disabled={lines.length <= 1}
                            title={lines.length <= 1 ? 'A DO needs at least one product' : 'Remove this product'}
                            className="p-1 text-g400 hover:text-red-mrt disabled:opacity-30 disabled:cursor-not-allowed">
                            <X size={14} />
                          </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="flex items-center gap-4 mt-3">
              {!viewOnly && <Button size="sm" variant="secondary" onClick={addLine}><Plus size={12} className="mr-1 inline" /> Add product</Button>}
              {/* 2026-11-03: which order line the new row is for — also one
                  already on the DO (same product from another lot). */}
              {rowsOrder && !viewOnly && (
                <label className="flex items-center gap-2 text-[11.5px] text-g600">
                  for
                  <select className="font-sans text-[12px] text-blk bg-white border border-g300 rounded-[3px] px-[6px] py-[4px] outline-none focus:border-red-mrt"
                    value={addForSeq} onChange={e => setAddForSeq(e.target.value)}>
                    <option value="">{isWada ? 'the line its Billing Name matches' : "the line matching the lot's product"}</option>
                    {rowsOrder.items.map(i => (
                      <option key={i.seq} value={String(i.seq)}>
                        {orderLineLabel(rowsOrder, i.seq, orderRemaining.get(i.seq) ?? 0)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div className="ml-auto text-[12px] text-g600">
                Total: <strong className="text-blk">{totalPacking}</strong>
                <span className="mx-2 text-g300">·</span>
                <strong className="text-blk">{totalQty.toLocaleString('en-IN')}</strong> total quantity
                <span className="mx-2 text-g300">·</span>
                {lines.length} product{lines.length === 1 ? '' : 's'}
              </div>
            </div>
          </div>

          <div className={cardCls}>
            <div className={sectionHeaderCls}>Party, Transporter &amp; Note</div>
            <div className="grid grid-cols-4 gap-[12px]">
              <div>
                <label className={labelCls}>Party Name</label>
                <SearchableCombobox
                  className={inputCls}
                  options={partyOptionsWithTransfers}
                  value={header.partyName}
                  // 2026-11-21: a Transfer party with no Fulfilment Type yet → Warehouse Transfer (still changeable).
                  onChange={v => setHeader(h => ({ ...h, partyName: v, transporter: transporterByParty[v] || h.transporter,
                    fulfilmentType: fulfilmentTypeByParty[v] || h.fulfilmentType || (isTransferParty(v) ? WAREHOUSE_TRANSFER : '') }))}
                />
              </div>
              {isOtherParty && (
                <div>
                  <label className={labelCls}>Other Party</label>
                  <input className={inputCls} value={header.otherParty} onChange={setH('otherParty')} />
                </div>
              )}
              <div>
                <label className={labelCls}>Transporter{isOutwardDeliveryType(header.fulfilmentType) && <> <span className="text-red-mrt">*</span></>}</label>
                <SearchableCombobox className={`${inputCls} ${transporterError && !isOtherTransporter ? 'border-red-mrt' : ''}`} options={transporterOptions} value={header.transporter}
                  onChange={v => { setTransporterError(false); setHeader(h => ({ ...h, transporter: v })); }} />
                {transporterError && <p className="text-red-mrt text-[11px] mt-1">Please select a transporter for Delivery.</p>}
              </div>
              {isOtherTransporter && (
                <div>
                  <label className={labelCls}>Other Transporter{isOutwardDeliveryType(header.fulfilmentType) && <> <span className="text-red-mrt">*</span></>}</label>
                  <input className={`${inputCls} ${transporterError ? 'border-red-mrt' : ''}`} value={header.otherTransporter}
                    onChange={e => { setTransporterError(false); setH('otherTransporter')(e); }} />
                </div>
              )}
              <div>
                <label className={labelCls}>Fulfilment Type <span className="text-red-mrt">*</span></label>
                {/* 2026-10-12: required, Delivery / Self Pickup only. An old
                    entry saved as "Both" still shows its value here, but
                    Save asks for one of the two. */}
                <select
                  className={`${selectCls} ${fulfilmentError ? 'border-red-mrt' : ''}`}
                  value={header.fulfilmentType}
                  onChange={e => { setFulfilmentError(false); setTransporterError(false); setError(''); setH('fulfilmentType')(e); }}
                >
                  <option value="">Select...</option>
                  {FULFILMENT_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                  {header.fulfilmentType && !FULFILMENT_TYPES.includes(header.fulfilmentType) && (
                    <option value={header.fulfilmentType}>{header.fulfilmentType}</option>
                  )}
                </select>
                {fulfilmentError && <p className="text-red-mrt text-[11px] mt-1">Please select a Fulfilment Type.</p>}
              </div>
              <div>
                <label className={labelCls}>Loading Charges</label>
                <input className={`${inputCls} cursor-default`} readOnly value={loadingChargesFor(header.fulfilmentType)} placeholder="Select Fulfilment Type" title="Set by Fulfilment Type" />
              </div>
            </div>
            <div className="mt-3">
              <label className={labelCls}>Note</label>
              <textarea className={`${inputCls} min-h-[68px]`} value={header.note} onChange={setH('note')} />
            </div>
          </div>
          </>)}
        </div>
        </fieldset>
      </div>

      {viewOnly ? (
      // 2026-12-19: view=1 — only PDF, JPEG and Back.
      <div className="flex items-center gap-2 p-[14px_20px] bg-g100 border-t border-g200 sticky bottom-0">
        <button type="button" onClick={handleGeneratePDF}
          className="bg-g700 text-white font-mono text-[11px] font-bold tracking-widest uppercase px-[20px] py-[10px] rounded-[3px] shadow-sm hover:bg-blk disabled:opacity-50 flex items-center gap-2">
          <svg viewBox="0 0 16 16" width="12" height="12" className="fill-current"><path d="M4 2v12h8V6l-4-4H4zm1 1h2v3h2V3h1.172L11 3.828V13H5V3zm2 6v3h2v-3H7z" /></svg>
          PDF
        </button>
        <button type="button" onClick={handleGenerateJPEG} disabled={jpegBusy}
          className="bg-blue-600 text-white font-mono text-[11px] font-bold tracking-widest uppercase px-[20px] py-[10px] rounded-[3px] shadow-sm hover:bg-blue-700 disabled:opacity-50 flex items-center gap-2">
          {jpegBusy ? <Loader2 size={12} className="animate-spin" /> : <ImageIcon size={12} />}
          {jpegBusy ? 'JPEG…' : 'JPEG'}
        </button>
        <Button variant="secondary" onClick={goBack}>Back</Button>
        {error && <div className="ml-4 text-red-mrt text-[11px] font-bold max-w-[420px]">{error}</div>}
      </div>
      ) : isDirectDelivery ? (
      // 2026-11-13: Direct Delivery — the one button.
      <div className="flex items-center gap-2 p-[14px_20px] bg-g100 border-t border-g200 sticky bottom-0">
        <Button variant="primary" onClick={issueDirectDelivery} disabled={saving}>
          {saving ? 'Issuing…' : 'Issue DO'}
        </Button>
        {error && <div className="ml-4 text-red-mrt text-[11px] font-bold max-w-[520px]">{error}</div>}
      </div>
      ) : (
      <div className="flex items-center gap-2 p-[14px_20px] bg-g100 border-t border-g200 sticky bottom-0">
        {/* 2026-11-03 (UI cleanup): clickable even with a problem — save()
            then shows the first problem as a toast and saves nothing. */}
        <Button variant="primary" onClick={() => save()} disabled={saving}
          title={saveBlock || undefined}>
          {saving ? 'Saving…' : isEditing ? 'Save Changes' : 'Save Outward Entry'}
        </Button>
        <button type="button" onClick={handleGeneratePDF} disabled={saving}
          className="bg-g700 text-white font-mono text-[11px] font-bold tracking-widest uppercase px-[20px] py-[10px] rounded-[3px] shadow-sm hover:bg-blk disabled:opacity-50 flex items-center gap-2">
          <svg viewBox="0 0 16 16" width="12" height="12" className="fill-current"><path d="M4 2v12h8V6l-4-4H4zm1 1h2v3h2V3h1.172L11 3.828V13H5V3zm2 6v3h2v-3H7z" /></svg>
          PDF
        </button>
        <button type="button" onClick={handleGenerateJPEG} disabled={saving || jpegBusy}
          className="bg-blue-600 text-white font-mono text-[11px] font-bold tracking-widest uppercase px-[20px] py-[10px] rounded-[3px] shadow-sm hover:bg-blue-700 disabled:opacity-50 flex items-center gap-2">
          {jpegBusy ? <Loader2 size={12} className="animate-spin" /> : <ImageIcon size={12} />}
          {jpegBusy ? 'JPEG…' : 'JPEG'}
        </button>
        <button type="button" onClick={openEmailModal} disabled={saving}
          className="bg-blk text-white font-mono text-[11px] font-bold tracking-widest uppercase px-[20px] py-[10px] rounded-[3px] shadow-sm hover:bg-g700 hover:-translate-y-0.5 active:translate-y-0 disabled:opacity-50 flex items-center gap-2">
          <svg viewBox="0 0 16 16" width="12" height="12" className="fill-current"><path d="M2 4h12v8H2zM3 5l5 3.5L13 5v-.5L8 8 3 4.5V5z" /></svg>
          Email to Client
        </button>
        <Button variant="secondary" onClick={goBack} disabled={saving}>Cancel</Button>
        <div className="ml-auto text-[11px] text-g500">Fields marked <span className="text-red-mrt">*</span> required</div>
        {error && <div className="ml-4 text-red-mrt text-[11px] font-bold max-w-[420px]">{error}</div>}
      </div>
      )}

      {toast && (
        <div className={`fixed bottom-5 right-5 z-50 max-w-[560px] flex items-start gap-2 px-4 py-2.5 rounded-[4px] shadow-lg text-[12.5px] font-medium text-white animate-in slide-in-from-bottom-2 ${toast.type === 'ok' ? 'bg-sW' : 'bg-red-mrt'}`}>
          {toast.msg}
        </div>
      )}

      {showEmailModal && (
        <SendEmailModal
          mode="outward"
          doc={buildOutwardData()}
          orderCustomer={rowsOrder?.cust}
          customer={customer}
          settings={data.settings}
          defaultSignatory={data.signatories.find(s => s.is_default)}
          onClose={() => setShowEmailModal(false)}
          onSent={() => { setShowEmailModal(false); markOutwardEmailSent(); }}
        />
      )}
    </div>
  );
}
