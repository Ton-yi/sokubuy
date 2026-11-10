-- Run after map_draw_presets migration as administrator. All fixtures roll back.
begin;
do $$
declare
  owner_user uuid := gen_random_uuid();
  other_user uuid := gen_random_uuid();
  first_id uuid := gen_random_uuid();
  second_id uuid := gen_random_uuid();
  other_id uuid := gen_random_uuid();
  profile jsonb := '{"prefix":"Ａ","shape":"single","width":0.06,"height":0.08}';
  invalid_profile jsonb;
  invalid_profiles jsonb[] := array[
    'null'::jsonb,'[]'::jsonb,'{}'::jsonb,
    '{"prefix":"A","shape":"single","width":0.06}'::jsonb,
    '{"prefix":"A","shape":"single","width":"0.06","height":0.08}'::jsonb,
    '{"prefix":"A","shape":"single","width":0,"height":0.08}'::jsonb,
    '{"prefix":"A","shape":"single","width":1.1,"height":0.08}'::jsonb,
    '{"prefix":"A","shape":"single","width":0.06,"height":-1}'::jsonb,
    '{"prefix":"A","shape":"diagonal-other","width":0.06,"height":0.08}'::jsonb,
    '{"prefix":"","shape":"single","width":0.06,"height":0.08}'::jsonb,
    '{"prefix":"A-1","shape":"single","width":0.06,"height":0.08}'::jsonb,
    '{"prefix":"A","shape":"single","width":0.06,"height":0.08,"extra":true}'::jsonb,
    '{"prefix":"A","shape":"single","width":null,"height":0.08}'::jsonb
  ];
  shape text;
  rejected_name text;
  changed timestamptz;
  count_before integer;
begin
  if not exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='public' and c.relname='map_draw_presets' and c.relrowsecurity)
    or has_table_privilege('anon','public.map_draw_presets','SELECT,INSERT,UPDATE,DELETE')
    or not has_table_privilege('authenticated','public.map_draw_presets','SELECT')
    or not has_table_privilege('authenticated','public.map_draw_presets','INSERT')
    or not has_table_privilege('authenticated','public.map_draw_presets','UPDATE')
    or not has_table_privilege('authenticated','public.map_draw_presets','DELETE')
    or exists(select 1 from pg_proc p where p.oid in (
      'private.valid_map_draw_preset(jsonb)'::regprocedure,'private.guard_map_draw_preset()'::regprocedure)
      and (p.prosecdef or not p.proconfig @> array['search_path=""']))
    or has_function_privilege('anon','private.valid_map_draw_preset(jsonb)','EXECUTE')
    or has_function_privilege('authenticated','private.guard_map_draw_preset()','EXECUTE') then
    raise exception 'Drawing profile grants, RLS or function security is incorrect.';
  end if;

  insert into auth.users(id) values (owner_user),(other_user);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',owner_user::text,true);
  set local role authenticated;

  insert into public.map_draw_presets(user_id,id,name,preset,updated_at)
    values(owner_user,first_id,'東京の列',profile,'2000-01-01');
  if not exists(select 1 from public.map_draw_presets where id=first_id and user_id=owner_user and preset=profile and updated_at>'2001-01-01') then
    raise exception 'Owner profile save lost data or trusted a caller timestamp.';
  end if;
  foreach shape in array array['single','vertical','vertical-reversed','horizontal','horizontal-reversed',
    'diagonal','diagonal-reversed','anti-diagonal','anti-diagonal-reversed'] loop
    if not private.valid_map_draw_preset(jsonb_set(profile,'{shape}',to_jsonb(shape))) then
      raise exception 'A supported split direction was rejected: %',shape;
    end if;
  end loop;
  if not private.valid_map_draw_preset('{"prefix":"ｶﾞぁA","shape":"single","width":0.001,"height":1}') then
    raise exception 'Valid width normalization or kana drawing profile was rejected.';
  end if;
  foreach invalid_profile in array invalid_profiles loop
    begin
      insert into public.map_draw_presets(user_id,id,name,preset) values(owner_user,gen_random_uuid(),'Invalid',invalid_profile);
      raise exception 'An invalid drawing profile was accepted: %',invalid_profile;
    exception when check_violation then null; end;
  end loop;
  foreach rejected_name in array array['','   ',E'bad\nname',repeat('a',41)] loop
    begin
      insert into public.map_draw_presets(user_id,id,name,preset) values(owner_user,gen_random_uuid(),rejected_name,profile);
      raise exception 'An invalid drawing profile name was accepted.';
    exception when check_violation then null; end;
  end loop;
  begin
    insert into public.map_draw_presets(user_id,id,name,preset) values(other_user,other_id,'Foreign owner',profile);
    raise exception 'A foreign profile owner was accepted.';
  exception when insufficient_privilege then null; end;

  insert into public.map_draw_presets(user_id,id,name,preset) values(owner_user,second_id,'Second',profile);
  for count_before in 3..20 loop
    insert into public.map_draw_presets(user_id,id,name,preset) values(owner_user,gen_random_uuid(),'Profile '||count_before,profile);
  end loop;
  begin
    insert into public.map_draw_presets(user_id,id,name,preset) values(owner_user,gen_random_uuid(),'Twenty first',profile);
    raise exception 'The twenty-profile account limit was bypassed.';
  exception when check_violation then null; end;
  if (select count(*) from public.map_draw_presets)<>20 then raise exception 'An invalid profile left a partial write.'; end if;

  insert into public.map_draw_presets(user_id,id,name,preset,updated_at) values(owner_user,first_id,'東京の列',
    jsonb_set(profile,'{shape}','"anti-diagonal-reversed"'),'2000-01-01')
    on conflict(user_id,id) do update set preset=excluded.preset,updated_at=excluded.updated_at;
  update public.map_draw_presets set name='Renamed at capacity',updated_at='2000-01-01' where user_id=owner_user and id=second_id;
  if not exists(select 1 from public.map_draw_presets where id=first_id and preset->>'shape'='anti-diagonal-reversed' and updated_at>'2001-01-01')
    or not exists(select 1 from public.map_draw_presets where id=second_id and name='Renamed at capacity' and updated_at>'2001-01-01') then
    raise exception 'Updating or retrying an existing profile at capacity failed.';
  end if;
  begin
    insert into public.map_draw_presets(user_id,id,name,preset) values(owner_user,gen_random_uuid(),'東京の列',profile);
    raise exception 'Duplicate profile names were accepted.';
  exception when unique_violation then null; end;
  begin
    update public.map_draw_presets set user_id=other_user where id=first_id;
    raise exception 'A profile was transferred to another account.';
  exception when insufficient_privilege then null; end;

  delete from public.map_draw_presets where id=second_id and user_id=owner_user;
  insert into public.map_draw_presets(user_id,id,name,preset) values(owner_user,second_id,'Replacement slot',profile);
  if (select count(*) from public.map_draw_presets)<>20 then raise exception 'Deleting did not release an account slot.'; end if;

  reset role;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',other_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',other_user::text,true);
  set local role authenticated;
  if exists(select 1 from public.map_draw_presets) then raise exception 'Another account could see personal profiles.'; end if;
  update public.map_draw_presets set name='Tampered' where user_id=owner_user;
  delete from public.map_draw_presets where user_id=owner_user;
  insert into public.map_draw_presets(user_id,id,name,preset) values(other_user,other_id,'東京の列',profile);
  if (select count(*) from public.map_draw_presets)<>1 then raise exception 'Own account profiles are unavailable or counted against another owner.'; end if;

  reset role;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_user,'role','authenticated','is_anonymous',true)::text,true);
  perform set_config('request.jwt.claim.sub',owner_user::text,true);
  set local role authenticated;
  if exists(select 1 from public.map_draw_presets) then raise exception 'An anonymous account could read saved profiles.'; end if;
  begin
    insert into public.map_draw_presets(user_id,id,name,preset) values(owner_user,gen_random_uuid(),'Anonymous',profile);
    raise exception 'An anonymous account could create a saved profile.';
  exception when insufficient_privilege then null; end;

  reset role;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_user,'role','authenticated')::text,true);
  set local role authenticated;
  if exists(select 1 from public.map_draw_presets) then raise exception 'Missing permanent-account claim bypassed protection.'; end if;
  reset role;
  if (select count(*) from public.map_draw_presets where user_id=owner_user)<>20
    or not exists(select 1 from public.map_draw_presets where id=first_id and user_id=owner_user and name='東京の列') then
    raise exception 'Foreign-account writes changed the original owner profiles.';
  end if;
end;
$$;
rollback;
select 'Permanent personal presets: validated geometry and nine split types, account limits, retry/update, timestamp ownership, strict RLS and anonymous denial passed. All fixtures rolled back.' as verification;
