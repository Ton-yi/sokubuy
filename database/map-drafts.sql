-- Same-account drafts, version history, and private image assets.
-- Apply after members.sql, venues.sql, and event-maps.sql.
begin;

create table private.map_drafts (
  owner_id uuid not null,
  team_id uuid not null,
  id uuid not null,
  event_id uuid,
  revision integer not null default 0 check (revision >= 0),
  publication_id uuid,
  primary key (owner_id,team_id,id),
  foreign key (team_id,owner_id) references public.team_members(team_id,user_id),
  foreign key (team_id,event_id) references public.events(team_id,id)
);
create index map_drafts_scope on private.map_drafts(owner_id,team_id,event_id);
create index map_drafts_event on private.map_drafts(team_id,event_id) where event_id is not null;
create index map_drafts_membership on private.map_drafts(team_id,owner_id);

create table private.map_draft_versions (
  owner_id uuid not null,
  team_id uuid not null,
  draft_id uuid not null,
  revision integer not null check (revision > 0),
  operation_id uuid not null,
  file jsonb not null,
  location jsonb,
  image_hash text,
  saved_at timestamptz not null default clock_timestamp(),
  primary key (owner_id,team_id,draft_id,revision),
  unique (owner_id,team_id,draft_id,operation_id),
  foreign key (owner_id,team_id,draft_id) references private.map_drafts(owner_id,team_id,id)
);

alter table private.map_drafts enable row level security;
alter table private.map_draft_versions enable row level security;
revoke all on private.map_drafts,private.map_draft_versions from public,anon,authenticated;
create policy map_drafts_deny_clients on private.map_drafts for all to anon,authenticated using (false) with check (false);
create policy map_draft_versions_deny_clients on private.map_draft_versions for all to anon,authenticated using (false) with check (false);
create trigger map_draft_versions_immutable before update or delete on private.map_draft_versions
  for each row execute function private.reject_mutation();

-- Team owners and admins may edit their own team templates. Activity leads can
-- also keep personal team templates as long as they lead an accessible event.
create function private.map_draft_scope_allowed(p_team_id uuid,p_event_id uuid) returns boolean
language sql stable security invoker set search_path = '' as $$
  select coalesce((select auth.jwt())->'is_anonymous' = 'false'::jsonb,false) and exists (
    select 1 from public.team_members tm
    where tm.team_id=p_team_id and tm.user_id=(select auth.uid()) and tm.status='active'
      and (tm.role in ('owner','admin') or exists (
        select 1 from public.event_members em
        where em.team_id=tm.team_id and em.user_id=tm.user_id and em.status='active' and em.role='lead'
          and (p_event_id is null or em.event_id=p_event_id)
      ))
  ) and (p_event_id is null or exists (select 1 from public.events e where e.team_id=p_team_id and e.id=p_event_id));
$$;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
  values ('stallrun-map-drafts','stallrun-map-drafts',false,8388608,array['image/png','image/jpeg','image/webp']);

-- owner/team/template-or-event/sha256. Keep each image immutable so historical
-- versions remain readable and retrying a save never overwrites an asset.
create function private.can_access_map_draft_image(p_path text) returns boolean
language sql stable security invoker set search_path = '' as $$
  select case when p_path ~ '^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/){2}(?:template|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[0-9a-f]{64}$'
    then split_part(p_path,'/',1)=(select auth.uid())::text
      and private.map_draft_scope_allowed(split_part(p_path,'/',2)::uuid,nullif(split_part(p_path,'/',3),'template')::uuid)
    else false end;
$$;
create policy stallrun_map_draft_image_insert on storage.objects for insert to authenticated
  with check (bucket_id='stallrun-map-drafts' and owner_id=(select auth.uid())::text and private.can_access_map_draft_image(name));
create policy stallrun_map_draft_image_read on storage.objects for select to authenticated
  using (bucket_id='stallrun-map-drafts' and owner_id=(select auth.uid())::text and private.can_access_map_draft_image(name));

create function private.validate_map_draft_file(p_file jsonb,p_location jsonb) returns void
language plpgsql immutable security invoker set search_path = '' as $$
declare
  v_background jsonb := p_file->'background';
  v_numbering jsonb := p_file->'numbering';
  v_width numeric;
  v_height numeric;
begin
  if jsonb_typeof(p_file) is distinct from 'object' or octet_length(p_file::text)>2101248
    or p_file - array['format','name','numbering','cells','background','groups'] <> '{}'::jsonb
    or p_file->>'format' is distinct from 'stallrun.map-template.v1'
    or jsonb_typeof(p_file->'name') is distinct from 'string' or length(p_file->>'name') not between 1 and 200
    or p_file->>'name' !~ '[^[:space:]]' or (p_file->>'name') collate "C" ~ '[[:cntrl:]]'
    or jsonb_typeof(v_numbering) is distinct from 'object'
    or jsonb_typeof(p_file->'cells') is distinct from 'array' then
    raise exception 'Invalid map draft file.' using errcode='22023';
  end if;
  if jsonb_array_length(p_file->'cells')>0 then
    perform private.derive_event_map_units(p_file->'cells',v_numbering);
  elsif v_numbering - array['format','numberWidth'] <> '{}'::jsonb
    or jsonb_typeof(v_numbering->'format') is distinct from 'string'
    or v_numbering->>'format' not in ('hyphenated','compact')
    or jsonb_typeof(v_numbering->'numberWidth') is distinct from 'number' then
    raise exception 'Invalid draft numbering.' using errcode='22023';
  else
    v_width := (v_numbering->>'numberWidth')::numeric;
    if v_width not between 1 and 8 or trunc(v_width)<>v_width then
      raise exception 'Invalid draft numbering width.' using errcode='22023';
    end if;
  end if;

  if p_file ? 'groups' then
    perform private.validate_event_map_groups(p_file->'cells',p_file->'groups');
  end if;

  if v_background is not null then
    if jsonb_typeof(v_background) is distinct from 'object'
      or v_background - array['name','width','height','opacity'] <> '{}'::jsonb
      or jsonb_typeof(v_background->'name') is distinct from 'string'
      or length(v_background->>'name') not between 1 and 200 or v_background->>'name' !~ '[^[:space:]]'
      or (v_background->>'name') collate "C" ~ '[[:cntrl:]]'
      or jsonb_typeof(v_background->'width') is distinct from 'number'
      or jsonb_typeof(v_background->'height') is distinct from 'number'
      or jsonb_typeof(v_background->'opacity') is distinct from 'number' then
      raise exception 'Invalid draft background.' using errcode='22023';
    end if;
    v_width := (v_background->>'width')::numeric;
    v_height := (v_background->>'height')::numeric;
    if v_width not between 1 and 16384 or v_height not between 1 and 16384
      or trunc(v_width)<>v_width or trunc(v_height)<>v_height or v_width*v_height>33554432
      or (v_background->>'opacity')::numeric not between 0 and 1 then
      raise exception 'Invalid draft background dimensions or opacity.' using errcode='22023';
    end if;
  end if;

  if p_location is not null and (
    jsonb_typeof(p_location) is distinct from 'object'
    or p_location - array['venueId','venueName','hallId','hallName'] <> '{}'::jsonb
    or jsonb_typeof(p_location->'venueId') is distinct from 'string'
    or jsonb_typeof(p_location->'hallId') is distinct from 'string'
    or p_location->>'venueId' !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    or p_location->>'hallId' !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    or jsonb_typeof(p_location->'venueName') is distinct from 'string'
    or length(p_location->>'venueName') not between 1 and 200 or p_location->>'venueName' !~ '[^[:space:]]'
    or (p_location->>'venueName') collate "C" ~ '[[:cntrl:]]'
    or jsonb_typeof(p_location->'hallName') is distinct from 'string'
    or length(p_location->>'hallName') not between 1 and 120 or p_location->>'hallName' !~ '[^[:space:]]'
    or (p_location->>'hallName') collate "C" ~ '[[:cntrl:]]'
  ) then raise exception 'Invalid draft venue or hall.' using errcode='22023'; end if;
end;
$$;

create function private.map_draft_row(p_version private.map_draft_versions) returns jsonb
language sql stable strict security invoker set search_path = '' as $$
  select jsonb_build_object('id',p_version.draft_id,'revision',p_version.revision,'file',p_version.file,
    'location',p_version.location,'image_hash',p_version.image_hash,'saved_at',p_version.saved_at);
$$;

create function private.list_map_drafts(p_team_id uuid,p_event_id uuid)
returns table(id uuid,revision integer,file jsonb,location jsonb,image_hash text,saved_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare v_user uuid := private.member_actor();
begin
  if not private.map_draft_scope_allowed(p_team_id,p_event_id) then
    raise exception 'The draft workspace is unavailable.' using errcode='42501';
  end if;
  return query select d.id,v.revision,v.file,v.location,v.image_hash,v.saved_at
    from private.map_drafts d join private.map_draft_versions v
      on (v.owner_id,v.team_id,v.draft_id,v.revision)=(d.owner_id,d.team_id,d.id,d.revision)
    where d.owner_id=v_user and d.team_id=p_team_id and d.event_id is not distinct from p_event_id
    order by v.saved_at desc,d.id;
end;
$$;

create function private.list_map_draft_versions(p_team_id uuid,p_event_id uuid,p_draft_id uuid)
returns table(id uuid,revision integer,file jsonb,location jsonb,image_hash text,saved_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare v_user uuid := private.member_actor();
begin
  if not private.map_draft_scope_allowed(p_team_id,p_event_id) then
    raise exception 'The draft workspace is unavailable.' using errcode='42501';
  end if;
  return query select d.id,v.revision,v.file,v.location,v.image_hash,v.saved_at
    from private.map_drafts d join private.map_draft_versions v
      on (v.owner_id,v.team_id,v.draft_id)=(d.owner_id,d.team_id,d.id)
    where d.owner_id=v_user and d.team_id=p_team_id and d.id=p_draft_id and d.event_id is not distinct from p_event_id
    order by v.revision desc;
end;
$$;

create function private.save_map_draft(p_team_id uuid,p_event_id uuid,p_draft_id uuid,p_expected_revision integer,
  p_file jsonb,p_location jsonb,p_image_hash text,p_operation_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_draft private.map_drafts%rowtype;
  v_version private.map_draft_versions%rowtype;
  v_image_path text;
begin
  if p_draft_id is null or p_expected_revision is null or p_expected_revision<0 or p_operation_id is null
    or (p_image_hash is not null and p_image_hash !~ '^[0-9a-f]{64}$') then
    raise exception 'Invalid map draft identity, revision, or image hash.' using errcode='22023';
  end if;
  if p_event_id is not null then
    perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  else
    perform 1 from public.team_members tm where tm.team_id=p_team_id and tm.user_id=v_user for update;
  end if;
  if not private.map_draft_scope_allowed(p_team_id,p_event_id) then
    raise exception 'The draft workspace is unavailable.' using errcode='42501';
  end if;
  if p_expected_revision=0 then
    insert into private.map_drafts(owner_id,team_id,id,event_id)
      values(v_user,p_team_id,p_draft_id,p_event_id) on conflict do nothing;
  end if;
  select * into v_draft from private.map_drafts d
    where d.owner_id=v_user and d.team_id=p_team_id and d.id=p_draft_id for update;
  if not found or v_draft.event_id is distinct from p_event_id then
    raise exception 'The draft workspace or revision has changed.' using errcode='40001';
  end if;
  select * into v_version from private.map_draft_versions v
    where v.owner_id=v_user and v.team_id=p_team_id and v.draft_id=p_draft_id and v.operation_id=p_operation_id;
  if found then
    if v_version.revision<>p_expected_revision::bigint+1 or v_version.file is distinct from p_file
      or v_version.location is distinct from p_location or v_version.image_hash is distinct from p_image_hash then
      raise exception 'A draft save operation was reused with different content.' using errcode='22023';
    end if;
    return private.map_draft_row(v_version);
  end if;
  if v_draft.revision<>p_expected_revision or v_draft.revision>=2147483647 then
    raise exception 'A newer revision of this draft exists.' using errcode='40001';
  end if;

  perform private.validate_map_draft_file(p_file,p_location);
  if p_image_hash is not null then
    v_image_path := v_user::text||'/'||p_team_id::text||'/'||coalesce(p_event_id::text,'template')||'/'||p_image_hash;
    if not (p_file ? 'background') or not exists (
      select 1 from storage.objects o where o.bucket_id='stallrun-map-drafts' and o.name=v_image_path
        and o.owner_id=v_user::text and o.archived_at is null and not coalesce(o.is_delete_marker,false)
        and o.metadata->>'mimetype' in ('image/png','image/jpeg','image/webp')
        and case when jsonb_typeof(o.metadata->'size')='number' then (o.metadata->>'size')::numeric between 1 and 8388608 else false end
    ) then raise exception 'The draft image has not been uploaded.' using errcode='23503'; end if;
  end if;
  insert into private.map_draft_versions(owner_id,team_id,draft_id,revision,operation_id,file,location,image_hash)
    values(v_user,p_team_id,p_draft_id,v_draft.revision+1,p_operation_id,p_file,p_location,p_image_hash) returning * into v_version;
  update private.map_drafts d set revision=v_version.revision,publication_id=null
    where d.owner_id=v_user and d.team_id=p_team_id and d.id=p_draft_id;
  return private.map_draft_row(v_version);
end;
$$;

create function private.reserve_map_draft_publication(p_team_id uuid,p_event_id uuid,p_draft_id uuid,p_expected_revision integer) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_draft private.map_drafts%rowtype;
begin
  if p_event_id is null or p_draft_id is null or p_expected_revision is null or p_expected_revision<1 then
    raise exception 'Provide a saved activity draft revision.' using errcode='22023';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  if not private.map_draft_scope_allowed(p_team_id,p_event_id) then
    raise exception 'The draft workspace is unavailable.' using errcode='42501';
  end if;
  select * into v_draft from private.map_drafts d where d.owner_id=v_user and d.team_id=p_team_id
    and d.event_id=p_event_id and d.id=p_draft_id for update;
  if not found or v_draft.revision<>p_expected_revision then
    raise exception 'A newer revision of this draft exists.' using errcode='40001';
  end if;
  if v_draft.publication_id is null then
    update private.map_drafts d set publication_id=gen_random_uuid() where d.owner_id=v_user and d.team_id=p_team_id and d.id=p_draft_id
      returning d.publication_id into v_draft.publication_id;
  end if;
  return v_draft.publication_id;
end;
$$;

create function public.list_map_drafts(p_team_id uuid,p_event_id uuid)
returns table(id uuid,revision integer,file jsonb,location jsonb,image_hash text,saved_at timestamptz)
language sql stable security invoker set search_path = '' as $$ select * from private.list_map_drafts(p_team_id,p_event_id); $$;
create function public.list_map_draft_versions(p_team_id uuid,p_event_id uuid,p_draft_id uuid)
returns table(id uuid,revision integer,file jsonb,location jsonb,image_hash text,saved_at timestamptz)
language sql stable security invoker set search_path = '' as $$ select * from private.list_map_draft_versions(p_team_id,p_event_id,p_draft_id); $$;
create function public.save_map_draft(p_team_id uuid,p_event_id uuid,p_draft_id uuid,p_expected_revision integer,
  p_file jsonb,p_location jsonb,p_image_hash text,p_operation_id uuid) returns jsonb
language sql volatile security invoker set search_path = '' as $$
  select private.save_map_draft(p_team_id,p_event_id,p_draft_id,p_expected_revision,p_file,p_location,p_image_hash,p_operation_id);
$$;
create function public.reserve_map_draft_publication(p_team_id uuid,p_event_id uuid,p_draft_id uuid,p_expected_revision integer) returns uuid
language sql volatile security invoker set search_path = '' as $$
  select private.reserve_map_draft_publication(p_team_id,p_event_id,p_draft_id,p_expected_revision);
$$;

revoke all on function private.validate_map_draft_file(jsonb,jsonb),private.map_draft_row(private.map_draft_versions) from public,anon,authenticated;
revoke all on function private.map_draft_scope_allowed(uuid,uuid),private.can_access_map_draft_image(text),
  private.list_map_drafts(uuid,uuid),private.list_map_draft_versions(uuid,uuid,uuid),
  private.save_map_draft(uuid,uuid,uuid,integer,jsonb,jsonb,text,uuid),private.reserve_map_draft_publication(uuid,uuid,uuid,integer),
  public.list_map_drafts(uuid,uuid),public.list_map_draft_versions(uuid,uuid,uuid),
  public.save_map_draft(uuid,uuid,uuid,integer,jsonb,jsonb,text,uuid),public.reserve_map_draft_publication(uuid,uuid,uuid,integer) from public,anon,authenticated;
grant execute on function private.map_draft_scope_allowed(uuid,uuid),private.can_access_map_draft_image(text),
  private.list_map_drafts(uuid,uuid),private.list_map_draft_versions(uuid,uuid,uuid),
  private.save_map_draft(uuid,uuid,uuid,integer,jsonb,jsonb,text,uuid),private.reserve_map_draft_publication(uuid,uuid,uuid,integer),
  public.list_map_drafts(uuid,uuid),public.list_map_draft_versions(uuid,uuid,uuid),
  public.save_map_draft(uuid,uuid,uuid,integer,jsonb,jsonb,text,uuid),public.reserve_map_draft_publication(uuid,uuid,uuid,integer) to authenticated;

commit;
