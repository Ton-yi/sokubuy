-- All identities, links, tasks and mode changes belong to this rollback fixture.
begin;
set local plpgsql.check_asserts = on;
set local statement_timeout = '90s';
set local lock_timeout = '5s';

create function pg_temp.expect_err(stmt text, expected text, message text default null) returns void language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    if sqlstate = expected and (message is null or sqlerrm = message) then return; end if;
    raise exception 'Expected % (%), received % (%)', expected, message, sqlstate, sqlerrm;
  end;
  raise exception 'Expected SQLSTATE % (%)', expected, message;
end $$;

create function pg_temp.actor(id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(id::text, ''), true);
  perform set_config('request.jwt.claims', case when id is null then '{"role":"anon"}'
    else jsonb_build_object('sub', id, 'role', 'authenticated', 'is_anonymous', false)::text end, true);
end $$;

create function pg_temp.map_booth(team uuid, event_id uuid, day date) returns uuid language plpgsql as $$
declare
  venue uuid := gen_random_uuid(); hall uuid := gen_random_uuid(); template uuid := gen_random_uuid(); map_id uuid;
  mapfile jsonb := '{"format":"stallrun.map-template.v1","name":"Item 9 map","numbering":{"format":"hyphenated","numberWidth":2},
    "cells":[{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]}';
begin
  insert into public.venues(team_id,id,name) values(team,venue,'East Hall');
  insert into public.halls(team_id,id,venue_id,name) values(team,hall,venue,'Hall 1');
  perform public.set_event_days(team,event_id,array[day,day+1],0);
  perform public.save_map_draft(team,null,template,0,mapfile,jsonb_build_object('venueId',venue,'venueName','East Hall','hallId',hall,'hallName','Hall 1'),null,gen_random_uuid());
  map_id := (public.apply_activity_map_for_day(team,event_id,hall,template,1,0,gen_random_uuid(),day)->>'published_map_id')::uuid;
  return (select id from public.event_booths where event_map_id=map_id);
end $$;

create function pg_temp.item(id uuid) returns jsonb language sql as $$
  select jsonb_build_object('taskId',id,'name','Book','quantity',1,'referenceUnitPriceMinor',null,'maxUnitPriceMinor',null,'images','[]'::jsonb);
$$;

create function pg_temp.write_booth(token text, command jsonb) returns jsonb language sql as $$
  select public.customer_portal_update_booth_priority(token,gen_random_uuid(),command)
$$;

do $$
declare
  team uuid:=gen_random_uuid(); ev uuid:=gen_random_uuid(); owner_id uuid:=gen_random_uuid(); runner uuid:=gen_random_uuid();
  day1 date:='2099-12-10'; booth uuid; link_a uuid; token_a text; token_b text; token_ro text;
  a1 uuid:=gen_random_uuid(); a2 uuid:=gen_random_uuid(); a3 uuid:=gen_random_uuid(); b1 uuid:=gen_random_uuid();
  op uuid:=gen_random_uuid(); admin_task uuid:=gen_random_uuid(); added uuid;
  cmd jsonb; add_cmd jsonb; edit_cmd jsonb; admin_cmd jsonb; result jsonb; versions jsonb; tier text; invalid jsonb;
  policy jsonb:=private.customer_portal_default_field_policy(); subset jsonb:=policy||'{"allowedPriorities":["casual","must"]}';
  import_doc jsonb:='{"format":"stallrun.demand-import.v2","sourceSystem":"item9","currency":"JPY",
    "customers":[{"customerRef":"c","displayName":"Importer"}],"booths":[{"boothRef":"b","day":1,"venueName":"East Hall","hallName":"Hall 1","boothCode":"A-01"}],
    "requests":[{"externalRequestId":"r","boothRef":"b","customerRef":"c","itemName":"Import","quantityRequested":1,"unitLabel":"本","maxUnitPriceMinor":null}]}';
  historic_doc jsonb; init_op uuid:=gen_random_uuid(); prior_revision bigint; snapshot_tasks jsonb;
  circle_before jsonb; booth_before jsonb; b_before jsonb; restricted boolean; mode text;
begin
  assert not has_function_privilege('anon','public.update_event_priority_mode(uuid,uuid,text,uuid)','execute');
  assert not has_function_privilege('anon','private.customer_portal_update_booth_priority(private.customer_portal_links,uuid,jsonb)','execute');
  assert private.customer_portal_valid_field_policy(policy);
  assert private.customer_portal_valid_field_policy(subset);
  foreach invalid in array array['null'::jsonb,'1','{}','["high","high"]','[null]','[1]','["other"]','[]'] loop
    assert not private.customer_portal_valid_field_policy(policy||jsonb_build_object('allowedPriorities',invalid));
  end loop;
  assert private.customer_portal_valid_field_policy(policy||'{"priority":"hidden","allowedPriorities":[]}');
  assert not private.customer_portal_valid_field_policy(policy||'{"unexpected":true}');
  assert private.customer_portal_effective_allowed_priorities('five_tier',subset)='["must","casual"]';
  assert private.customer_portal_effective_allowed_priorities('three_tier',subset)='[]';
  insert into auth.users(id) values(owner_id),(runner);
  insert into public.teams(id,name,created_by) values(team,'Item 9 test team',owner_id);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (team,owner_id,'owner','Owner','member'),(team,runner,'member','Runner','event_guest');
  insert into public.events(team_id,id,name) values(team,ev,'Item 9');
  assert (select priority_mode='three_tier' from public.events where id=ev);
  perform pg_temp.actor(owner_id);
  booth:=pg_temp.map_booth(team,ev,day1);
  insert into private.event_day_members(team_id,event_id,user_id,day) values(team,ev,runner,day1);
  insert into private.activity_booth_circles(team_id,event_id,event_booth_id,booth_name) values(team,ev,booth,'A-01 Circle');
  update public.event_booths set info_url='https://example.com/a-01' where id=booth;
  select to_jsonb(c) into strict circle_before from private.activity_booth_circles c where c.event_booth_id=booth;
  select to_jsonb(b) into strict booth_before from public.event_booths b where b.id=booth;

  set local role authenticated;
  perform pg_temp.actor(runner);
  assert public.field_snapshot(team,ev)->>'priorityMode'='three_tier';
  perform pg_temp.expect_err(format('select public.update_event_priority_mode(%L,%L,''five_tier'')',team,ev),'42501');
  perform pg_temp.actor(owner_id);
  perform pg_temp.expect_err(format('select public.update_event_priority_mode(%L,%L,null)',team,ev),'22023');
  -- A manual change can also precede the very first creation retry.
  begin
    result:=public.update_event_priority_mode(team,ev,'off');
    assert public.update_event_priority_mode(team,ev,'five_tier',init_op)=result;
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;

  select last_revision into strict prior_revision from public.events where id=ev;
  result:=public.update_event_priority_mode(team,ev,'off',init_op);
  assert result->>'priorityMode'='off' and (result->>'revision')::bigint=prior_revision+1;
  assert public.update_event_priority_mode(team,ev,'off',init_op)=result;
  result:=public.update_event_priority_mode(team,ev,'five_tier');
  assert result->>'priorityMode'='five_tier' and result->>'eventId'=ev::text;
  assert (select last_revision=prior_revision+2 and last_revision=(result->>'revision')::bigint
    from public.events where (team_id,id)=(team,ev));
  assert public.update_event_priority_mode(team,ev,'off',init_op)=result;
  reset role;
  assert (select priority_mode='five_tier' and last_revision=prior_revision+2 from public.events where id=ev);
  assert (select count(*)=2 from public.event_changes where (team_id,event_id,command_type)=(team,ev,'update_event_priority_mode'));
  assert exists(select from public.event_changes c join public.operation_receipts r using(team_id,event_id,op_id,revision)
    where (c.team_id,c.event_id,c.revision)=(team,ev,prior_revision+2) and r.response=result
      and c.changes @> jsonb_build_array(jsonb_build_object('entity','event','entityId',ev,'priorityMode','five_tier')));
  assert (select operation_id=init_op and priority_mode='off' from private.event_priority_mode_inits where (team_id,event_id)=(team,ev));
  set local role authenticated;
  assert public.field_snapshot(team,ev)->>'priorityMode'='five_tier';
  assert public.list_customer_portal_links(team,ev)->>'eventPriorityMode'='five_tier';
  assert exists(select from jsonb_array_elements(public.list_my_access_spaces()->'events') e where e->>'id'=ev::text and e->>'priorityMode'='five_tier');
  result:=public.create_customer_portal_link(team,ev,gen_random_uuid(),null,'Customer A','editable');
  token_a:=result->>'token'; link_a:=(result#>>'{link,linkId}')::uuid;
  token_b:=public.create_customer_portal_link(team,ev,gen_random_uuid(),null,'Customer B','editable')->>'token';
  token_ro:=public.create_customer_portal_link(team,ev,gen_random_uuid(),null,'Readonly','read_only')->>'token';
  admin_cmd:=jsonb_build_object('boothId',booth,'customerName','Manager batch','priority','casual',
    'items',jsonb_build_array(pg_temp.item(admin_task)));
  perform public.task_entry_add(team,ev,gen_random_uuid(),admin_cmd);
  foreach tier in array array['must','high','normal','low','casual'] loop
    assert public.preview_demand_import(team,ev,jsonb_set(import_doc,'{requests,0,priority}',to_jsonb(tier)))->'canCommit'='true';
  end loop;

  historic_doc:=jsonb_set(jsonb_set(import_doc,'{requests,0,externalRequestId}','"historic"'),'{requests,0,priority}','"must"');
  result:=public.preview_demand_import(team,ev,historic_doc);
  perform public.commit_demand_import(team,ev,(result->>'batchId')::uuid);

  set local role anon;
  perform pg_temp.actor(null);
  assert public.customer_portal_snapshot(token_a)#>'{portal,allowedPriorities}'='["must","high","normal","low","casual"]';
  add_cmd:=jsonb_build_object('boothId',booth,'items',jsonb_build_array(pg_temp.item(a1)-'images',pg_temp.item(a2)-'images'));
  perform public.customer_portal_add_demand(token_a,gen_random_uuid(),add_cmd);
  add_cmd:=jsonb_set(add_cmd,'{items}',jsonb_build_array(pg_temp.item(a3)-'images'));
  perform public.customer_portal_add_demand(token_a,gen_random_uuid(),add_cmd);
  perform public.customer_portal_add_demand(token_b,gen_random_uuid(),jsonb_set(add_cmd,'{items}',jsonb_build_array(pg_temp.item(b1)-'images')));
  reset role;
  select to_jsonb(t)||jsonb_build_object('request',to_jsonb(q)) into strict b_before from public.booth_tasks t
    join private.task_booth_effective_requests q on q.id=t.source_request_id where t.id=b1;
  update private.customer_portal_links set field_policy_override=subset where id=link_a;

  versions:=jsonb_build_object(a1,'1',a2,'1',a3,'1');
  cmd:=jsonb_build_object('eventBoothId',booth,'eventDay',day1,'priority','must','expectedVersions',versions);
  set local role anon;
  result:=public.customer_portal_update_booth_priority(token_a,op,cmd);
  assert result->'updatedTaskVersions'=jsonb_build_object(a1,'2',a2,'2',a3,'2') and result->>'priority'='must' and result->>'revision' is not null;
  assert public.customer_portal_update_booth_priority(token_a,op,cmd)=result;
  perform pg_temp.expect_err(format('select pg_temp.write_booth(%L,%L)',token_a,cmd),'PT409','Refresh this booth before saving.');
  perform pg_temp.expect_err(format('select pg_temp.write_booth(%L,%L)',token_ro,cmd),'42501');
  perform pg_temp.expect_err(format('select pg_temp.write_booth(%L,%L)','invalid',cmd),'42501');
  perform pg_temp.expect_err(format('select pg_temp.write_booth(%L,%L)',token_a,cmd||jsonb_build_object('eventDay',null)),'42501');
  foreach invalid in array array['{"eventDay":"2099-02-30"}'::jsonb,'{"expectedVersions":[]}','{"expectedVersions":{"bad":"1"}}',
    jsonb_build_object('expectedVersions',jsonb_build_object(a1,1)),jsonb_build_object('expectedVersions',jsonb_build_object(a1,'0')),
    '{"other":true}','{"priority":null}','{"eventBoothId":null}'] loop
    perform pg_temp.expect_err(format('select pg_temp.write_booth(%L,%L)',token_a,cmd||invalid),'22023');
  end loop;
  edit_cmd:=jsonb_build_object('taskId',a1,'expectedVersion','2');
  perform pg_temp.expect_err(format('select pg_temp.write_booth(%L,%L)',token_a,cmd||'{"priority":"low"}'),'22023');
  perform pg_temp.expect_err(format('select public.customer_portal_add_demand(%L,gen_random_uuid(),%L)',token_a,add_cmd||'{"priority":"low"}'),'22023');
  perform pg_temp.expect_err(format('select public.customer_portal_edit_task(%L,gen_random_uuid(),%L)',token_a,edit_cmd||'{"priority":"low"}'),'22023');
  reset role;
  assert not exists(select from public.booth_tasks t join private.task_booth_effective_requests q on q.id=t.source_request_id
    where t.id in (a1,a2,a3) and (q.priority,t.version)<>('must',2));
  assert (select to_jsonb(t)||jsonb_build_object('request',to_jsonb(q))=b_before and q.priority='normal' from public.booth_tasks t
    join private.task_booth_effective_requests q on q.id=t.source_request_id where t.id=b1);
  assert (select to_jsonb(b)=booth_before from public.event_booths b where id=booth);
  assert (select to_jsonb(c)=circle_before from private.activity_booth_circles c where event_booth_id=booth);
  -- One purchased item locks its sibling, but not the customer's follow-up batch.
  update public.booth_tasks set result_status='purchased' where id=a1;
  snapshot_tasks:=public.customer_portal_snapshot(token_a)->'tasks';
  assert snapshot_tasks @> jsonb_build_array(
    jsonb_build_object('taskId',a1,'locked',true,'priorityLocked',true),
    jsonb_build_object('taskId',a2,'locked',false,'priorityLocked',true),
    jsonb_build_object('taskId',a3,'locked',false,'priorityLocked',false));
  cmd:=cmd||'{"priority":"casual"}';
  perform pg_temp.expect_err(format('select pg_temp.write_booth(%L,%L)',token_a,cmd||jsonb_build_object('expectedVersions',result->'updatedTaskVersions')),'PT409');
  result:=pg_temp.write_booth(token_a,cmd||jsonb_build_object('expectedVersions',jsonb_build_object(a3,'2')));
  assert result->'updatedTaskVersions'=jsonb_build_object(a3,'3');
  assert (select count(*)=2 from public.booth_tasks t join private.task_booth_effective_requests q on q.id=t.source_request_id
    where t.id in (a1,a2) and q.priority='must' and t.version=2);
  begin
    insert into private.field_settlement_versions(team_id,event_id,day,version,kind,created_by,created_by_name,event_name,lines,adjustments,actual_minor)
    values(team,ev,day1,1,'freeze',owner_id,'Owner','Item 9','[]','[]',0);
  perform pg_temp.expect_err(format('select pg_temp.write_booth(%L,%L)',token_a,cmd),'23514','This booth is locked.');
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;
  update private.customer_portal_links set cutoff_locked=true where id=link_a;
  perform pg_temp.expect_err(format('select pg_temp.write_booth(%L,%L)',token_a,cmd),'23514');
  update private.customer_portal_links set cutoff_locked=false,allow_realtime_import_override=false where id=link_a;
  update public.events set status='active' where id=ev;
  perform pg_temp.expect_err(format('select pg_temp.write_booth(%L,%L)',token_a,cmd),'23514');
  update private.customer_portal_links set allow_realtime_import_override=true where id=link_a;

  perform pg_temp.actor(owner_id);
  foreach mode in array array['three_tier','off'] loop
    perform public.update_event_priority_mode(team,ev,mode);
    assert (select q.priority='casual' from public.booth_tasks t join private.task_booth_effective_requests q on q.id=t.source_request_id where t.id=admin_task);
    edit_cmd:=jsonb_build_object('boothId',booth,'expectedEventRevision',(select last_revision::text from public.events where id=ev),
      'items',jsonb_build_array(jsonb_build_object('taskId',admin_task,'version',(select version::text from public.booth_tasks where id=admin_task),'note',mode,'priority','casual')));
    perform public.task_booth_edit(team,ev,gen_random_uuid(),edit_cmd);
    edit_cmd:=edit_cmd||jsonb_build_object('expectedEventRevision',(select last_revision::text from public.events where id=ev));
    edit_cmd:=jsonb_set(edit_cmd,'{items,0,version}',to_jsonb((select version::text from public.booth_tasks where id=admin_task)));
    perform pg_temp.expect_err(format('select public.task_booth_edit(%L,%L,gen_random_uuid(),%L)',team,ev,jsonb_set(edit_cmd,'{items,0,priority}','"must"')),'22023');
    foreach tier in array array['must','casual'] loop
      perform pg_temp.expect_err(format('select public.task_entry_add(%L,%L,gen_random_uuid(),%L)',team,ev,admin_cmd||jsonb_build_object('priority',tier)),'22023');
    end loop;
    perform pg_temp.expect_err(format('select public.preview_demand_import(%L,%L,%L)',team,ev,
      jsonb_set(import_doc,'{requests,0,priority}','"must"')),'22023');
    select last_revision into strict prior_revision from public.events where id=ev;
    result:=public.preview_demand_import(team,ev,historic_doc);
    assert result->'canCommit'='true' and result#>>'{rows,0,status}'='duplicate';
    result:=public.commit_demand_import(team,ev,(result->>'batchId')::uuid);
    assert result @> '{"added":0,"duplicates":1}';
    assert (select last_revision=prior_revision from public.events where id=ev);
    assert public.preview_demand_import(team,ev,import_doc)->'canCommit'='true';
    assert public.customer_portal_snapshot(token_a)#>'{portal,allowedPriorities}'='[]';
    if mode='three_tier' then
      foreach tier in array array['must','casual'] loop
        perform pg_temp.expect_err(format('select pg_temp.write_booth(%L,%L)',token_b,cmd||jsonb_build_object('priority',tier)),'22023');
      end loop;
      perform pg_temp.expect_err(format('select public.update_customer_portal_event_settings(%L,%L,gen_random_uuid(),0,%L)',team,ev,
        jsonb_build_object('defaultAccessMode','editable','fieldPolicy',subset,'notice','{"enabled":false,"title":"","body":""}'::jsonb)),'22023');
      perform pg_temp.expect_err(format('select public.create_customer_portal_link(%L,%L,gen_random_uuid(),p_customer_name=>''No tiers'',p_field_policy_override=>%L)',team,ev,subset),'22023');
      perform pg_temp.expect_err(format('select public.update_customer_portal_link(%L,%L,gen_random_uuid(),%L,1,''editable'',null,''custom'',%L)',team,ev,link_a,subset),'22023');
    else
      perform public.task_entry_add(team,ev,gen_random_uuid(),(admin_cmd-'priority')||jsonb_build_object('items',jsonb_build_array(pg_temp.item(gen_random_uuid()))));
    end if;
  end loop;
  -- With no selectable tiers a previously required priority becomes implicit normal.
  update private.customer_portal_links set field_policy_override=subset||'{"priority":"required"}' where id=link_a;
  added:=gen_random_uuid();
  add_cmd:=jsonb_build_object('boothId',booth,'items',jsonb_build_array(pg_temp.item(added)-'images'));
  perform public.customer_portal_add_demand(token_a,gen_random_uuid(),add_cmd);
  assert (select q.priority='normal' from public.booth_tasks t join private.task_booth_effective_requests q on q.id=t.source_request_id where t.id=added);

  -- All three portal operations reject even a neutral explicit priority when disabled.
  edit_cmd:=jsonb_build_object('taskId',a3,'expectedVersion','3','priority','normal');
  foreach restricted in array array[false,true] loop
    if restricted then
      perform public.update_event_priority_mode(team,ev,'five_tier');
      update private.customer_portal_links set field_policy_override=policy||'{"priority":"hidden"}' where id=link_a;
    end if;
    perform pg_temp.expect_err(format('select pg_temp.write_booth(%L,%L)',token_a,cmd||'{"priority":"normal"}'),'23514');
    perform pg_temp.expect_err(format('select public.customer_portal_add_demand(%L,gen_random_uuid(),%L)',token_a,add_cmd||'{"priority":"normal"}'),'23514');
    perform pg_temp.expect_err(format('select public.customer_portal_edit_task(%L,gen_random_uuid(),%L)',token_a,edit_cmd),'23514');
    perform pg_temp.expect_err(format('select public.customer_portal_add_demand(%L,gen_random_uuid(),%L)',token_a,add_cmd||'{"priority":null}'),'23514');
  end loop;

  perform public.update_event_priority_mode(team,ev,'five_tier');
  update private.customer_portal_links set field_policy_override=subset||'{"priority":"required"}' where id=link_a;
  added:=gen_random_uuid();
  add_cmd:=jsonb_build_object('boothId',booth,'items',jsonb_build_array(pg_temp.item(added)-'images'));
  perform pg_temp.expect_err(format('select public.customer_portal_add_demand(%L,gen_random_uuid(),%L)',token_a,add_cmd),
    '22023','Field "priority" is required for this share link.');
  perform pg_temp.expect_err(format('select public.customer_portal_add_demand(%L,gen_random_uuid(),%L)',token_a,add_cmd||'{"priority":null}'),
    '22023','Field "priority" is required for this share link.');
  update private.customer_portal_links set field_policy_override=subset where id=link_a;
  perform public.customer_portal_add_demand(token_a,gen_random_uuid(),add_cmd);
  assert (select q.priority='casual' from public.booth_tasks t join private.task_booth_effective_requests q on q.id=t.source_request_id where t.id=added);
  perform public.customer_portal_edit_task(token_a,gen_random_uuid(),jsonb_build_object('taskId',added,'expectedVersion','1','priority','must'));
  assert (select q.priority='must' from public.booth_tasks t join private.task_booth_effective_requests q on q.id=t.source_request_id where t.id=added);
  added:=gen_random_uuid();
  perform public.customer_portal_add_demand(token_a,gen_random_uuid(),jsonb_set(add_cmd,'{items,0,taskId}',to_jsonb(added))||'{"priority":null}');
  assert (select q.priority='casual' from public.booth_tasks t join private.task_booth_effective_requests q on q.id=t.source_request_id where t.id=added);
end $$;

rollback;
select 'verify-five-tier-priority-and-portal-controls: ok' as verification;
