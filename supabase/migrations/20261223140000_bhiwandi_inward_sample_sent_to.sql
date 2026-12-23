-- 2026-12-23 (user): Bhiwandi Inward Step 4 - the sample goes to the office OR the factory. Step 5 is the same
-- for both; only the In hand person differs. null = office (rows saved before this).
-- ALREADY APPLIED in Supabase on 2026-12-23 (migration name bhiwandi_inward_sample_sent_to). Do not run it again.
alter table public.bhiwandi_inward_steps add column if not exists sent_to text;
alter table public.bhiwandi_inward_steps drop constraint if exists bhiwandi_inward_steps_sent_to_check;
alter table public.bhiwandi_inward_steps add constraint bhiwandi_inward_steps_sent_to_check
  check (sent_to = any (array['office', 'factory']));
