-- 2026-12-19: a NEW DO that reuses an old DO number must never pick up the old
-- DO's Bhiwandi rows (godown_steps is keyed on movement_key = DO number).
-- Seen on S-0013: removed from Bhiwandi at 12:09, a new S-0013 for ORD-2026-1106
-- saved + emailed at 12:40 — the old removed rows hid the new DO.
--
--  1. godown_steps.movement_ids: the stock_movements ids of the DO's lines when its
--     Bhiwandi rows were made (filled by a trigger on insert; backfilled below).
--     The app compares them with the DO's current ids (src/lib/bhiwandiFlow.ts).
--  2. godown_steps_archive: old rows are copied here, then deleted from godown_steps.
--  3. archive_godown_steps(ids, reason): the app's way to archive rows of a DO it
--     found to be a new DO ("replaced by new DO"). godown_steps has no delete policy.
--  4. Trigger on stock_movements delete: when the LAST line of a DO number is
--     deleted (Stock Movements Delete, delete_dispatch_entry_reset, any path), its
--     godown_steps rows are archived ("DO deleted"). Deleting one line of a
--     multi-line DO archives nothing. Stock is not touched here.

-- 1 ─────────────────────────────────────────────────────────────────────────────
alter table public.godown_steps add column if not exists movement_ids text[] not null default '{}';

update public.godown_steps g set movement_ids = coalesce(
  (select array_agg(m.id::text order by m.do_line_no, m.created_at, m.id) from public.stock_movements m
    where m.type = 'outward' and m.do_number = g.movement_key),
  case when g.movement_key like 'id:%' then array[substr(g.movement_key, 4)] else '{}'::text[] end)
where cardinality(g.movement_ids) = 0;

create or replace function public.godown_steps_fill_movement_ids()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(cardinality(new.movement_ids), 0) = 0 then
    -- Another row of the same DO already knows them (a later step of the same DO).
    select g.movement_ids into new.movement_ids from godown_steps g
      where g.movement_key = new.movement_key and cardinality(g.movement_ids) > 0
      order by g.created_at limit 1;
    if coalesce(cardinality(new.movement_ids), 0) = 0 then
      if new.movement_key like 'id:%' then
        new.movement_ids := array[substr(new.movement_key, 4)];
      else
        new.movement_ids := coalesce((select array_agg(m.id::text order by m.do_line_no, m.created_at, m.id)
          from stock_movements m where m.type = 'outward' and m.do_number = new.movement_key), '{}'::text[]);
      end if;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists trg_godown_steps_fill_movement_ids on public.godown_steps;
create trigger trg_godown_steps_fill_movement_ids before insert on public.godown_steps
  for each row execute function public.godown_steps_fill_movement_ids();

-- 2 ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.godown_steps_archive (like public.godown_steps including defaults);
alter table public.godown_steps_archive
  add column if not exists archive_id uuid not null default gen_random_uuid(),
  add column if not exists archived_at timestamptz not null default now(),
  add column if not exists archived_reason text,
  add column if not exists archived_by text,
  -- The whole row as it was, so a column added to godown_steps later is never lost.
  add column if not exists row_data jsonb;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'godown_steps_archive_pkey') then
    alter table public.godown_steps_archive add constraint godown_steps_archive_pkey primary key (archive_id);
  end if;
end $$;
create index if not exists godown_steps_archive_key_idx on public.godown_steps_archive (movement_key);

alter table public.godown_steps_archive enable row level security;
drop policy if exists godown_steps_archive_select on public.godown_steps_archive;
create policy godown_steps_archive_select on public.godown_steps_archive for select to authenticated
  using (((select auth.jwt()) ->> 'email') ilike '%@himalayaterpene.com');
-- No insert / update / delete policies: rows only come in through the functions below.

-- Copies the given godown_steps rows to the archive and deletes them. Returns how many.
create or replace function public._archive_godown_rows(p_ids uuid[], p_reason text, p_by text)
returns int language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  if p_ids is null or cardinality(p_ids) = 0 then return 0; end if;
  with del as (delete from godown_steps where id = any (p_ids) returning *)
  insert into godown_steps_archive
  select (jsonb_populate_record(null::godown_steps_archive, to_jsonb(del) || jsonb_build_object(
    'archive_id', gen_random_uuid(), 'archived_at', now(), 'archived_reason', p_reason,
    'archived_by', p_by, 'row_data', to_jsonb(del)))).*
  from del;
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke all on function public._archive_godown_rows(uuid[], text, text) from public, anon, authenticated;

-- 3 ─────────────────────────────────────────────────────────────────────────────
create or replace function public.archive_godown_steps(p_ids uuid[], p_reason text, p_actor text default null)
returns int language plpgsql security definer set search_path = public as $$
begin
  if coalesce((select auth.jwt()) ->> 'email', '') not ilike '%@himalayaterpene.com' then
    raise exception 'Not allowed';
  end if;
  return _archive_godown_rows(p_ids, coalesce(nullif(trim(p_reason), ''), 'archived'),
    coalesce(p_actor, (select auth.jwt()) ->> 'email'));
end $$;
revoke all on function public.archive_godown_steps(uuid[], text, text) from public, anon;
grant execute on function public.archive_godown_steps(uuid[], text, text) to authenticated;

-- 4 ─────────────────────────────────────────────────────────────────────────────
create or replace function public.archive_godown_on_do_delete()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_no text := nullif(trim(coalesce(old.do_number, '')), ''); v_key text;
begin
  if old.type is distinct from 'outward' then return null; end if;
  -- Other lines of the same DO are still there → not the last line, nothing to archive.
  if v_no is not null and exists (select 1 from stock_movements where type = 'outward' and do_number = old.do_number) then
    return null;
  end if;
  -- Same key as the app (bhiwandiFlow.ts doKey): the DO number, or id:<row id> without one.
  v_key := case when old.do_number is not null and old.do_number <> '' then old.do_number else 'id:' || old.id end;
  perform _archive_godown_rows(array(select id from godown_steps where movement_key = v_key), 'DO deleted',
    coalesce((select auth.jwt()) ->> 'email', current_user));
  return null;
end $$;

drop trigger if exists trg_archive_godown_on_do_delete on public.stock_movements;
create trigger trg_archive_godown_on_do_delete after delete on public.stock_movements
  for each row execute function public.archive_godown_on_do_delete();
