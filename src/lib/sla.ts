// Enquiry → Quotation response time ("E2Q") and SLA — ONE calculation shared by the
// System Plan, Analytics, Dashboard and the enquiry Detail Panel (2026-12-03).
//
// Response time = quote.created_at (when the quote was punched into EnqBoss)
//                 − enquiry.recv (when the enquiry was received).
// - NOT quote.date: that column is a date only (midnight), so most same-day quotes
//   came out negative and were dropped.
// - NOT enquiry.ageH: that is hours from recv up to NOW (for OPEN enquiries that are
//   still waiting — Needs Attention, pipeline TAT, overdue banners keep using it).
// - quote.date is only a fallback when a quote has no created_at.
// - A quote created before recv (recv entered/edited later) counts as 0h.
// - The quote is found by enquiry.qRef, else by quote.enqRef (one quote per enquiry).
// - Unknown urgency → the Normal target.

import type { Enquiry, Quote } from './types';

export const SLA_TARGET_H: Record<string, number> = { Hot: 4, Urgent: 24, Normal: 48, Low: 72 };
export const slaTargetFor = (urg?: string | null): number => SLA_TARGET_H[urg ?? ''] ?? SLA_TARGET_H.Normal;

export interface ResponseSample {
  enquiry: Enquiry;
  quote: Quote;
  /** ISO time the quote was punched in (created_at, else date). */
  quotedAt: string;
  /** Hours from enquiry.recv to quotedAt, never below 0. */
  hours: number;
  targetH: number;
  withinTarget: boolean;
}

/** Look-up of each enquiry's quotation: by enquiry.qRef first, else by quote.enqRef. */
export function quoteLookup(quotes: Quote[]): (enq: Enquiry) => Quote | undefined {
  const byId: Record<string, Quote> = {};
  const byEnq: Record<string, Quote> = {};
  for (const q of quotes) {
    byId[q.id] = q;
    if (q.enqRef && !byEnq[q.enqRef]) byEnq[q.enqRef] = q;
  }
  return enq => (enq.qRef ? byId[enq.qRef] : undefined) ?? byEnq[enq.id];
}

/** Response sample for one enquiry, or null if it has no quotation (or no times). */
export function responseSample(enq: Enquiry, quote: Quote | undefined): ResponseSample | null {
  const quotedAt = quote?.created_at || quote?.date;
  if (!quote || !quotedAt || !enq.recv) return null;
  const raw = (new Date(quotedAt).getTime() - new Date(enq.recv).getTime()) / 3_600_000;
  if (!Number.isFinite(raw)) return null;
  const hours = Math.max(0, raw);
  const targetH = slaTargetFor(enq.urg);
  return { enquiry: enq, quote, quotedAt, hours, targetH, withinTarget: hours <= targetH };
}

/** One sample per enquiry that has a quotation. */
export function responseSamples(enquiries: Enquiry[], quotes: Quote[]): ResponseSample[] {
  const find = quoteLookup(quotes);
  const out: ResponseSample[] = [];
  for (const e of enquiries) {
    const s = responseSample(e, find(e));
    if (s) out.push(s);
  }
  return out;
}

export interface SlaSummary { met: number; total: number; rate: number; avgHours: number | null }

/** SLA compliance (rate = whole %, 0 when no samples) + average response hours. */
export function slaSummary(samples: ResponseSample[]): SlaSummary {
  const total = samples.length;
  const met = samples.filter(s => s.withinTarget).length;
  const avgHours = total ? samples.reduce((a, s) => a + s.hours, 0) / total : null;
  return { met, total, rate: total ? Math.round((met / total) * 100) : 0, avgHours };
}
