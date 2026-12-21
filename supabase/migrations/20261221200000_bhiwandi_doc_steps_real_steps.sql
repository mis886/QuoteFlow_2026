-- 2026-12-21: Bhiwandi → Documentation: the REAL 3 steps (src/lib/bhiwandiDocFlow.ts DOC_STEPS)
--   Step 1 "Hard copy sent to office"  → sent_date                      (existing column)
--   Step 2 "Sent through"              → medium + courier_name / docket_no (existing) /
--                                         porter_name / other_details / hand_person (new)
--   Step 3 "LR original received"      → received_by + received_date   (new)
-- The table was EMPTY when this ran (checked first) — no rows changed.
-- sent_by (courier/hand, the placeholder Step 1) is no longer written by the app. It and
-- its CHECK are kept for now only because the build before this one still writes it until
-- the new build is live; it can be dropped later.

alter table public.bhiwandi_doc_steps
  add column if not exists medium        text,
  add column if not exists porter_name   text,
  add column if not exists other_details text,
  add column if not exists hand_person   text,
  add column if not exists received_by   text,
  add column if not exists received_date date;

alter table public.bhiwandi_doc_steps drop constraint if exists bhiwandi_doc_steps_medium_check;
alter table public.bhiwandi_doc_steps
  add constraint bhiwandi_doc_steps_medium_check check (medium in ('courier', 'porter', 'other', 'in_hand'));
