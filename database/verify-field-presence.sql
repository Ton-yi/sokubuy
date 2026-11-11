-- Run after field-presence.sql as the database administrator. All fixtures roll back.
begin;
do $$
declare
  owner_user uuid := gen_random_uuid();
  runner_user uuid := gen_random_uuid();
  outside_user uuid := gen_random_uuid();
  team_key uuid := gen_random_uuid();
  event_key uuid := gen_random_uuid();
  other_event uuid := gen_random_uuid();
  venue_key uuid := gen_random_uuid();
  other_venue uuid := gen_random_uuid();
  unpublished_venue uuid := gen_random_uuid();
  marks jsonb;
  cells jsonb := '[{"id":"a","prefix":"Ａ","number":1,"split":"single","geometry":{"x":0,"y":0,"width":0.3,"height":0.3}}]';
  rules jsonb := '{"format":"hyphenated","numberWidth":2}';
begin
  if has_function_privilege('anon','public.get_field_presence(uuid,uuid,uuid)','EXECUTE')
    or has_function_privilege('authenticated','private.field_venue_members(uuid,uuid,uuid)','EXECUTE')
    or has_table_privilege('authenticated','private.field_presence','SELECT,INSERT,UPDATE,DELETE') then
    raise exception 'Venue marks have excessive grants.';
  end if;
  insert into auth.users(id) values (owner_user),(runner_user),(outside_user);
  insert into public.teams(id,name,created_by) values (team_key,'Venue mark test team',owner_user);
  insert into public.team_members(team_id,user_id,role,display_name) values
    (team_key,owner_user,'owner','Owner'),(team_key,runner_user,'member','Runner'),(team_key,outside_user,'member','Other activity');
  insert into public.events(id,team_id,name,status) values
    (event_key,team_key,'Venue mark test event','prepared'),(other_event,team_key,'Other activity','prepared');
  insert into public.event_members(team_id,event_id,user_id,role) values
    (team_key,event_key,runner_user,'runner'),(team_key,other_event,outside_user,'runner');
  insert into public.venues(id,team_id,name) values
    (venue_key,team_key,'First venue'),(other_venue,team_key,'Second venue'),(unpublished_venue,team_key,'Unpublished venue');

  perform set_config('request.jwt.claims','{"is_anonymous":false}',true);
  perform set_config('request.jwt.claim.sub',owner_user::text,true);
  set local role authenticated;
  perform public.publish_event_map(team_key,event_key,gen_random_uuid(),venue_key,gen_random_uuid(),'Hall A','Map A',cells,rules);
  perform public.publish_event_map(team_key,event_key,gen_random_uuid(),other_venue,gen_random_uuid(),'Hall B','Map B',cells,rules);
  reset role;

  perform set_config('request.jwt.claim.sub',runner_user::text,true);
  set local role authenticated;
  begin
    perform public.save_field_presence(team_key,event_key,owner_user,venue_key);
    raise exception 'Venue could be marked on behalf of another user.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.save_field_presence(team_key,event_key,runner_user,unpublished_venue);
    raise exception 'Marking accepted a venue outside the published activity.';
  exception when invalid_parameter_value then null; end;
  marks := public.save_field_presence(team_key,event_key,runner_user,venue_key);
  if jsonb_array_length(marks)<>1 or marks->0->>'venueId' is distinct from venue_key::text then
    raise exception 'Venue mark was not recorded.';
  end if;
  reset role;
  if private.field_venue_members(team_key,event_key,venue_key)<>array[runner_user]
    or cardinality(private.field_venue_members(team_key,other_event,venue_key))<>0 then
    raise exception 'Venue mention did not match only the correct activity.';
  end if;

  set local role authenticated;
  perform public.save_field_presence(team_key,event_key,runner_user,other_venue);
  reset role;
  if private.field_venue_members(team_key,event_key,other_venue)<>array[runner_user]
    or cardinality(private.field_venue_members(team_key,event_key,venue_key))<>0 then
    raise exception 'Changing venues did not replace the previous mark.';
  end if;

  set local role authenticated;
  perform set_config('request.jwt.claim.sub',owner_user::text,true);
  marks := public.get_field_presence(team_key,event_key,owner_user);
  if marks->0->>'userId' is distinct from runner_user::text or marks->0->>'markedAt' is null then
    raise exception 'The activity peer did not see the mark and its time.';
  end if;
  perform set_config('request.jwt.claim.sub',outside_user::text,true);
  begin
    perform public.get_field_presence(team_key,event_key,outside_user);
    raise exception 'Another activity could read venue marks.';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub',runner_user::text,true);
  if public.save_field_presence(team_key,event_key,runner_user,null)<>'[]'::jsonb then
    raise exception 'Clearing did not remove the mark.';
  end if;
  perform public.save_field_presence(team_key,event_key,runner_user,venue_key);
  reset role;

  update public.event_members set status='revoked' where (team_id,event_id,user_id)=(team_key,event_key,runner_user);
  if cardinality(private.field_venue_members(team_key,event_key,venue_key))<>0 then
    raise exception 'A removed member still matches.';
  end if;
  perform set_config('request.jwt.claim.sub',owner_user::text,true);
  set local role authenticated;
  if public.get_field_presence(team_key,event_key,owner_user)<>'[]'::jsonb then
    raise exception 'A removed member is still displayed.';
  end if;
  reset role;
end;
$$;
rollback;
select 'Venue marking passed account, activity, venue replacement, clear and revoked-member checks. Fixtures rolled back.' as verification;
