// 2026-12-21 (TKT-2026-034): Cancel Order / Close Balance Order in Dispatch.
//   CancelOrderDialog / CloseBalanceDialog — the popups behind the drawer's
//     buttons (reason required). The store re-checks everything in the
//     database (cancelCloseStateInDb) before writing.
//   CancelledOrdersTable / ClosedOrdersTable — Dispatch's "Cancelled Orders" /
//     "Closed Orders" pills: View (read-only order view) + Reopen (mis@ / shishir@).
import React, { useState } from 'react';
import type { DispatchEntry, Order, TeamMember } from '../lib/types';
import {
  CANCEL_REASONS, closedQtyOf, dispatchOrderView, dispatchedByLine, doerLabel, fmtIST, formatINR,
  maxItemGstRate, remainingByLine, resolveAdjustments,
} from '../lib/utils';
import { ConfirmDialog } from './ConfirmDialog';

const fmtWhen = (iso?: string) => iso ? fmtIST(new Date(iso), 'dd MMM yyyy, hh:mm a') : '—';
const labelCls = 'block font-mono text-[8.5px] font-bold uppercase tracking-[1.5px] text-g500 mb-1 max-md:text-[10.5px]';
const inputCls = 'w-full font-sans text-[12.5px] text-blk bg-white border border-g300 rounded-[3px] p-[6px_8px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt max-md:text-[16px] max-md:min-h-[44px]';

/** The order's grand total — same calculation as the Dispatch drawer. */
export function orderGrandTotal(order: Order): number {
  const o = dispatchOrderView(order);
  const subTotal = o.items.reduce((s, i) => s + (Number(i.total) || 0), 0);
  const itemGst = o.items.reduce((s, i) => s + ((Number(i.total) || 0) * (Number(i.gst) || 0) / 100), 0);
  return resolveAdjustments(o.adjustments, subTotal, itemGst, maxItemGstRate(o.items)).grand;
}

/** Per line: ordered (Dispatch copy) / dispatched (all entries) / closed. */
export function orderLineQty(order: Order, entries: DispatchEntry[]) {
  const dispatched = dispatchedByLine(order.id, entries);
  const remaining = remainingByLine(order, entries);
  return dispatchOrderView(order).items.map(i => ({
    seq: i.seq, desc: i.desc || `Line ${i.seq}`,
    ordered: Number(i.qty) || 0,
    dispatched: dispatched.get(i.seq) || 0,
    closed: closedQtyOf(order, i.seq),
    pending: remaining.get(i.seq) || 0,
  }));
}

const errorBox = (msg: string) => msg
  ? <div className="mt-2 text-[11.5px] font-semibold text-[#9A0000] bg-red-lt border border-red-mrt/30 rounded-[4px] px-2.5 py-2">{msg}</div>
  : null;

export function CancelOrderDialog({ order, busy, error, onConfirm, onCancel }: {
  order: Order; busy: boolean; error: string;
  onConfirm: (reason: string) => void; onCancel: () => void;
}) {
  const [pick, setPick] = useState<string>('');
  const [text, setText] = useState('');
  const [missing, setMissing] = useState('');
  const confirm = () => {
    if (!pick) { setMissing('Pick a reason.'); return; }
    if (pick === 'Other' && !text.trim()) { setMissing('Type the reason.'); return; }
    const reason = pick === 'Other' ? text.trim() : text.trim() ? `${pick} – ${text.trim()}` : pick;
    onConfirm(reason);
  };
  return (
    <ConfirmDialog title={`Cancel order ${order.soNumber || order.id} – ${order.cust}?`} confirmLabel="Cancel Order" cancelLabel="Back"
      busy={busy} onConfirm={confirm} onCancel={onCancel}>
      <div>The whole order is cancelled and leaves the Dispatch board. It shows under <b>Cancelled Orders</b> and can be reopened by mis@ / shishir@.</div>
      <div className="flex flex-col gap-3 mt-3">
        <div>
          <label className={labelCls}>Reason *</label>
          <select value={pick} onChange={e => { setPick(e.target.value); setMissing(''); }} className={inputCls}>
            <option value="">— Pick a reason —</option>
            {CANCEL_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
          </select>
        </div>
        <div>
          <label className={labelCls}>{pick === 'Other' ? 'Reason (required)' : 'Details (optional)'}</label>
          <textarea value={text} onChange={e => { setText(e.target.value); setMissing(''); }} rows={2} className={inputCls + ' resize-none'} />
        </div>
      </div>
      {errorBox(missing || error)}
    </ConfirmDialog>
  );
}

export function CloseBalanceDialog({ order, entries, busy, error, onConfirm, onCancel }: {
  order: Order; entries: DispatchEntry[]; busy: boolean; error: string;
  onConfirm: (reason: string) => void; onCancel: () => void;
}) {
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState('');
  const lines = orderLineQty(order, entries);
  const th = 'text-left font-mono text-[8.5px] font-bold uppercase tracking-[1px] text-g500 px-2 py-1.5 border-b border-g200';
  const td = 'px-2 py-1.5 border-b border-g100 text-[12px]';
  return (
    <ConfirmDialog title={`Close the balance of ${order.soNumber || order.id} – ${order.cust}?`} confirmLabel="Close Balance" cancelLabel="Back"
      busy={busy} onConfirm={() => { if (!reason.trim()) { setMissing('Enter the reason.'); return; } onConfirm(reason.trim()); }} onCancel={onCancel}>
      <div>Only the pending qty is closed. Dispatch entries already made are not changed and carry on to Step 11. The order becomes <b>Short Closed</b> once every entry is done.</div>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full border-collapse">
          <thead><tr><th className={th}>Product</th><th className={th + ' text-right'}>Ordered</th><th className={th + ' text-right'}>Dispatched</th><th className={th + ' text-right'}>Pending (will be closed)</th></tr></thead>
          <tbody>
            {lines.map(l => (
              <tr key={l.seq}>
                <td className={td}>{l.desc}</td>
                <td className={td + ' text-right font-mono'}>{l.ordered}</td>
                <td className={td + ' text-right font-mono'}>{l.dispatched}</td>
                <td className={td + ` text-right font-mono font-bold ${l.pending > 0 ? 'text-amber-700' : 'text-g400'}`}>{l.pending}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-3">
        <label className={labelCls}>Reason *</label>
        <textarea value={reason} onChange={e => { setReason(e.target.value); setMissing(''); }} rows={2} className={inputCls + ' resize-none'} />
      </div>
      {errorBox(missing || error)}
    </ConfirmDialog>
  );
}

// ── Cancelled Orders / Closed Orders tables ─────────────────────────────────
const TH = 'text-left font-mono text-[8.5px] font-bold uppercase tracking-[1.5px] text-g500 px-3 py-2 bg-g50 border-b border-g200 whitespace-nowrap max-md:text-[10px]';
const TD = 'px-3 py-2 border-b border-g100 text-[12px] text-blk align-top max-md:text-[13px]';

function Actions({ order, onView, onReopen }: { order: Order; onView: (o: Order) => void; onReopen?: (o: Order) => void }) {
  return (
    <div className="flex items-center gap-1.5 whitespace-nowrap">
      <button type="button" onClick={() => onView(order)}
        className="text-[11px] font-semibold rounded-[4px] px-2.5 py-[4px] border border-g300 bg-white text-blk hover:bg-g100 transition-colors max-md:h-10 max-md:px-3">View</button>
      {onReopen && (
        <button type="button" onClick={() => onReopen(order)}
          className="text-[11px] font-semibold rounded-[4px] px-2.5 py-[4px] border border-red-mrt/50 bg-white text-red-mrt hover:bg-red-lt transition-colors max-md:h-10 max-md:px-3">Reopen</button>
      )}
    </div>
  );
}

const Empty = ({ text }: { text: string }) => <div className="px-6 py-10 text-center text-[12.5px] text-g400">{text}</div>;

export function CancelledOrdersTable({ orders, roster, onView, onReopen }: {
  orders: Order[]; roster: TeamMember[]; onView: (o: Order) => void; onReopen?: (o: Order) => void;
}) {
  if (!orders.length) return <Empty text="No cancelled orders." />;
  return (
    <div className="flex-1 overflow-auto thick-scroll">
      <table className="w-full border-collapse min-w-[980px]">
        <thead><tr>
          {['SO No.', 'Order Ref', 'Customer', 'Items', 'Value', 'Reason', 'Cancelled By', 'Cancelled On', 'Actions'].map(h => <th key={h} className={TH}>{h}</th>)}
        </tr></thead>
        <tbody>
          {orders.map(o => {
            const v = dispatchOrderView(o);
            return (
              <tr key={o.id} className="hover:bg-g50">
                <td className={TD + ' font-mono text-[11px] font-bold text-red-mrt'}>{o.soNumber || '—'}</td>
                <td className={TD + ' font-mono text-[11px] font-bold text-sQ'}>{o.id}</td>
                <td className={TD + ' font-semibold'}>{o.cust}</td>
                <td className={TD}>{v.items.map(i => <div key={i.seq}>{i.desc || '—'} <span className="text-g500">× {i.qty}</span></div>)}</td>
                <td className={TD + ' font-mono whitespace-nowrap'}>{formatINR(Math.round(orderGrandTotal(o)))}</td>
                <td className={TD + ' max-w-[260px] break-words'}>{o.cancelReason || '—'}</td>
                <td className={TD}>{o.cancelledBy ? doerLabel(o.cancelledBy, roster) : '—'}</td>
                <td className={TD + ' whitespace-nowrap'}>{fmtWhen(o.cancelledAt)}</td>
                <td className={TD}><Actions order={o} onView={onView} onReopen={onReopen} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function ClosedOrdersTable({ orders, entries, roster, onView, onReopen }: {
  orders: Order[]; entries: DispatchEntry[]; roster: TeamMember[]; onView: (o: Order) => void; onReopen?: (o: Order) => void;
}) {
  if (!orders.length) return <Empty text="No closed orders." />;
  return (
    <div className="flex-1 overflow-auto thick-scroll">
      <table className="w-full border-collapse min-w-[1040px]">
        <thead><tr>
          {['SO No.', 'Order Ref', 'Customer', 'Ordered', 'Dispatched', 'Closed', 'Reason', 'Closed By', 'Closed On', 'Actions'].map(h => <th key={h} className={TH}>{h}</th>)}
        </tr></thead>
        <tbody>
          {orders.map(o => {
            const lines = orderLineQty(o, entries);
            const sum = (k: 'ordered' | 'dispatched' | 'closed') => lines.reduce((s, l) => s + l[k], 0);
            const perLine = lines.length > 1;
            return (
              <tr key={o.id} className="hover:bg-g50">
                <td className={TD + ' font-mono text-[11px] font-bold text-red-mrt'}>{o.soNumber || '—'}</td>
                <td className={TD + ' font-mono text-[11px] font-bold text-sQ'}>{o.id}<div className="font-sans text-[10.5px] font-normal text-g500 mt-0.5">{o.status}</div></td>
                <td className={TD + ' font-semibold'}>{o.cust}</td>
                {(['ordered', 'dispatched', 'closed'] as const).map(k => (
                  <td key={k} className={TD + ` font-mono ${k === 'closed' ? 'font-bold text-amber-700' : ''}`}>
                    {sum(k)}
                    {perLine && lines.map(l => <div key={l.seq} className="font-sans text-[10.5px] font-normal text-g500 whitespace-nowrap">{l.desc}: {l[k]}</div>)}
                  </td>
                ))}
                <td className={TD + ' max-w-[240px] break-words'}>{o.closeReason || '—'}</td>
                <td className={TD}>{o.closedBy ? doerLabel(o.closedBy, roster) : '—'}</td>
                <td className={TD + ' whitespace-nowrap'}>{fmtWhen(o.closedAt)}</td>
                <td className={TD}><Actions order={o} onView={onView} onReopen={onReopen} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function ReopenDialog({ order, busy, error, onConfirm, onCancel }: {
  order: Order; busy: boolean; error: string; onConfirm: () => void; onCancel: () => void;
}) {
  const cancelled = order.status === 'Order Cancelled' || !!order.cancelledAt;
  return (
    <ConfirmDialog title={`Reopen ${order.soNumber || order.id} – ${order.cust}?`} confirmLabel="Reopen" cancelLabel="Back"
      busy={busy} onConfirm={onConfirm} onCancel={onCancel}>
      {cancelled
        ? <div>The cancellation is cleared, the status goes back to <b>Order Confirmed</b> and the order returns to the Dispatch board at its own step.</div>
        : <div>The closed qty is cleared, so it is pending again{order.status === 'Short Closed' ? <> and the status goes back to <b>Order Confirmed</b></> : ''}. The order row returns to the Dispatch board for the pending barrels.</div>}
      {errorBox(error)}
    </ConfirmDialog>
  );
}
