-- Run after venues.sql as the database administrator. Fixtures and role changes roll back.
begin;
do $$
declare
  owner_user uuid := gen_random_uuid();
  admin_user uuid := gen_random_uuid();
  member_user uuid := gen_random_uuid();
  other_user uuid := gen_random_uuid();
  fixture_team uuid := gen_random_uuid();
  other_team uuid := gen_random_uuid();
  venue_key uuid := gen_random_uuid();
  hall_one uuid := gen_random_uuid();
  hall_two uuid := gen_random_uuid();
  event_latest uuid := gen_random_uuid();
  event_older uuid := gen_random_uuid();
  event_undated uuid := gen_random_uuid();
  event_unlinked uuid := gen_random_uuid();
  created jsonb;
  history uuid[];
begin
  if has_function_privilege('anon','public.create_team_venue(uuid,uuid,text,text,text)','EXECUTE')
    or has_function_privilege('anon','public.get_venue_event_history(uuid,uuid)','EXECUTE') then
    raise exception 'Anonymous venue RPC access.';
  end if;
  insert into auth.users(id) values (owner_user),(admin_user),(member_user),(other_user);
  insert into public.teams(id,name,created_by) values
    (fixture_team,'Temporary venue team',owner_user),(other_team,'Temporary other team',other_user);
  insert into public.team_members(team_id,user_id,role,display_name) values
    (fixture_team,owner_user,'owner','Temporary owner'),(fixture_team,admin_user,'admin','Temporary admin'),
    (fixture_team,member_user,'member','Temporary member'),(other_team,other_user,'owner','Temporary other');

  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',owner_user::text,true);
  set local role authenticated;
  created := public.create_team_venue(venue_key,fixture_team,'  Temporary venue  ','  Tokyo  ',E'\tTemporary introduction\n');
  if created->>'id' is distinct from venue_key::text or created->>'name' is distinct from 'Temporary venue'
    or created->>'address' is distinct from 'Tokyo' or created->>'description' is distinct from 'Temporary introduction'
    or created->>'created_at' is null then
    raise exception 'Venue fields were missing or normalized incorrectly.';
  end if;
  if public.create_team_venue(venue_key,fixture_team,'Temporary venue','Tokyo','Temporary introduction') is distinct from created
    or (select count(*) from public.venues where team_id=fixture_team) <> 1 then
    raise exception 'Venue replay returned different content or wrote a second row.';
  end if;
  if exists (select 1 from public.get_venue_event_history(fixture_team,venue_key)) then
    raise exception 'New venue had an unlinked event.';
  end if;
  begin
    perform public.create_team_venue(venue_key,fixture_team,'Changed','Tokyo','Temporary introduction');
    raise exception 'Expected conflicting venue ID rejection.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.create_team_venue(gen_random_uuid(),fixture_team,E'\t\n',null,null);
    raise exception 'Expected blank name rejection.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.create_team_venue(gen_random_uuid(),fixture_team,'Long',repeat('a',301),null);
    raise exception 'Expected overlong location rejection.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.create_team_venue(gen_random_uuid(),fixture_team,'Long',null,repeat('a',2001));
    raise exception 'Expected overlong introduction rejection.';
  exception when invalid_parameter_value then null; end;
  begin
    insert into public.venues(team_id,name) values (fixture_team,'Direct');
    raise exception 'Expected direct venue write rejection.';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',admin_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',admin_user::text,true);
  created := public.create_team_venue(gen_random_uuid(),fixture_team,'Temporary second venue',' ',null);
  if created->>'name' is distinct from 'Temporary second venue'
    or created->'address' is distinct from 'null'::jsonb or created->'description' is distinct from 'null'::jsonb then
    raise exception 'Admin create with optional fields failed.';
  end if;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',admin_user,'role','authenticated','is_anonymous',true)::text,true);
  begin
    perform public.create_team_venue(gen_random_uuid(),fixture_team,'Anonymous',null,null);
    raise exception 'Expected anonymous Auth account rejection.';
  exception when insufficient_privilege then null; end;

  reset role;
  insert into public.halls(id,team_id,venue_id,name) values
    (hall_one,fixture_team,venue_key,'Temporary hall one'),(hall_two,fixture_team,venue_key,'Temporary hall two');
  insert into public.map_templates(team_id,hall_id,name)
    select team_id,id,name from public.halls where team_id=fixture_team;
  insert into public.template_versions(team_id,template_id,version,status,cells,units,content_hash,published_at)
    select team_id,id,1,'published','[{}]'::jsonb,'[{}]'::jsonb,repeat('a',64),now()
    from public.map_templates where team_id=fixture_team;
  insert into public.events(id,team_id,name,starts_at,status) values
    (event_latest,fixture_team,'Temporary latest event',now(),'active'),
    (event_older,fixture_team,'Temporary older event',now()-interval '1 day','closed'),
    (event_undated,fixture_team,'Temporary undated event',null,'draft'),
    (event_unlinked,fixture_team,'Temporary unlinked event',now(),'draft');
  insert into public.event_maps(team_id,event_id,hall_id,template_version_id,name)
    select t.team_id,linked.id,t.hall_id,v.id,'Temporary snapshot'
    from public.map_templates t join public.template_versions v on v.team_id=t.team_id and v.template_id=t.id
    cross join lateral unnest(case when t.hall_id=hall_one then array[event_latest,event_older,event_undated]
      else array[event_latest] end) linked(id)
    where t.team_id=fixture_team;
  insert into public.event_members(team_id,event_id,user_id,role)
    values (fixture_team,event_latest,member_user,'viewer');

  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',owner_user::text,true);
  set local role authenticated;
  select array_agg(h.id) into history from public.get_venue_event_history(fixture_team,venue_key) h;
  if history is distinct from array[event_latest,event_older,event_undated] then
    raise exception 'History did not sort, deduplicate multiple halls, or exclude unlinked events.';
  end if;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',member_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',member_user::text,true);
  select array_agg(h.id) into history from public.get_venue_event_history(fixture_team,venue_key) h;
  if history is distinct from array[event_latest] then
    raise exception 'History bypassed event membership visibility.';
  end if;
  begin
    perform public.create_team_venue(gen_random_uuid(),fixture_team,'Denied member create',null,null);
    raise exception 'Expected ordinary member create rejection.';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',other_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',other_user::text,true);
  if exists (select 1 from public.venues where id=venue_key)
    or exists (select 1 from public.get_venue_event_history(fixture_team,venue_key)) then
    raise exception 'Foreign team could read venue or history.';
  end if;
  begin
    perform public.create_team_venue(venue_key,fixture_team,'Temporary venue','Tokyo','Temporary introduction');
    raise exception 'Expected foreign team create rejection.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.create_team_venue(venue_key,other_team,'Temporary venue','Tokyo','Temporary introduction');
    raise exception 'Expected foreign venue ID collision rejection.';
  exception when invalid_parameter_value then null; end;

  reset role;
  update public.team_members set status='revoked' where team_id=fixture_team and user_id=owner_user;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',owner_user::text,true);
  set local role authenticated;
  begin
    perform public.create_team_venue(venue_key,fixture_team,'Temporary venue','Tokyo','Temporary introduction');
    raise exception 'Expected revoked owner replay rejection.';
  exception when insufficient_privilege then null; end;
end;
$$;
rollback;
select 'Venue create, replay, validation, privileges and deduplicated venue history passed. All fixtures rolled back.' as verification;
