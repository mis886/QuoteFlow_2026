// 2026-12-19: the two links between Bhiwandi (godown_steps) and Dispatch
// (dispatch_entries):
//   1. Invoice from office — Bhiwandi Step 10 shows, read-only, the invoice no.
//      + Invoice / Eway Bill files of the DO's dispatch entry (read live every
//      time; nothing is copied into godown_steps).
//   2. LR from Bhiwandi — the LR Kiran uploads at Bhiwandi Step 12 is appended
//      to the dispatch entry's lr_files ({url, name, source: 'bhiwandi',
//      do_number, by, at}), then Dispatch Step 10 auto-completes through the
//      existing autoCompleteEntrySteps (only Step 10 — 8, 9, 11 are skipped).
//      An entry made after the LR was uploaded picks it up when the entry page
//      opens or saves (syncBhiwandiLrsForEntry).
// A DO's entry = the order's dispatch entry whose round (entryRoundOf — same as
// the board) equals the DO's stock_movements.dispatch_round. Never by name.
// 2026-12-21: ONE DO = ONE Bhiwandi LR in Dispatch. A re-upload REPLACES the DO's
// Bhiwandi item (put_bhiwandi_lr), never appends a second one. Undo of Bhiwandi
// Step 13 (or the old Step 12 that held the LR) takes the DO's item off
// (remove_bhiwandi_lr); if that leaves no LR and Step 11 is not done, Dispatch
// Step 10 goes back to pending (not for a Direct Delivery round). Hand-uploaded
// LRs (no source) are never touched; files stay in storage.
// 2026-12-19 (later): the LR copy moved to NEW Step 13 (file + LR number, sent
// as lr_number). A DO finished before that has its LR on the OLD Step 12 row
// (done with a file_path) — still found here as a fallback. The new Step 12
// (LR checklist) never has a file, so it is never picked up by mistake.
import { supabase } from './supabase';
import { logActivity } from './activityLog';
import type { DispatchEntry, DispatchLrFile } from './types';
import { entryRoundOf, isImportedEntry } from './dispatchFlow';
import { autoCompleteEntrySteps } from './dispatchEntrySteps';
import { S_LR, S_LR_CHECK, showNo, isWada, lrUrl, type BhiwandiDO } from './bhiwandiFlow';

/** Only these logins may remove an LR that came from Bhiwandi (entry page ×). */
export const BHIWANDI_LR_REMOVE_EMAILS = ['mis@himalayaterpene.com', 'shishir@himalayaterpene.com'];
export const canRemoveBhiwandiLr = (email?: string | null) => BHIWANDI_LR_REMOVE_EMAILS.includes((email ?? '').trim().toLowerCase());
export const isBhiwandiLr = (f: { source?: string } | undefined | null) => f?.source === 'bhiwandi';
/** Activity-log label (and lookup) for an office removal of a Bhiwandi LR — a removed one is never added back. */
export const BHIWANDI_LR_REMOVED_LABEL = 'Bhiwandi LR removed';

/** The order's dispatch entries (only what the round + Step rules read). */
async function orderEntries(orderId: string): Promise<DispatchEntry[]> {
  const { data, error } = await supabase.from('dispatch_entries')
    .select('id, order_id, fulfillment_type, created_by, created_at, invoice_number, invoice_eway_bill_files, invoice_eway_bill_url, invoice_eway_bill_name, lr_files, updated_by, updated_at, items')
    .eq('order_id', orderId);
  if (error) throw error;
  return (data || []).map(r => ({
    id: r.id, orderId: r.order_id, fulfillmentType: r.fulfillment_type, createdBy: r.created_by || undefined,
    created_at: r.created_at || undefined, updated_at: r.updated_at || undefined, updatedBy: r.updated_by || undefined,
    invoiceNumber: r.invoice_number || undefined,
    invoiceEwayBillFiles: Array.isArray(r.invoice_eway_bill_files) ? r.invoice_eway_bill_files : undefined,
    invoiceEwayBillUrl: r.invoice_eway_bill_url || undefined, invoiceEwayBillName: r.invoice_eway_bill_name || undefined,
    lrFiles: Array.isArray(r.lr_files) ? r.lr_files : undefined,
    items: r.items || [],
  } as DispatchEntry));
}

/** The order's entry for this round (1, 2, …), or undefined. Imported entries have no round. */
function entryForRound(entries: DispatchEntry[], round: number): DispatchEntry | undefined {
  return entries.find(e => !isImportedEntry(e) && entryRoundOf(e, entries) === round);
}

const orderLabelOf = async (orderId: string) => {
  const { data } = await supabase.from('orders').select('so_number').eq('id', orderId).maybeSingle();
  return (data?.so_number as string | undefined) || orderId;
};

// ── Part 1: Invoice from office ─────────────────────────────────────────────
export interface DoInvoice {
  status: 'no_order' | 'no_entry' | 'ok';
  invoiceNumber?: string;
  files: { url: string; name: string }[];
  updatedBy?: string;
  updatedAt?: string;
}

/** The DO's invoice, read from its dispatch entry right now. */
export async function fetchInvoiceForDO(d: Pick<BhiwandiDO, 'orderId' | 'dispatchRound'>): Promise<DoInvoice> {
  if (!d.orderId) return { status: 'no_order', files: [] };
  const e = entryForRound(await orderEntries(d.orderId), d.dispatchRound ?? 1);
  if (!e) return { status: 'no_entry', files: [] };
  const files = e.invoiceEwayBillFiles?.length
    ? e.invoiceEwayBillFiles.filter(f => f?.url)
    : e.invoiceEwayBillUrl ? [{ url: e.invoiceEwayBillUrl, name: e.invoiceEwayBillName || 'Invoice / Eway Bill' }] : [];
  if (!e.invoiceNumber && !files.length) return { status: 'no_entry', files: [] };
  return { status: 'ok', invoiceNumber: e.invoiceNumber, files, updatedBy: e.updatedBy, updatedAt: e.updated_at };
}

// ── List columns / drawer header (2026-12-19) ───────────────────────────────
export interface DoLinkInfo {
  soNumber?: string;                       // orders.so_number (the Dispatch "SO No")
  invoiceNumber?: string;                  // linked dispatch entry's invoice_number
  invoiceFiles: { url: string; name: string }[];   // the entry's Invoice / Eway Bill files
  lr: 'na' | { lrNumber?: string; fileUrl?: string };   // 'na' = Self Pickup (no LR step)
}

/**
 * One link per invoice number in the entry's invoice_number. Office types several
 * invoices into one entry as "0941, W1751", and each file name starts with its own
 * number ("0941 MAHARASHTRA LUBE INV & EWAY BILL.pdf"), so a number gets the files
 * whose name holds it as a whole word. A single number (or a number that matches
 * no file name) gets all of the entry's files.
 */
export function invoiceLinks(invoiceNumber: string | undefined, files: { url: string; name: string }[]): { label: string; files: { url: string; name: string }[] }[] {
  const parts = (invoiceNumber || '').split(',').map(s => s.trim()).filter(Boolean);
  if (parts.length <= 1) return parts.map(label => ({ label, files }));
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return parts.map(label => {
    const key = label.split('/').pop()!.trim();
    const re = new RegExp(`(^|[^A-Z0-9])${esc(key)}([^A-Z0-9]|$)`, 'i');
    const own = key ? files.filter(f => re.test(f.name || '')) : [];
    return { label, files: own.length ? own : files };
  });
}
const chunks = <T,>(xs: T[], n = 100) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/**
 * SO no., invoice and LR for every DO on the board, in a few batched queries
 * (orders + dispatch entries by order id, in chunks of 100). The LR comes from
 * the godown_steps rows the board already loaded: Step 13 (LR no. + file), or the
 * old Step 12 file for DOs finished before fd05e8b.
 */
export async function loadDoLinkInfo(
  dos: (Pick<BhiwandiDO, 'key' | 'orderId' | 'dispatchRound'> & { selfPickup: boolean })[],
  rows: { movement_key: string; step_no: number; status: string; file_path: string | null; lr_number?: string | null }[],
): Promise<Map<string, DoLinkInfo>> {
  const orderIds = [...new Set(dos.map(d => d.orderId).filter((x): x is string => !!x))];
  const soByOrder = new Map<string, string>();
  const entriesByOrder = new Map<string, DispatchEntry[]>();
  for (const ids of chunks(orderIds)) {
    const [o, e] = await Promise.all([
      supabase.from('orders').select('id, so_number').in('id', ids),
      supabase.from('dispatch_entries').select('id, order_id, created_by, created_at, invoice_number, invoice_eway_bill_files, invoice_eway_bill_url, invoice_eway_bill_name').in('order_id', ids),
    ]);
    if (o.error) throw o.error;
    if (e.error) throw e.error;
    for (const r of o.data || []) if (r.so_number) soByOrder.set(r.id, r.so_number);
    for (const r of e.data || []) {
      const list = entriesByOrder.get(r.order_id) || [];
      list.push({
        id: r.id, orderId: r.order_id, createdBy: r.created_by || undefined, created_at: r.created_at || undefined,
        invoiceNumber: r.invoice_number || undefined,
        invoiceEwayBillFiles: Array.isArray(r.invoice_eway_bill_files) ? r.invoice_eway_bill_files : undefined,
        invoiceEwayBillUrl: r.invoice_eway_bill_url || undefined, invoiceEwayBillName: r.invoice_eway_bill_name || undefined,
      } as DispatchEntry);
      entriesByOrder.set(r.order_id, list);
    }
  }
  const rowsByKey = new Map<string, typeof rows>();
  for (const r of rows) rowsByKey.set(r.movement_key, [...(rowsByKey.get(r.movement_key) || []), r]);
  const out = new Map<string, DoLinkInfo>();
  for (const d of dos) {
    const info: DoLinkInfo = { lr: 'na', invoiceFiles: [] };
    if (d.orderId) {
      info.soNumber = soByOrder.get(d.orderId);
      const e = entryForRound(entriesByOrder.get(d.orderId) || [], d.dispatchRound ?? 1);
      if (e) {
        info.invoiceNumber = e.invoiceNumber;
        const fs = (e.invoiceEwayBillFiles || []).filter(x => x?.url).map(x => ({ url: x.url, name: x.name || 'Invoice / Eway Bill' }));
        info.invoiceFiles = fs.length ? fs : e.invoiceEwayBillUrl ? [{ url: e.invoiceEwayBillUrl, name: e.invoiceEwayBillName || 'Invoice / Eway Bill' }] : [];
      }
    }
    if (!d.selfPickup) {
      const rs = rowsByKey.get(d.key) || [];
      const s13 = rs.find(r => r.step_no === S_LR && r.status === 'done');
      const old12 = rs.find(r => r.step_no === S_LR_CHECK && r.status === 'done' && r.file_path);
      info.lr = s13
        ? { lrNumber: s13.lr_number || undefined, fileUrl: s13.file_path ? lrUrl(s13.file_path) : undefined }
        : old12 ? { lrNumber: old12.lr_number || undefined, fileUrl: lrUrl(old12.file_path!) } : {};
    }
    out.set(d.key, info);
  }
  return out;
}

// ── Part 2: LR from Bhiwandi ─────────────────────────────────────────────────
const extOf = (path: string) => (path.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
export const bhiwandiLrItem = (doNumber: string, path: string, by: string | null | undefined, at: string | null | undefined, lrNumber?: string | null): DispatchLrFile => ({
  url: lrUrl(path), name: `LR-${doNumber}.${extOf(path)}`, source: 'bhiwandi', do_number: doNumber,
  ...(lrNumber?.trim() ? { lr_number: lrNumber.trim() } : {}),
  ...(by ? { by } : {}), ...(at ? { at } : {}),
});

const lrNoOf = (items: DispatchLrFile[]) => items.map(i => i.lr_number || 'no LR No').join(', ');

/**
 * 2026-12-21: ONE DO = ONE Bhiwandi LR. Puts each item on the entry with
 * put_bhiwandi_lr — in one locked write it takes off every Bhiwandi item of the
 * same DO and adds the new one (hand-uploaded LRs and other DOs' LRs are never
 * touched). Logs each change ("added" / "replaced … (LR a → b)"), then runs the
 * normal Dispatch auto-complete for Step 10 only. Returns the items put and the
 * urls they replaced. A Step 10 failure throws — the LRs stay put.
 */
async function putLrs(entry: DispatchEntry, entries: DispatchEntry[], items: DispatchLrFile[], doneBy: string | null): Promise<{ added: DispatchLrFile[]; dropped: string[] }> {
  const changes: { item: DispatchLrFile; replaced: DispatchLrFile[]; hadSame: boolean }[] = [];
  for (const item of items) {
    const { data, error } = await supabase.rpc('put_bhiwandi_lr', { p_entry_id: entry.id, p_item: item });
    if (error) throw new Error(`LR not added to Dispatch: ${error.message}`);
    // A duplicate collapsed onto the same url: that url was kept, not replaced.
    const all: DispatchLrFile[] = Array.isArray(data?.replaced) ? data.replaced : [];
    if (data?.changed) changes.push({ item, replaced: all.filter(r => r.url !== item.url), hadSame: all.some(r => r.url === item.url) });
  }
  if (!changes.length) return { added: [], dropped: [] };
  const orderLabel = await orderLabelOf(entry.orderId);
  for (const { item, replaced, hadSame } of changes) {
    logActivity({
      module: 'dispatch_entries', recordId: entry.id,
      recordLabel: replaced.length
        ? `${orderLabel} · Bhiwandi LR replaced for DO ${item.do_number} (LR ${lrNoOf(replaced)} → ${item.lr_number || 'no LR No'})`
        : hadSame
          ? `${orderLabel} · Bhiwandi LR duplicate taken off for DO ${item.do_number} (LR ${item.lr_number || 'no LR No'} kept)`
          : `${orderLabel} · LR added from Bhiwandi DO ${item.do_number}${item.lr_number ? ` (LR ${item.lr_number})` : ''}`,
      action: 'update',
      before: { bhiwandi_lr_url: replaced.length ? replaced.map(r => r.url) : null, ...(replaced.length ? { lr_number: lrNoOf(replaced) } : {}) },
      after: { bhiwandi_lr_url: item.url, do_number: item.do_number, ...(item.lr_number ? { lr_number: item.lr_number } : {}) },
    });
  }
  // Same rules as the entry page after an LR save — only Step 10 may complete here.
  await autoCompleteEntrySteps({ entry, entries, doneBy, orderLabel, skipSteps: [8, 9, 11] });
  // `dropped` = urls no longer on the entry (a duplicate of the kept url is not one of them).
  return { added: changes.map(c => c.item), dropped: changes.flatMap(c => c.replaced.map(r => r.url)) };
}

/**
 * After Bhiwandi Step 13 is done with the LR file + LR number: puts it on the
 * DO's dispatch entry, in place of that DO's earlier Bhiwandi LR (if any).
 * 'no_order' / 'no_entry' = nothing to add to (yet) — the entry picks it up
 * later (syncBhiwandiLrsForEntry). Throws on a write failure.
 */
export async function linkBhiwandiLr(d: BhiwandiDO, filePath: string, by: string, at: string, lrNumber?: string): Promise<'added' | 'already' | 'no_order' | 'no_entry'> {
  if (!d.orderId) return 'no_order';
  const entries = await orderEntries(d.orderId);
  const e = entryForRound(entries, d.dispatchRound ?? 1);
  if (!e) return 'no_entry';
  const { added } = await putLrs(e, entries, [bhiwandiLrItem(d.doNumber, filePath, by, at, lrNumber)], by);
  return added.length ? 'added' : 'already';
}

export interface UnlinkResult {
  removed: DispatchLrFile[];      // the DO's Bhiwandi LR item(s) taken off the entry
  step10Reverted: boolean;        // lr_files empty + Step 11 not done → Step 10 back to pending
  afterDocsSent: boolean;         // lr_files empty but Step 11 already done → no step change, warn
}

/**
 * 2026-12-21: Undo of Bhiwandi Step 13 (or the old Step 12 that held the LR) →
 * takes this DO's Bhiwandi LR off its dispatch entry (remove_bhiwandi_lr; the
 * file stays in storage). If that leaves the entry with no LR at all:
 *   · Step 11 not done (and not a Direct Delivery round) → Step 10 "Get LR" back to pending
 *   · Step 11 done → steps are left alone; afterDocsSent tells the page to warn.
 * Every change is logged. Hand-uploaded LRs are never touched. Throws on a write failure.
 */
export async function unlinkBhiwandiLr(d: Pick<BhiwandiDO, 'orderId' | 'dispatchRound' | 'doNumber'>, why = `Undo Step ${showNo(S_LR)} in Bhiwandi`): Promise<UnlinkResult> {
  const none: UnlinkResult = { removed: [], step10Reverted: false, afterDocsSent: false };
  if (!d.orderId) return none;
  const e = entryForRound(await orderEntries(d.orderId), d.dispatchRound ?? 1);
  if (!e) return none;
  return unlinkFromEntry(e, d.doNumber, why);
}

async function unlinkFromEntry(e: DispatchEntry, doNumber: string, why: string): Promise<UnlinkResult> {
  const { data, error } = await supabase.rpc('remove_bhiwandi_lr', { p_entry_id: e.id, p_do_number: doNumber });
  if (error) throw new Error(`LR not taken off Dispatch: ${error.message}`);
  const removed: DispatchLrFile[] = Array.isArray(data?.removed) ? data.removed : [];
  const res: UnlinkResult = { removed, step10Reverted: !!data?.step10_reverted, afterDocsSent: !!data?.after_docs_sent };
  if (!removed.length) return res;
  const orderLabel = await orderLabelOf(e.orderId);
  // Not "Bhiwandi LR removed" (BHIWANDI_LR_REMOVED_LABEL) — that means "office removed it,
  // never add it back"; Kiran's next upload must still come through.
  logActivity({
    module: 'dispatch_entries', recordId: e.id,
    recordLabel: `${orderLabel} · Bhiwandi LR taken off for DO ${doNumber} (LR ${lrNoOf(removed)}) — ${why}`,
    action: 'update', before: { bhiwandi_lr_url: removed.map(r => r.url), lr_number: lrNoOf(removed) }, after: { bhiwandi_lr_url: null },
  });
  if (res.step10Reverted) {
    logActivity({
      module: 'dispatch_steps', recordId: e.orderId,
      recordLabel: `${orderLabel} · ${e.invoiceNumber ? `INV ${e.invoiceNumber} · ` : ''}Step 10 Get LR back to pending (Bhiwandi LR taken off for DO ${doNumber}, no LR left)`,
      action: 'delete', before: { undone: data?.step10_row ? [data.step10_row] : [] },
    });
  }
  if (res.afterDocsSent) {
    logActivity({
      module: 'dispatch_entries', recordId: e.id,
      recordLabel: `${orderLabel} · LR removed after documents were sent (DO ${doNumber}) — steps not changed`,
      action: 'update', before: { lr_files: 'Bhiwandi LR' }, after: { lr_files: [] },
    });
  }
  return res;
}

/**
 * 2026-12-19: after the LR No was added / fixed in Bhiwandi, sets lr_number on the
 * matching Bhiwandi item (same url) in the DO's entry lr_files, so Dispatch shows
 * "LR No …" too. Nothing there yet = nothing to do (the sync adds it later, with
 * the number). updated_at / updated_by are left alone, as in append_dispatch_entry_lr.
 */
export async function setBhiwandiLrNumber(d: Pick<BhiwandiDO, 'orderId' | 'dispatchRound'>, filePath: string, lrNumber: string): Promise<boolean> {
  if (!d.orderId) return false;
  const entries = await orderEntries(d.orderId);
  const e = entryForRound(entries, d.dispatchRound ?? 1);
  if (!e?.lrFiles?.length) return false;
  const url = lrUrl(filePath);
  if (!e.lrFiles.some(f => isBhiwandiLr(f) && f.url === url && f.lr_number !== lrNumber)) return false;
  // Re-read just before writing, so a file the office added a moment ago is not lost.
  const { data: cur, error: rErr } = await supabase.from('dispatch_entries').select('lr_files').eq('id', e.id).maybeSingle();
  if (rErr) throw rErr;
  const files: DispatchLrFile[] = Array.isArray(cur?.lr_files) ? cur!.lr_files : [];
  const next = files.map(f => (isBhiwandiLr(f) && f.url === url ? { ...f, lr_number: lrNumber } : f));
  const { error } = await supabase.from('dispatch_entries').update({ lr_files: next }).eq('id', e.id);
  if (error) throw error;
  return true;
}

/**
 * Entry page open / save: makes the entry's Bhiwandi LRs match Bhiwandi, per DO
 * of this entry's order + round (2026-12-21: ONE DO = ONE Bhiwandi LR):
 *   · the DO's current Step 13 LR (or old Step 12 LR) not on the entry → put it
 *     there, in place of the DO's older Bhiwandi LR (unless mis@ / shishir@
 *     removed that file on purpose);
 *   · a Bhiwandi LR of a DO whose LR step is no longer done (Undo in Bhiwandi
 *     whose Dispatch update failed) → taken off, same as the Undo does.
 * A DO removed from Bhiwandi (removed_at) is left alone. Hand-uploaded LRs are
 * never touched. Returns the items added and the urls taken off.
 */
export async function syncBhiwandiLrsForEntry(entryId: string, doneBy: string | null): Promise<{ added: DispatchLrFile[]; dropped: string[] }> {
  const nothing = { added: [] as DispatchLrFile[], dropped: [] as string[] };
  const { data: row, error } = await supabase.from('dispatch_entries').select('order_id, created_by').eq('id', entryId).maybeSingle();
  if (error) throw error;
  if (!row || row.created_by === 'system-import') return nothing;
  const entries = await orderEntries(row.order_id);
  const e = entries.find(x => x.id === entryId);
  if (!e) return nothing;
  const round = entryRoundOf(e, entries) || 1;
  const { data: mv, error: mvErr } = await supabase.from('stock_movements').select('do_number, warehouse, dispatch_round')
    .eq('type', 'outward').eq('order_id', row.order_id).not('do_number', 'is', null);
  if (mvErr) throw mvErr;
  const doNos = [...new Set((mv || []).filter(r => (Number(r.dispatch_round) || 1) === round && !isWada(r.warehouse)).map(r => String(r.do_number)))];
  if (!doNos.length) return nothing;
  // Every Bhiwandi row of these DOs' LR steps: Step 13 (new) + old Step 12 that carries an LR file.
  const { data: steps, error: stErr } = await supabase.from('godown_steps').select('movement_key, do_number, step_no, status, file_path, lr_number, done_by, done_at, removed_at')
    .in('movement_key', doNos).in('step_no', [S_LR_CHECK, S_LR]);
  if (stErr) throw stErr;
  const lrSteps = (steps || []).filter(s => s.status === 'done' && s.file_path && !s.removed_at);
  // The DO's current LR = its latest done LR step with a file.
  const current = new Map<string, DispatchLrFile>();
  for (const s of [...lrSteps].sort((a, b) => String(a.done_at || '').localeCompare(String(b.done_at || '')))) {
    const doNo = String(s.do_number || s.movement_key);
    current.set(doNo, bhiwandiLrItem(doNo, s.file_path as string, s.done_by, s.done_at, s.lr_number));
  }
  const files = e.lrFiles || [];
  const { data: removedLog } = await supabase.from('activity_log').select('changes')
    .eq('module', 'dispatch_entries').eq('record_id', entryId).ilike('record_label', `%${BHIWANDI_LR_REMOVED_LABEL}%`);
  const removed = new Set((removedLog || []).map(r => (r.changes as any)?.bhiwandi_lr_url?.old).filter(Boolean));
  const items = [...current.values()].filter(i => {
    if (removed.has(i.url)) return false;
    const mine = files.filter(f => isBhiwandiLr(f) && f.do_number === i.do_number);
    return !(mine.length === 1 && mine[0].url === i.url);
  });
  const out = items.length ? await putLrs(e, entries, items, doneBy) : { ...nothing };
  // A DO still in Bhiwandi (has rows, not removed) with no done LR step, but its Bhiwandi LR is on the entry.
  const inBhiwandi = new Set((steps || []).filter(s => !s.removed_at).map(s => String(s.do_number || s.movement_key)));
  const stale = [...new Set(files.filter(f => isBhiwandiLr(f) && f.do_number && doNos.includes(f.do_number)
    && inBhiwandi.has(f.do_number) && !current.has(f.do_number)).map(f => f.do_number!))];
  for (const doNo of stale) {
    const res = await unlinkFromEntry(e, doNo, `LR step undone in Bhiwandi`);
    out.dropped.push(...res.removed.map(r => r.url));
  }
  return out;
}
