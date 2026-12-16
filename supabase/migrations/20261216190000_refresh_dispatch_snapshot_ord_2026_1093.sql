-- 2026-12-16: ONE-ORDER DATA FIX — ORD-2026-1093 / SO-2026-1006 (Maharashtra Lube Industries).
-- Sent to Dispatch on 2026-12-16 with Gum Rosin Indo NON PHT 9 x 240 + Pine Oil 311 (22%)
-- 5 x 200 (value 635359). Then edited in Orders to 7 x 240 + 1 x 200 (value 361222).
-- Dispatch reads orders.dispatch_snapshot (frozen at send), so it still showed 9 + 5.
-- The DO already made for it (B-0947) is for 7 + 1, i.e. it matches the edited order.
--
-- No code / rule change (order edits still don't change Dispatch). Only this order's
-- dispatch_snapshot is refreshed: `items` and `value` are replaced with the live ones,
-- every other snapshot key and every other orders column stays as it is.
--
-- Safety: stops (changes nothing) if the order has a dispatch entry, and does nothing
-- if the snapshot is no longer the old one (value 635359), so running it twice is harmless.

do $$
declare
  v_snap jsonb;
  v_items jsonb;
  v_value numeric;
  v_n int;
begin
  select dispatch_snapshot::jsonb, items::jsonb, value
    into v_snap, v_items, v_value
    from public.orders where id = 'ORD-2026-1093' for update;
  if not found then raise exception 'ORD-2026-1093 not found'; end if;

  select count(*) into v_n from public.dispatch_entries where order_id = 'ORD-2026-1093';
  if v_n > 0 then raise exception 'ORD-2026-1093 has % dispatch entr(y/ies) — stopping, nothing changed', v_n; end if;

  if v_snap is null or (v_snap ->> 'value')::numeric <> 635359 then
    raise notice 'ORD-2026-1093 snapshot already refreshed (or missing) — nothing to do';
    return;
  end if;

  -- 1. Backup of the whole orders row (before the change).
  create table if not exists backup.so2026_1006_orders_20261216 as
    select * from public.orders where false;
  insert into backup.so2026_1006_orders_20261216 select * from public.orders where id = 'ORD-2026-1093';

  -- 2. Refresh the snapshot: live items + value, everything else unchanged.
  update public.orders
     set dispatch_snapshot = v_snap || jsonb_build_object('items', v_items, 'value', v_value)
   where id = 'ORD-2026-1093';

  -- 3. History Log row.
  insert into public.activity_log (actor_email, actor_name, module, record_id, record_label, action, changes)
  values (null, 'Data fix (migration)', 'orders', 'ORD-2026-1093',
          'Dispatch snapshot refreshed from edited order (ORD-2026-1093)', 'update',
          jsonb_build_object(
            'dispatchSnapshot.items', jsonb_build_object('old', v_snap -> 'items', 'new', v_items),
            'dispatchSnapshot.value', jsonb_build_object('old', v_snap -> 'value', 'new', to_jsonb(v_value))));
end $$;
