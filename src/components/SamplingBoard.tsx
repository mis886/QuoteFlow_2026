import React, { useEffect, useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { fetchAllRows } from '../lib/fetchAll';
import { fmtIST } from '../lib/utils';
import {
  SAMPLING_STEPS, SAMPLING_DONE, SamplingCard, SamplingColumn, SamplingStepRecord, SamplingStepState,
  BOARD_TEST_MODE, TEST_CUSTOMER_NAME, buildSamplingCard, fmtDelay, isSampleOnBoard, mapSamplingStepFromDB, samplingColumnLabel, samplingStepDef,
} from '../lib/samplingFlow';

// Sampling FMS board (?view=board) — same look as the Dispatch Board's List:
// step tiles S01–S11 + Done (click to filter, click again to clear) and one
// row per sample. Only samples isSampleOnBoard() allows are shown (test mode:
// ZZ TEST CUSTOMER only). All rules live in samplingFlow.ts; this file only
// draws them. Phase 2: read-only — the drawer (step marking) comes in Phase 3.

/** The fields of a samples row the board needs (Sampling.tsx loads them). */
export interface BoardSample {
  id: string;
  sample_no?: string | null;
  cust: string;
  product_name: string;
  quantity: number;
  unit: string;
  created_at?: string | null;
  sample_products?: Array<{ product_name: string | null; quantity: number; unit: string; sort_order: number }> | null;
}

const sampleNoOf = (s: BoardSample) => s.sample_no?.trim() || s.id;

/** "Pine Oil 85 × 1 L", one per product (legacy single-product row as fallback). */
function productLines(s: BoardSample): string[] {
  const ps = [...(s.sample_products || [])].sort((a, b) => a.sort_order - b.sort_order);
  const list = ps.length ? ps.map(p => ({ name: p.product_name || '', qty: p.quantity, unit: p.unit }))
    : [{ name: s.product_name || '', qty: s.quantity, unit: s.unit }];
  return list.map(p => `${p.name || '—'}${p.qty > 0 ? ` × ${p.qty} ${p.unit}` : ''}`);
}

const fmtStamp = (iso?: string | null) => iso ? fmtIST(new Date(iso), 'dd MMM yyyy, hh:mm a') : '—';

const DOT_CLS: Record<SamplingStepState | 'late', string> = {
  done: 'bg-[#107E3E]',
  current: 'bg-[#2563EB] ring-[3px] ring-[#2563EB]/30',
  late: 'bg-[#BB0000] ring-[3px] ring-[#BB0000]/30',
  upcoming: 'bg-g300',
};
const DOT_WORD: Record<SamplingStepState | 'late', string> = { done: 'Done', current: 'Now', late: 'Now · late', upcoming: 'Waiting' };
const dotKind = (state: SamplingStepState, late: boolean): SamplingStepState | 'late' => state === 'current' && late ? 'late' : state;

function Dots({ card, size = 9 }: { card: SamplingCard; size?: number }) {
  return (
    <div className="flex items-center justify-center gap-[2px]">
      {card.rows.map(r => {
        const k = dotKind(r.state, r.late);
        return <span key={r.def.no} title={`${r.def.code} · ${r.def.what} · ${DOT_WORD[k]}`}
          style={{ width: size, height: size }} className={`rounded-full shrink-0 box-border ${DOT_CLS[k]}`} />;
      })}
    </div>
  );
}

/** Time Delay of the current step (Now − Planned), red when late; Done → green "Done". */
function DelayCell({ card }: { card: SamplingCard }) {
  if (card.column === SAMPLING_DONE) return <span className="text-[11.5px] font-semibold text-[#0B5C2A]">Done</span>;
  const d = card.current?.delayMs;
  if (d === undefined) return <span className="text-g400 text-[11px]">—</span>;
  return <span className={`font-mono text-[12px] ${card.late ? 'text-[#9A0000] font-bold' : 'text-g700'}`}>{fmtDelay(d)}</span>;
}

function StepCell({ card }: { card: SamplingCard }) {
  const title = card.column === SAMPLING_DONE ? 'All steps done' : samplingStepDef(card.column).what;
  return (
    <div className="flex flex-col items-center gap-[2px] min-w-0">
      <span className="font-mono text-[9.5px] font-bold tracking-[1px] text-g500">{samplingColumnLabel(card.column)}</span>
      <span className="text-[13px] text-blk truncate max-w-full" title={title}>{title}</span>
    </div>
  );
}

// Sample No 120 · Timestamp 150 · Customer · Product 280 · Current step 190 · Progress 150 · Time Delay 110
const GRID = 'grid grid-cols-[minmax(120px,120fr)_minmax(150px,150fr)_minmax(280px,280fr)_minmax(190px,190fr)_minmax(150px,150fr)_minmax(110px,110fr)] gap-x-1 px-3 text-center';
const GRID_MIN_W = 'min-w-[1040px]';

export function SamplingBoard({ samples, loading, onOpen }: {
  samples: BoardSample[];
  loading: boolean;
  /** Phase 3: open the drawer for this sample. */
  onOpen?: (sample: BoardSample, card: SamplingCard) => void;
}) {
  // Time Delay is hh:mm:ss, so the clock ticks every second.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);

  // sampling_steps — loaded on open and every minute, so marks made by
  // someone else show up without a page reload.
  const [records, setRecords] = useState<SamplingStepRecord[]>([]);
  const [stepsError, setStepsError] = useState('');
  useEffect(() => {
    let live = true;
    const load = () => fetchAllRows(() => supabase.from('sampling_steps').select('*').order('id')).then(({ data, error }) => {
      if (!live) return;
      if (error) { setStepsError(error.message || 'Could not load the steps'); return; }
      setStepsError('');
      setRecords((data || []).map(mapSamplingStepFromDB));
    });
    load();
    const t = setInterval(load, 60000);
    return () => { live = false; clearInterval(t); };
  }, []);

  const [stepFilter, setStepFilter] = useState<SamplingColumn | 'all'>('all');

  // Newest sample first, like the Sampling list.
  const onBoard = useMemo(() => samples.filter(isSampleOnBoard)
    .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || '')), [samples]);
  const cards = onBoard.map(s => ({ sample: s, card: buildSamplingCard(s, records, now) }));

  const tiles = [...SAMPLING_STEPS.map(s => s.no as SamplingColumn), SAMPLING_DONE].map(col => {
    const list = cards.filter(c => c.card.column === col);
    return {
      col,
      top: samplingColumnLabel(col),
      title: col === SAMPLING_DONE ? 'All steps done' : samplingStepDef(col).what,
      count: list.length,
      delayed: list.filter(c => c.card.late).length,
    };
  });
  const shown = stepFilter === 'all' ? cards : cards.filter(c => c.card.column === stepFilter);
  const open = (c: typeof cards[number]) => onOpen?.(c.sample, c.card);

  return (
    <div className="flex-1 min-h-0 flex flex-col px-6 pb-5 pt-[14px] gap-3 max-md:flex-none max-md:px-4">
      {BOARD_TEST_MODE && (
        <div className="text-[11.5px] text-amber-800 bg-amber-50 border border-amber-200 rounded-[4px] px-3 py-1.5 max-md:text-[12.5px]">
          Test mode — the board shows only <b>{TEST_CUSTOMER_NAME}</b> samples.
        </div>
      )}
      {stepsError && (
        <div className="text-[11.5px] text-red-700 bg-red-50 border border-red-200 rounded-[4px] px-3 py-1.5">Could not load the steps: {stepsError}</div>
      )}

      {/* Step tiles — click to show only that step, click again to show all */}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(96px,1fr))] gap-[6px] shrink-0 max-md:flex max-md:overflow-x-auto max-md:-mx-4 max-md:px-4 max-md:pb-1 max-md:snap-x">
        {tiles.map(t => {
          const on = stepFilter === t.col;
          return (
            <button key={t.col} type="button" onClick={() => setStepFilter(on ? 'all' : t.col)} aria-pressed={on}
              title={on ? 'Click again to show all steps' : t.title}
              className={`text-left rounded-[6px] p-[7px_8px] min-w-0 border transition-colors max-md:w-[118px] max-md:shrink-0 max-md:snap-start max-md:p-[9px_10px] ${on ? 'border-red-mrt bg-red-lt' : 'border-g200 bg-white hover:bg-g100'}`}>
              <div className="flex items-start justify-between gap-1">
                <span className="font-mono text-[12px] leading-none font-bold tracking-[0.3px] text-red-mrt">{t.top}</span>
                <span className={`text-[15px] font-bold leading-none ${t.count ? 'text-blk' : 'text-g400'}`}>{t.count}</span>
              </div>
              <div className="text-[11px] text-g700 truncate mt-[3px] max-md:text-[12px]">{t.title}</div>
              <div className={`text-[10px] mt-[1px] max-md:text-[12px] ${t.delayed ? 'text-[#9A0000] font-semibold' : 'text-g400'}`}>{t.delayed ? `${t.delayed} delayed` : '—'}</div>
            </button>
          );
        })}
      </div>

      {/* Phones: one card per sample */}
      <div className="md:hidden flex flex-col gap-2">
        {loading ? (
          <div className="flex items-center justify-center gap-2 text-g400 p-8"><Loader2 size={16} className="animate-spin" /><span className="text-[13px]">Loading samples...</span></div>
        ) : shown.length === 0 ? (
          <div className="bg-white border border-g200 rounded-[6px] text-center text-[13px] text-g400 py-10 px-4">No samples here.</div>
        ) : shown.map(c => (
          <button key={c.sample.id} type="button" onClick={() => open(c)}
            className="w-full text-left bg-white border border-g200 rounded-[6px] p-3 flex flex-col gap-2 active:bg-g100">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-mono text-[13px] font-bold text-red-mrt">{sampleNoOf(c.sample)}</div>
                <div className="text-[12px] text-g500">{fmtStamp(c.sample.created_at)}</div>
              </div>
              <DelayCell card={c.card} />
            </div>
            <div>
              <div className="text-[14px] font-semibold text-blk break-words">{c.sample.cust}</div>
              {productLines(c.sample).map((l, i) => <div key={i} className="text-[13px] text-g600 break-words">{l}</div>)}
            </div>
            <div className="flex items-center justify-between gap-2">
              <div className="text-[13px] text-blk min-w-0"><span className="font-mono text-[11px] font-bold text-g500 mr-1.5">{samplingColumnLabel(c.card.column)}</span>
                {c.card.column === SAMPLING_DONE ? 'All steps done' : samplingStepDef(c.card.column).what}</div>
              <Dots card={c.card} size={8} />
            </div>
          </button>
        ))}
      </div>

      {/* Desktop list */}
      <div className="thick-scroll flex-1 min-h-0 bg-white border border-g200 rounded-[6px] overflow-auto max-md:hidden">
        <div className={GRID_MIN_W}>
          <div className={`sticky top-0 z-[1] ${GRID} items-center py-[9px] bg-g100 border-b border-g200 font-mono text-[9.5px] font-bold tracking-[1.5px] uppercase text-g500`}>
            <div>Sample No</div><div>Timestamp</div><div>Customer · Product</div><div>Current step</div><div>Progress</div><div>Time Delay</div>
          </div>
          {loading ? (
            <div className="flex items-center justify-center gap-2 text-g400 py-12"><Loader2 size={16} className="animate-spin" /><span className="text-[13px]">Loading samples...</span></div>
          ) : shown.length === 0 ? (
            <div className="text-center text-[12px] text-g400 py-12">No samples here.</div>
          ) : shown.map(c => (
            <div key={c.sample.id} role="button" tabIndex={0} onClick={() => open(c)}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(c); } }}
              className={`${GRID} items-center py-[10px] border-b border-g200 last:border-b-0 hover:bg-g100 focus:bg-g100 focus:outline-none ${onOpen ? 'cursor-pointer' : ''} transition-colors`}>
              <div className="font-mono text-[12px] font-bold text-red-mrt truncate" title={sampleNoOf(c.sample)}>{sampleNoOf(c.sample)}</div>
              <div className="font-mono text-[11.5px] text-g700 whitespace-nowrap">{fmtStamp(c.sample.created_at)}</div>
              <div className="flex flex-col items-center gap-[2px] min-w-0">
                <span className="text-[13.5px] font-semibold text-blk leading-snug line-clamp-2 break-words max-w-full" title={c.sample.cust}>{c.sample.cust || '—'}</span>
                {productLines(c.sample).map((l, i) => <span key={i} className="text-[12px] text-g600 truncate max-w-full" title={l}>{l}</span>)}
              </div>
              <StepCell card={c.card} />
              <Dots card={c.card} />
              <div><DelayCell card={c.card} /></div>
            </div>
          ))}
        </div>
      </div>

      {/* Dot legend */}
      <div className="flex flex-wrap items-center gap-4 text-[11px] text-g600 shrink-0 max-md:text-[12px] max-md:gap-x-3">
        <span className="font-mono text-[9.5px] font-bold tracking-[1.5px] uppercase text-g500">Progress dots</span>
        {(['done', 'current', 'late', 'upcoming'] as const).map(k => (
          <span key={k} className="inline-flex items-center gap-1.5"><span className={`w-[9px] h-[9px] rounded-full box-border ${DOT_CLS[k]}`} />{DOT_WORD[k]}</span>
        ))}
        <span className="ml-auto text-g500">{shown.length} shown</span>
      </div>
    </div>
  );
}
