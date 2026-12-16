-- 2026-12-16 Bhiwandi: old Step 5 ("Check sticker, seal, weight, barrel cleaning" + photos)
-- is split in two:
--   Step 5 = upload barrel sticker photo + full barrel photo (one Done button)
--   Step 6 = NEW 4-tick checklist (sticker, seal, weight, cleaning) with OK / Not OK
-- Old Steps 6–9 move to 7–10 (Resolve 7, Ready 8, Docs to driver 9, LR copy 10).
--
-- PART A (safe before the new code is live — the old code ignores it):
alter table public.godown_steps add column if not exists checklist jsonb;
alter table public.godown_steps drop constraint if exists godown_steps_step_no_check;
alter table public.godown_steps add constraint godown_steps_step_no_check check (step_no between 1 and 10);

-- PART B (run right after the new code is live — renumbers live rows):
-- (Applied by hand after the deploy; guarded so it can only run once:
--  it does nothing if any Step 10 row already exists.)
do $$
begin
  if exists (select 1 from public.godown_steps where step_no = 10) then
    raise notice 'godown_steps already renumbered — skipping part B';
    return;
  end if;

  -- 1) old 6..9 → 7..10. Two hops so the unique (movement_key, step_no) never clashes.
  alter table public.godown_steps drop constraint godown_steps_step_no_check;
  update public.godown_steps set step_no = step_no + 100 where step_no between 6 and 9;
  update public.godown_steps set step_no = step_no - 99  where step_no between 106 and 109;
  alter table public.godown_steps add constraint godown_steps_step_no_check check (step_no between 1 and 10);

  -- 2) An old Step 5 that is DONE already covered the checks → add the new Step 6 as done
  --    (all 4 ticked), 1 second after Step 5 so "Undo last step" still goes in order.
  --    Removed DOs keep their removed_* stamp so they stay hidden.
  insert into public.godown_steps
    (movement_key, do_number, step_no, status, planned_at, done_at, done_by, remark, checklist,
     removed_at, removed_by, removed_reason)
  select movement_key, do_number, 6, 'done', done_at, done_at + interval '1 second', done_by,
         'Checked together with the photos (before the checklist step existed)',
         '{"sticker": true, "seal": true, "weight": true, "cleaning": true}'::jsonb,
         removed_at, removed_by, removed_reason
  from public.godown_steps
  where step_no = 5 and status = 'done' and done_at is not null
  on conflict (movement_key, step_no) do nothing;
end $$;
