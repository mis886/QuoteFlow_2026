import { Pause } from 'lucide-react';
import { fmtIST } from '../lib/utils';
import { fmtDuration } from '../lib/dispatchFlow';
import { BhiwandiDO, DoFlow, StepState, TimeState, stepLabel } from '../lib/bhiwandiFlow';

// Bhiwandi list: one row per DO (same look as the Dispatch Board list). On a
// phone each row stacks into a small card; from md up it is a grid row.

export interface BhiwandiItem { d: BhiwandiDO; flow: DoFlow; time: TimeState }

export const fmtWhen = (iso?: string | null) =>
  iso ? `${fmtIST(new Date(iso), 'dd MMM')}, ${fmtIST(new Date(iso), 'hh:mm a').replace(/^0/, '')}` : '—';
const fmtDate = (d?: string) => (d ? fmtIST(new Date(d), 'dd MMM yy') : '—');
// Some DOs are saved without a DO date (stock_movements.do_date empty, e.g. S-0013) → show the email date instead.
const doDateOf = (d: BhiwandiDO) => fmtDate(d.doDate || d.emailSentAt);

const BAR_CLS: Record<TimeState, string> = {
  on_time: 'bg-[#E8F5E9] text-[#0B5C2A]',
  due_soon: 'bg-[#FFF8D6] text-[#7A5A00]',
  late: 'bg-[#FFEBEE] text-[#9A0000]',
  hold: 'bg-[#EFEDEA] text-[#333]',
  done: 'bg-[#E8F5E9] text-[#0B5C2A]',
  none: 'bg-g100 text-g500',
};
const BAR_DOT: Partial<Record<TimeState, string>> = {
  on_time: 'bg-[#107E3E]', due_soon: 'bg-[#D4A300]', late: 'bg-[#BB0000]', done: 'bg-[#107E3E]',
};

export function BhiwandiTimeBar({ item, now }: { item: BhiwandiItem; now: number }) {
  const { flow, time, d } = item;
  let text: string;
  if (d.deleted) text = 'DO deleted';
  else if (time === 'hold') text = 'On hold · stock not available';
  else if (time === 'done') text = `Done ${fmtWhen(flow.doneAt)}`;
  else if (!flow.plannedAt) text = 'No start time';
  else if (time === 'late') text = `Late by ${fmtDuration(now - new Date(flow.plannedAt).getTime())}`;
  else if (time === 'due_soon') text = `Due in ${fmtDuration(new Date(flow.plannedAt).getTime() - now)}`;
  else text = `Due ${fmtWhen(flow.plannedAt)}`;
  const cls = d.deleted ? BAR_CLS.none : BAR_CLS[time];
  return (
    <div className={`inline-flex items-center gap-1.5 rounded-[4px] px-2 py-[4px] text-[11px] font-medium ${cls}`}>
      {time === 'hold' && !d.deleted ? <Pause size={10} className="shrink-0" />
        : <span className={`w-[6px] h-[6px] rounded-full shrink-0 ${(!d.deleted && BAR_DOT[time]) || 'bg-g400'}`} />}
      <span className="leading-snug">{text}</span>
    </div>
  );
}

const DOT_CLS: Record<StepState, string> = {
  done: 'bg-[#107E3E]',
  no: 'bg-[#E9730C]',
  not_ok: 'bg-[#E9730C]',
  current: 'bg-[#2563EB] ring-[3px] ring-[#2563EB]/30',
  hold: 'bg-[#E9730C] ring-[3px] ring-[#E9730C]/30',
  skipped: 'border-[1.5px] border-dashed border-g400 bg-transparent',
  upcoming: 'bg-g300',
};
const DOT_WORD: Record<StepState, string> = {
  done: 'Done', no: 'No', not_ok: 'Not OK', current: 'Now', hold: 'On hold', skipped: 'Skipped', upcoming: 'Waiting',
};

export function ProgressDots({ flow }: { flow: DoFlow }) {
  return (
    <div className="flex items-center gap-[3px]">
      {flow.steps.map(s => (
        <span key={s.def.no} title={`Step ${s.def.no} · ${s.def.title} · ${DOT_WORD[s.state]}`}
          className={`w-[9px] h-[9px] rounded-full shrink-0 box-border ${DOT_CLS[s.state]}`} />
      ))}
    </div>
  );
}

export function currentStepText(flow: DoFlow): { top: string; title: string } {
  if (flow.state === 'done') return { top: 'DONE', title: 'All steps done' };
  if (flow.state === 'hold') return { top: 'HOLD', title: 'Stock not available' };
  const s = flow.steps[flow.current! - 1].def;
  return { top: stepLabel(s.no), title: s.title };
}

// 2026-12-02: Sr No 36 · DO No. 84 · DO Date 76 · Lot No 84 · Product / Party / Transporter / Step
// share the free width · Time 150. Minimum ≈ 1036px with gaps, so it fits a 1366px laptop with the
// sidebar open (no sideways scroll); long party names wrap to 2 lines instead of widening the table.
const GRID = 'md:grid md:grid-cols-[36px_84px_76px_84px_minmax(120px,1.2fr)_minmax(120px,1.2fr)_minmax(100px,1fr)_minmax(170px,1.2fr)_150px] md:gap-x-3 md:items-center';

export function BhiwandiList({ items, now, onOpen }: { items: BhiwandiItem[]; now: number; onOpen: (key: string) => void }) {
  return (
    <div className="thick-scroll flex-1 min-h-0 bg-white border border-g200 rounded-[6px] overflow-auto">
      <div className={`hidden ${GRID} sticky top-0 z-[1] px-3 py-[9px] bg-g100 border-b border-g200 font-mono text-[9.5px] font-bold tracking-[1.5px] uppercase text-g500`}>
        <div>Sr No</div><div>DO Number</div><div>DO Date</div><div>Lot No</div><div>Product Name</div><div>Party Name</div><div>Transporter Name</div><div>Current step</div><div>Time</div>
      </div>
      {items.length === 0 && <div className="text-center text-[12px] text-g400 py-12">No DOs here. Try another pill or tile, or clear the search.</div>}
      {items.map((it, i) => {
        const { d, flow } = it;
        const cur = currentStepText(flow);
        // One entry per DO line, in DO line order — Lot No and Product Name line up row for row.
        const lots = d.lines.map(l => l.lot || '—');
        const products = d.lines.map(l => l.product || '—');
        return (
          <div key={d.key} role="button" tabIndex={0} onClick={() => onOpen(d.key)}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(d.key); } }}
            className={`${GRID} flex flex-col gap-1.5 px-3 py-[10px] border-b border-g200 last:border-b-0 hover:bg-g100 focus:bg-g100 focus:outline-none cursor-pointer transition-colors ${d.deleted ? 'opacity-50' : ''}`}>
            {/* Sr No — on-screen count of the rows shown (restarts at 1 with every pill / filter / search). */}
            <div className="hidden md:block font-mono text-[11.5px] text-g500">{i + 1}</div>
            <div className="flex items-baseline justify-between gap-2 md:block min-w-0">
              <span className="font-mono text-[12.5px] font-bold text-red-mrt"><span className="md:hidden text-g500 font-normal">{i + 1}. </span>{d.doNumber}</span>
              {d.deleted && <span className="md:block text-[10px] font-semibold text-g500">DO deleted</span>}
              <span className="md:hidden font-mono text-[11px] text-g500">{doDateOf(d)}</span>
            </div>
            <div className="hidden md:block font-mono text-[11.5px] text-g700">{doDateOf(d)}</div>
            {/* Lot No + Product Name: one line per DO line, same order (separate columns from md up). */}
            <div className="hidden md:block min-w-0 font-mono text-[11.5px] text-g700">
              {lots.length === 0 ? '—' : lots.map((l, k) => <div key={k} className="truncate leading-[18px]" title={l}>{l}</div>)}
            </div>
            <div className="hidden md:block min-w-0 text-[12px] text-g700">
              {products.length === 0 ? '—' : products.map((p, k) => <div key={k} className="truncate leading-[18px]" title={p}>{p}</div>)}
            </div>
            {/* Phone: product · lot pairs together (no room for two columns). */}
            <div className="md:hidden min-w-0 text-[12px] text-g700">
              {d.lines.length === 0 ? '—' : d.lines.map((l, k) => <div key={k} className="truncate">{products[k]} · <span className="font-mono text-[11px]">{lots[k]}</span></div>)}
            </div>
            {/* Party Name — same style as Product / Transporter; long names wrap to 2 lines. */}
            <div className="min-w-0 text-[12px] text-g700 leading-snug line-clamp-2 break-words" title={d.party && d.party !== '—' ? d.party : undefined}>
              <span className="md:hidden text-g500">Party: </span>{d.party?.trim() || '—'}
            </div>
            <div className="min-w-0 text-[12px] text-g700 truncate" title={d.transporter || undefined}>
              <span className="md:hidden text-g500">Transporter: </span>{d.transporter || '—'}
            </div>
            <div className="min-w-0 flex md:flex-col items-center md:items-start gap-2 md:gap-1">
              <div className="min-w-0 flex items-baseline gap-1.5">
                <span className="font-mono text-[9.5px] font-bold tracking-[1px] text-g500 shrink-0">{cur.top}</span>
                <span className="text-[12px] text-blk truncate" title={cur.title}>{cur.title}</span>
              </div>
              <ProgressDots flow={flow} />
            </div>
            <div><BhiwandiTimeBar item={it} now={now} /></div>
          </div>
        );
      })}
    </div>
  );
}
