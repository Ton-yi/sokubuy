-- Upgrade personal map drafts to team assets without changing frozen maps or old receipts.
-- Apply after map-drafts.sql and the map_groups/map_draw_presets migrations.
begin;

do $$ begin
  if exists (select 1 from private.map_drafts group by team_id,id having count(*)>1) then
    raise exception 'Resolve duplicate draft IDs within a team before sharing map assets.' using errcode='23505';
  end if;
end $$;

alter table private.map_drafts
  add constraint map_drafts_team_identity unique(team_id,id),
  add constraint map_drafts_event_identity unique(team_id,event_id,id),
  add column created_at timestamptz,
  add column hall_id uuid,
  add column source_template_id uuid,
  add column source_template_revision integer,
  add column source_applied_at timestamptz;
alter table private.map_draft_versions
  add constraint map_draft_versions_team_revision unique(team_id,draft_id,revision),
  add constraint map_draft_versions_team_operation unique(team_id,draft_id,operation_id),
  add column saved_by uuid,
  add column image_path text,
  add column hall_id uuid;

-- New nullable catalogue authors mean "unknown" for existing records, never an invented creator.
alter table public.venues
  add column revision integer not null default 1 check(revision>0),
  add column created_by uuid references auth.users(id),
  add column saved_by uuid references auth.users(id),
  add column updated_at timestamptz not null default clock_timestamp();
alter table public.halls
  add column revision integer not null default 1 check(revision>0),
  add column created_by uuid references auth.users(id),
  add column saved_by uuid references auth.users(id),
  add column created_at timestamptz not null default clock_timestamp(),
  add column updated_at timestamptz not null default clock_timestamp();
create index venues_map_creator on public.venues(created_by) where created_by is not null;
create index venues_map_editor on public.venues(saved_by) where saved_by is not null;
create index halls_map_creator on public.halls(created_by) where created_by is not null;
create index halls_map_editor on public.halls(saved_by) where saved_by is not null;

-- Latest local hall identities are adopted only when both their ID and name are free.
-- A conflicting identity remains visible on its draft; no historical location is rewritten.
insert into public.halls(id,team_id,venue_id,name)
select distinct on ((v.location->>'hallId')::uuid)
  (v.location->>'hallId')::uuid,d.team_id,(v.location->>'venueId')::uuid,v.location->>'hallName'
from private.map_drafts d join private.map_draft_versions v
  on (v.owner_id,v.team_id,v.draft_id,v.revision)=(d.owner_id,d.team_id,d.id,d.revision)
join public.venues venue on venue.team_id=d.team_id and venue.id=(v.location->>'venueId')::uuid
where v.location is not null and not exists(select 1 from public.halls h where h.id=(v.location->>'hallId')::uuid)
  and not exists(select 1 from public.halls h where h.team_id=d.team_id and h.venue_id=venue.id and h.name=v.location->>'hallName')
order by (v.location->>'hallId')::uuid,v.saved_at desc,d.team_id,d.id
on conflict do nothing;

update private.map_drafts d set created_at=coalesce((select min(v.saved_at) from private.map_draft_versions v
  where (v.owner_id,v.team_id,v.draft_id)=(d.owner_id,d.team_id,d.id)),clock_timestamp()),
  hall_id=(select h.id from private.map_draft_versions v join public.halls h
    on h.team_id=d.team_id and h.id=(v.location->>'hallId')::uuid and h.venue_id=(v.location->>'venueId')::uuid
      and h.name=v.location->>'hallName'
    where (v.owner_id,v.team_id,v.draft_id,v.revision)=(d.owner_id,d.team_id,d.id,d.revision));
alter table private.map_drafts alter column created_at set not null,alter column created_at set default clock_timestamp(),
  add foreign key(team_id,hall_id) references public.halls(team_id,id);

-- Only the migration may backfill audit/reference columns on immutable historical rows.
alter table private.map_draft_versions disable trigger map_draft_versions_immutable;
update private.map_draft_versions v set saved_by=v.owner_id,
  hall_id=(select h.id from public.halls h where h.team_id=v.team_id and h.id=(v.location->>'hallId')::uuid
    and h.venue_id=(v.location->>'venueId')::uuid and h.name=v.location->>'hallName'),
  image_path=case when v.image_hash is null then null else
    v.owner_id::text||'/'||v.team_id::text||'/'||coalesce(d.event_id::text,'template')||'/'||v.image_hash end
from private.map_drafts d where (d.owner_id,d.team_id,d.id)=(v.owner_id,v.team_id,v.draft_id);
alter table private.map_draft_versions enable trigger map_draft_versions_immutable;
alter table private.map_draft_versions alter column saved_by set not null,
  add foreign key(team_id,saved_by) references public.team_members(team_id,user_id),
  add foreign key(team_id,hall_id) references public.halls(team_id,id),
  add check((image_hash is null)=(image_path is null));
alter table private.map_drafts
  add foreign key(team_id,source_template_id,source_template_revision) references private.map_draft_versions(team_id,draft_id,revision),
  add check((source_template_id is null and source_template_revision is null and source_applied_at is null)
    or (event_id is not null and source_template_id is not null and source_template_revision is not null and source_template_revision>0 and source_applied_at is not null));
create index map_drafts_team_scope on private.map_drafts(team_id,event_id,hall_id);
create index map_drafts_hall on private.map_drafts(team_id,hall_id) where hall_id is not null;
create index map_drafts_source on private.map_drafts(team_id,source_template_id,source_template_revision) where source_template_id is not null;
create index map_draft_versions_actor on private.map_draft_versions(team_id,saved_by);
create index map_draft_versions_hall on private.map_draft_versions(team_id,hall_id) where hall_id is not null;

create function private.map_asset_capability(p_team uuid,p_event uuid,p_capability text) returns boolean
language sql stable security invoker set search_path='' as $$
  select coalesce((select auth.jwt())->'is_anonymous'='false'::jsonb,false)
    and private.is_team_member(p_team) and case
      when p_capability='catalogue' then p_event is null
      when p_capability is null or p_capability not in ('read','write') then false
      when p_event is null then true
      when not exists(select 1 from public.events e where e.team_id=p_team and e.id=p_event) then false
      when p_capability='read' then private.can_read_event(p_team,p_event)
      else private.can_manage_event(p_team,p_event) end;
$$;
create or replace function private.map_draft_scope_allowed(p_team_id uuid,p_event_id uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select private.map_asset_capability(p_team_id,p_event_id,'write');
$$;
create function public.get_map_asset_capabilities(p_team_id uuid,p_event_id uuid default null) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('canReadTemplates',private.map_asset_capability(p_team_id,null,'read'),
    'canEditTemplates',private.map_asset_capability(p_team_id,null,'write'),
    'canManageCatalogue',private.map_asset_capability(p_team_id,null,'catalogue'),
    'canReadActivity',p_event_id is not null and private.map_asset_capability(p_team_id,p_event_id,'read'),
    'canEditActivity',p_event_id is not null and private.map_asset_capability(p_team_id,p_event_id,'write'),
    'canPublishActivity',p_event_id is not null and private.map_asset_capability(p_team_id,p_event_id,'write')
      and exists(select 1 from public.events e where e.team_id=p_team_id and e.id=p_event_id and e.status in ('draft','prepared','active')));
$$;

-- Paths remain private and immutable. Legacy creator paths are readable by their authorized team.
create function private.map_asset_image_matches(p_path text,p_team uuid,p_event uuid,p_hash text) returns boolean
language sql immutable security invoker set search_path='' as $$
  select case when p_path ~ '^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/){2}(?:template|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[0-9a-f]{64}$'
    then split_part(p_path,'/',2)=p_team::text and split_part(p_path,'/',4)=p_hash
      and (split_part(p_path,'/',3)='template' or (p_event is not null and split_part(p_path,'/',3)=p_event::text))
    else false end;
$$;
create or replace function private.can_access_map_draft_image(p_path text) returns boolean
language sql stable security invoker set search_path='' as $$
  select case when p_path ~ '^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/){2}(?:template|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[0-9a-f]{64}$'
    then private.map_asset_capability(split_part(p_path,'/',2)::uuid,nullif(split_part(p_path,'/',3),'template')::uuid,'read')
    else false end;
$$;
create function private.can_upload_map_draft_image(p_path text) returns boolean
language sql stable security invoker set search_path='' as $$
  select case when p_path ~ '^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/){2}(?:template|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[0-9a-f]{64}$'
    then split_part(p_path,'/',1)=split_part(p_path,'/',2)
      and private.map_asset_capability(split_part(p_path,'/',2)::uuid,nullif(split_part(p_path,'/',3),'template')::uuid,'write')
    else false end;
$$;
alter policy stallrun_map_draft_image_read on storage.objects
  using(bucket_id='stallrun-map-drafts' and private.can_access_map_draft_image(name));
alter policy stallrun_map_draft_image_insert on storage.objects
  with check(bucket_id='stallrun-map-drafts' and owner_id=(select auth.uid())::text and private.can_upload_map_draft_image(name));

create or replace function private.map_draft_row(p_version private.map_draft_versions) returns jsonb
language sql stable strict security invoker set search_path='' as $$
  select jsonb_build_object('id',p_version.draft_id,'team_id',p_version.team_id,'event_id',d.event_id,
    'revision',p_version.revision,'file',p_version.file,'location',p_version.location,'image_hash',p_version.image_hash,
    'image_path',p_version.image_path,'saved_at',p_version.saved_at,'saved_by',p_version.saved_by,
    'created_by',d.owner_id,'created_at',d.created_at,'source_template_id',d.source_template_id,
    'source_template_revision',d.source_template_revision,'source_applied_at',d.source_applied_at,
    'venue_id',h.venue_id,'hall_id',h.id)
  from private.map_drafts d left join public.halls h on h.team_id=d.team_id and h.id=p_version.hall_id
  where d.team_id=p_version.team_id and d.id=p_version.draft_id;
$$;

-- List results add metadata while preserving every original version payload and timestamp.
drop function public.list_map_drafts(uuid,uuid);
drop function public.list_map_draft_versions(uuid,uuid,uuid);
drop function private.list_map_drafts(uuid,uuid);
drop function private.list_map_draft_versions(uuid,uuid,uuid);
create function private.list_map_drafts(p_team_id uuid,p_event_id uuid)
returns table(id uuid,revision integer,file jsonb,location jsonb,image_hash text,saved_at timestamptz,
  team_id uuid,event_id uuid,image_path text,created_by uuid,created_at timestamptz,saved_by uuid,
  source_template_id uuid,source_template_revision integer,source_applied_at timestamptz,venue_id uuid,hall_id uuid)
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.member_actor();
  if not private.map_asset_capability(p_team_id,p_event_id,'read') then raise exception 'Map assets are unavailable.' using errcode='42501'; end if;
  return query select v.draft_id,v.revision,v.file,v.location,v.image_hash,v.saved_at,v.team_id,d.event_id,v.image_path,
    d.owner_id,d.created_at,v.saved_by,d.source_template_id,d.source_template_revision,d.source_applied_at,h.venue_id,h.id
  from private.map_drafts d join private.map_draft_versions v on (v.team_id,v.draft_id,v.revision)=(d.team_id,d.id,d.revision)
  left join public.halls h on h.team_id=d.team_id and h.id=d.hall_id
  where d.team_id=p_team_id and d.event_id is not distinct from p_event_id order by v.saved_at desc,d.id;
end;
$$;
create function private.list_map_draft_versions(p_team_id uuid,p_event_id uuid,p_draft_id uuid)
returns table(id uuid,revision integer,file jsonb,location jsonb,image_hash text,saved_at timestamptz,
  team_id uuid,event_id uuid,image_path text,created_by uuid,created_at timestamptz,saved_by uuid,
  source_template_id uuid,source_template_revision integer,source_applied_at timestamptz,venue_id uuid,hall_id uuid)
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.member_actor();
  if not private.map_asset_capability(p_team_id,p_event_id,'read') then raise exception 'Map history is unavailable.' using errcode='42501'; end if;
  return query select v.draft_id,v.revision,v.file,v.location,v.image_hash,v.saved_at,v.team_id,d.event_id,v.image_path,
    d.owner_id,d.created_at,v.saved_by,d.source_template_id,d.source_template_revision,d.source_applied_at,h.venue_id,h.id
  from private.map_drafts d join private.map_draft_versions v on (v.team_id,v.draft_id)=(d.team_id,d.id)
  left join public.halls h on h.team_id=d.team_id and h.id=v.hall_id
  where d.team_id=p_team_id and d.id=p_draft_id and d.event_id is not distinct from p_event_id order by v.revision desc;
end;
$$;

create table private.event_map_halls(
  team_id uuid not null,event_id uuid not null,hall_id uuid not null,draft_id uuid,
  revision integer not null default 1 check(revision>0),
  updated_at timestamptz not null default clock_timestamp(),updated_by uuid,
  primary key(team_id,event_id,hall_id),
  foreign key(team_id,event_id) references public.events(team_id,id),
  foreign key(team_id,hall_id) references public.halls(team_id,id),
  foreign key(team_id,event_id,draft_id) references private.map_drafts(team_id,event_id,id),
  foreign key(team_id,updated_by) references public.team_members(team_id,user_id)
);
create index event_map_halls_draft on private.event_map_halls(team_id,event_id,draft_id) where draft_id is not null;
create table private.map_asset_command_receipts(
  team_id uuid not null,operation_id uuid not null,actor_id uuid not null,command_type text not null,
  event_id uuid,payload jsonb not null,result jsonb not null,created_at timestamptz not null default clock_timestamp(),
  primary key(team_id,operation_id),
  foreign key(team_id,actor_id) references public.team_members(team_id,user_id),
  foreign key(team_id,event_id) references public.events(team_id,id)
);
create table private.map_draft_publications(
  team_id uuid not null,draft_id uuid not null,revision integer not null,actor_id uuid not null,
  publication_id uuid not null,created_at timestamptz not null default clock_timestamp(),
  primary key(team_id,draft_id,revision,actor_id),
  foreign key(team_id,draft_id,revision) references private.map_draft_versions(team_id,draft_id,revision),
  foreign key(team_id,actor_id) references public.team_members(team_id,user_id)
);
create index map_draft_publications_actor on private.map_draft_publications(team_id,actor_id);
insert into private.map_draft_publications(team_id,draft_id,revision,actor_id,publication_id)
  select d.team_id,d.id,d.revision,d.owner_id,d.publication_id from private.map_drafts d
  where d.revision>0 and d.publication_id is not null;
create index map_asset_receipts_actor on private.map_asset_command_receipts(team_id,actor_id);
create index map_asset_receipts_event on private.map_asset_command_receipts(team_id,event_id) where event_id is not null;
alter table private.event_map_halls enable row level security;
alter table private.map_asset_command_receipts enable row level security;
alter table private.map_draft_publications enable row level security;
revoke all on private.event_map_halls,private.map_asset_command_receipts,private.map_draft_publications from public,anon,authenticated;
create policy event_map_halls_deny_clients on private.event_map_halls for all to anon,authenticated using(false) with check(false);
create policy map_asset_receipts_deny_clients on private.map_asset_command_receipts for all to anon,authenticated using(false) with check(false);
create policy map_draft_publications_deny_clients on private.map_draft_publications for all to anon,authenticated using(false) with check(false);
create trigger map_asset_receipts_immutable before update or delete on private.map_asset_command_receipts
  for each row execute function private.reject_mutation();
create trigger map_draft_publications_immutable before update or delete on private.map_draft_publications
  for each row execute function private.reject_mutation();

-- Published halls and the most recently saved matching activity draft become explicit configurations.
insert into private.event_map_halls(team_id,event_id,hall_id,draft_id,updated_at,updated_by)
select scopes.team_id,scopes.event_id,scopes.hall_id,pick.id,coalesce(pick.saved_at,clock_timestamp()),pick.saved_by
from (select m.team_id,m.event_id,m.hall_id from public.event_maps m union
  select d.team_id,d.event_id,d.hall_id from private.map_drafts d where d.event_id is not null and d.hall_id is not null) scopes
left join lateral(select d.id,v.saved_at,v.saved_by from private.map_drafts d join private.map_draft_versions v
  on (v.team_id,v.draft_id,v.revision)=(d.team_id,d.id,d.revision)
  where (d.team_id,d.event_id,d.hall_id)=(scopes.team_id,scopes.event_id,scopes.hall_id)
  order by v.saved_at desc,d.id limit 1) pick on true;

create function private.ensure_event_map_hall_configuration() returns trigger
language plpgsql volatile security invoker set search_path='' as $$
begin
  insert into private.event_map_halls(team_id,event_id,hall_id,updated_by)
    values(new.team_id,new.event_id,new.hall_id,(select auth.uid())) on conflict do nothing;
  return new;
end;
$$;
create trigger event_map_hall_configuration after insert on public.event_maps
  for each row execute function private.ensure_event_map_hall_configuration();

create function private.lock_map_asset_scope(p_team uuid,p_event uuid,p_capability text) returns uuid
language plpgsql volatile security invoker set search_path='' as $$
declare v_user uuid := private.member_actor();
begin
  if p_event is null then
    perform 1 from public.team_members tm where tm.team_id=p_team and tm.user_id=v_user for update;
  else
    perform private.lock_member_scope(p_team,p_event,array[v_user]);
  end if;
  if not private.map_asset_capability(p_team,p_event,p_capability) then
    raise exception 'The map asset workspace is unavailable.' using errcode='42501';
  end if;
  return v_user;
end;
$$;
create function private.map_asset_replay(p_team uuid,p_operation uuid,p_actor uuid,p_command text,p_payload jsonb) returns jsonb
language plpgsql volatile security invoker set search_path='' as $$
declare v_receipt private.map_asset_command_receipts%rowtype;
begin
  if p_operation is null then raise exception 'Provide an operation ID.' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('stallrun.map-assets/'||p_team::text||'/'||p_operation::text,0));
  select * into v_receipt from private.map_asset_command_receipts r where r.team_id=p_team and r.operation_id=p_operation;
  if found then
    if v_receipt.actor_id<>p_actor or v_receipt.command_type<>p_command or v_receipt.payload is distinct from p_payload then
      raise exception 'The map operation ID was already used with different content.' using errcode='22023';
    end if;
    return v_receipt.result;
  end if;
  return null;
end;
$$;
create function private.map_venue_row(p_venue public.venues) returns jsonb
language sql stable strict security invoker set search_path='' as $$
  select jsonb_build_object('id',p_venue.id,'team_id',p_venue.team_id,'name',p_venue.name,'address',p_venue.address,
    'description',p_venue.description,'revision',p_venue.revision,'created_by',p_venue.created_by,'saved_by',p_venue.saved_by,
    'created_at',p_venue.created_at,'updated_at',p_venue.updated_at);
$$;
create function private.map_hall_row(p_hall public.halls) returns jsonb
language sql stable strict security invoker set search_path='' as $$
  select jsonb_build_object('id',p_hall.id,'team_id',p_hall.team_id,'venue_id',p_hall.venue_id,'name',p_hall.name,
    'revision',p_hall.revision,'created_by',p_hall.created_by,'saved_by',p_hall.saved_by,
    'created_at',p_hall.created_at,'updated_at',p_hall.updated_at);
$$;

create function private.save_map_venue(p_team_id uuid,p_venue_id uuid,p_expected_revision integer,p_name text,p_address text,p_description text,p_operation_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.lock_map_asset_scope(p_team_id,null,'catalogue');
  v_name text := regexp_replace(p_name,'^[[:space:]]+|[[:space:]]+$','','g');
  v_address text := nullif(regexp_replace(p_address,'^[[:space:]]+|[[:space:]]+$','','g'),'');
  v_description text := nullif(regexp_replace(p_description,'^[[:space:]]+|[[:space:]]+$','','g'),'');
  v_payload jsonb;v_result jsonb;v_venue public.venues%rowtype;
begin
  if p_venue_id is null or p_expected_revision is null or p_expected_revision<0 or v_name is null
    or length(v_name) not between 1 and 200 or v_name collate "C" ~ '[[:cntrl:]]'
    or length(v_address)>300 or length(v_description)>2000 then raise exception 'Invalid venue details.' using errcode='22023'; end if;
  v_payload := jsonb_build_object('venueId',p_venue_id,'expectedRevision',p_expected_revision,'name',v_name,'address',v_address,'description',v_description);
  v_result := private.map_asset_replay(p_team_id,p_operation_id,v_user,'save_map_venue',v_payload);
  if v_result is not null then return v_result; end if;
  select * into v_venue from public.venues v where v.id=p_venue_id for update;
  if found then
    if v_venue.team_id<>p_team_id then raise exception 'The venue ID is unavailable.' using errcode='22023'; end if;
    if p_expected_revision=0 then
      if (v_venue.name,v_venue.address,v_venue.description) is distinct from (v_name,v_address,v_description) then
        raise exception 'The venue ID was already used.' using errcode='22023'; end if;
    else
      if v_venue.revision<>p_expected_revision or v_venue.revision>=2147483647 then raise exception 'The venue was updated elsewhere.' using errcode='40001'; end if;
      update public.venues v set name=v_name,address=v_address,description=v_description,revision=v.revision+1,
        saved_by=v_user,updated_at=clock_timestamp() where v.id=p_venue_id returning * into v_venue;
    end if;
  elsif p_expected_revision=0 then
    insert into public.venues(id,team_id,name,address,description,created_by,saved_by)
      values(p_venue_id,p_team_id,v_name,v_address,v_description,v_user,v_user) returning * into v_venue;
  else raise exception 'The venue was updated elsewhere.' using errcode='40001'; end if;
  v_result := private.map_venue_row(v_venue);
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,payload,result)
    values(p_team_id,p_operation_id,v_user,'save_map_venue',v_payload,v_result);
  return v_result;
end;
$$;
create or replace function private.create_team_venue(p_venue_id uuid,p_team_id uuid,p_venue_name text,p_address text,p_description text) returns jsonb
language sql volatile security definer set search_path='' as $$
  select private.save_map_venue(p_team_id,p_venue_id,0,p_venue_name,p_address,p_description,p_venue_id)
    - array['team_id','revision','created_by','saved_by','updated_at'];
$$;

create function private.save_map_hall(p_team_id uuid,p_venue_id uuid,p_hall_id uuid,p_expected_revision integer,p_name text,p_operation_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.lock_map_asset_scope(p_team_id,null,'catalogue');
  v_name text := regexp_replace(p_name,'^[[:space:]]+|[[:space:]]+$','','g');
  v_payload jsonb;v_result jsonb;v_hall public.halls%rowtype;
begin
  if p_hall_id is null or p_venue_id is null or p_expected_revision is null or p_expected_revision<0
    or v_name is null or length(v_name) not between 1 and 120 or v_name collate "C" ~ '[[:cntrl:]]' then
    raise exception 'Invalid hall details.' using errcode='22023'; end if;
  v_payload := jsonb_build_object('venueId',p_venue_id,'hallId',p_hall_id,'expectedRevision',p_expected_revision,'name',v_name);
  v_result := private.map_asset_replay(p_team_id,p_operation_id,v_user,'save_map_hall',v_payload);
  if v_result is not null then return v_result; end if;
  perform 1 from public.venues v where v.team_id=p_team_id and v.id=p_venue_id for key share;
  if not found then raise exception 'The venue is unavailable.' using errcode='23503'; end if;
  select * into v_hall from public.halls h where h.id=p_hall_id for update;
  if found then
    if (v_hall.team_id,v_hall.venue_id) is distinct from (p_team_id,p_venue_id) then
      raise exception 'The hall ID belongs to another venue.' using errcode='22023'; end if;
    if p_expected_revision=0 then
      if v_hall.name is distinct from v_name then raise exception 'The hall ID was already used.' using errcode='22023'; end if;
    else
      if v_hall.revision<>p_expected_revision or v_hall.revision>=2147483647 then raise exception 'The hall was updated elsewhere.' using errcode='40001'; end if;
      update public.halls h set name=v_name,revision=h.revision+1,saved_by=v_user,updated_at=clock_timestamp()
        where h.id=p_hall_id returning * into v_hall;
    end if;
  elsif p_expected_revision=0 then
    insert into public.halls(id,team_id,venue_id,name,created_by,saved_by)
      values(p_hall_id,p_team_id,p_venue_id,v_name,v_user,v_user) returning * into v_hall;
  else raise exception 'The hall was updated elsewhere.' using errcode='40001'; end if;
  v_result := private.map_hall_row(v_hall);
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,payload,result)
    values(p_team_id,p_operation_id,v_user,'save_map_hall',v_payload,v_result);
  return v_result;
end;
$$;

-- The creator remains provenance; each new immutable version records its actual editor.
drop function public.save_map_draft(uuid,uuid,uuid,integer,jsonb,jsonb,text,uuid);
drop function private.save_map_draft(uuid,uuid,uuid,integer,jsonb,jsonb,text,uuid);
create function private.save_map_draft(p_team_id uuid,p_event_id uuid,p_draft_id uuid,p_expected_revision integer,
  p_file jsonb,p_location jsonb,p_image_hash text,p_operation_id uuid,p_image_path text default null) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  v_draft private.map_drafts%rowtype;v_version private.map_draft_versions%rowtype;
  v_path text;v_hall uuid;v_previous_location jsonb;
begin
  if p_draft_id is null or p_expected_revision is null or p_expected_revision<0 or p_operation_id is null
    or (p_image_hash is not null and p_image_hash !~ '^[0-9a-f]{64}$') or (p_image_hash is null and p_image_path is not null) then
    raise exception 'Invalid map asset identity, revision or image.' using errcode='22023'; end if;
  if p_expected_revision=0 then
    insert into private.map_drafts(owner_id,team_id,id,event_id) values(v_user,p_team_id,p_draft_id,p_event_id)
      on conflict(team_id,id) do nothing;
  end if;
  select * into v_draft from private.map_drafts d where d.team_id=p_team_id and d.id=p_draft_id for update;
  if not found or v_draft.event_id is distinct from p_event_id then raise exception 'The map asset scope or revision changed.' using errcode='40001'; end if;
  select * into v_version from private.map_draft_versions v where v.team_id=p_team_id and v.draft_id=p_draft_id and v.operation_id=p_operation_id;
  if found then
    if v_version.revision<>p_expected_revision::bigint+1 or v_version.file is distinct from p_file
      or v_version.location is distinct from p_location or v_version.image_hash is distinct from p_image_hash
      or (p_image_path is not null and v_version.image_path is distinct from p_image_path) then
      raise exception 'The draft operation was reused with different content.' using errcode='22023'; end if;
    return private.map_draft_row(v_version);
  end if;
  if v_draft.revision<>p_expected_revision or v_draft.revision>=2147483647 then raise exception 'A newer map asset revision exists.' using errcode='40001'; end if;
  perform private.validate_map_draft_file(p_file,p_location);
  if p_location is not null then
    select h.id into v_hall from public.halls h where h.team_id=p_team_id and h.id=(p_location->>'hallId')::uuid
      and h.venue_id=(p_location->>'venueId')::uuid and (h.name=p_location->>'hallName' or h.id=v_draft.hall_id) for key share;
    if not found then
      select v.location into v_previous_location from private.map_draft_versions v
        where v.team_id=p_team_id and v.draft_id=p_draft_id and v.revision=v_draft.revision;
      if not found or v_previous_location is distinct from p_location then
        raise exception 'Choose a cloud venue and hall from this team.' using errcode='23503'; end if;
    end if;
  end if;
  if exists(select 1 from private.event_map_halls c where c.team_id=p_team_id and c.event_id=p_event_id
    and c.draft_id=p_draft_id and c.hall_id is distinct from v_hall) then
    raise exception 'An activity draft cannot move away from its configured hall.' using errcode='22023'; end if;
  if p_image_hash is not null then
    v_path := coalesce(p_image_path,p_team_id::text||'/'||p_team_id::text||'/'||coalesce(p_event_id::text,'template')||'/'||p_image_hash);
    if p_image_path is null and not exists(select 1 from storage.objects o where o.bucket_id='stallrun-map-drafts' and o.name=v_path) then
      select v.image_path into v_path from private.map_draft_versions v where v.team_id=p_team_id and v.draft_id=p_draft_id and v.image_hash=p_image_hash
        order by v.revision desc limit 1;
      v_path := coalesce(v_path,v_draft.owner_id::text||'/'||p_team_id::text||'/'||coalesce(p_event_id::text,'template')||'/'||p_image_hash);
    end if;
    if not (p_file ? 'background') or not private.map_asset_image_matches(v_path,p_team_id,p_event_id,p_image_hash)
      or not exists(select 1 from storage.objects o where o.bucket_id='stallrun-map-drafts' and o.name=v_path
        and o.archived_at is null and not coalesce(o.is_delete_marker,false) and o.metadata->>'mimetype' in ('image/png','image/jpeg','image/webp')
        and case when jsonb_typeof(o.metadata->'size')='number' then (o.metadata->>'size')::numeric between 1 and 8388608 else false end) then
      raise exception 'The private map image is unavailable.' using errcode='23503'; end if;
  end if;
  insert into private.map_draft_versions(owner_id,team_id,draft_id,revision,operation_id,file,location,image_hash,image_path,saved_by,hall_id)
    values(v_draft.owner_id,p_team_id,p_draft_id,v_draft.revision+1,p_operation_id,p_file,p_location,p_image_hash,v_path,v_user,v_hall) returning * into v_version;
  update private.map_drafts d set revision=v_version.revision,publication_id=null,hall_id=v_hall where d.team_id=p_team_id and d.id=p_draft_id;
  if p_event_id is not null and v_hall is not null then
    insert into private.event_map_halls(team_id,event_id,hall_id,draft_id,updated_at,updated_by)
      values(p_team_id,p_event_id,v_hall,p_draft_id,v_version.saved_at,v_user)
      on conflict(team_id,event_id,hall_id) do update set draft_id=excluded.draft_id,
        revision=event_map_halls.revision+1,updated_at=excluded.updated_at,updated_by=excluded.updated_by
      where event_map_halls.draft_id is null or event_map_halls.draft_id=excluded.draft_id;
  end if;
  return private.map_draft_row(v_version);
end;
$$;

create or replace function private.reserve_map_draft_publication(p_team_id uuid,p_event_id uuid,p_draft_id uuid,p_expected_revision integer) returns uuid
language plpgsql volatile security definer set search_path='' as $$
declare v_user uuid := private.lock_map_asset_scope(p_team_id,p_event_id,'write');v_draft private.map_drafts%rowtype;v_publication uuid;
begin
  if p_event_id is null or p_draft_id is null or p_expected_revision is null or p_expected_revision<1 then
    raise exception 'Provide a saved activity map revision.' using errcode='22023'; end if;
  select * into v_draft from private.map_drafts d where d.team_id=p_team_id and d.event_id=p_event_id and d.id=p_draft_id for update;
  if not found or v_draft.revision<>p_expected_revision then raise exception 'A newer map asset revision exists.' using errcode='40001'; end if;
  if exists(select 1 from private.event_map_halls c where c.team_id=p_team_id and c.event_id=p_event_id
    and c.hall_id=v_draft.hall_id and c.draft_id is distinct from p_draft_id) then
    raise exception 'Open the activity hall selected draft before publishing.' using errcode='22023'; end if;
  insert into private.map_draft_publications(team_id,draft_id,revision,actor_id,publication_id)
    values(p_team_id,p_draft_id,p_expected_revision,v_user,gen_random_uuid()) on conflict do nothing;
  select p.publication_id into strict v_publication from private.map_draft_publications p
    where (p.team_id,p.draft_id,p.revision,p.actor_id)=(p_team_id,p_draft_id,p_expected_revision,v_user);
  return v_publication;
end;
$$;

create function private.event_map_configuration_row(p_configuration private.event_map_halls) returns jsonb
language sql stable strict security invoker set search_path='' as $$
  select jsonb_build_object('team_id',c.team_id,'event_id',c.event_id,'venue_id',venue.id,'venue_name',venue.name,
    'hall_id',h.id,'hall_name',h.name,'configuration_revision',c.revision,
    'draft_id',d.id,'draft_revision',v.revision,'draft_name',v.file->>'name',
    'source_template_id',d.source_template_id,'source_template_revision',d.source_template_revision,
    'source_template_name',source.file->>'name','source_applied_at',d.source_applied_at,
    'published_map_id',published.id,'updated_at',c.updated_at,'updated_by',c.updated_by,
    'draft',case when v.draft_id is null then null else private.map_draft_row(v) end)
  from private.event_map_halls c join public.halls h on (h.team_id,h.id)=(c.team_id,c.hall_id)
  join public.venues venue on (venue.team_id,venue.id)=(h.team_id,h.venue_id)
  left join private.map_drafts d on (d.team_id,d.event_id,d.id)=(c.team_id,c.event_id,c.draft_id)
  left join private.map_draft_versions v on (v.team_id,v.draft_id,v.revision)=(d.team_id,d.id,d.revision)
  left join private.map_draft_versions source on (source.team_id,source.draft_id,source.revision)=(d.team_id,d.source_template_id,d.source_template_revision)
  left join public.event_maps published on (published.team_id,published.event_id,published.hall_id)=(c.team_id,c.event_id,c.hall_id)
  where (c.team_id,c.event_id,c.hall_id)=(p_configuration.team_id,p_configuration.event_id,p_configuration.hall_id);
$$;

create function private.attach_event_map_hall(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_operation_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  v_payload jsonb := jsonb_build_object('eventId',p_event_id,'hallId',p_hall_id);
  v_result jsonb;v_configuration private.event_map_halls%rowtype;
begin
  if p_event_id is null or p_hall_id is null then raise exception 'Provide an activity and cloud hall.' using errcode='22023'; end if;
  v_result := private.map_asset_replay(p_team_id,p_operation_id,v_user,'attach_event_map_hall',v_payload);
  if v_result is not null then return v_result; end if;
  perform 1 from public.halls h where h.team_id=p_team_id and h.id=p_hall_id for key share;
  if not found then raise exception 'The cloud hall is unavailable.' using errcode='23503'; end if;
  insert into private.event_map_halls(team_id,event_id,hall_id,updated_by) values(p_team_id,p_event_id,p_hall_id,v_user)
    on conflict do nothing;
  select * into v_configuration from private.event_map_halls c where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,p_hall_id) for update;
  v_result := private.event_map_configuration_row(v_configuration);
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,event_id,payload,result)
    values(p_team_id,p_operation_id,v_user,'attach_event_map_hall',p_event_id,v_payload,v_result);
  return v_result;
end;
$$;

create function private.apply_event_map_template(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_template_id uuid,
  p_template_revision integer,p_expected_configuration_revision integer,p_operation_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  v_payload jsonb := jsonb_build_object('eventId',p_event_id,'hallId',p_hall_id,'templateId',p_template_id,
    'templateRevision',p_template_revision,'expectedConfigurationRevision',p_expected_configuration_revision);
  v_result jsonb;v_configuration private.event_map_halls%rowtype;v_source private.map_draft_versions%rowtype;
  v_hall public.halls%rowtype;v_location jsonb;v_draft uuid;v_now timestamptz := clock_timestamp();
begin
  if p_event_id is null or p_hall_id is null or p_template_id is null or p_template_revision is null or p_template_revision<1
    or p_expected_configuration_revision is null or p_expected_configuration_revision<1 then
    raise exception 'Choose a saved template version and the current activity hall configuration.' using errcode='22023'; end if;
  v_result := private.map_asset_replay(p_team_id,p_operation_id,v_user,'apply_event_map_template',v_payload);
  if v_result is not null then return v_result; end if;
  select * into v_configuration from private.event_map_halls c where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,p_hall_id) for update;
  if not found then raise exception 'Add this hall to the activity first.' using errcode='23503'; end if;
  if v_configuration.revision<>p_expected_configuration_revision or v_configuration.revision>=2147483647 then
    raise exception 'The activity hall configuration was updated elsewhere.' using errcode='40001'; end if;
  if exists(select 1 from public.event_maps m where (m.team_id,m.event_id,m.hall_id)=(p_team_id,p_event_id,p_hall_id)) then
    raise exception 'A published activity map cannot be replaced.' using errcode='23505'; end if;
  select v.* into v_source from private.map_drafts d join private.map_draft_versions v
    on (v.team_id,v.draft_id)=(d.team_id,d.id)
    where d.team_id=p_team_id and d.id=p_template_id and d.event_id is null and v.revision=p_template_revision;
  if not found then raise exception 'The team template version is unavailable.' using errcode='23503'; end if;
  if v_source.hall_id is distinct from p_hall_id then
    raise exception 'Choose a team template version assigned to this cloud hall.' using errcode='22023'; end if;
  select * into v_hall from public.halls h where h.team_id=p_team_id and h.id=p_hall_id
    and h.venue_id=(v_source.location->>'venueId')::uuid for key share;
  if not found then raise exception 'The cloud hall is unavailable.' using errcode='23503'; end if;
  select jsonb_build_object('venueId',venue.id,'venueName',venue.name,'hallId',v_hall.id,'hallName',v_hall.name)
    into v_location from public.venues venue where venue.team_id=p_team_id and venue.id=v_hall.venue_id;
  if v_source.image_hash is not null and (not private.map_asset_image_matches(v_source.image_path,p_team_id,null,v_source.image_hash)
    or not exists(select 1 from storage.objects o where o.bucket_id='stallrun-map-drafts' and o.name=v_source.image_path
      and o.archived_at is null and not coalesce(o.is_delete_marker,false))) then
    raise exception 'The source template image is unavailable.' using errcode='23503'; end if;
  perform private.validate_map_draft_file(v_source.file,v_location);
  v_draft := gen_random_uuid();
  insert into private.map_drafts(owner_id,team_id,id,event_id,revision,created_at,hall_id,source_template_id,source_template_revision,source_applied_at)
    values(v_user,p_team_id,v_draft,p_event_id,1,v_now,p_hall_id,p_template_id,p_template_revision,v_now);
  insert into private.map_draft_versions(owner_id,team_id,draft_id,revision,operation_id,file,location,image_hash,image_path,saved_by,saved_at,hall_id)
    values(v_user,p_team_id,v_draft,1,p_operation_id,v_source.file,v_location,v_source.image_hash,v_source.image_path,v_user,v_now,p_hall_id);
  update private.event_map_halls c set draft_id=v_draft,revision=c.revision+1,updated_at=v_now,updated_by=v_user
    where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,p_hall_id) returning * into v_configuration;
  v_result := private.event_map_configuration_row(v_configuration);
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,event_id,payload,result)
    values(p_team_id,p_operation_id,v_user,'apply_event_map_template',p_event_id,v_payload,v_result);
  return v_result;
end;
$$;

create function private.list_map_halls(p_team_id uuid,p_venue_id uuid default null)
returns table(id uuid,team_id uuid,venue_id uuid,name text,revision integer,created_by uuid,saved_by uuid,created_at timestamptz,updated_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.member_actor();
  if not private.map_asset_capability(p_team_id,null,'read') then raise exception 'The team catalogue is unavailable.' using errcode='42501'; end if;
  return query select h.id,h.team_id,h.venue_id,h.name,h.revision,h.created_by,h.saved_by,h.created_at,h.updated_at
    from public.halls h where h.team_id=p_team_id and (p_venue_id is null or h.venue_id=p_venue_id) order by h.name,h.id;
end;
$$;
create function private.list_event_map_configuration(p_team_id uuid,p_event_id uuid)
returns table(team_id uuid,event_id uuid,venue_id uuid,venue_name text,hall_id uuid,hall_name text,configuration_revision integer,
  draft_id uuid,draft_revision integer,draft_name text,source_template_id uuid,source_template_revision integer,source_template_name text,
  source_applied_at timestamptz,published_map_id uuid,updated_at timestamptz,updated_by uuid,draft jsonb)
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.member_actor();
  if p_event_id is null or not private.map_asset_capability(p_team_id,p_event_id,'read') then
    raise exception 'The activity map configuration is unavailable.' using errcode='42501'; end if;
  return query select row.* from private.event_map_halls c cross join lateral
    jsonb_to_record(private.event_map_configuration_row(c)) as row(team_id uuid,event_id uuid,venue_id uuid,venue_name text,
      hall_id uuid,hall_name text,configuration_revision integer,draft_id uuid,draft_revision integer,draft_name text,
      source_template_id uuid,source_template_revision integer,source_template_name text,source_applied_at timestamptz,
      published_map_id uuid,updated_at timestamptz,updated_by uuid,draft jsonb)
    where c.team_id=p_team_id and c.event_id=p_event_id order by row.venue_name,row.hall_name,row.hall_id;
end;
$$;

create function public.list_map_drafts(p_team_id uuid,p_event_id uuid)
returns table(id uuid,revision integer,file jsonb,location jsonb,image_hash text,saved_at timestamptz,team_id uuid,event_id uuid,
  image_path text,created_by uuid,created_at timestamptz,saved_by uuid,source_template_id uuid,source_template_revision integer,
  source_applied_at timestamptz,venue_id uuid,hall_id uuid)
language sql stable security invoker set search_path='' as $$ select * from private.list_map_drafts(p_team_id,p_event_id); $$;
create function public.list_map_draft_versions(p_team_id uuid,p_event_id uuid,p_draft_id uuid)
returns table(id uuid,revision integer,file jsonb,location jsonb,image_hash text,saved_at timestamptz,team_id uuid,event_id uuid,
  image_path text,created_by uuid,created_at timestamptz,saved_by uuid,source_template_id uuid,source_template_revision integer,
  source_applied_at timestamptz,venue_id uuid,hall_id uuid)
language sql stable security invoker set search_path='' as $$ select * from private.list_map_draft_versions(p_team_id,p_event_id,p_draft_id); $$;
create function public.save_map_draft(p_team_id uuid,p_event_id uuid,p_draft_id uuid,p_expected_revision integer,
  p_file jsonb,p_location jsonb,p_image_hash text,p_operation_id uuid,p_image_path text default null) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.save_map_draft(p_team_id,p_event_id,p_draft_id,p_expected_revision,p_file,p_location,p_image_hash,p_operation_id,p_image_path);
$$;
create function public.list_map_halls(p_team_id uuid,p_venue_id uuid default null)
returns table(id uuid,team_id uuid,venue_id uuid,name text,revision integer,created_by uuid,saved_by uuid,created_at timestamptz,updated_at timestamptz)
language sql stable security invoker set search_path='' as $$ select * from private.list_map_halls(p_team_id,p_venue_id); $$;
create function public.save_map_venue(p_team_id uuid,p_venue_id uuid,p_expected_revision integer,p_name text,p_address text,p_description text,p_operation_id uuid) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.save_map_venue(p_team_id,p_venue_id,p_expected_revision,p_name,p_address,p_description,p_operation_id);
$$;
create function public.save_map_hall(p_team_id uuid,p_venue_id uuid,p_hall_id uuid,p_expected_revision integer,p_name text,p_operation_id uuid) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.save_map_hall(p_team_id,p_venue_id,p_hall_id,p_expected_revision,p_name,p_operation_id);
$$;
create function public.list_event_map_configuration(p_team_id uuid,p_event_id uuid)
returns table(team_id uuid,event_id uuid,venue_id uuid,venue_name text,hall_id uuid,hall_name text,configuration_revision integer,
  draft_id uuid,draft_revision integer,draft_name text,source_template_id uuid,source_template_revision integer,source_template_name text,
  source_applied_at timestamptz,published_map_id uuid,updated_at timestamptz,updated_by uuid,draft jsonb)
language sql stable security invoker set search_path='' as $$ select * from private.list_event_map_configuration(p_team_id,p_event_id); $$;
create function public.attach_event_map_hall(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_operation_id uuid) returns jsonb
language sql volatile security invoker set search_path='' as $$ select private.attach_event_map_hall(p_team_id,p_event_id,p_hall_id,p_operation_id); $$;
create function public.apply_event_map_template(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_template_id uuid,
  p_template_revision integer,p_expected_configuration_revision integer,p_operation_id uuid) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.apply_event_map_template(p_team_id,p_event_id,p_hall_id,p_template_id,p_template_revision,p_expected_configuration_revision,p_operation_id);
$$;

-- Private SECURITY DEFINER command boundaries are explicit; no table write privileges are widened.
revoke all on function private.lock_map_asset_scope(uuid,uuid,text),private.map_asset_replay(uuid,uuid,uuid,text,jsonb),
  private.map_venue_row(public.venues),private.map_hall_row(public.halls),private.event_map_configuration_row(private.event_map_halls),
  private.map_asset_image_matches(text,uuid,uuid,text),private.ensure_event_map_hall_configuration() from public,anon,authenticated;
revoke all on function private.map_asset_capability(uuid,uuid,text),private.can_upload_map_draft_image(text),
  public.get_map_asset_capabilities(uuid,uuid),
  private.list_map_drafts(uuid,uuid),private.list_map_draft_versions(uuid,uuid,uuid),
  public.list_map_drafts(uuid,uuid),public.list_map_draft_versions(uuid,uuid,uuid),
  private.save_map_draft(uuid,uuid,uuid,integer,jsonb,jsonb,text,uuid,text),public.save_map_draft(uuid,uuid,uuid,integer,jsonb,jsonb,text,uuid,text),
  private.list_map_halls(uuid,uuid),public.list_map_halls(uuid,uuid),
  private.save_map_venue(uuid,uuid,integer,text,text,text,uuid),public.save_map_venue(uuid,uuid,integer,text,text,text,uuid),
  private.save_map_hall(uuid,uuid,uuid,integer,text,uuid),public.save_map_hall(uuid,uuid,uuid,integer,text,uuid),
  private.list_event_map_configuration(uuid,uuid),public.list_event_map_configuration(uuid,uuid),
  private.attach_event_map_hall(uuid,uuid,uuid,uuid),public.attach_event_map_hall(uuid,uuid,uuid,uuid),
  private.apply_event_map_template(uuid,uuid,uuid,uuid,integer,integer,uuid),public.apply_event_map_template(uuid,uuid,uuid,uuid,integer,integer,uuid)
  from public,anon,authenticated;
grant execute on function private.map_asset_capability(uuid,uuid,text),private.can_upload_map_draft_image(text),
  public.get_map_asset_capabilities(uuid,uuid),
  private.list_map_drafts(uuid,uuid),private.list_map_draft_versions(uuid,uuid,uuid),
  public.list_map_drafts(uuid,uuid),public.list_map_draft_versions(uuid,uuid,uuid),
  private.save_map_draft(uuid,uuid,uuid,integer,jsonb,jsonb,text,uuid,text),public.save_map_draft(uuid,uuid,uuid,integer,jsonb,jsonb,text,uuid,text),
  private.list_map_halls(uuid,uuid),public.list_map_halls(uuid,uuid),
  private.save_map_venue(uuid,uuid,integer,text,text,text,uuid),public.save_map_venue(uuid,uuid,integer,text,text,text,uuid),
  private.save_map_hall(uuid,uuid,uuid,integer,text,uuid),public.save_map_hall(uuid,uuid,uuid,integer,text,uuid),
  private.list_event_map_configuration(uuid,uuid),public.list_event_map_configuration(uuid,uuid),
  private.attach_event_map_hall(uuid,uuid,uuid,uuid),public.attach_event_map_hall(uuid,uuid,uuid,uuid),
  private.apply_event_map_template(uuid,uuid,uuid,uuid,integer,integer,uuid),public.apply_event_map_template(uuid,uuid,uuid,uuid,integer,integer,uuid)
  to authenticated;

comment on table private.map_drafts is 'Team-owned editable templates or activity-local drafts. owner_id is immutable creator provenance, never the access filter.';
comment on column private.map_draft_versions.image_path is 'Exact private immutable image reference. Preserves legacy creator paths and source template assets without copying or renaming storage metadata.';
comment on table private.event_map_halls is 'Activity hall configuration, separate from the immutable published event_maps snapshots.';
notify pgrst,'reload schema';
commit;

-- Add covering indexes for the activity configuration's catalogue and editor foreign keys.
-- Apply after the team_map_assets migration; does not change data or access rules.
begin;
create index event_map_halls_hall on private.event_map_halls(team_id,hall_id);
create index event_map_halls_editor on private.event_map_halls(team_id,updated_by);
commit;
