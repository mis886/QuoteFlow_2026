import React, { useState, useEffect } from 'react';
import { X, Send, Paperclip, Mail, Loader2 } from 'lucide-react';
import { Button } from './ui';
import { sendViaGmailAsUser, Attachment, preloadGoogleSignIn } from '../lib/gmail';
import { supabase } from '../lib/supabase';
import { logActivity } from '../lib/activityLog';
import { prepareSamplePI, generateSamplePIPDF, type SamplePIData } from '../lib/samplePI';
import { useAppStore } from '../store';

// TEST MODE: while this is not empty the email goes ONLY to this address, with
// no CC, and NOTHING is saved to the database (no email_sent_at, status,
// history log, pi_email_sent_at or pi_no). '' = real sending to the customer.
const TEST_TO: string = '';

const SHISHIR = 'shishir@himalayaterpene.com';
const OAUTH_CONFIGURED = !!import.meta.env.VITE_GOOGLE_CLIENT_ID;

// Attachment names made unique (case-insensitive): a repeat gets " (2)",
// " (3)" … before its extension. null entries (no such attachment) stay null.
function uniqueNames(names: (string | null)[]): (string | null)[] {
  const taken = new Set<string>();
  return names.map(name => {
    if (!name) return null;
    const dot = name.lastIndexOf('.');
    const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    let out = name;
    for (let k = 2; taken.has(out.toLowerCase()); k++) out = `${base} (${k})${ext}`;
    taken.add(out.toLowerCase());
    return out;
  });
}

// Added to the body (after the dispatch details) while the PI is attached.
const piBodyLine = (piNo: string) =>
  `Please also find attached our Proforma Invoice ${piNo}. Kindly arrange the payment to our bank account mentioned in the invoice.`;

// Put the PI line into the body right after the "Tracking Number:" line, or
// take it out again. Works on the user's edited text too.
function withPILine(body: string, piNo: string, on: boolean): string {
  const line = piBodyLine(piNo);
  const without = body.split(`\n\n${line}`).join('').split(line).join('');
  if (!on) return without;
  const m = without.match(/^Tracking Number:.*$/m);
  if (m && m.index != null) {
    const at = m.index + m[0].length;
    return `${without.slice(0, at)}\n\n${line}${without.slice(at)}`;
  }
  return `${without}\n\n${line}`;
}

/** One product's COA: its file URL and the name to attach it under. */
export interface SampleEmailCoa { url: string; fileName: string }

export interface SampleEmailModalProps {
  sampleId: string;   // internal samples.id — database key only
  /** User-facing samples.sample_no (SAM-2026-0001); sampleId is shown only when this is empty. */
  sampleNo?: string | null;
  customerName: string;
  productName: string;
  quantity: string;
  unit: string;
  lotNo: string;
  sentDate: string;
  followupDue: string;
  courier: string;
  trackingNumber: string;
  sentBy: string;
  podUrl: string | null;
  podFileName: string;
  /** The COA of every product that has one (products without a COA are left out). */
  coas: SampleEmailCoa[];
  /** At least one product has a rate > 0: make the Proforma Invoice and attach it (user can untick). */
  withPI: boolean;
  /**
   * Sampling Board S06 "Email PI" (Phase 6). OFF by default — without it this
   * window is exactly the normal Email to Client. ON: subject / body about the
   * Proforma Invoice, ONLY the PI attached (no POD / COA), and the send saves
   * ONLY samples.pi_email_sent_at (+ the first-time pi_no) — never status,
   * email_sent / email_sent_at / client_email or any dispatch field.
   */
  piOnly?: boolean;
  onClose: () => void;
  onSent: () => void;
}

async function urlToBase64(url: string): Promise<{ base64: string; mimeType: string }> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch attachment (HTTP ${res.status})`);
  const blob = await res.blob();
  const mimeType = blob.type || 'application/octet-stream';
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return { base64: btoa(binary), mimeType };
}

function buildBody(p: SampleEmailModalProps): string {
  // 2026-11-14: product name only — Grade / Spec is no longer printed anywhere.
  const product = p.productName;
  const dispatchDate = p.sentDate
    ? new Date(p.sentDate + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
    : '—';

  const lines: (string | null)[] = [
    'Dear Sir / Madam,',
    '',
    `Greetings from Himalaya Terpenes Pvt. Ltd. We are pleased to inform you that a sample of ${product} has been dispatched to you. The details are as follows:`,
    '',
    `Product: ${product}`,
    `Lot No.: ${p.lotNo || '—'}`,
    `Quantity: ${p.quantity} ${p.unit}`,
    `Dispatch Date: ${dispatchDate}`,
    `Courier / AWB: ${p.courier || '—'}`,
    `Tracking Number: ${p.trackingNumber || '—'}`,
    '',
    'Kindly find the attached documents (POD and COA) for your reference. We would greatly appreciate it if you could evaluate the sample at your convenience and share your valuable feedback. If possible, we would be grateful to receive your comments within the next few days, as they will help us better understand your requirements and provide any further assistance you may need.',
    '',
    'Thank you for your time and consideration. We look forward to your feedback and to the opportunity of building a long-term business relationship with you.',
    '',
    'Warm regards,',
    '',
    p.sentBy || 'Sales Team',
    'Himalaya Terpenes Pvt. Ltd.',
    'Tel.: 91-22-35397800/01',
    'E-mail: mum@himalayaterpene.com',
    'Web: www.himalayaterpene.com',
  ];

  return lines.filter(l => l !== null).join('\n');
}

// PI-only mode (Sampling Board S06) — subject and body about the PI alone.
const piOnlySubject = (p: SampleEmailModalProps, piNo?: string) =>
  `Proforma Invoice${piNo ? ` ${piNo}` : ''} — ${p.productName} — ${p.sampleNo?.trim() || p.sampleId} — HIMALAYA TERPENES PVT. LTD.`;

function buildPIOnlyBody(p: SampleEmailModalProps, piNo: string): string {
  return [
    'Dear Sir / Madam,',
    '',
    `Greetings from Himalaya Terpenes Pvt. Ltd. Thank you for your interest in a sample of ${p.productName}.`,
    '',
    piBodyLine(piNo),
    '',
    'We will dispatch the sample once the payment is received, and share the dispatch details with you.',
    '',
    'Warm regards,',
    '',
    'Sales Team',
    'Himalaya Terpenes Pvt. Ltd.',
    'Tel.: 91-22-35397800/01',
    'E-mail: mum@himalayaterpene.com',
    'Web: www.himalayaterpene.com',
  ].join('\n');
}

export function SampleEmailModal(props: SampleEmailModalProps) {
  const piOnly = props.piOnly === true;
  const { activeDoer, user, data: store } = useAppStore();
  const senderEmail = activeDoer?.email ?? user?.email ?? '';
  const userName = activeDoer?.display_name || user?.user_metadata?.full_name || user?.email || '';
  // 2026-11-18: load Google sign-in now, not on Send (see preloadGoogleSignIn).
  useEffect(() => { preloadGoogleSignIn(); }, []);
  const defaultCCs = (user?.email ?? '').toLowerCase() === SHISHIR
    ? ['sales@himalayaterpene.com', 'anil@himalayaterpene.com']
    : [SHISHIR, 'anil@himalayaterpene.com'];

  const [to, setTo]           = useState('');
  const [toError, setToError] = useState('');
  const [subject, setSubject] = useState(piOnly ? piOnlySubject(props) :
    `Sample Dispatched — ${props.productName} — ${props.sampleNo?.trim() || props.sampleId} — HIMALAYA TERPENES PVT. LTD.`
  );
  const [body, setBody]         = useState(() => (piOnly ? '' : buildBody(props)));
  const [customCC, setCustomCC] = useState('');
  const [extraCCs, setExtraCCs] = useState<string[]>([...defaultCCs]);
  const [selectedCC, setSelectedCC] = useState<Set<string>>(() => new Set(defaultCCs));
  const [status, setStatus]     = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState('');
  const [sentNote, setSentNote] = useState('');

  // Proforma Invoice: the same prepareSamplePI + generateSamplePIPDF the PI PDF
  // button uses, so the attached PDF is exactly the downloaded one.
  const [pi, setPi] = useState<{ data: SamplePIData; prevSentAt: string | null } | null>(null);
  const [piState, setPiState] = useState<'none' | 'loading' | 'ready' | 'error'>(props.withPI || piOnly ? 'loading' : 'none');
  const [piError, setPiError] = useState('');
  const [attachPI, setAttachPI] = useState(true);
  // PI-only: the PI is always attached (it is the whole email).
  const piAttached = piState === 'ready' && !!pi && (attachPI || piOnly);
  // File names as sent (and listed): POD, each COA, PI — never two the same.
  // PI-only sends no POD / COA.
  const coas = piOnly ? [] : (props.coas ?? []);
  const podUrl = piOnly ? null : props.podUrl;
  const named = uniqueNames([
    podUrl ? (props.podFileName || 'POD.pdf') : null,
    ...coas.map(c => c.fileName || 'COA.pdf'),
    piAttached && pi ? `${pi.data.piNo}.pdf` : null,
  ]);
  const podName = named[0];
  const coaNames = named.slice(1, 1 + coas.length) as string[];
  const piName = named[1 + coas.length];
  // COAs (by URL) that could not be downloaded: the next Send goes without them.
  const [failedCoas, setFailedCoas] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!props.withPI && !piOnly) return;
    let live = true;
    // Test mode saves nothing — not even the first-time pi_no.
    prepareSamplePI(props.sampleId, store.customers, userName, { savePiNo: !TEST_TO })
      .then(({ data, row, saveWarning }) => {
        if (!live) return;
        setPi({ data, prevSentAt: row.pi_email_sent_at ?? null });
        if (piOnly) { setBody(buildPIOnlyBody(props, data.piNo)); setSubject(piOnlySubject(props, data.piNo)); }
        else setBody(b => withPILine(b, data.piNo, true));
        if (saveWarning) setPiError(saveWarning);
        setPiState('ready');
      })
      .catch(err => {
        if (!live) return;
        setPiError(piOnly
          ? `The Proforma Invoice could not be made: ${err?.message || err}.`
          : `The Proforma Invoice could not be made: ${err?.message || err}. The email can still be sent without it.`);
        setPiState('error');
      });
    return () => { live = false; };
    // Loaded once per opened window.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.sampleId]);

  const toggleAttachPI = (on: boolean) => {
    setAttachPI(on);
    if (pi) setBody(b => withPILine(b, pi.data.piNo, on));
  };

  useEffect(() => {
    supabase
      .from('customers')
      .select('primary_contact_email')
      .eq('company_name', props.customerName)
      .maybeSingle()
      .then(({ data }) => {
        if (data?.primary_contact_email) setTo(data.primary_contact_email);
      });
  }, [props.customerName]);

  const toggleCC = (email: string) => setSelectedCC(prev => {
    const next = new Set(prev);
    next.has(email) ? next.delete(email) : next.add(email);
    return next;
  });

  const addCustomCC = () => {
    const email = customCC.trim();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return;
    if (!extraCCs.includes(email)) {
      setExtraCCs(prev => [...prev, email]);
      setSelectedCC(prev => new Set([...prev, email]));
    }
    setCustomCC('');
  };

  const ccString = [...selectedCC].filter(Boolean).join(', ');

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    // Test mode sends to TEST_TO, so the customer's To may be empty.
    if (!TEST_TO) {
      if (!to.trim()) { setToError('Recipient email is required.'); return; }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to.trim())) { setToError('Enter a valid email address.'); return; }
    }
    setToError('');
    setStatus('sending');
    setErrorMsg('');

    try {
      if (piOnly && !(piAttached && pi)) throw new Error('The Proforma Invoice is not ready — it cannot be sent.');
      const attachments: Attachment[] = [];
      if (podUrl) {
        const { base64, mimeType } = await urlToBase64(podUrl);
        attachments.push({ base64, fileName: podName || 'POD.pdf', mimeType });
      }
      // Every COA. One that cannot be downloaded stops this Send with a warning
      // naming it; the next Send goes with the others.
      const newlyFailed: string[] = [];
      for (let i = 0; i < coas.length; i++) {
        if (failedCoas.has(coas[i].url)) continue;
        try {
          const { base64, mimeType } = await urlToBase64(coas[i].url);
          attachments.push({ base64, fileName: coaNames[i], mimeType });
        } catch {
          newlyFailed.push(coas[i].url);
        }
      }
      if (newlyFailed.length) {
        setFailedCoas(prev => new Set([...prev, ...newlyFailed]));
        setStatus('idle');
        return;
      }
      if (piAttached && pi) {
        const doc = generateSamplePIPDF(pi.data, false);
        const base64 = (doc.output('datauristring') as string).split(',')[1];
        attachments.push({ base64, fileName: piName || `${pi.data.piNo}.pdf`, mimeType: 'application/pdf' });
      }

      await sendViaGmailAsUser({
        to: TEST_TO || to.trim(),
        cc: TEST_TO ? '' : ccString,
        subject, body, attachments,
      }, senderEmail);
    } catch (err: any) {
      setStatus('error');
      setErrorMsg(err?.message || 'Failed to send. Please try again.');
      return;
    }

    // Test sends save nothing.
    if (TEST_TO) {
      setStatus('sent');
      setTimeout(() => { props.onSent(); props.onClose(); }, 1500);
      return;
    }

    // PI-only: record ONLY the PI-sent time — no status, email_sent_at,
    // client_email or dispatch field (so S09 / "Dispatched" are untouched).
    if (piOnly) {
      const piSentAt = new Date().toISOString();
      const { error: piErr } = await supabase.from('samples').update({ pi_email_sent_at: piSentAt }).eq('id', props.sampleId);
      if (piErr) {
        setSentNote(`The email was sent, but the PI-sent time could not be saved: ${piErr.message}`);
      } else {
        logActivity({
          module: 'samples', recordId: props.sampleId, recordLabel: props.customerName, action: 'update',
          before: { pi_email_sent_at: pi?.prevSentAt ?? null },
          after: { pi_email_sent_at: piSentAt },
        });
      }
      setStatus('sent');
      if (!piErr) setTimeout(() => { props.onSent(); props.onClose(); }, 1500);
      return;
    }

    // Record the send. pi_email_sent_at only when the PI went with it (the
    // "PI emailed" tag in the Sampling list reads it).
    const sentAt = new Date().toISOString();
    const sentFields: Record<string, any> = { email_sent_at: sentAt, email_sent: true, client_email: to.trim() };
    if (piAttached) sentFields.pi_email_sent_at = sentAt;
    const [{ error: sentErr }] = await Promise.all([
      supabase.from('samples').update(sentFields).eq('id', props.sampleId),
      // Advance to dispatched only if still pending — never downgrade a later-stage sample
      supabase.from('samples').update({ status: 'dispatched' }).eq('id', props.sampleId).eq('status', 'pending').select('id').then(async ({ data, error }) => {
        if (!error && data && data.length > 0) {
          const changedAt = new Date().toISOString();
          await supabase.from('sample_status_history').insert({ sample_id: props.sampleId, status: 'dispatched', changed_at: changedAt });
          logActivity({
            module: 'samples', recordId: props.sampleId, recordLabel: props.customerName, action: 'update',
            before: { status: 'pending' },
            after: { status: 'dispatched' },
          });
        }
      }),
    ]);
    if (sentErr) {
      setSentNote(`The email was sent, but it could not be marked as sent: ${sentErr.message}`);
    } else {
      logActivity({
        module: 'samples', recordId: props.sampleId, recordLabel: props.customerName, action: 'update',
        before: { email_sent: false, email_sent_at: null, client_email: null, ...(piAttached ? { pi_email_sent_at: pi?.prevSentAt ?? null } : {}) },
        after: sentFields,
      });
    }
    setStatus('sent');
    if (!sentErr) setTimeout(() => { props.onSent(); props.onClose(); }, 1500);
  };

  const chipCls = (sel: boolean) =>
    `inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10.5px] font-medium border transition-colors select-none cursor-pointer ${
      sel
        ? 'bg-[#e8f0fe] border-[#4285f4] text-[#1a56db]'
        : 'bg-g50 border-g200 text-g500 hover:border-g400'
    }`;

  const attachmentNames = [podName, ...coaNames].filter(Boolean) as string[];
  const failedNames = coas.map((c, i) => (failedCoas.has(c.url) ? coaNames[i] : null)).filter(Boolean) as string[];
  const showPIRow = piState === 'loading' || piState === 'ready';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-blk/40 backdrop-blur-[2px] p-4 animate-in fade-in duration-200">
      <div className="bg-white rounded-[4px] shadow-2xl w-full max-w-[580px] overflow-hidden animate-in zoom-in-95 duration-200 flex flex-col max-h-[90vh]">

        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-g200 bg-g50 flex-shrink-0">
          <div className="flex items-center gap-2">
            <Mail size={15} className="text-red-mrt" />
            <div>
              <h2 className="font-serif text-[16px] text-blk tracking-tight leading-tight">
                Email <em className="italic text-red-mrt">{piOnly ? 'Proforma Invoice' : 'Sample Dispatch'}</em>
              </h2>
              <p className="text-[10.5px] text-g400 mt-[1px]">{piOnly
                ? 'Sends via Gmail · Attaches only the Proforma Invoice PDF · Saves only the PI-sent time'
                : `Sends via Gmail · Attaches POD / COA if uploaded${props.withPI ? ' · Proforma Invoice PDF' : ''}`}</p>
            </div>
          </div>
          <button type="button" onClick={props.onClose} className="text-g400 hover:text-blk transition-colors p-1 rounded">
            <X size={18} />
          </button>
        </div>

        {status === 'sent' ? (
          <div className="p-10 flex flex-col items-center gap-3 text-center">
            <div className="w-12 h-12 rounded-full bg-green-100 flex items-center justify-center">
              <svg viewBox="0 0 24 24" width="22" height="22" stroke="#22c55e" strokeWidth="2.5" fill="none">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            </div>
            <div className="font-semibold text-[15px] text-blk">Email sent successfully</div>
            <div className="text-[12px] text-g400">{piOnly ? 'Proforma Invoice' : 'Dispatch notification'} delivered to {TEST_TO || to}</div>
            {sentNote && (
              <>
                <div className="text-[11.5px] text-amber-800 bg-amber-50 border border-amber-200 rounded-[3px] px-3 py-2">{sentNote}</div>
                <Button type="button" variant="secondary" onClick={props.onClose}>Close</Button>
              </>
            )}
          </div>
        ) : (
          <form onSubmit={handleSend} className="flex flex-col flex-1 min-h-0">

            {/* Scrollable body */}
            <div className="overflow-y-auto flex-1 p-5 flex flex-col gap-4 email-modal-body">

            {TEST_TO && (
              <div className="bg-yellow-50 border border-yellow-300 rounded-[3px] p-[9px_13px] text-[11.5px] text-yellow-800 font-semibold">
                Test mode: this email goes only to {TEST_TO.split('@')[0]}@, with no CC, and nothing is saved.
              </div>
            )}

            {/* To */}
            <div>
              <label className="block text-[10px] font-bold text-g500 tracking-[0.5px] uppercase mb-1">
                To <span className="text-red-mrt">*</span>
              </label>
              <div className="relative">
                <Mail size={12} className="absolute left-3 top-1/2 -translate-y-1/2 text-g400 pointer-events-none" />
                <input
                  type="text" value={to}
                  onChange={e => { setTo(e.target.value); setToError(''); }}
                  placeholder="customer@company.com"
                  className={`w-full h-9 pl-8 pr-3 bg-g50 border rounded-[3px] font-mono text-[12px] text-blk focus:ring-4 outline-none ${
                    toError ? 'border-red-mrt focus:ring-red-lt' : 'border-g300 focus:border-red-mrt focus:ring-red-lt'
                  }`}
                />
              </div>
              {toError && <p className="mt-1 text-[10.5px] text-red-mrt font-medium">{toError}</p>}
            </div>

            {/* CC */}
            <div className={TEST_TO ? 'opacity-50' : undefined}>
              <label className="block text-[10px] font-bold text-g500 tracking-[0.5px] uppercase mb-1.5">
                CC{TEST_TO && <span className="normal-case font-medium"> — not used in test mode</span>}
              </label>
              <div className="flex flex-wrap gap-1.5 mb-2">
                {extraCCs.map(email => (
                  <button key={email} type="button" onClick={() => toggleCC(email)} className={chipCls(selectedCC.has(email))}>
                    {selectedCC.has(email) && (
                      <svg viewBox="0 0 24 24" width="10" height="10" stroke="currentColor" strokeWidth="2.5" fill="none">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    )}
                    {email}
                  </button>
                ))}
              </div>
              <div className="flex gap-2 items-center">
                <input
                  type="text" value={customCC}
                  onChange={e => setCustomCC(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') { addCustomCC(); e.preventDefault(); } }}
                  placeholder="Add custom CC email…"
                  className="flex-1 h-8 px-3 bg-g50 border border-g300 rounded-[3px] font-mono text-[11.5px] text-blk focus:border-red-mrt focus:ring-4 focus:ring-red-lt outline-none"
                />
                <Button type="button" size="sm" variant="secondary" onClick={addCustomCC}>+ Add</Button>
              </div>
              <p className="mt-1.5 text-[10px] text-g400 font-mono truncate">CC: {TEST_TO ? '(none — test mode)' : ccString}</p>
            </div>

            {/* Subject */}
            <div>
              <label className="block text-[10px] font-bold text-g500 tracking-[0.5px] uppercase mb-1">Subject</label>
              <input
                type="text" title="Email subject" placeholder="Subject"
                value={subject} onChange={e => setSubject(e.target.value)}
                className="w-full h-9 px-3 bg-g50 border border-g300 rounded-[3px] font-sans text-[13px] font-medium text-blk focus:border-red-mrt focus:ring-4 focus:ring-red-lt outline-none"
              />
            </div>

            {/* Body */}
            <div>
              <label className="block text-[10px] font-bold text-g500 tracking-[0.5px] uppercase mb-1">Message Body</label>
              <textarea
                title="Message body" placeholder="Message body"
                value={body} onChange={e => setBody(e.target.value)}
                className="w-full min-h-[260px] p-3 bg-g50 border border-g300 rounded-[3px] font-sans text-[12.5px] leading-relaxed text-blk focus:border-red-mrt focus:ring-4 focus:ring-red-lt outline-none resize-none"
              />
            </div>

            {/* Attachments */}
            {attachmentNames.length > 0 || showPIRow ? (
              <div className="bg-blue-50 border border-blue-100 rounded-[3px] p-[9px_13px] flex items-start gap-2.5">
                <Paperclip size={13} className="text-blue-500 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  {attachmentNames.map(n => (
                    failedNames.includes(n)
                      ? <div key={n} className="text-[11.5px] font-semibold text-g400 line-through" title="Could not be downloaded — not attached">{n}</div>
                      : <div key={n} className="text-[11.5px] font-semibold text-blue-900">{n}</div>
                  ))}
                  {attachmentNames.length > 0 && (
                    <div className="text-[10px] text-blue-500 mt-0.5">Uploaded files attached automatically</div>
                  )}
                  {piState === 'loading' && (
                    <div className={`flex items-center gap-1.5 text-[11px] text-blue-700 ${attachmentNames.length ? 'mt-2' : ''}`}>
                      <Loader2 size={12} className="animate-spin" /> Preparing the Proforma Invoice…
                    </div>
                  )}
                  {piState === 'ready' && pi && piOnly && (
                    <div className="text-[11.5px] font-semibold text-blue-900">{piName || `${pi.data.piNo}.pdf`}</div>
                  )}
                  {piState === 'ready' && pi && !piOnly && (
                    <label className={`flex items-center gap-2 cursor-pointer select-none ${attachmentNames.length ? 'mt-2' : ''}`}>
                      <input type="checkbox" checked={attachPI} onChange={e => toggleAttachPI(e.target.checked)} className="accent-red-mrt" />
                      <span className="text-[11.5px] font-semibold text-blue-900">Attach Proforma Invoice</span>
                      <span className={`text-[11px] font-mono ${attachPI ? 'text-blue-700' : 'text-g400 line-through'}`}>{piName || `${pi.data.piNo}.pdf`}</span>
                    </label>
                  )}
                </div>
              </div>
            ) : (
              <div className="bg-g50 border border-g200 rounded-[3px] p-[9px_13px] flex items-center gap-2.5">
                <Paperclip size={13} className="text-g400 shrink-0" />
                <div className="text-[11px] text-g500">No POD or COA uploaded — email will be sent without attachment</div>
              </div>
            )}

            {failedNames.length > 0 && (
              <div className="bg-amber-50 border border-amber-200 rounded-[3px] p-[9px_13px] text-[11.5px] text-amber-800 font-medium">
                Could not download {failedNames.length === 1 ? 'this COA' : 'these COAs'}: {failedNames.join(', ')}.
                {' '}Click Send Email again to send without {failedNames.length === 1 ? 'it' : 'them'}, with the other attachments.
              </div>
            )}

            {piError && (
              <div className="bg-amber-50 border border-amber-200 rounded-[3px] p-[9px_13px] text-[11.5px] text-amber-800 font-medium">
                {piError}
              </div>
            )}

            {!OAUTH_CONFIGURED && (
              <div className="bg-amber-50 border border-amber-200 rounded-[3px] p-[9px_13px] text-[11.5px] text-amber-800 font-medium">
                Email sending requires Google OAuth configuration. Contact your administrator to set up{' '}
                <code className="font-mono text-[10.5px] bg-amber-100 px-1 rounded">VITE_GOOGLE_CLIENT_ID</code>.
              </div>
            )}

            {status === 'error' && (
              <div className="bg-red-50 border border-red-200 rounded-[3px] p-[9px_13px] text-[11.5px] text-red-mrt font-medium">
                {errorMsg}
              </div>
            )}

            </div>{/* end scrollable body */}

            {/* Sticky footer */}
            <div className="flex items-center justify-end gap-3 px-5 py-3.5 border-t border-g200 flex-shrink-0">
              <Button type="button" variant="secondary" onClick={props.onClose} disabled={status === 'sending'}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={status === 'sending' || !OAUTH_CONFIGURED || piState === 'loading' || (piOnly && piState !== 'ready')}>
                {status === 'sending'
                  ? <><Loader2 size={13} className="animate-spin mr-1.5" />Sending…</>
                  : <><Send size={13} className="stroke-[2.5px] mr-1.5" />Send Email</>}
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
