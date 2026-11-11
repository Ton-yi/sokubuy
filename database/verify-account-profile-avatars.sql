-- Rollback-only Storage policy checks; no image bytes are written.
begin;
set local statement_timeout='30s';
do $$
declare v_owner uuid:=gen_random_uuid(); v_other uuid:=gen_random_uuid(); v_path text; v_foreign text; v_count integer;
begin
  if not exists(select 1 from storage.buckets where id='stallrun-account-avatars' and public=false
    and file_size_limit=5242880 and allowed_mime_types=array['image/jpeg','image/png','image/webp']) then
    raise exception 'Private avatar bucket configuration differs.';
  end if;
  v_path:=v_owner::text||'/'||gen_random_uuid()::text||'.png';
  v_foreign:=v_other::text||'/'||gen_random_uuid()::text||'.png';
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'is_anonymous',false)::text,true);
  set local role authenticated;
  insert into storage.objects(bucket_id,name,owner_id) values('stallrun-account-avatars',v_path,v_owner::text);
  select count(*) into v_count from storage.objects where bucket_id='stallrun-account-avatars' and name=v_path;
  if v_count<>1 then raise exception 'Owner cannot read own avatar.'; end if;
  begin
    insert into storage.objects(bucket_id,name,owner_id) values('stallrun-account-avatars',v_foreign,v_owner::text);
    raise exception 'An owner uploaded into another account folder.';
  exception when insufficient_privilege then null; end;
  begin
    insert into storage.objects(bucket_id,name,owner_id) values('stallrun-account-avatars',v_owner::text||'/bad.svg',v_owner::text);
    raise exception 'An unsupported avatar path was allowed.';
  exception when insufficient_privilege then null; end;
  update storage.objects set metadata='{"modified":true}'::jsonb where bucket_id='stallrun-account-avatars' and name=v_path;
  get diagnostics v_count=row_count;
  if v_count<>0 then raise exception 'Immutable avatar object could be changed.'; end if;
  reset role;
  perform set_config('request.jwt.claim.sub',v_other::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_other,'is_anonymous',false)::text,true);
  set local role authenticated;
  select count(*) into v_count from storage.objects where bucket_id='stallrun-account-avatars' and name=v_path;
  if v_count<>0 then raise exception 'Another account can see the avatar.'; end if;
  delete from storage.objects where bucket_id='stallrun-account-avatars' and name=v_path;
  get diagnostics v_count=row_count;
  if v_count<>0 then raise exception 'Another account can delete the avatar.'; end if;
  reset role;
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'is_anonymous',true)::text,true);
  set local role authenticated;
  select count(*) into v_count from storage.objects where bucket_id='stallrun-account-avatars' and name=v_path;
  if v_count<>0 then raise exception 'Anonymous sign-in can read profile images.'; end if;
  reset role;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'is_anonymous',false)::text,true);
  set local role authenticated;
  delete from storage.objects where bucket_id='stallrun-account-avatars' and name=v_path;
  get diagnostics v_count=row_count;
  if v_count<>1 then raise exception 'Owner cleanup failed.'; end if;
  reset role;
end $$;
select 'Personal avatar policies: private bucket, owner upload/read/delete, immutable objects and cross-account denial passed.' as verification;
rollback;
