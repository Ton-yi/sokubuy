begin;

update storage.buckets set file_size_limit=20971520 where id in ('stallrun-event-maps','stallrun-map-drafts');

create function private.media_safe_path(path text) returns boolean
language sql immutable strict set search_path='' as $$
  select char_length(path) between 1 and 1024 and path !~ '(^/|/$|//|\.\.|(^|/)\.(/|$)|[[:cntrl:]])'
    and strpos(path,chr(92))=0
$$;

create table private.media_objects (
  id uuid primary key default gen_random_uuid(),
  logical_bucket text not null check (logical_bucket in ('stallrun-account-avatars','stallrun-booth-notes','stallrun-demand-images',
    'stallrun-event-maps','stallrun-field-chat','stallrun-field-photos','stallrun-field-task-comments','stallrun-map-drafts','stallrun-portal-notice-images')),
  logical_path text not null check (private.media_safe_path(logical_path)),
  provider text not null check (provider in ('s3','supabase')),
  storage_bucket text not null check (char_length(storage_bucket) between 1 and 255),
  object_key text not null check (char_length(object_key) between 1 and 1536),
  region text, storage_class text not null default 'STANDARD',
  owner_id uuid, team_id uuid, event_id uuid,
  mime_type text not null, byte_size bigint not null check (byte_size between 1 and 20971520),
  sha256 text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'), etag text,
  status text not null check (status in ('pending','ready','aborted','discarded')),
  created_at timestamptz not null default now(), verified_at timestamptz, discarded_at timestamptz,
  storage_deleted_at timestamptz check (storage_deleted_at is null or status in ('aborted','discarded')),
  unique (logical_bucket,logical_path)
);
create index media_objects_ready_lookup_idx on private.media_objects(logical_bucket,logical_path) where status='ready';
create index media_objects_field_photos_prefix_idx on private.media_objects(logical_path text_pattern_ops,created_at desc)
  where status='ready' and logical_bucket='stallrun-field-photos';
create index media_objects_event_photo_page_idx on private.media_objects(logical_path collate "C")
  where logical_bucket='stallrun-field-photos' and provider='s3' and status='ready';
create index media_objects_owner_pending_idx on private.media_objects(owner_id,created_at desc) where status='pending';
create index media_objects_scope_ready_idx on private.media_objects(team_id,event_id,logical_bucket) where status='ready';
alter table private.media_objects enable row level security;
revoke all on private.media_objects from public,anon,authenticated,service_role;
create policy deny_clients on private.media_objects for all to anon,authenticated using(false) with check(false);

-- Only read internally from privileged business functions. Keep legacy archive, metadata and owner predicates
-- at their original call sites, including joins in the avatar list and hall background catalogue.
create view private.media_storage_objects with (security_invoker=true) as
  select s.bucket_id,s.name,s.owner_id,s.metadata,s.archived_at,s.is_delete_marker from storage.objects s
    where not exists(select from private.media_objects m where (m.logical_bucket,m.logical_path)=(s.bucket_id,s.name)
      and m.status='ready' and m.provider='s3')
  union all
  select logical_bucket,logical_path,owner_id::text,jsonb_build_object('size',byte_size,'mimetype',mime_type),null,false
    from private.media_objects m where m.status='ready' and (m.provider='s3' or not exists(
      select from storage.objects s where (s.bucket_id,s.name)=(m.logical_bucket,m.logical_path)));
revoke all on private.media_storage_objects from public,anon,authenticated,service_role;

create function private.media_object_exists(p_bucket text,p_path text,p_owner_id uuid default null,p_require_metadata boolean default false)
returns boolean language sql stable set search_path='' as $$
  select exists(select from private.media_storage_objects where bucket_id=p_bucket and name=p_path
    and archived_at is null and not coalesce(is_delete_marker,false)
    and (p_owner_id is null or owner_id=p_owner_id::text)
    and (not p_require_metadata or (metadata->>'mimetype' is not null and jsonb_typeof(metadata->'size')='number')))
$$;

create or replace function private.customer_portal_chat_object_exists(p_path text) returns boolean
language sql stable security invoker set search_path='' as $$
  select private.media_object_exists('stallrun-field-chat',p_path)
$$;
create or replace function private.customer_portal_demand_object_exists(p_path text) returns boolean
language sql stable security invoker set search_path='' as $$
  select private.media_object_exists('stallrun-demand-images',p_path)
$$;

-- Transform only the relation in the installed definitions. This preserves later fixes and grants,
-- including the renamed purchase base and the public-intake notice ownership checks.
do $$
declare f record; definition text;
begin
  for f in select oid,proname from pg_proc where pronamespace='private'::regnamespace and proname=any(array[
    'apply_activity_map_for_day','customer_portal_check_image_access',
    'field_task_location_command','list_field_chat_author_avatars',
    'list_hall_map_backgrounds','record_field_booth_purchase_base','replace_event_map','save_map_draft',
    'task_booth_edit_images','task_entry_images','write_field_chat_room_message_with_marks','write_field_scoped_task_comment',
    'can_read_field_chat_avatar']) and prosrc like '%storage.objects%'
  loop
    definition:=replace(pg_get_functiondef(f.oid),'storage.objects','private.media_storage_objects');
    if f.proname in ('apply_activity_map_for_day','list_hall_map_backgrounds','replace_event_map','save_map_draft') then
      definition:=replace(definition,'between 1 and 8388608','between 1 and 20971520');
    end if;
    execute definition;
  end loop;
end $$;

create function private.media_allowed(p_bucket text,p_path text,p_write boolean,p_owner text)
returns boolean language sql stable set search_path='' as $$
  select auth.uid() is not null and private.media_safe_path(p_path) and case p_bucket
    when 'stallrun-account-avatars' then
      ((auth.jwt()->>'is_anonymous')='false' and split_part(p_path,'/',1)=auth.uid()::text and
        case when p_write then split_part(p_path,'/',2) ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(jpg|png|webp)$'
          and array_length(string_to_array(p_path,'/'),1)=2 else p_owner=auth.uid()::text end)
      or (not p_write and private.can_read_field_chat_avatar(p_path,p_owner))
    when 'stallrun-booth-notes' then case when p_write then private.field_photo_allowed(p_path,true) else private.can_read_booth_purchase_image(p_path) end
    when 'stallrun-demand-images' then private.field_demand_image_allowed(p_path,p_write) or
      case when p_write then private.can_upload_temporary_product_image(p_path) else private.can_read_order_note_image(p_path) end
    when 'stallrun-event-maps' then ((p_write or p_owner=auth.uid()::text) and private.can_access_event_map_image(p_path,true,true))
      or (not p_write and p_path ~ '^([0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/){2}[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        and exists(select from public.event_maps m where m.team_id::text=split_part(p_path,'/',1)
        and m.event_id::text=split_part(p_path,'/',2) and m.template_snapshot #>> '{background,path}'=p_path
        and (private.can_read_event(m.team_id,m.event_id) or private.my_event_day_operation(m.team_id,m.event_id,m.event_day))))
    when 'stallrun-field-chat' then private.can_access_field_chat_image(p_path,p_write)
    when 'stallrun-field-photos' then private.field_photo_allowed(p_path,p_write)
    when 'stallrun-field-task-comments' then private.can_access_field_task_comment_image(p_path,p_write)
    when 'stallrun-map-drafts' then case when p_write then private.can_upload_map_draft_image(p_path) else
      private.can_access_map_draft_image(p_path) or exists(select from public.event_maps m
        where m.template_snapshot #>> '{background,bucket}'=p_bucket and m.template_snapshot #>> '{background,path}'=p_path
          and (private.can_read_event(m.team_id,m.event_id) or private.my_event_day_operation(m.team_id,m.event_id,m.event_day))) end
    when 'stallrun-portal-notice-images' then private.can_manage_portal_notice_image(p_path,p_write)
    else false end
$$;

create function public.media_authorize_upload(p_bucket text,p_path text,p_mime_type text,p_byte_size bigint,p_sha256 text default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=auth.uid(); obj record;
begin
  if private.media_allowed(p_bucket,p_path,true,actor::text) is not true then raise insufficient_privilege; end if;
  if not exists(select from storage.buckets where id=p_bucket and p_mime_type=any(allowed_mime_types)
    and p_byte_size between 1 and file_size_limit) or (p_sha256 is not null and p_sha256 !~ '^[0-9a-f]{64}$') then
    raise invalid_parameter_value; end if;
  select owner_id,metadata into obj from private.media_storage_objects where bucket_id=p_bucket and name=p_path
    and archived_at is null and not coalesce(is_delete_marker,false) limit 1;
  if found then
    if p_bucket='stallrun-map-drafts' then
      if (obj.metadata->>'mimetype' in ('image/png','image/jpeg','image/webp')
        and case when obj.metadata->>'size' ~ '^[0-9]{1,8}$' then (obj.metadata->>'size')::integer between 1 and 20971520
          else false end) is not true then raise serialization_failure; end if;
    elsif obj.owner_id is distinct from actor::text then raise insufficient_privilege; end if;
    return jsonb_build_object('status','already_exists');
  end if;
  return jsonb_build_object('status','authorized','ownerId',actor);
end $$;

create function private.media_check_paths(p_paths text[]) returns void language plpgsql immutable set search_path='' as $$
begin
  if p_paths is null or cardinality(p_paths)>100 or exists(select from unnest(p_paths) path where private.media_safe_path(path) is not true)
  then raise invalid_parameter_value; end if;
end $$;

create function private.media_read_result(p_bucket text,p_paths text[]) returns jsonb language sql stable set search_path='' as $$
  with paths as (select distinct path from unnest(p_paths) path), matches as (
    select path,o.id,o.object_key,o.storage_bucket from paths left join private.media_objects o
      on o.logical_bucket=p_bucket and o.logical_path=path and o.status='ready' and o.provider='s3')
  select jsonb_build_object('objects',coalesce(jsonb_agg(jsonb_build_object('logical_path',path,'object_key',object_key,
    'storage_bucket',storage_bucket)) filter(where id is not null),'[]'),
    'fallbackPaths',coalesce(jsonb_agg(path) filter(where id is null),'[]')) from matches
$$;

create function public.media_authorize_reads(p_bucket text,p_paths text[]) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform private.media_check_paths(p_paths);
  return private.media_read_result(p_bucket,array(select path from unnest(p_paths) path where private.media_allowed(p_bucket,path,false,
    (select owner_id from private.media_storage_objects where bucket_id=p_bucket and name=path
      and archived_at is null and not coalesce(is_delete_marker,false) limit 1))));
end $$;

create function public.media_list_field_photos(p_team_id uuid,p_event_id uuid,p_task_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare prefix text:=p_team_id::text||'/'||p_event_id::text||'/'||p_task_id::text||'/';
begin
  if private.field_photo_allowed(prefix||auth.uid()::text||'-'||auth.uid()::text,false) is not true then raise insufficient_privilege; end if;
  return (select coalesce(jsonb_agg(to_jsonb(photo) order by created_at desc,logical_path),'[]') from (
    select logical_path,byte_size,created_at from private.media_objects where logical_bucket='stallrun-field-photos'
      and status='ready' and provider='s3' and logical_path like prefix||'%' order by created_at desc,logical_path limit 100) photo);
end $$;

create function public.media_list_event_field_photos(p_team_id uuid,p_event_id uuid,p_after_path text default null,p_limit integer default 100)
returns jsonb language sql stable security definer set search_path='' as $$
  with page as materialized (
    select logical_path,byte_size from private.media_objects
    where logical_bucket='stallrun-field-photos' and provider='s3' and status='ready'
      and logical_path like p_team_id::text||'/'||p_event_id::text||'/%'
      and logical_path collate "C" > coalesce(p_after_path,'')
      and private.field_photo_allowed(logical_path,false)
    order by logical_path collate "C" limit least(100,greatest(1,coalesce(p_limit,100)))+1
  ), items as (
    select * from page order by logical_path collate "C" limit least(100,greatest(1,coalesce(p_limit,100)))
  ), more as (select count(*)>(select count(*) from items) as has_more from page)
  select jsonb_build_object('items',coalesce((select jsonb_agg(to_jsonb(i) order by logical_path collate "C") from items i),'[]'),
    'hasMore',has_more,'nextCursor',case when has_more then (select max(logical_path collate "C") from items) end) from more
$$;
revoke all on function public.media_list_event_field_photos(uuid,uuid,text,integer) from public,anon,authenticated,service_role;
grant execute on function public.media_list_event_field_photos(uuid,uuid,text,integer) to authenticated;

create function public.media_authorize_draft_discard(p_bucket text,p_paths text[]) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
begin
  perform private.media_check_paths(p_paths);
  if p_bucket<>'stallrun-portal-notice-images' or auth.uid() is null then raise insufficient_privilege; end if;
  return private.media_read_result(p_bucket,array(select path from unnest(p_paths) path where private.can_manage_portal_notice_image(path,false)
    and not private.customer_portal_notice_image_in_use(path)));
end $$;

create function public.customer_portal_authorize_notice_image_reads(p_token text,p_kind text,p_paths text[]) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare notice jsonb;
begin
  perform private.media_check_paths(p_paths);
  case p_kind
    when 'portal' then notice:=private.customer_portal_effective_notice(private.customer_portal_resolve(p_token,false));
    when 'intake' then notice:=private.customer_portal_intake_notice(private.customer_portal_intake_resolve(p_token));
    else raise invalid_parameter_value;
  end case;
  return private.media_read_result('stallrun-portal-notice-images',array(select path from unnest(p_paths) path where (notice->'images') ? path));
end $$;

create function public.media_register_pending_upload(p_bucket text,p_path text,p_storage_bucket text,p_object_key text,p_region text,
  p_owner_id uuid,p_team_id uuid,p_event_id uuid,p_mime_type text,p_byte_size bigint,p_sha256 text default null)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare existing private.media_objects; cutoff timestamptz:=clock_timestamp()-interval '10 minutes';
begin
  if p_owner_id is null then
    -- A durable reservation lets the existing portal cleanup recover a crash between PUT and registration.
    if not (p_bucket='stallrun-demand-images' and exists(select from private.customer_portal_demand_uploads
        where (team_id,event_id,storage_path,byte_size,mime_type)=(p_team_id,p_event_id,p_path,p_byte_size,p_mime_type)
          and deleted_at is null and uploaded_at is null))
      and not (p_bucket='stallrun-field-chat' and exists(select from private.customer_portal_chat_uploads
        where (team_id,event_id,storage_path,byte_size,mime_type,sha256)=(p_team_id,p_event_id,p_path,p_byte_size,p_mime_type,p_sha256)
          and deleted_at is null and uploaded_at is null)) then raise insufficient_privilege; end if;
  else
    perform pg_advisory_xact_lock(hashtextextended(p_owner_id::text,1));
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_bucket||'/'||p_path,2));
  select * into existing from private.media_objects where logical_bucket=p_bucket and logical_path=p_path for update;
  if existing.status='ready' then
    if p_bucket='stallrun-map-drafts' then
      if existing.mime_type not in ('image/png','image/jpeg','image/webp') or existing.byte_size not between 1 and 20971520 then
        raise serialization_failure; end if;
    elsif existing.owner_id is distinct from p_owner_id then raise insufficient_privilege; end if;
    return jsonb_build_object('status','already_exists');
  end if;
  if existing.status='pending' then
    if existing.owner_id is not distinct from p_owner_id
      and (existing.byte_size,existing.mime_type,existing.sha256,existing.storage_bucket,existing.object_key)
        is not distinct from (p_byte_size,p_mime_type,p_sha256,p_storage_bucket,p_object_key) then
      if existing.created_at<=cutoff and p_owner_id is not null
        and (select count(*) from private.media_objects where owner_id=p_owner_id and status='pending' and created_at>cutoff)>=60 then
        raise exception 'Too many pending uploads' using errcode='54000'; end if;
      update private.media_objects set created_at=clock_timestamp() where id=existing.id;
      return jsonb_build_object('id',existing.id,'status','pending');
    end if;
    if existing.created_at>cutoff then
      if p_bucket='stallrun-map-drafts' and existing.owner_id is distinct from p_owner_id then raise serialization_failure; end if;
      if existing.owner_id is distinct from p_owner_id then raise insufficient_privilege; end if;
      raise serialization_failure;
    end if;
    if existing.owner_id is not null and existing.storage_deleted_at is null then
      return jsonb_build_object('status','cleanup_required','id',existing.id,'owner_id',existing.owner_id,
        'storage_bucket',existing.storage_bucket,'object_key',existing.object_key);
    end if;
  end if;
  if existing.status in ('aborted','discarded') and existing.discarded_at>cutoff
    and (existing.storage_deleted_at is null or existing.status='discarded') then raise serialization_failure; end if;
  if existing.status='aborted' and existing.storage_deleted_at is null and existing.owner_id is not null then
    return jsonb_build_object('status','cleanup_required','id',existing.id,'owner_id',existing.owner_id,
      'storage_bucket',existing.storage_bucket,'object_key',existing.object_key);
  end if;
  if existing.owner_id is distinct from p_owner_id and existing.created_at>cutoff then raise insufficient_privilege; end if;
  if (select count(*) from private.media_objects where owner_id=p_owner_id and status='pending' and created_at>cutoff)>=60 then
    raise exception 'Too many pending uploads' using errcode='54000'; end if;
  insert into private.media_objects(logical_bucket,logical_path,provider,storage_bucket,object_key,region,owner_id,team_id,event_id,
    mime_type,byte_size,sha256,status)
  values(p_bucket,p_path,'s3',p_storage_bucket,p_object_key,p_region,p_owner_id,p_team_id,p_event_id,p_mime_type,p_byte_size,p_sha256,'pending')
  on conflict(logical_bucket,logical_path) do update set id=excluded.id,storage_bucket=excluded.storage_bucket,object_key=excluded.object_key,
    region=excluded.region,owner_id=excluded.owner_id,team_id=excluded.team_id,event_id=excluded.event_id,mime_type=excluded.mime_type,
    byte_size=excluded.byte_size,sha256=excluded.sha256,status='pending',etag=null,provider='s3',verified_at=null,
    created_at=clock_timestamp(),discarded_at=null,storage_deleted_at=null returning * into existing;
  return jsonb_build_object('id',existing.id,'status','pending');
end $$;

create function public.media_get_upload(p_upload_id uuid,p_owner_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select to_jsonb(o) from private.media_objects o where id=p_upload_id and owner_id=p_owner_id and (status in ('pending','ready') or (status='aborted' and storage_deleted_at is null))
$$;

create function public.media_finalize_upload(p_upload_id uuid,p_owner_id uuid,p_verified_byte_size bigint,p_etag text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  update private.media_objects set status='ready',verified_at=clock_timestamp(),etag=p_etag
    where id=p_upload_id and owner_id=p_owner_id and status='pending' and byte_size=p_verified_byte_size;
  if not found then raise serialization_failure; end if;
  return '{"status":"ready"}';
end $$;

create function public.media_abort_pending_upload(p_upload_id uuid,p_owner_id uuid,p_storage_deleted boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare obj private.media_objects;
begin
  if p_storage_deleted then
    update private.media_objects set storage_deleted_at=clock_timestamp() where id=p_upload_id and owner_id=p_owner_id and status='aborted'
      returning * into obj;
  else
    update private.media_objects set status='aborted',discarded_at=clock_timestamp()
      where id=p_upload_id and owner_id=p_owner_id and (status='pending' or (status='aborted' and storage_deleted_at is null)) returning * into obj;
  end if;
  if obj.id is null then raise serialization_failure; end if;
  return to_jsonb(obj);
end $$;

create function public.media_register_ready_object(p_bucket text,p_path text,p_storage_bucket text,p_object_key text,p_region text,
  p_owner_id uuid,p_team_id uuid,p_event_id uuid,p_mime_type text,p_byte_size bigint,p_sha256 text default null,p_etag text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare obj uuid;
begin
  insert into private.media_objects(logical_bucket,logical_path,provider,storage_bucket,object_key,region,owner_id,team_id,event_id,
    mime_type,byte_size,sha256,etag,status,verified_at)
  values(p_bucket,p_path,'s3',p_storage_bucket,p_object_key,p_region,p_owner_id,p_team_id,p_event_id,p_mime_type,p_byte_size,p_sha256,
    p_etag,'ready',clock_timestamp())
  on conflict(logical_bucket,logical_path) do update set status='ready',verified_at=clock_timestamp(),etag=excluded.etag
    where media_objects.status='pending' and media_objects.owner_id is null and excluded.owner_id is null
      and (media_objects.storage_bucket,media_objects.object_key,media_objects.byte_size,media_objects.mime_type,media_objects.sha256)
        is not distinct from (excluded.storage_bucket,excluded.object_key,excluded.byte_size,excluded.mime_type,excluded.sha256)
    returning id into obj;
  if obj is null then raise serialization_failure; end if;
  return jsonb_build_object('id',obj,'status','ready');
end $$;

create function public.media_lookup_objects(p_bucket text,p_paths text[]) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.media_check_paths(p_paths);
  return private.media_read_result(p_bucket,p_paths);
end $$;

-- Recheck references independently of auth.uid() when the service acknowledges a manager's claim.
create function private.media_notice_referenced(v_team uuid,v_event uuid,p_name text)
returns boolean language sql stable set search_path='' as $$
  select exists(select from private.customer_portal_event_settings s
      where (s.team_id,s.event_id)=(v_team,v_event) and s.notice_images ? p_name)
    or exists(select from private.customer_portal_profiles p
      where (p.team_id,p.event_id)=(v_team,v_event) and p.notice_images ? p_name)
    or exists(select from private.customer_portal_intake_links i where (i.team_id,i.event_id)=(v_team,v_event) and i.revoked_at is null and i.notice_override_images ? p_name)
    or exists(select from private.customer_portal_links l
      where (l.team_id,l.event_id)=(v_team,v_event) and l.revoked_at is null and l.notice_override_images ? p_name)
$$;
revoke all on function private.media_notice_referenced(uuid,uuid,text) from public,anon,authenticated,service_role;

create or replace function private.customer_portal_notice_image_in_use(p_name text) returns boolean
language plpgsql volatile security definer set search_path='' as $$
declare
  v_team uuid;
  v_event uuid;
begin
  if private.can_manage_portal_notice_image(p_name,false) is not true then return false; end if;
  v_team := split_part(p_name,'/',1)::uuid;
  v_event := split_part(p_name,'/',2)::uuid;
  -- Notice writes hold FOR UPDATE on this event. Check references after any pending write commits.
  perform 1 from public.events where (team_id,id)=(v_team,v_event) for key share;
  return private.media_notice_referenced(v_team,v_event,p_name);
end $$;

-- Claim before external DELETE. Portal cleanup requires the existing reservation's discard claim;
-- the event lock serializes this check with attaching an image or saving a notice.
create function public.media_mark_discarded(p_bucket text,p_paths text[],p_storage_deleted boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare path text; obj private.media_objects; objects jsonb:='[]'; fallback text[]:='{}'; deleted text[]:='{}'; team uuid; event uuid;
begin
  perform private.media_check_paths(p_paths);
  if p_bucket not in ('stallrun-portal-notice-images','stallrun-field-chat','stallrun-demand-images') then raise insufficient_privilege; end if;
  for path in select distinct p from unnest(p_paths) p order by p loop
    if p_bucket='stallrun-portal-notice-images' then
      if not private.customer_portal_valid_image_path(path) then continue; end if;
      team:=split_part(path,'/',1)::uuid; event:=split_part(path,'/',2)::uuid;
    else
      if (p_bucket='stallrun-demand-images' and private.customer_portal_demand_image_path(path) is null)
        or (p_bucket='stallrun-field-chat' and private.customer_portal_chat_image_path(path) is null) then continue; end if;
      team:=split_part(path,'/',2)::uuid; event:=split_part(path,'/',3)::uuid;
    end if;
    perform from public.events where (team_id,id)=(team,event) for update;
    if not found then continue; end if;
    case p_bucket
      when 'stallrun-portal-notice-images' then
        if private.media_notice_referenced(team,event,path) then continue; end if;
      when 'stallrun-demand-images' then
        if not exists(select from private.customer_portal_demand_uploads where (team_id,event_id)=(team,event) and storage_path=path and deleted_at is not null)
          or private.customer_portal_demand_image_in_use(team,event,path) then continue; end if;
      when 'stallrun-field-chat' then
        if not exists(select from private.customer_portal_chat_uploads where (team_id,event_id)=(team,event) and storage_path=path and deleted_at is not null)
          or private.customer_portal_chat_image_in_use(team,event,path) then continue; end if;
    end case;
    select * into obj from private.media_objects where logical_bucket=p_bucket and logical_path=path for update;
    if obj.id is null or obj.provider='supabase' then fallback:=array_append(fallback,path); continue; end if;
    if (obj.status not in ('ready','discarded') and not (obj.status='pending' and obj.owner_id is null and p_bucket<>'stallrun-portal-notice-images')) or (p_storage_deleted and obj.status<>'discarded') then continue; end if;
    if not p_storage_deleted and obj.status='discarded' then
      if obj.storage_deleted_at is not null then deleted:=array_append(deleted,path); continue; end if;
      if obj.discarded_at>clock_timestamp()-interval '10 minutes' then continue; end if;
    end if;
    update private.media_objects set status='discarded',discarded_at=case when p_storage_deleted then discarded_at else clock_timestamp() end,
      storage_deleted_at=case when p_storage_deleted then clock_timestamp() else storage_deleted_at end where id=obj.id;
    objects:=objects||jsonb_build_array(jsonb_build_object('logical_path',path,'object_key',obj.object_key,'storage_bucket',obj.storage_bucket));
  end loop;
  return jsonb_build_object('objects',objects,'fallbackPaths',fallback) ||
    case when cardinality(deleted)>0 then jsonb_build_object('deletedPaths',deleted) else '{}'::jsonb end;
end $$;

revoke all on function private.media_safe_path(text),private.media_object_exists(text,text,uuid,boolean),
  private.media_allowed(text,text,boolean,text),private.media_check_paths(text[]),private.media_read_result(text,text[])
  from public,anon,authenticated,service_role;

revoke all on function public.media_authorize_upload(text,text,text,bigint,text) from public,anon,authenticated,service_role;
grant execute on function public.media_authorize_upload(text,text,text,bigint,text) to authenticated;
revoke all on function public.media_authorize_reads(text,text[]) from public,anon,authenticated,service_role;
grant execute on function public.media_authorize_reads(text,text[]) to authenticated;
revoke all on function public.media_list_field_photos(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.media_list_field_photos(uuid,uuid,uuid) to authenticated;
revoke all on function public.media_authorize_draft_discard(text,text[]) from public,anon,authenticated,service_role;
grant execute on function public.media_authorize_draft_discard(text,text[]) to authenticated;
revoke all on function public.customer_portal_authorize_notice_image_reads(text,text,text[]) from public,anon,authenticated,service_role;
grant execute on function public.customer_portal_authorize_notice_image_reads(text,text,text[]) to service_role;
revoke all on function public.media_register_pending_upload(text,text,text,text,text,uuid,uuid,uuid,text,bigint,text) from public,anon,authenticated,service_role;
grant execute on function public.media_register_pending_upload(text,text,text,text,text,uuid,uuid,uuid,text,bigint,text) to service_role;
revoke all on function public.media_get_upload(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.media_get_upload(uuid,uuid) to service_role;
revoke all on function public.media_finalize_upload(uuid,uuid,bigint,text) from public,anon,authenticated,service_role;
grant execute on function public.media_finalize_upload(uuid,uuid,bigint,text) to service_role;
revoke all on function public.media_abort_pending_upload(uuid,uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function public.media_abort_pending_upload(uuid,uuid,boolean) to service_role;
revoke all on function public.media_register_ready_object(text,text,text,text,text,uuid,uuid,uuid,text,bigint,text,text) from public,anon,authenticated,service_role;
grant execute on function public.media_register_ready_object(text,text,text,text,text,uuid,uuid,uuid,text,bigint,text,text) to service_role;
revoke all on function public.media_lookup_objects(text,text[]) from public,anon,authenticated,service_role;
grant execute on function public.media_lookup_objects(text,text[]) to service_role;
revoke all on function public.media_mark_discarded(text,text[],boolean) from public,anon,authenticated,service_role;
grant execute on function public.media_mark_discarded(text,text[],boolean) to service_role;

notify pgrst,'reload schema';
commit;
