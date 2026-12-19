import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Upload, ExternalLink } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { uploadPublicFile } from '../lib/supabase';
import { useAppStore } from '../store';
import { localDateStr, customerIdForSave, leadForUnknownCompany, LEAD_SOURCES_AUTO, mainOffice, gstinState } from '../lib/utils';
import type { Customer } from '../lib/types';
import { Button } from '../components/ui';
import { CustomerSearch } from '../components/CustomerSearch';
import { ProductSelect, lineItemProblem } from '../components/ProductSelect';
import { useProductCatalog } from '../hooks/useProductCatalog';
import { SampleEmailModal, type SampleEmailCoa } from '../components/SampleEmailModal';
import { OptionSearch } from '../components/OptionSearch';
import { logActivity } from '../lib/activityLog';
import { runSamplePI, buildSamplePIData, rateIsLineAmount, sampleLineAmount } from '../lib/samplePI';
import { SLIM_FORM_MODE, BOARD_VIEW_PATH, followupDueFor, isSampleOnBoard, sampleStepRows, mapSamplingStepFromDB } from '../lib/samplingFlow';

// Form → Preview, same flow and stepper as the Order form (NewOrder.tsx).
const STEPS = ['Form', 'Preview'];

// 'g' stays first = default, so old samples (saved as 'g') still match.
// A saved unit outside this list (e.g. older 'ml' / 'kg' / 'L') is still
// shown as an extra option for that product — see unitOptions().
const UNITS = ['g', 'ML', 'LTR', 'KG'];
const unitOptions = (current: string) => (current && !UNITS.includes(current) ? [...UNITS, current] : UNITS);

// Proforma Invoice (Phase 1: inputs only).
type GstType = 'IGST' | 'CGST_SGST';
const GST_TYPE_OPTIONS: { value: GstType; label: string }[] = [
  { value: 'IGST', label: 'IGST' },
  { value: 'CGST_SGST', label: 'CGST + SGST' },
];
// Main Office state is Maharashtra → CGST + SGST, anything else → IGST.
// Falls back to the GSTIN's state code when the State field is blank.
function gstTypeForCustomer(c: Customer | null | undefined): GstType {
  const site = mainOffice(c);
  const state = site?.state?.trim() || gstinState(site?.gstin || c?.gstin);
  return state.toLowerCase().replace(/[^a-z]/g, '') === 'maharashtra' ? 'CGST_SGST' : 'IGST';
}
const fmtINR = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// The rate IS the line amount for every sample (2026-12-19, samplePI.ts).
const lineAmount = (p: { quantity: string; rate: string }, rateIsAmount: boolean) =>
  sampleLineAmount(parseFloat(p.quantity) || 0, parseFloat(p.rate) || 0, rateIsAmount);

const SENT_BY_OPTIONS = ['Nimisha Pawar', 'Ruby B'];

// 2026-09-10: single source of truth for samples.status — a plain text
// column that can hold any of these 5 values (confirmed against live data:
// 36+ existing rows use 'pending'/'dispatched'). The Status dropdown below
// used to only offer delivered/approved/rejected — pending/dispatched were
// unreachable from this form, and editing an existing pending/dispatched
// sample silently fell back to re-deriving the status from `emailWasSent`
// instead of showing/controlling the real stored value.
type SampleStatus = 'pending' | 'dispatched' | 'delivered' | 'approved' | 'rejected';
const SAMPLE_STATUS_OPTIONS: { value: SampleStatus; label: string }[] = [
  { value: 'pending', label: 'Pending' },
  { value: 'dispatched', label: 'Dispatched' },
  { value: 'delivered', label: 'Delivered' },
  { value: 'approved', label: 'Approved' },
  { value: 'rejected', label: 'Rejected' },
];

// max-md: 16px text (no iOS zoom on focus) and ≥44px fields on phones; desktop unchanged.
const inputCls = "w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt max-md:text-[16px] max-md:py-[10px]";
const labelCls = "block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px] max-md:text-[11.5px]";
const sectionHeaderCls = "font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-red-mrt mb-[12px] pb-[7px] border-b border-g200 max-md:text-[10.5px]";

type SampleProduct = {
  dbId?: string;
  name: string;
  grade: string;
  lotNo: string;
  coaFile: File | null;
  coaLocalUrl: string | null;
  existingCoaUrl: string | null;
  existingCoaFileName: string | null;  // sample_products.coa_file_name — original name of the saved COA
  quantity: string;
  unit: string;
  rate: string;     // ₹ for the whole line (= the line amount, 2026-12-19) — sample_products.rate
  noOfPkg: string;  // sample_products.no_of_pkg
};

const emptyProduct = (): SampleProduct => ({
  name: '', grade: '', lotNo: '',
  coaFile: null, coaLocalUrl: null, existingCoaUrl: null, existingCoaFileName: null,
  quantity: '', unit: 'g', rate: '', noOfPkg: 'ONE',
});

function addDaysToDate(dateStr: string, days: number): string {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + days);
  return localDateStr(d);
}

export function SamplingNew() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { data, user, activeDoer, addCustomer, canSeeEnqQuote } = useAppStore();
  const { names: productNames, hsnMap: productHsnMap } = useProductCatalog();

  const editId = searchParams.get('id');
  const source = searchParams.get('source') as 'enquiry' | 'quotation' | null;
  const today  = localDateStr(new Date());

  const [sentDate,       setSentDate]       = useState(today);
  const [followupDue,    setFollowupDue]    = useState(() => addDaysToDate(today, 3));
  const [courier,        setCourier]        = useState('');
  const [podFile,        setPodFile]        = useState<File | null>(null);
  const [podLocalUrl,    setPodLocalUrl]    = useState<string | null>(null);
  const [existingPodUrl, setExistingPodUrl] = useState<string | null>(null);
  const [cost,           setCost]           = useState('');
  const [cust,           setCust]           = useState(() => (editId ? '' : (searchParams.get('cust') ?? '')));
  // customer_id of the picked customer / lead ('' = resolve on save from the
  // linked enquiry / quote, else by company name).
  const [sampleCustomerId, setSampleCustomerId] = useState('');
  const [linkedRef,      setLinkedRef]      = useState(() => (editId ? '' : (searchParams.get('enqRef') ?? searchParams.get('quoteRef') ?? '')));
  const [sentBy,         setSentBy]         = useState('');
  const [trackingNumber, setTrackingNumber] = useState('');
  const [notes,          setNotes]          = useState('');

  // Proforma Invoice fields (samples.pi_date / pi_validity / gst_type / gst_rate)
  const [piDate,     setPiDate]     = useState(today);
  const [piValidity, setPiValidity] = useState('3 DAYS');
  const [gstType,    setGstType]    = useState<GstType>('IGST');
  const [gstRate,    setGstRate]    = useState('18');

  const [products, setProducts] = useState<SampleProduct[]>(() => [{
    ...emptyProduct(),
    name: editId ? '' : (searchParams.get('prod') ?? ''),
  }]);

  // Defaults to 'pending' — matches samples.status's DB default for a
  // brand-new row (create mode never shows this dropdown; see the "Sample
  // Status" info box further down, which just displays this same default).
  const [sampleStatus, setSampleStatus] = useState<SampleStatus>('pending');

  const [step,       setStep]       = useState(1);
  const [saving,     setSaving]     = useState(false);
  const [errors,     setErrors]     = useState<Record<string, string>>({});
  const [emailModal, setEmailModal] = useState<{
    sampleId: string; sampleNo: string; podUrl: string | null; podFileName: string;
    coas: SampleEmailCoa[];
  } | null>(null);

  // Raw samples row as last loaded from the DB, kept only so doSave() has a
  // real "before" snapshot to diff an update against for the History Log —
  // this component otherwise only tracks the individual form fields.
  const [originalRow, setOriginalRow] = useState<any>(null);
  const [originalProductRows, setOriginalProductRows] = useState<any[]>([]);
  // User-facing number (samples.sample_no, e.g. SAM-2026-0001), set by a DB
  // trigger on insert. editId (samples.id) stays the internal key.
  const [sampleNo, setSampleNo] = useState('');
  // The internal id only for a loaded row with an empty sample_no.
  const shownSampleNo = sampleNo.trim() || (originalRow ? editId ?? '' : '');

  // Sampling FMS: the Board's "+ New Sample" (?mode=fms) opens the slim form —
  // S01 details only; the rest is entered at its step in the board's drawer.
  // The List's "+ Log New Sample" and every Edit keep the full form, for
  // every customer. The slim form returns to the Board.
  const slim = !editId && searchParams.get('mode') === SLIM_FORM_MODE;
  // The Board drawer's Edit opens ?id=…&from=board → back to the Board.
  const backPath = slim || searchParams.get('from') === 'board' ? BOARD_VIEW_PATH : '/sampling';

  // Load existing record (samples row + sample_products rows) in edit mode
  useEffect(() => {
    if (!editId) return;
    (async () => {
      const [{ data: row }, { data: productRows }, { data: stepRows }] = await Promise.all([
        supabase.from('samples').select('*').eq('id', editId).maybeSingle(),
        supabase.from('sample_products').select('*').eq('sample_id', editId).order('sort_order'),
        supabase.from('sampling_steps').select('*').eq('sample_id', editId),
      ]);
      if (!row) return;
      // A board sample whose S07 (Send Sample) is not done yet keeps its saved
      // (empty) Dispatch Date — no "today" fill, so Edit cannot satisfy S07's
      // Dispatch Date check by accident. Every other sample: as before.
      const s07Pending = isSampleOnBoard(row)
        && sampleStepRows(row.created_at, (stepRows ?? []).map(mapSamplingStepFromDB), Date.now())[6]?.state !== 'done';
      setOriginalRow(row);
      setOriginalProductRows(productRows ?? []);
      setSampleNo(row.sample_no ?? '');

      setCust(row.cust ?? '');
      setSampleCustomerId(row.customer_id ?? '');
      setLinkedRef(row.quote_ref ?? row.enq_ref ?? '');
      setSentBy(row.sent_by ?? '');
      setNotes(row.notes ?? '');
      setSentDate(row.sent_date ?? (s07Pending ? '' : today));
      setFollowupDue(row.followup_due ?? addDaysToDate(today, 3));
      setCourier(row.courier_details ?? '');
      setTrackingNumber(row.tracking_number ?? '');
      setCost(row.cost != null ? String(row.cost) : '');
      setExistingPodUrl(row.pod_file ?? null);
      // PI fields — old samples have nulls here, so keep the defaults.
      setPiDate(row.pi_date ?? today);
      setPiValidity(row.pi_validity ?? '3 DAYS');
      setGstType(row.gst_type === 'CGST_SGST' ? 'CGST_SGST' : 'IGST');
      setGstRate(row.gst_rate != null ? String(row.gst_rate) : '18');
      // Pre-select the sample's real current status — was previously
      // restricted to delivered/approved/rejected, leaving the dropdown on
      // "— no change —" for a pending/dispatched sample even though that's
      // exactly what the DB held. Falls back to leaving the 'pending'
      // default in place if row.status is somehow outside the 5 known
      // values, rather than rendering an unselected/invalid option.
      if (SAMPLE_STATUS_OPTIONS.some(o => o.value === row.status)) {
        setSampleStatus(row.status as SampleStatus);
      }

      if (productRows && productRows.length > 0) {
        setProducts(productRows.map((p: any) => ({
          dbId: p.id,
          name: p.product_name ?? '',
          grade: p.grade ?? '',
          lotNo: p.lot_no ?? '',
          coaFile: null,
          coaLocalUrl: null,
          existingCoaUrl: p.coa_url ?? null,
          existingCoaFileName: p.coa_file_name ?? null,
          quantity: p.quantity != null ? String(p.quantity) : '',
          unit: p.unit || 'g',
          rate: p.rate != null ? String(p.rate) : '',
          noOfPkg: p.no_of_pkg || 'ONE',
        })));
      } else {
        // Legacy fallback: no sample_products rows yet — use columns on samples row
        setProducts([{
          dbId: undefined,
          name: row.product_name ?? '',
          grade: row.product_grade ?? '',
          lotNo: row.lot_no ?? '',
          coaFile: null,
          coaLocalUrl: null,
          existingCoaUrl: row.coa_file ?? null,
          existingCoaFileName: null,
          quantity: row.quantity != null ? String(row.quantity) : '',
          unit: row.unit || 'g',
          rate: '',
          noOfPkg: 'ONE',
        }]);
      }
    })();
  }, [editId]);

  // New sample opened with ?cust=... (from an Enquiry / Quote): pick the GST
  // type from that customer once the customer list is loaded. Edit mode keeps
  // the saved gst_type.
  const gstAutoPicked = useRef(false);
  useEffect(() => {
    if (editId || gstAutoPicked.current) return;
    const name = (searchParams.get('cust') ?? '').trim().toLowerCase();
    if (!name) { gstAutoPicked.current = true; return; }
    const c = data.customers.find(x => x.name.trim().toLowerCase() === name);
    if (!c) return;
    gstAutoPicked.current = true;
    setGstType(gstTypeForCustomer(c));
  }, [editId, data.customers]);

  // 2026-12-19: rate = line amount for EVERY sample (samplePI.ts). Board sample opened
  // in Edit (created_from_board): Sample Cost = sum of the rates (automatic, read-only);
  // everything else keeps a typed Sample Cost, as before.
  const rateIsAmount = rateIsLineAmount(originalRow);
  const costIsAuto = !!editId && originalRow?.created_from_board === true;
  // Live PI summary from every product's line amount.
  const piSubtotal = Math.round(products.reduce((s, p) => s + lineAmount(p, rateIsAmount), 0) * 100) / 100;
  const piGst      = piSubtotal * ((parseFloat(gstRate) || 0) / 100);
  const piTotal    = piSubtotal + piGst;

  const addProduct    = () => setProducts(prev => [...prev, emptyProduct()]);
  const removeProduct = (idx: number) => setProducts(prev => prev.filter((_, i) => i !== idx));
  const updateProduct = (idx: number, patch: Partial<SampleProduct>) =>
    setProducts(prev => prev.map((p, i) => i === idx ? { ...p, ...patch } : p));

  // Form validation — run by "Preview →" and again by every save.
  const validateForm = (): boolean => {
    const errs: Record<string, string> = {};
    if (!cust.trim())              errs.cust        = 'Customer is required.';
    // Every product row needs a product from the list (sample quantity is
    // not required here, as before).
    const itemProblem = lineItemProblem(products.map(p => ({ desc: p.name })), productNames);
    if (itemProblem) { errs.productName = itemProblem.message; errs.productRow = String(Math.max(itemProblem.row, 0)); }
    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const doSave = async (): Promise<{
    sampleId: string; sampleNo: string; podUrl: string | null; podFileName: string;
    coas: SampleEmailCoa[];
  } | null> => {
    if (!validateForm()) { setStep(1); return null; }

    setSaving(true);
    setErrors({});

    const sampleId = editId ?? `SAMP-${Date.now()}`;

    // Upload shared POD
    let podUrl: string | null = editId ? existingPodUrl : null;
    if (podFile && !slim) {
      const ext = podFile.name.split('.').pop() || 'bin';
      const { data: url } = await uploadPublicFile('sample-attachments', `${sampleId}/pod.${ext}`, podFile);
      podUrl = url ?? null;
    }

    const ref   = linkedRef.trim();
    const upper = ref.toUpperCase();
    const isQt  = upper.startsWith('HTP') || upper.startsWith('QT');

    // Upload per-product COAs and build sample_products rows
    const savedProductRows = await Promise.all(products.map(async (prod, idx) => {
      // Slim form: Lot no / COA (S03) and Rate (S06) are entered in the drawer.
      if (slim) return {
        sample_id: sampleId, product_name: prod.name.trim() || null, grade: prod.grade.trim() || null,
        lot_no: null, coa_url: null, coa_file_name: null,
        quantity: parseFloat(prod.quantity) || 0, unit: prod.unit, rate: null,
        no_of_pkg: prod.noOfPkg.trim() || 'ONE', sort_order: idx + 1,
      };
      let coaUrl: string | null = prod.existingCoaUrl;
      // Original file name of the COA: the new upload's name, else the saved
      // one (kept while the COA is not replaced), cleared with the COA.
      let coaFileName: string | null = prod.existingCoaUrl ? prod.existingCoaFileName : null;
      if (prod.coaFile) {
        const ext = prod.coaFile.name.split('.').pop() || 'bin';
        const { data: url } = await uploadPublicFile(
          'sample-attachments', `${sampleId}/coa-${idx + 1}.${ext}`, prod.coaFile
        );
        coaUrl = url ?? null;
        coaFileName = coaUrl ? prod.coaFile.name : null;
      }
      return {
        sample_id:    sampleId,
        product_name: prod.name.trim() || null,
        grade:        prod.grade.trim() || null,  // hidden — the saved value is written back unchanged
        lot_no:       prod.lotNo.trim() || null,
        coa_url:      coaUrl,
        coa_file_name: coaFileName,
        quantity:     parseFloat(prod.quantity) || 0,
        unit:         prod.unit,
        rate:         prod.rate.trim() === '' ? null : (parseFloat(prod.rate) || 0),
        no_of_pkg:    prod.noOfPkg.trim() || 'ONE',
        sort_order:   idx + 1,
      };
    }));

    const first = savedProductRows[0];

    // Legacy-compat columns on samples: mirror first product's values
    const linkedDoc = data.quotes.find(q => q.id === linkedRef) ?? data.enquiries.find(e => e.id === linkedRef);
    let customerId = customerIdForSave({ cust, customerId: sampleCustomerId || linkedDoc?.customerId }, data.customers) ?? null;
    // A NEW sample for a company that isn't a customer or a lead (and doesn't
    // look like one) first creates a LEAD, same rule as quotes / orders.
    // Source = the linked enquiry's Source (and link it), else 'Sample'.
    if (!editId && !customerId) {
      const enqId = data.enquiries.some(e => e.id === linkedRef) ? linkedRef : data.quotes.find(q => q.id === linkedRef)?.enqRef;
      const enq = enqId ? data.enquiries.find(e => e.id === enqId) : undefined;
      const lead = leadForUnknownCompany(cust, data.customers, {}, enq
        ? { source: enq.src, enquiryId: enq.id, productInterest: products[0]?.name }
        : { source: LEAD_SOURCES_AUTO.sample, productInterest: products[0]?.name });
      if (lead) {
        try {
          customerId = (await addCustomer({ ...lead, createdBy: user?.email ?? undefined, createdDate: new Date().toISOString() })).id;
        } catch (err) {
          console.error('Could not create lead for sample:', err);   // the sample still saves, linked by name
        }
      }
    }
    const commonFields = {
      cust:            cust.trim(),
      customer_id:     customerId,
      quote_ref:       (ref && isQt)  ? ref : null,
      enq_ref:         (ref && !isQt) ? ref : null,
      product_name:    first?.product_name ?? null,
      product_grade:   first?.grade ?? null,
      lot_no:          first?.lot_no ?? null,
      coa_file:        first?.coa_url ?? null,
      quantity:        first?.quantity ?? 0,
      unit:            first?.unit ?? 'g',
      sent_date:       sentDate || null,
      followup_due:    followupDue || null,
      courier_details: courier.trim() || null,
      tracking_number: trackingNumber.trim() || null,
      pod_file:        podUrl,
      cost:            costIsAuto ? piSubtotal : (parseFloat(cost) || 0),
      sent_by:         sentBy.trim() || null,
      notes:           notes.trim() || null,
      pi_date:         piDate || null,
      pi_validity:     piValidity.trim() || '3 DAYS',
      gst_type:        gstType,
      gst_rate:        gstRate.trim() === '' ? 18 : (parseFloat(gstRate) || 0),
      updated_at:      new Date().toISOString(),
      // Slim form: these are entered at their steps (S06 / S07 / S08 / S10).
      // Dispatch Date stays empty until S07; Follow-up Due is filled as the
      // full form's default (today + 3) and moves to Dispatch Date + 3 at S07.
      // PI fields get the full form's defaults (GST type from the customer).
      ...(slim ? {
        sent_date:       null,
        followup_due:    followupDueFor(today),
        courier_details: null,
        tracking_number: null,
        pod_file:        null,
        cost:            0,
        sent_by:         null,
        pi_date:         today,
        pi_validity:     '3 DAYS',
        gst_rate:        18,
      } : {}),
    };

    let error: any;
    let newRow: Record<string, any> | null = null;
    if (editId) {
      // sampleStatus is the dropdown's own value directly — the single
      // source of truth end to end (dropdown -> save -> DB), no fallback
      // re-derivation from emailWasSent anymore (that was only ever a
      // workaround for pending/dispatched being unreachable from this form).
      const statusFields: Record<string, any> = { status: sampleStatus };
      if (sampleStatus === 'approved') { statusFields.outcome = 'approved'; statusFields.feedback_received = true; }
      if (sampleStatus === 'rejected') { statusFields.outcome = 'rejected'; statusFields.feedback_received = true; }
      newRow = { ...commonFields, ...statusFields };
      ({ error } = await supabase.from('samples').update(newRow).eq('id', editId));
    } else {
      newRow = {
        id: sampleId,
        ...commonFields,
        source_module:     source ?? (isQt ? 'quotation' : ref ? 'enquiry' : null),
        status:            sampleStatus, // 'pending' by default — see the useState above
        feedback_received: false,
        created_by:        user?.email ?? null,
        created_at:        new Date().toISOString(),
        // Only the Board's "+ New Sample" (slim form, ?mode=fms) puts a sample
        // on the Board. Set here, on insert only — Edit never writes it.
        created_from_board: slim,
      };
      ({ error } = await supabase.from('samples').insert(newRow));
    }

    if (error) { setSaving(false); setErrors({ global: error.message }); return null; }

    // sample_no is filled by the DB trigger on insert: read it back.
    let savedSampleNo = sampleNo.trim();
    if (!editId) {
      const { data: noRow } = await supabase.from('samples').select('sample_no').eq('id', sampleId).maybeSingle();
      savedSampleNo = (noRow?.sample_no ?? '').trim();
      setSampleNo(savedSampleNo);
    }

    // Log this status to the history table — always on create, and on edit
    // only if the status actually changed (avoid noise from unrelated edits).
    if (!editId || !originalRow || originalRow.status !== sampleStatus) {
      await supabase.from('sample_status_history').insert({
        sample_id: sampleId,
        status: sampleStatus,
        changed_at: new Date().toISOString(),
      });
    }

    // Save sample_products: delete-then-insert (handles both create and edit cleanly)
    await supabase.from('sample_products').delete().eq('sample_id', sampleId);
    const { error: prodError } = await supabase.from('sample_products').insert(savedProductRows);
    if (prodError) { setSaving(false); setErrors({ global: prodError.message }); return null; }

    // The product rows are child records of this one sample — fold them into
    // the single samples-table log entry rather than logging sample_products
    // as its own module, so one edit/create action reads as one history row.
    if (editId) {
      logActivity({
        module: 'samples', recordId: sampleId, recordLabel: cust.trim(), action: 'update',
        before: { ...originalRow, sample_products: originalProductRows },
        after: { ...originalRow, ...newRow, sample_products: savedProductRows },
      });
    } else {
      logActivity({
        module: 'samples', recordId: sampleId, recordLabel: cust.trim(), action: 'insert',
        after: { ...newRow, sample_products: savedProductRows },
      });
    }

    setSaving(false);

    return {
      sampleId,
      sampleNo: savedSampleNo,
      podUrl,
      podFileName: podFile?.name
        ?? (existingPodUrl ? (existingPodUrl.split('/').pop() ?? 'POD.pdf') : 'POD.pdf'),
      // Every product's COA (products without one are skipped), named with the
      // saved original name (sample_products.coa_file_name), else the name from the URL.
      coas: savedProductRows
        .filter(r => r.coa_url)
        .map(r => ({
          url: r.coa_url!,
          fileName: r.coa_file_name?.trim() || r.coa_url!.split('/').pop() || 'COA.pdf',
        })),
    };
  };

  const handleSave = async () => {
    const result = await doSave();
    if (result) navigate(backPath);
  };

  // PDF / DOCX / Email to Client: save the form first (the normal Save Sample /
  // Save Amendments save) so they always use what is on screen. On a NEW sample
  // that save creates the record (lead + status history included) and the page
  // switches to edit mode for it (/sampling/new?id=<id>, still on Preview); the
  // action then runs on that saved record — one save only. Returns the save
  // result, or null when the save failed (the error is shown).
  const saveAndSwitch = async () => {
    const saved = await doSave();
    if (!saved) return null;
    if (!editId) navigate(`/sampling/new?id=${encodeURIComponent(saved.sampleId)}`, { replace: true });
    return saved;
  };

  // PDF / DOCX
  const canMakePI = products.some(p => (parseFloat(p.rate) || 0) > 0);
  const [piBusy, setPiBusy] = useState<'pdf' | 'docx' | null>(null);
  const userName = activeDoer?.display_name || user?.user_metadata?.full_name || user?.email || '';
  const handleMakePI = async (kind: 'pdf' | 'docx') => {
    setPiBusy(kind);
    try {
      const saved = await saveAndSwitch();
      if (!saved) return;
      const { saveWarning } = await runSamplePI(kind, saved.sampleId, data.customers, userName);
      if (saveWarning) alert(saveWarning);
    } catch (err: any) {
      setErrors({ global: `Could not make the PI: ${err?.message ?? err}` });
    } finally {
      setPiBusy(null);
    }
  };

  // Email to Client: save first, then open the one sample email (dispatch
  // details + POD / COA + the PI PDF when a product has a rate).
  const handleSaveAndEmail = async () => {
    const saved = await saveAndSwitch();
    if (saved) setEmailModal(saved);
  };

  const goPreview = () => { if (validateForm()) setStep(2); };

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

  // Preview data. The customer is matched the way prepareSamplePI matches it
  // (customer_id, else name), and the PI numbers come from buildSamplePIData
  // itself, with the same values doSave writes — so the preview shows the
  // numbers the PDF / DOCX will print.
  const previewCustomer = data.customers.find(c => c.id === sampleCustomerId)
    ?? data.customers.find(c => c.name.trim().toLowerCase() === cust.trim().toLowerCase());
  const previewSite = mainOffice(previewCustomer);
  const previewContact = previewSite?.contacts?.find(c => c.isPrimary && c.email) ?? previewSite?.contacts?.find(c => c.email);
  const previewEmail = (previewContact?.email ?? '').trim();
  const previewAddress = (previewSite?.fullAddress || previewSite?.address || '').trim();
  const previewPI = step === 2 ? buildSamplePIData(
    {
      id: editId ?? '', sample_no: sampleNo || null, cust,
      pi_no: originalRow?.pi_no ?? null,
      pi_date: piDate || null,
      pi_validity: piValidity.trim() || '3 DAYS',
      gst_type: gstType,
      gst_rate: gstRate.trim() === '' ? 18 : (parseFloat(gstRate) || 0),
      created_from_board: costIsAuto,
    },
    products.map(p => ({
      product_name: p.name.trim() || null,
      quantity: parseFloat(p.quantity) || 0,
      unit: p.unit,
      rate: p.rate.trim() === '' ? null : (parseFloat(p.rate) || 0),
      no_of_pkg: p.noOfPkg.trim() || 'ONE',
    })),
    previewCustomer, userName,
  ) : null;
  const statusLabel = SAMPLE_STATUS_OPTIONS.find(o => o.value === sampleStatus)?.label ?? sampleStatus;
  const fmtDay = (d: string) => (d ? new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

  const selectCls = `${inputCls} cursor-pointer appearance-none bg-[url('data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'10\' height=\'6\'%3E%3Cpath d=\'M1 1l4 4 4-4\' stroke=\'%23888\' stroke-width=\'1.5\' fill=\'none\' stroke-linecap=\'round\'/%3E%3C/svg%3E')] bg-no-repeat bg-[right_9px_center] pr-[26px]`;

  return (
    <div className="flex flex-col h-full animate-in fade-in duration-300">
      {/* Page header */}
      <div className="pt-5 px-6 max-md:px-4">
        <div className="flex items-start justify-between gap-3 max-md:flex-col max-md:items-stretch">
          <div>
            <div className="font-mono text-[9px] font-bold tracking-[3px] uppercase text-red-mrt mb-1">Sampling Module</div>
            <h1 className="font-serif text-2xl text-blk tracking-tight leading-tight">
              {editId ? 'Edit' : 'Log'} <em className="italic text-red-mrt">{editId ? 'Sample' : 'New Sample'}</em>
            </h1>
            <p className="text-xs text-g500 mt-1 font-light">
              {editId ? `Updating record ${shownSampleNo}` : 'Dispatch a sample to a new customer for evaluation.'}
            </p>
          </div>
          <Stepper />
          <div className="flex items-center gap-3 shrink-0 max-md:justify-between">
            {editId && (
              <div className="flex items-center gap-2">
                <label className="text-[10px] font-bold text-g500 uppercase tracking-wide max-md:text-[11.5px]">Status</label>
                <select
                  value={sampleStatus}
                  onChange={e => setSampleStatus(e.target.value as SampleStatus)}
                  className="font-mono text-[11px] font-bold border border-g300 rounded-[3px] p-[5px_10px] outline-none focus:border-red-mrt bg-white cursor-pointer max-md:h-10 max-md:text-[16px]"
                >
                  {SAMPLE_STATUS_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </div>
            )}
            <Button variant="secondary" onClick={() => navigate(backPath)} className="max-md:h-10">Back</Button>
          </div>
        </div>
      </div>

      {/* Scrollable form body (phones too — the Save bar below stays at the bottom of the screen) */}
      <div className="px-6 pb-7 pt-[14px] flex-1 overflow-y-auto max-md:px-4">
        {/* ══ STEP 1: Form ══ */}
        {step === 1 && (<>
        {/* ID pill */}
        <div className="bg-blk p-[9px_14px] rounded-[3px] inline-flex items-center gap-[12px] mb-[18px]">
          <div className="font-mono text-[8px] font-bold tracking-[2px] uppercase text-white/30">
            {editId ? 'Sample No' : 'Auto Sample No'}
          </div>
          {editId ? (<>
            <div className="font-mono text-[14px] font-bold text-white">{shownSampleNo}</div>
            <div className="font-mono text-[9px] text-white/20">Existing record</div>
          </>) : (
            <div className="font-mono text-[12px] font-bold text-white/60">Generated on save</div>
          )}
        </div>

        {/* Two-column layout */}
        <div className="grid grid-cols-[1fr_340px] gap-[14px] items-start max-md:grid-cols-1">
          {/* LEFT — main form sections */}
          <div className="flex flex-col gap-[14px]">

            {slim && (
              <div className="bg-amber-50 border border-amber-200 rounded-[3px] p-[10px_14px] text-[11.5px] text-amber-800 max-md:text-[12.5px]">
                This sample goes on the <b>Sampling Board</b>: enter only the request here. Lot / COA (S03), Rate &amp; PI (S06),
                Dispatch Date &amp; Sent By (S07), Courier &amp; Tracking (S08), POD (S10) and Feedback (S11) are entered at their step on the board.
              </div>
            )}

            {/* DISPATCH INFORMATION */}
            {!slim && (
            <div className="bg-white border border-g200 p-[18px_20px] max-md:p-4">
              <div className={sectionHeaderCls}>Dispatch Information</div>
              <div className="grid grid-cols-2 gap-[12px] max-md:grid-cols-1">
                <div>
                  <label className={labelCls}>Dispatch Date <span className="text-red-mrt">*</span></label>
                  <input type="date" value={sentDate}
                    onChange={e => { setSentDate(e.target.value); setFollowupDue(addDaysToDate(e.target.value, 3)); }}
                    className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>Follow-up Due Date</label>
                  <input type="date" value={followupDue} onChange={e => setFollowupDue(e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>Courier / Tracking</label>
                  <input type="text" value={courier} onChange={e => setCourier(e.target.value)}
                    placeholder="Blue Dart AWB#, DTDC, India Post..."
                    className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>POD</label>
                  <div className="flex items-center gap-1.5">
                    <input type="file" id="pod-upload" className="hidden"
                      accept=".pdf,.jpeg,.jpg,.png"
                      onChange={e => {
                        const f = e.target.files?.[0] ?? null;
                        setPodFile(f);
                        setPodLocalUrl(f ? URL.createObjectURL(f) : null);
                      }} />
                    <label htmlFor="pod-upload"
                      className="cursor-pointer font-sans text-[12px] font-medium text-blk bg-white border border-g300 rounded-[3px] p-[7px_10px] flex items-center gap-2 hover:bg-g50 transition-colors min-h-[36px] w-full">
                      <Upload size={13} className="text-g500 shrink-0" />
                      {podFile
                        ? <span className="truncate text-[11.5px]">{podFile.name}</span>
                        : existingPodUrl
                        ? <span className="truncate text-[11.5px] text-emerald-600">Existing file (click to replace)</span>
                        : <span className="text-g400">Upload proof of delivery</span>}
                    </label>
                    {podFile && podLocalUrl && (
                      <a href={podLocalUrl} target="_blank" rel="noopener noreferrer" title="Preview selected file"
                        className="p-1 text-g400 hover:text-blue-600 transition-colors shrink-0">
                        <ExternalLink size={14} />
                      </a>
                    )}
                    {podFile && (
                      <button type="button" title="Remove new file" onClick={() => { setPodFile(null); setPodLocalUrl(null); }}
                        className="text-g400 hover:text-red-mrt text-[18px] leading-none shrink-0">×</button>
                    )}
                    {!podFile && existingPodUrl && (
                      <a href={existingPodUrl} target="_blank" rel="noopener noreferrer" title="View POD"
                        className="p-1 text-g400 hover:text-blue-600 transition-colors shrink-0">
                        <ExternalLink size={14} />
                      </a>
                    )}
                    {!podFile && existingPodUrl && (
                      <button type="button" title="Remove existing file" onClick={() => setExistingPodUrl(null)}
                        className="text-g400 hover:text-red-mrt text-[18px] leading-none shrink-0">×</button>
                    )}
                  </div>
                </div>
                <div>
                  <label className={labelCls}>Sample Cost ₹{costIsAuto ? ' (auto — sum of rates)' : ''}</label>
                  {costIsAuto ? (
                    <input type="number" value={String(piSubtotal)} readOnly tabIndex={-1} title="Sum of the rates (automatic)"
                      className={`${inputCls} bg-g50 text-g700 cursor-default`} />
                  ) : (
                    <input type="number" value={cost} onChange={e => setCost(e.target.value)}
                      placeholder="0" min="0" step="any" className={inputCls} />
                  )}
                </div>
                <div>
                  <label className={labelCls}>Tracking Number</label>
                  <input type="text" value={trackingNumber} onChange={e => setTrackingNumber(e.target.value)}
                    placeholder="AWB / Tracking ID"
                    className={inputCls} />
                </div>
              </div>
            </div>
            )}

            {/* CUSTOMER & CONTACT */}
            <div className="bg-white border border-g200 p-[18px_20px] max-md:p-4">
              <div className={sectionHeaderCls}>Customer & Contact</div>
              <div className="grid grid-cols-2 gap-[12px] max-md:grid-cols-1">
                <div>
                  <label className={labelCls}>Customer <span className="text-red-mrt">*</span></label>
                  <CustomerSearch
                    customers={data.customers}
                    value={cust}
                    onChange={(name, picked) => {
                      setCust(name); setSampleCustomerId(picked?.id ?? ''); setErrors(e => ({ ...e, cust: '' }));
                      if (picked) { gstAutoPicked.current = true; setGstType(gstTypeForCustomer(picked)); }
                    }}
                    error={!!errors.cust}
                  />
                  {errors.cust && <div className="text-red-mrt text-[10px] mt-1 font-medium max-md:text-[12px]">{errors.cust}</div>}
                </div>
                <div className={canSeeEnqQuote ? undefined : 'hidden'}>
                  <label className={labelCls}>Linked Quote / Enquiry Ref</label>
                  {(() => {
                    const locked = !editId && !!(searchParams.get('enqRef') || searchParams.get('quoteRef'));
                    return (
                      <input type="text" value={linkedRef}
                        onChange={e => !locked && setLinkedRef(e.target.value)}
                        readOnly={locked}
                        placeholder="e.g. HTP-2026-020 or ENQ-2026-025"
                        className={`${inputCls}${locked ? ' bg-g50 text-g500 cursor-default' : ''}`} />
                    );
                  })()}
                </div>
                <div className={slim ? 'hidden' : undefined}>
                  <label className={labelCls}>Sent By</label>
                  <div className="bg-white border border-g300 rounded-[3px] p-[8px_10px] focus-within:border-red-mrt focus-within:ring-[3px] focus-within:ring-red-lt transition-all">
                    <OptionSearch
                      options={SENT_BY_OPTIONS}
                      value={sentBy}
                      onChange={setSentBy}
                      placeholder="Name of person who dispatched the sample"
                      freeText
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* SAMPLE DETAILS — full block repeated per product */}
            <div className="bg-white border border-g200 p-[18px_20px] max-md:p-4">
              <div className={sectionHeaderCls}>Sample Details</div>
              <div className="flex flex-col gap-[14px]">

                {products.map((prod, idx) => (
                  <div key={idx} className="border border-g200 rounded-[3px] p-[14px_16px] max-md:p-3">

                    {/* Product block header */}
                    <div className="flex items-center justify-between mb-[12px] pb-[8px] border-b border-g100">
                      <span className="font-mono text-[9px] font-bold tracking-[2px] uppercase text-g500">
                        Product {idx + 1}{idx === 0 && <span className="text-red-mrt"> *</span>}
                      </span>
                      {products.length > 1 && (
                        <button type="button" onClick={() => removeProduct(idx)}
                          title={`Remove Product ${idx + 1}`}
                          className="text-g400 hover:text-red-mrt transition-colors p-0.5">
                          <svg viewBox="0 0 16 16" width="13" height="13" className="fill-current">
                            <path d="M5.5 1h5v1h-5V1zM3 3v1h10V3H3zm1 2v9h8V5H4zm2 1h1v7H6V6zm3 0h1v7H9V6z" />
                          </svg>
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-[12px] max-md:grid-cols-1">

                      {/* PRODUCT NAME */}
                      <div>
                        <label className={labelCls}>
                          Product Name{idx === 0 && <span className="text-red-mrt"> *</span>}
                        </label>
                        <div className={`bg-white border ${(errors.productName && errors.productRow === String(idx)) ? 'border-red-mrt ring-[3px] ring-red-lt' : 'border-g300 focus-within:border-red-mrt'} rounded-[3px] p-[8px_10px] focus-within:ring-[3px] focus-within:ring-red-lt transition-all`}>
                          <ProductSelect
                            value={prod.name}
                            names={productNames}
                            hsnMap={productHsnMap}
                            onChange={desc => {
                              updateProduct(idx, { name: desc });
                              setErrors(er => ({ ...er, productName: '', productRow: '' }));
                            }}
                          />
                        </div>
                        {/* 2026-11-14: HSN from the product list, shown only —
                            samples have no HSN column. Blank when it has none. */}
                        {prod.name && productHsnMap[prod.name] !== undefined && (
                          <div className="text-[10px] text-g500 mt-1">HSN: <span className="font-mono">{productHsnMap[prod.name] || ''}</span></div>
                        )}
                        {errors.productName && errors.productRow === String(idx) && (
                          <div className="text-red-mrt text-[10px] mt-1 font-medium max-md:text-[12px]">{errors.productName}</div>
                        )}
                      </div>

                      {/* 2026-11-14: Grade / Spec field removed (user decision).
                          A sample's saved grade is kept: loaded into prod.grade and
                          written back unchanged on Save, never shown. */}

                      {/* LOT NO */}
                      <div className={slim ? 'hidden' : undefined}>
                        <label className={labelCls}>Lot No</label>
                        <input type="text" value={prod.lotNo}
                          onChange={e => updateProduct(idx, { lotNo: e.target.value })}
                          placeholder="e.g. LOT-2026-001" className={inputCls} />
                      </div>

                      {/* COA */}
                      <div className={slim ? 'hidden' : undefined}>
                        <label className={labelCls}>COA</label>
                        <div className="flex items-center gap-1.5">
                          <input type="file" id={`coa-upload-${idx}`} className="hidden"
                            accept=".pdf,.jpeg,.jpg,.png"
                            onChange={e => {
                              const f = e.target.files?.[0] ?? null;
                              updateProduct(idx, { coaFile: f, coaLocalUrl: f ? URL.createObjectURL(f) : null });
                            }} />
                          <label htmlFor={`coa-upload-${idx}`}
                            className="cursor-pointer font-sans text-[12px] font-medium text-blk bg-white border border-g300 rounded-[3px] p-[7px_10px] flex items-center gap-2 hover:bg-g50 transition-colors min-h-[36px] w-full">
                            <Upload size={13} className="text-g500 shrink-0" />
                            {prod.coaFile
                              ? <span className="truncate text-[11.5px]">{prod.coaFile.name}</span>
                              : prod.existingCoaUrl
                              ? <span className="truncate text-[11.5px] text-emerald-600">Existing file (click to replace)</span>
                              : <span className="text-g400">Upload certificate of analysis</span>}
                          </label>
                          {prod.coaFile && prod.coaLocalUrl && (
                            <a href={prod.coaLocalUrl} target="_blank" rel="noopener noreferrer" title="Preview"
                              className="p-1 text-g400 hover:text-blue-600 transition-colors shrink-0">
                              <ExternalLink size={14} />
                            </a>
                          )}
                          {prod.coaFile && (
                            <button type="button" title="Remove new file"
                              onClick={() => updateProduct(idx, { coaFile: null, coaLocalUrl: null })}
                              className="text-g400 hover:text-red-mrt text-[18px] leading-none shrink-0">×</button>
                          )}
                          {!prod.coaFile && prod.existingCoaUrl && (
                            <a href={prod.existingCoaUrl} target="_blank" rel="noopener noreferrer" title="View COA"
                              className="p-1 text-g400 hover:text-blue-600 transition-colors shrink-0">
                              <ExternalLink size={14} />
                            </a>
                          )}
                          {!prod.coaFile && prod.existingCoaUrl && (
                            <button type="button" title="Remove existing file"
                              onClick={() => updateProduct(idx, { existingCoaUrl: null, existingCoaFileName: null })}
                              className="text-g400 hover:text-red-mrt text-[18px] leading-none shrink-0">×</button>
                          )}
                        </div>
                      </div>

                      {/* SAMPLE QUANTITY */}
                      <div>
                        <label className={labelCls}>Sample Quantity</label>
                        <input type="number" value={prod.quantity}
                          onChange={e => updateProduct(idx, { quantity: e.target.value })}
                          placeholder="0" min="0" step="any" className={inputCls} />
                      </div>

                      {/* UNIT */}
                      <div>
                        <label className={labelCls}>Unit</label>
                        <select value={prod.unit}
                          onChange={e => updateProduct(idx, { unit: e.target.value })}
                          className={selectCls}>
                          {unitOptions(prod.unit).map(u => <option key={u} value={u}>{u}</option>)}
                        </select>
                      </div>

                      {/* RATE */}
                      <div className={slim ? 'hidden' : undefined}>
                        <label className={labelCls}>Rate (₹)</label>
                        <input type="number" value={prod.rate}
                          onChange={e => updateProduct(idx, { rate: e.target.value })}
                          placeholder="0.00" min="0" step="any" className={inputCls} />
                      </div>

                      {/* NO. OF PKG */}
                      <div>
                        <label className={labelCls}>No. of Pkg</label>
                        <input type="text" value={prod.noOfPkg}
                          onChange={e => updateProduct(idx, { noOfPkg: e.target.value })}
                          placeholder="ONE" className={inputCls} />
                      </div>

                    </div>

                    {!slim && (parseFloat(prod.rate) || 0) > 0 && (
                      <div className="mt-[10px] text-[11px] text-g600 max-md:text-[12.5px]">
                        Amount: <span className="font-mono font-semibold text-blk">₹ {fmtINR(lineAmount(prod, rateIsAmount))}</span>
                      </div>
                    )}
                  </div>
                ))}

                {/* Add Product — same button style as "Add Another Line Item" on quotation form */}
                <div className="inline-flex items-center gap-[6px] p-[7px_9px] text-red-mrt cursor-pointer text-[12px] font-semibold border border-dashed border-red-mrt/25 rounded-[3px] transition-colors hover:bg-red-lt w-fit"
                  onClick={addProduct}>
                  <svg viewBox="0 0 16 16" className="w-[13px] h-[13px] stroke-red-mrt fill-none stroke-2">
                    <path d="M8 3v10M3 8h10"/>
                  </svg>
                  Add Product
                </div>

              </div>
            </div>

            {/* PROFORMA INVOICE — Phase 1: inputs only (no PDF / email yet) */}
            {!slim && (
            <div className="bg-white border border-g200 p-[18px_20px] max-md:p-4">
              <div className={sectionHeaderCls}>Proforma Invoice</div>
              <div className="grid grid-cols-2 gap-[12px] max-md:grid-cols-1">
                <div>
                  <label className={labelCls}>PI Date</label>
                  <input type="date" value={piDate} onChange={e => setPiDate(e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>Validity</label>
                  <input type="text" value={piValidity} onChange={e => setPiValidity(e.target.value)}
                    placeholder="3 DAYS" className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>GST Type</label>
                  <select value={gstType} onChange={e => setGstType(e.target.value as GstType)} className={selectCls}>
                    {GST_TYPE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </div>
                <div>
                  <label className={labelCls}>GST %</label>
                  <input type="number" value={gstRate} onChange={e => setGstRate(e.target.value)}
                    placeholder="18" min="0" step="any" className={inputCls} />
                </div>
              </div>

              <div className="mt-[14px] border border-g200 rounded-[3px] bg-g50 p-[10px_12px] text-[12px] max-md:text-[13.5px]">
                <div className="flex justify-between py-[2px]">
                  <span className="text-g600">Subtotal</span>
                  <span className="font-mono">₹ {fmtINR(piSubtotal)}</span>
                </div>
                <div className="flex justify-between py-[2px]">
                  <span className="text-g600">
                    {gstType === 'CGST_SGST' ? 'CGST + SGST' : 'IGST'} @ {parseFloat(gstRate) || 0}%
                  </span>
                  <span className="font-mono">₹ {fmtINR(piGst)}</span>
                </div>
                <div className="flex justify-between pt-[6px] mt-[4px] border-t border-g200 font-semibold text-blk">
                  <span>Total</span>
                  <span className="font-mono">₹ {fmtINR(piTotal)}</span>
                </div>
              </div>
              <div className="text-[10.5px] text-g500 mt-[8px] max-md:text-[12px]">
                Fill Rate in products to generate a Proforma Invoice.
              </div>
            </div>
            )}

            {/* TECHNICAL SPECS / REMARKS */}
            <div className="bg-white border border-g200 p-[18px_20px] max-md:p-4">
              <div className={sectionHeaderCls}>Technical Specs / Remarks</div>
              <textarea
                value={notes} onChange={e => setNotes(e.target.value)}
                rows={5}
                placeholder="Purity specifications, application notes, special handling, COA details..."
                className="w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt resize-none max-md:text-[16px]"
              />
            </div>
          </div>

          {/* RIGHT — guidance panels */}
          <div className="flex flex-col gap-[14px]">
            <div className="bg-g100 border border-g200 p-[16px_18px] rounded-[3px]">
              <div className="font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-g600 mb-[12px] pb-[7px] border-b border-g200">Sampling Guidelines</div>
              <div className="text-[11.5px] text-g600 leading-[1.9]">
                <div className="font-bold text-blk mb-2">New Customer Sampling Policy</div>
                <div className="flex flex-col gap-[7px] text-[11px]">
                  <div className="flex items-start gap-1.5">
                    <span className="text-red-mrt font-bold mt-px shrink-0">›</span>
                    <span>Only dispatch samples to prospects / new accounts</span>
                  </div>
                  <div className="flex items-start gap-1.5">
                    <span className="text-red-mrt font-bold mt-px shrink-0">›</span>
                    <span>Existing customers <span className="font-semibold">(Bronze / Silver / Gold)</span> proceed directly to Order — no sample needed</span>
                  </div>
                  <div className="flex items-start gap-1.5">
                    <span className="text-red-mrt font-bold mt-px shrink-0">›</span>
                    <span>Default follow-up window: <strong>3 days</strong> after dispatch</span>
                  </div>
                  <div className="flex items-start gap-1.5">
                    <span className="text-red-mrt font-bold mt-px shrink-0">›</span>
                    <span>Log feedback as soon as customer responds</span>
                  </div>
                </div>
              </div>
            </div>

            {!editId && (
              <div className="bg-white border border-g200 p-[16px_18px] rounded-[3px]">
                <div className="font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-red-mrt mb-[12px] pb-[7px] border-b border-g200">Sample Status</div>
                <div className="text-[11px] text-g500 mb-3">This record will be created with status:</div>
                <div className="flex items-center gap-1.5 mb-4">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[3px] text-[11px] font-semibold bg-yellow-50 text-yellow-700">
                    <span className="w-[5px] h-[5px] rounded-full bg-yellow-400 shrink-0" />
                    Pending
                  </span>
                </div>
                <div className="text-[10px] text-g400 font-mono tracking-wide uppercase mb-2">Workflow</div>
                <div className="flex flex-col gap-2">
                  {[
                    { label: 'Pending',             active: true,  color: 'bg-yellow-400' },
                    { label: 'Dispatched',          active: false, color: 'bg-purple-500' },
                    { label: 'Feedback Received',   active: false, color: 'bg-amber-500'  },
                    { label: 'Approved / Rejected', active: false, color: 'bg-emerald-500' },
                  ].map((step, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <div className={`w-2 h-2 rounded-full shrink-0 ${step.active ? step.color : 'bg-g200'}`} />
                      <span className={`text-[11px] ${step.active ? 'font-semibold text-blk' : 'text-g400'}`}>{step.label}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {editId && (
              <div className="bg-amber-50 border border-amber-200 p-[16px_18px] rounded-[3px]">
                <div className="font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-amber-700 mb-2">Editing Record</div>
                <div className="text-[11px] text-amber-800 leading-relaxed">
                  Change the sample status using the Status dropdown at the top. Use Record Feedback on the Sampling tracker to log the customer's outcome.
                </div>
              </div>
            )}
          </div>
        </div>
        </>)}

        {/* ══ STEP 2: Preview ══ (same cards as the Order preview) */}
        {/* Slim Preview (board sample): the request only — no dispatch / PI cards. */}
        {step === 2 && slim && (
          <div className="space-y-[12px]">
            <div className="grid grid-cols-2 gap-[12px] max-md:grid-cols-1">
              <div className="bg-white border border-g200 rounded-[3px] p-4">
                <div className="font-mono text-[8px] font-bold tracking-[2px] uppercase text-red-mrt pb-2 border-b border-g200 mb-3">Sample Info</div>
                <div className="space-y-1.5 text-[12px]">
                  <div className="flex justify-between gap-3"><span className="text-g500">Sample No</span><span className="font-mono font-bold text-blk">{shownSampleNo || <span className="text-g400 font-normal">Generated on save</span>}</span></div>
                  {canSeeEnqQuote && <div className="flex justify-between gap-3"><span className="text-g500">Linked Ref</span><span className="font-mono">{linkedRef.trim() || '—'}</span></div>}
                  <div className="flex justify-between gap-3"><span className="text-g500">Status</span><span className="font-bold uppercase text-[10px] px-2 py-0.5 bg-g100 rounded">{statusLabel}</span></div>
                </div>
              </div>
              <div className="bg-white border border-g200 rounded-[3px] p-4">
                <div className="font-mono text-[8px] font-bold tracking-[2px] uppercase text-red-mrt pb-2 border-b border-g200 mb-3">Customer</div>
                <div className="text-[12px] space-y-1">
                  <div className="font-bold text-[14px] text-blk">{cust.trim() || '—'}</div>
                  {previewEmail && <div className="text-g400 text-[11px] break-all">{previewEmail}</div>}
                  {previewAddress && <div className="text-g400 text-[11px] mt-1 border-t border-g100 pt-1 whitespace-pre-line">{previewAddress}</div>}
                </div>
              </div>
            </div>
            <div className="bg-white border border-g200 rounded-[3px]">
              <div className="p-[11px_16px] border-b border-g200">
                <span className="font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-g600">{products.length} Product{products.length !== 1 ? 's' : ''}</span>
              </div>
              <div className="overflow-x-auto">
              <table className="w-full text-[12px]">
                <tbody>
                  {products.map((p, i) => (
                    <tr key={i} className="border-b border-g200 last:border-0">
                      <td className="px-4 py-2 font-mono text-g400 text-[10px] w-8">{i + 1}</td>
                      <td className="px-4 py-2 text-blk">{p.name || <span className="text-g300 italic">No product</span>}</td>
                      <td className="px-4 py-2 text-g500 text-right w-28 whitespace-nowrap">{p.quantity || '0'} {p.unit}</td>
                      <td className="px-4 py-2 text-g500 text-right w-32 whitespace-nowrap">Pkg: {p.noOfPkg.trim() || 'ONE'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </div>
            {notes.trim() && (
              <div className="bg-white border border-g200 rounded-[3px] p-4">
                <div className="font-mono text-[8px] font-bold tracking-[2px] uppercase text-red-mrt pb-2 border-b border-g200 mb-3">Technical Specs / Remarks</div>
                <div className="text-[12px] text-blk whitespace-pre-line">{notes.trim()}</div>
              </div>
            )}
          </div>
        )}

        {step === 2 && !slim && previewPI && (() => {
          // PI rows are the products with a rate, in order — pair them back up.
          let piRow = 0;
          const lines = products.map(p => ((parseFloat(p.rate) || 0) > 0 ? previewPI.rows[piRow++] : null));
          return (
          <div className="space-y-[12px]">
            <div className="grid grid-cols-3 gap-[12px] max-md:grid-cols-1">
              <div className="bg-white border border-g200 rounded-[3px] p-4">
                <div className="font-mono text-[8px] font-bold tracking-[2px] uppercase text-red-mrt pb-2 border-b border-g200 mb-3">Sample Info</div>
                <div className="space-y-1.5 text-[12px]">
                  <div className="flex justify-between gap-3"><span className="text-g500">Sample No</span><span className="font-mono font-bold text-blk">{shownSampleNo || <span className="text-g400 font-normal">Generated on save</span>}</span></div>
                  <div className="flex justify-between gap-3"><span className="text-g500">Dispatch Date</span><span>{fmtDay(sentDate)}</span></div>
                  <div className="flex justify-between gap-3"><span className="text-g500">Follow-up Due</span><span className="text-red-mrt font-medium">{fmtDay(followupDue)}</span></div>
                  <div className="flex justify-between gap-3"><span className="text-g500">Courier</span><span className="text-right break-words min-w-0">{courier.trim() || '—'}</span></div>
                  <div className="flex justify-between gap-3"><span className="text-g500">Tracking No</span><span className="font-mono text-right break-all min-w-0">{trackingNumber.trim() || '—'}</span></div>
                  <div className="flex justify-between gap-3"><span className="text-g500">Status</span><span className="font-bold uppercase text-[10px] px-2 py-0.5 bg-g100 rounded">{statusLabel}</span></div>
                </div>
              </div>
              <div className="bg-white border border-g200 rounded-[3px] p-4">
                <div className="font-mono text-[8px] font-bold tracking-[2px] uppercase text-red-mrt pb-2 border-b border-g200 mb-3">Customer</div>
                <div className="text-[12px] space-y-1">
                  <div className="font-bold text-[14px] text-blk">{cust.trim() || '—'}</div>
                  {previewEmail && <div className="text-g400 text-[11px] break-all">{previewEmail}</div>}
                  {previewAddress && <div className="text-g400 text-[11px] mt-1 border-t border-g100 pt-1 whitespace-pre-line">{previewAddress}</div>}
                </div>
              </div>
              <div className="bg-white border border-g200 rounded-[3px] p-4">
                <div className="font-mono text-[8px] font-bold tracking-[2px] uppercase text-red-mrt pb-2 border-b border-g200 mb-3">Proforma Invoice</div>
                <div className="text-[12px] space-y-1.5">
                  <div className="flex justify-between"><span className="text-g500">PI Date</span><span>{fmtDay(piDate)}</span></div>
                  <div className="flex justify-between"><span className="text-g500">Validity</span><span>{previewPI.validity}</span></div>
                  <div className="flex justify-between"><span className="text-g500">GST Type</span><span className="font-bold">{gstType === 'CGST_SGST' ? 'CGST + SGST' : 'IGST'}</span></div>
                  <div className="flex justify-between"><span className="text-g500">GST %</span><span>{gstRate.trim() === '' ? 18 : (parseFloat(gstRate) || 0)}%</span></div>
                </div>
              </div>
            </div>

            <div className="bg-white border border-g200 rounded-[3px]">
              <div className="p-[11px_16px] border-b border-g200 flex justify-between items-center">
                <span className="font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-g600">{products.length} Product{products.length !== 1 ? 's' : ''}</span>
                <span className="font-mono text-[12px] font-bold text-red-mrt">₹ {previewPI.totalText}</span>
              </div>
              <div className="overflow-x-auto">
              <table className="w-full text-[12px]">
                <tbody>
                  {products.map((p, i) => {
                    const row = lines[i];
                    return (
                      <tr key={i} className="border-b border-g200 last:border-0">
                        <td className="px-4 py-2 font-mono text-g400 text-[10px] w-8">{i + 1}</td>
                        <td className="px-4 py-2 text-blk">
                          {p.name || <span className="text-g300 italic">No product</span>}
                          {p.lotNo.trim() && <span className="block text-[10px] text-g400 mt-0.5">Lot {p.lotNo.trim()}</span>}
                        </td>
                        <td className="px-4 py-2 text-g500 text-right w-24 whitespace-nowrap">{p.quantity || '0'} {p.unit}</td>
                        <td className="px-4 py-2 font-mono text-right w-36 whitespace-nowrap">
                          {row ? `₹ ${row.rateText}` : <span className="text-g400">No rate</span>}
                        </td>
                        <td className="px-4 py-2 font-mono font-bold text-right w-28 text-blk whitespace-nowrap">{row ? `₹ ${row.amountText}` : '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
              <div className="flex justify-end p-4">
                <div className="w-[300px] text-[12px] space-y-1.5 max-md:w-full">
                  <div className="flex justify-between text-g500"><span>Sub-Total</span><span className="font-mono">₹ {previewPI.subtotalText}</span></div>
                  {previewPI.taxLines.map(t => (
                    <div key={t.label} className="flex justify-between text-g500"><span>{t.label}</span><span className="font-mono">₹ {t.amountText}</span></div>
                  ))}
                  <div className="flex justify-between font-bold text-blk border-t border-g200 pt-2 text-[14px]"><span>Total</span><span className="font-mono text-red-mrt">₹ {previewPI.totalText}</span></div>
                </div>
              </div>
            </div>
            {!canMakePI && (
              <div className="text-[11px] text-g500">No product has a rate, so no Proforma Invoice will be made or emailed. Go back to add a rate.</div>
            )}
          </div>
          );
        })()}
      </div>

      {/* Sticky footer — same buttons and classes as the Order form (NewOrder.tsx).
          Phones only (max-md): the buttons wrap instead of running off screen. */}
      <div className="flex items-center justify-between p-[12px_20px] bg-white border-t border-g200 sticky bottom-0 z-50 shadow-[0_-4px_10px_rgba(0,0,0,0.03)] max-md:p-3 max-md:items-start max-md:gap-2">
        <div>
          {step > 1 && (
            <button type="button" onClick={() => setStep(1)} className="bg-white border border-g300 text-g600 font-mono text-[10px] font-bold tracking-widest uppercase px-[16px] py-[9px] rounded-[3px] hover:bg-g50 flex items-center gap-2">
              ← Back
            </button>
          )}
        </div>
        <div className="flex items-center gap-[10px] max-md:flex-wrap max-md:justify-end">
          {step === 1 ? (
            <button type="button" onClick={goPreview} className="bg-red-mrt text-white font-mono text-[11px] font-bold tracking-widest uppercase px-[20px] py-[10px] rounded-[3px] shadow-sm hover:bg-red-h hover:-translate-y-0.5 active:translate-y-0 flex items-center gap-2">
              Preview →
            </button>
          ) : (
            <>
              <button type="button" onClick={handleSave} disabled={saving || piBusy !== null}
                className="bg-white border border-g300 text-blk font-mono text-[11px] font-bold tracking-widest uppercase px-[20px] py-[10px] rounded-[3px] shadow-sm hover:bg-g50 hover:border-blk disabled:opacity-50 flex items-center gap-2">
                <svg viewBox="0 0 16 16" width="12" height="12" className="fill-current"><path d="M4 2v12h8V6l-4-4H4zm1 1h2v3h2V3h1.172L11 3.828V13H5V3zm2 6v3h2v-3H7z" /></svg>
                {saving && piBusy === null ? 'Saving...' : (editId ? 'Save Amendments' : 'Save Sample')}
              </button>
              {!slim && (<>
              <button type="button" onClick={() => handleMakePI('pdf')} disabled={saving || piBusy !== null || !canMakePI}
                title={canMakePI ? 'Save, then download the Proforma Invoice as PDF' : 'Add a rate to make a PI'}
                className="bg-g700 text-white font-mono text-[11px] font-bold tracking-widest uppercase px-[20px] py-[10px] rounded-[3px] shadow-sm hover:bg-blk disabled:opacity-50 flex items-center gap-2">
                <svg viewBox="0 0 16 16" width="12" height="12" className="fill-current"><path d="M4 2v12h8V6l-4-4H4zm1 1h2v3h2V3h1.172L11 3.828V13H5V3zm2 6v3h2v-3H7z" /></svg>
                {piBusy === 'pdf' ? 'Working...' : 'PDF'}
              </button>
              <button type="button" onClick={() => handleMakePI('docx')} disabled={saving || piBusy !== null || !canMakePI}
                title={canMakePI ? 'Save, then download the Proforma Invoice as DOCX' : 'Add a rate to make a PI'}
                className="bg-blue-600 text-white font-mono text-[11px] font-bold tracking-widest uppercase px-[20px] py-[10px] rounded-[3px] shadow-sm hover:bg-blue-700 disabled:opacity-50 flex items-center gap-2">
                <svg viewBox="0 0 16 16" width="12" height="12" className="fill-current"><path d="M4 2v12h8V6l-4-4H4zm1 1h2v3h2V3h1.172L11 3.828V13H5V3zm2 6v3h2v-3H7z" /></svg>
                {piBusy === 'docx' ? 'Working...' : 'DOCX'}
              </button>
              <button type="button" onClick={handleSaveAndEmail} disabled={saving || piBusy !== null}
                className="bg-blk text-white font-mono text-[11px] font-bold tracking-widest uppercase px-[20px] py-[10px] rounded-[3px] shadow-sm hover:bg-g700 hover:-translate-y-0.5 active:translate-y-0 disabled:opacity-50 flex items-center gap-2">
                <svg viewBox="0 0 16 16" width="12" height="12" className="fill-current"><path d="M2 4h12v8H2zM3 5l5 3.5L13 5v-.5L8 8 3 4.5V5z" /></svg>
                Email to Client
              </button>
              </>)}
              <div className="h-5 w-px bg-g200" />
              <button type="button" onClick={() => navigate(backPath)} disabled={saving} className="bg-white border border-g300 text-g600 font-mono text-[10px] font-bold tracking-widest uppercase px-[16px] py-[9px] rounded-[3px] hover:bg-g50 disabled:opacity-50">
                Cancel
              </button>
            </>
          )}
          {errors.global && <span className="text-red-mrt text-[11px] font-bold">{errors.global}</span>}
        </div>
      </div>

      {emailModal && (
        <SampleEmailModal
          sampleId={emailModal.sampleId}
          sampleNo={emailModal.sampleNo}
          customerName={cust}
          productName={products[0]?.name ?? ''}
          quantity={products[0]?.quantity ?? ''}
          unit={products[0]?.unit ?? 'g'}
          lotNo={products[0]?.lotNo ?? ''}
          sentDate={sentDate}
          followupDue={followupDue}
          courier={courier}
          trackingNumber={trackingNumber}
          sentBy={sentBy}
          podUrl={emailModal.podUrl}
          podFileName={emailModal.podFileName}
          coas={emailModal.coas}
          withPI={canMakePI}
          // Cancel keeps the (now saved) sample open on Preview; a sent email goes back to the list.
          onClose={() => setEmailModal(null)}
          onSent={() => navigate('/sampling')}
        />
      )}
    </div>
  );
}
