-- 2026-12-21 (TKT-2026-034): Cancel Order / Close Balance Order from Dispatch.
--
-- orders.status gets two new values (no CHECK constraint on it — nothing to change):
--   'Order Cancelled' — an order with no dispatch entry, cancelled from Dispatch.
--   'Short Closed'    — a partly dispatched order whose balance was closed, once
--                       every dispatch entry is finished (instead of 'Delivered').
-- Only the app's Dispatch buttons set them (store guard, like Delivered).
--
-- closed_qty: barrels closed per order line, keyed by line seq (the same `seq`
-- as dispatch_snapshot.items), e.g. {"1": 40}. Remaining to dispatch =
-- ordered − dispatched − closed (remainingByLine in src/lib/utils.ts).
--
-- Additive only: no row is changed or deleted, RLS is untouched.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS cancelled_at  timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_by  text,
  ADD COLUMN IF NOT EXISTS cancel_reason text,
  ADD COLUMN IF NOT EXISTS closed_at     timestamptz,
  ADD COLUMN IF NOT EXISTS closed_by     text,
  ADD COLUMN IF NOT EXISTS close_reason  text,
  ADD COLUMN IF NOT EXISTS closed_qty    jsonb;

COMMENT ON COLUMN public.orders.closed_qty IS
  'Close Balance Order (Dispatch): barrels closed per line, keyed by line seq — {"<seq>": qty}. Remaining = ordered − dispatched − closed.';
