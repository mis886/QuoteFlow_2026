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
// Undo of Bhiwandi Step 13 (or the old Step 12) does NOT take the LR out of
// Dispatch and does not undo Dispatch Step 10.
// 2026-12-19 (later): the LR copy moved to NEW Step 13 (file + LR number, sent
// as lr_number). A DO finished before that has its LR on the OLD Step 12 row
// (done with a file_path) — still found here as a fallback. The new Step 12
// (LR checklist) never has a file, so it is never picked up by mistake.
import { supabase } from './supabase';
import { logActivity } from './activityLog';
import type { DispatchEntry, DispatchLrFile } from './types';
import { entryRoundOf, isImportedEntry } from './dispatchFlow';
import { autoCompleteEntrySteps } from './dispatchEntrySteps';
import { S_LR, S_LR_CHECK, isWada, lrUrl, type BhiwandiDO } from './bhiwandiFlow';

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

/**
 * Appends each item to the entry's lr_files in the database (atomic, skips a
 * url already there — append_dispatch_entry_lr), logs each one added, then
 * runs the normal Dispatch auto-complete for Step 10 only. Returns the items
 * added. A Step 10 failure throws — the LRs stay added.
 */
async function appendLrs(entry: DispatchEntry, entries: DispatchEntry[], items: DispatchLrFile[], doneBy: string | null): Promise<DispatchLrFile[]> {
  const added: DispatchLrFile[] = [];
  for (const item of items) {
    const { data, error } = await supabase.rpc('append_dispatch_entry_lr', { p_entry_id: entry.id, p_item: item });
    if (error) throw new Error(`LR not added to Dispatch: ${error.message}`);
    if (data === true) added.push(item);
  }
  if (!added.length) return added;
  const orderLabel = await orderLabelOf(entry.orderId);
  for (const item of added) {
    logActivity({
      module: 'dispatch_entries', recordId: entry.id,
      recordLabel: `${orderLabel} · LR added from Bhiwandi DO ${item.do_number}`,
      action: 'update', before: { bhiwandi_lr_url: null }, after: { bhiwandi_lr_url: item.url, do_number: item.do_number },
    });
  }
  // Same rules as the entry page after an LR save — only Step 10 may complete here.
  await autoCompleteEntrySteps({ entry, entries, doneBy, orderLabel, skipSteps: [8, 9, 11] });
  return added;
}

/**
 * After Bhiwandi Step 13 is done with the LR file + LR number: adds it to the
 * DO's dispatch entry. 'no_order' / 'no_entry' = nothing to add to (yet) — the
 * entry picks it up later (syncBhiwandiLrsForEntry). Throws on a write failure.
 */
export async function linkBhiwandiLr(d: BhiwandiDO, filePath: string, by: string, at: string, lrNumber?: string): Promise<'added' | 'already' | 'no_order' | 'no_entry'> {
  if (!d.orderId) return 'no_order';
  const entries = await orderEntries(d.orderId);
  const e = entryForRound(entries, d.dispatchRound ?? 1);
  if (!e) return 'no_entry';
  const added = await appendLrs(e, entries, [bhiwandiLrItem(d.doNumber, filePath, by, at, lrNumber)], by);
  return added.length ? 'added' : 'already';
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
 * Entry page open / save: adds every Bhiwandi Step 13 LR (or old Step 12 LR) of this entry's order
 * + round that is not in lr_files yet (and was not removed on purpose by
 * mis@ / shishir@). Returns the items added ([] = nothing to do).
 */
export async function syncBhiwandiLrsForEntry(entryId: string, doneBy: string | null): Promise<DispatchLrFile[]> {
  const { data: row, error } = await supabase.from('dispatch_entries').select('order_id, created_by').eq('id', entryId).maybeSingle();
  if (error) throw error;
  if (!row || row.created_by === 'system-import') return [];
  const entries = await orderEntries(row.order_id);
  const e = entries.find(x => x.id === entryId);
  if (!e) return [];
  const round = entryRoundOf(e, entries) || 1;
  const { data: mv, error: mvErr } = await supabase.from('stock_movements').select('do_number, warehouse, dispatch_round')
    .eq('type', 'outward').eq('order_id', row.order_id).not('do_number', 'is', null);
  if (mvErr) throw mvErr;
  const doNos = [...new Set((mv || []).filter(r => (Number(r.dispatch_round) || 1) === round && !isWada(r.warehouse)).map(r => String(r.do_number)))];
  if (!doNos.length) return [];
  // Step 13 rows (new) + old Step 12 rows that carry an LR file (DOs finished before 2026-12-19).
  const { data: steps, error: stErr } = await supabase.from('godown_steps').select('movement_key, do_number, step_no, file_path, lr_number, done_by, done_at')
    .in('movement_key', doNos).in('step_no', [S_LR_CHECK, S_LR]).eq('status', 'done').not('file_path', 'is', null).is('removed_at', null);
  if (stErr) throw stErr;
  if (!steps?.length) return [];
  const have = new Set((e.lrFiles || []).map(f => f.url));
  const { data: removedLog } = await supabase.from('activity_log').select('changes')
    .eq('module', 'dispatch_entries').eq('record_id', entryId).ilike('record_label', `%${BHIWANDI_LR_REMOVED_LABEL}%`);
  const removed = new Set((removedLog || []).map(r => (r.changes as any)?.bhiwandi_lr_url?.old).filter(Boolean));
  const items = steps
    .map(s => bhiwandiLrItem(String(s.do_number || s.movement_key), s.file_path as string, s.done_by, s.done_at, s.lr_number))
    .filter(i => !have.has(i.url) && !removed.has(i.url));
  if (!items.length) return [];
  return appendLrs(e, entries, items, doneBy);
}
