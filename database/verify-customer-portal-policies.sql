begin;
set local lock_timeout = '5s';
set local statement_timeout = '90s';

create function pg_temp.check_policy(ok boolean,label text) returns void language plpgsql as $$
begin
  if ok is not true then raise exception 'Customer portal policy verification failed: %',label; end if;
end $$;

create function pg_temp.expect_error(stmt text,expected text,msg text default null) returns void language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    if sqlstate<>expected or (msg is not null and sqlerrm<>msg) then raise; end if;
    return;
  end;
  raise exception 'Expected SQLSTATE % (%).',expected,msg;
end $$;

create function pg_temp.actor(id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',coalesce(id::text,''),true);
  perform set_config('request.jwt.claims',case when id is null then '{"role":"anon"}'
    else jsonb_build_object('sub',id,'role','authenticated','is_anonymous',false)::text end,true);
end $$;

do $$
declare r record; role_name text; name text; t regclass; policy jsonb := private.customer_portal_default_field_policy(); bad jsonb;
begin
  foreach name in array array['customer_portal_profiles','customer_portal_event_settings'] loop
    t:=('private.'||name)::regclass;
    perform pg_temp.check_policy((select relrowsecurity from pg_class where oid=t) and exists (
      select from pg_policies where (schemaname,tablename,policyname)=('private',name,'deny_clients')
        and cmd='ALL' and roles @> array['anon','authenticated']::name[] and qual='false' and with_check='false'),name||' RLS');
    foreach role_name in array array['anon','authenticated','service_role'] loop
      perform pg_temp.check_policy(not has_table_privilege(role_name,t,'select,insert,update,delete,truncate,references,trigger')
        and not has_any_column_privilege(role_name,t,'select,insert,update,references'),name||' table ACL');
    end loop;
  end loop;
  for r in select p.*,n.nspname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','private') and strpos(p.proname,'customer_portal')>0
  loop
    if r.nspname='public' and r.oid=any(array[
      to_regprocedure('public.customer_portal_authorize_notice_image_reads(text,text,text[])'),
      to_regprocedure('public.customer_portal_prepare_demand_image_upload(text,text,text,integer,uuid,uuid)'),
      to_regprocedure('public.customer_portal_finalize_demand_image_upload(text,uuid)'),
      to_regprocedure('public.customer_portal_abort_demand_image_upload(uuid,boolean)'),
      to_regprocedure('public.customer_portal_complete_demand_image_cleanup(jsonb)'),
      to_regprocedure('public.customer_portal_authorize_demand_image_reads(text,jsonb)'),
      to_regprocedure('public.customer_portal_claim_demand_image_discard(text,jsonb)'),
      to_regprocedure('public.customer_portal_prepare_chat_image_upload(text,uuid,text,integer,text)'),
      to_regprocedure('public.customer_portal_finalize_chat_image_upload(text,uuid)'),
      to_regprocedure('public.customer_portal_abort_chat_image_upload(uuid,boolean)'),
      to_regprocedure('public.customer_portal_complete_chat_image_cleanup(jsonb)'),
      to_regprocedure('public.customer_portal_authorize_chat_image_reads(text,uuid,jsonb)'),
      to_regprocedure('public.customer_portal_claim_chat_image_discard(text,uuid,jsonb)')]) then
      if not r.prosecdef or r.proconfig is distinct from array['search_path=""']
        or not has_function_privilege('service_role',r.oid,'execute')
        or has_function_privilege('anon',r.oid,'execute') or has_function_privilege('authenticated',r.oid,'execute')
        or exists(select from aclexplode(coalesce(r.proacl,acldefault('f',r.proowner))) where grantee=0) then
        raise exception 'Invalid service RPC configuration on %',r.proname;
      end if;
      continue;
    end if;
    perform pg_temp.check_policy(r.proconfig=array['search_path=""'] and not has_function_privilege('service_role',r.oid,'execute')
      and not exists(select from aclexplode(coalesce(r.proacl,acldefault('f',r.proowner))) where grantee=0),r.proname||' configuration');
    if starts_with(r.proname,'customer_portal_') and r.oid<>'private.customer_portal_notice_image_in_use(text)'::regprocedure then
      perform pg_temp.check_policy(r.prosecdef=(r.nspname='public') and
        has_function_privilege('authenticated',r.oid,'execute')=(r.nspname='public') and
        has_function_privilege('anon',r.oid,'execute')=(r.nspname='public'),r.proname||' portal ACL');
    else
      perform pg_temp.check_policy(r.prosecdef=(r.nspname='private') and has_function_privilege('authenticated',r.oid,'execute')
        and not has_function_privilege('anon',r.oid,'execute'),r.proname||' manager ACL');
    end if;
  end loop;
  perform pg_temp.check_policy((select public and file_size_limit=8388608
    and allowed_mime_types=array['image/jpeg','image/png','image/webp','image/gif']
    from storage.buckets where id='stallrun-portal-notice-images'), 'public notice bucket');
  perform pg_temp.check_policy((select prosecdef and provolatile='s' and proconfig=array['search_path=""']
    and has_function_privilege('authenticated',oid,'execute') and not has_function_privilege('anon',oid,'execute')
    and not has_function_privilege('service_role',oid,'execute')
    from pg_proc where oid='private.can_manage_portal_notice_image(text,boolean)'::regprocedure), 'storage helper ACL');
  for r in select * from (values
    ('customer_portal_notice_images_select','SELECT'),
    ('customer_portal_notice_images_insert','INSERT'),
    ('customer_portal_notice_images_delete','DELETE')) expected(policy_name,command)
  loop
    perform pg_temp.check_policy(exists(select from pg_policies p
      where (p.schemaname,p.tablename,p.policyname,p.cmd)=('storage','objects',r.policy_name,r.command)
        and p.roles=array['authenticated']::name[]
        and (r.command<>'DELETE' or lower(p.qual) like '%not %customer_portal_notice_image_in_use(name)%')),
      r.policy_name||' scope and predicate');
  end loop;
  foreach name in array array['private','public'] loop
    perform pg_temp.check_policy(to_regprocedure(name||'.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamptz,boolean,uuid,integer)') is null
      and to_regprocedure(name||'.update_customer_portal_link(uuid,uuid,uuid,uuid,integer,text,timestamptz)') is null,'old manager overloads');
  end loop;
  perform pg_temp.check_policy(to_regprocedure('private.customer_portal_change_link(uuid,uuid,uuid,uuid,integer,text,text,timestamptz)') is null,
    'old change helper');
  foreach bad in array array[null::jsonb,'null','[]','42',policy-'note',policy||'{"x":0}',policy||'{"allowAdd":null}',
    policy||'{"allowRemove":"false"}',policy||'{"priority":null}',policy||'{"note":"other"}'] loop
    perform pg_temp.check_policy(private.customer_portal_valid_field_policy(bad)=false,'invalid field policy');
  end loop;
  foreach bad in array array[null::jsonb,'null','[]','{}','{"enabled":1,"title":"","body":""}',
    '{"enabled":true,"title":"　 ","body":"x"}','{"enabled":true,"title":"x","body":"\t\n　"}',
    '{"enabled":false,"title":"\tx","body":""}','{"enabled":false,"title":"","body":"x\u0085"}',
    '{"enabled":false,"title":"","body":null}','{"enabled":false,"title":"","body":"","extra":1}',
    jsonb_build_object('enabled',true,'title',U&'\00A0','body','Body'),
    jsonb_build_object('enabled',true,'title','Title','body',U&'\FEFF'),
    jsonb_build_object('enabled',true,'title',U&'\FEFF','body','Body'),
    jsonb_build_object('enabled',true,'title','Title','body',U&'\00A0'),
    jsonb_build_object('enabled',false,'title',repeat('x',121),'body',''),
    jsonb_build_object('enabled',false,'title','','body',repeat('x',4001))] loop
    perform pg_temp.expect_error(format('select * from private.customer_portal_parse_notice(%L,gen_random_uuid(),gen_random_uuid(),gen_random_uuid())',bad),'22023');
  end loop;
end $$;

do $$
declare
  owner_id uuid:=gen_random_uuid(); admin_id uuid:=gen_random_uuid(); member_id uuid:=gen_random_uuid();
  guest_lead uuid:=gen_random_uuid(); runner uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid(); other_lead uuid:=gen_random_uuid();
  team uuid:=gen_random_uuid(); foreign_team uuid:=gen_random_uuid(); event1 uuid:=gen_random_uuid(); event2 uuid:=gen_random_uuid();
  venue uuid:=gen_random_uuid(); hall uuid:=gen_random_uuid(); template uuid:=gen_random_uuid(); booth uuid; map_id uuid;
  fixture_day date:='2099-11-27';
  mapfile jsonb:='{"format":"stallrun.map-template.v1","name":"Policy map","numbering":{"format":"hyphenated","numberWidth":2},
    "cells":[{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]}';
  policy jsonb:=private.customer_portal_default_field_policy();
  disabled jsonb:='{"enabled":false,"title":"Draft title","body":"Draft body"}';
  notice jsonb:='{"enabled":true,"title":"　Hello ","body":"　Line 1\nLine 2　"}';
  active_hash text:=encode(sha256(convert_to(E'Hello\nLine 1\nLine 2\n[]','UTF8')),'hex');
  payload jsonb:=jsonb_build_object('name',U&'\00A0　Team template \FEFF','isDefault',true,'accessMode','editable','fieldPolicy',policy,'notice',disabled);
  settings jsonb:=jsonb_build_object('defaultAccessMode','editable','defaultExpiryDays',30,'fieldPolicy',policy,'notice',notice);
  save_op uuid:=gen_random_uuid(); settings_op uuid:=gen_random_uuid(); delete_op uuid:=gen_random_uuid();
  add_op uuid:=gen_random_uuid(); edit_op uuid:=gen_random_uuid(); remove_op uuid:=gen_random_uuid();
  legacy_create uuid:=gen_random_uuid(); legacy_update uuid:=gen_random_uuid();
  actor_id uuid; profile uuid; foreign_profile uuid; second_profile uuid; customer uuid; link uuid; token text;
  task uuid:=gen_random_uuid(); extra_task uuid:=gen_random_uuid(); sibling uuid:=gen_random_uuid();
  saved jsonb; data jsonb; listing jsonb; snap jsonb; first_settings jsonb; result jsonb; bad jsonb;
  custom jsonb; item jsonb; cmd jsonb; edit_cmd jsonb; field text; missing_cmd jsonb; receipt jsonb; i integer;
  blank_note text; foreign_event uuid:=gen_random_uuid(); other_profile uuid;
  image_bucket constant text:='stallrun-portal-notice-images';
  image_path text:=format('%s/%s/%s/%s.png',team,event1,owner_id,gen_random_uuid());
  extra_path text:=format('%s/%s/%s/%s.gif',team,event1,guest_lead,gen_random_uuid());
  candidate text; image_notice jsonb; image_link uuid; image_customer uuid; image_token text; image_hash text; profile_revision integer; event_revision integer; image_version integer;
begin
  insert into auth.users(id) values(owner_id),(admin_id),(member_id),(guest_lead),(runner),(outsider),(other_lead);
  insert into public.teams(id,name,created_by) values(team,'Policy fixtures',owner_id),(foreign_team,'Other team',outsider);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (team,owner_id,'owner','Owner','member'),(team,admin_id,'admin','Admin','member'),(team,member_id,'member','Member','member'),
    (team,guest_lead,'member','Guest','event_guest'),(team,runner,'member','Runner','event_guest'),(team,other_lead,'member','Other lead','event_guest'),
    (foreign_team,outsider,'owner','Other owner','member');
  insert into public.events(team_id,id,name,membership_mode) values(team,event1,'Policies','selected'),(team,event2,'Other activity','selected'),
    (foreign_team,foreign_event,'Separate team activity','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values(team,event1,owner_id,'owner'),(team,event1,admin_id,'lead'),
    (team,event1,member_id,'lead'),(team,event1,guest_lead,'lead'),(team,event1,runner,'runner'),(team,event2,other_lead,'lead'),(foreign_team,foreign_event,outsider,'owner');
  insert into public.venues(team_id,id,name) values(team,venue,'Venue');
  insert into public.halls(team_id,id,venue_id,name) values(team,hall,venue,'Hall');

  set local role authenticated;
  perform pg_temp.actor(outsider);
  foreign_profile:=(public.save_customer_portal_profile(foreign_team,foreign_event,gen_random_uuid(),null,null,payload)#>>'{profile,profileId}')::uuid;
  perform pg_temp.actor(owner_id);
  perform public.set_event_days(team,event1,array[fixture_day],0);
  perform public.save_map_draft(team,null,template,0,mapfile,jsonb_build_object('venueId',venue,'venueName','Venue','hallId',hall,'hallName','Hall'),null,gen_random_uuid());
  map_id:=(public.apply_activity_map_for_day(team,event1,hall,template,1,0,gen_random_uuid(),fixture_day)->>'published_map_id')::uuid;
  select id into strict booth from public.event_booths where event_map_id=map_id;
  listing:=public.list_customer_portal_links(team,event1);
  perform pg_temp.check_policy(listing->'eventSettings' @> '{"configured":false,"revision":0,"defaultExpiryDays":30,"defaultAccessMode":"read_only",
    "sourceProfileId":null,"sourceProfileName":null,"updatedAt":null,"notice":{"enabled":false,"version":0,"title":"","body":""}}'
    and listing#>'{eventSettings,fieldPolicy}'=policy and listing->'profiles'='[]','unconfigured event');
  saved:=public.save_customer_portal_profile(team,event1,save_op,null,null,payload);
  profile:=(saved#>>'{profile,profileId}')::uuid;
  perform pg_temp.check_policy(saved=public.save_customer_portal_profile(team,event1,save_op,null,null,payload)
    and saved->'profile' @> '{"revision":1,"name":"Team template","description":"","defaultExpiryDays":null,"isDefault":true}','profile creation and replay');
  perform pg_temp.expect_error(format('select public.save_customer_portal_profile(%L,%L,%L,null,null,%L)',team,event1,save_op,payload-'name'),'23505');
  perform pg_temp.expect_error(format('select public.save_customer_portal_profile(%L,%L,gen_random_uuid(),null,null,%L)',team,event1,payload||'{"name":" TEAM TEMPLATE "}'),'23505');
  foreach bad in array array[payload||'{"name":"\tX"}',payload||'{"name":null}',payload||'{"description":"x\u000b"}',
    payload||'{"description":42}',payload||'{"accessMode":null}',payload||'{"isDefault":"false"}',payload||'{"defaultExpiryDays":0}',
    payload||'{"defaultExpiryDays":1.5}',payload||'{"fieldPolicy":{}}',payload-'notice',payload||'{"unknown":1}'] loop
    perform pg_temp.expect_error(format('select public.save_customer_portal_profile(%L,%L,gen_random_uuid(),null,null,%L)',team,event1,bad),'22023');
  end loop;
  perform pg_temp.actor(admin_id);
  data:=public.save_customer_portal_profile(team,event1,gen_random_uuid(),null,null,payload||'{"name":"Second"}');
  second_profile:=(data#>>'{profile,profileId}')::uuid;
  listing:=public.list_customer_portal_links(team,event1);
  perform pg_temp.check_policy(listing @> '{"isTeamMember":true}'
    and listing#>>'{profiles,0,profileId}'=second_profile::text and listing#>'{profiles,1,isDefault}'='false'
    and listing#>'{profiles,1,revision}'='2' and jsonb_array_length(listing->'profiles')=2,'exclusive event default and profile isolation');
  perform pg_temp.expect_error(format('select public.save_customer_portal_profile(%L,%L,gen_random_uuid(),%L,1,%L)',team,event1,profile,payload),'40001');
  perform pg_temp.expect_error(format('select public.save_customer_portal_profile(%L,%L,gen_random_uuid(),%L,1,%L)',team,event1,foreign_profile,payload),'42501');
  perform pg_temp.expect_error(format('select public.delete_customer_portal_profile(%L,%L,gen_random_uuid(),%L,1)',team,event1,foreign_profile),'42501');

  perform pg_temp.actor(other_lead);
  listing:=public.list_customer_portal_links(team,event2);
  perform pg_temp.check_policy(listing->'profiles'='[]','event two cannot list event one profiles');
  other_profile:=(public.save_customer_portal_profile(team,event2,gen_random_uuid(),null,null,payload)#>>'{profile,profileId}')::uuid;
  perform pg_temp.expect_error(format('select public.save_customer_portal_profile(%L,%L,gen_random_uuid(),%L,1,%L)',team,event2,profile,payload),'42501');
  perform pg_temp.expect_error(format('select public.delete_customer_portal_profile(%L,%L,gen_random_uuid(),%L,1)',team,event2,profile),'42501');
  perform pg_temp.expect_error(format('select public.update_customer_portal_event_settings(%L,%L,gen_random_uuid(),0,%L)',team,event2,
    settings||jsonb_build_object('sourceProfileId',profile)),'42501');
  perform pg_temp.actor(guest_lead);
  perform pg_temp.expect_error(format('select public.save_customer_portal_profile(%L,%L,gen_random_uuid(),null,null,%L)',team,event2,payload),'42501');
  data:=public.save_customer_portal_profile(team,event1,gen_random_uuid(),null,null,(payload-array['isDefault','accessMode'])||'{"name":"Guest test"}');
  perform pg_temp.check_policy(data->'profile' @> '{"isDefault":false,"accessMode":"editable"}','guest profile defaults');
  other_profile:=(data#>>'{profile,profileId}')::uuid;
  perform public.save_customer_portal_profile(team,event1,gen_random_uuid(),other_profile,1,(payload-'isDefault')||'{"name":"Guest rename"}');
  perform public.delete_customer_portal_profile(team,event1,gen_random_uuid(),other_profile,2);

  foreach actor_id in array array[runner,outsider,other_lead,null::uuid] loop
    if actor_id is null then set local role anon; end if;
    perform pg_temp.actor(actor_id);
    perform pg_temp.expect_error(format('select public.save_customer_portal_profile(%L,%L,gen_random_uuid(),null,null,%L)',team,event1,payload),'42501');
    perform pg_temp.expect_error(format('select public.delete_customer_portal_profile(%L,%L,gen_random_uuid(),%L,2)',team,event1,profile),'42501');
    perform pg_temp.expect_error(format('select public.list_customer_portal_links(%L,%L)',team,event1),'42501');
    perform pg_temp.expect_error(format('select public.update_customer_portal_event_settings(%L,%L,gen_random_uuid(),0,%L)',team,event1,settings),'42501');
  end loop;
  set local role authenticated;
  perform pg_temp.actor(member_id);
  perform pg_temp.expect_error(format('select public.update_customer_portal_event_settings(%L,%L,gen_random_uuid(),0,%L)',team,event1,
    settings||jsonb_build_object('sourceProfileId',foreign_profile)),'42501');
  settings:=settings||jsonb_build_object('sourceProfileId',profile);
  foreach bad in array array[settings||'{"sourceProfileId":"bad"}',settings||'{"defaultExpiryDays":366}',settings||'{"defaultAccessMode":null}',
    settings||'{"notice":{"enabled":true,"title":"\tHello","body":"x"}}',settings||'{"notice":{"enabled":false,"title":"","body":"\u000b"}}'] loop
    perform pg_temp.expect_error(format('select public.update_customer_portal_event_settings(%L,%L,gen_random_uuid(),0,%L)',team,event1,bad),'22023');
  end loop;
  first_settings:=public.update_customer_portal_event_settings(team,event1,settings_op,0,settings);
  perform pg_temp.check_policy(first_settings=public.update_customer_portal_event_settings(team,event1,settings_op,0,settings)
    and first_settings->'eventSettings' @> '{"configured":true,"revision":1,"sourceProfileName":"Team template","notice":{"title":"Hello","version":1}}',
    'first event settings and replay');
  perform pg_temp.expect_error(format('select public.update_customer_portal_event_settings(%L,%L,%L,1,%L)',team,event1,settings_op,settings),'23505');
  perform pg_temp.expect_error(format('select public.update_customer_portal_event_settings(%L,%L,gen_random_uuid(),0,%L)',team,event1,settings),'40001');
  data:=public.update_customer_portal_event_settings(team,event1,gen_random_uuid(),1,settings);
  perform pg_temp.check_policy(data#>'{eventSettings,revision}'='2' and data#>'{eventSettings,notice,version}'='1','unchanged notice version');
  reset role;
  update public.team_members set membership_kind='event_guest' where (team_id,user_id)=(team,member_id);
  set local role authenticated;
  data:=public.update_customer_portal_event_settings(team,event1,settings_op,0,settings);
  perform pg_temp.check_policy(data=first_settings,'event manager replay retains source');
  perform pg_temp.actor(owner_id);
  data:=public.create_customer_portal_link(team,event1,gen_random_uuid(),null,'Policy customer','editable');
  link:=(data#>>'{link,linkId}')::uuid; customer:=(data#>>'{link,customerId}')::uuid; token:=data->>'token';
  perform pg_temp.check_policy(data#>>'{link,effectiveNotice,contentHash}'=active_hash and data#>'{link,effectiveFieldPolicy}'=policy,'inherited summary');
  perform pg_temp.expect_error(format('select public.update_customer_portal_link(%L,%L,gen_random_uuid(),%L,1,''editable'')',foreign_team,event1,link),'42501');
  perform pg_temp.actor(other_lead);
  perform pg_temp.expect_error(format('select public.update_customer_portal_link(%L,%L,gen_random_uuid(),%L,1,''editable'')',team,event2,link),'42501');
  perform pg_temp.actor(owner_id);
  data:=public.save_customer_portal_profile(team,event1,gen_random_uuid(),profile,2,payload||'{"name":"Renamed"}');
  perform pg_temp.check_policy(data#>'{profile,revision}'='3','profile update');
  perform pg_temp.expect_error(format('select public.delete_customer_portal_profile(%L,%L,gen_random_uuid(),%L,2)',team,event1,profile),'40001');
  data:=public.delete_customer_portal_profile(team,event1,delete_op,profile,3);
  perform pg_temp.check_policy(data=public.delete_customer_portal_profile(team,event1,delete_op,profile,3)
    and (data->>'archivedAt')::timestamptz is not null,'archive replay');
  perform pg_temp.expect_error(format('select public.delete_customer_portal_profile(%L,%L,%L,%L,2)',team,event1,delete_op,profile),'23505');
  listing:=public.list_customer_portal_links(team,event1);
  perform pg_temp.check_policy(listing#>>'{eventSettings,sourceProfileName}'='Team template'
    and listing#>>'{eventSettings,sourceProfileId}'=profile::text and jsonb_array_length(listing->'profiles')=1
    and listing#>>'{links,0,effectiveNotice,contentHash}'=active_hash,'source snapshot and link survive archive');
  data:=public.update_customer_portal_event_settings(team,event1,gen_random_uuid(),2,settings);
  perform pg_temp.check_policy(data#>>'{eventSettings,sourceProfileId}'=profile::text
    and data#>>'{eventSettings,sourceProfileName}'='Team template','existing archived source retains its snapshotted name');
  for i in 1..29 loop
    perform public.save_customer_portal_profile(team,event1,gen_random_uuid(),null,null,payload||jsonb_build_object('name','Template '||i,'isDefault',false));
  end loop;
  perform pg_temp.expect_error(format('select public.save_customer_portal_profile(%L,%L,gen_random_uuid(),null,null,%L)',team,event1,payload),'23514',
    'An event can have at most 30 active portal profiles.');
  perform pg_temp.actor(other_lead);
  perform public.save_customer_portal_profile(team,event2,gen_random_uuid(),null,null,payload||'{"name":"Second"}');
  perform pg_temp.actor(guest_lead);
  listing:=public.list_customer_portal_links(team,event1);
  perform pg_temp.check_policy(listing#>>'{eventSettings,sourceProfileId}'=profile::text
    and jsonb_array_length(listing->'profiles')=30,'guest sees activity profiles and source');
  data:=public.update_customer_portal_event_settings(team,event1,gen_random_uuid(),3,
    (settings-'sourceProfileId')||jsonb_build_object('notice',notice||'{"body":"Changed"}'));
  perform pg_temp.check_policy(data#>>'{eventSettings,sourceProfileId}'=profile::text and data#>'{eventSettings,notice,version}'='2',
    'guest edit retains archived source');
  perform pg_temp.actor(owner_id);
  listing:=public.list_customer_portal_links(team,event1);
  perform pg_temp.check_policy(listing#>>'{eventSettings,sourceProfileId}'=profile::text
    and listing#>>'{eventSettings,sourceProfileName}'='Team template','guest edit preserved archived provenance');
  data:=public.update_customer_portal_event_settings(team,event1,gen_random_uuid(),4,(settings-'sourceProfileId')||jsonb_build_object('notice',disabled));
  perform pg_temp.check_policy(data#>>'{eventSettings,sourceProfileId}'=profile::text
    and data#>>'{eventSettings,sourceProfileName}'='Team template','member omission retains archived provenance');
  perform pg_temp.check_policy(data#>'{eventSettings,notice,version}'='2','event notice disabled');
  set local role anon;
  perform pg_temp.actor(null);
  snap:=public.customer_portal_snapshot(token);
  perform pg_temp.check_policy(snap#>'{portal,notice}'='null' and strpos(snap::text,'Draft')=0 and strpos(snap::text,'Template')=0,'disabled event notice');
  set local role authenticated;
  perform pg_temp.actor(owner_id);
  data:=public.update_customer_portal_event_settings(team,event1,gen_random_uuid(),5,settings||'{"sourceProfileId":null}');
  perform pg_temp.check_policy(data->'eventSettings' @> '{"sourceProfileId":null,"sourceProfileName":null,"notice":{"version":3}}',
    'explicit unlink and event notice republication');
  perform pg_temp.expect_error(format('select public.update_customer_portal_event_settings(%L,%L,gen_random_uuid(),6,%L)',team,event1,settings),
    '42501','This portal profile is unavailable.');
  settings:=settings-'sourceProfileId';

  reset role;
  perform pg_temp.check_policy((select archived_at is not null and not is_default from private.customer_portal_profiles where id=profile),'soft archive');
  -- Model receipts written by the prior overloads, including the absence of policy fields.
  receipt:=jsonb_build_object('link',(listing#>'{links,0}')-array['token','fieldPolicyOverride','noticeOverride','effectiveFieldPolicy','effectiveNotice']);
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response) values
    ('manager:'||owner_id,legacy_create,'link_created',private.customer_portal_payload_hash(jsonb_build_array(team,event1,customer,null,'editable',null,false,null,null)),
      receipt||'{"token":null,"duplicate":true}'),
    ('manager:'||owner_id,legacy_update,'link_updated',private.customer_portal_payload_hash(jsonb_build_array(team,event1,link,1,'editable',null)),receipt);
  set local role authenticated;
  perform pg_temp.actor(owner_id);
  data:=public.create_customer_portal_link(team,event1,legacy_create,customer,null,'editable',null,false,null,null);
  perform pg_temp.check_policy(data#>>'{link,token}'=token and data->'duplicate'='true' and not (data->'link' ? 'noticeOverride'),'legacy create hash');
  data:=public.update_customer_portal_link(team,event1,legacy_update,link,1,'editable',null);
  perform pg_temp.check_policy(data#>>'{link,token}'=token and data#>'{link,revision}'='1','legacy update hash');
  perform pg_temp.expect_error(format('select public.update_customer_portal_link(%L,%L,%L,%L,1,''editable'',null,''inherit'')',
    team,event1,legacy_update,link),'23505');
  perform pg_temp.expect_error(format('select public.create_customer_portal_link(%L,%L,%L,%L,null,''editable'',null,false,null,null,%L)',
    team,event1,legacy_create,customer,policy),'23505');
  foreach bad in array array['{}'::jsonb,'null',policy-'note'] loop
    perform pg_temp.expect_error(format('select public.create_customer_portal_link(%L,%L,gen_random_uuid(),null,''Invalid'',p_field_policy_override=>%L)',
      team,event1,bad),'22023');
  end loop;
  perform pg_temp.expect_error(format('select public.update_customer_portal_link(%L,%L,gen_random_uuid(),%L,1,''editable'',null,''inherit'',%L)',
    team,event1,link,policy),'22023');
  perform pg_temp.expect_error(format('select public.update_customer_portal_link(%L,%L,gen_random_uuid(),%L,1,''editable'',null,''keep'',null,''custom'')',
    team,event1,link),'22023');

  custom:=policy||'{"allowAdd":false,"allowRemove":false}';
  data:=public.create_customer_portal_link(team,event1,gen_random_uuid(),customer,null,'editable',null,true,link,1,custom,disabled);
  link:=(data#>>'{link,linkId}')::uuid; token:=data->>'token';
  perform pg_temp.check_policy(data#>'{link,fieldPolicyOverride}'=custom and data#>'{link,noticeOverride,enabled}'='false'
    and data#>'{link,effectiveNotice}'='null','custom link creation');
  set local role anon;
  perform pg_temp.actor(null);
  snap:=public.customer_portal_snapshot(token);
  perform pg_temp.check_policy(snap#>'{portal,notice}'='null' and snap#>'{portal,fieldPolicy}'=custom and snap->'catalog'='null'
    and strpos(snap::text,'Draft')=0 and not (snap->'portal' ?| array['profiles','eventSettings','sourceProfileId','noticeOverride']),
    'disabled override hides event notice, drafts and catalog');
  perform pg_temp.expect_error(format('select public.customer_portal_add_demand(%L,gen_random_uuid(),null)',token),'23514',
    'Adding new demands is disabled for this share link.');
  perform pg_temp.expect_error(format('select public.customer_portal_remove_task(%L,gen_random_uuid(),null)',token),'23514',
    'Removing demands is disabled for this share link.');
  set local role authenticated;
  perform pg_temp.actor(owner_id);
  data:=public.update_customer_portal_link(team,event1,gen_random_uuid(),link,1,'editable',null,'keep',null,'custom',notice);
  perform pg_temp.check_policy(data#>'{link,effectiveNotice,version}'='1' and data#>>'{link,effectiveNotice,contentHash}'=active_hash
    and data#>'{link,fieldPolicyOverride}'=custom,'first custom notice');
  data:=public.update_customer_portal_link(team,event1,gen_random_uuid(),link,2,'editable',null,'keep',null,'custom',notice);
  perform pg_temp.check_policy(data#>'{link,effectiveNotice,version}'='1','unchanged custom notice');
  data:=public.update_customer_portal_link(team,event1,gen_random_uuid(),link,3,'editable',null,'keep',null,'custom',notice||'{"title":"New"}');
  perform pg_temp.check_policy(data#>'{link,effectiveNotice,version}'='2','changed custom notice');
  data:=public.update_customer_portal_link(team,event1,gen_random_uuid(),link,4,'editable',null,'keep',null,'custom',disabled);
  perform pg_temp.check_policy(data#>'{link,noticeOverride,version}'='2' and data#>'{link,effectiveNotice}'='null','disabled custom version');
  data:=public.create_customer_portal_link(team,event1,gen_random_uuid(),customer,null,'editable',null,true,link,5);
  link:=(data#>>'{link,linkId}')::uuid; token:=data->>'token';
  perform pg_temp.check_policy(data#>'{link,fieldPolicyOverride}'=custom and data#>'{link,noticeOverride}'=disabled||'{"version":2,"images":[]}'::jsonb,
    'rotation preserved disabled draft and counter');
  data:=public.update_customer_portal_link(team,event1,gen_random_uuid(),link,1,'editable',null,'inherit',null,'inherit');
  perform pg_temp.check_policy(data#>'{link,fieldPolicyOverride}'='null' and data#>'{link,noticeOverride}'='null'
    and data#>'{link,effectiveFieldPolicy}'=policy and data#>>'{link,effectiveNotice,contentHash}'=active_hash,'inherit both event defaults');
  set local role anon;
  perform pg_temp.actor(null);
  snap:=public.customer_portal_snapshot(token);
  perform pg_temp.check_policy(snap#>>'{portal,notice,contentHash}'=active_hash and snap#>'{portal,notice,version}'='3'
    and snap#>'{portal,fieldPolicy}'=policy and snap->'catalog'<>'null','anonymous inherited settings');
  item:=jsonb_build_object('taskId',task,'name','Legacy task','quantity',1);
  cmd:=jsonb_build_object('boothId',booth,'items',jsonb_build_array(item));
  result:=public.customer_portal_add_demand(token,add_op,cmd);
  snap:=public.customer_portal_snapshot(token);
  perform pg_temp.check_policy(snap#>'{tasks,0}' @> '{"priority":"normal","note":null,"referenceUnitPriceMinor":null,"maxUnitPriceMinor":null}',
    'optional omitted fields');
  item:=item||jsonb_build_object('taskId',extra_task);
  perform public.customer_portal_add_demand(token,gen_random_uuid(),jsonb_build_object('boothId',booth,'items',jsonb_build_array(item),
    'priority',null,'note',U&'\00A0\FEFF'));
  perform pg_temp.check_policy(public.customer_portal_snapshot(token)->'tasks' @>
    jsonb_build_array(jsonb_build_object('taskId',extra_task,'note',null)),'optional Unicode whitespace note becomes null on add');
  edit_cmd:=jsonb_build_object('taskId',extra_task,'expectedVersion','1');
  data:=public.customer_portal_edit_task(token,gen_random_uuid(),edit_cmd||jsonb_build_object('note',E'  Line 1\nLine 2  '));
  perform pg_temp.check_policy(public.customer_portal_snapshot(token)->'tasks' @>
    jsonb_build_array(jsonb_build_object('taskId',extra_task,'note',E'  Line 1\nLine 2  ')),'nonblank multiline note retains formatting');
  edit_cmd:=edit_cmd||jsonb_build_object('expectedVersion',data->>'taskVersion');
  data:=public.customer_portal_edit_task(token,gen_random_uuid(),edit_cmd||jsonb_build_object('note',U&'\FEFF\00A0'));
  perform pg_temp.check_policy(public.customer_portal_snapshot(token)->'tasks' @>
    jsonb_build_array(jsonb_build_object('taskId',extra_task,'note',null)),'optional Unicode whitespace note becomes null on edit');
  edit_cmd:=edit_cmd||jsonb_build_object('expectedVersion',data->>'taskVersion');
  saved:=public.customer_portal_remove_task(token,remove_op,edit_cmd);
  set local role authenticated;
  perform pg_temp.actor(owner_id);
  data:=public.update_customer_portal_link(team,event1,gen_random_uuid(),link,2,'editable',null,'custom',custom,'custom',notice);
  perform pg_temp.check_policy(data#>'{link,noticeOverride,version}'='3','custom notice after inheritance');
  set local role anon;
  perform pg_temp.actor(null);
  perform pg_temp.check_policy(public.customer_portal_add_demand(token,add_op,cmd)=result
    and public.customer_portal_remove_task(token,remove_op,edit_cmd)=saved,'completed writes replay after policy change');

  set local role authenticated;
  perform pg_temp.actor(owner_id);
  custom:=policy||'{"referenceUnitPriceMinor":"required","maxUnitPriceMinor":"required","priority":"required","note":"required"}';
  data:=public.update_customer_portal_link(team,event1,gen_random_uuid(),link,3,'editable',null,'custom',custom);
  set local role anon;
  perform pg_temp.actor(null);
  item:=item||jsonb_build_object('taskId',gen_random_uuid(),'referenceUnitPriceMinor',0,'maxUnitPriceMinor',100);
  cmd:=jsonb_build_object('boothId',booth,'items',jsonb_build_array(item),'priority','low','note','Ready');
  edit_cmd:=jsonb_build_object('taskId',task,'expectedVersion','1','itemName','Updated');
  foreach field in array array['referenceUnitPriceMinor','maxUnitPriceMinor','priority','note'] loop
    missing_cmd:=case when field in ('priority','note') then cmd-field else jsonb_set(cmd,'{items,0}',item-field) end;
    perform pg_temp.expect_error(format('select public.customer_portal_add_demand(%L,gen_random_uuid(),%L)',token,missing_cmd),'22023',
      format('Field "%s" is required for this share link.',field));
    if field in ('referenceUnitPriceMinor','maxUnitPriceMinor','note') then
      perform pg_temp.expect_error(format('select public.customer_portal_edit_task(%L,gen_random_uuid(),%L)',token,edit_cmd),'22023',
        format('Field "%s" is required for this share link.',field));
      edit_cmd:=edit_cmd||jsonb_build_object(field,case when field='note' then '"ready"'::jsonb else '50'::jsonb end);
    end if;
  end loop;
  perform pg_temp.expect_error(format('select public.customer_portal_edit_task(%L,gen_random_uuid(),%L)',token,edit_cmd||'{"priority":null}'),'22023',
    'Field "priority" is required for this share link.');
  foreach blank_note in array array['　 ',U&'\00A0',U&'\FEFF',U&'\00A0\1680\2009\2028\2029\202F\205F\3000\FEFF'] loop
    perform pg_temp.expect_error(format('select public.customer_portal_add_demand(%L,gen_random_uuid(),%L)',token,cmd||jsonb_build_object('note',blank_note)),
      '22023','Field "note" is required for this share link.');
    perform pg_temp.expect_error(format('select public.customer_portal_edit_task(%L,gen_random_uuid(),%L)',token,edit_cmd||jsonb_build_object('note',blank_note)),
      '22023','Field "note" is required for this share link.');
  end loop;
  result:=public.customer_portal_edit_task(token,edit_op,edit_cmd);
  perform public.customer_portal_add_demand(token,gen_random_uuid(),cmd);
  set local role authenticated;
  perform pg_temp.actor(owner_id);
  custom:=policy||'{"referenceUnitPriceMinor":"hidden","maxUnitPriceMinor":"hidden","priority":"hidden","note":"hidden"}';
  data:=public.update_customer_portal_link(team,event1,gen_random_uuid(),link,4,'editable',null,'custom',custom);
  set local role anon;
  perform pg_temp.actor(null);
  perform pg_temp.check_policy(public.customer_portal_edit_task(token,edit_op,edit_cmd)=result,'edit replay after fields hidden');
  item:=jsonb_build_object('taskId',gen_random_uuid(),'name','Hidden fields','quantity',1);
  cmd:=jsonb_build_object('boothId',booth,'items',jsonb_build_array(item));
  edit_cmd:=jsonb_build_object('taskId',task,'expectedVersion','2');
  foreach field in array array['referenceUnitPriceMinor','maxUnitPriceMinor','priority','note'] loop
    missing_cmd:=case when field in ('priority','note') then cmd||jsonb_build_object(field,null)
      else jsonb_set(cmd,'{items,0}',item||jsonb_build_object(field,null)) end;
    perform pg_temp.expect_error(format('select public.customer_portal_add_demand(%L,gen_random_uuid(),%L)',token,missing_cmd),'23514',
      format('Field "%s" is disabled for this share link.',field));
    perform pg_temp.expect_error(format('select public.customer_portal_edit_task(%L,gen_random_uuid(),%L)',token,edit_cmd||jsonb_build_object(field,null)),
      '23514',format('Field "%s" is disabled for this share link.',field));
  end loop;
  perform public.customer_portal_add_demand(token,gen_random_uuid(),cmd);
  perform public.customer_portal_edit_task(token,gen_random_uuid(),edit_cmd||'{"quantityRequested":2}');
  -- A link without overrides follows later event changes, even after rotation.
  set local role authenticated;
  perform pg_temp.actor(owner_id);
  custom:=policy||'{"allowAdd":false,"note":"required"}';
  perform public.update_customer_portal_event_settings(team,event1,gen_random_uuid(),6,settings||jsonb_build_object('fieldPolicy',custom));
  perform public.update_customer_portal_link(team,event1,gen_random_uuid(),link,5,'editable',null,'inherit',null,'inherit');
  data:=public.create_customer_portal_link(team,event1,gen_random_uuid(),customer,null,'editable',null,true,link,6,null,null);
  link:=(data#>>'{link,linkId}')::uuid; token:=data->>'token';
  perform pg_temp.check_policy(data#>'{link,effectiveFieldPolicy}'=custom and data#>'{link,noticeOverride}'='null','rotated inheritance');
  set local role anon;
  perform pg_temp.actor(null);
  snap:=public.customer_portal_snapshot(token);
  perform pg_temp.check_policy(snap#>'{portal,fieldPolicy}'=custom and snap->'catalog'='null'
    and snap#>>'{portal,notice,contentHash}'=active_hash,'live event policy inheritance');
  set local role authenticated;
  perform pg_temp.actor(owner_id);
  data:=public.update_customer_portal_link(team,event1,gen_random_uuid(),link,1,'editable',null,'custom',policy,'custom',notice);
  perform pg_temp.check_policy(data#>'{link,noticeOverride,version}'='4','inherited counter survived rotation');

  -- Priority edits on a valid task propagate to siblings without failing on an unrelated
  -- legacy sibling's missing price, while directly editing that sibling enforces required fields.
  set local role anon;
  perform pg_temp.actor(null);
  task:=gen_random_uuid();
  item:=jsonb_build_object('taskId',task,'name','Group A','quantity',1,'referenceUnitPriceMinor',0);
  cmd:=jsonb_build_object('boothId',booth,'items',jsonb_build_array(item,(item-'referenceUnitPriceMinor')||jsonb_build_object('taskId',sibling)));
  perform public.customer_portal_add_demand(token,gen_random_uuid(),cmd);
  set local role authenticated;
  perform pg_temp.actor(owner_id);
  perform public.update_customer_portal_link(team,event1,gen_random_uuid(),link,2,'editable',null,'custom',policy||'{"referenceUnitPriceMinor":"required"}');
  set local role anon;
  perform pg_temp.actor(null);
  edit_cmd:=jsonb_build_object('taskId',task,'expectedVersion','1','priority','high');
  data:=public.customer_portal_edit_task(token,gen_random_uuid(),edit_cmd);
  perform pg_temp.check_policy(data->>'taskVersion'='2','priority edit succeeded for valid task');
  perform pg_temp.expect_error(format('select public.customer_portal_edit_task(%L,gen_random_uuid(),%L)',token,
    jsonb_build_object('taskId',sibling,'expectedVersion','2','itemName','Still missing price')),'22023',
    'Field "referenceUnitPriceMinor" is required for this share link.');
  data:=public.customer_portal_edit_task(token,gen_random_uuid(),
    jsonb_build_object('taskId',sibling,'expectedVersion','2','itemName','Price repaired','referenceUnitPriceMinor',0));
  perform pg_temp.check_policy(data->>'taskVersion'='3','legacy sibling edit rolled back before repair and succeeded once filled');
  set local role authenticated;
  perform pg_temp.actor(owner_id);
  insert into storage.objects(bucket_id,name,owner_id) values(image_bucket,image_path,owner_id::text);
  perform pg_temp.check_policy((select count(*)=1 from storage.objects where bucket_id=image_bucket and name=image_path),
    'event manager can list the uploaded image');
  perform pg_temp.check_policy(not private.customer_portal_notice_image_in_use(image_path)
    and not private.customer_portal_notice_image_in_use('invalid/path'),'unused upload and malformed path');
  foreach candidate in array array[replace(image_path,event1::text,event2::text),replace(image_path,team::text,foreign_team::text),
    replace(image_path,owner_id::text,guest_lead::text),upper(image_path),image_path||'/extra',image_path||'.svg',replace(image_path,'/','//')] loop
    perform pg_temp.expect_error(format('insert into storage.objects(bucket_id,name,owner_id) values(%L,%L,%L)',image_bucket,candidate,owner_id),'42501');
  end loop;
  perform pg_temp.expect_error(format('insert into storage.objects(bucket_id,name,owner_id) values(%L,%L,%L)',
    image_bucket,replace(image_path,'.png','.gif'),runner),'42501');
  foreach actor_id in array array[runner,other_lead,outsider,null::uuid] loop
    if actor_id is null then set local role anon; end if;
    perform pg_temp.actor(actor_id);
    perform pg_temp.check_policy((select count(*)=0 from storage.objects where bucket_id=image_bucket
      and (actor_id is null or name=image_path)),'image listing isolated from other actors');
    candidate:=replace(image_path,owner_id::text,coalesce(actor_id,owner_id)::text);
    perform pg_temp.expect_error(format('insert into storage.objects(bucket_id,name,owner_id) values(%L,%L,%L)',
      image_bucket,replace(candidate,'.png','.webp'),actor_id),'42501');
  end loop;

  set local role authenticated;
  perform pg_temp.actor(guest_lead);
  insert into storage.objects(bucket_id,name,owner_id) values(image_bucket,extra_path,guest_lead::text);
  image_notice:=jsonb_build_object('enabled',true,'title','Illustrations','body','','images',jsonb_build_array(image_path));
  listing:=public.list_customer_portal_links(team,event1);
  event_revision:=(listing#>>'{eventSettings,revision}')::int;
  select (p->>'revision')::int into strict profile_revision from jsonb_array_elements(listing->'profiles') p
    where p->>'profileId'=second_profile::text;
  perform pg_temp.expect_error(format('select public.save_customer_portal_profile(%L,%L,gen_random_uuid(),%L,%s,%L)',
    team,event1,second_profile,profile_revision,payload||jsonb_build_object('notice',image_notice)),'42501');
  perform pg_temp.expect_error(format('select public.update_customer_portal_event_settings(%L,%L,gen_random_uuid(),%s,%L)',
    team,event1,event_revision,settings||jsonb_build_object('notice',image_notice)),'42501');
  perform pg_temp.actor(owner_id);
  foreach bad in array array['null'::jsonb,'{}','[42]',jsonb_build_array(image_path,image_path),
    jsonb_build_array(replace(image_path,event1::text,event2::text)),jsonb_build_array(replace(image_path,team::text,foreign_team::text)),
    (select jsonb_agg(format('%s/%s/%s/%s.jpg',team,event1,owner_id,gen_random_uuid())) from generate_series(1,7))] loop
    perform pg_temp.expect_error(format('select public.create_customer_portal_link(%L,%L,gen_random_uuid(),null,''Invalid image'',''editable'',null,false,null,null,null,%L)',
      team,event1,image_notice||jsonb_build_object('images',bad)),'22023');
  end loop;
  perform pg_temp.expect_error(format('select public.update_customer_portal_link(%L,%L,gen_random_uuid(),%L,3,''editable'',null,''keep'',null,''custom'',%L)',
    team,event1,link,image_notice||jsonb_build_object('images',jsonb_build_array(replace(image_path,'.png','.jpeg')))),'42501');

  data:=public.create_customer_portal_link(team,event1,gen_random_uuid(),null,'Image customer','editable',null,false,null,null,null,image_notice);
  image_link:=(data#>>'{link,linkId}')::uuid;
  image_customer:=(data#>>'{link,customerId}')::uuid;
  image_hash:=data#>>'{link,effectiveNotice,contentHash}';
  perform pg_temp.check_policy(data#>'{link,noticeOverride,images}'=jsonb_build_array(image_path) and image_hash=
    encode(sha256(convert_to(E'Illustrations\n\n'||(image_notice->'images')::text,'UTF8')),'hex'),'image-only notice hash');
  perform pg_temp.actor(guest_lead);
  data:=public.create_customer_portal_link(team,event1,gen_random_uuid(),image_customer,null,'editable',null,true,image_link,1);
  image_link:=(data#>>'{link,linkId}')::uuid;
  image_token:=data->>'token';
  perform pg_temp.check_policy(data#>'{link,noticeOverride,images}'=image_notice->'images'
    and data#>>'{link,effectiveNotice,contentHash}'=image_hash,'rotation keeps images');
  set local role anon;
  perform pg_temp.actor(null);
  perform pg_temp.check_policy(public.customer_portal_snapshot(image_token)#>'{portal,notice,images}'=image_notice->'images','public snapshot gallery');
  set local role authenticated;
  perform pg_temp.actor(guest_lead);
  perform pg_temp.check_policy(private.customer_portal_notice_image_in_use(image_path),'live link protects attached image');
  -- The owner's image is shared only through a live link at this point.
  data:=public.save_customer_portal_profile(team,event1,gen_random_uuid(),second_profile,profile_revision,
    payload||jsonb_build_object('name','Illustrated','notice',image_notice));
  perform pg_temp.check_policy(data#>'{profile,notice,images}'=image_notice->'images'
    and data#>'{profile,notice,version}'='1','reuse image from link');
  data:=public.save_customer_portal_profile(team,event1,gen_random_uuid(),second_profile,profile_revision+1,
    payload||jsonb_build_object('name','Illustrated','notice',image_notice||jsonb_build_object('images',jsonb_build_array(image_path,extra_path))));
  perform pg_temp.check_policy(data#>'{profile,notice,version}'='2','image edit bumps profile notice version');
  perform public.update_customer_portal_link(team,event1,gen_random_uuid(),image_link,1,'editable',null,'keep',null,'inherit');
  perform pg_temp.check_policy(private.customer_portal_notice_image_in_use(image_path),'active profile protects attached image');
  -- Now the active profile is its only reference.
  data:=public.update_customer_portal_event_settings(team,event1,gen_random_uuid(),event_revision,
    settings||jsonb_build_object('sourceProfileId',second_profile,'notice',image_notice));
  image_version:=(data#>>'{eventSettings,notice,version}')::int;
  perform pg_temp.check_policy(data#>'{eventSettings,notice,images}'=image_notice->'images'
    and data#>>'{eventSettings,sourceProfileId}'=second_profile::text,'guest applies profile and images');
  perform public.save_customer_portal_profile(team,event1,gen_random_uuid(),second_profile,profile_revision+2,
    payload||jsonb_build_object('name','Illustrated','notice',image_notice||jsonb_build_object('images',jsonb_build_array(extra_path))));
  perform public.delete_customer_portal_profile(team,event1,gen_random_uuid(),second_profile,profile_revision+3);
  perform pg_temp.check_policy(private.customer_portal_notice_image_in_use(image_path),'event default protects attached image');
  -- The event default is now the only active reference to the owner's image.
  data:=public.update_customer_portal_event_settings(team,event1,gen_random_uuid(),event_revision+1,settings||
    jsonb_build_object('notice',image_notice||jsonb_build_object('images',jsonb_build_array(image_path,extra_path))));
  perform pg_temp.check_policy((data#>>'{eventSettings,notice,version}')::int=image_version+1
    and public.customer_portal_snapshot(image_token)#>>'{portal,notice,contentHash}'<>image_hash,'adding image changes event version and hash');
  data:=public.update_customer_portal_event_settings(team,event1,gen_random_uuid(),event_revision+2,settings||jsonb_build_object('notice',image_notice));
  perform pg_temp.check_policy((data#>>'{eventSettings,notice,version}')::int=image_version+2
    and public.customer_portal_snapshot(image_token)#>>'{portal,notice,contentHash}'=image_hash,'removing image changes version and restores hash');
  data:=public.update_customer_portal_link(team,event1,gen_random_uuid(),image_link,2,'editable',null,'keep',null,'custom',image_notice);
  image_version:=(data#>>'{link,noticeOverride,version}')::int;
  data:=public.update_customer_portal_link(team,event1,gen_random_uuid(),image_link,3,'editable',null,'keep',null,'custom',
    image_notice||jsonb_build_object('images',jsonb_build_array(extra_path,image_path)));
  perform pg_temp.check_policy((data#>>'{link,noticeOverride,version}')::int=image_version+1
    and data#>>'{link,effectiveNotice,contentHash}'<>image_hash,'image edit bumps override version');
  perform public.update_customer_portal_link(team,event1,gen_random_uuid(),image_link,4,'editable',null,'keep',null,'custom',image_notice||'{"enabled":false}');
  perform pg_temp.check_policy(public.customer_portal_snapshot(image_token)#>'{portal,notice}'='null','disabled image notice is private');
  -- Archival and revocation must end permission to copy a fellow organizer's private draft.
  perform public.update_customer_portal_link(team,event1,gen_random_uuid(),image_link,5,'editable',null,'keep',null,'custom',
    image_notice||jsonb_build_object('images',jsonb_build_array(extra_path)));
  perform public.revoke_customer_portal_link(team,event1,gen_random_uuid(),image_link,6);
  perform pg_temp.actor(owner_id);
  perform pg_temp.expect_error(format('select public.update_customer_portal_event_settings(%L,%L,gen_random_uuid(),%s,%L)',
    team,event1,event_revision+3,settings||jsonb_build_object('notice',image_notice||jsonb_build_object('images',jsonb_build_array(extra_path)))),'42501');
  perform pg_temp.actor(guest_lead);
  perform public.update_customer_portal_event_settings(team,event1,gen_random_uuid(),event_revision+3,settings);
  perform pg_temp.check_policy(not private.customer_portal_notice_image_in_use(image_path),'cleared references release image');
  perform pg_temp.check_policy(private.customer_portal_notice_image_in_use(extra_path),'archived profile still protects image');
  reset role;
end $$;

select 'customer portal policies verified' as verification;
rollback;
