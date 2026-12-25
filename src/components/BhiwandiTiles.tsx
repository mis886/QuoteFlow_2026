import { BHIWANDI_STEPS, type BhiwandiStepDef, stepLabel } from '../lib/bhiwandiFlow';

// Bhiwandi step tiles (same look as the Dispatch Board tiles): one tile per step +
// Done with counts. Click = show only that step, click again = clear.
// Used by Outward, Documentation and Inward — each flow numbers its own tiles (labelOf).

export type TileKey = number | 'done';
export interface TileCount { count: number; late: number }

export function BhiwandiTiles({ counts, selected, onSelect, steps = BHIWANDI_STEPS, labelOf = stepLabel }: {
  counts: Map<TileKey, TileCount>;
  /** Steps to show as tiles (Self Pickup tab leaves out Step 9). */
  steps?: BhiwandiStepDef[];
  /** A step's tile label ("S05") from its `no`. Default: the step's own number (Documentation, Inward).
   *  Outward passes its showNo(), because there the saved number ≠ the number people see. */
  labelOf?: (no: number) => string;
  selected: TileKey | null;
  onSelect: (key: TileKey | null) => void;
}) {
  const tiles: { key: TileKey; top: string; title: string }[] = [
    ...steps.map(s => ({ key: s.no as TileKey, top: labelOf(s.no), title: s.short })),
    { key: 'done', top: 'DONE', title: `Last 30 days` },
  ];
  return (
    // Phones: one sideways-scrolling row of tiles (only this row scrolls, not the page).
    <div className="grid grid-cols-[repeat(auto-fit,minmax(96px,1fr))] gap-[6px] shrink-0 max-md:flex max-md:overflow-x-auto max-md:-mx-4 max-md:px-4 max-md:pb-1 max-md:snap-x">
      {tiles.map(t => {
        const on = selected === t.key;
        const c = counts.get(t.key) || { count: 0, late: 0 };
        const full = t.key === 'done' ? 'Done (last 30 days)' : (steps.find(s => s.no === t.key)?.title ?? '');
        return (
          <button key={String(t.key)} type="button" onClick={() => onSelect(on ? null : t.key)} aria-pressed={on}
            title={on ? 'Click again to show all steps' : full}
            className={`text-left rounded-[6px] p-[7px_8px] min-w-0 border transition-colors max-md:w-[108px] max-md:shrink-0 max-md:snap-start max-md:p-[9px_10px] ${on ? 'border-red-mrt bg-red-lt' : 'border-g200 bg-white hover:bg-g100'}`}>
            <div className="flex items-start justify-between gap-1">
              <span className="font-mono text-[12px] leading-none font-bold tracking-[0.3px] text-red-mrt">{t.top}</span>
              <span className={`text-[15px] font-bold leading-none ${c.count ? 'text-blk' : 'text-g400'}`}>{c.count}</span>
            </div>
            <div className="text-[11px] text-g700 truncate mt-[3px] max-md:text-[12px]">{t.title}</div>
            <div className={`text-[10px] mt-[1px] max-md:text-[12px] ${c.late ? 'text-[#9A0000] font-semibold' : 'text-g400'}`}>{c.late ? `${c.late} late` : '—'}</div>
          </button>
        );
      })}
    </div>
  );
}
