-- 2026-12-15: Dispatch Step 9 asks "Send invoice to Bhiwandi for this dispatch?"
-- ✓ Yes is stored on the entry (when / which login) so the question is not
-- asked again; "↶ Change answer" clears both. A No is NOT stored here — it is
-- the entry's Step 9 dispatch_steps row with status 'skipped' and the remark
-- "Not needed – <reason>". ADD only, no data changed.
-- Applied to the live project through the Supabase connector on 2026-12-15
-- (migration name dispatch_entries_bhiwandi_invoice_yes).
alter table public.dispatch_entries
  add column if not exists bhiwandi_invoice_yes_at timestamptz,
  add column if not exists bhiwandi_invoice_yes_by text;

comment on column public.dispatch_entries.bhiwandi_invoice_yes_at is
  'Dispatch Step 9: "Send invoice to Bhiwandi?" answered Yes at (null = not asked yet / No / Wada)';
comment on column public.dispatch_entries.bhiwandi_invoice_yes_by is
  'Dispatch Step 9: login that answered Yes';
