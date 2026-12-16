begin;
set local lock_timeout = '5s';
set local plpgsql.check_asserts = on;

create function pg_temp.actor(id uuid, anonymous boolean default false) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(id::text, ''), true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', id, 'is_anonymous', anonymous,
    'role', case when id is null then 'anon' else 'authenticated' end)::text, true);
end $$;

create function pg_temp.reject(query text, expected text default '42501') returns void language plpgsql as $$
begin
  begin
    execute query;
  exception when others then
    if sqlstate = expected then return; end if;
    raise;
  end;
  raise exception 'Expected % for %', expected, query;
end $$;

create temp table fixture as
select t, gen_random_uuid() other_team, gen_random_uuid() boss, gen_random_uuid() manager,
  gen_random_uuid() worker, gen_random_uuid() guest, gen_random_uuid() day_guest,
  gen_random_uuid() outsider, gen_random_uuid() revoked, gen_random_uuid() activity,
  'stallrun-team-assets'::text bucket,
  t || '/icon/' || gen_random_uuid() || '.jpg' icon,
  t || '/banner/' || gen_random_uuid() || '.png' banner,
  t || '/gallery/' || gen_random_uuid() || '.webp' orphan,
  t || '/gallery/' || gen_random_uuid() || '.webp' fallback,
  array(select t || '/gallery/' || gen_random_uuid() || '.webp' from generate_series(1,10)) pics,
  '{"landscape":{"x":0,"y":0,"width":1,"height":0.5},"portrait":{"x":0,"y":0,"width":0.5,"height":1}}'::jsonb crop
from (select gen_random_uuid() t) seed;

do $$
declare f fixture; p text;
begin
  select * into f from fixture;
  insert into auth.users(id,is_anonymous)
    select id,false from unnest(array[f.boss,f.manager,f.worker,f.guest,f.day_guest,f.outsider,f.revoked]) id;
  insert into public.teams(id,name,created_by) values (f.t,'Legacy',f.boss),(f.other_team,'Other',f.outsider);
  insert into public.team_members(team_id,user_id,role,membership_kind,status,display_name,joined_at) values
    (f.t,f.boss,'owner','member','active','Owner',now()),
    (f.t,f.manager,'admin','member','active','Admin',now()),
    (f.t,f.worker,'member','member','active','Worker',now()),
    (f.t,f.revoked,'member','member','revoked','Revoked',now()),
    (f.t,f.guest,'member','event_guest','active','Event guest',now()),
    (f.t,f.day_guest,'member','event_guest','active','Day guest',now()),
    (f.other_team,f.outsider,'owner','member','active','Other',now());
  insert into public.events(team_id,id,name,membership_mode,status) values
    (f.t,f.activity,'Planned','selected','prepared'),(f.t,gen_random_uuid(),'Live','selected','active'),
    (f.t,gen_random_uuid(),'Archive','selected','archived');
  insert into public.event_members(team_id,event_id,user_id,role,status,joined_at)
    values (f.t,f.activity,f.guest,'viewer','active',now());
  insert into public.event_days(team_id,event_id,day) values (f.t,f.activity,'2099-01-01');
  insert into private.event_day_members(team_id,event_id,user_id,day,active)
    values (f.t,f.activity,f.day_guest,'2099-01-01',true);
  foreach p in array f.pics || array[f.icon,f.banner,f.orphan] loop
    perform public.media_register_ready_object(f.bucket,p,'s3-bucket','test/'||p,'ap-northeast-1',
      f.boss,f.t,null,case when p=f.icon then 'image/jpeg' when p=f.banner then 'image/png' else 'image/webp' end,1024);
  end loop;
  insert into storage.objects(bucket_id,name,owner_id,metadata)
    values (f.bucket,f.fallback,f.boss::text,'{"size":123,"mimetype":"image/webp"}');
end $$;

create function pg_temp.publish(f fixture) returns jsonb language sql as $$
  select public.save_team_profile(f.t,0,'  New Team  ','ABC','About','sky','music','星',f.icon,f.banner,f.crop,'# Bio',
    jsonb_build_array(jsonb_build_object('path',f.pics[1]),jsonb_build_object('path',f.fallback,'caption','Last')))
$$;

-- case: private bucket, RLS and direct table denial for every client role
do $$
declare f fixture; who uuid; q text;
begin
  select * into f from fixture;
  assert exists (select from storage.buckets where id=f.bucket and not public and file_size_limit=10485760
    and allowed_mime_types @> array['image/jpeg','image/png','image/webp'] and cardinality(allowed_mime_types)=3);
  assert exists (select from pg_tables where schemaname='private' and tablename='team_profiles' and rowsecurity);
  assert exists (select from pg_policies where schemaname='private' and tablename='team_profiles' and policyname='deny_clients');
  assert (select count(*) from pg_policies where schemaname='storage' and tablename='objects'
    and policyname in ('team_asset_select','team_asset_insert','team_asset_delete'))=3;
  foreach q in array array['public.get_team_profile(uuid)',
    'public.save_team_profile(uuid,integer,text,text,text,text,text,text,text,text,jsonb,text,jsonb)',
    'public.discard_unattached_team_assets(uuid,text[])'] loop
    assert has_function_privilege('authenticated',q,'execute');
    assert not has_function_privilege('anon',q,'execute') and not has_function_privilege('service_role',q,'execute');
  end loop;
  foreach q in array array['private.team_profile_actor()', 'private.lock_team_profile(uuid,uuid)',
    'private.team_profile_summary(uuid,private.team_profiles)', 'private.media_allowed(text,text,boolean,text)'] loop
    assert not has_function_privilege('anon',q,'execute') and not has_function_privilege('authenticated',q,'execute');
  end loop;
  foreach who in array array[null,f.boss,f.manager,f.worker,f.guest,f.day_guest] loop
    if who is null then set local role anon; else set local role authenticated; end if;
    perform pg_temp.actor(who);
    foreach q in array array['select * from private.team_profiles','insert into private.team_profiles default values',
      'update private.team_profiles set summary=''''','delete from private.team_profiles'] loop
      perform pg_temp.reject(q);
    end loop;
    if who is null then perform pg_temp.reject(format('select public.get_team_profile(%L)',f.t)); end if;
    reset role;
  end loop;
end $$;

-- case: legacy team defaults and effective counts, excluding visitors and revoked members
do $$
declare f fixture; r jsonb; s jsonb;
begin
  select * into f from fixture;
  set local role authenticated;
  perform pg_temp.actor(f.worker);
  r := public.get_team_profile(f.t);
  s := public.list_my_access_spaces() #> '{teams,0}';
  assert r @> '{"revision":0,"teamName":"Legacy","teamRole":"member","canEdit":false,"bioMarkdown":"","gallery":[],"updatedAt":null}';
  assert s @> '{"profileRevision":0,"galleryCount":0,"membershipKind":"member"}';
  foreach r in array array[r,s] loop
    assert r @> '{"shortCode":"","summary":"","palette":"pine","bannerMotif":"comiket","iconInitial":"",
      "iconPath":null,"bannerPath":null,"bannerCrop":null,"memberCount":3,"totalEventCount":3,"activeEventCount":1}';
  end loop;
  reset role;
end $$;

-- case: an active event with elapsed days is closed in both projections
savepoint elapsed_case;
do $$
declare f fixture;
begin
  select * into f from fixture;
  insert into public.event_days(team_id,event_id,day)
    select team_id,id,'2001-01-01' from public.events where team_id=f.t and status='active';
  set local role authenticated;
  perform pg_temp.actor(f.manager);
  assert public.get_team_profile(f.t) @> '{"totalEventCount":3,"activeEventCount":0}';
  assert public.list_my_access_spaces() #> '{teams,0}' @> '{"totalEventCount":3,"activeEventCount":0}';
  reset role;
end $$;
rollback to elapsed_case;

-- case: Storage policies enforce owner on insert and require a live reference for reads
savepoint storage_case;
do $$
declare f fixture; p text; who uuid;
begin
  select * into f from fixture;
  p := f.t || '/gallery/' || gen_random_uuid() || '.webp';
  set local role authenticated;
  perform pg_temp.actor(f.manager);
  perform pg_temp.reject(format('insert into storage.objects(bucket_id,name,owner_id) values(%L,%L,%L)',f.bucket,p,f.boss));
  insert into storage.objects(bucket_id,name,owner_id) values (f.bucket,p,f.manager::text);
  assert not exists (select from storage.objects where bucket_id=f.bucket and name in (p,f.fallback));
  perform pg_temp.publish(f);
  foreach who in array array[f.boss,f.manager,f.worker,f.guest,f.day_guest,f.outsider] loop
    perform pg_temp.actor(who);
    assert (exists (select from storage.objects where bucket_id=f.bucket and name=f.fallback))
      = (who in (f.boss,f.manager,f.worker));
    if who not in (f.boss,f.manager) then
      perform pg_temp.reject(format('insert into storage.objects(bucket_id,name,owner_id) values(%L,%L,%L)',
        f.bucket,f.t||'/icon/'||gen_random_uuid()||'.jpg',who));
    end if;
  end loop;
  reset role;
end $$;
rollback to storage_case;

-- case: owner and admin can publish, rename, sign and upload, with exact directory summary and conflicts
savepoint publish_case;
do $$
declare f fixture; who uuid; r jsonb; s jsonb; p text;
begin
  select * into f from fixture;
  set local role authenticated;
  perform pg_temp.actor(f.boss);
  r := pg_temp.publish(f);
  assert r @> '{"revision":1,"teamRole":"owner","canEdit":true,"teamName":"New Team","bioMarkdown":"# Bio","discardedPaths":[]}';
  assert r->>'updatedAt' is not null and r->>'teamId'=f.t::text;
  assert r->'gallery'=jsonb_build_array(jsonb_build_object('path',f.pics[1],'caption',''),jsonb_build_object('path',f.fallback,'caption','Last'));
  foreach who in array array[f.boss,f.manager] loop
    perform pg_temp.actor(who);
    r := public.get_team_profile(f.t);
    assert r->>'teamRole'=(case when who=f.boss then 'owner' else 'admin' end) and (r->>'canEdit')::boolean;
    s := public.list_my_access_spaces() #> '{teams,0}';
    assert s @> '{"name":"New Team","profileRevision":1,"galleryCount":2,"memberCount":3,"totalEventCount":3,"activeEventCount":1}';
    assert not (s ?| array['gallery','bioMarkdown']);
    assert s @> jsonb_build_object('shortCode','ABC','summary','About','palette','sky','bannerMotif','music',
      'iconInitial','星','iconPath',f.icon,'bannerPath',f.banner,'bannerCrop',f.crop);
    assert r @> (s - array['id','name','role','membershipKind','canManage','isMine','profileRevision','galleryCount']);
    p := f.t || '/banner/' || gen_random_uuid() || '.png';
    assert public.media_authorize_upload(f.bucket,p,'image/png',10485760) @> jsonb_build_object('status','authorized','ownerId',who);
    perform pg_temp.reject(format('select public.media_authorize_upload(%L,%L,''image/png'',10485761)',f.bucket,p),'22023');
    assert not private.can_access_team_asset(p,true,f.worker::text);
    r := public.media_authorize_reads(f.bucket,array[f.icon,f.banner,f.fallback,f.orphan]);
    assert jsonb_array_length(r->'objects')=2 and r->'fallbackPaths'=jsonb_build_array(f.fallback);
  end loop;
  perform pg_temp.reject(format('select public.save_team_profile(%L,0)',f.t),'PT409');
  r := public.save_team_profile(f.t,1,'Admin rename','XYZ','Updated','indigo','grid','XY',f.icon,f.banner,null,'Text',
    (select jsonb_agg(jsonb_build_object('path',path) order by pos) from unnest(f.pics[1:9]) with ordinality u(path,pos)));
  assert r @> '{"revision":2,"teamName":"Admin rename","bannerCrop":null,"teamRole":"admin"}';
  assert jsonb_array_length(r->'gallery')=9 and r#>>'{gallery,8,path}'=f.pics[9];
  perform pg_temp.reject(format('select public.save_team_profile(%L,1)',f.t),'PT409');
  reset role;
  assert (select name='Admin rename' from public.teams where id=f.t);
  assert (select updated_by=f.manager from private.team_profiles where team_id=f.t);
end $$;
rollback to publish_case;

-- case: formal member read only, event and day guests, revoked, anonymous and cross-team denied
savepoint access_case;
do $$
declare f fixture; who uuid; r jsonb; p text;
begin
  select * into f from fixture;
  set local role authenticated;
  perform pg_temp.actor(f.boss);
  perform pg_temp.publish(f);
  foreach who in array array[f.worker,f.guest,f.day_guest,f.revoked,f.outsider,f.boss] loop
    perform pg_temp.actor(who,who=f.boss);
    p := f.t || '/icon/' || gen_random_uuid() || '.jpg';
    perform pg_temp.reject(format('select public.media_authorize_upload(%L,%L,''image/jpeg'',1024)',f.bucket,p));
    perform pg_temp.reject(format('select public.save_team_profile(%L,1)',f.t));
    perform pg_temp.reject(format('select public.discard_unattached_team_assets(%L,array[%L])',f.t,f.orphan));
    r := public.media_authorize_reads(f.bucket,array[f.icon,f.fallback,f.orphan]);
    if who=f.worker then
      assert public.get_team_profile(f.t) @> '{"teamRole":"member","canEdit":false,"revision":1}';
      assert r#>>'{objects,0,logical_path}'=f.icon and jsonb_array_length(r->'objects')=1;
      assert r->'fallbackPaths'=jsonb_build_array(f.fallback);
    else
      assert r='{"objects":[],"fallbackPaths":[]}'::jsonb;
      perform pg_temp.reject(format('select public.get_team_profile(%L)',f.t));
      if who<>f.boss then
        r := public.list_my_access_spaces();
        assert not exists (select from jsonb_array_elements(r->'teams') t where t->>'id'=f.t::text);
        if who in (f.guest,f.day_guest) then assert r->'events' @> jsonb_build_array(jsonb_build_object('id',f.activity)); end if;
      end if;
    end if;
  end loop;
  reset role;
  update auth.users set is_anonymous=true where id=f.boss;
  set local role authenticated;
  perform pg_temp.actor(f.boss);
  perform pg_temp.reject(format('select public.get_team_profile(%L)',f.t));
  assert public.media_authorize_reads(f.bucket,array[f.icon])='{"objects":[],"fallbackPaths":[]}'::jsonb;
  reset role;
end $$;
rollback to access_case;

-- case: invalid fields, crop, forged, cross-team, discarded and missing media fail before mutation
savepoint invalid_case;
do $$
declare f fixture; param text; g jsonb; p text;
begin
  select * into f from fixture;
  update private.media_objects set status='discarded', discarded_at=now() where logical_bucket=f.bucket and logical_path=f.orphan;
  set local role authenticated;
  perform pg_temp.actor(f.boss);
  foreach param in array array[
    'p_short_code=>repeat(''a'',7)','p_summary=>repeat(''x'',121)','p_icon_initial=>''abc''',
    'p_bio_markdown=>repeat(''x'',4001)','p_palette=>''red''','p_banner_motif=>''wrong''',
    'p_name=>''   ''','p_name=>repeat(''a'',121)','p_name=>''bad''||chr(10)||''name''',
    'p_summary=>null','p_gallery=>null',format('p_banner_crop=>%L',f.crop),
    format('p_banner_path=>%L,p_banner_crop=>''{}''',f.banner),
    format('p_banner_path=>%L,p_banner_crop=>%L',f.banner,jsonb_set(f.crop,'{portrait,width}','2')),
    format('p_icon_path=>%L',f.banner),format('p_banner_path=>%L',f.icon),
    format('p_icon_path=>%L',f.t||'/icon/'||gen_random_uuid()||'.png'),
    format('p_banner_path=>%L',f.t||'/banner/'||gen_random_uuid()||'.webp')
  ] loop
    perform pg_temp.reject(format('select public.save_team_profile(%L,0,%s)',f.t,param),'22023');
  end loop;
  foreach p in array array[upper(f.icon),f.icon||'.gif',f.t||'/wrong/'||gen_random_uuid()||'.png',
    replace(f.icon,f.t::text,f.other_team::text)] loop
    perform pg_temp.reject(format('select public.media_authorize_upload(%L,%L,''image/jpeg'',1024)',f.bucket,p));
    perform pg_temp.reject(format('select public.save_team_profile(%L,0,p_icon_path=>%L)',f.t,p),'22023');
  end loop;
  foreach g in array array['{}'::jsonb,'null','[1]','[{}]','[{"path":null}]',
    (select jsonb_agg(jsonb_build_object('path',path)) from unnest(f.pics) path),
    jsonb_build_array(jsonb_build_object('path',f.pics[1]),jsonb_build_object('path',f.pics[1],'caption','X')),
    jsonb_build_array(jsonb_build_object('path',f.pics[1],'caption',repeat('x',81))),
    jsonb_build_array(jsonb_build_object('path',f.pics[1],'caption',null)),
    jsonb_build_array(jsonb_build_object('path',f.pics[1],'extra',1)),
    jsonb_build_array(jsonb_build_object('path',f.orphan)),
    jsonb_build_array(jsonb_build_object('path',f.icon)),
    jsonb_build_array(jsonb_build_object('path',f.t||'/gallery/fake.jpg')),
    jsonb_build_array(jsonb_build_object('path',replace(f.pics[1],f.t::text,f.other_team::text))),
    jsonb_build_array(jsonb_build_object('path',f.t||'/gallery/'||gen_random_uuid()||'.png'))
  ] loop
    perform pg_temp.reject(format('select public.save_team_profile(%L,0,p_gallery=>%L)',f.t,g),'22023');
  end loop;
  assert public.get_team_profile(f.t) @> '{"revision":0,"teamName":"Legacy"}';
  reset role;
end $$;
rollback to invalid_case;

-- case: orphan cleanup checks owner and references, replacing artwork only discards removed paths
do $$
declare f fixture; r jsonb; paths text[];
begin
  select * into f from fixture;
  set local role authenticated;
  perform pg_temp.actor(f.boss);
  perform pg_temp.publish(f);
  paths := array[f.icon,f.banner,f.pics[1],f.orphan];
  perform pg_temp.actor(f.manager);
  assert public.discard_unattached_team_assets(f.t,paths)='{"discardedCount":0}'::jsonb;
  perform pg_temp.actor(f.boss);
  assert public.discard_unattached_team_assets(f.t,paths)='{"discardedCount":1}'::jsonb;
  assert public.discard_unattached_team_assets(f.t,paths)='{"discardedCount":0}'::jsonb;
  perform pg_temp.actor(f.manager);
  r := public.save_team_profile(f.t,1,p_gallery=>jsonb_build_array(jsonb_build_object('path',f.pics[1])));
  assert r->'discardedPaths' @> jsonb_build_array(f.icon,f.banner,f.fallback) and jsonb_array_length(r->'discardedPaths')=3;
  assert public.media_authorize_reads(f.bucket,array[f.icon,f.banner,f.fallback])='{"objects":[],"fallbackPaths":[]}'::jsonb;
  reset role;
  assert (select count(*) from private.media_objects where logical_bucket=f.bucket and logical_path=any(paths)
    and status='discarded' and discarded_at is not null)=3;
  assert exists (select from private.media_objects where logical_bucket=f.bucket and logical_path=f.pics[1] and status='ready');
  set local role authenticated;
  r := public.save_team_profile(f.t,2);
  assert r->'discardedPaths'=jsonb_build_array(f.pics[1]) and r->'gallery'='[]'::jsonb;
  reset role;
  assert exists (select from private.media_objects where logical_bucket=f.bucket and logical_path=f.pics[1]
    and status='discarded' and discarded_at is not null);
end $$;
rollback;
