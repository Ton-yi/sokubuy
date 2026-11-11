-- Run after field-presence.sql, field-deferrals.sql and field-deferral-outcomes.sql. Fixtures roll back.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $$
declare
  v_owner uuid:=gen_random_uuid(); v_runner uuid:=gen_random_uuid();
  v_viewer uuid:=gen_random_uuid(); v_outside uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid(); v_hall uuid:=gen_random_uuid(); v_template uuid:=gen_random_uuid();
  v_version uuid:=gen_random_uuid(); v_map uuid:=gen_random_uuid(); v_booth uuid:=gen_random_uuid();
  v_request uuid:=gen_random_uuid(); v_task uuid:=gen_random_uuid(); v_op uuid:=gen_random_uuid();
  v_geometry jsonb:='{"x":0.1,"y":0.1,"width":0.1,"height":0.1}';
  v_schedule jsonb:='{"kind":"schedule","revision":"0","startsAt":"2026-11-15T10:00:00+09:00","endsAt":"2026-11-15T17:00:00+09:00"}';
  v_save jsonb; v_row jsonb; v_resolve jsonb; v_result jsonb;
begin
  insert into auth.users(id) values(v_owner),(v_runner),(v_viewer),(v_outside);
  insert into public.teams(id,name,created_by) values(v_team,'Temporary deferral verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name) values
    (v_team,v_owner,'owner','Owner'),(v_team,v_runner,'member','Runner'),(v_team,v_viewer,'member','Viewer');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Temporary deferral event');
  insert into public.event_members(team_id,event_id,user_id,role) values
    (v_team,v_event,v_owner,'lead'),(v_team,v_event,v_runner,'runner'),(v_team,v_event,v_viewer,'viewer');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'East venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East hall');
  insert into public.map_templates(id,team_id,hall_id,name) values(v_template,v_team,v_hall,'Deferral template');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(v_version,v_team,v_template,1,'published',
      jsonb_build_array(jsonb_build_object('id','one','prefix','A','number',1,'split','single','geometry',v_geometry)),
      jsonb_build_array(jsonb_build_object('id','one:single','cellId','one','prefix','A','number',1,'suffix','','code','A-01','hitArea',v_geometry)),
      '{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name)
    values(v_map,v_team,v_event,v_hall,v_version,'Deferral map');
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,normalized_booth_code,geometry)
    values(v_booth,v_team,v_event,v_map,'one','A-01',v_geometry);
  insert into public.source_requests(id,team_id,event_id,payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id)
    values(v_request,v_team,v_event,repeat('b',64),'A-01','Signed book',1,v_booth);
  insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id,assigned_to,execution_status,result_status)
    values(v_task,v_team,v_event,v_request,v_booth,v_runner,'done','purchased');
  insert into public.purchase_records(team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,result_status,recorded_by,note)
    values(v_team,v_event,v_task,v_request,1,500,'purchased',v_runner,'Bought before signing');

  set local role authenticated;
  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  perform set_config('request.jwt.claims','{"is_anonymous":false}',true);
  begin
    perform public.write_field_deferral(v_team,v_event,gen_random_uuid(),v_schedule);
    raise exception 'Runner changed event hours';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  if public.write_field_deferral(v_team,v_event,gen_random_uuid(),v_schedule)->>'scheduleRevision' is distinct from '1' then
    raise exception 'Schedule revision was not advanced';
  end if;

  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  v_save:=jsonb_build_object('kind','save','taskId',v_task,'revision',null,'dueAt','2026-11-15T11:00:00+09:00',
    'leadMinutes',10,'messageTemplate','{booth} at {time}, {lead} minutes','signingNote','Blue tote',
    'audience',jsonb_build_object('kind','self'));
  begin
    perform public.write_field_deferral(v_team,v_event,gen_random_uuid(),v_save||'{"dueAt":"2026-11-15T10:59:59+09:00"}');
    raise exception 'Allowed follow-up before start plus one hour';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.write_field_deferral(v_team,v_event,gen_random_uuid(),v_save||'{"dueAt":"2026-11-15T18:00:01+09:00"}');
    raise exception 'Allowed follow-up after end plus one hour';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.write_field_deferral(v_team,v_event,gen_random_uuid(),v_save||'{"leadMinutes":12}');
    raise exception 'Allowed non-step lead time';
  exception when invalid_parameter_value then null; end;
  v_row:=public.write_field_deferral(v_team,v_event,v_op,v_save)->'rows'->0;
  if v_row->>'revision' is distinct from '1' or v_row->>'notifyMe' is distinct from 'true' or v_row->>'signingNote' is distinct from 'Blue tote' then
    raise exception 'Personal deferral was not returned';
  end if;
  if (public.write_field_deferral(v_team,v_event,v_op,v_save)->'rows'->0->>'revision') is distinct from '1' then
    raise exception 'Retry applied twice';
  end if;
  begin
    perform public.write_field_deferral(v_team,v_event,v_op,v_save||'{"signingNote":"conflicting replay"}');
    raise exception 'Same command ID accepted different input';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.write_field_deferral(v_team,v_event,gen_random_uuid(),v_save);
    raise exception 'Stale schedule edit accepted';
  exception when serialization_failure then null; end;

  perform set_config('request.jwt.claim.sub',v_viewer::text,true);
  v_row:=public.get_field_deferrals(v_team,v_event)->'rows'->0;
  if v_row->>'notifyMe' is distinct from 'false' or v_row->>'canEdit' is distinct from 'false' then
    raise exception 'Self reminder leaked or viewer gained edit capability';
  end if;
  begin
    perform public.write_field_deferral(v_team,v_event,gen_random_uuid(),v_save||'{"revision":"1"}');
    raise exception 'Viewer was able to write deferral';
  exception when insufficient_privilege then null; end;
  begin
    update public.field_deferrals set signing_note='direct write' where task_id=v_task;
    raise exception 'Browser role was able to write table';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  begin
    perform public.write_field_deferral(v_team,v_event,gen_random_uuid(),v_save||jsonb_build_object(
      'revision','1','audience',jsonb_build_object('kind','person','userId',v_outside)));
    raise exception 'Reminder accepted outside recipient';
  exception when invalid_parameter_value then null; end;
  perform public.write_field_deferral(v_team,v_event,gen_random_uuid(),v_save||jsonb_build_object(
    'revision','1','audience',jsonb_build_object('kind','venue','venueId',v_venue),'dueAt','2026-11-15T18:00:00+09:00'));
  perform set_config('request.jwt.claim.sub',v_viewer::text,true);
  if public.get_field_deferrals(v_team,v_event)->'rows'->0->>'notifyMe' is distinct from 'false' then
    raise exception 'Unmarked member was a venue recipient';
  end if;
  perform public.save_field_presence(v_team,v_event,v_viewer,v_venue);
  if public.get_field_deferrals(v_team,v_event)->'rows'->0->>'notifyMe' is distinct from 'true' then
    raise exception 'Venue reminder failed after explicit mark';
  end if;
  perform set_config('request.jwt.claim.sub',v_outside::text,true);
  begin
    perform public.get_field_deferrals(v_team,v_event);
    raise exception 'Outside account read activity deferrals';
  exception when insufficient_privilege then null; end;
  if exists(select 1 from public.field_deferrals where event_id=v_event) then
    raise exception 'Realtime source table exposed outside activity';
  end if;

  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  if jsonb_array_length(public.write_field_deferral(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'kind','remove','taskId',v_task,'revision','2'))->'rows')<>0 then
    raise exception 'Removal did not clear active deferral';
  end if;
  if public.get_field_deferrals(v_team,v_event)->'outcomes' is distinct from '[]'::jsonb then
    raise exception 'Legacy removal incorrectly acquired a signing outcome';
  end if;

  reset role;
  update public.events set starts_at=null,ends_at=null where id=v_event;
  set local role authenticated;
  v_save:=v_save||'{"dueAt":"2027-02-01T08:00:00+09:00"}';
  v_result:=public.write_field_deferral(v_team,v_event,gen_random_uuid(),v_save);
  if v_result->'rows'->0->>'revision' is distinct from '4' then
    raise exception 'Deferral without a configured activity time was not scheduled';
  end if;
  v_resolve:=jsonb_build_object('kind','resolve','taskId',v_task,'revision','4','resolution','signed');
  perform set_config('request.jwt.claim.sub',v_viewer::text,true);
  begin
    perform public.write_field_deferral(v_team,v_event,gen_random_uuid(),v_resolve);
    raise exception 'Viewer resolved a signing follow-up';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  begin
    perform public.write_field_deferral(v_team,v_event,gen_random_uuid(),v_resolve||'{"revision":"3"}');
    raise exception 'Stale signing resolution succeeded';
  exception when serialization_failure then null; end;
  v_op:=gen_random_uuid();
  v_result:=public.write_field_deferral(v_team,v_event,v_op,v_resolve);
  if v_result->'rows' is distinct from '[]'::jsonb
    or v_result->'outcomes'->0->>'resolution' is distinct from 'signed'
    or v_result->'outcomes'->0->>'signingNote' is distinct from 'Blue tote'
    or not exists(select 1 from public.field_deferrals where task_id=v_task and removed_at is not null and revision=5) then
    raise exception 'Signing result did not retain the note and deactivate reminders';
  end if;
  if public.write_field_deferral(v_team,v_event,v_op,v_resolve)->'outcomes' is distinct from v_result->'outcomes' then
    raise exception 'Signing command retry changed the recorded outcome';
  end if;

  reset role;
  update public.events set starts_at='2026-11-15T10:00:00+09:00' where id=v_event;
  set local role authenticated;
  v_result:=public.write_field_deferral(v_team,v_event,gen_random_uuid(),v_save);
  if v_result->'rows'->0->>'revision' is distinct from '6' or v_result->'outcomes' is distinct from '[]'::jsonb then
    raise exception 'Only a start time was present and the new follow-up could not reopen';
  end if;
  v_result:=public.write_field_deferral(v_team,v_event,gen_random_uuid(),v_resolve||'{"revision":"6","resolution":"cancelled"}');
  if v_result->'rows' is distinct from '[]'::jsonb
    or v_result->'outcomes'->0->>'resolution' is distinct from 'cancelled'
    or not exists(select 1 from public.field_deferrals where task_id=v_task and removed_at is not null and revision=7) then
    raise exception 'Cancellation was not distinct from signing or left reminders active';
  end if;
  if not exists(select 1 from public.booth_tasks where id=v_task and execution_status='done' and result_status='purchased' and version=1)
    or not exists(select 1 from public.purchase_records where task_id=v_task and amount_minor=500 and note='Bought before signing') then
    raise exception 'Deferral modified the original purchase';
  end if;
  reset role;
  if (select count(*) from private.field_deferral_outcomes where task_id=v_task)<>2 then
    raise exception 'Reopening a follow-up discarded its prior signing result';
  end if;
end $$;
rollback;
select 'Field deferrals: optional activity hours, signing and cancellation history, independent purchases, audience and concurrency checks passed.' as verification;
