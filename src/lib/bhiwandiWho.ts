// "Done by <name> · <time>" in the Bhiwandi drawers (Outward + Documentation), 2026-12-21.
//
// <name> = the person picked on the shared-login PIN screen if one was saved
// ("bhiwandi@himalayaterpene.com (Kiran More)" → "Kiran More"), else the login's roster name
// (doerLabel). Steps done before the PIN screen existed have only the email → login name.
//
// Holds / resumes come from hold_history on the step rows (HoldEntry, migration
// 20261221250000) — not from the History Log.

import { doerLabel } from './utils';
import type { TeamMember } from './types';

/** Person if saved, else the login's roster name. '' when nothing is saved. */
export function whoName(value: string | null | undefined, roster: TeamMember[]): string {
  if (!value) return '';
  const m = /^(\S+@\S+) \((.+)\)$/.exec(value.trim());
  return m ? m[2] : doerLabel(value, roster);
}
