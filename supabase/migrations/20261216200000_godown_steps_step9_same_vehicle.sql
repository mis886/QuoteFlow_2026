-- 2026-12-16 Bhiwandi: NEW Step 9 after Step 8 (Ready) = "Is the same vehicle coming?"
-- Yes → next · No (cancelled) → new vehicle no. (saved in remark), then next.
-- Old Steps 9–11 move to 10–12 (Docs to driver 10, Docs not given 11, LR copy 12).
--
-- PART A (safe before the new code is live — the old code ignores it):
alter table public.godown_steps drop constraint if exists godown_steps_step_no_check;
alter table public.godown_steps add constraint godown_steps_step_no_check check (step_no between 1 and 12);

-- PART B (run right after the new code is live — renumbers live rows):
-- Guarded so it can only run once: it does nothing if any Step 12 row already exists.
do $$
begin
  if exists (select 1 from public.godown_steps where step_no = 12) then
    raise notice 'godown_steps already renumbered for the same-vehicle step — skipping part B';
    return;
  end if;

  -- 1) old 9..11 → 10..12. Two hops so the unique (movement_key, step_no) never clashes.
  alter table public.godown_steps drop constraint godown_steps_step_no_check;
  update public.godown_steps set step_no = step_no + 100 where step_no between 9 and 11;
  update public.godown_steps set step_no = step_no - 99  where step_no between 109 and 111;
  alter table public.godown_steps add constraint godown_steps_step_no_check check (step_no between 1 and 12);

  -- 2a) DOs already past the docs step (Step 10 settled) never had the vehicle check
  --     → add Step 9 as done = "Yes, same vehicle", 1 second after Step 8 so
  --     "Undo last step" still goes in order. Removed DOs keep their removed_* stamp.
  insert into public.godown_steps
    (movement_key, do_number, step_no, status, planned_at, done_at, done_by, remark,
     removed_at, removed_by, removed_reason)
  select s8.movement_key, s8.do_number, 9, 'done', s8.done_at, s8.done_at + interval '1 second', s8.done_by,
         'Added later (before the same-vehicle step existed)',
         s8.removed_at, s8.removed_by, s8.removed_reason
  from public.godown_steps s8
  join public.godown_steps s10 on s10.movement_key = s8.movement_key and s10.step_no = 10
  where s8.step_no = 8 and s8.status = 'done' and s8.done_at is not null
    and s10.done_at is not null and s10.status in ('done', 'no')
  on conflict (movement_key, step_no) do nothing;

  -- 2b) DOs with Step 8 done but WAITING at the docs step → the new Step 9 becomes
  --     their current step, with the deadline the docs step had.
  insert into public.godown_steps
    (movement_key, do_number, step_no, status, planned_at,
     removed_at, removed_by, removed_reason)
  select s8.movement_key, s8.do_number, 9, 'pending', s10.planned_at,
         s8.removed_at, s8.removed_by, s8.removed_reason
  from public.godown_steps s8
  join public.godown_steps s10 on s10.movement_key = s8.movement_key and s10.step_no = 10
  where s8.step_no = 8 and s8.status = 'done' and s8.done_at is not null
    and s10.status = 'pending' and s10.done_at is null
  on conflict (movement_key, step_no) do nothing;
end $$;
