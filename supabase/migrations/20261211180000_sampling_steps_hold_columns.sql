-- Sampling Board: On hold (user approved 2026-12-11). Only ADDS columns.
-- A hold = the step's row with status 'On hold' and done_at null.
-- Resume (Yes) turns the same row into status 'Yes' with done_at; the hold
-- details stay on the row. Undo hold deletes the row.
alter table public.sampling_steps
  add column if not exists hold_reason text,
  add column if not exists hold_by     text,
  add column if not exists hold_at     timestamptz,
  add column if not exists resumed_at  timestamptz;
