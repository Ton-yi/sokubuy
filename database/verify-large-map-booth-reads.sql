-- A full-sized published map, read under real authenticated-role grants.
begin;
set local plpgsql.check_asserts = on;
do $$
declare
  v_owner uuid := gen_random_uuid();
  v_team uuid := gen_random_uuid();
  v_event uuid := gen_random_uuid();
  v_venue uuid := gen_random_uuid();
  v_hall uuid := gen_random_uuid();
  v_draft_id uuid := gen_random_uuid();
  v_day date := date '2099-08-15';
  v_cells jsonb;
  v_file jsonb;
  v_location jsonb;
  v_applied jsonb;
  v_map_id uuid;
  visitor uuid := gen_random_uuid();
  other_day uuid := gen_random_uuid();
  outsider uuid := gen_random_uuid();
  actor uuid;
  expected jsonb;
  actual jsonb;
  started timestamptz;
begin
  insert into auth.users(id, is_anonymous) values (v_owner, false);
  insert into public.teams(id, name, created_by) values (v_team, 'Large Map Team', v_owner);
  insert into public.team_members(team_id, user_id, role, membership_kind, display_name) values
    (v_team, v_owner, 'owner', 'member', 'Owner');
  insert into public.events(id, team_id, name) values (v_event, v_team, 'COMITIA Scale Test');
  insert into public.venues(id, team_id, name) values
    (v_venue, v_team, '東京ビッグサイト');
  insert into public.halls(id, team_id, venue_id, name) values
    (v_hall, v_team, v_venue, '東456');

  select jsonb_agg(jsonb_build_object(
    'id', 'cell-' || i,
    'prefix', chr(65 + ((i / 100) / 26)) || chr(65 + ((i / 100) % 26)),
    'number', (i % 100) + 1,
    'split', 'double',
    'splitDirection', 'vertical',
    'geometry', jsonb_build_object(
      'x', ((i % 52)::double precision) / 52.0,
      'y', ((i / 52)::double precision) / 52.0,
      'width', 1.0 / 52.0,
      'height', 1.0 / 52.0
    )
  )) into v_cells from generate_series(0, 2649) i;

  v_file := jsonb_build_object(
    'format', 'stallrun.map-template.v1',
    'name', 'COMITIA158 東456',
    'numbering', jsonb_build_object('format', 'hyphenated', 'numberWidth', 2, 'splitNumbering', 'suffix'),
    'cells', v_cells
  );
  v_location := jsonb_build_object('venueId', v_venue, 'venueName', '東京ビッグサイト', 'hallId', v_hall, 'hallName', '東456');

  set local role authenticated;
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'is_anonymous',false)::text,true);
  perform public.set_event_days(v_team, v_event, array[v_day,v_day+1], 0);


  perform public.save_map_draft(v_team,null,v_draft_id,0,v_file,v_location,null,gen_random_uuid());
  v_applied := public.apply_activity_map_copy_for_day(v_team,v_event,v_hall,v_draft_id,1,0,gen_random_uuid(),v_day);
  v_map_id := (v_applied->>'published_map_id')::uuid;
  reset role;
  insert into auth.users(id,is_anonymous) values(visitor,false),(other_day,false),(outsider,false);
  insert into public.team_members(team_id,user_id,role,membership_kind,display_name)
    values(v_team,visitor,'member','event_guest','Day'),(v_team,other_day,'member','event_guest','Other day');
  insert into private.event_day_members(team_id,event_id,user_id,day,active)
    values(v_team,v_event,visitor,v_day,true),(v_team,v_event,other_day,v_day+1,true);
  select jsonb_agg(jsonb_build_object('id',id,'code',normalized_booth_code,'geometry',geometry)
    order by normalized_booth_code,id) into expected from public.event_booths where event_map_id=v_map_id;
  assert jsonb_array_length(expected)=5300;
  set local role authenticated;
  foreach actor in array array[v_owner,visitor,other_day,outsider] loop
    perform set_config('request.jwt.claim.sub',actor::text,true);
    perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'is_anonymous',false)::text,true);
    if actor in (v_owner,visitor) then
      started := clock_timestamp();
      actual := public.list_event_map_booths(v_team,v_event,v_map_id);
      assert actual=expected;
      begin
        perform public.list_event_map_booths(gen_random_uuid(),v_event,v_map_id);
        raise exception 'mismatched scope read';
      exception when insufficient_privilege then null; end;
      assert clock_timestamp()-started < interval '8 seconds';
      if actor=v_owner then
        started := clock_timestamp();
        actual := public.task_entry_catalog(v_team,v_event);
        assert exists(select from jsonb_array_elements(actual->'halls') hall
          where hall->>'mapId'=v_map_id::text and jsonb_array_length(hall->'booths')=5300);
        assert clock_timestamp()-started < interval '8 seconds', 'large task entry catalog timed out';
      end if;
      assert (select count(*) from public.event_booths where event_map_id=v_map_id)=5300;
    else
      begin
        perform public.list_event_map_booths(v_team,v_event,v_map_id);
        raise exception 'unauthorized map read';
      exception when insufficient_privilege then null; end;
      assert not exists(select from public.event_booths where event_map_id=v_map_id);
    end if;
  end loop;
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'is_anonymous',true)::text,true);
  begin
    perform public.list_event_map_booths(v_team,v_event,v_map_id);
    raise exception 'anonymous JWT read';
  exception when insufficient_privilege then null; end;
  set local role anon;
  begin
    perform public.list_event_map_booths(v_team,v_event,v_map_id);
    raise exception 'anonymous role read';
  exception when insufficient_privilege then null; end;
end;
$$;
rollback;
