-- Run against the upgraded schema. Every account, map, receipt and preference is synthetic.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.route_actor(actor uuid) returns void language plpgsql set search_path = '' as $$
begin
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

create function pg_temp.expect_route(ok boolean, description text) returns void language plpgsql set search_path = '' as $$
begin
  if ok is not true then raise exception 'Shared route verification failed: %',description; end if;
end $$;

do $$
declare
  t uuid:=gen_random_uuid(); e uuid:=gen_random_uuid(); another uuid:=gen_random_uuid();
  owner_id uuid:=gen_random_uuid(); admin_id uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid();
  other_day uuid:=gen_random_uuid(); directory_member uuid:=gen_random_uuid(); actor uuid;
  venue uuid:=gen_random_uuid(); hall uuid:=gen_random_uuid(); template uuid:=gen_random_uuid(); template_ver uuid:=gen_random_uuid();
  m uuid:=gen_random_uuid(); m2 uuid:=gen_random_uuid(); day1 date:='2099-01-01'; day2 date:=day1+1;
  shared_id uuid:=gen_random_uuid(); private_id uuid:=gen_random_uuid(); forced_id uuid:=gen_random_uuid();
  sale_op uuid:=gen_random_uuid(); permission_op uuid:=gen_random_uuid(); delete_op uuid:=gen_random_uuid();
  shared_create_op uuid:=gen_random_uuid(); personal boolean;
  migrated uuid:=gen_random_uuid(); route_id uuid; routes jsonb; changes jsonb; result jsonb; saved jsonb; snapshot jsonb;
  style jsonb:='{"color":"#abcdef","opacity":0,"width":1.5,"pattern":"dashed","arrowHead":"wide","startCap":"square","startCapSize":7,"startOffset":2,"endOffset":3}';
  styled jsonb:=style||'{"startCapColor":"#0000ff","arrowHeadColor":"#112233"}';
  stops jsonb:=jsonb_build_array(jsonb_build_object('mapId',m,'boothId','a','boothCode','A-01'));
  extra jsonb:=stops||jsonb_build_object('mapId',m,'boothId','b','boothCode','A-02');
  invalid jsonb; tbl text; rpc regprocedure; team_revision bigint; before_changes bigint;
begin
  foreach tbl in array array['public.field_routes','public.field_route_changes','public.field_route_user_preferences','public.user_field_route_style_defaults',
    'private.field_route_command_receipts','private.field_route_migration_items'] loop
    perform pg_temp.expect_route(not has_table_privilege('anon',tbl,'SELECT,INSERT,UPDATE,DELETE')
      and (select relrowsecurity from pg_class where oid=tbl::regclass),tbl);
  end loop;
  perform pg_temp.expect_route(not has_table_privilege('authenticated','public.field_routes','INSERT,UPDATE,DELETE')
    and has_table_privilege('authenticated','public.field_route_changes','SELECT')
    and not has_table_privilege('authenticated','public.field_route_changes','INSERT,UPDATE,DELETE')
    and not has_table_privilege('authenticated','private.field_route_command_receipts','SELECT,INSERT,UPDATE,DELETE')
    and not has_table_privilege('authenticated','private.field_route_migration_items','SELECT,INSERT,UPDATE,DELETE'),'command-only writes');
  perform pg_temp.expect_route((select array_agg(attname::text order by attnum) from pg_attribute
    where attrelid='public.field_route_changes'::regclass and attnum>0 and not attisdropped)
    =array['id','team_id','event_id','event_map_id','created_at'],'change feed contains only map scope');
  if exists(select from pg_publication where pubname='supabase_realtime') then
    perform pg_temp.expect_route(exists(select from pg_publication_tables
      where (pubname,schemaname,tablename)=('supabase_realtime','public','field_route_changes')),'published change feed');
  end if;
  for rpc in select p.oid from pg_proc p where p.pronamespace in ('public'::regnamespace,'private'::regnamespace) and p.proname in
    ('get_team_route_permissions','set_team_route_permissions','list_field_routes','save_field_route','delete_field_route',
    'set_field_route_personal_style','get_user_field_route_style_default','set_user_field_route_style_default','migrate_local_field_routes') loop
    perform pg_temp.expect_route(not has_function_privilege('anon',rpc,'execute') and not has_function_privilege('service_role',rpc,'execute'),rpc::text);
  end loop;

  insert into auth.users(id) values(owner_id),(admin_id),(a),(b),(other_day),(directory_member);
  insert into public.teams(id,name,created_by) values(t,'Route fixture',owner_id) returning membership_revision into team_revision;
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (t,owner_id,'owner','Owner','member'),(t,admin_id,'admin','Admin','member'),(t,a,'member','A','member'),
    (t,b,'member','B','event_guest'),(t,other_day,'member','Day two','event_guest'),(t,directory_member,'member','Directory','member');
  insert into public.events(id,team_id,name,membership_mode) values(e,t,'Route event','selected'),(another,t,'Second event','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values(t,e,owner_id,'owner'),(t,e,admin_id,'lead'),(t,another,a,'runner');
  insert into public.event_days(team_id,event_id,day) values(t,e,day1),(t,e,day2);
  insert into private.event_day_members(team_id,event_id,user_id,day) values(t,e,a,day1),(t,e,b,day1),(t,e,other_day,day2);
  insert into public.venues(id,team_id,name) values(venue,t,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(hall,t,venue,'Hall');
  insert into public.map_templates(id,team_id,hall_id,name) values(template,t,hall,'Route template');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(template_ver,t,template,1,'published',
      '[{"id":"a","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]',
      '[{"id":"a:single","cellId":"a","prefix":"A","number":1,"suffix":"","code":"A-01","hitArea":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]',
      '{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name,event_day)
    values(m,t,e,hall,template_ver,'Day one',day1),(m2,t,e,hall,template_ver,'Day two',day2);

  set local role authenticated;
  perform pg_temp.route_actor(a);
  perform pg_temp.expect_route(exists(select id,name from public.teams where id=t),'visible team identity');
  begin perform members_can_manage_route_visibility from public.teams where id=t; raise exception 'Exposed team setting';
    exception when insufficient_privilege then null; end;
  begin perform members_can_delete_routes from public.teams where id=t; raise exception 'Exposed deletion setting';
    exception when insufficient_privilege then null; end;
  begin perform public.get_team_route_permissions(t); raise exception 'Exposed settings RPC';
    exception when insufficient_privilege then null; end;
  begin perform public.set_team_route_permissions(t,permission_op,true,true,false,false); raise exception 'Member changed settings';
    exception when insufficient_privilege then null; end;
  begin perform public.list_field_routes(t,e,b,day1); raise exception 'Spoofed actor';
    exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims','{"is_anonymous":true}',true);
  begin perform public.get_user_field_route_style_default(a); raise exception 'Anonymous session read account style';
    exception when insufficient_privilege then null; end;

  perform pg_temp.route_actor(owner_id);
  perform pg_temp.expect_route(public.get_team_route_permissions(t)=jsonb_build_object('teamId',t,'membersCanManageRouteVisibility',true,
    'membersCanDeleteRoutes',true),'default permissions');
  result:=public.set_team_route_permissions(t,permission_op,true,true,true,false);
  perform pg_temp.expect_route(result->'duplicate'='false' and result->'membersCanDeleteRoutes'='false','owner setting');
  perform pg_temp.expect_route(public.set_team_route_permissions(t,permission_op,true,true,true,false)=
    (result||'{"duplicate":true}'),'settings receipt');
  begin perform public.set_team_route_permissions(t,permission_op,true,true,true,true); raise exception 'Reused settings receipt';
    exception when invalid_parameter_value then null; end;
  perform pg_temp.route_actor(admin_id);
  perform pg_temp.expect_route((public.get_team_route_permissions(t)->'membersCanDeleteRoutes')='false','admin read');
  begin perform public.set_team_route_permissions(t,gen_random_uuid(),true,true,false,true); raise exception 'Stale settings write';
    exception when serialization_failure then null; end;
  perform public.set_team_route_permissions(t,gen_random_uuid(),true,false,true,true);
  perform pg_temp.expect_route((select membership_revision from public.teams where id=t)=team_revision,'roster revision');

  perform pg_temp.route_actor(a);
  saved:=public.save_field_route(t,e,a,sale_op,shared_id,m,'Shared',stops,style,'shared');
  perform pg_temp.expect_route(saved#>>'{route,version}'='1' and saved#>>'{route,ownerName}'='A' and
    public.save_field_route(t,e,a,sale_op,shared_id,m,'Shared',stops,style,'shared')=saved,'creation and replay');
  begin perform public.save_field_route(t,e,a,sale_op,shared_id,m,'Reused',stops,style,'shared'); raise exception 'Reused save receipt';
    exception when unique_violation then null; end;
  perform public.save_field_route(t,e,a,gen_random_uuid(),private_id,m,'Private',stops,style,'private');
  perform pg_temp.expect_route((select count(*) from public.field_route_changes where event_map_id=m)=1,
    'shared creation signals once; replay and private creation stay silent');
  for invalid in select value from jsonb_array_elements(jsonb_build_array(style||'{"width":6.5}',style||'{"width":1.2}',
    style||'{"extra":1}',style||'{"startCapColor":null}',style||'{"arrowHeadColor":"#ABCDEF"}',style-'opacity',
    style||'{"startOffset":"4"}',style||'{"opacity":null}',style||'{"endOffset":-1}')) loop
    begin perform public.save_field_route(t,e,a,gen_random_uuid(),gen_random_uuid(),m,'Invalid',stops,invalid,'shared');
      raise exception 'Accepted invalid style %',invalid; exception when invalid_parameter_value then null; end;
  end loop;
  for invalid in select value from jsonb_array_elements(jsonb_build_array(jsonb_set(stops,'{0,visited}','true'),
    stops||stops,'[]'::jsonb,jsonb_set(stops,'{0,mapId}',to_jsonb(m2)),jsonb_set(stops,'{0,boothCode}','null'))) loop
    begin perform public.save_field_route(t,e,a,gen_random_uuid(),gen_random_uuid(),m,'Invalid',invalid,style,'shared');
      raise exception 'Accepted invalid stops %',invalid; exception when invalid_parameter_value then null; end;
  end loop;
  perform public.set_field_route_personal_style(t,e,a,shared_id,true);
  perform pg_temp.expect_route(public.get_user_field_route_style_default(a)='{"style":null,"updatedAt":null}','empty account default');
  insert into public.user_field_route_style_defaults(user_id,style) values(a,style);
  perform public.set_user_field_route_style_default(a,styled);
  perform pg_temp.expect_route(public.list_field_routes(t,another,a)->'personalDefaultStyle'=styled,'cross-event account default');
  perform pg_temp.expect_route(public.list_field_routes(t,e,a,day1)#>'{routes,0,usePersonalStyle}'='true','own preference');

  foreach actor in array array[other_day,directory_member] loop
    perform pg_temp.route_actor(actor);
    begin perform public.list_field_routes(t,e,actor,day1); raise exception 'Exposed routes outside day';
      exception when insufficient_privilege then null; end;
    perform pg_temp.expect_route(not exists(select from public.field_routes where team_id=t),'cross-day RLS');
    perform pg_temp.expect_route(not exists(select from public.field_route_changes where event_map_id=m),'cross-day invalidation RLS');
  end loop;
  perform pg_temp.route_actor(b);
  snapshot:=public.list_field_routes(t,e,b,day1);
  routes:=snapshot->'routes';
  perform pg_temp.expect_route(jsonb_array_length(routes)=1 and routes#>>'{0,id}'=shared_id::text and routes#>'{0,usePersonalStyle}'='false'
    and snapshot->'personalDefaultStyle'='null' and snapshot @> '{"canDeleteRoutes":true,"canManageRouteVisibility":true,"isTeamAdmin":false}',
    'day member snapshot');
  perform pg_temp.expect_route((select array_agg(id) from public.field_routes where team_id=t)=array[shared_id],'private route RLS');
  perform pg_temp.expect_route(public.list_field_routes(t,e,b)->'routes'='[]','null day does not include dated maps');
  perform pg_temp.expect_route(not exists(select from public.user_field_route_style_defaults where user_id=a)
    and not exists(select from public.field_route_user_preferences where user_id=a),'account isolation');
  update public.user_field_route_style_defaults set style=styled where user_id=a;
  if found then raise exception 'Updated another account style'; end if;
  begin insert into public.user_field_route_style_defaults(user_id,style) values(a,styled); raise exception 'Inserted another account style';
    exception when insufficient_privilege then null; end;
  begin perform public.set_field_route_personal_style(t,e,b,private_id,true); raise exception 'Set private preference';
    exception when insufficient_privilege then null; end;
  begin insert into public.field_route_user_preferences(user_id,route_id) values(b,private_id); raise exception 'Direct preference leak';
    exception when insufficient_privilege then null; end;
  select count(*) into before_changes from public.field_route_changes where event_map_id=m;
  foreach personal in array array[true,false] loop
    result:=public.save_field_route(t,e,b,gen_random_uuid(),shared_id,m,' Shared ',stops,style,'shared',1,personal);
    perform pg_temp.expect_route(result#>'{route,usePersonalStyle}'=to_jsonb(personal)
      and result#>>'{route,version}'='1' and result#>>'{route,updatedBy}'=a::text
      and result#>>'{route,updatedAt}'=saved#>>'{route,updatedAt}', 'personal-only save preserves shared revision and authorship');
    perform pg_temp.expect_route((select pref.use_personal_style from public.field_route_user_preferences pref
      where pref.user_id=b and pref.route_id=shared_id)=personal,'personal-only save persists the caller preference');
  end loop;
  perform pg_temp.expect_route((select count(*) from public.field_route_changes where event_map_id=m)=before_changes,
    'personal-only saves do not notify shared readers');
  changes:=public.save_field_route(t,e,b,gen_random_uuid(),shared_id,m,'Edited',extra,styled,'shared',1);
  perform pg_temp.expect_route(changes#>>'{route,version}'='2' and changes#>>'{route,updatedBy}'=b::text
    and changes#>'{route,stops}'=extra and changes#>'{route,style}'=styled,'co-edit');
  perform pg_temp.route_actor(a);
  begin perform public.save_field_route(t,e,a,gen_random_uuid(),shared_id,m,'Stale',stops,style,'shared',1); raise exception 'Overwrote newer edit';
    exception when serialization_failure then null; end;
  perform pg_temp.expect_route((select name='Edited' and version=2 from public.field_routes where id=shared_id),'stale save was atomic');
  begin perform public.save_field_route(t,e,a,gen_random_uuid(),shared_id,m2,'Wrong day',
    jsonb_set(stops,'{0,mapId}',to_jsonb(m2)),style,'shared',2);
    raise exception 'Moved route to inaccessible day'; exception when insufficient_privilege then null; end;
  perform pg_temp.route_actor(b);
  select count(*) into before_changes from public.field_route_changes where event_map_id=m;
  result:=public.save_field_route(t,e,b,gen_random_uuid(),shared_id,m,'Mine',extra,styled,'private',2);
  perform pg_temp.expect_route(result#>>'{route,ownerUserId}'=b::text and result#>>'{route,createdBy}'=a::text,'atomic ownership transfer');
  perform public.save_field_route(t,e,b,gen_random_uuid(),shared_id,m,'Still mine',extra,styled,'private',3);
  perform pg_temp.route_actor(a);
  perform pg_temp.expect_route((select count(*) from public.field_route_changes where event_map_id=m)=before_changes+1,
    'former reader sees exactly one shared-to-private invalidation');
  perform pg_temp.expect_route(not exists(select from public.field_routes where id=shared_id) and
    not (public.list_field_routes(t,e,a,day1)->'routes' @> jsonb_build_array(jsonb_build_object('id',shared_id))),'original creator lost access');
  begin perform public.save_field_route(t,e,a,gen_random_uuid(),shared_id,m,'Unauthorized',stops,style,'shared',4);
    raise exception 'Former owner edited private route'; exception when insufficient_privilege then null; end;
  begin perform public.save_field_route(t,e,a,sale_op,shared_id,m,'Shared',stops,style,'shared');
    raise exception 'Former reader replayed a now-private route'; exception when insufficient_privilege then null; end;

  perform pg_temp.route_actor(admin_id);
  perform public.set_team_route_permissions(t,gen_random_uuid(),true,true,false,false);
  perform pg_temp.route_actor(b);
  perform pg_temp.expect_route(public.list_field_routes(t,e,b,day1) @> '{"canDeleteRoutes":false,"canManageRouteVisibility":false}',
    'restricted member capabilities');
  begin perform public.save_field_route(t,e,b,gen_random_uuid(),forced_id,m,'Private requested',stops,style,'private');
    raise exception 'Published a private creation request'; exception when insufficient_privilege then null; end;
  result:=public.save_field_route(t,e,b,shared_create_op,forced_id,m,'Shared requested',stops,style,'shared');
  perform pg_temp.expect_route(result#>>'{route,visibility}'='shared','explicit shared creation');
  perform public.save_field_route(t,e,b,gen_random_uuid(),forced_id,m,'Content edit',extra,styled,'shared',1,true);
  perform pg_temp.expect_route(exists(select from public.field_route_user_preferences pref
    where pref.route_id=forced_id and pref.user_id=b and pref.use_personal_style),'save wrote the preference before deletion');
  begin perform public.save_field_route(t,e,b,gen_random_uuid(),forced_id,m,'Hidden',stops,style,'private',2);
    raise exception 'Restricted visibility change'; exception when insufficient_privilege then null; end;
  begin perform public.delete_field_route(t,e,b,gen_random_uuid(),forced_id,2); raise exception 'Restricted deletion';
    exception when insufficient_privilege then null; end;
  foreach actor in array array[admin_id,owner_id] loop
    perform pg_temp.route_actor(actor);
    route_id:=gen_random_uuid();
    perform pg_temp.expect_route(public.list_field_routes(t,e,actor,day1) @>
      '{"isTeamAdmin":true,"canManageRouteVisibility":true,"canDeleteRoutes":true}','admin capabilities');
    result:=public.save_field_route(t,e,actor,gen_random_uuid(),route_id,m,'Admin route',stops,style,'private');
    perform pg_temp.expect_route(result#>>'{route,visibility}'='private','admin private creation');
    perform public.save_field_route(t,e,actor,gen_random_uuid(),route_id,m,'Admin shared',stops,style,'shared',1);
    perform public.delete_field_route(t,e,actor,gen_random_uuid(),route_id,2);
  end loop;
  begin perform public.delete_field_route(t,e,owner_id,gen_random_uuid(),private_id,null); raise exception 'Accepted versionless delete';
    exception when invalid_parameter_value then null; end;
  begin perform public.delete_field_route(t,e,owner_id,gen_random_uuid(),forced_id,1); raise exception 'Stale delete';
    exception when serialization_failure then null; end;
  select count(*) into before_changes from public.field_route_changes where event_map_id=m;
  result:=public.delete_field_route(t,e,owner_id,delete_op,forced_id,2);
  perform pg_temp.expect_route(public.delete_field_route(t,e,owner_id,delete_op,forced_id,2)=result,'delete receipt');
  perform pg_temp.expect_route((select count(*) from public.field_route_changes where event_map_id=m)=before_changes+1,
    'shared deletion and replay emit one invalidation');
  route_id:=gen_random_uuid();
  perform public.save_field_route(t,e,owner_id,gen_random_uuid(),route_id,m,'Moving route',stops,style,'shared');
  select max(id) into before_changes from public.field_route_changes where event_id=e;
  perform public.save_field_route(t,e,owner_id,gen_random_uuid(),route_id,m2,'Moved route',
    jsonb_set(stops,'{0,mapId}',to_jsonb(m2)),style,'shared',1);
  perform pg_temp.expect_route((select count(*)=2 and count(distinct event_map_id)=2 from public.field_route_changes
    where event_id=e and event_map_id in (m,m2) and id>before_changes),'shared move signals both maps');
  begin perform public.delete_field_route(t,e,owner_id,delete_op,private_id,2); raise exception 'Reused delete receipt';
    exception when unique_violation then null; end;
  perform pg_temp.route_actor(b);
  perform pg_temp.expect_route(not exists(select from public.field_route_user_preferences pref where pref.route_id=forced_id),'cascade preferences');
  begin perform public.save_field_route(t,e,b,shared_create_op,forced_id,m,'Shared requested',stops,style,'shared');
    raise exception 'Replayed a deleted route'; exception when insufficient_privilege then null; end;

  perform pg_temp.route_actor(a);
  routes:=jsonb_build_array(jsonb_build_object('clientRouteKey','denied','id',gen_random_uuid(),'mapId',m2,
    'name','Wrong day','stops',jsonb_set(stops,'{0,mapId}',to_jsonb(m2)),'style',style));
  perform pg_temp.expect_route(public.migrate_local_field_routes(t,e,a,routes)='{"migratedCount":0}','migration checks map access');
  routes:=jsonb_build_array(jsonb_build_object('clientRouteKey','colliding','id',private_id,'mapId',m,'name','Collision','stops',stops,'style',style));
  perform pg_temp.expect_route(public.migrate_local_field_routes(t,e,a,routes)='{"migratedCount":1}','legacy UUID collision');
  perform pg_temp.expect_route(exists(select from public.field_routes where team_id=t and name='Collision' and id<>private_id),
    'colliding route received a fresh ID');
  routes:=jsonb_build_array(jsonb_build_object('clientRouteKey','legacy:east','id',migrated,'mapId',m,'name','Legacy','stops',stops,'style',style));
  routes:=routes||jsonb_build_object('clientRouteKey','legacy:other','id',gen_random_uuid(),'mapId',m,'name','Second legacy','stops',stops,'style',style);
  select count(*) into before_changes from public.field_route_changes where event_map_id=m;
  perform pg_temp.expect_route(public.migrate_local_field_routes(t,e,a,routes)='{"migratedCount":2}' and
    public.migrate_local_field_routes(t,e,a,routes)='{"migratedCount":0}','migration replay');
  perform pg_temp.expect_route((select count(*) from public.field_route_changes where event_map_id=m)=before_changes+1,
    'one change per migrated map, none on replay');
  perform pg_temp.expect_route((select visibility='shared' and owner_user_id=a from public.field_routes where id=migrated),'migration defaults');
  perform pg_temp.route_actor(admin_id);
  perform public.delete_field_route(t,e,admin_id,gen_random_uuid(),migrated,1);
  perform pg_temp.route_actor(a);
  perform pg_temp.expect_route(public.migrate_local_field_routes(t,e,a,routes)='{"migratedCount":0}' and
    not exists(select from public.field_routes where id=migrated),'deleted legacy route stays deleted');
  reset role;
end $$;
rollback;
select 'Field shared routes passed: grants, team settings, day access, co-editing, ownership, account isolation, replay and migration tombstones.' as verification;
