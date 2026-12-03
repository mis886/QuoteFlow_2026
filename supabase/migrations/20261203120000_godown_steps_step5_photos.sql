-- Bhiwandi Step 5: optional sticker photo + full barrel photo.
-- Already applied in Supabase as migration "godown_steps_step5_photos" (2026-12-03); this file records it.
alter table public.godown_steps
  add column if not exists sticker_photo_path text,
  add column if not exists barrel_photo_path text;
