begin;

create function private.customer_portal_default_field_policy() returns jsonb
language sql immutable security invoker set search_path = '' as $$
  select '{"allowAdd":true,"allowRemove":true,"referenceUnitPriceMinor":"optional","maxUnitPriceMinor":"optional","priority":"optional","note":"optional"}'::jsonb;
$$;

create function private.customer_portal_valid_field_policy(p_policy jsonb) returns boolean
language sql immutable security invoker set search_path = '' as $$
  select case when jsonb_typeof(p_policy) is distinct from 'object' then false else
    p_policy ?& array['allowAdd','allowRemove','referenceUnitPriceMinor','maxUnitPriceMinor','priority','note']
    and p_policy - array['allowAdd','allowRemove','referenceUnitPriceMinor','maxUnitPriceMinor','priority','note'] = '{}'::jsonb
    and jsonb_typeof(p_policy->'allowAdd') = 'boolean' and jsonb_typeof(p_policy->'allowRemove') = 'boolean'
    and not exists (select from unnest(array['referenceUnitPriceMinor','maxUnitPriceMinor','priority','note']) k
      where jsonb_typeof(p_policy->k) is distinct from 'string' or p_policy->>k not in ('hidden','optional','required'))
  end;
$$;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('stallrun-portal-notice-images','stallrun-portal-notice-images',true,8388608,
  array['image/jpeg','image/png','image/webp','image/gif'])
on conflict (id) do update set public=excluded.public,file_size_limit=excluded.file_size_limit,
  allowed_mime_types=excluded.allowed_mime_types;

create function private.customer_portal_valid_image_path(p_name text) returns boolean
language sql immutable strict security invoker set search_path='' as $$
  select p_name collate "C" ~ format('^(%s/){3}%s\.(jpg|jpeg|png|webp|gif)$',u,u)
  from (values ('[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')) pattern(u);
$$;

create function private.can_manage_portal_notice_image(p_name text,p_require_owner boolean) returns boolean
language plpgsql stable security definer set search_path='' as $$
declare parts text[] := string_to_array(p_name,'/');
begin
  if private.customer_portal_valid_image_path(p_name) is not true then return false; end if;
  return private.can_manage_event(parts[1]::uuid,parts[2]::uuid)
    and (not p_require_owner or parts[3]::uuid=(select auth.uid()));
end $$;
revoke all on function private.can_manage_portal_notice_image(text,boolean) from public,anon,authenticated,service_role;
grant execute on function private.can_manage_portal_notice_image(text,boolean) to authenticated;

drop policy if exists customer_portal_notice_images_insert on storage.objects;
create policy customer_portal_notice_images_insert on storage.objects for insert to authenticated
  with check (bucket_id='stallrun-portal-notice-images' and owner_id=(select auth.uid())::text
    and private.can_manage_portal_notice_image(name,true));
drop policy if exists customer_portal_notice_images_select on storage.objects;
create policy customer_portal_notice_images_select on storage.objects for select to authenticated
  using (bucket_id='stallrun-portal-notice-images' and private.can_manage_portal_notice_image(name,false));

create function private.customer_portal_valid_notice_images(p_images jsonb,p_team uuid,p_event uuid) returns boolean
language sql immutable security invoker set search_path='' as $$
  select case when jsonb_typeof(p_images) is distinct from 'array' then false else
    jsonb_array_length(p_images)<=6 and (select count(*)=count(distinct image)
      and coalesce(bool_and(jsonb_typeof(image)='string' and private.customer_portal_valid_image_path(image #>> '{}')
        and starts_with(image #>> '{}',p_team::text||'/'||p_event::text||'/')),true)
      from jsonb_array_elements(p_images) image)
  end;
$$;

create function private.customer_portal_check_image_access(p_images jsonb,p_team uuid,p_event uuid,p_actor uuid) returns void
language plpgsql stable security invoker set search_path='' as $$
begin
  if exists (select from jsonb_array_elements_text(p_images) path where not exists (
    select from storage.objects o where o.bucket_id='stallrun-portal-notice-images' and o.name=path and (
      o.owner_id=p_actor::text
      or exists (select from private.customer_portal_event_settings s where (s.team_id,s.event_id)=(p_team,p_event) and s.notice_images ? path)
      or exists (select from private.customer_portal_profiles p where (p.team_id,p.event_id)=(p_team,p_event) and p.archived_at is null and p.notice_images ? path)
      or exists (select from private.customer_portal_links l where (l.team_id,l.event_id)=(p_team,p_event) and l.revoked_at is null and l.notice_override_images ? path)
    ))) then
    raise exception 'This portal notice image is unavailable.' using errcode='42501';
  end if;
end $$;

create function private.customer_portal_parse_notice(p_notice jsonb,p_team uuid,p_event uuid,p_actor uuid)
returns table(enabled boolean, title text, body text, images jsonb)
language plpgsql stable security invoker set search_path = '' as $$
begin
  if jsonb_typeof(p_notice) is distinct from 'object'
    or not (p_notice ?& array['enabled','title','body']) or p_notice - array['enabled','title','body','images'] <> '{}'::jsonb
    or jsonb_typeof(p_notice->'enabled') is distinct from 'boolean'
    or jsonb_typeof(p_notice->'title') is distinct from 'string'
    or jsonb_typeof(p_notice->'body') is distinct from 'string' then
    raise exception 'Invalid portal notice.' using errcode='22023';
  end if;
  enabled := (p_notice->>'enabled')::boolean;
  title := p_notice->>'title';
  body := p_notice->>'body';
  if title collate "C" ~ U&'[\0001-\001F\007F-\009F]' or body collate "C" ~ U&'[\0001-\0008\000B\000C\000E-\001F\007F-\009F]' then
    raise exception 'Invalid control character in portal notice.' using errcode='22023';
  end if;
  title := private.task_entry_customer_name(title);
  body := private.task_entry_customer_name(body);
  images := coalesce(p_notice->'images','[]'::jsonb);
  if not private.customer_portal_valid_notice_images(images,p_team,p_event) then
    raise exception 'Invalid portal notice images.' using errcode='22023';
  end if;
  perform private.customer_portal_check_image_access(images,p_team,p_event,p_actor);
  if length(title)>120 or length(body)>4000 or (enabled and (title='' or (body='' and images='[]'::jsonb))) then
    raise exception 'Invalid portal notice title or body.' using errcode='22023';
  end if;
  return next;
end $$;

create function private.customer_portal_parse_profile_text(p_name jsonb,p_description jsonb)
returns table(name text,description text)
language plpgsql immutable security invoker set search_path = '' as $$
begin
  if jsonb_typeof(p_name) is distinct from 'string' or jsonb_typeof(p_description) not in ('string','null') then
    raise exception 'Invalid profile name or description.' using errcode='22023';
  end if;
  name := p_name #>> '{}';
  description := coalesce(p_description #>> '{}','');
  if name collate "C" ~ U&'[\0001-\001F\007F-\009F]' or description collate "C" ~ U&'[\0001-\0008\000B\000C\000E-\001F\007F-\009F]' then
    raise exception 'Invalid control character in portal profile.' using errcode='22023';
  end if;
  name := private.task_entry_customer_name(name);
  if length(name) not between 1 and 80 or length(btrim(name)) not between 1 and 80 or length(description)>300 then
    raise exception 'Invalid profile name or description.' using errcode='22023';
  end if;
  return next;
end $$;

create table private.customer_portal_profiles (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null,
  event_id uuid not null,
  name text not null check (length(btrim(name)) between 1 and 80),
  description text not null default '' check (length(description)<=300),
  is_default boolean not null default false,
  access_mode text not null default 'editable' check (access_mode in ('read_only','editable')),
  default_expiry_days integer check (default_expiry_days between 1 and 365),
  field_policy jsonb not null check (private.customer_portal_valid_field_policy(field_policy)),
  notice_enabled boolean not null default false,
  notice_title text not null default '' check (length(notice_title)<=120),
  notice_body text not null default '' check (length(notice_body)<=4000),
  notice_images jsonb not null default '[]'::jsonb check (private.customer_portal_valid_notice_images(notice_images,team_id,event_id)),
  notice_version integer not null default 0 check (notice_version>=0),
  revision integer not null default 1 check (revision>0),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now(),
  archived_at timestamptz,
  foreign key (team_id,event_id) references public.events(team_id,id),
  unique (team_id,event_id,id),
  check (not notice_enabled or (private.task_entry_customer_name(notice_title)<>'' and (private.task_entry_customer_name(notice_body)<>'' or jsonb_array_length(notice_images)>0) and notice_version>=1)),
  check (archived_at is null or not is_default)
);
create unique index customer_portal_profiles_one_default on private.customer_portal_profiles(team_id,event_id)
  where is_default and archived_at is null;
create unique index customer_portal_profiles_unique_name on private.customer_portal_profiles(team_id,event_id,lower(btrim(name)))
  where archived_at is null;
create index customer_portal_profiles_event_idx on private.customer_portal_profiles(team_id,event_id,is_default desc,updated_at desc)
  where archived_at is null;
alter table private.customer_portal_profiles enable row level security;
revoke all on private.customer_portal_profiles from public, anon, authenticated, service_role;
create policy deny_clients on private.customer_portal_profiles for all to anon, authenticated using (false) with check (false);

create table private.customer_portal_event_settings (
  team_id uuid not null,
  event_id uuid not null,
  default_access_mode text not null default 'read_only' check (default_access_mode in ('read_only','editable')),
  default_expiry_days integer check (default_expiry_days between 1 and 365),
  field_policy jsonb not null check (private.customer_portal_valid_field_policy(field_policy)),
  notice_enabled boolean not null default false,
  notice_title text not null default '' check (length(notice_title)<=120),
  notice_body text not null default '' check (length(notice_body)<=4000),
  notice_images jsonb not null default '[]'::jsonb check (private.customer_portal_valid_notice_images(notice_images,team_id,event_id)),
  notice_version integer not null default 0 check (notice_version>=0),
  source_profile_id uuid,
  source_profile_name text,
  revision integer not null default 1 check (revision>0),
  updated_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now(),
  primary key (team_id,event_id),
  foreign key (team_id,event_id) references public.events(team_id,id),
  foreign key (team_id,event_id,source_profile_id) references private.customer_portal_profiles(team_id,event_id,id),
  check (not notice_enabled or (private.task_entry_customer_name(notice_title)<>'' and (private.task_entry_customer_name(notice_body)<>'' or jsonb_array_length(notice_images)>0) and notice_version>=1)),
  check ((source_profile_id is null)=(source_profile_name is null))
);
create index customer_portal_event_settings_profile_idx on private.customer_portal_event_settings(team_id,event_id,source_profile_id)
  where source_profile_id is not null;
alter table private.customer_portal_event_settings enable row level security;
revoke all on private.customer_portal_event_settings from public, anon, authenticated, service_role;
create policy deny_clients on private.customer_portal_event_settings for all to anon, authenticated using (false) with check (false);

alter table private.customer_portal_links
  add column field_policy_override jsonb check (field_policy_override is null or private.customer_portal_valid_field_policy(field_policy_override)),
  add column notice_override_enabled boolean,
  add column notice_override_title text,
  add column notice_override_body text,
  add column notice_override_images jsonb,
  add column notice_override_version integer not null default 0 check (notice_override_version>=0),
  add constraint customer_portal_links_notice_override_check check (
    (notice_override_enabled is null and notice_override_title is null and notice_override_body is null and notice_override_images is null)
    or (notice_override_enabled is not null and notice_override_title is not null and notice_override_body is not null
      and private.customer_portal_valid_notice_images(notice_override_images,team_id,event_id)
      and length(notice_override_title)<=120 and length(notice_override_body)<=4000
      and (not notice_override_enabled or (private.task_entry_customer_name(notice_override_title)<>''
        and (private.task_entry_customer_name(notice_override_body)<>'' or jsonb_array_length(notice_override_images)>0)
        and notice_override_version>=1))));

create function private.customer_portal_notice_image_in_use(p_name text) returns boolean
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
  return exists(select from private.customer_portal_event_settings s
      where (s.team_id,s.event_id)=(v_team,v_event) and s.notice_images ? p_name)
    or exists(select from private.customer_portal_profiles p
      where (p.team_id,p.event_id)=(v_team,v_event) and p.notice_images ? p_name)
    or exists(select from private.customer_portal_links l
      where (l.team_id,l.event_id)=(v_team,v_event) and l.revoked_at is null and l.notice_override_images ? p_name);
end $$;
revoke all on function private.customer_portal_notice_image_in_use(text) from public,anon,authenticated,service_role;
grant execute on function private.customer_portal_notice_image_in_use(text) to authenticated;

drop policy if exists customer_portal_notice_images_delete on storage.objects;
create policy customer_portal_notice_images_delete on storage.objects for delete to authenticated
  using (bucket_id='stallrun-portal-notice-images' and private.can_manage_portal_notice_image(name,false)
    and not private.customer_portal_notice_image_in_use(name));

create function private.customer_portal_effective_field_policy(l private.customer_portal_links) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select coalesce(l.field_policy_override, (select s.field_policy from private.customer_portal_event_settings s
    where (s.team_id,s.event_id)=(l.team_id,l.event_id)), private.customer_portal_default_field_policy());
$$;

create function private.customer_portal_effective_notice(l private.customer_portal_links) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('title',title,'body',body,'images',images,'version',version,
    'contentHash',encode(sha256(convert_to(title || E'\n' || body || E'\n' || images::text,'UTF8')),'hex'))
  from (
    select l.notice_override_title as title,l.notice_override_body as body,l.notice_override_images as images,l.notice_override_version as version
    where l.notice_override_enabled
    union all
    select s.notice_title,s.notice_body,s.notice_images,s.notice_version from private.customer_portal_event_settings s
    where l.notice_override_enabled is null and (s.team_id,s.event_id)=(l.team_id,l.event_id) and s.notice_enabled
  ) notice;
$$;

create function private.customer_portal_event_settings_json(p_team_id uuid,p_event_id uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('configured',s.event_id is not null,'revision',coalesce(s.revision,0),
    'defaultAccessMode',coalesce(s.default_access_mode,'read_only'),
    'defaultExpiryDays',case when s.event_id is null then 30 else s.default_expiry_days end,
    'fieldPolicy',coalesce(s.field_policy,private.customer_portal_default_field_policy()),
    'notice',jsonb_build_object('enabled',coalesce(s.notice_enabled,false),'title',coalesce(s.notice_title,''),
      'body',coalesce(s.notice_body,''),'images',coalesce(s.notice_images,'[]'::jsonb),'version',coalesce(s.notice_version,0)),
    'sourceProfileId',s.source_profile_id,
    'sourceProfileName',s.source_profile_name,'updatedAt',s.updated_at)
  from (values (p_team_id,p_event_id)) target(team_id,event_id)
  left join private.customer_portal_event_settings s using (team_id,event_id);
$$;

create function private.customer_portal_profile_json(p private.customer_portal_profiles) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('profileId',p.id,'name',p.name,'description',p.description,'isDefault',p.is_default,
    'accessMode',p.access_mode,'defaultExpiryDays',p.default_expiry_days,'fieldPolicy',p.field_policy,
    'notice',jsonb_build_object('enabled',p.notice_enabled,'title',p.notice_title,'body',p.notice_body,'images',p.notice_images,
      'version',p.notice_version),'revision',p.revision,'updatedAt',p.updated_at);
$$;

create function private.update_customer_portal_event_settings(p_team_id uuid,p_event_id uuid,p_operation_id uuid,
  p_expected_revision integer,p_settings jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.customer_portal_manager(p_team_id,p_event_id);
  v_scope text := 'manager:'||v_actor;
  v_hash text := private.customer_portal_payload_hash(jsonb_build_array(p_team_id,p_event_id,p_expected_revision,p_settings));
  v_result jsonb;
  v_existing private.customer_portal_event_settings;
  v_notice record;
  v_notice_version integer;
  v_expiry integer;
  v_profile_id uuid;
  v_profile_name text;
begin
  v_result := private.customer_portal_replay(v_scope,p_operation_id,'event_settings_updated',v_hash);
  if v_result is not null then return v_result; end if;
  if p_expected_revision is null or p_expected_revision<0 or jsonb_typeof(p_settings) is distinct from 'object'
    or p_settings-array['defaultAccessMode','defaultExpiryDays','fieldPolicy','notice','sourceProfileId']<>'{}'::jsonb
    or not (p_settings ?& array['defaultAccessMode','fieldPolicy','notice'])
    or (p_settings->>'defaultAccessMode' in ('read_only','editable')) is not true
    or not private.customer_portal_valid_field_policy(p_settings->'fieldPolicy') then
    raise exception 'Invalid portal event settings.' using errcode='22023';
  end if;
  if p_settings->'defaultExpiryDays'<>'null'::jsonb then
    v_expiry := private.field_integer(p_settings->'defaultExpiryDays',1,365);
  end if;
  select * into strict v_notice from private.customer_portal_parse_notice(p_settings->'notice',p_team_id,p_event_id,v_actor);
  if p_settings ? 'sourceProfileId' and p_settings->'sourceProfileId'<>'null'::jsonb then
    v_profile_id := private.customer_portal_uuid(p_settings->'sourceProfileId');
  end if;

  -- customer_portal_manager holds the event lock, including on the first insert.
  select * into v_existing from private.customer_portal_event_settings
    where (team_id,event_id)=(p_team_id,p_event_id) for update;
  if not (p_settings ? 'sourceProfileId') then
    v_profile_id := v_existing.source_profile_id;
    v_profile_name := v_existing.source_profile_name;
  elsif p_settings->'sourceProfileId'='null'::jsonb then
    v_profile_id := null;
    v_profile_name := null;
  else
    if v_existing.event_id is not null and v_existing.source_profile_id is not distinct from v_profile_id then
      v_profile_name := v_existing.source_profile_name;
    else
      select name into v_profile_name from private.customer_portal_profiles
        where (team_id,event_id,id)=(p_team_id,p_event_id,v_profile_id) and archived_at is null for key share;
      if not found then raise exception 'This portal profile is unavailable.' using errcode='42501'; end if;
    end if;
  end if;
  if coalesce(v_existing.revision,0) is distinct from p_expected_revision then
    raise exception 'Portal event settings changed. Refresh before saving.' using errcode='40001';
  end if;
  v_notice_version := coalesce(v_existing.notice_version,0);
  if v_notice.enabled and (v_existing.notice_enabled is distinct from true or v_notice_version=0
    or (v_existing.notice_title,v_existing.notice_body,v_existing.notice_images) is distinct from (v_notice.title,v_notice.body,v_notice.images)) then
    v_notice_version := v_notice_version+1;
  end if;
  insert into private.customer_portal_event_settings(team_id,event_id,default_access_mode,default_expiry_days,field_policy,
    notice_enabled,notice_title,notice_body,notice_images,notice_version,source_profile_id,source_profile_name,revision,updated_by,updated_at)
    values(p_team_id,p_event_id,p_settings->>'defaultAccessMode',v_expiry,p_settings->'fieldPolicy',
      v_notice.enabled,v_notice.title,v_notice.body,v_notice.images,v_notice_version,v_profile_id,v_profile_name,p_expected_revision+1,v_actor,clock_timestamp())
    on conflict (team_id,event_id) do update set default_access_mode=excluded.default_access_mode,
      default_expiry_days=excluded.default_expiry_days,field_policy=excluded.field_policy,notice_enabled=excluded.notice_enabled,
      notice_title=excluded.notice_title,notice_body=excluded.notice_body,notice_images=excluded.notice_images,notice_version=excluded.notice_version,
      source_profile_id=excluded.source_profile_id,source_profile_name=excluded.source_profile_name,revision=excluded.revision,
      updated_by=excluded.updated_by,updated_at=excluded.updated_at;
  v_result := jsonb_build_object('eventSettings',private.customer_portal_event_settings_json(p_team_id,p_event_id));
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(v_scope,p_operation_id,'event_settings_updated',v_hash,v_result);
  return v_result;
end $$;

create function private.save_customer_portal_profile(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_profile_id uuid default null,
  p_expected_revision integer default null,p_payload jsonb default '{}'::jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.customer_portal_manager(p_team_id,p_event_id);
  v_scope text := 'manager:'||v_actor;
  v_hash text := private.customer_portal_payload_hash(jsonb_build_array(p_team_id,p_event_id,p_profile_id,p_expected_revision,p_payload));
  v_result jsonb;
  v_profile private.customer_portal_profiles;
  v_notice record;
  v_expiry integer;
  v_name text;
  v_description text;
  v_is_default boolean;
begin
  v_result := private.customer_portal_replay(v_scope,p_operation_id,'profile_saved',v_hash);
  if v_result is not null then return v_result; end if;
  if (p_profile_id is null and p_expected_revision is not null)
    or (p_profile_id is not null and coalesce(p_expected_revision,0)<1)
    or jsonb_typeof(p_payload) is distinct from 'object'
    or p_payload-array['name','description','isDefault','accessMode','defaultExpiryDays','fieldPolicy','notice']<>'{}'::jsonb
    or not (p_payload ?& array['name','fieldPolicy','notice'])
    or (p_payload ? 'isDefault' and jsonb_typeof(p_payload->'isDefault') is distinct from 'boolean')
    or (p_payload ? 'accessMode' and (p_payload->>'accessMode' in ('read_only','editable')) is not true)
    or not private.customer_portal_valid_field_policy(p_payload->'fieldPolicy') then
    raise exception 'Invalid portal profile.' using errcode='22023';
  end if;
  select t.name,t.description into strict v_name,v_description
    from private.customer_portal_parse_profile_text(p_payload->'name',p_payload->'description') t;
  v_is_default := coalesce((p_payload->>'isDefault')::boolean,false);
  if p_payload->'defaultExpiryDays'<>'null'::jsonb then
    v_expiry := private.field_integer(p_payload->'defaultExpiryDays',1,365);
  end if;
  select * into strict v_notice from private.customer_portal_parse_notice(p_payload->'notice',p_team_id,p_event_id,v_actor);

  if p_profile_id is null then
    if (select count(*) from private.customer_portal_profiles where (team_id,event_id)=(p_team_id,p_event_id) and archived_at is null)>=30 then
      raise exception 'An event can have at most 30 active portal profiles.' using errcode='23514';
    end if;
  else
    select * into v_profile from private.customer_portal_profiles
      where (team_id,event_id,id)=(p_team_id,p_event_id,p_profile_id) and archived_at is null for update;
    if not found then raise exception 'This portal profile is unavailable.' using errcode='42501'; end if;
    if v_profile.revision is distinct from p_expected_revision then
      raise exception 'This portal profile changed. Refresh before saving.' using errcode='40001';
    end if;
  end if;
  if exists (select from private.customer_portal_profiles where (team_id,event_id)=(p_team_id,p_event_id) and archived_at is null
    and id is distinct from p_profile_id and lower(btrim(name))=lower(v_name)) then
    raise exception 'A portal profile with this name already exists.' using errcode='23505';
  end if;
  if v_is_default then
    update private.customer_portal_profiles set is_default=false,revision=revision+1,updated_by=v_actor,updated_at=clock_timestamp()
      where (team_id,event_id)=(p_team_id,p_event_id) and archived_at is null and is_default and id is distinct from p_profile_id;
  end if;
  if p_profile_id is null then
    insert into private.customer_portal_profiles(team_id,event_id,name,description,is_default,access_mode,default_expiry_days,
      field_policy,notice_enabled,notice_title,notice_body,notice_images,notice_version,created_by,updated_by)
      values(p_team_id,p_event_id,v_name,v_description,v_is_default,coalesce(p_payload->>'accessMode','editable'),v_expiry,
        p_payload->'fieldPolicy',v_notice.enabled,v_notice.title,v_notice.body,v_notice.images,v_notice.enabled::integer,v_actor,v_actor) returning * into v_profile;
  else
    update private.customer_portal_profiles set name=v_name,description=v_description,is_default=v_is_default,
      access_mode=coalesce(p_payload->>'accessMode','editable'),default_expiry_days=v_expiry,field_policy=p_payload->'fieldPolicy',
      notice_version=notice_version + case when v_notice.enabled and (not notice_enabled or notice_version=0
        or (notice_title,notice_body,notice_images) is distinct from (v_notice.title,v_notice.body,v_notice.images)) then 1 else 0 end,
      notice_enabled=v_notice.enabled,notice_title=v_notice.title,notice_body=v_notice.body,notice_images=v_notice.images,
      revision=revision+1,updated_by=v_actor,updated_at=clock_timestamp() where (team_id,event_id,id)=(p_team_id,p_event_id,p_profile_id) returning * into v_profile;
  end if;
  v_result := jsonb_build_object('profile',private.customer_portal_profile_json(v_profile));
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(v_scope,p_operation_id,'profile_saved',v_hash,v_result);
  return v_result;
end $$;

create function private.delete_customer_portal_profile(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_profile_id uuid,
  p_expected_revision integer) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.customer_portal_manager(p_team_id,p_event_id);
  v_scope text := 'manager:'||v_actor;
  v_hash text := private.customer_portal_payload_hash(jsonb_build_array(p_team_id,p_event_id,p_profile_id,p_expected_revision));
  v_result jsonb;
  v_profile private.customer_portal_profiles;
begin
  v_result := private.customer_portal_replay(v_scope,p_operation_id,'profile_deleted',v_hash);
  if v_result is not null then return v_result; end if;
  if p_profile_id is null or coalesce(p_expected_revision,0)<1 then
    raise exception 'Invalid portal profile or revision.' using errcode='22023';
  end if;
  select * into v_profile from private.customer_portal_profiles
    where (team_id,event_id,id)=(p_team_id,p_event_id,p_profile_id) and archived_at is null for update;
  if not found then raise exception 'This portal profile is unavailable.' using errcode='42501'; end if;
  if v_profile.revision is distinct from p_expected_revision then
    raise exception 'This portal profile changed. Refresh before saving.' using errcode='40001';
  end if;
  update private.customer_portal_profiles set archived_at=clock_timestamp(),is_default=false,revision=revision+1,
    updated_by=v_actor,updated_at=clock_timestamp() where (team_id,event_id,id)=(p_team_id,p_event_id,p_profile_id) returning * into v_profile;
  v_result := jsonb_build_object('profileId',v_profile.id,'archivedAt',v_profile.archived_at);
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(v_scope,p_operation_id,'profile_deleted',v_hash,v_result);
  return v_result;
end $$;

create or replace function private.customer_portal_link_summary(l private.customer_portal_links, p_include_token boolean default false)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'linkId', l.id, 'customerId', l.customer_id, 'customerName', c.display_name, 'accessMode', l.access_mode,
    'status', case when l.revoked_at is not null then 'revoked' when l.expires_at <= clock_timestamp() then 'expired' else 'active' end,
    'token', case when p_include_token and l.revoked_at is null and l.token_ciphertext is not null
                  then private.customer_portal_decrypt(l.token_ciphertext) else null end,
    'tokenHint', l.token_hint, 'expiresAt', l.expires_at, 'revokedAt', l.revoked_at,
    'createdAt', l.created_at, 'updatedAt', l.updated_at, 'lastAccessedAt', l.last_accessed_at,
    'lastEditedAt', l.last_edited_at, 'revision', l.revision,
    'fieldPolicyOverride', l.field_policy_override, 'effectiveFieldPolicy', private.customer_portal_effective_field_policy(l),
    'noticeOverride', case when l.notice_override_enabled is not null then jsonb_build_object('enabled',l.notice_override_enabled,
      'title',l.notice_override_title,'body',l.notice_override_body,'images',l.notice_override_images,'version',l.notice_override_version) end,
    'effectiveNotice', private.customer_portal_effective_notice(l))
  from private.demand_customers c where (c.team_id, c.id) = (l.team_id, l.customer_id);
$$;

create or replace function private.list_customer_portal_links(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.customer_portal_manager(p_team_id,p_event_id);
  v_team_member boolean;
  v_result jsonb;
begin
  v_team_member:=exists(select from public.team_members m where (m.team_id,m.user_id)=(p_team_id,v_actor)
    and m.membership_kind='member' and m.status='active');
  with links as materialized (
    select l.customer_id,l.created_at,l.id,l.revoked_at,private.customer_portal_link_summary(l,true) summary
    from private.customer_portal_links l where (l.team_id,l.event_id)=(p_team_id,p_event_id)
  ), counts as (
    select r.customer_id,count(*) tasks,count(*) filter (where t.result_status<>'not_recorded' or exists(
      select from public.purchase_records p where (p.team_id,p.event_id,p.task_id)=(t.team_id,t.event_id,t.id))) recorded
    from public.booth_tasks t join private.task_booth_effective_requests r
      on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    where (t.team_id,t.event_id)=(p_team_id,p_event_id) and t.archived_at is null group by r.customer_id
  ), recent as (
    select a.*,c.display_name customer_name,case when a.actor_kind='manager' then coalesce(nullif(tm.display_name,''),'成员')
      else '客户自主维护（'||coalesce(nullif(c.display_name,''),'客户')||'）' end actor_name
    from private.customer_portal_events a
    join private.demand_customers c on (c.team_id,c.id)=(a.team_id,a.customer_id)
    left join public.team_members tm on (tm.team_id,tm.user_id)=(a.team_id,a.actor_user_id)
    where (a.team_id,a.event_id)=(p_team_id,p_event_id) order by a.occurred_at desc,a.id limit 50
  )
  -- The five-state portal API presents a still-open legacy settling event as active.
  select jsonb_build_object('eventId',e.id,'eventName',e.name,'eventStatus',case when e.status='settling' then 'active' else e.status end,
    'isTeamMember',v_team_member,
    'eventSettings',private.customer_portal_event_settings_json(p_team_id,p_event_id),
    'profiles',coalesce((select jsonb_agg(private.customer_portal_profile_json(p)
      order by p.is_default desc,p.updated_at desc,p.id) from private.customer_portal_profiles p
      where (p.team_id,p.event_id)=(p_team_id,p_event_id) and p.archived_at is null),'[]'::jsonb),
    'links',coalesce((select jsonb_agg(summary order by created_at desc,id) from links),'[]'::jsonb),
    'customers',coalesce((select jsonb_agg(jsonb_build_object('customerId',c.id,'customerName',c.display_name,
      'sourceSystem',case when c.source_system='stallrun.field.temporary' then 'stallrun.task-entry' else c.source_system end,
      'taskCount',coalesce(n.tasks,0),'recordedCount',coalesce(n.recorded,0),
      'activeLink',(select summary from links l where l.customer_id=c.id and l.revoked_at is null))
      order by scope.in_event desc,c.display_name,c.id) from private.demand_customers c left join counts n on n.customer_id=c.id
      cross join lateral (select coalesce(n.tasks,0)>0 or exists(select from links l where l.customer_id=c.id) as in_event) scope
      where c.team_id=p_team_id and not private.customer_portal_is_temporary_customer(p_team_id,c.id,c.source_system)
        and (v_team_member or scope.in_event)),'[]'::jsonb),
    'recentEvents',coalesce((select jsonb_agg(jsonb_build_object('id',id,'linkId',link_id,'customerId',customer_id,
      'customerName',customer_name,'eventKind',event_kind,'actorKind',actor_kind,'actorName',actor_name,
      'details',details,'occurredAt',occurred_at) order by occurred_at desc,id) from recent),'[]'::jsonb))
    into strict v_result from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);
  return v_result;
end $$;

drop function public.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamptz,boolean,uuid,integer);
drop function private.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamptz,boolean,uuid,integer);
drop function public.update_customer_portal_link(uuid,uuid,uuid,uuid,integer,text,timestamptz);
drop function private.update_customer_portal_link(uuid,uuid,uuid,uuid,integer,text,timestamptz);
drop function public.revoke_customer_portal_link(uuid,uuid,uuid,uuid,integer);
drop function private.revoke_customer_portal_link(uuid,uuid,uuid,uuid,integer);
drop function private.customer_portal_change_link(uuid,uuid,uuid,uuid,integer,text,text,timestamptz);

create or replace function private.create_customer_portal_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,
  p_customer_id uuid default null,p_customer_name text default null,p_access_mode text default 'read_only',
  p_expires_at timestamptz default null,p_rotate boolean default false,
  p_expected_link_id uuid default null,p_expected_revision integer default null,
  p_field_policy_override jsonb default null,p_notice_override jsonb default null) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.customer_portal_manager(p_team_id,p_event_id);
  v_scope text:='manager:'||v_actor;
  v_name text:=nullif(private.task_entry_customer_name(p_customer_name),'');
  v_duplicate_name constant text:='A customer with this name already exists. Select the customer from the list.';
  v_team_member boolean;
  v_hash text:=private.customer_portal_payload_hash(jsonb_build_array(p_team_id,p_event_id,p_customer_id,p_customer_name,
    p_access_mode,p_expires_at at time zone 'UTC',p_rotate,p_expected_link_id,p_expected_revision)
    || case when p_field_policy_override is null and p_notice_override is null then '[]'::jsonb
      else jsonb_build_array(p_field_policy_override,p_notice_override) end);
  v_result jsonb;
  v_receipt jsonb;
  v_customer uuid:=p_customer_id;
  v_source_system text;
  v_existing private.customer_portal_links;
  v_policy_override jsonb;
  v_notice record;
  v_token text;
  v_link private.customer_portal_links;
begin
  v_result:=private.customer_portal_replay(v_scope,p_operation_id,'link_created',v_hash);
  if v_result is not null then
    -- Stage 8E-1 receipts predate the nested token field. Keep their other fields intact.
    select * into v_link from private.customer_portal_links
      where (team_id,event_id,id)=(p_team_id,p_event_id,(v_result #>> '{link,linkId}')::uuid);
    return jsonb_set(v_result, '{link,token}', case when found and v_link.revoked_at is null and v_link.token_ciphertext is not null
      then to_jsonb(private.customer_portal_decrypt(v_link.token_ciphertext)) else 'null'::jsonb end);
  end if;
  if p_field_policy_override is not null and not private.customer_portal_valid_field_policy(p_field_policy_override) then
    raise exception 'Invalid field policy override.' using errcode='22023';
  end if;
  if p_notice_override is not null then
    select * into strict v_notice from private.customer_portal_parse_notice(p_notice_override,p_team_id,p_event_id,v_actor);
  end if;
  perform private.customer_portal_settings(p_access_mode,p_expires_at);
  if (p_customer_id is null)=(v_name is null) or p_rotate is null then
    raise exception 'Choose one customer or enter one name.' using errcode='22023';
  end if;
  if p_rotate and (p_expected_link_id is null or p_expected_revision is null or p_expected_revision<=0) then
    raise exception 'Choose the current link and revision before rotating.' using errcode='22023';
  elsif not p_rotate and (p_expected_link_id is not null or p_expected_revision is not null) then
    raise exception 'Link expectations apply only to rotation.' using errcode='22023';
  end if;
  v_team_member:=exists(select from public.team_members tm where (tm.team_id,tm.user_id)=(p_team_id,v_actor)
    and tm.membership_kind='member' and tm.status='active');
  if p_customer_id is null then
    v_name:=nullif(private.task_entry_customer_name(private.demand_text(to_jsonb(p_customer_name),1,200,'customer name')),'');
  end if;
  if not v_team_member then
    with event_customers as (
      select q.customer_id from public.booth_tasks t join private.task_booth_effective_requests q
        on (q.team_id,q.event_id,q.id)=(t.team_id,t.event_id,t.source_request_id)
      where (t.team_id,t.event_id)=(p_team_id,p_event_id) and t.archived_at is null
      union
      select l.customer_id from private.customer_portal_links l where (l.team_id,l.event_id)=(p_team_id,p_event_id)
    )
    select c.id,c.source_system into v_customer,v_source_system
    from event_customers ec join private.demand_customers c on (c.team_id,c.id)=(p_team_id,ec.customer_id)
    where c.id=p_customer_id or (p_customer_id is null and not private.customer_portal_is_temporary_customer(p_team_id,c.id,c.source_system)
      and private.task_entry_customer_name(c.display_name)=v_name)
    limit 1;
    if p_customer_id is null then
      if found then raise exception using errcode='23505',message=v_duplicate_name; end if;
      raise exception 'Only team members can create new customer records.' using errcode='42501';
    elsif not found then
      raise exception 'This customer is unavailable.' using errcode='42501';
    end if;
  elsif p_customer_id is null then
    if exists(select from private.demand_customers c where c.team_id=p_team_id
      and private.task_entry_customer_name(c.display_name)=v_name
      and not private.customer_portal_is_temporary_customer(p_team_id,c.id,c.source_system)) then
      raise exception using errcode='23505',message=v_duplicate_name;
    end if;
    insert into private.demand_customers(team_id,source_system,customer_ref,display_name)
      values(p_team_id,'stallrun.task-entry',encode(sha256(convert_to(v_name,'UTF8')),'hex'),v_name)
      on conflict (team_id,source_system,customer_ref) do nothing returning id into v_customer;
    if v_customer is null then raise exception using errcode='23505',message=v_duplicate_name; end if;
  else
    select c.source_system into v_source_system from private.demand_customers c
      where (c.team_id,c.id)=(p_team_id,p_customer_id);
    if not found then raise exception 'This customer is unavailable.' using errcode='42501'; end if;
  end if;
  if private.customer_portal_is_temporary_customer(p_team_id,v_customer,v_source_system) then
    raise exception 'Temporary field additions cannot use share links.' using errcode='22023';
  end if;
  select * into v_existing from private.customer_portal_links where (team_id,event_id,customer_id)=(p_team_id,p_event_id,v_customer)
    and revoked_at is null for update;
  if p_rotate then
    if not found or (v_existing.id,v_existing.revision) is distinct from (p_expected_link_id,p_expected_revision) then
      raise exception 'The share link changed. Refresh before rotating.' using errcode='40001';
    end if;
    if p_notice_override is null then
      perform private.customer_portal_check_image_access(v_existing.notice_override_images,p_team_id,p_event_id,v_actor);
    end if;
    update private.customer_portal_links set revoked_at=clock_timestamp(),revoked_by=v_actor,token_ciphertext=null,
      updated_at=clock_timestamp(),updated_by=v_actor,revision=revision+1 where id=v_existing.id;
  elsif found then
    raise exception 'A link already exists for this customer.' using errcode='23505';
  end if;
  v_policy_override:=coalesce(p_field_policy_override,case when p_rotate then v_existing.field_policy_override end);
  -- The predecessor's counter also survives rotation from a disabled or inherited notice.
  if p_notice_override is not null then
    if v_notice.enabled and (v_existing.notice_override_enabled is distinct from true or coalesce(v_existing.notice_override_version,0)=0
      or (v_existing.notice_override_title,v_existing.notice_override_body,v_existing.notice_override_images)
        is distinct from (v_notice.title,v_notice.body,v_notice.images)) then
      v_existing.notice_override_version:=coalesce(v_existing.notice_override_version,0)+1;
    end if;
    v_existing.notice_override_enabled:=v_notice.enabled;
    v_existing.notice_override_title:=v_notice.title;
    v_existing.notice_override_body:=v_notice.body;
    v_existing.notice_override_images:=v_notice.images;
  end if;
  v_token:=private.customer_portal_random();
  insert into private.customer_portal_links(team_id,event_id,customer_id,access_mode,expires_at,token_hash,token_hint,
      token_ciphertext,created_by,updated_by,field_policy_override,
      notice_override_enabled,notice_override_title,notice_override_body,notice_override_images,notice_override_version)
    values(p_team_id,p_event_id,v_customer,p_access_mode,p_expires_at,private.customer_portal_digest(v_token),right(v_token,4),
      private.customer_portal_encrypt(v_token),v_actor,v_actor,v_policy_override,
      v_existing.notice_override_enabled,v_existing.notice_override_title,v_existing.notice_override_body,v_existing.notice_override_images,coalesce(v_existing.notice_override_version,0))
    returning * into v_link;
  perform private.customer_portal_audit(v_link,case when p_rotate then 'link_rotated' else 'link_created' end,v_actor,
    jsonb_strip_nulls(jsonb_build_object('replacedLinkId',v_existing.id,'accessMode',p_access_mode,'expiresAt',p_expires_at)));
  v_receipt:=jsonb_build_object('link',private.customer_portal_link_summary(v_link,false),'token',null,'duplicate',true);
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(v_scope,p_operation_id,'link_created',v_hash,v_receipt);
  return jsonb_build_object('link',private.customer_portal_link_summary(v_link,true),'token',v_token,'duplicate',false);
end $$;

create or replace function private.customer_portal_change_link(p_team uuid,p_event uuid,p_op uuid,p_id uuid,p_version integer,
  p_kind text,p_mode text,p_expires timestamptz,
  p_policy_mode text default 'keep',p_field_policy_override jsonb default null,
  p_notice_mode text default 'keep',p_notice_override jsonb default null) returns jsonb
language plpgsql volatile security invoker set search_path='' as $$
declare
  v_actor uuid:=private.customer_portal_manager(p_team,p_event);
  v_scope text:='manager:'||v_actor;
  v_hash text:=private.customer_portal_payload_hash(jsonb_build_array(p_team,p_event,p_id,p_version,p_mode,p_expires at time zone 'UTC')
    || case when p_policy_mode='keep' and p_notice_mode='keep' and p_field_policy_override is null and p_notice_override is null
      then '[]'::jsonb else jsonb_build_array(p_policy_mode,p_field_policy_override,p_notice_mode,p_notice_override) end);
  v_notice record;
  v_link private.customer_portal_links;
  v_result jsonb;
begin
  v_result:=private.customer_portal_replay(v_scope,p_op,p_kind,v_hash);
  if v_result is not null then
    if p_kind <> 'link_revoked' then
      select * into v_link from private.customer_portal_links where (team_id,event_id,id)=(p_team,p_event,p_id);
      if found and v_link.revoked_at is null and v_link.token_ciphertext is not null then
        return jsonb_set(v_result, '{link,token}', to_jsonb(private.customer_portal_decrypt(v_link.token_ciphertext)));
      end if;
    end if;
    return jsonb_set(v_result, '{link,token}', 'null'::jsonb);
  end if;
  select * into v_link from private.customer_portal_links where (team_id,event_id,id)=(p_team,p_event,p_id) for update;
  if not found then raise exception 'This link is unavailable.' using errcode='42501'; end if;
  if v_link.revoked_at is not null then raise exception 'This link has been revoked.' using errcode='23514'; end if;
  if p_kind <> 'link_revoked' and exists(select from private.demand_customers c
    where (c.team_id,c.id)=(p_team,v_link.customer_id)
      and private.customer_portal_is_temporary_customer(p_team,c.id,c.source_system)) then
    raise exception 'Temporary field additions cannot use share links.' using errcode='22023';
  end if;
  if v_link.revision is distinct from p_version then raise exception 'Refresh this link before saving.' using errcode='40001'; end if;
  if p_kind='link_revoked' then
    v_link.revoked_at:=clock_timestamp();
    v_link.revoked_by:=v_actor;
    v_link.token_ciphertext:=null;
  else
    perform private.customer_portal_settings(p_mode,p_expires);
    if (p_policy_mode in ('keep','inherit','custom')) is not true or (p_notice_mode in ('keep','inherit','custom')) is not true
      or (p_policy_mode<>'custom' and p_field_policy_override is not null)
      or (p_notice_mode<>'custom' and p_notice_override is not null) then
      raise exception 'Invalid override mode or value.' using errcode='22023';
    end if;
    if p_policy_mode='custom' then
      if not private.customer_portal_valid_field_policy(p_field_policy_override) then
        raise exception 'Invalid field policy override.' using errcode='22023';
      end if;
      v_link.field_policy_override:=p_field_policy_override;
    elsif p_policy_mode='inherit' then
      v_link.field_policy_override:=null;
    end if;
    if p_notice_mode='custom' then
      select * into strict v_notice from private.customer_portal_parse_notice(p_notice_override,p_team,p_event,v_actor);
      if v_notice.enabled and (v_link.notice_override_enabled is distinct from true or v_link.notice_override_version=0
        or (v_link.notice_override_title,v_link.notice_override_body,v_link.notice_override_images) is distinct from (v_notice.title,v_notice.body,v_notice.images)) then
        v_link.notice_override_version:=v_link.notice_override_version+1;
      end if;
      v_link.notice_override_enabled:=v_notice.enabled;
      v_link.notice_override_title:=v_notice.title;
      v_link.notice_override_body:=v_notice.body;
      v_link.notice_override_images:=v_notice.images;
    elsif p_notice_mode='inherit' then
      v_link.notice_override_enabled:=null;
      v_link.notice_override_title:=null;
      v_link.notice_override_body:=null;
      v_link.notice_override_images:=null;
    else
      perform private.customer_portal_check_image_access(v_link.notice_override_images,p_team,p_event,v_actor);
    end if;
    v_link.access_mode:=p_mode;
    v_link.expires_at:=p_expires;
  end if;
  update private.customer_portal_links set revoked_at=v_link.revoked_at,revoked_by=v_link.revoked_by,
    token_ciphertext=v_link.token_ciphertext,field_policy_override=v_link.field_policy_override,
    notice_override_enabled=v_link.notice_override_enabled,notice_override_title=v_link.notice_override_title,
    notice_override_body=v_link.notice_override_body,notice_override_images=v_link.notice_override_images,notice_override_version=v_link.notice_override_version,
    access_mode=v_link.access_mode,expires_at=v_link.expires_at,updated_at=clock_timestamp(),updated_by=v_actor,revision=revision+1
    where id=p_id returning * into v_link;
  perform private.customer_portal_audit(v_link,p_kind,v_actor,jsonb_build_object('accessMode',v_link.access_mode,'expiresAt',v_link.expires_at));
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(v_scope,p_op,p_kind,v_hash,jsonb_build_object('link',private.customer_portal_link_summary(v_link,false)));
  return jsonb_build_object('link',private.customer_portal_link_summary(v_link,true));
end $$;

create function private.update_customer_portal_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_link_id uuid,
  p_expected_revision integer,p_access_mode text,p_expires_at timestamptz default null,
  p_policy_mode text default 'keep',p_field_policy_override jsonb default null,
  p_notice_mode text default 'keep',p_notice_override jsonb default null) returns jsonb
language sql volatile security definer set search_path='' as $$
  select private.customer_portal_change_link($1,$2,$3,$4,$5,'link_updated',$6,$7,$8,$9,$10,$11);
$$;

create function public.update_customer_portal_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_link_id uuid,
  p_expected_revision integer,p_access_mode text,p_expires_at timestamptz default null,
  p_policy_mode text default 'keep',p_field_policy_override jsonb default null,
  p_notice_mode text default 'keep',p_notice_override jsonb default null) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.update_customer_portal_link($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11);
$$;

create function public.create_customer_portal_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,
  p_customer_id uuid default null,p_customer_name text default null,p_access_mode text default 'read_only',
  p_expires_at timestamptz default null,p_rotate boolean default false,
  p_expected_link_id uuid default null,p_expected_revision integer default null,
  p_field_policy_override jsonb default null,p_notice_override jsonb default null) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.create_customer_portal_link($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12);
$$;

create function private.revoke_customer_portal_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_link_id uuid,
  p_expected_revision integer) returns jsonb language sql volatile security definer set search_path='' as $$
  select private.customer_portal_change_link($1,$2,$3,$4,$5,'link_revoked',null,null);
$$;

create function public.revoke_customer_portal_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_link_id uuid,
  p_expected_revision integer) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.revoke_customer_portal_link($1,$2,$3,$4,$5);
$$;

create function public.update_customer_portal_event_settings(p_team_id uuid,p_event_id uuid,p_operation_id uuid,
  p_expected_revision integer,p_settings jsonb) returns jsonb
language sql volatile security invoker set search_path = '' as $$
  select private.update_customer_portal_event_settings($1,$2,$3,$4,$5);
$$;

create function public.save_customer_portal_profile(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_profile_id uuid default null,
  p_expected_revision integer default null,p_payload jsonb default '{}'::jsonb) returns jsonb
language sql volatile security invoker set search_path = '' as $$
  select private.save_customer_portal_profile($1,$2,$3,$4,$5,$6);
$$;

create function public.delete_customer_portal_profile(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_profile_id uuid,
  p_expected_revision integer) returns jsonb
language sql volatile security invoker set search_path = '' as $$
  select private.delete_customer_portal_profile($1,$2,$3,$4,$5);
$$;

create or replace function public.customer_portal_snapshot(p_token text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_link private.customer_portal_links:=private.customer_portal_resolve(p_token,false);
  v_policy jsonb; v_notice jsonb;
  v_event public.events;
  v_closed boolean; v_finalized boolean; v_edit boolean;
  v_customer text; v_days jsonb; v_catalog_days jsonb; v_frozen jsonb; v_tasks jsonb;
begin
  if v_link.last_accessed_at is null or v_link.last_accessed_at<clock_timestamp()-interval '60 seconds'
    or not exists(select from private.customer_portal_events where link_id=v_link.id and event_kind='portal_accessed'
    and occurred_at>=clock_timestamp()-interval '5 minutes') then
    v_link:=private.customer_portal_lock_for_access(v_link);
    if v_link.last_accessed_at is null or v_link.last_accessed_at<clock_timestamp()-interval '60 seconds' then
      update private.customer_portal_links set last_accessed_at=clock_timestamp() where id=v_link.id and revoked_at is null;
    end if;
    if not exists(select from private.customer_portal_events where link_id=v_link.id and event_kind='portal_accessed'
      and occurred_at>=clock_timestamp()-interval '5 minutes') then
      perform private.customer_portal_audit(v_link,'portal_accessed',null,'{}');
    end if;
  end if;
  v_policy:=private.customer_portal_effective_field_policy(v_link);
  v_notice:=private.customer_portal_effective_notice(v_link);
  select * into strict v_event from public.events where (team_id,id)=(v_link.team_id,v_link.event_id);
  select display_name into strict v_customer from private.demand_customers where (team_id,id)=(v_link.team_id,v_link.customer_id);
  v_closed:=v_event.status in ('closed','archived');
  v_finalized:=exists(select from public.settlement_versions where (team_id,event_id)=(v_link.team_id,v_link.event_id) and status='finalized');
  v_edit:=v_link.access_mode='editable' and not v_closed and not v_finalized;
  select coalesce(jsonb_agg(day order by day),'[]'::jsonb) into v_days from public.event_days where (team_id,event_id)=(v_link.team_id,v_link.event_id);
  v_catalog_days:=case when v_days='[]'::jsonb then '[null]'::jsonb else v_days end;
  select coalesce(jsonb_agg(day order by day),'[]'::jsonb) into v_frozen from jsonb_array_elements_text(v_catalog_days) d(day)
    where private.field_settlement_day_frozen(v_link.team_id,v_link.event_id,day::date);

  with customer_tasks as materialized (
    select t,r,l,q.item_name,q.quantity_requested,q.reference_unit_price_minor,q.max_unit_price_minor,q.priority,q.note
    from public.booth_tasks t join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    join private.task_booth_effective_requests q on (q.team_id,q.event_id,q.id)=(r.team_id,r.event_id,r.id)
    join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    where (t.team_id,t.event_id,q.customer_id)=(v_link.team_id,v_link.event_id,v_link.customer_id) and t.archived_at is null
  ), settled_days as (
    select distinct (ct.l).event_day from customer_tasks ct
  ), settled_heads as materialized (
    select d.event_day,h.lines,h.created_at from settled_days d
    cross join lateral private.field_settlement_head(v_link.team_id,v_link.event_id,d.event_day) h
  ), settled_lines as materialized (
    select h.event_day,h.created_at,(line->>'taskId')::uuid task_id,(line->>'requestId')::uuid request_id,line
    from settled_heads h cross join lateral jsonb_array_elements(h.lines) as entries(line)
    where not (line ?| array['boothExpenseId','unallocatedItemId'])
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'taskId',(ct.t).id,'taskVersion',(ct.t).version::text,'requestId',(ct.r).id,'eventBoothId',(ct.l).booth_group_id,'eventMapId',coalesce((ct.l).map_id::text,''),
    'boothIsMapped',(ct.l).mapped_booth_id is not null,'eventDay',(ct.l).event_day,'venueName',v.name,'hallName',h.name,
    'boothCode',(ct.l).booth_code,'boothName',c.booth_name,'boothInfoUrl',case when (ct.l).mapped_booth_id is not null then
      private.booth_group_info_url((ct.l).team_id,(ct.l).event_id,(ct.l).booth_group_id) end,
    'itemName',ct.item_name,'quantityRequested',ct.quantity_requested,'unitLabel',coalesce((ct.r).unit_label,'件'),
    'referenceUnitPriceMinor',ct.reference_unit_price_minor,'maxUnitPriceMinor',ct.max_unit_price_minor,'priority',ct.priority,'note',ct.note,
    'externalImages',private.customer_portal_images(ct.t,ct.r,ct.l),'executionStatus',(ct.t).execution_status,
    'resultStatus',case when sl.line is not null then sl.line->>'resultStatus' else (ct.t).result_status end,'provisional',(ct.t).provisional_result,
    'purchase',case when sl.line is not null then jsonb_build_object('quantity',(sl.line->>'quantity')::integer,
      'unitPriceMinor',(sl.line->>'unitPriceMinor')::bigint,'amountMinor',(sl.line->>'actualMinor')::bigint,
      'resultStatus',sl.line->>'resultStatus','recordedAt',coalesce(p.recorded_at,(sl.line->>'boughtAt')::timestamptz,sl.created_at))
    when p.id is not null then jsonb_build_object('quantity',coalesce(x.quantity,p.quantity),
      'unitPriceMinor',case when x.revision is not null then x.unit_price_minor else p.unit_price_minor end,
      'amountMinor',case when x.revision is not null then x.amount_minor else p.amount_minor end,
      'resultStatus',coalesce(x.result_status,p.result_status),'recordedAt',p.recorded_at) end,
    'pendingAllocation',exists(select from private.field_booth_purchase_members m join private.field_booth_purchase_receipts b on b.id=m.receipt_id
      where (b.team_id,b.event_id,m.task_id)=((ct.t).team_id,(ct.t).event_id,(ct.t).id) and m.active and m.quantity is null),
    'settlementFrozen',private.field_settlement_day_frozen((ct.t).team_id,(ct.t).event_id,(ct.l).event_day),
    'settlementLocationLocked',private.field_settlement_pending_arrival((ct.t).team_id,(ct.t).event_id,(ct.t).id,(ct.l).event_day),
    'locked',reason.value is not null,'lockReason',reason.value)
    || case when (ct.l).joined_booth_id is null then '{}'::jsonb else jsonb_build_object('joinedBoothIds',(ct.l).joined_booth_ids,
      'joinedBoothCodes',(ct.l).joined_booth_codes) end order by (ct.l).event_day,h.name,(ct.l).booth_code,(ct.t).id),'[]'::jsonb) into v_tasks
  from customer_tasks ct
  join public.halls h on (h.team_id,h.id)=((ct.l).team_id,(ct.l).hall_id) join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
  left join private.activity_booth_circles c on (c.team_id,c.event_id,c.event_booth_id)=((ct.l).team_id,(ct.l).event_id,(ct.l).mapped_booth_id)
    and c.joined_booth_id is not distinct from (ct.l).joined_booth_id
  left join private.field_latest_purchases(v_link.team_id,v_link.event_id) p on p.task_id=(ct.t).id
  left join settled_lines sl on sl.event_day is not distinct from (ct.l).event_day and sl.task_id=(ct.t).id and sl.request_id=(ct.r).id
  left join lateral (select e.* from private.field_reconciliation_entries e where
    (e.team_id,e.event_id,e.task_id,e.purchase_record_id)=((ct.t).team_id,(ct.t).event_id,(ct.t).id,p.id) and e.action='confirm'
    order by e.revision desc limit 1) x on true
  cross join lateral (select private.customer_portal_task_lock_reason((ct.t).team_id,(ct.t).event_id,ct.t,(ct.l).event_day) value) reason;

  return jsonb_build_object('portal',jsonb_build_object('linkId',v_link.id,'eventName',v_event.name,
    'eventStatus',case when v_event.status='settling' then 'active' else v_event.status end,
    'eventClosed',v_closed,'eventFinalized',v_finalized,'customerName',v_customer,'accessMode',v_link.access_mode,'effectiveCanEdit',v_edit,
    'fieldPolicy',v_policy,'notice',v_notice,
    'expiresAt',v_link.expires_at,'tokenHint',v_link.token_hint,'revision',v_event.last_revision::text,'days',v_days,'frozenDays',v_frozen),
    'tasks',v_tasks,'catalog',case when v_edit and coalesce((v_policy->>'allowAdd')::boolean,true) then private.customer_portal_catalog(v_link.team_id,v_link.event_id,v_catalog_days) end);
end $$;

create or replace function public.customer_portal_add_demand(p_token text,p_operation_id uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_link private.customer_portal_links:=private.customer_portal_resolve(p_token,true);
  v_hash text:=private.customer_portal_payload_hash(p_command);
  v_result jsonb:=private.customer_portal_replay('portal:'||v_link.id,p_operation_id,'customer_portal_add',v_hash);
  v_event_op_id uuid:=gen_random_uuid();
  v_booth public.event_booths; v_day date; v_booth_id uuid; v_other uuid; v_joined uuid;
  v_item jsonb; v_name text; v_note text; v_priority text; v_policy jsonb; v_field text;
  v_request uuid; v_task_id uuid; v_ids uuid[]:='{}'; v_changes jsonb:='[]';
begin
  if v_result is not null then return v_result; end if;
  v_policy:=private.customer_portal_effective_field_policy(v_link);
  if not coalesce((v_policy->>'allowAdd')::boolean,true) then
    raise exception 'Adding new demands is disabled for this share link.' using errcode='23514';
  end if;
  if jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text)>131072 or
    p_command-array['boothId','joinedBoothId','priority','note','items']<>'{}'::jsonb or
    jsonb_typeof(p_command->'items') is distinct from 'array' then
    raise exception 'Provide a booth and products.' using errcode='22023';
  end if;
  if jsonb_array_length(p_command->'items') not between 1 and 50 then raise exception 'Enter 1 to 50 products.' using errcode='22023'; end if;
  if v_policy->>'priority'='hidden' and p_command ? 'priority' then
    raise exception 'Field "priority" is disabled for this share link.' using errcode='23514';
  elsif v_policy->>'priority'='required' and p_command->>'priority' is null then
    raise exception 'Field "priority" is required for this share link.' using errcode='22023';
  end if;
  v_priority:=coalesce(p_command->>'priority','normal');
  if v_priority not in ('high','normal','low') then raise exception 'Invalid priority.' using errcode='22023'; end if;
  if v_policy->>'note'='hidden' and p_command ? 'note' then
    raise exception 'Field "note" is disabled for this share link.' using errcode='23514';
  end if;
  for v_item in select value from jsonb_array_elements(p_command->'items') loop
    if jsonb_typeof(v_item) is distinct from 'object' or
      v_item-array['taskId','name','quantity','referenceUnitPriceMinor','maxUnitPriceMinor']<>'{}'::jsonb then
      raise exception 'Provide only product fields and prices.' using errcode='22023';
    end if;
    foreach v_field in array array['referenceUnitPriceMinor','maxUnitPriceMinor'] loop
      if v_policy->>v_field='hidden' and v_item ? v_field then
        raise exception 'Field "%" is disabled for this share link.',v_field using errcode='23514';
      elsif v_policy->>v_field='required' and v_item->>v_field is null then
        raise exception 'Field "%" is required for this share link.',v_field using errcode='22023';
      elsif v_item->>v_field is not null then
        perform private.field_integer(v_item->v_field,0,9007199254740991);
      end if;
    end loop;
    v_task_id:=private.customer_portal_uuid(v_item->'taskId');
    if v_task_id=any(v_ids) then raise exception 'Each item needs its own task ID.' using errcode='22023'; end if;
    v_ids:=array_append(v_ids,v_task_id);
  end loop;
  if p_command ? 'note' and p_command->'note'<>'null'::jsonb then
    v_note:=private.demand_text(p_command->'note',0,2000,'note');
    if private.task_entry_customer_name(v_note)='' then v_note:=null; end if;
  end if;
  if v_policy->>'note'='required' and v_note is null then
    raise exception 'Field "note" is required for this share link.' using errcode='22023';
  end if;
  v_booth_id:=private.customer_portal_uuid(p_command->'boothId');
  select b.* into v_booth from public.event_booths b
    join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
    join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
    where (b.team_id,b.event_id,b.id)=(v_link.team_id,v_link.event_id,v_booth_id) and private.task_entry_current_booth(b,m);
  if not found then raise exception 'Choose a booth from the current activity map.' using errcode='40001'; end if;
  select event_day into strict v_day from public.event_maps where id=v_booth.event_map_id;
  if not private.task_entry_day_open(v_link.team_id,v_link.event_id,v_day) then
    raise exception 'This activity day no longer accepts requests.' using errcode='23514';
  end if;
  if p_command ? 'joinedBoothId' and p_command->'joinedBoothId'<>'null'::jsonb then
    v_other:=private.customer_portal_uuid(p_command->'joinedBoothId');
    if not exists(select from public.event_booths b join public.event_maps m on m.id=b.event_map_id
      where (b.team_id,b.event_id,b.event_map_id,b.id)=(v_link.team_id,v_link.event_id,v_booth.event_map_id,v_other)
        and private.task_entry_current_booth(b,m)) then
      raise exception 'Choose a booth from the current activity map.' using errcode='40001';
    end if;
    v_joined:=private.ensure_task_joined_booth(v_booth,v_other);
  end if;
  perform private.check_task_booth_overlap(v_link.team_id,v_link.event_id,v_booth.id,v_joined,null);
  insert into private.customer_demands(team_id,event_id,id,event_booth_id,customer_id,priority)
    values(v_link.team_id,v_link.event_id,v_event_op_id,v_booth.id,v_link.customer_id,v_priority);
  for v_item in select value from jsonb_array_elements(p_command->'items') loop
    v_task_id:=(v_item->>'taskId')::uuid;
    v_name:=private.task_entry_customer_name(private.demand_text(v_item->'name',1,300,'item name'));
    if v_name='' then raise exception 'Enter the product name.' using errcode='22023'; end if;
    insert into public.source_requests(team_id,event_id,source_system,external_request_id,raw_payload,payload_hash,requested_booth_code,
      item_name,quantity_requested,reference_unit_price_minor,max_unit_price_minor,priority,note,event_booth_id,resolved_at,
      customer_id,customer_demand_id,unit_label,joined_booth_id)
      values(v_link.team_id,v_link.event_id,'stallrun.customer-portal',v_task_id::text,v_item,private.customer_portal_payload_hash(v_item),
        v_booth.normalized_booth_code,v_name,private.field_integer(v_item->'quantity',1,1000000),
        case when v_item ? 'referenceUnitPriceMinor' and v_item->'referenceUnitPriceMinor'<>'null'::jsonb then private.field_integer(v_item->'referenceUnitPriceMinor',0,9007199254740991) end,
        case when v_item ? 'maxUnitPriceMinor' and v_item->'maxUnitPriceMinor'<>'null'::jsonb then private.field_integer(v_item->'maxUnitPriceMinor',0,9007199254740991) end,
        v_priority,v_note,v_booth.id,clock_timestamp(),v_link.customer_id,v_event_op_id,null,v_joined) returning id into v_request;
    insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id)
      values(v_task_id,v_link.team_id,v_link.event_id,v_request,v_booth.id);
    v_changes:=v_changes||jsonb_build_array(jsonb_build_object('entity','source_request','entityId',v_request,'action','upsert'),
      jsonb_build_object('entity','booth_task','entityId',v_task_id,'action','upsert','taskLabel',v_name,'eventDay',v_day,'taskVersion','1'));
  end loop;
  return private.customer_portal_finish(v_link,p_operation_id,v_event_op_id,'customer_portal_add','demand_added',v_hash,v_changes,
    jsonb_build_object('taskIds',v_ids));
end $$;

create or replace function private.customer_portal_change_task(v_link private.customer_portal_links,p_operation_id uuid,p_command jsonb,p_remove boolean)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare
  v_type text:=case when p_remove then 'customer_portal_remove' else 'customer_portal_edit' end;
  v_hash text:=private.customer_portal_payload_hash(p_command);
  v_response jsonb:=private.customer_portal_replay('portal:'||v_link.id,p_operation_id,v_type,v_hash);
  v_event_op_id uuid:=gen_random_uuid();
  v_task_id uuid; v_task public.booth_tasks; v_task_label text; v_day date; v_group uuid; v_priority text;
  v_policy jsonb; v_field text;
  v_patch jsonb; v_version bigint; v_changes jsonb:='[]';
  v_row record; v_effective private.task_booth_effective_requests;
begin
  if v_response is not null then return v_response; end if;
  v_policy:=private.customer_portal_effective_field_policy(v_link);
  if p_remove and not coalesce((v_policy->>'allowRemove')::boolean,true) then
    raise exception 'Removing demands is disabled for this share link.' using errcode='23514';
  end if;
  if jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text)>131072 or
    jsonb_typeof(p_command->'expectedVersion') is distinct from 'string' or p_command->>'expectedVersion' !~ '^[1-9][0-9]{0,18}$' then
    raise exception 'Provide a task and current version.' using errcode='22023';
  end if;
  v_task_id:=private.customer_portal_uuid(p_command->'taskId');
  v_patch:=p_command-array['taskId','expectedVersion'];
  if (p_remove and v_patch<>'{}'::jsonb) or (not p_remove and (v_patch='{}'::jsonb or
    v_patch-array['itemName','quantityRequested','referenceUnitPriceMinor','maxUnitPriceMinor','priority','note']<>'{}'::jsonb)) then
    raise exception 'Invalid task fields.' using errcode='22023';
  end if;
  if not p_remove then
    foreach v_field in array array['referenceUnitPriceMinor','maxUnitPriceMinor','priority','note'] loop
      if v_policy->>v_field='hidden' and v_patch ? v_field then
        raise exception 'Field "%" is disabled for this share link.',v_field using errcode='23514';
      end if;
    end loop;
    if v_policy->>'priority'='required' and v_patch->'priority'='null'::jsonb then
      raise exception 'Field "priority" is required for this share link.' using errcode='22023';
    end if;
  end if;
  select t as task,q.item_name as task_label into v_row from public.booth_tasks t join private.task_booth_effective_requests q
    on (q.team_id,q.event_id,q.id)=(t.team_id,t.event_id,t.source_request_id)
    where (t.team_id,t.event_id,q.customer_id,t.id)=(v_link.team_id,v_link.event_id,v_link.customer_id,v_task_id)
      and t.archived_at is null for update of t;
  if not found then raise exception 'This task is unavailable.' using errcode='42501'; end if;
  v_task:=v_row.task;
  v_task_label:=v_row.task_label;
  if v_task.version::text<>p_command->>'expectedVersion' then raise exception 'Refresh this task before saving.' using errcode='40001'; end if;
  select event_day into strict v_day from private.field_task_locations where task_id=v_task_id;
  if private.customer_portal_task_lock_reason(v_link.team_id,v_link.event_id,v_task,v_day) is not null then
    raise exception 'This task is locked.' using errcode='23514';
  end if;
  if p_remove then
    update public.booth_tasks set archived_at=clock_timestamp(),updated_at=clock_timestamp(),version=version+1 where id=v_task_id returning version into v_version;
    update public.field_deferrals set removed_at=clock_timestamp(),updated_at=clock_timestamp(),revision=revision+1
      where (team_id,event_id,task_id)=(v_link.team_id,v_link.event_id,v_task_id) and removed_at is null;
    v_changes:=jsonb_build_array(jsonb_build_object('entity','booth_task','entityId',v_task_id,'action','archive',
      'taskVersion',v_version::text,'eventDay',v_day,'taskLabel',v_task_label));
  else
    if v_patch ? 'priority' then
      v_priority:=v_patch->>'priority';
      if v_priority is null or v_priority not in ('high','normal','low') then raise exception 'Invalid priority.' using errcode='22023'; end if;
      select r.customer_demand_id into v_group from public.source_requests r join private.task_booth_effective_requests q
        on (q.team_id,q.event_id,q.id)=(r.team_id,r.event_id,r.id) where r.id=v_task.source_request_id and q.priority<>v_priority;
    end if;
    perform private.edit_field_task_product(v_task,v_day,v_patch);
    for v_row in select t as task,q as effective,l.event_day from public.booth_tasks t
      join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
      join private.task_booth_effective_requests q on (q.team_id,q.event_id,q.id)=(r.team_id,r.event_id,r.id)
      join private.field_task_locations l on l.task_id=t.id
      where (t.team_id,t.event_id)=(v_link.team_id,v_link.event_id) and t.archived_at is null
        and (t.id=v_task_id or r.customer_demand_id=v_group) order by t.id for update of t
    loop
      v_effective:=v_row.effective;
      if v_effective.customer_id is distinct from v_link.customer_id or
        private.customer_portal_task_lock_reason(v_link.team_id,v_link.event_id,v_row.task,v_row.event_day) is not null then
        raise exception 'This demand includes a locked task.' using errcode='23514';
      end if;
      if (v_row.task).id=v_task_id then
        if v_patch ? 'note' then
          v_effective.note:=case when v_patch->'note'<>'null'::jsonb then
            private.demand_text(v_patch->'note',0,2000,'note') end;
        end if;
        if private.task_entry_customer_name(v_effective.note)='' then v_effective.note:=null; end if;
        if v_policy->>'referenceUnitPriceMinor'='required' and v_effective.reference_unit_price_minor is null then
          raise exception 'Field "referenceUnitPriceMinor" is required for this share link.' using errcode='22023';
        end if;
        if v_policy->>'maxUnitPriceMinor'='required' and v_effective.max_unit_price_minor is null then
          raise exception 'Field "maxUnitPriceMinor" is required for this share link.' using errcode='22023';
        end if;
        if v_policy->>'note'='required' and v_effective.note is null then
          raise exception 'Field "note" is required for this share link.' using errcode='22023';
        end if;
      end if;
      insert into private.task_booth_request_edits(team_id,event_id,source_request_id,customer_id,item_name,quantity_requested,
        has_reference_price,reference_unit_price_minor,max_unit_price_minor,priority,note)
        values(v_effective.team_id,v_effective.event_id,v_effective.id,v_effective.customer_id,v_effective.item_name,v_effective.quantity_requested,
          v_effective.has_reference_price,v_effective.reference_unit_price_minor,v_effective.max_unit_price_minor,
          coalesce(v_priority,v_effective.priority),v_effective.note)
        on conflict (team_id,event_id,source_request_id) do update set priority=excluded.priority,note=excluded.note;
      update public.booth_tasks set version=version+1,updated_at=clock_timestamp() where id=(v_row.task).id returning version into v_version;
      if (v_row.task).id=v_task_id then v_response:=jsonb_build_object('taskVersion',v_version::text); end if;
      v_changes:=v_changes||jsonb_build_array(jsonb_build_object('entity','booth_task','entityId',(v_row.task).id,
        'action','upsert','taskVersion',v_version::text,'eventDay',v_row.event_day,'taskLabel',v_effective.item_name));
    end loop;
  end if;
  return private.customer_portal_finish(v_link,p_operation_id,v_event_op_id,v_type,case when p_remove then 'demand_removed' else 'demand_edited' end,
    v_hash,v_changes,jsonb_build_object('taskId',v_task_id)||coalesce(v_response,'{}'::jsonb));
end $$;

revoke all on function private.customer_portal_default_field_policy(),
  private.customer_portal_valid_field_policy(jsonb),
  private.customer_portal_parse_notice(jsonb,uuid,uuid,uuid),
  private.customer_portal_parse_profile_text(jsonb,jsonb),
  private.customer_portal_effective_field_policy(private.customer_portal_links),
  private.customer_portal_effective_notice(private.customer_portal_links),
  private.customer_portal_event_settings_json(uuid,uuid),
  private.customer_portal_profile_json(private.customer_portal_profiles),
  private.customer_portal_check_image_access(jsonb,uuid,uuid,uuid),
  private.customer_portal_valid_image_path(text),
  private.customer_portal_valid_notice_images(jsonb,uuid,uuid),
  private.customer_portal_link_summary(private.customer_portal_links,boolean),
  private.customer_portal_change_link(uuid,uuid,uuid,uuid,integer,text,text,timestamptz,text,jsonb,text,jsonb),
  private.customer_portal_change_task(private.customer_portal_links,uuid,jsonb,boolean)
  from public, anon, authenticated, service_role;

revoke all on function private.list_customer_portal_links(uuid,uuid),
  public.list_customer_portal_links(uuid,uuid),
  private.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamptz,boolean,uuid,integer,jsonb,jsonb),
  public.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamptz,boolean,uuid,integer,jsonb,jsonb),
  private.update_customer_portal_link(uuid,uuid,uuid,uuid,integer,text,timestamptz,text,jsonb,text,jsonb),
  public.update_customer_portal_link(uuid,uuid,uuid,uuid,integer,text,timestamptz,text,jsonb,text,jsonb),
  private.revoke_customer_portal_link(uuid,uuid,uuid,uuid,integer),
  public.revoke_customer_portal_link(uuid,uuid,uuid,uuid,integer),
  private.save_customer_portal_profile(uuid,uuid,uuid,uuid,integer,jsonb),
  public.save_customer_portal_profile(uuid,uuid,uuid,uuid,integer,jsonb),
  private.delete_customer_portal_profile(uuid,uuid,uuid,uuid,integer),
  public.delete_customer_portal_profile(uuid,uuid,uuid,uuid,integer),
  private.update_customer_portal_event_settings(uuid,uuid,uuid,integer,jsonb),
  public.update_customer_portal_event_settings(uuid,uuid,uuid,integer,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function private.list_customer_portal_links(uuid,uuid),
  public.list_customer_portal_links(uuid,uuid),
  private.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamptz,boolean,uuid,integer,jsonb,jsonb),
  public.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamptz,boolean,uuid,integer,jsonb,jsonb),
  private.update_customer_portal_link(uuid,uuid,uuid,uuid,integer,text,timestamptz,text,jsonb,text,jsonb),
  public.update_customer_portal_link(uuid,uuid,uuid,uuid,integer,text,timestamptz,text,jsonb,text,jsonb),
  private.revoke_customer_portal_link(uuid,uuid,uuid,uuid,integer),
  public.revoke_customer_portal_link(uuid,uuid,uuid,uuid,integer),
  private.save_customer_portal_profile(uuid,uuid,uuid,uuid,integer,jsonb),
  public.save_customer_portal_profile(uuid,uuid,uuid,uuid,integer,jsonb),
  private.delete_customer_portal_profile(uuid,uuid,uuid,uuid,integer),
  public.delete_customer_portal_profile(uuid,uuid,uuid,uuid,integer),
  private.update_customer_portal_event_settings(uuid,uuid,uuid,integer,jsonb),
  public.update_customer_portal_event_settings(uuid,uuid,uuid,integer,jsonb)
  to authenticated;

revoke all on function public.customer_portal_snapshot(text),
  public.customer_portal_add_demand(text,uuid,jsonb),
  public.customer_portal_edit_task(text,uuid,jsonb),
  public.customer_portal_remove_task(text,uuid,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.customer_portal_snapshot(text),
  public.customer_portal_add_demand(text,uuid,jsonb),
  public.customer_portal_edit_task(text,uuid,jsonb),
  public.customer_portal_remove_task(text,uuid,jsonb)
  to anon, authenticated;

notify pgrst, 'reload schema';
commit;
