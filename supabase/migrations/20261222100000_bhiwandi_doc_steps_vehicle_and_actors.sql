-- Bhiwandi → Documentation (2026-12-22):
--  1. Step 2 "Sent through" Porter: vehicle_number (required for Porter; saved without spaces,
--     in capitals — the trigger normalises it too). Porter name stays optional.
--  2. Who can act, enforced in the DATABASE (not only by hiding buttons). Same lists as
--     DOC_STEPS / DOC_HOLD_ACTORS in src/lib/bhiwandiDocFlow.ts — change both together:
--       Step 1 + Step 2 (and their undo): bhiwandi@, mis@, shishir@
--       Step 3 (and its undo):            mum@, mis@, shishir@
--       Put on hold / Resume:             bhiwandi@, mum@, mis@, shishir@
--     Everyone else can still read the rows (RLS select unchanged).
--     Exception: when the DO's Outward LR step is no longer done (Outward Step 13 undone),
--     anyone allowed to write the table may reset its doc rows to pending and clear the hold
--     (clearDocSteps, run from the Outward undo by any Outward actor).
--     Delete (removed_*) keeps its own admin check (bhiwandi_doc_steps_guard_remove).
--     Writes without a signed-in user (service role, migrations) are not checked.
-- Additive for data: one new nullable column. No Porter rows exist yet (checked 2026-12-22).

alter table public.bhiwandi_doc_steps
  add column if not exists vehicle_number text;

create or replace function public.bhiwandi_doc_steps_guard_actors()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_admins text[] := array['mis@himalayaterpene.com', 'shishir@himalayaterpene.com'];
  v_step_actors text[];
  v_hold_actors text[] := array['bhiwandi@himalayaterpene.com', 'mum@himalayaterpene.com', 'mis@himalayaterpene.com', 'shishir@himalayaterpene.com'];
  v_step_changed boolean;
  v_hold_changed boolean;
  v_reset_after_lr_undo boolean;
begin
  -- Vehicle number: no spaces, capitals; '' → null.
  if new.vehicle_number is not null then
    new.vehicle_number := nullif(upper(regexp_replace(new.vehicle_number, '\s+', '', 'g')), '');
  end if;

  if coalesce(auth.role(), '') <> 'authenticated' then
    return new;
  end if;

  v_step_actors := case new.step_no
    when 1 then array['bhiwandi@himalayaterpene.com'] || v_admins
    when 2 then array['bhiwandi@himalayaterpene.com'] || v_admins
    when 3 then array['mum@himalayaterpene.com'] || v_admins
    else v_admins end;

  if tg_op = 'INSERT' then
    v_step_changed := new.status <> 'pending' or new.done_at is not null or new.done_by is not null
      or num_nonnulls(new.sent_date, new.medium, new.courier_name, new.docket_no, new.vehicle_number, new.porter_name,
                      new.other_details, new.hand_person, new.received_by, new.received_date, new.remark) > 0;
    v_hold_changed := new.hold_at is not null or new.hold_by is not null or new.hold_reason is not null
      or coalesce(new.paused_min, 0) <> 0 or new.paused_at is not null or coalesce(new.hold_history, '[]'::jsonb) <> '[]'::jsonb;
  else
    v_step_changed := (new.status, new.done_at, new.done_by, new.sent_date, new.medium, new.courier_name, new.docket_no,
                       new.vehicle_number, new.porter_name, new.other_details, new.hand_person, new.received_by,
                       new.received_date, new.remark)
      is distinct from (old.status, old.done_at, old.done_by, old.sent_date, old.medium, old.courier_name, old.docket_no,
                        old.vehicle_number, old.porter_name, old.other_details, old.hand_person, old.received_by,
                        old.received_date, old.remark);
    v_hold_changed := (new.hold_at, new.hold_by, new.hold_reason, new.paused_min, new.paused_at, new.hold_history)
      is distinct from (old.hold_at, old.hold_by, old.hold_reason, old.paused_min, old.paused_at, old.hold_history);
  end if;

  if not v_step_changed and not v_hold_changed then
    return new;
  end if;

  -- Outward LR undone → the DO left Documentation: resetting its rows is allowed (clearDocSteps).
  v_reset_after_lr_undo := tg_op = 'UPDATE' and new.status = 'pending' and new.done_at is null and new.hold_at is null
    and not exists (
      select 1 from public.godown_steps g
       where g.movement_key = new.movement_key and g.step_no in (12, 13) and g.status = 'done'
         and g.file_path is not null and g.removed_at is null);
  if v_reset_after_lr_undo then
    return new;
  end if;

  if v_step_changed and not (v_email = any(v_step_actors)) then
    raise exception 'Documentation Step % can only be done by %.', new.step_no,
      case when new.step_no = 3 then 'mum@, mis@ or shishir@' else 'bhiwandi@, mis@ or shishir@' end
      using errcode = '42501';
  end if;
  if v_hold_changed and not (v_email = any(v_hold_actors)) then
    raise exception 'Only bhiwandi@, mum@, mis@ and shishir@ can put a DO on hold or resume it.' using errcode = '42501';
  end if;

  if v_step_changed and new.step_no = 2 and new.status = 'done' and new.medium = 'porter' and new.vehicle_number is null then
    raise exception 'Enter the vehicle number.' using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists bhiwandi_doc_steps_guard_actors on public.bhiwandi_doc_steps;
create trigger bhiwandi_doc_steps_guard_actors
  before insert or update on public.bhiwandi_doc_steps
  for each row execute function public.bhiwandi_doc_steps_guard_actors();

notify pgrst, 'reload schema';
