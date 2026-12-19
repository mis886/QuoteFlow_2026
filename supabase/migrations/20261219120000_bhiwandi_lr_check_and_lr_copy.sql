-- 2026-12-19: Bhiwandi Delivery DOs — Step 12 becomes "Check LR details" (5-tick
-- checklist, saved in godown_steps.checklist like Step 6) and NEW Step 13
-- "Collect LR copy" (LR file in file_path + LR number in the new lr_number).
-- Additive only: no rows are changed. Old Step 12 rows that are done with an LR
-- file (file_path) stay as they are and the app counts those DOs as finished.

alter table public.godown_steps add column if not exists lr_number text;

alter table public.godown_steps drop constraint if exists godown_steps_step_no_check;
alter table public.godown_steps add constraint godown_steps_step_no_check check (step_no >= 1 and step_no <= 13);
