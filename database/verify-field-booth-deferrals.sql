-- Verify one return visit across multiple customer rows, with stable notification identity.
begin;

create function pg_temp.day_access_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_other uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_due timestamptz:=now()+interval '1 minute';
  v_day2 date:=(v_due at time zone 'Asia/Tokyo')::date;
  v_day1 date:=v_day2-2;
  v_subscription uuid:=gen_random_uuid();
  v_cells constant jsonb:='[{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}}]';
  v_add constant jsonb:='{"type":"add","itemName":"Day purchase","customerName":"Customer","quantity":1,"unitPriceMinor":500,"note":""}';
  v_map1 uuid:=gen_random_uuid(); v_map2 uuid:=gen_random_uuid(); v_booth1 uuid:=gen_random_uuid(); v_booth2 uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid(); v_version uuid:=gen_random_uuid();
  v_units jsonb:=jsonb_build_array(jsonb_build_object('id','one:single','cellId','one','prefix','A','number',1,'suffix','','code','A-01','hitArea',v_cells#>'{0,geometry}')); v_task1 uuid; v_task2 uuid;
  v_cmd jsonb; v_result jsonb; v_receipt uuid:=gen_random_uuid(); v_original uuid;
  v_third uuid; v_undated_map uuid:=gen_random_uuid(); v_undated_booth uuid:=gen_random_uuid();
  v_undated_task uuid; v_legacy_task uuid; v_stable uuid; v_count integer; v_stale boolean:=false; v_denied boolean:=false;
begin
  insert into auth.users(id) values(v_owner);
  insert into public.teams(id,name,created_by) values(v_team,'Day access test',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name) values(v_team,v_owner,'owner','Owner');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Two days'),(v_other,v_team,'Other activity');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'Hall');
  insert into private.field_push_subscriptions(id,user_id,endpoint,p256dh,auth_secret,enrolled_at)
    values(v_subscription,v_owner,'https://fcm.googleapis.com/wp/day-access-'||v_subscription,
      repeat('B',87),repeat('C',22),now()-interval '1 minute');

  insert into public.event_days(team_id,event_id,day) values(v_team,v_event,v_day1),(v_team,v_event,v_day2);
  insert into public.map_templates(id,team_id,hall_id,name) values(v_template,v_team,v_hall,'Fixture template');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(v_version,v_team,v_template,1,'published',v_cells,v_units,'{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name,event_day) values
    (v_map1,v_team,v_event,v_hall,v_version,'Day 1',v_day1),
    (v_map2,v_team,v_event,v_hall,v_version,'Day 2',v_day2);
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry) values
    (v_booth1,v_team,v_event,v_map1,'one','','A-01',v_cells#>'{0,geometry}'),
    (v_booth2,v_team,v_event,v_map2,'one','','A-01',v_cells#>'{0,geometry}');
  set local role authenticated;
  perform pg_temp.day_access_actor(v_owner);
  v_task1:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth1))->>'taskId')::uuid;
  v_task2:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth2))->>'taskId')::uuid;
  v_third:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth2,'customerName','Other customer'))->>'taskId')::uuid;
  v_cmd:=jsonb_build_object('kind','save','boothId',v_booth2,'taskId',v_task2,'eventDay',v_day2,
    'dueAt',v_due,'leadMinutes',5,'messageTemplate','{booth} {time}','signingNote','Return to the stall','audience',jsonb_build_object('kind','all'),'revision',null);
  v_result:=public.write_field_booth_deferral(v_team,v_event,v_receipt,v_cmd);
  v_original:=(v_result#>>'{rows,0,deferralId}')::uuid;
  if v_original is null or jsonb_array_length(v_result->'rows')<>1 or v_result#>>'{rows,0,boothId}'<>v_booth2::text then
    raise exception 'Missing booth reminder.';
  end if;
  if public.write_field_booth_deferral(v_team,v_event,v_receipt,v_cmd)#>>'{rows,0,revision}' <>'1' then raise exception 'Retry changed revision.'; end if;
  v_cmd:=v_cmd||jsonb_build_object('taskId',v_third,'revision','1','signingNote','Updated from sibling');
  v_result:=public.write_field_booth_deferral(v_team,v_event,gen_random_uuid(),v_cmd);
  if jsonb_array_length(v_result->'rows')<>1 or v_result#>>'{rows,0,revision}'<>'2' or v_result#>>'{rows,0,deferralId}'<>v_original::text then
    raise exception 'Editing a sibling created another reminder.';
  end if;
  begin perform public.write_field_booth_deferral(v_team,v_event,gen_random_uuid(),v_cmd);
  exception when serialization_failure then v_stale:=true; end;
  begin perform public.write_field_booth_deferral(v_team,v_event,gen_random_uuid(),v_cmd||jsonb_build_object('taskId',v_task1));
  exception when insufficient_privilege then v_denied:=true; end;
  if not v_stale or not v_denied then raise exception 'Stale or mismatched booth writes were accepted.'; end if;
  reset role;
  select count(*) into v_count from private.field_deferral_push_candidates(v_subscription,'deferral',v_team,v_event,v_original);
  if v_count<>1 then raise exception 'Expected one push for the whole booth.'; end if;
  update public.booth_tasks set archived_at=now() where id=v_task2;
  set local role authenticated;
  v_result:=public.get_field_booth_deferrals(v_team,v_event);
  if v_result#>>'{rows,0,taskId}'<>v_third::text or v_result#>>'{rows,0,deferralId}'<>v_original::text then raise exception 'Delivery changed when a customer was removed.'; end if;
  v_result:=public.write_field_booth_deferral(v_team,v_event,gen_random_uuid(),jsonb_build_object('kind','resolve','boothId',v_booth2,'eventDay',v_day2,
    'taskId',v_third,'revision','2','resolution','signed'));
  if jsonb_array_length(v_result->'rows')<>0 or v_result#>>'{outcomes,0,resolution}'<>'signed' then raise exception 'Failed to resolve the booth.'; end if;
  v_cmd:=jsonb_build_object('kind','save','taskId',v_task1,'dueAt',v_due-interval '2 days','leadMinutes',5,'messageTemplate','{booth}','audience',jsonb_build_object('kind','self'));
  perform public.write_field_deferral(v_team,v_event,gen_random_uuid(),v_cmd);
  v_result:=public.get_field_booth_deferrals(v_team,v_event);
  if v_result#>>'{rows,0,legacy}'<>'true' then raise exception 'Legacy reminder lost.'; end if;
  v_result:=public.write_field_booth_deferral(v_team,v_event,gen_random_uuid(),v_cmd||jsonb_build_object('boothId',v_booth1,'eventDay',v_day1,
    'legacyTaskId',v_task1,'revision','1'));
  if jsonb_array_length(v_result->'rows')<>1 or v_result#>>'{rows,0,legacy}'<>'false' or v_result#>>'{rows,0,deferralId}'<>v_task1::text then
    raise exception 'Legacy reminder not adopted with original delivery identity.'; end if;
  reset role;
  update public.booth_tasks set archived_at=now() where id=v_task1;
  set local role authenticated;
  v_result:=public.write_field_booth_deferral(v_team,v_event,gen_random_uuid(),jsonb_build_object('kind','resolve','boothId',v_booth1,
    'eventDay',v_day1,'taskId',v_task1,'revision','2','resolution','cancelled'));
  if jsonb_array_length(v_result->'rows')<>0 then raise exception 'Could not cancel a booth reminder after last customer was removed.'; end if;
  reset role;

  -- First calendar assignment also covers reminders whose last task and map link are gone.
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name) values(v_undated_map,v_team,v_other,v_hall,v_version,'Undated map');
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry)
    values(v_undated_booth,v_team,v_other,v_undated_map,'one','','A-01',v_cells#>'{0,geometry}');
  insert into public.field_booth_deferrals(team_id,event_id,booth_id,hall_id,map_id,booth_code,recipient_id,due_at,lead_minutes,
    message_template,signing_note,audience_kind)
  values(v_team,v_other,md5(concat_ws('/',v_team,v_other,v_hall,'Z99'))::uuid,v_hall,null,'Z99',v_owner,v_due,5,'{booth}','','self');
  set local role authenticated;
  v_undated_task:=(public.field_command(v_team,v_other,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_undated_booth))->>'taskId')::uuid;
  v_legacy_task:=(public.field_command(v_team,v_other,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_undated_booth,'customerName','Another'))->>'taskId')::uuid;
  v_cmd:=jsonb_build_object('kind','save','taskId',v_undated_task,'boothId',v_undated_booth,'eventDay',null,'dueAt',v_due,'leadMinutes',5,
    'messageTemplate','{booth}','audience',jsonb_build_object('kind','self'));
  v_result:=public.write_field_booth_deferral(v_team,v_other,gen_random_uuid(),v_cmd);
  select (r->>'deferralId')::uuid into strict v_stable from jsonb_array_elements(v_result->'rows') r where r->>'boothId'=v_undated_booth::text;
  perform public.write_field_deferral(v_team,v_other,gen_random_uuid(),v_cmd||jsonb_build_object('taskId',v_legacy_task));
  perform public.set_event_days(v_team,v_other,array[v_day1],0);
  v_result:=public.get_field_booth_deferrals(v_team,v_other);
  if not exists(select 1 from jsonb_array_elements(v_result->'rows') r where r->>'deferralId'=v_stable::text
    and r->>'eventDay'=v_day1::text and (r->>'taskId')::uuid in (v_undated_task,v_legacy_task) and r->>'boothId'=v_undated_booth::text)
    or not exists(select 1 from jsonb_array_elements(v_result->'rows') r where r->>'legacy'='true' and r->>'taskId'=v_legacy_task::text
      and ((r->>'dueAt')::timestamptz at time zone 'Asia/Tokyo')::date=v_day1) then
    raise exception 'Mapped or legacy visits were detached after assigning the first activity day.'; end if;
  reset role;
  if not exists(select 1 from public.field_booth_deferrals where team_id=v_team and event_id=v_other and event_day=v_day1
    and booth_id=md5(concat_ws('/',v_team,v_other,v_day1,v_hall,'Z99'))::uuid and (due_at at time zone 'Asia/Tokyo')::date=v_day1) then
    raise exception 'First-day adoption lost an unmapped visit when its last task was removed.'; end if;
end $$;
select 'Booth-level reminder, retry, sibling changes, delivery, adoption and resolution verified.' as verification;
rollback;
