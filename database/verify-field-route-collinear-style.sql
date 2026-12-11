-- Run against the upgraded schema. Every account, map, route and preference is synthetic.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.collinear_actor(actor uuid) returns void language plpgsql set search_path = '' as $$
begin
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

create function pg_temp.expect_collinear(ok boolean, description text) returns void language plpgsql set search_path = '' as $$
begin
  if ok is not true then raise exception 'Field route collinear style verification failed: %',description; end if;
end $$;

do $$
declare
  t uuid := gen_random_uuid();
  e uuid := gen_random_uuid();
  member_a uuid := gen_random_uuid();
  member_b uuid := gen_random_uuid();
  venue uuid := gen_random_uuid();
  hall uuid := gen_random_uuid();
  template uuid := gen_random_uuid();
  template_ver uuid := gen_random_uuid();
  m uuid := gen_random_uuid();
  day1 date := '2099-02-01';
  shared_id uuid := gen_random_uuid();
  default_route uuid := gen_random_uuid();
  preference_op uuid := gen_random_uuid();
  private_id uuid := gen_random_uuid();
  migrated_legacy uuid := gen_random_uuid();
  migrated_curved uuid := gen_random_uuid();
  migrated_bad uuid := gen_random_uuid();
  legacy9 jsonb := '{"color":"#e52521","opacity":40,"width":2,"pattern":"solid","arrowHead":"standard","startCap":"none","startCapSize":7,"startOffset":4,"endOffset":9}';
  legacy11 jsonb := legacy9 || '{"startCapColor":"#0000ff","arrowHeadColor":"#112233"}';
  curved_full jsonb := legacy11 || '{"collinearCurveDirection":"down-right","collinearCurveAmount":75}';
  curved_full_straight jsonb := legacy11 || '{"collinearCurveDirection":"up-left","collinearCurveAmount":0}';
  curved_straight jsonb := legacy9 || '{"collinearCurveDirection":"up-left","collinearCurveAmount":0}';
  curved_personal jsonb := legacy9 || '{"collinearCurveDirection":"up-left","collinearCurveAmount":65}';
  stops jsonb := jsonb_build_array(jsonb_build_object('mapId',m,'boothId','a','boothCode','A-01'));
  candidate jsonb;
  saved jsonb;
  snapshot jsonb;
  routes jsonb;
  before_changes bigint;
  fn_oid oid := 'private.valid_field_route_style(jsonb)'::regprocedure;
begin
  -- 1. Function metadata & least-privilege ACL checks
  perform pg_temp.expect_collinear(
    (select provolatile = 'i' and not prosecdef and 'search_path=""' = any(coalesce(proconfig, array[]::text[]))
     from pg_proc where oid = fn_oid),
    'valid_field_route_style remains IMMUTABLE, SECURITY INVOKER with empty search_path');
  perform pg_temp.expect_collinear(
    has_function_privilege('authenticated', fn_oid, 'execute')
    and not has_function_privilege('anon', fn_oid, 'execute')
    and not has_function_privilege('service_role', fn_oid, 'execute'),
    'valid_field_route_style execute privilege restricted to authenticated');

  -- 2. Direct whitelist validation matrix: valid legacy & new collinear payloads
  for candidate in select value from jsonb_array_elements(jsonb_build_array(
    legacy9,
    legacy11,
    legacy9 || '{"collinearCurveDirection":"auto"}',
    legacy9 || '{"collinearCurveDirection":"up-left"}',
    legacy9 || '{"collinearCurveDirection":"down-right"}',
    legacy9 || '{"collinearCurveAmount":0}',
    legacy9 || '{"collinearCurveAmount":1}',
    legacy9 || '{"collinearCurveAmount":35}',
    legacy9 || '{"collinearCurveAmount":65}',
    legacy9 || '{"collinearCurveAmount":100}',
    legacy9 || '{"collinearCurveDirection":"auto","collinearCurveAmount":0}',
    legacy9 || '{"collinearCurveDirection":"up-left","collinearCurveAmount":35}',
    legacy11 || '{"collinearCurveDirection":"down-right","collinearCurveAmount":100}',
    legacy11 || '{"collinearCurveDirection":"up-left","collinearCurveAmount":0}'
  )) loop
    perform pg_temp.expect_collinear(
      private.valid_field_route_style(candidate),
      'expected valid style: ' || candidate::text);
  end loop;

  -- 3. Direct whitelist validation matrix: invalid direction, out-of-range/non-integer amount, bad types & unknown keys
  for candidate in select value from jsonb_array_elements(jsonb_build_array(
    legacy9 || '{"collinearCurveDirection":null}',
    legacy9 || '{"collinearCurveDirection":""}',
    legacy9 || '{"collinearCurveDirection":"sideways"}',
    legacy9 || '{"collinearCurveDirection":"left"}',
    legacy9 || '{"collinearCurveDirection":"AUTO"}',
    legacy9 || '{"collinearCurveDirection":"Up-Left"}',
    legacy9 || '{"collinearCurveDirection":" up-left"}',
    legacy9 || '{"collinearCurveDirection":"down-right "}',
    legacy9 || '{"collinearCurveDirection":0}',
    legacy9 || '{"collinearCurveDirection":true}',
    legacy9 || '{"collinearCurveDirection":[]}',
    legacy9 || '{"collinearCurveDirection":{}}',
    legacy9 || '{"collinearCurveAmount":null}',
    legacy9 || '{"collinearCurveAmount":-1}',
    legacy9 || '{"collinearCurveAmount":-100}',
    legacy9 || '{"collinearCurveAmount":-0.5}',
    legacy9 || '{"collinearCurveAmount":101}',
    legacy9 || '{"collinearCurveAmount":150}',
    legacy9 || '{"collinearCurveAmount":100.1}',
    legacy9 || '{"collinearCurveAmount":0.1}',
    legacy9 || '{"collinearCurveAmount":0.5}',
    legacy9 || '{"collinearCurveAmount":35.5}',
    legacy9 || '{"collinearCurveAmount":99.99}',
    legacy9 || '{"collinearCurveAmount":"35"}',
    legacy9 || '{"collinearCurveAmount":"0"}',
    legacy9 || '{"collinearCurveAmount":true}',
    legacy9 || '{"collinearCurveAmount":false}',
    legacy9 || '{"collinearCurveAmount":[]}',
    legacy9 || '{"collinearCurveAmount":{}}',
    curved_full || '{"extraKey":1}',
    legacy9 || '{"collinearDirection":"up-left"}',
    legacy9 || '{"collinearAmount":50}',
    curved_full || '{"width":1.2}',
    curved_full || '{"opacity":101}',
    curved_full || '{"startCapColor":null}',
    curved_full - 'color',
    '[]'::jsonb,
    'null'::jsonb,
    '"style"'::jsonb
  )) loop
    perform pg_temp.expect_collinear(
      not private.valid_field_route_style(candidate),
      'expected invalid style to be rejected: ' || candidate::text);
  end loop;

  -- 4. Synthetic end-to-end fixture for authenticated RPC & RLS checks
  insert into auth.users(id) values(member_a),(member_b);
  insert into public.teams(id,name,created_by) values(t,'Collinear route fixture',member_a);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (t,member_a,'owner','Member A','member'),
    (t,member_b,'member','Member B','member');
  insert into public.events(id,team_id,name,membership_mode) values(e,t,'Collinear route event','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values(t,e,member_a,'owner'),(t,e,member_b,'runner');
  insert into public.event_days(team_id,event_id,day) values(t,e,day1);
  insert into private.event_day_members(team_id,event_id,user_id,day) values(t,e,member_a,day1),(t,e,member_b,day1);
  insert into public.venues(id,team_id,name) values(venue,t,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(hall,t,venue,'Hall');
  insert into public.map_templates(id,team_id,hall_id,name) values(template,t,hall,'Template');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(template_ver,t,template,1,'published',
      '[{"id":"a","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]',
      '[{"id":"a:single","cellId":"a","prefix":"A","number":1,"suffix":"","code":"A-01","hitArea":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]',
      '{"format":"hyphenated","numberWidth":2}',repeat('b',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name,event_day)
    values(m,t,e,hall,template_ver,'Day one',day1);

  set local role authenticated;
  perform pg_temp.collinear_actor(member_a);

  -- 5. Personal default style round-trip (RPC + direct RLS table constraint)
  perform public.set_user_field_route_style_default(member_a, legacy9);
  perform pg_temp.expect_collinear(
    public.get_user_field_route_style_default(member_a)->'style' = legacy9,
    'personal default accepts legacy 9-key style');

  perform public.set_user_field_route_style_default(member_a, curved_personal);
  perform pg_temp.expect_collinear(
    public.get_user_field_route_style_default(member_a)->'style' = curved_personal
    and public.list_field_routes(t,e,member_a,day1)->'personalDefaultStyle' = curved_personal,
    'personal default stores and returns collinear curve fields');

  perform public.set_user_field_route_style_default(member_a, legacy9 || '{"collinearCurveAmount":0}');
  perform pg_temp.expect_collinear(
    (public.get_user_field_route_style_default(member_a)#>'{style,collinearCurveAmount}') = '0'::jsonb
    and not ((public.get_user_field_route_style_default(member_a)->'style') ? 'collinearCurveDirection'),
    'personal default preserves 0 curvature without direction');

  -- Invalid personal defaults rejected at RPC layer (22023)
  for candidate in select value from jsonb_array_elements(jsonb_build_array(
    legacy9 || '{"collinearCurveDirection":"diagonal"}',
    legacy9 || '{"collinearCurveDirection":null}',
    legacy9 || '{"collinearCurveAmount":-1}',
    legacy9 || '{"collinearCurveAmount":101}',
    legacy9 || '{"collinearCurveAmount":35.5}',
    legacy9 || '{"collinearCurveAmount":"50"}'
  )) loop
    begin
      perform public.set_user_field_route_style_default(member_a, candidate);
      raise exception 'Accepted invalid personal default style %', candidate;
    exception when invalid_parameter_value then null;
    end;
  end loop;

  -- Direct table CHECK constraint on user_field_route_style_defaults enforces the same rules
  update public.user_field_route_style_defaults set style = curved_full where user_id = member_a;
  perform pg_temp.expect_collinear(
    (select style from public.user_field_route_style_defaults where user_id = member_a) = curved_full,
    'direct RLS update accepts valid collinear style');
  begin
    update public.user_field_route_style_defaults
      set style = legacy9 || '{"collinearCurveAmount":42.5}' where user_id = member_a;
    raise exception 'Direct update accepted non-integer collinearCurveAmount';
  exception when check_violation then null;
  end;

  -- Resetting personal default back to sparse legacy 9-key works cleanly
  perform public.set_user_field_route_style_default(member_a, legacy9);
  perform pg_temp.expect_collinear(
    public.get_user_field_route_style_default(member_a)->'style' = legacy9,
    'personal default resets back to legacy 9-key style');

  -- 6. Shared & private cloud routes round-trip, cross-member visibility, version bump & invalid rejection
  saved := public.save_field_route(t,e,member_a,gen_random_uuid(),shared_id,m,'Shared curved',stops,curved_full,'shared');
  perform pg_temp.expect_collinear(
    saved#>>'{route,version}' = '1' and saved#>'{route,style}' = curved_full,
    'shared route creation persists collinear curve fields');

  perform public.save_field_route(t,e,member_a,gen_random_uuid(),private_id,m,'Private curved',stops,curved_straight,'private');
  perform pg_temp.expect_collinear(
    (select style from public.field_routes where id = private_id) = curved_straight,
    'private route creation persists collinear curve fields');

  for candidate in select value from jsonb_array_elements(jsonb_build_array(
    legacy9 || '{"collinearCurveDirection":"wrong"}',
    legacy9 || '{"collinearCurveDirection":null}',
    legacy9 || '{"collinearCurveAmount":-1}',
    legacy9 || '{"collinearCurveAmount":101}',
    legacy9 || '{"collinearCurveAmount":12.5}',
    legacy9 || '{"collinearCurveAmount":"75"}',
    legacy9 || '{"collinearCurveAmount":null}'
  )) loop
    begin
      perform public.save_field_route(t,e,member_a,gen_random_uuid(),gen_random_uuid(),m,'Bad curve',stops,candidate,'shared');
      raise exception 'Accepted invalid route style %', candidate;
    exception when invalid_parameter_value then null;
    end;
  end loop;

  -- Member B reads Member A's shared route with collinear fields and cannot see private route
  perform pg_temp.collinear_actor(member_b);
  snapshot := public.list_field_routes(t,e,member_b,day1);
  routes := snapshot->'routes';
  perform pg_temp.expect_collinear(
    jsonb_array_length(routes) = 1
    and routes#>>'{0,id}' = shared_id::text
    and routes#>'{0,style}' = curved_full,
    'teammate receives shared route collinear curve settings and private route remains isolated');

  -- Editing only collinear fields (keeping endpoint colors unchanged) bumps version and emits a change notification
  select count(*) into before_changes from public.field_route_changes where event_map_id = m;
  saved := public.save_field_route(t,e,member_b,gen_random_uuid(),shared_id,m,'Shared curved',stops,curved_full_straight,'shared',1);
  perform pg_temp.expect_collinear(
    saved#>>'{route,version}' = '2'
    and saved#>'{route,style}' = curved_full_straight
    and (select count(*) from public.field_route_changes where event_map_id = m) = before_changes + 1,
    'collinear-only edit bumps route version and signals change feed');

  -- Resetting only collinear fields back to omitted defaults (keeping endpoint colors unchanged) bumps version and notifies
  select count(*) into before_changes from public.field_route_changes where event_map_id = m;
  saved := public.save_field_route(t,e,member_b,gen_random_uuid(),shared_id,m,'Shared curved',stops,legacy11,'shared',2);
  perform pg_temp.expect_collinear(
    saved#>>'{route,version}' = '3'
    and saved#>'{route,style}' = legacy11
    and (select count(*) from public.field_route_changes where event_map_id = m) = before_changes + 1,
    'resetting collinear fields to omitted defaults bumps version and signals change feed');

  perform pg_temp.collinear_actor(member_a);
  perform pg_temp.expect_collinear(
    (select style from public.field_routes where id = shared_id) = legacy11,
    'creator observes reset style from teammate');

  -- A capable wire client can send the documented defaults explicitly. The UI
  -- reads the same defaults sparsely when it next saves the route.
  perform public.save_field_route(t,e,member_a,gen_random_uuid(),default_route,m,'Default curve',stops,
    legacy11 || '{"collinearCurveDirection":"auto","collinearCurveAmount":35}', 'shared');
  perform pg_temp.collinear_actor(member_b);
  select count(*) into before_changes from public.field_route_changes where event_map_id=m;
  saved := public.save_field_route(t,e,member_b,preference_op,default_route,m,'Default curve',stops,legacy11,'shared',1,true);
  perform pg_temp.expect_collinear(saved#>>'{route,version}' = '1'
    and saved#>'{route,usePersonalStyle}' = 'true'::jsonb
    and (select count(*) from public.field_route_changes where event_map_id=m) = before_changes,
    'equivalent explicit and sparse curve defaults must not change the shared revision');
  perform pg_temp.expect_collinear(
    public.save_field_route(t,e,member_b,preference_op,default_route,m,'Default curve',stops,legacy11,'shared',1,true) = saved,
    'equivalent-style replay returns the original preference receipt');
  perform pg_temp.collinear_actor(member_a);
  saved := public.save_field_route(t,e,member_a,gen_random_uuid(),default_route,m,'Renamed',stops,legacy11,'shared',1);
  perform pg_temp.expect_collinear(saved#>>'{route,version}' = '2', 'a genuine concurrent edit still uses its original revision');

  -- 7. Legacy local route migration preserves valid collinear styles and skips invalid ones
  routes := jsonb_build_array(
    jsonb_build_object('clientRouteKey','mig:legacy','id',migrated_legacy,'mapId',m,'name','Mig legacy','stops',stops,'style',legacy11),
    jsonb_build_object('clientRouteKey','mig:curved','id',migrated_curved,'mapId',m,'name','Mig curved','stops',stops,'style',curved_personal),
    jsonb_build_object('clientRouteKey','mig:bad','id',migrated_bad,'mapId',m,'name','Mig bad','stops',stops,'style',legacy9 || '{"collinearCurveAmount":35.5}')
  );
  perform pg_temp.expect_collinear(
    public.migrate_local_field_routes(t,e,member_a,routes) = '{"migratedCount":2}'::jsonb,
    'migrate_local_field_routes migrates legacy + valid collinear routes and skips invalid curve');
  perform pg_temp.expect_collinear(
    (select style from public.field_routes where id = migrated_legacy) = legacy11
    and (select style from public.field_routes where id = migrated_curved) = curved_personal
    and not exists(select from public.field_routes where id = migrated_bad),
    'migrated routes preserve legacy and collinear styles accurately');

  reset role;
end $$;
rollback;
select 'Field route collinear style verification passed: whitelist, personal defaults, shared/private routes, migration and invalid rejections.' as verification;
