-- 2026-12-21: Bhiwandi → Documentation "Put on hold" / "Resume" (src/lib/bhiwandiDocFlow.ts).
-- The table was EMPTY when this ran — columns only, no data change.
--
-- hold_at / hold_by / hold_reason: set on the DO's CURRENT step row (inserted as 'pending'
--   if that step had no row yet) while the DO is on hold; cleared on Resume. A step can't be
--   done or undone while on hold. Counts only for the current LR cycle (hold_at after the
--   current Outward LR upload), like removed_at.
-- paused_min / paused_at: the TAT pause — Resume adds the held minutes to that step's row
--   (paused_at = when). The step's planned time = previous step + TAT + paused_min, so the
--   timer is paused while on hold. paused_min counts only when paused_at is in this cycle.
-- Who can hold / resume = who can do the step (checked in the app, like the steps).

alter table public.bhiwandi_doc_steps
  add column if not exists hold_at     timestamptz,
  add column if not exists hold_by     text,
  add column if not exists hold_reason text,
  add column if not exists paused_min  integer not null default 0 check (paused_min >= 0),
  add column if not exists paused_at   timestamptz;
