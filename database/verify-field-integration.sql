-- Run after membership roles, event days and field handoff migrations.
-- All synthetic records and push subscriptions roll back; no network calls.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.field_test_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_creator uuid:=gen_random_uuid(); v_guest uuid:=gen_random_uuid();
  v_manager uuid:=gen_random_uuid(); v_runner uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid(); v_other uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid(); v_hall uuid:=gen_random_uuid(); v_template uuid:=gen_random_uuid();
  v_day_one date:=(statement_timestamp() at time zone 'Asia/Tokyo')::date+1;
  v_day_two date:=v_day_one+2;
  v_phrase_event text:='event-'||gen_random_uuid();
  v_phrase_other text:='other-'||gen_random_uuid();
  v_phrase_team text:='team-'||gen_random_uuid();
  v_cells constant jsonb:='[{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}}]';
  v_rules constant jsonb:='{"format":"hyphenated","numberWidth":2}';
  v_draft_one uuid; v_draft_two uuid; v_map_one uuid; v_map_two uuid; v_publish_two uuid;
  v_booth_one uuid; v_booth_two uuid; v_task_one uuid; v_task_two uuid;
  v_request jsonb; v_result jsonb; v_command jsonb; v_history jsonb;
  v_handoff uuid:=gen_random_uuid(); v_message uuid:=gen_random_uuid(); v_push uuid:=gen_random_uuid();
begin
  insert into auth.users(id) values(v_creator),(v_guest),(v_manager),(v_runner);
  insert into public.teams(id,name,created_by) values(v_team,'Temporary field integration team',v_creator);
  insert into public.team_members(team_id,user_id,role,display_name)
    values(v_team,v_creator,'owner','Creator');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Integration event'),(v_other,v_team,'Other integration event');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'東京ビッグサイト');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'東１２３');
  insert into private.field_push_subscriptions(id,user_id,endpoint,p256dh,auth_secret,enrolled_at)
    values(v_push,v_runner,'https://fcm.googleapis.com/wp/integration-'||v_push,repeat('B',87),repeat('C',22),now()-interval '1 minute');

  set local role authenticated;
  perform pg_temp.field_test_actor(v_creator);
  perform public.save_access_role_settings(v_team,v_event,0,true,v_phrase_event,'guest',gen_random_uuid());
  perform public.save_access_role_settings(v_team,v_other,0,true,v_phrase_other,'admin',gen_random_uuid());
  perform public.save_access_role_settings(v_team,null,0,true,v_phrase_team,'member',gen_random_uuid());
  if public.get_access_settings(v_team,v_event)->>'passphrase' is distinct from v_phrase_event then
    raise exception 'The manager cannot reveal the active activity passphrase.';
  end if;

  v_result:=public.set_event_days(v_team,v_event,array[v_day_two,v_day_one],0);
  if v_result->'days' is distinct from to_jsonb(array[v_day_one,v_day_two]) then
    raise exception 'Non-consecutive activity days were changed or filled in.';
  end if;
  perform public.save_map_draft(v_team,null,v_template,0,
    jsonb_build_object('format','stallrun.map-template.v1','name','Shared East 123','cells',v_cells,'numbering',v_rules),
    jsonb_build_object('venueId',v_venue,'venueName','東京ビッグサイト','hallId',v_hall,'hallName','東１２３'),null,gen_random_uuid());
  perform public.attach_event_map_hall_for_day(v_team,v_event,v_hall,gen_random_uuid(),v_day_one);
  perform public.attach_event_map_hall_for_day(v_team,v_event,v_hall,gen_random_uuid(),v_day_two);
  v_draft_one:=(public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_template,1,1,gen_random_uuid(),v_day_one)->>'draft_id')::uuid;
  v_draft_two:=(public.apply_event_map_template_for_day(v_team,v_event,v_hall,v_template,1,1,gen_random_uuid(),v_day_two)->>'draft_id')::uuid;
  if v_draft_one is null or v_draft_two is null or v_draft_one=v_draft_two then
    raise exception 'Applying the same template did not give each activity day an independent map draft.';
  end if;
  v_map_one:=(public.publish_event_map_for_day(v_team,v_event,
    public.reserve_map_draft_publication(v_team,v_event,v_draft_one,1),v_venue,v_hall,'東１２３','First date',v_cells,v_rules,v_day_one)->>'id')::uuid;
  v_publish_two:=public.reserve_map_draft_publication(v_team,v_event,v_draft_two,1);
  begin
    perform public.publish_event_map_for_day(v_team,v_event,v_publish_two,v_venue,v_hall,'東１２３','Second date',v_cells,v_rules,v_day_one);
    raise exception 'A reservation from the second day was accepted on the first.';
  exception when invalid_parameter_value then null; end;
  v_map_two:=(public.publish_event_map_for_day(v_team,v_event,v_publish_two,v_venue,v_hall,'東１２３','Second date',v_cells,v_rules,v_day_two)->>'id')::uuid;
  select id into strict v_booth_one from public.event_booths where event_map_id=v_map_one and normalized_booth_code='A-01';
  select id into strict v_booth_two from public.event_booths where event_map_id=v_map_two and normalized_booth_code='A-01';
  if v_map_one=v_map_two or v_booth_one=v_booth_two or
    (select count(*) from public.list_event_map_configuration_for_days(v_team,v_event) c
      where c.hall_id=v_hall and (c.event_day,c.published_map_id) in ((v_day_one,v_map_one),(v_day_two,v_map_two)))<>2 then
    raise exception 'Same hall or booth code resolved across activity dates.';
  end if;

  v_request:=jsonb_build_object('format','stallrun.demand-import.v2','sourceSystem','verify-field-integration','currency','JPY',
    'customers',jsonb_build_array(jsonb_build_object('customerRef','integration-customer','displayName','Shared customer')),
    'booths',jsonb_build_array(
      jsonb_build_object('boothRef','day-one','venueName','東京ビッグサイト','hallName','東１２３','boothCode','A-01'),
      jsonb_build_object('boothRef','day-two','venueName','東京ビッグサイト','hallName','東１２３','boothCode','A-01')),
    'boothCustomerNotes','[]'::jsonb,
    'requests',jsonb_build_array(
      jsonb_build_object('externalRequestId','day-one','customerRef','integration-customer','boothRef','day-one','itemName','Same item',
        'quantityRequested',2,'unitLabel','本','maxUnitPriceMinor',500),
      jsonb_build_object('externalRequestId','day-two','customerRef','integration-customer','boothRef','day-two','itemName','Same item',
        'quantityRequested',2,'unitLabel','本','maxUnitPriceMinor',500)));
  v_result:=public.preview_demand_import(v_team,v_event,v_request);
  if v_result->'canCommit' is distinct from 'false'::jsonb then
    raise exception 'A date was silently inferred for ambiguous same-hall import.';
  end if;
  v_request:=jsonb_set(jsonb_set(v_request,'{booths,0,eventDay}',to_jsonb(v_day_one)),
    '{booths,1,eventDay}',to_jsonb(v_day_two));
  v_result:=public.preview_demand_import(v_team,v_event,v_request);
  if v_result->'canCommit' is distinct from 'true'::jsonb
    or not (v_result->'rows' @> jsonb_build_array(
      jsonb_build_object('externalRequestId','day-one','eventBoothId',v_booth_one),
      jsonb_build_object('externalRequestId','day-two','eventBoothId',v_booth_two))) then
    raise exception 'Demand import did not preserve each request''s activity date: %',v_result;
  end if;
  perform public.commit_demand_import(v_team,v_event,(v_result->>'batchId')::uuid);
  select id into strict v_task_one from public.booth_tasks where event_booth_id=v_booth_one;
  select id into strict v_task_two from public.booth_tasks where event_booth_id=v_booth_two;

  perform pg_temp.field_test_actor(v_manager);
  perform public.join_by_passphrase('event',v_phrase_other,'Scoped manager',gen_random_uuid());
  if public.field_snapshot(v_team,v_other)->'canManageEvent' is distinct from 'true'::jsonb or
    (select count(*) from public.events where team_id=v_team)<>1 or
    public.get_map_asset_capabilities(v_team,v_other)->'canEditActivity' is distinct from 'true'::jsonb or
    public.get_map_asset_capabilities(v_team,v_other)->'canEditTemplates' is distinct from 'false'::jsonb or
    not (public.list_activity_map_assets(v_team,v_other)->'templates' @> jsonb_build_array(jsonb_build_object('id',v_template))) then
    raise exception 'An event-only manager has incorrect access scope.';
  end if;
  begin
    perform public.get_event_days(v_team,v_event);
    raise exception 'An event-only manager read a different event.';
  exception when insufficient_privilege then null; end;

  perform pg_temp.field_test_actor(v_runner);
  perform public.join_by_passphrase('team',v_phrase_team,'Team runner',gen_random_uuid());
  if jsonb_array_length(public.list_my_access_spaces()->'events')<>2
    or public.field_snapshot(v_team,v_event)->'canWrite' is distinct from 'true'::jsonb
    or public.get_map_asset_capabilities(v_team,v_event)->'canEditTemplates' is distinct from 'false'::jsonb then
    raise exception 'Ordinary team membership did not inherit field access without template writes.';
  end if;
  begin
    perform public.set_event_days(v_team,v_event,array[v_day_one],1);
    raise exception 'An ordinary team member changed the event schedule.';
  exception when insufficient_privilege then null; end;

  perform pg_temp.field_test_actor(v_guest);
  perform public.join_by_passphrase('event',v_phrase_event,'Activity guest',gen_random_uuid());
  if jsonb_array_length(public.list_my_access_spaces()->'events')<>1
    or public.field_snapshot(v_team,v_event)->'canWrite' is distinct from 'true'::jsonb then
    raise exception 'An activity guest could not run the one joined activity.';
  end if;
  begin
    perform public.get_access_settings(v_team,v_event);
    raise exception 'An activity guest read the passphrase management settings.';
  exception when insufficient_privilege then null; end;
  perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','claim','items',jsonb_build_array(
    jsonb_build_object('taskId',v_task_one,'version','1'),jsonb_build_object('taskId',v_task_two,'version','1'))));
  perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','record','taskId',v_task_one,
    'version','2','quantity',2,'unitPriceMinor',480,'resultStatus','purchased','note','Recorded before joining team'));
  select to_jsonb(p) into strict v_history from public.purchase_records p where p.task_id=v_task_one;

  perform public.join_by_passphrase('team',v_phrase_team,'Activity guest',gen_random_uuid());
  if jsonb_array_length(public.list_my_access_spaces()->'events')<>2
    or (select count(*) from jsonb_array_elements(public.get_event_members(v_team,v_event)->'members') m
      where m->>'userId'=v_guest::text and m->>'teamRole'='member')<>1
    or exists(select 1 from public.event_members where user_id=v_guest and event_id=v_event)
    or not exists(select 1 from public.booth_tasks where id=v_task_two and assigned_to=v_guest)
    or (select to_jsonb(p) from public.purchase_records p where p.task_id=v_task_one) is distinct from v_history then
    raise exception 'Joining the team duplicated an explicit grant or changed prior work.';
  end if;

  perform public.send_field_chat_message(v_team,v_event,v_message,v_guest,'message','Task handoff',v_task_two,
    '{}'::text[],array[v_runner],false,null);
  v_command:=jsonb_build_object('type','handoff','taskId',v_task_two,'version','2','assigneeId',v_runner);
  v_result:=public.field_command(v_team,v_event,v_handoff,v_command);
  if v_result->>'taskVersion' is distinct from '3'
    or public.field_command(v_team,v_event,v_handoff,v_command) is distinct from v_result
    or not exists(select 1 from public.booth_tasks where id=v_task_two and assigned_to=v_runner) then
    raise exception 'A handoff to an inherited team participant failed or duplicated its receipt.';
  end if;
  begin
    perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','record','taskId',v_task_two,
      'version','2','quantity',1,'unitPriceMinor',500,'resultStatus','partial','note','Stale runner'));
    raise exception 'A stale write succeeded after handing off the task.';
  exception when serialization_failure then null; end;

  perform pg_temp.field_test_actor(v_runner);
  if not (public.list_field_chat(v_team,v_event) @> jsonb_build_array(jsonb_build_object('id',v_message,'mentioned',true))) then
    raise exception 'Chat mention was not delivered to the inherited team participant.';
  end if;
  perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','record','taskId',v_task_two,
    'version','3','quantity',1,'unitPriceMinor',500,'resultStatus','partial','note','Second date purchase'));
  v_command:=jsonb_build_object('kind','save','taskId',v_task_two,'revision',null,
    'dueAt',(v_day_one+time '12:00') at time zone 'Asia/Tokyo','leadMinutes',10,
    'messageTemplate','{booth} · {time}','signingNote','Second date signing','audience',jsonb_build_object('kind','self'));
  begin
    perform public.write_field_deferral(v_team,v_event,gen_random_uuid(),v_command);
    raise exception 'A second-day task scheduled a signing reminder for the first day.';
  exception when invalid_parameter_value then null; end;
  v_command:=v_command||jsonb_build_object('dueAt',(v_day_two+time '12:00') at time zone 'Asia/Tokyo');
  v_result:=public.write_field_deferral(v_team,v_event,gen_random_uuid(),v_command);
  if (v_result#>>'{rows,0,dueAt}')::timestamptz is distinct from ((v_day_two+time '12:00') at time zone 'Asia/Tokyo') then
    raise exception 'Time-only deferral lost the task date or Tokyo timezone.';
  end if;
  v_result:=public.write_field_deferral(v_team,v_event,gen_random_uuid(),jsonb_build_object('kind','resolve',
    'taskId',v_task_two,'revision',v_result#>>'{rows,0,revision}','resolution','signed'));
  if v_result#>>'{outcomes,0,resolution}' is distinct from 'signed'
    or not exists(select 1 from public.purchase_records where task_id=v_task_two and amount_minor=500) then
    raise exception 'Second-day signing resolution changed its purchase facts.';
  end if;
  begin
    perform public.field_settlement_report(v_team,v_event);
    raise exception 'An ordinary team participant read management settlement details.';
  exception when insufficient_privilege then null; end;

  perform pg_temp.field_test_actor(v_creator);
  v_result:=public.field_settlement_report(v_team,v_event);
  perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','finalize','expectedRevision',v_result->>'revision'));
  v_result:=public.field_settlement_report(v_team,v_event);
  if v_result->>'totalMinor' is distinct from '1460' or not (v_result->'lines' @> jsonb_build_array(
    jsonb_build_object('eventDay',v_day_one,'amountMinor',960,'customerName','Shared customer','recorderName','Activity guest'),
    jsonb_build_object('eventDay',v_day_two,'amountMinor',500,'customerName','Shared customer','recorderName','Team runner'))) then
    raise exception 'Frozen settlement lost date, amounts, customer or recording attribution: %',v_result;
  end if;

  reset role;
  if not exists(select 1 from public.event_members where user_id=v_guest and event_id=v_event and absorbed_at is not null)
    or not exists(select 1 from private.field_push_candidates(v_push,'chat',v_team,v_event,v_message))
    or exists(select 1 from private.access_command_receipts r where r.user_id=v_creator
      and (r.result::text like '%'||v_phrase_event||'%' or r.result::text like '%'||v_phrase_team||'%')) then
    raise exception 'Historical participation, push eligibility or private access receipt invariants failed.';
  end if;
  update public.team_members set status='revoked' where team_id=v_team and user_id in (v_guest,v_runner);
  if exists(select 1 from private.field_push_candidates(v_push,'chat',v_team,v_event,v_message)) then
    raise exception 'A revoked team member remained eligible for an activity push.';
  end if;
  set local role authenticated;
  perform pg_temp.field_test_actor(v_guest);
  begin
    perform public.field_command(v_team,v_event,v_handoff,
      jsonb_build_object('type','handoff','taskId',v_task_two,'version','2','assigneeId',v_runner));
    raise exception 'A prior handoff receipt was exposed after the actor lost activity access.';
  exception when insufficient_privilege then null; end;
  reset role;
  set constraints all immediate;
end $$;

select 'Field integration: non-consecutive dates, map and demand isolation, scoped and inherited roles, guest promotion, chat and push recipients, versioned handoff, dated signing and frozen settlement passed. All fixtures rolled back.' as verification;
rollback;
