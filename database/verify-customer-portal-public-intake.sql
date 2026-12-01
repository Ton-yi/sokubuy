begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';
set local plpgsql.check_asserts = on;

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
  mapfile jsonb := '{"format":"stallrun.map-template.v1","name":"Intake fixture map","numbering":{"format":"hyphenated","numberWidth":2},
    "cells":[{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]}';
begin
  insert into public.venues(team_id,id,name) values(team,venue,'East Hall');
  insert into public.halls(team_id,id,venue_id,name) values(team,hall,venue,'Hall 1');
  perform public.set_event_days(team,event_id,array[day,day+1],0);
  perform public.save_map_draft(team,null,template,0,mapfile,jsonb_build_object('venueId',venue,'venueName','East Hall','hallId',hall,'hallName','Hall 1'),null,gen_random_uuid());
  map_id := (public.apply_activity_map_for_day(team,event_id,hall,template,1,0,gen_random_uuid(),day)->>'published_map_id')::uuid;
  return (select id from public.event_booths where event_map_id=map_id);
end $$;

create function pg_temp.add_item(token text,booth uuid,task uuid) returns void language sql as $$
  select public.customer_portal_add_demand(token,gen_random_uuid(),jsonb_build_object('boothId',booth,'items',
    jsonb_build_array(jsonb_build_object('taskId',task,'name','Fixture book','quantity',1,'referenceUnitPriceMinor',100))));
$$;

do $$
declare tbl text; role_name text; sig text; api record;
begin
  foreach tbl in array array['customer_portal_intake_links','customer_portal_intake_visits','customer_portal_intake_auth_failures','event_customer_identities'] loop
    assert (select relrowsecurity from pg_class where oid=('private.'||tbl)::regclass)
      and exists(select from pg_policies where schemaname='private' and tablename=tbl and policyname='deny_clients'
        and roles @> array['anon','authenticated']::name[] and qual='false' and with_check='false'),tbl;
    foreach role_name in array array['anon','authenticated','service_role'] loop
      assert not has_table_privilege(role_name,'private.'||tbl,'select,insert,update,delete,truncate,references,trigger')
        and not has_any_column_privilege(role_name,'private.'||tbl,'select,insert,update,references'),tbl;
    end loop;
  end loop;
  foreach sig in array array[
    'private.event_customer_identities_map(uuid,uuid)','private.customer_portal_intake_auth_lock(text)',
    'private.customer_portal_recovery_candidates(private.customer_portal_intake_links,text,text,text)',
    'private.event_customer_has_frozen_tasks(uuid,uuid,uuid)',
    'private.customer_portal_encrypt_text(text)',
    'private.customer_portal_decrypt_text(bytea)',
    'private.customer_portal_hash_pin(text)',
    'private.customer_portal_verify_pin(text,text)',
    'private.customer_portal_normalize_verification_answer(text)',
    'private.customer_portal_intake_defaults(integer,integer,text,text,bytea)',
    'private.customer_portal_parse_intake_defaults(jsonb)',
    'private.event_active_customer_ids(uuid,uuid)',
    'private.event_customer_identity_info(uuid,uuid,uuid)',
    'private.event_customer_identity_json(uuid,uuid,uuid)',
    'private.event_customer_generate_suffix(uuid,uuid,text)',
    'private.event_customer_ensure_collision_suffixes(uuid,uuid,text)',
    'private.customer_portal_intake_notice(private.customer_portal_intake_links)',
    'private.customer_portal_intake_recorded(private.customer_portal_links)',
    'private.customer_portal_intake_summary(private.customer_portal_intake_links)',
    'private.customer_portal_apply_intake_payload(private.customer_portal_intake_links,jsonb,uuid)',
    'private.customer_portal_manage_intake(uuid,uuid,uuid,uuid,integer,jsonb,text)',
    'private.customer_portal_intake_event_closed(uuid,uuid)',
    'private.event_customer_on_activation()',
    'private.customer_portal_intake_resolve(text)',
    'private.customer_portal_intake_visit(private.customer_portal_intake_links,text)',
    'private.customer_portal_intake_gate(private.customer_portal_intake_links,text)',
    'private.customer_portal_intake_visitor_scope(text)',
    'private.customer_portal_intake_retry(text[])',
    'private.customer_portal_intake_failure(text[],text)',
    'private.event_customer_write_identity(uuid,uuid,uuid,text,text)',
    'private.customer_portal_change_identity(uuid,uuid,uuid,uuid,text,text,uuid,private.customer_portal_links)'] loop
    foreach role_name in array array['anon','authenticated','service_role'] loop
      assert not has_function_privilege(role_name,sig,'execute'),sig;
    end loop;
  end loop;
  for api in select * from (values
    ('public.create_customer_portal_intake_link(uuid,uuid,uuid,jsonb)',false),
    ('public.update_customer_portal_intake_link(uuid,uuid,uuid,uuid,integer,jsonb)',false),
    ('public.revoke_customer_portal_intake_link(uuid,uuid,uuid,uuid,integer)',false),
    ('public.revoke_intake_spawned_portal_links(uuid,uuid,uuid,uuid)',false),
    ('public.customer_portal_intake_snapshot(text,text)',true),
    ('public.customer_portal_intake_claim(text,uuid,text,text,text)',true),
    ('public.customer_portal_intake_recover_link(text,text,text,text,text)',true),
    ('public.customer_portal_set_recovery_pin(text,uuid,text)',true),
    ('public.customer_portal_update_identity(text,uuid,text,text)',true),
    ('public.update_event_customer_identity(uuid,uuid,uuid,uuid,text,text)',false)) f(signature,anonymous) loop
    assert has_function_privilege('anon',api.signature,'execute')=api.anonymous and
      has_function_privilege('authenticated',api.signature,'execute') and not has_function_privilege('service_role',api.signature,'execute'),api.signature;
    assert (select prosecdef=api.anonymous and proconfig=array['search_path=""'] from pg_proc where oid=api.signature::regprocedure),api.signature;
    if not api.anonymous then
      sig:=replace(api.signature,'public.','private.');
      assert has_function_privilege('authenticated',sig,'execute') and not has_function_privilege('anon',sig,'execute')
        and not has_function_privilege('service_role',sig,'execute') and
        (select prosecdef and proconfig=array['search_path=""'] from pg_proc where oid=sig::regprocedure),sig;
    end if;
  end loop;
end $$;

do $$
declare
  team uuid:=gen_random_uuid(); ev uuid:=gen_random_uuid(); past uuid:=gen_random_uuid();
  owner_id uuid:=gen_random_uuid(); runner uuid:=gen_random_uuid(); booth uuid; past_booth uuid; room uuid; day_room uuid;
  manual uuid; manual_token text; past_token text; mother text; second_mother text; intake uuid; other_intake uuid;
  child text; twin text; child_id uuid; child_customer uuid; child_task uuid:=gen_random_uuid(); manual_task uuid:=gen_random_uuid();
  historic_task uuid:=gen_random_uuid(); suffix_a text; suffix_b text; a_name text; b_name text;
  res jsonb; snap jsonb; profile_id uuid; cfg jsonb; settings jsonb; cmd text;
  notice jsonb:='{"enabled":true,"title":"Welcome","body":"Read me","images":[]}';
  pass jsonb:='{"maxClaims":2,"maxVisits":2,"verificationMode":"passcode","verificationQuestion":"","passcode":"Fixture Secret","answers":[]}';
  qa jsonb:='{"maxClaims":0,"maxVisits":0,"verificationMode":"qa","verificationQuestion":"Which city?","passcode":"","answers":["North Hall","Osaka"]}';
  policy jsonb:=private.customer_portal_default_field_policy()||'{"allowedPriorities":["must","normal"]}';
  visitor text:='browser-alpha'; visitor2 text:='browser-bravo'; claim_op uuid:=gen_random_uuid(); op uuid;
  grants jsonb; payload jsonb; attempt integer; invalid jsonb; pin_response jsonb; display text;
begin
  insert into auth.users(id) values(owner_id),(runner);
  insert into public.teams(id,name,created_by) values(team,'Public intake rollback fixture',owner_id);
  insert into public.team_members(team_id,user_id,role,membership_kind,display_name)
    values(team,owner_id,'owner','member','Owner'),(team,runner,'member','member','Runner');
  insert into public.events(team_id,id,name,priority_mode) values(team,ev,'Intake fixture','five_tier'),(team,past,'History','three_tier');
  insert into public.event_members(team_id,event_id,user_id,role) values(team,ev,runner,'runner');
  perform pg_temp.actor(owner_id);
  booth:=pg_temp.map_booth(team,ev,date '2099-02-01');
  past_booth:=pg_temp.map_booth(team,past,date '2099-03-01');
  select id into strict room from private.field_chat_rooms where event_id=ev and kind='main';
  grants:=jsonb_build_array(jsonb_build_object('roomId',room,'permission','write'));
  cfg:=jsonb_build_object('name','Intake profile','fieldPolicy',policy,'notice',notice);
  settings:=jsonb_build_object('defaultAccessMode','editable','fieldPolicy',policy,'notice',notice);
  set local role authenticated;
  op:=gen_random_uuid();
  res:=public.save_customer_portal_profile(team,ev,op,null,null,cfg||jsonb_build_object('intakeDefaults',pass));
  assert res#>'{profile,intakeDefaults}'=pass,'profile passcode';
  assert res=public.save_customer_portal_profile(team,ev,op,null,null,cfg||jsonb_build_object('intakeDefaults',pass)),'profile replay';
  profile_id:=(res#>>'{profile,profileId}')::uuid;
  res:=public.save_customer_portal_profile(team,ev,gen_random_uuid(),profile_id,1,cfg||jsonb_build_object('intakeDefaults',qa));
  assert res#>'{profile,intakeDefaults}'=qa,'profile QA';
  res:=public.save_customer_portal_profile(team,ev,gen_random_uuid(),profile_id,2,cfg);
  assert res#>'{profile,intakeDefaults}'=qa,'legacy profile update preserves defaults';
  res:=public.update_customer_portal_event_settings(team,ev,gen_random_uuid(),0,settings||jsonb_build_object('intakeDefaults',qa));
  assert res#>'{eventSettings,intakeDefaults}'=qa,'event QA';
  res:=public.update_customer_portal_event_settings(team,ev,gen_random_uuid(),1,settings||jsonb_build_object('intakeDefaults',pass));
  assert res#>'{eventSettings,intakeDefaults}'=pass,'event passcode';
  res:=public.update_customer_portal_event_settings(team,ev,gen_random_uuid(),2,settings);
  assert res#>'{eventSettings,intakeDefaults}'=pass,'legacy event update preserves defaults';
  res:=public.create_customer_portal_link(team,ev,gen_random_uuid(),null,'小明','editable');
  manual:=(res#>>'{link,customerId}')::uuid; manual_token:=res->>'token';
  assert res#>>'{link,customerName}'='小明' and res#>'{link,customerIdentity,hasCollision}'='false','unique manual name';
  res:=public.create_customer_portal_link(team,past,gen_random_uuid(),manual,null,'editable');
  past_token:=res->>'token';
  set local role anon;
  perform pg_temp.add_item(manual_token,booth,manual_task);
  perform pg_temp.add_item(past_token,past_booth,historic_task);
  set local role authenticated;

  foreach invalid in array array['{"unknown":1}'::jsonb,'{"verificationMode":"qa","answers":["X"," x "],"verificationQuestion":"Q"}',
    '{"verificationMode":"passcode"}','{"maxClaims":1.5}','{"maxVisits":"2"}','{"childExpiryMode":"days"}','{"cutoffLocked":null}',
    '{"expiresAt":"2000-01-01T00:00:00Z"}','{"accessMode":"other"}','{"noticeOverride":{}}','{"fieldPolicyOverride":{}}'] loop
    perform pg_temp.expect_err(format('select public.create_customer_portal_intake_link(%L,%L,gen_random_uuid(),%L)',team,ev,invalid),'22023');
  end loop;
  payload:=pass||jsonb_build_object('label','Main intake','childExpiryMode','days','childExpiryDays',7,
    'allowRealtimeImportOverride',true,'cutoffLocked',false,'fieldPolicyOverride',policy,'noticeOverride',notice,
    'chatPermissionsOverride',true,'chatPermissions',grants);
  op:=gen_random_uuid();
  res:=public.create_customer_portal_intake_link(team,ev,op,payload);
  mother:=res->>'token'; intake:=(res#>>'{intakeLink,intakeId}')::uuid;
  assert mother ~ '^[a-f0-9]{64}$' and res#>>'{intakeLink,token}'=mother and res#>>'{intakeLink,passcode}'='Fixture Secret','manager summary';
  assert res=public.create_customer_portal_intake_link(team,ev,op,payload),'create replay';
  perform pg_temp.expect_err(format('select public.update_customer_portal_intake_link(%L,%L,gen_random_uuid(),%L,9,''{}'')',team,ev,intake),'40001');
  res:=public.update_customer_portal_intake_link(team,ev,gen_random_uuid(),intake,1,'{"label":"Desk"}');
  assert res#>>'{intakeLink,revision}'='2' and res#>>'{intakeLink,passcode}'='Fixture Secret','partial update';
  res:=public.create_customer_portal_intake_link(team,ev,gen_random_uuid(),qa||'{"childExpiryMode":"never","cutoffLocked":true}');
  second_mother:=res->>'token'; other_intake:=(res#>>'{intakeLink,intakeId}')::uuid;
  perform pg_temp.actor(runner);
  foreach cmd in array array[
    format('select public.create_customer_portal_intake_link(%L,%L,gen_random_uuid(),''{}'')',team,ev),
    format('select public.update_customer_portal_intake_link(%L,%L,gen_random_uuid(),%L,2,''{}'')',team,ev,intake),
    format('select public.revoke_customer_portal_intake_link(%L,%L,gen_random_uuid(),%L,2)',team,ev,intake),
    format('select public.revoke_intake_spawned_portal_links(%L,%L,gen_random_uuid(),%L)',team,ev,intake),
    format('select public.update_event_customer_identity(%L,%L,gen_random_uuid(),%L,''X'')',team,ev,manual),
    format('select public.list_customer_portal_links(%L,%L)',team,ev)] loop
    perform pg_temp.expect_err(cmd,'42501');
    set local role anon;
    perform pg_temp.expect_err(cmd,'42501');
    set local role authenticated;
  end loop;
  perform pg_temp.actor(null);
  set local role anon;
  perform pg_temp.expect_err('select public.customer_portal_intake_snapshot(''invalid'')','42501','This share link is invalid, expired, or has been revoked.');
  snap:=public.customer_portal_intake_snapshot(mother,visitor);
  assert snap-array['intakeId','label','eventName','eventStatus','eventPriorityMode','available','unavailableReason','canRecoverExisting',
    'claimCount','maxClaims','accessMode','verificationMode','verificationQuestion','notice','expiresAt']='{}'
    and snap->>'label'='Desk' and snap->>'available'='true' and snap#>>'{notice,title}'='Welcome','snapshot allowlist';
  assert public.customer_portal_intake_snapshot(mother,visitor)=snap,'visit deduplication';
  assert public.customer_portal_intake_snapshot(mother,visitor2)->>'available'='true','second visitor';
  assert public.customer_portal_intake_snapshot(mother,'browser-charlie')->>'unavailableReason'='visit_limit_reached','visit cap';
  assert public.customer_portal_intake_snapshot(mother)->>'unavailableReason'='visit_limit_reached','missing visitor cannot bypass cap';
  perform pg_temp.expect_err(format('select public.customer_portal_intake_claim(%L,gen_random_uuid(),''New'',%L)',mother,'Fixture Secret'),'23514');
  assert public.customer_portal_intake_snapshot(mother,visitor)->>'available'='true','counted visitor returns';
  for attempt in 1..5 loop
    res:=public.customer_portal_intake_claim(mother,gen_random_uuid(),'Denied','wrong',visitor2);
    assert res->>'reason'=case when attempt=5 then 'rate_limited' else 'verification_failed' end,'passcode failure count';
  end loop;
  assert (public.customer_portal_intake_claim(mother,gen_random_uuid(),'Denied','Fixture Secret',visitor2)->>'retryAfterSeconds')::integer between 1 and 900;
  res:=public.customer_portal_intake_claim(mother,claim_op,'小明','Fixture Secret',visitor);
  child:=res->>'token'; child_id:=(res->>'linkId')::uuid; suffix_b:=res->>'nameSuffix'; b_name:=res->>'customerName';
  assert res->>'ok'='true' and res->>'hasCollision'='true' and b_name='小明 #'||suffix_b
    and suffix_b ~ '^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$' and child ~ '^[0-9a-f]{64}$','isolated claim';
  assert res=public.customer_portal_intake_claim(mother,claim_op,'小明','Fixture Secret',visitor),'claim replay';
  snap:=public.customer_portal_snapshot(child);
  assert snap->'tasks'='[]' and snap#>>'{portal,customerName}'=b_name and snap#>'{portal,recoveryPin,fromPublicIntake}'='true'
    and snap#>'{portal,fieldPolicy,allowedPriorities}'=policy->'allowedPriorities' and snap#>>'{portal,notice,title}'='Welcome','inheritance and task isolation';
  snap:=public.customer_portal_snapshot(manual_token); suffix_a:=snap#>>'{portal,identity,nameSuffix}'; a_name:='小明 #'||suffix_a;
  assert snap#>>'{portal,customerName}'=a_name and suffix_a<>suffix_b and suffix_a ~ '^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$','retroactive suffix';
  res:=public.customer_portal_send_chat_message(child,gen_random_uuid(),room,'Fixture hello');
  assert res->>'authorName'=b_name,'chat author suffix';
  perform pg_temp.add_item(child,booth,child_task);
  assert public.customer_portal_snapshot(child)#>>'{tasks,0,taskId}'=child_task::text,'only own new task';
  reset role;
  select customer_id into strict child_customer from private.customer_portal_links where id=child_id;
  assert child_customer<>manual and exists(select from private.demand_customers where id=child_customer and source_system='stallrun.public-intake'
    and customer_ref=ev::text||':'||child_id and display_name='小明'),'isolated identity';
  assert (select claim_count=1 and visit_count=2 from private.customer_portal_intake_links where id=intake),'atomic counters';
  assert (select allow_realtime_import_override and not cutoff_locked and field_policy_override=policy and chat_permissions_override
    and expires_at between now()+interval '6 days' and clock_timestamp()+interval '8 days' from private.customer_portal_links where id=child_id)
    and exists(select from private.customer_portal_chat_permissions where link_id=child_id and room_id=room and permission='write'),'child settings';
  assert (select count(*)=1 from public.event_changes where (team_id,event_id,command_type)=(team,ev,'customer_identity_updated')
    and changes @> jsonb_build_array(jsonb_build_object('entityId',manual))),'collision published the existing task customer exactly once';
  assert (select count(*)=2 and bool_and(has_collision) and count(distinct display_name)=2
    from private.event_customer_identities_map(team,ev) where customer_id in (manual,child_customer)),'set-based label map';
  assert (select display_name='小明' and not has_collision from private.event_customer_identities_map(team,past)
    where customer_id=manual),'map stays event scoped';
  assert (select bool_and(strpos(prosrc,'private.event_customer_identities_map(')>0
    and strpos(prosrc,'private.event_customer_identity_info(')=0) from pg_proc where oid in
    ('private.field_edits_snapshot(uuid,uuid)'::regprocedure,'private.list_demand_tasks_before_order_notes(uuid,uuid,uuid)'::regprocedure)),
    'both task projections consume the event label map';
  perform pg_temp.actor(owner_id);
  set local role authenticated;
  res:=public.list_customer_portal_links(team,ev);
  assert res ?& array['eventId','eventName','eventStatus','eventPriorityMode','eventSettings','profiles','chatRooms','links','customers','recentEvents','intakeLinks'];
  assert exists(select from jsonb_array_elements(res->'links') l where l->>'sourceIntakeId'=intake::text and l->>'sourceIntakeLabel'='Desk'
    and l#>>'{customerIdentity,displayName}'=b_name and l->>'customerName'=b_name);
  assert res->'intakeRecentEvents' @> jsonb_build_array(jsonb_build_object('eventKind','intake_claimed','linkId',child_id))
    and not exists(select from jsonb_array_elements((res->'recentEvents')||(res->'extendedRecentEvents')) audit
      where audit->>'eventKind'='intake_claimed'),'intake audit feed and legacy decoders';

  -- Try both managed editor entry paths and the exact target selected by the rename dialog.
  declare command jsonb; item uuid; plan jsonb;
  begin
    foreach display in array array[a_name,'小明'] loop
      item:=gen_random_uuid();
      command:=jsonb_build_object('boothId',booth,'customerId',manual,'customerName',display,'items',
        jsonb_build_array(jsonb_build_object('taskId',item,'name','Append fixture','images','[]'::jsonb,'quantity',1,'referenceUnitPriceMinor',null,'maxUnitPriceMinor',null)));
      if display=a_name then command:=command||jsonb_build_object('anchorTaskId',manual_task); end if;
      perform public.task_entry_add(team,ev,gen_random_uuid(),command);
      assert exists(select from public.list_demand_tasks(team,ev) t where t->>'taskId'=item::text and t->>'customerName'=a_name),
        'managed append uses selected customer';
    end loop;
    perform pg_temp.expect_err(format('select public.task_entry_add(%L,%L,gen_random_uuid(),%L)',team,ev,
      command||jsonb_build_object('customerName',b_name,'anchorTaskId',manual_task)),'40001');
    plan:=public.preview_event_customer_rename_merge(team,ev,manual,b_name);
    assert plan->>'mode'='merge' and plan->>'targetCustomerId'=child_customer::text,'disambiguated merge preview';
    res:=public.execute_event_customer_rename_merge(team,ev,manual,b_name,gen_random_uuid(),true,plan->>'previewKey');
    assert res->>'targetCustomerId'=child_customer::text,'disambiguated merge execution';
    raise exception using errcode='Z9002',message='undo append and merge scenario';
  exception when sqlstate 'Z9002' then null;
  end;
  res:=public.list_customer_portal_links(team,ev);
  foreach display in array array[a_name,b_name] loop
    assert exists(select from jsonb_array_elements(res->'customers') c where c->>'customerName'=display and c#>>'{customerIdentity,displayName}'=display);
    assert exists(select from public.list_demand_tasks(team,ev) t where t->>'customerName'=display),'demand list collision';
    assert exists(select from jsonb_array_elements(private.field_edits_snapshot(team,ev)->'tasks') t where t->>'customerName'=display),'field collision';
    assert exists(select from jsonb_array_elements(public.field_reconciliation_report(team,ev,date '2099-02-01')->'lines') t where t->>'customerName'=display),'ledger collision';
  end loop;
  assert exists(select from jsonb_array_elements(public.field_reconciliation_report(team,past,date '2099-03-01')->'lines') t
    where t->>'customerName'='小明' and t->>'taskId'=historic_task::text),'historical bill preserved';
  set local role anon;
  perform pg_temp.expect_err(format('select public.customer_portal_update_identity(%L,gen_random_uuid(),%L,%L)',child,'小明',lower(suffix_a)),'23505');
  res:=public.customer_portal_update_identity(child,gen_random_uuid(),'小明','OSAKA');
  assert res->>'displayName'='小明 #OSAKA';
  assert exists(select from jsonb_array_elements(public.customer_portal_list_chat_messages(child,room)) m
    where m->>'authorName'='小明 #OSAKA' and m->>'body'='Fixture hello'),'existing chat follows identity';
  op:=gen_random_uuid();
  res:=public.customer_portal_update_identity(child,op,'小明B');
  assert res=public.customer_portal_update_identity(child,op,'小明B') and res->>'displayName'='小明B' and res->>'hasCollision'='false';
  assert public.customer_portal_snapshot(manual_token)#>>'{portal,customerName}'='小明','last peer hides suffix';
  reset role;
  assert (select count(*)=2 from public.event_changes where (team_id,event_id,command_type)=(team,ev,'customer_identity_updated')
    and changes @> jsonb_build_array(jsonb_build_object('entityId',child_customer))),'visible identity changes publish once per operation';
  set local role anon;
  perform pg_temp.expect_err(format('select public.customer_portal_set_recovery_pin(%L,gen_random_uuid(),''１２３４５６'')',child),'22023');
  op:=gen_random_uuid();
  pin_response:=public.customer_portal_set_recovery_pin(child,op,'123456');
  assert pin_response->>'enabled'='true' and pin_response->>'locked'='false' and pin_response->>'updatedAt' is not null;
  assert public.customer_portal_set_recovery_pin(child,op,'123456')=pin_response,'PIN replay';
  perform pg_temp.expect_err(format('select public.customer_portal_set_recovery_pin(%L,gen_random_uuid(),''654321'')',manual_token),
    '23514','只有通过公开招募链接加入的客户才能设置 6 位跨设备找回码。');
  invalid:='{"ok":false,"reason":"invalid_credentials","retryAfterSeconds":0}';
  assert public.customer_portal_intake_recover_link(mother,'小明B','123456','Fixture Secret',visitor)
    ='{"ok":false,"reason":"ambiguous_name","retryAfterSeconds":0}','suffix required even for one active name';
  assert public.customer_portal_intake_recover_link(mother,'小明B #OSAKA','123456','wrong',visitor)=invalid,'mother verification required';
  assert public.customer_portal_intake_recover_link(mother,'小明B #OSAKA','format','Fixture Secret',visitor)=invalid,'malformed PIN';
  assert public.customer_portal_intake_recover_link(mother,'Unknown #OSAKA','123456','Fixture Secret',visitor)=invalid,'unknown name';
  assert public.customer_portal_intake_recover_link(mother,'小明 #OSAKA','654321','Fixture Secret',visitor)=invalid,'manual link excluded';
  assert public.customer_portal_intake_recover_link(mother,'小明B #OSAKA','123456','Fixture Secret',visitor)->>'token'=child,'own recovery';
  assert public.customer_portal_intake_recover_link(second_mother,'小明B #OSAKA','123456','Osaka',visitor)=invalid,'cross-mother exclusion';
  -- Seed the threshold boundary and exercise both entry points against the shared window.
  declare scope text:='intake:'||other_intake||':gate_global'; hits integer; calls text;
  begin
    reset role;
    select visit_count into hits from private.customer_portal_intake_links where id=other_intake;
    insert into private.customer_portal_intake_auth_failures(scope_key,failures) values(scope,19)
      on conflict(scope_key) do update set failures=19,window_started_at=clock_timestamp(),locked_until=null;
    set local role anon;
    res:=public.customer_portal_intake_claim(second_mother,gen_random_uuid(),'Window','nope','boundary-visitor');
    assert res->>'reason'='rate_limited' and (res->>'retryAfterSeconds')::int>0,'intake-wide threshold';
    assert public.customer_portal_intake_recover_link(second_mother,'Window #CODE','123456','Osaka','another-visitor')->>'reason'='rate_limited',
      'global cooldown crosses API, customer and visitor scopes';
    assert public.customer_portal_intake_claim(second_mother,gen_random_uuid(),'Another','Osaka','another-browser')->>'reason'='rate_limited';
    reset role;
    assert (select visit_count=hits from private.customer_portal_intake_links where id=other_intake)
      and not exists(select from private.customer_portal_intake_visits where intake_id=other_intake
        and visitor_hash=private.customer_portal_digest('visit:'||other_intake||':boundary-visitor')),'failed and throttled claims leave no visits';
    -- A successful gate does not forgive earlier failures in unrelated visitor scopes.
    update private.customer_portal_intake_auth_failures set failures=18,locked_until=null where scope_key=scope;
    set local role anon;
    assert public.customer_portal_intake_claim(second_mother,gen_random_uuid(),'Window OK','Osaka','boundary-success')->>'ok'='true';
    assert public.customer_portal_intake_recover_link(second_mother,'Window OK #CODE','654321','wrong','boundary-recover')=invalid;
    reset role;
    assert (select failures=19 from private.customer_portal_intake_auth_failures where scope_key=scope),
      'recovery gate failure counts intake-wide and successful claim preserves the shared budget';
    select prosrc into calls from pg_proc where oid='public.customer_portal_intake_recover_link(text,text,text,text,text)'::regprocedure;
    assert strpos(calls,'private.customer_portal_intake_resolve(')=0 and strpos(calls,'for update of e')=0
      and strpos(calls,'return ambiguous')<strpos(calls,'private.customer_portal_verify_pin(')
      and strpos(calls,'private.customer_portal_verify_pin(')<strpos(calls,'for key share')
      and strpos(calls,'for key share')<strpos(calls,'for update;'),'ambiguity and bcrypt precede the successful row lock';
    assert strpos(calls,'case when usable then candidate.recovery_pin_hash else dummy end')>0
      and regexp_count(calls,'private[.]customer_portal_verify_pin[(]')=1,'one bcrypt call shared by dummy and real verification';
    raise exception using errcode='Z9002',message='undo throttle boundary';
  exception when sqlstate 'Z9002' then null;
  end;
  assert public.customer_portal_intake_claim(second_mother,gen_random_uuid(),'QA','nope',visitor)->>'reason'='verification_failed';
  res:=public.customer_portal_intake_claim(second_mother,gen_random_uuid(),'QA',E'  NORTH　\tHall ',visitor);
  assert res->>'ok'='true' and res->>'expiresAt' is null,'normalized QA';
  assert public.customer_portal_snapshot(res->>'token')#>'{portal,cutoffLocked}'='true','cutoff inherited';
  assert public.customer_portal_intake_recover_link(second_mother,'QA #'||(res->>'nameSuffix'),'000000','osaka',visitor)=invalid,'unset PIN';
  assert public.customer_portal_intake_claim(second_mother,gen_random_uuid(),'QA2','oSaKa',visitor)->>'ok'='true','second accepted answer';
  res:=public.customer_portal_intake_claim(mother,gen_random_uuid(),'小明B','Fixture Secret',visitor);
  twin:=res->>'token'; assert res->>'hasCollision'='true' and twin<>child;
  perform public.customer_portal_set_recovery_pin(twin,gen_random_uuid(),'123456');
  assert public.customer_portal_intake_snapshot(mother,visitor) @> '{"available":false,"unavailableReason":"claim_limit_reached","canRecoverExisting":true}';
  perform pg_temp.expect_err(format('select public.customer_portal_intake_claim(%L,gen_random_uuid(),''Excess'',%L,%L)',mother,'Fixture Secret',visitor),'23514');
  declare bucket text:='intake:'||intake||':recover_name:'||child_id; twin_name text:=res->>'customerName';
    counters jsonb; before_total integer;
  begin
    reset role;
    insert into private.customer_portal_intake_auth_failures(scope_key,failures) values(bucket,2)
      on conflict(scope_key) do update set failures=2;
    select recovery_pin_failed_total into before_total from private.customer_portal_links where id=child_id;
    select jsonb_agg(to_jsonb(f) order by scope_key) into counters from private.customer_portal_intake_auth_failures f where scope_key like 'intake:'||intake||':%';
    set local role anon;
    assert public.customer_portal_intake_recover_link(mother,'小明B','123456','Fixture Secret',visitor)
      ='{"ok":false,"reason":"ambiguous_name","retryAfterSeconds":0}';
    reset role;
    assert (select jsonb_agg(to_jsonb(f) order by scope_key) from private.customer_portal_intake_auth_failures f
      where scope_key like 'intake:'||intake||':%')=counters,'ambiguous attempt preserves all failure rows';
    assert (select recovery_pin_failed_total=before_total from private.customer_portal_links where id=child_id);
    set local role anon;
    assert public.customer_portal_intake_recover_link(mother,twin_name,'123456','Fixture Secret',visitor)->>'token'=twin;
    reset role;
    assert (select failures=2 from private.customer_portal_intake_auth_failures where scope_key=bucket),'peer success preserves target bucket';
    set local role anon;
    assert public.customer_portal_intake_recover_link(mother,'小明B #OSAKA','654321','Fixture Secret',visitor)=invalid;
    reset role;
    assert (select recovery_pin_failed_total=before_total+1 from private.customer_portal_links where id=child_id)
      and (select recovery_pin_failed_total=0 from private.customer_portal_links where id=(res->>'linkId')::uuid),'only checked link charged';
    raise exception using errcode='Z9002',message='undo independent peer counters';
  exception when sqlstate 'Z9002' then null;
  end;
  assert public.customer_portal_intake_recover_link(mother,'小明B','123456','Fixture Secret',visitor)->>'reason'='ambiguous_name';
  assert public.customer_portal_intake_recover_link(mother,'小明B#osaka','123456','Fixture Secret','new-visitor')->>'token'=child,'recover past both caps';
  assert public.customer_portal_intake_recover_link(mother,'小明B #OSAKA','123456','Fixture Secret',visitor)->>'token'=child;
  assert public.customer_portal_set_recovery_pin(twin,gen_random_uuid(),'')='{"enabled":false,"updatedAt":null,"locked":false}';
  assert public.customer_portal_intake_recover_link(mother,'小明B #OSAKA','123456','Fixture Secret',visitor)->>'token'=child;
  for attempt in 1..15 loop
    res:=public.customer_portal_intake_recover_link(mother,'小明B #OSAKA','999999','Fixture Secret',visitor);
    if attempt%5=0 then
      assert res->>'reason'='rate_limited' and (res->>'retryAfterSeconds')::integer between 1 and 900,'five failures';
      assert public.customer_portal_intake_recover_link(mother,'小明B #OSAKA','123456','Fixture Secret','changed-browser')->>'reason'='rate_limited',
        'name lock across browsers';
      reset role;
      update private.customer_portal_intake_auth_failures set window_started_at=now()-interval '16 minutes',locked_until=now()-interval '1 minute'
        where scope_key like 'intake:'||intake||':recover%' or scope_key='intake:'||intake||':gate_global';
      set local role anon;
    else assert res=invalid,'generic wrong PIN'; end if;
  end loop;
  assert public.customer_portal_snapshot(child)#>'{portal,recoveryPin,locked}'='true','15 cumulative failures';
  assert public.customer_portal_intake_recover_link(mother,'小明B #OSAKA','123456','Fixture Secret',visitor)=invalid;
  perform public.customer_portal_set_recovery_pin(child,gen_random_uuid(),'111222');
  assert public.customer_portal_intake_recover_link(mother,'小明B #OSAKA','111222','Fixture Secret',visitor)->>'token'=child;
  reset role;
  perform pg_temp.actor(owner_id);
  declare
    late uuid; temporary_link uuid; image_path text:=format('%s/%s/%s/%s.png',team,ev,owner_id,gen_random_uuid());
    image_notice jsonb:=notice||jsonb_build_object('images',jsonb_build_array(image_path)); temp_intake uuid;
  begin
    insert into private.demand_customers(team_id,source_system,customer_ref,display_name)
      values(team,'fixture',gen_random_uuid()::text,'QA') returning id into late;
    res:=public.create_customer_portal_link(team,ev,gen_random_uuid(),late,null,'editable');
    temporary_link:=(res#>>'{link,linkId}')::uuid;
    assert (select has_collision and name_suffix is not null from private.event_customer_identity_info(team,ev,late)),
      'manual activation after an intake claim';
    perform public.revoke_customer_portal_link(team,ev,gen_random_uuid(),temporary_link,1);
    assert not exists(select from private.event_active_customer_ids(team,ev) a where a.customer_id=late),'revoked taskless identity excluded';
    insert into storage.objects(bucket_id,name,owner_id) values('stallrun-portal-notice-images',image_path,owner_id::text);
    res:=public.create_customer_portal_intake_link(team,ev,gen_random_uuid(),jsonb_build_object('noticeOverride',image_notice,'maxVisits',1));
    temp_intake:=(res#>>'{intakeLink,intakeId}')::uuid;
    perform private.customer_portal_check_image_access(jsonb_build_array(image_path),team,ev,runner);
    assert private.customer_portal_notice_image_in_use(image_path),'mother protects shared notice image';
    assert public.customer_portal_intake_snapshot(res->>'token')->>'available'='true';
    assert public.customer_portal_intake_snapshot(res->>'token')->>'unavailableReason'='visit_limit_reached','unkeyed visit counted';
    perform public.revoke_customer_portal_intake_link(team,ev,gen_random_uuid(),temp_intake,1);
    assert not private.customer_portal_notice_image_in_use(image_path),'released notice';
  end;
  begin
    -- Current writers use daily settlements. Seed a historical final version as in the Stage 8E fixture.
    alter table public.settlement_versions disable trigger field_legacy_settlement_creation_guard;
    perform public.field_command(team,ev,gen_random_uuid(),jsonb_build_object('type','record','taskId',manual_task,
      'version','1','quantity',1,'unitPriceMinor',100,'resultStatus','purchased','note','Fixture'));
    perform public.field_command(team,ev,gen_random_uuid(),jsonb_build_object('type','record','taskId',child_task,
      'version','1','quantity',1,'unitPriceMinor',100,'resultStatus','purchased','note','Fixture'));
    perform public.field_command(team,ev,gen_random_uuid(),jsonb_build_object('type','finalize',
      'expectedRevision',public.field_settlement_report(team,ev)->>'revision'));
    alter table public.settlement_versions enable trigger field_legacy_settlement_creation_guard;
    assert public.customer_portal_intake_snapshot(mother,visitor)->>'unavailableReason'='event_closed','finalized event';
    perform pg_temp.expect_err(format('select public.customer_portal_update_identity(%L,gen_random_uuid(),''Frozen'')',child),'23514');
    perform pg_temp.expect_err(format('select public.customer_portal_intake_claim(%L,gen_random_uuid(),''Frozen'')',mother),'23514');
    raise exception using errcode='Z9001', message='undo finalized-event scenario';
  exception when sqlstate 'Z9001' then null;
  end;
  declare hash_token text; bare_link text; info jsonb; hist uuid; mapped uuid;
    id_only uuid:=gen_random_uuid(); entry jsonb;
  begin
    -- A literal '#' can be part of the base. Match both interpretations before authenticating either.
    info:=public.customer_portal_intake_claim(second_mother,gen_random_uuid(),'Team#West','Osaka',visitor);
    hash_token:=info->>'token';
    perform public.customer_portal_set_recovery_pin(hash_token,gen_random_uuid(),'102030');
    assert public.customer_portal_intake_recover_link(second_mother,'Team#West','102030','Osaka',visitor)->>'token'=hash_token,'literal # base';
    info:=public.customer_portal_intake_claim(second_mother,gen_random_uuid(),'Team','North Hall',visitor);
    bare_link:=info->>'token';
    perform public.customer_portal_update_identity(bare_link,gen_random_uuid(),'Team','West');
    assert public.customer_portal_intake_recover_link(second_mother,'Team#West','102030','Osaka',visitor)->>'reason'='ambiguous_name',
      'literal and split match two active links, including one without a PIN';
    info:=public.customer_portal_snapshot(hash_token);
    assert public.customer_portal_intake_recover_link(second_mother,'Team#West #'||(info#>>'{portal,identity,nameSuffix}'),
      '102030','Osaka',visitor)->>'token'=hash_token,'explicit suffix after literal #';

    -- A day with a formal settlement blocks both identity writers for this customer in this event.
    info:=public.field_command(team,past,gen_random_uuid(),jsonb_build_object('type','record','taskId',historic_task,
      'version','1','quantity',1,'unitPriceMinor',100,'resultStatus','purchased','note','Frozen identity fixture'));
    perform public.field_reconciliation_command(team,past,gen_random_uuid(),jsonb_build_object('type','confirm','taskId',historic_task,
      'purchaseId',info->>'purchaseId','reviewRevision',null));
    info:=public.field_formal_settlement_report(team,past,date '2099-03-01');
    perform public.field_formal_settlement_command(team,past,gen_random_uuid(),jsonb_build_object('type','freeze',
      'day','2099-03-01','expectedRevision',info->>'revision'));
    assert public.customer_portal_snapshot(past_token)#>'{portal,identity,canEditIdentity}'='false'
      and public.customer_portal_snapshot(manual_token)#>'{portal,identity,canEditIdentity}'='true','freeze is event scoped';
    perform pg_temp.expect_err(format('select public.customer_portal_update_identity(%L,gen_random_uuid(),''Frozen'')',past_token),'23514');
    perform pg_temp.expect_err(format('select public.update_event_customer_identity(%L,%L,gen_random_uuid(),%L,''Frozen'')',team,past,manual),'23514');

    -- A mapped customer with only historical notes must never be silently reused during a pure rename.
    insert into private.demand_customers(team_id,source_system,customer_ref,display_name)
      values(team,'fixture-history',gen_random_uuid()::text,'Historic dictionary name') returning id into hist;
    insert into private.demand_booth_customer_notes(team_id,event_id,event_booth_id,customer_id,note)
      values(team,ev,booth,hist,'Keep the historic owner');
    entry:=jsonb_build_object('boothId',booth,'customerName','Task only','items',
      jsonb_build_array(jsonb_build_object('taskId',id_only,'name','Task only item','images','[]'::jsonb,'quantity',1,'referenceUnitPriceMinor',null,'maxUnitPriceMinor',null)));
    perform public.task_entry_add(team,ev,gen_random_uuid(),entry);
    select r.customer_id into strict mapped from public.booth_tasks t join private.task_booth_effective_requests r
      on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id) where t.id=id_only;
    perform public.update_event_customer_identity(team,ev,gen_random_uuid(),mapped,'Task only local');
    info:=public.list_customer_portal_links(team,ev);
    assert info->'intakeRecentEvents' @> jsonb_build_array(jsonb_build_object('eventKind','customer_identity_updated','linkId',null,'customerId',mapped));
    assert not exists(select from jsonb_array_elements((info->'recentEvents')||(info->'extendedRecentEvents')) a
      where a->>'eventKind' in ('intake_claimed','intake_pin_set','intake_pin_cleared','intake_pin_recovered','customer_identity_updated'));
    assert (select count(distinct a->>'eventKind')=5 from jsonb_array_elements(info->'intakeRecentEvents') a),'all five intake audit kinds';
    -- The editor can submit either the per-event base or the original team dictionary name.
    perform public.task_entry_add(team,ev,gen_random_uuid(),jsonb_set(entry||jsonb_build_object('customerId',mapped,'customerName','Task only local'),
      '{items,0,taskId}',to_jsonb(gen_random_uuid())));
    perform public.task_entry_add(team,ev,gen_random_uuid(),jsonb_set(entry||jsonb_build_object('customerId',mapped,'anchorTaskId',id_only),
      '{items,0,taskId}',to_jsonb(gen_random_uuid())));
    info:=public.execute_event_customer_rename_merge(team,ev,mapped,'Historic dictionary name',gen_random_uuid());
    assert info->>'mode'='rename' and (info->>'targetCustomerId')::uuid<>hist
      and exists(select from private.demand_booth_customer_notes where customer_id=hist and event_id=ev),'note-only history prevents implicit merge';
    raise exception using errcode='Z9002',message='undo identity and history scenarios';
  exception when sqlstate 'Z9002' then null;
  end;
  select id into strict day_room from private.field_chat_rooms where event_id=ev and kind='day' and event_day=date '2099-02-02';
  set local role authenticated;
  op:=gen_random_uuid();
  res:=public.update_event_customer_identity(team,ev,op,child_customer,'小明B','TOKYO');
  assert res=public.update_event_customer_identity(team,ev,op,child_customer,'小明B','TOKYO') and res->>'displayName'='小明B #TOKYO';
  res:=public.update_customer_portal_intake_link(team,ev,gen_random_uuid(),other_intake,1,jsonb_build_object('chatPermissionsOverride',true,
    'chatPermissions',jsonb_build_array(jsonb_build_object('roomId',day_room,'permission','read'))));
  assert res#>>'{intakeLink,chatPermissions,0,roomId}'=day_room::text;
  reset role;
  delete from public.event_days where team_id=team and event_id=ev and day=date '2099-02-02';
  assert (select chat_permissions_grants='[]' and revision=3 from private.customer_portal_intake_links where id=other_intake),'day deletion prunes grants';
  update private.customer_portal_intake_links set expires_at=now()-interval '1 day' where id=other_intake;
  set local role anon;
  perform pg_temp.expect_err(format('select public.customer_portal_intake_snapshot(%L)',second_mother),'42501');
  perform pg_temp.expect_err(format('select public.customer_portal_intake_recover_link(%L,''QA'',''123456'')',second_mother),'42501');
  reset role;
  update public.events set status='closed' where id=ev;
  set local role anon;
  assert public.customer_portal_intake_snapshot(mother,visitor)->>'unavailableReason'='event_closed';
  perform pg_temp.expect_err(format('select public.customer_portal_update_identity(%L,gen_random_uuid(),''Closed'')',child),'23514');
  perform pg_temp.expect_err(format('select public.customer_portal_set_recovery_pin(%L,gen_random_uuid(),null)',child),'23514');
  reset role;
  update public.events set status='active' where id=ev;
  -- Rotate the spawned link, then use its replacement for the rest of the lifecycle fixture.
  select revision into attempt from private.customer_portal_links where id=child_id;
  set local role authenticated;
  res:=public.create_customer_portal_link(team,ev,gen_random_uuid(),child_customer,null,'editable',null,true,child_id,attempt);
  child:=res->>'token'; child_id:=(res#>>'{link,linkId}')::uuid;
  assert res#>>'{link,sourceIntakeId}'=intake::text and res#>'{link,hasRecoveryPin}'='false','rotation preserves source, resets PIN';
  reset role;
  assert (select source_intake_id=intake and recovery_pin_hash is null and recovery_pin_updated_at is null
    and recovery_pin_failed_total=0 and recovery_pin_locked_at is null from private.customer_portal_links where id=child_id);
  set local role anon;
  assert public.customer_portal_intake_recover_link(mother,'小明B #TOKYO','111222','Fixture Secret',visitor)=invalid;
  perform public.customer_portal_set_recovery_pin(child,gen_random_uuid(),'223344');
  assert public.customer_portal_intake_recover_link(mother,'小明B #TOKYO','223344','Fixture Secret',visitor)->>'token'=child;
  set local role authenticated;
  res:=public.revoke_customer_portal_intake_link(team,ev,gen_random_uuid(),intake,2);
  assert res#>'{intakeLink,token}'='null' and res#>>'{intakeLink,status}'='revoked';
  assert (public.list_customer_portal_links(team,ev)->'intakeLinks') @> jsonb_build_array(jsonb_build_object('intakeId',intake,'activeSpawnedCount',2));
  perform pg_temp.expect_err(format('select public.update_customer_portal_intake_link(%L,%L,gen_random_uuid(),%L,3,''{}'')',team,ev,intake),'42501');
  set local role anon;
  perform pg_temp.expect_err(format('select public.customer_portal_intake_claim(%L,gen_random_uuid(),''Closed'')',mother),'42501');
  perform pg_temp.expect_err(format('select public.customer_portal_intake_snapshot(%L)',mother),'42501');
  assert public.customer_portal_snapshot(child)#>>'{portal,effectiveCanEdit}'='true';
  perform pg_temp.add_item(child,booth,gen_random_uuid());
  reset role;
  set local role authenticated;
  perform public.field_command(team,ev,gen_random_uuid(),jsonb_build_object('type','record','taskId',child_task,
    'version','1','quantity',1,'unitPriceMinor',100,'resultStatus','purchased','note','Intake fixture'));
  op:=gen_random_uuid();
  res:=public.revoke_intake_spawned_portal_links(team,ev,op,intake);
  assert res=jsonb_build_object('intakeId',intake,'revokedCount',2,'affectedRecordedCount',1),'bulk revoke counts';
  assert res=public.revoke_intake_spawned_portal_links(team,ev,op,intake),'bulk replay';
  assert public.revoke_intake_spawned_portal_links(team,ev,gen_random_uuid(),intake)->>'revokedCount'='0';
  set local role anon;
  perform pg_temp.expect_err(format('select public.customer_portal_snapshot(%L)',child),'42501');
  perform pg_temp.expect_err(format('select public.customer_portal_snapshot(%L)',twin),'42501');
  assert public.customer_portal_snapshot(manual_token)#>>'{portal,customerName}'='小明';
  reset role;
  assert (select count(*)=2 from private.customer_portal_events where event_id=ev and event_kind='link_revoked'
    and details=jsonb_build_object('reason','intake_bulk_revoke','sourceIntakeId',intake)),'scoped revoke audit';
  assert not exists(select from private.customer_portal_receipts where scope_key in ('manager:'||owner_id,'intake:'||intake)
    and (strpos(response::text,'Fixture Secret')>0 or strpos(response::text,mother)>0 or strpos(response::text,child)>0)),'receipt secrecy';
end $$;

select 'customer portal public intake verification passed' as verification;
rollback;
