import React, { useState, useRef, useEffect } from 'react';
import { Lock } from 'lucide-react';
import { checkIntelPin } from '../lib/supabase';

// PIN gate shared by the Customer Intel board and the PIN-protected Settings tabs.
// 2026-12-04: the Intelligence PIN is checked by the database (check_intel_pin — salted
// bcrypt, 5 wrong tries → that login waits 5 minutes); the browser never sees the PIN or
// its hash. Only shown when a PIN is set (has_intel_pin). It hides the screen — the data
// behind it is still governed by the database's own access rules.
export function PinGate({ onUnlock, title = 'Protected', subtitle = 'Enter your PIN to continue' }: {
  onUnlock: () => void;
  title?: string;
  subtitle?: string;
}) {
  const [input, setInput] = useState('');
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { inputRef.current?.focus(); }, []);

  const fail = (msg: string) => { setError(msg); setInput(''); inputRef.current?.focus(); };

  const submit = async () => {
    if (!input || checking) return;
    setChecking(true);
    setError('');
    try {
      const result = await checkIntelPin(input);
      if (result === 'ok' || result === 'no_pin') onUnlock();
      else if (result === 'locked') fail('Too many wrong tries — please wait 5 minutes, then try again.');
      else fail('Incorrect PIN — try again.');
    } catch {
      fail('Could not check the PIN — check the connection and try again.');
    }
    setChecking(false);
  };

  return (
    <div className="flex-1 flex items-center justify-center bg-cream py-16">
      <div className="w-[320px] bg-white border border-g200 rounded-[6px] shadow-lg p-8 flex flex-col items-center gap-5">
        <div className="w-12 h-12 rounded-full bg-g100 flex items-center justify-center">
          <Lock size={20} className="text-g500" />
        </div>
        <div className="text-center">
          <div className="font-serif text-[17px] text-blk tracking-tight">{title}</div>
          <div className="text-[11.5px] text-g400 mt-1">{subtitle}</div>
        </div>
        <input
          ref={inputRef}
          type="password"
          value={input}
          maxLength={12}
          disabled={checking}
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && submit()}
          placeholder="PIN"
          className="w-full text-center font-mono text-[18px] tracking-[6px] border border-g300 rounded-[3px] px-4 py-3 outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt disabled:opacity-60"
        />
        {error && <p className="text-[11.5px] text-red-mrt font-medium -mt-2 text-center">{error}</p>}
        <button
          type="button"
          onClick={submit}
          disabled={checking || !input}
          className="w-full h-10 bg-blk text-white text-[13px] font-semibold rounded-[3px] hover:bg-g700 transition-colors disabled:opacity-50"
        >
          {checking ? 'Checking…' : 'Unlock'}
        </button>
      </div>
    </div>
  );
}
