-- 2026-12-25: Bhiwandi Outward — the photo step is split in two: Step 5 = barrel sticker
-- photo, NEW Step 6 = full barrel photo. The new step is saved as step_no 14 (the app shows
-- it as Step 6), so no existing row is renumbered or changed. Additive only: allows 14.

alter table public.godown_steps drop constraint if exists godown_steps_step_no_check;
alter table public.godown_steps add constraint godown_steps_step_no_check check (step_no >= 1 and step_no <= 14);
