-- 2026-12-03: image uploads in the ticket note section, for the person who
-- raised the ticket and for ticket admins. Images are kept as a list on the
-- ticket: [{ "path", "name", "by", "byEmail", "at" }]. Files live in the Docs
-- bucket under tickets/<ticket id>/note/.
alter table public.tickets add column if not exists note_images jsonb not null default '[]'::jsonb;

-- The raiser may update their OWN ticket row, but the trigger below lets a
-- non-admin change ONLY note_images (and updated_at), and only by adding.
-- Ticket content stays locked for everyone (see tickets_owner_edit decision).
drop policy if exists tickets_update_own_note_images on public.tickets;
create policy tickets_update_own_note_images on public.tickets for update to authenticated
  using (lower(raised_by_email) = lower(auth.jwt() ->> 'email'))
  with check (lower(raised_by_email) = lower(auth.jwt() ->> 'email'));

create or replace function public.tickets_guard_owner_edit()
 returns trigger
 language plpgsql
 set search_path to 'public'
as $function$
begin
  if coalesce(auth.role(), '') = 'authenticated' and not public.is_ticket_admin() then
    -- Non-admins: nothing but note_images (+ updated_at) may change.
    if (to_jsonb(new) - 'note_images' - 'updated_at') is distinct from (to_jsonb(old) - 'note_images' - 'updated_at') then
      raise exception 'You can only add images to the note of your own ticket.';
    end if;
    -- ...and note images can only be added, never removed.
    if not (new.note_images @> old.note_images) or jsonb_array_length(new.note_images) < jsonb_array_length(old.note_images) then
      raise exception 'Note images can only be added, not removed.';
    end if;
  end if;
  return new;
end;
$function$;
