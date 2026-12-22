-- 2026-12-22 (later): Bhiwandi → Inward — one inward, MANY products (PRODUCTS table on the form).
--
-- bhiwandi_inward_lines = one row per material (seq 1, 2, …). The material fields move off
-- bhiwandi_inward (material_name / quantity / packing / packing_type / total_quantity dropped).
-- SAFE ONLY ON AN EMPTY TABLE: the block below stops the migration if bhiwandi_inward has any row
-- (checked 0 rows on 2026-12-22 before applying).
--
-- Rules:
--   - RLS = same company-login policies as bhiwandi_inward, plus DELETE (Edit replaces the lines).
--   - Lines trigger: only the inward actors (is_bhiwandi_inward_actor()), never on a deleted inward,
--     never after Step 1 is done. Writes without a signed-in user are not checked (same as the entry).
--   - Every inward has ≥ 1 line — a DEFERRED constraint trigger checks it at COMMIT, so the entry and
--     its lines must be written in one transaction: the app uses save_bhiwandi_inward() (below).
--   - quantity > 0, total_qty > 0, material / packing / packing type / mou not empty.

do $$
begin
  if exists (select 1 from public.bhiwandi_inward) or exists (select 1 from public.bhiwandi_inward_steps) then
    raise exception 'bhiwandi_inward is not empty — columns not dropped. Move the data first.';
  end if;
end $$;

create table if not exists public.bhiwandi_inward_lines (
  id            uuid primary key default gen_random_uuid(),
  inward_id     uuid not null references public.bhiwandi_inward(id),
  seq           smallint not null check (seq >= 1),
  material_name text not null check (btrim(material_name) <> ''),
  quantity      numeric not null check (quantity > 0),          -- no. of barrels / bags
  packing       text not null check (btrim(packing) <> ''),
  packing_type  text not null check (btrim(packing_type) <> ''),
  total_qty     numeric not null check (total_qty > 0),
  mou           text not null check (btrim(mou) <> ''),
  created_at    timestamptz not null default now(),
  constraint bhiwandi_inward_lines_entry_seq_key unique (inward_id, seq)
);
create index if not exists bhiwandi_inward_lines_inward_id_idx on public.bhiwandi_inward_lines (inward_id);

alter table public.bhiwandi_inward_lines enable row level security;
drop policy if exists bhiwandi_inward_lines_select on public.bhiwandi_inward_lines;
create policy bhiwandi_inward_lines_select on public.bhiwandi_inward_lines for select to authenticated
  using (((select auth.jwt()) ->> 'email') ilike '%@himalayaterpene.com');
drop policy if exists bhiwandi_inward_lines_insert on public.bhiwandi_inward_lines;
create policy bhiwandi_inward_lines_insert on public.bhiwandi_inward_lines for insert to authenticated
  with check (((select auth.jwt()) ->> 'email') ilike '%@himalayaterpene.com');
drop policy if exists bhiwandi_inward_lines_update on public.bhiwandi_inward_lines;
create policy bhiwandi_inward_lines_update on public.bhiwandi_inward_lines for update to authenticated
  using (((select auth.jwt()) ->> 'email') ilike '%@himalayaterpene.com')
  with check (((select auth.jwt()) ->> 'email') ilike '%@himalayaterpene.com');
drop policy if exists bhiwandi_inward_lines_delete on public.bhiwandi_inward_lines;
create policy bhiwandi_inward_lines_delete on public.bhiwandi_inward_lines for delete to authenticated
  using (((select auth.jwt()) ->> 'email') ilike '%@himalayaterpene.com');
grant select, insert, update, delete on public.bhiwandi_inward_lines to authenticated;

-- Entry guard: same as 20261222140000 without the material fields (they live on the lines now).
create or replace function public.bhiwandi_inward_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  n int;
  v_authed boolean := coalesce(auth.role(), '') = 'authenticated';
  v_fields_changed boolean;
  v_delete_changed boolean;
begin
  if new.vehicle_number is not null then
    new.vehicle_number := nullif(upper(regexp_replace(new.vehicle_number, '\s+', '', 'g')), '');
  end if;
  if v_authed and new.invoice_date > (now() at time zone 'Asia/Kolkata')::date
     and (tg_op = 'INSERT' or new.invoice_date is distinct from old.invoice_date) then
    raise exception 'The invoice date can’t be in the future.' using errcode = '23514';
  end if;

  if tg_op = 'INSERT' then
    if v_authed and not public.is_bhiwandi_inward_actor() then
      raise exception 'Only bhiwandi@, mum@, accounts@, mis@ and shishir@ can add an inward.' using errcode = '42501';
    end if;
    if v_authed and (new.deleted_at is not null or new.deleted_by is not null) then
      raise exception 'A new inward cannot be deleted.' using errcode = '42501';
    end if;
    insert into id_counters as c (series, last_no, updated_at) values ('BHW-IN', 1, now())
    on conflict (series) do update set last_no = c.last_no + 1, updated_at = now()
    returning last_no into n;
    new.inward_no := 'IN-' || case when n < 10000 then lpad(n::text, 4, '0') else n::text end;
    return new;
  end if;

  if new.inward_no is distinct from old.inward_no or new.created_at is distinct from old.created_at or new.created_by is distinct from old.created_by then
    raise exception 'Inward No and created details cannot change.' using errcode = '42501';
  end if;
  if not v_authed then return new; end if;

  v_fields_changed := (new.warehouse, new.party_name, new.invoice_no, new.invoice_date, new.eway_bill_file, new.invoice_file,
                       new.sticker_photo, new.barrel_photo, new.coa_file, new.vehicle_number, new.remark)
    is distinct from (old.warehouse, old.party_name, old.invoice_no, old.invoice_date, old.eway_bill_file, old.invoice_file,
                      old.sticker_photo, old.barrel_photo, old.coa_file, old.vehicle_number, old.remark);
  v_delete_changed := (new.deleted_at, new.deleted_by, new.deleted_reason) is distinct from (old.deleted_at, old.deleted_by, old.deleted_reason);

  if v_delete_changed and not public.is_ticket_admin() then
    raise exception 'Only admins can delete an inward.' using errcode = '42501';
  end if;
  if v_fields_changed then
    if not public.is_bhiwandi_inward_actor() then
      raise exception 'Only bhiwandi@, mum@, accounts@, mis@ and shishir@ can edit an inward.' using errcode = '42501';
    end if;
    if old.deleted_at is not null then
      raise exception 'Inward % was deleted.', old.inward_no using errcode = '42501';
    end if;
    if exists (select 1 from bhiwandi_inward_steps s where s.inward_id = old.id and s.step_no = 1 and s.status = 'done') then
      raise exception 'Inward % can no longer be edited — Step 1 is done.', old.inward_no using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

alter table public.bhiwandi_inward
  drop column if exists material_name,
  drop column if exists quantity,
  drop column if exists packing,
  drop column if exists packing_type,
  drop column if exists total_quantity;

-- Lines guard: who / deleted / Step 1 done — on insert, update and delete.
create or replace function public.bhiwandi_inward_lines_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_inward uuid;
  e record;
begin
  if tg_op = 'DELETE' then v_inward := old.inward_id; else v_inward := new.inward_id; end if;
  if tg_op = 'UPDATE' and new.inward_id is distinct from old.inward_id then
    raise exception 'A product line cannot move to another inward.' using errcode = '42501';
  end if;
  if coalesce(auth.role(), '') = 'authenticated' then
    if not public.is_bhiwandi_inward_actor() then
      raise exception 'Only bhiwandi@, mum@, accounts@, mis@ and shishir@ can edit an inward.' using errcode = '42501';
    end if;
    select deleted_at, inward_no into e from bhiwandi_inward where id = v_inward;
    if e.deleted_at is not null then
      raise exception 'Inward % was deleted.', e.inward_no using errcode = '42501';
    end if;
    if exists (select 1 from bhiwandi_inward_steps s where s.inward_id = v_inward and s.step_no = 1 and s.status = 'done') then
      raise exception 'Inward % can no longer be edited — Step 1 is done.', e.inward_no using errcode = '42501';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

drop trigger if exists bhiwandi_inward_lines_guard on public.bhiwandi_inward_lines;
create trigger bhiwandi_inward_lines_guard before insert or update or delete on public.bhiwandi_inward_lines
  for each row execute function public.bhiwandi_inward_lines_guard();

-- ≥ 1 line per inward, checked at COMMIT.
create or replace function public.bhiwandi_inward_has_lines()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if tg_table_name = 'bhiwandi_inward' then v_id := new.id; else v_id := old.inward_id; end if;
  if exists (select 1 from bhiwandi_inward where id = v_id)
     and not exists (select 1 from bhiwandi_inward_lines where inward_id = v_id) then
    raise exception 'An inward needs at least one product.' using errcode = '23514';
  end if;
  return null;
end $$;

drop trigger if exists bhiwandi_inward_has_lines on public.bhiwandi_inward;
create constraint trigger bhiwandi_inward_has_lines after insert or update on public.bhiwandi_inward
  deferrable initially deferred for each row execute function public.bhiwandi_inward_has_lines();
drop trigger if exists bhiwandi_inward_lines_has_lines on public.bhiwandi_inward_lines;
create constraint trigger bhiwandi_inward_lines_has_lines after delete or update on public.bhiwandi_inward_lines
  deferrable initially deferred for each row execute function public.bhiwandi_inward_has_lines();

-- Create / edit an inward + its lines in ONE transaction. Runs as the caller (security invoker),
-- so RLS and the guards above apply. p_id = the new row's id (files are uploaded to its folder first).
-- p_create: true = insert, false = update the entry (only the columns sent) and replace all lines.
-- Returns the entry row (with inward_no).
create or replace function public.save_bhiwandi_inward(p_id uuid, p_create boolean, p_entry jsonb, p_lines jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  v_row bhiwandi_inward;
  l jsonb;
  i int := 0;
begin
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'An inward needs at least one product.' using errcode = '23514';
  end if;

  if p_create then
    insert into bhiwandi_inward (id, inward_no, warehouse, party_name, invoice_no, invoice_date, eway_bill_file, invoice_file,
                                 sticker_photo, barrel_photo, coa_file, vehicle_number, remark, created_by)
    values (p_id, 'NEW', p_entry->>'warehouse', p_entry->>'party_name', p_entry->>'invoice_no', (p_entry->>'invoice_date')::date,
            p_entry->>'eway_bill_file', p_entry->>'invoice_file', p_entry->>'sticker_photo', p_entry->>'barrel_photo',
            nullif(p_entry->>'coa_file', ''), nullif(p_entry->>'vehicle_number', ''), nullif(p_entry->>'remark', ''), p_entry->>'created_by')
    returning * into v_row;
  else
    update bhiwandi_inward set
      warehouse      = p_entry->>'warehouse',
      party_name     = p_entry->>'party_name',
      invoice_no     = p_entry->>'invoice_no',
      invoice_date   = (p_entry->>'invoice_date')::date,
      eway_bill_file = coalesce(p_entry->>'eway_bill_file', eway_bill_file),
      invoice_file   = coalesce(p_entry->>'invoice_file', invoice_file),
      sticker_photo  = coalesce(p_entry->>'sticker_photo', sticker_photo),
      barrel_photo   = coalesce(p_entry->>'barrel_photo', barrel_photo),
      coa_file       = coalesce(p_entry->>'coa_file', coa_file),
      vehicle_number = nullif(p_entry->>'vehicle_number', ''),
      remark         = nullif(p_entry->>'remark', ''),
      updated_at     = now(),
      updated_by     = p_entry->>'updated_by'
    where id = p_id and deleted_at is null
    returning * into v_row;
    if v_row.id is null then
      raise exception 'This inward was not found or was deleted.' using errcode = 'P0002';
    end if;
    delete from bhiwandi_inward_lines where inward_id = p_id;
  end if;

  for l in select * from jsonb_array_elements(p_lines) loop
    i := i + 1;
    insert into bhiwandi_inward_lines (inward_id, seq, material_name, quantity, packing, packing_type, total_qty, mou)
    values (p_id, i, btrim(l->>'material_name'), (l->>'quantity')::numeric, btrim(l->>'packing'), btrim(l->>'packing_type'),
            (l->>'total_qty')::numeric, btrim(l->>'mou'));
  end loop;

  return to_jsonb(v_row);
end $$;

revoke all on function public.save_bhiwandi_inward(uuid, boolean, jsonb, jsonb) from public, anon;
grant execute on function public.save_bhiwandi_inward(uuid, boolean, jsonb, jsonb) to authenticated;

notify pgrst, 'reload schema';
