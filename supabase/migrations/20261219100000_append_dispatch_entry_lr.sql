-- 2026-12-19: Bhiwandi Step 12 LR → the linked dispatch entry's lr_files.
-- Appends ONE item ({url, name, source, do_number, by, at}) in a single UPDATE,
-- only when no item with the same url is there yet. Being one statement, two
-- appends at the same moment (e.g. two Bhiwandi DOs of one entry) can't
-- overwrite each other. Returns true if the item was added, false if the url
-- was already there (or the entry doesn't exist / isn't visible).
-- SECURITY INVOKER: runs as the logged-in user, so dispatch_entries RLS applies.
-- updated_at / updated_by are left alone on purpose (they say who last saved
-- the entry in Dispatch, shown in the Bhiwandi drawer's "Invoice from office").
create or replace function public.append_dispatch_entry_lr(p_entry_id text, p_item jsonb)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
declare
  n int;
begin
  if p_item is null or coalesce(p_item ->> 'url', '') = '' then
    raise exception 'LR item needs a url';
  end if;
  update public.dispatch_entries
     set lr_files = coalesce(case when jsonb_typeof(lr_files) = 'array' then lr_files end, '[]'::jsonb)
                    || jsonb_build_array(p_item)
   where id = p_entry_id
     and not exists (
       select 1 from jsonb_array_elements(case when jsonb_typeof(lr_files) = 'array' then lr_files else '[]'::jsonb end) x
       where x ->> 'url' = p_item ->> 'url'
     );
  get diagnostics n = row_count;
  return n > 0;
end;
$$;

revoke all on function public.append_dispatch_entry_lr(text, jsonb) from public, anon;
grant execute on function public.append_dispatch_entry_lr(text, jsonb) to authenticated;
