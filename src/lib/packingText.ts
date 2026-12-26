// 2026-12-26 (user): show the packing type instead of "barrels" / "brl" — "85 NEW HDPE 8.2 KG".
// Used by the DO form's total line and the Stock Book. Display text only.

/** A line / lot with no packing type. */
export const NO_PACKING = 'units';
/** The first non-empty packing type, else "units". */
export const packingLabel = (...types: (string | null | undefined)[]) => types.map(t => (t || '').trim()).find(Boolean) || NO_PACKING;
export const packingQty = (n: number, label: string) => `${(Math.round(n * 1000) / 1000).toLocaleString('en-IN')} ${label}`;

/** "50 NEW HDPE 8.2 KG + 35 USED MS DRUMS 22 KG": added up per packing type, in line order; nothing entered → "0 units". */
export function packingTotalText(lines: { qty: number; type?: string | null }[]): string {
  const by = new Map<string, { label: string; qty: number }>();
  for (const l of lines) {
    if (!l.qty) continue;
    const label = packingLabel(l.type);
    const k = label.toLowerCase();
    by.set(k, { label: by.get(k)?.label ?? label, qty: (by.get(k)?.qty ?? 0) + l.qty });
  }
  return [...by.values()].map(p => packingQty(p.qty, p.label)).join(' + ') || packingQty(0, NO_PACKING);
}
