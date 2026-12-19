// 2026-12-19: DO numbers can be given out again after a delete. Rows of an OLD DO with
// the same number must never hide, pre-fill or count as steps of a NEW one. A DO is new
// when (a) none of its current stock_movements line ids are among the ids stored on its
// godown_steps rows (movement_ids), or (b) its rows were removed from Bhiwandi and the DO
// was emailed AFTER that (re-sent, e.g. for another order). A removed DO that was NOT
// re-emailed is not "new" — it stays hidden. Pure (no imports) so it can be tested alone.

export interface ReplacedRow { id?: string; movement_key: string; movement_ids?: string[]; removed_at?: string | null }
export interface ReplacedDO { key: string; movementIds: string[]; emailSentAt?: string }
export interface Replaced<D> { d: D; ids: string[]; oldMovementIds: string[]; why: string }

export function findReplacedDOs<D extends ReplacedDO>(dos: Iterable<D>, rows: ReplacedRow[]): Replaced<D>[] {
  const byKey = new Map<string, ReplacedRow[]>();
  for (const r of rows) {
    const list = byKey.get(r.movement_key);
    if (list) list.push(r); else byKey.set(r.movement_key, [r]);
  }
  const out: Replaced<D>[] = [];
  for (const d of dos) {
    const own = byKey.get(d.key);
    if (!own?.length || !d.movementIds.length) continue;
    const stored = new Set(own.flatMap(r => r.movement_ids ?? []));
    // Rows with no stored ids (can't tell) are never treated as old.
    const idsDiffer = stored.size > 0 && !d.movementIds.some(id => stored.has(id));
    const removedAt = own.map(r => r.removed_at).filter((t): t is string => !!t).sort((a, b) => Date.parse(a) - Date.parse(b)).pop();
    const reEmailed = !!removedAt && !!d.emailSentAt && Date.parse(d.emailSentAt) > Date.parse(removedAt);
    if (!idsDiffer && !reEmailed) continue;
    out.push({
      d, ids: own.map(r => r.id).filter((x): x is string => !!x), oldMovementIds: [...stored],
      why: idsDiffer ? 'different DO lines' : 'emailed again after it was removed',
    });
  }
  return out;
}
