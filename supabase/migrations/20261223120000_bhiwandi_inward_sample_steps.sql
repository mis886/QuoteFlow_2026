-- 2026-12-23 (user): Bhiwandi Inward Step 4 = "Sample sent to office?" (Yes + sent date / No = on hold),
-- Step 5 = "Sent through" (Courier / Porter / Other / In hand), same columns and rules as bhiwandi_doc_steps Step 2.
-- vehicle_number (Porter) already exists on bhiwandi_inward_steps.
-- ALREADY APPLIED in Supabase on 2026-12-23 (migration name bhiwandi_inward_sample_steps).
alter table public.bhiwandi_inward_steps
  add column if not exists sent_date date,
  add column if not exists medium text,
  add column if not exists courier_name text,
  add column if not exists docket_no text,
  add column if not exists porter_name text,
  add column if not exists other_details text,
  add column if not exists hand_person text;

alter table public.bhiwandi_inward_steps drop constraint if exists bhiwandi_inward_steps_medium_check;
alter table public.bhiwandi_inward_steps add constraint bhiwandi_inward_steps_medium_check
  check (medium = any (array['courier', 'porter', 'other', 'in_hand']));

-- The Step 4-5 checks are a trigger of their own; bhiwandi_inward_steps_guard (actors, Steps 2-3) is unchanged.
create or replace function public.bhiwandi_inward_steps_sample_guard()
 returns trigger
 language plpgsql
 set search_path to 'public'
as $function$
begin
  if coalesce(auth.role(), '') <> 'authenticated' or new.status <> 'done' then return new; end if;
  if new.step_no = 4 then
    if new.sent_date is null then
      raise exception 'Enter the sent date.' using errcode = '23514';
    end if;
    if new.sent_date > (now() at time zone 'Asia/Kolkata')::date then
      raise exception 'The sent date can’t be in the future.' using errcode = '23514';
    end if;
  end if;
  if new.step_no = 5 then
    if new.medium is null then
      raise exception 'Choose the medium: Courier, Porter, Other or In hand.' using errcode = '23514';
    end if;
    if new.medium = 'courier' and btrim(coalesce(new.courier_name, '')) = '' then
      raise exception 'Enter the courier name.' using errcode = '23514';
    end if;
    if new.medium = 'porter' and btrim(coalesce(new.vehicle_number, '')) = '' then
      raise exception 'Enter the vehicle number.' using errcode = '23514';
    end if;
    if new.medium = 'other' and btrim(coalesce(new.other_details, '')) = '' then
      raise exception 'Enter the details.' using errcode = '23514';
    end if;
    if new.medium = 'in_hand' and btrim(coalesce(new.hand_person, '')) = '' then
      raise exception 'Choose the person who carried it.' using errcode = '23514';
    end if;
  end if;
  return new;
end $function$;

drop trigger if exists bhiwandi_inward_steps_sample_guard on public.bhiwandi_inward_steps;
create trigger bhiwandi_inward_steps_sample_guard
  before insert or update on public.bhiwandi_inward_steps
  for each row execute function public.bhiwandi_inward_steps_sample_guard();
