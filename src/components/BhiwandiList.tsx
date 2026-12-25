import React from 'react';
import { createPortal } from 'react-dom';
import { Pause } from 'lucide-react';
import { fmtIST } from '../lib/utils';
import { fmtDuration } from '../lib/dispatchFlow';
import { BhiwandiDO, DoFlow, StepState, TimeState, showNo, stepLabel } from '../lib/bhiwandiFlow';
import { invoiceLinks, type DoLinkInfo } from '../lib/bhiwandiDispatchLink';
import { openOutwardDoPdf } from '../lib/outwardDoView';
import { useAppStore } from '../store';

// Bhiwandi list: one row per DO (same look as the Dispatch Board list). On a
// phone each row stacks into a small card; from md up it is a grid row.

// 2026-12-19: `link` = SO no. / invoice / LR (loadDoLinkInfo, loaded after the list; undefined until then).
export interface BhiwandiItem { d: BhiwandiDO; flow: DoFlow; time: TimeState; link?: DoLinkInfo }

// ── SO / Invoice / LR cells (list + drawer header) ──────────────────────────
// 2026-12-19: no file icons — the number itself is the link (opens in a new tab).
// Every click / key here stops at the link, so the row never opens the drawer.
type LinkFile = { url: string; name: string };
const LINK_CLS = 'font-mono break-all underline underline-offset-2 text-[#0A5CAD] hover:text-blk cursor-pointer';
const stop = (e: React.SyntheticEvent) => e.stopPropagation();

/** One number: plain text (no file), a link (one file) or a link with a small file menu (2+ files). */
export function FileLink({ label, files, mono = true }: { label: string; files: LinkFile[]; mono?: boolean }) {
  const [menu, setMenu] = React.useState<{ top: number; left: number } | null>(null);
  const btnRef = React.useRef<HTMLButtonElement>(null);
  const menuRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e.type === 'keydown' && (e as KeyboardEvent).key !== 'Escape') return;
      if (e.type === 'mousedown' && (menuRef.current?.contains(e.target as Node) || btnRef.current?.contains(e.target as Node))) return;
      setMenu(null);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [menu]);

  const cls = mono ? LINK_CLS : LINK_CLS.replace('font-mono ', '');
  if (!files.length) return <span className={mono ? 'font-mono break-all' : ''}>{label}</span>;
  if (files.length === 1) {
    return (
      <a href={files[0].url} target="_blank" rel="noreferrer" title={`Open ${files[0].name}`}
        onClick={stop} onKeyDown={stop} className={cls}>{label}</a>
    );
  }
  return (
    <>
      <button ref={btnRef} type="button" title={`${files.length} files`} aria-haspopup="menu" aria-expanded={!!menu}
        onClick={e => {
          e.stopPropagation();
          if (menu) { setMenu(null); return; }
          const r = e.currentTarget.getBoundingClientRect();
          const width = 260;
          setMenu({ top: r.bottom + 4, left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)) });
        }}
        onKeyDown={stop} className={`${cls} text-left`}>{label}</button>
      {menu && createPortal(
        <div ref={menuRef} role="menu" onClick={stop} onMouseDown={stop}
          style={{ position: 'fixed', top: menu.top, left: menu.left, width: 260 }}
          className="z-[1000] bg-white border border-g200 rounded-[6px] shadow-[0_6px_20px_rgba(0,0,0,0.12)] py-1">
          {files.map((f, k) => (
            <a key={k} role="menuitem" href={f.url} target="_blank" rel="noreferrer" onClick={() => setTimeout(() => setMenu(null), 0)}
              className="block px-3 py-2 text-[12px] text-[#0A5CAD] hover:bg-g100 hover:text-blk underline underline-offset-2 break-words">
              {f.name}
            </a>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}

/**
 * 2026-12-19: the red DO number opens the DO itself in a new tab: the Outward form
 * Stock Movements' Edit opens (same route + ?movementId=), read-only (&view=1). bhiwandi@ (Bhiwandi-only,
 * can't open that page) gets the DO's PDF instead, view-only. A deleted DO stays plain
 * text. The click never reaches the row, so it doesn't open the drawer.
 */
export function DoNumberLink({ d, className }: { d: BhiwandiDO; className: string }) {
  const { isBhiwandiOnly, data } = useAppStore();
  if (d.deleted || !d.movementId) return <span className={className} title="DO deleted">{d.doNumber}</span>;
  const cls = `${className} underline-offset-2 hover:underline cursor-pointer`;
  if (isBhiwandiOnly) {
    return (
      <a href="#" title={`Open DO ${d.doNumber} (PDF)`} onKeyDown={stop} className={cls}
        onClick={e => {
          e.preventDefault();
          e.stopPropagation();
          void openOutwardDoPdf(d.doNumber, { customers: data.customers, settings: data.settings, signatories: data.signatories, units: data.units });
        }}>{d.doNumber}</a>
    );
  }
  return (
    <a href={`/stock-movements/new-outward?movementId=${encodeURIComponent(d.movementId)}&view=1`} target="_blank" rel="noreferrer"
      title={`Open DO ${d.doNumber}`} onClick={stop} onKeyDown={stop} className={cls}>{d.doNumber}</a>
  );
}

const dash = <span className="text-g400">—</span>;
export const SoValue = ({ link }: { link?: DoLinkInfo }) => link?.soNumber ? <span className="font-mono">{link.soNumber}</span> : dash;
/** "0941, W1751" → two links, each opening its own file (invoiceLinks). */
export const InvoiceValue = ({ link }: { link?: DoLinkInfo }) => {
  const files = link?.invoiceFiles || [];
  const parts = invoiceLinks(link?.invoiceNumber, files);
  if (!parts.length) return files.length ? <FileLink label="View invoice" files={files} mono={false} /> : dash;
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-1 min-w-0">
      {parts.map((p, k) => (
        <span key={k}><FileLink label={p.label} files={p.files} />{k < parts.length - 1 && ','}</span>
      ))}
    </span>
  );
};
export const LrValue = ({ link }: { link?: DoLinkInfo }) => {
  if (link?.lr === 'na') return <span className="text-g500">N/A</span>;
  const lr = link?.lr;
  if (!lr || (!lr.lrNumber && !lr.fileUrl)) return dash;
  const files = lr.fileUrl ? [{ url: lr.fileUrl, name: 'LR copy' }] : [];
  // Old DOs (before fd05e8b) have an LR file but no LR number.
  return lr.lrNumber ? <FileLink label={lr.lrNumber} files={files} /> : <FileLink label="View LR" files={files} mono={false} />;
};

export const fmtWhen = (iso?: string | null) =>
  iso ? `${fmtIST(new Date(iso), 'dd MMM')}, ${fmtIST(new Date(iso), 'hh:mm a').replace(/^0/, '')}` : '—';
/**
 * "Done by Kiran More · 21 Dec, 4:05 pm" (+ " · reason") under a step in the Outward and
 * Documentation drawers. `who` = whoName() (src/lib/bhiwandiWho.ts); without
 * a saved name it reads "Done · <time>".
 */
export function WhoLine({ word, who, at, reason, tone = 'muted' }: { word: string; who?: string; at?: string | null; reason?: string | null; tone?: 'muted' | 'warn' }) {
  return (
    <div className={`text-[10.5px] mt-0.5 max-md:text-[12px] break-words ${tone === 'warn' ? 'text-[#B45309]' : 'text-g500'}`}>
      {word}{who ? <> by <span className="font-semibold text-g700">{who}</span></> : null} · {fmtWhen(at)}
      {reason ? <> · <span className="text-g700">“{reason}”</span></> : null}
    </div>
  );
}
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
    <div className={`inline-flex items-center gap-1.5 rounded-[4px] px-2 py-[4px] text-[11px] font-medium max-md:text-[12px] ${cls}`}>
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
    <div className="flex items-center gap-[2px]">
      {flow.steps.map(s => (
        <span key={s.def.no} title={`Step ${showNo(s.def.no)} · ${s.def.title} · ${DOT_WORD[s.state]}`}
          className={`w-[9px] h-[9px] rounded-full shrink-0 box-border ${DOT_CLS[s.state]}`} />
      ))}
    </div>
  );
}

export function currentStepText(flow: DoFlow): { top: string; title: string } {
  if (flow.state === 'done') return { top: 'DONE', title: 'All steps done' };
  if (flow.state === 'hold') return { top: 'HOLD', title: 'Stock not available' };
  const s = flow.steps.find(x => x.def.no === flow.current)!.def;
  return { top: stepLabel(showNo(s.no)), title: s.title };
}

// 2026-12-02: content-sized columns. Each one grows up to its target width (Sr No 50 · DO Number 90 ·
// DO Date 90 · Lot No 90 · Product 180 · Party 200 · Transporter 160 · Time 130) and Current Step
// takes what is left. On a smaller laptop they shrink to their minimums (≈1020px with the 10px gaps),
// so a 1366px screen with the sidebar open never scrolls sideways. Header and rows use this same
// GRID + px-3, so every header sits exactly over its column. Long names wrap, never "…".
// 2026-12-19: + SO Number (after DO Number), Invoice No and LR (after Transporter); Product /
// Party / Transporter / Current step minimums trimmed so it still fits a laptop screen.
// 2026-12-19: Sr No column removed, SO Number moved first. Its width went to Current step (min 160px,
// enough for the 14 progress dots), and the step title now cuts off with "…" inside its own column.
const GRID = 'md:grid md:grid-cols-[minmax(72px,100px)_minmax(72px,90px)_minmax(68px,90px)_minmax(64px,90px)_minmax(110px,180px)_minmax(110px,200px)_minmax(90px,160px)_minmax(76px,110px)_minmax(64px,100px)_minmax(160px,1fr)_minmax(110px,130px)] md:gap-x-[10px] md:items-center';

export function BhiwandiList({ items, now, onOpen }: { items: BhiwandiItem[]; now: number; onOpen: (key: string) => void }) {
  return (
    // Phones: no inner scroller — the list grows and the page scrolls (max-md:overflow-visible).
    <div className="thick-scroll flex-1 min-h-0 bg-white border border-g200 rounded-[6px] overflow-auto max-md:overflow-visible max-md:flex-none">
      <div className={`hidden ${GRID} sticky top-0 z-[1] px-3 py-[9px] bg-g100 border-b border-g200 font-mono text-[9.5px] font-bold tracking-[1.5px] uppercase text-g500`}>
        <div>SO Number</div><div>DO Number</div><div>DO Date</div><div>Lot No</div><div>Product Name</div><div>Party Name</div><div>Transporter Name</div><div>Invoice No</div><div>LR</div><div>Current step</div><div>Time</div>
      </div>
      {items.length === 0 && <div className="text-center text-[12px] text-g400 py-12">No DOs here. Try another pill or tile, or clear the search.</div>}
      {items.map(it => {
        const { d, flow } = it;
        const cur = currentStepText(flow);
        // One entry per DO line, in DO line order — Lot No and Product Name line up row for row.
        const lots = d.lines.map(l => l.lot || '—');
        const products = d.lines.map(l => l.product || '—');
        return (
          <div key={d.key} role="button" tabIndex={0} onClick={() => onOpen(d.key)}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(d.key); } }}
            className={`${GRID} flex flex-col gap-1.5 px-3 py-[10px] border-b border-g200 last:border-b-0 hover:bg-g100 focus:bg-g100 focus:outline-none cursor-pointer transition-colors ${d.deleted ? 'opacity-50' : ''}`}>
            <div className="hidden md:block min-w-0 text-[11.5px] text-g700 break-words"><SoValue link={it.link} /></div>
            <div className="flex items-baseline justify-between gap-2 md:block min-w-0">
              <DoNumberLink d={d} className="font-mono text-[12.5px] font-bold text-red-mrt" />
              {d.deleted && <span className="md:block text-[10px] font-semibold text-g500">DO deleted</span>}
              <span className="md:hidden font-mono text-[12px] text-g500">{doDateOf(d)}</span>
            </div>
            <div className="hidden md:block font-mono text-[11.5px] text-g700">{doDateOf(d)}</div>
            {/* Lot No + Product Name: one cell spanning both columns, on the row's own column lines
                (subgrid), with one lot/product pair per DO line — so when a product name wraps, the
                next lot still lines up with its own product. */}
            <div className="hidden md:grid md:col-span-2 md:grid-cols-subgrid md:gap-y-1 min-w-0 items-start">
              {d.lines.length === 0 ? <><div className="text-[12px] text-g700">—</div><div className="text-[12px] text-g700">—</div></> : d.lines.map((_, k) => (
                <React.Fragment key={k}>
                  <div className="min-w-0 font-mono text-[11.5px] text-g700 leading-snug break-words">{lots[k]}</div>
                  <div className="min-w-0 text-[12px] text-g700 leading-snug break-words">{products[k]}</div>
                </React.Fragment>
              ))}
            </div>
            {/* Phone: product · lot pairs together (no room for two columns). */}
            <div className="md:hidden min-w-0 text-[13px] text-g700">
              {d.lines.length === 0 ? '—' : d.lines.map((l, k) => <div key={k} className="break-words">{products[k]} · <span className="font-mono text-[12px]">{lots[k]}</span></div>)}
            </div>
            {/* Party Name — same style as Product / Transporter; long names wrap. */}
            <div className="min-w-0 text-[12px] text-g700 leading-snug break-words">
              <span className="md:hidden text-g500">Party: </span>{d.party?.trim() || '—'}
            </div>
            <div className="min-w-0 text-[12px] text-g700 leading-snug break-words">
              <span className="md:hidden text-g500">Transporter: </span>{d.transporter || '—'}
            </div>
            <div className="hidden md:block min-w-0 text-[11.5px] text-g700"><InvoiceValue link={it.link} /></div>
            <div className="hidden md:block min-w-0 text-[11.5px] text-g700"><LrValue link={it.link} /></div>
            {/* Phone: SO No / Invoice No / LR as small lines in the card. */}
            <div className="md:hidden flex flex-wrap gap-x-3 gap-y-0.5 text-[12px] text-g700">
              <span><span className="text-g500">SO No: </span><SoValue link={it.link} /></span>
              <span className="inline-flex items-center gap-1"><span className="text-g500">Invoice No: </span><InvoiceValue link={it.link} /></span>
              <span className="inline-flex items-center gap-1"><span className="text-g500">LR: </span><LrValue link={it.link} /></span>
            </div>
            <div className="min-w-0 md:overflow-hidden flex md:flex-col items-center md:items-start gap-2 md:gap-1">
              <div className="min-w-0 md:w-full flex items-baseline gap-1.5">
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
