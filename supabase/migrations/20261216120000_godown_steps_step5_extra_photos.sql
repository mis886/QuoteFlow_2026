-- Bhiwandi Step 5: optional extra photos (up to 5 more per field, capped in the app).
-- The first photo of each field stays in sticker_photo_path / barrel_photo_path.
-- RLS: godown_steps policies are row-level (email domain) and grants are table-level,
-- so these columns are covered with no policy change.
alter table public.godown_steps
  add column if not exists sticker_photo_extra text[] not null default '{}',
  add column if not exists barrel_photo_extra  text[] not null default '{}';
