// EMAIL PI (Sampling Proforma Invoice, Phase 3). Same look as SampleEmailModal.
//
// The PI data comes from prepareSamplePI (src/lib/samplePI.ts) — the same call
// the PI PDF / PI DOCX buttons use, which also saves pi_no the first time — so
// the emailed PDF is exactly the downloaded PDF.
import React, { useState, useEffect } from 'react';
import { X, Send, Paperclip, Mail, Loader2 } from 'lucide-react';
import { Button } from './ui';
import { sendViaGmailAsUser, preloadGoogleSignIn } from '../lib/gmail';
import { supabase } from '../lib/supabase';
import { logActivity } from '../lib/activityLog';
import { isValidEmail } from '../lib/emailValidation';
import { prepareSamplePI, generateSamplePIPDF, type SamplePIData } from '../lib/samplePI';
import type { Customer } from '../lib/types';
import { useAppStore } from '../store';

// TEST MODE: while this is not empty the email goes ONLY to this address, with
// no CC, and the sample is NOT marked as PI emailed. '' = real sending to the
// customer with the normal CC list (live since 2026-12-07).
const TEST_TO: string = '';

const SHISHIR = 'shishir@himalayaterpene.com';
const OAUTH_CONFIGURED = !!import.meta.env.VITE_GOOGLE_CLIENT_ID;

export interface SamplePIEmailModalProps {
  sampleId: string;
  onClose: () => void;
  /** Called after a successful send, with the pi_email_sent_at that was saved. */
  onSent?: (sentAt: string) => void;
}

// Main Office contact emails (main + extra emails), primary first — same
// source as SendEmailModal's getSiteContacts / getPrimaryContact.
function mainOfficeEmails(customer?: Customer): { primary: string; others: string[] } {
  const contacts = customer?.sites?.[0]?.contacts ?? [];
  const primaryContact = contacts.find(c => c.isPrimary && c.email) ?? contacts.find(c => c.email);
  const primary = (primaryContact?.email ?? '').trim();
  const all = contacts.flatMap(c => [c.email, ...(c.extraEmails ?? [])]).map(e => (e ?? '').trim()).filter(Boolean);
  const others = Array.from(new Set(all)).filter(e => e.toLowerCase() !== primary.toLowerCase());
  return { primary, others };
}

export function SamplePIEmailModal({ sampleId, onClose, onSent }: SamplePIEmailModalProps) {
  const { activeDoer, user, data: store } = useAppStore();
  const senderEmail = activeDoer?.email ?? user?.email ?? '';
  const userName = activeDoer?.display_name || user?.user_metadata?.full_name || user?.email || '';
  useEffect(() => { preloadGoogleSignIn(); }, []);

  // Signature: the same block as the Order PI email (SendEmailModal's sigBlock) —
  // app_settings signatory, else the default authorized signatory.
  const settings = store.settings;
  const defaultSig = store.signatories.find((s: any) => s.is_default);
  const sigName = settings?.signatory_name || defaultSig?.name || 'Sales Team';
  const sigDesigText = settings?.signatory_name ? (settings.signatory_title || '') : (defaultSig?.designation || '');
  const sigBlock = `${sigName}${sigDesigText ? `\n${sigDesigText}` : ''}\nHIMALAYA TERPENES PVT. LTD.\nTel.: 91-22-35397800/01\nE-mail: mum@himalayaterpene.com\nWeb: www.himalayaterpene.com`;

  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadError, setLoadError] = useState('');
  const [pi, setPi] = useState<{ data: SamplePIData; cust: string; prevSentAt: string | null } | null>(null);
  const [noCustomerEmail, setNoCustomerEmail] = useState(false);

  const [to, setTo]             = useState('');
  const [toError, setToError]   = useState('');
  const [subject, setSubject]   = useState('');
  const [body, setBody]         = useState('');
  const [customCC, setCustomCC] = useState('');
  const [extraCCs, setExtraCCs] = useState<string[]>([]);
  const [selectedCC, setSelectedCC] = useState<Set<string>>(new Set());
  const [status, setStatus]     = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState('');
  const [sentNote, setSentNote] = useState('');

  // Load the PI (saves pi_no the first time) and fill To / CC / Subject / Body.
  useEffect(() => {
    let live = true;
    prepareSamplePI(sampleId, store.customers, userName).then(({ data, row, customer, saveWarning }) => {
      if (!live) return;
      const { primary, others } = mainOfficeEmails(customer);
      // CC: the Order PI email's rules (SendEmailModal, mode 'order') — the
      // other Main Office contacts, then Shishir (sales@ when Shishir sends),
      // anil@, accounts@ and mum@. Invalid addresses are shown but not ticked.
      const defaultCCs = [
        ...((user?.email ?? '').toLowerCase() === SHISHIR
          ? ['sales@himalayaterpene.com', 'anil@himalayaterpene.com']
          : [SHISHIR, 'anil@himalayaterpene.com']),
        'accounts@himalayaterpene.com', 'mum@himalayaterpene.com',
      ];
      const ccList = Array.from(new Set([...others, ...defaultCCs]))
        .filter(e => e.toLowerCase() !== primary.toLowerCase());
      const products = data.rows.map(r => r.description).filter(Boolean).join(', ');

      setPi({ data, cust: String(row.cust ?? ''), prevSentAt: row.pi_email_sent_at ?? null });
      setTo(primary);
      setNoCustomerEmail(!primary);
      setExtraCCs(ccList);
      setSelectedCC(new Set(ccList.filter(isValidEmail)));
      setSubject(`Proforma Invoice ${data.piNo} — HIMALAYA TERPENES PVT. LTD.`);
      setBody(`Dear Sir/Madam,\n\nPlease find attached our Proforma Invoice ${data.piNo} for ${products}.\n\nKindly arrange the payment to our bank account mentioned in the invoice.\n\nFor any clarification, please feel free to contact us.\n\nWarm regards,\n\n${sigBlock}`);
      if (saveWarning) setLoadError(saveWarning);
      setLoadState('ready');
    }).catch(err => {
      if (!live) return;
      setLoadError(err?.message || 'Could not load the Proforma Invoice.');
      setLoadState('error');
    });
    return () => { live = false; };
    // Loaded once per opened window.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sampleId]);

  const toggleCC = (email: string) => setSelectedCC(prev => {
    const next = new Set(prev);
    next.has(email) ? next.delete(email) : next.add(email);
    return next;
  });

  const addCustomCC = () => {
    const email = customCC.trim();
    if (!isValidEmail(email)) return;
    if (!extraCCs.includes(email)) setExtraCCs(prev => [...prev, email]);
    setSelectedCC(prev => new Set([...prev, email]));
    setCustomCC('');
  };

  const ccString = [...selectedCC].filter(Boolean).filter(e => e.toLowerCase() !== to.trim().toLowerCase()).join(', ');
  const toMissing = !to.trim();
  const canSend = loadState === 'ready' && !!pi && !toMissing && OAUTH_CONFIGURED && status !== 'sending';

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pi) return;
    if (toMissing) { setToError('Recipient email is required.'); return; }
    if (!isValidEmail(to)) { setToError('Enter a valid email address.'); return; }
    const badCc = ccString.split(',').map(s => s.trim()).filter(s => s && !isValidEmail(s));
    if (!TEST_TO && badCc.length) { setErrorMsg(`Invalid CC address: ${badCc.join(', ')}. Untick it.`); setStatus('error'); return; }
    setToError('');
    setStatus('sending');
    setErrorMsg('');

    try {
      // Same PDF as the PI PDF button: generateSamplePIPDF on the same data.
      const doc = generateSamplePIPDF(pi.data, false);
      const base64 = (doc.output('datauristring') as string).split(',')[1];
      await sendViaGmailAsUser({
        to: TEST_TO || to.trim(),
        cc: TEST_TO ? '' : ccString,
        subject, body,
        attachments: [{ base64, fileName: `${pi.data.piNo}.pdf`, mimeType: 'application/pdf' }],
      }, senderEmail);
    } catch (err: any) {
      setStatus('error');
      setErrorMsg(`Email not sent: ${err?.message || 'Failed to send. Please try again.'}`);
      return;
    }

    // Test sends never mark the sample: no pi_email_sent_at, no log, and no
    // "PI emailed" tag in the list (onSent is not called).
    if (TEST_TO) {
      setStatus('sent');
      setTimeout(onClose, 1500);
      return;
    }

    // Sent — record it.
    const sentAt = new Date().toISOString();
    const { error } = await supabase.from('samples').update({ pi_email_sent_at: sentAt }).eq('id', sampleId);
    if (error) {
      setSentNote(`The email was sent, but "PI emailed" could not be saved: ${error.message}`);
    } else {
      logActivity({
        module: 'samples', recordId: sampleId, recordLabel: pi.cust, action: 'update',
        before: { pi_email_sent_at: pi.prevSentAt },
        after: { pi_email_sent_at: sentAt },
      });
    }
    setStatus('sent');
    onSent?.(sentAt);
    if (!error) setTimeout(onClose, 1500);
  };

  const chipCls = (sel: boolean) =>
    `inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10.5px] font-medium border transition-colors select-none cursor-pointer ${
      sel
        ? 'bg-[#e8f0fe] border-[#4285f4] text-[#1a56db]'
        : 'bg-g50 border-g200 text-g500 hover:border-g400'
    }`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-blk/40 backdrop-blur-[2px] p-4 animate-in fade-in duration-200 max-md:p-0">
      <div className="bg-white rounded-[4px] shadow-2xl w-full max-w-[580px] overflow-hidden animate-in zoom-in-95 duration-200 flex flex-col max-h-[90vh] max-md:max-w-none max-md:h-full max-md:max-h-none max-md:rounded-none">

        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-g200 bg-g50 flex-shrink-0">
          <div className="flex items-center gap-2">
            <Mail size={15} className="text-red-mrt" />
            <div>
              <h2 className="font-serif text-[16px] text-blk tracking-tight leading-tight">
                Email <em className="italic text-red-mrt">Proforma Invoice</em>
              </h2>
              <p className="text-[10.5px] text-g400 mt-[1px]">Sends via Gmail · PI PDF attached automatically</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-g400 hover:text-blk transition-colors p-1 rounded max-md:w-10 max-md:h-10 max-md:flex max-md:items-center max-md:justify-center">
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
            <div className="text-[12px] text-g400">Proforma Invoice {pi?.data.piNo} sent to {TEST_TO || to}</div>
            {sentNote && (
              <>
                <div className="text-[11.5px] text-amber-800 bg-amber-50 border border-amber-200 rounded-[3px] px-3 py-2">{sentNote}</div>
                <Button type="button" variant="secondary" onClick={onClose}>Close</Button>
              </>
            )}
          </div>
        ) : loadState === 'loading' ? (
          <div className="p-10 flex items-center justify-center gap-2 text-[12px] text-g500">
            <Loader2 size={14} className="animate-spin" /> Preparing the Proforma Invoice…
          </div>
        ) : loadState === 'error' ? (
          <div className="p-5 flex flex-col gap-4">
            <div className="bg-red-50 border border-red-200 rounded-[3px] p-[9px_13px] text-[11.5px] text-red-mrt font-medium">
              {loadError}
            </div>
            <div className="flex justify-end"><Button type="button" variant="secondary" onClick={onClose}>Close</Button></div>
          </div>
        ) : (
          <form onSubmit={handleSend} className="flex flex-col flex-1 min-h-0">

            {/* Scrollable body */}
            <div className="overflow-y-auto flex-1 p-5 flex flex-col gap-4 email-modal-body">

            {TEST_TO && (
              <div className="bg-yellow-50 border border-yellow-300 rounded-[3px] p-[9px_13px] text-[11.5px] text-yellow-800 font-semibold">
                Test mode: this email goes only to {TEST_TO.split('@')[0]}@
              </div>
            )}

            {loadError && (
              <div className="bg-amber-50 border border-amber-200 rounded-[3px] p-[9px_13px] text-[11.5px] text-amber-800 font-medium">
                {loadError}
              </div>
            )}

            {/* To */}
            <div>
              <label className="block text-[10px] font-bold text-g500 tracking-[0.5px] uppercase mb-1 max-md:text-[11.5px]">
                To <span className="text-red-mrt">*</span>
              </label>
              <div className="relative">
                <Mail size={12} className="absolute left-3 top-1/2 -translate-y-1/2 text-g400 pointer-events-none" />
                <input
                  type="text" value={to}
                  onChange={e => { setTo(e.target.value); setToError(''); }}
                  placeholder="customer@company.com"
                  className={`w-full h-9 pl-8 pr-3 bg-g50 border rounded-[3px] font-mono text-[12px] text-blk focus:ring-4 outline-none max-md:h-11 max-md:text-[16px] ${
                    toError || (noCustomerEmail && toMissing) ? 'border-red-mrt focus:ring-red-lt' : 'border-g300 focus:border-red-mrt focus:ring-red-lt'
                  }`}
                />
              </div>
              {noCustomerEmail && toMissing && !toError && (
                <p className="mt-1 text-[10.5px] text-red-mrt font-medium max-md:text-[12px]">
                  This customer has no primary contact email. Type the recipient's email to send.
                </p>
              )}
              {toError && <p className="mt-1 text-[10.5px] text-red-mrt font-medium max-md:text-[12px]">{toError}</p>}
            </div>

            {/* CC */}
            <div className={TEST_TO ? 'opacity-50' : undefined}>
              <label className="block text-[10px] font-bold text-g500 tracking-[0.5px] uppercase mb-1.5 max-md:text-[11.5px]">
                CC{TEST_TO && <span className="normal-case font-medium"> — not used in test mode</span>}
              </label>
              <div className="flex flex-wrap gap-1.5 mb-2">
                {extraCCs.filter(email => email.toLowerCase() !== to.trim().toLowerCase()).map(email => (
                  <button key={email} type="button" onClick={() => toggleCC(email)} className={chipCls(selectedCC.has(email))}>
                    {selectedCC.has(email) && (
                      <svg viewBox="0 0 24 24" width="10" height="10" stroke="currentColor" strokeWidth="2.5" fill="none">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    )}
                    {email}{!isValidEmail(email) && <span className="text-red-mrt"> (invalid)</span>}
                  </button>
                ))}
              </div>
              <div className="flex gap-2 items-center">
                <input
                  type="text" value={customCC}
                  onChange={e => setCustomCC(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') { addCustomCC(); e.preventDefault(); } }}
                  placeholder="Add custom CC email…"
                  className="flex-1 h-8 px-3 bg-g50 border border-g300 rounded-[3px] font-mono text-[11.5px] text-blk focus:border-red-mrt focus:ring-4 focus:ring-red-lt outline-none max-md:h-11 max-md:text-[16px]"
                />
                <Button type="button" size="sm" variant="secondary" onClick={addCustomCC} className="max-md:h-11">+ Add</Button>
              </div>
              <p className="mt-1.5 text-[10px] text-g400 font-mono truncate">CC: {TEST_TO ? '(none — test mode)' : ccString}</p>
            </div>

            {/* Subject */}
            <div>
              <label className="block text-[10px] font-bold text-g500 tracking-[0.5px] uppercase mb-1 max-md:text-[11.5px]">Subject</label>
              <input
                type="text" title="Email subject" placeholder="Subject"
                value={subject} onChange={e => setSubject(e.target.value)}
                className="w-full h-9 px-3 bg-g50 border border-g300 rounded-[3px] font-sans text-[13px] font-medium text-blk focus:border-red-mrt focus:ring-4 focus:ring-red-lt outline-none max-md:h-11 max-md:text-[16px]"
              />
            </div>

            {/* Body */}
            <div>
              <label className="block text-[10px] font-bold text-g500 tracking-[0.5px] uppercase mb-1 max-md:text-[11.5px]">Message Body</label>
              <textarea
                title="Message body" placeholder="Message body"
                value={body} onChange={e => setBody(e.target.value)}
                className="w-full min-h-[260px] p-3 bg-g50 border border-g300 rounded-[3px] font-sans text-[12.5px] leading-relaxed text-blk focus:border-red-mrt focus:ring-4 focus:ring-red-lt outline-none resize-none max-md:text-[16px]"
              />
            </div>

            {/* Attachment */}
            <div className="bg-blue-50 border border-blue-100 rounded-[3px] p-[9px_13px] flex items-start gap-2.5">
              <Paperclip size={13} className="text-blue-500 shrink-0 mt-0.5" />
              <div>
                <div className="text-[11.5px] font-semibold text-blue-900">{pi?.data.piNo}.pdf</div>
                <div className="text-[10px] text-blue-500 mt-0.5">PDF generated and attached automatically</div>
              </div>
            </div>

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
            <div className="flex items-center justify-end gap-3 px-5 py-3.5 border-t border-g200 flex-shrink-0 max-md:[&>button]:flex-1 max-md:[&>button]:h-11 max-md:[&>button]:justify-center">
              <Button type="button" variant="secondary" onClick={onClose} disabled={status === 'sending'}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={!canSend}>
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
