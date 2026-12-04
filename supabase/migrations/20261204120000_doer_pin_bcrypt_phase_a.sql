-- Security fix Round 1 — Phase A (2026-12-04). ADDITIVE ONLY: the site that is live
-- before this round keeps working (it still uses the old password_hash column).
--
-- Doer passwords / the sales@ PIN move into the database:
--   * pin_bcrypt      — salted bcrypt hash (pgcrypto). Never sent to the browser.
--   * has_password    — generated yes/no flag the app may read instead of any hash.
--   * pin_failed_count / pin_locked_until — 5 wrong tries → 5-minute lock.
--   * check_doer_pin()     — the sales@ "Who are you?" PIN screen (enrol / verify).
--   * set_doer_password()  — Settings → Team Roster key button, admins only.
-- Phase B (separate file) drops the old unsalted password_hash and locks the columns.

alter table public.team_roster
  add column if not exists pin_bcrypt text,
  add column if not exists pin_failed_count integer not null default 0,
  add column if not exists pin_locked_until timestamptz;

alter table public.team_roster
  add column if not exists has_password boolean
    generated always as (coalesce(pin_bcrypt, '') <> '') stored;

-- check_doer_pin: only ever looks at the CALLER's own login (auth.jwt() email) and the
-- picked display name, so one login can't test PINs for another login's people.
-- Returns one of: 'ok' | 'enrolled' | 'wrong' | 'locked' | 'no_roster' | 'invalid'.
--   enrolled = nobody under that name had a PIN yet, so this PIN is now theirs.
-- A person can hold several role rows; the PIN and the lock are kept the same on all.
create or replace function public.check_doer_pin(p_display_name text, p_pin text)
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_name  text := lower(trim(coalesce(p_display_name, '')));
  v_hash  text;
  v_fails int;
begin
  if v_email = '' then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4,6}$' then
    return 'invalid';
  end if;

  -- Lock this person's rows for the duration of the check (no parallel guessing).
  perform 1 from team_roster
    where lower(email) = v_email and lower(trim(display_name)) = v_name
    for update;
  if not found then
    return 'no_roster';
  end if;

  if exists (select 1 from team_roster
             where lower(email) = v_email and lower(trim(display_name)) = v_name
               and pin_locked_until > now()) then
    return 'locked';
  end if;

  -- No PIN on any of their rows yet: the PIN entered now becomes theirs.
  if not exists (select 1 from team_roster
                 where lower(email) = v_email and lower(trim(display_name)) = v_name
                   and coalesce(pin_bcrypt, '') <> '') then
    update team_roster
       set pin_bcrypt = crypt(p_pin, gen_salt('bf', 10)),
           pin_failed_count = 0, pin_locked_until = null, updated_at = now()
     where lower(email) = v_email and lower(trim(display_name)) = v_name;
    return 'enrolled';
  end if;

  select pin_bcrypt into v_hash from team_roster
   where lower(email) = v_email and lower(trim(display_name)) = v_name
     and coalesce(pin_bcrypt, '') <> '' and pin_bcrypt = crypt(p_pin, pin_bcrypt)
   limit 1;

  if v_hash is not null then
    -- Right PIN: clear the counter and bring every role row onto the same hash.
    update team_roster
       set pin_bcrypt = v_hash, pin_failed_count = 0, pin_locked_until = null
     where lower(email) = v_email and lower(trim(display_name)) = v_name;
    return 'ok';
  end if;

  -- Wrong PIN: count it; the 5th wrong try locks for 5 minutes.
  select coalesce(max(pin_failed_count), 0) + 1 into v_fails from team_roster
   where lower(email) = v_email and lower(trim(display_name)) = v_name;
  if v_fails >= 5 then
    update team_roster
       set pin_failed_count = 0, pin_locked_until = now() + interval '5 minutes'
     where lower(email) = v_email and lower(trim(display_name)) = v_name;
    return 'locked';
  end if;
  update team_roster set pin_failed_count = v_fails
   where lower(email) = v_email and lower(trim(display_name)) = v_name;
  return 'wrong';
end;
$$;

-- set_doer_password: Settings → Team Roster key button. Admins only (is_ticket_admin():
-- mis@ / shishir@ / anil@ — same list as ADMIN_EMAILS in src/store/index.tsx).
-- Blank password = remove it. Returns the row's new has_password value.
create or replace function public.set_doer_password(p_email text, p_role text, p_display_name text, p_password text)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_pw  text := trim(coalesce(p_password, ''));
  v_has boolean;
begin
  if not public.is_ticket_admin() then
    raise exception 'Only mis@, shishir@ and anil@ can set doer passwords' using errcode = '42501';
  end if;
  if v_pw <> '' and length(v_pw) < 4 then
    raise exception 'Password must be at least 4 characters' using errcode = '22023';
  end if;
  update team_roster
     set pin_bcrypt = case when v_pw = '' then null else crypt(v_pw, gen_salt('bf', 10)) end,
         pin_failed_count = 0, pin_locked_until = null, updated_at = now()
   where email = lower(trim(p_email)) and role = p_role and display_name = trim(p_display_name)
  returning has_password into v_has;
  if not found then
    raise exception 'Team roster row not found' using errcode = 'P0002';
  end if;
  return v_has;
end;
$$;

revoke all on function public.check_doer_pin(text, text) from public, anon;
revoke all on function public.set_doer_password(text, text, text, text) from public, anon;
grant execute on function public.check_doer_pin(text, text) to authenticated;
grant execute on function public.set_doer_password(text, text, text, text) to authenticated;
