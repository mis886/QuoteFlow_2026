// Phones only (< 768px): keeps a fixed-position dropdown list (ProductSelect,
// OptionSearch, SearchableCombobox) inside the screen — no wider than the
// screen minus 8px each side, and shifted left if it would run off the right
// edge. On laptops / desktops the position is returned unchanged.
export function fitDropdownToPhone<T extends { left: number; width: number }>(pos: T): T {
  if (typeof window === 'undefined' || window.innerWidth >= 768) return pos;
  const vw = window.innerWidth;
  const width = Math.min(pos.width, vw - 16);
  const left = Math.max(8, Math.min(pos.left, vw - width - 8));
  return { ...pos, left, width };
}
