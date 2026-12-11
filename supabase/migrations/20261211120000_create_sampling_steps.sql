-- Sampling FMS board (copy of the Google Sheet "Sample FMS v1.0") — one row
-- per step S01–S11 a sample has been marked on. See src/lib/samplingFlow.ts.
--
--   status   'Yes' for S02–S11; one of the S01 options for S01.
--   planned_at  the Planned time shown when the step was marked (previous
--               step's Actual + this step's time limit).
--   done_at     Actual — when the Status was set.
--
-- NEW TABLE ONLY. No existing table or column is changed.
-- Deleting a sample deletes its step rows (ON DELETE CASCADE), like dispatch_steps.
-- unique (sample_id, step_no): one row per step, so a double click can't save twice.

create table public.sampling_steps (
  id          uuid primary key default gen_random_uuid(),
  sample_id   text not null references public.samples(id) on delete cascade,
  step_no     int  not null check (step_no between 1 and 11),
  status      text not null,
  planned_at  timestamptz,
  done_at     timestamptz,
  done_by     text,
  created_at  timestamptz not null default now(),
  unique (sample_id, step_no)
);

comment on table public.sampling_steps is 'Sampling FMS board: one row per step S01–S11 per sample. See src/lib/samplingFlow.ts.';

create index idx_sampling_steps_sample_id on public.sampling_steps(sample_id);

alter table public.sampling_steps enable row level security;

create policy "Company logins only" on public.sampling_steps
  for all to authenticated
  using ((auth.jwt() ->> 'email') like '%@himalayaterpene.com')
  with check ((auth.jwt() ->> 'email') like '%@himalayaterpene.com');

notify pgrst, 'reload schema';
