-- Hold / resume history stored on the step rows themselves (2026-12-21), so the Bhiwandi
-- drawers no longer read it from History Log wording. ADDITIVE: one new jsonb column per
-- table (default '[]'); open tabs on the older build ignore it and keep working.
--
-- hold_history = array of past holds, oldest first:
--   { "hold_by", "hold_at", "reason", "resumed_by", "resumed_at" }
--   (*_by = the login email, or "email (Person)" from the shared-login PIN screen)
--
-- * Outward (godown_steps): on the DO's Step 1 row. A hold = Step 1 "No" (+ Step 2); its
--   who/when/remark live in Step 1's done_by/done_at/remark while it is on hold. "Stock now
--   available" appends the entry before Step 1 becomes Yes. Undoing that Yes pops the entry
--   and puts the hold's who/when/remark back on Step 1 (they used to be lost).
-- * Documentation (bhiwandi_doc_steps): on the held step's row. The current hold stays in
--   hold_at / hold_by / hold_reason; Resume appends the entry and clears those as before.
--   The drawer shows only entries of the current LR cycle (hold_at after the LR upload).
--
-- Backfill: the 4 Outward DOs whose Step 1 is "Yes after hold" today (B-0941, B-0942,
-- B-0944, H-0212) get their LAST hold + resume from activity_log (earlier holds of those
-- DOs were undone, so they are not history). No Documentation hold exists yet.

alter table public.godown_steps
  add column if not exists hold_history jsonb not null default '[]'::jsonb;
alter table public.bhiwandi_doc_steps
  add column if not exists hold_history jsonb not null default '[]'::jsonb;

with s1 as (
  select g1.id, g1.movement_key, g1.done_at, g1.done_by
    from public.godown_steps g1
    join public.godown_steps g2
      on g2.movement_key = g1.movement_key and g2.step_no = 2 and g2.status = 'done'
   where g1.step_no = 1 and g1.status = 'done' and g1.removed_at is null
     and g1.hold_history = '[]'::jsonb
), res as (
  select s1.*, r.created_at as resumed_log_at
    from s1
    cross join lateral (
      select a.created_at from public.activity_log a
       where a.module = 'godown_steps' and a.record_id = s1.movement_key
         and a.record_label like '% · Bhiwandi · Step 1 % · Yes (stock now available)'
         and a.created_at <= s1.done_at + interval '1 minute'
       order by a.created_at desc limit 1) r
), held as (
  select res.*, h.actor_email as hold_by, h.created_at as hold_at, h.changes -> 'remark' ->> 'new' as reason
    from res
    cross join lateral (
      select a.actor_email, a.created_at, a.changes from public.activity_log a
       where a.module = 'godown_steps' and a.record_id = res.movement_key
         and a.record_label ~ '· Bhiwandi · Step 1 [^·]+· No$'
         and a.created_at < res.resumed_log_at
       order by a.created_at desc limit 1) h
)
update public.godown_steps g
   set hold_history = jsonb_build_array(jsonb_build_object(
         'hold_by', held.hold_by, 'hold_at', held.hold_at, 'reason', held.reason,
         'resumed_by', held.done_by, 'resumed_at', held.done_at))
  from held
 where g.id = held.id;

notify pgrst, 'reload schema';
