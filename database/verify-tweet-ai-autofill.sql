begin;
set local statement_timeout='90s';
set local lock_timeout='5s';

create function pg_temp.check_ai(ok boolean,label text) returns void language plpgsql as $$
begin
  if ok is not true then raise exception 'Tweet AI verification failed: %',label; end if;
end $$;

create function pg_temp.expect_ai(stmt text,expected text,msg text default null) returns void language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    if sqlstate=expected and (msg is null or msg=sqlerrm) then return; end if;
    raise exception 'Expected % (%), received % (%) for %',expected,msg,sqlstate,sqlerrm,stmt;
  end;
  raise exception 'Expected % for %',expected,stmt;
end $$;

create function pg_temp.actor_ai(u uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',coalesce(u::text,''),true);
  perform set_config('request.jwt.claims',case when u is null then '{"role":"anon"}'
    else jsonb_build_object('sub',u,'role','authenticated','is_anonymous',false)::text end,true);
end $$;

do $$
declare
  tbl text; who text; rel regclass; r record; allowed text[]; stmt text; sig regprocedure;
  services regprocedure[]:=array[
    'public.tweet_ai_upsert_team_quota(uuid,boolean,text[],boolean,integer)'::regprocedure,
    'public.tweet_ai_resolve_context(text,uuid,uuid,uuid,text)'::regprocedure,
    'public.tweet_ai_get_scrape_cache(text)'::regprocedure,
    'public.tweet_ai_put_scrape_cache(text,text,jsonb,integer)'::regprocedure,
    'public.tweet_ai_get_parse_cache(uuid,uuid,text,text,boolean,boolean,boolean,text)'::regprocedure,
    'public.tweet_ai_reserve_quota(text,uuid,uuid,uuid,text,text,boolean)'::regprocedure,
    'public.tweet_ai_finalize_quota(uuid,text,boolean,boolean,jsonb,integer,text)'::regprocedure,
    'public.tweet_ai_refund_quota(uuid)'::regprocedure,
    'public.tweet_ai_match_booth(uuid,uuid,uuid,date,text,text,uuid)'::regprocedure,
    'public.portal_catalog_image_prepare_upload(text,text,integer,uuid,uuid)'::regprocedure];
  policy jsonb:=private.customer_portal_default_field_policy(); bad jsonb;
  core text[]:=array['allowAdd','allowRemove','referenceUnitPriceMinor','maxUnitPriceMinor','priority','note'];
begin
  foreach tbl in array array['team_ai_quotas','tweet_ai_scrape_cache','tweet_ai_parse_cache','tweet_ai_usage_events'] loop
    rel:=('private.'||tbl)::regclass;
    perform pg_temp.check_ai((select relrowsecurity from pg_class where oid=rel) and exists(select from pg_policies
      where (schemaname,tablename,policyname,cmd)=('private',tbl,'deny_clients','ALL') and qual='false' and with_check='false'
        and roles=array['anon','authenticated']::name[]),tbl||' RLS');
    foreach who in array array['anon','authenticated','service_role'] loop
      perform pg_temp.check_ai(not has_table_privilege(who,rel,'select,insert,update,delete,truncate,references,trigger')
        and not has_any_column_privilege(who,rel,'select,insert,update,references')
        and not exists(select from pg_class c,aclexplode(c.relacl) a where c.oid=rel
          and a.grantee in (0,who::regrole::oid)),tbl||' direct ACL '||who);
    end loop;
  end loop;
  for r in select p.*,n.nspname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','private') and (starts_with(p.proname,'tweet_ai_') or p.oid=any(services)
      or p.proname in ('customer_portal_metadata_target','customer_portal_check_catalog_upload_scope',
        'customer_portal_reserve_image_upload','customer_portal_apply_booth_metadata_fill','customer_portal_metadata_changes',
        'customer_portal_fill_booth_metadata'))
  loop
    allowed:=case when r.oid=any(services) then array['service_role'] when r.proname='customer_portal_fill_booth_metadata'
      then array['anon','authenticated'] else array[]::text[] end;
    perform pg_temp.check_ai(r.prosecdef=(r.nspname='public') and r.proconfig=array['search_path=""']
      and not exists(select from aclexplode(coalesce(r.proacl,acldefault('f',r.proowner))) a
        where a.grantee<>r.proowner and (a.grantee=0 or a.is_grantable
          or not exists(select from pg_roles where oid=a.grantee and rolname=any(allowed)))),r.proname||' function configuration');
    foreach who in array array['anon','authenticated','service_role'] loop
      perform pg_temp.check_ai(has_function_privilege(who,r.oid,'execute')=(who=any(allowed)),r.proname||' '||who);
    end loop;
  end loop;
  foreach sig in array services loop
    select format('select public.%I(%s)',p.proname,string_agg('null::'||t::regtype::text,',' order by ord))
      into stmt from pg_proc p,unnest(p.proargtypes) with ordinality args(t,ord) where p.oid=sig group by p.proname;
    foreach who in array array['anon','authenticated'] loop
      execute format('set local role %I',who);
      perform pg_temp.expect_ai(stmt,'42501','permission denied for function '||(select proname from pg_proc where oid=sig));
      reset role;
    end loop;
  end loop;
  perform pg_temp.check_ai(not exists(select from pg_proc where pronamespace='private'::regnamespace and prosrc like '%storage.objects%'),
    'media abstraction');
  perform pg_temp.check_ai(policy ?& core and policy-core='{}'::jsonb and private.customer_portal_valid_field_policy(policy)
    and private.customer_portal_valid_field_policy(policy||'{"allowedAiModels":[]}')
    and private.customer_portal_valid_field_policy(policy||'{"aiAutofillEnabled":false,"allowedAiModels":["kimi","openai"],"allowAiVision":true,"allowCatalogImageUpload":false}'),
    'six default fields and optional AI policy');
  foreach bad in array array['{"aiAutofillEnabled":"true"}'::jsonb,'{"allowAiVision":null}','{"allowCatalogImageUpload":"false"}',
    '{"allowedAiModels":["agnes","agnes"]}','{"allowedAiModels":["bad"]}','{"allowedAiModels":[null]}','{"allowedAiModels":[true]}',
    '{"allowedAiModels":"kimi"}','{"allowedAiModels":null}','{"unknownAiField":false}'] loop
    perform pg_temp.check_ai(not private.customer_portal_valid_field_policy(policy||bad),'rejected policy '||bad::text);
  end loop;
  perform pg_temp.check_ai(private.tweet_ai_valid_models('{}') and not private.tweet_ai_valid_models(null)
    and not private.tweet_ai_valid_models(array[['kimi','openai']]) and not private.tweet_ai_valid_models(array[null,'kimi'])
    and not private.tweet_ai_valid_models(array['kimi','kimi']) and not private.tweet_ai_valid_models(array['other']),
    'one-dimensional distinct model list');
end $$;

create temp table ai_seed on commit drop as select gen_random_uuid() team,gen_random_uuid() ev,gen_random_uuid() owner_id,
  gen_random_uuid() other_team,gen_random_uuid() other_ev,gen_random_uuid() runner,gen_random_uuid() excluded,
  gen_random_uuid() hall,date '2099-12-02' as day,null::text token,null::text other_token,null::uuid link,
  null::uuid single_booth,null::uuid half_a,null::uuid half_b;

do $$
declare s ai_seed; template uuid:=gen_random_uuid(); venue uuid:=gen_random_uuid(); m uuid; reply jsonb;
  mapfile jsonb:='{"format":"stallrun.map-template.v1","name":"AI test","numbering":{"format":"hyphenated","numberWidth":2},
    "cells":[{"id":"single","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}},
    {"id":"joined","prefix":"シ","number":1,"split":"double","splitDirection":"vertical","geometry":{"x":0.4,"y":0.1,"width":0.1,"height":0.1}},
    {"id":"latin","prefix":"A","number":2,"split":"double","splitDirection":"vertical","geometry":{"x":0.7,"y":0.1,"width":0.1,"height":0.1}}]}';
begin
  select * into strict s from ai_seed;
  insert into auth.users(id) values(s.owner_id),(s.runner),(s.excluded);
  insert into public.teams(id,name,created_by) values(s.team,'AI fixture',s.owner_id),(s.other_team,'Second AI fixture',s.excluded);
  insert into public.team_members(team_id,user_id,role,display_name) values(s.team,s.owner_id,'owner','Owner'),
    (s.team,s.runner,'member','Day member'),(s.team,s.excluded,'member','Excluded'),(s.other_team,s.excluded,'owner','Other owner');
  insert into public.events(team_id,id,name,membership_mode) values(s.team,s.ev,'AI event','selected'),(s.other_team,s.other_ev,'Other event','legacy');
  insert into public.event_members(team_id,event_id,user_id,role) values(s.team,s.ev,s.owner_id,'lead');
  perform pg_temp.actor_ai(s.owner_id);
  insert into public.venues(team_id,id,name) values(s.team,venue,'Venue');
  insert into public.halls(team_id,id,venue_id,name) values(s.team,s.hall,venue,'Hall');
  perform public.set_event_days(s.team,s.ev,array[s.day,s.day+1],0);
  perform public.save_map_draft(s.team,null,template,0,mapfile,jsonb_build_object('venueId',venue,'venueName','Venue',
    'hallId',s.hall,'hallName','Hall'),null,gen_random_uuid());
  m:=(public.apply_activity_map_for_day(s.team,s.ev,s.hall,template,1,0,gen_random_uuid(),s.day)->>'published_map_id')::uuid;
  template:=gen_random_uuid();
  -- A09ab exists only on day two. A01 remains ambiguous across both days.
  mapfile:=jsonb_set(mapfile,'{cells,2,number}','9');
  perform public.save_map_draft(s.team,null,template,0,jsonb_set(mapfile,'{numbering,format}','"compact"'),
    jsonb_build_object('venueId',venue,'venueName','Venue','hallId',s.hall,'hallName','Hall'),null,gen_random_uuid());
  perform public.apply_activity_map_for_day(s.team,s.ev,s.hall,template,1,0,gen_random_uuid(),s.day+1);
  insert into private.event_day_members(team_id,event_id,user_id,day) values(s.team,s.ev,s.runner,s.day);
  reply:=public.create_customer_portal_link(s.team,s.ev,gen_random_uuid(),null,'Customer A','editable');
  update ai_seed set token=reply->>'token',link=(reply#>>'{link,linkId}')::uuid,
    other_token=public.create_customer_portal_link(s.team,s.ev,gen_random_uuid(),null,'Customer B','editable')->>'token',
    single_booth=(select id from public.event_booths where event_map_id=m and normalized_booth_code='A-01'),
    half_a=(select id from public.event_booths where event_map_id=m and normalized_booth_code='シ-01a'),
    half_b=(select id from public.event_booths where event_map_id=m and normalized_booth_code='シ-01b');
  perform pg_temp.actor_ai(null);
end $$;

create function pg_temp.check_context(kind text,actor uuid,t uuid,e uuid,token text,denial text) returns void language plpgsql as $$
declare args text:=format('%L,%L,%L,%L,%L',kind,actor,t,e,token); ctx jsonb;
begin
  if denial='unauthorized' then
    perform pg_temp.expect_ai('select public.tweet_ai_resolve_context('||args||')','42501');
  else
    ctx:=public.tweet_ai_resolve_context(kind,actor,t,e,token);
    perform pg_temp.check_ai(ctx->>'denyReason'=denial and ctx->'canUseAi'='false'::jsonb,kind||' '||denial);
  end if;
  perform pg_temp.expect_ai('select public.tweet_ai_reserve_quota('||args||',''agnes'',false)','42501');
end $$;

do $$
declare s ai_seed; ctx jsonb; reason text; r jsonb; defaults jsonb:=private.customer_portal_default_field_policy();
  task_id uuid:=gen_random_uuid();
begin
  select * into strict s from ai_seed;
  set local role service_role;
  perform pg_temp.check_ai(auth.uid() is null,'service has no user claim');
  ctx:=public.tweet_ai_resolve_context('member',s.runner,s.team,s.ev);
  perform pg_temp.check_ai(ctx->'days'=to_jsonb(array[s.day]) and jsonb_array_length(ctx->'halls')=1
    and ctx#>'{halls,0,prefixes}'='["A","シ"]' and ctx#>>'{halls,0,id}'=s.hall::text
    and ctx#>>'{halls,0,venueName}'='Venue' and ctx#>>'{halls,0,numbering,format}'='hyphenated'
    and ctx#>'{halls,0,numbering,numberWidth}'='2' and ctx->'canUseAi'='true' and ctx->'allowCatalogImageUpload'='true'
    and ctx->'quota' @> '{"monthlyLimit":500,"usedCalls":0,"remainingCalls":500,"hourlyLimit":60,"hourlyUsed":0,"totalLimit":null,"totalUsed":null}',
    'active day-member scope and defaults');
  ctx:=public.tweet_ai_resolve_context('customer_portal',p_portal_token=>s.token);
  perform pg_temp.check_ai(ctx->'days'=to_jsonb(array[s.day,s.day+1]) and jsonb_array_length(ctx->'halls')=2
    and ctx->>'portalLinkId'=s.link::text and ctx->'allowedModels'='["agnes","gemini","openai","kimi"]'
    and ctx->'quota' @> '{"hourlyLimit":15,"totalLimit":60,"totalUsed":0}', 'portal scope and defaults');
  perform pg_temp.check_context('member',s.owner_id,s.other_team,s.other_ev,null,'unauthorized');
  perform pg_temp.check_context('member',s.excluded,s.team,s.ev,null,'unauthorized');
  perform pg_temp.check_context('customer_portal',null,s.other_team,s.other_ev,s.token,'unauthorized');
  perform pg_temp.check_context('customer_portal',null,null,null,repeat('0',64),'unauthorized');
  perform pg_temp.expect_ai('select public.tweet_ai_resolve_context(null)','22023');
  perform pg_temp.expect_ai('select public.tweet_ai_resolve_context(''member'')','22023');
  perform pg_temp.expect_ai(format('select public.tweet_ai_resolve_context(''customer_portal'',%L,null,null,%L)',s.runner,s.token),'22023');
  perform pg_temp.expect_ai('select public.tweet_ai_upsert_team_quota(gen_random_uuid())','23503');
  perform pg_temp.expect_ai(format('select public.tweet_ai_upsert_team_quota(%L,true,array[''kimi'',''kimi''])',s.team),'22023');
  perform pg_temp.expect_ai(format('select public.tweet_ai_upsert_team_quota(%L,p_monthly_call_limit=>-1)',s.team),'22023');
  reset role;
  foreach reason in array array['revoked','expired','read_only','cutoff_locked','realtime_import_disabled','allow_add_disabled',
    'ai_disabled_for_link','no_models_allowed','team_ai_disabled','event_closed','event_finalized'] loop
    begin
      case reason
        when 'revoked' then update private.customer_portal_links set revoked_at=now(),revoked_by=s.owner_id,token_ciphertext=null where id=s.link;
        when 'expired' then update private.customer_portal_links set expires_at=now()-interval '1 second' where id=s.link;
        when 'read_only' then update private.customer_portal_links set access_mode='read_only',cutoff_locked=true where id=s.link;
        when 'cutoff_locked' then update private.customer_portal_links set cutoff_locked=true where id=s.link;
        when 'realtime_import_disabled' then
          update public.events set status='active' where id=s.ev;
          update private.customer_portal_links set allow_realtime_import_override=false where id=s.link;
        when 'allow_add_disabled' then update private.customer_portal_links set field_policy_override=defaults||'{"allowAdd":false}' where id=s.link;
        when 'ai_disabled_for_link' then update private.customer_portal_links set field_policy_override=defaults||'{"aiAutofillEnabled":false}' where id=s.link;
        when 'no_models_allowed' then update private.customer_portal_links set field_policy_override=defaults||'{"allowedAiModels":[]}' where id=s.link;
        when 'team_ai_disabled' then perform public.tweet_ai_upsert_team_quota(s.team,false);
        when 'event_closed' then update public.events set status='closed' where id=s.ev;
        when 'event_finalized' then
          -- Reproduce a historical finalized settlement with the same legacy creation guard as the portal fixture.
          perform public.customer_portal_add_demand(s.token,gen_random_uuid(),jsonb_build_object('boothId',s.single_booth,
            'items',jsonb_build_array(jsonb_build_object('taskId',task_id,'name','Book','quantity',1))));
          insert into public.purchase_records(team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,result_status,recorded_by)
            select s.team,s.ev,t.id,t.source_request_id,1,100,'purchased',s.owner_id from public.booth_tasks t where t.id=task_id;
          perform pg_temp.actor_ai(s.owner_id);
          alter table public.settlement_versions disable trigger field_legacy_settlement_creation_guard;
          perform public.field_command(s.team,s.ev,gen_random_uuid(),jsonb_build_object('type','finalize',
            'expectedRevision',public.field_settlement_report(s.team,s.ev)->>'revision'));
          alter table public.settlement_versions enable trigger field_legacy_settlement_creation_guard;
          perform pg_temp.actor_ai(null);
      end case;
      perform pg_temp.check_context('customer_portal',null,null,null,s.token,
        case when reason in ('revoked','expired') then 'unauthorized' else reason end);
      if reason in ('cutoff_locked','realtime_import_disabled','event_closed','event_finalized') then
        perform pg_temp.expect_ai(format('select public.customer_portal_fill_booth_metadata(%L,gen_random_uuid(),%L)',
          s.token,jsonb_build_object('boothId',s.single_booth,'boothName','Circle')),'23514',case reason
          when 'cutoff_locked' then 'This share link is cutoff locked.'
          when 'realtime_import_disabled' then 'Realtime import is disabled while the event is active.'
          when 'event_closed' then 'This activity is closed.'
          when 'event_finalized' then 'This activity has been finalized.' end);
      end if;
      if reason in ('team_ai_disabled','event_closed','event_finalized') then
        perform pg_temp.check_context('member',s.owner_id,s.team,s.ev,null,reason);
      end if;
      raise sqlstate 'ZX001';
    exception when sqlstate 'ZX001' then null; end;
  end loop;
  r:=public.tweet_ai_upsert_team_quota(s.team,null,array['kimi','openai','agnes'],false);
  perform pg_temp.check_ai(r->'allowedModels'='["agnes","openai","kimi"]','canonical quota order');
  update private.customer_portal_links set field_policy_override=defaults||'{"allowedAiModels":["kimi","gemini","agnes"],"allowCatalogImageUpload":false}' where id=s.link;
  ctx:=public.tweet_ai_resolve_context('customer_portal',p_portal_token=>s.token);
  perform pg_temp.check_ai(ctx->'allowedModels'='["agnes","kimi"]' and ctx->'allowVision'='false'
    and ctx->'allowCatalogImageUpload'='false' and ctx->'canUseAi'='true','effective team/link intersection');
  perform pg_temp.expect_ai(format('select public.tweet_ai_reserve_quota(''customer_portal'',null,null,null,%L,''openai'')',s.token),'42501');
  perform pg_temp.expect_ai(format('select public.tweet_ai_reserve_quota(''customer_portal'',null,null,null,%L,''kimi'',true)',s.token),'42501');
  update private.customer_portal_links set field_policy_override=null where id=s.link;
  perform public.tweet_ai_upsert_team_quota(s.team,true,array['agnes','gemini','openai','kimi'],true);
end $$;

create function pg_temp.reserve_ai(s ai_seed,portal boolean) returns jsonb language sql as $$
  select public.tweet_ai_reserve_quota(case when portal then 'customer_portal' else 'member' end,
    case when not portal then s.owner_id end,s.team,s.ev,case when portal then s.token end,'agnes',false);
$$;

savepoint quota_scenarios;
do $$
declare s ai_seed; a jsonb; b jsonb; result jsonb; reservation uuid; n integer;
  key text:=(floor(random()*1e15)::bigint)::text;
  ym text:=to_char(clock_timestamp() at time zone 'Asia/Tokyo','YYYY-MM');
  note_flag boolean; image_flag boolean; ctx jsonb;
  member_hash text; full_hash text; used_before integer;
begin
  select * into strict s from ai_seed;
  perform public.tweet_ai_upsert_team_quota(s.team,p_monthly_call_limit=>2);
  a:=pg_temp.reserve_ai(s,false);
  b:=pg_temp.reserve_ai(s,true);
  perform pg_temp.check_ai(a @> '{"usedCalls":1,"remainingCalls":1,"hourlyUsed":1,"totalUsed":null}'
    and b @> '{"usedCalls":2,"remainingCalls":0,"hourlyUsed":1,"totalUsed":1}' and b->>'usageYm'=ym,'shared monthly limit');
  perform pg_temp.expect_ai('select pg_temp.reserve_ai(s,false) from ai_seed s','23514','Team monthly AI quota exceeded.');
  reservation:=(b->>'reservationId')::uuid;
  result:=public.tweet_ai_refund_quota(reservation);
  perform pg_temp.check_ai(result @> '{"status":"refunded","refunded":true,"usedCalls":1,"remainingCalls":1}'
    and public.tweet_ai_refund_quota(reservation) @> '{"refunded":false,"usedCalls":1}', 'refund once');
  perform pg_temp.expect_ai(format('select public.tweet_ai_finalize_quota(%L)',reservation),'40001','AI quota reservation expired or already closed.');
  ctx:=public.tweet_ai_resolve_context('customer_portal',p_portal_token=>s.token);
  perform pg_temp.check_ai(ctx->'quota' @> '{"hourlyUsed":0,"totalUsed":0}', 'refunded portal call releases both rate limits');
  b:=pg_temp.reserve_ai(s,true);
  update private.team_ai_quotas set usage_ym='2000-01' where team_id=s.team;
  update private.tweet_ai_usage_events set usage_ym='2000-01' where id=(b->>'reservationId')::uuid;
  ctx:=public.tweet_ai_resolve_context('member',s.owner_id,s.team,s.ev);
  perform pg_temp.check_ai(ctx#>'{quota,usedCalls}'='0' and ctx#>>'{quota,usageYm}'=ym,'effective month rollover');
  result:=pg_temp.reserve_ai(s,false);
  perform pg_temp.check_ai(result->>'usageYm'=ym and result->'usedCalls'='1'
    and public.tweet_ai_refund_quota((b->>'reservationId')::uuid)->'usedCalls'='1','month rollover and old refund');
  update private.team_ai_quotas set usage_ym='2000-01' where team_id=s.team;
  result:=public.tweet_ai_upsert_team_quota(s.team,p_monthly_call_limit=>500);
  perform pg_temp.check_ai(result->'usedCalls'='0' and result->>'usageYm'=ym,'configuration update rolls usage month');

  result:=public.tweet_ai_put_scrape_cache(key,'syndication','{"text":"one"}');
  perform pg_temp.check_ai(result->>'tweetStatusId'=key and public.tweet_ai_get_scrape_cache(key) @> '{"sourceTier":"syndication","payload":{"text":"one"}}',
    'scrape cache hit');
  perform public.tweet_ai_put_scrape_cache(key,'fxtwitter','{"text":"two"}',60);
  perform pg_temp.check_ai(public.tweet_ai_get_scrape_cache(key)#>>'{payload,text}'='two','scrape replacement');
  update private.tweet_ai_scrape_cache set expires_at=clock_timestamp() where tweet_status_id=key;
  perform pg_temp.check_ai(public.tweet_ai_get_scrape_cache(key) is null,'expired scrape');
  perform public.tweet_ai_put_scrape_cache(key||'1','syndication','{}');
  perform pg_temp.check_ai(not exists(select from private.tweet_ai_scrape_cache where tweet_status_id=key),'write evicts expired scrape');
  perform pg_temp.expect_ai('select public.tweet_ai_get_scrape_cache(null)','22023');
  perform pg_temp.expect_ai('select public.tweet_ai_put_scrape_cache(''abc'',''fxtwitter'',''{}'')','22023');
  perform pg_temp.expect_ai('select public.tweet_ai_put_scrape_cache(''1'',''unknown'',''{}'')','22023');
  perform pg_temp.expect_ai('select public.tweet_ai_put_scrape_cache(''1'',''fxtwitter'',''[]'')','22023');
  perform pg_temp.expect_ai('select public.tweet_ai_put_scrape_cache(''1'',''fxtwitter'',''{}'',59)','22023');

  -- Even a SQL NULL privacy flag takes the private path before cache-key validation.
  for n in 1..4 loop
    note_flag:=case n when 1 then true when 2 then null else false end;
    image_flag:=case n when 3 then true when 4 then null else false end;
    result:=pg_temp.reserve_ai(s,false); reservation:=(result->>'reservationId')::uuid;
    result:=public.tweet_ai_finalize_quota(reservation,key,note_flag,image_flag,'{"private":true}');
    perform pg_temp.check_ai(result @> '{"cacheWritten":false,"status":"committed"}'
      and not exists(select from private.tweet_ai_parse_cache where team_id=s.team)
      and public.tweet_ai_get_parse_cache(null,null,null,null,null,note_flag,image_flag) is null,'private parse bypass '||n);
    if n in (1,3) then
      perform pg_temp.expect_ai(format('insert into private.tweet_ai_parse_cache(team_id,event_id,tweet_status_id,model_id,include_vision,
        has_user_note,has_custom_images,payload,expires_at) values(%L,%L,%L,''agnes'',false,%L,%L,''{}'',now())',
        s.team,s.ev,key,note_flag,image_flag),'23514');
    end if;
  end loop;
  reservation:=(a->>'reservationId')::uuid;
  perform pg_temp.expect_ai(format('select public.tweet_ai_finalize_quota(%L,p_context_hash=>null)',reservation),'22023');
  perform pg_temp.expect_ai(format('select public.tweet_ai_get_parse_cache(%L,%L,%L,''agnes'',false,p_context_hash=>'' '')',
    s.team,s.ev,key),'22023');
  perform pg_temp.expect_ai(format('select public.tweet_ai_finalize_quota(%L,%L,false,false,''[]'')',reservation,key),'22023');
  perform pg_temp.check_ai((select status='reserved' from private.tweet_ai_usage_events where id=reservation),'invalid cache rolls back commit');
  result:=public.tweet_ai_finalize_quota(reservation,key,false,false,'{"base":true}');
  perform pg_temp.check_ai(result @> '{"cacheWritten":true,"status":"committed"}','commit writes default cache');
  perform pg_temp.expect_ai(format('select public.tweet_ai_finalize_quota(%L)',reservation),'40001','AI quota reservation expired or already closed.');
  perform pg_temp.expect_ai(format('select public.tweet_ai_refund_quota(%L)',reservation),'23514','AI quota reservation has already been committed.');
  perform pg_temp.check_ai(public.tweet_ai_get_parse_cache(s.team,s.ev,key,'agnes',false)->'payload'='{"base":true}'
    and public.tweet_ai_get_parse_cache(s.team,s.ev,key,'agnes',false,true,false) is null
    and public.tweet_ai_get_parse_cache(s.team,s.ev,key,'agnes',false,false,true) is null
    and public.tweet_ai_get_parse_cache(s.team,s.ev,key,'kimi',false) is null
    and public.tweet_ai_get_parse_cache(s.team,s.ev,key,'agnes',true) is null
    and public.tweet_ai_get_parse_cache(s.other_team,s.other_ev,key,'agnes',false) is null
    and (select used_calls=(result->>'usedCalls')::int from private.team_ai_quotas where team_id=s.team),
    'free base hit, isolated by privacy, event, team, model and vision');
  update private.tweet_ai_parse_cache set expires_at=now() where team_id=s.team;
  perform pg_temp.check_ai(public.tweet_ai_get_parse_cache(s.team,s.ev,key,'agnes',false) is null,'expired parse');
  member_hash:=public.tweet_ai_resolve_context('member',s.runner,s.team,s.ev)->>'contextHash';
  full_hash:=public.tweet_ai_resolve_context('member',s.owner_id,s.team,s.ev)->>'contextHash';
  perform pg_temp.check_ai(member_hash ~ '^[0-9a-f]{64}$' and full_hash ~ '^[0-9a-f]{64}$' and member_hash<>full_hash
    and member_hash=public.tweet_ai_resolve_context('member',s.runner,s.team,s.ev)->>'contextHash','stable hash of authorized days and halls');
  reservation:=(pg_temp.reserve_ai(s,false)->>'reservationId')::uuid;
  perform public.tweet_ai_finalize_quota(reservation,key,false,false,'{"scope":"full"}',p_context_hash=>full_hash);
  perform pg_temp.check_ai(not exists(select from private.tweet_ai_parse_cache where team_id=s.team and tweet_status_id=key and context_hash='default')
    and public.tweet_ai_get_parse_cache(s.team,s.ev,key,'agnes',false,p_context_hash=>member_hash) is null,
    'write evicts expired parse and full-event cache misses for a day member');
  reservation:=(public.tweet_ai_reserve_quota('member',s.runner,s.team,s.ev,p_model_id=>'agnes')->>'reservationId')::uuid;
  perform public.tweet_ai_finalize_quota(reservation,key,false,false,'{"scope":"day"}',p_context_hash=>member_hash);
  perform pg_temp.check_ai(public.tweet_ai_get_parse_cache(s.team,s.ev,key,'agnes',false,p_context_hash=>member_hash)#>>'{payload,scope}'='day'
    and public.tweet_ai_get_parse_cache(s.team,s.ev,key,'agnes',false,p_context_hash=>full_hash)#>>'{payload,scope}'='full',
    'writing a day-member parse preserves the full-event parse');

  -- Fill each remaining slot with a real reservation and check the exact boundary.
  ctx:=public.tweet_ai_resolve_context('member',s.owner_id,s.team,s.ev);
  for n in (ctx#>>'{quota,hourlyUsed}')::integer+1..60 loop result:=pg_temp.reserve_ai(s,false); end loop;
  perform pg_temp.check_ai(result->'hourlyUsed'='60','60th member call');
  perform pg_temp.expect_ai('select pg_temp.reserve_ai(s,false) from ai_seed s','23514','Member hourly AI rate limit exceeded.');
  for n in 1..60 loop
    result:=pg_temp.reserve_ai(s,true);
    reservation:=(result->>'reservationId')::uuid;
    if n<60 then perform public.tweet_ai_finalize_quota(reservation); end if;
    if n%15=0 then
      perform pg_temp.check_ai(result->'hourlyUsed'='15' and result->>'totalUsed'=n::text,'15th portal call');
      perform pg_temp.expect_ai('select pg_temp.reserve_ai(s,true) from ai_seed s','23514','Portal link hourly AI rate limit exceeded.');
      update private.tweet_ai_usage_events set created_at=clock_timestamp()-interval '2 hours' where portal_link_id=s.link and status='committed';
    end if;
  end loop;
  perform pg_temp.expect_ai('select pg_temp.reserve_ai(s,true) from ai_seed s','23514','Portal link total AI quota exceeded.');
  select used_calls into strict used_before from private.team_ai_quotas where team_id=s.team;
  perform public.tweet_ai_upsert_team_quota(s.team,p_monthly_call_limit=>used_before);
  update private.tweet_ai_usage_events set created_at=clock_timestamp()-interval '4 minutes' where id=reservation;
  perform pg_temp.expect_ai(format('select public.tweet_ai_finalize_quota(%L)',reservation),'40001','AI quota reservation expired or already closed.');
  result:=pg_temp.reserve_ai(s,true);
  perform pg_temp.check_ai((result->>'usedCalls')::int=used_before and result @> '{"hourlyUsed":1,"totalUsed":60}'
    and (select status='refunded' and not quota_charged from private.tweet_ai_usage_events where id=reservation),
    'reserve reclaims the abandoned monthly and link slots before checking limits');
  perform pg_temp.expect_ai(format('select public.tweet_ai_finalize_quota(%L)',reservation),'40001','AI quota reservation expired or already closed.');
  reservation:=(result->>'reservationId')::uuid;
  update private.tweet_ai_usage_events set created_at=clock_timestamp()-interval '4 minutes' where id=reservation;
  ctx:=public.tweet_ai_resolve_context('customer_portal',p_portal_token=>s.token);
  perform pg_temp.check_ai(ctx->'quota' @> '{"hourlyUsed":0,"totalUsed":59,"remainingCalls":1}' and (ctx#>>'{quota,usedCalls}')::int=used_before-1
    and (select used_calls=used_before-1 from private.team_ai_quotas where team_id=s.team)
    and (select status='refunded' and not quota_charged from private.tweet_ai_usage_events where id=reservation),
    'resolve reclaims abandoned reservations and reports the restored monthly and link slots');
  perform pg_temp.expect_ai(format('select public.tweet_ai_finalize_quota(%L)',reservation),'40001','AI quota reservation expired or already closed.');
end $$;
rollback to quota_scenarios;
release quota_scenarios;

create function pg_temp.ai_upload(token text,b uuid,other uuid default null,catalog boolean default true) returns text language plpgsql as $$
declare reply jsonb; result jsonb;
begin
  if catalog then reply:=public.portal_catalog_image_prepare_upload(token,'image/png',8,b,other);
  else reply:=public.customer_portal_prepare_demand_image_upload(token,'add','image/png',8,null,b); end if;
  perform pg_temp.check_ai(reply->>'status'='ready' and reply->>'bucket'='stallrun-demand-images'
    and reply->'cleanupPaths'='[]','catalog/demand upload preparation');
  insert into storage.objects(bucket_id,name) values(reply->>'bucket',reply->>'storagePath');
  result:=public.customer_portal_finalize_demand_image_upload(token,(reply->>'uploadId')::uuid);
  perform pg_temp.check_ai(result->>'storagePath'=reply->>'storagePath','finalized allocation');
  return result->>'storagePath';
end $$;

create function pg_temp.ai_catalog_booth(token text,b uuid) returns jsonb language sql as $$
  select item from jsonb_array_elements(public.customer_portal_snapshot(token)#>'{catalog,halls}') h
    cross join lateral jsonb_array_elements(h->'booths') item where item->>'id'=b::text;
$$;

do $$
declare
  s ai_seed; hit jsonb; miss jsonb:='{"matched":false,"boothId":null,"joinedBoothId":null,"hallId":null,"hallName":null,
    "eventDay":null,"boothCode":null,"existingBoothName":null,"existingBoothInfoUrl":null,"hasCatalogImages":false}';
  j uuid; a_path text; b_path text; joined_path text; task_path text; pre jsonb; r jsonb; cmd jsonb; bad jsonb;
  fill_op uuid:=gen_random_uuid(); noop_op uuid:=gen_random_uuid(); add_op uuid:=gen_random_uuid(); task uuid:=gen_random_uuid();
  rev text; changes_before bigint; default_policy jsonb:=private.customer_portal_default_field_policy();
begin
  select * into strict s from ai_seed;
  hit:=public.tweet_ai_match_booth(s.team,s.ev,s.hall,s.day,'　Ａ　０１ ');
  perform pg_temp.check_ai(public.tweet_ai_match_booth(s.team,s.ev,null,null,'A09ab','member',s.owner_id)->>'eventDay'=(s.day+1)::text
    and public.tweet_ai_match_booth(s.team,s.ev,null,null,'A09ab','member',s.runner)=miss
    and public.tweet_ai_match_booth(s.team,s.ev,null,s.day+1,'A09ab','member',s.runner)=miss
    and public.tweet_ai_match_booth(s.team,s.ev,null,null,'A01','member',s.runner)->>'boothId'=s.single_booth::text,
    'member booth candidates exclude unauthorized days before matching and counting');
  perform pg_temp.expect_ai(format('select public.tweet_ai_match_booth(%L,%L,p_actor_kind=>''unknown'')',s.team,s.ev),'22023');
  perform pg_temp.expect_ai(format('select public.tweet_ai_match_booth(%L,%L,p_actor_kind=>''member'')',s.team,s.ev),'22023');
  perform pg_temp.expect_ai(format('select public.tweet_ai_match_booth(%L,%L,p_actor_kind=>''member'',p_actor_user_id=>%L)',s.team,s.ev,s.excluded),'42501');
  perform pg_temp.check_ai(hit->>'boothId'=s.single_booth::text and hit->'joinedBoothId'='null'
    and hit->>'hallName'='Hall' and hit->>'boothCode'='A-01' and hit->'hasCatalogImages'='false','compact/fullwidth single match');
  perform pg_temp.check_ai(public.tweet_ai_match_booth(s.team,s.ev,s.hall,s.day,'Ａ−０１')->>'boothId'=s.single_booth::text
    and public.tweet_ai_match_booth(s.team,s.ev,s.hall,s.day+1,'Ａ−０１')->>'boothCode'='A01'
    and public.tweet_ai_match_booth(s.team,s.ev,s.hall,s.day+1,'Ａ‐０１')->>'boothCode'='A01',
    'Unicode dashes resolve on hyphenated and compact maps');
  hit:=public.tweet_ai_match_booth(s.team,s.ev,null,s.day,' シ０１ａｂ ');
  perform pg_temp.check_ai(hit->>'boothId'=s.half_a::text and hit->>'joinedBoothId'=s.half_b::text and hit->>'boothCode'='シ-01ab'
    and hit->'hasCatalogImages'='false','joined CJK map halves before materialization');
  perform pg_temp.check_ai(public.tweet_ai_match_booth(s.team,s.ev,s.hall,s.day,'A-02ab')->>'boothCode'='A-02ab'
    and public.tweet_ai_match_booth(s.team,s.ev,null,null,'A-01')=miss
    and public.tweet_ai_match_booth(s.team,s.ev,null,s.day,'')=miss
    and public.tweet_ai_match_booth(s.team,s.ev,null,s.day,'Z99')=miss
    and public.tweet_ai_match_booth(s.other_team,s.ev,null,s.day,'A-01')=miss,'Latin joined, ambiguous, empty, unknown, cross-team');
  perform pg_temp.check_ai(pg_temp.ai_catalog_booth(s.token,s.single_booth)->'hasCatalogImages'='false','empty single projection');
  perform pg_temp.expect_ai(format('select public.portal_catalog_image_prepare_upload(%L,''text/plain'',1,%L)',s.token,s.single_booth),'22023');
  perform pg_temp.expect_ai(format('select public.portal_catalog_image_prepare_upload(%L,''image/png'',0,%L)',s.token,s.single_booth),'22023');
  perform pg_temp.expect_ai(format('select public.portal_catalog_image_prepare_upload(%L,''image/png'',1,%L,%L)',s.token,s.half_b,s.half_a),
    '22023','Select the two halves of the same booth.');
  perform pg_temp.expect_ai(format('select public.portal_catalog_image_prepare_upload(%L,''image/png'',1,%L,gen_random_uuid())',s.token,s.half_a),'40001');
  a_path:=pg_temp.ai_upload(s.token,s.single_booth);
  b_path:=pg_temp.ai_upload(s.other_token,s.single_booth);
  joined_path:=pg_temp.ai_upload(s.token,s.half_a,s.half_b);
  task_path:=pg_temp.ai_upload(s.token,s.single_booth,null,false);
  perform pg_temp.check_ai(not exists(select from private.task_joined_booths where booth_a_id=s.half_a),'draft does not create joined group');
  r:=public.customer_portal_fill_booth_metadata(s.token,gen_random_uuid(),jsonb_build_object(
    'boothId',s.half_a,'joinedBoothId',s.half_b,'boothName','　 ','boothInfoUrl',null,'catalogImages','[]'::jsonb));
  perform pg_temp.check_ai(r @> '{"boothNameFilled":false,"boothInfoUrlFilled":false,"catalogImagesFilled":false,"catalogImageCount":0}'
    and r->>'joinedBoothId'=s.half_b::text and not exists(select from private.task_joined_booths where booth_a_id=s.half_a),
    'blank standalone fill leaves joined pair unmaterialized');
  select private.ensure_task_joined_booth(b,s.half_b) into j from public.event_booths b where id=s.half_a;
  perform pg_temp.check_ai(pg_temp.ai_catalog_booth(s.token,s.half_a)#>'{joinedBooth,hasCatalogImages}'='false','empty joined projection');

  -- An earlier add upload and catalog reservations share the draft budget and cleanup protocol.
  begin
    for i in 1..17 loop perform public.portal_catalog_image_prepare_upload(s.token,'image/png',8,s.single_booth); end loop;
    perform pg_temp.expect_ai(format('select public.portal_catalog_image_prepare_upload(%L,''image/png'',8,%L)',s.token,s.single_booth),
      '23514','Portal demand image draft quota exceeded.');
    update private.customer_portal_demand_uploads set uploaded_at=clock_timestamp()-interval '25 hours',
      created_at=clock_timestamp()-interval '25 hours' where storage_path=task_path;
    pre:=public.portal_catalog_image_prepare_upload(s.token,'image/png',8,s.single_booth);
    perform pg_temp.check_ai(pre=jsonb_build_object('status','cleanup_required','cleanupPaths',jsonb_build_array(task_path)),
      'catalog reservations recover stale demand draft quota');
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;

  cmd:=jsonb_build_object('boothId',s.single_booth,'boothName','Circle','boothInfoUrl','https://example.test/first',
    'catalogImages',jsonb_build_array(a_path));
  pre:=public.portal_catalog_image_prepare_upload(s.token,'image/png',8,s.single_booth);
  update private.customer_portal_links set field_policy_override=default_policy||'{"allowCatalogImageUpload":false}' where id=s.link;
  perform pg_temp.expect_ai(format('select public.portal_catalog_image_prepare_upload(%L,''image/png'',8,%L)',s.token,s.single_booth),'23514',
    'Catalog image upload is disabled for this share link.');
  perform pg_temp.expect_ai(format('select public.customer_portal_finalize_demand_image_upload(%L,%L)',s.token,pre->>'uploadId'),'23514',
    'Catalog image upload is disabled for this share link.');
  perform pg_temp.expect_ai(format('select public.customer_portal_fill_booth_metadata(%L,gen_random_uuid(),%L)',s.token,cmd),'23514',
    'Catalog image upload is disabled for this share link.');
  update private.customer_portal_links set field_policy_override=null where id=s.link;
  foreach bad in array array['null'::jsonb,'{}','[true]','["malformed"]',jsonb_build_array(a_path,a_path),
    jsonb_build_array(a_path,a_path,a_path,a_path,a_path)] loop
    perform pg_temp.expect_ai(format('select public.customer_portal_fill_booth_metadata(%L,gen_random_uuid(),%L)',s.token,
      cmd||jsonb_build_object('catalogImages',bad)),'22023');
  end loop;
  -- Staff notes and imported catalog entries both consume capacity; prepared requests silently skip either source.
  insert into private.booth_task_notes(team_id,event_id,event_booth_id,note,image_paths,version)
    values(s.team,s.ev,s.single_booth,'Staff note','["existing-staff-path"]',3);
  perform pg_temp.expect_ai(format('select public.portal_catalog_image_prepare_upload(%L,''image/png'',8,%L)',s.token,s.single_booth),'23514',
    'This booth already has catalog images.');
  r:=public.customer_portal_fill_booth_metadata(s.token,gen_random_uuid(),cmd-array['boothName','boothInfoUrl']);
  perform pg_temp.check_ai(r @> '{"catalogImagesFilled":false,"catalogImageCount":0}' and exists(select from private.booth_task_notes
    where event_booth_id=s.single_booth and version=3 and note='Staff note' and image_paths='["existing-staff-path"]'),'preserved staff catalog');
  update private.booth_task_notes set image_paths='[]' where event_booth_id=s.single_booth;
  insert into private.demand_booth_details(team_id,event_id,event_booth_id,images,booth_url)
    values(s.team,s.ev,s.single_booth,'[{"url":"https://example.test/import.png"}]','https://example.test/import');
  perform pg_temp.expect_ai(format('select public.portal_catalog_image_prepare_upload(%L,''image/png'',8,%L)',s.token,s.single_booth),'23514',
    'This booth already has catalog images.');
  r:=public.customer_portal_fill_booth_metadata(s.token,gen_random_uuid(),cmd-'boothName');
  perform pg_temp.check_ai(r @> '{"catalogImagesFilled":false,"boothInfoUrlFilled":false}' and
    private.booth_group_info_url(s.team,s.ev,s.single_booth)='https://example.test/import','preserved imported catalog and URL');
  delete from private.demand_booth_details where (team_id,event_id,event_booth_id)=(s.team,s.ev,s.single_booth);

  perform pg_temp.expect_ai(format('select public.customer_portal_fill_booth_metadata(%L,gen_random_uuid(),%L)',s.token,
    cmd||jsonb_build_object('catalogImages',jsonb_build_array(task_path))),'23503','This catalog image is unavailable or expired.');
  perform pg_temp.expect_ai(format('select public.customer_portal_fill_booth_metadata(%L,gen_random_uuid(),%L)',s.token,
    cmd||jsonb_build_object('catalogImages',jsonb_build_array(joined_path))),'23503');
  perform pg_temp.expect_ai(format('select public.customer_portal_fill_booth_metadata(%L,gen_random_uuid(),%L)',s.token,
    cmd||jsonb_build_object('catalogImages',jsonb_build_array(b_path))),'23503');
  perform pg_temp.expect_ai(format('select public.customer_portal_fill_booth_metadata(%L,gen_random_uuid(),%L)',s.token,
    jsonb_build_object('boothId',s.half_a,'catalogImages',jsonb_build_array(joined_path))),'23503');
  perform pg_temp.expect_ai(format('select public.customer_portal_fill_booth_metadata(%L,gen_random_uuid(),%L)',s.token,
    jsonb_build_object('boothId',s.single_booth,'boothName',repeat('x',201))),'22023');
  r:=public.customer_portal_fill_booth_metadata(s.token,gen_random_uuid(),jsonb_build_object('boothId',s.single_booth,
    'boothName','　 ','boothInfoUrl',null,'catalogImages','[]'::jsonb));
  perform pg_temp.check_ai(r @> '{"boothNameFilled":false,"boothInfoUrlFilled":false,"catalogImagesFilled":false,"catalogImageCount":0}',
    'blank metadata is skipped');
  perform pg_temp.check_ai(public.customer_portal_fill_booth_metadata(s.token,gen_random_uuid(),
    jsonb_build_object('boothId',s.single_booth,'boothName',null))=r,'null booth name skips all fills and preserves the revision');
  set local role anon;
  r:=public.customer_portal_fill_booth_metadata(s.token,fill_op,cmd);
  perform pg_temp.check_ai(r @> '{"boothNameFilled":true,"boothInfoUrlFilled":true,"catalogImagesFilled":true,"catalogImageCount":1}'
    and public.customer_portal_fill_booth_metadata(s.token,fill_op,cmd)=r,'anon fill and exact replay');
  reset role;
  perform pg_temp.check_ai((select count(*)=1 from private.customer_portal_events where link_id=s.link and event_kind='booth_metadata_filled')
    and (select note='Staff note' and version=4 and image_paths=jsonb_build_array(a_path) from private.booth_task_notes where event_booth_id=s.single_booth),
    'single audit and note/version preservation');
  perform pg_temp.actor_ai(s.owner_id);
  set local role authenticated;
  pre:=public.list_customer_portal_links(s.team,s.ev);
  reset role;
  perform pg_temp.actor_ai(null);
  perform pg_temp.check_ai(pre ?& array['recentEvents','extendedRecentEvents','intakeRecentEvents','intakeLinks','extendedIntakeLinks','eventEndsAt']
    and pre->'boothMetadataRecentEvents' @> jsonb_build_array(jsonb_build_object('eventKind','booth_metadata_filled','linkId',s.link,
      'details',jsonb_build_object('boothId',s.single_booth)))
    and not exists(select from jsonb_array_elements((pre->'recentEvents')||(pre->'extendedRecentEvents')) item
      where item->>'eventKind'='booth_metadata_filled'),'standalone fill appears only in the dedicated manager event list');
  hit:=public.tweet_ai_match_booth(s.team,s.ev,null,s.day,'Ａ－０１');
  perform pg_temp.check_ai(hit @> '{"existingBoothName":"Circle","existingBoothInfoUrl":"https://example.test/first","hasCatalogImages":true}'
    and pg_temp.ai_catalog_booth(s.other_token,s.single_booth)->'hasCatalogImages'='true','match metadata and shared catalog flag');
  perform pg_temp.expect_ai(format('select public.portal_catalog_image_prepare_upload(%L,''image/png'',8,%L)',s.other_token,s.single_booth),'23514',
    'This booth already has catalog images.');
  rev:=r->>'revision';
  select count(*) into changes_before from public.event_changes where event_id=s.ev;
  cmd:=cmd||jsonb_build_object('boothName','Other circle','boothInfoUrl','https://example.test/other','catalogImages',jsonb_build_array(b_path));
  r:=public.customer_portal_fill_booth_metadata(s.other_token,noop_op,cmd);
  perform pg_temp.check_ai(r @> '{"boothNameFilled":false,"boothInfoUrlFilled":false,"catalogImagesFilled":false,"catalogImageCount":0}'
    and r->>'revision'=rev and public.customer_portal_fill_booth_metadata(s.other_token,noop_op,cmd)=r
    and (select count(*)=changes_before from public.event_changes where event_id=s.ev)
    and public.tweet_ai_match_booth(s.team,s.ev,null,s.day,'A-01')=hit
    and (select image_paths=jsonb_build_array(a_path) from private.booth_task_notes where event_booth_id=s.single_booth),'second customer no-op receipt');

  cmd:=jsonb_build_object('boothId',s.single_booth,'items',jsonb_build_array(jsonb_build_object('taskId',task,'name','Book','quantity',1)));
  perform pg_temp.expect_ai(format('select public.customer_portal_add_demand(%L,gen_random_uuid(),%L)',s.token,
    jsonb_set(cmd,'{items,0,images}',jsonb_build_array(a_path))),'23503','This demand image is unavailable or expired.');
  perform pg_temp.expect_ai(format('select public.customer_portal_add_demand(%L,gen_random_uuid(),%L)',s.token,
    cmd||jsonb_build_object('catalogImages',jsonb_build_array(task_path))),'23503','This catalog image is unavailable or expired.');
  perform pg_temp.check_ai(not exists(select from public.booth_tasks where id=task),'invalid catalog attachment rolls back task creation');
  r:=public.customer_portal_add_demand(s.token,gen_random_uuid(),cmd);
  perform pg_temp.check_ai(r=jsonb_build_object('taskIds',array[task],'revision',r->>'revision'),'legacy add result');
  cmd:=jsonb_set(cmd,'{items,0,taskId}',to_jsonb(gen_random_uuid()))||jsonb_build_object('boothId',s.half_a,'joinedBoothId',s.half_b,
    'boothName','Joined circle','boothInfoUrl','https://example.test/joined','catalogImages',jsonb_build_array(joined_path));
  r:=public.customer_portal_add_demand(s.token,add_op,cmd);
  perform pg_temp.check_ai(r#>'{boothMetadata}' @> '{"boothNameFilled":true,"boothInfoUrlFilled":true,"catalogImagesFilled":true,"catalogImageCount":1}'
    and r#>>'{boothMetadata,revision}'=r->>'revision' and r#>>'{boothMetadata,joinedBoothId}'=s.half_b::text
    and public.customer_portal_add_demand(s.token,add_op,cmd)=r and (select jsonb_array_length(changes)=3 from public.event_changes
      where event_id=s.ev and revision=(r->>'revision')::bigint),'atomic joined fill, changes and receipt');
  hit:=public.tweet_ai_match_booth(s.team,s.ev,null,s.day,'シ01ab');
  perform pg_temp.check_ai(hit @> '{"existingBoothName":"Joined circle","existingBoothInfoUrl":"https://example.test/joined","hasCatalogImages":true}'
    and pg_temp.ai_catalog_booth(s.token,s.half_b)#>'{joinedBooth,hasCatalogImages}'='true'
    and pg_temp.ai_catalog_booth(s.token,s.half_a)->'hasCatalogImages'='false','joined metadata separate from halves');
  perform pg_temp.expect_ai(format('select public.portal_catalog_image_prepare_upload(%L,''image/png'',8,%L,%L)',s.token,s.half_a,s.half_b),
    '23514','This booth already has catalog images.');
  perform pg_temp.check_ai(private.customer_portal_demand_image_in_use(s.team,s.ev,a_path)
    and private.customer_portal_demand_image_in_use(s.team,s.ev,joined_path),'catalog protected from draft cleanup');
  update private.customer_portal_links set access_mode='read_only' where id=s.link;
  perform pg_temp.check_ai(public.customer_portal_authorize_demand_image_reads(s.token,jsonb_build_array(a_path,joined_path,task_path))->'paths'
    =jsonb_build_array(a_path,joined_path) and public.customer_portal_authorize_demand_image_reads(s.other_token,jsonb_build_array(a_path,joined_path))->'paths'='[]',
    'signed paths isolated to uploading customer after draft access closes');
  perform pg_temp.actor_ai(s.runner);
  set local role authenticated;
  perform pg_temp.check_ai(private.field_demand_image_allowed(a_path,false) and private.field_demand_image_allowed(joined_path,false)
    and not private.field_demand_image_allowed(a_path,true),'day member reads filled paths');
  perform pg_temp.actor_ai(s.excluded);
  perform pg_temp.check_ai(not private.field_demand_image_allowed(a_path,false) and not private.field_demand_image_allowed(joined_path,false),
    'excluded member cannot read paths');
  reset role;
end $$;

select 'Verified tweet AI autofill access, quota ledger, privacy caches, booth matches, catalog uploads and atomic metadata fills.' as verification;
rollback;
