// Full-page "New Inward" entry form for the Stock Movements module —
// replaces the "Stock Inward" Google Form. Page chrome (header/back button,
// sectioned white cards, sticky bottom action bar) mirrors NewEnquiry.tsx /
// NewDispatchEntry.tsx rather than a modal, per the same convention used
// throughout the app for "add a new record" flows.
//
// Save logic (moved here from the old StockInwardModal.tsx) does two things
// client-side, no DB trigger:
//   1. Inserts one row into stock_movements (the immutable audit trail).
//   2. Upserts the matching stock_lots row by wh_lot_no, so Stock Summary's
//      running party/godown balances stay correct without StockSummary.tsx
//      itself changing at all.
//
// Column ownership: no_of_barrels / packing_type / mou / packing_detail are
// exclusive to this form (see supabase/migrations/20260903120400_stock_inward_exclusive_columns.sql)
// — NewStockOutward.tsx and StockLotModal.tsx keep using the older packing /
// packaging_type / weight_type / unit columns unaffected. The only columns
// still shared with Outward are the party quantity columns (qty_hariom,
// qty_reliable, qty_swastik, qty_balaji) and quantity/total_qty,
// matched via wh_lot_no — that's the deliberate reconciliation mechanism.
// 2026-09-05: the party column tracks the running BARREL count for that
// party/godown (i.e. No of Barrels), not Total Quantity — quantity/total_qty
// is the only place Total Quantity (barrels × packing) is meant to show up.
// Previously both were being set to the same Total Quantity value, which
// made Stock Summary's per-party column redundant with its own Total Quantity
// column instead of showing barrel counts.
// product_code is the one exception: it reuses stock_lots' existing column
// (also edited via StockLotModal.tsx), the same way product_name/wh_lot_no/
// fact_lot_no already work — populated at lot creation, editable after.
//
// Product Name / Product Code source: src/lib/stockInwardProducts.ts's
// PRODUCTS array (code+name pairs). Originally exclusive to this form,
// deliberately separate from PRODUCT_NAMES in stockMovementOptions.ts — as
// of 2026-09-07, NewStockOutward.tsx's "create" form (not yet its edit
// modal, OutwardEditModal.tsx) also switched to PRODUCTS directly, once it
// got its own read-only Product Code field (see that file's header comment
// for why). Product Code is derived, read-only — it's looked up from
// PRODUCTS whenever Product Name changes, never typed directly.
//
// See src/pages/StockMovements.tsx for the list view and
// supabase/migrations/20260903060000_create_stock_movements_table.sql for
// the base schema.
//
// 2026-09-05: this page now also handles EDITING an existing Inward entry,
// via ?movementId=<id> in the URL (same convention as NewOrder.tsx's
// ?orderId=<id> / NewQuote.tsx's ?id=<id> — a full page, not a popup).
// Previously editing used src/components/InwardEditModal.tsx, a compact
// modal; the user found that inconsistent with how Orders/Quotes edit (a
// full page reached via the same "new" route) and asked for the same
// treatment here. When movementId is present, this page fetches that one
// stock_movements row directly (this module is self-contained — no global
// store cache of movements to read from, unlike NewOrder.tsx/data.orders),
// pre-fills the form, and save() applies the edited quantities/details
// straight onto the SAME stock_lots row this movement is already linked to.
// InwardEditModal.tsx itself is no longer used by src/pages/StockMovements.tsx
// but is left on disk unused rather than deleted, in case anything still
// references it.
//
// 2026-09-05 (bugfix, same day): editing an entry was creating a duplicate
// row in Stock Summary instead of updating the original one. Root cause: the
// save() edit-mode logic re-found "the new lot" via a fresh lot-no lookup
// after reversing the old one, instead of reusing one fixed row throughout —
// any mismatch between those two lookups (e.g. this movement's lot having
// never been created in stock_lots to begin with, a separate pre-existing
// issue) silently fell into the insert-a-new-lot branch. Fixed by resolving
// the linked stock_lots row's id ONCE when the page loads (see `original`
// state below) and updating that same id directly in save(), rather than
// matching by lot-no string a second time.

import React, { useState, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAppStore } from '../store';
import { supabase, uploadPublicFile, resolveCoaStorageUrl } from '../lib/supabase';
import { fetchAllRows } from '../lib/fetchAll';
import { Button } from '../components/ui';
import { SearchableCombobox } from '../components/SearchableCombobox';
import { StockMovementWarehouse } from '../lib/types';
import { usePackingTypes } from '../hooks/usePackingTypes';
import { PRODUCTS } from '../lib/stockInwardProducts';
import { Loader2, Search, X } from 'lucide-react';
import { friendlyStockError } from '../lib/utils';
import { isCoaNotRequired } from '../lib/coaAge';
import { logActivity } from '../lib/activityLog';

// History log (2026-12-04): the inward fields an edit can change, as text, so the
// before/after diff shows only real changes (a number vs the same number as text
// would otherwise look like an edit).
const INWARD_LOG_FIELDS = ['warehouse', 'wh_lot_no', 'fact_lot_no', 'product_name', 'inward_date', 'no_of_barrels', 'mou',
  'packing_type', 'packing_detail', 'total_qty', 'make', 'remark', 'sample_off', 'coa_file', 'coa_url'] as const;
const inwardLogSnapshot = (row: Record<string, any> | null | undefined): Record<string, string | null> =>
  Object.fromEntries(INWARD_LOG_FIELDS.map(k => {
    const v = row?.[k];
    const s = v === null || v === undefined ? '' : String(v).trim();
    return [k, s === '' ? null : s];
  }));

const inputCls = "w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt transition-shadow";
const selectCls = "w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none appearance-none bg-[url('data:image/svg+xml,%3Csvg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'10\\' height=\\'6\\'%3E%3Cpath d=\\'M1 1l4 4 4-4\\' stroke=\\'%23888\\' stroke-width=\\'1.5\\' fill=\\'none\\' stroke-linecap=\\'round\\'/%3E%3C/svg%3E')] bg-no-repeat bg-[right_9px_center] pr-[26px] cursor-pointer focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt";
const labelCls = "block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]";
const sectionHeaderCls = "font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-red-mrt mb-[12px] pb-[7px] border-b border-g200";
const cardCls = "bg-white border border-g200 p-[18px_20px]";

const WAREHOUSES: StockMovementWarehouse[] = ['Hariom', 'Reliable', 'Swastik', 'Balaji'];

// Combobox options — derived from PRODUCTS, the single source of truth
// also used for the Product Code auto-fill lookup below.
const PRODUCT_NAME_OPTIONS = PRODUCTS.map(p => p.name);

// Party/godown → the stock_lots quantity column it feeds.
const PARTY_COLUMN: Record<string, string> = {
  Hariom: 'qty_hariom',
  Reliable: 'qty_reliable',
  Swastik: 'qty_swastik',
  Balaji: 'qty_balaji',
};

const emptyForm = {
  warehouse: '', whLotNo: '', factLotNo: '', productCode: '', productName: '',
  inwardDate: '', noOfBarrels: '', weightType: '', packagingType: '', packingDetail: '', totalQty: '',
  make: '', remark: '', sampleOff: false, coaFile: '', coaUrl: '',
};

export function NewStockInward() {
  const navigate = useNavigate();
  const { user, activeDoer } = useAppStore();
  const [searchParams] = useSearchParams();
  const movementId = searchParams.get('movementId');
  const isEditing = !!movementId;

  const [form, setForm] = useState(emptyForm);
  // 2026-11-13: Tops / Residue products need no COA — the COA field is
  // hidden and no coa_file / coa_url is sent (an existing COA on the lot or
  // on this entry is left as it is, never cleared).
  const coaNotRequired = isCoaNotRequired(form.productName);
  const coaFields = () => (coaNotRequired ? {} : { coa_file: form.coaFile.trim() || null, coa_url: form.coaUrl.trim() || null });
  const packingTypes = usePackingTypes();
  // Keep a legacy saved value (pre-2026-10-17 list) visible when editing,
  // since a native <select> shows blank for a value with no matching <option>.
  const packingTypeOptions =
    form.packagingType && !packingTypes.includes(form.packagingType)
      ? [...packingTypes, form.packagingType]
      : packingTypes;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [loadingMovement, setLoadingMovement] = useState(isEditing);
  // Captured once, when loading an existing entry for editing — the values
  // stock_lots was last adjusted with, so save() can reverse that OLD effect
  // before applying the edited one. Not kept in sync with `form` afterward.
  // 2026-09-05 (bugfix): also captures lotId — the id of the stock_lots row
  // this movement is actually linked to, resolved once here by matching its
  // wh_lot_no. save() now reuses THIS SAME id for both the reversal and the
  // re-apply, instead of re-matching "the new lot" by lot-no string a second
  // time — that second lookup was the bug: if the lot no wasn't changed it
  // should always re-find the same row, but any mismatch (a rename, or a
  // lot that never got created for this movement in the first place) made
  // it fall into the insert-a-new-lot branch, so editing an entry could
  // spin off a duplicate row in Stock Summary instead of updating the original
  // one. Tying the edit to the id captured here removes that ambiguity.
  const [original, setOriginal] = useState<{ warehouse: string; whLotNo: string; totalQty: number; noOfBarrels: string; lotId: string | null; coaFile: string; coaUrl: string } | null>(null);
  // The entry as loaded, for the History log's before/after of an edit.
  const [loadedRow, setLoadedRow] = useState<Record<string, any> | null>(null);

  useEffect(() => {
    if (!movementId) return;
    let cancelled = false;
    setLoadingMovement(true);
    (async () => {
      const { data, error: fetchErr } = await supabase.from('stock_movements').select('*').eq('id', movementId).single();
      if (cancelled) return;
      if (fetchErr || !data) {
        setError(fetchErr?.message || 'Could not load this Inward entry.');
        setLoadingMovement(false);
        return;
      }
      const match = PRODUCTS.find(p => p.name === data.product_name);
      setLoadedRow(data);
      setForm({
        warehouse: data.warehouse || '',
        whLotNo: data.wh_lot_no || '',
        factLotNo: data.fact_lot_no || '',
        productCode: match ? match.code : '',
        productName: data.product_name || '',
        inwardDate: data.inward_date || '',
        noOfBarrels: data.no_of_barrels || '',
        weightType: data.mou || '',
        packagingType: data.packing_type || '',
        packingDetail: data.packing_detail || '',
        totalQty: data.total_qty?.toString() ?? '',
        make: data.make || '',
        remark: data.remark || '',
        sampleOff: !!data.sample_off,
        coaFile: data.coa_file || '',
        coaUrl: data.coa_url || '',
      });

      let lotId: string | null = null;
      if (data.wh_lot_no) {
        const { data: lotRows } = await supabase.from('stock_lots').select('id').ilike('wh_lot_no', data.wh_lot_no).limit(1);
        lotId = lotRows?.[0]?.id ?? null;
      }
      if (cancelled) return;

      setOriginal({
        warehouse: data.warehouse || '',
        whLotNo: data.wh_lot_no || '',
        totalQty: data.total_qty ?? 0,
        noOfBarrels: data.no_of_barrels || '',
        lotId,
        coaFile: (data.coa_file || '').trim(),
        coaUrl: (data.coa_url || '').trim(),
      });
      setLoadingMovement(false);
    })();
    return () => { cancelled = true; };
  }, [movementId]);

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setForm(f => ({ ...f, [k]: e.target.value }));

  const num = (v: string) => (v.trim() === '' ? null : Number(v));

  // Returns a finite number, or null if v is empty/not a valid number —
  // used to gate the Total Quantity auto-calc below (never NaN, never
  // treats "" as 0).
  const parseNum = (v: string): number | null => {
    const t = v.trim();
    if (t === '') return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  };

  // Auto-fills Total Quantity = No of Barrels × Packing whenever both are
  // valid numbers. Total Quantity stays a normal editable field — this
  // only overwrites it when its two source fields change; the user can
  // still retype it manually afterward. If either source is empty/invalid,
  // Total Quantity is left exactly as it is (no clearing, no NaN).
  const onNoOfBarrelsChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = e.target.value;
    setForm(f => {
      const barrels = parseNum(v);
      const packing = parseNum(f.packingDetail);
      const totalQty = barrels !== null && packing !== null ? String(barrels * packing) : f.totalQty;
      return { ...f, noOfBarrels: v, totalQty };
    });
  };

  const onPackingChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = e.target.value;
    setForm(f => {
      const barrels = parseNum(f.noOfBarrels);
      const packing = parseNum(v);
      const totalQty = barrels !== null && packing !== null ? String(barrels * packing) : f.totalQty;
      return { ...f, packingDetail: v, totalQty };
    });
  };

  // COA picker — search existing coa_document rows (by product name or lot
  // no.) and attach one, or upload a brand-new certificate. Adapted from the
  // quote-only COA panel in AttachmentModal.tsx, but single-select: a Stock
  // Lot has exactly one coa_file/coa_url (not an attachments array like
  // enquiries/quotes/orders), so picking a result just sets those two form
  // fields locally — nothing is written to the DB until the main Save
  // button below runs, same as every other field on this form.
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
    const query = () => supabase.from('coa_document').select('*').order('created_at', { ascending: false }).order('id').abortSignal(controller.signal);
    const load: PromiseLike<{ data: any[] | null; error: any }> = coaSearchDebounced
      ? fetchAllRows(() => query().or(`product_name.ilike.%${coaSearchDebounced}%,lot_no.ilike.%${coaSearchDebounced}%`))
      : query().limit(20);
    load.then(({ data: rows, error }) => {
      if (controller.signal.aborted) return;
      if (error) { console.error(error); setCoaResults([]); setCoaSearchLoading(false); return; }
      setCoaResults(rows ?? []);
      setCoaSearchLoading(false);
    });
    return () => controller.abort();
  }, [coaSearchDebounced]);

  const selectCoaDoc = (doc: any) => {
    setForm(f => ({ ...f, coaFile: doc.file_name, coaUrl: resolveCoaStorageUrl(doc.storage_path) }));
  };

  const clearCoa = () => setForm(f => ({ ...f, coaFile: '', coaUrl: '' }));

  const handleUploadNewCoa = async () => {
    setCoaUploadError('');
    if (!form.productName.trim()) { setCoaUploadError('Enter Product Name above first.'); return; }
    if (!newCoaFile) { setCoaUploadError('Choose a file to upload.'); return; }

    setCoaUploading(true);
    try {
      const ext = newCoaFile.name.split('.').pop() || 'bin';
      const safeProductName = form.productName.trim().replace(/[^a-zA-Z0-9]/g, '_');
      const path = `COA/${safeProductName}_${form.whLotNo.trim() || 'nolot'}_${Date.now()}.${ext}`;
      const { data: url, error: uploadError } = await uploadPublicFile('coa-gc-documents', path, newCoaFile);
      if (uploadError || !url) throw uploadError || new Error('Upload failed');

      const { data: row, error: insertError } = await supabase.from('coa_document').insert({
        product_name: form.productName.trim(),
        lot_no: form.whLotNo.trim() || null,
        doc_type: 'COA',
        file_name: newCoaFile.name,
        storage_path: url,
        file_size: newCoaFile.size,
        uploaded_by: user?.email ?? null,
      }).select().single();
      if (insertError || !row) throw insertError || new Error('Could not save document reference');

      selectCoaDoc(row);
      setCoaResults(prev => [row, ...prev]);
      setNewCoaFile(null);
    } catch (e: any) {
      console.error(e);
      setCoaUploadError(e?.message || 'Failed to upload document.');
    }
    setCoaUploading(false);
  };

  const isValid = !!(
    form.warehouse && form.whLotNo.trim() && form.productName.trim() &&
    form.inwardDate && form.noOfBarrels.trim() && form.totalQty.trim()
  );

  const save = async () => {
    if (!isValid) { setError('Please fill in all required fields.'); return; }
    setSaving(true);
    setError('');

    const whLotNo = form.whLotNo.trim();
    const totalQty = num(form.totalQty);
    // The party column (qty_hariom/qty_reliable/etc.) tracks barrel count,
    // not Total Quantity — see the file-header comment above.
    const barrels = num(form.noOfBarrels);

    // Editing an existing entry: apply the edited quantities/details to the
    // SAME stock_lots row this movement is already linked to (original.lotId,
    // resolved once when the page loaded) — one update, one row, always.
    // 2026-09-05 (bugfix): previously this re-matched "the new lot" by lot-no
    // string in a separate lookup after reversing the old one; if that
    // lookup didn't land on the same row (e.g. the lot for this movement had
    // never been created, a separate known issue), it silently created a
    // brand-new stock_lots row instead — editing an entry could spin off a
    // duplicate in Stock Summary rather than updating the original. Using the id
    // captured at load time removes that ambiguity. The only remaining
    // lookup-by-lot-no fallback is for a movement whose lot truly doesn't
    // exist yet (original.lotId is null) — same as a fresh Inward entry.
    if (isEditing && movementId && original) {
      const oldPartyCol = PARTY_COLUMN[original.warehouse];
      const newPartyCol = PARTY_COLUMN[form.warehouse];
      const oldBarrels = num(original.noOfBarrels) ?? 0;

      // 2026-12-04 (bugfix): a Lot No change goes through the database first. It moves the
      // stock_lots row, this entry AND every DO that took stock from the lot to the new number
      // in one go. Before, only the lot row was renamed, the DOs kept the old (now missing)
      // number, and editing such a DO later took its barrels off a second time (lot 261016:
      // 160 bags showed as 120). It refuses a Lot No that already exists (no silent merge).
      let dosMovedToNewLot = 0;
      if (original.whLotNo.trim() && whLotNo.toLowerCase() !== original.whLotNo.trim().toLowerCase()) {
        const { data: renamed, error: renameErr } = await supabase.rpc('rename_inward_lot', {
          p_movement_id: movementId,
          p_new_lot: whLotNo,
          p_actor: activeDoer?.email ?? user?.email ?? null,
        });
        if (renameErr) { setError(friendlyStockError(renameErr)); setSaving(false); return; }
        dosMovedToNewLot = Number((renamed as any)?.dos_moved ?? 0) || 0;
      }

      if (original.lotId) {
        const { data: lotRow, error: lotFetchErr } = await supabase
          .from('stock_lots').select('*').eq('id', original.lotId).single();
        if (lotFetchErr || !lotRow) { setError(lotFetchErr?.message || 'Could not load the linked stock lot.'); setSaving(false); return; }

        const patch: Record<string, any> = {
          product_name: form.productName.trim(),
          wh_lot_no: whLotNo,
          fact_lot_no: form.factLotNo.trim() || null,
          product_code: form.productCode.trim() || null,
          inward_date: form.inwardDate,
          no_of_barrels: form.noOfBarrels.trim() || null,
          mou: form.weightType || null,
          packing_type: form.packagingType || null,
          packing_detail: form.packingDetail.trim() || null,
          make: form.make.trim() || null,
          remark: form.remark.trim() || null,
          sample_off: form.sampleOff,
          updated_at: new Date().toISOString(),
          // 2026-09-19: activeDoer (the specific person acting right now,
          // matching SendEmailModal.tsx's "who is sending this" identity),
          // falling back to the raw login email — was raw user?.email only.
          updated_by: activeDoer?.email ?? user?.email ?? null,
          quantity: (lotRow.quantity ?? 0) - original.totalQty + (totalQty ?? 0),
        };
        // The lot's COA is managed from Stock Summary (CoaAttachModal), so an
        // edit reaches it only by picking a different COA here: not by leaving
        // this entry's COA as it was, and not by clearing it.
        const coaFile = form.coaFile.trim();
        const coaUrl = form.coaUrl.trim();
        const coaChanged = coaFile !== original.coaFile || coaUrl !== original.coaUrl;
        if (!coaNotRequired && coaChanged && (coaFile || coaUrl)) {
          patch.coa_file = coaFile || null;
          patch.coa_url = coaUrl || null;
        }
        // Same warehouse: net old-vs-new barrels on that one column. Changed
        // warehouse: subtract the old contribution from its column, add the
        // new contribution to the (different) new column.
        if (oldPartyCol) patch[oldPartyCol] = (lotRow[oldPartyCol] ?? 0) - oldBarrels + (oldPartyCol === newPartyCol ? (barrels ?? 0) : 0);
        if (newPartyCol && newPartyCol !== oldPartyCol) patch[newPartyCol] = (lotRow[newPartyCol] ?? 0) + (barrels ?? 0);

        const { error: lotErr } = await supabase.from('stock_lots').update(patch).eq('id', original.lotId);
        if (lotErr) { setError(friendlyStockError(lotErr)); setSaving(false); return; }
      } else if (newPartyCol && whLotNo) {
        const { data: newLots, error: findNewErr } = await supabase
          .from('stock_lots').select('*').ilike('wh_lot_no', whLotNo).limit(1);
        if (findNewErr) { setError(findNewErr.message); setSaving(false); return; }
        const newLot = newLots?.[0];

        const lotErr = newLot
          ? (await supabase.from('stock_lots')
              .update({
                [newPartyCol]: (newLot[newPartyCol] ?? 0) + (barrels ?? 0),
                quantity: (newLot.quantity ?? 0) + (totalQty ?? 0),
                updated_at: new Date().toISOString(),
                updated_by: activeDoer?.email ?? user?.email ?? null,
              })
              .eq('id', newLot.id)).error
          : (await supabase.from('stock_lots').insert({
              product_name: form.productName.trim(),
              wh_lot_no: whLotNo,
              fact_lot_no: form.factLotNo.trim() || null,
              product_code: form.productCode.trim() || null,
              inward_date: form.inwardDate,
              [newPartyCol]: barrels,
              no_of_barrels: form.noOfBarrels.trim() || null,
              mou: form.weightType || null,
              packing_type: form.packagingType || null,
              packing_detail: form.packingDetail.trim() || null,
              quantity: totalQty,
              make: form.make.trim() || null,
              remark: form.remark.trim() || null,
              sample_off: form.sampleOff,
              ...coaFields(),
              created_by: activeDoer?.email ?? user?.email ?? null,
            })).error;

        if (lotErr) { setError(friendlyStockError(lotErr)); setSaving(false); return; }
      }

      const inwardPatch = {
        warehouse: form.warehouse,
        wh_lot_no: whLotNo,
        fact_lot_no: form.factLotNo.trim() || null,
        product_name: form.productName.trim(),
        inward_date: form.inwardDate,
        lot_qty: totalQty,
        no_of_barrels: form.noOfBarrels.trim() || null,
        mou: form.weightType || null,
        packing_type: form.packagingType || null,
        packing_detail: form.packingDetail.trim() || null,
        total_qty: totalQty,
        make: form.make.trim() || null,
        remark: form.remark.trim() || null,
        sample_off: form.sampleOff,
        ...coaFields(),
        // 2026-09-19: at the user's request — who last edited this Inward
        // entry (stock_movements had no updated_by/updated_at at all before
        // this; see the migration that added them alongside dispatch_entries.updated_by).
        updated_at: new Date().toISOString(),
        updated_by: activeDoer?.email ?? user?.email ?? null,
      };
      const { error: moveErr } = await supabase.from('stock_movements').update(inwardPatch).eq('id', movementId);

      if (moveErr) { setError(moveErr.message); setSaving(false); return; }
      // 2026-12-04: inward edits are now in the History log (a Lot No change used to leave no trace).
      logActivity({
        module: 'stock_movements', recordId: movementId,
        recordLabel: `Inward · Lot ${whLotNo} · ${form.productName.trim()}`,
        action: 'update',
        before: inwardLogSnapshot(loadedRow),
        after: {
          ...inwardLogSnapshot({ ...loadedRow, ...inwardPatch }),
          ...(dosMovedToNewLot ? { dos_moved_to_new_lot: String(dosMovedToNewLot) } : {}),
        },
      });
      navigate('/stock-movements');
      setSaving(false);
      return;
    }

    const movementPayload = {
      type: 'inward',
      warehouse: form.warehouse,
      wh_lot_no: whLotNo,
      fact_lot_no: form.factLotNo.trim() || null,
      product_name: form.productName.trim(),
      inward_date: form.inwardDate,
      // Lot Quantity field was removed; Total Quantity is now the single
      // source of truth for how much stock this entry adds, so lot_qty
      // (still read by StockMovements.tsx's Inward "Qty" column) mirrors
      // it instead of going blank on every new row.
      lot_qty: totalQty,
      no_of_barrels: form.noOfBarrels.trim() || null,
      mou: form.weightType || null,
      packing_type: form.packagingType || null,
      packing_detail: form.packingDetail.trim() || null,
      total_qty: totalQty,
      make: form.make.trim() || null,
      remark: form.remark.trim() || null,
      sample_off: form.sampleOff,
      ...coaFields(),
      created_by: activeDoer?.email ?? user?.email ?? null,
    };

    const { data: insertedMove, error: moveErr } = await supabase.from('stock_movements').insert(movementPayload).select('id').single();
    if (moveErr) { setError(moveErr.message); setSaving(false); return; }
    // 2026-12-04: inward creates are in the History log too (edits/deletes already are),
    // same style as an Outward DO insert — logged as soon as the entry exists.
    logActivity({
      module: 'stock_movements', recordId: insertedMove?.id ?? whLotNo,
      recordLabel: `Inward · Lot ${whLotNo} · ${form.productName.trim()}`,
      action: 'insert',
      after: {
        wh_lot_no: whLotNo,
        product_name: form.productName.trim(),
        warehouse: form.warehouse,
        no_of_barrels: movementPayload.no_of_barrels,
        mou: movementPayload.mou,
        packing_type: movementPayload.packing_type,
        packing_detail: movementPayload.packing_detail,
        total_qty: totalQty,
        inward_date: form.inwardDate,
      },
    });

    const partyCol = PARTY_COLUMN[form.warehouse];
    const { data: existingLots, error: findErr } = await supabase
      .from('stock_lots')
      .select('*')
      .ilike('wh_lot_no', whLotNo)
      .limit(1);

    if (findErr) { setError(findErr.message); setSaving(false); return; }
    const existing = existingLots?.[0];

    const lotErr = existing
      ? (await supabase.from('stock_lots')
          .update({
            [partyCol]: (existing[partyCol] ?? 0) + (barrels ?? 0),
            quantity: (existing.quantity ?? 0) + (totalQty ?? 0),
            updated_at: new Date().toISOString(),
            updated_by: activeDoer?.email ?? user?.email ?? null,
          })
          .eq('id', existing.id)).error
      : (await supabase.from('stock_lots').insert({
          product_name: form.productName.trim(),
          wh_lot_no: whLotNo,
          fact_lot_no: form.factLotNo.trim() || null,
          product_code: form.productCode.trim() || null,
          inward_date: form.inwardDate,
          [partyCol]: barrels,
          no_of_barrels: form.noOfBarrels.trim() || null,
          mou: form.weightType || null,
          packing_type: form.packagingType || null,
          packing_detail: form.packingDetail.trim() || null,
          quantity: totalQty,
          make: form.make.trim() || null,
          remark: form.remark.trim() || null,
          sample_off: form.sampleOff,
          ...coaFields(),
          created_by: activeDoer?.email ?? user?.email ?? null,
        })).error;

    if (lotErr) {
      setError(lotErr.message);
    } else {
      navigate('/stock-movements');
    }
    setSaving(false);
  };

  if (loadingMovement) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3 text-g400">
        <Loader2 size={28} className="animate-spin" />
        <div className="font-mono text-[10px] font-bold tracking-[2px] uppercase">Loading Inward Entry…</div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full animate-in fade-in duration-300">
      <div className="pt-5 px-6 max-md:px-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="font-mono text-[9px] font-bold tracking-[3px] uppercase text-red-mrt mb-1">Stock Movements Module</div>
            <h1 className="font-serif text-2xl text-blk tracking-tight leading-tight">
              {isEditing ? <>Edit <em className="italic text-red-mrt">Inward Entry</em></> : <>Log <em className="italic text-red-mrt">New Inward</em></>}
            </h1>
            <p className="text-xs text-g500 mt-1 font-light">
              {isEditing ? 'Update a previously logged raw-material inward receipt.' : 'Record a raw-material inward receipt — replaces the Stock Inward Google Form.'}
            </p>
          </div>
          <Button variant="secondary" onClick={() => navigate('/stock-movements')}>Back</Button>
        </div>
      </div>

      {/* Phones (max-md): one column, readable labels, 16px / 44px inputs, 44px buttons. */}
      <div className="px-6 pb-7 pt-[14px] flex-1 overflow-y-auto max-md:px-4 phone-readable phone-inputs max-md:[&_.grid]:grid-cols-1 max-md:[&_button]:min-h-11">
        <div className="flex flex-col gap-[14px]">
          <div className={cardCls}>
            <div className={sectionHeaderCls}>Lot Details</div>
            <div className="grid grid-cols-4 gap-[12px]">
              <div>
                <label className={labelCls}>Warehouse <span className="text-red-mrt">*</span></label>
                <select className={selectCls} value={form.warehouse} onChange={set('warehouse')}>
                  <option value="">Select...</option>
                  {WAREHOUSES.map(w => <option key={w} value={w}>{w}</option>)}
                </select>
              </div>
              <div>
                <label className={labelCls}>Lot No <span className="text-red-mrt">*</span></label>
                <input className={inputCls} value={form.whLotNo} onChange={set('whLotNo')} />
              </div>
              <div>
                <label className={labelCls}>Inward Date <span className="text-red-mrt">*</span></label>
                <input type="date" className={inputCls} value={form.inwardDate} onChange={set('inwardDate')} />
              </div>
              <div>
                <label className={labelCls}>Factory Lot Number</label>
                <input className={inputCls} value={form.factLotNo} onChange={set('factLotNo')} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-[12px] mt-3">
              <div>
                <label className={labelCls}>Product Name <span className="text-red-mrt">*</span></label>
                <SearchableCombobox
                  className={inputCls}
                  options={PRODUCT_NAME_OPTIONS}
                  value={form.productName}
                  onChange={v => {
                    const match = PRODUCTS.find(p => p.name === v);
                    setForm(f => ({ ...f, productName: v, productCode: match ? match.code : '' }));
                  }}
                />
              </div>
              <div>
                <label className={labelCls}>Product Code</label>
                <input className={`${inputCls} bg-g100 text-g600 cursor-not-allowed`} value={form.productCode} readOnly />
              </div>
            </div>
          </div>

          <div className={cardCls}>
            <div className={sectionHeaderCls}>Quantity</div>
            <div className="grid grid-cols-5 gap-[12px]">
              <div>
                <label className={labelCls}>No of Barrels <span className="text-red-mrt">*</span></label>
                <input type="number" className={inputCls} value={form.noOfBarrels} onChange={onNoOfBarrelsChange} />
              </div>
              <div>
                <label className={labelCls}>Packing</label>
                <input className={inputCls} value={form.packingDetail} onChange={onPackingChange} />
              </div>
              <div>
                <label className={labelCls}>Total Quantity <span className="text-red-mrt">*</span></label>
                <input type="number" className={inputCls} value={form.totalQty} onChange={set('totalQty')} />
              </div>
              <div>
                <label className={labelCls}>Packing Type</label>
                <select className={selectCls} value={form.packagingType} onChange={set('packagingType')}>
                  <option value="">Select...</option>
                  {packingTypeOptions.map(t => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
              <div>
                <label className={labelCls}>MOU (Measure of Unit)</label>
                <select className={selectCls} value={form.weightType} onChange={set('weightType')}>
                  <option value="">Select...</option>
                  <option value="KG">KG</option>
                  <option value="LTR">LTR</option>
                </select>
              </div>
            </div>
          </div>

          <div className={cardCls}>
            <div className={sectionHeaderCls}>Sample Off</div>
            <div className="grid grid-cols-4 gap-[12px]">
              <div>
                <label className={labelCls}>Sample Off</label>
                <select
                  className={selectCls}
                  value={form.sampleOff ? 'Yes' : 'No'}
                  onChange={e => setForm(f => ({ ...f, sampleOff: e.target.value === 'Yes' }))}
                >
                  <option value="No">No</option>
                  <option value="Yes">Yes</option>
                </select>
              </div>
            </div>
          </div>

          <div className={cardCls}>
            <div className={sectionHeaderCls}>COA</div>
            {coaNotRequired ? (
              <div className="text-[12px] text-g500">COA not required for this product</div>
            ) : form.coaFile ? (
              <div className="flex items-center justify-between gap-2 bg-g100 border border-g200 rounded-[3px] px-2.5 py-2 mb-3">
                <div className="min-w-0">
                  <div className="text-[12px] font-semibold text-blk truncate">{form.coaFile}</div>
                  {form.coaUrl && (
                    <a href={form.coaUrl} target="_blank" rel="noopener noreferrer" className="text-[10.5px] text-red-mrt hover:underline">View PDF</a>
                  )}
                </div>
                <button type="button" onClick={clearCoa} className="p-1 text-g400 hover:text-red-mrt shrink-0" title="Remove"><X size={14} /></button>
              </div>
            ) : (
              <>
                <div className="relative mb-2">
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
                  <div className="flex justify-end mt-2">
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

          <div className={cardCls}>
            <div className={sectionHeaderCls}>Other</div>
            <div className="grid grid-cols-2 gap-[12px] items-start">
              <div>
                <label className={labelCls}>Make</label>
                <input className={`${inputCls} h-20`} value={form.make} onChange={set('make')} />
              </div>
              <div>
                <label className={labelCls}>Remark</label>
                <textarea className={`${inputCls} h-20 resize-none`} value={form.remark} onChange={set('remark')} />
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Phones: Save / Cancel pinned at the bottom, 44px. */}
      <div className="flex items-center gap-2 p-[14px_20px] bg-g100 border-t border-g200 sticky bottom-0 max-md:flex-wrap max-md:p-3 max-md:[&>button]:h-11 max-md:[&>button]:flex-1 max-md:[&>button]:justify-center max-md:[&>div]:basis-full max-md:[&>div]:ml-0 max-md:[&>div]:text-[12px]">
        <Button variant="primary" onClick={save} disabled={!isValid || saving}>
          {saving ? 'Saving…' : isEditing ? 'Save Changes' : 'Save Inward Entry'}
        </Button>
        <Button variant="secondary" onClick={() => navigate('/stock-movements')} disabled={saving}>Cancel</Button>
        <div className="ml-auto text-[11px] text-g500">Fields marked <span className="text-red-mrt">*</span> required</div>
        {error && <div className="ml-4 text-red-mrt text-[11px] font-bold">{error}</div>}
      </div>
    </div>
  );
}
