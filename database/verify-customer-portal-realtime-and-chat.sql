-- Verify Stage 8F: external hub contract, realtime import & cutoff lock controls,
-- and scoped customer field chat authorization & messaging.
begin;
set local statement_timeout = '90s';
set local lock_timeout = '5s';

create function pg_temp.check_8f(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is not true then raise exception 'Stage 8F verification failed: %', label; end if;
end $$;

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
  mapfile jsonb := '{"format":"stallrun.map-template.v1","name":"Stage 8F map","numbering":{"format":"hyphenated","numberWidth":2},
    "cells":[{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]}';
begin
  insert into public.venues(team_id,id,name) values(team,venue,'East Hall');
  insert into public.halls(team_id,id,venue_id,name) values(team,hall,venue,'Hall 1');
  perform public.set_event_days(team,event_id,array[day,day+1],0);
  perform public.save_map_draft(team,null,template,0,mapfile,jsonb_build_object('venueId',venue,'venueName','East Hall','hallId',hall,'hallName','Hall 1'),null,gen_random_uuid());
  map_id := (public.apply_activity_map_for_day(team,event_id,hall,template,1,0,gen_random_uuid(),day)->>'published_map_id')::uuid;
  return (select id from public.event_booths where event_map_id=map_id);
end $$;

-- 1. Table RLS, column ACLs, and function ACL invariants
do $$
declare
  perms regclass := 'private.customer_portal_chat_permissions'::regclass;
  who text;
  rel text;
  r record;
begin
  perform pg_temp.check_8f((select relrowsecurity from pg_class where oid=perms) and exists(
    select from pg_policies where (schemaname,tablename,policyname,cmd)=('private','customer_portal_chat_permissions','deny_clients','ALL')
      and roles @> array['anon','authenticated']::name[] and qual='false' and with_check='false'), 'chat permissions RLS');
  foreach who in array array['anon','authenticated','service_role'] loop
    perform pg_temp.check_8f(not has_table_privilege(who,perms,'select,insert,update,delete,truncate,references,trigger')
      and not has_any_column_privilege(who,perms,'select,insert,update,references'), 'chat permissions ACL ' || who);
  end loop;
  foreach rel in array array['public.field_chat_messages','public.source_requests','public.booth_tasks'] loop
    perform pg_temp.check_8f(
      not has_table_privilege('anon',rel,'select,insert,update,delete')
      and not has_any_column_privilege('anon',rel,'select,insert,update'),
      'anon zero grants on ' || rel);
  end loop;
  perform pg_temp.check_8f(
    has_column_privilege('authenticated','public.field_chat_messages','author_kind','SELECT')
    and has_column_privilege('authenticated','public.field_chat_messages','portal_customer_id','SELECT')
    and not has_column_privilege('authenticated','public.field_chat_messages','portal_link_id','SELECT'),
    'field_chat_messages authenticated column ACL');
  for r in select p.*, n.nspname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where (n.nspname, p.proname) in (
      ('private','clear_portal_chat_permissions_on_day_delete'),
      ('private','customer_portal_effective_allow_realtime_import'),
      ('private','customer_portal_effective_cutoff_locked'),
      ('private','customer_portal_link_write_lock_reason'),
      ('private','customer_portal_task_lock_reason'),
      ('private','customer_portal_chat_room_active'),
      ('private','customer_portal_resolve_locked'),
      ('private','customer_portal_valid_customer_name'),
      ('private','customer_portal_plain_chat_body'),
      ('private','customer_portal_chat_message_json'),
      ('private','set_customer_portal_link_controls'),
      ('public','set_customer_portal_link_controls'),
      ('private','set_customer_portal_chat_permissions'),
      ('public','set_customer_portal_chat_permissions'),
      ('public','customer_portal_list_chat_messages'),
      ('public','customer_portal_send_chat_message')
    )
  loop
    perform pg_temp.check_8f(r.proconfig=array['search_path=""']
      and not has_function_privilege('service_role',r.oid,'execute')
      and not exists(select from aclexplode(coalesce(r.proacl,acldefault('f',r.proowner))) where grantee=0),
      r.nspname || '.' || r.proname || ' config');
  end loop;
end $$;

-- 2. End-to-end behavioral verification
do $$
declare
  team uuid := gen_random_uuid(); other_team uuid := gen_random_uuid();
  event1 uuid := gen_random_uuid(); event2 uuid := gen_random_uuid();
  owner_id uuid := gen_random_uuid(); runner uuid := gen_random_uuid(); other_owner uuid := gen_random_uuid();
  day1 date := '2099-12-10';
  booth uuid; other_booth uuid; venue_id uuid;
  main_room uuid; day1_room uuid; day2_room uuid; venue_room uuid; other_main_room uuid;
  policy jsonb := private.customer_portal_default_field_policy();
  disabled_notice jsonb := '{"enabled":false,"title":"","body":""}';
  settings jsonb; profile_payload jsonb; res jsonb; snap jsonb; listing jsonb; msgs jsonb; msg jsonb; staff_msgs jsonb;
  link_a uuid; cust_a uuid; token_a text; rev_a integer;
  link_b uuid; cust_b uuid; token_b text;
  blank_cust uuid := gen_random_uuid(); link_blank uuid; token_blank text;
  ro_link uuid; ro_token text;
  task_a uuid := gen_random_uuid(); task_hub uuid := gen_random_uuid(); req_hub uuid := gen_random_uuid();
  req_backfill uuid := gen_random_uuid();
  op_ctrl uuid := gen_random_uuid(); op_perm uuid := gen_random_uuid(); op_chat uuid := gen_random_uuid();
  staff_msg_id uuid := gen_random_uuid();
  old_token_a text; rotated_link_a uuid;
  draft_prep jsonb; draft_path text; draft_id uuid;
  avatar_path text := owner_id::text || '/' || gen_random_uuid()::text || '.png';
  img_path text;
  bad_name text;
  picker_map_id uuid := gen_random_uuid();
  push_sub_id uuid := gen_random_uuid();
  actor_id uuid;
begin
  insert into auth.users(id,raw_user_meta_data) values
    (owner_id, jsonb_build_object('avatar_storage_path', avatar_path)),
    (runner, '{}'),
    (other_owner, '{}');
  insert into storage.objects(bucket_id,name,owner_id) values('stallrun-account-avatars', avatar_path, owner_id::text);
  insert into public.teams(id,name,created_by) values(team,'Stage 8F Team',owner_id),(other_team,'Other Team',other_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (team,owner_id,'owner','Owner','member'),
    (team,runner,'member','Runner','event_guest'),
    (other_team,other_owner,'owner','Other Owner','member');
  insert into public.events(team_id,id,name) values(team,event1,'Stage 8F Event'),(other_team,event2,'Other Event');
  insert into private.demand_customers(team_id,id,source_system,customer_ref,display_name)
    values(team,blank_cust,'external','blank-name','   ');

  perform pg_temp.actor(other_owner);
  other_booth := pg_temp.map_booth(other_team,event2,day1);
  select id into strict other_main_room from private.field_chat_rooms where (team_id,event_id,kind)=(other_team,event2,'main');

  perform pg_temp.actor(owner_id);
  booth := pg_temp.map_booth(team,event1,day1);
  insert into private.event_day_members(team_id,event_id,user_id,day) values(team,event1,runner,day1);
  select id into strict venue_id from public.venues where team_id=team limit 1;
  select id into strict main_room from private.field_chat_rooms where (team_id,event_id,kind)=(team,event1,'main');
  select id into strict day1_room from private.field_chat_rooms where (team_id,event_id,kind,event_day)=(team,event1,'day',day1);
  select id into strict day2_room from private.field_chat_rooms where (team_id,event_id,kind,event_day)=(team,event1,'day',day1+1);
  set local role authenticated;
  venue_room := public.create_field_chat_venue_room(team,event1,day1,venue_id,owner_id);
  reset role;

  -- === A. source_requests external hub contract ===
  insert into public.source_requests(id,team_id,event_id,source_system,source_type,external_request_id,external_order_id,external_item_id,
    payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id)
    values(req_hub,team,event1,'hub','external_hub','ext-1','ORD-100','ITEM-1',repeat('a',64),'A-01','Hub Item',2,booth);
  insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id)
    values(task_hub,team,event1,req_hub,booth);
  perform pg_temp.expect_err(format(
    'insert into public.source_requests(team_id,event_id,source_system,source_type,external_request_id,external_order_id,external_item_id,payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id) values(%L,%L,''hub'',''external_hub'',''ext-2'',''ORD-100'',''ITEM-1'',%L,''A-01'',''Dup'',1,%L)',
    team,event1,repeat('b',64),booth), '23505');
  perform pg_temp.expect_err(format(
    'insert into public.source_requests(team_id,event_id,source_type,external_item_id,payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id) values(%L,%L,''external_hub'',''ITEM-ONLY'',%L,''A-01'',''Bad'',1,%L)',
    team,event1,repeat('c',64),booth), '23514');
  perform pg_temp.expect_err(format(
    'insert into public.source_requests(team_id,event_id,source_type,payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id) values(%L,%L,''unknown'',%L,''A-01'',''Bad'',1,%L)',
    team,event1,repeat('d',64),booth), '23514');
  perform pg_temp.expect_err(format(
    'insert into public.source_requests(team_id,event_id,source_type,external_order_id,payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id) values(%L,%L,''external_hub'',E''ORD\n1'',%L,''A-01'',''Bad'',1,%L)',
    team,event1,repeat('e',64),booth), '23514');
  insert into public.source_requests(id,team_id,event_id,source_system,external_request_id,payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id)
    values(req_backfill,team,event1,'stallrun.customer-portal','legacy-1',repeat('f',64),'A-01','Legacy Portal',1,booth);
  alter table public.source_requests disable trigger source_request_immutable;
  update public.source_requests set source_type='portal' where id=req_backfill and source_system='stallrun.customer-portal' and source_type='manual';
  alter table public.source_requests enable trigger source_request_immutable;
  perform pg_temp.check_8f((select source_type='portal' from public.source_requests where id=req_backfill), 'portal source_type backfill');

  set local role authenticated;
  perform pg_temp.actor(owner_id);
  perform pg_temp.check_8f(exists(
    select from public.list_demand_tasks(team,event1) row
    where row->>'taskId'=task_hub::text
      and row->>'sourceType'='external_hub'
      and row->>'externalOrderId'='ORD-100'
      and row->>'externalItemId'='ITEM-1'), 'staff demand task emits external hub contract');

  -- === B. Profiles, Event Settings, Link Controls & Cutoff/Realtime Locks ===
  profile_payload := jsonb_build_object('name','No-Realtime Profile','isDefault',true,'accessMode','editable',
    'allowRealtimeImport',false,'cutoffLocked',true,'fieldPolicy',policy,'notice',disabled_notice);
  res := public.save_customer_portal_profile(team,event1,gen_random_uuid(),null,null,profile_payload);
  perform pg_temp.check_8f(res->'profile' @> '{"allowRealtimeImport":false,"cutoffLocked":true}', 'profile stores realtime/cutoff flags');
  res := public.save_customer_portal_profile(team,event1,gen_random_uuid(),(res#>>'{profile,profileId}')::uuid,1,
    profile_payload - array['allowRealtimeImport','cutoffLocked']);
  perform pg_temp.check_8f(res->'profile' @> '{"allowRealtimeImport":false,"cutoffLocked":true,"revision":2}', 'profile preserves flags when omitted');

  settings := jsonb_build_object('defaultAccessMode','editable','defaultExpiryDays',30,'allowRealtimeImport',false,'cutoffLocked',false,
    'fieldPolicy',policy,'notice',disabled_notice);
  res := public.update_customer_portal_event_settings(team,event1,gen_random_uuid(),0,settings);
  perform pg_temp.check_8f(res->'eventSettings' @> '{"allowRealtimeImport":false,"cutoffLocked":false,"revision":1}', 'event settings store flags');

  res := public.create_customer_portal_link(team,event1,gen_random_uuid(),null,'Customer A','editable');
  link_a := (res#>>'{link,linkId}')::uuid; cust_a := (res#>>'{link,customerId}')::uuid; token_a := res->>'token'; rev_a := (res#>>'{link,revision}')::int;
  res := public.create_customer_portal_link(team,event1,gen_random_uuid(),null,'Customer B','editable');
  link_b := (res#>>'{link,linkId}')::uuid; cust_b := (res#>>'{link,customerId}')::uuid; token_b := res->>'token';
  res := public.create_customer_portal_link(team,event1,gen_random_uuid(),blank_cust,null,'editable');
  link_blank := (res#>>'{link,linkId}')::uuid; token_blank := res->>'token';
  res := public.create_customer_portal_link(team,event1,gen_random_uuid(),null,'ReadOnly Customer','read_only');
  ro_link := (res#>>'{link,linkId}')::uuid; ro_token := res->>'token';

  -- Unauthorized callers (runner, other_owner, anon) rejected on new manager RPCs
  foreach actor_id in array array[runner,other_owner,null::uuid] loop
    if actor_id is null then set local role anon; else set local role authenticated; end if;
    perform pg_temp.actor(actor_id);
    perform pg_temp.expect_err(format('select public.set_customer_portal_link_controls(%L,%L,gen_random_uuid(),%L,%s,''custom'',true,false)',team,event1,link_a,rev_a),'42501');
    perform pg_temp.expect_err(format('select public.set_customer_portal_chat_permissions(%L,%L,gen_random_uuid(),%L,%s,%L)',team,event1,link_a,rev_a,
      jsonb_build_array(jsonb_build_object('roomId',main_room,'permission','read'))),'42501');
  end loop;
  set local role authenticated;
  perform pg_temp.actor(owner_id);

  listing := public.list_customer_portal_links(team,event1);
  perform pg_temp.check_8f(jsonb_array_length(listing->'chatRooms')=4
    and listing#>>'{chatRooms,0,kind}'='main'
    and listing#>>'{chatRooms,1,kind}'='day'
    and listing#>>'{chatRooms,3,kind}'='venue', 'list_customer_portal_links includes ordered active chatRooms');

  -- Draft event: allowRealtimeImport=false does NOT block writes; prepare a draft image before cutoff
  set local role anon;
  perform pg_temp.actor(null);
  perform public.customer_portal_add_demand(token_a,gen_random_uuid(),jsonb_build_object(
    'boothId',booth,'items',jsonb_build_array(jsonb_build_object('taskId',task_a,'name','Portal Book','quantity',1))));
  -- Read-only token rejected on demand writes
  perform pg_temp.expect_err(format('select public.customer_portal_add_demand(%L,gen_random_uuid(),''{}'')',ro_token),'42501');
  perform pg_temp.expect_err(format('select public.customer_portal_edit_task(%L,gen_random_uuid(),''{}'')',ro_token),'42501');
  perform pg_temp.expect_err(format('select public.customer_portal_remove_task(%L,gen_random_uuid(),''{}'')',ro_token),'42501');
  snap := public.customer_portal_snapshot(token_a);
  perform pg_temp.check_8f(snap#>'{portal,allowRealtimeImport}'='false'
    and snap#>'{portal,cutoffLocked}'='false'
    and snap#>'{portal,writeLockReason}'='null'
    and snap#>'{portal,effectiveCanEdit}'='true'
    and snap#>'{portal,hasValidCustomerName}'='true'
    and snap#>'{tasks,0,sourceType}'='"portal"'
    and snap#>'{tasks,0,externalOrderId}'='null', 'draft portal snapshot & portal sourceType');
  reset role;

  set local role service_role;
  draft_prep := public.customer_portal_prepare_demand_image_upload(token_a,'add','image/png',8,null,booth);
  draft_id := (draft_prep->>'uploadId')::uuid;
  draft_path := draft_prep->>'storagePath';
  reset role;
  insert into storage.objects(bucket_id,name) values(draft_prep->>'bucket', draft_path);

  -- Active & settling events with allowRealtimeImport=false lock Customer A
  foreach bad_name in array array['settling','active'] loop
    update public.events set status=bad_name where id=event1;
    set local role anon;
    perform pg_temp.actor(null);
    snap := public.customer_portal_snapshot(token_a);
    perform pg_temp.check_8f(snap#>>'{portal,writeLockReason}'='realtime_import_disabled'
      and snap#>'{portal,effectiveCanEdit}'='false'
      and snap->'catalog'='null'
      and snap#>'{tasks,0,locked}'='false'
      and snap#>'{tasks,0,lockReason}'='null', bad_name || ' event realtime_import_disabled snapshot keeps legacy task lockReason');
    perform pg_temp.expect_err(format('select public.customer_portal_add_demand(%L,gen_random_uuid(),''{}'')',token_a),
      '23514', 'Realtime import is disabled while the event is active.');
    perform pg_temp.expect_err(format('select public.customer_portal_edit_task(%L,gen_random_uuid(),''{}'')',token_a),
      '23514', 'Realtime import is disabled while the event is active.');
    perform pg_temp.expect_err(format('select public.customer_portal_remove_task(%L,gen_random_uuid(),''{}'')',token_a),
      '23514', 'Realtime import is disabled while the event is active.');
    reset role;
    set local role service_role;
    perform pg_temp.expect_err(format('select public.customer_portal_prepare_demand_image_upload(%L,''add'',''image/png'',8)',token_a),
      '23514', 'Realtime import is disabled while the event is active.');
    perform pg_temp.expect_err(format('select public.customer_portal_finalize_demand_image_upload(%L,%L)',token_a,draft_id),
      '23514', 'Realtime import is disabled while the event is active.');
    reset role;
  end loop;

  -- Link override unlocks Customer A while event is active (plus idempotent replay & validation)
  set local role authenticated;
  perform pg_temp.actor(owner_id);
  perform pg_temp.expect_err(format('select public.set_customer_portal_link_controls(%L,%L,gen_random_uuid(),%L,%s,''custom'',null,null)',team,event1,link_a,rev_a),'22023');
  perform pg_temp.expect_err(format('select public.set_customer_portal_link_controls(%L,%L,gen_random_uuid(),%L,%s,''inherit'',true,null)',team,event1,link_a,rev_a),'22023');
  perform pg_temp.expect_err(format('select public.set_customer_portal_link_controls(%L,%L,gen_random_uuid(),%L,99,''custom'',true,null)',team,event1,link_a),'PT409');
  res := public.set_customer_portal_link_controls(team,event1,op_ctrl,link_a,rev_a,'custom',true,false);
  perform pg_temp.check_8f(res=public.set_customer_portal_link_controls(team,event1,op_ctrl,link_a,rev_a,'custom',true,false)
    and res->'link' @> '{"allowRealtimeImportOverride":true,"effectiveAllowRealtimeImport":true,"cutoffLocked":false,"effectiveCutoffLocked":false}'
    and res#>>'{link,token}'=token_a, 'link control custom override & replay');
  rev_a := (res#>>'{link,revision}')::int;
  set local role anon;
  perform pg_temp.actor(null);
  snap := public.customer_portal_snapshot(token_a);
  perform pg_temp.check_8f(snap#>'{portal,allowRealtimeImport}'='true' and snap#>'{portal,writeLockReason}'='null'
    and snap#>'{portal,effectiveCanEdit}'='true' and snap->'catalog'<>'null', 'link override unlocks active event');

  -- All-days-frozen upload guard when p_booth_id is null
  reset role;
  begin
    insert into private.field_settlement_versions(team_id,event_id,day,version,kind,created_by,created_by_name,event_name,lines,adjustments,actual_minor)
      values(team,event1,day1,1,'freeze',owner_id,'Owner','Stage 8F Event','[]','[]',0),
            (team,event1,day1+1,1,'freeze',owner_id,'Owner','Stage 8F Event','[]','[]',0);
    set local role service_role;
    perform pg_temp.expect_err(format('select public.customer_portal_prepare_demand_image_upload(%L,''add'',''image/png'',8)',token_a),
      '23514', 'This activity no longer accepts requests.');
    reset role;
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;

  -- Link cutoff_locked blocks demand writes & prepare/finalize, while allowing orphaned draft discard!
  set local role authenticated;
  perform pg_temp.actor(owner_id);
  res := public.set_customer_portal_link_controls(team,event1,gen_random_uuid(),link_a,rev_a,'keep',null,true);
  rev_a := (res#>>'{link,revision}')::int;
  set local role anon;
  perform pg_temp.actor(null);
  snap := public.customer_portal_snapshot(token_a);
  perform pg_temp.check_8f(snap#>'{portal,cutoffLocked}'='true' and snap#>>'{portal,writeLockReason}'='cutoff_locked'
    and snap#>'{portal,effectiveCanEdit}'='false' and snap->'catalog'='null'
    and snap#>'{tasks,0,locked}'='false' and snap#>'{tasks,0,lockReason}'='null', 'link cutoff_locked snapshot keeps legacy task lockReason');
  perform pg_temp.expect_err(format('select public.customer_portal_add_demand(%L,gen_random_uuid(),''{}'')',token_a),
    '23514', 'This share link is cutoff locked.');
  perform pg_temp.expect_err(format('select public.customer_portal_edit_task(%L,gen_random_uuid(),''{}'')',token_a),
    '23514', 'This share link is cutoff locked.');
  perform pg_temp.expect_err(format('select public.customer_portal_remove_task(%L,gen_random_uuid(),''{}'')',token_a),
    '23514', 'This share link is cutoff locked.');
  reset role;
  set local role service_role;
  perform pg_temp.expect_err(format('select public.customer_portal_prepare_demand_image_upload(%L,''edit'',''image/png'',8,%L)',token_a,task_a),
    '23514', 'This share link is cutoff locked.');
  perform pg_temp.expect_err(format('select public.customer_portal_finalize_demand_image_upload(%L,%L)',token_a,draft_id),
    '23514', 'This share link is cutoff locked.');
  perform pg_temp.check_8f((public.customer_portal_claim_demand_image_discard(token_a,jsonb_build_array(draft_path))->'discardPaths')
    = jsonb_build_array(draft_path), 'orphaned draft discard succeeds after cutoff');
  reset role;

  -- Event-level cutoff_locked cascades to Customer B
  set local role authenticated;
  perform pg_temp.actor(owner_id);
  perform public.update_customer_portal_event_settings(team,event1,gen_random_uuid(),1,settings||'{"cutoffLocked":true,"allowRealtimeImport":true}');
  set local role anon;
  perform pg_temp.actor(null);
  perform pg_temp.check_8f(public.customer_portal_snapshot(token_b)#>>'{portal,writeLockReason}'='cutoff_locked', 'event cutoff_locked cascades to links');
  perform pg_temp.expect_err(format('select public.customer_portal_add_demand(%L,gen_random_uuid(),''{}'')',token_b),
    '23514', 'This share link is cutoff locked.');
  set local role authenticated;
  perform pg_temp.actor(owner_id);
  perform public.update_customer_portal_event_settings(team,event1,gen_random_uuid(),2,settings||'{"cutoffLocked":false,"allowRealtimeImport":true}');

  -- === C. Chat Permissions, Isolation, Rotation, Blank/Control-Char Name Guard, Locator Stripping & Messaging ===
  perform pg_temp.expect_err(format('select public.set_customer_portal_chat_permissions(%L,%L,gen_random_uuid(),%L,%s,%L)',
    team,event1,link_a,rev_a,jsonb_build_array(jsonb_build_object('roomId',other_main_room,'permission','read'))),'22023');
  perform pg_temp.expect_err(format('select public.set_customer_portal_chat_permissions(%L,%L,gen_random_uuid(),%L,%s,%L)',
    team,event1,link_a,rev_a,jsonb_build_array(jsonb_build_object('roomId',main_room,'permission','read'),jsonb_build_object('roomId',main_room,'permission','write'))),'22023');
  perform pg_temp.expect_err(format('select public.set_customer_portal_chat_permissions(%L,%L,gen_random_uuid(),%L,%s,%L)',
    team,event1,link_a,rev_a,jsonb_build_array(jsonb_build_object('roomId',main_room,'permission','admin'))),'22023');

  -- Grant Customer A: main=read, day1=write, day2=read
  res := public.set_customer_portal_chat_permissions(team,event1,op_perm,link_a,rev_a,jsonb_build_array(
    jsonb_build_object('roomId',main_room,'permission','read'),
    jsonb_build_object('roomId',day1_room,'permission','write'),
    jsonb_build_object('roomId',day2_room,'permission','read')));
  perform pg_temp.check_8f(res=public.set_customer_portal_chat_permissions(team,event1,op_perm,link_a,rev_a,jsonb_build_array(
    jsonb_build_object('roomId',main_room,'permission','read'),
    jsonb_build_object('roomId',day1_room,'permission','write'),
    jsonb_build_object('roomId',day2_room,'permission','read')))
    and jsonb_array_length(res#>'{link,chatPermissions}')=3, 'grant chat permissions and replay');
  rev_a := (res#>>'{link,revision}')::int;

  -- Removed day clears grants on that day's rooms, restoring the day does not resurrect them, and inactive grant is rejected (22023)
  reset role;
  delete from public.event_days where (team_id,event_id,day)=(team,event1,day1+1);
  perform pg_temp.check_8f(not exists(
    select 1 from private.customer_portal_chat_permissions where (link_id,room_id)=(link_a,day2_room)),
    'deleting event_day clears chat permissions on that day');
  select revision into strict rev_a from private.customer_portal_links where id=link_a;
  set local role authenticated;
  perform pg_temp.actor(owner_id);
  perform pg_temp.expect_err(format('select public.set_customer_portal_chat_permissions(%L,%L,gen_random_uuid(),%L,%s,%L)',
    team,event1,link_a,rev_a,jsonb_build_array(jsonb_build_object('roomId',day2_room,'permission','read'))),'22023');
  -- Cleaning up ('none') on an inactive room still succeeds
  res := public.set_customer_portal_chat_permissions(team,event1,gen_random_uuid(),link_a,rev_a,jsonb_build_array(
    jsonb_build_object('roomId',day2_room,'permission','none')));
  rev_a := (res#>>'{link,revision}')::int;
  reset role;
  insert into public.event_days(team_id,event_id,day) values(team,event1,day1+1);
  perform pg_temp.check_8f(not exists(
    select 1 from private.customer_portal_chat_permissions where (link_id,room_id)=(link_a,day2_room)),
    'restoring event_day does not resurrect cleared grant');

  set local role authenticated;
  perform pg_temp.actor(owner_id);
  perform public.set_customer_portal_chat_permissions(team,event1,gen_random_uuid(),link_blank,1,jsonb_build_array(
    jsonb_build_object('roomId',day1_room,'permission','write')));
  perform public.set_customer_portal_chat_permissions(team,event1,gen_random_uuid(),ro_link,1,jsonb_build_array(
    jsonb_build_object('roomId',day1_room,'permission','write')));
  -- Customer B only gets venue_room=write (cross-customer isolation: cannot read/send day1_room)
  perform public.set_customer_portal_chat_permissions(team,event1,gen_random_uuid(),link_b,1,jsonb_build_array(
    jsonb_build_object('roomId',venue_room,'permission','write')));

  -- Staff sends a message with picker-serialized booth locators + task + image + mention in day1_room
  img_path := format('%s/%s/%s/%s/%s/1-%s.png',team,event1,owner_id,day1_room,staff_msg_id,repeat('a',64));
  insert into storage.objects(bucket_id,name,owner_id) values('stallrun-field-chat',img_path,owner_id::text);
  perform public.send_field_chat_room_message(team,event1,day1_room,staff_msg_id,owner_id,'message',
    format('Check @@[A-01](%s) and @@[%%E3%%81%%82-01](group%%3A%%5B%%22group%%22%%2C%%22secret%%22%%5D) now', picker_map_id),
    task_a,array[img_path],array[runner],false,null);

  set local role anon;
  perform pg_temp.actor(null);
  perform pg_temp.expect_err('select 1 from public.field_chat_messages limit 1','42501');
  perform pg_temp.expect_err('select 1 from private.customer_portal_chat_permissions limit 1','42501');

  snap := public.customer_portal_snapshot(token_a);
  perform pg_temp.check_8f(jsonb_array_length(snap#>'{portal,chatRooms}')=2
    and snap#>'{portal,chatRooms,0}' @> jsonb_build_object('roomId',main_room,'permission','read','canSend',false)
    and snap#>'{portal,chatRooms,1}' @> jsonb_build_object('roomId',day1_room,'permission','write','canSend',true),
    'snapshot chatRooms projection');

  msgs := public.customer_portal_list_chat_messages(token_a,day1_room);
  perform pg_temp.check_8f(jsonb_array_length(msgs)=1
    and msgs->0 ?& array['id','roomId','sequence','authorKind','authorName','isOwn','kind','body','imageCount','createdAt']
    and (msgs->0) - array['id','roomId','sequence','authorKind','authorName','isOwn','kind','body','imageCount','createdAt'] = '{}'::jsonb
    and msgs#>>'{0,authorKind}'='member'
    and msgs#>'{0,isOwn}'='false'
    and msgs#>'{0,imageCount}'='1'
    and msgs#>>'{0,body}'='Check A-01 and あ-01 now'
    and strpos(msgs::text, picker_map_id::text)=0
    and strpos(msgs::text, 'secret')=0
    and strpos(msgs::text, owner_id::text)=0
    and strpos(msgs::text, img_path)=0
    and strpos(msgs::text, task_a::text)=0, 'sanitized staff message strips booth locators & internal fields');

  perform pg_temp.expect_err(format('select public.customer_portal_send_chat_message(%L,gen_random_uuid(),%L,''Hi'')',token_a,main_room),'42501');
  perform pg_temp.expect_err(format('select public.customer_portal_list_chat_messages(%L,%L)',token_a,day2_room),'42501');
  perform pg_temp.expect_err(format('select public.customer_portal_list_chat_messages(%L,%L)',token_a,venue_room),'42501');
  perform pg_temp.expect_err(format('select public.customer_portal_list_chat_messages(%L,%L)',token_a,other_main_room),'42501');
  -- Customer B has venue_room=write, NOT day1_room
  perform pg_temp.expect_err(format('select public.customer_portal_list_chat_messages(%L,%L)',token_b,day1_room),'42501');
  perform pg_temp.expect_err(format('select public.customer_portal_send_chat_message(%L,gen_random_uuid(),%L,''Cross room'')',token_b,day1_room),'42501');

  msg := public.customer_portal_send_chat_message(token_a,op_chat,day1_room,'  Hello from portal  ');
  perform pg_temp.check_8f(msg @> jsonb_build_object('id',op_chat,'roomId',day1_room,'authorKind','customer_portal',
    'authorName','Customer A','isOwn',true,'kind','message','body','Hello from portal','imageCount',0)
    and public.customer_portal_send_chat_message(token_a,op_chat,day1_room,'Hello from portal')=msg,
    'customer chat send & idempotent replay');
  perform pg_temp.expect_err(format('select public.customer_portal_send_chat_message(%L,%L,%L,''Different body'')',token_a,op_chat,day1_room),'23505');
  perform pg_temp.expect_err(format('select public.customer_portal_send_chat_message(%L,%L,%L,''Hello from portal'')',ro_token,op_chat,day1_room),'23505');
  perform pg_temp.expect_err(format('select public.customer_portal_send_chat_message(%L,gen_random_uuid(),%L,''   '')',token_a,day1_room),'22023');
  perform pg_temp.expect_err(format('select public.customer_portal_send_chat_message(%L,gen_random_uuid(),%L,%L)',token_a,day1_room,repeat('x',2001)),'22023');
  perform pg_temp.expect_err(format('select public.customer_portal_list_chat_messages(%L,%L,1,2)',token_a,day1_room),'22023');

  msgs := public.customer_portal_list_chat_messages(ro_token,day1_room);
  perform pg_temp.check_8f(jsonb_array_length(msgs)=2 and msgs#>'{1,isOwn}'='false' and msgs#>>'{1,authorName}'='Customer A', 'other customer sees isOwn=false');
  perform pg_temp.check_8f((public.customer_portal_send_chat_message(ro_token,gen_random_uuid(),day1_room,'RO link message')->>'isOwn')='true',
    'read-only link with write chat permission can send');

  -- Blank / tab / full-width space / control-char customer display name mute guard
  foreach bad_name in array array['   ', E'\t', U&'\3000', E'Bad\nName', E'Bad\tName', E'Bad\x07Name'] loop
    reset role;
    update private.demand_customers set display_name=bad_name where id=blank_cust;
    set local role anon;
    perform pg_temp.actor(null);
    snap := public.customer_portal_snapshot(token_blank);
    perform pg_temp.check_8f(snap#>'{portal,hasValidCustomerName}'='false'
      and snap#>'{portal,chatRooms,0,permission}'='"write"'
      and snap#>'{portal,chatRooms,0,canSend}'='false', 'invalid customer name disables canSend');
    perform pg_temp.expect_err(format('select public.customer_portal_send_chat_message(%L,gen_random_uuid(),%L,''Muted'')',token_blank,day1_room),
      '23514', 'A customer display name is required before sending chat messages.');
  end loop;
  perform pg_temp.check_8f(jsonb_array_length(public.customer_portal_list_chat_messages(token_blank,day1_room))=3, 'muted customer can still read');

  -- Legacy recentEvents excludes chat kinds while extendedRecentEvents includes them
  set local role authenticated;
  perform pg_temp.actor(owner_id);
  listing := public.list_customer_portal_links(team,event1);
  perform pg_temp.check_8f(
    not exists(select 1 from jsonb_array_elements(listing->'recentEvents') e
      where e->>'eventKind' in ('chat_permissions_updated','chat_message_sent'))
    and exists(select 1 from jsonb_array_elements(listing->'extendedRecentEvents') e where e->>'eventKind'='chat_permissions_updated')
    and exists(select 1 from jsonb_array_elements(listing->'extendedRecentEvents') e where e->>'eventKind'='chat_message_sent'),
    'recentEvents stays v0.2.1-safe while extendedRecentEvents includes chat events');

  -- Staff sees legacy-compatible authorId=portalCustomerId alongside authorKind='customer_portal' & portalCustomerId
  perform pg_temp.actor(runner);
  staff_msgs := public.list_field_chat_room_messages(team,event1,day1_room);
  perform pg_temp.check_8f(jsonb_array_length(staff_msgs)=3
    and staff_msgs->1 @> jsonb_build_object('id',op_chat,'authorId',cust_a,'authorKind','customer_portal',
      'portalCustomerId',cust_a,'authorName','Customer A','mentioned',false),
    'staff list_field_chat_room_messages emits legacy-compat authorId + customer_portal metadata');
  perform pg_temp.check_8f(public.list_field_chat_author_avatars(team,event1,day1_room,array[null::uuid,owner_id,cust_a])
    = jsonb_build_array(jsonb_build_object('authorId',owner_id,'path',avatar_path))
    and private.can_read_field_chat_avatar(avatar_path, owner_id::text) is true
    and private.can_read_field_chat_avatar(avatar_path, cust_a::text) is false,
    'avatar RPC & can_read_field_chat_avatar handle customer_portal rows safely');
  perform pg_temp.expect_err(format('select public.send_field_chat_room_message(%L,%L,%L,%L,%L,''message'',''Collision'',null,''{}'',''{}'',false,null)',
    team,event1,day1_room,op_chat,runner),'23505');

  -- field_push_candidates works safely with customer_portal rows (no errors, no push emitted for customer msg)
  reset role;
  insert into private.field_push_subscriptions(id,user_id,endpoint,p256dh,auth_secret,enrolled_at)
    values(push_sub_id,runner,'https://push.example.test/sub','p256dh-test','auth-test',clock_timestamp()-interval '1 hour');
  perform pg_temp.check_8f(
    exists(select 1 from private.field_push_candidates(push_sub_id,'chat',team,event1,staff_msg_id))
    and not exists(select 1 from private.field_push_candidates(push_sub_id,'chat',team,event1,op_chat)),
    'field_push_candidates handles customer_portal rows safely');

  -- Link rotation preserves controls AND active chat permissions; old token immediately rejected
  set local role authenticated;
  perform pg_temp.actor(owner_id);
  old_token_a := token_a;
  res := public.create_customer_portal_link(team,event1,gen_random_uuid(),cust_a,null,'editable',null,true,link_a,rev_a);
  rotated_link_a := (res#>>'{link,linkId}')::uuid;
  token_a := res->>'token';
  perform pg_temp.check_8f(res->'link' @> '{"allowRealtimeImportOverride":true,"cutoffLocked":true}'
    and jsonb_array_length(res#>'{link,chatPermissions}')=2, 'rotation preserves controls and chat permissions');
  set local role anon;
  perform pg_temp.actor(null);
  perform pg_temp.expect_err(format('select public.customer_portal_list_chat_messages(%L,%L)',old_token_a,day1_room),'42501');
  perform pg_temp.expect_err(format('select public.customer_portal_send_chat_message(%L,gen_random_uuid(),%L,''Revoked'')',old_token_a,day1_room),'42501');
  perform pg_temp.check_8f(jsonb_array_length(public.customer_portal_list_chat_messages(token_a,day1_room))=3, 'rotated token keeps chat read');
  perform pg_temp.check_8f((public.customer_portal_send_chat_message(token_a,gen_random_uuid(),day1_room,'After rotate')->>'isOwn')='true',
    'rotated token keeps chat write');

  -- Revoking chat permission ('none') removes access; explicit revoke_customer_portal_link blocks all chat RPCs
  set local role authenticated;
  perform pg_temp.actor(owner_id);
  res := public.set_customer_portal_chat_permissions(team,event1,gen_random_uuid(),rotated_link_a,1,jsonb_build_array(
    jsonb_build_object('roomId',day1_room,'permission','none')));
  perform pg_temp.check_8f(jsonb_array_length(res#>'{link,chatPermissions}')=1, 'none deletes permission row');
  perform public.revoke_customer_portal_link(team,event1,gen_random_uuid(),rotated_link_a,2);
  set local role anon;
  perform pg_temp.actor(null);
  perform pg_temp.expect_err(format('select public.customer_portal_list_chat_messages(%L,%L)',token_a,main_room),'42501');
  perform pg_temp.expect_err(format('select public.customer_portal_send_chat_message(%L,gen_random_uuid(),%L,''Revoked'')',token_a,main_room),'42501');

  -- Closed & archived events block customer chat sends (23514) while allowing reads; expired link blocks both (42501)
  foreach bad_name in array array['closed','archived'] loop
    reset role;
    update public.events set status=bad_name where id=event1;
    set local role anon;
    perform pg_temp.actor(null);
    perform pg_temp.check_8f(public.customer_portal_snapshot(ro_token)#>'{portal,chatRooms,0,canSend}'='false', bad_name || ' event sets canSend=false');
    perform pg_temp.expect_err(format('select public.customer_portal_send_chat_message(%L,gen_random_uuid(),%L,''Closed'')',ro_token,day1_room),
      '23514', 'This activity is closed.');
    perform pg_temp.check_8f(jsonb_array_length(public.customer_portal_list_chat_messages(ro_token,day1_room))=4, bad_name || ' event still allows reading chat');
  end loop;
  reset role;
  update public.events set status='active' where id=event1;
  update private.customer_portal_links set expires_at=clock_timestamp()-interval '1 second' where id=ro_link;
  set local role anon;
  perform pg_temp.actor(null);
  perform pg_temp.expect_err(format('select public.customer_portal_list_chat_messages(%L,%L)',ro_token,day1_room),'42501');
  perform pg_temp.expect_err(format('select public.customer_portal_send_chat_message(%L,gen_random_uuid(),%L,''Expired'')',ro_token,day1_room),'42501');
  reset role;
end $$;

select 'customer portal realtime and chat verified' as verification;
rollback;
