-- 2026-12-21: Fulfilment Type "Portal" renamed to "Porter" (user). Name only —
-- behaviour is unchanged (works like Delivery everywhere). "Supplier Portal"
-- (the dispatch document) is a different thing and is NOT touched.
--   Order / Dispatch entry code: 'portal' → 'porter'
--   DO (stock_movements.fulfilment_type) label: 'Portal' → 'Porter'
-- customers.fulfilment_type never had Portal; Bhiwandi (godown_steps) stores no
-- type (it reads the DO). Counts before: orders 0, dispatch_entries 0,
-- stock_movements 2 (DO B-0956 lines 1–2).

-- ── Part A (applied BEFORE the code push, 2026-12-21) ──────────────────────
create table if not exists public.backup_fulfilment_portal_20261221 as
  select 'stock_movements'::text as tbl, id::text as row_id, fulfilment_type as old_value, now() as backed_up_at
    from public.stock_movements where fulfilment_type = 'Portal'
  union all
  select 'orders', id, fulfillment_type, now() from public.orders where fulfillment_type = 'portal'
  union all
  select 'dispatch_entries', id, fulfillment_type, now() from public.dispatch_entries where fulfillment_type = 'portal';
alter table public.backup_fulfilment_portal_20261221 enable row level security;
revoke all on public.backup_fulfilment_portal_20261221 from anon, authenticated;

-- Both values allowed while the old app may still be open.
alter table public.orders drop constraint if exists orders_fulfillment_type_check;
alter table public.orders add constraint orders_fulfillment_type_check
  check (fulfillment_type = any (array['self_pickup','delivery','portal','porter','direct_transporter','warehouse_transfer']));
alter table public.dispatch_entries drop constraint if exists dispatch_entries_fulfillment_type_check;
alter table public.dispatch_entries add constraint dispatch_entries_fulfillment_type_check
  check (fulfillment_type = any (array['self_pickup','delivery','portal','porter','direct_transporter','warehouse_transfer']));

update public.stock_movements set fulfilment_type = 'Porter' where fulfilment_type = 'Portal';
update public.orders set fulfillment_type = 'porter' where fulfillment_type = 'portal';
update public.dispatch_entries set fulfillment_type = 'porter' where fulfillment_type = 'portal';

-- ── Part B (applied AFTER Cloudflare deployed the code) ─────────────────────
-- Catch anything the old app saved in between, then drop 'portal'.
-- APPLIED 2026-12-21 ~12:30 IST after the ae37c37 build (06:59 UTC): nothing new
-- was saved as Portal in between; CHECKs now allow 'porter' only. Do not re-run.
-- update public.stock_movements set fulfilment_type = 'Porter' where fulfilment_type = 'Portal';
-- update public.orders set fulfillment_type = 'porter' where fulfillment_type = 'portal';
-- update public.dispatch_entries set fulfillment_type = 'porter' where fulfillment_type = 'portal';
-- alter table public.orders drop constraint orders_fulfillment_type_check;
-- alter table public.orders add constraint orders_fulfillment_type_check
--   check (fulfillment_type = any (array['self_pickup','delivery','porter','direct_transporter','warehouse_transfer']));
-- alter table public.dispatch_entries drop constraint dispatch_entries_fulfillment_type_check;
-- alter table public.dispatch_entries add constraint dispatch_entries_fulfillment_type_check
--   check (fulfillment_type = any (array['self_pickup','delivery','porter','direct_transporter','warehouse_transfer']));
