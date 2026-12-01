-- Bhiwandi module (src/pages/Bhiwandi.tsx, src/lib/bhiwandiFlow.ts):
-- Kiran's outward steps 1–9 per DO at the Bhiwandi godown.
-- Standalone: NO foreign key to stock_movements, so deleting a DO never
-- breaks anything (the app shows it as "DO deleted").
-- Button permissions (bhiwandi@ / mis@ / shishir@) are checked in the app,
-- like Dispatch. Undo resets rows, never deletes them, so there is no
-- DELETE policy.

create table if not exists public.godown_steps (
  id           uuid primary key default gen_random_uuid(),
  movement_key text not null,                 -- the DO number (one DO = all its stock_movements lines)
  do_number    text,
  step_no      smallint not null check (step_no between 1 and 9),
  status       text not null default 'pending'
               check (status in ('pending', 'done', 'skipped', 'no', 'not_ok')),
  planned_at   timestamptz,
  done_at      timestamptz,
  done_by      text,
  remark       text,
  file_path    text,                          -- Step 9 LR copy: dispatch-documents/bhiwandi/<DO no>/...
  created_at   timestamptz not null default now(),
  constraint godown_steps_movement_step_key unique (movement_key, step_no)
);

-- Sidebar "late" badge: pending AND planned_at < now.
create index if not exists godown_steps_pending_planned_idx
  on public.godown_steps (planned_at) where status = 'pending';

alter table public.godown_steps enable row level security;

drop policy if exists godown_steps_select on public.godown_steps;
create policy godown_steps_select on public.godown_steps
  for select to authenticated using (true);

drop policy if exists godown_steps_insert on public.godown_steps;
create policy godown_steps_insert on public.godown_steps
  for insert to authenticated with check (true);

drop policy if exists godown_steps_update on public.godown_steps;
create policy godown_steps_update on public.godown_steps
  for update to authenticated using (true) with check (true);

grant select, insert, update on public.godown_steps to authenticated;
