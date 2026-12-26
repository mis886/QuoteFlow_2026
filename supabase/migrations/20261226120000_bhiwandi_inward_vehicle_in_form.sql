-- 2026-12-26 (user): Bhiwandi Inward — the old Step 2 "Vehicle arrived at warehouse?" is removed; the vehicle
-- number is a required field of the New Inward form (Step 1). Stored step_no are NOT renumbered (the app shows
-- stored 3–8 as Steps 2–7); old step_no 2 rows stay in bhiwandi_inward_steps and are ignored.
--
-- 1. Edit lock: an inward (and its product lines) can be edited until the LOT step (stored step_no 3) is done —
--    was step_no 2 (migration 20261223103000). Same replace-in-place approach as that migration, with checks.
-- 2. A NEW inward must have a vehicle number (logged-in users). Existing inwards without one are not touched.
-- Not changed: bhiwandi_inward_steps_guard's "step_no = 2 done needs a vehicle number" rule only fires on a
-- step_no 2 row, which the app no longer writes; no rule anywhere needs a step_no 2 row before later steps.

do $mig$
declare d text;
begin
  -- 1a. bhiwandi_inward_guard: entry edit lock.
  d := pg_get_functiondef('public.bhiwandi_inward_guard()'::regprocedure);
  if position('s.step_no = 2 and s.status = ''done''' in d) = 0 or position('Step 2 is done' in d) = 0 then
    raise exception 'bhiwandi_inward_guard: expected step_no = 2 edit lock not found';
  end if;
  d := replace(replace(d, 's.step_no = 2 and s.status = ''done''', 's.step_no = 3 and s.status = ''done'''),
               'Step 2 is done', 'Step 2 (lot number) is done');
  -- 2. vehicle number required on a new inward (the trigger already normalises it: no spaces, capitals).
  if position('if tg_op = ''INSERT'' then' in d) = 0 then
    raise exception 'bhiwandi_inward_guard: INSERT branch not found';
  end if;
  d := replace(d, 'if tg_op = ''INSERT'' then',
    'if tg_op = ''INSERT'' then' || chr(10) ||
    '    if v_authed and new.vehicle_number is null then' || chr(10) ||
    '      raise exception ''Enter the vehicle number.'' using errcode = ''23514'';' || chr(10) ||
    '    end if;');
  execute d;

  -- 1b. bhiwandi_inward_lines_guard: product lines edit lock.
  d := pg_get_functiondef('public.bhiwandi_inward_lines_guard()'::regprocedure);
  if position('s.step_no = 2 and s.status = ''done''' in d) = 0 or position('Step 2 is done' in d) = 0 then
    raise exception 'bhiwandi_inward_lines_guard: expected step_no = 2 edit lock not found';
  end if;
  execute replace(replace(d, 's.step_no = 2 and s.status = ''done''', 's.step_no = 3 and s.status = ''done'''),
                  'Step 2 is done', 'Step 2 (lot number) is done');
end
$mig$;
