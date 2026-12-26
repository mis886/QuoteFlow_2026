-- 2026-12-26 (user): Bhiwandi Inward form — "Product received from": Party or Wada Factory.
-- Wada Factory → the form hides Party Name and saves party_name = 'Wada Factory' (the party_name check stays).
-- Wada Factory → the app skips the "Sample sent to factory" step (worked out from this column; no step rows).
-- Existing inwards get 'party' (the default). No other data changes.

-- 1. The column.
alter table public.bhiwandi_inward
  add column if not exists received_from text not null default 'party';
alter table public.bhiwandi_inward drop constraint if exists bhiwandi_inward_received_from_check;
alter table public.bhiwandi_inward
  add constraint bhiwandi_inward_received_from_check check (received_from in ('party', 'wada_factory'));

-- 2. save_bhiwandi_inward (create + edit in one transaction) also writes received_from.
create or replace function public.save_bhiwandi_inward(p_id uuid, p_create boolean, p_entry jsonb, p_lines jsonb)
 returns jsonb
 language plpgsql
 set search_path to 'public'
as $function$
declare
  v_row bhiwandi_inward;
  l jsonb;
  i int := 0;
begin
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'An inward needs at least one product.' using errcode = '23514';
  end if;

  if p_create then
    insert into bhiwandi_inward (id, inward_no, warehouse, received_from, party_name, invoice_no, invoice_date, eway_bill_file, invoice_file,
                                 sticker_photo, barrel_photo, coa_file, vehicle_number, remark, created_by)
    values (p_id, 'NEW', p_entry->>'warehouse', coalesce(nullif(p_entry->>'received_from', ''), 'party'), p_entry->>'party_name',
            p_entry->>'invoice_no', (p_entry->>'invoice_date')::date,
            p_entry->>'eway_bill_file', p_entry->>'invoice_file', p_entry->>'sticker_photo', p_entry->>'barrel_photo',
            nullif(p_entry->>'coa_file', ''), nullif(p_entry->>'vehicle_number', ''), nullif(p_entry->>'remark', ''), p_entry->>'created_by')
    returning * into v_row;
  else
    update bhiwandi_inward set
      warehouse      = p_entry->>'warehouse',
      received_from  = coalesce(nullif(p_entry->>'received_from', ''), received_from),
      party_name     = p_entry->>'party_name',
      invoice_no     = p_entry->>'invoice_no',
      invoice_date   = (p_entry->>'invoice_date')::date,
      eway_bill_file = coalesce(p_entry->>'eway_bill_file', eway_bill_file),
      invoice_file   = coalesce(p_entry->>'invoice_file', invoice_file),
      sticker_photo  = coalesce(p_entry->>'sticker_photo', sticker_photo),
      barrel_photo   = coalesce(p_entry->>'barrel_photo', barrel_photo),
      coa_file       = coalesce(p_entry->>'coa_file', coa_file),
      vehicle_number = nullif(p_entry->>'vehicle_number', ''),
      remark         = nullif(p_entry->>'remark', ''),
      updated_at     = now(),
      updated_by     = p_entry->>'updated_by'
    where id = p_id and deleted_at is null
    returning * into v_row;
    if v_row.id is null then
      raise exception 'This inward was not found or was deleted.' using errcode = 'P0002';
    end if;
    delete from bhiwandi_inward_lines where inward_id = p_id;
  end if;

  for l in select * from jsonb_array_elements(p_lines) loop
    i := i + 1;
    insert into bhiwandi_inward_lines (inward_id, seq, material_name, quantity, packing, packing_type, total_qty, mou)
    values (p_id, i, btrim(l->>'material_name'), (l->>'quantity')::numeric, btrim(l->>'packing'), btrim(l->>'packing_type'),
            (l->>'total_qty')::numeric, btrim(l->>'mou'));
  end loop;

  return to_jsonb(v_row);
end $function$;

-- 3. Edit lock: received_from is one of the form fields the guard locks once the lot step (step_no 3) is done.
do $mig$
declare d text;
begin
  d := pg_get_functiondef('public.bhiwandi_inward_guard()'::regprocedure);
  if position('new.coa_file, new.vehicle_number, new.remark)' in d) = 0
     or position('old.coa_file, old.vehicle_number, old.remark)' in d) = 0 then
    raise exception 'bhiwandi_inward_guard: expected edit-lock field list not found';
  end if;
  d := replace(d, 'new.coa_file, new.vehicle_number, new.remark)', 'new.coa_file, new.vehicle_number, new.remark, new.received_from)');
  d := replace(d, 'old.coa_file, old.vehicle_number, old.remark)', 'old.coa_file, old.vehicle_number, old.remark, old.received_from)');
  execute d;
end
$mig$;
