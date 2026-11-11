-- Apply after membership-roles.sql. All test changes roll back.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $$
declare
  v_owner uuid:=gen_random_uuid(); v_admin uuid:=gen_random_uuid();
  v_scoped_admin uuid:=gen_random_uuid(); v_guest uuid:=gen_random_uuid();
  v_team_guest uuid:=gen_random_uuid(); v_revoked uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid(); v_other_event uuid:=gen_random_uuid();
  v_other_team uuid:=gen_random_uuid(); v_unrelated uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid(); v_hall uuid:=gen_random_uuid(); v_template uuid:=gen_random_uuid();
  v_version uuid:=gen_random_uuid(); v_map uuid:=gen_random_uuid(); v_booth uuid:=gen_random_uuid();
  v_request uuid:=gen_random_uuid(); v_task uuid:=gen_random_uuid(); v_message uuid:=gen_random_uuid();
  v_join uuid:=gen_random_uuid(); v_save uuid:=gen_random_uuid();
  v_geometry jsonb:='{"x":0.1,"y":0.1,"width":0.1,"height":0.1}';
  v_row jsonb; v_settings jsonb;
begin
  insert into auth.users(id) values(v_owner),(v_admin),(v_scoped_admin),(v_guest),(v_team_guest),(v_revoked);
  insert into public.teams(id,name,created_by) values(v_team,'Membership test team',v_owner),(v_other_team,'Unrelated team',v_owner);
  insert into public.team_members(team_id,user_id,role,status,display_name) values
    (v_team,v_owner,'owner','active','Creator'),(v_team,v_revoked,'member','revoked','Revoked');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Scoped activity'),
    (v_other_event,v_team,'Second activity'),(v_unrelated,v_other_team,'Unrelated activity');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Team venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'Team hall');
  insert into public.map_templates(id,team_id,hall_id,name) values(v_template,v_team,v_hall,'Team template');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(v_version,v_team,v_template,1,'published',
      jsonb_build_array(jsonb_build_object('id','one','prefix','A','number',1,'split','single','geometry',v_geometry)),
      jsonb_build_array(jsonb_build_object('id','one:single','cellId','one','prefix','A','number',1,'suffix','','code','A-01','hitArea',v_geometry)),
      '{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name)
    values(v_map,v_team,v_other_event,v_hall,v_version,'Field map');
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,normalized_booth_code,geometry)
    values(v_booth,v_team,v_other_event,v_map,'one','A-01',v_geometry);
  insert into public.source_requests(id,team_id,event_id,payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id)
    values(v_request,v_team,v_other_event,repeat('a',64),'A-01','Field book',1,v_booth);
  insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id)
    values(v_task,v_team,v_other_event,v_request,v_booth);

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'is_anonymous',false)::text,true);
  set local role authenticated;
  v_settings:=public.save_access_role_settings(v_team,v_event,0,true,'  Ｅｖｅｎｔ－ａｄｍｉｎ  ','admin',v_save);
  if v_settings->>'passphrase' is distinct from 'Event-admin' or v_settings->>'joinRole' is distinct from 'admin'
    or public.save_access_role_settings(v_team,v_event,0,true,'Event-admin','admin',v_save) is distinct from v_settings then
    raise exception 'Manager phrase reveal or idempotent role setting failed.';
  end if;
  perform public.save_access_role_settings(v_team,null,0,true,'Team-admin','admin',gen_random_uuid());
  reset role;
  if (select result ? 'passphrase' from private.access_command_receipts where (user_id,operation_id)=(v_owner,v_save)) then
    raise exception 'The receipt stored a recoverable phrase.';
  end if;

  perform set_config('request.jwt.claim.sub',v_scoped_admin::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_scoped_admin,'is_anonymous',false)::text,true);
  set local role authenticated;
  if public.join_by_passphrase('event','Event-admin','Event admin',gen_random_uuid())->>'membershipKind' is distinct from 'event_guest' then
    raise exception 'Event phrase did not create an event-only membership.';
  end if;
  if (select count(*) from public.events)<>1 or (select count(*) from public.teams)<>0
    or public.field_snapshot(v_team,v_event)->>'canFinalize' is distinct from 'true'
    or public.get_map_asset_capabilities(v_team,v_event)->>'canEditActivity' is distinct from 'true'
    or public.get_map_asset_capabilities(v_team,v_event)->>'canEditTemplates' is distinct from 'false'
    or jsonb_array_length(public.list_activity_map_assets(v_team,v_event)->'halls')<>1 then
    raise exception 'Event manager received the wrong role or scope.';
  end if;
  begin
    perform public.get_access_settings(v_team,null);
    raise exception 'Event manager saw the team phrase.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.list_activity_map_assets(v_team,v_other_event);
    raise exception 'Event manager read another activity’s management assets.';
  exception when insufficient_privilege then null; end;
  perform public.save_access_role_settings(v_team,v_event,1,true,'Event-guest','guest',gen_random_uuid());
  reset role;

  perform set_config('request.jwt.claim.sub',v_guest::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_guest,'is_anonymous',false)::text,true);
  set local role authenticated;
  v_row:=public.join_by_passphrase('event','Event-guest','Event guest',v_join);
  if v_row->>'membershipKind' is distinct from 'event_guest'
    or public.list_my_access_spaces()->'events'->0->>'role' is distinct from 'viewer'
    or public.field_snapshot(v_team,v_event)->>'canWrite' is distinct from 'true'
    or public.field_snapshot(v_team,v_event)->>'canFinalize' is distinct from 'false' then
    raise exception 'Event guest role did not match ordinary field rights.';
  end if;
  begin
    perform public.get_access_settings(v_team,v_event);
    raise exception 'Event guest saw the event phrase.';
  exception when insufficient_privilege then null; end;
  reset role;

  perform set_config('request.jwt.claim.sub',v_admin::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_admin,'is_anonymous',false)::text,true);
  set local role authenticated;
  v_row:=public.join_by_passphrase('team','Team-admin','Team admin',gen_random_uuid());
  if v_row->>'ok' is distinct from 'true'
    or (select count(*) from public.events)<>2 or
    public.get_map_asset_capabilities(v_team,v_other_event)->>'canManageCatalogue' is distinct from 'true'
    or public.get_map_asset_capabilities(v_team,v_other_event)->>'canEditActivity' is distinct from 'true' then
    raise exception 'Team manager was not granted the creator management capability.';
  end if;
  perform public.save_access_role_settings(v_team,null,1,true,'Team-member','member',gen_random_uuid());
  reset role;

  perform set_config('request.jwt.claim.sub',v_guest::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_guest,'is_anonymous',false)::text,true);
  set local role authenticated;
  v_row:=public.join_by_passphrase('team','Team-member','Event guest',gen_random_uuid());
  if v_row->>'membershipKind' is distinct from 'member'
    or public.join_by_passphrase('event','Event-guest','Event guest',v_join)->>'membershipKind' is distinct from 'member'
    or (select count(*) from public.events)<>2 or
    public.get_map_asset_capabilities(v_team,v_other_event)->>'canEditActivity' is distinct from 'false' or
    public.get_map_asset_capabilities(v_team,v_other_event)->>'canEditTemplates' is distinct from 'false' or
    public.get_map_asset_capabilities(v_team,v_other_event)->>'canManageCatalogue' is distinct from 'false' then
    raise exception 'Formal ordinary membership did not replace the event grant.';
  end if;
  if not exists(select 1 from jsonb_array_elements(public.get_event_members(v_team,v_other_event)->'members') m
    where m->>'userId'=v_guest::text and m->>'teamRole'='member' and m->>'role'='runner') then
    raise exception 'Derived team member missing from second activity roster.';
  end if;
  perform public.field_command(v_team,v_other_event,gen_random_uuid(),jsonb_build_object('type','claim','items',
    jsonb_build_array(jsonb_build_object('taskId',v_task,'version','1'))));
  perform public.save_field_presence(v_team,v_other_event,v_guest,v_venue);
  reset role;
  if not exists(select 1 from public.event_members where (team_id,event_id,user_id)=(v_team,v_event,v_guest) and absorbed_at is not null)
    or exists(select 1 from public.event_members where (team_id,event_id,user_id)=(v_team,v_other_event,v_guest))
    or (select assigned_to from public.booth_tasks where id=v_task) is distinct from v_guest then
    raise exception 'Historical grant was lost or a derived assignment required a direct grant.';
  end if;

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'is_anonymous',false)::text,true);
  set local role authenticated;
  perform public.send_field_chat_message(v_team,v_other_event,v_message,v_owner,'message','Team-wide access',
    null,array[]::text[],array[v_guest],false,null);
  perform public.save_access_role_settings(v_team,null,2,true,'Team-guest','guest',gen_random_uuid());
  reset role;
  if not exists(select 1 from private.field_chat_mentions where (team_id,event_id,message_id,user_id)=(v_team,v_other_event,v_message,v_guest))
    or not(v_guest=any(private.field_venue_members(v_team,v_other_event,v_venue))) then
    raise exception 'Derived team membership was omitted from field chat or presence.';
  end if;

  perform set_config('request.jwt.claim.sub',v_team_guest::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_team_guest,'is_anonymous',false)::text,true);
  set local role authenticated;
  v_row:=public.join_by_passphrase('team','Team-guest','Team guest',gen_random_uuid());
  if v_row->>'ok' is distinct from 'true'
    or jsonb_array_length(public.list_my_access_spaces()->'events')<>2
    or public.list_my_access_spaces()->'teams'->0->>'role' is distinct from 'guest'
    or public.field_snapshot(v_team,v_other_event)->>'canWrite' is distinct from 'true' then
    raise exception 'Team guest role or inherited field scope is incorrect.';
  end if;
  reset role;

  perform set_config('request.jwt.claim.sub',v_revoked::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_revoked,'is_anonymous',false)::text,true);
  set local role authenticated;
  if public.join_by_passphrase('team','Team-guest','Revoked',gen_random_uuid())->>'ok' is distinct from 'false' then
    raise exception 'A phrase restored revoked team membership.';
  end if;
  reset role;
end $$;

select 'Team and scoped activity roles, passphrase reveal, promotion, assignee, mentions, and presence passed.' as verification;
rollback;
