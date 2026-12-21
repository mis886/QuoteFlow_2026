-- 2026-12-21: Bhiwandi "Documentation" tab (src/lib/bhiwandiDocFlow.ts,
-- src/components/BhiwandiDocView.tsx): LR hard copy from the Bhiwandi godown
-- to the main office, 3 steps per DO after Outward Step 13 (LR upload).
--
-- One row per (DO, step), written only when a step is done. Undo and
-- "Outward Step 13 undone" set rows back to 'pending' (never deleted), like
-- godown_steps — so there is no DELETE policy.
-- Standalone: NO foreign key to stock_movements (a deleted DO never breaks
-- anything). stock_movement_id = the DO's line-1 stock_movements.id when the
-- row was saved; a row whose id is not one of the DO's current lines belongs to
-- an older DO with the same (reused) number and is ignored by the app.
-- Who can click is checked in the app (DOC_STEPS[].actors). RLS = the live godown_steps
-- policies (company logins only: email ilike '%@himalayaterpene.com').

create table if not exists public.bhiwandi_doc_steps (
  id                uuid primary key default gen_random_uuid(),
  movement_key      text not null,                 -- same key as godown_steps.movement_key (the DO number)
  stock_movement_id uuid,
  do_number         text,
  step_no           smallint not null check (step_no >= 1),   -- no upper limit: DOC_STEPS may grow
  status            text not null default 'pending' check (status in ('pending', 'done')),
  done_at           timestamptz,
  done_by           text,
  sent_by           text check (sent_by in ('courier', 'hand')),   -- Step 1
  courier_name      text,                                          -- Step 1
  docket_no         text,                                          -- Step 1
  sent_date         date,                                          -- Step 1
  remark            text,
  created_at        timestamptz not null default now(),
  constraint bhiwandi_doc_steps_movement_step_key unique (movement_key, step_no),
  constraint bhiwandi_doc_steps_done_has_time check (status <> 'done' or done_at is not null)
);

alter table public.bhiwandi_doc_steps enable row level security;

drop policy if exists bhiwandi_doc_steps_select on public.bhiwandi_doc_steps;
create policy bhiwandi_doc_steps_select on public.bhiwandi_doc_steps
  for select to authenticated
  using (((select auth.jwt()) ->> 'email') ilike '%@himalayaterpene.com');

drop policy if exists bhiwandi_doc_steps_insert on public.bhiwandi_doc_steps;
create policy bhiwandi_doc_steps_insert on public.bhiwandi_doc_steps
  for insert to authenticated
  with check (((select auth.jwt()) ->> 'email') ilike '%@himalayaterpene.com');

drop policy if exists bhiwandi_doc_steps_update on public.bhiwandi_doc_steps;
create policy bhiwandi_doc_steps_update on public.bhiwandi_doc_steps
  for update to authenticated
  using (((select auth.jwt()) ->> 'email') ilike '%@himalayaterpene.com')
  with check (((select auth.jwt()) ->> 'email') ilike '%@himalayaterpene.com');

grant select, insert, update on public.bhiwandi_doc_steps to authenticated;
