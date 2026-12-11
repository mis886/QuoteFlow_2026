import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Search } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { supabase, uploadPublicFile } from '../lib/supabase';
import { fetchAllRows } from '../lib/fetchAll';
import { fmtIST, doerLabel, normalizeSearchText } from '../lib/utils';
import { logActivity } from '../lib/activityLog';
import { useAppStore } from '../store';
import {
  SAMPLING_STEPS, SAMPLING_DONE, SamplingCard, SamplingColumn, SamplingStepRecord, SamplingStepRow, SamplingStepState,
  buildSamplingCard, canClickSamplingStep, fmtDelay, isSampleOnBoard, lastDoneStep, mapSamplingStepFromDB,
  markableStep, sampleStepRows, samplingColumnLabel, samplingStepDef, samplingStepLoginsText, statusOptionsFor,
  S09_STEP, S09_AUTO_DONE_BY, STATUS_YES, canMarkS09Manually, isS09Auto, s09EmailState,
  followupDueFor, stepRequirementMissing, HOLD_STATUS, canDeleteSamplingSteps, stepActualError,
} from '../lib/samplingFlow';
import { runSamplePI } from '../lib/samplePI';
import { SamplingDrawer, LotCoaEdit, PiEdit, DispatchEdit, FeedbackEdit, StepEdit, drawerProducts } from './SamplingDrawer';
import { SampleEmailModal } from './SampleEmailModal';

// Sampling FMS board (?view=board) — same look as the Dispatch Board's List:
// step tiles S01–S11 + Done (click to filter, click again to clear) and one
// row per sample; a row click opens SamplingDrawer. Only samples
// isSampleOnBoard() allows are shown AND can be written (created on or after
// BOARD_START_DATE). All rules live in samplingFlow.ts.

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
  // Phase 6 step inputs — the same samples columns the sample form saves.
  cost?: number | null;               // S06 Sample Cost
  pi_date?: string | null;            // S06
  pi_validity?: string | null;        // S06
  gst_type?: string | null;           // S06
  gst_rate?: number | null;           // S06
  pi_email_sent_at?: string | null;   // S06 Email PI
  sent_date?: string | null;          // S07 Dispatch Date
  sent_by?: string | null;            // S07
  followup_due?: string | null;       // S07 → Dispatch Date + 3
  courier_details?: string | null;    // S08 Courier
  pod_file?: string | null;           // S10
  outcome?: string | null;            // S11
  notes?: string | null;              // S11 (same column as Remarks, as Record Feedback)
  status?: string | null;             // S11
  sample_products?: Array<{
    id?: string; product_name: string | null; quantity: number; unit: string; sort_order: number;
    lot_no?: string | null; coa_url?: string | null; coa_file_name?: string | null;
    rate?: number | null; no_of_pkg?: string | null;
  }> | null;
}

const sampleNoOf = (s: BoardSample) => s.sample_no?.trim() || s.id;

// Pills (same look as the Dispatch Board's pills).
export type SamplingPill = 'all' | 'hold' | 'free' | 'paid' | 'delayed' | 'feedback' | 'done';
const SAMPLING_PILLS: { key: SamplingPill; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'hold', label: 'On hold' },           // current step put on hold ("✗ No")
  { key: 'free', label: 'Free Sample' },       // S01 status
  { key: 'paid', label: 'Paid Sample' },       // S01 status
  { key: 'delayed', label: 'Delayed' },        // current step is late
  { key: 'feedback', label: 'Awaiting feedback' }, // current step is S11
  { key: 'done', label: 'Done' },              // all 11 steps done
];
// Same classes as Dispatch.tsx pillCls.
const pillCls = (active: boolean) => `px-[11px] py-1 rounded-[3px] text-[11.5px] font-medium cursor-pointer transition-colors whitespace-nowrap select-none max-md:py-[9px] max-md:text-[13px] max-md:shrink-0 ${active ? 'bg-white text-blk font-semibold shadow-[0_1px_3px_rgba(0,0,0,0.08)]' : 'text-g600 hover:text-blk'}`;

/** Header stat boxes — the Sampling page shows them top right while the Board is open. */
export interface SamplingHeaderCounts { inProgress: number; delayed: number; onHold: number; done: number; emailSent: number }

/** "Pine Oil 85 × 1 L", one per product (legacy single-product row as fallback). */
function productLines(s: BoardSample): string[] {
  const ps = [...(s.sample_products || [])].sort((a, b) => a.sort_order - b.sort_order);
  const list = ps.length ? ps.map(p => ({ name: p.product_name || '', qty: p.quantity, unit: p.unit }))
    : [{ name: s.product_name || '', qty: s.quantity, unit: s.unit }];
  return list.map(p => `${p.name || '—'}${p.qty > 0 ? ` × ${p.qty} ${p.unit}` : ''}`);
}

const fmtStamp = (iso?: string | null) => iso ? fmtIST(new Date(iso), 'dd MMM yyyy, hh:mm a') : '—';

type DotKind = SamplingStepState | 'late' | 'hold';
const DOT_CLS: Record<DotKind, string> = {
  done: 'bg-[#107E3E]',
  current: 'bg-[#2563EB] ring-[3px] ring-[#2563EB]/30',
  late: 'bg-[#BB0000] ring-[3px] ring-[#BB0000]/30',
  hold: 'bg-[#E9730C] ring-[3px] ring-[#E9730C]/30',   // same orange as the Dispatch Board
  upcoming: 'bg-g300',
};
const DOT_WORD: Record<DotKind, string> = { done: 'Done', current: 'Now', late: 'Now · late', hold: 'On hold', upcoming: 'Waiting' };
const dotKind = (r: SamplingStepRow): DotKind => r.onHold ? 'hold' : r.state === 'current' && r.late ? 'late' : r.state;

function Dots({ card, size = 9 }: { card: SamplingCard; size?: number }) {
  return (
    <div className="flex items-center justify-center gap-[2px]">
      {card.rows.map(r => {
        const k = dotKind(r);
        return <span key={r.def.no} title={`${r.def.code} · ${r.def.what} · ${DOT_WORD[k]}`}
          style={{ width: size, height: size }} className={`rounded-full shrink-0 box-border ${DOT_CLS[k]}`} />;
      })}
    </div>
  );
}

/** Time Delay of the current step (Now − Planned), red when late; Done → green "Done". */
function DelayCell({ card }: { card: SamplingCard }) {
  if (card.column === SAMPLING_DONE) return <span className="text-[11.5px] font-semibold text-[#0B5C2A]">Done</span>;
  // On hold: no running delay (as Dispatch).
  if (card.onHold) return <span className="text-[11.5px] font-semibold text-[#B45309]">On hold</span>;
  const d = card.current?.delayMs;
  if (d === undefined) return <span className="text-g400 text-[11px]">—</span>;
  return <span className={`font-mono text-[12px] ${card.late ? 'text-[#9A0000] font-bold' : 'text-g700'}`}>{fmtDelay(d)}</span>;
}

/** Orange "On hold" badge (reason on hover). */
function HoldBadge({ reason }: { reason?: string }) {
  return (
    <span title={reason ? `On hold — ${reason}` : 'On hold'}
      className="inline-flex items-center gap-1 rounded-[3px] bg-[#FFF3E0] text-[#B45309] border border-[#E9730C]/40 px-1.5 py-[1px] text-[10.5px] font-semibold max-w-full">
      <span className="w-[6px] h-[6px] rounded-full bg-[#E9730C] shrink-0" />
      <span className="truncate">On hold{reason ? ` · ${reason}` : ''}</span>
    </span>
  );
}

function StepCell({ card }: { card: SamplingCard }) {
  const title = card.column === SAMPLING_DONE ? 'All steps done' : samplingStepDef(card.column).what;
  return (
    <div className="flex flex-col items-center gap-[2px] min-w-0">
      <span className="font-mono text-[9.5px] font-bold tracking-[1px] text-g500">{samplingColumnLabel(card.column)}</span>
      <span className="text-[13px] text-blk truncate max-w-full" title={title}>{title}</span>
      {card.onHold && <HoldBadge reason={card.current?.record?.holdReason} />}
    </div>
  );
}

// Sample No 120 · Timestamp 150 · Customer · Product 280 · Current step 190 · Progress 150 · Time Delay 110
const GRID = 'grid grid-cols-[minmax(120px,120fr)_minmax(150px,150fr)_minmax(280px,280fr)_minmax(190px,190fr)_minmax(150px,150fr)_minmax(110px,110fr)] gap-x-1 px-3 text-center';
const GRID_MIN_W = 'min-w-[1040px]';

export function SamplingBoard({ samples, loading, onSamplesChanged, onHeaderCounts, canDelete = false, onDeleteSample }: {
  samples: BoardSample[];
  loading: boolean;
  /** Reload the samples after the drawer saved Lot no / COA / Tracking ID. */
  onSamplesChanged?: () => Promise<void> | void;
  /** The header stat boxes' numbers (In progress / On hold / Delayed / Done / Email sent). */
  onHeaderCounts?: (c: SamplingHeaderCounts) => void;
  /** Drawer header Delete — the List's own Delete (confirm box included); true once deleted. */
  canDelete?: boolean;
  onDeleteSample?: (id: string) => Promise<boolean>;
}) {
  const navigate = useNavigate();
  const [pill, setPill] = useState<SamplingPill>('all');
  const [search, setSearch] = useState('');
  const { user, data, activeDoer } = useAppStore() as any;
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
    // Safety: board start date, login, allowed Status.
    if (!isSampleOnBoard(s)) { setNotice({ kind: 'err', text: 'This sample is not on the board.' }); return; }
    if (stepNo === S09_STEP && !(manualS09 && canMarkS09Manually(userEmail))) {
      setNotice({ kind: 'err', text: 'S09 completes when Email to Client is sent (or mis@ / shishir@: "Mark S09 done").' }); return;
    }
    if (!canClickSamplingStep(userEmail, stepNo)) { setNotice({ kind: 'err', text: `Only ${samplingStepLoginsText(stepNo)} can mark this step.` }); return; }
    if (!statusOptionsFor(stepNo).includes(status)) { setNotice({ kind: 'err', text: 'Pick a Status first.' }); return; }
    setBusy(true);
    try {
      const cur = markableStep(await freshRows(s));
      if (!cur || cur.def.no !== stepNo || cur.onHold) { await changedElsewhere(); return; }
      // S07 needs a saved Dispatch Date, S08 a saved Tracking ID — checked on the saved row.
      if (stepNo === 7 || stepNo === 8) {
        const { data: fresh, error: fErr } = await supabase.from('samples').select('sent_date, tracking_number').eq('id', s.id).maybeSingle();
        if (fErr) throw fErr;
        const missing = stepRequirementMissing(stepNo, fresh || {});
        if (missing) { setNotice({ kind: 'err', text: missing }); await onSamplesChanged?.(); return; }
      }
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
    // A step that was put on hold and then resumed goes back ON HOLD (like
    // Dispatch's undo of a Resume) — the hold reason is kept.
    const backToHold = !!row.record.holdAt;
    const what = backToHold
      ? `Status "${row.status}"${when ? `, done ${when}` : ''}${by} will be removed and ${row.def.code} goes back On hold (reason: ${row.record.holdReason || '—'}).`
      : `Status "${row.status}"${when ? `, done ${when}` : ''}${by} will be removed.`;
    if (!window.confirm(`Undo ${row.def.code} ${row.def.what}?\n\n${what}${warn}`)) return;
    setBusy(true);
    try {
      const fresh = await freshRows(s);
      const last = lastDoneStep(fresh);
      // Never undo the step before one that is on hold — undo the hold first.
      if (!last?.record || last.record.id !== row.record.id || markableStep(fresh)?.onHold) { await changedElsewhere(); return; }
      if (backToHold) {
        const { data: updated, error } = await supabase.from('sampling_steps')
          .update({ status: HOLD_STATUS, done_at: null, done_by: null, resumed_at: null })
          .eq('id', last.record.id).not('done_at', 'is', null).select('*');
        if (error) throw error;
        if (!updated?.length) { await changedElsewhere(); return; }
        logActivity({ module: 'sampling_steps', recordId: s.id, action: 'update', before: { ...last.record }, after: updated[0],
          recordLabel: `${sampleNoLabel(s)} · ${row.def.code} ${row.def.what} · Undone — back On hold (reason: ${row.record.holdReason || '—'})` });
      } else {
        const { data: deleted, error } = await supabase.from('sampling_steps').delete().eq('id', last.record.id).select('id');
        if (error) throw error;
        if (!deleted?.length) { await changedElsewhere(); return; }
        logActivity({ module: 'sampling_steps', recordId: s.id, recordLabel: `${sampleNoLabel(s)} · ${row.def.code} ${row.def.what} · Undone`, action: 'delete', before: { ...last.record } });
      }
      await reloadSteps();
      setNotice({ kind: 'ok', text: backToHold ? `${row.def.code} undone — back On hold.` : `${row.def.code} undone.` });
    } catch (err: any) {
      setNotice({ kind: 'err', text: `Could not undo: ${err?.message || 'check your connection'}` });
    } finally {
      setBusy(false);
    }
  };

  // ── On hold (copy of Dispatch) ──────────────────────────────────────────
  // "✗ No" → the CURRENT step's row is saved as status "On hold" with no
  // Actual + reason / who / when. "Resume (Yes)" → the same row becomes "Yes"
  // with Actual = now (resumed_at = now; the hold fields stay). "Undo hold"
  // → the row is deleted, the step is back to normal. Same logins as the step.
  const holdGuard = (s: BoardSample, stepNo: number) => {
    if (!isSampleOnBoard(s)) { setNotice({ kind: 'err', text: 'This sample is not on the board.' }); return false; }
    if (stepNo === S09_STEP || stepNo === 1) { setNotice({ kind: 'err', text: 'This step has no On hold.' }); return false; }
    if (!canClickSamplingStep(userEmail, stepNo)) { setNotice({ kind: 'err', text: `Only ${samplingStepLoginsText(stepNo)} can mark this step.` }); return false; }
    return true;
  };

  const holdStep = async (s: BoardSample, stepNo: number, reason: string) => {
    const why = reason.trim();
    if (busy || !holdGuard(s, stepNo)) return false;
    if (!why) { setNotice({ kind: 'err', text: 'Write a short reason for the hold.' }); return false; }
    setBusy(true);
    try {
      const cur = markableStep(await freshRows(s));
      if (!cur || cur.def.no !== stepNo || cur.onHold) { await changedElsewhere(); return false; }
      const at = new Date().toISOString();
      const row = {
        sample_id: s.id, step_no: stepNo, status: HOLD_STATUS,
        planned_at: cur.plannedAt ?? null, done_at: null, done_by: null,
        hold_reason: why, hold_by: userEmail || null, hold_at: at,
      };
      const { data: inserted, error } = await supabase.from('sampling_steps').insert(row).select('*');
      if (error?.code === '23505') { await changedElsewhere(); return false; }
      if (error) throw error;
      const def = samplingStepDef(stepNo);
      logActivity({ module: 'sampling_steps', recordId: s.id, action: 'insert', after: inserted?.[0] ?? row,
        recordLabel: `${sampleNoLabel(s)} · ${def.code} ${def.what} · On hold — ${why}` });
      await reloadSteps();
      setNotice({ kind: 'ok', text: `${def.code} put on hold.` });
      return true;
    } catch (err: any) {
      setNotice({ kind: 'err', text: `Could not save: ${err?.message || 'check your connection'}` });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const resumeStep = async (s: BoardSample, stepNo: number) => {
    if (busy || !holdGuard(s, stepNo)) return;
    setBusy(true);
    try {
      const cur = markableStep(await freshRows(s));
      const rec = cur?.record;
      if (!cur || cur.def.no !== stepNo || !cur.onHold || !rec) { await changedElsewhere(); return; }
      // S07 / S08 still need their saved Dispatch Date / Tracking ID.
      if (stepNo === 7 || stepNo === 8) {
        const { data: fresh, error: fErr } = await supabase.from('samples').select('sent_date, tracking_number').eq('id', s.id).maybeSingle();
        if (fErr) throw fErr;
        const missing = stepRequirementMissing(stepNo, fresh || {});
        if (missing) { setNotice({ kind: 'err', text: missing }); await onSamplesChanged?.(); return; }
      }
      const at = new Date().toISOString();
      const { data: updated, error } = await supabase.from('sampling_steps')
        .update({ status: STATUS_YES, done_at: at, done_by: userEmail || null, resumed_at: at })
        .eq('id', rec.id).is('done_at', null).select('*');
      if (error) throw error;
      if (!updated?.length) { await changedElsewhere(); return; }
      const def = samplingStepDef(stepNo);
      logActivity({ module: 'sampling_steps', recordId: s.id, action: 'update', before: { ...rec }, after: updated[0],
        recordLabel: `${sampleNoLabel(s)} · ${def.code} ${def.what} · Resumed (Yes) — hold reason: ${rec.holdReason || '—'}` });
      await reloadSteps();
      setNotice({ kind: 'ok', text: `${def.code} resumed and done.` });
    } catch (err: any) {
      setNotice({ kind: 'err', text: `Could not save: ${err?.message || 'check your connection'}` });
    } finally {
      setBusy(false);
    }
  };

  const undoHold = async (s: BoardSample, stepNo: number) => {
    if (busy || !holdGuard(s, stepNo)) return;
    const def = samplingStepDef(stepNo);
    if (!window.confirm(`Undo the hold on ${def.code} ${def.what}?\n\nThe hold is removed and ${def.code} is back to normal (not done).`)) return;
    setBusy(true);
    try {
      const cur = markableStep(await freshRows(s));
      const rec = cur?.record;
      if (!cur || cur.def.no !== stepNo || !cur.onHold || !rec) { await changedElsewhere(); return; }
      const { data: deleted, error } = await supabase.from('sampling_steps').delete().eq('id', rec.id).is('done_at', null).select('id');
      if (error) throw error;
      if (!deleted?.length) { await changedElsewhere(); return; }
      logActivity({ module: 'sampling_steps', recordId: s.id, action: 'delete', before: { ...rec },
        recordLabel: `${sampleNoLabel(s)} · ${def.code} ${def.what} · Hold undone (reason was: ${rec.holdReason || '—'})` });
      await reloadSteps();
      setNotice({ kind: 'ok', text: `Hold on ${def.code} undone.` });
    } catch (err: any) {
      setNotice({ kind: 'err', text: `Could not undo: ${err?.message || 'check your connection'}` });
    } finally {
      setBusy(false);
    }
  };

  // ── ✏ Edit step ─────────────────────────────────────────────────────────
  // A done step: Status (S01 Free/Paid; others stay "Yes"), Actual, and the
  // hold reason if it was on hold. An on-hold step: the hold reason only.
  // The later steps' Planned / Time Delay follow from the new Actual (they
  // are worked out from the Actuals); their stored planned_at is refreshed too.
  const editStep = async (s: BoardSample, stepNo: number, ed: StepEdit): Promise<string> => {
    if (busy) return 'Busy — try again.';
    if (!isSampleOnBoard(s)) return 'This sample is not on the board.';
    if (!canClickSamplingStep(userEmail, stepNo)) return `Only ${samplingStepLoginsText(stepNo)} can edit ${samplingStepDef(stepNo).code}.`;
    setBusy(true);
    try {
      const fresh = await freshRows(s);
      const row = fresh.find(r => r.def.no === stepNo);
      const rec = row?.record;
      if (!row || !rec || (row.state !== 'done' && !row.onHold)) { await changedElsewhere(); return 'Changed on another screen.'; }
      const def = row.def;
      const patch: Record<string, any> = {};
      const changes: string[] = [];
      if (row.state === 'done') {
        const status = stepNo === 1 ? ed.status : rec.status;
        if (!statusOptionsFor(stepNo).includes(status)) return 'Pick a Status.';
        const err = stepActualError(fresh, stepNo, ed.doneAt, s.created_at, Date.now());
        if (err) return err;
        if (status !== rec.status) { patch.status = status; changes.push(`Status ${rec.status} → ${status}`); }
        const oldAt = rec.doneAt || '';
        // The input has minutes only: changed = a different minute.
        const minute = (iso: string) => Math.floor(new Date(iso).getTime() / 60000);
        if (minute(ed.doneAt) !== minute(oldAt)) {
          patch.done_at = new Date(ed.doneAt).toISOString();
          // Resume (Yes) = done at the resume moment — keep them together.
          if (rec.resumedAt) patch.resumed_at = patch.done_at;
          changes.push(`Actual ${fmtStamp(oldAt)} → ${fmtStamp(patch.done_at)}`);
        }
      }
      if (rec.holdAt) {
        const why = ed.holdReason.trim();
        if (!why) return 'The hold reason can’t be empty.';
        if (why !== (rec.holdReason || '')) { patch.hold_reason = why; changes.push(`Hold reason "${rec.holdReason || ''}" → "${why}"`); }
      }
      if (!changes.length) return 'Nothing changed.';
      const { data: updated, error } = await supabase.from('sampling_steps').update(patch).eq('id', rec.id).select('*');
      if (error) throw error;
      if (!updated?.length) { await changedElsewhere(); return 'Changed on another screen.'; }
      logActivity({ module: 'sampling_steps', recordId: s.id, action: 'update', before: { ...rec }, after: updated[0],
        recordLabel: `${sampleNoLabel(s)} · Edited ${def.code}: ${changes.join('; ')}` });
      // Refresh the stored Planned of this step and the ones after it.
      if (patch.done_at) {
        const { data: all } = await supabase.from('sampling_steps').select('*').eq('sample_id', s.id);
        const recs = (all || []).map(mapSamplingStepFromDB);
        for (const r of sampleStepRows(s.created_at, recs, Date.now())) {
          if (r.def.no < stepNo || !r.record || !r.plannedAt) continue;
          if (r.record.plannedAt && Math.abs(new Date(r.record.plannedAt).getTime() - new Date(r.plannedAt).getTime()) < 1000) continue;
          await supabase.from('sampling_steps').update({ planned_at: r.plannedAt }).eq('id', r.record.id);
        }
      }
      await reloadSteps();
      setNotice({ kind: 'ok', text: `${def.code} edited.` });
      return '';
    } catch (err: any) {
      return `Could not save: ${err?.message || 'check your connection'}`;
    } finally {
      setBusy(false);
    }
  };

  // ── 🗑 Delete step — mis@ / shishir@ only ──────────────────────────────
  // Deletes this step's row AND every later step's row (sampling_steps only;
  // the sample's own fields are never touched). This step is current again.
  const deleteSteps = async (s: BoardSample, stepNo: number) => {
    if (busy) return;
    if (!isSampleOnBoard(s) || !canDeleteSamplingSteps(userEmail)) { setNotice({ kind: 'err', text: 'Only mis@ / shishir@ can delete steps.' }); return; }
    const mine = records.filter(r => r.sampleId === s.id && r.stepNo >= stepNo).sort((a, b) => a.stepNo - b.stepNo);
    if (!mine.some(r => r.stepNo === stepNo)) return;
    const code = (n: number) => samplingStepDef(n).code;
    const later = mine.filter(r => r.stepNo !== stepNo).map(r => code(r.stepNo));
    const s09Note = mine.some(r => r.stepNo === S09_STEP) && !mine.some(r => r.stepNo === 8) && s.email_sent_at
      ? `\n\nNote: Email to Client was already sent, so S09 will mark itself done again the next time the board is opened.` : '';
    if (!window.confirm(`Delete ${code(stepNo)}${later.length ? ` and also ${later.join(', ')}` : ''}? This can't be undone.\n\n${code(stepNo)} becomes the current step again. Only the step records are removed — the sample's own details (lot, tracking, POD…) stay.${s09Note}`)) return;
    setBusy(true);
    try {
      const { data: deleted, error } = await supabase.from('sampling_steps').delete().eq('sample_id', s.id).gte('step_no', stepNo).select('*');
      if (error) throw error;
      if (!deleted?.length) { await changedElsewhere(); return; }
      const removed = [...deleted].sort((a: any, b: any) => a.step_no - b.step_no).map((r: any) => code(r.step_no));
      logActivity({ module: 'sampling_steps', recordId: s.id, action: 'delete', before: { rows: deleted },
        recordLabel: `${sampleNoLabel(s)} · Deleted steps: ${removed.join(', ')}` });
      await reloadSteps();
      setNotice({ kind: 'ok', text: `Deleted ${removed.join(', ')}. ${code(stepNo)} is the current step again.` });
    } catch (err: any) {
      setNotice({ kind: 'err', text: `Could not delete: ${err?.message || 'check your connection'}` });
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

  /**
   * Phase 6 step inputs. Each one: switch + login check, write the SAME
   * columns the sample form writes, History Log, reload. `what` names the
   * fields in the messages. Returns true when saved.
   */
  const saveStepFields = async (s: BoardSample, stepNo: number, what: string, write: () => Promise<{ before: any; after: any } | null>) => {
    if (busy) return false;
    if (!isSampleOnBoard(s) || !canClickSamplingStep(userEmail, stepNo)) {
      setNotice({ kind: 'err', text: `Only ${samplingStepLoginsText(stepNo)} can edit ${what}.` }); return false;
    }
    setBusy(true);
    try {
      const log = await write();
      if (log) logActivity({ module: 'samples', recordId: s.id, recordLabel: s.cust, action: 'update', before: log.before, after: log.after });
      await onSamplesChanged?.();
      setNotice({ kind: 'ok', text: `${what} saved.` });
      return true;
    } catch (err: any) {
      setNotice({ kind: 'err', text: `Could not save ${what}: ${err?.message || 'check your connection'}` });
      return false;
    } finally {
      setBusy(false);
    }
  };
  const updateSample = async (s: BoardSample, patch: Record<string, any>) => {
    const { error } = await supabase.from('samples').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', s.id);
    if (error) throw error;
  };
  const pick = (s: BoardSample, keys: string[]) => Object.fromEntries(keys.map(k => [k, (s as any)[k] ?? null]));

  /** S08: Courier → samples.courier_details, Tracking ID → samples.tracking_number (the form's own columns). */
  const saveTracking = (s: BoardSample, tracking: string, courier: string) =>
    saveStepFields(s, 8, 'Courier / Tracking ID', async () => {
      const patch = { tracking_number: tracking.trim() || null, courier_details: courier.trim() || null };
      await updateSample(s, patch);
      return { before: pick(s, Object.keys(patch)), after: patch };
    });

  /** S06: Rate per product (sample_products.rate), Sample Cost + PI fields (samples). */
  const savePI = (s: BoardSample, ed: PiEdit) =>
    saveStepFields(s, 6, 'Rate / PI', async () => {
      const before: any = pick(s, ['cost', 'pi_date', 'pi_validity', 'gst_type', 'gst_rate']);
      const after: any = {
        cost: parseFloat(ed.cost) || 0,
        pi_date: ed.piDate || null,
        pi_validity: ed.piValidity.trim() || '3 DAYS',
        gst_type: ed.gstType === 'CGST_SGST' ? 'CGST_SGST' : 'IGST',
        gst_rate: ed.gstRate.trim() === '' ? 18 : (parseFloat(ed.gstRate) || 0),
      };
      const rb: any[] = [], ra: any[] = [];
      for (const r of ed.rates) {
        if (!r.product.id) continue;
        const rate = r.rate.trim() === '' ? null : (parseFloat(r.rate) || 0);
        if (rate === (r.product.rate ?? null)) continue;
        const { error } = await supabase.from('sample_products').update({ rate }).eq('id', r.product.id).eq('sample_id', s.id);
        if (error) throw error;
        rb.push({ product_name: r.product.name, rate: r.product.rate ?? null });
        ra.push({ product_name: r.product.name, rate });
      }
      await updateSample(s, after);
      if (ra.length) { before.products = rb; after.products = ra; }
      return { before, after };
    });

  /** S06: PI PDF / DOCX — the existing runSamplePI (saved values; the drawer saves first). */
  const makePI = async (s: BoardSample, kind: 'pdf' | 'docx') => {
    if (busy) return;
    if (!isSampleOnBoard(s) || !canClickSamplingStep(userEmail, 6)) { setNotice({ kind: 'err', text: `Only ${samplingStepLoginsText(6)} can make the PI.` }); return; }
    setBusy(true);
    try {
      const userName = activeDoer?.display_name || user?.user_metadata?.full_name || user?.email || '';
      const { saveWarning } = await runSamplePI(kind, s.id, data?.customers || [], userName);
      if (saveWarning) setNotice({ kind: 'err', text: saveWarning });
      await onSamplesChanged?.();
    } catch (err: any) {
      setNotice({ kind: 'err', text: `Could not make the PI: ${err?.message || err}` });
    } finally {
      setBusy(false);
    }
  };

  /** S06: Email PI — the Email to Client window in PI-only mode. */
  const [piEmailFor, setPiEmailFor] = useState<BoardSample | null>(null);
  const openEmailPI = (s: BoardSample) => {
    if (!isSampleOnBoard(s) || !canClickSamplingStep(userEmail, 6)) { setNotice({ kind: 'err', text: `Only ${samplingStepLoginsText(6)} can email the PI.` }); return; }
    setPiEmailFor(s);
  };

  /** S07: Dispatch Date → sent_date (+ followup_due = date + 3, as the form), Sent By → sent_by. */
  const saveDispatch = (s: BoardSample, ed: DispatchEdit) =>
    saveStepFields(s, 7, 'Dispatch Date / Sent By', async () => {
      const patch = {
        sent_date: ed.sentDate || null,
        followup_due: ed.sentDate ? followupDueFor(ed.sentDate) : (s.followup_due ?? null),
        sent_by: ed.sentBy.trim() || null,
      };
      await updateSample(s, patch);
      return { before: pick(s, Object.keys(patch)), after: patch };
    });

  /** S10: POD → samples.pod_file, same bucket + path (<id>/pod.<ext>) as the form. */
  const savePod = (s: BoardSample, file: File) =>
    saveStepFields(s, 10, 'POD', async () => {
      const ext = file.name.split('.').pop() || 'bin';
      const { data: url, error: upErr } = await uploadPublicFile('sample-attachments', `${s.id}/pod.${ext}`, file);
      if (upErr || !url) throw new Error(`upload failed: ${upErr?.message || 'no URL'}`);
      await updateSample(s, { pod_file: url });
      return { before: { pod_file: s.pod_file ?? null }, after: { pod_file: url } };
    });

  /** S11: exactly today's Record Feedback (Sampling.tsx FeedbackModal). */
  const saveFeedback = (s: BoardSample, ed: FeedbackEdit) =>
    saveStepFields(s, 11, 'Feedback', async () => {
      const newStatus = ed.outcome === 'approved' ? 'approved' : 'rejected';
      const patch = { outcome: ed.outcome, status: newStatus, feedback_received: true, notes: ed.notes.trim() || null };
      const at = new Date().toISOString();
      const { error } = await supabase.from('samples').update({ ...patch, updated_at: at }).eq('id', s.id);
      if (error) throw error;
      await supabase.from('sample_status_history').insert({ sample_id: s.id, status: newStatus, changed_at: at });
      return { before: pick(s, ['outcome', 'status', 'notes']), after: patch };
    });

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

  // ── Pills + search (filters only, on data the board already has) ────────
  // Search and the pill narrow the samples first; the step tiles, their
  // counts and the header boxes then work on what is left — so a pill, a
  // tile and the search combine (e.g. Paid Sample + STEP 06).
  type BoardCardRow = typeof cards[number];
  const s01Status = (c: BoardCardRow) => (c.card.rows[0]?.state === 'done' ? c.card.rows[0].status || '' : '');
  const PILL_TEST: Record<SamplingPill, (c: BoardCardRow) => boolean> = {
    all: () => true,
    hold: c => c.card.onHold,
    free: c => s01Status(c) === 'Free Sample',
    paid: c => s01Status(c) === 'Paid Sample',
    delayed: c => c.card.late,
    feedback: c => c.card.column === 11,
    done: c => c.card.column === SAMPLING_DONE,
  };
  const q = normalizeSearchText(search.trim());
  const searchHit = (s: BoardSample) => !q || [
    s.sample_no || s.id, s.cust, s.product_name, s.lot_no, s.tracking_number,
    ...(s.sample_products || []).flatMap(p => [p.product_name, p.lot_no]),
  ].some(v => normalizeSearchText(v || '').includes(q));
  const searched = cards.filter(c => searchHit(c.sample));
  const pillCounts = Object.fromEntries(SAMPLING_PILLS.map(p => [p.key, searched.filter(PILL_TEST[p.key]).length])) as Record<SamplingPill, number>;
  const pillCards = searched.filter(PILL_TEST[pill]);

  // Header stat boxes (shown in the page header) — follow the pill + search, like Dispatch.
  const headerCounts: SamplingHeaderCounts = {
    inProgress: pillCards.filter(c => c.card.column !== SAMPLING_DONE).length,
    delayed: pillCards.filter(c => c.card.late).length,
    onHold: pillCards.filter(c => c.card.onHold).length,
    done: pillCards.filter(c => c.card.column === SAMPLING_DONE).length,
    emailSent: pillCards.filter(c => !!c.sample.email_sent_at).length,
  };
  const headerKey = JSON.stringify(headerCounts);
  useEffect(() => { onHeaderCounts?.(headerCounts); }, [headerKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const tiles = [...SAMPLING_STEPS.map(s => s.no as SamplingColumn), SAMPLING_DONE].map(col => {
    const list = pillCards.filter(c => c.card.column === col);
    return {
      col,
      // Same tile label as the Dispatch Board: "STEP 01" … "STEP 11", "DONE".
      top: col === SAMPLING_DONE ? 'DONE' : `STEP ${String(col).padStart(2, '0')}`,
      title: col === SAMPLING_DONE ? 'All steps done' : samplingStepDef(col).what,
      count: list.length,
      delayed: list.filter(c => c.card.late).length,
    };
  });
  const shown = stepFilter === 'all' ? pillCards : pillCards.filter(c => c.card.column === stepFilter);
  const open = (c: typeof cards[number]) => setOpenId(c.sample.id);
  // The drawer stays open even if a filter hides its sample.
  const opened = openId ? cards.find(c => c.sample.id === openId) : undefined;

  return (<>
    {/* Pills · search · legend — same bar as the Dispatch Board */}
    <div className="flex items-center gap-2 px-6 py-2.5 mt-4 bg-white border-b border-g200 flex-wrap max-md:px-4">
      <div className="flex gap-[1px] bg-g100 border border-g200 rounded p-[2px] max-md:w-full max-md:overflow-x-auto">
        {SAMPLING_PILLS.map(p => (
          <div key={p.key} role="button" tabIndex={0} onClick={() => setPill(p.key)}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPill(p.key); } }}
            className={pillCls(pill === p.key)}>{p.label} ({pillCounts[p.key]})</div>
        ))}
      </div>
      <div className="w-px h-[18px] bg-g200 shrink-0 mx-1 max-md:hidden"></div>
      <div className="flex items-center gap-1.5 bg-white border border-g200 rounded px-2 h-7 min-w-[280px] transition-colors focus-within:border-red-mrt focus-within:ring-2 focus-within:ring-red-lt max-md:min-w-0 max-md:basis-full max-md:h-10">
        <Search size={11} className="text-g400 shrink-0" />
        <input
          type="text"
          placeholder="Sample No, customer, product, lot no, tracking ID…"
          value={search}
          onChange={e => setSearch(e.target.value)}
          className="bg-transparent border-none outline-none font-sans text-xs text-blk w-full placeholder:text-g400 max-md:text-[16px]"
        />
      </div>
      <div className="ml-auto flex items-center gap-3 text-[11px] text-g600 whitespace-nowrap max-md:ml-0 max-md:flex-wrap max-md:text-[12px] max-md:gap-y-1">
        <span className="inline-flex items-center gap-1"><span className="w-[7px] h-[7px] rounded-full bg-[#107E3E]" />On time</span>
        <span className="inline-flex items-center gap-1"><span className="w-[7px] h-[7px] rounded-full bg-[#BB0000]" />Delayed</span>
        <span className="inline-flex items-center gap-1"><span className="w-[7px] h-[7px] rounded-full bg-[#E9730C]" />On hold</span>
      </div>
    </div>

    <div className="flex-1 min-h-0 flex flex-col px-6 pb-5 pt-[14px] gap-3 max-md:flex-none max-md:px-4">
      {stepsError && (
        <div className="text-[11.5px] text-red-700 bg-red-50 border border-red-200 rounded-[4px] px-3 py-1.5">Could not load the steps: {stepsError}</div>
      )}

      {notice && (
        <div className={`fixed bottom-5 right-5 z-[60] max-w-[420px] text-[12.5px] font-medium rounded-[6px] px-4 py-2.5 shadow-lg ${notice.kind === 'ok' ? 'bg-[#E8F5E9] text-[#0B5C2A] border border-[#107E3E]/30' : 'bg-red-50 text-red-700 border border-red-200'}`}>
          {notice.text}
        </div>
      )}

      {/* Step tiles — click to show only that step, click again to show all.
          Same tile as the Dispatch Board (sizes, fonts, colours, one-line name
          cut with "…" + full name on hover). Always ONE row of 12: equal widths
          filling the row; when the screen is too narrow (phones) it scrolls sideways. */}
      <div className="flex gap-[6px] shrink-0 overflow-x-auto max-md:-mx-4 max-md:px-4 max-md:pb-1 max-md:snap-x">
        {tiles.map(t => {
          const on = stepFilter === t.col;
          return (
            <button key={t.col} type="button" onClick={() => setStepFilter(on ? 'all' : t.col)} aria-pressed={on}
              title={on ? 'Click again to show all steps' : undefined}
              className={`flex-1 basis-0 min-w-[84px] text-left rounded-[6px] p-[7px_8px] border transition-colors max-md:flex-none max-md:w-[118px] max-md:shrink-0 max-md:snap-start max-md:p-[9px_10px] ${on ? 'border-red-mrt bg-red-lt' : 'border-g200 bg-white hover:bg-g100'}`}>
              <div className="flex items-start justify-between gap-1">
                <span className="font-mono text-[12px] leading-none font-bold tracking-[0.3px] text-red-mrt whitespace-nowrap">{t.top}</span>
                <span className={`text-[15px] font-bold leading-none ${t.count ? 'text-blk' : 'text-g400'}`}>{t.count}</span>
              </div>
              <div className="text-[11px] text-g700 truncate mt-[3px] max-md:text-[12px]" title={t.title}>{t.title}</div>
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
            {c.card.onHold && <div><HoldBadge reason={c.card.current?.record?.holdReason} /></div>}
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
        {(['done', 'current', 'late', 'hold', 'upcoming'] as const).map(k => (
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
          onHold={(stepNo, reason) => holdStep(opened.sample, stepNo, reason)}
          onResume={stepNo => resumeStep(opened.sample, stepNo)}
          onUndoHold={stepNo => undoHold(opened.sample, stepNo)}
          onEditStep={(stepNo, ed) => editStep(opened.sample, stepNo, ed)}
          canDeleteSteps={canDeleteSamplingSteps(userEmail)}
          onDeleteStep={stepNo => deleteSteps(opened.sample, stepNo)}
          onEdit={() => navigate(`/sampling/new?id=${encodeURIComponent(opened.sample.id)}&from=board`)}
          canDelete={canDelete && !!onDeleteSample}
          onDelete={async () => { if (onDeleteSample && await onDeleteSample(opened.sample.id)) setOpenId(null); }}
          onSaveLotCoa={edits => saveLotCoa(opened.sample, edits)}
          onSaveTracking={(tracking, courier) => saveTracking(opened.sample, tracking, courier)}
          onSavePI={ed => savePI(opened.sample, ed)}
          onMakePI={kind => makePI(opened.sample, kind)}
          onEmailPI={() => openEmailPI(opened.sample)}
          onSaveDispatch={ed => saveDispatch(opened.sample, ed)}
          onSavePod={file => savePod(opened.sample, file)}
          onSaveFeedback={ed => saveFeedback(opened.sample, ed)}
        />
      )}

      {/* S06 Email PI — the Email to Client window in PI-only mode (z above the drawer). */}
      {piEmailFor && (() => {
        const first = drawerProducts(piEmailFor)[0];
        return (
          <div className="relative z-[70]">
            <SampleEmailModal
              piOnly
              withPI
              sampleId={piEmailFor.id}
              sampleNo={piEmailFor.sample_no}
              customerName={piEmailFor.cust}
              productName={first?.name || piEmailFor.product_name || ''}
              quantity={String(first?.qty ?? '')}
              unit={first?.unit || piEmailFor.unit || 'g'}
              lotNo={first?.lotNo || ''}
              sentDate={piEmailFor.sent_date || ''}
              followupDue={piEmailFor.followup_due || ''}
              courier={piEmailFor.courier_details || ''}
              trackingNumber={piEmailFor.tracking_number || ''}
              sentBy={piEmailFor.sent_by || ''}
              podUrl={null}
              podFileName=""
              coas={[]}
              onClose={() => setPiEmailFor(null)}
              onSent={() => { setNotice({ kind: 'ok', text: 'Proforma Invoice emailed.' }); onSamplesChanged?.(); }}
            />
          </div>
        );
      })()}
    </div>
  </>);
}
