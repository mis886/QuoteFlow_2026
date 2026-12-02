import React from 'react';
import { formatINR } from '../lib/utils';
import type { OrderItem } from '../lib/types';

const thCls = 'font-mono text-[8px] tracking-[1px] uppercase text-g400 px-2.5 py-1.5 border-b border-g200';

// Expanded line-item table, shared by List → Delivered and the Dispatch drawer
// (moved here from Dispatch.tsx on 2026-10-13).
//   remaining — barrels still to dispatch per line (remainingByLine); adds a
//     "Remaining" column (the drawer, for a partial dispatch).
//   scroll — the table keeps its natural width and scrolls sideways inside a
//     narrow parent (the drawer) instead of squeezing its columns.
export function LineItemsPanel({ title, items, grand, remaining, scroll = false }: {
  title: string;
  items: OrderItem[];
  grand: number;
  remaining?: Map<number, number>;
  scroll?: boolean;
}) {
  const subTotal = items.reduce((s, i) => s + i.total, 0);
  const itemGst = items.reduce((s, i) => s + (i.total * i.gst / 100), 0);
  const table = (
    <table className={`w-full border-collapse text-[11.5px] m-0 mb-2 max-md:hidden ${scroll ? 'min-w-[880px]' : ''}`}>
      <thead className="bg-g100">
        <tr>
          <th className={`${thCls} text-left`}>#</th>
          <th className={`${thCls} text-left`}>Product Name</th>
          <th className={`${thCls} text-left`}>Billing Name</th>
          <th className={`${thCls} text-left`}>HSN Code</th>
          <th className={`${thCls} text-right`}>No of Barrels</th>
          {remaining && <th className={`${thCls} text-right`}>Remaining</th>}
          <th className={`${thCls} text-right`}>Packing</th>
          <th className={`${thCls} text-right`}>Total Qty</th>
          <th className={`${thCls} text-left`}>Packing Type</th>
          <th className={`${thCls} text-right`}>Unit Rate (₹)</th>
          <th className={`${thCls} text-right`}>GST%</th>
          <th className={`${thCls} text-right`}>Amount (₹)</th>
        </tr>
      </thead>
      <tbody>
        {items.map(i => {
          const packNum = parseFloat(i.packing || '');
          const totalQty = i.qty > 0 && packNum > 0 ? i.qty * packNum : null;
          const left = remaining?.get(i.seq) ?? 0;
          return (
            <tr key={i.seq}>
              <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-mono text-[10px] text-g400 w-6">{i.seq}</td>
              <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-medium">{i.desc}</td>
              <td className="px-2.5 py-1.5 border-b border-g100 text-blk">{i.billingName?.trim() || '—'}</td>
              <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-mono text-[10px]">{i.hsn || '—'}</td>
              <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-mono text-[11.5px] font-bold text-right">{i.qty}</td>
              {remaining && (
                <td className={`px-2.5 py-1.5 border-b border-g100 font-mono text-[11.5px] font-bold text-right ${left > 0 ? 'text-red-mrt' : 'text-g400'}`}>{left}</td>
              )}
              <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-mono text-[11px] text-right">{i.packing || '—'}</td>
              <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-mono text-[11.5px] font-bold text-right">{totalQty ?? '—'}</td>
              <td className="px-2.5 py-1.5 border-b border-g100 text-blk text-[11px] text-g600">{i.packingType || '—'}</td>
              <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-mono text-right">{formatINR(i.agreedRate)}</td>
              <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-mono text-right">{i.gst}%</td>
              <td className="px-2.5 py-1.5 border-b border-g100 text-blk font-mono font-bold text-right">{formatINR(i.total)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
  // Phones: one card per line (same fields as the table), table hidden.
  const cards = (
    <div className="md:hidden flex flex-col gap-2 mb-2">
      {items.map(i => {
        const packNum = parseFloat(i.packing || '');
        const totalQty = i.qty > 0 && packNum > 0 ? i.qty * packNum : null;
        const left = remaining?.get(i.seq) ?? 0;
        const cell = (label: string, value: React.ReactNode, cls = '') => (
          <div><div className="font-mono text-[10px] uppercase tracking-[1px] text-g400">{label}</div><div className={`text-[12.5px] text-blk break-words ${cls}`}>{value}</div></div>
        );
        return (
          <div key={i.seq} className="border border-g200 rounded-[4px] p-2.5 bg-white">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 text-[13.5px] font-semibold text-blk break-words"><span className="font-mono text-[11px] text-g400 mr-1.5">{i.seq}</span>{i.desc}</div>
              <div className="font-mono text-[13px] font-bold text-blk shrink-0">{formatINR(i.total)}</div>
            </div>
            {i.billingName?.trim() && <div className="text-[12px] text-g600 break-words">{i.billingName.trim()}</div>}
            <div className="grid grid-cols-3 gap-x-2 gap-y-1.5 mt-1.5">
              {cell('Barrels', i.qty, 'font-mono font-bold')}
              {remaining ? cell('Remaining', left, `font-mono font-bold ${left > 0 ? 'text-red-mrt' : 'text-g400'}`) : cell('Packing', i.packing || '—', 'font-mono')}
              {cell('Total Qty', totalQty ?? '—', 'font-mono font-bold')}
              {remaining && cell('Packing', i.packing || '—', 'font-mono')}
              {cell('Packing Type', i.packingType || '—')}
              {cell('Rate (₹)', formatINR(i.agreedRate), 'font-mono')}
              {cell('GST', `${i.gst}%`, 'font-mono')}
              {cell('HSN', i.hsn || '—', 'font-mono')}
            </div>
          </div>
        );
      })}
    </div>
  );
  return (
    <div className="p-[10px_16px]">
      <div className="font-mono text-[8px] font-bold tracking-[2px] uppercase text-sW mb-[7px] max-md:text-[10px]">{title}</div>
      {items.length === 0 ? (
        <div className="text-g400 text-[11.5px] py-2">No line items recorded.</div>
      ) : <>{cards}{scroll ? <div className="overflow-x-auto max-md:hidden">{table}</div> : table}</>}
      {items.length > 0 && (
        <div className={`flex justify-end pt-2 border-t border-g200 items-center max-md:flex-wrap max-md:gap-x-4 max-md:gap-y-1 ${scroll ? 'flex-wrap gap-x-5 gap-y-1' : 'gap-5'}`}>
          <span className="text-[12px] text-g600">Sub-Total: <strong className="text-blk font-bold font-mono">{formatINR(subTotal)}</strong></span>
          <span className="text-[12px] text-g600">GST: <strong className="text-blk font-bold font-mono">{formatINR(Math.round(itemGst))}</strong></span>
          <span className="text-[13px] text-red-mrt font-bold font-mono tracking-tight">Grand: {formatINR(Math.round(grand))}</span>
        </div>
      )}
    </div>
  );
}
