// Doer password / sales@ PIN — checked and stored in the DATABASE (2026-12-04 security fix).
//
// The browser never receives any hash: team_roster only exposes a yes/no `has_password`.
//   check_doer_pin()    — the sales@ "Who are you?" screen. Only checks rows of the caller's
//                         own login. First PIN for a person = enrolment. 5 wrong tries → 5-min lock.
//   set_doer_password() — Settings → Team Roster key button; mis@ / shishir@ / anil@ only.
// Hashes are salted bcrypt (pgcrypto), see supabase/migrations/20261204120000_doer_pin_bcrypt_phase_a.sql.

import { supabase } from './supabase';

export type PinCheckResult = 'ok' | 'enrolled' | 'wrong' | 'locked' | 'no_roster' | 'invalid';

export async function checkDoerPin(displayName: string, pin: string): Promise<PinCheckResult> {
  const { data, error } = await supabase.rpc('check_doer_pin', { p_display_name: displayName, p_pin: pin });
  if (error) throw error;
  return data as PinCheckResult;
}

// Blank password removes it. Returns the row's new has_password value.
export async function setDoerPasswordRpc(email: string, role: string, displayName: string, password: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('set_doer_password', {
    p_email: email, p_role: role, p_display_name: displayName, p_password: password,
  });
  if (error) throw error;
  return !!data;
}
