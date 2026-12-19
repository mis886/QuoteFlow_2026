-- 2026-12-19: numbers only go up — a deleted number is never given out again.
-- Before: every number was "highest existing + 1", so deleting the newest record
-- freed its number (ORD-2026-623, DO S-0013).
--
-- id_counters holds the last number handed out per series:
--   ORD / HTP / ENQ / DSP / TKT  — orders / quotes / enquiries / dispatch_entries / tickets
--                                  (one series per prefix, across years, same as generateId)
--   SAM-<year>                   — samples.sample_no (per year, same as set_sample_no)
--   DO-<letter>                  — DO numbers per warehouse prefix (S-0013 → DO-S)
-- Seeded with today's highest number, so the next new record gets the same number as before.
--
-- The database is the judge, safe for two saves at once: a BEFORE INSERT trigger
-- claims the record's number by raising the counter. A number not above the counter
-- (already handed out, or deleted) is refused with a 23505 error naming the table's
-- primary key — the app's existing retry then asks again with counter + 1.
-- Formats are unchanged; ids that don't match the pattern (Gmail ENQ-<time>-XXXXX,
-- old/manual DO numbers) pass through untouched.
--
-- Also: deleting an order unlinks its DOs (stock_movements.order_id / dispatch_round
-- → null; DOs and stock untouched) and logs it in activity_log.

create table if not exists public.id_counters (
  series text primary key,
  last_no int not null,
  updated_at timestamptz not null default now()
);
alter table public.id_counters enable row level security;
drop policy if exists id_counters_select on public.id_counters;
create policy id_counters_select on public.id_counters for select to authenticated
  using (((select auth.jwt()) ->> 'email') ilike '%@himalayaterpene.com');
-- No write policies: only the functions below change it.

insert into public.id_counters (series, last_no)
select s, coalesce(n, 0) from (values
  ('ORD', (select max((regexp_match(id, '^ORD-\d+-(\d+)$'))[1]::int) from public.orders)),
  ('HTP', (select max((regexp_match(id, '^HTP-\d+-(\d+)$'))[1]::int) from public.quotes)),
  ('ENQ', (select max((regexp_match(id, '^ENQ-\d+-(\d+)$'))[1]::int) from public.enquiries)),
  ('DSP', (select max((regexp_match(id, '^DSP-\d+-(\d+)$'))[1]::int) from public.dispatch_entries)),
  ('TKT', (select max((regexp_match(id, '^TKT-\d+-(\d+)$'))[1]::int) from public.tickets))
) v(s, n)
on conflict (series) do nothing;

insert into public.id_counters (series, last_no)
select 'SAM-' || substring(sample_no from '^SAM-(\d{4})-'), max(substring(sample_no from '(\d+)$')::int)
from public.samples where sample_no ~ '^SAM-\d{4}-\d+$' group by 1
on conflict (series) do nothing;

-- DO numbers: highest saved, never below the hand-typed start (NewStockOutward DO_NUMBER_START − 1).
insert into public.id_counters (series, last_no)
select 'DO-' || p, greatest(coalesce(n, 0), coalesce(st, 0)) from (
  select p, max(n) n, max(st) st from (
    select (regexp_match(do_number, '^([A-Z])-(\d{4})$'))[1] p, (regexp_match(do_number, '^([A-Z])-(\d{4})$'))[2]::int n, null::int st
      from public.stock_movements where type = 'outward' and do_number ~ '^[A-Z]-\d{4}$'
    union all select * from (values ('B', null::int, 809), ('S', null::int, 11), ('R', null::int, 69), ('H', null::int, 178), ('W', null::int, 0)) s(p, n, st)
  ) x group by p
) y
on conflict (series) do nothing;

-- Claims number p_no for p_series. Returns true if it is above the counter (counter
-- moves up to it), false if it was already handed out. Row lock = one at a time.
create or replace function public._claim_number(p_series text, p_no int)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_ok int;
begin
  insert into id_counters as c (series, last_no, updated_at) values (p_series, p_no, now())
  on conflict (series) do update set last_no = excluded.last_no, updated_at = now()
    where c.last_no < excluded.last_no
  returning 1 into v_ok;
  return v_ok is not null;
end $$;
revoke all on function public._claim_number(text, int) from public, anon, authenticated;

-- Trigger for orders / quotes / enquiries / dispatch_entries / tickets.
-- TG_ARGV[0] = prefix (ORD …). Refusal message names <table>_pkey so the app retries.
create or replace function public.claim_record_number()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_prefix text := TG_ARGV[0]; v_m text[];
begin
  v_m := regexp_match(new.id, '^' || v_prefix || '-\d+-(\d+)$');
  if v_m is null then return new; end if;
  if not _claim_number(v_prefix, v_m[1]::int) then
    raise exception using errcode = '23505',
      message = format('duplicate key value violates unique constraint "%s_pkey"', TG_TABLE_NAME),
      detail = format('Number %s was already given out (numbers are never reused). Next free: %s-…-%s.',
        new.id, v_prefix, (select last_no + 1 from id_counters where series = v_prefix));
  end if;
  return new;
end $$;

drop trigger if exists trg_claim_number on public.orders;
create trigger trg_claim_number before insert on public.orders for each row execute function public.claim_record_number('ORD');
drop trigger if exists trg_claim_number on public.quotes;
create trigger trg_claim_number before insert on public.quotes for each row execute function public.claim_record_number('HTP');
drop trigger if exists trg_claim_number on public.enquiries;
create trigger trg_claim_number before insert on public.enquiries for each row execute function public.claim_record_number('ENQ');
drop trigger if exists trg_claim_number on public.dispatch_entries;
create trigger trg_claim_number before insert on public.dispatch_entries for each row execute function public.claim_record_number('DSP');
drop trigger if exists trg_claim_number on public.tickets;
create trigger trg_claim_number before insert on public.tickets for each row execute function public.claim_record_number('TKT');

-- DO numbers: the first line of a NEW DO number claims it. Later lines of the same DO
-- (multi-line save, or lines added by an edit) find the number already there and pass.
create or replace function public.claim_do_number()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_m text[];
begin
  if new.type is distinct from 'outward' then return new; end if;
  v_m := regexp_match(coalesce(new.do_number, ''), '^([A-Z])-(\d{4})$');
  if v_m is null then return new; end if;
  if exists (select 1 from stock_movements where type = 'outward' and do_number = new.do_number) then return new; end if;
  if not _claim_number('DO-' || v_m[1], v_m[2]::int) then
    raise exception using errcode = '23505',
      message = 'duplicate key value violates unique constraint "stock_movements_do_number_line_unique"',
      detail = format('DO number %s was already given out (numbers are never reused).', new.do_number);
  end if;
  return new;
end $$;
drop trigger if exists trg_claim_do_number on public.stock_movements;
create trigger trg_claim_do_number before insert on public.stock_movements for each row execute function public.claim_do_number();

-- Samples: the trigger hands out the next number from the counter (atomic).
create or replace function public.set_sample_no()
returns trigger language plpgsql security definer set search_path = public as $$
declare y int := extract(year from coalesce(new.created_at, now())); n int;
begin
  if new.sample_no is null then
    insert into id_counters as c (series, last_no, updated_at) values ('SAM-' || y, 1, now())
    on conflict (series) do update set last_no = c.last_no + 1, updated_at = now()
    returning last_no into n;
    new.sample_no := 'SAM-' || y || '-' || lpad(n::text, 4, '0');
  end if;
  return new;
end $$;

-- Order deleted → its DOs no longer point at it (a reused or new order never picks them up).
create or replace function public.unlink_dos_on_order_delete()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_dos jsonb;
begin
  with u as (
    update stock_movements set order_id = null, dispatch_round = null
    where order_id = old.id
    returning id, do_number, do_line_no, dispatch_round
  ) select jsonb_agg(jsonb_build_object('id', id, 'do_number', do_number, 'do_line_no', do_line_no) order by do_number, do_line_no) into v_dos from u;
  if v_dos is not null then
    insert into activity_log (actor_email, module, record_id, record_label, action, changes)
    values ((select auth.jwt()) ->> 'email', 'stock_movements', old.id,
      format('Order %s deleted · DO %s unlinked from the order', old.id,
        (select string_agg(distinct x ->> 'do_number', ', ') from jsonb_array_elements(v_dos) x)),
      'update',
      jsonb_build_object('order_id', jsonb_build_object('old', old.id, 'new', null),
                         'dos', jsonb_build_object('old', v_dos, 'new', null)));
  end if;
  return old;
end $$;
drop trigger if exists trg_unlink_dos_on_order_delete on public.orders;
create trigger trg_unlink_dos_on_order_delete before delete on public.orders
  for each row execute function public.unlink_dos_on_order_delete();
