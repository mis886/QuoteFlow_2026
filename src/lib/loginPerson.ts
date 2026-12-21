// Name + PIN screen for a shared login (2026-12-21) — first user: bhiwandi@ (Kiran More,
// Sunny Taware). DB: supabase/migrations/20261221240000_login_persons_pin.sql.
//
// * The people live in login_persons (admins add / reset / deactivate them in Settings).
// * The PIN is checked only in the database (check_login_person_pin, bcrypt; 5 wrong in a row
//   → that name locked 15 min). The app never sees a PIN hash.
// * The picked person is kept in sessionStorage, so a new tab / browser session asks again,
//   and it is dropped after IDLE_MS with no activity or on "Switch user".
// * actorLabel(email) = "bhiwandi@himalayaterpene.com (Kiran More)" — written as done_by /
//   hold_by / removed_by on Bhiwandi actions; History Log actor_name = "bhiwandi@ (Kiran More)".
//
// This names who did what on a shared login. It is not a lock on the data: the login's own
// email + password still decide what the database lets it do.

import { useSyncExternalStore } from 'react';
import { supabase } from './supabase';

/** Logins that must pick a name + PIN before any page opens. */
export const PERSON_PIN_LOGINS = ['bhiwandi@himalayaterpene.com'];
/** Who can add / reset / deactivate names (same list as public.is_login_person_admin()). */
export const LOGIN_PERSON_ADMINS = ['mis@himalayaterpene.com', 'shishir@himalayaterpene.com'];

export const IDLE_MS = 30 * 60_000;
export const MAX_TRIES = 5;

export const needsLoginPerson = (email: string | null | undefined) =>
  !!email && PERSON_PIN_LOGINS.includes(email.trim().toLowerCase());
export const isLoginPersonAdmin = (email: string | null | undefined) =>
  !!email && LOGIN_PERSON_ADMINS.includes(email.trim().toLowerCase());

export interface LoginPerson {
  id: string;
  login_email: string;
  name: string;
  has_pin: boolean;
  failed_count: number;
  locked_until: string | null;
  active: boolean;
  created_at: string;
}
export interface ActivePerson { id: string; name: string; email: string }

// ── session state ───────────────────────────────────────────────────────────
const KEY = 'login_person';
const SEEN_KEY = 'login_person_seen_at';
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(l => l());

let cache: ActivePerson | null | undefined;
let lastSeen = 0;
function read(now: number): ActivePerson | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    const p = raw ? JSON.parse(raw) : null;
    lastSeen = Number(sessionStorage.getItem(SEEN_KEY)) || 0;
    const ok = p && typeof p.id === 'string' && typeof p.name === 'string' && typeof p.email === 'string';
    // A reload after the idle time is up asks again too.
    return ok && now - lastSeen <= IDLE_MS ? p : null;
  } catch { return null; }
}

/** The person picked in this tab, or null. No side effects (safe as a React snapshot). */
export function getActivePerson(): ActivePerson | null {
  if (cache === undefined) cache = read(Date.now());
  return cache;
}
/** True once IDLE_MS has passed since the last activity (the caller then clears the person). */
export const isIdleExpired = (now = Date.now()) => !!getActivePerson() && now - lastSeen > IDLE_MS;
export function setActivePerson(p: ActivePerson, now = Date.now()) {
  lastSeen = now;
  try { sessionStorage.setItem(KEY, JSON.stringify(p)); sessionStorage.setItem(SEEN_KEY, String(now)); } catch { /* private mode: lasts until reload */ }
  cache = p;
  emit();
}
export function clearActivePerson() {
  try { sessionStorage.removeItem(KEY); sessionStorage.removeItem(SEEN_KEY); } catch { /* ignore */ }
  const had = !!getActivePerson();
  cache = null;
  if (had) emit();
}
/** Any user activity: keeps the picked person for another IDLE_MS (written at most every 15 s). */
export function touchActivePerson(now = Date.now()) {
  // Already past the idle time: no reviving it — the gate asks again.
  if (!getActivePerson() || now - lastSeen < 15_000 || now - lastSeen > IDLE_MS) return;
  lastSeen = now;
  try { sessionStorage.setItem(SEEN_KEY, String(now)); } catch { /* ignore */ }
}

export function useActivePerson(): ActivePerson | null {
  return useSyncExternalStore(
    cb => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    () => getActivePerson(),
  );
}

/** The person for this login, if one is picked (a person picked under another login never counts). */
export function personFor(email: string | null | undefined, p = getActivePerson()): ActivePerson | null {
  return p && email && p.email.toLowerCase() === email.trim().toLowerCase() ? p : null;
}
/** done_by / hold_by / … value: "bhiwandi@himalayaterpene.com (Kiran More)", or just the email. */
export function actorLabel(email: string | null | undefined, p = getActivePerson()): string {
  if (!email) return 'unknown';
  const who = personFor(email, p);
  return who ? `${email} (${who.name})` : email;
}
/** History Log actor_name: "bhiwandi@ (Kiran More)", or null when no person is picked. */
export function activityActorName(email: string | null | undefined, p = getActivePerson()): string | null {
  const who = personFor(email, p);
  return who && email ? `${email.split('@')[0]}@ (${who.name})` : null;
}
/** "x@y.com (Name)" → { email, person }; anything else → { email: value }. */
export function splitActor(value: string): { email: string; person?: string } {
  const m = /^(\S+@\S+) \((.+)\)$/.exec(value.trim());
  return m ? { email: m[1], person: m[2] } : { email: value };
}

// ── database ────────────────────────────────────────────────────────────────
const COLS = 'id, login_email, name, has_pin, failed_count, locked_until, active, created_at';

/** Active people of this login (RLS: own login only). */
export async function listLoginPersons(email: string): Promise<LoginPerson[]> {
  const { data, error } = await supabase.from('login_persons').select(COLS)
    .ilike('login_email', email.trim()).eq('active', true).order('name');
  if (error) throw error;
  return (data ?? []) as LoginPerson[];
}
/** Admins: every person of every login, active or not. */
export async function listAllLoginPersons(): Promise<LoginPerson[]> {
  const { data, error } = await supabase.from('login_persons').select(COLS).order('login_email').order('name');
  if (error) throw error;
  return (data ?? []) as LoginPerson[];
}

export type SetPinResult = 'ok' | 'has_pin' | 'invalid' | 'not_found';
export async function setLoginPersonPin(personId: string, pin: string): Promise<SetPinResult> {
  const { data, error } = await supabase.rpc('set_login_person_pin', { p_person: personId, p_pin: pin });
  if (error) throw error;
  return data as SetPinResult;
}
export interface CheckPinResult { result: 'ok' | 'wrong' | 'locked' | 'no_pin' | 'invalid' | 'not_found'; tries_left?: number; locked_until?: string }
export async function checkLoginPersonPin(personId: string, pin: string): Promise<CheckPinResult> {
  const { data, error } = await supabase.rpc('check_login_person_pin', { p_person: personId, p_pin: pin });
  if (error) throw error;
  return data as CheckPinResult;
}
export async function adminAddLoginPerson(loginEmail: string, name: string): Promise<string> {
  const { data, error } = await supabase.rpc('admin_add_login_person', { p_login_email: loginEmail, p_name: name });
  if (error) throw error;
  return data as string;
}
export async function adminResetLoginPersonPin(personId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('admin_reset_login_person_pin', { p_person: personId });
  if (error) throw error;
  return !!data;
}
export async function adminSetLoginPersonActive(personId: string, active: boolean): Promise<boolean> {
  const { data, error } = await supabase.rpc('admin_set_login_person_active', { p_person: personId, p_active: active });
  if (error) throw error;
  return !!data;
}

export const isFourDigits = (pin: string) => /^[0-9]{4}$/.test(pin);
/** Minutes left on a lock, rounded up (at least 1). */
export const lockMinutesLeft = (lockedUntil: string | null | undefined, now = Date.now()) =>
  lockedUntil ? Math.max(1, Math.ceil((Date.parse(lockedUntil) - now) / 60_000)) : 0;
