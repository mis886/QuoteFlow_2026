-- Settings "Save Settings" fix (2026-12-04). ADDITIVE ONLY — applied the same day; open tabs
-- running older code keep working. The access lock on the PIN hash is a SEPARATE file
-- (20261204171000_app_settings_lock_intel_pin.sql), applied later together with Phase B.
--
-- Why Save Settings always failed: Settings.tsx saves every field in one upsert, and
-- app_settings had no columns for the Pipeline TAT lane owners, the Gmail auto-import
-- settings, the Google Sheets export settings or the Intelligence PIN. PostgREST refuses a
-- payload with an unknown column, so nothing was saved (not even Pipeline TAT).
--
-- * New columns. gmail_enabled defaults to FALSE and sheets_webhook_url to NULL, so Gmail
--   auto-import and the Orders "Export to Sheets" button stay OFF — just saveable now.
-- * The Intelligence PIN (Customer Intel board + the PIN-guarded Settings tabs) is stored ONLY
--   as a salted bcrypt hash in intel_pin_bcrypt (never plain text). Deliberately NOT a column
--   named intelligence_pin: older open tabs still send that field and must not be able to
--   store a plain PIN. has_intel_pin is the yes/no the app reads.
-- * set_intel_pin(): mis@ / shishir@ / anil@ only (is_ticket_admin()). Blank removes the PIN.
-- * check_intel_pin(): any signed-in user; 5 wrong tries → that login is locked for 5 minutes.
--   Failed tries are kept in pin_attempts, which only these functions can touch.

alter table public.app_settings
  add column if not exists pipeline_roles jsonb,
  add column if not exists gmail_enabled boolean not null default false,
  add column if not exists gmail_labels text[] not null default '{}',
  add column if not exists gmail_sync_freq integer not null default 15,
  add column if not exists gmail_last_sync timestamptz,
  add column if not exists sheets_webhook_url text,
  add column if not exists sheets_drive_folder_id text,
  add column if not exists intel_pin_bcrypt text;

alter table public.app_settings
  add column if not exists has_intel_pin boolean
    generated always as (coalesce(intel_pin_bcrypt, '') <> '') stored;

create table if not exists public.pin_attempts (
  scope text not null,
  email text not null,
  failed_count integer not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default now(),
  primary key (scope, email)
);
alter table public.pin_attempts enable row level security;
revoke all on table public.pin_attempts from anon, authenticated;

create or replace function public.set_intel_pin(p_pin text)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_pin text := trim(coalesce(p_pin, ''));
  v_has boolean;
begin
  if not public.is_ticket_admin() then
    raise exception 'Only mis@, shishir@ and anil@ can set or change the Intelligence PIN' using errcode = '42501';
  end if;
  if v_pin <> '' and (length(v_pin) < 4 or length(v_pin) > 12) then
    raise exception 'The PIN must be 4–12 characters' using errcode = '22023';
  end if;
  insert into app_settings (id, intel_pin_bcrypt, updated_at)
    values ('config', case when v_pin = '' then null else crypt(v_pin, gen_salt('bf', 10)) end, now())
  on conflict (id) do update
    set intel_pin_bcrypt = excluded.intel_pin_bcrypt, updated_at = now()
  returning has_intel_pin into v_has;
  delete from pin_attempts where scope = 'intel';
  return v_has;
end;
$$;

-- Returns 'ok' | 'wrong' | 'locked' | 'no_pin' | 'invalid'.
create or replace function public.check_intel_pin(p_pin text)
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_hash text;
  v_fails int;
begin
  if v_email = '' then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  select intel_pin_bcrypt into v_hash from app_settings where id = 'config';
  if coalesce(v_hash, '') = '' then
    return 'no_pin';
  end if;
  if coalesce(p_pin, '') = '' or length(p_pin) > 12 then
    return 'invalid';
  end if;
  if exists (select 1 from pin_attempts where scope = 'intel' and email = v_email and locked_until > now()) then
    return 'locked';
  end if;
  if v_hash = crypt(p_pin, v_hash) then
    delete from pin_attempts where scope = 'intel' and email = v_email;
    return 'ok';
  end if;
  insert into pin_attempts (scope, email, failed_count, updated_at)
    values ('intel', v_email, 1, now())
  on conflict (scope, email) do update
    set failed_count = case when pin_attempts.locked_until is not null and pin_attempts.locked_until <= now()
                            then 1 else pin_attempts.failed_count + 1 end,
        locked_until = null, updated_at = now()
  returning failed_count into v_fails;
  if v_fails >= 5 then
    update pin_attempts set failed_count = 0, locked_until = now() + interval '5 minutes', updated_at = now()
      where scope = 'intel' and email = v_email;
    return 'locked';
  end if;
  return 'wrong';
end;
$$;

revoke all on function public.set_intel_pin(text) from public, anon;
revoke all on function public.check_intel_pin(text) from public, anon;
grant execute on function public.set_intel_pin(text) to authenticated;
grant execute on function public.check_intel_pin(text) to authenticated;
