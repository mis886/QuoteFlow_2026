-- 2026-12-16 Bhiwandi: Step 9 "Get Invoice / Eway Bill / COA, print, give to driver"
-- becomes Yes / No. No → NEW Step 10 "Inform office: Invoice / Eway Bill / COA not
-- given to driver" (Done), then the DO carries on. The LR copy step moves 10 → 11.
--
-- Old Step 9 rows saved as 'done' read as "Yes" (Step 10 then shows as skipped) —
-- no data change needed for them.
--
-- PART A (safe before the new code is live — the old code ignores it):
alter table public.godown_steps drop constraint if exists godown_steps_step_no_check;
alter table public.godown_steps add constraint godown_steps_step_no_check check (step_no between 1 and 11);

-- PART B (run right after the new code is live — moves the LR rows 10 → 11):
-- Guarded so it can only run once: it does nothing if any Step 11 row already exists.
do $$
begin
  if exists (select 1 from public.godown_steps where step_no = 11) then
    raise notice 'godown_steps LR rows already moved to Step 11 — skipping part B';
    return;
  end if;
  update public.godown_steps set step_no = 11 where step_no = 10;
end $$;
