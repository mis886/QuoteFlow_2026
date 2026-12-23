-- 2026-12-23 (user): Factory Lot No on every DO / Outward line. The column stock_movements.fact_lot_no
-- already exists (Inward uses it); save_outward_do now writes it from each line's fact_lot_no.
-- Only these two places change in the function; stock maths and everything else stay as they were.
-- ALREADY APPLIED in Supabase on 2026-12-23 (migration name outward_do_factory_lot). Do not run it again.
do $mig$
declare
  d text;
  a text := E'        inward_date = nullif(v_line ->> ''inward_date'', '''')::date,\n';
  b text := 'wh_lot_no, product_name, product_code, billing_name, inward_date,';
  c text := 'nullif(trim(coalesce(v_line ->> ''billing_name'', '''')), ''''), nullif(v_line ->> ''inward_date'', '''')::date,';
begin
  d := pg_get_functiondef('public.save_outward_do(uuid, jsonb, jsonb, text)'::regprocedure);
  d := replace(d, E'\r\n', E'\n');
  if position('fact_lot_no' in d) > 0 then raise exception 'save_outward_do already writes fact_lot_no.'; end if;
  if (length(d) - length(replace(d, a, ''))) / length(a) <> 1
     or (length(d) - length(replace(d, b, ''))) / length(b) <> 1
     or (length(d) - length(replace(d, c, ''))) / length(c) <> 1 then
    raise exception 'save_outward_do is not the expected version.';
  end if;
  d := replace(d, a, a || E'        fact_lot_no = nullif(trim(coalesce(v_line ->> ''fact_lot_no'', '''')), ''''),\n');
  d := replace(d, b, b || ' fact_lot_no,');
  d := replace(d, c, c || ' nullif(trim(coalesce(v_line ->> ''fact_lot_no'', '''')), ''''),');
  execute d;
end $mig$;
