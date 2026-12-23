-- 2026-12-23 (user): Bhiwandi Inward Step 1 = the entry form itself (done on create, no row stored);
-- "Vehicle arrived at warehouse?" moves from step_no 1 to step_no 2.
-- The guards that hung on step 1 (edit lock, vehicle number required) now check step 2.
-- Only these texts change in the three functions; everything else stays as in 20261222120000 / 20261222160000.
-- No data moves: bhiwandi_inward was empty (checked below).
-- ALREADY APPLIED in Supabase on 2026-12-23 (migration name bhiwandi_inward_form_step). Do not run it again.
do $mig$
declare
  f text;
  d text;
begin
  if exists (select 1 from public.bhiwandi_inward_steps) then
    raise exception 'bhiwandi_inward_steps is not empty: renumber its rows first.';
  end if;

  foreach f in array array['bhiwandi_inward_guard', 'bhiwandi_inward_lines_guard'] loop
    d := pg_get_functiondef(('public.' || f || '()')::regprocedure);
    if position('s.step_no = 1' in d) = 0 or position('Step 1 is done' in d) = 0 then
      raise exception '% is not the expected version.', f;
    end if;
    execute replace(replace(d, 's.step_no = 1', 's.step_no = 2'), 'Step 1 is done', 'Step 2 is done');
  end loop;

  d := pg_get_functiondef('public.bhiwandi_inward_steps_guard()'::regprocedure);
  if position('new.step_no = 1 and' in d) = 0 then
    raise exception 'bhiwandi_inward_steps_guard is not the expected version.';
  end if;
  execute replace(d, 'new.step_no = 1 and', 'new.step_no = 2 and');
end $mig$;
