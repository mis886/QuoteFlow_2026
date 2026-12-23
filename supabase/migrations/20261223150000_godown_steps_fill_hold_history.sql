-- 2026-12-23 (user: "Undo last step" did nothing in Bhiwandi Outward). Since hold_history was added (2026-12-21,
-- NOT NULL), a save of several steps together where only some rows carry hold_history sent null for the others and
-- was refused. That broke: Undo when a later step exists, "stock now available" (resume from hold) and Step 7 Resolve.
-- Now a missing hold_history keeps the step's saved one, else []. movement_ids filling is unchanged.
-- ALREADY APPLIED in Supabase on 2026-12-23 (migration name godown_steps_fill_hold_history). Do not run it again.
create or replace function public.godown_steps_fill_movement_ids()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if new.hold_history is null then
    select g.hold_history into new.hold_history from godown_steps g
      where g.movement_key = new.movement_key and g.step_no = new.step_no;
    new.hold_history := coalesce(new.hold_history, '[]'::jsonb);
  end if;
  if coalesce(cardinality(new.movement_ids), 0) = 0 then
    select g.movement_ids into new.movement_ids from godown_steps g
      where g.movement_key = new.movement_key and cardinality(g.movement_ids) > 0
      order by g.created_at limit 1;
    if coalesce(cardinality(new.movement_ids), 0) = 0 then
      if new.movement_key like 'id:%' then
        new.movement_ids := array[substr(new.movement_key, 4)];
      else
        new.movement_ids := coalesce((select array_agg(m.id::text order by m.do_line_no, m.created_at, m.id)
          from stock_movements m where m.type = 'outward' and m.do_number = new.movement_key), '{}'::text[]);
      end if;
    end if;
  end if;
  return new;
end $function$;
