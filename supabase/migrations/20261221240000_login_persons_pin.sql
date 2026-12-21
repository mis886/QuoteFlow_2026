-- Name + PIN screen for a shared login (2026-12-21). First user: bhiwandi@himalayaterpene.com,
-- people Kiran More and Sunny Taware. ADDITIVE ONLY: a new table + functions; nothing existing
-- changes, so open tabs on the older build keep working.
--
-- * login_persons: the people who share one login. The PIN is stored ONLY as a salted bcrypt
--   hash (pin_hash, pgcrypto crypt/gen_salt('bf')). Nobody signed in can read or write pin_hash:
--   column grants leave it out, and the PIN functions below are SECURITY DEFINER.
-- * RLS: a login sees only its own people; the name admins (mis@ / shishir@ — this feature's own
--   list, NOT is_ticket_admin(), which also has anil@) see every row. No direct insert / update /
--   delete for anyone: all writes go through the functions.
-- * set_login_person_pin(): first-time PIN for a person with no PIN yet, own login only, 4 digits.
-- * check_login_person_pin(): own login only; 5 wrong PINs in a row → that person is locked for
--   15 minutes. Returns jsonb { result: ok|wrong|locked|no_pin|invalid|not_found,
--   tries_left?, locked_until? }.
-- * Admin (mis@ / shishir@): admin_add_login_person, admin_reset_login_person_pin (PIN cleared,
--   the person sets a new one at next login; also clears a lock), admin_set_login_person_active.

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.login_persons (
  id            uuid primary key default gen_random_uuid(),
  login_email   text not null,
  name          text not null,
  pin_hash      text,
  failed_count  integer not null default 0,
  locked_until  timestamptz,
  active        boolean not null default true,
  created_at    timestamptz not null default now()
);
alter table public.login_persons
  add column if not exists has_pin boolean generated always as (pin_hash is not null) stored;
create unique index if not exists login_persons_login_name_uq
  on public.login_persons (lower(login_email), lower(name));

comment on table public.login_persons is
  'People sharing one login (e.g. bhiwandi@). PIN only as bcrypt hash; checked by check_login_person_pin(). Name admins: mis@ / shishir@ (is_login_person_admin()).';

create or replace function public.is_login_person_admin()
returns boolean
language sql
stable
set search_path to 'public'
as $$
  select lower(coalesce(auth.jwt() ->> 'email', '')) in (
    'mis@himalayaterpene.com', 'shishir@himalayaterpene.com'
  );
$$;

alter table public.login_persons enable row level security;
revoke all on table public.login_persons from anon, authenticated;
grant select (id, login_email, name, has_pin, failed_count, locked_until, active, created_at)
  on public.login_persons to authenticated;

drop policy if exists login_persons_select on public.login_persons;
create policy login_persons_select on public.login_persons
  for select to authenticated
  using (lower(login_email) = lower(coalesce(auth.jwt() ->> 'email', '')) or public.is_login_person_admin());

-- First PIN for a person who has none. Returns 'ok' | 'has_pin' | 'invalid' | 'not_found'.
create or replace function public.set_login_person_pin(p_person uuid, p_pin text)
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_row login_persons%rowtype;
begin
  if v_email = '' then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  select * into v_row from login_persons
   where id = p_person and lower(login_email) = v_email and active
   for update;
  if not found then
    return 'not_found';
  end if;
  if v_row.pin_hash is not null then
    return 'has_pin';
  end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then
    return 'invalid';
  end if;
  update login_persons
     set pin_hash = crypt(p_pin, gen_salt('bf', 10)), failed_count = 0, locked_until = null
   where id = p_person;
  return 'ok';
end;
$$;

create or replace function public.check_login_person_pin(p_person uuid, p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_row login_persons%rowtype;
  v_fails int;
begin
  if v_email = '' then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  select * into v_row from login_persons
   where id = p_person and lower(login_email) = v_email and active
   for update;
  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;
  if v_row.pin_hash is null then
    return jsonb_build_object('result', 'no_pin');
  end if;
  if v_row.locked_until is not null and v_row.locked_until > now() then
    return jsonb_build_object('result', 'locked', 'locked_until', v_row.locked_until);
  end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then
    return jsonb_build_object('result', 'invalid');
  end if;
  if v_row.pin_hash = crypt(p_pin, v_row.pin_hash) then
    update login_persons set failed_count = 0, locked_until = null where id = p_person;
    return jsonb_build_object('result', 'ok');
  end if;
  -- Wrong PIN. A lock that has run out starts a fresh count.
  v_fails := case when v_row.locked_until is not null then 1 else v_row.failed_count + 1 end;
  if v_fails >= 5 then
    update login_persons set failed_count = 0, locked_until = now() + interval '15 minutes'
     where id = p_person
     returning locked_until into v_row.locked_until;
    return jsonb_build_object('result', 'locked', 'locked_until', v_row.locked_until);
  end if;
  update login_persons set failed_count = v_fails, locked_until = null where id = p_person;
  return jsonb_build_object('result', 'wrong', 'tries_left', 5 - v_fails);
end;
$$;

create or replace function public.admin_add_login_person(p_login_email text, p_name text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_login text := lower(trim(coalesce(p_login_email, '')));
  v_name text := regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g');
  v_id uuid;
begin
  if not public.is_login_person_admin() then
    raise exception 'Only mis@ and shishir@ can add a name' using errcode = '42501';
  end if;
  if v_login !~ '^[^@\s]+@[^@\s]+$' then
    raise exception 'Enter the login email' using errcode = '22023';
  end if;
  if length(v_name) < 2 or length(v_name) > 60 then
    raise exception 'Enter a name (2–60 characters)' using errcode = '22023';
  end if;
  -- Same name again: a deactivated one comes back active (its PIN is kept).
  update login_persons set active = true
   where lower(login_email) = v_login and lower(name) = lower(v_name)
   returning id into v_id;
  if v_id is not null then
    return v_id;
  end if;
  insert into login_persons (login_email, name) values (v_login, v_name) returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.admin_reset_login_person_pin(p_person uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_login_person_admin() then
    raise exception 'Only mis@ and shishir@ can reset a PIN' using errcode = '42501';
  end if;
  update login_persons set pin_hash = null, failed_count = 0, locked_until = null where id = p_person;
  return found;
end;
$$;

create or replace function public.admin_set_login_person_active(p_person uuid, p_active boolean)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_login_person_admin() then
    raise exception 'Only mis@ and shishir@ can change a name' using errcode = '42501';
  end if;
  update login_persons set active = coalesce(p_active, false) where id = p_person;
  return found;
end;
$$;

revoke all on function public.set_login_person_pin(uuid, text) from public, anon;
revoke all on function public.check_login_person_pin(uuid, text) from public, anon;
revoke all on function public.admin_add_login_person(text, text) from public, anon;
revoke all on function public.admin_reset_login_person_pin(uuid) from public, anon;
revoke all on function public.admin_set_login_person_active(uuid, boolean) from public, anon;
grant execute on function public.set_login_person_pin(uuid, text) to authenticated;
grant execute on function public.check_login_person_pin(uuid, text) to authenticated;
grant execute on function public.admin_add_login_person(text, text) to authenticated;
grant execute on function public.admin_reset_login_person_pin(uuid) to authenticated;
grant execute on function public.admin_set_login_person_active(uuid, boolean) to authenticated;

insert into public.login_persons (login_email, name)
values ('bhiwandi@himalayaterpene.com', 'Kiran More'),
       ('bhiwandi@himalayaterpene.com', 'Sunny Taware')
on conflict do nothing;

notify pgrst, 'reload schema';
