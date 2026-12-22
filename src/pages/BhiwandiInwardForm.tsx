import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ExternalLink, Loader2, Upload } from 'lucide-react';
import { useAppStore } from '../store';
import { actorLabel } from '../lib/loginPerson';
import {
  INWARD_FILES, INWARD_LOCKED_TIP, INWARD_WAREHOUSES, autoTotal, canAddInward, createInward, editInward, inwardFieldErrors, inwardFileError,
  inwardFileUrl, loadInwardForEdit, normVehicle, packingUnit, todayIST,
  type InwardEntry, type InwardFieldKey, type InwardFileField, type InwardInput,
} from '../lib/bhiwandiInwardFlow';
import { LINE_ITEM_PRODUCT_NAMES } from '../lib/lineItemProducts';
import { usePackingTypes } from '../hooks/usePackingTypes';
import { ProductSelect } from '../components/ProductSelect';
import { PackingTypeSelect } from '../components/PackingTypeSelect';
import { Button } from '../components/ui';

// Bhiwandi → Inward: New / Edit as a full page (2026-12-22), same look as Create Order.
//   /bhiwandi/inward/new  ·  /bhiwandi/inward/<id>/edit (until Step 1 is done)
// All rules, uploads, permissions and History Log lines live in src/lib/bhiwandiInwardFlow.ts.

export const INWARD_HOME = '/bhiwandi?tab=inward';
const PRODUCT_NAMES = LINE_ITEM_PRODUCT_NAMES as string[];

const labelCls = 'block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]';
const topLabelCls = 'block text-[10px] font-bold text-g500 uppercase tracking-[0.5px] mb-[3px]';
const cardHeaderCls = 'font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-red-mrt p-[11px_16px] border-b border-g200';
const inputCls = (bad?: string) =>
  `w-full font-sans text-[13px] text-blk bg-white border ${bad ? 'border-red-mrt' : 'border-g300 focus:border-red-mrt'} rounded-[3px] p-[7px_10px] outline-none focus:ring-[3px] focus:ring-red-lt disabled:bg-g50 max-md:h-11 max-md:text-[16px]`;
const Req = () => <span className="text-red-mrt">*</span>;
const Err = ({ msg }: { msg?: string }) => (msg ? <p className="text-red-mrt text-[10px] mt-1 max-md:text-[12px]">{msg}</p> : null);

const blankInput = (): InwardInput => ({
  warehouse: '', partyName: '', materialName: '', invoiceNo: '', invoiceDate: todayIST(), quantity: '', packing: '', packingType: '',
  totalQuantity: '', vehicleNumber: '', remark: '', files: {},
});
const inputOf = (e: InwardEntry): InwardInput => ({
  warehouse: e.warehouse, partyName: e.party_name, materialName: e.material_name, invoiceNo: e.invoice_no, invoiceDate: e.invoice_date,
  quantity: String(e.quantity), packing: e.packing, packingType: e.packing_type, totalQuantity: String(e.total_quantity),
  vehicleNumber: e.vehicle_number || '', remark: e.remark || '', files: {},
});
/** Comparable form state (files by name + size) — "unsaved changes" when it differs from the start. */
const snap = (i: InwardInput) => JSON.stringify({ ...i, files: Object.fromEntries(Object.entries(i.files).map(([k, f]) => [k, f ? `${f.name}:${f.size}` : null])) });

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
      .then(r => { if (!live) return; const v = inputOf(r.e); setEntry(r.e); setEditable(r.editable); setForm(v); setStart(snap(v)); setLoadErr(''); })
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

  const auto = autoTotal(form.quantity, form.packing);
  const unit = packingUnit(form.packing);
  // Edit: a material saved before the list changed may stay as it is.
  const productNames = entry && form.materialName === entry.material_name ? undefined : PRODUCT_NAMES;

  const save = async () => {
    const errs = inwardFieldErrors(form, { productNames, existing: entry ?? undefined });
    setErrors(errs);
    if (Object.keys(errs).length) { setSaveErr('Fill in the fields marked in red.'); return; }
    setSaving(true);
    setSaveErr('');
    try {
      const by = actorLabel(email); // bhiwandi@ → "bhiwandi@himalayaterpene.com (Kiran More)"
      let openId: string;
      if (entry) { await editInward(entry.id, form, by, productNames); openId = entry.id; }
      else openId = (await createInward(form, by, productNames)).id;
      navigate(`${INWARD_HOME}&open=${openId}`);
    } catch (e: any) {
      setSaveErr(e?.message || 'Could not save — check your connection.');
      setSaving(false);
    }
  };

  const title = isEdit ? <>Edit Inward <em className="italic text-red-mrt">{entry?.inward_no ?? ''}</em></> : <>New <em className="italic text-red-mrt">Inward</em></>;
  const blocked = !canAdd ? INWARD_LOCKED_TIP
    : loadErr ? loadErr
    : isEdit && !loading && !editable ? `Inward ${entry?.inward_no ?? ''} can no longer be edited — Step 1 is done.` : '';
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

            {/* Top strip: Inward No · Warehouse · Invoice No · Invoice Date */}
            <div className="flex items-start gap-4 flex-wrap max-md:grid max-md:grid-cols-1 max-md:gap-3">
              <div className="bg-blk p-[9px_16px] rounded-[3px] shrink-0">
                <div className="font-mono text-[8px] font-bold tracking-[2px] uppercase text-white/40 mb-0.5">Inward No.</div>
                <span className={`font-mono text-[15px] font-bold ${entry ? 'text-white' : 'text-white/60'}`}>{entry ? entry.inward_no : 'Auto on save'}</span>
              </div>
              <div>
                <label className={topLabelCls}>Warehouse <Req /></label>
                <select value={form.warehouse} onChange={e => set({ warehouse: e.target.value }, 'warehouse')} className={`${inputCls(errors.warehouse)} w-[170px] max-md:w-full cursor-pointer`}>
                  <option value="">Choose…</option>
                  {INWARD_WAREHOUSES.map(w => <option key={w} value={w}>{w}</option>)}
                </select>
                <Err msg={errors.warehouse} />
              </div>
              <div>
                <label className={topLabelCls}>Invoice No. <Req /></label>
                <input type="text" value={form.invoiceNo} maxLength={60} autoComplete="off" placeholder="Supplier invoice no."
                  onChange={e => set({ invoiceNo: e.target.value }, 'invoiceNo')} className={`${inputCls(errors.invoiceNo)} w-[190px] max-md:w-full font-mono`} />
                <Err msg={errors.invoiceNo} />
              </div>
              <div>
                <label className={topLabelCls}>Invoice Date <Req /></label>
                <input type="date" value={form.invoiceDate} max={todayIST()} onChange={e => set({ invoiceDate: e.target.value }, 'invoiceDate')}
                  className={`${inputCls(errors.invoiceDate)} w-[170px] max-md:w-full`} />
                <Err msg={errors.invoiceDate} />
              </div>
            </div>

            {/* Party & Material + Vehicle / Remark */}
            <div className="grid grid-cols-12 gap-[12px]">
              <div className="col-span-8 bg-white border border-g200 max-lg:col-span-12">
                <div className={cardHeaderCls}>Party & Material</div>
                <div className="p-[12px_16px] grid grid-cols-3 gap-[10px] max-md:grid-cols-1">
                  <div>
                    <label className={labelCls}>Party Name <Req /></label>
                    <input type="text" value={form.partyName} maxLength={160} placeholder="Who sent the material"
                      onChange={e => set({ partyName: e.target.value }, 'partyName')} className={inputCls(errors.partyName)} />
                    <Err msg={errors.partyName} />
                  </div>
                  <div className="col-span-2 max-md:col-span-1">
                    <label className={labelCls}>Material Name <Req /></label>
                    <ProductSelect value={form.materialName} names={PRODUCT_NAMES} hsnMap={{}} strict error={!!errors.materialName}
                      className={inputCls(errors.materialName)} placeholder="Search material…"
                      onChange={name => set({ materialName: name }, 'materialName')} />
                    <Err msg={errors.materialName} />
                  </div>
                  <div>
                    <label className={labelCls}>Quantity <Req /> <span className="normal-case tracking-normal font-normal text-g400">(barrels / bags)</span></label>
                    <input type="number" inputMode="decimal" min={0} step="any" value={form.quantity}
                      onChange={e => set({ quantity: e.target.value }, 'quantity', 'totalQuantity')} className={inputCls(errors.quantity)} />
                    <Err msg={errors.quantity} />
                  </div>
                  <div>
                    <label className={labelCls}>Packing <Req /></label>
                    <input type="text" value={form.packing} maxLength={40} placeholder="e.g. 180"
                      onChange={e => set({ packing: e.target.value }, 'packing', 'totalQuantity')} className={inputCls(errors.packing)} />
                    <Err msg={errors.packing} />
                  </div>
                  <div>
                    <label className={labelCls}>Packing Type <Req /></label>
                    <div className={`${inputCls(errors.packingType)} flex items-center`}>
                      <PackingTypeSelect options={packingTypes} value={form.packingType} onChange={v => set({ packingType: v }, 'packingType')} />
                    </div>
                    <Err msg={errors.packingType} />
                  </div>
                  <div>
                    <label className={labelCls}>Total Quantity <Req /> {auto !== null && <span className="normal-case tracking-normal font-normal text-g400">(qty × packing)</span>}</label>
                    <div className="flex items-center gap-2">
                      {auto !== null
                        ? <div className={`${inputCls()} bg-g50 text-g700 font-mono`}>{auto}</div>
                        : <input type="number" inputMode="decimal" min={0} step="any" value={form.totalQuantity} placeholder="Type the total"
                            onChange={e => set({ totalQuantity: e.target.value }, 'totalQuantity')} className={inputCls(errors.totalQuantity)} />}
                      <span className="text-[12px] text-g600 shrink-0">{unit}</span>
                    </div>
                    {auto === null && !errors.totalQuantity && form.packing.trim() && <p className="text-g400 text-[10px] mt-1">Packing is not a number — type the total.</p>}
                    <Err msg={errors.totalQuantity} />
                  </div>
                </div>
              </div>

              <div className="col-span-4 bg-white border border-g200 max-lg:col-span-12">
                <div className={cardHeaderCls}>Vehicle / Remark</div>
                <div className="p-[12px_16px] flex flex-col gap-[10px]">
                  <div>
                    <label className={labelCls}>Vehicle Number <span className="normal-case tracking-normal font-normal text-g400">(optional — else asked at Step 1)</span></label>
                    <input type="text" value={form.vehicleNumber || ''} maxLength={16} placeholder="e.g. MH04AB1234" autoComplete="off" spellCheck={false}
                      onChange={e => set({ vehicleNumber: normVehicle(e.target.value) }, 'vehicleNumber')} className={`${inputCls(errors.vehicleNumber)} font-mono uppercase`} />
                    <Err msg={errors.vehicleNumber} />
                  </div>
                  <div>
                    <label className={labelCls}>Remark <span className="normal-case tracking-normal font-normal text-g400">(optional)</span></label>
                    <textarea value={form.remark || ''} rows={4} maxLength={500} onChange={e => set({ remark: e.target.value })}
                      className={`${inputCls()} resize-none max-md:h-auto`} />
                  </div>
                </div>
              </div>
            </div>

            {/* Documents & Photos */}
            <div className="bg-white border border-g200 max-md:[&_label:has(input[type=file])]:min-h-11">
              <div className={cardHeaderCls}>Documents & Photos</div>
              <div className="p-[14px_16px] grid grid-cols-5 gap-[12px] max-lg:grid-cols-3 max-md:grid-cols-1">
                {INWARD_FILES.map(d => {
                  const file = form.files[d.key] || null;
                  const saved = entry?.[d.key] || null;
                  const inputId = `inward-${d.key}`;
                  const bad = errors[d.key];
                  const label = d.key === 'invoice_file' ? 'Upload Invoice' : d.key === 'coa_file' ? 'Upload COA' : d.label;
                  const viewUrl = file ? localUrls[d.key] : saved ? inwardFileUrl(saved) : null;
                  return (
                    <div key={d.key} className="min-w-0">
                      <label className={topLabelCls}>{label} {d.required ? <Req /> : <span className="normal-case tracking-normal font-normal text-g400">(optional)</span>}</label>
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
            {saving ? <><Loader2 size={13} className="animate-spin" /> Uploading & saving…</> : isEdit ? 'Save Changes' : 'Create Inward'}
          </button>
        </div>
      )}
    </div>
  );
}
