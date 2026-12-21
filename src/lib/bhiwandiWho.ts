// "Done by <name> · <time>" in the Bhiwandi drawers (Outward + Documentation), 2026-12-21.
// Read-only: changes no step logic and no saved data.
//
// <name> = the person picked on the shared-login PIN screen if one was saved
// ("bhiwandi@himalayaterpene.com (Kiran More)" → "Kiran More"), else the login's roster name
// (doerLabel). Steps done before the PIN screen existed have only the email → login name.
//
// Hold / resume who + when that the step rows don't keep (Outward Step 1 is overwritten on
// "stock now available"; Documentation clears hold_by on resume) are read from the History
// Log (activity_log) lines those actions already write.

import { supabase } from './supabase';
import { doerLabel } from './utils';
import type { TeamMember } from './types';

/** Person if saved, else the login's roster name. '' when nothing is saved. */
export function whoName(value: string | null | undefined, roster: TeamMember[]): string {
  if (!value) return '';
  const m = /^(\S+@\S+) \((.+)\)$/.exec(value.trim());
  return m ? m[2] : doerLabel(value, roster);
}

/** Same for a History Log row: actor_name "bhiwandi@ (Kiran More)" → person, else the login. */
export function logWhoName(row: { actor_email: string | null; actor_name: string | null }, roster: TeamMember[]): string {
  const m = /^\S*@\S* \((.+)\)$/.exec((row.actor_name || '').trim());
  if (m) return m[1];
  return row.actor_email ? doerLabel(row.actor_email, roster) : row.actor_name || '';
}

export interface HoldEvent {
  kind: 'hold' | 'resume';
  /** Outward: always 1 (Step 1 No / stock now available). Documentation: the step held. */
  step: number;
  at: string;
  who: string;
  reason?: string;
}

const reasonOf = (changes: any): string | undefined => {
  const v = changes?.reason?.new ?? changes?.remark?.new;
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
};

/** Hold / resume History Log lines of one DO, oldest first. Never throws (no lines on error). */
export async function loadHoldEvents(doNumber: string, roster: TeamMember[]): Promise<{ outward: HoldEvent[]; docs: HoldEvent[] }> {
  const empty = { outward: [], docs: [] };
  try {
    const { data, error } = await supabase.from('activity_log')
      .select('actor_email, actor_name, record_label, changes, created_at')
      .eq('module', 'godown_steps').eq('record_id', doNumber)
      .order('created_at', { ascending: true }).limit(500);
    if (error || !data) return empty;
    const outward: HoldEvent[] = [];
    const docs: HoldEvent[] = [];
    for (const r of data as any[]) {
      const label: string = r.record_label || '';
      const base = { at: r.created_at as string, who: logWhoName(r, roster) };
      // Outward (bhiwandiFlow log(): "DO X · Bhiwandi · <label>")
      if (/· Bhiwandi · Step 1 [^·]+· No$/.test(label)) outward.push({ ...base, kind: 'hold', step: 1, reason: reasonOf(r.changes) });
      else if (/· Bhiwandi · Step 1 [^·]+· Yes \(stock now available\)$/.test(label)) outward.push({ ...base, kind: 'resume', step: 1 });
      // Documentation (bhiwandiDocFlow holdDoc / resumeDoc)
      else {
        const h = /^Documentation — DO \S+ put on hold at Step (\d+)/.exec(label);
        const s = /^Documentation — DO \S+ resumed at Step (\d+)/.exec(label);
        if (h) docs.push({ ...base, kind: 'hold', step: Number(h[1]), reason: reasonOf(r.changes) });
        else if (s) docs.push({ ...base, kind: 'resume', step: Number(s[1]) });
      }
    }
    return { outward, docs };
  } catch { return empty; }
}
