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
    'private.valid_priority_display_style_name(text)',
    'private.valid_priority_display_tiers(jsonb)',
    'private.can_read_team_priority_display_styles(uuid,uuid)',
    'private.can_manage_team_priority_display_styles(uuid,uuid)',
    'private.team_priority_display_styles_bump_revision()',
    'private.team_priority_display_styles_reset_events_before_delete()',
    'private.event_priority_display_style_json(uuid,text,uuid)',
    'private.priority_display_style_json(public.team_priority_display_styles)',
    'public.list_team_priority_display_styles(uuid)',
    'public.upsert_team_priority_display_style(uuid,uuid,text,jsonb,integer)',
    'public.delete_team_priority_display_style(uuid,uuid)',
    'public.update_event_priority_display_style(uuid,uuid,text,uuid)'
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
  assert (select relrowsecurity from pg_class where oid='public.team_priority_display_styles'::regclass);
  assert not has_table_privilege('anon','public.team_priority_display_styles','select');
  foreach sig in array array['private.list_my_access_spaces()','private.list_team_activity_directory(uuid)',
    'public.get_team_profile(uuid)','private.field_edits_snapshot(uuid,uuid)','public.get_field_sync_watermarks(uuid,uuid)',
    'private.list_customer_portal_links(uuid,uuid)','public.customer_portal_snapshot(text,text)',
    'public.customer_portal_intake_snapshot(text,text)'] loop
    select * into strict fn from pg_proc where oid=sig::regprocedure;
    assert fn.prosecdef and 'search_path=""'=any(fn.proconfig),sig;
    assert fn.provolatile=case when sig like '%portal%' then 'v'::"char" else 's'::"char" end,sig;
    assert has_function_privilege('anon',fn.oid,'execute')=(sig like 'public.customer_portal%'),sig;
    assert has_function_privilege('authenticated',fn.oid,'execute'),sig;
    assert not has_function_privilege('service_role',fn.oid,'execute'),sig;
  end loop;
end $$;

-- Exercise all projections under their real entry roles for every preset.
create function pg_temp.check_surfaces(t uuid, ev uuid, owner_id uuid, token text, intake text, expected jsonb)
returns text language plpgsql as $$
declare
  r jsonb;
  watermark text;
begin
  set local role authenticated;
  perform pg_temp.login(owner_id);
  select item into strict r from jsonb_array_elements(public.list_my_access_spaces()->'events') item
    where item->>'id'=ev::text;
  assert r->'priorityDisplayStyle'=expected and r->>'slug'='wave-eight' and r?'teamSlug','spaces';
  select item into strict r from jsonb_array_elements(public.list_team_activity_directory(t)->'events') item
    where item->>'id'=ev::text;
  assert r->'priorityDisplayStyle'=expected and r->>'slug'='wave-eight','directory';
  assert public.field_snapshot(t,ev)->'priorityDisplayStyle'=expected,'field snapshot';
  assert public.list_customer_portal_links(t,ev)->'priorityDisplayStyle'=expected,'manager links';
  watermark:=public.get_field_sync_watermarks(t,ev)->>'field_data_watermark';
  assert length(watermark)=32;
  reset role;
  set local role anon;
  perform pg_temp.login(null);
  if expected->>'preset'='standard' then
    assert not ((public.customer_portal_snapshot(token,'full')->'portal')?'priorityDisplayStyle'),'portal standard parity';
    assert not ((public.customer_portal_snapshot(token,'sparse')->'portal')?'priorityDisplayStyle'),'sparse portal standard parity';
  else
    assert public.customer_portal_snapshot(token,'full')#>'{portal,priorityDisplayStyle}'=expected,'portal';
    assert public.customer_portal_snapshot(token,'sparse')#>'{portal,priorityDisplayStyle}'=expected,'sparse portal';
  end if;
  assert public.customer_portal_intake_snapshot(intake,'style-visitor')->'priorityDisplayStyle'=expected,'intake';
  reset role;
  return watermark;
end $$;

do $$
declare
  owner_id uuid:=gen_random_uuid(); admin_id uuid:=gen_random_uuid(); member_id uuid:=gen_random_uuid();
  lead_id uuid:=gen_random_uuid(); guest_id uuid:=gen_random_uuid(); day_id uuid:=gen_random_uuid();
  stranger uuid:=gen_random_uuid(); revoked uuid:=gen_random_uuid(); former uuid:=gen_random_uuid();
  t uuid:=gen_random_uuid(); t2 uuid:=gen_random_uuid(); ev uuid:=gen_random_uuid();
  d date:=current_date+20;
  actor uuid; sid uuid; another uuid; foreign_id uuid;
  tiers constant jsonb:='{
    "must":{"label":"Now","tone":"danger"},"high":{"label":"Soon","tone":"warn"},
    "normal":{"label":"Normal","tone":"neutral"},"low":{"label":"Later","tone":"info"},
    "casual":{"label":"Maybe","tone":"muted"}}';
  revised jsonb:='{"must":{"label":"S","tone":"accent"},"high":{"label":"A","tone":"pine"},
    "normal":{"label":"B","tone":"sky"},"low":{"label":"C","tone":"terracotta"},"casual":{"label":"D","tone":"indigo"}}';
  standard constant jsonb:='{"preset":"standard","styleId":null,"styleName":null,"tiers":null}';
  bad jsonb; expected jsonb; r jsonb; style jsonb;
  name_text text; preset text; token text; intake text; previous text; latest text;
begin
  insert into auth.users(id,is_anonymous) select id,false from unnest(array[
    owner_id,admin_id,member_id,lead_id,guest_id,day_id,stranger,revoked,former]) id;
  insert into public.teams(id,name,created_by) values(t,'Display Team',owner_id),(t2,'Other Team',owner_id);
  insert into public.team_members(team_id,user_id,role,membership_kind,status,display_name) values
    (t,owner_id,'owner','member','active','Owner'),(t,admin_id,'admin','member','active','Admin'),
    (t,member_id,'member','member','active','Runner'),(t,lead_id,'member','member','active','Lead'),
    (t,guest_id,'member','event_guest','active','Guest'),(t,day_id,'member','event_guest','active','Day'),
    (t,revoked,'member','member','revoked','Revoked'),(t,former,'member','event_guest','active','Former'),
    (t2,owner_id,'owner','member','active','Owner');
  insert into public.events(team_id,id,name,membership_mode,slug) values(t,ev,'Priority test','selected','wave-eight');
  insert into public.event_days(team_id,event_id,day,open_time,close_time) values(t,ev,d,'10:00','16:00');
  insert into public.event_members(team_id,event_id,user_id,role,status) values
    (t,ev,owner_id,'owner','active'),(t,ev,lead_id,'lead','active'),(t,ev,member_id,'runner','active'),
    (t,ev,guest_id,'viewer','active'),(t,ev,former,'viewer','revoked');
  insert into private.event_day_members(team_id,event_id,user_id,day,active,role) values
    (t,ev,day_id,d,true,'viewer'),(t,ev,former,d,false,'runner');

  set local role authenticated;
  perform pg_temp.login(owner_id);
  assert public.list_team_priority_display_styles(t)=jsonb_build_object('teamId',t,'canManage',true,'styles','[]'::jsonb);
  token:=public.create_customer_portal_link(t,ev,gen_random_uuid(),null,'Customer','editable')->>'token';
  intake:=public.create_customer_portal_intake_link(t,ev,gen_random_uuid(),jsonb_build_object(
    'label','Style intake','accessMode','editable','childExpiryMode','follow_mother','childExpiryOffsetDays',0,
    'expiresAt',to_char((now()+interval '10 days') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')))->>'token';
  assert token is not null and intake is not null;
  foreach name_text in array array['','   ',repeat('a',41),E'bad\nname'] loop
    perform pg_temp.reject(format('select public.upsert_team_priority_display_style(%L,null,%L,%L)',t,name_text,tiers),'22023');
  end loop;
  foreach bad in array array[
    null::jsonb,'[]'::jsonb,'null'::jsonb,tiers-'must',tiers||'{"other":{}}'::jsonb,
    tiers||'{"low":null}',tiers||'{"low":[]}',tiers||'{"low":{"tone":"warn"}}',
    tiers||'{"low":{"label":"X","tone":"warn","other":1}}',tiers||'{"low":{"label":1,"tone":"warn"}}',
    tiers||'{"low":{"label":"X","tone":false}}',tiers||'{"low":{"label":"","tone":"info"}}',
    tiers||'{"low":{"label":"   ","tone":"info"}}',tiers||'{"low":{"label":"123456789","tone":"info"}}',
    tiers||'{"low":{"label":"A","tone":"unknown"}}',jsonb_set(tiers,'{low,label}',to_jsonb(E'A\nB'::text))
  ] loop
    perform pg_temp.reject(format('select public.upsert_team_priority_display_style(%L,null,''Invalid'',%L)',t,bad),'22023');
  end loop;
  perform pg_temp.reject(format('select public.upsert_team_priority_display_style(%L,null,''New'',%L,1)',t,tiers),'22023');
  style:=public.upsert_team_priority_display_style(t,null,'  First  ',jsonb_set(tiers,'{must,label}','"  Now  "'),0);
  sid:=(style->>'id')::uuid;
  assert style @> jsonb_build_object('teamId',t,'name','First','tiers',tiers,'sortOrder',0,'revision',1)
    and style ?& array['createdAt','updatedAt'];
  foreign_id:=(public.upsert_team_priority_display_style(t2,null,'Elsewhere',tiers)->>'id')::uuid;
  perform pg_temp.login(admin_id);
  assert public.list_team_priority_display_styles(t)->>'canManage'='true';
  -- Direct DML obeys both the private-validator contract and the caller's RLS.
  insert into public.team_priority_display_styles(team_id,name,tiers) values(t,'Direct',tiers) returning id into another;
  update public.team_priority_display_styles set name='Renamed' where id=another;
  assert found;
  perform pg_temp.reject(format('update public.team_priority_display_styles set name='' '' where id=%L',another),'23514');
  perform pg_temp.reject(format('update public.team_priority_display_styles set tiers=%L where id=%L',tiers-'high',another),'23514');
  delete from public.team_priority_display_styles where id=another;
  assert found;
  another:=(public.upsert_team_priority_display_style(t,null,'Second',tiers)->>'id')::uuid;
  r:=public.list_team_priority_display_styles(t);
  assert r#>'{styles,0}'=style and r#>>'{styles,1,id}'=another::text and r#>>'{styles,1,sortOrder}'='1';
  assert (select count(*) from public.team_priority_display_styles where team_id in (t,t2))=2;
  assert public.upsert_team_priority_display_style(t,sid,'Updated',tiers,1)->>'revision'='2';
  perform pg_temp.reject(format('select public.upsert_team_priority_display_style(%L,%L,''Stale'',%L,1)',t,sid,tiers),'PT409');
  perform pg_temp.reject(format('select public.upsert_team_priority_display_style(%L,%L,''Cross'',%L)',t,foreign_id,tiers),'22023');
  perform pg_temp.reject(format('select public.delete_team_priority_display_style(%L,%L)',t,foreign_id),'22023');
  perform pg_temp.reject(format('select public.update_event_priority_display_style(%L,%L,''other'')',t,ev),'22023');
  perform pg_temp.reject(format('select public.update_event_priority_display_style(%L,%L,''custom'')',t,ev),'22023');
  perform pg_temp.reject(format('select public.update_event_priority_display_style(%L,%L,''stars'',%L)',t,ev,sid),'22023');
  perform pg_temp.reject(format('select public.update_event_priority_display_style(%L,%L,''custom'',%L)',t,ev,foreign_id),'22023');
  reset role;
  assert private.event_priority_display_style_json(t,'custom',foreign_id)=standard;
  assert private.event_priority_display_style_json(t,'invalid',null)=standard;
  assert (select created_by from public.team_priority_display_styles where id=sid)=owner_id;
  begin
    update public.events set priority_display_preset='custom',priority_display_style_id=foreign_id where id=ev;
    raise exception 'Cross-team FK missing.';
  exception when foreign_key_violation then null; end;
  begin
    update public.events set priority_display_preset='custom' where id=ev;
    raise exception 'Preset consistency check missing.';
  exception when check_violation then null; end;
  begin
    update public.team_priority_display_styles set tiers=team_priority_display_styles.tiers-'must' where id=sid;
    raise exception 'Tier constraint missing.';
  exception when check_violation then null; end;

  foreach actor in array array[member_id,lead_id,guest_id,day_id,stranger,revoked,former,null] loop
    if actor is null then set local role anon; else set local role authenticated; end if;
    perform pg_temp.login(actor);
    if actor in (member_id,lead_id,guest_id,day_id) then
      r:=public.list_team_priority_display_styles(t);
      assert r->>'canManage'='false' and jsonb_array_length(r->'styles')=2;
      assert (select count(*) from public.team_priority_display_styles where team_id=t)=2;
    else
      perform pg_temp.reject(format('select public.list_team_priority_display_styles(%L)',t));
      if actor is null then
        perform pg_temp.reject('select * from public.team_priority_display_styles');
      else
        assert not exists (select from public.team_priority_display_styles where team_id=t);
      end if;
    end if;
    perform pg_temp.reject(format('select public.upsert_team_priority_display_style(%L,null,''No'',%L)',t,tiers));
    perform pg_temp.reject(format('select public.upsert_team_priority_display_style(%L,%L,''No'',%L,2)',t,sid,tiers));
    perform pg_temp.reject(format('select public.delete_team_priority_display_style(%L,%L)',t,sid));
    if actor is distinct from lead_id then
      perform pg_temp.reject(format('select public.update_event_priority_display_style(%L,%L,''stars'')',t,ev));
    end if;
    perform pg_temp.reject(format('insert into public.team_priority_display_styles(team_id,name,tiers) values(%L,''No'',%L)',t,tiers));
    if actor is not null then
      update public.team_priority_display_styles set name='Forbidden' where id=sid;
      assert not found;
      delete from public.team_priority_display_styles where id=sid;
      assert not found;
    end if;
    reset role;
  end loop;
  set local role authenticated;
  perform pg_temp.login(owner_id,true);
  assert not exists (select from public.team_priority_display_styles where team_id=t);
  perform pg_temp.reject(format('select public.list_team_priority_display_styles(%L)',t));
  perform pg_temp.reject(format('select public.delete_team_priority_display_style(%L,%L)',t,sid));
  reset role;

  previous:=pg_temp.check_surfaces(t,ev,owner_id,token,intake,standard);
  foreach preset in array array['stars','numeric_asc','numeric_desc','custom'] loop
    set local role authenticated;
    perform pg_temp.login(case preset when 'stars' then admin_id when 'numeric_asc' then owner_id else lead_id end);
    if preset='custom' then
      expected:=jsonb_build_object('preset',preset,'styleId',sid,'styleName','Updated','tiers',tiers);
      r:=public.update_event_priority_display_style(t,ev,preset,sid);
    else
      expected:=standard||jsonb_build_object('preset',preset);
      r:=public.update_event_priority_display_style(t,ev,preset);
    end if;
    assert r=jsonb_build_object('teamId',t,'eventId',ev,'priorityDisplayStyle',expected);
    reset role;
    latest:=pg_temp.check_surfaces(t,ev,owner_id,token,intake,expected);
    assert latest<>previous,preset;
    previous:=latest;
  end loop;

  set local role authenticated;
  perform pg_temp.login(owner_id);
  assert public.upsert_team_priority_display_style(t,sid,'Revised',revised,2)->>'revision'='3';
  reset role;
  expected:=expected||jsonb_build_object('styleName','Revised','tiers',revised);
  latest:=pg_temp.check_surfaces(t,ev,owner_id,token,intake,expected);
  assert latest<>previous,'Style revision did not invalidate field data';
  set local role authenticated;
  perform pg_temp.login(day_id);
  assert public.field_snapshot(t,ev)->'priorityDisplayStyle'=expected;
  assert public.list_my_access_spaces()#>>'{events,0,role}'='viewer';
  perform pg_temp.login(admin_id);
  assert public.delete_team_priority_display_style(t,sid)=jsonb_build_object('deletedId',sid,'resetEventCount',1);
  reset role;
  assert pg_temp.check_surfaces(t,ev,owner_id,token,intake,standard)<>latest;

  -- Direct RLS-authorized UPDATE must also increment revision and invalidate field sync watermarks.
  set local role authenticated;
  perform pg_temp.login(owner_id);
  perform public.update_event_priority_display_style(t,ev,'custom',another);
  previous:=public.get_field_sync_watermarks(t,ev)->>'field_data_watermark';
  update public.team_priority_display_styles set tiers=revised where id=another;
  assert found;
  assert (select revision from public.team_priority_display_styles where id=another)=2;
  latest:=public.get_field_sync_watermarks(t,ev)->>'field_data_watermark';
  assert latest<>previous,'Direct UPDATE did not invalidate field data watermark';
  -- Normalized (NFKC + trim + case-folded) label collisions across tiers are rejected.
  bad:=jsonb_set(revised,'{normal,label}','"ａ"');
  perform pg_temp.reject(format('select public.upsert_team_priority_display_style(%L,null,''Collide'',%L)',t,bad),'22023');
  perform pg_temp.reject(format('update public.team_priority_display_styles set tiers=%L where id=%L',bad,another),'23514');
  -- A direct, RLS-authorized DELETE must reset the preset before the FK fires.
  delete from public.team_priority_display_styles where id=another;
  assert found;
  reset role;
  assert (select priority_display_preset='standard' and priority_display_style_id is null from public.events where id=ev);
  perform pg_temp.check_surfaces(t,ev,owner_id,token,intake,standard);
  assert exists (select from public.team_priority_display_styles where id=foreign_id);

  insert into public.team_priority_display_styles(team_id,name,tiers,sort_order)
    select t,'Limit '||n,style->'tiers',n from generate_series(0,29) n;
  set local role authenticated;
  perform pg_temp.login(owner_id);
  perform pg_temp.reject(format('select public.upsert_team_priority_display_style(%L,null,''Too many'',%L)',t,tiers),'23514');
  reset role;
end $$;

select 'v060_priority_display_styles_verified' as verification;
rollback;
