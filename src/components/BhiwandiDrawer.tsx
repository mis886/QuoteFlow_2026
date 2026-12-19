import React, { useEffect, useRef, useState } from 'react';
import { Camera, Check, CircleDashed, Paperclip, Undo2, X } from 'lucide-react';
import { doerLabel } from '../lib/utils';
import { fmtDuration } from '../lib/dispatchFlow';
import type { TeamMember } from '../lib/types';
import { fetchInvoiceForDO, type DoInvoice } from '../lib/bhiwandiDispatchLink';
import { BHIWANDI_LOCKED_TIP, type BhiwandiDO, type Checklist, S_LR, S_LR_CHECK, StepNo, StepOutcome, StepView, checklistAllOk, checklistItemsFor, fmtKg, isKgUnit, isValidWeight, lastUndoStep, lrUrl, stepLabel, type StepWeight, weightsComplete } from '../lib/bhiwandiFlow';
import { BhiwandiItem, BhiwandiTimeBar, DoNumberLink, InvoiceValue, LrValue, SoValue, fmtWhen } from './BhiwandiList';
import { ConfirmDialog } from './ConfirmDialog';
import { Button } from './ui';
import { downloadViaBlob, isSupabaseStorageUrl, withDownloadParam } from './DocFileActions';

// Side drawer for one Bhiwandi DO (same look as DispatchDrawer). Full-screen
// on phones. Buttons sit on the current step; logins outside
// BHIWANDI_ACT_EMAILS see them greyed out.

const ms = (iso?: string | null) => (iso ? new Date(iso).getTime() : NaN);
const Field = ({ label, wide, children }: { label: string; wide?: boolean; children: React.ReactNode }) => (
  <div className={wide ? 'col-span-2' : undefined}>
    <div className="font-mono text-[8.5px] font-bold uppercase tracking-[1.5px] text-g400 mb-0.5 max-md:text-[10.5px]">{label}</div>
    <div className="text-blk break-words">{children}</div>
  </div>
);

const STATE_WORD: Partial<Record<StepView['state'], string>> = {
  skipped: 'Skipped', upcoming: 'Waiting', current: 'Current', hold: 'No · On hold', no: 'No', not_ok: 'Not OK',
};

// ── File previews (2026-12-16) ──────────────────────────────────────────────
// Uploaded files show as small clickable thumbnails (click = open full size in
// a new tab): picked-but-not-saved files on Step 5 / Step 9, and saved files
// on done steps. PDFs show a "PDF" tile. Object URLs for picked files are
// cached per File, so the drawer's frequent re-renders don't flicker them.
const blobUrls = new WeakMap<File, string>();
const blobUrl = (f: File) => { let u = blobUrls.get(f); if (!u) { u = URL.createObjectURL(f); blobUrls.set(f, u); } return u; };
const isPdf = (name: string, type?: string) => type === 'application/pdf' || /\.pdf$/i.test(name);

function Thumb({ href, pdf, label, onRemove }: { href: string; pdf: boolean; label: string; onRemove?: () => void }) {
  const [broken, setBroken] = useState(false);
  return (
    <div className="relative w-[76px] max-md:w-[88px]">
      <a href={href} target="_blank" rel="noreferrer" title={`${label} — click to open`}
        className="block w-full aspect-square rounded-[5px] border border-g300 bg-g50 overflow-hidden hover:border-red-mrt">
        {pdf || broken
          ? <span className="w-full h-full flex flex-col items-center justify-center gap-0.5 text-g600"><Paperclip size={16} /><span className="text-[10px] font-bold">{pdf ? 'PDF' : 'Open'}</span></span>
          : <img src={href} alt={label} loading="lazy" onError={() => setBroken(true)} className="w-full h-full object-cover" />}
      </a>
      <div className="text-[10px] text-g600 truncate mt-0.5 max-md:text-[11.5px]" title={label}>{label}</div>
      {onRemove && (
        <button type="button" onClick={onRemove} title="Remove" aria-label={`Remove ${label}`}
          className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-white border border-g300 text-red-mrt text-[11px] leading-none flex items-center justify-center hover:bg-red-lt max-md:w-7 max-md:h-7">✕</button>
      )}
    </div>
  );
}
const LocalThumb = ({ file, label, onRemove }: { file: File; label?: string; onRemove?: () => void }) =>
  <Thumb href={blobUrl(file)} pdf={isPdf(file.name, file.type)} label={label ?? file.name} onRemove={onRemove} />;

// 2026-12-19: "Open" (new tab) + "Download" (saves under `name`) for a saved file.
// A plain <a download> is ignored for another domain, so a Supabase Storage URL gets
// ?download=<name> (Storage sends it as an attachment); any other URL is fetched and
// saved as a blob (same logic as DocFileActions). Links, not buttons — never greyed out.
function FileActions({ url, name, small }: { url: string; name: string; small?: boolean }) {
  const viaParam = isSupabaseStorageUrl(url);
  const cls = `font-semibold text-[#0A5CAD] hover:underline max-md:py-1.5 ${small ? 'text-[10px] max-md:text-[11.5px]' : ''}`;
  return (
    <span className={`inline-flex items-center shrink-0 ${small ? 'gap-1.5' : 'gap-3 max-md:gap-4'}`}>
      <a href={url} target="_blank" rel="noreferrer" className={cls} aria-label={`Open ${name}`}>Open</a>
      <a href={viaParam ? withDownloadParam(url, name) : url} download={name} className={cls} aria-label={`Download ${name}`}
        onClick={e => { if (!viaParam) { e.preventDefault(); void downloadViaBlob(url, name); } }}>Download</a>
    </span>
  );
}
// Download name for a Bhiwandi file: "<DO no> <label>.<ext>" (the stored name is only "LR-<time>.jpg").
const savedFileName = (doNumber: string, label: string, path: string) =>
  `${doNumber} ${label}.${(path.split('.').pop() || 'jpg').toLowerCase()}`;
const SavedThumb = ({ path, label, doNumber }: { path: string; label: string; doNumber: string }) => (
  <div>
    <Thumb href={lrUrl(path)} pdf={isPdf(path)} label={label} />
    <FileActions url={lrUrl(path)} name={savedFileName(doNumber, label, path)} small />
  </div>
);

// 2026-12-19: Step 10 — the invoice the office entered in Dispatch for this DO's
// order + round (read live every time the drawer opens; read-only for everyone).
function OfficeInvoice({ d, roster }: { d: BhiwandiDO; roster: TeamMember[] }) {
  const [inv, setInv] = useState<DoInvoice | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let live = true;
    setInv(null); setErr('');
    fetchInvoiceForDO(d).then(r => { if (live) setInv(r); }, e => { if (live) setErr(e?.message || 'check your connection'); });
    return () => { live = false; };
  }, [d.key, d.orderId, d.dispatchRound]);
  const box = 'rounded-[5px] border border-[#BFD7F0] bg-[#F2F7FD] px-3 py-2 text-[12px] max-md:text-[13px]';
  const title = <div className="font-mono text-[9px] font-bold uppercase tracking-[1.5px] text-[#0A5CAD] mb-1 max-md:text-[10.5px]">Invoice from office</div>;
  if (err) return <div className={box}>{title}<div className="text-[#9A0000]">Could not read the invoice ({err}).</div></div>;
  if (!inv) return <div className={box}>{title}<div className="text-g500">Loading…</div></div>;
  if (inv.status === 'no_order') return <div className={box}>{title}<div className="text-g600">This DO is not linked to an order</div></div>;
  if (inv.status === 'no_entry') return <div className={box}>{title}<div className="text-g600">Invoice not entered yet in Dispatch</div></div>;
  return (
    <div className={box}>
      {title}
      <div className="text-blk">Invoice No. <span className="font-mono font-semibold">{inv.invoiceNumber || '—'}</span></div>
      {inv.files.length === 0
        ? <div className="text-g600 mt-0.5">No invoice file attached yet</div>
        : inv.files.map((f, i) => (
          <div key={`${f.url}-${i}`} className="flex items-center justify-between gap-3 mt-1">
            <span className="truncate min-w-0" title={f.name}>{f.name || `File ${i + 1}`}</span>
            <FileActions url={f.url} name={f.name || `Invoice ${i + 1}`} />
          </div>
        ))}
      {(inv.updatedBy || inv.updatedAt) && (
        <div className="text-[10.5px] text-g500 mt-1 max-md:text-[12px]">
          Last saved in Dispatch{inv.updatedBy ? ` by ${doerLabel(inv.updatedBy, roster)}` : ''}{inv.updatedAt ? `, ${fmtWhen(inv.updatedAt)}` : ''}
        </div>
      )}
    </div>
  );
}

function StepIcon({ s, late }: { s: StepView; late: boolean }) {
  if (s.state === 'done' || s.state === 'no' || s.state === 'not_ok') {
    const bg = s.state !== 'done' ? 'bg-[#E9730C]' : late ? 'bg-[#BB0000]' : 'bg-[#107E3E]';
    return <span className={`w-[18px] h-[18px] rounded-full text-white inline-flex items-center justify-center ${bg}`}>{s.state === 'done' ? <Check size={11} strokeWidth={3} /> : <X size={11} strokeWidth={3} />}</span>;
  }
  if (s.state === 'skipped') return <CircleDashed size={18} className="text-g400" />;
  if (s.state === 'current' || s.state === 'hold') return <span className={`w-[18px] h-[18px] rounded-full border-[2.5px] ${s.state === 'hold' ? 'border-[#E9730C]' : 'border-red-mrt'} bg-white inline-block`} />;
  return <span className="w-[18px] h-[18px] rounded-full border-2 border-g300 bg-white inline-block" />;
}

// 2026-12-19: LR No on the settled LR step that holds the LR file. Empty → input + Save;
// set → the number with ✎ to change it. Saves only lr_number (never status / done_at / done_by).
function LrNumberEdit({ value, disabled, tip, onSave }: { value: string | null | undefined; disabled: boolean; tip?: string; onSave: (v: string) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value || '');
  const [err, setErr] = useState('');
  useEffect(() => { setText(value || ''); setEditing(false); setErr(''); }, [value]);
  const save = async () => {
    const v = text.trim();
    if (!v) { setErr('Enter the LR number.'); return; }
    if (v === (value || '').trim()) { setEditing(false); return; }
    setErr('');
    if (await onSave(v)) setEditing(false);
  };
  if (value && !editing) {
    return (
      <div className="text-[11px] text-blk mt-0.5 max-md:text-[12.5px] flex items-center gap-1.5">
        LR No <span className="font-mono font-semibold">{value}</span>
        {!disabled && (
          <button type="button" title="Change LR number" aria-label="Change LR number" onClick={() => setEditing(true)}
            className="text-g500 hover:text-blk text-[12px] leading-none px-1 max-md:p-2">✎</button>
        )}
      </div>
    );
  }
  if (!value && disabled) return null;
  return (
    <div className="mt-1.5" title={tip}>
      <span className="block font-mono text-[9.5px] font-bold tracking-[1px] uppercase text-g500 mb-1">LR No</span>
      <div className="flex items-center gap-2">
        <input type="text" value={text} placeholder="Enter LR number" disabled={disabled} autoFocus={editing}
          onChange={e => { setText(e.target.value); setErr(''); }}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void save(); } if (e.key === 'Escape' && editing) { e.stopPropagation(); setEditing(false); setText(value || ''); } }}
          className="flex-1 min-w-0 border border-g300 rounded-[5px] px-2 py-[6px] text-[12px] font-mono outline-none focus:border-red-mrt max-md:text-[16px] max-md:py-[9px]" />
        <button type="button" disabled={disabled} onClick={() => void save()}
          className="text-[12px] font-semibold rounded-[5px] px-3 py-[6px] bg-blk text-white hover:bg-dark disabled:opacity-50 max-md:py-[10px]">Save</button>
        {editing && (
          <button type="button" onClick={() => { setEditing(false); setText(value || ''); setErr(''); }}
            className="text-[12px] text-g600 hover:text-blk px-1">Cancel</button>
        )}
      </div>
      {err && <div className="text-[11px] text-[#9A0000] mt-1">{err}</div>}
    </div>
  );
}

export function BhiwandiDrawer({ item, now, roster, canAct, canDelete, busy, error, onComplete, onStockAvailable, onUndo, onRemove, onSaveLrNumber, onClose }: {
  item: BhiwandiItem;
  now: number;
  roster: TeamMember[];
  canAct: boolean;                     // step buttons + Undo (canActBhiwandi)
  canDelete: boolean;                  // Delete = remove from Bhiwandi (canDeleteBhiwandi)
  busy: boolean;
  error: string;
  onComplete: (stepNo: StepNo, outcome: StepOutcome, remark: string, file?: File,
    photos?: { sticker?: File; barrel?: File; stickerExtra?: File[]; barrelExtra?: File[] }, checklist?: Checklist, lrNumber?: string) => Promise<boolean>;
  onStockAvailable: (remark: string) => Promise<boolean>;
  onUndo: (stepNo: number) => Promise<boolean>;
  onRemove: (reason: string) => Promise<boolean>;
  onSaveLrNumber: (stepNo: number, lrNumber: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const { d, flow } = item;
  const [remark, setRemark] = useState('');
  const [file, setFile] = useState<File | null>(null);
  // Step 5 photos (optional, 2026-12-03).
  const [stickerPhoto, setStickerPhoto] = useState<File | null>(null);
  const [barrelPhoto, setBarrelPhoto] = useState<File | null>(null);
  // 2026-12-16: optional extra photos per field (max MAX_EXTRA each), shown once the first photo is picked.
  const [stickerExtra, setStickerExtra] = useState<File[]>([]);
  const [barrelExtra, setBarrelExtra] = useState<File[]>([]);
  // 2026-12-16: Step 6 checklist ticks.
  const [checks, setChecks] = useState<Checklist>({});
  // 2026-12-19: Step 6 weight per DO line (typed text, keyed by do_line_no). Starts empty on every round.
  const [weights, setWeights] = useState<Record<number, string>>({});
  // 2026-12-19: Step 13 LR number.
  const [lrNumber, setLrNumber] = useState('');
  const [localErr, setLocalErr] = useState('');
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removeReason, setRemoveReason] = useState('');
  const cameraRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => { setRemark(''); setFile(null); setStickerPhoto(null); setBarrelPhoto(null); setStickerExtra([]); setBarrelExtra([]); setChecks({}); setWeights({}); setLrNumber(''); setLocalErr(''); }, [d.key, flow.current, flow.state]);
  useEffect(() => {
    // While a confirm dialog is open, Escape closes only that dialog.
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !confirmUndo && !confirmRemove) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, confirmUndo, confirmRemove]);

  const undoStep = lastUndoStep(flow);
  // Errors show under the steps (the dialog closes either way).
  const doUndo = async () => { if (!undoStep) return; await onUndo(undoStep.def.no); setConfirmUndo(false); };
  const doRemove = async () => { if (await onRemove(removeReason)) { setConfirmRemove(false); setRemoveReason(''); } };
  const off = busy || !canAct || d.deleted;
  const tip = canAct ? undefined : BHIWANDI_LOCKED_TIP;

  // Step 6: the weights typed so far (empty boxes left out), one per DO line.
  const enteredWeights = (): StepWeight[] => d.lines
    .filter(l => (weights[l.lineNo] ?? '').trim() !== '')
    .map(l => ({ line: l.lineNo, lot: l.lot, product: l.product, kg: Number(weights[l.lineNo]) }));
  const weightsReady = () => weightsComplete(d.lines, enteredWeights());

  const click = async (stepNo: StepNo, outcome: StepOutcome) => {
    setLocalErr('');
    // 2026-12-03 user rule: remark is optional everywhere, also for Step 4 Not OK.
    if (stepNo === S_LR) {
      // 2026-12-19 user rule: Step 13 = LR copy file + LR number, both required.
      const no = lrNumber.trim();
      if (!file && !no) { setLocalErr('Upload the LR copy and enter the LR number first.'); return; }
      if (!file) { setLocalErr('Take a photo or choose the LR file first.'); return; }
      if (!no) { setLocalErr('Enter the LR number first.'); return; }
      await onComplete(stepNo, 'done', remark, file, undefined, undefined, no);
      return;
    }
    if (stepNo === 9) {
      // 2026-12-16 user rule: "Is the same vehicle coming?" No (cancelled) → new vehicle no. required.
      const vehicle = remark.trim().toUpperCase();
      if (outcome === 'no') {
        if (!vehicle) { setLocalErr('Enter the new vehicle number first.'); return; }
        await onComplete(stepNo, outcome, `Vehicle changed — new vehicle no. ${vehicle}`);
        return;
      }
      if (vehicle) { setLocalErr('Same vehicle — clear the new vehicle number, or press "No — vehicle changed".'); return; }
      await onComplete(stepNo, outcome, '');
      return;
    }
    if (stepNo === 3) {
      // Step 3: vehicle number is a required single-line field, saved as the step remark.
      const vehicle = remark.trim().toUpperCase();
      if (!vehicle) { setLocalErr('Enter the vehicle number first.'); return; }
      await onComplete(stepNo, outcome, `Vehicle no. ${vehicle}`, file ?? undefined);
      return;
    }
    if (stepNo === 5) {
      // 2026-12-16 user rule: Step 5 = the two barrel photos only, one Done button. Both photos required;
      // extra photos are optional (only sent with their field's first photo).
      if (!stickerPhoto && !barrelPhoto) { setLocalErr('Upload the barrel sticker photo and the full barrel photo first.'); return; }
      if (!stickerPhoto) { setLocalErr('Upload the barrel sticker photo first.'); return; }
      if (!barrelPhoto) { setLocalErr('Upload the full barrel photo first.'); return; }
      await onComplete(stepNo, 'done', remark, undefined, { sticker: stickerPhoto, barrel: barrelPhoto, stickerExtra, barrelExtra });
      return;
    }
    if (stepNo === 6 || stepNo === S_LR_CHECK) {
      // 2026-12-16 user rule: 4-tick checklist. OK needs all 4 ticked; Not OK when any is not fine → Step 7.
      // 2026-12-19: Step 12 the same with its own 5 ticks; Not OK needs a remark and stays at Step 12.
      const n = checklistItemsFor(stepNo).length;
      const allOk = checklistAllOk(checks, stepNo);
      if (outcome === 'ok' && !allOk) { setLocalErr(`Tick all ${n} checks for OK — or press Not OK if something is not fine.`); return; }
      if (outcome === 'not_ok' && allOk) { setLocalErr(`All ${n} are ticked — press OK, or untick the check that is not fine.`); return; }
      if (stepNo === S_LR_CHECK && outcome === 'not_ok' && !remark.trim()) { setLocalErr('Enter a remark for Not OK: what is wrong on the LR.'); return; }
      // 2026-12-19: Step 6 weights — the weight tick needs every weight (also for OK); Not OK saves whatever was typed.
      if (stepNo === 6) {
        const typed = enteredWeights();
        if (typed.some(w => !isValidWeight(w.kg))) { setLocalErr('Weight must be a number above 0, up to 2 decimals.'); return; }
        if (checks.weight && !weightsComplete(d.lines, typed)) { setLocalErr('Enter the weight first.'); return; }
        await onComplete(stepNo, outcome, remark, undefined, undefined, { ...checks, ...(typed.length ? { weights: typed } : {}) });
        return;
      }
      // Step 12 saves all 5 keys (true / false).
      const ticks = stepNo === S_LR_CHECK ? Object.fromEntries(checklistItemsFor(stepNo).map(i => [i.key, !!checks[i.key]])) as Checklist : checks;
      await onComplete(stepNo, outcome, remark, undefined, undefined, ticks);
      return;
    }
    await onComplete(stepNo, outcome, remark, file ?? undefined);
  };

  // One required photo field (single Upload button) — used twice on Step 5.
  const PhotoPick = ({ label, value, onPick }: { label: string; value: File | null; onPick: (f: File | null) => void }) => (
    <div>
      <span className="block font-mono text-[9.5px] font-bold tracking-[1px] uppercase text-g500 mb-1">{label} <span className="text-red-mrt">*</span></span>
      <div className="flex flex-wrap items-center gap-2">
        {/* 2026-12-03 user rule: ONE upload button per photo (phones still offer the camera in the picker). */}
        <label className={`${second} !flex-none inline-flex items-center gap-1.5 cursor-pointer ${off ? 'opacity-50 pointer-events-none' : ''}`} title={tip}>
          <Paperclip size={13} /> {value ? 'Change file' : 'Upload'}
          <input type="file" accept="image/*,application/pdf" className="hidden" disabled={off} onChange={e => { const f = e.target.files?.[0]; if (f) onPick(f); e.target.value = ''; }} />
        </label>
      </div>
      {value && <div className="mt-1.5"><LocalThumb file={value} onRemove={off ? undefined : () => onPick(null)} /></div>}
    </div>
  );

  // Optional extra photos under a PhotoPick (2026-12-16): "+ Add more photos", up to MAX_EXTRA, each removable.
  const MAX_EXTRA = 5;
  const ExtraPhotos = ({ files, onChange }: { files: File[]; onChange: (f: File[]) => void }) => (
    <div className="mt-1.5">
      <label className={`${second} !flex-none inline-flex items-center gap-1.5 cursor-pointer ${off || files.length >= MAX_EXTRA ? 'opacity-50 pointer-events-none' : ''}`} title={tip}>
        <Camera size={13} /> + Add more photos
        <input type="file" accept="image/*" multiple className="hidden" disabled={off || files.length >= MAX_EXTRA}
          onChange={e => {
            const picked = Array.from(e.target.files ?? []);
            e.target.value = '';
            if (!picked.length) return;
            const room = MAX_EXTRA - files.length;
            onChange([...files, ...picked.slice(0, room)]);
            setLocalErr(picked.length > room ? `Only ${MAX_EXTRA} extra photos per field — ${picked.length - room} not added.` : '');
          }} />
      </label>
      {files.length > 0 && (
        <div className="mt-1.5">
          <div className="flex flex-wrap gap-2.5">
            {files.map((f, i) => (
              <LocalThumb key={`${f.name}-${i}`} file={f} onRemove={off ? undefined : () => onChange(files.filter((_, j) => j !== i))} />
            ))}
          </div>
          <div className="text-[10px] text-g400 mt-0.5">{files.length}/{MAX_EXTRA} extra</div>
        </div>
      )}
    </div>
  );
  // Thumbnails in the settled view: first photo, then the extras. One photo → plain label; more → "<label> 1, 2, …".
  const photoLinks = (label: string, first?: string | null, extra?: string[] | null) => {
    const paths = [first, ...(extra ?? [])].filter((p): p is string => !!p);
    return paths.map((p, i) => <SavedThumb key={p} path={p} doNumber={d.doNumber} label={paths.length > 1 ? `${label} ${i + 1}` : label} />);
  };

  // max-md: 46px-tall, full-width step buttons on phones (they already share the row with flex-1).
  const btn = `text-[12.5px] font-semibold rounded-[5px] px-3 py-[9px] transition-colors disabled:opacity-50 max-md:py-[13px] max-md:text-[14px] ${canAct ? 'disabled:cursor-wait' : 'disabled:cursor-not-allowed'}`;
  const primary = `${btn} flex-1 bg-blk text-white hover:bg-dark`;
  const second = `${btn} flex-1 bg-white text-blk border border-g300 hover:bg-g100`;

  const actions = (s: StepView) => {
    const n = s.def.no;
    if (s.state === 'hold') {
      return <button type="button" disabled={off} title={tip} onClick={() => onStockAvailable(remark)} className={primary}>Stock now available → Yes</button>;
    }
    switch (s.def.kind) {
      case 'yes_no': return <>
        <button type="button" disabled={off} title={tip} onClick={() => click(n, 'yes')} className={primary}>{n === 10 ? 'Yes — docs given' : n === 9 ? 'Yes — same vehicle' : 'Yes — stock OK'}</button>
        <button type="button" disabled={off} title={tip} onClick={() => click(n, 'no')} className={second}>{n === 9 ? 'No — vehicle changed' : 'No'}</button>
      </>;
      case 'ok_not_ok': case 'checklist': return <>
        <button type="button" disabled={off} title={tip} onClick={() => click(n, 'ok')} className={primary}>OK</button>
        <button type="button" disabled={off} title={tip} onClick={() => click(n, 'not_ok')} className={second}>Not OK</button>
      </>;
      // 2026-12-19: not greyed out without a file — the click says what is missing (file / LR number).
      case 'upload': return <button type="button" disabled={off} title={tip} onClick={() => click(n, 'done')} className={primary}>Upload LR &amp; Done</button>;
      default: return <button type="button" disabled={off} title={tip} onClick={() => click(n, 'done')} className={primary}>{n === 2 || n === 8 || n === 11 ? 'Office informed — Done' : 'Done'}</button>;
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-black/20" onClick={onClose} />
      <div className="relative w-full sm:max-w-[520px] h-full bg-white sm:border-l border-g200 shadow-[-8px_0_24px_rgba(0,0,0,0.08)] flex flex-col animate-in slide-in-from-right duration-200">
        {/* Header */}
        <div className="px-4 pt-4 pb-3 border-b border-g200">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <DoNumberLink d={d} className="font-mono text-[14px] font-bold text-red-mrt" />
                {d.warehouse && <span className="font-mono text-[10.5px] text-g500">{d.warehouse}</span>}
                {d.deleted && <span className="text-[10.5px] font-semibold text-g500 bg-g100 rounded px-1.5">DO deleted</span>}
              </div>
              <div className="font-serif text-[19px] text-blk leading-tight mt-0.5 break-words">{d.party}</div>
              {/* 2026-12-19: SO · Invoice · LR No on every step ("—" when missing). */}
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 mt-1 text-[11.5px] text-g700 max-md:text-[12.5px]">
                <span>SO <SoValue link={item.link} /></span><span className="text-g400">·</span>
                <span className="inline-flex items-center gap-1">Invoice <InvoiceValue link={item.link} /></span><span className="text-g400">·</span>
                <span className="inline-flex items-center gap-1">LR No <LrValue link={item.link} /></span>
              </div>
            </div>
            <button type="button" onClick={onClose} title="Close" className="p-1.5 -m-1 text-g400 hover:text-blk shrink-0 max-md:w-11 max-md:h-11 max-md:-mt-2 max-md:-mr-2 max-md:flex max-md:items-center max-md:justify-center max-md:text-g700" aria-label="Close"><X size={20} /></button>
          </div>
          <div className="mt-2.5"><BhiwandiTimeBar item={item} now={now} /></div>
        </div>

        <div className="thick-scroll flex-1 overflow-y-auto">
          {/* DO info */}
          <div className="px-4 py-3 grid grid-cols-2 gap-x-4 gap-y-2.5 text-[12px] border-b border-g200 max-md:text-[13px]">
            <Field label="Transporter">{d.transporter || '—'}</Field>
            <Field label="DO emailed">{fmtWhen(d.emailSentAt)}</Field>
            <Field label={`Products · ${d.barrels} barrel${d.barrels === 1 ? '' : 's'}`} wide>
              {d.lines.length === 0 ? '—' : d.lines.map((l, i) => (
                <div key={i} className="flex justify-between gap-3">
                  <span className="min-w-0">{l.product} <span className="text-g500 font-mono text-[11px]">· Lot {l.lot}</span></span>
                  <span className="font-mono shrink-0">×{l.barrels}</span>
                </div>
              ))}
            </Field>
          </div>

          {/* Steps */}
          <div className="px-4 py-3">
            <div className="font-mono text-[8.5px] font-bold uppercase tracking-[2px] text-red-mrt mb-1">Steps</div>
            {flow.steps.map(s => {
              const isNow = s.state === 'current' || s.state === 'hold';
              const doneAt = s.row?.done_at;
              const settled = !!doneAt && (s.state === 'done' || s.state === 'no' || s.state === 'not_ok' || s.state === 'hold');
              const lateBy = settled ? ms(doneAt) - ms(s.plannedAt) : s.state === 'current' ? now - ms(s.plannedAt) : NaN;
              const isLate = !Number.isNaN(lateBy) && lateBy > 0;
              // 2026-12-19: Step 12 marked Not OK stays the current step (shown "Not OK" until OK).
              const recheck = s.state === 'current' && s.row?.status === 'not_ok' && !!s.row.done_at;
              const word = recheck ? 'Not OK' : STATE_WORD[s.state];
              return (
                <div key={s.def.no} className={`grid grid-cols-[22px_1fr] gap-2.5 py-2.5 border-b border-g100 last:border-b-0 ${isNow ? 'bg-red-lt -mx-4 px-4' : ''} ${s.state === 'skipped' ? 'opacity-70' : ''}`}>
                  <div className="pt-[2px]"><StepIcon s={s} late={isLate} /></div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[9px] font-bold tracking-[1.5px] text-red-mrt shrink-0">{stepLabel(s.def.no)}</span>
                      <span className={`text-[12.5px] font-semibold ${s.state === 'skipped' ? 'text-g500 line-through decoration-dashed' : s.state === 'upcoming' ? 'text-g500' : 'text-blk'}`}>{s.def.title}</span>
                      {word && <span className={`ml-auto text-[10px] font-semibold shrink-0 ${isNow ? 'text-red-mrt' : s.state === 'no' || s.state === 'not_ok' ? 'text-[#B45309]' : 'text-g400'}`}>{word}</span>}
                    </div>
                    <div className="text-[10.5px] text-g400 max-md:text-[12px]">TAT {fmtDuration(s.def.tatMin * 60_000)}{s.def.note ? ` · ${s.def.note}` : ''}</div>
                    {(settled || s.state === 'current') && (
                      <div className="grid grid-cols-3 gap-2 mt-1 text-[11px] max-md:text-[12px]">
                        <div><div className="font-mono text-[8.5px] uppercase tracking-[1px] text-g400 max-md:text-[10px]">Planned</div><div className="text-g700">{fmtWhen(s.plannedAt)}</div></div>
                        <div><div className="font-mono text-[8.5px] uppercase tracking-[1px] text-g400 max-md:text-[10px]">Actual</div><div className="text-g700">{fmtWhen(doneAt)}</div></div>
                        <div><div className="font-mono text-[8.5px] uppercase tracking-[1px] text-g400 max-md:text-[10px]">Delay</div><div>
                          {Number.isNaN(lateBy) ? <span className="text-g400">—</span>
                            : isLate ? <span className="text-[#9A0000] font-semibold">{settled ? '+' : 'Late '}{fmtDuration(lateBy)}</span>
                            : <span className="text-[#0B5C2A] font-semibold">{settled ? 'On time' : 'In time'}</span>}
                        </div></div>
                      </div>
                    )}
                    {settled && s.row?.done_by && <div className="text-[10.5px] text-g500 mt-0.5 max-md:text-[12px]">by {doerLabel(s.row.done_by, roster)}</div>}
                    {settled && s.row?.remark && <div className="text-[11px] text-g700 mt-0.5 max-md:text-[12.5px]">“{s.row.remark}”</div>}
                    {recheck && (
                      <div className="text-[11px] text-[#B45309] mt-0.5 max-md:text-[12.5px]">
                        Not OK{s.row?.done_by ? ` by ${doerLabel(s.row.done_by, roster)}` : ''}, {fmtWhen(s.row?.done_at)}{s.row?.remark ? ` — “${s.row.remark}”` : ''}. Sort it out with the transporter, tick all 5 and press OK.
                      </div>
                    )}
                    {settled && s.row?.file_path && (s.def.no === S_LR || s.def.no === S_LR_CHECK)
                      ? <LrNumberEdit value={s.row.lr_number} disabled={off} tip={tip} onSave={v => onSaveLrNumber(s.def.no, v)} />
                      : settled && s.row?.lr_number && <div className="text-[11px] text-blk mt-0.5 max-md:text-[12.5px]">LR No <span className="font-mono font-semibold">{s.row.lr_number}</span></div>}
                    {settled && s.row?.file_path && (
                      <div className="mt-1.5"><SavedThumb path={s.row.file_path} label="LR copy" doNumber={d.doNumber} /></div>
                    )}
                    {settled && !!(s.row?.sticker_photo_path || s.row?.barrel_photo_path || s.row?.sticker_photo_extra?.length || s.row?.barrel_photo_extra?.length) && (
                      <div className="mt-1.5 flex flex-wrap gap-2.5">
                        {photoLinks('Sticker photo', s.row?.sticker_photo_path, s.row?.sticker_photo_extra)}
                        {photoLinks('Full barrel photo', s.row?.barrel_photo_path, s.row?.barrel_photo_extra)}
                      </div>
                    )}

                    {(settled || recheck) && s.def.kind === 'checklist' && s.row?.checklist && (
                      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] max-md:text-[12.5px]">
                        {checklistItemsFor(s.def.no).map(i => {
                          const ok = !!s.row?.checklist?.[i.key];
                          return <span key={i.key} className={ok ? 'text-[#0B5C2A]' : 'text-[#9A0000] font-semibold'}>{ok ? '✓' : '✗'} {i.label.replace('Check barrel ', '')}</span>;
                        })}
                      </div>
                    )}
                    {/* 2026-12-19: Step 6 weights (one line per DO line). */}
                    {settled && s.def.no === 6 && !!s.row?.checklist?.weights?.length && (
                      <div className="mt-0.5 text-[11px] text-blk max-md:text-[12.5px]">
                        {s.row.checklist.weights.map(w => (
                          <div key={w.line}>
                            {s.row!.checklist!.weights!.length > 1 || d.lines.length > 1 ? <span className="text-g500">{w.product} · Lot {w.lot} · </span> : null}
                            Weight: <span className="font-mono font-semibold">{fmtKg(w.kg)} kg</span>
                          </div>
                        ))}
                      </div>
                    )}
                    {isNow && !d.deleted && (
                      <div className="mt-2 space-y-2">
                        {s.state === 'hold' && <div className="text-[11px] text-g700">Office was told stock is not available. When the stock is ready, mark Step 1 as Yes.</div>}
                        {s.def.kind === 'upload' && s.state === 'current' && (
                          <div className="flex flex-wrap items-center gap-2">
                            <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={e => setFile(e.target.files?.[0] ?? null)} />
                            <input ref={fileRef} type="file" accept="image/*,application/pdf" className="hidden" onChange={e => setFile(e.target.files?.[0] ?? null)} />
                            <button type="button" disabled={off} title={tip} onClick={() => cameraRef.current?.click()} className={`${second} !flex-none inline-flex items-center gap-1.5`}><Camera size={13} /> Take photo</button>
                            <button type="button" disabled={off} title={tip} onClick={() => fileRef.current?.click()} className={`${second} !flex-none inline-flex items-center gap-1.5`}><Paperclip size={13} /> Choose file</button>
                            {file && <div className="basis-full"><LocalThumb file={file} label={`LR · ${file.name}`} onRemove={off ? undefined : () => setFile(null)} /></div>}
                            {/* 2026-12-19: Step 13 LR number (required). */}
                            <label className="block basis-full">
                              <span className="block font-mono text-[9.5px] font-bold tracking-[1px] uppercase text-g500 mb-1">LR No. <span className="text-red-mrt">*</span></span>
                              <input type="text" value={lrNumber} onChange={e => { setLrNumber(e.target.value); setLocalErr(''); }} disabled={off}
                                maxLength={40} autoComplete="off" spellCheck={false} placeholder="LR number"
                                className="w-full font-mono text-[13px] tracking-[0.5px] text-blk border border-g300 rounded-[4px] h-[36px] px-[9px] outline-none bg-white focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt disabled:bg-g50 max-md:h-11 max-md:text-[16px]" />
                            </label>
                          </div>
                        )}
                        {s.def.no === 5 && s.state === 'current' && (
                          <div className="space-y-2">
                            <div>
                              <PhotoPick label="Barrel sticker photo" value={stickerPhoto} onPick={f => { setStickerPhoto(f); if (!f) setStickerExtra([]); }} />
                              {stickerPhoto && <ExtraPhotos files={stickerExtra} onChange={setStickerExtra} />}
                            </div>
                            <div>
                              <PhotoPick label="Full barrel photo" value={barrelPhoto} onPick={f => { setBarrelPhoto(f); if (!f) setBarrelExtra([]); }} />
                              {barrelPhoto && <ExtraPhotos files={barrelExtra} onChange={setBarrelExtra} />}
                            </div>
                          </div>
                        )}
                        {s.def.kind === 'checklist' && s.state === 'current' && (
                          <div className="space-y-1.5">
                            {checklistItemsFor(s.def.no).map(i => {
                              const tick = (
                                <label key={i.key} className={`flex items-center gap-2.5 text-[12.5px] text-blk cursor-pointer select-none max-md:text-[14px] max-md:py-1 ${off ? 'opacity-50 pointer-events-none' : ''}`} title={tip}>
                                  <input type="checkbox" checked={!!checks[i.key]} disabled={off}
                                    onChange={e => {
                                      // 2026-12-19: Step 6 weight tick only once every weight box is filled.
                                      if (s.def.no === 6 && i.key === 'weight' && e.target.checked && !weightsReady()) { setLocalErr('Enter the weight first'); return; }
                                      setChecks(c => ({ ...c, [i.key]: e.target.checked })); setLocalErr('');
                                    }}
                                    className="w-4 h-4 accent-[#107E3E] max-md:w-5 max-md:h-5" />
                                  {i.label}
                                </label>
                              );
                              if (s.def.no !== 6 || i.key !== 'weight') return tick;
                              return (
                                <div key={i.key} className="space-y-1.5">
                                  {tick}
                                  <div className="pl-[26px] space-y-2 max-md:pl-[30px]">
                                    {d.lines.map(l => {
                                      const v = weights[l.lineNo] ?? '';
                                      const kg = Number(v);
                                      const diff = v.trim() !== '' && kg > 0 && l.qty != null && isKgUnit(l.unit) ? Math.round((kg - l.qty) * 100) / 100 : 0;
                                      return (
                                        <label key={l.lineNo} className="block">
                                          <span className="block font-mono text-[9.5px] font-bold tracking-[1px] uppercase text-g500 mb-1">
                                            {d.lines.length > 1 ? <span className="normal-case tracking-normal font-sans text-[11px] text-g700">{l.product} · Lot {l.lot} · {l.barrels} barrel{l.barrels === 1 ? '' : 's'}</span> : <>Weight (kg)</>} <span className="text-red-mrt">*</span>
                                          </span>
                                          <input type="text" inputMode="decimal" value={v} disabled={off} autoComplete="off" placeholder="Weight (kg)"
                                            onChange={e => {
                                              const t = e.target.value.replace(/,/g, '').trim();
                                              if (!/^\d*(\.\d{0,2})?$/.test(t)) return;
                                              setWeights(w => ({ ...w, [l.lineNo]: t }));
                                              // A cleared box takes the weight tick back off.
                                              if (t === '') setChecks(c => ({ ...c, weight: false }));
                                              setLocalErr('');
                                            }}
                                            className="w-[160px] font-mono text-[13px] text-blk border border-g300 rounded-[4px] h-[34px] px-[9px] outline-none bg-white focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt disabled:bg-g50 max-md:w-full max-md:h-11 max-md:text-[16px]" />
                                          <span className="block text-[10.5px] text-g400 mt-0.5 max-md:text-[12px]">DO qty: {l.qty != null ? `${fmtKg(l.qty)} ${(l.unit || '').toUpperCase()}`.trim() : '—'}</span>
                                          {diff !== 0 && <span className="block text-[10.5px] font-semibold text-[#B45309] max-md:text-[12px]">Differs from DO qty by {fmtKg(Math.abs(diff))} kg</span>}
                                        </label>
                                      );
                                    })}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                        {s.def.no === 10 && s.state === 'current' && <OfficeInvoice d={d} roster={roster} />}
                        {s.def.no === 3 || s.def.no === 9 ? (
                          <label className="block">
                            <span className="block font-mono text-[9.5px] font-bold tracking-[1px] uppercase text-g500 mb-1">
                              {s.def.no === 9 ? <>New vehicle No. <span className="normal-case tracking-normal font-sans font-normal">(only if the vehicle was cancelled)</span></> : <>Vehicle No. <span className="text-red-mrt">*</span></>}
                            </span>
                            <input type="text" value={remark} onChange={e => setRemark(e.target.value.toUpperCase())} disabled={off}
                              maxLength={15} autoComplete="off" spellCheck={false} placeholder="MH04AB1234"
                              className="w-full font-mono text-[13px] tracking-[0.5px] text-blk border border-g300 rounded-[4px] h-[36px] px-[9px] outline-none bg-white focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt disabled:bg-g50 max-md:h-11 max-md:text-[16px]" />
                          </label>
                        ) : (
                          <textarea value={remark} onChange={e => setRemark(e.target.value)} rows={2} disabled={off}
                            placeholder={s.def.no === S_LR_CHECK ? 'Remark (required for Not OK)' : 'Remark (optional)'}
                            className="w-full font-sans text-[13px] text-blk border border-g300 rounded-[4px] p-[7px_9px] outline-none resize-none bg-white focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt disabled:bg-g50 max-md:text-[16px]" />
                        )}
                        <div className={`flex gap-2 ${canAct ? '' : 'cursor-not-allowed'}`} title={tip}>{actions(s)}</div>
                        {(localErr || error) && <div className="text-[12px] font-semibold text-[#9A0000]">{localErr || error}</div>}
                        {!canAct && <div className="text-[10.5px] text-g500">{BHIWANDI_LOCKED_TIP}.</div>}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
            {/* Errors show under the current step's buttons; this fallback covers DOs with no open step (done / removed). */}
            {(localErr || error) && (flow.state === 'done' || d.deleted) && <div className="mt-2 text-[12px] font-semibold text-[#9A0000]">{localErr || error}</div>}
          </div>
        </div>

        {/* Footer: Undo (step-button logins) + Delete (mis@ / shishir@) — same look as the Dispatch drawer. */}
        {(canAct || canDelete) && (
          <div className="px-4 py-2.5 border-t border-g200 bg-g100/40 flex items-center gap-2 shrink-0">
            {canAct && (
              <button type="button" onClick={() => setConfirmUndo(true)} disabled={busy || !undoStep || d.deleted}
                title={!undoStep ? 'Nothing to undo yet' : d.deleted ? 'This DO was deleted from Stock Movements' : `Takes back: Step ${undoStep.def.no} ${undoStep.def.title}`}
                className={`inline-flex items-center gap-1 text-[11px] font-semibold text-red-mrt border border-red-mrt/40 rounded-[4px] px-2 py-[3px] hover:bg-red-lt transition-colors disabled:opacity-50 max-md:h-10 max-md:px-3 max-md:text-[13px] ${undoStep ? 'disabled:cursor-wait' : 'disabled:cursor-not-allowed'}`}>
                <Undo2 size={11} /> Undo last step
              </button>
            )}
            {canDelete && (
              <Button size="sm" variant="ghost" className="h-[24px] ml-auto text-red-500 hover:text-red-700 hover:bg-red-50 max-md:h-10 max-md:px-4" disabled={busy}
                onClick={() => { setRemoveReason(''); setConfirmRemove(true); }} title="Remove this DO from the Bhiwandi module">
                Delete
              </Button>
            )}
          </div>
        )}
      </div>

      {confirmUndo && undoStep && (
        <ConfirmDialog title={`Undo Step ${undoStep.def.no} ${undoStep.def.title}?`} confirmLabel="Yes, undo" busy={busy}
          onConfirm={doUndo} onCancel={() => setConfirmUndo(false)}>
          This step goes back to pending on DO {d.doNumber}{undoStep.row?.done_by ? ` (done by ${doerLabel(undoStep.row.done_by, roster)}, ${fmtWhen(undoStep.row.done_at)})` : ''}.
        </ConfirmDialog>
      )}
      {confirmRemove && (
        <ConfirmDialog title={`Remove DO ${d.doNumber} from Bhiwandi?`} confirmLabel="Yes, remove" busy={busy}
          onConfirm={doRemove} onCancel={() => setConfirmRemove(false)}>
          <p>The DO itself in Stock Movements is <b>NOT</b> deleted and stock is <b>NOT</b> changed.</p>
          <textarea value={removeReason} onChange={e => setRemoveReason(e.target.value)} rows={2} placeholder="Reason (optional)"
            className="mt-2 w-full font-sans text-[12.5px] text-blk border border-g300 rounded-[4px] p-[7px_9px] outline-none resize-none bg-white focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt" />
          {error && <p className="mt-1 text-[12px] font-semibold text-[#9A0000]">{error}</p>}
        </ConfirmDialog>
      )}
    </div>
  );
}
