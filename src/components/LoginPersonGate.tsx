import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, KeyRound, Loader2, LogOut, UserRound } from 'lucide-react';
import {
  IDLE_MS, MAX_TRIES, checkLoginPersonPin, clearActivePerson, isFourDigits, isIdleExpired, listLoginPersons, lockMinutesLeft,
  personFor, setActivePerson, setLoginPersonPin, touchActivePerson, useActivePerson, type LoginPerson,
} from '../lib/loginPerson';

// Shared login (bhiwandi@): "Who are you?" → first time "Set your PIN" (twice), after that
// "Enter your PIN". Shown before any page; again in a new tab / browser session, after
// 30 min with no activity and on "Switch user". Logic + DB: src/lib/loginPerson.ts.

const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'] as const;

/** Wraps the app for a login in PERSON_PIN_LOGINS: the gate until a name + PIN is done. */
export function LoginPersonGuard({ email, onLogout, children }: { email: string; onLogout: () => void; children: React.ReactNode }) {
  const person = personFor(email, useActivePerson());

  // Activity keeps the name; 30 min with none → asked again.
  useEffect(() => {
    if (!person) return;
    const touch = () => touchActivePerson();
    ACTIVITY_EVENTS.forEach(ev => window.addEventListener(ev, touch, { passive: true, capture: true }));
    const check = () => { if (isIdleExpired()) clearActivePerson(); };
    const t = setInterval(check, 30_000);
    document.addEventListener('visibilitychange', check);
    return () => {
      ACTIVITY_EVENTS.forEach(ev => window.removeEventListener(ev, touch, { capture: true }));
      clearInterval(t);
      document.removeEventListener('visibilitychange', check);
    };
  }, [person?.id]);

  if (!person) return <LoginPersonGate email={email} onLogout={onLogout} />;
  return <>{children}</>;
}

type Stage = { kind: 'pick' } | { kind: 'set'; p: LoginPerson } | { kind: 'enter'; p: LoginPerson };

export function LoginPersonGate({ email, onLogout }: { email: string; onLogout: () => void }) {
  const [people, setPeople] = useState<LoginPerson[] | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [stage, setStage] = useState<Stage>({ kind: 'pick' });
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const pinRef = useRef<HTMLInputElement>(null);
  const pin2Ref = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setLoadErr('');
    try { setPeople(await listLoginPersons(email)); }
    catch (e: any) { setLoadErr(e?.message || 'Could not load the names — check your connection.'); }
  }, [email]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (stage.kind !== 'pick') pinRef.current?.focus(); }, [stage]);

  const go = (s: Stage, text = '') => { setStage(s); setPin(''); setPin2(''); setMsg(text); };
  const pick = (p: LoginPerson) => go(p.has_pin ? { kind: 'enter', p } : { kind: 'set', p });
  const enter = (p: LoginPerson) => setActivePerson({ id: p.id, name: p.name, email });

  const submitSet = async (p: LoginPerson) => {
    if (!isFourDigits(pin)) { setMsg('The PIN must be exactly 4 digits.'); return; }
    if (!pin2) { pin2Ref.current?.focus(); return; } // Enter in the first box → on to the second
    if (pin !== pin2) { setMsg('The two PINs do not match — enter them again.'); setPin(''); setPin2(''); pinRef.current?.focus(); return; }
    setBusy(true); setMsg('');
    try {
      const r = await setLoginPersonPin(p.id, pin);
      if (r === 'ok') enter(p);
      else if (r === 'has_pin') go({ kind: 'enter', p: { ...p, has_pin: true } }, 'A PIN is already set for this name — enter it.');
      else if (r === 'invalid') setMsg('The PIN must be exactly 4 digits.');
      else { go({ kind: 'pick' }, 'That name is no longer available.'); void load(); }
    } catch (e: any) { setMsg(e?.message || 'Could not save the PIN — check your connection.'); }
    finally { setBusy(false); }
  };

  const submitEnter = async (p: LoginPerson) => {
    if (!isFourDigits(pin)) { setMsg('Enter your 4-digit PIN.'); return; }
    setBusy(true); setMsg('');
    try {
      const r = await checkLoginPersonPin(p.id, pin);
      if (r.result === 'ok') { enter(p); return; }
      setPin(''); pinRef.current?.focus();
      if (r.result === 'wrong') setMsg(`Wrong PIN. ${r.tries_left} ${r.tries_left === 1 ? 'try' : 'tries'} left before ${p.name} is locked for 15 minutes.`);
      else if (r.result === 'locked') { setMsg(`Too many wrong PINs — ${p.name} is locked. Try again in ${lockMinutesLeft(r.locked_until)} min.`); void load(); }
      else if (r.result === 'no_pin') go({ kind: 'set', p: { ...p, has_pin: false } }, 'Your PIN was reset — set a new one.');
      else if (r.result === 'invalid') setMsg('Enter your 4-digit PIN.');
      else { go({ kind: 'pick' }, 'That name is no longer available.'); void load(); }
    } catch (e: any) { setMsg(e?.message || 'Could not check the PIN — check your connection.'); }
    finally { setBusy(false); }
  };

  // Digits only, 4 max. Enter submits the form.
  const pinInput = (value: string, set: (v: string) => void, label: string, ref?: React.Ref<HTMLInputElement>) => (
    <input ref={ref} type="password" inputMode="numeric" autoComplete="off" maxLength={4} value={value} disabled={busy} aria-label={label} placeholder={label}
      onChange={e => { set(e.target.value.replace(/\D/g, '').slice(0, 4)); setMsg(''); }}
      className="w-full text-center font-mono text-[20px] tracking-[10px] border border-g300 rounded-[3px] px-4 py-3 outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt disabled:opacity-60 placeholder:text-[13px] placeholder:tracking-normal placeholder:font-sans" />
  );

  return (
    <div className="min-h-screen bg-cream flex items-center justify-center p-6 max-md:p-4">
      <div className="w-full max-w-[380px] bg-white border border-g200 rounded-[8px] p-7 shadow-sm max-md:px-5">
        <div className="flex flex-col items-center text-center mb-6">
          <div className="w-12 h-12 rounded-full bg-red-lt flex items-center justify-center text-red-mrt mb-3">
            {stage.kind === 'pick' ? <UserRound size={22} /> : <KeyRound size={22} />}
          </div>
          <div className="font-mono text-[9px] font-bold tracking-[3px] uppercase text-red-mrt mb-1">{email}</div>
          <h1 className="font-serif text-[22px] text-blk tracking-tight leading-tight">
            {stage.kind === 'pick' ? 'Who are you?' : stage.kind === 'set' ? 'Set your PIN' : 'Enter your PIN'}
          </h1>
          {stage.kind !== 'pick' && <div className="text-[13px] text-g600 mt-1">{stage.p.name}</div>}
          {stage.kind === 'set' && <p className="text-[11.5px] text-g500 mt-2">First time for this name: choose a 4-digit PIN and enter it twice. You will need it every time you open the app.</p>}
        </div>

        {stage.kind === 'pick' && (
          <div className="flex flex-col gap-2">
            {people === null && !loadErr && <div className="flex justify-center py-6 text-g400"><Loader2 size={20} className="animate-spin" /></div>}
            {loadErr && (
              <div className="text-[12px] text-red-mrt font-medium text-center">
                {loadErr} <button type="button" onClick={() => void load()} className="underline ml-1">Try again</button>
              </div>
            )}
            {people?.length === 0 && <div className="text-[12px] text-g500 text-center py-4">No names are set up for this login yet. Ask mis@ to add yours.</div>}
            {people?.map(p => {
              const lockedMin = p.locked_until && Date.parse(p.locked_until) > Date.now() ? lockMinutesLeft(p.locked_until) : 0;
              return (
                <button key={p.id} type="button" onClick={() => pick(p)}
                  className="w-full flex items-center justify-between gap-3 px-4 py-3 border border-g300 rounded-[5px] text-left hover:bg-g100 hover:border-g400 transition-colors max-md:py-[14px]">
                  <span className="text-[14px] font-medium text-blk">{p.name}</span>
                  <span className="text-[11px] text-g500">{lockedMin ? `Locked · ${lockedMin} min` : p.has_pin ? '' : 'Set PIN'}</span>
                </button>
              );
            })}
          </div>
        )}

        {stage.kind === 'set' && (
          <form className="flex flex-col gap-3" onSubmit={e => { e.preventDefault(); void submitSet(stage.p); }}>
            {pinInput(pin, setPin, 'New PIN', pinRef)}
            {pinInput(pin2, setPin2, 'PIN again', pin2Ref)}
            <button type="submit" disabled={busy || pin.length !== 4 || pin2.length !== 4}
              className="w-full h-11 bg-blk text-white text-[13px] font-semibold rounded-[3px] hover:bg-g700 disabled:opacity-50">{busy ? 'Saving…' : 'Save PIN and continue'}</button>
          </form>
        )}

        {stage.kind === 'enter' && (
          <form className="flex flex-col gap-3" onSubmit={e => { e.preventDefault(); void submitEnter(stage.p); }}>
            {pinInput(pin, setPin, 'PIN', pinRef)}
            <button type="submit" disabled={busy || pin.length !== 4}
              className="w-full h-11 bg-blk text-white text-[13px] font-semibold rounded-[3px] hover:bg-g700 disabled:opacity-50">{busy ? 'Checking…' : 'Continue'}</button>
          </form>
        )}

        {msg && <p className="text-[12px] text-red-mrt font-medium text-center mt-3">{msg}</p>}

        <div className="flex items-center justify-between mt-6 pt-4 border-t border-g200 text-[12px]">
          {stage.kind !== 'pick'
            ? <button type="button" onClick={() => { go({ kind: 'pick' }); void load(); }} className="inline-flex items-center gap-1 text-g600 hover:text-blk"><ArrowLeft size={13} /> Not {stage.p.name}?</button>
            : <span className="text-g400">Asked again after {IDLE_MS / 60_000} min idle · {MAX_TRIES} wrong PINs lock a name</span>}
          <button type="button" onClick={onLogout} className="inline-flex items-center gap-1 text-g600 hover:text-blk shrink-0 ml-2"><LogOut size={13} /> Sign out</button>
        </div>
      </div>
    </div>
  );
}
