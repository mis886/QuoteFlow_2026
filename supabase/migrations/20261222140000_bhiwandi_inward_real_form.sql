-- 2026-12-22 (later): Bhiwandi → Inward — the real inward form (replaces the first draft fields).
--
-- New fields: warehouse, party_name, material_name, invoice_no, invoice_date, quantity, packing,
-- packing_type, total_quantity, eway_bill_file, invoice_file, sticker_photo, barrel_photo,
-- coa_file (optional). Files are paths in the public 'dispatch-documents' bucket under
-- bhiwandi-inward/<inward id>/.
-- Dropped (user, 2026-12-22): coming_from, lot_no, transporter, plus inward_date / product_name / qty
-- (replaced by invoice_date / material_name / quantity). The entry's own date = created_at.
--
-- SAFE ONLY ON AN EMPTY TABLE: the block below stops the migration if bhiwandi_inward has any row
-- (checked 0 rows on 2026-12-22 before applying).
--
-- Warehouses: the SAME list as INWARD_WAREHOUSES in src/lib/bhiwandiInwardFlow.ts — change both.

do $$
begin
  if exists (select 1 from public.bhiwandi_inward) or exists (select 1 from public.bhiwandi_inward_steps) then
    raise exception 'bhiwandi_inward is not empty — columns not dropped. Move the data first.';
  end if;
end $$;

alter table public.bhiwandi_inward
  drop column if exists coming_from,
  drop column if exists lot_no,
  drop column if exists transporter,
  drop column if exists inward_date,
  drop column if exists product_name,
  drop column if exists qty;

alter table public.bhiwandi_inward
  add column warehouse      text not null check (warehouse in ('Balaji', 'Swastik', 'Hariom', 'Reliable')),
  add column party_name     text not null check (btrim(party_name) <> ''),
  add column material_name  text not null check (btrim(material_name) <> ''),
  add column invoice_no     text not null check (btrim(invoice_no) <> ''),
  add column invoice_date   date not null,
  add column quantity       numeric not null check (quantity > 0),
  add column packing        text not null check (btrim(packing) <> ''),
  add column packing_type   text not null check (btrim(packing_type) <> ''),
  add column total_quantity numeric not null check (total_quantity > 0),
  add column eway_bill_file text not null check (btrim(eway_bill_file) <> ''),
  add column invoice_file   text not null check (btrim(invoice_file) <> ''),
  add column sticker_photo  text not null check (btrim(sticker_photo) <> ''),
  add column barrel_photo   text not null check (btrim(barrel_photo) <> ''),
  add column coa_file       text;

-- Same rules as before (20261222120000), with the new field list + invoice date not in the future (India time).
create or replace function public.bhiwandi_inward_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  n int;
  v_authed boolean := coalesce(auth.role(), '') = 'authenticated';
  v_fields_changed boolean;
  v_delete_changed boolean;
begin
  if new.vehicle_number is not null then
    new.vehicle_number := nullif(upper(regexp_replace(new.vehicle_number, '\s+', '', 'g')), '');
  end if;
  if v_authed and new.invoice_date > (now() at time zone 'Asia/Kolkata')::date
     and (tg_op = 'INSERT' or new.invoice_date is distinct from old.invoice_date) then
    raise exception 'The invoice date can’t be in the future.' using errcode = '23514';
  end if;

  if tg_op = 'INSERT' then
    if v_authed and not public.is_bhiwandi_inward_actor() then
      raise exception 'Only bhiwandi@, mum@, accounts@, mis@ and shishir@ can add an inward.' using errcode = '42501';
    end if;
    if v_authed and (new.deleted_at is not null or new.deleted_by is not null) then
      raise exception 'A new inward cannot be deleted.' using errcode = '42501';
    end if;
    insert into id_counters as c (series, last_no, updated_at) values ('BHW-IN', 1, now())
    on conflict (series) do update set last_no = c.last_no + 1, updated_at = now()
    returning last_no into n;
    new.inward_no := 'IN-' || case when n < 10000 then lpad(n::text, 4, '0') else n::text end;
    return new;
  end if;

  if new.inward_no is distinct from old.inward_no or new.created_at is distinct from old.created_at or new.created_by is distinct from old.created_by then
    raise exception 'Inward No and created details cannot change.' using errcode = '42501';
  end if;
  if not v_authed then return new; end if;

  v_fields_changed := (new.warehouse, new.party_name, new.material_name, new.invoice_no, new.invoice_date, new.quantity, new.packing,
                       new.packing_type, new.total_quantity, new.eway_bill_file, new.invoice_file, new.sticker_photo, new.barrel_photo,
                       new.coa_file, new.vehicle_number, new.remark)
    is distinct from (old.warehouse, old.party_name, old.material_name, old.invoice_no, old.invoice_date, old.quantity, old.packing,
                      old.packing_type, old.total_quantity, old.eway_bill_file, old.invoice_file, old.sticker_photo, old.barrel_photo,
                      old.coa_file, old.vehicle_number, old.remark);
  v_delete_changed := (new.deleted_at, new.deleted_by, new.deleted_reason) is distinct from (old.deleted_at, old.deleted_by, old.deleted_reason);

  if v_delete_changed and not public.is_ticket_admin() then
    raise exception 'Only admins can delete an inward.' using errcode = '42501';
  end if;
  if v_fields_changed then
    if not public.is_bhiwandi_inward_actor() then
      raise exception 'Only bhiwandi@, mum@, accounts@, mis@ and shishir@ can edit an inward.' using errcode = '42501';
    end if;
    if old.deleted_at is not null then
      raise exception 'Inward % was deleted.', old.inward_no using errcode = '42501';
    end if;
    if exists (select 1 from bhiwandi_inward_steps s where s.inward_id = old.id and s.step_no = 1 and s.status = 'done') then
      raise exception 'Inward % can no longer be edited — Step 1 is done.', old.inward_no using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

notify pgrst, 'reload schema';
