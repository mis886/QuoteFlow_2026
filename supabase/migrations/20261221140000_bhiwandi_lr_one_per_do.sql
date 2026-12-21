-- 2026-12-21: ONE DO = ONE Bhiwandi LR in Dispatch.
-- Before: append_dispatch_entry_lr only ever added (skipping the same url), so a
-- Bhiwandi re-upload (Undo Step 13 + upload again → a new url) showed BOTH LRs on
-- the dispatch entry (DSP-2026-1011 / B-0952).
--
-- put_bhiwandi_lr(entry, item): in one locked UPDATE, takes off every
--   source='bhiwandi' item of the same do_number and adds the new item. Hand-
--   uploaded LRs (no source) and other DOs' Bhiwandi LRs are never touched.
--   Returns {changed, replaced: [old items]}. Same url already there → changed=false.
-- remove_bhiwandi_lr(entry, do_number): takes that DO's Bhiwandi items off (Undo
--   of Bhiwandi Step 13). If lr_files (and the old lr_url) are then EMPTY:
--     · Step 11 not done (no 'done'/'skipped' row, no email_sent_at) and the round
--       is not Direct Delivery → the entry's Step 10 'done' row is deleted (Step 10
--       back to pending), step10_reverted=true.
--     · Step 11 done → no step changes, after_docs_sent=true (the page warns).
--   Returns {removed: [items], empty, step10_reverted, step10_row, after_docs_sent}.
-- Files are never deleted from storage. SECURITY INVOKER: RLS applies as usual.
-- updated_at / updated_by are left alone (as in append_dispatch_entry_lr).

create or replace function public.put_bhiwandi_lr(p_entry_id text, p_item jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  cur jsonb;
  old_items jsonb;
  keep jsonb;
begin
  if p_item is null or coalesce(p_item ->> 'url', '') = '' then
    raise exception 'LR item needs a url';
  end if;
  if coalesce(p_item ->> 'do_number', '') = '' then
    raise exception 'Bhiwandi LR item needs a do_number';
  end if;
  p_item := p_item || jsonb_build_object('source', 'bhiwandi');
  select case when jsonb_typeof(lr_files) = 'array' then lr_files else '[]'::jsonb end
    into cur from public.dispatch_entries where id = p_entry_id for update;
  if not found then
    return jsonb_build_object('changed', false, 'replaced', '[]'::jsonb, 'missing', true);
  end if;
  -- Already the DO's only Bhiwandi LR → nothing to do.
  if (select count(*) from jsonb_array_elements(cur) x
       where x ->> 'source' = 'bhiwandi' and x ->> 'do_number' = p_item ->> 'do_number') = 1
     and exists (select 1 from jsonb_array_elements(cur) x
       where x ->> 'source' = 'bhiwandi' and x ->> 'do_number' = p_item ->> 'do_number' and x ->> 'url' = p_item ->> 'url') then
    return jsonb_build_object('changed', false, 'replaced', '[]'::jsonb);
  end if;
  select coalesce(jsonb_agg(x order by o), '[]'::jsonb) into old_items
    from jsonb_array_elements(cur) with ordinality t(x, o)
   where x ->> 'source' = 'bhiwandi' and x ->> 'do_number' = p_item ->> 'do_number';
  select coalesce(jsonb_agg(x order by o), '[]'::jsonb) into keep
    from jsonb_array_elements(cur) with ordinality t(x, o)
   where not coalesce(x ->> 'source' = 'bhiwandi' and x ->> 'do_number' = p_item ->> 'do_number', false);
  update public.dispatch_entries set lr_files = keep || jsonb_build_array(p_item) where id = p_entry_id;
  return jsonb_build_object('changed', true, 'replaced', old_items);
end;
$$;

create or replace function public.remove_bhiwandi_lr(p_entry_id text, p_do_number text)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  cur jsonb;
  e record;
  removed jsonb;
  keep jsonb;
  is_empty boolean;
  s10 record;
  step11_done boolean;
  direct_delivery boolean;
  reverted boolean := false;
  after_sent boolean := false;
begin
  if coalesce(p_do_number, '') = '' then
    raise exception 'DO number needed';
  end if;
  select id, order_id, lr_url, email_sent_at,
         case when jsonb_typeof(lr_files) = 'array' then lr_files else '[]'::jsonb end as files
    into e from public.dispatch_entries where id = p_entry_id for update;
  if not found then
    return jsonb_build_object('removed', '[]'::jsonb, 'missing', true);
  end if;
  cur := e.files;
  select coalesce(jsonb_agg(x order by o), '[]'::jsonb) into removed
    from jsonb_array_elements(cur) with ordinality t(x, o)
   where x ->> 'source' = 'bhiwandi' and x ->> 'do_number' = p_do_number;
  if jsonb_array_length(removed) = 0 then
    return jsonb_build_object('removed', '[]'::jsonb, 'empty', jsonb_array_length(cur) = 0, 'step10_reverted', false, 'after_docs_sent', false);
  end if;
  select coalesce(jsonb_agg(x order by o), '[]'::jsonb) into keep
    from jsonb_array_elements(cur) with ordinality t(x, o)
   where not coalesce(x ->> 'source' = 'bhiwandi' and x ->> 'do_number' = p_do_number, false);
  update public.dispatch_entries set lr_files = keep where id = p_entry_id;

  is_empty := jsonb_array_length(keep) = 0 and coalesce(e.lr_url, '') = '';
  select * into s10 from public.dispatch_steps where entry_id = p_entry_id and step_no = 10 and status = 'done' limit 1;
  if is_empty and s10.id is not null then
    step11_done := e.email_sent_at is not null or exists (
      select 1 from public.dispatch_steps where entry_id = p_entry_id and step_no = 11 and status in ('done', 'skipped'));
    if step11_done then
      after_sent := true;
    else
      direct_delivery := exists (
        select 1 from public.dispatch_steps s
         where s.order_id = s10.order_id and s.round = s10.round and s.step_no = 6 and s.status = 'done'
           and lower(btrim(coalesce(s.remark, ''))) like 'direct delivery%');
      if not direct_delivery then
        delete from public.dispatch_steps where id = s10.id;
        reverted := found;
      end if;
    end if;
  end if;
  return jsonb_build_object(
    'removed', removed, 'empty', is_empty, 'step10_reverted', reverted,
    'step10_row', case when reverted then to_jsonb(s10) else null end,
    'after_docs_sent', after_sent);
end;
$$;

revoke all on function public.put_bhiwandi_lr(text, jsonb) from public, anon;
grant execute on function public.put_bhiwandi_lr(text, jsonb) to authenticated;
revoke all on function public.remove_bhiwandi_lr(text, text) from public, anon;
grant execute on function public.remove_bhiwandi_lr(text, text) to authenticated;
