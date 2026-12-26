import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ExternalLink, Loader2, Plus, Upload, X } from 'lucide-react';
import { useAppStore } from '../store';
import { actorLabel } from '../lib/loginPerson';
import {
  INWARD_FILES, INWARD_LOCKED_TIP, INWARD_MOU_OPTIONS, INWARD_WAREHOUSES, autoTotal, blankLine, canAddInward, createInward, editInward,
  inwardFieldErrors, inwardFileError, inwardFileUrl, lineInputOf, lineKey, loadInwardForEdit, mouFromPacking, normVehicle, RECEIVED_FROM_OPTIONS, WADA_PARTY_NAME, isWadaInward, resubmitInwardForm, todayIST, totalOf,
  type InwardEntry, type InwardFieldKey, type InwardFileField, type InwardInput, type InwardLineField, type InwardLineInput,
} from '../lib/bhiwandiInwardFlow';
import { LINE_ITEM_PRODUCT_NAMES } from '../lib/lineItemProducts';
import { usePackingTypes } from '../hooks/usePackingTypes';
import { ProductSelect } from '../components/ProductSelect';
import { PackingTypeSelect } from '../components/PackingTypeSelect';
import { Button } from '../components/ui';

// Bhiwandi → Inward: New / Edit as a full page (2026-12-22), same look as Create Order.
//   /bhiwandi/inward/new  ·  /bhiwandi/inward/<id>/edit (until Step 2 is done)
// 2026-12-25: when Step 1 was undone (form reopened), the edit URL is the "Edit form" page — the same form with
// every saved value (files show as "Saved"); its Submit = resubmitInwardForm (same Inward No, Step 1 done again).
// All rules, uploads, permissions and History Log lines live in src/lib/bhiwandiInwardFlow.ts.

export const INWARD_HOME = '/bhiwandi?tab=inward';
const PRODUCT_NAMES = LINE_ITEM_PRODUCT_NAMES as string[];

const topLabelCls = 'block text-[10px] font-bold text-g500 uppercase tracking-[0.5px] mb-[3px]';
// Card + section title: same as the DO form (NewStockOutward.tsx).
const cardCls = 'bg-white border border-g200 p-[18px_20px] max-md:p-[14px_16px]';
const cardHeaderCls = 'font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-red-mrt mb-[12px] pb-[7px] border-b border-g200';
const inputCls = (bad?: string) =>
  `w-full font-sans text-[13px] text-blk bg-white border ${bad ? 'border-red-mrt' : 'border-g300 focus:border-red-mrt'} rounded-[3px] p-[7px_10px] outline-none focus:ring-[3px] focus:ring-red-lt disabled:bg-g50 max-md:h-11 max-md:text-[16px]`;
const Req = () => <span className="text-red-mrt">*</span>;
const Err = ({ msg }: { msg?: string }) => (msg ? <p className="text-red-mrt text-[10px] mt-1 max-md:text-[12px]">{msg}</p> : null);

// PRODUCTS table cells — same look as the DO form's table (NewStockOutward.tsx).
const cellInput = (bad?: string) =>
  `w-full font-sans text-[12.5px] text-blk bg-white border ${bad ? 'border-red-mrt ring-[2px] ring-red-lt' : 'border-g300'} rounded-[3px] px-[7px] py-[6px] outline-none focus:border-red-mrt focus:ring-[2px] focus:ring-red-lt disabled:bg-g50`;
const cellBox = (bad?: string) =>
  `w-full font-sans text-[12.5px] text-blk bg-white border ${bad ? 'border-red-mrt ring-[2px] ring-red-lt' : 'border-g300'} rounded-[3px] px-[7px] py-[6px] focus-within:border-red-mrt focus-within:ring-[2px] focus-within:ring-red-lt`;
const cellLocked = `${cellInput()} bg-g100 text-g600 cursor-not-allowed`;
const thCls = 'font-mono text-[8.5px] font-bold tracking-[1px] uppercase text-g500 text-left px-[5px] py-[6px] whitespace-nowrap border-b border-g200';
/** A cell's message without the "Product N: " prefix (the prefix is for the footer line). */
const CellErr = ({ msg }: { msg?: string }) => (msg ? <p className="text-red-mrt text-[10px] mt-0.5 leading-tight max-md:text-[12px]">{msg.replace(/^Product \d+: /, '')}</p> : null);

const blankInput = (): InwardInput => ({
  warehouse: '', receivedFrom: '', partyName: '', invoiceNo: '', invoiceDate: todayIST(), lines: [blankLine()], vehicleNumber: '', remark: '', files: {},
});
const inputOf = (e: InwardEntry): InwardInput => ({
  // Wada Factory: party_name is the fixed 'Wada Factory' — not typed, so a switch to Party starts empty.
  warehouse: e.warehouse, receivedFrom: e.received_from || 'party', partyName: isWadaInward(e) ? '' : e.party_name, invoiceNo: e.invoice_no, invoiceDate: e.invoice_date,
  lines: e.lines.length ? e.lines.map(lineInputOf) : [blankLine()],
  vehicleNumber: e.vehicle_number || '', remark: e.remark || '', files: {},
});
/** Comparable form state (files by name + size, row keys left out) — "unsaved changes" when it differs from the start. */
const snap = (i: InwardInput) => JSON.stringify({
  ...i, lines: i.lines.map(({ key: _k, ...l }) => l),
  files: Object.fromEntries(Object.entries(i.files).map(([k, f]) => [k, f ? `${f.name}:${f.size}` : null])),
});

export function BhiwandiInwardForm() {
  const { id } = useParams<{ id?: string }>();
  const isEdit = !!id;
  const navigate = useNavigate();
  const { user } = useAppStore();
  const email = user?.email ?? null;
  const canAdd = canAddInward(email);
  const packingTypes = usePackingTypes();

  const [entry, setEntry] = useState<InwardEntry | null>(null);
  const [editable, setEditable] = useState(true);
  /** Step 1 undone: this page is "Edit form" and Submit marks Step 1 done again. */
  const [reopened, setReopened] = useState(false);
  const [loadErr, setLoadErr] = useState('');
  const [loading, setLoading] = useState(isEdit);
  const [form, setForm] = useState<InwardInput>(blankInput);
  const [start, setStart] = useState(() => snap(blankInput()));
  const [errors, setErrors] = useState<Partial<Record<InwardFieldKey, string>>>({});
  const [saveErr, setSaveErr] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!id) return;
    let live = true;
    setLoading(true);
    loadInwardForEdit(id)
      .then(r => { if (!live) return; const v = inputOf(r.e); setEntry(r.e); setEditable(r.editable); setReopened(r.reopened); setForm(v); setStart(snap(v)); setLoadErr(''); })
      .catch((e: any) => { if (live) setLoadErr(e?.message || 'Could not load this inward.'); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [id]);

  const dirty = !saving && snap(form) !== start;
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);
  const goBack = () => { if (!dirty || window.confirm('You have unsaved changes. Leave without saving?')) navigate(INWARD_HOME); };

  const set = (p: Partial<InwardInput>, ...keys: InwardFieldKey[]) => {
    setForm(f => ({ ...f, ...p }));
    if (keys.length) setErrors(er => { const n = { ...er }; keys.forEach(k => delete n[k]); return n; });
    setSaveErr('');
  };
  // Local preview links for picked files (revoked when replaced / on leave).
  const localUrls = useMemo(() => Object.fromEntries(Object.entries(form.files).filter(([, f]) => !!f).map(([k, f]) => [k, URL.createObjectURL(f as File)])), [form.files]);
  useEffect(() => () => { Object.values(localUrls).forEach(u => URL.revokeObjectURL(u)); }, [localUrls]);
  const pickFile = (k: InwardFileField, f: File | null) => {
    if (f) { const m = inwardFileError(k, f); if (m) { setErrors(er => ({ ...er, [k]: m })); return; } }
    setForm(fm => ({ ...fm, files: { ...fm.files, [k]: f } }));
    setErrors(er => { const n = { ...er }; delete n[k]; return n; });
    setSaveErr('');
  };

  // ── PRODUCTS rows ──
  /** Clears the row's errors for `fields`, and every row error when rows move (add / remove). */
  const clearLineErrors = (idx: number | null, fields: InwardLineField[]) => setErrors(er => {
    const n = { ...er };
    for (const k of Object.keys(n) as InwardFieldKey[]) {
      if (k === 'lines') delete n[k];
      else if (k.startsWith('line') && (idx === null || fields.some(f => k === lineKey(idx, f)))) delete n[k];
    }
    return n;
  });
  const setLine = (idx: number, p: Partial<InwardLineInput>, ...fields: InwardLineField[]) => {
    setForm(f => ({ ...f, lines: f.lines.map((l, i) => (i === idx ? { ...l, ...p } : l)) }));
    clearLineErrors(idx, fields);
    setSaveErr('');
  };
  /** Packing typed: a unit word ("180 kg", "25 ltr") prefills MOU. */
  const setPacking = (idx: number, packing: string) => {
    const m = mouFromPacking(packing);
    setLine(idx, m ? { packing, mou: m } : { packing }, 'packing', 'totalQuantity', ...(m ? ['mou' as const] : []));
  };
  const addLine = () => { setForm(f => ({ ...f, lines: [...f.lines, blankLine()] })); clearLineErrors(null, []); setSaveErr(''); };
  const removeLine = (idx: number) => {
    setForm(f => (f.lines.length <= 1 ? f : { ...f, lines: f.lines.filter((_, i) => i !== idx) }));
    clearLineErrors(null, []);
    setSaveErr('');
  };
  const rowTotal = (l: InwardLineInput) => { const t = totalOf(l); return Number.isFinite(t) && t > 0 ? t : 0; };
  const sumBarrels = Math.round(form.lines.reduce((s, l) => s + (Number(l.quantity) > 0 ? Number(l.quantity) : 0), 0) * 1000) / 1000;
  const sumQty = Math.round(form.lines.reduce((s, l) => s + rowTotal(l), 0) * 1000) / 1000;
  // Edit: a material saved before the list changed may stay as it is.
  const productNames = entry ? [...new Set([...PRODUCT_NAMES, ...entry.lines.map(l => l.material_name)])] : PRODUCT_NAMES;

  const save = async () => {
    const errs = inwardFieldErrors(form, { productNames, existing: entry ?? undefined });
    setErrors(errs);
    if (Object.keys(errs).length) { setSaveErr('Fill in the fields marked in red.'); return; }
    setSaving(true);
    setSaveErr('');
    try {
      const by = actorLabel(email); // bhiwandi@ → "bhiwandi@himalayaterpene.com (Kiran More)"
      let openId: string;
      if (entry && reopened) { await resubmitInwardForm(entry.id, form, by, productNames); openId = entry.id; }
      else if (entry) { await editInward(entry.id, form, by, productNames); openId = entry.id; }
      else openId = (await createInward(form, by, productNames)).id;
      navigate(`${INWARD_HOME}&open=${openId}`);
    } catch (e: any) {
      setSaveErr(e?.message || 'Could not save — check your connection.');
      setSaving(false);
    }
  };

  const title = isEdit && reopened ? <>Edit form · Inward<em className="italic text-red-mrt">{entry?.inward_no ?? ''}</em></>
    : isEdit ? <>Edit Inward <em className="italic text-red-mrt">{entry?.inward_no ?? ''}</em></> : <>New <em className="italic text-red-mrt">Inward</em></>;
  const blocked = !canAdd ? INWARD_LOCKED_TIP
    : loadErr ? loadErr
    : isEdit && !loading && !editable ? `Inward ${entry?.inward_no ?? ''} can no longer be edited — Step 2 (lot number) is done.` : '';
  const off = saving || !!blocked || loading;

  return (
    <div className="flex flex-col h-full animate-in fade-in duration-300 max-md:h-auto">
      {/* Header */}
      <div className="pt-4 px-5 pb-3 border-b border-g200 max-md:px-4">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="font-mono text-[9px] font-bold tracking-[3px] uppercase text-red-mrt mb-0.5">Module · Bhiwandi</div>
            <h1 className="font-serif text-[22px] text-blk tracking-tight leading-tight">{title}</h1>
          </div>
          <Button variant="secondary" onClick={goBack} disabled={saving}>Back</Button>
        </div>
      </div>

      {/* Content */}
      <div className="px-5 pb-6 pt-3 flex-1 overflow-y-auto max-md:px-4 max-md:flex-none max-md:overflow-visible">
        {loading ? (
          <div className="flex items-center justify-center py-16 text-g400"><Loader2 className="animate-spin" size={22} /></div>
        ) : blocked ? (
          <div className="bg-amber-50 border border-amber-200 rounded-[3px] p-[9px_14px] text-[12px] font-semibold text-amber-700">{blocked}</div>
        ) : (
          <fieldset disabled={off} className="flex flex-col gap-[12px] min-w-0 border-0 p-0 m-0">
            {reopened && (
              <div className="bg-[#FFF4E5] border border-[#E9730C]/40 rounded-[3px] p-[9px_14px] text-[12px] text-blk max-md:text-[13px]">
                <strong className="text-[#B45309]">Step 1 was undone — the inward form is open for editing.</strong> Change what is needed and press Submit.
                The Inward No and the saved documents stay; upload a file only to replace it. Step 2 (lot number) starts again from the time you submit.
              </div>
            )}

            {/* Inward Details, one line: Warehouse · Invoice No · Invoice Date · Vehicle Number · Product received from · Party Name.
                2026-12-26 (user): Vehicle Number is required here — the old Step 2 "Vehicle arrived?" is gone.
                2026-12-26 (user): Product received from = Party / Wada Factory (required, none picked on a new inward);
                Wada Factory → Party Name is a locked "Wada Factory" box (saved as that) and no "Sample sent to factory" step. */}
            <div className={cardCls}>
              <div className={`${cardHeaderCls} flex items-center justify-between gap-3`}>
                <span>Inward Details</span>
                <span className="tracking-[1px] text-g500">Inward No. <span className="text-[12px] text-blk normal-case tracking-normal ml-1">{entry ? entry.inward_no : 'Auto on save'}</span></span>
              </div>
              <div className="grid grid-cols-6 gap-[12px] max-xl:grid-cols-3 max-md:grid-cols-1">
                <div className="min-w-0">
                  <label className={topLabelCls}>Warehouse <Req /></label>
                  <select value={form.warehouse} onChange={e => set({ warehouse: e.target.value }, 'warehouse')} className={`${inputCls(errors.warehouse)} h-[36px] cursor-pointer`}>
                    <option value="">Choose…</option>
                    {INWARD_WAREHOUSES.map(w => <option key={w} value={w}>{w}</option>)}
                  </select>
                  <Err msg={errors.warehouse} />
                </div>
                <div className="min-w-0">
                  <label className={topLabelCls}>Invoice No. <Req /></label>
                  <input type="text" value={form.invoiceNo} maxLength={60} autoComplete="off" placeholder="Supplier invoice no."
                    onChange={e => set({ invoiceNo: e.target.value }, 'invoiceNo')} className={`${inputCls(errors.invoiceNo)} h-[36px] font-mono`} />
                  <Err msg={errors.invoiceNo} />
                </div>
                <div className="min-w-0">
                  <label className={topLabelCls}>Invoice Date <Req /></label>
                  <input type="date" value={form.invoiceDate} max={todayIST()} onChange={e => set({ invoiceDate: e.target.value }, 'invoiceDate')}
                    className={`${inputCls(errors.invoiceDate)} h-[36px]`} />
                  <Err msg={errors.invoiceDate} />
                </div>
                <div className="min-w-0">
                  <label className={topLabelCls}>Vehicle Number <Req /></label>
                  <input type="text" value={form.vehicleNumber || ''} maxLength={16} autoComplete="off" spellCheck={false} placeholder="e.g. MH04AB1234"
                    onChange={e => set({ vehicleNumber: normVehicle(e.target.value) }, 'vehicleNumber')} className={`${inputCls(errors.vehicleNumber)} h-[36px] font-mono uppercase placeholder:normal-case`} />
                  <Err msg={errors.vehicleNumber} />
                </div>
                <div className="min-w-0">
                  <label className={topLabelCls}>Product received from <Req /></label>
                  {/* Picked = red, not black: a browser's dark mode turns the white button near-black too, so black did not show. */}
                  <div role="radiogroup" aria-label="Product received from" className="flex gap-1 h-[36px] max-md:h-11 max-md:gap-2">
                    {RECEIVED_FROM_OPTIONS.map(o => {
                      const on = form.receivedFrom === o.key;
                      return (
                        <button key={o.key} type="button" role="radio" aria-checked={on} onClick={() => set({ receivedFrom: o.key }, 'receivedFrom', 'partyName')}
                          className={`h-full flex-auto min-w-0 px-1 rounded-[3px] border text-[12px] font-semibold whitespace-nowrap transition-colors max-md:flex-1 max-md:text-[14px] ${on ? 'border-red-mrt bg-red-mrt text-white' : errors.receivedFrom ? 'border-red-mrt text-g700 bg-white hover:bg-g100' : 'border-g300 text-g700 bg-white hover:bg-g100'}`}>
                          {o.label}
                        </button>
                      );
                    })}
                  </div>
                  <Err msg={errors.receivedFrom} />
                </div>
                <div className="min-w-0">
                  <label className={topLabelCls}>Party Name <Req /></label>
                  {form.receivedFrom === 'wada_factory'
                    ? <input key="wada" type="text" value={WADA_PARTY_NAME} disabled readOnly className={`${inputCls()} h-[36px] text-g600 cursor-not-allowed`} />
                    : <input key="party" type="text" value={form.partyName} maxLength={160} placeholder="Who sent the material"
                        onChange={e => set({ partyName: e.target.value }, 'partyName')} className={`${inputCls(errors.partyName)} h-[36px]`} />}
                  <Err msg={errors.partyName} />
                </div>
              </div>
            </div>

            {/* PRODUCTS — one row per material (same look as the DO form; rows become cards on a phone) */}
            <div className={cardCls}>
              <div className={cardHeaderCls}>Products</div>
              <div>
                <div className="overflow-x-auto max-md:overflow-visible">
                  <table className="w-full border-collapse min-w-[900px] phone-card-table">
                    <thead>
                      <tr>
                        <th className={`${thCls} md:w-[18px]`}>#</th>
                        <th className={thCls}>Material Name *</th>
                        <th className={`${thCls} md:w-[14%]`}>Quantity *</th>
                        <th className={`${thCls} md:w-[12%]`}>Packing *</th>
                        <th className={`${thCls} md:w-[13%]`}>Total Qty *</th>
                        <th className={`${thCls} md:w-[16%]`}>Packing Type *</th>
                        <th className={`${thCls} md:w-[8%]`}>MOU *</th>
                        <th className={thCls}></th>
                      </tr>
                    </thead>
                    <tbody>
                      {form.lines.map((l, idx) => {
                        const er = (f: InwardLineField) => errors[lineKey(idx, f)];
                        const auto = autoTotal(l.quantity, l.packing);
                        return (
                          <tr key={l.key} className="align-top border-b border-g100">
                            <td className="px-[5px] py-[11px] font-mono text-[11px] text-g500 md:w-[18px] pc-seq">{idx + 1}</td>
                            <td className="px-[5px] py-[5px] min-w-[240px] pc-wide" data-label="Material Name *">
                              <ProductSelect value={l.materialName} names={productNames} hsnMap={{}} strict error={!!er('materialName')}
                                className={cellBox(er('materialName'))} placeholder="Search material…"
                                onChange={name => setLine(idx, { materialName: name }, 'materialName')} />
                              <CellErr msg={er('materialName')} />
                            </td>
                            <td className="px-[5px] py-[5px]" data-label="Quantity *">
                              <input type="number" inputMode="decimal" min={0} step="any" value={l.quantity} className={cellInput(er('quantity'))}
                                onChange={e => setLine(idx, { quantity: e.target.value }, 'quantity', 'totalQuantity')} />
                              <CellErr msg={er('quantity')} />
                            </td>
                            <td className="px-[5px] py-[5px]" data-label="Packing *">
                              <input type="text" value={l.packing} maxLength={40} placeholder="e.g. 180" className={cellInput(er('packing'))}
                                onChange={e => setPacking(idx, e.target.value)} />
                              <CellErr msg={er('packing')} />
                            </td>
                            <td className="px-[5px] py-[5px]" data-label="Total Qty *">
                              {auto !== null
                                ? <input className={`${cellLocked} font-semibold`} value={String(auto)} readOnly title="= Quantity × Packing" />
                                : <input type="number" inputMode="decimal" min={0} step="any" value={l.totalQuantity} className={cellInput(er('totalQuantity'))}
                                    placeholder={l.packing.trim() ? 'Type the total' : ''} title="Packing is not a number — type the total"
                                    onChange={e => setLine(idx, { totalQuantity: e.target.value }, 'totalQuantity')} />}
                              <CellErr msg={er('totalQuantity')} />
                            </td>
                            <td className="px-[5px] py-[5px]" data-label="Packing Type *">
                              <div className={cellBox(er('packingType'))}>
                                <PackingTypeSelect options={packingTypes} value={l.packingType} onChange={v => setLine(idx, { packingType: v }, 'packingType')} />
                              </div>
                              <CellErr msg={er('packingType')} />
                            </td>
                            <td className="px-[5px] py-[5px]" data-label="MOU *">
                              <select value={l.mou} className={`${cellInput(er('mou'))} cursor-pointer`} onChange={e => setLine(idx, { mou: e.target.value }, 'mou')}>
                                <option value=""></option>
                                {INWARD_MOU_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                                {l.mou && !INWARD_MOU_OPTIONS.includes(l.mou) && <option value={l.mou}>{l.mou}</option>}
                              </select>
                              <CellErr msg={er('mou')} />
                            </td>
                            <td className="px-[5px] py-[9px] w-[28px] pc-remove">
                              <button type="button" onClick={() => removeLine(idx)} disabled={form.lines.length <= 1}
                                title={form.lines.length <= 1 ? 'An inward needs at least one product' : 'Remove this product'}
                                className="p-1 text-g400 hover:text-red-mrt disabled:opacity-30 disabled:cursor-not-allowed">
                                <X size={14} />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="flex items-center gap-4 mt-3 flex-wrap">
                  <Button size="sm" variant="secondary" onClick={addLine}><Plus size={12} className="mr-1 inline" /> Add product</Button>
                  <div className="ml-auto text-[12px] text-g600 max-md:ml-0 max-md:basis-full">
                    Total: <strong className="text-blk">{sumBarrels.toLocaleString('en-IN')} barrel{sumBarrels === 1 ? '' : 's'}</strong>
                    <span className="mx-2 text-g300">·</span>
                    <strong className="text-blk">{sumQty.toLocaleString('en-IN')}</strong> total quantity
                    <span className="mx-2 text-g300">·</span>
                    {form.lines.length} product{form.lines.length === 1 ? '' : 's'}
                  </div>
                </div>
                <Err msg={errors.lines} />
              </div>
            </div>

            {/* Documents & Photos */}
            <div className={`${cardCls} max-md:[&_label:has(input[type=file])]:min-h-11`}>
              <div className={cardHeaderCls}>Documents & Photos</div>
              <div className="grid grid-cols-5 gap-[12px] max-lg:grid-cols-3 max-md:grid-cols-1">
                {INWARD_FILES.map(d => {
                  const file = form.files[d.key] || null;
                  const saved = entry?.[d.key] || null;
                  const inputId = `inward-${d.key}`;
                  const bad = errors[d.key];
                  const label = d.key === 'invoice_file' ? 'Upload Invoice' : d.key === 'coa_file' ? 'Upload COA' : d.label;
                  const viewUrl = file ? localUrls[d.key] : saved ? inwardFileUrl(saved) : null;
                  return (
                    <div key={d.key} className="min-w-0">
                      <label className={topLabelCls}>{label} {d.required && <Req />}</label>
                      <input type="file" id={inputId} className="hidden" accept={d.photo ? 'image/*' : 'application/pdf,image/*'}
                        onChange={e => { pickFile(d.key, e.target.files?.[0] ?? null); e.target.value = ''; }} />
                      <div className="flex items-center gap-1.5">
                        <label htmlFor={inputId}
                          className={`font-sans text-[11px] font-medium rounded-[3px] p-[7px_10px] flex items-center gap-2 h-[36px] flex-1 min-w-0 border cursor-pointer bg-white hover:bg-g50 transition-colors max-md:text-[13px] ${bad ? 'border-red-500' : 'border-g300'}`}>
                          <Upload size={13} className="text-g500 shrink-0" />
                          {file ? <span className="truncate text-blk">{file.name}</span>
                            : saved ? <span className="truncate text-emerald-600">Saved (click to replace)</span>
                            : <span className="truncate text-g600">{d.photo ? 'Photo — camera or gallery' : 'Upload PDF / image'}</span>}
                        </label>
                        {viewUrl && (
                          <a href={viewUrl} target="_blank" rel="noopener noreferrer" title={`View ${d.label}`}
                            className="p-1.5 text-g400 hover:text-blue-600 transition-colors max-md:p-2.5"><ExternalLink size={14} /></a>
                        )}
                        {file && (
                          <button type="button" title={saved ? 'Remove the new file (keep the saved one)' : 'Remove'} onClick={() => pickFile(d.key, null)}
                            className="text-g400 hover:text-red-mrt text-[16px] px-1 max-md:px-2.5 max-md:text-[20px]">×</button>
                        )}
                      </div>
                      {file && <p className="text-g400 text-[10px] mt-1">{(file.size / 1048576).toFixed(1)} MB{d.photo && file.size > 1.5 * 1048576 ? ' · shrunk before upload' : ''}</p>}
                      <Err msg={bad} />
                    </div>
                  );
                })}
              </div>
            </div>
          </fieldset>
        )}
      </div>

      {/* Footer */}
      {!loading && !blocked && (
        <div className="border-t border-g200 bg-white px-5 py-3 flex items-center justify-end gap-3 flex-wrap max-md:px-4 max-md:sticky max-md:bottom-0">
          {saveErr && <span className="text-[12px] font-semibold text-red-mrt mr-auto max-md:basis-full">{saveErr}</span>}
          <button type="button" onClick={() => void save()} disabled={saving}
            className="bg-red-mrt text-white font-mono text-[11px] font-bold tracking-widest uppercase px-[20px] py-[10px] rounded-[3px] shadow-sm hover:bg-red-h hover:-translate-y-0.5 active:translate-y-0 disabled:opacity-60 disabled:hover:translate-y-0 flex items-center gap-2 max-md:w-full max-md:justify-center max-md:py-[14px]">
            {saving ? <><Loader2 size={13} className="animate-spin" /> Uploading & saving…</> : isEdit && reopened ? 'Submit' : isEdit ? 'Save Changes' : 'Create Inward'}
          </button>
        </div>
      )}
    </div>
  );
}
