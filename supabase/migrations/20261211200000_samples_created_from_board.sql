-- Sampling Board (user approved 2026-12-11): only samples created from the
-- Board's "+ New Sample" (slim form, /sampling/new?mode=fms) show on the
-- Board. Only ADDS a column; every existing sample stays false (incl.
-- SAM-2026-0140, created from the List). Set once on insert; Edit never writes it.
alter table public.samples
  add column if not exists created_from_board boolean not null default false;
