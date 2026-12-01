import { BHIWANDI_STEPS, stepLabel } from '../lib/bhiwandiFlow';

// Bhiwandi step tiles (same look as the Dispatch Board tiles): Steps 1–9 +
// Done with counts. Click = show only that step, click again = clear.

export type TileKey = number | 'done';
export interface TileCount { count: number; late: number }

export function BhiwandiTiles({ counts, selected, onSelect }: {
  counts: Map<TileKey, TileCount>;
  selected: TileKey | null;
  onSelect: (key: TileKey | null) => void;
}) {
  const tiles: { key: TileKey; top: string; title: string }[] = [
    ...BHIWANDI_STEPS.map(s => ({ key: s.no as TileKey, top: stepLabel(s.no), title: s.short })),
    { key: 'done', top: 'DONE', title: `Last 30 days` },
  ];
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-[6px] shrink-0">
      {tiles.map(t => {
        const on = selected === t.key;
        const c = counts.get(t.key) || { count: 0, late: 0 };
        const full = t.key === 'done' ? 'Done (last 30 days)' : BHIWANDI_STEPS[(t.key as number) - 1].title;
        return (
          <button key={String(t.key)} type="button" onClick={() => onSelect(on ? null : t.key)} aria-pressed={on}
            title={on ? 'Click again to show all steps' : full}
            className={`text-left rounded-[6px] p-[7px_8px] min-w-0 border transition-colors ${on ? 'border-red-mrt bg-red-lt' : 'border-g200 bg-white hover:bg-g100'}`}>
            <div className="flex items-start justify-between gap-1">
              <span className="font-mono text-[12px] leading-none font-bold tracking-[0.3px] text-red-mrt">{t.top}</span>
              <span className={`text-[15px] font-bold leading-none ${c.count ? 'text-blk' : 'text-g400'}`}>{c.count}</span>
            </div>
            <div className="text-[11px] text-g700 truncate mt-[3px]">{t.title}</div>
            <div className={`text-[10px] mt-[1px] ${c.late ? 'text-[#9A0000] font-semibold' : 'text-g400'}`}>{c.late ? `${c.late} late` : '—'}</div>
          </button>
        );
      })}
    </div>
  );
}
