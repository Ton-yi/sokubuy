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
  r record;
begin
  perform pg_temp.check_8f((select relrowsecurity from pg_class where oid=perms) and exists(
    select from pg_policies where (schemaname,tablename,policyname,cmd)=('private','customer_portal_chat_permissions','deny_clients','ALL')
      and roles @> array['anon','authenticated']::name[] and qual='false' and with_check='false'), 'chat permissions RLS');
  foreach who in array array['anon','authenticated','service_role'] loop
    perform pg_temp.check_8f(not has_table_privilege(who,perms,'select,insert,update,delete,truncate,references,trigger')
      and not has_any_column_privilege(who,perms,'select,insert,update,references'), 'chat permissions ACL ' || who);
  end loop;
  perform pg_temp.check_8f(
    not has_table_privilege('anon','public.field_chat_messages','select,insert,update,delete')
    and not has_any_column_privilege('anon','public.field_chat_messages','select,insert,update')
    and has_column_privilege('authenticated','public.field_chat_messages','author_kind','SELECT')
    and has_column_privilege('authenticated','public.field_chat_messages','portal_customer_id','SELECT')
    and not has_column_privilege('authenticated','public.field_chat_messages','portal_link_id','SELECT'),
    'field_chat_messages role and column ACL');
  for r in select p.*, n.nspname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where (n.nspname, p.proname) in (
      ('private','customer_portal_effective_allow_realtime_import'),
      ('private','customer_portal_effective_cutoff_locked'),
      ('private','customer_portal_link_write_lock_reason'),
      ('private','customer_portal_chat_room_active'),
      ('private','customer_portal_resolve_locked'),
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
  upload_res jsonb;
  avatar_path text := owner_id::text || '/' || gen_random_uuid()::text || '.png';
  img_path text;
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
  -- Partial unique index rejects duplicate (team_id,event_id,external_order_id,external_item_id) for external_hub
  perform pg_temp.expect_err(format(
    'insert into public.source_requests(team_id,event_id,source_system,source_type,external_request_id,external_order_id,external_item_id,payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id) values(%L,%L,''hub'',''external_hub'',''ext-2'',''ORD-100'',''ITEM-1'',%L,''A-01'',''Dup'',1,%L)',
    team,event1,repeat('b',64),booth), '23505');
  -- external_item_id without external_order_id rejected
  perform pg_temp.expect_err(format(
    'insert into public.source_requests(team_id,event_id,source_type,external_item_id,payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id) values(%L,%L,''external_hub'',''ITEM-ONLY'',%L,''A-01'',''Bad'',1,%L)',
    team,event1,repeat('c',64),booth), '23514');
  -- Invalid source_type or control chars rejected
  perform pg_temp.expect_err(format(
    'insert into public.source_requests(team_id,event_id,source_type,payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id) values(%L,%L,''unknown'',%L,''A-01'',''Bad'',1,%L)',
    team,event1,repeat('d',64),booth), '23514');
  perform pg_temp.expect_err(format(
    'insert into public.source_requests(team_id,event_id,source_type,external_order_id,payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id) values(%L,%L,''external_hub'',E''ORD\n1'',%L,''A-01'',''Bad'',1,%L)',
    team,event1,repeat('e',64),booth), '23514');
  -- Backfill check: simulated pre-8F portal row updates cleanly when trigger disabled
  insert into public.source_requests(id,team_id,event_id,source_system,external_request_id,payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id)
    values(req_backfill,team,event1,'stallrun.customer-portal','legacy-1',repeat('f',64),'A-01','Legacy Portal',1,booth);
  alter table public.source_requests disable trigger source_request_immutable;
  update public.source_requests set source_type='portal' where id=req_backfill and source_system='stallrun.customer-portal' and source_type='manual';
  alter table public.source_requests enable trigger source_request_immutable;
  perform pg_temp.check_8f((select source_type='portal' from public.source_requests where id=req_backfill), 'portal source_type backfill');

  -- Staff list_demand_tasks includes sourceType, externalOrderId, externalItemId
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
  -- Omitting optional flags on profile update preserves existing values
  res := public.save_customer_portal_profile(team,event1,gen_random_uuid(),(res#>>'{profile,profileId}')::uuid,1,
    profile_payload - array['allowRealtimeImport','cutoffLocked']);
  perform pg_temp.check_8f(res->'profile' @> '{"allowRealtimeImport":false,"cutoffLocked":true,"revision":2}', 'profile preserves flags when omitted');

  settings := jsonb_build_object('defaultAccessMode','editable','defaultExpiryDays',30,'allowRealtimeImport',false,'cutoffLocked',false,
    'fieldPolicy',policy,'notice',disabled_notice);
  res := public.update_customer_portal_event_settings(team,event1,gen_random_uuid(),0,settings);
  perform pg_temp.check_8f(res->'eventSettings' @> '{"allowRealtimeImport":false,"cutoffLocked":false,"revision":1}', 'event settings store flags');

  -- Create links for Customer A, Customer B, Blank Customer, and a Read-Only Customer
  res := public.create_customer_portal_link(team,event1,gen_random_uuid(),null,'Customer A','editable');
  link_a := (res#>>'{link,linkId}')::uuid; cust_a := (res#>>'{link,customerId}')::uuid; token_a := res->>'token'; rev_a := (res#>>'{link,revision}')::int;
  res := public.create_customer_portal_link(team,event1,gen_random_uuid(),null,'Customer B','editable');
  link_b := (res#>>'{link,linkId}')::uuid; cust_b := (res#>>'{link,customerId}')::uuid; token_b := res->>'token';
  res := public.create_customer_portal_link(team,event1,gen_random_uuid(),blank_cust,null,'editable');
  link_blank := (res#>>'{link,linkId}')::uuid; token_blank := res->>'token';
  res := public.create_customer_portal_link(team,event1,gen_random_uuid(),null,'ReadOnly Customer','read_only');
  ro_link := (res#>>'{link,linkId}')::uuid; ro_token := res->>'token';

  listing := public.list_customer_portal_links(team,event1);
  perform pg_temp.check_8f(jsonb_array_length(listing->'chatRooms')=4
    and listing#>>'{chatRooms,0,kind}'='main'
    and listing#>>'{chatRooms,1,kind}'='day'
    and listing#>>'{chatRooms,3,kind}'='venue', 'list_customer_portal_links includes ordered active chatRooms');

  -- Event is still draft: allowRealtimeImport=false does NOT block writes yet
  set local role anon;
  perform pg_temp.actor(null);
  perform public.customer_portal_add_demand(token_a,gen_random_uuid(),jsonb_build_object(
    'boothId',booth,'items',jsonb_build_array(jsonb_build_object('taskId',task_a,'name','Portal Book','quantity',1))));
  snap := public.customer_portal_snapshot(token_a);
  perform pg_temp.check_8f(snap#>'{portal,allowRealtimeImport}'='false'
    and snap#>'{portal,cutoffLocked}'='false'
    and snap#>'{portal,writeLockReason}'='null'
    and snap#>'{portal,effectiveCanEdit}'='true'
    and snap#>'{portal,hasValidCustomerName}'='true'
    and snap#>'{tasks,0,sourceType}'='"portal"'
    and snap#>'{tasks,0,externalOrderId}'='null', 'draft portal snapshot & portal sourceType');
  reset role;

  -- Activate event: event allowRealtimeImport=false now locks Customer A
  update public.events set status='active' where id=event1;
  set local role anon;
  perform pg_temp.actor(null);
  snap := public.customer_portal_snapshot(token_a);
  perform pg_temp.check_8f(snap#>>'{portal,writeLockReason}'='realtime_import_disabled'
    and snap#>'{portal,effectiveCanEdit}'='false'
    and snap->'catalog'='null'
    and snap#>'{tasks,0,locked}'='true'
    and snap#>>'{tasks,0,lockReason}'='realtime_import_disabled', 'active event realtime_import_disabled lock');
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
  reset role;

  -- Link override unlocks Customer A while event is active (plus idempotent replay & validation)
  set local role authenticated;
  perform pg_temp.actor(owner_id);
  perform pg_temp.expect_err(format('select public.set_customer_portal_link_controls(%L,%L,gen_random_uuid(),%L,%s,''custom'',null,null)',team,event1,link_a,rev_a),'22023');
  perform pg_temp.expect_err(format('select public.set_customer_portal_link_controls(%L,%L,gen_random_uuid(),%L,%s,''inherit'',true,null)',team,event1,link_a,rev_a),'22023');
  perform pg_temp.expect_err(format('select public.set_customer_portal_link_controls(%L,%L,gen_random_uuid(),%L,99,''custom'',true,null)',team,event1,link_a),'40001');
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
  -- Link cutoff_locked blocks all writes & image upload
  set local role authenticated;
  perform pg_temp.actor(owner_id);
  res := public.set_customer_portal_link_controls(team,event1,gen_random_uuid(),link_a,rev_a,'keep',null,true);
  rev_a := (res#>>'{link,revision}')::int;
  set local role anon;
  perform pg_temp.actor(null);
  snap := public.customer_portal_snapshot(token_a);
  perform pg_temp.check_8f(snap#>'{portal,cutoffLocked}'='true' and snap#>>'{portal,writeLockReason}'='cutoff_locked'
    and snap#>'{portal,effectiveCanEdit}'='false' and snap->'catalog'='null'
    and snap#>>'{tasks,0,lockReason}'='cutoff_locked', 'link cutoff_locked snapshot');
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
  reset role;

  -- Event-level cutoff_locked also locks Customer B even though Customer B's link cutoff_locked is false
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

  -- === C. Chat Permissions, Isolation, Rotation, Blank-Name Guard & Messaging ===
  -- Reject cross-event roomId, duplicate roomId, invalid permission
  perform pg_temp.expect_err(format('select public.set_customer_portal_chat_permissions(%L,%L,gen_random_uuid(),%L,%s,%L)',
    team,event1,link_a,rev_a,jsonb_build_array(jsonb_build_object('roomId',other_main_room,'permission','read'))),'22023');
  perform pg_temp.expect_err(format('select public.set_customer_portal_chat_permissions(%L,%L,gen_random_uuid(),%L,%s,%L)',
    team,event1,link_a,rev_a,jsonb_build_array(jsonb_build_object('roomId',main_room,'permission','read'),jsonb_build_object('roomId',main_room,'permission','write'))),'22023');
  perform pg_temp.expect_err(format('select public.set_customer_portal_chat_permissions(%L,%L,gen_random_uuid(),%L,%s,%L)',
    team,event1,link_a,rev_a,jsonb_build_array(jsonb_build_object('roomId',main_room,'permission','admin'))),'22023');

  -- Grant Customer A: main=read, day1=write (note: Customer A still has cutoff_locked=true, chat still works!)
  res := public.set_customer_portal_chat_permissions(team,event1,op_perm,link_a,rev_a,jsonb_build_array(
    jsonb_build_object('roomId',main_room,'permission','read'),
    jsonb_build_object('roomId',day1_room,'permission','write')));
  perform pg_temp.check_8f(res=public.set_customer_portal_chat_permissions(team,event1,op_perm,link_a,rev_a,jsonb_build_array(
    jsonb_build_object('roomId',main_room,'permission','read'),
    jsonb_build_object('roomId',day1_room,'permission','write')))
    and jsonb_array_length(res#>'{link,chatPermissions}')=2, 'grant chat permissions and replay');
  rev_a := (res#>>'{link,revision}')::int;

  -- Grant Blank Customer day1=write, and Read-Only Customer day1=write
  perform public.set_customer_portal_chat_permissions(team,event1,gen_random_uuid(),link_blank,1,jsonb_build_array(
    jsonb_build_object('roomId',day1_room,'permission','write')));
  perform public.set_customer_portal_chat_permissions(team,event1,gen_random_uuid(),ro_link,1,jsonb_build_array(
    jsonb_build_object('roomId',day1_room,'permission','write')));

  -- Staff sends a message with task + image + mention in day1_room to verify sanitization
  img_path := format('%s/%s/%s/%s/%s/1-%s.png',team,event1,owner_id,day1_room,staff_msg_id,repeat('a',64));
  insert into storage.objects(bucket_id,name,owner_id) values('stallrun-field-chat',img_path,owner_id::text);
  perform public.send_field_chat_room_message(team,event1,day1_room,staff_msg_id,owner_id,'message','Staff update',
    task_a,array[img_path],array[runner],false,null);

  -- Customer A snapshot & chat reads/writes (even with cutoff_locked=true!)
  set local role anon;
  perform pg_temp.actor(null);
  -- Direct anon SELECT denied on field_chat_messages & customer_portal_chat_permissions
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
    and strpos(msgs::text, owner_id::text)=0
    and strpos(msgs::text, img_path)=0
    and strpos(msgs::text, task_a::text)=0, 'sanitized staff message to customer');

  -- Read-only room rejects send; unauthorized rooms (day2, venue, other event) reject list & send
  perform pg_temp.expect_err(format('select public.customer_portal_send_chat_message(%L,gen_random_uuid(),%L,''Hi'')',token_a,main_room),'42501');
  perform pg_temp.expect_err(format('select public.customer_portal_list_chat_messages(%L,%L)',token_a,day2_room),'42501');
  perform pg_temp.expect_err(format('select public.customer_portal_list_chat_messages(%L,%L)',token_a,venue_room),'42501');
  perform pg_temp.expect_err(format('select public.customer_portal_list_chat_messages(%L,%L)',token_a,other_main_room),'42501');
  -- Customer B (no grants) cannot read day1_room
  perform pg_temp.expect_err(format('select public.customer_portal_list_chat_messages(%L,%L)',token_b,day1_room),'42501');

  -- Customer A sends message + idempotent replay + conflict rejection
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

  -- Read-only link WITH chat write permission can read AND send (and sees Customer A's message with isOwn=false)
  msgs := public.customer_portal_list_chat_messages(ro_token,day1_room);
  perform pg_temp.check_8f(jsonb_array_length(msgs)=2 and msgs#>'{1,isOwn}'='false' and msgs#>>'{1,authorName}'='Customer A', 'other customer sees isOwn=false');
  perform pg_temp.check_8f((public.customer_portal_send_chat_message(ro_token,gen_random_uuid(),day1_room,'RO link message')->>'isOwn')='true',
    'read-only link with write chat permission can send');

  -- Blank/whitespace customer display name mute guard
  snap := public.customer_portal_snapshot(token_blank);
  perform pg_temp.check_8f(snap#>'{portal,hasValidCustomerName}'='false'
    and snap#>'{portal,chatRooms,0,permission}'='"write"'
    and snap#>'{portal,chatRooms,0,canSend}'='false', 'blank customer name snapshot disables canSend');
  perform pg_temp.expect_err(format('select public.customer_portal_send_chat_message(%L,gen_random_uuid(),%L,''Muted'')',token_blank,day1_room),
    '23514', 'A customer display name is required before sending chat messages.');
  -- Blank customer can still read messages
  perform pg_temp.check_8f(jsonb_array_length(public.customer_portal_list_chat_messages(token_blank,day1_room))=3, 'blank customer can still read');

  -- Staff sees authorKind='customer_portal', portalCustomerId, mentioned=false, and avatar RPC safely ignores null author_id
  set local role authenticated;
  perform pg_temp.actor(runner);
  staff_msgs := public.list_field_chat_room_messages(team,event1,day1_room);
  perform pg_temp.check_8f(jsonb_array_length(staff_msgs)=3
    and staff_msgs->1 @> jsonb_build_object('id',op_chat,'authorId',null,'authorKind','customer_portal',
      'portalCustomerId',cust_a,'authorName','Customer A','mentioned',false),
    'staff list_field_chat_room_messages emits customer_portal metadata');
  perform pg_temp.check_8f(public.list_field_chat_author_avatars(team,event1,day1_room,array[null::uuid,owner_id])
    = jsonb_build_array(jsonb_build_object('authorId',owner_id,'path',avatar_path)),
    'avatar RPC handles null author_id safely');
  -- Staff reusing customer op_chat id raises 23505
  perform pg_temp.expect_err(format('select public.send_field_chat_room_message(%L,%L,%L,%L,%L,''message'',''Collision'',null,''{}'',''{}'',false,null)',
    team,event1,day1_room,op_chat,runner),'23505');

  -- Link rotation preserves controls AND chat permissions; old token immediately rejected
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

  -- Revoking chat permission ('none') immediately removes access
  set local role authenticated;
  perform pg_temp.actor(owner_id);
  res := public.set_customer_portal_chat_permissions(team,event1,gen_random_uuid(),rotated_link_a,1,jsonb_build_array(
    jsonb_build_object('roomId',day1_room,'permission','none')));
  perform pg_temp.check_8f(jsonb_array_length(res#>'{link,chatPermissions}')=1, 'none deletes permission row');
  set local role anon;
  perform pg_temp.actor(null);
  perform pg_temp.expect_err(format('select public.customer_portal_list_chat_messages(%L,%L)',token_a,day1_room),'42501');

  -- Closed event blocks customer chat sends (23514) while allowing reads; expired link blocks both (42501)
  reset role;
  update public.events set status='closed' where id=event1;
  set local role anon;
  perform pg_temp.actor(null);
  perform pg_temp.check_8f(public.customer_portal_snapshot(ro_token)#>'{portal,chatRooms,0,canSend}'='false', 'closed event sets canSend=false');
  perform pg_temp.expect_err(format('select public.customer_portal_send_chat_message(%L,gen_random_uuid(),%L,''Closed'')',ro_token,day1_room),
    '23514', 'This activity is closed.');
  perform pg_temp.check_8f(jsonb_array_length(public.customer_portal_list_chat_messages(ro_token,day1_room))=4, 'closed event still allows reading chat');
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
