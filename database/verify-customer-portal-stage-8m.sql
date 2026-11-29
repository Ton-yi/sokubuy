begin;
set local statement_timeout = '90s';
set local lock_timeout = '5s';

create function pg_temp.check_8m(ok boolean, label text) returns void language plpgsql security invoker set search_path = '' as $$
begin
  if ok is not true then raise exception 'Stage 8M verification failed: %', label; end if;
end $$;

create function pg_temp.expect_err(stmt text, expected text, message text default null) returns void language plpgsql security invoker set search_path = '' as $$
begin
  begin
    execute stmt;
  exception when others then
    if sqlstate = expected and (message is null or sqlerrm = message) then return; end if;
    raise exception 'Expected % (%), received % (%)', expected, message, sqlstate, sqlerrm;
  end;
  raise exception 'Expected SQLSTATE % (%)', expected, message;
end $$;

create function pg_temp.actor(id uuid) returns void language plpgsql security invoker set search_path = '' as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(id::text, ''), true);
  perform set_config('request.jwt.claims', case when id is null then '{"role":"anon"}'
    else jsonb_build_object('sub', id, 'role', 'authenticated', 'is_anonymous', false)::text end, true);
end $$;

do $$
declare r record; who text; proc pg_proc; uploads regclass:='private.customer_portal_chat_uploads'::regclass;
begin
  perform pg_temp.check_8m(not exists(select from private.customer_portal_links l
    join private.customer_portal_chat_permissions cp on (cp.team_id,cp.event_id,cp.link_id)=(l.team_id,l.event_id,l.id)
    where not l.chat_permissions_override),'existing explicit grant rows belong to override links');
  perform pg_temp.check_8m((select relrowsecurity from pg_class where oid=uploads) and exists(
    select from pg_policies where (schemaname,tablename,policyname,cmd)=('private','customer_portal_chat_uploads','deny_clients','ALL')
    and roles @> array['anon','authenticated']::name[] and qual='false' and with_check='false'),'upload table RLS');
  perform pg_temp.check_8m(not exists(select from pg_policies where schemaname='storage' and tablename='objects'
    and roles && array['anon','public']::name[]),'no anonymous object policies');
  foreach who in array array['anon','authenticated','service_role'] loop
    perform pg_temp.check_8m(not has_table_privilege(who,uploads,'select,insert,update,delete,truncate,references,trigger')
      and not has_any_column_privilege(who,uploads,'select,insert,update,references'),'upload table ACL '||who);
  end loop;
  for r in select * from (values
    ('private.customer_portal_name_for_match(text)','internal'),
    ('private.customer_portal_active_chat_grants(uuid,uuid,jsonb)','internal'),
    ('private.customer_portal_parse_chat_permissions(uuid,uuid,jsonb)','internal'),
    ('private.customer_portal_effective_chat_permissions(private.customer_portal_links)','internal'),
    ('private.clear_portal_chat_permissions_on_day_delete()','internal'),
    ('private.customer_portal_event_settings_json(uuid,uuid)','internal'),
    ('private.customer_portal_profile_json(private.customer_portal_profiles)','internal'),
    ('private.customer_portal_link_summary(private.customer_portal_links,boolean)','internal'),
    ('private.customer_portal_change_link(uuid,uuid,uuid,uuid,integer,text,text,timestamptz,text,jsonb,text,jsonb,text,boolean,boolean,text,jsonb)','internal'),
    ('private.customer_portal_chat_image_path(text)','internal'),
    ('private.customer_portal_chat_image_in_use(uuid,uuid,text)','internal'),
    ('private.customer_portal_chat_object_exists(text)','internal'),
    ('private.customer_portal_pending_chat_image_cleanup(private.customer_portal_links,jsonb)','internal'),
    ('private.customer_portal_check_chat_image_write(private.customer_portal_links,uuid)','internal'),
    ('private.customer_portal_chat_message_json(public.field_chat_messages,uuid,boolean)','internal'),
    ('private.update_customer_portal_event_settings(uuid,uuid,uuid,integer,jsonb)','authenticated'),
    ('private.save_customer_portal_profile(uuid,uuid,uuid,uuid,integer,jsonb)','authenticated'),
    ('private.set_customer_portal_chat_permissions(uuid,uuid,uuid,uuid,integer,jsonb)','authenticated'),
    ('private.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamptz,boolean,uuid,integer,jsonb,jsonb,text,boolean,boolean,text,jsonb,text,text)','authenticated'),
    ('private.update_customer_portal_link(uuid,uuid,uuid,uuid,integer,text,timestamptz,text,jsonb,text,jsonb,text,boolean,boolean,text,jsonb)','authenticated'),
    ('public.update_customer_portal_link(uuid,uuid,uuid,uuid,integer,text,timestamptz,text,jsonb,text,jsonb,text,boolean,boolean,text,jsonb)','authenticated'),
    ('public.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamptz,boolean,uuid,integer,jsonb,jsonb,text,boolean,boolean,text,jsonb,text,text)','authenticated'),
    ('private.revoke_customer_portal_link(uuid,uuid,uuid,uuid,integer)','authenticated'),
    ('public.revoke_customer_portal_link(uuid,uuid,uuid,uuid,integer)','authenticated'),
    ('private.execute_event_customer_rename_merge(uuid,uuid,uuid,text,uuid,boolean,text)','authenticated'),
    ('private.can_access_field_chat_image(text,boolean)','authenticated'),
    ('public.customer_portal_snapshot(text)','anon, authenticated'),
    ('public.customer_portal_list_chat_messages(text,uuid,bigint,bigint,boolean)','anon, authenticated'),
    ('public.customer_portal_send_chat_message(text,uuid,uuid,text,jsonb)','anon, authenticated'),
    ('public.customer_portal_prepare_chat_image_upload(text,uuid,text,integer,text)','service_role'),
    ('public.customer_portal_finalize_chat_image_upload(text,uuid)','service_role'),
    ('public.customer_portal_abort_chat_image_upload(uuid,boolean)','service_role'),
    ('public.customer_portal_complete_chat_image_cleanup(jsonb)','service_role'),
    ('public.customer_portal_authorize_chat_image_reads(text,uuid,jsonb)','service_role'),
    ('public.customer_portal_claim_chat_image_discard(text,uuid,jsonb)','service_role')) expected(signature,roles)
  loop
    select * into strict proc from pg_proc where oid=r.signature::regprocedure;
    perform pg_temp.check_8m(proc.proconfig=array['search_path=""'] and not exists(
      select from aclexplode(coalesce(proc.proacl,acldefault('f',proc.proowner))) where grantee=0),r.signature);
    perform pg_temp.check_8m(proc.prosecdef=case r.roles
      when 'internal' then proc.proname='clear_portal_chat_permissions_on_day_delete'
      when 'authenticated' then r.signature like 'private.%' else true end,r.signature||' security mode');
    foreach who in array array['anon','authenticated','service_role'] loop
      perform pg_temp.check_8m(has_function_privilege(who,proc.oid,'execute')=(who=any(string_to_array(r.roles,', '))),
        r.signature||' ACL '||who);
    end loop;
  end loop;
end $$;

create function pg_temp.prepare_image(token text,room uuid) returns jsonb language sql security invoker set search_path = '' as $$
  select public.customer_portal_prepare_chat_image_upload(token,room,'image/png',8,repeat('a',64));
$$;

do $$
declare
  team uuid:=gen_random_uuid(); event_id_ uuid:=gen_random_uuid(); owner_id uuid:=gen_random_uuid();
  outsider uuid:=gen_random_uuid(); customer uuid; profile uuid; link uuid; writer uuid;
  room uuid; other_room uuid; day_ date:='2099-11-29';
  grants jsonb; custom_grants jsonb; settings jsonb; profile_input jsonb; res jsonb; msgs jsonb;
  token text; reader text; test_token text; old_token text; op uuid:=gen_random_uuid(); staff_msg uuid:=gen_random_uuid();
  policy jsonb:=private.customer_portal_default_field_policy(); notice jsonb:='{"enabled":false,"title":"","body":""}';
  upload_id uuid; prepared jsonb; path text; draft text; other_path text; staff_path text; paths jsonb;
  msg jsonb; mixed jsonb; bad jsonb; scenario text; state text; reason text; n integer;
begin
  insert into auth.users(id) values(owner_id),(outsider);
  insert into public.teams(id,name,created_by) values(team,'8M verification',owner_id);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind)
    values(team,owner_id,'owner','Owner','member');
  insert into public.events(team_id,id,name) values(team,event_id_,'Chat images');
  perform pg_temp.actor(owner_id);
  perform public.set_event_days(team,event_id_,array[day_],0);
  select id into strict room from private.field_chat_rooms where (team_id,event_id,kind,event_day)=(team,event_id_,'day',day_);
  select id into strict other_room from private.field_chat_rooms where (team_id,event_id,kind)=(team,event_id_,'main');
  grants:=jsonb_build_array(jsonb_build_object('roomId',room,'permission','write'));
  custom_grants:=jsonb_build_array(jsonb_build_object('roomId',other_room,'permission','read'));
  foreach bad in array array['null'::jsonb,'{}','[null]',grants||grants,
    jsonb_build_array((grants->0)||'{"permission":"admin"}'),jsonb_build_array((grants->0)||'{"extra":1}'),
    jsonb_build_array((grants->0)||'{"roomId":"invalid"}'),
    jsonb_build_array(jsonb_build_object('roomId',gen_random_uuid(),'permission','none')),
    (select jsonb_agg(grants->0) from generate_series(1,201))] loop
    perform pg_temp.expect_err(format('select private.customer_portal_parse_chat_permissions(%L,%L,%L)',team,event_id_,bad),'22023');
  end loop;
  perform pg_temp.check_8m(private.customer_portal_parse_chat_permissions(team,event_id_,
    grants||jsonb_build_array((custom_grants->0)||'{"permission":"none"}'))=grants,'none normalized away');
  insert into private.demand_customers(team_id,source_system,customer_ref,display_name)
    values(team,'import','case-test',U&'  Case\3000\00A0Name  ');
  set local role authenticated;
  perform pg_temp.expect_err(format('select public.create_customer_portal_link(%L,%L,gen_random_uuid(),null,''Case Name'')',
    team,event_id_),'23505');
  perform public.create_customer_portal_link(team,event_id_,gen_random_uuid(),null,'case Name');
  res:=public.list_customer_portal_links(team,event_id_);
  perform pg_temp.check_8m(res#>'{eventSettings,defaultChatPermissions}'='[]','unconfigured permissions');
  settings:=jsonb_build_object('defaultAccessMode','editable','notice',notice,'fieldPolicy',policy,'defaultChatPermissions',grants);
  res:=public.create_customer_portal_link(team,event_id_,gen_random_uuid(),null,'Denied rooms','editable');
  link:=(res#>>'{link,linkId}')::uuid;
  perform public.set_customer_portal_chat_permissions(team,event_id_,gen_random_uuid(),link,1,grants);
  perform public.set_customer_portal_chat_permissions(team,event_id_,gen_random_uuid(),link,2,
    jsonb_build_array((grants->0)||'{"permission":"none"}'));
  res:=public.update_customer_portal_event_settings(team,event_id_,gen_random_uuid(),0,settings);
  perform pg_temp.check_8m((select item @> '{"chatPermissionsOverride":true,"chatPermissions":[]}'
    from jsonb_array_elements(public.list_customer_portal_links(team,event_id_)->'links') item
    where item->>'linkId'=link::text),'revoking last grant survives opening event defaults');
  perform pg_temp.check_8m(res#>'{eventSettings,defaultChatPermissions}'=grants,'event defaults');
  res:=public.update_customer_portal_event_settings(team,event_id_,gen_random_uuid(),1,settings-'defaultChatPermissions');
  perform pg_temp.check_8m(res#>'{eventSettings,defaultChatPermissions}'=grants,'legacy settings preserve grants');
  profile_input:=jsonb_build_object('name','Room preset','fieldPolicy',policy,'notice',notice,'defaultChatPermissions',grants);
  res:=public.save_customer_portal_profile(team,event_id_,gen_random_uuid(),null,null,profile_input);
  profile:=(res#>>'{profile,profileId}')::uuid;
  perform public.save_customer_portal_profile(team,event_id_,gen_random_uuid(),profile,1,profile_input-'defaultChatPermissions');
  perform pg_temp.check_8m(public.list_customer_portal_links(team,event_id_)#>'{profiles,0,defaultChatPermissions}'=grants,'profile defaults');
  res:=public.create_customer_portal_link(team,event_id_,gen_random_uuid(),null,'Reader','read_only');
  reader:=res->>'token';
  perform pg_temp.check_8m(res#>'{link,chatPermissionsOverride}'='false' and res#>'{link,chatPermissions}'=grants,'link inherits');
  res:=public.create_customer_portal_link(team,event_id_,gen_random_uuid(),null,'Writer','editable',null,false,null,null,
    policy,notice,'custom',false,true,'custom',custom_grants);
  link:=(res#>>'{link,linkId}')::uuid; customer:=(res#>>'{link,customerId}')::uuid; old_token:=res->>'token';
  perform pg_temp.check_8m(res->'link' @> '{"cutoffLocked":true,"allowRealtimeImportOverride":false,"chatPermissionsOverride":true}'
    and res#>'{link,chatPermissions}'=custom_grants,'custom link');
  res:=public.create_customer_portal_link(team,event_id_,gen_random_uuid(),customer,null,'editable',null,true,link,1,
    null,null,'keep',null,null,'keep',null);
  writer:=(res#>>'{link,linkId}')::uuid; token:=res->>'token';
  perform pg_temp.check_8m(res->'link' @> '{"cutoffLocked":true,"allowRealtimeImportOverride":false,"chatPermissionsOverride":true}'
    and res#>'{link,chatPermissions}'=custom_grants and res#>'{link,fieldPolicyOverride}'=policy
    and res#>'{link,noticeOverride}'<>'null'::jsonb,'legacy rotation keeps controls');
  begin
    res:=public.create_customer_portal_link(team,event_id_,gen_random_uuid(),customer,null,'editable',null,true,writer,1,
      p_policy_mode=>'inherit',p_notice_mode=>'inherit');
    perform pg_temp.check_8m(res->'link' @> '{"fieldPolicyOverride":null,"noticeOverride":null}','rotation clears old overrides atomically');
    raise exception using errcode='Z8002';
  exception when sqlstate 'Z8002' then null;
  end;
  perform pg_temp.expect_err(format('select public.update_customer_portal_link(%L,%L,gen_random_uuid(),%L,1,''read_only'',
    p_chat_permissions_mode=>''custom'',p_chat_permissions=>%L)',team,event_id_,writer,grants||grants),'22023');
  res:=public.update_customer_portal_link(team,event_id_,gen_random_uuid(),writer,1,'editable',null,
    'custom',policy,'custom',notice,'custom',true,false,'custom',grants);
  perform pg_temp.check_8m(res->'link' @> '{"cutoffLocked":false,"allowRealtimeImportOverride":true,"chatPermissionsOverride":true,"revision":2}'
    and res#>'{link,chatPermissions}'=grants and res#>'{link,fieldPolicyOverride}'=policy,'atomic save and complete grant replacement');
  res:=public.update_customer_portal_link(team,event_id_,gen_random_uuid(),writer,2,'editable',null,
    'inherit',null,'inherit',null,'inherit',null,null,'inherit',null);
  perform pg_temp.check_8m(res->'link' @> '{"allowRealtimeImportOverride":null,"chatPermissionsOverride":false,"fieldPolicyOverride":null,"noticeOverride":null}'
    and res#>'{link,chatPermissions}'=grants,'inherit clears overrides');
  declare
    rotated uuid; rotate_op uuid:=gen_random_uuid(); first_result jsonb;
  begin
    first_result:=public.create_customer_portal_link(team,event_id_,rotate_op,customer,null,'editable',null,true,writer,3,
      null,null,'custom',false,true,'custom','[]');
    rotated:=(first_result#>>'{link,linkId}')::uuid;
    perform pg_temp.check_8m(first_result->'link' @> '{"cutoffLocked":true,"allowRealtimeImportOverride":false,"chatPermissionsOverride":true,"chatPermissions":[]}',
      'rotation explicitly disables all rooms');
    res:=public.create_customer_portal_link(team,event_id_,rotate_op,customer,null,'editable',null,true,writer,3,
      null,null,'custom',false,true,'custom','[]');
    perform pg_temp.check_8m(res->>'duplicate'='true' and res#>>'{link,linkId}'=rotated::text,'rotation receipt');
    perform pg_temp.expect_err(format('select public.create_customer_portal_link(%L,%L,%L,%L,null,''editable'',null,true,%L,3,
      null,null,''custom'',false,false,''custom'',''[]'')',team,event_id_,rotate_op,customer,writer),'23505');
    res:=public.create_customer_portal_link(team,event_id_,gen_random_uuid(),customer,null,'editable',null,true,rotated,1,
      null,null,'inherit',null,false,'inherit',null);
    perform pg_temp.check_8m(res->'link' @> '{"cutoffLocked":false,"allowRealtimeImportOverride":null,"chatPermissionsOverride":false}'
      and res#>'{link,chatPermissions}'=grants,'rotation explicitly restores inheritance');
    raise exception using errcode='Z8002';
  exception when sqlstate 'Z8002' then null;
  end;
  reset role;
  perform pg_temp.check_8m(not exists(select from private.customer_portal_chat_permissions where link_id=writer),'no leftover link grants');
  declare past timestamptz:=now()-interval '1 day';
  begin
    update private.customer_portal_links set expires_at=past where id=writer;
    res:=public.update_customer_portal_link(team,event_id_,gen_random_uuid(),writer,3,'editable',past,
      p_chat_permissions_mode=>'custom',p_chat_permissions=>custom_grants,p_cutoff_locked=>true);
    perform pg_temp.check_8m(res->'link' @> '{"status":"expired","cutoffLocked":true,"chatPermissionsOverride":true}'
      and res#>'{link,chatPermissions}'=custom_grants and (res#>>'{link,expiresAt}')::timestamptz=past,'expired permission edits preserve expiry');
    perform pg_temp.expect_err(format('select public.update_customer_portal_link(%L,%L,gen_random_uuid(),%L,4,''editable'',%L)',
      team,event_id_,writer,past-interval '1 hour'),'22023');
    raise exception using errcode='Z8002';
  exception when sqlstate 'Z8002' then null;
  end;
  staff_path:=format('%s/%s/%s/%s/%s/1-%s.png',team,event_id_,owner_id,room,staff_msg,repeat('a',64));
  insert into storage.objects(bucket_id,name,owner_id) values('stallrun-field-chat',staff_path,owner_id::text);
  perform public.send_field_chat_room_message(team,event_id_,room,staff_msg,owner_id,'message','Staff photo',null,array[staff_path],'{}',false,null);
  set local role service_role;
  prepared:=pg_temp.prepare_image(token,room); path:=prepared->>'storagePath'; upload_id:=(prepared->>'uploadId')::uuid;
  perform pg_temp.check_8m(prepared->>'status'='ready' and prepared->>'bucket'='stallrun-field-chat'
    and path=format('portal/%s/%s/%s/%s-%s.png',team,event_id_,room,upload_id,repeat('a',64)),'reservation path');
  perform pg_temp.expect_err(format('select public.customer_portal_finalize_chat_image_upload(%L,%L)',token,upload_id),'23503');
  reset role;
  insert into storage.objects(bucket_id,name) values('stallrun-field-chat',path);
  set local role service_role;
  perform pg_temp.check_8m(public.customer_portal_finalize_chat_image_upload(token,upload_id)->>'storagePath'=path,'finalize');
  paths:=jsonb_build_array(path);
  perform pg_temp.check_8m(public.customer_portal_authorize_chat_image_reads(token,room,paths)->'paths'=paths
    and public.customer_portal_authorize_chat_image_reads(reader,room,paths)->'paths'='[]','private draft');
  perform pg_temp.expect_err(format('select public.customer_portal_authorize_chat_image_reads(%L,%L,%L)',token,other_room,paths),'42501');
  reset role;
  perform pg_temp.check_8m(not private.can_access_field_chat_image(path,false),'member cannot read draft');
  res:=public.create_customer_portal_link(team,event_id_,gen_random_uuid(),null,'Other writer','editable');
  test_token:=res->>'token';
  perform pg_temp.expect_err(format('select public.customer_portal_send_chat_message(%L,gen_random_uuid(),%L,'''',%L)',test_token,room,paths),'23503');
  perform pg_temp.expect_err(format('select public.customer_portal_finalize_chat_image_upload(%L,%L)',test_token,upload_id),'42501');
  perform pg_temp.check_8m(public.customer_portal_claim_chat_image_discard(test_token,room,paths)->'discardPaths'='[]'
    and public.customer_portal_authorize_chat_image_reads(test_token,room,paths)->'paths'='[]','other writer cannot claim or preview draft');
  foreach bad in array array[jsonb_build_object('sha',repeat('F',64),'size',8,'mime','image/png'),
    jsonb_build_object('sha',repeat('a',64),'size',0,'mime','image/png'),
    jsonb_build_object('sha',repeat('a',64),'size',8388609,'mime','image/png'),
    jsonb_build_object('sha',repeat('a',64),'size',8,'mime','image/svg+xml')] loop
    perform pg_temp.expect_err(format('select public.customer_portal_prepare_chat_image_upload(%L,%L,%L,%s,%L)',
      token,room,bad->>'mime',bad->>'size',bad->>'sha'),'22023');
  end loop;
  -- Pair each transition with an already uploaded draft. The savepoint restores permission and identity for the next case.
  foreach scenario in array array['invalid','expired','revoked','read','none','closed','archived','name','read_only','link_cutoff','event_cutoff'] loop
    begin
      test_token:=token; state:='42501'; reason:='This share link is invalid, expired, or has been revoked.';
      case scenario
        when 'invalid' then test_token:='invalid';
        when 'expired' then update private.customer_portal_links set expires_at=now()-interval '1 day' where id=writer;
        when 'revoked' then test_token:=old_token;
        when 'read','none' then
          update private.customer_portal_event_settings set default_chat_permissions=case when scenario='none' then '[]'::jsonb
            else jsonb_build_array((grants->0)||'{"permission":"read"}') end where event_id=event_id_;
          reason:='Chat write access is unavailable for this room.';
        when 'closed','archived' then
          update public.events set status=scenario where id=event_id_;
          state:='23514'; reason:='This activity is closed.';
        when 'name' then
          update private.demand_customers set display_name='   ' where id=customer;
          state:='23514'; reason:='A customer display name is required before sending chat messages.';
        when 'read_only' then
          update private.customer_portal_links set access_mode='read_only' where id=writer;
          reason:='This share link is read-only.';
        else
          if scenario='link_cutoff' then update private.customer_portal_links set cutoff_locked=true where id=writer;
          else update private.customer_portal_event_settings set cutoff_locked=true where event_id=event_id_; end if;
          state:='23514'; reason:='This share link is cutoff locked.';
      end case;
      set local role service_role;
      perform pg_temp.expect_err(format('select pg_temp.prepare_image(%L,%L)',test_token,room),state,reason);
      perform pg_temp.expect_err(format('select public.customer_portal_finalize_chat_image_upload(%L,%L)',test_token,upload_id),state,reason);
      set local role anon;
      perform pg_temp.expect_err(format('select public.customer_portal_send_chat_message(%L,gen_random_uuid(),%L,'''',%L)',test_token,room,paths),state,reason);
      raise exception using errcode='Z8001';
    exception when sqlstate 'Z8001' then null;
    end;
  end loop;
  set local role anon;
  perform pg_temp.actor(null);
  perform pg_temp.check_8m(public.customer_portal_snapshot(reader)#>'{portal,chatRooms,0}' @> jsonb_build_object('roomId',room,'permission','write'),'inherited snapshot');
  perform pg_temp.check_8m(public.customer_portal_snapshot(reader)#>'{portal,chatImagesSupported}'='true','snapshot advertises chat images');
  msg:=public.customer_portal_send_chat_message(reader,gen_random_uuid(),room,'Text from read-only link');
  perform pg_temp.check_8m(not (msg ? 'images') and (select count(*) from jsonb_object_keys(msg))=10,'legacy send has ten keys');
  perform pg_temp.expect_err(format('select public.customer_portal_send_chat_message(%L,gen_random_uuid(),%L,'''',%L)',token,room,paths||paths),'23503');
  perform pg_temp.expect_err(format('select public.customer_portal_send_chat_message(%L,gen_random_uuid(),%L,'''',%L)',token,room,jsonb_build_array(staff_path)),'23503');
  msg:=public.customer_portal_send_chat_message(token,op,room,'   ',paths);
  perform pg_temp.check_8m(msg->'images'=paths and msg->>'body'='' and msg->>'imageCount'='1'
    and public.customer_portal_send_chat_message(token,op,room,'',paths)=msg,'image only replay');
  perform pg_temp.expect_err(format('select public.customer_portal_send_chat_message(%L,%L,%L,''text'',%L)',token,op,room,paths),'23505');
  mixed:=public.customer_portal_send_chat_message(token,gen_random_uuid(),room,'Photo',paths);
  msgs:=public.customer_portal_list_chat_messages(reader,room,null,null);
  perform pg_temp.check_8m(not exists(select from jsonb_array_elements(msgs) m where
    not (m ?& array['id','roomId','sequence','authorKind','authorName','isOwn','kind','body','imageCount','createdAt'])
    or (select count(*) from jsonb_object_keys(m))<>10)
    and msgs @> jsonb_build_array(jsonb_build_object('id',op,'body','（客户发送了图片）','imageCount',0),
      jsonb_build_object('id',staff_msg,'imageCount',1),jsonb_build_object('id',mixed->>'id','body','Photo','imageCount',0)),
    'legacy pages hide portal images and preserve readable bodies and member counts');
  msgs:=public.customer_portal_list_chat_messages(reader,room,null,null,true);
  perform pg_temp.check_8m(msgs @> jsonb_build_array(msg||'{"isOwn":false}',mixed||'{"isOwn":false}') and not ((msgs->0) ? 'images')
    and (select count(*) from jsonb_object_keys(msgs->0))=10 and msgs#>>'{0,authorKind}'='member','portal projections');
  reset role;
  perform pg_temp.expect_err(format('select public.customer_portal_abort_chat_image_upload(%L,false)',upload_id),'23514',
    'This chat image is already attached.');
  perform pg_temp.actor(owner_id);
  set local role authenticated;
  perform pg_temp.check_8m(private.can_access_field_chat_image(path,false) and not private.can_access_field_chat_image(path,true)
    and public.list_field_chat_room_messages(team,event_id_,room) @> jsonb_build_array(jsonb_build_object('id',op,'images',paths)),
    'room member reads attached portal images');
  perform pg_temp.actor(outsider);
  perform pg_temp.check_8m(not private.can_access_field_chat_image(path,false),'outsider cannot read');
  reset role;
  perform pg_temp.actor(owner_id);
  update private.customer_portal_event_settings set default_chat_permissions=grants||jsonb_build_array((custom_grants->0)||'{"permission":"write"}')
    where event_id=event_id_;
  prepared:=pg_temp.prepare_image(token,other_room); other_path:=prepared->>'storagePath';
  insert into storage.objects(bucket_id,name) values('stallrun-field-chat',other_path);
  perform public.customer_portal_finalize_chat_image_upload(token,(prepared->>'uploadId')::uuid);
  perform public.customer_portal_send_chat_message(token,gen_random_uuid(),other_room,'Other room',jsonb_build_array(other_path));
  perform pg_temp.check_8m(public.customer_portal_authorize_chat_image_reads(reader,room,paths||jsonb_build_array(staff_path,other_path))->'paths'=paths,
    'reader gets only attached portal images in requested room');
  prepared:=pg_temp.prepare_image(token,room); draft:=prepared->>'storagePath';
  insert into storage.objects(bucket_id,name) values('stallrun-field-chat',draft);
  perform public.customer_portal_finalize_chat_image_upload(token,(prepared->>'uploadId')::uuid);
  update private.customer_portal_links set cutoff_locked=true where id=writer;
  perform pg_temp.check_8m(public.customer_portal_authorize_chat_image_reads(token,room,paths||jsonb_build_array(draft))->'paths'=paths,'cutoff hides draft');
  res:=public.customer_portal_claim_chat_image_discard(token,other_room,jsonb_build_array(draft));
  perform pg_temp.check_8m(res->'discardPaths'='[]','cannot claim other room draft');
  res:=public.customer_portal_claim_chat_image_discard(token,room,paths||jsonb_build_array(draft));
  perform pg_temp.check_8m(res->'discardPaths'=jsonb_build_array(draft) and res->'cleanupPaths'=res->'discardPaths','cutoff permits orphan discard only');
  perform pg_temp.check_8m(public.customer_portal_complete_chat_image_cleanup(res->'cleanupPaths')=1
    and public.customer_portal_complete_chat_image_cleanup(res->'cleanupPaths')=0,'cleanup acknowledgement replay');
  update private.customer_portal_links set cutoff_locked=false where id=writer;
  for n in 1..20 loop perform pg_temp.prepare_image(token,room); end loop;
  perform pg_temp.expect_err(format('select pg_temp.prepare_image(%L,%L)',token,room),'23514','Portal chat image draft quota exceeded.');
  update private.customer_portal_chat_uploads set created_at=now()-interval '25 hours' where link_id=writer and uploaded_at is null;
  res:=pg_temp.prepare_image(token,room);
  perform pg_temp.check_8m(res->>'status'='cleanup_required' and jsonb_array_length(res->'cleanupPaths')=20,'stale drafts claimed');
  perform pg_temp.check_8m(public.customer_portal_complete_chat_image_cleanup(res->'cleanupPaths')=20,'quota freed');
  prepared:=pg_temp.prepare_image(token,room);
  insert into storage.objects(bucket_id,name) values('stallrun-field-chat',prepared->>'storagePath');
  perform public.customer_portal_finalize_chat_image_upload(token,(prepared->>'uploadId')::uuid);
  perform public.customer_portal_abort_chat_image_upload((prepared->>'uploadId')::uuid,false);
  perform pg_temp.check_8m((select uploaded_at is not null and deleted_at is not null and storage_deleted_at is null
    from private.customer_portal_chat_uploads where id=(prepared->>'uploadId')::uuid),'claim finalized unattached upload');
  perform public.customer_portal_abort_chat_image_upload((prepared->>'uploadId')::uuid,true);
  perform pg_temp.check_8m((select storage_deleted_at is not null from private.customer_portal_chat_uploads
    where id=(prepared->>'uploadId')::uuid),'aborted reservation');
  -- Hourly quota counts successful uploads even after storage cleanup. Old unfinished
  -- reservations consume total capacity but cease counting as recent drafts.
  begin
    for n in 1..60 loop
      prepared:=pg_temp.prepare_image(token,room);
      update private.customer_portal_chat_uploads set uploaded_at=now(),deleted_at=now(),storage_deleted_at=now()
        where id=(prepared->>'uploadId')::uuid;
    end loop;
    raise exception 'Hourly quota accepted an extra upload';
  exception when check_violation then
    perform pg_temp.check_8m(sqlerrm='Portal chat image hourly upload quota exceeded.','hourly quota');
  end;
  begin
    for n in 1..201 loop
      prepared:=pg_temp.prepare_image(token,room);
      update private.customer_portal_chat_uploads set created_at=now()-interval '2 hours' where id=(prepared->>'uploadId')::uuid;
    end loop;
    raise exception 'Total quota accepted an extra upload';
  exception when check_violation then
    perform pg_temp.check_8m(sqlerrm='Portal chat image total quota exceeded.','total quota');
  end;
  perform public.set_customer_portal_chat_permissions(team,event_id_,gen_random_uuid(),writer,3,grants);
  declare before_delete timestamptz:=clock_timestamp();
  begin
    delete from public.event_days where (team_id,event_id,day)=(team,event_id_,day_);
    perform pg_temp.check_8m((select revision=5 and updated_at>=before_delete from private.customer_portal_links where id=writer)
      and (select revision=3 and updated_at>=before_delete from private.customer_portal_profiles where id=profile)
      and (select revision=3 and updated_at>=before_delete from private.customer_portal_event_settings where event_id=event_id_),
      'day deletion advances each affected editor revision and timestamp');
    perform pg_temp.expect_err(format('select public.update_customer_portal_link(%L,%L,gen_random_uuid(),%L,4,''editable'')',
      team,event_id_,writer),'40001');
  end;
  insert into public.event_days(team_id,event_id,day) values(team,event_id_,day_);
  perform pg_temp.check_8m(not exists(select from private.customer_portal_chat_permissions where link_id=writer and room_id=room)
    and not (private.customer_portal_event_settings_json(team,event_id_)->'defaultChatPermissions' @> grants)
    and (select default_chat_permissions='[]' from private.customer_portal_profiles where id=profile),'restoring day cannot resurrect grants');
  -- A transferred link keeps its finalized draft on rename. A merge into an
  -- inheriting target adds only the source's missing rooms and preserves target permissions.
  perform public.set_customer_portal_chat_permissions(team,event_id_,gen_random_uuid(),writer,5,grants);
  prepared:=pg_temp.prepare_image(token,room); draft:=prepared->>'storagePath';
  insert into storage.objects(bucket_id,name) values('stallrun-field-chat',draft);
  perform public.customer_portal_finalize_chat_image_upload(token,(prepared->>'uploadId')::uuid);
  res:=public.execute_event_customer_rename_merge(team,event_id_,customer,'Renamed writer',gen_random_uuid());
  customer:=(res->>'targetCustomerId')::uuid;
  perform pg_temp.check_8m((select customer_id=customer from private.customer_portal_chat_uploads where storage_path=draft),
    'renamed customer owns transferred draft');
  perform public.customer_portal_send_chat_message(token,gen_random_uuid(),room,'After rename',jsonb_build_array(draft));
  perform public.execute_event_customer_rename_merge(team,event_id_,customer,'Reader',gen_random_uuid(),true);
  select public.customer_portal_snapshot(reader) into res;
  perform pg_temp.check_8m(res#>'{portal,chatRooms}' @> jsonb_build_array(
    jsonb_build_object('roomId',room,'permission','write'),jsonb_build_object('roomId',other_room,'permission','write')),
    'merged link retains both effective rooms');
end $$;

select 'customer portal stage 8m verified' as verification;
rollback;
