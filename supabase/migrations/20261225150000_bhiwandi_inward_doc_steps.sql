-- 2026-12-25 (user): Bhiwandi Inward Steps 6–8, copied from Documentation (Outward) Steps 1–3:
-- 6 "Hard copy sent to office" (sent_date), 7 "Sent through" (medium + its columns), 8 "LR original received".
-- Steps 6–7 use columns that already exist (sent_date, medium, courier_name, docket_no, vehicle_number,
-- porter_name, other_details, hand_person). Step 8 needs the two columns below — the same names and types
-- as bhiwandi_doc_steps. Additive only: no existing row, check or trigger is changed.
-- Existing checks already allow Steps 6–8: step_no >= 1, medium in (courier, porter, other, in_hand), sent_to null.
-- ALREADY APPLIED in Supabase on 2026-12-25 (migration name bhiwandi_inward_doc_steps). Do not run it again.
alter table public.bhiwandi_inward_steps
  add column if not exists received_by text,
  add column if not exists received_date date;
