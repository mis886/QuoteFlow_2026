-- 2026-12-17: TEST DATA — one ZZ TEST CUSTOMER order, already sent to Dispatch,
-- so the Dispatch board can be tested/trained without a real party.
--
-- IDs use "TEST" instead of a year+number (ORD-TEST-0001 / SO-TEST-0001), so the
-- app's next-number logic (generateId: <PREFIX>-<digits>-<digits>) ignores them and
-- no real ORD / SO number is used up.
--
-- Order: Alpha Pinene 95% -ve 24 · 2 barrels x 175 kg · Rs 615/kg · GST 18%
--        Delivery · TEST TRANSPORT · terms copied from the test customer (100% Advance).
-- dispatch_snapshot = what ORDER PENDING FOR DISPATCH saves (camelCase order view).
-- No dispatch_steps rows: the board writes them when its buttons are clicked.
--
-- Safe to run twice: does nothing if ORD-TEST-0001 already exists.
-- To remove later: delete from public.orders where id = 'ORD-TEST-0001'
--   (and its dispatch_entries / dispatch_steps / stock_movements rows, if any were made).

do $$
declare
  v_items jsonb := jsonb_build_array(jsonb_build_object(
    'seq', 1, 'desc', 'Alpha Pinene 95% -ve 24', 'productDetail', '', 'billingName', 'Alpha Pinene',
    'hsn', '29021900', 'qty', 2, 'packing', '175', 'packingType', 'NEW HDPE 8.2 KG HTPL PRINTED',
    'uom', 'pcs', 'unitPrice', 615, 'agreedRate', 615, 'priceBasis', 'Per kg', 'gst', 18,
    'total', 215250, 'mat', '', 'drwg', ''));
  v_value numeric := 253995;   -- 215250 + 18% GST (38745)
  v_now timestamptz := now();
begin
  if exists (select 1 from public.orders where id = 'ORD-TEST-0001') then
    raise notice 'ORD-TEST-0001 already exists — nothing to do';
    return;
  end if;

  insert into public.orders (
    id, cust, customer_id, status, po_no, po_date, dlv_date, value, items,
    site_id, contact_id, contact, contact_phone, email, shipping_address,
    inco, curr, pay, customer_tier, insurance, adjustments, attachments, received_amount,
    company_unit_id, bank_account_id, doer, fulfillment_type, transporter, remark,
    dispatch_finalized, so_number, sent_to_dispatch_at, created_at, updated_at, dispatch_snapshot)
  values (
    'ORD-TEST-0001', 'ZZ TEST CUSTOMER', 'CUST-TEST-001', 'Order Confirmed', 'TEST-PO', (v_now at time zone 'Asia/Kolkata')::date,
    ((v_now at time zone 'Asia/Kolkata')::date + 2), v_value, v_items,
    'S1', 'C1', 'MIS Test', '+910000000000', 'mis@himalayaterpene.com',
    'Test Address, Himalaya Terpenes, Mumbai, Maharashtra, 400001',
    'EXW', 'INR', '100% Advance', 'Bronze', 0, '[]'::jsonb, '[]'::jsonb, 0,
    'unit-1781522351731', 'bank-1781680337150', 'MIS Coordinator', 'delivery', 'TEST TRANSPORT',
    'TEST ORDER — not a real order (ZZ TEST CUSTOMER)',
    false, 'SO-TEST-0001', v_now, v_now, v_now,
    jsonb_build_object(
      'id', 'ORD-TEST-0001', 'cust', 'ZZ TEST CUSTOMER', 'customerId', 'CUST-TEST-001', 'status', 'Order Confirmed',
      'poNo', 'TEST-PO', 'poDate', to_char(v_now at time zone 'Asia/Kolkata', 'YYYY-MM-DD'),
      'dlvDate', to_char((v_now at time zone 'Asia/Kolkata') + interval '2 days', 'YYYY-MM-DD'),
      'value', v_value, 'items', v_items, 'siteId', 'S1', 'contactId', 'C1', 'contact', 'MIS Test',
      'phone', '+910000000000', 'email', 'mis@himalayaterpene.com',
      'shipToAddress', 'Test Address, Himalaya Terpenes, Mumbai, Maharashtra, 400001',
      'inco', 'EXW', 'curr', 'INR', 'pay', '100% Advance', 'terms', null, 'customerTier', 'Bronze',
      'insurance', 0, 'adjustments', '[]'::jsonb, 'attachments', '[]'::jsonb, 'receivedAmount', 0,
      'unitId', 'unit-1781522351731', 'bankAccountId', 'bank-1781680337150', 'doer', 'MIS Coordinator',
      'fulfillmentType', 'delivery', 'transporter', 'TEST TRANSPORT',
      'remark', 'TEST ORDER — not a real order (ZZ TEST CUSTOMER)', 'managementNotes', null,
      'authorizedPerson', null, 'enqRef', null, 'quoteRef', null,
      'so_number', null, 'sent_to_dispatch_at', null,
      'created_at', v_now, 'updated_at', v_now));

  insert into public.activity_log (actor_email, actor_name, module, record_id, record_label, action, changes)
  values (null, 'Data fix (migration)', 'orders', 'ORD-TEST-0001',
          'TEST order created for ZZ TEST CUSTOMER and sent to Dispatch (SO-TEST-0001)', 'insert', '{}'::jsonb);
end $$;
