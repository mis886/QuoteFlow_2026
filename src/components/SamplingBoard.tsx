import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { supabase, uploadPublicFile } from '../lib/supabase';
import { fetchAllRows } from '../lib/fetchAll';
import { fmtIST, doerLabel } from '../lib/utils';
import { logActivity } from '../lib/activityLog';
import { useAppStore } from '../store';
import {
  SAMPLING_STEPS, SAMPLING_DONE, SamplingCard, SamplingColumn, SamplingStepRecord, SamplingStepRow, SamplingStepState,
  BOARD_TEST_MODE, TEST_CUSTOMER_NAME, buildSamplingCard, canClickSamplingStep, fmtDelay, isSampleOnBoard, lastDoneStep, mapSamplingStepFromDB,
  markableStep, sampleStepRows, samplingColumnLabel, samplingStepDef, samplingStepLoginsText, statusOptionsFor,
  S09_STEP, S09_AUTO_DONE_BY, STATUS_YES, canMarkS09Manually, isS09Auto, s09EmailState,
} from '../lib/samplingFlow';
import { SamplingDrawer, LotCoaEdit } from './SamplingDrawer';

// Sampling FMS board (?view=board) — same look as the Dispatch Board's List:
// step tiles S01–S11 + Done (click to filter, click again to clear) and one
// row per sample; a row click opens SamplingDrawer. Only samples
// isSampleOnBoard() allows are shown AND can be written (test mode: ZZ TEST
// CUSTOMER only). All rules live in samplingFlow.ts.

/** The fields of a samples row the board needs (Sampling.tsx loads them with select('*')). */
export interface BoardSample {
  id: string;
  sample_no?: string | null;
  cust: string;
  customer_id?: string | null;
  client_email?: string | null;
  tracking_number?: string | null;
  lot_no?: string | null;
  coa_file?: string | null;
  email_sent_at?: string | null;   // last "Email to Client" send (SampleEmailModal) — drives S09
  product_name: string;
  quantity: number;
  unit: string;
  created_at?: string | null;
  sample_products?: Array<{
    id?: string; product_name: string | null; quantity: number; unit: string; sort_order: number;
    lot_no?: string | null; coa_url?: string | null; coa_file_name?: string | null;
  }> | null;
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

export function SamplingBoard({ samples, loading, onSamplesChanged }: {
  samples: BoardSample[];
  loading: boolean;
  /** Reload the samples after the drawer saved Lot no / COA / Tracking ID. */
  onSamplesChanged?: () => Promise<void> | void;
}) {
  const { user, data } = useAppStore() as any;
  const userEmail: string = (user?.email ?? '').trim().toLowerCase();

  // Time Delay is hh:mm:ss, so the clock ticks every second.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);

  // sampling_steps — loaded on open, every minute (marks made by someone else
  // show up without a page reload) and after every save here.
  const [records, setRecords] = useState<SamplingStepRecord[]>([]);
  const [stepsError, setStepsError] = useState('');
  const reloadSteps = () => fetchAllRows(() => supabase.from('sampling_steps').select('*').order('id')).then(({ data: rows, error }) => {
    if (error) { setStepsError(error.message || 'Could not load the steps'); return; }
    setStepsError('');
    setRecords((rows || []).map(mapSamplingStepFromDB));
  });
  // The samples are refreshed on the same minute tick, so an Email to Client
  // sent from another tab reaches S09 without a page reload.
  const refreshSamples = useRef(onSamplesChanged);
  refreshSamples.current = onSamplesChanged;
  useEffect(() => {
    reloadSteps();
    const t = setInterval(() => { reloadSteps(); refreshSamples.current?.(); }, 60000);
    return () => clearInterval(t);
  }, []);

  const [stepFilter, setStepFilter] = useState<SamplingColumn | 'all'>('all');

  // ── Drawer + saving ─────────────────────────────────────────────────────
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(null), 6000); return () => clearTimeout(t); }, [notice]);
  const sampleNoLabel = (s: BoardSample) => s.sample_no?.trim() || s.id;

  // What is saved right now for this one sample (the screen can be a minute old).
  const freshRows = async (s: BoardSample) => {
    const { data: rows, error } = await supabase.from('sampling_steps').select('*').eq('sample_id', s.id);
    if (error) throw error;
    return sampleStepRows(s.created_at, (rows || []).map(mapSamplingStepFromDB), Date.now());
  };
  const changedElsewhere = async () => {
    await reloadSteps();
    setNotice({ kind: 'err', text: 'This sample changed on another screen. Screen refreshed — please check and try again.' });
  };

  /**
   * Status dropdown → save the CURRENT step (only that one, in order).
   * S09 has no dropdown: it completes from Email to Client (below), or by
   * "Mark S09 done (informed another way)" → manualS09 (mis@ / shishir@ only).
   */
  const markStep = async (s: BoardSample, stepNo: number, status: string, manualS09 = false) => {
    if (busy) return;
    // Safety: test mode / go-live switch, login, allowed Status.
    if (!isSampleOnBoard(s)) { setNotice({ kind: 'err', text: 'This sample is not on the board.' }); return; }
    if (stepNo === S09_STEP && !(manualS09 && canMarkS09Manually(userEmail))) {
      setNotice({ kind: 'err', text: 'S09 completes when Email to Client is sent (or mis@ / shishir@: "Mark S09 done").' }); return;
    }
    if (!canClickSamplingStep(userEmail, stepNo)) { setNotice({ kind: 'err', text: `Only ${samplingStepLoginsText(stepNo)} can mark this step.` }); return; }
    if (!statusOptionsFor(stepNo).includes(status)) { setNotice({ kind: 'err', text: 'Pick a Status first.' }); return; }
    setBusy(true);
    try {
      const cur = markableStep(await freshRows(s));
      if (!cur || cur.def.no !== stepNo) { await changedElsewhere(); return; }
      const row = {
        sample_id: s.id, step_no: stepNo, status,
        planned_at: cur.plannedAt ?? null,
        done_at: new Date().toISOString(),
        done_by: userEmail || null,
      };
      const { data: inserted, error } = await supabase.from('sampling_steps').insert(row).select('*');
      if (error?.code === '23505') { await changedElsewhere(); return; }
      if (error) throw error;
      const def = samplingStepDef(stepNo);
      const how = manualS09 ? ' (manual — informed another way)' : '';
      logActivity({ module: 'sampling_steps', recordId: s.id, recordLabel: `${sampleNoLabel(s)} · ${def.code} ${def.what} · ${status}${how}`, action: 'insert', after: inserted?.[0] ?? row });
      await reloadSteps();
      setNotice({ kind: 'ok', text: `${def.code} saved.` });
    } catch (err: any) {
      setNotice({ kind: 'err', text: `Could not save: ${err?.message || 'check your connection'}` });
    } finally {
      setBusy(false);
    }
  };

  /** Undo = delete the LAST done step's row (its Status + Actual). */
  const undoStep = async (s: BoardSample, row: SamplingStepRow) => {
    if (busy || !row.record) return;
    if (!isSampleOnBoard(s) || !canClickSamplingStep(userEmail, row.def.no)) { setNotice({ kind: 'err', text: `Only ${samplingStepLoginsText(row.def.no)} can undo ${row.def.code}.` }); return; }
    const when = row.doneAt ? fmtIST(new Date(row.doneAt), 'dd MMM, hh:mm a') : '';
    const by = row.doneBy ? (isS09Auto(row) ? ' automatically (Email to Client)' : ` by ${doerLabel(row.doneBy, data?.roster || [])}`) : '';
    // S09: while an Email to Client sent after S08 exists, the automatic rule
    // would mark S09 again — say so (it is not redone during this visit).
    const rowsNow = sampleStepRows(s.created_at, records.filter(r => r.sampleId === s.id && r.stepNo !== S09_STEP), Date.now());
    const s09Again = row.def.no === S09_STEP && s09EmailState(rowsNow, s.email_sent_at).kind === 'due';
    const warn = s09Again ? `\n\nNote: Email to Client was sent after S08, so S09 will mark itself done again the next time the board is opened. To redo S09, undo S08 as well.` : '';
    if (!window.confirm(`Undo ${row.def.code} ${row.def.what}?\n\nStatus "${row.status}"${when ? `, done ${when}` : ''}${by} will be removed.${warn}`)) return;
    setBusy(true);
    try {
      const last = lastDoneStep(await freshRows(s));
      if (!last?.record || last.record.id !== row.record.id) { await changedElsewhere(); return; }
      const { data: deleted, error } = await supabase.from('sampling_steps').delete().eq('id', last.record.id).select('id');
      if (error) throw error;
      if (!deleted?.length) { await changedElsewhere(); return; }
      logActivity({ module: 'sampling_steps', recordId: s.id, recordLabel: `${sampleNoLabel(s)} · ${row.def.code} ${row.def.what} · Undone`, action: 'delete', before: { ...last.record } });
      await reloadSteps();
      setNotice({ kind: 'ok', text: `${row.def.code} undone.` });
    } catch (err: any) {
      setNotice({ kind: 'err', text: `Could not undo: ${err?.message || 'check your connection'}` });
    } finally {
      setBusy(false);
    }
  };

  /**
   * S03: each product's Lot no + COA → sample_products.lot_no / coa_url /
   * coa_file_name, the same columns, storage bucket and file path
   * (<sampleId>/coa-<n>.<ext>) the New Sample form uses. The first product's
   * values are mirrored to samples.lot_no / coa_file, as the form does.
   */
  const saveLotCoa = async (s: BoardSample, edits: LotCoaEdit[]) => {
    if (busy) return;
    if (!isSampleOnBoard(s) || !canClickSamplingStep(userEmail, 3)) { setNotice({ kind: 'err', text: `Only ${samplingStepLoginsText(3)} can edit Lot no / COA.` }); return; }
    setBusy(true);
    try {
      const before: any[] = [];
      const after: any[] = [];
      let first: { lot_no: string | null; coa_url: string | null } | null = null;
      for (const ed of [...edits].sort((a, b) => a.product.sortOrder - b.product.sortOrder)) {
        const p = ed.product;
        if (!p.id) continue;
        const patch: Record<string, any> = { lot_no: ed.lotNo.trim() || null };
        if (ed.coaFile) {
          const ext = ed.coaFile.name.split('.').pop() || 'bin';
          const { data: url, error: upErr } = await uploadPublicFile('sample-attachments', `${s.id}/coa-${p.sortOrder}.${ext}`, ed.coaFile);
          if (upErr || !url) throw new Error(`COA upload failed for ${p.name || 'product'}: ${upErr?.message || 'no URL'}`);
          patch.coa_url = url;
          patch.coa_file_name = ed.coaFile.name;
        }
        const changed = (patch.lot_no ?? '') !== (p.lotNo.trim() || '') || 'coa_url' in patch;
        if (changed) {
          const { error } = await supabase.from('sample_products').update(patch).eq('id', p.id).eq('sample_id', s.id);
          if (error) throw error;
          before.push({ product_name: p.name, lot_no: p.lotNo || null, coa_url: p.coaUrl || null });
          after.push({ product_name: p.name, lot_no: patch.lot_no, coa_url: patch.coa_url ?? (p.coaUrl || null) });
        }
        if (!first) first = { lot_no: patch.lot_no, coa_url: patch.coa_url ?? (p.coaUrl || null) };
      }
      if (first && (first.lot_no !== (s.lot_no ?? null) || first.coa_url !== (s.coa_file ?? null))) {
        const { error } = await supabase.from('samples').update({ lot_no: first.lot_no, coa_file: first.coa_url, updated_at: new Date().toISOString() }).eq('id', s.id);
        if (error) throw error;
      }
      if (after.length) {
        logActivity({ module: 'samples', recordId: s.id, recordLabel: s.cust, action: 'update', before: { products: before }, after: { products: after } });
      }
      await onSamplesChanged?.();
      setNotice({ kind: 'ok', text: 'Lot no / COA saved.' });
    } catch (err: any) {
      setNotice({ kind: 'err', text: `Could not save Lot no / COA: ${err?.message || 'check your connection'}` });
    } finally {
      setBusy(false);
    }
  };

  /** S08: Tracking ID → samples.tracking_number (the form's own column). */
  const saveTracking = async (s: BoardSample, tracking: string) => {
    if (busy) return;
    if (!isSampleOnBoard(s) || !canClickSamplingStep(userEmail, 8)) { setNotice({ kind: 'err', text: `Only ${samplingStepLoginsText(8)} can edit the Tracking ID.` }); return; }
    setBusy(true);
    try {
      const value = tracking.trim() || null;
      const { error } = await supabase.from('samples').update({ tracking_number: value, updated_at: new Date().toISOString() }).eq('id', s.id);
      if (error) throw error;
      logActivity({ module: 'samples', recordId: s.id, recordLabel: s.cust, action: 'update', before: { tracking_number: s.tracking_number ?? null }, after: { tracking_number: value } });
      await onSamplesChanged?.();
      setNotice({ kind: 'ok', text: 'Tracking ID saved.' });
    } catch (err: any) {
      setNotice({ kind: 'err', text: `Could not save the Tracking ID: ${err?.message || 'check your connection'}` });
    } finally {
      setBusy(false);
    }
  };

  // Newest sample first, like the Sampling list.
  const onBoard = useMemo(() => samples.filter(isSampleOnBoard)
    .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || '')), [samples]);
  const cards = onBoard.map(s => ({ sample: s, card: buildSamplingCard(s, records, now) }));

  // ── S09 automatic: Email to Client sent after S08 → S09 = "Yes" ─────────
  // Runs whenever the steps or the samples are (re)loaded. Each sample +
  // email time is tried at most once per visit (so an Undo of S09 is not
  // redone at once). Re-checked against the saved steps right before saving;
  // Actual = the email's own send time, so the delay is right even if the
  // board is opened later.
  const s09Tried = useRef(new Set<string>());
  useEffect(() => {
    const due = onBoard.filter(s => {
      const rows = sampleStepRows(s.created_at, records.filter(r => r.sampleId === s.id), Date.now());
      return s09EmailState(rows, s.email_sent_at).kind === 'due' && !s09Tried.current.has(`${s.id}|${s.email_sent_at}`);
    });
    if (!due.length) return;
    for (const s of due) s09Tried.current.add(`${s.id}|${s.email_sent_at}`);
    (async () => {
      let saved = 0;
      for (const s of due) {
        try {
          if (!isSampleOnBoard(s)) continue;
          const rows = await freshRows(s);
          const st = s09EmailState(rows, s.email_sent_at);
          const cur = markableStep(rows);
          if (st.kind !== 'due' || !cur || cur.def.no !== S09_STEP) continue;
          const row = { sample_id: s.id, step_no: S09_STEP, status: STATUS_YES, planned_at: cur.plannedAt ?? null, done_at: st.emailAt, done_by: S09_AUTO_DONE_BY };
          const { data: inserted, error } = await supabase.from('sampling_steps').insert(row).select('*');
          if (error?.code === '23505') continue;   // another screen saved it first
          if (error) throw error;
          saved++;
          logActivity({ module: 'sampling_steps', recordId: s.id, action: 'insert', after: inserted?.[0] ?? row,
            recordLabel: `${sampleNoLabel(s)} · S09 Inform Details to Client · Yes (auto — Email to Client sent ${fmtIST(new Date(st.emailAt), 'dd MMM, hh:mm a')})` });
        } catch (err) {
          console.error(`S09 auto-complete failed for ${s.id}:`, err);
        }
      }
      if (saved) { await reloadSteps(); setNotice({ kind: 'ok', text: `S09 marked done automatically (Email to Client sent after S08).` }); }
    })();
    // freshRows / reloadSteps are stable enough here; re-run only on new data.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [records, onBoard]);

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
  const open = (c: typeof cards[number]) => setOpenId(c.sample.id);
  const opened = openId ? cards.find(c => c.sample.id === openId) : undefined;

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

      {notice && (
        <div className={`fixed bottom-5 right-5 z-[60] max-w-[420px] text-[12.5px] font-medium rounded-[6px] px-4 py-2.5 shadow-lg ${notice.kind === 'ok' ? 'bg-[#E8F5E9] text-[#0B5C2A] border border-[#107E3E]/30' : 'bg-red-50 text-red-700 border border-red-200'}`}>
          {notice.text}
        </div>
      )}

      {/* Step tiles — click to show only that step, click again to show all.
          Two rows of 6 so every step name shows in full (wraps, never cut). */}
      <div className="grid grid-cols-6 max-lg:grid-cols-4 gap-[6px] shrink-0 max-md:flex max-md:overflow-x-auto max-md:-mx-4 max-md:px-4 max-md:pb-1 max-md:snap-x">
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
              <div className="text-[11px] text-g700 leading-snug break-words mt-[3px] max-md:text-[12px]">{t.title}</div>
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
              className={`${GRID} items-center py-[10px] border-b border-g200 last:border-b-0 hover:bg-g100 focus:bg-g100 focus:outline-none cursor-pointer transition-colors`}>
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
        <span className="ml-auto text-g500">{shown.length} shown · click a row for its steps</span>
      </div>

      {opened && (
        <SamplingDrawer
          key={opened.sample.id}
          sample={opened.sample}
          card={opened.card}
          customers={data?.customers || []}
          roster={data?.roster || []}
          userEmail={userEmail}
          busy={busy}
          onClose={() => setOpenId(null)}
          onMark={(stepNo, status) => markStep(opened.sample, stepNo, status)}
          onMarkS09Manual={() => markStep(opened.sample, S09_STEP, STATUS_YES, true)}
          onUndo={row => undoStep(opened.sample, row)}
          onSaveLotCoa={edits => saveLotCoa(opened.sample, edits)}
          onSaveTracking={tracking => saveTracking(opened.sample, tracking)}
        />
      )}
    </div>
  );
}
