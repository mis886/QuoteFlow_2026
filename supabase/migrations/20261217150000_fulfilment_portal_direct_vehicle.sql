-- 2026-12-17: Fulfilment Type "Portal" (new, works like Delivery) and
-- "Direct Transporter" renamed on screen to "Direct Vehicle".
-- Order / Dispatch keep the code 'direct_transporter'; only the DO label changes.

-- Part A (already applied before deploy): allow 'portal'.
alter table public.orders drop constraint if exists orders_fulfillment_type_check;
alter table public.orders add constraint orders_fulfillment_type_check
  check (fulfillment_type = any (array['self_pickup','delivery','portal','direct_transporter','warehouse_transfer']));
alter table public.dispatch_entries drop constraint if exists dispatch_entries_fulfillment_type_check;
alter table public.dispatch_entries add constraint dispatch_entries_fulfillment_type_check
  check (fulfillment_type = any (array['self_pickup','delivery','portal','direct_transporter','warehouse_transfer']));

-- Part B (run right after deploy): rename saved DO labels.
update public.stock_movements set fulfilment_type = 'Direct Vehicle'
 where fulfilment_type = 'Direct Transporter';
