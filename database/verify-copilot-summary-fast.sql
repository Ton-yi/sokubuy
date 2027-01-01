begin;
set local lock_timeout = '5s';
set local plpgsql.check_asserts = on;

do $verify$
declare
  actor uuid := gen_random_uuid();
  outsider uuid := gen_random_uuid();
  team uuid := gen_random_uuid();
  ev uuid := gen_random_uuid();
  venue uuid := gen_random_uuid();
  hall uuid := gen_random_uuid();
  tpl uuid := gen_random_uuid();
  map_id uuid;
  event_date date := date '2099-12-29';
  expected jsonb;
  summary jsonb;
  thread uuid;
  other_thread uuid;
  question uuid;
  drafts jsonb := '[{"kind":"task_batch_proposal","boothCode":"A","items":[]},{"kind":"task_batch_proposal","boothCode":"シ","items":[]}]';
  first_batch jsonb;
  second_batch jsonb;
  history jsonb;
  sig text;
  bad_index integer;
  invalid jsonb;
begin
  foreach sig in array array[
    'public.ai_copilot_read_workspace_summary(uuid,uuid,boolean)',
    'public.ai_copilot_append_reply_batch(uuid,uuid,integer,text,jsonb,jsonb)'
  ] loop
    assert has_function_privilege('authenticated', sig, 'execute');
    assert not has_function_privilege('anon', sig, 'execute');
    assert not has_function_privilege('service_role', sig, 'execute');
  end loop;
  assert to_regprocedure('public.ai_copilot_read_workspace_summary(uuid,uuid)') is null;
  assert pg_get_functiondef('public.ai_copilot_read_workspace_summary(uuid,uuid,boolean)'::regprocedure)
    not ilike '%template_snapshot%';

  insert into auth.users(id,is_anonymous) values (actor,false),(outsider,false);
  insert into public.teams(id,name,created_by) values (team,'Summary test',actor);
  insert into public.team_members(team_id,user_id,role,membership_kind,status,display_name)
    values (team,actor,'owner','member','active','Owner');
  insert into public.events(id,team_id,name,membership_mode) values (ev,team,'Summary test','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values (team,ev,actor,'owner');
  insert into public.venues(id,team_id,name) values (venue,team,'Tokyo');
  insert into public.halls(id,team_id,venue_id,name) values (hall,team,venue,'East');
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', actor::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub',actor,'role','authenticated','is_anonymous',false)::text,true);
  perform public.set_event_days(team,ev,array[event_date],0);
  perform public.save_map_draft(team,null,tpl,0,
    '{"format":"stallrun.map-template.v1","name":"Summary test","numbering":{"format":"compact","numberWidth":2},
      "cells":[
        {"id":"kana","prefix":"シ","number":1,"split":"double","splitDirection":"vertical","geometry":{"x":0,"y":0,"width":0.1,"height":0.1}},
        {"id":"latin-b","prefix":"B","number":2,"split":"double","splitDirection":"vertical","geometry":{"x":0.2,"y":0,"width":0.1,"height":0.1}},
        {"id":"latin-a","prefix":"A","number":3,"split":"double","splitDirection":"vertical","geometry":{"x":0.4,"y":0,"width":0.1,"height":0.1}}
      ]}',
    jsonb_build_object('venueId',venue,'venueName','Tokyo','hallId',hall,'hallName','East'),null,gen_random_uuid());
  map_id := (public.apply_activity_map_copy_for_day(team,ev,hall,tpl,1,0,gen_random_uuid(),event_date)->>'published_map_id')::uuid;
  reset role;
  select jsonb_agg(distinct u->>'prefix' order by u->>'prefix') into expected
    from public.event_maps m cross join lateral jsonb_array_elements(m.template_snapshot->'units') u
    where m.id = map_id and nullif(btrim(u->>'prefix'), '') is not null;
  assert jsonb_array_length(expected) = 3 and expected @> '["シ","A","B"]';
  assert (select count(*) = 6 from public.event_booths where event_map_id = map_id and is_current_unit);

  -- A historical unit, by definition, no longer matches the current publication.
  alter table public.event_booths disable trigger event_booth_snapshot;
  insert into public.event_booths(team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,
    geometry,is_current_unit,unit_order,unit_prefix,unit_number)
    select team,ev,map_id,'legacy','','ZZ-99',geometry,false,0,'ZZ',99
    from public.event_booths where event_map_id = map_id limit 1;
  alter table public.event_booths enable trigger event_booth_snapshot;
  assert exists (select from public.event_booths where event_map_id = map_id and not is_current_unit and unit_prefix = 'ZZ');

  set local role authenticated;
  summary := public.ai_copilot_read_workspace_summary(team,ev,false);
  assert summary#>'{activeEvent,halls,0,prefixes}' = expected;
  assert public.ai_copilot_read_workspace_summary(team,ev) = summary;
  assert public.ai_copilot_read_workspace_summary(team,ev,true)
    = jsonb_set(summary,'{activeEvent,halls,0,prefixes}','[]');

  thread := (public.ai_copilot_create_thread('Batches')->>'id')::uuid;
  other_thread := (public.ai_copilot_create_thread('Other')->>'id')::uuid;
  question := (public.ai_copilot_append_message(thread,'user','Four drafts')->>'id')::uuid;
  first_batch := public.ai_copilot_append_reply_batch(thread,question,0,'First','[]',drafts);
  second_batch := public.ai_copilot_append_reply_batch(thread,question,1,'Second','[]',drafts);
  assert jsonb_array_length(first_batch->'messages') = 2 and jsonb_array_length(second_batch->'messages') = 2;
  assert first_batch = public.ai_copilot_append_reply_batch(thread,question,0,'Retry','[]','[]');
  assert second_batch = public.ai_copilot_append_reply_batch(thread,question,1,'Retry','[]','[]');
  history := public.ai_copilot_list_messages(thread,60)->'messages';
  assert jsonb_array_length(history) = 5 and history#>>'{0,id}' = question::text;
  assert history#>'{1,replyIndex}' = '0'::jsonb and history#>'{2,replyIndex}' = '1'::jsonb
    and history#>'{3,replyIndex}' = '8'::jsonb and history#>'{4,replyIndex}' = '9'::jsonb,
    'history must identify replies by batch and proposal even when all contents match';
  assert (history - 0) = ((first_batch->'messages') || (second_batch->'messages'));
  assert history#>>'{1,content}' = 'First' and history#>>'{2,content}' = '';
  assert history#>>'{3,content}' = 'Second' and history#>>'{4,content}' = '';
  reset role;
  assert (select array_agg(reply_index::integer order by reply_index) = array[0,1,8,9]
    from private.ai_copilot_messages where source_message_id = question);
  set local role authenticated;
  -- A text-only reply occupies one slot. The final full batch must reach index 31.
  assert jsonb_array_length(public.ai_copilot_append_reply_batch(thread,question,2,'Text','[]','[]')->'messages') = 1;
  assert jsonb_array_length(public.ai_copilot_append_reply_batch(thread,question,3,'Last','[]',
    drafts || drafts || drafts || drafts)->'messages') = 8;
  reset role;
  assert (select max(reply_index) = 31 and count(*) = 13 from private.ai_copilot_messages where source_message_id = question);
  set local role authenticated;
  foreach bad_index in array array[-1,4,null] loop
    begin
      perform public.ai_copilot_append_reply_batch(thread,question,bad_index,'Bad','[]',drafts);
      raise exception 'Invalid batch index accepted';
    exception when sqlstate '22023' then null;
    end;
  end loop;
  foreach invalid in array array[null::jsonb,'{}','[{}]','[{"kind":"task_batch_proposal"}]',drafts||drafts||drafts||drafts||drafts] loop
    begin
      perform public.ai_copilot_append_reply_batch(thread,question,2,'Bad','[]',invalid);
      raise exception 'Invalid proposal list accepted';
    exception when sqlstate '22023' then null;
    end;
  end loop;
  begin
    perform public.ai_copilot_append_reply_batch(other_thread,question,0,'Bad','[]',drafts);
    raise exception 'Cross-thread source accepted';
  exception when sqlstate '42501' then null;
  end;
  begin
    perform public.ai_copilot_append_reply_batch(thread,(history#>>'{1,id}')::uuid,0,'Bad','[]',drafts);
    raise exception 'Assistant source accepted';
  exception when sqlstate '42501' then null;
  end;
  perform set_config('request.jwt.claim.sub', outsider::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',outsider,'role','authenticated','is_anonymous',false)::text,true);
  begin
    perform public.ai_copilot_append_reply_batch(thread,question,1,'Bad','[]',drafts);
    raise exception 'Cross-user replay accepted';
  exception when sqlstate '42501' then null;
  end;
  begin
    perform public.ai_copilot_list_messages(thread,60);
    raise exception 'Cross-user history read accepted';
  exception when sqlstate '42501' then null;
  end;
end
$verify$;
select 'copilot_summary_fast_verified' as verification;
rollback;
