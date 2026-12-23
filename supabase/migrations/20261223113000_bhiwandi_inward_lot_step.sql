-- 2026-12-23 (user): Bhiwandi Inward Step 3 = enter the warehouse lot number (one per product line) + optional remark.
-- lot_numbers = [{"seq": 1, "material_name": "...", "lot_no": "..."}], seq = bhiwandi_inward_lines.seq.
-- The remark uses the existing bhiwandi_inward_steps.remark.
-- ALREADY APPLIED in Supabase on 2026-12-23 (migration name bhiwandi_inward_lot_step).
alter table public.bhiwandi_inward_steps add column if not exists lot_numbers jsonb;

create or replace function public.bhiwandi_inward_steps_guard()
 returns trigger
 language plpgsql
 set search_path to 'public'
as $function$
declare e record;
begin
  if new.vehicle_number is not null then
    new.vehicle_number := nullif(upper(regexp_replace(new.vehicle_number, '\s+', '', 'g')), '');
  end if;
  if tg_op = 'UPDATE' and new.inward_id is distinct from old.inward_id then
    raise exception 'A step cannot move to another inward.' using errcode = '42501';
  end if;
  if coalesce(auth.role(), '') <> 'authenticated' then return new; end if;

  if not public.is_bhiwandi_inward_actor() then
    raise exception 'Only bhiwandi@, mum@, accounts@, mis@ and shishir@ can update inward steps.' using errcode = '42501';
  end if;
  select deleted_at, vehicle_number, inward_no into e from bhiwandi_inward where id = new.inward_id;
  if e.deleted_at is not null then
    raise exception 'Inward % was deleted.', e.inward_no using errcode = '42501';
  end if;
  if new.step_no = 2 and new.status = 'done' and new.vehicle_number is null and e.vehicle_number is null then
    raise exception 'Enter the vehicle number.' using errcode = '23514';
  end if;
  -- Step 3: a lot number for every product line.
  if new.step_no = 3 and new.status = 'done' then
    if new.lot_numbers is null or jsonb_typeof(new.lot_numbers) <> 'array'
       or exists (
         select 1 from bhiwandi_inward_lines l
         where l.inward_id = new.inward_id
           and not exists (
             select 1 from jsonb_array_elements(new.lot_numbers) x
             where x->>'seq' = l.seq::text and btrim(coalesce(x->>'lot_no', '')) <> ''
           )
       ) then
      raise exception 'Enter the lot number of every product.' using errcode = '23514';
    end if;
  end if;
  return new;
end $function$;
