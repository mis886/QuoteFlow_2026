import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Plus, Search, FlaskConical, Clock, CheckCircle2, XCircle, X, Loader2 } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { SamplingBoard, type SamplingHeaderCounts } from '../components/SamplingBoard';
import { SLIM_FORM_PATH } from '../lib/samplingFlow';
import { supabase } from '../lib/supabase';
import { fetchAllRows } from '../lib/fetchAll';
import { useAppStore } from '../store';
import { Button } from '../components/ui';
import { EntryDateFilter } from '../components/EntryDateFilter';
import FloatingHorizontalScrollbar from '../components/FloatingHorizontalScrollbar';
import { localDateStr, canDeleteRecords, nameTier, normalizeSearchText, isInDateRange } from '../lib/utils';
import { logActivity } from '../lib/activityLog';

// ─── Types ────────────────────────────────────────────────────────────────────

type SampleStatus = 'pending' | 'dispatched' | 'delivered' | 'approved' | 'rejected';
type SampleOutcome = 'approved' | 'rejected' | 'reformulation_needed';

interface Sample {
  id: string;
  sample_no?: string | null;   // user-facing number (SAM-2026-0001), filled by a DB trigger; id stays the internal key
  enq_ref?: string | null;
  quote_ref?: string | null;
  cust: string;
  customer_id?: string | null;   // customers row this sample belongs to (id first, cust name is the fallback)
  product_name: string;
  product_grade?: string | null;
  quantity: number;
  unit: string;
  sent_date?: string | null;
  followup_due?: string | null;
  courier_details?: string | null;
  cost: number;
  status: SampleStatus;
  feedback_received: boolean;
  outcome?: SampleOutcome | null;
  notes?: string | null;
  sent_by?: string | null;
  coa_file?: string | null;
  lot_no?: string | null;
  email_sent_at?: string | null;
  pi_email_sent_at?: string | null;   // Email to Client sent with the Proforma Invoice attached
  created_at?: string | null;
  created_by?: string | null;
  sample_products?: Array<{
    id: string;
    product_name: string | null;
    grade: string | null;
    lot_no: string | null;
    coa_url: string | null;
    coa_file_name?: string | null;   // original name of the uploaded COA
    quantity: number;
    unit: string;
    rate?: number | null;
    no_of_pkg?: string | null;
    sort_order: number;
  }> | null;
}

const UNITS = ['g', 'ml', 'kg', 'L'];

// ─── Helpers ──────────────────────────────────────────────────────────────────

// "PI emailed 7 Dec" tag — shown once Email to Client was sent with the PI attached.
function PIEmailedTag({ at }: { at?: string | null }) {
  if (!at) return null;
  const d = new Date(at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  return (
    <span title={`Proforma Invoice emailed ${new Date(at).toLocaleString('en-IN')}`}
      className="inline-flex items-center px-2 py-0.5 rounded-[3px] text-[10px] font-semibold bg-sky-50 text-sky-700 border border-sky-200 whitespace-nowrap max-md:text-[11.5px]">
      PI emailed {d}
    </span>
  );
}

// COA file name for the list when sample_products.coa_file_name is empty
// (COAs uploaded before it existed, legacy samples.coa_file): the URL's last part, URL-decoded, without a leading
// timestamp ("1733212345678_") or UUID ("<uuid>-") an upload added.
function coaFileName(url: string): string {
  let name = (url.split(/[?#]/)[0].split('/').pop() || '').trim();
  try { name = decodeURIComponent(name); } catch { /* keep as is */ }
  const stripped = name
    .replace(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[-_]/i, '')
    .replace(/^\d{10,}[-_]/, '');
  return stripped || name || 'COA';
}

// The number users see for a sample; the internal id only when sample_no is empty.
function sampleNo(s: { id: string; sample_no?: string | null }): string {
  return s.sample_no?.trim() || s.id;
}

function fmtDate(d?: string | null): string {
  if (!d) return '—';
  const [y, m, day] = d.split('-');
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  return `${parseInt(day, 10)} ${months[parseInt(m, 10) - 1]} ${y}`;
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function SampleStatusBadge({ status }: { status: SampleStatus }) {
  const cfg: Record<SampleStatus, { bg: string; dot: string; label: string }> = {
    pending:    { bg: 'bg-yellow-50 text-yellow-700',  dot: 'bg-yellow-400',  label: 'Pending' },
    dispatched: { bg: 'bg-purple-50 text-purple-700',  dot: 'bg-purple-500',  label: 'Dispatched' },
    delivered:  { bg: 'bg-blue-50 text-blue-700',      dot: 'bg-blue-500',    label: 'Delivered' },
    approved:   { bg: 'bg-emerald-50 text-emerald-700',dot: 'bg-emerald-500', label: 'Approved' },
    rejected:   { bg: 'bg-red-50 text-red-700',        dot: 'bg-red-500',     label: 'Rejected' },
  };
  const c = cfg[status] ?? cfg.pending;
  return (
    <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[3px] text-[10.5px] font-semibold whitespace-nowrap ${c.bg}`}>
      <span className={`w-[5px] h-[5px] rounded-full shrink-0 ${c.dot}`} />
      {c.label}
    </span>
  );
}

function FollowUpCell({ date, resolved }: { date?: string | null; resolved: boolean }) {
  if (resolved) return <span className="font-mono text-[11px] text-g400">{fmtDate(date)}</span>;
  if (!date) return <span className="text-g400 text-[11px]">—</span>;
  const today = localDateStr(new Date());
  const diff = Math.ceil((new Date(date).getTime() - new Date(today).getTime()) / 86400000);
  return (
    <div className="flex flex-col gap-0.5">
      <span className="font-mono text-[11px]">{fmtDate(date)}</span>
      {diff < 0 && (
        <span className="inline-flex items-center px-1.5 py-0.5 rounded-[3px] text-[9px] font-bold uppercase tracking-wide bg-red-50 text-red-700 whitespace-nowrap w-fit">
          Overdue
        </span>
      )}
      {diff >= 0 && diff <= 3 && (
        <span className="inline-flex items-center px-1.5 py-0.5 rounded-[3px] text-[9px] font-bold uppercase tracking-wide bg-amber-50 text-amber-700 whitespace-nowrap w-fit">
          Due Soon
        </span>
      )}
    </div>
  );
}

function StatCard({ label, value, color, icon }: {
  label: string; value: number;
  color: 'purple' | 'amber' | 'green' | 'red' | 'yellow';
  icon: React.ReactNode;
}) {
  const cfg = {
    purple: { border: 'border-t-purple-500', iconBg: 'bg-purple-50', iconText: 'text-purple-500' },
    amber:  { border: 'border-t-amber-500',  iconBg: 'bg-amber-50',  iconText: 'text-amber-500'  },
    green:  { border: 'border-t-emerald-500',iconBg: 'bg-emerald-50',iconText: 'text-emerald-500' },
    red:    { border: 'border-t-red-500',    iconBg: 'bg-red-50',    iconText: 'text-red-500'    },
    yellow: { border: 'border-t-yellow-400', iconBg: 'bg-yellow-50', iconText: 'text-yellow-500' },
  };
  const c = cfg[color];
  return (
    <div className={`bg-white rounded-[10px] border border-g200 border-t-[3px] ${c.border} p-5 flex flex-col gap-2 shadow-sm`}>
      <div className="flex items-start justify-between gap-2">
        <div className="font-mono text-[10px] font-bold tracking-[1.5px] uppercase text-g500 max-md:text-[11px] max-md:tracking-[0.5px]">{label}</div>
        <div className={`w-8 h-8 rounded-[6px] flex items-center justify-center shrink-0 ${c.iconBg}`}>
          <span className={c.iconText}>{icon}</span>
        </div>
      </div>
      <div className="font-sans text-[28px] leading-none font-bold text-blk tracking-tight">{value}</div>
    </div>
  );
}

// ─── Feedback Modal ───────────────────────────────────────────────────────────

function FeedbackModal({ sample, onClose, onSaved }: {
  sample: Sample;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [outcome, setOutcome] = useState<SampleOutcome | null>(sample.outcome ?? null);
  const [notes, setNotes] = useState(sample.notes || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handleSave = async () => {
    if (!outcome) { setError('Please select an outcome.'); return; }
    setSaving(true);
    setError('');
    const newStatus: SampleStatus = outcome === 'approved' ? 'approved' : 'rejected';
    const patch = {
      outcome,
      status: newStatus,
      feedback_received: true,
      notes: notes.trim() || null,
      updated_at: new Date().toISOString(),
    };
    const { error: err } = await supabase
      .from('samples')
      .update(patch)
      .eq('id', sample.id);
    setSaving(false);
    if (err) { setError(err.message); return; }
    await supabase.from('sample_status_history').insert({
      sample_id: sample.id,
      status: newStatus,
      changed_at: patch.updated_at,
    });
    logActivity({ module: 'samples', recordId: sample.id, recordLabel: sample.cust, action: 'update', before: sample, after: { ...sample, ...patch } });
    onSaved();
  };

  const outcomes: { value: SampleOutcome; label: string; activeClass: string; inactiveClass: string }[] = [
    {
      value: 'approved',
      label: '✓ Approved',
      activeClass: 'bg-emerald-600 text-white border-emerald-600',
      inactiveClass: 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:border-emerald-400',
    },
    {
      value: 'rejected',
      label: '✗ Rejected',
      activeClass: 'bg-red-600 text-white border-red-600',
      inactiveClass: 'bg-red-50 text-red-700 border-red-200 hover:border-red-400',
    },
    {
      value: 'reformulation_needed',
      label: '↺ Reformulation',
      activeClass: 'bg-amber-500 text-white border-amber-500',
      inactiveClass: 'bg-amber-50 text-amber-700 border-amber-200 hover:border-amber-400',
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center animate-in fade-in duration-200"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      {/* Phones: full screen, close button 40px. */}
      <div className="bg-white rounded-lg shadow-xl w-full max-w-md overflow-hidden flex flex-col border border-g300 max-md:h-full max-md:max-w-none max-md:rounded-none max-md:border-0">
        {/* Header */}
        <div className="p-4 border-b border-g200 flex items-center justify-between bg-white">
          <div>
            <div className="font-mono text-[9px] font-bold tracking-[3px] uppercase text-red-mrt mb-0.5">Record Feedback</div>
            <div className="font-serif text-[18px] text-blk tracking-tight">{sampleNo(sample)}</div>
            <div className="text-[11px] text-g500 mt-0.5 max-md:text-[12.5px]">{sample.product_name}{sample.product_grade ? ` · ${sample.product_grade}` : ''} · {sample.cust}</div>
          </div>
          <button onClick={onClose} aria-label="Close" className="w-7 h-7 flex items-center justify-center rounded text-g400 hover:text-blk hover:bg-g100 transition-colors max-md:w-10 max-md:h-10 max-md:text-g700">
            <X size={16} />
          </button>
        </div>

        <div className="p-4 space-y-4 max-md:flex-1 max-md:overflow-y-auto">
          {error && (
            <div className="text-red-600 text-[11.5px] bg-red-50 border border-red-200 rounded-[3px] px-3 py-2">{error}</div>
          )}

          <div>
            <div className="font-mono text-[9px] font-bold tracking-[2px] uppercase text-g500 mb-2">Outcome</div>
            <div className="grid grid-cols-3 gap-2">
              {outcomes.map(opt => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setOutcome(opt.value)}
                  className={`px-2 py-3 border rounded-[5px] text-[11px] font-bold tracking-wide transition-all max-md:text-[12.5px] ${outcome === opt.value ? opt.activeClass : opt.inactiveClass}`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Notes</label>
            <textarea
              value={notes} onChange={e => setNotes(e.target.value)} rows={4}
              placeholder="Customer feedback, test results, observations..."
              className="w-full font-sans text-[12.5px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt transition-all resize-none max-md:text-[16px]"
            />
          </div>
        </div>

        {/* Footer */}
        <div className="p-4 border-t border-g200 flex items-center justify-end gap-2 bg-g50 max-md:[&>button]:flex-1 max-md:[&>button]:justify-center max-md:[&>button]:h-11">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={saving || !outcome} onClick={handleSave} className="gap-2">
            {saving && <Loader2 size={13} className="animate-spin" />}
            {saving ? 'Saving...' : 'Save Feedback'}
          </Button>
        </div>
      </div>
    </div>
  );
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

type ProductRow = { name: string; lot_no: string | null; coa_url: string | null; coa_file_name: string | null; quantity: number; unit: string };

function getSampleProducts(s: Sample): ProductRow[] {
  if (s.sample_products && s.sample_products.length > 0) {
    return [...s.sample_products]
      .sort((a, b) => a.sort_order - b.sort_order)
      .map(p => ({ name: p.product_name ?? '', lot_no: p.lot_no ?? null, coa_url: p.coa_url ?? null, coa_file_name: p.coa_file_name ?? null, quantity: p.quantity ?? 0, unit: p.unit ?? 'g' }));
  }
  // Fallback to legacy single-product columns on the samples row
  return [{ name: s.product_name ?? '', lot_no: s.lot_no ?? null, coa_url: s.coa_file ?? null, coa_file_name: null, quantity: s.quantity ?? 0, unit: s.unit ?? 'g' }];
}

// ─── Customer · Product cell (same look as the Dispatch board's CustomerCell) ─

// Classes copied from CustomerCell in src/components/DispatchBoard.tsx.
const CUST_CLS = 'text-[13.5px] font-semibold text-blk leading-snug line-clamp-2 break-words max-w-full';
const PROD_CLS = 'text-[12px] text-g600';

// COA file name shown for a product (saved original name, else from the URL).
function coaName(p: ProductRow): string {
  return p.coa_url?.trim() ? (p.coa_file_name?.trim() || coaFileName(p.coa_url)) : '';
}

// Full product line text: "<product> × <qty> <unit> · Lot <lot> · <COA file>" — empty parts skipped.
function productLineText(p: ProductRow): string {
  return [
    `${p.name || '—'}${p.quantity > 0 ? ` × ${p.quantity} ${p.unit}` : ''}`,
    p.lot_no?.trim() ? `Lot ${p.lot_no.trim()}` : '',
    coaName(p),
  ].filter(Boolean).join(' · ');
}

const coaLinkCls = 'text-red-mrt underline decoration-dotted hover:decoration-solid';

// One product line. Table (default): one line, long product / COA names cut
// with "…", full line on hover. wrap (phone cards): the line wraps instead.
function ProductLine({ p, wrap = false }: { p: ProductRow; wrap?: boolean }) {
  const coa = coaName(p);
  const lot = p.lot_no?.trim();
  if (wrap) {
    return (
      <div className="break-words">
        {p.name || '—'}{p.quantity > 0 && ` × ${p.quantity} ${p.unit}`}
        {lot && ` · Lot ${lot}`}
        {coa && <> · <a href={p.coa_url!} target="_blank" rel="noopener noreferrer" className={coaLinkCls}>{coa}</a></>}
      </div>
    );
  }
  return (
    <div title={productLineText(p)} className={`${PROD_CLS} flex min-w-0 max-w-full overflow-hidden whitespace-nowrap leading-[1.5]`}>
      <span className="truncate min-w-[3ch]">{p.name || '—'}</span>
      {p.quantity > 0 && <span className="shrink-0 whitespace-pre"> × {p.quantity} {p.unit}</span>}
      {lot && <span className="shrink-0 whitespace-pre"> · Lot {lot}</span>}
      {coa && <>
        <span className="shrink-0 whitespace-pre"> · </span>
        <a href={p.coa_url!} target="_blank" rel="noopener noreferrer" title={`Open ${coa}`} className={`${coaLinkCls} truncate min-w-[3ch]`}>{coa}</a>
      </>}
    </div>
  );
}

function CustomerProductCell({ cust, prods }: { cust: string; prods: ProductRow[] }) {
  return (
    <div className="flex flex-col items-start gap-[2px] min-w-0">
      <span className={CUST_CLS} title={cust}>{cust || '—'}</span>
      <div className="w-full flex flex-col gap-[1px]">
        {prods.map((p, i) => <ProductLine key={i} p={p} />)}
      </div>
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export function Sampling() {
  const navigate = useNavigate();
  const { user, globalSearchQuery, canSeeEnqQuote } = useAppStore() as any;
  const [search, setSearch] = useState(() => new URLSearchParams(window.location.search).get('q') ?? '');
  const [entryDate, setEntryDate] = useState<string | null>(null);
  const canDelete = canDeleteRecords(user?.email);
  const [samples, setSamples] = useState<Sample[]>([]);
  const [loading, setLoading] = useState(true);
  const [feedbackTarget, setFeedbackTarget] = useState<Sample | null>(null);
  const [tabFilter, setTabFilter] = useState<'all' | SampleStatus>('all');
  const tableScrollRef = useRef<HTMLDivElement>(null);
  // List / Board toggle (Sampling FMS board, ?view=board). The list below is unchanged.
  const [searchParams, setSearchParams] = useSearchParams();
  const view: 'list' | 'board' = searchParams.get('view') === 'board' ? 'board' : 'list';
  // Board header stat boxes — the numbers come from SamplingBoard (pill + search applied).
  const [boardCounts, setBoardCounts] = useState<SamplingHeaderCounts>({ inProgress: 0, delayed: 0, onHold: 0, done: 0, emailSent: 0 });
  const setView = (v: 'list' | 'board') => {
    const next = new URLSearchParams(searchParams);
    if (v === 'board') next.set('view', 'board'); else next.delete('view');
    setSearchParams(next, { replace: true });
  };

  // Also used by the Board drawer's Delete (returns true once deleted).
  const handleDelete = async (id: string): Promise<boolean> => {
    const before = samples.find(s => s.id === id);
    if (!confirm(`Delete sample ${before ? sampleNo(before) : id}? This cannot be undone.`)) return false;
    const { error } = await supabase.from('samples').delete().eq('id', id);
    if (error) { alert(`Could not delete: ${error.message}`); return false; }
    setSamples(prev => prev.filter(s => s.id !== id));
    logActivity({ module: 'samples', recordId: id, recordLabel: before?.cust || id, action: 'delete', before });
    return true;
  };

  const fetchSamples = async () => {
    const { data: rows, error } = await fetchAllRows(() => supabase
      .from('samples')
      .select('*, sample_products(id, product_name, grade, lot_no, coa_url, coa_file_name, quantity, unit, rate, no_of_pkg, sort_order)')
      .order('created_at', { ascending: false })
      .order('id'));
    if (!error && rows) setSamples(rows as Sample[]);
    setLoading(false);
  };

  useEffect(() => { fetchSamples(); }, []);

  // Seed/sync local search from global Topbar query (one-way: global → local only)
  useEffect(() => { setSearch(globalSearchQuery); }, [globalSearchQuery]);

  const today = localDateStr(new Date());
  const thisMonthStart = `${today.slice(0, 7)}-01`;

  const stats = useMemo(() => ({
    pending:          samples.filter(s => s.status === 'pending').length,
    sentThisMonth:    samples.filter(s => s.sent_date && s.sent_date >= thisMonthStart).length,
    awaitingFeedback: samples.filter(s => !s.feedback_received).length,
    approved:         samples.filter(s => s.outcome === 'approved').length,
    rejected:         samples.filter(s => s.outcome === 'rejected' || s.outcome === 'reformulation_needed').length,
  }), [samples, thisMonthStart]);

  const filtered = useMemo(() => {
    let list = samples;
    // 2026-11-24: each status tab shows only its own status — a sample is in
    // exactly one tab (plus All). Approved / Rejected leave Delivered.
    if (!search.trim() && tabFilter !== 'all') list = list.filter(s => s.status === tabFilter);
    list = list.filter(s => isInDateRange(s.created_at, entryDate ? { startDate: entryDate, endDate: entryDate } : null));
    if (search.trim()) {
      const q = search.toLowerCase();
      const qNorm = normalizeSearchText(q);
      list = list.filter(s =>
        s.id.toLowerCase().includes(q) ||
        (s.sample_no ?? '').toLowerCase().includes(q) ||
        normalizeSearchText(s.cust).includes(qNorm) ||
        s.product_name.toLowerCase().includes(q) ||
        (s.lot_no ?? '').toLowerCase().includes(q) ||
        getSampleProducts(s).some(p => p.name.toLowerCase().includes(q) || (p.lot_no ?? '').toLowerCase().includes(q)) ||
        (canSeeEnqQuote && (s.quote_ref ?? '').toLowerCase().includes(q)) ||
        (canSeeEnqQuote && (s.enq_ref ?? '').toLowerCase().includes(q))
      );
      list.sort((a, b) => nameTier(a.cust, q, [a.sample_no, a.id, a.quote_ref, a.enq_ref]) - nameTier(b.cust, q, [b.sample_no, b.id, b.quote_ref, b.enq_ref]));
    }
    return list;
  }, [samples, tabFilter, search, entryDate]);

  const tabCounts = useMemo(() => ({
    all:        samples.length,
    pending:    samples.filter(s => s.status === 'pending').length,
    dispatched: samples.filter(s => s.status === 'dispatched').length,
    delivered:  samples.filter(s => s.status === 'delivered').length,
    approved:   samples.filter(s => s.status === 'approved').length,
    rejected:   samples.filter(s => s.status === 'rejected').length,
  }), [samples]);

  const TabBtn = ({ value, label }: { value: typeof tabFilter; label: string }) => (
    <div
      onClick={() => setTabFilter(value)}
      className={`px-[11px] py-1 rounded-[3px] text-[11.5px] font-medium cursor-pointer transition-colors whitespace-nowrap select-none max-md:py-[9px] max-md:text-[13px] max-md:shrink-0 ${
        tabFilter === value ? 'bg-white text-blk font-semibold shadow-[0_1px_3px_rgba(0,0,0,0.08)]' : 'text-g600 hover:text-blk'
      }`}
    >
      {label} ({tabCounts[value]})
    </div>
  );

  // Desktop table: fixed layout spread over the full width (percentages in
  // <colgroup>), every header on one line, headers and cells left-aligned,
  // every cell vertically centred (like the Dispatch list). Long content is
  // cut with "…" inside its column instead of widening the table.
  const thCls = "font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase text-g500 px-[8px] py-[9px] text-left align-middle whitespace-nowrap overflow-hidden text-ellipsis border-b border-g200";
  const tdCls = "px-[8px] py-[10px] align-middle";
  const tdOneLine = `${tdCls} whitespace-nowrap overflow-hidden text-ellipsis`;
  // Widths: Customer · Product the most, Actions enough for its 3 buttons, the rest even.
  const colWidths = canSeeEnqQuote
    ? ['9%', '33%', '9%', '9%', '9%', '9%', '22%']   // Sample No, Customer · Product, Linked Ref, Sent Date, Follow-Up, Status, Actions
    : ['10%', '36%', '10%', '10%', '10%', '24%'];

  // Row actions — shared by the desktop table and the phone cards (same buttons, same handlers).
  // Only Edit / Record Feedback / Delete here; PI PDF / DOCX / Email to Client are on the sample's Preview step.
  const sampleActions = (s: Sample) => (
    <>
      <Button size="sm" variant="secondary" onClick={() => navigate(`/sampling/new?id=${s.id}`)}>Edit</Button>
      {!s.outcome && (
        <button
          onClick={() => setFeedbackTarget(s)}
          className="font-mono text-[9px] font-bold tracking-[1px] uppercase px-2.5 py-1.5 bg-white border border-g300 rounded-[3px] text-g600 hover:border-red-mrt hover:text-red-mrt transition-colors whitespace-nowrap"
        >
          Record Feedback
        </button>
      )}
      {canDelete && (
        <Button size="sm" variant="ghost" className="text-red-500 hover:text-red-700 hover:bg-red-50" onClick={() => handleDelete(s.id)}>Delete</Button>
      )}
    </>
  );
  // Bigger tap targets for the action buttons inside phone cards.
  const phoneBtns = 'flex gap-2 flex-wrap [&_button]:h-10 [&_button]:px-3 [&_button]:text-[11px]';

  return (
    // Phones (max-md): the whole page scrolls in <main> (no small inner list scroller).
    <div className="flex flex-col h-full animate-in fade-in duration-300 max-md:h-auto">
      {/* Page header */}
      <div className="pt-5 px-6 max-md:px-4">
        <div className="flex items-start justify-between gap-3 max-md:flex-col max-md:items-stretch">
          <div>
            <div className="font-mono text-[9px] font-bold tracking-[3px] uppercase text-red-mrt mb-1">
              Module 04
            </div>
            <h1 className="font-serif text-2xl text-blk tracking-tight leading-tight">
              Sampling <em className="italic text-red-mrt">Tracker</em>
            </h1>
            <p className="text-xs text-g500 mt-1 font-light">New customer samples only · Status tracked per batch</p>
          </div>
          <div className="flex items-center gap-2 mt-1 shrink-0 max-md:flex-col max-md:items-stretch">
            {/* Board only: stat boxes, same as the Dispatch Board header */}
            {view === 'board' && (
              <div className="flex items-stretch gap-2 shrink-0 mr-2 max-md:mr-0 max-md:overflow-x-auto max-md:-mx-4 max-md:px-4 max-md:pb-1">
                {([
                  ['In progress', boardCounts.inProgress, 'bg-white text-blk'],
                  ['Delayed', boardCounts.delayed, 'bg-[#FFEBEE] text-[#9A0000]'],
                  ['On hold', boardCounts.onHold, 'bg-white text-blk'],
                  ['Done', boardCounts.done, 'bg-white text-blk'],
                  ['Email sent', boardCounts.emailSent, 'bg-[#E8F5E9] text-[#0B5C2A]'],
                ] as const).map(([label, count, cls]) => (
                  <div key={label} className={`border border-g200 rounded-[6px] px-3 py-1.5 min-w-[92px] max-md:shrink-0 ${cls}`}>
                    <div className="font-mono text-[8.5px] font-bold tracking-[1.5px] uppercase opacity-80 max-md:text-[10px] max-md:whitespace-nowrap">{label}</div>
                    <div className="text-[22px] font-bold leading-tight">{count}</div>
                  </div>
                ))}
              </div>
            )}
            <div className="flex gap-[1px] bg-g100 border border-g200 rounded p-[2px]">
              {(['list', 'board'] as const).map(v => (
                <button key={v} type="button" onClick={() => setView(v)} aria-pressed={view === v}
                  className={`px-[12px] py-1 rounded-[3px] text-[11.5px] font-medium transition-colors max-md:flex-1 max-md:py-[9px] max-md:text-[13px] ${view === v ? 'bg-white text-blk font-semibold shadow-[0_1px_3px_rgba(0,0,0,0.08)]' : 'text-g600 hover:text-blk'}`}>
                  {v === 'list' ? 'List' : 'Board'}
                </button>
              ))}
            </div>
            {/* List: the original button → full form. Board: slim FMS form (?mode=fms). */}
            {view === 'board' ? (
              <Button onClick={() => navigate(SLIM_FORM_PATH)} variant="primary" className="gap-2 max-md:w-full max-md:justify-center max-md:h-11 max-md:text-[12px]">
                <Plus size={14} className="stroke-2" /> New Sample
              </Button>
            ) : (
            <Button onClick={() => navigate('/sampling/new')} variant="primary" className="gap-2 max-md:w-full max-md:justify-center max-md:h-11 max-md:text-[12px]">
              <Plus size={14} className="stroke-2" /> Log New Sample
            </Button>
            )}
          </div>
        </div>
      </div>

      {view === 'board' ? <SamplingBoard samples={samples} loading={loading} onSamplesChanged={fetchSamples} onHeaderCounts={setBoardCounts}
        canDelete={canDelete} onDeleteSample={handleDelete} /> : <>
      {/* Stat cards */}
      {/* Phones: the five stat cards are one sideways-scrolling row. */}
      <div className="px-6 pt-4 grid grid-cols-5 gap-3 max-md:flex max-md:overflow-x-auto max-md:px-4 max-md:pb-1 max-md:[&>*]:w-[150px] max-md:[&>*]:shrink-0 max-md:[&>*]:p-3">
        <StatCard label="Pending Dispatch"           value={stats.pending}          color="yellow" icon={<Clock size={16} />} />
        <StatCard label="Samples Sent (This Month)"  value={stats.sentThisMonth}    color="purple" icon={<FlaskConical size={16} />} />
        <StatCard label="Awaiting Feedback"          value={stats.awaitingFeedback} color="amber"  icon={<Clock size={16} />} />
        <StatCard label="Approved → Order"           value={stats.approved}         color="green"  icon={<CheckCircle2 size={16} />} />
        <StatCard label="Rejected / Reformulation"   value={stats.rejected}         color="red"    icon={<XCircle size={16} />} />
      </div>

      {/* Filter bar */}
      <div className="flex items-center gap-2 px-6 py-2.5 bg-white border-b border-g200 flex-wrap mt-4 max-md:px-4">
        {/* Phones: status tabs = one sideways-scrolling row. */}
        <div className="flex gap-[1px] bg-g100 border border-g200 rounded p-[2px] max-md:w-full max-md:overflow-x-auto">
          <TabBtn value="all"        label="All" />
          <TabBtn value="dispatched" label="Dispatched" />
          <TabBtn value="pending"    label="Pending" />
          <TabBtn value="delivered"  label="Delivered" />
          <TabBtn value="approved"   label="Approved" />
          <TabBtn value="rejected"   label="Rejected" />
        </div>

        <div className="flex items-center gap-1.5 bg-white border border-g200 rounded px-2 h-7 min-w-[220px] transition-colors focus-within:border-red-mrt focus-within:ring-2 focus-within:ring-red-lt max-md:h-10 max-md:basis-full max-md:min-w-0">
          <Search size={11} className="text-g400 shrink-0" />
          <input
            type="text"
            placeholder="Sample No, customer, product, lot..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="bg-transparent border-none outline-none font-sans text-xs text-blk w-full placeholder:text-g400 max-md:text-[16px]"
          />
        </div>

        <EntryDateFilter value={entryDate} onChange={setEntryDate} />

        <div className="ml-auto font-mono text-[10px] text-g500 max-md:text-[12px]">
          {filtered.length} sample{filtered.length !== 1 ? 's' : ''}
        </div>
      </div>

      {/* Sample register table */}
      <div className="thick-scroll px-6 pb-7 pt-[14px] flex-1 overflow-y-auto max-md:px-4 max-md:flex-none max-md:overflow-visible">
        {/* Phones: one card per sample with the same info and buttons as the table row. */}
        <div className="md:hidden space-y-2">
          {loading ? (
            <div className="flex items-center justify-center gap-2 text-g400 p-8"><Loader2 size={16} className="animate-spin" /><span className="text-[13px]">Loading samples...</span></div>
          ) : filtered.length === 0 ? (
            <div className="bg-white border border-g200 rounded-[4px] p-6 text-center text-g400 text-[13px]">
              {search || tabFilter !== 'all' ? 'No samples match this filter' : 'No samples logged yet — click "+ Log Sample" to get started'}
            </div>
          ) : filtered.map(s => {
            const prods = getSampleProducts(s);
            return (
              <div key={s.id} className="bg-white border border-g200 rounded-[4px] p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[12px] font-bold text-red-mrt">{sampleNo(s)}</span>
                  <div className="flex items-center gap-1.5 flex-wrap justify-end">
                    <PIEmailedTag at={s.pi_email_sent_at} />
                    <SampleStatusBadge status={s.status} />
                  </div>
                </div>
                {/* Customer · Product, as on the desktop table: customer bold, then
                    "<product> × <qty> <unit> · Lot <lot> · <COA file>" per product (wraps on phones). */}
                <div className="text-[14px] font-semibold text-blk mt-1 leading-snug break-words">{s.cust}</div>
                <div className="mt-[2px] space-y-0.5 text-[13px] text-g600">
                  {prods.map((p, i) => <ProductLine key={i} p={p} wrap />)}
                </div>
                <div className="flex items-center flex-wrap gap-x-3 gap-y-1 mt-1.5 text-[12px] text-g600">
                  <span>Sent {fmtDate(s.sent_date)}</span>
                  <span className="inline-flex items-center gap-1">Follow-up <FollowUpCell date={s.followup_due} resolved={!!s.outcome} /></span>
                  {canSeeEnqQuote && (s.quote_ref || s.enq_ref) && <span className="font-mono font-bold text-g600">{s.quote_ref || s.enq_ref}</span>}
                </div>
                <div className={`${phoneBtns} mt-2.5`}>{sampleActions(s)}</div>
                {s.created_by && <div className="text-[12px] text-g500 mt-1.5">By {s.created_by}</div>}
              </div>
            );
          })}
        </div>
        <div ref={tableScrollRef} className="bg-white border border-g200 overflow-x-auto max-md:hidden">
          <table className="w-full table-fixed border-collapse text-[12.5px]">
            <colgroup>{colWidths.map((w, i) => <col key={i} style={{ width: w }} />)}</colgroup>
            <thead className="bg-g100">
              <tr>
                <th className={thCls}>Sample No</th>
                <th className={thCls}>Customer · Product</th>
                {canSeeEnqQuote && (
                <th className={thCls}>Linked Ref</th>
                )}
                <th className={thCls}>Sent Date</th>
                <th className={thCls}>Follow-Up</th>
                <th className={thCls}>Status</th>
                <th className={thCls}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={colWidths.length} className="text-center p-10">
                    <div className="flex items-center justify-center gap-2 text-g400">
                      <Loader2 size={16} className="animate-spin" />
                      <span className="text-[13px]">Loading samples...</span>
                    </div>
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={colWidths.length} className="text-center p-10 text-g400 text-[13px]">
                    {search || tabFilter !== 'all'
                      ? 'No samples match this filter'
                      : 'No samples logged yet — click "+ Log Sample" to get started'}
                  </td>
                </tr>
              ) : (
                filtered.map(s => (
                  <tr key={s.id} className="group border-b border-g100 last:border-b-0 hover:bg-g50 transition-colors">
                    <td className={tdOneLine} title={sampleNo(s)}>
                      <span className="font-mono text-[10.5px] font-bold text-red-mrt">{sampleNo(s)}</span>
                    </td>
                    <td className={tdCls}>
                      <CustomerProductCell cust={s.cust} prods={getSampleProducts(s)} />
                    </td>
                    {canSeeEnqQuote && (
                      <td className={tdOneLine}>
                        {(s.quote_ref || s.enq_ref) ? (
                          <span className="font-mono text-[10.5px] font-bold text-g600" title={s.quote_ref || s.enq_ref || undefined}>{s.quote_ref || s.enq_ref}</span>
                        ) : (
                          <span className="text-g400 text-[11px]">—</span>
                        )}
                      </td>
                    )}
                    <td className={`${tdOneLine} font-mono text-[11px] text-g600`}>
                      {fmtDate(s.sent_date)}
                    </td>
                    <td className={tdOneLine}>
                      <FollowUpCell date={s.followup_due} resolved={!!s.outcome} />
                    </td>
                    <td className={tdOneLine}>
                      <SampleStatusBadge status={s.status} />
                      {s.pi_email_sent_at && <div className="mt-1"><PIEmailedTag at={s.pi_email_sent_at} /></div>}
                    </td>
                    {/* Buttons left-aligned; a long creator email is cut with "…" (full on hover). */}
                    <td className={tdCls}>
                      <div className="flex flex-col gap-[3px] min-w-0">
                        <div className="flex items-center gap-1.5">
                          {sampleActions(s)}
                        </div>
                        {s.created_by && (
                          <span title={s.created_by} className="text-[10px] font-mono text-g400 whitespace-nowrap ml-0.5 block max-w-full truncate">{s.created_by}</span>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
      <FloatingHorizontalScrollbar containerRef={tableScrollRef} />
      </>}

      {/* Modals */}
      {feedbackTarget && (
        <FeedbackModal
          sample={feedbackTarget}
          onClose={() => setFeedbackTarget(null)}
          onSaved={() => { setFeedbackTarget(null); fetchSamples(); }}
        />
      )}
    </div>
  );
}
