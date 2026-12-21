-- 2026-12-21: Bhiwandi → Documentation drawer "Delete" (admins only): removes a DO
-- from the Documentation tab ONLY (soft delete — the table has no delete policy).
-- Nothing else is touched: not the DO / stock_movements, the Outward godown_steps,
-- the LR file or the Dispatch entry.
--
-- The app writes removed_at / removed_by / removed_reason on the DO's Step 1 row
-- (inserting it as 'pending' if the DO had no row yet). A removal counts only for the
-- current documentation cycle: when Outward Step 13 is undone and done again (new LR
-- upload after removed_at), the DO comes back at Step 1 (src/lib/bhiwandiDocFlow.ts).
--
-- Only ticket admins may set or change these columns — same list as ADMIN_EMAILS in
-- src/store/index.tsx (public.is_ticket_admin()); enforced here, not only in the app.

alter table public.bhiwandi_doc_steps
  add column if not exists removed_at     timestamptz,
  add column if not exists removed_by     text,
  add column if not exists removed_reason text;

create or replace function public.bhiwandi_doc_steps_guard_remove()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if (tg_op = 'INSERT' and (new.removed_at is not null or new.removed_by is not null or new.removed_reason is not null))
     or (tg_op = 'UPDATE' and (new.removed_at is distinct from old.removed_at
                               or new.removed_by is distinct from old.removed_by
                               or new.removed_reason is distinct from old.removed_reason)) then
    if not public.is_ticket_admin() then
      raise exception 'Only admins can remove a DO from Documentation.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists bhiwandi_doc_steps_guard_remove on public.bhiwandi_doc_steps;
create trigger bhiwandi_doc_steps_guard_remove
  before insert or update on public.bhiwandi_doc_steps
  for each row execute function public.bhiwandi_doc_steps_guard_remove();
