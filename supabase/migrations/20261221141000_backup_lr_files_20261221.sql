-- 2026-12-21: backup before the Bhiwandi LR duplicate cleanup (one DO = one
-- Bhiwandi LR). Every dispatch entry holding a Bhiwandi LR: its lr_files and its
-- Step 10 / 11 rows as they were. RLS on, no policies → not readable by the app.
-- Applied via Supabase MCP 2026-12-21 (5 rows).
create table public.backup_lr_files_20261221 as
  select e.id as entry_id, e.lr_files, now() as backed_up_at,
         (select coalesce(jsonb_agg(to_jsonb(s)), '[]'::jsonb) from public.dispatch_steps s where s.entry_id = e.id and s.step_no >= 10) as steps_10_11
    from public.dispatch_entries e
   where e.lr_files::text like '%"source": "bhiwandi"%';
alter table public.backup_lr_files_20261221 enable row level security;
revoke all on public.backup_lr_files_20261221 from anon, authenticated;
