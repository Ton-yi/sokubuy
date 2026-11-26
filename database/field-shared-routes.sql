-- Shared route content is versioned. Visits and the active route stay on the device.
begin;

alter table public.teams
  add column members_can_manage_route_visibility boolean not null default true,
  add column members_can_delete_routes boolean not null default true;
revoke select on public.teams from authenticated;
grant select (id,name,created_by,created_at,membership_revision) on public.teams to authenticated;

create function private.is_team_route_admin(p_team_id uuid, p_user_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select from public.team_members where team_id=p_team_id and user_id=p_user_id
    and status='active' and membership_kind='member' and role in ('owner','admin'));
$$;

create function private.get_team_route_permissions(p_team_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_actor uuid := private.member_actor();
begin
  if not private.is_team_route_admin(p_team_id,v_actor) then
    raise exception '只有团队拥有者和管理者可以查看团队路线权限设置。' using errcode='42501';
  end if;
  return (select jsonb_build_object('teamId',id,'membersCanManageRouteVisibility',members_can_manage_route_visibility,
    'membersCanDeleteRoutes',members_can_delete_routes) from public.teams where id=p_team_id);
end $$;

create function private.set_team_route_permissions(
  p_team_id uuid, p_operation_id uuid, p_expected_manage_visibility boolean, p_expected_delete_routes boolean,
  p_members_can_manage_route_visibility boolean, p_members_can_delete_routes boolean
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_team public.teams%rowtype;
  v_receipt private.team_member_command_receipts%rowtype;
  v_request jsonb;
  v_result jsonb;
begin
  if p_team_id is null or p_operation_id is null or p_expected_manage_visibility is null or p_expected_delete_routes is null
    or p_members_can_manage_route_visibility is null or p_members_can_delete_routes is null then
    raise exception '团队路线权限参数无效。' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('stallrun.team-route-permissions/'||v_actor::text||'/'||p_operation_id::text,0));
  select * into v_team from public.teams where id=p_team_id for no key update;
  perform 1 from public.team_members where team_id=p_team_id and user_id=v_actor for update;
  if not private.is_team_route_admin(p_team_id,v_actor) then
    raise exception '只有团队拥有者和管理者可以更改团队路线权限设置。' using errcode='42501';
  end if;
  v_request := jsonb_build_object('action','set_team_route_permissions','teamId',p_team_id,
    'expectedManageVisibility',p_expected_manage_visibility,'expectedDeleteRoutes',p_expected_delete_routes,
    'membersCanManageRouteVisibility',p_members_can_manage_route_visibility,'membersCanDeleteRoutes',p_members_can_delete_routes);
  select * into v_receipt from private.team_member_command_receipts where user_id=v_actor and operation_id=p_operation_id;
  if found then
    if v_receipt.request <> v_request then raise exception '操作编号已被使用。' using errcode='22023'; end if;
    return v_receipt.result || jsonb_build_object('duplicate',true);
  end if;
  if (v_team.members_can_manage_route_visibility,v_team.members_can_delete_routes)
       <> (p_members_can_manage_route_visibility,p_members_can_delete_routes)
    and (v_team.members_can_manage_route_visibility,v_team.members_can_delete_routes)
       <> (p_expected_manage_visibility,p_expected_delete_routes) then
    raise exception '团队路线权限设置已有变更，请刷新后重试。' using errcode='40001';
  end if;
  update public.teams set members_can_manage_route_visibility=p_members_can_manage_route_visibility,
    members_can_delete_routes=p_members_can_delete_routes where id=p_team_id;
  v_result := private.get_team_route_permissions(p_team_id) || jsonb_build_object('duplicate',false);
  insert into private.team_member_command_receipts(user_id,operation_id,request,result)
    values(v_actor,p_operation_id,v_request,v_result);
  return v_result;
end $$;

create function private.valid_field_route_style(p_style jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
  v_key text;
  v_number numeric;
begin
  if jsonb_typeof(p_style) is distinct from 'object' then return false; end if;
  if p_style - array['color','opacity','width','pattern','arrowHead','startCap','startCapSize','startOffset',
    'endOffset','startCapColor','arrowHeadColor'] <> '{}'::jsonb
    or not (p_style ?& array['color','pattern','arrowHead','startCap']) then return false; end if;
  foreach v_key in array array['color','startCapColor','arrowHeadColor'] loop
    if p_style ? v_key and (jsonb_typeof(p_style->v_key) <> 'string' or
      (p_style->>v_key) collate "C" !~ '^#[0-9a-f]{6}$') then return false; end if;
  end loop;
  foreach v_key in array array['opacity','width','startCapSize','startOffset','endOffset'] loop
    if jsonb_typeof(p_style->v_key) is distinct from 'number' then return false; end if;
    v_number := (p_style->>v_key)::numeric;
    if v_key='width' then
      if v_number not between 1 and 6 then return false; end if;
      if v_number*2 <> trunc(v_number*2) then return false; end if;
    elsif v_number <> trunc(v_number) or (case v_key
      when 'opacity' then v_number not between 0 and 100
      when 'startCapSize' then v_number not between 4 and 20
      else v_number not between 0 and 30 end) then return false;
    end if;
  end loop;
  return coalesce(p_style->>'pattern' in ('solid','dashed') and p_style->>'arrowHead' in ('standard','wide','none')
    and p_style->>'startCap' in ('none','circle','square'),false);
end $$;

create function private.valid_field_route_stops(p_event_map_id uuid, p_stops jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare elem jsonb;
begin
  if p_event_map_id is null or jsonb_typeof(p_stops) is distinct from 'array' then return false; end if;
  if jsonb_array_length(p_stops) not between 1 and 500 then return false; end if;
  for elem in select value from jsonb_array_elements(p_stops) loop
    if jsonb_typeof(elem) <> 'object' then return false; end if;
    if elem - array['mapId','boothId','boothCode'] <> '{}'::jsonb
      or elem->>'mapId' is distinct from p_event_map_id::text
      or jsonb_typeof(elem->'boothId') is distinct from 'string' or jsonb_typeof(elem->'boothCode') is distinct from 'string'
      or length(btrim(elem->>'boothId')) not between 1 and 120 or length(btrim(elem->>'boothCode')) not between 1 and 80
      or (elem->>'boothId') collate "C" ~ '[[:cntrl:]]' or (elem->>'boothCode') collate "C" ~ '[[:cntrl:]]' then return false; end if;
  end loop;
  return (select count(distinct value->>'boothId') from jsonb_array_elements(p_stops)) = jsonb_array_length(p_stops);
end $$;

create table public.field_routes (
  id uuid primary key,
  team_id uuid not null,
  event_id uuid not null,
  event_map_id uuid not null references public.event_maps(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 80 and name collate "C" !~ '[[:cntrl:]]'),
  stops jsonb not null check (private.valid_field_route_stops(event_map_id,stops)),
  style jsonb not null check (private.valid_field_route_style(style)),
  visibility text not null default 'shared' check (visibility in ('shared','private')),
  owner_user_id uuid not null references auth.users(id),
  created_by uuid not null references auth.users(id),
  updated_by uuid not null references auth.users(id),
  version bigint not null default 1 check (version >= 1),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  foreign key (team_id,event_id) references public.events(team_id,id) on delete cascade,
  foreign key (team_id,event_id,event_map_id) references public.event_maps(team_id,event_id,id) on delete cascade
);
create index field_routes_event_map_idx on public.field_routes(team_id,event_id,event_map_id);
create index field_routes_owner_idx on public.field_routes(owner_user_id);
alter table public.field_routes enable row level security;
revoke all on public.field_routes from public,anon,authenticated,service_role;
grant select on public.field_routes to authenticated;

create function private.can_read_field_route(p_team_id uuid, p_event_id uuid, p_event_map_id uuid, p_visibility text, p_owner_user_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select auth.jwt())->'is_anonymous' = 'false'::jsonb,false)
    and (p_visibility='shared' or p_owner_user_id=(select auth.uid()))
    and exists (select from public.event_maps m where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,p_event_map_id)
      and private.can_operate_event_day(p_team_id,p_event_id,(select auth.uid()),m.event_day));
$$;
create policy field_routes_read on public.field_routes for select to authenticated
  using (private.can_read_field_route(team_id,event_id,event_map_id,visibility,owner_user_id));

-- Former readers still need a map-scoped signal after the route itself becomes unreadable.
create table public.field_route_changes (
  id bigint generated always as identity primary key,
  team_id uuid not null,
  event_id uuid not null,
  event_map_id uuid not null references public.event_maps(id) on delete cascade,
  created_at timestamptz not null default clock_timestamp(),
  foreign key (team_id,event_id,event_map_id) references public.event_maps(team_id,event_id,id) on delete cascade
);
create index field_route_changes_event_idx on public.field_route_changes(event_id,id);
alter table public.field_route_changes enable row level security;
revoke all on public.field_route_changes from public,anon,authenticated,service_role;
grant select on public.field_route_changes to authenticated;
create policy field_route_changes_read on public.field_route_changes for select to authenticated
  using (private.can_read_field_route(team_id,event_id,event_map_id,'shared',null));

do $$ begin
  if exists(select from pg_publication where pubname='supabase_realtime') and not exists(
    select from pg_publication_tables where (pubname,schemaname,tablename)=('supabase_realtime','public','field_routes')) then
    alter publication supabase_realtime add table public.field_routes;
  end if;
  if exists(select from pg_publication where pubname='supabase_realtime') and not exists(
    select from pg_publication_tables where (pubname,schemaname,tablename)=('supabase_realtime','public','field_route_changes')) then
    alter publication supabase_realtime add table public.field_route_changes;
  end if;
end $$;

create table public.field_route_user_preferences (
  user_id uuid not null references auth.users(id) on delete cascade,
  route_id uuid not null references public.field_routes(id) on delete cascade,
  use_personal_style boolean not null default false,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (user_id,route_id)
);
create index field_route_user_preferences_route_idx on public.field_route_user_preferences(route_id);
alter table public.field_route_user_preferences enable row level security;
revoke all on public.field_route_user_preferences from public,anon,authenticated,service_role;
grant select,insert,update,delete on public.field_route_user_preferences to authenticated;
create policy field_route_user_preferences_self on public.field_route_user_preferences for all to authenticated
  using (coalesce((select auth.jwt())->'is_anonymous'='false'::jsonb,false) and (select auth.uid())=user_id)
  with check (coalesce((select auth.jwt())->'is_anonymous'='false'::jsonb,false) and (select auth.uid())=user_id
    and exists(select from public.field_routes r where r.id=route_id
      and private.can_read_field_route(r.team_id,r.event_id,r.event_map_id,r.visibility,r.owner_user_id)));

create table public.user_field_route_style_defaults (
  user_id uuid primary key references auth.users(id) on delete cascade,
  style jsonb not null check (private.valid_field_route_style(style)),
  updated_at timestamptz not null default clock_timestamp()
);
alter table public.user_field_route_style_defaults enable row level security;
revoke all on public.user_field_route_style_defaults from public,anon,authenticated,service_role;
grant select,insert,update,delete on public.user_field_route_style_defaults to authenticated;
create policy user_field_route_style_defaults_self on public.user_field_route_style_defaults for all to authenticated
  using (coalesce((select auth.jwt())->'is_anonymous'='false'::jsonb,false) and (select auth.uid())=user_id)
  with check (coalesce((select auth.jwt())->'is_anonymous'='false'::jsonb,false) and (select auth.uid())=user_id);

create table private.field_route_command_receipts (
  team_id uuid not null, event_id uuid not null, user_id uuid not null, operation_id uuid not null,
  command_type text not null, payload_hash text not null, response jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key (team_id,event_id,user_id,operation_id)
);
alter table private.field_route_command_receipts enable row level security;
revoke all on private.field_route_command_receipts from public,anon,authenticated,service_role;
create trigger field_route_receipt_immutable before update or delete on private.field_route_command_receipts
  for each row execute function private.reject_mutation();

-- Intentionally retain this ledger after a shared route is deleted.
create table private.field_route_migration_items (
  team_id uuid not null, event_id uuid not null, user_id uuid not null,
  client_route_key text not null check (length(btrim(client_route_key)) between 1 and 200),
  route_id uuid not null,
  primary key (team_id,event_id,user_id,client_route_key)
);
alter table private.field_route_migration_items enable row level security;
revoke all on private.field_route_migration_items from public,anon,authenticated,service_role;

create function private.field_route_actor(p_expected_user_id uuid) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v_actor uuid := private.member_actor();
begin
  if v_actor is distinct from p_expected_user_id then
    raise exception '登录账号已变化。' using errcode='42501';
  end if;
  return v_actor;
end $$;

create function private.field_route_json(r public.field_routes, owner_name text, personal boolean) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id',r.id,'mapId',r.event_map_id,'name',r.name,'stops',r.stops,'style',r.style,
    'visibility',r.visibility,'ownerUserId',r.owner_user_id,'ownerName',owner_name,'createdBy',r.created_by,
    'updatedBy',r.updated_by,'version',r.version::text,'createdAt',r.created_at,'updatedAt',r.updated_at,
    'usePersonalStyle',coalesce(personal,false));
$$;

create function private.list_field_routes(p_team_id uuid, p_event_id uuid, p_expected_user_id uuid, p_event_day date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.field_route_actor(p_expected_user_id);
  v_admin boolean := private.is_team_route_admin(p_team_id,v_actor);
  v_routes jsonb;
begin
  if not (private.can_operate_event_day(p_team_id,p_event_id,v_actor,p_event_day) or
    (p_event_day is null and (private.has_full_event_access(p_team_id,p_event_id,v_actor)
      or private.has_day_event_access(p_team_id,p_event_id,v_actor)))) then
    raise exception '无权访问该活动日。' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(private.field_route_json(r,tm.display_name,pref.use_personal_style)
    order by r.created_at,r.id),'[]'::jsonb) into v_routes from public.field_routes r
    join public.event_maps m on m.id=r.event_map_id
    left join public.team_members tm on (tm.team_id,tm.user_id)=(r.team_id,r.owner_user_id)
    left join public.field_route_user_preferences pref on (pref.user_id,pref.route_id)=(v_actor,r.id)
    where (r.team_id,r.event_id)=(p_team_id,p_event_id) and m.event_day is not distinct from p_event_day
      and (r.visibility='shared' or r.owner_user_id=v_actor)
      and private.can_operate_event_day(p_team_id,p_event_id,v_actor,m.event_day);
  return (select jsonb_build_object('routes',v_routes,'isTeamAdmin',v_admin,
    'canManageRouteVisibility',v_admin or t.members_can_manage_route_visibility,
    'canDeleteRoutes',v_admin or t.members_can_delete_routes,
    'personalDefaultStyle',(select style from public.user_field_route_style_defaults where user_id=v_actor))
    from public.teams t where t.id=p_team_id);
end $$;

create function private.field_route_replay(p_team_id uuid, p_event_id uuid, p_actor uuid, p_operation_id uuid,
  p_command text, p_hash text) returns jsonb language plpgsql stable set search_path = '' as $$
declare receipt private.field_route_command_receipts%rowtype;
begin
  select * into receipt from private.field_route_command_receipts
    where (team_id,event_id,user_id,operation_id)=(p_team_id,p_event_id,p_actor,p_operation_id);
  if not found then return null; end if;
  if (receipt.command_type,receipt.payload_hash) <> (p_command,p_hash) then
    raise exception '此操作编号已用于其他请求。' using errcode='23505';
  end if;
  return receipt.response;
end $$;

create function private.save_field_route(
  p_team_id uuid, p_event_id uuid, p_expected_user_id uuid, p_operation_id uuid, p_route_id uuid,
  p_event_map_id uuid, p_name text, p_stops jsonb, p_style jsonb, p_visibility text,
  p_expected_version bigint, p_use_personal_style boolean
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := private.field_route_actor(p_expected_user_id);
  v_hash text;
  v_result jsonb;
  v_route public.field_routes%rowtype;
  v_previous_shared_map uuid;
  v_content_changed boolean := true;
  v_manage boolean;
begin
  if p_operation_id is null or p_route_id is null or p_event_map_id is null or p_name is null
    or length(btrim(p_name)) not between 1 and 80 or p_name collate "C" ~ '[[:cntrl:]]'
    or not private.valid_field_route_stops(p_event_map_id,p_stops) or not private.valid_field_route_style(p_style)
    or p_visibility is null or p_visibility not in ('shared','private') or p_expected_version < 1 then
    raise exception '路线名称、站点、样式或版本无效。' using errcode='22023';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  select private.is_team_route_admin(p_team_id,v_actor) or members_can_manage_route_visibility into v_manage
    from public.teams where id=p_team_id;
  v_hash := encode(sha256(convert_to(jsonb_build_array(p_route_id,p_event_map_id,p_name,p_stops,p_style,
    p_visibility,p_expected_version,p_use_personal_style)::text,'UTF8')),'hex');
  if not exists (select from public.event_maps m where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,p_event_map_id)
    and private.can_operate_event_day(p_team_id,p_event_id,v_actor,m.event_day)) then
    raise exception '无权访问目标地图。' using errcode='42501';
  end if;
  v_result := private.field_route_replay(p_team_id,p_event_id,v_actor,p_operation_id,'save',v_hash);
  if v_result is not null then
    if not exists (select from public.field_routes r where (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,p_route_id)
      and private.can_read_field_route(p_team_id,p_event_id,r.event_map_id,r.visibility,r.owner_user_id)) then
      raise exception '当前路线已删除或无权访问。' using errcode='42501';
    end if;
    return v_result;
  end if;
  if p_expected_version is null then
    if not v_manage and p_visibility <> 'shared' then
      raise exception '当前团队设置不允许一般成员创建仅自己可见的路线，请切换为他人可见后再保存。' using errcode='42501';
    end if;
    insert into public.field_routes(id,team_id,event_id,event_map_id,name,stops,style,visibility,owner_user_id,created_by,updated_by)
      values(p_route_id,p_team_id,p_event_id,p_event_map_id,btrim(p_name),p_stops,p_style,p_visibility,v_actor,v_actor,v_actor)
      returning * into v_route;
  else
    select * into v_route from public.field_routes where id=p_route_id and (team_id,event_id)=(p_team_id,p_event_id) for update;
    if not found then raise exception '这条路线已被删除，无法保存修改。' using errcode='40001'; end if;
    if not private.can_read_field_route(p_team_id,p_event_id,v_route.event_map_id,v_route.visibility,v_route.owner_user_id) then
      raise exception '当前路线已设为仅创建者可见或无权访问。' using errcode='42501';
    end if;
    if v_route.version <> p_expected_version then
      raise exception '这条路线已被其他成员修改，请重新读取后再保存。' using errcode='40001';
    end if;
    v_content_changed := (btrim(p_name),p_event_map_id,p_stops,p_style,p_visibility)
      is distinct from (v_route.name,v_route.event_map_id,v_route.stops,v_route.style,v_route.visibility);
    if v_content_changed then
      if v_route.visibility='shared' then v_previous_shared_map := v_route.event_map_id; end if;
      if p_visibility <> v_route.visibility then
        if not v_manage then raise exception '当前团队设置不允许一般成员更改路线可见性。' using errcode='42501'; end if;
        if p_visibility='private' then v_route.owner_user_id := v_actor; end if;
      end if;
      update public.field_routes set name=btrim(p_name),event_map_id=p_event_map_id,stops=p_stops,style=p_style,
        visibility=p_visibility,owner_user_id=v_route.owner_user_id,updated_by=v_actor,version=v_route.version+1,
        updated_at=clock_timestamp() where id=p_route_id returning * into v_route;
    end if;
  end if;
  if v_content_changed and (v_route.visibility='shared' or v_previous_shared_map is not null) then
    insert into public.field_route_changes(team_id,event_id,event_map_id) values(p_team_id,p_event_id,v_route.event_map_id);
    if v_previous_shared_map <> v_route.event_map_id then
      insert into public.field_route_changes(team_id,event_id,event_map_id) values(p_team_id,p_event_id,v_previous_shared_map);
    end if;
  end if;
  if p_use_personal_style is not null then
    insert into public.field_route_user_preferences(user_id,route_id,use_personal_style) values(v_actor,p_route_id,p_use_personal_style)
      on conflict (user_id,route_id) do update set use_personal_style=excluded.use_personal_style,updated_at=excluded.updated_at;
  end if;
  v_result := jsonb_build_object('route',private.field_route_json(v_route,
    (select display_name from public.team_members where team_id=p_team_id and user_id=v_route.owner_user_id),
    (select use_personal_style from public.field_route_user_preferences where user_id=v_actor and route_id=p_route_id)));
  insert into private.field_route_command_receipts(team_id,event_id,user_id,operation_id,command_type,payload_hash,response)
    values(p_team_id,p_event_id,v_actor,p_operation_id,'save',v_hash,v_result);
  return v_result;
end $$;

create function private.delete_field_route(p_team_id uuid, p_event_id uuid, p_expected_user_id uuid, p_operation_id uuid,
  p_route_id uuid, p_expected_version bigint) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := private.field_route_actor(p_expected_user_id);
  v_route public.field_routes%rowtype;
  v_result jsonb;
  v_hash text := encode(sha256(convert_to(jsonb_build_array(p_route_id,p_expected_version)::text,'UTF8')),'hex');
begin
  if p_operation_id is null or p_route_id is null or p_expected_version is null or p_expected_version < 1 then
    raise exception '删除路线参数无效。' using errcode='22023';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  v_result := private.field_route_replay(p_team_id,p_event_id,v_actor,p_operation_id,'delete',v_hash);
  if v_result is not null then return v_result; end if;
  if not (private.is_team_route_admin(p_team_id,v_actor) or (select members_can_delete_routes from public.teams where id=p_team_id)) then
    raise exception '当前团队设置不允许一般成员删除路线。' using errcode='42501';
  end if;
  select * into v_route from public.field_routes where id=p_route_id and (team_id,event_id)=(p_team_id,p_event_id) for update;
  if not found then raise exception '这条路线已被删除。' using errcode='40001'; end if;
  if not private.can_read_field_route(p_team_id,p_event_id,v_route.event_map_id,v_route.visibility,v_route.owner_user_id) then
    raise exception '无权访问当前路线。' using errcode='42501';
  end if;
  if p_expected_version <> v_route.version then raise exception '路线内容已有变更，请刷新后再确认删除。' using errcode='40001'; end if;
  delete from public.field_routes where id=p_route_id;
  if v_route.visibility='shared' then
    insert into public.field_route_changes(team_id,event_id,event_map_id) values(p_team_id,p_event_id,v_route.event_map_id);
  end if;
  v_result := jsonb_build_object('deletedRouteId',p_route_id);
  insert into private.field_route_command_receipts(team_id,event_id,user_id,operation_id,command_type,payload_hash,response)
    values(p_team_id,p_event_id,v_actor,p_operation_id,'delete',v_hash,v_result);
  return v_result;
end $$;

create function private.set_field_route_personal_style(p_team_id uuid, p_event_id uuid, p_expected_user_id uuid,
  p_route_id uuid, p_use_personal_style boolean) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := private.field_route_actor(p_expected_user_id);
begin
  if p_route_id is null or p_use_personal_style is null then raise exception '个人样式参数无效。' using errcode='22023'; end if;
  perform 1 from public.field_routes r where (r.id,r.team_id,r.event_id)=(p_route_id,p_team_id,p_event_id)
    and private.can_read_field_route(r.team_id,r.event_id,r.event_map_id,r.visibility,r.owner_user_id) for share;
  if not found then raise exception '无权访问当前路线。' using errcode='42501'; end if;
  insert into public.field_route_user_preferences(user_id,route_id,use_personal_style) values(v_actor,p_route_id,p_use_personal_style)
    on conflict (user_id,route_id) do update set use_personal_style=excluded.use_personal_style,updated_at=excluded.updated_at;
  return jsonb_build_object('routeId',p_route_id,'usePersonalStyle',p_use_personal_style);
end $$;

create function private.get_user_field_route_style_default(p_expected_user_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_actor uuid := private.field_route_actor(p_expected_user_id); s public.user_field_route_style_defaults%rowtype;
begin
  select * into s from public.user_field_route_style_defaults where user_id=v_actor;
  return jsonb_build_object('style',s.style,'updatedAt',s.updated_at);
end $$;

create function private.set_user_field_route_style_default(p_expected_user_id uuid, p_style jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := private.field_route_actor(p_expected_user_id); s public.user_field_route_style_defaults%rowtype;
begin
  if not private.valid_field_route_style(p_style) then raise exception '个人路线样式无效。' using errcode='22023'; end if;
  insert into public.user_field_route_style_defaults(user_id,style) values(v_actor,p_style)
    on conflict (user_id) do update set style=excluded.style,updated_at=excluded.updated_at returning * into s;
  return jsonb_build_object('style',s.style,'updatedAt',s.updated_at);
end $$;

create function private.migrate_local_field_routes(p_team_id uuid, p_event_id uuid, p_expected_user_id uuid, p_routes jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := private.field_route_actor(p_expected_user_id);
  item jsonb;
  v_key text;
  v_map uuid;
  v_route uuid;
  v_count integer := 0;
  v_migrated_maps uuid[] := '{}';
begin
  if jsonb_typeof(p_routes) is distinct from 'array' then raise exception '路线列表无效。' using errcode='22023'; end if;
  if jsonb_array_length(p_routes)>250 then raise exception '每次最多迁移 250 条路线。' using errcode='22023'; end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  for item in select value from jsonb_array_elements(p_routes) loop
    v_key := item->>'clientRouteKey';
    continue when jsonb_typeof(item->'clientRouteKey') is distinct from 'string' or length(btrim(v_key)) not between 1 and 200;
    continue when exists(select from private.field_route_migration_items
      where (team_id,event_id,user_id,client_route_key)=(p_team_id,p_event_id,v_actor,v_key));
    begin
      v_map := (item->>'mapId')::uuid;
      v_route := (item->>'id')::uuid;
    exception when invalid_text_representation then continue;
    end;
    continue when v_route is null or jsonb_typeof(item->'name') is distinct from 'string'
      or length(btrim(item->>'name')) not between 1 and 80 or (item->>'name') collate "C" ~ '[[:cntrl:]]'
      or not private.valid_field_route_stops(v_map,item->'stops') or not private.valid_field_route_style(item->'style');
    continue when not exists(select from public.event_maps m where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,v_map)
      and private.can_operate_event_day(p_team_id,p_event_id,v_actor,m.event_day));
    loop
      insert into public.field_routes(id,team_id,event_id,event_map_id,name,stops,style,owner_user_id,created_by,updated_by)
        values(v_route,p_team_id,p_event_id,v_map,btrim(item->>'name'),item->'stops',item->'style',v_actor,v_actor,v_actor)
        on conflict (id) do nothing;
      exit when found;
      v_route := gen_random_uuid();
    end loop;
    insert into private.field_route_migration_items(team_id,event_id,user_id,client_route_key,route_id)
      values(p_team_id,p_event_id,v_actor,v_key,v_route);
    v_count := v_count+1;
    v_migrated_maps := array_append(v_migrated_maps,v_map);
  end loop;
  insert into public.field_route_changes(team_id,event_id,event_map_id)
    select distinct p_team_id,p_event_id,map_id from unnest(v_migrated_maps) as maps(map_id);
  return jsonb_build_object('migratedCount',v_count);
end $$;
revoke all on function private.is_team_route_admin(uuid, uuid) from public, anon, authenticated, service_role;

create function public.get_team_route_permissions(
  p_team_id uuid
) returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.get_team_route_permissions(p_team_id);
$$;
revoke all on function private.get_team_route_permissions(uuid) from public, anon, authenticated, service_role;
grant execute on function private.get_team_route_permissions(uuid) to authenticated;
revoke all on function public.get_team_route_permissions(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_team_route_permissions(uuid) to authenticated;

create function public.set_team_route_permissions(
  p_team_id uuid, p_operation_id uuid, p_expected_manage_visibility boolean, p_expected_delete_routes boolean,
  p_members_can_manage_route_visibility boolean, p_members_can_delete_routes boolean
) returns jsonb language sql security invoker set search_path = '' as $$
  select private.set_team_route_permissions(p_team_id,p_operation_id,p_expected_manage_visibility,p_expected_delete_routes,p_members_can_manage_route_visibility,
    p_members_can_delete_routes);
$$;
revoke all on function private.set_team_route_permissions(uuid, uuid, boolean, boolean, boolean, boolean) from public, anon, authenticated, service_role;
grant execute on function private.set_team_route_permissions(uuid, uuid, boolean, boolean, boolean, boolean) to authenticated;
revoke all on function public.set_team_route_permissions(uuid, uuid, boolean, boolean, boolean, boolean) from public, anon, authenticated, service_role;
grant execute on function public.set_team_route_permissions(uuid, uuid, boolean, boolean, boolean, boolean) to authenticated;
revoke all on function private.valid_field_route_style(jsonb) from public, anon, authenticated, service_role;
grant execute on function private.valid_field_route_style(jsonb) to authenticated;
revoke all on function private.valid_field_route_stops(uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function private.can_read_field_route(uuid, uuid, uuid, text, uuid) from public, anon, authenticated, service_role;
grant execute on function private.can_read_field_route(uuid, uuid, uuid, text, uuid) to authenticated;
revoke all on function private.field_route_actor(uuid) from public, anon, authenticated, service_role;
revoke all on function private.field_route_json(public.field_routes, text, boolean) from public, anon, authenticated, service_role;

create function public.list_field_routes(
  p_team_id uuid, p_event_id uuid, p_expected_user_id uuid, p_event_day date default null
) returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.list_field_routes(p_team_id,p_event_id,p_expected_user_id,p_event_day);
$$;
revoke all on function private.list_field_routes(uuid, uuid, uuid, date) from public, anon, authenticated, service_role;
grant execute on function private.list_field_routes(uuid, uuid, uuid, date) to authenticated;
revoke all on function public.list_field_routes(uuid, uuid, uuid, date) from public, anon, authenticated, service_role;
grant execute on function public.list_field_routes(uuid, uuid, uuid, date) to authenticated;
revoke all on function private.field_route_replay(uuid, uuid, uuid, uuid, text, text) from public, anon, authenticated, service_role;

create function public.save_field_route(
  p_team_id uuid, p_event_id uuid, p_expected_user_id uuid, p_operation_id uuid, p_route_id uuid,
  p_event_map_id uuid, p_name text, p_stops jsonb, p_style jsonb, p_visibility text, p_expected_version bigint default null,
  p_use_personal_style boolean default null
) returns jsonb language sql security invoker set search_path = '' as $$
  select private.save_field_route(p_team_id,p_event_id,p_expected_user_id,p_operation_id,p_route_id,p_event_map_id,p_name,p_stops,
    p_style,p_visibility,p_expected_version,p_use_personal_style);
$$;
revoke all on function private.save_field_route(uuid, uuid, uuid, uuid, uuid, uuid, text, jsonb, jsonb, text, bigint, boolean) from public, anon, authenticated, service_role;
grant execute on function private.save_field_route(uuid, uuid, uuid, uuid, uuid, uuid, text, jsonb, jsonb, text, bigint, boolean) to authenticated;
revoke all on function public.save_field_route(uuid, uuid, uuid, uuid, uuid, uuid, text, jsonb, jsonb, text, bigint, boolean) from public, anon, authenticated, service_role;
grant execute on function public.save_field_route(uuid, uuid, uuid, uuid, uuid, uuid, text, jsonb, jsonb, text, bigint, boolean) to authenticated;

create function public.delete_field_route(
  p_team_id uuid, p_event_id uuid, p_expected_user_id uuid, p_operation_id uuid, p_route_id uuid,
  p_expected_version bigint
) returns jsonb language sql security invoker set search_path = '' as $$
  select private.delete_field_route(p_team_id,p_event_id,p_expected_user_id,p_operation_id,p_route_id,p_expected_version);
$$;
revoke all on function private.delete_field_route(uuid, uuid, uuid, uuid, uuid, bigint) from public, anon, authenticated, service_role;
grant execute on function private.delete_field_route(uuid, uuid, uuid, uuid, uuid, bigint) to authenticated;
revoke all on function public.delete_field_route(uuid, uuid, uuid, uuid, uuid, bigint) from public, anon, authenticated, service_role;
grant execute on function public.delete_field_route(uuid, uuid, uuid, uuid, uuid, bigint) to authenticated;

create function public.set_field_route_personal_style(
  p_team_id uuid, p_event_id uuid, p_expected_user_id uuid, p_route_id uuid, p_use_personal_style boolean
) returns jsonb language sql security invoker set search_path = '' as $$
  select private.set_field_route_personal_style(p_team_id,p_event_id,p_expected_user_id,p_route_id,p_use_personal_style);
$$;
revoke all on function private.set_field_route_personal_style(uuid, uuid, uuid, uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function private.set_field_route_personal_style(uuid, uuid, uuid, uuid, boolean) to authenticated;
revoke all on function public.set_field_route_personal_style(uuid, uuid, uuid, uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.set_field_route_personal_style(uuid, uuid, uuid, uuid, boolean) to authenticated;

create function public.get_user_field_route_style_default(
  p_expected_user_id uuid
) returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.get_user_field_route_style_default(p_expected_user_id);
$$;
revoke all on function private.get_user_field_route_style_default(uuid) from public, anon, authenticated, service_role;
grant execute on function private.get_user_field_route_style_default(uuid) to authenticated;
revoke all on function public.get_user_field_route_style_default(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_user_field_route_style_default(uuid) to authenticated;

create function public.set_user_field_route_style_default(
  p_expected_user_id uuid, p_style jsonb
) returns jsonb language sql security invoker set search_path = '' as $$
  select private.set_user_field_route_style_default(p_expected_user_id,p_style);
$$;
revoke all on function private.set_user_field_route_style_default(uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function private.set_user_field_route_style_default(uuid, jsonb) to authenticated;
revoke all on function public.set_user_field_route_style_default(uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.set_user_field_route_style_default(uuid, jsonb) to authenticated;

create function public.migrate_local_field_routes(
  p_team_id uuid, p_event_id uuid, p_expected_user_id uuid, p_routes jsonb
) returns jsonb language sql security invoker set search_path = '' as $$
  select private.migrate_local_field_routes(p_team_id,p_event_id,p_expected_user_id,p_routes);
$$;
revoke all on function private.migrate_local_field_routes(uuid, uuid, uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function private.migrate_local_field_routes(uuid, uuid, uuid, jsonb) to authenticated;
revoke all on function public.migrate_local_field_routes(uuid, uuid, uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.migrate_local_field_routes(uuid, uuid, uuid, jsonb) to authenticated;

notify pgrst,'reload schema';
commit;
