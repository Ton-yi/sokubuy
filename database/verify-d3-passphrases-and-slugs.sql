begin;
set local plpgsql.check_asserts = on;

create function pg_temp.login(actor uuid, anonymous boolean default false) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',coalesce(actor::text,''),true);
  perform set_config('request.jwt.claims',case when actor is null then '{"role":"anon"}'
    else jsonb_build_object('role','authenticated','sub',actor,'is_anonymous',anonymous)::text end,true);
end $$;

create function pg_temp.reject(q text, expected text default '42501') returns void language plpgsql as $$
begin
  begin
    execute q;
  exception when others then
    if sqlstate=expected then return; end if;
    raise;
  end;
  raise exception 'Expected SQLSTATE % from %',expected,q;
end $$;

do $$
declare
  sig text;
  fn pg_proc%rowtype;
begin
  foreach sig in array array[
    'private.valid_route_slug(text)',
    'public.update_team_slug(uuid,text)',
    'public.update_event_slug(uuid,uuid,text)',
    'private.route_event_day(uuid,uuid,text)',
    'public.resolve_clean_route_target(text,text,text)',
    'private.apply_passphrase_membership(private.access_passphrases,text)',
    'public.list_access_passphrase_slots(uuid,uuid,date)',
    'public.set_access_passphrase_slot(uuid,uuid,date,text,integer,boolean,text,uuid)',
    'private.try_scoped_passphrase(text,text,text,text,text,text)',
    'public.join_by_scoped_passphrase(text,text,text,uuid,text,text,text)'
  ] loop
    select * into strict fn from pg_proc where oid=sig::regprocedure;
    assert not has_function_privilege('anon',fn.oid,'execute'),sig;
    assert not has_function_privilege('service_role',fn.oid,'execute'),sig;
    assert has_function_privilege('authenticated',fn.oid,'execute')=(sig like 'public.%'),sig;
    assert not exists (select from aclexplode(coalesce(fn.proacl,acldefault('f',fn.proowner))) a
      where a.grantee=0 and a.privilege_type='EXECUTE'),sig;
    assert 'search_path=""'=any(fn.proconfig),sig;
    if sig like 'public.%' then assert fn.prosecdef,sig; end if;
  end loop;
  assert not exists (select from pg_proc p where p.pronamespace='public'::regnamespace
    and p.proname='join_by_scoped_passphrase' and 'p_role'=any(p.proargnames));
  assert not private.valid_route_slug(null) and not private.valid_route_slug('ABC');
  foreach sig in array array['abc','comiket-109','c109-2026',repeat('x',32)] loop
    assert private.valid_route_slug(sig);
  end loop;
end $$;

do $$
declare
  owner_id uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid(); ordinary uuid:=gen_random_uuid();
  first_id uuid:=gen_random_uuid(); viewer_id uuid:=gen_random_uuid(); legacy_id uuid:=gen_random_uuid();
  full_id uuid:=gen_random_uuid(); formal_id uuid:=gen_random_uuid(); rate_id uuid:=gen_random_uuid();
  old_joiner uuid:=gen_random_uuid(); lead_id uuid:=gen_random_uuid();
  t uuid:=gen_random_uuid(); t2 uuid:=gen_random_uuid();
  ev uuid:=gen_random_uuid(); other uuid:=gen_random_uuid(); cross_ev uuid:=gen_random_uuid();
  d1 date:=current_date+10; d2 date:=d1+2;
  venue uuid:=gen_random_uuid(); hall uuid:=gen_random_uuid(); draft uuid; map_id uuid;
  maps uuid[]; booths uuid[]; tasks uuid[]; booth uuid; room2 uuid;
  map_file jsonb;
  add_task constant jsonb:='{"type":"add","itemName":"Book","customerName":"Reader","quantity":1,"unitPriceMinor":500,"note":""}';
  missing constant jsonb:='{"found":false}';
  unavailable constant jsonb:='{"ok":false,"reason":"unavailable"}';
  op uuid; team_op uuid:=gen_random_uuid(); event_op uuid:=gen_random_uuid(); day_op uuid:=gen_random_uuid();
  result jsonb; slots jsonb; original jsonb; r jsonb;
  scope_name text; key_text text; team_slug text:='wave-'||left(t::text,8);
  scope_ev uuid; scope_day date; phrase text; code text; i integer;
begin
  insert into auth.users(id,is_anonymous) select id,false from unnest(array[
    owner_id,outsider,ordinary,first_id,viewer_id,legacy_id,full_id,formal_id,rate_id,old_joiner,lead_id]) id;
  insert into public.teams(id,name,created_by) values(t,'D3 Team',owner_id),(t2,'Second Team',owner_id);
  insert into public.team_members(team_id,user_id,role,display_name) values
    (t,owner_id,'owner','Owner'),(t2,owner_id,'owner','Owner'),(t,ordinary,'member','Unjoined');
  insert into public.events(team_id,id,name,membership_mode) values
    (t,ev,'Two days','selected'),(t,other,'Another activity','selected'),(t2,cross_ev,'Other team','legacy');
  insert into public.event_members(team_id,event_id,user_id,role) values
    (t,ev,owner_id,'owner'),(t,other,owner_id,'owner');
  insert into public.venues(team_id,id,name) values(t,venue,'Venue');
  insert into public.halls(team_id,id,venue_id,name) values(t,hall,venue,'Hall');

  set local role anon;
  perform pg_temp.login(null);
  perform pg_temp.reject(format('select public.resolve_clean_route_target(%L)',t));
  perform pg_temp.reject('select public.join_by_scoped_passphrase(''team'',''secret'',''Guest'',gen_random_uuid())');
  reset role;
  set local role authenticated;
  perform pg_temp.login(owner_id);
  foreach key_text in array array['a','ab','-abc','abc-','abc_def',repeat('a',33),
    'join','portal','intake','field','fixture','ux-lab','login','overview','model','roadmap','api','admin','assets',
    'maps','team-maps','map-editor','import','lab','environment','rehearsal-tasks','tasks','settings','auth','oauth',
    'callback','public','static','health','status','robots','favicon','manifest','sw','service-worker','day','event','team','teams','events']
  loop
    perform pg_temp.reject(format('select public.update_team_slug(%L,%L)',t,key_text),'22023');
    perform pg_temp.reject(format('select public.update_event_slug(%L,%L,%L)',t,ev,key_text),'22023');
  end loop;
  assert public.update_team_slug(t,'  '||upper(team_slug)||' ')->>'slug'=team_slug;
  assert public.update_team_slug(t,null)->'slug'='null';
  perform public.update_team_slug(t,team_slug);
  perform pg_temp.reject(format('select public.update_team_slug(%L,%L)',t2,team_slug),'23505');
  assert public.update_event_slug(t,ev,' COMIKET-109 ')->>'slug'='comiket-109';
  assert public.update_event_slug(t,ev,'')->'slug'='null';
  perform public.update_event_slug(t,ev,'c109-2026');
  perform pg_temp.reject(format('select public.update_event_slug(%L,%L,%L)',t,other,'c109-2026'),'23505');
  assert public.update_event_slug(t2,cross_ev,'c109-2026')->>'slug'='c109-2026';
  perform public.set_event_days(t,ev,array[d1,d2],0);
  perform public.set_event_days(t,other,array[d1,d2],0);
  assert public.resolve_clean_route_target(upper(t::text))=public.resolve_clean_route_target(team_slug);
  assert public.resolve_clean_route_target(team_slug) @> jsonb_build_object('scope','team','found',true,
    'teamSlug',team_slug,'teamId',t,'eventId',null,'eventDay',null,'dayIndex',null);
  assert public.resolve_clean_route_target(t::text,ev::text)=public.resolve_clean_route_target(team_slug,'C109-2026');
  assert public.resolve_clean_route_target(team_slug,'c109-2026') @> jsonb_build_object('scope','event','eventId',ev);
  assert public.resolve_clean_route_target(team_slug,null,'1')=missing;
  assert public.resolve_clean_route_target(team_slug,cross_ev::text)=missing;
  foreach key_text in array array['2026-02-30','2026-13-01','0','01','3','2147483648',repeat('9',100),'abc'] loop
    assert public.resolve_clean_route_target(team_slug,'c109-2026',key_text)=missing,key_text;
  end loop;
  assert public.get_team_profile(t)->>'slug'=team_slug;
  r:=public.list_my_access_spaces();
  assert r->'teams' @> jsonb_build_array(jsonb_build_object('id',t,'slug',team_slug));
  assert r->'events' @> jsonb_build_array(jsonb_build_object('id',ev,'teamSlug',team_slug,'slug','c109-2026'));
  r:=public.list_team_activity_directory(t);
  assert r->>'teamSlug'=team_slug and r->'events' @> jsonb_build_array(jsonb_build_object('id',ev,'slug','c109-2026'));

  -- Use the current template-copy and field APIs for two independently visible days.
  for i in 1..2 loop
    scope_day:=case i when 1 then d1 else d2 end;
    r:=public.resolve_clean_route_target(team_slug,'c109-2026',i::text);
    assert r=public.resolve_clean_route_target(t::text,ev::text,to_char(scope_day,'YYYY-MM-DD'));
    assert r @> jsonb_build_object('found',true,'scope','day','eventDay',scope_day,'dayIndex',i);
    draft:=gen_random_uuid();
    map_file:=jsonb_build_object('format','stallrun.map-template.v1','name','Day '||i,
      'numbering',jsonb_build_object('format','hyphenated','numberWidth',2),
      'cells',jsonb_build_array(jsonb_build_object('id','c1','prefix','A','number',i,'split','double','splitDirection','vertical',
        'geometry',jsonb_build_object('x',0.1,'y',0.1,'width',0.2,'height',0.2))));
    perform public.save_map_draft(t,null,draft,0,map_file,jsonb_build_object(
      'venueId',venue,'venueName','Venue','hallId',hall,'hallName','Hall'),null,gen_random_uuid());
    map_id:=(public.apply_activity_map_copy_for_day(t,ev,hall,draft,1,0,gen_random_uuid(),scope_day)->>'published_map_id')::uuid;
    select id into strict booth from public.event_booths where event_map_id=map_id and unit_suffix='a';
    maps[i]:=map_id;
    booths[i]:=booth;
    tasks[i]:=(public.field_command(t,ev,gen_random_uuid(),add_task||jsonb_build_object('boothId',booth))->>'taskId')::uuid;
  end loop;
  room2:=(public.list_field_chat_rooms(t,ev,d2)#>>'{rooms,0,id}')::uuid;
  assert room2 is not null;
  code:=public.set_event_day_invite(t,ev,d1,true)#>>'{invites,0,code}';
  assert code ~ '^[a-f0-9]{32}$' and public.get_event_day_access_settings(t,ev)#>>'{invites,0,code}'=code;
  perform pg_temp.reject(format('select public.set_access_passphrase_slot(%L,%L,%L,''member'',0,true,%L,gen_random_uuid())',
    t,ev,d1,code),'23505');
  perform pg_temp.reject(format('select public.set_access_passphrase_slot(%L,%L,%L,''admin'',0,true,''abcdef'',gen_random_uuid())',
    t,ev,d1),'22023');
  perform pg_temp.reject(format('select public.list_access_passphrase_slots(%L,%L,%L)',t,ev,d2+1),'22023');
  reset role;
  begin
    insert into private.access_passphrases(scope_kind,scope_id,team_id,event_id,event_day,join_role,enabled,revision,updated_by)
      values('day',ev,t,ev,d1,'admin',false,1,owner_id);
    raise exception 'Day admin row accepted.';
  exception when check_violation then null; end;
  set local role authenticated;

  -- Legacy slots are the same rows as the new manager sees.
  perform public.save_access_settings(t,null,0,true,'team-member',null,gen_random_uuid());
  perform public.save_access_role_settings(t,ev,0,true,'event-member','member',gen_random_uuid());
  foreach scope_name in array array['team','event','day'] loop
    scope_ev:=case when scope_name<>'team' then ev end;
    scope_day:=case when scope_name='day' then d1 end;
    r:=public.list_access_passphrase_slots(t,scope_ev,scope_day);
    assert r->>'scope'=scope_name and r->>'teamSlug'=team_slug;
    assert r->>'privacy' is not distinct from case when scope_ev is null then null else 'high' end;
    assert (select jsonb_agg(s->'joinRole' order by n) from jsonb_array_elements(r->'slots') with ordinality q(s,n))
      =case when scope_day is null then '["member","admin","guest"]'::jsonb else '["member","guest"]'::jsonb end;
    phrase:=scope_name||'-member';
    if scope_day is not null then
      assert r#>'{slots,0}' @> '{"enabled":false,"revision":0,"passphrase":null}';
      perform public.set_access_passphrase_slot(t,scope_ev,scope_day,'member',0,true,phrase,gen_random_uuid());
    else
      assert r#>>'{slots,0,passphrase}'=phrase;
      perform public.set_access_passphrase_slot(t,scope_ev,null,'admin',0,true,scope_name||'-admin',gen_random_uuid());
    end if;
    original:=public.list_access_passphrase_slots(t,scope_ev,scope_day)->'slots';
    perform pg_temp.reject(format('select public.set_access_passphrase_slot(%L,%L,%L,''guest'',0,true,%L,gen_random_uuid())',
      t,scope_ev,scope_day,phrase),'23505');
    op:=gen_random_uuid();
    result:=public.set_access_passphrase_slot(t,scope_ev,scope_day,'guest',0,true,scope_name||'-first',op);
    assert result @> '{"joinRole":"guest","revision":1,"enabled":true}';
    assert result=public.set_access_passphrase_slot(t,scope_ev,scope_day,'guest',0,true,scope_name||'-first',op);
    perform pg_temp.reject(format('select public.set_access_passphrase_slot(%L,%L,%L,''guest'',0,false,null,gen_random_uuid())',
      t,scope_ev,scope_day),'PT409');
    perform public.set_access_passphrase_slot(t,scope_ev,scope_day,'guest',1,true,scope_name||'-second',gen_random_uuid());
    assert public.set_access_passphrase_slot(t,scope_ev,scope_day,'guest',0,true,scope_name||'-first',op)
      =result||'{"passphrase":null}'::jsonb;
    assert public.set_access_passphrase_slot(t,scope_ev,scope_day,'guest',2,true,null,gen_random_uuid())->>'passphrase'=scope_name||'-second';
    assert public.set_access_passphrase_slot(t,scope_ev,scope_day,'guest',3,false,null,gen_random_uuid())
      @> '{"enabled":false,"revision":4,"passphrase":null}';
    slots:=public.list_access_passphrase_slots(t,scope_ev,scope_day)->'slots';
    assert slots-(-1)=original-(-1);
    reset role;
    assert exists (select from private.access_passphrases p where p.team_id=t and p.scope_kind=scope_name
      and p.join_role='guest' and not p.enabled and p.lookup_digest is null and p.verifier is null and p.reveal_cipher is null);
    assert exists (select from private.access_command_receipts a where a.operation_id=op and not (a.result?'passphrase')
      and a::text not like '%'||scope_name||'-first%');
    set local role authenticated;
    perform public.set_access_passphrase_slot(t,scope_ev,scope_day,'guest',4,true,scope_name||'-guest',gen_random_uuid());
  end loop;
  perform pg_temp.reject(format('select public.set_access_passphrase_slot(%L,%L,%L,''member'',0,true,null,gen_random_uuid())',t,ev,d2),'22023');
  perform pg_temp.reject(format('select public.set_access_passphrase_slot(%L,%L,%L,''member'',0,true,''short'',gen_random_uuid())',t,ev,d2),'22023');
  perform public.set_access_passphrase_slot(t,ev,d2,'member',0,true,'second-day',gen_random_uuid());
  perform pg_temp.reject(format('select public.set_access_passphrase_slot(%L,%L,%L,''guest'',0,true,''day-member'',gen_random_uuid())',
    t,ev,d2),'23505');
  assert public.get_access_settings(t,ev)->>'joinRole'='guest';

  perform pg_temp.login(ordinary);
  assert public.resolve_clean_route_target(team_slug,'c109-2026')=missing;
  perform pg_temp.reject(format('select public.update_team_slug(%L)',t));
  perform pg_temp.reject(format('select public.update_event_slug(%L,%L)',t,ev));
  perform pg_temp.reject(format('select public.list_access_passphrase_slots(%L)',t));
  perform pg_temp.reject(format('select public.list_access_passphrase_slots(%L,%L,%L)',t,ev,d1));
  perform pg_temp.reject(format('select public.set_access_passphrase_slot(%L,%L,%L,''guest'',5,false,null,gen_random_uuid())',t,ev,d1));
  perform pg_temp.login(outsider);
  assert public.resolve_clean_route_target(team_slug)=missing;
  assert public.resolve_clean_route_target(t::text,ev::text,'1')=missing;
  assert public.join_by_scoped_passphrase('team','team-member','Outside',gen_random_uuid(),t2::text)=unavailable;
  assert public.join_by_scoped_passphrase('team','team-member','Outside',gen_random_uuid(),null,ev::text)=unavailable;
  assert public.join_by_scoped_passphrase('event','event-member','Outside',gen_random_uuid(),team_slug,other::text)=unavailable;
  assert public.join_by_scoped_passphrase('event','event-member','Outside',gen_random_uuid(),null,null,'1')=unavailable;
  assert public.join_by_scoped_passphrase('day','day-member','Outside',gen_random_uuid(),team_slug,'c109-2026','2')=unavailable;
  assert public.join_by_scoped_passphrase('day',code,'Outside',gen_random_uuid(),t::text,ev::text,d2::text)=unavailable;
  assert public.list_my_access_spaces()->'events'='[]';

  perform pg_temp.login(formal_id);
  result:=public.join_by_scoped_passphrase('team','team-member','Formal',team_op,team_slug);
  assert result @> jsonb_build_object('scope','team','teamSlug',team_slug,'teamName','D3 Team','teamId',t,
    'ok',true,'eventId',null,'eventSlug',null,'eventName',null,'eventDay',null,'joinRole','member','membershipKind','member','duplicate',false);
  assert public.list_my_access_spaces()#>>'{teams,0,role}'='member';
  perform pg_temp.login(full_id);
  result:=public.join_by_scoped_passphrase('event','event-member','Full',event_op,t::text,'c109-2026');
  assert result @> jsonb_build_object('ok',true,'scope','event','teamId',t,'eventId',ev,'eventSlug','c109-2026',
    'eventName','Two days','eventDay',null,'joinRole','member','membershipKind','event_guest','duplicate',false);
  assert public.list_my_access_spaces()#>>'{events,0,role}'='runner';
  assert public.join_by_scoped_passphrase('day','day-member','Full',gen_random_uuid())->>'duplicate'='true';
  perform pg_temp.login(lead_id);
  assert public.join_by_scoped_passphrase('event','event-admin','Lead',gen_random_uuid())->>'joinRole'='admin';
  assert public.list_my_access_spaces()#>>'{events,0,role}'='lead';
  perform pg_temp.login(old_joiner);
  assert public.join_by_passphrase('event','event-guest','Legacy guest',gen_random_uuid())->>'ok'='true';
  assert public.list_my_access_spaces()#>>'{events,0,role}'='viewer';
  assert public.join_by_passphrase('team','team-member','Legacy guest',gen_random_uuid())->>'membershipKind'='member';
  assert public.list_my_access_spaces()#>>'{events,0,role}'='viewer';

  perform pg_temp.login(first_id);
  perform pg_temp.reject('select public.join_by_scoped_passphrase(''admin'',''abcdef'',''First'',gen_random_uuid())','22023');
  perform pg_temp.reject('select public.join_by_scoped_passphrase(''day'',''day-member'','' '',gen_random_uuid())','22023');
  result:=public.join_by_scoped_passphrase('day','day-member','First',day_op,team_slug,'c109-2026','1');
  assert result @> jsonb_build_object('ok',true,'scope','day','eventDay',d1,'joinRole','member',
    'membershipKind','event_guest','duplicate',false,'teamSlug',team_slug,'eventSlug','c109-2026');
  assert public.join_by_scoped_passphrase('day','day-member','First',day_op,team_slug,'c109-2026','1')->>'duplicate'='true';
  perform pg_temp.reject(format('select public.join_by_scoped_passphrase(''day'',''day-member'',''First'',%L,%L,''c109-2026'',''2'')',
    day_op,team_slug),'22023');
  assert public.resolve_clean_route_target(team_slug)=missing;
  assert public.resolve_clean_route_target(team_slug,'c109-2026')->>'scope'='event';
  assert public.resolve_clean_route_target(t::text,ev::text,'1')->>'scope'='day';
  assert public.resolve_clean_route_target(t::text,ev::text,'2')=missing;
  assert public.resolve_clean_route_target(t::text,ev::text,d2::text)=missing;
  assert public.list_my_access_spaces()#>'{events,0}' @> jsonb_build_object('days',jsonb_build_array(d1),'role','runner','taskCount',1);
  assert (select array_agg(id) from public.event_maps where event_id=ev)=array[maps[1]];
  assert (select count(*)>0 and bool_and(event_map_id=maps[1]) from public.event_booths where event_id=ev);
  assert (select array_agg(id) from public.booth_tasks where event_id=ev)=array[tasks[1]];
  assert jsonb_array_length(public.field_snapshot(t,ev)->'tasks')=1;
  assert jsonb_array_length(public.get_event_day_roster(t,ev,d1))>0;
  r:=public.list_field_chat_rooms(t,ev,d1);
  assert jsonb_array_length(r->'rooms')>0 and position(room2::text in r::text)=0;
  perform pg_temp.reject(format('select public.get_event_day_roster(%L,%L,%L)',t,ev,d2));
  perform pg_temp.reject(format('select public.list_field_chat_rooms(%L,%L,%L)',t,ev,d2));
  perform pg_temp.reject(format('select public.field_command(%L,%L,gen_random_uuid(),%L::jsonb)',t,ev,
    add_task||jsonb_build_object('boothId',booths[2])));
  perform pg_temp.login(viewer_id);
  assert public.join_by_scoped_passphrase('day','day-guest','Viewer',gen_random_uuid(),t::text,ev::text,d1::text)->>'ok'='true';
  assert public.list_my_access_spaces()#>>'{events,0,role}'='viewer';
  perform pg_temp.login(legacy_id);
  assert public.join_by_scoped_passphrase('day',upper(code),'Legacy',gen_random_uuid(),team_slug,ev::text,'1')
    @> jsonb_build_object('ok',true,'eventDay',d1,'joinRole','member');
  assert public.join_event_day(code,'Legacy')->>'day'=d1::text;

  reset role;
  assert not exists (select from public.team_members where team_id=t and user_id=outsider);
  assert not exists (select from public.event_members where team_id=t and user_id in (first_id,viewer_id,legacy_id));
  assert not exists (select from private.event_day_members where team_id=t and user_id=full_id);
  assert (select count(*)=3 and bool_and(day=d1 and active and role=case when user_id=viewer_id then 'viewer' else 'runner' end)
    from private.event_day_members where team_id=t and user_id in (first_id,viewer_id,legacy_id));
  assert (select role from private.event_day_participants(t,ev,d1) where user_id=viewer_id)='viewer';
  assert not exists (select from private.access_command_receipts a where user_id in (formal_id,first_id,full_id)
    and (a.result?'passphrase' or a.result::text like '%-member%'));
  update public.team_members set status='revoked' where team_id=t and user_id=formal_id;
  update public.event_members set status='revoked' where team_id=t and event_id=ev and user_id=full_id;
  update private.event_day_members set active=false where team_id=t and event_id=ev and user_id=first_id;
  set local role authenticated;
  perform pg_temp.login(formal_id);
  assert public.join_by_scoped_passphrase('team','team-member','Formal',team_op,team_slug)=unavailable;
  assert public.join_by_scoped_passphrase('team','team-member','Formal',gen_random_uuid())=unavailable;
  assert public.join_by_scoped_passphrase('day',code,'Formal',gen_random_uuid())=unavailable;
  perform pg_temp.login(full_id);
  assert public.join_by_scoped_passphrase('event','event-member','Full',event_op,t::text,'c109-2026')=unavailable;
  assert public.join_by_scoped_passphrase('event','event-member','Full',gen_random_uuid())=unavailable;
  perform pg_temp.login(first_id);
  assert public.join_by_scoped_passphrase('day','day-member','First',day_op,team_slug,'c109-2026','1')=unavailable;
  assert public.join_by_scoped_passphrase('day','day-member','First',gen_random_uuid())=unavailable;
  assert public.join_by_scoped_passphrase('day',code,'First',gen_random_uuid())=unavailable;
  perform pg_temp.login(viewer_id);
  assert public.join_by_scoped_passphrase('day','second-day','Viewer',gen_random_uuid())->>'ok'='true';
  assert public.list_my_access_spaces()#>>'{events,0,role}'='runner';

  perform pg_temp.login(rate_id);
  for i in 1..10 loop
    scope_name:=(array['team','event','day'])[1+(i%3)];
    assert public.join_by_scoped_passphrase(scope_name,'wrong-pass','Rate',gen_random_uuid())=unavailable;
  end loop;
  assert public.join_by_scoped_passphrase('day','day-member','Rate',gen_random_uuid())->>'reason'='rate_limited';
  assert public.join_by_passphrase('team','team-member','Rate',gen_random_uuid())->>'reason'='rate_limited';
  reset role;
  assert (select attempts from private.access_join_attempts where user_id=rate_id)=10;
  update private.access_join_attempts set window_started_at=clock_timestamp()-interval '16 minutes' where user_id=rate_id;
  set local role authenticated;
  assert public.join_by_scoped_passphrase('event','wrong-pass','Rate',gen_random_uuid())=unavailable;
  reset role;
  assert (select attempts from private.access_join_attempts where user_id=rate_id)=1;

  set local role authenticated;
  perform pg_temp.login(owner_id);
  -- When multiple per-role slots exist, ambiguous/cross-slot legacy writes are rejected with PT409
  -- instead of silently disabling sibling role slots created concurrently.
  perform pg_temp.reject(format(
    'select public.save_access_role_settings(%L,%L,5,true,null,''member'',%L)',
    t,ev,gen_random_uuid()),'PT409');
  slots:=public.list_access_passphrase_slots(t,ev)->'slots';
  assert slots#>>'{2,enabled}'='true' and slots#>>'{2,passphrase}'='event-guest'
    and slots#>>'{1,passphrase}'='event-admin';
  -- Disabling the active legacy slot returns that disabled slot (not a still-enabled sibling),
  -- leaves sibling slots untouched, and replays cleanly by operation_id.
  event_op:=gen_random_uuid();
  r:=public.save_access_role_settings(t,ev,5,false,null,'guest',event_op);
  assert r @> '{"enabled":false,"revision":6,"joinRole":"guest","passphrase":null}';
  assert public.save_access_role_settings(t,ev,5,false,null,'guest',event_op)=r;
  slots:=public.list_access_passphrase_slots(t,ev)->'slots';
  assert slots#>>'{2,enabled}'='false' and slots#>>'{1,enabled}'='true' and slots#>>'{1,passphrase}'='event-admin';
  perform public.save_access_settings(t,other,0,true,'other-event','low',gen_random_uuid());
  perform public.set_access_passphrase_slot(t,other,d1,'member',0,true,'other-day',gen_random_uuid());
  perform public.set_access_passphrase_slot(t,other,d2,'guest',0,true,'removed-day',gen_random_uuid());
  perform public.set_event_days(t,other,array[d1],1);
  reset role;
  assert not exists (select from private.access_passphrases where event_id=other and event_day=d2);
  assert (select count(*) from private.access_passphrases where event_id=other)=2;
  perform private.purge_team_event(t,other);
  assert not exists (select from private.access_passphrases where event_id=other);
  assert not exists (select from public.events where id=other);
  assert exists (select from private.access_passphrases where event_id=ev and event_day=d1);
end $$;

select 'v060_d3_passphrases_and_slugs_verified' as verification;
rollback;
