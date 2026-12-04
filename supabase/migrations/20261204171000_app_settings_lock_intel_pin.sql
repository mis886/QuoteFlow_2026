-- Settings fix, part 2 (written 2026-12-04, NOT applied that day). APPLY TOGETHER WITH PHASE B
-- (20261204130000_team_roster_lock_secrets_phase_b.sql), after the user's go-ahead, so open
-- EnqBoss tabs from before the new build don't break during the day.
--
-- Signed-in users keep read/write on every app_settings column EXCEPT the Intelligence PIN hash
-- (intel_pin_bcrypt): they can't read it or write it; only set_intel_pin / check_intel_pin
-- (SECURITY DEFINER) and the service role can. has_intel_pin stays readable.
-- The app (from 2026-12-04) loads app_settings by an explicit column list, so it works before
-- and after this lock. Visitors (anon) get nothing, as before (RLS has no anon policy).

revoke all on table public.app_settings from anon, authenticated;

grant select (id, header_url, sig_name, sig_des, sig_phone, sig_url, bank_name, bank_acc, bank_ifsc, bank_swift,
              updated_at, pipeline_tat, pipeline_tat_h, signatory_name, signatory_title, signatory_phone,
              pipeline_roles, gmail_enabled, gmail_labels, gmail_sync_freq, gmail_last_sync,
              sheets_webhook_url, sheets_drive_folder_id, has_intel_pin)
  on public.app_settings to authenticated;

grant insert (id, header_url, sig_name, sig_des, sig_phone, sig_url, bank_name, bank_acc, bank_ifsc, bank_swift,
              updated_at, pipeline_tat, pipeline_tat_h, signatory_name, signatory_title, signatory_phone,
              pipeline_roles, gmail_enabled, gmail_labels, gmail_sync_freq, gmail_last_sync,
              sheets_webhook_url, sheets_drive_folder_id)
  on public.app_settings to authenticated;

-- id is included: the Settings upsert (ON CONFLICT DO UPDATE) also sets id = excluded.id.
grant update (id, header_url, sig_name, sig_des, sig_phone, sig_url, bank_name, bank_acc, bank_ifsc, bank_swift,
              updated_at, pipeline_tat, pipeline_tat_h, signatory_name, signatory_title, signatory_phone,
              pipeline_roles, gmail_enabled, gmail_labels, gmail_sync_freq, gmail_last_sync,
              sheets_webhook_url, sheets_drive_folder_id)
  on public.app_settings to authenticated;
