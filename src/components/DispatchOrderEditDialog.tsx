import React, { useEffect, useState } from 'react';
import type { Order, OrderItem } from '../lib/types';
import { DispatchCopyChanges, formatINR, formatUSD, orderFormTotals, sameJsonContent } from '../lib/utils';
import { useLineItemProducts } from '../hooks/useLineItemProducts';
import { usePackingTypes } from '../hooks/usePackingTypes';
import { BillingNameInput, PICK_FROM_LIST_MSG, ProductSelect } from './ProductSelect';
import { PackingTypeSelect } from './PackingTypeSelect';
import { Button } from './ui';

// The Dispatch drawer's "Edit" on an order row: correct Dispatch's copy of the
// order (dispatch_snapshot). Lines can't be added, removed or renumbered, and
// every key this popup doesn't edit is kept as it is.

// `item` carries Product / Billing Name, HSN and Packing Type; the numbers are
// kept as typed text.
interface Draft { item: OrderItem; qty: string; packing: string; rate: string; }

const toDraft = (i: OrderItem): Draft => ({
  item: i, qty: String(i.qty ?? ''), packing: i.packing ?? '', rate: String(i.agreedRate ?? ''),
});

// The saved line with only what was changed replaced. Amount is recalculated
// (same formula as NewOrder.tsx's updateItem) only if qty, packing or rate changed.
function buildLine(orig: OrderItem, d: Draft): OrderItem {
  const next: OrderItem = { ...orig };
  if ((d.item.desc || '') !== (orig.desc || '')) next.desc = d.item.desc;
  if ((d.item.billingName || '') !== (orig.billingName || '')) next.billingName = d.item.billingName;
  // HSN follows the names; names put back as they were keep the saved HSN.
  if (next.desc !== orig.desc || next.billingName !== orig.billingName) next.hsn = d.item.hsn;
  if ((d.item.packingType || '') !== (orig.packingType || '')) next.packingType = d.item.packingType;
  const qtyChanged = Number(d.qty) !== Number(orig.qty);
  const packingChanged = d.packing.trim() !== (orig.packing || '').trim();
  const rateChanged = !orig.rateOverride && Number(d.rate) !== Number(orig.agreedRate || 0);
  if (qtyChanged) next.qty = Number(d.qty);
  if (packingChanged) next.packing = d.packing.trim();
  if (rateChanged) next.agreedRate = Number(d.rate);
  if (qtyChanged || packingChanged || rateChanged) {
    const packingNum = parseFloat(next.packing || '') || 0;
    const totalQty = Number(next.qty) * (packingNum || 1);
    next.total = totalQty * (Number(next.priceBasisConv) || 1) * Number(next.agreedRate);
  }
  return next;
}

const labelCls = 'block font-mono text-[8.5px] font-bold uppercase tracking-[1.5px] text-g500 mb-1 max-md:text-[10.5px]';
const boxCls = 'bg-white border border-g300 rounded-[3px] px-2 py-[6px] focus-within:border-red-mrt focus-within:ring-[3px] focus-within:ring-red-lt max-md:min-h-[44px] max-md:flex max-md:items-center [&_input]:w-full [&_input]:max-md:text-[16px] [&_select]:w-full [&_select]:max-md:text-[16px]';
const inputCls = 'bg-transparent outline-none text-[12px] font-mono text-blk placeholder:text-g300';
const readCls = 'font-mono text-[12px] text-g700 py-[6px] break-words';

export function DispatchOrderEditDialog({ snapshot, soNumber, onSave, onClose }: {
  snapshot: Partial<Order>;   // the copy as it was when the popup opened
  soNumber: string;
  onSave: (changes: DispatchCopyChanges) => Promise<void>;
  onClose: () => void;
}) {
  const { names, hintMap, withProduct, withBilling, allowedName } = useLineItemProducts();
  const packingTypeOptions = usePackingTypes();
  const originals = snapshot.items || [];
  const origTransporter = snapshot.transporter || '';
  const origPromised = (snapshot.promisedDeliveryDate || '').slice(0, 10);
  const origEstimated = (snapshot.estimatedDeliveryDate || '').slice(0, 10);

  const [drafts, setDrafts] = useState<Draft[]>(() => originals.map(toDraft));
  const [transporter, setTransporter] = useState(origTransporter);
  const [promised, setPromised] = useState(origPromised);
  const [estimated, setEstimated] = useState(origEstimated);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    // defaultPrevented: Escape only closed the Product Name list.
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !saving) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, saving]);

  const patch = (idx: number, change: (d: Draft) => Draft) => {
    setDrafts(prev => prev.map((d, i) => i === idx ? change(d) : d));
    setError('');
  };

  const items = originals.map((o, i) => buildLine(o, drafts[i]));
  const totals = orderFormTotals({ ...snapshot, items });
  const inr = totals.curr === 'INR';
  const money = totals.curr === 'USD' ? formatUSD : formatINR;
  const sign = totals.curr === 'USD' ? '$' : '₹';

  const problem = (): string | null => {
    for (let i = 0; i < drafts.length; i++) {
      const d = drafts[i];
      const orig = originals[i];
      const row = i + 1;
      const name = (d.item.desc || '').trim();
      // A name left as saved stays; a new one must be allowed.
      if (!name || (d.item.desc !== orig.desc && !allowedName(name))) return PICK_FROM_LIST_MSG(row);
      const qty = Number(d.qty);
      if (!Number.isInteger(qty) || qty <= 0) return `Row ${row}: No of Barrels must be a whole number above 0`;
      const packing = d.packing.trim();
      if (packing && packing !== (orig.packing || '').trim() && !(Number(packing) > 0)) return `Row ${row}: Packing must be a number above 0`;
      if (!orig.rateOverride) {
        // Number('') is 0, so a blank box is checked first.
        if (!d.rate.trim()) return `Row ${row}: Enter the Unit Rate`;
        if (!(Number(d.rate) >= 0)) return `Row ${row}: Unit Rate can't be negative`;
        if (Number(d.rate) === 0 && Number(orig.agreedRate || 0) !== 0) return `Row ${row}: Unit Rate must be above 0`;
      }
    }
    return null;
  };

  const save = async () => {
    if (saving) return;
    const t = transporter.trim();
    const changes: DispatchCopyChanges = {
      items,
      transporter: t === origTransporter.trim() ? snapshot.transporter : t,
      promisedDeliveryDate: promised === origPromised ? snapshot.promisedDeliveryDate : promised,
      estimatedDeliveryDate: estimated === origEstimated ? snapshot.estimatedDeliveryDate : estimated,
    };
    const unchanged = sameJsonContent(items, originals)
      && changes.transporter === snapshot.transporter
      && changes.promisedDeliveryDate === snapshot.promisedDeliveryDate
      && changes.estimatedDeliveryDate === snapshot.estimatedDeliveryDate;
    if (unchanged) { onClose(); return; }
    const bad = problem();
    if (bad) { setError(bad); return; }
    setSaving(true);
    setError('');
    try {
      await onSave(changes);
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Could not save — check your connection.');
      setSaving(false);
    }
  };

  const totalRow = (label: string, value: string, strong = false) => (
    <div key={label} className={`flex justify-between gap-4 ${strong ? 'font-bold text-blk border-t border-g200 pt-1 text-[13px]' : 'text-g600'}`}>
      <span>{label}</span><span className="font-mono">{value}</span>
    </div>
  );

  return (
    // No close on a backdrop click: typed values would be lost.
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 max-md:p-0">
      <div role="dialog" aria-modal="true" aria-label="Edit Dispatch copy"
        className="bg-white rounded-[6px] shadow-2xl w-full max-w-5xl max-h-full flex flex-col border border-g200 animate-in fade-in zoom-in-95 duration-150 max-md:h-full max-md:rounded-none max-md:border-0">
        <div className="px-5 pt-4 pb-3 border-b border-g200 max-md:px-4">
          <h3 className="font-serif text-[18px] text-blk leading-snug">Edit Dispatch copy · {soNumber}</h3>
          <div className="mt-1.5 text-[11.5px] text-amber-700 font-medium max-md:text-[12.5px]">
            Changes Dispatch's copy only. The order in Orders is not changed. If you change the quantity or product, check the material again (Step 5).
          </div>
        </div>

        <fieldset disabled={saving} className="thick-scroll flex-1 min-h-0 overflow-y-auto border-0 m-0 px-5 py-3 flex flex-col gap-3 max-md:px-4">
          {drafts.map((d, idx) => {
            const line = items[idx];
            const packingNum = parseFloat(line.packing || '') || 0;
            const totalQty = packingNum > 0 && line.qty > 0 ? line.qty * packingNum : null;
            return (
              <div key={originals[idx].seq} className="border border-g200 rounded-[4px] p-3 bg-g100/30">
                <div className="font-mono text-[10px] font-bold text-red-mrt mb-2">LINE {originals[idx].seq}</div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                  <div>
                    <label className={labelCls}>Product Name</label>
                    <div className={boxCls}>
                      <ProductSelect className="w-full" value={d.item.desc} names={names} hsnMap={hintMap} strict
                        onChange={desc => patch(idx, x => ({ ...x, item: withProduct(x.item, desc) }))} />
                    </div>
                  </div>
                  <div>
                    <label className={labelCls}>Billing Name</label>
                    <div className={boxCls}>
                      <BillingNameInput value={d.item.billingName} onChange={v => patch(idx, x => ({ ...x, item: withBilling(x.item, v) }))} />
                    </div>
                  </div>
                  <div>
                    <label className={labelCls}>Packing Type</label>
                    <div className={boxCls}>
                      <PackingTypeSelect options={packingTypeOptions} value={d.item.packingType || ''}
                        onChange={v => patch(idx, x => ({ ...x, item: { ...x.item, packingType: v } }))} />
                    </div>
                  </div>
                </div>
                <div className="grid grid-cols-3 md:grid-cols-7 gap-2 mt-2">
                  <div>
                    <label className={labelCls}>No of Barrels</label>
                    <div className={boxCls}>
                      <input type="number" min={1} step={1} inputMode="numeric" value={d.qty} className={inputCls}
                        onChange={e => patch(idx, x => ({ ...x, qty: e.target.value }))} />
                    </div>
                  </div>
                  <div>
                    <label className={labelCls}>Packing</label>
                    <div className={boxCls}>
                      <input type="text" inputMode="decimal" value={d.packing} className={inputCls}
                        onChange={e => patch(idx, x => ({ ...x, packing: e.target.value }))} />
                    </div>
                  </div>
                  <div>
                    <label className={labelCls}>Unit Rate ({sign})</label>
                    {originals[idx].rateOverride ? (
                      <div className={`${readCls} text-red-mrt`}>{originals[idx].rateText || 'Regret'}</div>
                    ) : (
                      <div className={boxCls}>
                        <input type="number" min={0} step="any" inputMode="decimal" value={d.rate} className={inputCls}
                          onChange={e => patch(idx, x => ({ ...x, rate: e.target.value }))} />
                      </div>
                    )}
                  </div>
                  <div><div className={labelCls}>HSN</div><div className={readCls}>{line.hsn || '—'}</div></div>
                  <div><div className={labelCls}>Total Qty</div><div className={readCls}>{totalQty ?? '—'}</div></div>
                  <div><div className={labelCls}>GST %</div><div className={readCls}>{inr ? `${line.gst}%` : '—'}</div></div>
                  <div><div className={labelCls}>Amount</div><div className={`${readCls} font-bold text-blk`}>{money(line.total)}</div></div>
                </div>
              </div>
            );
          })}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            <div>
              <label className={labelCls}>Transporter</label>
              <div className={boxCls}>
                <input type="text" value={transporter} placeholder="Transporter name" className={inputCls}
                  onChange={e => { setTransporter(e.target.value); setError(''); }} />
              </div>
            </div>
            <div>
              <label className={labelCls}>Promised Delivery Date</label>
              <div className={boxCls}>
                <input type="date" value={promised} className={inputCls} onChange={e => { setPromised(e.target.value); setError(''); }} />
              </div>
            </div>
            <div>
              <label className={labelCls}>Estimated Delivery Date</label>
              <div className={boxCls}>
                <input type="date" value={estimated} className={inputCls} onChange={e => { setEstimated(e.target.value); setError(''); }} />
              </div>
            </div>
          </div>

          <div className="self-end w-full md:w-[320px] flex flex-col gap-1 text-[12px]">
            {totalRow('Sub-Total', money(totals.subTotal))}
            {totals.insurance > 0 && totalRow('Insurance', money(totals.insurance))}
            {totals.adjustmentLines.map(l => (
              <div key={l.id} className="flex justify-between gap-4 text-g600">
                <span>{l.label || '(unnamed)'}</span><span className="font-mono">{l.amount < 0 ? '−' : ''}{money(Math.abs(l.amount))}</span>
              </div>
            ))}
            {inr && totalRow('GST', money(totals.gstTotal))}
            {totalRow('Grand Total', money(totals.grandTotal), true)}
          </div>
        </fieldset>

        <div className="px-5 py-3 border-t border-g200 bg-g100/40 rounded-b-[6px] flex items-center justify-end gap-2 flex-wrap max-md:px-4">
          {error && <div role="alert" className="mr-auto text-[11.5px] text-red-mrt font-medium max-md:w-full">{error}</div>}
          <Button variant="secondary" onClick={onClose} disabled={saving} className="max-md:flex-1 max-md:h-11 max-md:justify-center">Cancel</Button>
          <Button variant="primary" onClick={save} disabled={saving} className="max-md:flex-1 max-md:h-11 max-md:justify-center">{saving ? 'Saving…' : 'Save'}</Button>
        </div>
      </div>
    </div>
  );
}
