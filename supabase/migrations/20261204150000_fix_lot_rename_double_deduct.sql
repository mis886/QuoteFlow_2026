-- Fix: editing lot numbers double-deducted stock (2026-12-04, lot 261016 / DOs B-0901, B-0902).
--
-- How it happened:
--   1. An Inward entry's Lot No was edited (261019 → 261016). The edit page renamed the
--      stock_lots row (whose barrels already had the two DOs taken off) but left the DOs
--      pointing at the OLD lot number, which no longer existed.
--   2. Each DO was then edited to lot 261016. save_outward_do tried to put the DO's barrels
--      back on its old lot, got LOT_NOT_FOUND and SILENTLY skipped it, then took the barrels
--      off 261016 a second time. 2 × 20 bags were deducted twice (120 instead of 160).
--
-- Fix (stock always = inward barrels − sum of outward barrels for the lot):
--   A. rename_inward_lot(): an Inward's Lot No change moves the stock_lots row, the inward
--      entry AND every DO that took stock from that lot to the new number, in one transaction.
--      It refuses to rename onto a Lot No that already exists (that would silently merge two
--      lots) and refuses when other Inward entries share the lot.
--   B. save_outward_do(): if a DO's old lot can't be found to put its barrels back, the edit now
--      stops with a clear message instead of silently skipping and deducting again.

create or replace function public.rename_inward_lot(p_movement_id uuid, p_new_lot text, p_actor text default null)
returns jsonb
language plpgsql
set search_path to 'public'
as $function$
declare
  m stock_movements%rowtype;
  v_old text;
  v_new text := trim(coalesce(p_new_lot, ''));
  v_rows int;
  v_lot_id uuid;
  v_moved int := 0;
begin
  select * into m from stock_movements where id = p_movement_id for update;
  if not found then raise exception 'Inward entry not found (%)', p_movement_id; end if;
  if m.type is distinct from 'inward' then raise exception 'Not an Inward entry.'; end if;
  v_old := trim(coalesce(m.wh_lot_no, ''));
  if v_new = '' then raise exception 'Lot No missing.'; end if;
  if lower(v_old) = lower(v_new) then
    return jsonb_build_object('renamed', false);
  end if;

  if exists (select 1 from stock_lots where lower(trim(wh_lot_no)) = lower(v_new)) then
    raise exception 'Lot % already exists in the Stock Register. Pick a different Lot No — renaming can''t merge two lots.', v_new;
  end if;
  if exists (select 1 from stock_movements
             where type = 'inward' and id <> p_movement_id and lower(trim(coalesce(wh_lot_no, ''))) = lower(v_old)) then
    raise exception 'Lot % has other Inward entries too, so its Lot No can''t be changed from this one entry. Ask MIS.', v_old;
  end if;

  select count(*) into v_rows from stock_lots where lower(trim(wh_lot_no)) = lower(v_old);
  if v_rows > 1 then
    raise exception 'Lot % is in the Stock Register more than once. Ask MIS to fix it before changing the Lot No.', v_old;
  end if;

  if v_rows = 1 then
    update stock_lots set wh_lot_no = v_new, updated_at = now(), updated_by = p_actor
      where lower(trim(wh_lot_no)) = lower(v_old)
      returning id into v_lot_id;
    -- The DOs that took stock from this lot follow it, so their barrels stay counted
    -- exactly once (Wada DOs never take stock and are left alone).
    update stock_movements set wh_lot_no = v_new
      where type = 'outward' and lower(trim(coalesce(warehouse, ''))) <> 'wada'
        and lower(trim(coalesce(wh_lot_no, ''))) = lower(v_old);
    get diagnostics v_moved = row_count;
  end if;

  update stock_movements set wh_lot_no = v_new, updated_at = now(), updated_by = p_actor
    where id = p_movement_id;

  return jsonb_build_object('renamed', true, 'old', v_old, 'new', v_new, 'lot_id', v_lot_id, 'dos_moved', v_moved);
end;
$function$;

revoke all on function public.rename_inward_lot(uuid, text, text) from public, anon;
grant execute on function public.rename_inward_lot(uuid, text, text) to authenticated;

-- save_outward_do: unchanged except the put-back of an edited DO's old lines (marked B).
create or replace function public.save_outward_do(p_movement_id uuid, p_header jsonb, p_lines jsonb, p_actor text default null::text)
 returns jsonb
 language plpgsql
 set search_path to 'public'
as $function$
declare
  v_first stock_movements%rowtype;
  v_is_edit boolean := p_movement_id is not null;
  v_do_number text;
  v_warehouse text := trim(coalesce(p_header ->> 'warehouse', ''));
  v_is_wada boolean := lower(trim(coalesce(p_header ->> 'warehouse', ''))) = 'wada';
  v_col text;
  v_old jsonb := '[]'::jsonb;
  v_new jsonb := '[]'::jsonb;
  v_ids uuid[] := '{}';
  v_n int;
  v_i int;
  v_line jsonb;
  v_lot text;
  v_barrels numeric;
  v_packing numeric;
  v_qty numeric;
  v_id uuid;
  v_old_col text;
  v_old_barrels numeric;
  r stock_movements%rowtype;
begin
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'A DO needs at least one product line.';
  end if;
  v_n := jsonb_array_length(p_lines);

  v_col := case lower(v_warehouse)
    when 'hariom' then 'qty_hariom' when 'reliable' then 'qty_reliable'
    when 'swastik' then 'qty_swastik' when 'balaji' then 'qty_balaji' end;
  -- Wada: no stock column, and none needed (no stock is ever changed).
  if v_col is null and not v_is_wada then
    raise exception 'UNKNOWN_WAREHOUSE: % is not a stock warehouse', coalesce(nullif(v_warehouse, ''), '(none)');
  end if;

  if (select count(distinct lower(trim(l ->> 'wh_lot_no'))) from jsonb_array_elements(p_lines) l) < v_n then
    raise exception 'The same lot is on two lines of this DO.';
  end if;

  if v_is_edit then
    select * into v_first from stock_movements where id = p_movement_id for update;
    if not found then raise exception 'DO not found (%)', p_movement_id; end if;
    if v_first.type is distinct from 'outward' then raise exception 'Not an Outward (DO) entry'; end if;
    -- A Wada DO stays Wada; a stock DO never becomes Wada.
    if (lower(trim(coalesce(v_first.warehouse, ''))) = 'wada') is distinct from v_is_wada then
      raise exception 'WAREHOUSE_SWITCH: DO % cannot be moved between Wada and a stock warehouse. Make a new DO instead.', coalesce(v_first.do_number, v_first.id::text);
    end if;
    v_do_number := v_first.do_number;

    for r in select * from stock_movements
      where type = 'outward' and (id = p_movement_id or (v_do_number is not null and do_number = v_do_number))
      order by do_line_no, created_at, id for update loop
      v_old := v_old || jsonb_build_array(to_jsonb(r));
      v_old_col := case lower(trim(coalesce(r.warehouse, '')))
        when 'hariom' then 'qty_hariom' when 'reliable' then 'qty_reliable'
        when 'swastik' then 'qty_swastik' when 'balaji' then 'qty_balaji' end;
      v_old_barrels := case when trim(coalesce(r.num_articles, '')) ~ '^-?[0-9]+(\.[0-9]+)?$'
        then trim(r.num_articles)::numeric else 0 end;
      -- (A Wada line has no stock column, so nothing is put back for it.)
      if v_old_col is not null and trim(coalesce(r.wh_lot_no, '')) <> ''
         and (v_old_barrels <> 0 or coalesce(r.total_qty, 0) <> 0) then
        begin
          perform adjust_lot_stock(r.wh_lot_no, v_old_col, v_old_barrels, coalesce(r.total_qty, 0), p_actor);
        exception when others then
          -- B (2026-12-04): this used to IGNORE LOT_NOT_FOUND and carry on, so the barrels
          -- were never put back but were taken off the new lot again (double deduction).
          -- Now the whole edit stops; nothing is changed.
          if sqlerrm like 'LOT_NOT_FOUND%' then
            raise exception 'Line % (Lot %) — LOT_NOT_FOUND: lot % is no longer in the Stock Register, so this DO''s % barrels can''t be put back — nothing was changed. Ask MIS to correct the lot first',
              r.do_line_no, r.wh_lot_no, r.wh_lot_no, v_old_barrels;
          end if;
          raise exception 'Line % (Lot %) — %', r.do_line_no, r.wh_lot_no, sqlerrm;
        end;
      end if;
    end loop;
  else
    v_do_number := nullif(trim(coalesce(p_header ->> 'do_number', '')), '');
    if v_do_number is null then raise exception 'DO Number missing.'; end if;
  end if;

  for v_i in 1 .. v_n loop
    v_line := p_lines -> (v_i - 1);
    v_lot := trim(coalesce(v_line ->> 'wh_lot_no', ''));
    if v_lot = '' then raise exception 'Line %: Lot No missing.', v_i; end if;
    if v_is_wada and trim(coalesce(v_line ->> 'product_name', '')) = '' then
      raise exception 'Line % (Lot %): Product Name missing.', v_i, v_lot;
    end if;
    if v_is_wada and trim(coalesce(v_line ->> 'billing_name', '')) = '' then
      raise exception 'Line % (Lot %): Billing Name missing.', v_i, v_lot;
    end if;
    v_barrels := case when trim(coalesce(v_line ->> 'num_articles', '')) ~ '^[0-9]+(\.[0-9]+)?$'
      then trim(v_line ->> 'num_articles')::numeric end;
    if v_barrels is null or v_barrels <= 0 then raise exception 'Line % (Lot %): No of Barrels missing.', v_i, v_lot; end if;
    v_packing := case when trim(coalesce(v_line ->> 'packing', '')) ~ '^[0-9]+(\.[0-9]+)?$'
      then trim(v_line ->> 'packing')::numeric end;
    if v_packing is null then raise exception 'Line % (Lot %): Packing missing.', v_i, v_lot; end if;
    v_qty := v_barrels * v_packing;

    -- Wada: no stock is taken (its lots are not in stock_lots).
    if not v_is_wada then
      begin
        perform adjust_lot_stock(v_lot, v_col, -v_barrels, -v_qty, p_actor);
      exception when others then
        raise exception 'Line % (Lot %) — %', v_i, v_lot, sqlerrm;
      end;
    end if;

    v_id := null;
    if v_is_edit then
      select id into v_id from stock_movements
        where type = 'outward' and (id = p_movement_id or (v_do_number is not null and do_number = v_do_number))
          and do_line_no = v_i
        order by created_at, id limit 1;
    end if;

    if v_id is not null then
      update stock_movements set
        warehouse = v_warehouse,
        wh_lot_no = v_lot,
        product_name = coalesce(v_line ->> 'product_name', ''),
        product_code = case when v_is_wada then nullif(trim(coalesce(v_line ->> 'product_code', '')), '') end,
        billing_name = nullif(trim(coalesce(v_line ->> 'billing_name', '')), ''),
        inward_date = nullif(v_line ->> 'inward_date', '')::date,
        num_articles = trim(v_line ->> 'num_articles'),
        packing = v_packing,
        weight_type = nullif(v_line ->> 'weight_type', ''),
        packaging_type = nullif(v_line ->> 'packaging_type', ''),
        total_qty = v_qty,
        order_line_seq = nullif(v_line ->> 'order_line_seq', '')::int,
        do_date = nullif(p_header ->> 'do_date', '')::date,
        party_name = nullif(p_header ->> 'party_name', ''),
        other_party = nullif(p_header ->> 'other_party', ''),
        transporter = nullif(p_header ->> 'transporter', ''),
        other_transporter = nullif(p_header ->> 'other_transporter', ''),
        fulfilment_type = nullif(p_header ->> 'fulfilment_type', ''),
        note = nullif(p_header ->> 'note', ''),
        updated_at = now(),
        updated_by = p_actor
      where id = v_id;
    else
      insert into stock_movements (
        type, warehouse, do_number, do_line_no, wh_lot_no, product_name, product_code, billing_name, inward_date,
        num_articles, packing, weight_type, packaging_type, total_qty, order_line_seq,
        do_date, party_name, other_party, transporter, other_transporter, fulfilment_type, note,
        order_id, dispatch_round, email_sent_at, created_by, updated_at, updated_by
      ) values (
        'outward', v_warehouse, v_do_number, v_i, v_lot, coalesce(v_line ->> 'product_name', ''),
        case when v_is_wada then nullif(trim(coalesce(v_line ->> 'product_code', '')), '') end,
        nullif(trim(coalesce(v_line ->> 'billing_name', '')), ''), nullif(v_line ->> 'inward_date', '')::date,
        trim(v_line ->> 'num_articles'), v_packing, nullif(v_line ->> 'weight_type', ''), nullif(v_line ->> 'packaging_type', ''),
        v_qty, nullif(v_line ->> 'order_line_seq', '')::int,
        nullif(p_header ->> 'do_date', '')::date, nullif(p_header ->> 'party_name', ''), nullif(p_header ->> 'other_party', ''),
        nullif(p_header ->> 'transporter', ''), nullif(p_header ->> 'other_transporter', ''),
        nullif(p_header ->> 'fulfilment_type', ''), nullif(p_header ->> 'note', ''),
        case when v_is_edit then v_first.order_id else nullif(p_header ->> 'order_id', '') end,
        case when v_is_edit then v_first.dispatch_round else nullif(p_header ->> 'dispatch_round', '')::int end,
        case when v_is_edit then v_first.email_sent_at end,
        case when v_is_edit then v_first.created_by else p_actor end,
        case when v_is_edit then now() end,
        case when v_is_edit then p_actor end
      ) returning id into v_id;
    end if;
    v_ids := v_ids || v_id;
  end loop;

  if v_is_edit then
    delete from stock_movements
      where type = 'outward' and (id = p_movement_id or (v_do_number is not null and do_number = v_do_number))
        and not (id = any (v_ids));
  end if;

  select coalesce(jsonb_agg(to_jsonb(m) order by m.do_line_no), '[]'::jsonb) into v_new
    from stock_movements m where m.id = any (v_ids);

  return jsonb_build_object('do_number', v_do_number, 'ids', to_jsonb(v_ids), 'before', v_old, 'after', v_new);
end;
$function$;
