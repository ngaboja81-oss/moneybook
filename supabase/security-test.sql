-- MoneyBook security test. Paste into the Supabase SQL editor and run.
-- It uses two pretend users and undoes everything at the end: the final
-- RAISE shows the results as an "error", which rolls back all test data.
do $test$
declare
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
  out text := '';
  n int;
  j jsonb;
  big jsonb;
begin
  insert into auth.users (id, email) values (a, 'test-a@example.invalid'), (b, 'test-b@example.invalid');

  -- act as user A
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';

  n := public.save_records('[{"id":"r1","type":"expense","cents":250000,"cat":"Food","date":"2026-12-28","note":"lunch"},
                             {"id":"r2","type":"income","cents":9000000,"cat":"Salary","date":"2026-12-28","note":"","user_id":"00000000-0000-0000-0000-000000000000"}]');
  out := out || format(E'01 A saves 2 records: %s\n', case when n = 2 then 'PASS' else 'FAIL' end);

  j := public.get_book();
  out := out || format(E'02 A reads own records (2): %s\n', case when jsonb_array_length(j->'records') = 2 then 'PASS' else 'FAIL' end);

  begin perform public.save_records('[{"id":"x","type":"expense","cents":100,"cat":"Hacking","date":"2026-12-28"}]');
        out := out || E'03 unknown category refused: FAIL\n';
  exception when others then out := out || E'03 unknown category refused: PASS\n'; end;

  begin perform public.save_records('[{"id":"x","type":"expense","cents":-500,"cat":"Food","date":"2026-12-28"}]');
        out := out || E'04 negative amount refused: FAIL\n';
  exception when others then out := out || E'04 negative amount refused: PASS\n'; end;

  begin perform public.save_records('[{"id":"x","type":"admin","cents":100,"cat":"Food","date":"2026-12-28"}]');
        out := out || E'05 made-up type refused: FAIL\n';
  exception when others then out := out || E'05 made-up type refused: PASS\n'; end;

  begin perform public.set_currency('XYZ');
        out := out || E'06 made-up currency refused: FAIL\n';
  exception when others then out := out || E'06 made-up currency refused: PASS\n'; end;

  begin perform count(*) from public.records;
        out := out || E'07 direct table read blocked: FAIL\n';
  exception when insufficient_privilege then out := out || E'07 direct table read blocked: PASS\n'; end;

  begin execute 'insert into public.records (id,type,cents,cat,date) values (''z'',''expense'',1,''Food'',''2026-12-28'')';
        out := out || E'08 direct table write blocked: FAIL\n';
  exception when insufficient_privilege then out := out || E'08 direct table write blocked: PASS\n'; end;

  -- act as user B
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  j := public.get_book();
  out := out || format(E'09 B cannot see A''s records: %s\n', case when jsonb_array_length(j->'records') = 0 then 'PASS' else 'FAIL' end);
  n := public.delete_records(array['r1','r2']);
  out := out || format(E'10 B cannot delete A''s records: %s\n', case when n = 0 then 'PASS' else 'FAIL' end);

  -- back to A: records still there, and the spoofed user_id was ignored
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  j := public.get_book();
  out := out || format(E'11 A''s records survived B''s delete: %s\n', case when jsonb_array_length(j->'records') = 2 then 'PASS' else 'FAIL' end);
  execute 'reset role';
  select count(*) into n from public.records where user_id = a;
  out := out || format(E'12 user_id sent by browser ignored: %s\n', case when n = 2 then 'PASS' else 'FAIL' end);
  execute 'set local role authenticated';

  -- rate limit: 2000 changes at once, so the 5th batch of 500 must be refused
  select jsonb_agg(jsonb_build_object('id','b'||g,'type','expense','cents',100,'cat','Food','date','2026-12-01')) into big from generate_series(1,500) g;
  begin
    for i in 1..5 loop perform public.save_records(big); end loop;
    out := out || E'13 write rate limit kicks in: FAIL\n';
  exception when others then
    out := out || format(E'13 write rate limit kicks in: %s (%s)\n', case when sqlerrm like 'Too many requests%' then 'PASS' else 'FAIL' end, sqlerrm);
  end;

  -- not signed in
  perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  begin perform public.get_book(); out := out || E'14 no login refused: FAIL\n';
  exception when others then out := out || format(E'14 no login refused: %s\n', case when sqlerrm like 'Please sign in%' then 'PASS' else 'FAIL' end); end;

  -- anonymous visitors cannot call the data functions
  execute 'reset role';
  execute 'set local role anon';
  begin perform public.get_book(); out := out || E'15 anonymous cannot read data: FAIL\n';
  exception when insufficient_privilege then out := out || E'15 anonymous cannot read data: PASS\n'; end;
  j := public.health();
  out := out || format(E'16 health check works for monitor: %s\n', case when (j->>'ok')::boolean then 'PASS' else 'FAIL' end);
  execute 'reset role';

  raise exception E'TEST RESULTS (all test data rolled back)\n%', out;
end
$test$;
