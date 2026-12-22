-- 2026-12-22: Bhiwandi → Inward tab (src/lib/bhiwandiInwardFlow.ts, src/components/BhiwandiInwardView.tsx).
--
-- bhiwandi_inward       = one row per inward entry (IN-0001 …), created on screen with "+ New Inward".
-- bhiwandi_inward_steps = one row per (entry, step), written when a step is done or held; Undo sets
--                         it back to 'pending' (rows never deleted — no DELETE policy, like godown_steps).
-- Standalone: nothing here touches stock_movements or the Outward / Documentation tables.
--
-- RLS = the live godown_steps policies (company logins only). On top, triggers check who acts —
-- the SAME list as INWARD_ACTORS in src/lib/bhiwandiInwardFlow.ts (change both together):
--   create / edit / steps / hold / resume / undo: bhiwandi@, mum@, accounts@, mis@, shishir@
--   edit only while Step 1 is not done; nothing changes on a deleted entry
--   delete (soft: deleted_*): admins only = public.is_ticket_admin() (= ADMIN_EMAILS in the app)
-- Writes without a signed-in user (service role, migrations) are not checked.
-- Inward No: given out by the database from id_counters series 'BHW-IN' (numbers only go up).

create table if not exists public.bhiwandi_inward (
  id             uuid primary key default gen_random_uuid(),
  inward_no      text not null unique,
  inward_date    date not null,
  coming_from    text not null check (btrim(coming_from) <> ''),
  product_name   text not null check (btrim(product_name) <> ''),
  lot_no         text,
  qty            numeric not null check (qty > 0),
  transporter    text,
  vehicle_number text,
  remark         text,
  created_at     timestamptz not null default now(),
  created_by     text,
  updated_at     timestamptz,
  updated_by     text,
  deleted_at     timestamptz,
  deleted_by     text,
  deleted_reason text
);

create table if not exists public.bhiwandi_inward_steps (
  id             uuid primary key default gen_random_uuid(),
  inward_id      uuid not null references public.bhiwandi_inward(id),
  step_no        smallint not null check (step_no >= 1),   -- no upper limit: INWARD_STEPS may grow
  status         text not null default 'pending' check (status in ('pending', 'done')),
  done_at        timestamptz,
  done_by        text,
  vehicle_number text,                                      -- Step 1 Yes, when the entry had none
  remark         text,
  hold_at        timestamptz,
  hold_by        text,
  hold_reason    text,
  paused_min     integer not null default 0,
  paused_at      timestamptz,
  hold_history   jsonb not null default '[]'::jsonb,
  created_at     timestamptz not null default now(),
  constraint bhiwandi_inward_steps_entry_step_key unique (inward_id, step_no),
  constraint bhiwandi_inward_steps_done_has_time check (status <> 'done' or done_at is not null)
);
create index if not exists bhiwandi_inward_steps_inward_id_idx on public.bhiwandi_inward_steps (inward_id);

alter table public.bhiwandi_inward enable row level security;
alter table public.bhiwandi_inward_steps enable row level security;

do $$
declare t text;
begin
  foreach t in array array['bhiwandi_inward', 'bhiwandi_inward_steps'] loop
    execute format('drop policy if exists %1$s_select on public.%1$s', t);
    execute format($p$create policy %1$s_select on public.%1$s for select to authenticated
      using (((select auth.jwt()) ->> 'email') ilike '%%@himalayaterpene.com')$p$, t);
    execute format('drop policy if exists %1$s_insert on public.%1$s', t);
    execute format($p$create policy %1$s_insert on public.%1$s for insert to authenticated
      with check (((select auth.jwt()) ->> 'email') ilike '%%@himalayaterpene.com')$p$, t);
    execute format('drop policy if exists %1$s_update on public.%1$s', t);
    execute format($p$create policy %1$s_update on public.%1$s for update to authenticated
      using (((select auth.jwt()) ->> 'email') ilike '%%@himalayaterpene.com')
      with check (((select auth.jwt()) ->> 'email') ilike '%%@himalayaterpene.com')$p$, t);
  end loop;
end $$;

grant select, insert, update on public.bhiwandi_inward to authenticated;
grant select, insert, update on public.bhiwandi_inward_steps to authenticated;

-- Who can act (same list as INWARD_ACTORS in the app).
create or replace function public.is_bhiwandi_inward_actor()
returns boolean language sql stable set search_path = public as $$
  select lower(coalesce(auth.jwt() ->> 'email', '')) in (
    'bhiwandi@himalayaterpene.com', 'mum@himalayaterpene.com', 'accounts@himalayaterpene.com',
    'mis@himalayaterpene.com', 'shishir@himalayaterpene.com'
  );
$$;

-- Entry: Inward No from the counter, vehicle no. tidied, who-can rules.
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

  if tg_op = 'INSERT' then
    if v_authed and not public.is_bhiwandi_inward_actor() then
      raise exception 'Only bhiwandi@, mum@, accounts@, mis@ and shishir@ can add an inward.' using errcode = '42501';
    end if;
    if v_authed and (new.deleted_at is not null or new.deleted_by is not null) then
      raise exception 'A new inward cannot be deleted.' using errcode = '42501';
    end if;
    -- Numbers only go up: always the next one from the counter (any number sent by the app is ignored).
    insert into id_counters as c (series, last_no, updated_at) values ('BHW-IN', 1, now())
    on conflict (series) do update set last_no = c.last_no + 1, updated_at = now()
    returning last_no into n;
    new.inward_no := 'IN-' || case when n < 10000 then lpad(n::text, 4, '0') else n::text end;
    return new;
  end if;

  -- UPDATE
  if new.inward_no is distinct from old.inward_no or new.created_at is distinct from old.created_at or new.created_by is distinct from old.created_by then
    raise exception 'Inward No and created details cannot change.' using errcode = '42501';
  end if;
  if not v_authed then return new; end if;

  v_fields_changed := (new.inward_date, new.coming_from, new.product_name, new.lot_no, new.qty, new.transporter, new.vehicle_number, new.remark)
    is distinct from (old.inward_date, old.coming_from, old.product_name, old.lot_no, old.qty, old.transporter, old.vehicle_number, old.remark);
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

drop trigger if exists bhiwandi_inward_guard on public.bhiwandi_inward;
create trigger bhiwandi_inward_guard before insert or update on public.bhiwandi_inward
  for each row execute function public.bhiwandi_inward_guard();

-- Steps: only the actors; never on a deleted entry; Step 1 done needs a vehicle number.
create or replace function public.bhiwandi_inward_steps_guard()
returns trigger language plpgsql set search_path = public as $$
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
  if new.step_no = 1 and new.status = 'done' and new.vehicle_number is null and e.vehicle_number is null then
    raise exception 'Enter the vehicle number.' using errcode = '23514';
  end if;
  return new;
end $$;

drop trigger if exists bhiwandi_inward_steps_guard on public.bhiwandi_inward_steps;
create trigger bhiwandi_inward_steps_guard before insert or update on public.bhiwandi_inward_steps
  for each row execute function public.bhiwandi_inward_steps_guard();

notify pgrst, 'reload schema';
