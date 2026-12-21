import { useCallback, useEffect, useState } from 'react';
import { Plus, RefreshCw } from 'lucide-react';
import {
  PERSON_PIN_LOGINS, adminAddLoginPerson, adminResetLoginPersonPin, adminSetLoginPersonActive, listAllLoginPersons, lockMinutesLeft,
  type LoginPerson,
} from '../lib/loginPerson';

// Settings → Shared Login Names (mis@ / shishir@ only; the database checks it too —
// is_login_person_admin()). Add a name, reset a PIN (the person sets a new one at next
// login; also clears a lock), deactivate / reactivate. PINs and hashes are never shown.
export function LoginPersonsManager() {
  const [rows, setRows] = useState<LoginPerson[] | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState('');
  const [newLogin, setNewLogin] = useState(PERSON_PIN_LOGINS[0]);

  const load = useCallback(async () => {
    setErr('');
    try { setRows(await listAllLoginPersons()); }
    catch (e: any) { setErr(e?.message || 'Could not load the names.'); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true); setErr('');
    try { await fn(); await load(); return true; }
    catch (e: any) { setErr(e?.message || 'Could not save — check your connection.'); return false; }
    finally { setBusy(false); }
  };
  const add = async () => {
    if (!newName.trim()) return;
    if (await act(() => adminAddLoginPerson(newLogin, newName))) setNewName('');
  };
  const reset = (p: LoginPerson) => {
    if (window.confirm(`Reset the PIN for ${p.name}? They will set a new PIN at their next login.`)) void act(() => adminResetLoginPersonPin(p.id));
  };
  const toggle = (p: LoginPerson) => {
    if (!p.active || window.confirm(`Deactivate ${p.name}? The name disappears from the "Who are you?" screen.`)) void act(() => adminSetLoginPersonActive(p.id, !p.active));
  };

  const btn = 'text-[11.5px] font-semibold rounded-[4px] px-2.5 py-[5px] border border-g300 bg-white hover:bg-g100 disabled:opacity-50';
  return (
    <div className="max-w-3xl space-y-4">
      <p className="text-[12px] text-g500">
        People who share one login (now: <b className="text-g700">bhiwandi@</b>). After the email login they pick their name and enter a
        4-digit PIN; Bhiwandi steps and the History Log then show e.g. <span className="font-mono text-[11px]">bhiwandi@ (Kiran More)</span>.
        5 wrong PINs lock a name for 15 minutes — Reset PIN also unlocks it.
      </p>
      {err && <div className="px-3 py-2 bg-red-50 border border-red-200 rounded-[3px] text-[12px] text-red-mrt font-medium">{err}</div>}
      <div className="bg-white border border-g200 rounded-[4px] overflow-hidden">
        <div className="px-4 py-2.5 border-b border-g200 bg-g50 flex items-center justify-between">
          <span className="text-[11px] font-bold tracking-[1.5px] uppercase text-g600">Names</span>
          <button type="button" onClick={() => void load()} disabled={busy} className="text-g500 hover:text-blk" title="Refresh"><RefreshCw size={13} /></button>
        </div>
        {rows === null && !err && <div className="px-4 py-6 text-[12px] text-g400 text-center">Loading…</div>}
        {rows?.length === 0 && <div className="px-4 py-6 text-[12px] text-g400 text-center">No names yet.</div>}
        {rows?.map(p => {
          const lockedMin = p.locked_until && Date.parse(p.locked_until) > Date.now() ? lockMinutesLeft(p.locked_until) : 0;
          return (
            <div key={p.id} className={`px-4 py-2.5 border-b border-g200 last:border-b-0 flex items-center gap-3 flex-wrap ${p.active ? '' : 'opacity-55'}`}>
              <div className="min-w-[160px] flex-1">
                <div className="text-[13px] font-medium text-blk">{p.name}</div>
                <div className="text-[11px] text-g500">{p.login_email}</div>
              </div>
              <div className="text-[11.5px] text-g600 min-w-[150px]">
                {!p.active ? 'Inactive' : lockedMin ? <span className="text-red-mrt font-semibold">Locked · {lockedMin} min</span>
                  : p.has_pin ? 'PIN set' : 'No PIN yet (sets it at login)'}
                {p.active && !lockedMin && p.failed_count > 0 && <span className="text-g400"> · {p.failed_count} wrong</span>}
              </div>
              <div className="flex gap-2">
                {p.active && (p.has_pin || lockedMin > 0) && <button type="button" disabled={busy} onClick={() => reset(p)} className={btn}>Reset PIN</button>}
                <button type="button" disabled={busy} onClick={() => toggle(p)} className={btn}>{p.active ? 'Deactivate' : 'Reactivate'}</button>
              </div>
            </div>
          );
        })}
      </div>
      <div className="bg-white border border-g200 rounded-[4px] p-4 flex items-end gap-3 flex-wrap">
        <div className="flex-1 min-w-[180px]">
          <label className="block text-[10px] font-bold text-g500 tracking-[0.5px] uppercase mb-1.5">Name</label>
          <input value={newName} onChange={e => setNewName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void add(); }} placeholder="e.g. Ramesh Patil" maxLength={60}
            className="w-full text-[13px] border border-g300 rounded-[3px] px-3 py-[7px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt" />
        </div>
        <div className="min-w-[220px]">
          <label className="block text-[10px] font-bold text-g500 tracking-[0.5px] uppercase mb-1.5">Login</label>
          <select value={newLogin} onChange={e => setNewLogin(e.target.value)}
            className="w-full text-[13px] border border-g300 rounded-[3px] px-3 py-[7px] outline-none bg-white">
            {PERSON_PIN_LOGINS.map(l => <option key={l} value={l}>{l}</option>)}
          </select>
        </div>
        <button type="button" onClick={() => void add()} disabled={busy || !newName.trim()}
          className="h-9 inline-flex items-center gap-1.5 px-3 bg-blk text-white text-[12px] font-semibold rounded-[3px] hover:bg-g700 disabled:opacity-50"><Plus size={13} /> Add name</button>
      </div>
    </div>
  );
}
