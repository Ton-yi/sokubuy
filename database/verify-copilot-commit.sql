-- Roll back the fixture, including all task entries, changes and receipts.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
set local plpgsql.check_asserts = on;

create function pg_temp.commit_actor(actor uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', actor::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', actor, 'role', 'authenticated', 'is_anonymous', false
  )::text, true);
end $$;

create function pg_temp.expect_commit_error(query_text text, expected text) returns void language plpgsql as $$
begin
  begin
    execute query_text;
  exception when others then
    if sqlstate = expected then return; end if;
    raise;
  end;
  raise exception 'Expected SQLSTATE % from %', expected, query_text;
end $$;

do $verify$
declare
  owner_id uuid := gen_random_uuid();
  other_id uuid := gen_random_uuid();
  team uuid := gen_random_uuid();
  ev uuid := gen_random_uuid();
  venue uuid := gen_random_uuid();
  hall uuid := gen_random_uuid();
  tpl uuid := gen_random_uuid();
  map_id uuid;
  event_date date := date '2099-12-29';
  booth_a uuid;
  booth_b uuid;
  code_a text;
  code_b text;
  thread uuid;
  source_id uuid;
  msg_a uuid;
  msg_b uuid;
  msg_c uuid;
  msg_d uuid;
  msg_single uuid;
  op_legacy uuid;
  token_a uuid := gen_random_uuid();
  token_b uuid := gen_random_uuid();
  proposal jsonb;
  cmd_a jsonb;
  cmd_b jsonb;
  entries jsonb;
  response jsonb;
  recovered jsonb;
begin
  assert has_function_privilege('authenticated','public.ai_copilot_commit_batch(jsonb)','execute');
  assert not has_function_privilege('anon','public.ai_copilot_commit_batch(jsonb)','execute');
  assert not has_function_privilege('service_role','public.ai_copilot_commit_batch(jsonb)','execute');
  assert not has_function_privilege('authenticated','private.task_entry_add_core(uuid,uuid,uuid,jsonb)','execute');

  insert into auth.users(id,is_anonymous) values (owner_id,false),(other_id,false);
  insert into public.teams(id,name,created_by) values (team,'Copilot commit',owner_id);
  insert into public.team_members(team_id,user_id,role,membership_kind,status,display_name)
    values (team,owner_id,'owner','member','active','Owner'),(team,other_id,'admin','member','active','Lead');
  insert into public.events(id,team_id,name,membership_mode) values (ev,team,'Commit test','selected');
  insert into public.event_members(team_id,event_id,user_id,role)
    values (team,ev,owner_id,'owner'),(team,ev,other_id,'lead');
  insert into public.venues(id,team_id,name) values (venue,team,'Tokyo');
  insert into public.halls(id,team_id,venue_id,name) values (hall,team,venue,'East');
  set local role authenticated;
  perform pg_temp.commit_actor(owner_id);
  perform public.set_event_days(team,ev,array[event_date],0);
  perform public.save_map_draft(team,null,tpl,0,
    '{"format":"stallrun.map-template.v1","name":"Commit test","numbering":{"format":"compact","numberWidth":2},
      "cells":[{"id":"cell-a","prefix":"A","number":1,"split":"double","splitDirection":"vertical","geometry":{"x":0,"y":0,"width":0.1,"height":0.1}}]}',
    jsonb_build_object('venueId',venue,'venueName','Tokyo','hallId',hall,'hallName','East'),null,gen_random_uuid());
  map_id := (public.apply_activity_map_copy_for_day(team,ev,hall,tpl,1,0,gen_random_uuid(),event_date)->>'published_map_id')::uuid;
  reset role;
  select id,normalized_booth_code into strict booth_a,code_a from public.event_booths
    where event_map_id = map_id and unit_suffix = 'a';
  select id,normalized_booth_code into strict booth_b,code_b from public.event_booths
    where event_map_id = map_id and unit_suffix = 'b';
  set local role authenticated;
  thread := (public.ai_copilot_create_thread('Commit',team,ev)->>'id')::uuid;
  source_id := (public.ai_copilot_append_message(thread,'user','order','[]','[]',null,null)->>'id')::uuid;
  proposal := jsonb_build_object('kind','task_batch_proposal','teamId',team,'eventId',ev,
    'customerName','Original','boothCode','Old','items','[{"itemName":"old","quantity":1}]'::jsonb);
  response := public.ai_copilot_append_reply(thread,source_id,'Drafts','[]',jsonb_build_array(proposal,proposal,proposal));
  msg_a := (response#>>'{messages,0,id}')::uuid;
  msg_b := (response#>>'{messages,1,id}')::uuid;
  msg_c := (response#>>'{messages,2,id}')::uuid;
  source_id := (public.ai_copilot_append_message(thread,'user','second order','[]','[]',null,null)->>'id')::uuid;
  response := public.ai_copilot_append_reply(thread,source_id,'Another','[]',jsonb_build_array(proposal,proposal));
  msg_d := (response#>>'{messages,0,id}')::uuid;
  msg_single := (response#>>'{messages,1,id}')::uuid;

  cmd_a := jsonb_build_object('boothId',booth_a,'customerName','Edited','items',jsonb_build_array(
    jsonb_build_object('taskId',gen_random_uuid(),'name','revised book','quantity',2,
      'referenceUnitPriceMinor',1500,'maxUnitPriceMinor',null,'images','[]'::jsonb)),
    'copilot',jsonb_build_object('claimToken',token_a,'boothCode',code_a));
  cmd_b := jsonb_set(cmd_a || jsonb_build_object('boothId',booth_b,'customerName','Second',
    'copilot',jsonb_build_object('claimToken',token_b,'boothCode',code_b)),
    '{items,0,taskId}',to_jsonb(gen_random_uuid()));
  perform public.ai_copilot_claim_proposal_execution(msg_a,token_a,300,team,ev);
  perform public.ai_copilot_claim_proposal_execution(msg_b,token_b,90,team,ev);
  perform public.ai_copilot_claim_proposal_execution(msg_c,token_a,90,team,ev);
  perform public.ai_copilot_claim_proposal_execution(msg_d,token_b,90,team,ev);
  -- A competing device's shorter request cannot shrink the lease already issued.
  reset role;
  update private.ai_copilot_messages set execution_claimed_at = clock_timestamp() - interval '120 seconds'
    where id in (msg_a,msg_c);
  set local role authenticated;
  assert public.ai_copilot_claim_proposal_execution(msg_a,token_b,15,team,ev)->>'reason' = 'in_progress';
  perform pg_temp.expect_commit_error(format('select public.ai_copilot_update_proposal_status(%L,''dismissed'')',msg_a),'PT409');
  perform pg_temp.expect_commit_error(format('select public.ai_copilot_update_proposal_status(%L,''executed'')',msg_a),'PT409');
  perform pg_temp.expect_commit_error(format('select public.task_entry_add(%L,%L,%L,%L)',team,ev,msg_c,cmd_a),'PT409');
  perform public.ai_copilot_update_proposal_status(msg_c,'dismissed');
  perform pg_temp.expect_commit_error(format('select public.task_entry_add(%L,%L,%L,%L)',team,ev,msg_c,cmd_a),'PT409');
  perform pg_temp.expect_commit_error(format('select public.task_entry_add(%L,%L,%L,%L)',team,ev,msg_c,cmd_a-'copilot'),'PT409');
  perform pg_temp.expect_commit_error(format('select public.task_entry_add(%L,%L,%L,%L)',team,ev,msg_a,cmd_a-'copilot'),'PT409');
  perform pg_temp.expect_commit_error(format('select public.task_entry_add(%L,%L,%L,%L)',team,ev,msg_a,cmd_b),'PT409');
  perform pg_temp.expect_commit_error(format('select public.task_entry_add(%L,%L,%L,%L)',team,gen_random_uuid(),msg_a,cmd_a),'PT409');
  perform pg_temp.commit_actor(other_id);
  perform pg_temp.expect_commit_error(format('select public.task_entry_add(%L,%L,%L,%L)',team,ev,msg_a,cmd_a),'42501');
  perform pg_temp.expect_commit_error(format('select public.task_entry_add(%L,%L,%L,%L)',team,ev,msg_a,cmd_a-'copilot'),'42501');
  perform pg_temp.commit_actor(owner_id);

  entries := jsonb_build_array(
    jsonb_build_object('teamId',team,'eventId',ev,'operationId',msg_a,'command',cmd_a),
    jsonb_build_object('teamId',team,'eventId',ev,'operationId',msg_b,'command',cmd_b));
  perform pg_temp.expect_commit_error(format('select public.ai_copilot_commit_batch(%L)',entries - 1),'22023');
  perform pg_temp.expect_commit_error(format('select public.ai_copilot_commit_batch(%L)',
    jsonb_set(entries,'{1,operationId}',to_jsonb(msg_d))),'22023');
  perform pg_temp.expect_commit_error(format('select public.ai_copilot_commit_batch(%L)',
    jsonb_set(entries,'{1,operationId}',to_jsonb(msg_a))),'22023');
  -- Even a failure inside the original task writer rolls back every prior card in this transaction.
  perform pg_temp.expect_commit_error(format('select public.ai_copilot_commit_batch(%L)',
    jsonb_set(entries,'{1,command,boothId}',to_jsonb(gen_random_uuid()))),'PT409');
  reset role;
  assert not exists (select from public.booth_tasks where event_id = ev);
  assert not exists (select from public.operation_receipts where event_id = ev and command_type = 'task_entry_add');
  assert (select count(*) from private.ai_copilot_messages where id in (msg_a,msg_b) and proposal_status = 'pending') = 2;
  set local role authenticated;
  response := public.ai_copilot_commit_batch(entries);
  assert jsonb_array_length(response->'results') = 2;
  assert (response#>>'{results,0,id}')::uuid = msg_a;
  assert response#>>'{results,0,executedResult,customerName}' = 'Edited';
  assert response#>>'{results,0,executedResult,boothCode}' = code_a;
  assert response#>>'{results,0,executedResult,items,0,itemName}' = 'revised book';
  assert response#>>'{results,0,executedResult,items,0,quantity}' = '2';
  assert response#>>'{results,0,executedResult,items,0,unitPriceMinor}' = '1500';
  assert response#>>'{results,1,executedResult,boothCode}' = code_b;
  assert public.ai_copilot_commit_batch(entries) = response;
  recovered := public.ai_copilot_claim_proposal_execution(msg_a,gen_random_uuid(),90,team,ev);
  assert recovered->>'reason' = 'already_resolved';
  assert recovered->'executedResult' = response#>'{results,0,executedResult}';
  reset role;
  assert (select count(*) from public.booth_tasks where event_id = ev) = 2;

  -- A single commit preserves the original response, and a retry cannot overwrite its snapshot.
  set local role authenticated;
  perform public.ai_copilot_claim_proposal_execution(msg_single,token_a,90,team,ev);
  cmd_a := jsonb_set(cmd_a,'{items,0,taskId}',to_jsonb(gen_random_uuid()));
  response := public.task_entry_add(team,ev,msg_single,cmd_a);
  assert response->'taskIds' = jsonb_build_array(cmd_a#>'{items,0,taskId}');
  assert response#>'{executedResult,taskIds}' = response->'taskIds';
  assert (response#>>'{executedResult,eventId}')::uuid = ev;
  assert response#>>'{executedResult,itemCount}' = '1';
  assert response#>>'{executedResult,executedAt}' is not null;
  assert public.task_entry_add(team,ev,msg_single,cmd_a) = response;
  perform pg_temp.expect_commit_error(format('select public.task_entry_add(%L,%L,%L,%L)',
    team,ev,msg_single,cmd_a || '{"customerName":"Replacement"}'::jsonb),'23505');

  -- Simulate a pre-migration confirmation whose task committed but whose status save was lost.
  op_legacy := (public.ai_copilot_append_message(thread,'assistant','legacy','[]','[]',proposal,'pending')->>'id')::uuid;
  perform public.ai_copilot_claim_proposal_execution(op_legacy,token_a,90,team,ev);
  reset role;
  perform private.task_entry_add_core(team,ev,op_legacy,
    jsonb_set(cmd_a-'copilot','{items,0,taskId}',to_jsonb(gen_random_uuid())));
  set local role authenticated;
  recovered := public.ai_copilot_claim_proposal_execution(op_legacy,token_b,90,team,ev);
  assert recovered->>'proposalStatus' = 'executed';
  assert recovered#>>'{executedResult,customerName}' = 'Edited';
  assert recovered#>>'{executedResult,boothCode}' = code_a;
  assert recovered#>>'{executedResult,items,0,itemName}' = 'revised book';
  perform public.ai_copilot_delete_thread(thread);
  perform pg_temp.expect_commit_error(format('select public.task_entry_add(%L,%L,%L,%L)',team,ev,msg_d,cmd_b),'42501');
  reset role;
end $verify$;

select 'ai_copilot_commit_verified' as verification;
rollback;
