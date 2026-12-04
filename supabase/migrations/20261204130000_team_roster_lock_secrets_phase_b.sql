-- Security fix Round 1 — Phase B (2026-12-04). APPLY ONLY AFTER the new frontend (which
-- loads team_roster by explicit columns and uses check_doer_pin / set_doer_password / the
-- `gmail` edge function) is live on Cloudflare AND every email type passed the real-send
-- test — and only with the user's go-ahead. The old frontend breaks once this runs.
--
-- 1. Drop the old unsalted SHA-256 password_hash. Everyone with a doer password / sales@ PIN
--    sets it once more (the app shows a "PINs were reset" message); new ones are bcrypt
--    in pin_bcrypt (Phase A).
-- 2. Lock the secret columns: signed-in users get only the columns the app needs. From now
--    on pin_bcrypt and gmail_refresh_token are reachable only through the SECURITY DEFINER
--    functions (check_doer_pin, set_doer_password) and the service role (gmail edge
--    function, daily-report worker). Visitors (anon) get nothing, as before (RLS).
-- RLS policies are unchanged here (dropping allow_authenticated_all is Round 2).

alter table public.team_roster drop column if exists password_hash;

revoke all on table public.team_roster from anon, authenticated;

grant select (email, role, display_name, active, aliases, has_password, created_at, updated_at)
  on public.team_roster to authenticated;
grant insert (email, role, display_name, active, aliases)
  on public.team_roster to authenticated;
grant update (display_name, active, aliases, updated_at)
  on public.team_roster to authenticated;
grant delete on public.team_roster to authenticated;
