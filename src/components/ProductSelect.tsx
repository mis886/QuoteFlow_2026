// The ONE Product Name box for Enquiry / Quotation / Order / Dispatch / Sampling.
//
// 2026-11-18: TYPEABLE again (user decision). The user can type any product
// name, or pick one from the master list (product_catalog, active rows).
//
// - Typing filters the suggestion list live (case-insensitive; every typed word
//   anywhere in the name; names starting with the text come first).
//   Up / Down / Enter / Escape.
// - When the typed text isn't exactly a list name, the first row is
//   `Use "<typed text>"` so Enter keeps what was typed.
// - Leaving the box keeps what was typed. If it matches a list name (any
//   capitals) it becomes that list name and its HSN fills in; otherwise the
//   typed name is kept and HSN is blank.
// - onChange(name, hsn) — hsn is '' for names not on the list.
//
// 2026-11-19: Enquiry / Quotation / Order / Dispatch pass the PRODUCTS names
// (src/lib/lineItemProducts.ts) as `names` and fill Billing Name + HSN
// themselves; Sampling still passes the product_catalog names. Matching a
// typed name to a list name ignores capitals AND extra spaces.
//
// Before 2026-11-18 (from 2026-11-14) this box was STRICT: only list names could
// be saved, typed text was thrown away on leaving the box with a "Select a product
// from the list" warning, and old names showed in amber and blocked Save.
//
// 2026-11-19 (user rule): `strict` — Enquiry / Quotation / Order line items.
// Typing still SEARCHES, but only a list name can be chosen: no `Use "<typed>"`
// row, Enter picks the highlighted list name, and leaving the box with typed
// text that isn't a list name CLEARS the box (an untouched old name stays —
// focus alone changes nothing). Save then blocks with "Row N: pick a product
// from the list" (lineItemProblem with `allowedName`). Sampling doesn't pass
// `strict` and keeps the typeable box. The Dispatch entry form no longer uses
// this box at all (2026-11-19): its lines all come from the order, so Product
// Name / Billing Name are read-only there.

import React, { useState, useRef, useEffect, useMemo } from 'react';
import ReactDOM from 'react-dom';
import { normName } from '../lib/lineItemProducts';
import { fitDropdownToPhone } from '../lib/phoneDropdown';

interface Props {
  value: string;
  onChange: (name: string, hsn: string) => void;
  names: string[];                 // active master-list names (suggestions)
  hsnMap: Record<string, string>;  // name → HSN ('' = none)
  error?: boolean;
  placeholder?: string;
  className?: string;
  strict?: boolean;                // 2026-11-19: list names only (see above)
}

export const PICK_FROM_LIST_MSG = (row: number) => `Row ${row}: pick a product from the list`;

export const productHsn = (hsnMap: Record<string, string>, name: string) => hsnMap[name] ?? '';

export interface LineItemProblem {
  row: number;                 // 0-based row index (-1 = not about one row)
  field: 'product' | 'qty';
  message: string;
}

/** Save check shared by the 5 forms — the FIRST problem, or null.
 *  Per row, in order: no product name → "Row X: Enter a product name";
 *  with checkQty, quantity empty / 0 → "Row X: Enter a quantity greater than 0".
 *  A blank HSN is never a problem. `include` limits the check to some rows
 *  (row numbers stay the on-screen ones). `names` is kept so the 5 forms don't
 *  need changing.
 *  2026-11-19: with `allowedName` (Enquiry / Quotation / Order — strict), an
 *  empty name or one it rejects → "Row X: pick a product from the list". */
export function lineItemProblem(
  rows: { desc?: string | null; qty?: number | string | null }[],
  names: string[],
  opts: { checkQty?: boolean; include?: (row: { desc?: string | null; qty?: number | string | null }) => boolean; allowedName?: (name: string) => boolean } = {},
): LineItemProblem | null {
  void names;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (opts.include && !opts.include(r)) continue;
    const d = (r.desc || '').trim();
    if (opts.allowedName && (!d || !opts.allowedName(d))) return { row: i, field: 'product', message: PICK_FROM_LIST_MSG(i + 1) };
    if (!d) return { row: i, field: 'product', message: `Row ${i + 1}: Enter a product name` };
    if (opts.checkQty && !(Number(r.qty) > 0)) return { row: i, field: 'qty', message: `Row ${i + 1}: Enter a quantity greater than 0` };
  }
  return null;
}

/** 2026-11-19: Billing Name cell of the Enquiry / Quotation / Order / Dispatch
 *  line items. Filled from the Product Name by the form; the user may type or
 *  correct it. Spaces at the ends are dropped on leaving the box. */
export function BillingNameInput({ value, onChange }: { value: string | undefined; onChange: (v: string) => void }) {
  const v = value || '';
  return (
    <input
      type="text"
      value={v}
      title="Billing Name — printed on the Quotation and PI. Filled from the Product Name; you can type or correct it."
      placeholder="—"
      onChange={e => onChange(e.target.value)}
      onBlur={() => { if (v.trim() !== v) onChange(v.trim()); }}
      className="w-full bg-transparent outline-none text-[12px] font-sans text-blk placeholder:text-g300"
    />
  );
}

export function ProductSelect({ value, onChange, names, hsnMap, error, placeholder, className, strict = false }: Props) {
  placeholder = placeholder ?? (strict ? 'Search product…' : 'Type or search product…');
  const [query, setQuery] = useState(value);
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  // 2026-12-15: `up` = the list opens ABOVE the box (not enough room below —
  // e.g. a DO row near the bottom of a laptop screen, where a list opening
  // downwards was off-screen and looked like "no dropdown"); maxH = room left.
  const [pos, setPos] = useState<{ top: number; left: number; width: number; up: boolean; maxH: number } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => { setQuery(value); }, [value]);

  const typing = query !== value;
  const typed = query.trim();
  const exactName = useMemo(
    () => names.find(n => normName(n) === normName(typed)),
    [names, typed],
  );

  // Every typed word must appear somewhere in the name ("beta 98" finds
  // "Beta Pinene 98%"); names starting with the typed text come first.
  const filtered = useMemo(() => {
    const q = typing ? normName(typed) : '';
    if (!q) return names;
    const words = q.split(' ');
    const hits = names.filter(n => { const ln = normName(n); return words.every(w => ln.includes(w)); });
    const starts = (n: string) => normName(n).startsWith(q);
    // 2026-12-02 user rule: the name that EXACTLY matches the typed text comes
    // first, then names starting with it, then the rest.
    const exact = (n: string) => normName(n) === q;
    return [
      ...hits.filter(exact),
      ...hits.filter(n => !exact(n) && starts(n)),
      ...hits.filter(n => !exact(n) && !starts(n)),
    ];
  }, [typed, typing, names]);

  // Rows shown: an optional "Use <typed>" row first (never in strict mode),
  // then the list matches.
  const showUseTyped = !strict && typing && !!typed && !exactName;
  const options: { name: string; custom: boolean }[] = useMemo(
    () => [
      ...(showUseTyped ? [{ name: typed, custom: true }] : []),
      ...filtered.map(n => ({ name: n, custom: false })),
    ],
    [showUseTyped, typed, filtered],
  );

  useEffect(() => { setActiveIdx(0); }, [query]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-idx="${activeIdx}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx]);

  const calcPos = () => {
    const r = containerRef.current?.getBoundingClientRect();
    if (!r) return;
    const LIST_H = 208;   // max-h-52
    const below = window.innerHeight - r.bottom - 8;
    const above = r.top - 8;
    // Phones (< 768px) keep their own 50vh list below the box (unchanged).
    const phone = window.innerWidth < 768;
    const up = !phone && below < LIST_H && above > below;
    setPos(fitDropdownToPhone({
      top: up ? r.top - 2 : r.bottom + 2, left: r.left, width: Math.max(r.width, 240),
      up, maxH: phone ? 0 : Math.max(120, Math.min(LIST_H, up ? above : below)),
    }));
  };

  // Save a name: a list name (any capitals) becomes that list name + its HSN;
  // anything else is kept as typed with a blank HSN — or, in strict mode,
  // thrown away: the box is cleared (Save then asks for a list product).
  const commit = (raw: string) => {
    const text = raw.trim();
    const listName = names.find(n => normName(n) === normName(text));
    const finalName = listName ?? (strict ? '' : text);
    setQuery(finalName);
    setOpen(false);
    if (finalName !== value) onChange(finalName, listName ? productHsn(hsnMap, listName) : '');
  };

  // Leaving the box keeps whatever was typed (strict: only a list name).
  const handleBlur = () => {
    setOpen(false);
    if (typing) commit(query);
  };

  // Closing only — leaving the box (blur) is what saves.
  useEffect(() => {
    if (!open) return;
    // 2026-11-19: a text box scrolling its own text (a long name scrolling back
    // when focus moves) is not a page scroll — it must not close the list.
    const close = (e: Event) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (!listRef.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Tab') return;  // blur follows and saves
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); calcPos(); setOpen(true); }
      else if (e.key === 'Enter') { e.preventDefault(); if (typing && (!strict || exactName)) commit(query); }
      return;
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIdx(i => Math.min(i + 1, options.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActiveIdx(i => Math.max(i - 1, 0)); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (options[activeIdx]) commit(options[activeIdx].name);
      else if (!strict) commit(query);   // strict: nothing to pick → keep typing
    }
    else if (e.key === 'Escape') { e.preventDefault(); setQuery(value); setOpen(false); }
  };

  return (
    <div ref={containerRef} className={`${className || ''} ${error ? 'rounded-[2px] ring-1 ring-red-mrt bg-red-lt/40 px-1 -mx-1' : ''}`}>
      <input
        type="text"
        value={query}
        placeholder={placeholder}
        role="combobox"
        aria-expanded={open}
        aria-invalid={error || undefined}
        onChange={e => { setQuery(e.target.value); if (!open) calcPos(); setOpen(true); }}
        onFocus={e => { e.target.select(); calcPos(); setOpen(true); }}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
        className={`w-full bg-transparent outline-none text-[12px] font-sans text-blk ${error ? 'placeholder:text-red-300' : 'placeholder:text-g300'}`}
      />
      {open && pos && options.length > 0 && ReactDOM.createPortal(
        <div
          ref={listRef}
          role="listbox"
          onMouseDown={e => e.preventDefault()}  // keeps focus in the input (incl. the scrollbar)
          style={{ position: 'fixed', top: pos.top, left: pos.left, width: pos.width, zIndex: 9999, ...(pos.maxH ? { maxHeight: pos.maxH } : {}), ...(pos.up ? { transform: 'translateY(-100%)' } : {}) }}
          className="bg-white border border-g200 rounded-[3px] shadow-lg max-h-52 overflow-y-auto max-md:max-h-[50vh] max-md:[&>div]:py-3 max-md:[&>div]:text-[14px]"
        >
          {options.map((opt, i) => (
            <div
              key={(opt.custom ? 'typed:' : '') + opt.name}
              data-idx={i}
              role="option"
              aria-selected={i === activeIdx}
              onMouseDown={e => { e.preventDefault(); e.stopPropagation(); commit(opt.name); }}
              onMouseEnter={() => setActiveIdx(i)}
              className={`px-3 py-1.5 cursor-pointer text-[12px] flex items-center justify-between gap-2 ${i === activeIdx ? 'bg-red-lt/40' : 'hover:bg-g50'} ${opt.custom ? 'border-b border-g100' : ''}`}
            >
              {opt.custom
                ? <span className="text-blk truncate">Use “<span className="font-semibold">{opt.name}</span>”</span>
                : <span className="text-blk truncate">{opt.name}</span>}
              <span className="font-mono text-[10px] text-g400 shrink-0">{opt.custom ? 'new name' : (hsnMap[opt.name] || '')}</span>
            </div>
          ))}
        </div>,
        document.body
      )}
    </div>
  );
}
