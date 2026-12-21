begin;
set local lock_timeout = '5s';

create table if not exists public.team_priority_display_styles (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  name text not null,
  tiers jsonb not null,
  sort_order integer not null default 0 check (sort_order>=0),
  revision integer not null default 1 check (revision>=1),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (team_id,id)
);

-- CHECK expressions, like RLS, execute with the DML caller's privileges.
-- Compile the same predicates into both constraints and RPC validators so
-- direct manager writes also work without EXECUTE on any private function.
do $install$
declare
  name_check constant text := $expr$name is not null and name=btrim(name)
    and char_length(name) between 1 and 40 and name !~ '[[:cntrl:]]'$expr$;
  tiers_check text := $expr$case when jsonb_typeof(tiers)='object' then
    tiers ?& array['must','high','normal','low','casual']
    and (tiers - array['must','high','normal','low','casual'])='{}'::jsonb$expr$;
  tier text;
  tier_list constant text[] := array['must','high','normal','low','casual'];
  i integer;
  j integer;
begin
  foreach tier in array tier_list loop
    tiers_check := tiers_check || format($expr$
    and case when jsonb_typeof(tiers->%1$L)='object' then
      ((tiers->%1$L) - array['label','tone'])='{}'::jsonb
      and jsonb_typeof(tiers->%1$L->'label') is not distinct from 'string'
      and jsonb_typeof(tiers->%1$L->'tone') is not distinct from 'string'
      and tiers->%1$L->>'label'=btrim(tiers->%1$L->>'label')
      and char_length(tiers->%1$L->>'label') between 1 and 8
      and tiers->%1$L->>'label' !~ '[[:cntrl:]]'
      and tiers->%1$L->>'tone' in ('danger','warn','neutral','info','muted','accent','pine','sky','terracotta','indigo')
    else false end$expr$,tier);
  end loop;
  -- Reject normalized (NFKC + trim + case-folded) label collisions across tiers so Excel round-trip is unambiguous.
  for i in 1..array_length(tier_list,1)-1 loop
    for j in i+1..array_length(tier_list,1) loop
      tiers_check := tiers_check || format($expr$
    and lower(btrim(normalize(tiers->%1$L->>'label', NFKC))) <> lower(btrim(normalize(tiers->%2$L->>'label', NFKC)))$expr$,
        tier_list[i], tier_list[j]);
    end loop;
  end loop;
  tiers_check := tiers_check || ' else false end';

  execute format($ddl$
    create or replace function private.valid_priority_display_style_name(p_name text) returns boolean
    language sql immutable set search_path = '' as $fn$
      select %s from (values (p_name)) input(name);
    $fn$;
  $ddl$,name_check);
  execute format($ddl$
    create or replace function private.valid_priority_display_tiers(p_tiers jsonb) returns boolean
    language sql immutable set search_path = '' as $fn$
      select %s from (values (p_tiers)) input(tiers);
    $fn$;
  $ddl$,tiers_check);

  if not exists (select from pg_constraint where conrelid='public.team_priority_display_styles'::regclass
    and conname='team_priority_display_styles_name_check') then
    execute format('alter table public.team_priority_display_styles add constraint team_priority_display_styles_name_check check (%s)',name_check);
  end if;
  if not exists (select from pg_constraint where conrelid='public.team_priority_display_styles'::regclass
    and conname='team_priority_display_styles_tiers_check') then
    execute format('alter table public.team_priority_display_styles add constraint team_priority_display_styles_tiers_check check (%s)',tiers_check);
  end if;
end $install$;
revoke all on function private.valid_priority_display_style_name(text) from public, anon, authenticated, service_role;
revoke all on function private.valid_priority_display_tiers(jsonb) from public, anon, authenticated, service_role;
create index if not exists team_priority_display_styles_team_order_idx
  on public.team_priority_display_styles (team_id,sort_order,created_at,id);
create index if not exists team_priority_display_styles_created_by_idx
  on public.team_priority_display_styles (created_by) where created_by is not null;

-- Keep revision monotonic on every direct or RPC update so field sync watermarks
-- always invalidate and optimistic revision checks stay truthful.
create or replace function private.team_priority_display_styles_bump_revision()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.name is distinct from old.name
    or new.tiers is distinct from old.tiers
    or new.sort_order is distinct from old.sort_order then
    new.revision := greatest(coalesce(new.revision, 0), old.revision + 1);
    new.updated_at := now();
  end if;
  return new;
end $$;
revoke all on function private.team_priority_display_styles_bump_revision() from public, anon, authenticated, service_role;
drop trigger if exists team_priority_display_styles_bump_revision on public.team_priority_display_styles;
create trigger team_priority_display_styles_bump_revision
  before update on public.team_priority_display_styles
  for each row execute function private.team_priority_display_styles_bump_revision();

create or replace function private.can_read_team_priority_display_styles(p_team_id uuid, p_user_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_team_id is not null and p_user_id is not null and p_user_id=(select auth.uid()) and exists (
    select from public.team_members m
    where (m.team_id,m.user_id)=(p_team_id,p_user_id) and m.status='active'
      and (m.membership_kind='member'
        or exists (select from public.event_members em where (em.team_id,em.user_id)=(p_team_id,p_user_id)
          and em.status='active' and em.absorbed_at is null)
        or exists (select from private.event_day_members dm where (dm.team_id,dm.user_id)=(p_team_id,p_user_id)
          and dm.active))
  );
$$;
revoke all on function private.can_read_team_priority_display_styles(uuid,uuid) from public, anon, authenticated, service_role;

create or replace function private.can_manage_team_priority_display_styles(p_team_id uuid, p_user_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_team_id is not null and p_user_id is not null and p_user_id=(select auth.uid()) and exists (
    select from public.team_members m
    where (m.team_id,m.user_id)=(p_team_id,p_user_id) and m.status='active'
      and m.membership_kind='member' and m.role in ('owner','admin')
  );
$$;
revoke all on function private.can_manage_team_priority_display_styles(uuid,uuid) from public, anon, authenticated, service_role;

alter table public.team_priority_display_styles enable row level security;
revoke all on table public.team_priority_display_styles from public, anon;
grant select, insert, update, delete on table public.team_priority_display_styles to authenticated;

-- Policy expressions run as the caller, who deliberately has no EXECUTE on
-- the two RPC-only helpers above. Use team_self and event_read: an event
-- guest can see an event only through full or active single-day membership.
drop policy if exists team_priority_display_styles_select on public.team_priority_display_styles;
create policy team_priority_display_styles_select on public.team_priority_display_styles for select to authenticated
using (
  coalesce((select auth.jwt())->'is_anonymous'='false'::jsonb,false)
  and exists (select from public.team_members m
    where m.team_id=team_priority_display_styles.team_id and m.user_id=(select auth.uid()) and m.status='active'
      and (m.membership_kind='member' or exists (select from public.events e where e.team_id=m.team_id)))
);
drop policy if exists team_priority_display_styles_insert on public.team_priority_display_styles;
create policy team_priority_display_styles_insert on public.team_priority_display_styles for insert to authenticated
with check (
  coalesce((select auth.jwt())->'is_anonymous'='false'::jsonb,false)
  and exists (select from public.team_members m
    where m.team_id=team_priority_display_styles.team_id and m.user_id=(select auth.uid())
      and m.status='active' and m.membership_kind='member' and m.role in ('owner','admin'))
);
drop policy if exists team_priority_display_styles_update on public.team_priority_display_styles;
create policy team_priority_display_styles_update on public.team_priority_display_styles for update to authenticated
using (
  coalesce((select auth.jwt())->'is_anonymous'='false'::jsonb,false)
  and exists (select from public.team_members m
    where m.team_id=team_priority_display_styles.team_id and m.user_id=(select auth.uid())
      and m.status='active' and m.membership_kind='member' and m.role in ('owner','admin'))
)
with check (
  coalesce((select auth.jwt())->'is_anonymous'='false'::jsonb,false)
  and exists (select from public.team_members m
    where m.team_id=team_priority_display_styles.team_id and m.user_id=(select auth.uid())
      and m.status='active' and m.membership_kind='member' and m.role in ('owner','admin'))
);
drop policy if exists team_priority_display_styles_delete on public.team_priority_display_styles;
create policy team_priority_display_styles_delete on public.team_priority_display_styles for delete to authenticated
using (
  coalesce((select auth.jwt())->'is_anonymous'='false'::jsonb,false)
  and exists (select from public.team_members m
    where m.team_id=team_priority_display_styles.team_id and m.user_id=(select auth.uid())
      and m.status='active' and m.membership_kind='member' and m.role in ('owner','admin'))
);

alter table public.events
  add column if not exists priority_display_preset text not null default 'standard',
  add column if not exists priority_display_style_id uuid;
do $$
begin
  if not exists (select from pg_constraint where conrelid='public.events'::regclass and conname='events_priority_display_preset_check') then
    alter table public.events add constraint events_priority_display_preset_check
      check (priority_display_preset in ('standard','numeric_asc','numeric_desc','stars','custom'));
  end if;
  if not exists (select from pg_constraint where conrelid='public.events'::regclass and conname='events_priority_display_style_consistency_check') then
    alter table public.events add constraint events_priority_display_style_consistency_check
      check ((priority_display_preset='custom' and priority_display_style_id is not null)
        or (priority_display_preset<>'custom' and priority_display_style_id is null));
  end if;
  if not exists (select from pg_constraint where conrelid='public.events'::regclass and conname='events_priority_display_style_fkey') then
    alter table public.events add constraint events_priority_display_style_fkey
      foreign key (team_id,priority_display_style_id) references public.team_priority_display_styles(team_id,id)
      on delete set null (priority_display_style_id);
  end if;
end $$;
create index if not exists events_priority_display_style_idx
  on public.events (team_id,priority_display_style_id) where priority_display_style_id is not null;

create or replace function private.team_priority_display_styles_reset_events_before_delete()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- A parent team cascade can also fire this trigger without a session.
  if auth.uid() is not null and pg_trigger_depth()=1 and
    not private.can_manage_team_priority_display_styles(old.team_id,auth.uid()) then
    raise insufficient_privilege;
  end if;
  update public.events set priority_display_preset='standard',priority_display_style_id=null
    where team_id=old.team_id and priority_display_style_id=old.id;
  return old;
end $$;
revoke all on function private.team_priority_display_styles_reset_events_before_delete() from public, anon, authenticated, service_role;
drop trigger if exists team_priority_display_styles_reset_events_before_delete on public.team_priority_display_styles;
create trigger team_priority_display_styles_reset_events_before_delete
  before delete on public.team_priority_display_styles for each row
  execute function private.team_priority_display_styles_reset_events_before_delete();

-- Only called inside an authorized event read, including token-based portal reads.
create or replace function private.event_priority_display_style_json(p_team_id uuid, p_preset text, p_style_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_style jsonb;
begin
  if auth.uid() is null and (select auth.jwt())->>'role'='authenticated' then raise insufficient_privilege; end if;
  if p_preset='custom' and p_style_id is not null then
    select jsonb_build_object('preset','custom','styleId',s.id,'styleName',s.name,'tiers',s.tiers) into v_style
      from public.team_priority_display_styles s where (s.team_id,s.id)=(p_team_id,p_style_id);
    if found then return v_style; end if;
  end if;
  return jsonb_build_object('preset',case when p_preset in ('standard','numeric_asc','numeric_desc','stars')
    then p_preset else 'standard' end,'styleId',null,'styleName',null,'tiers',null);
end $$;
revoke all on function private.event_priority_display_style_json(uuid,text,uuid) from public, anon, authenticated, service_role;

create or replace function private.priority_display_style_json(s public.team_priority_display_styles)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id',s.id,'teamId',s.team_id,'name',s.name,'tiers',s.tiers,
    'sortOrder',s.sort_order,'revision',s.revision,'createdAt',s.created_at,'updatedAt',s.updated_at);
$$;
revoke all on function private.priority_display_style_json(public.team_priority_display_styles) from public, anon, authenticated, service_role;

create or replace function public.list_team_priority_display_styles(p_team_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
begin
  if p_team_id is null then raise exception 'Choose a team.' using errcode='22023'; end if;
  if not private.can_read_team_priority_display_styles(p_team_id,v_actor) then raise insufficient_privilege; end if;
  return jsonb_build_object('teamId',p_team_id,'canManage',private.can_manage_team_priority_display_styles(p_team_id,v_actor),
    'styles',coalesce((select jsonb_agg(private.priority_display_style_json(s) order by s.sort_order,s.created_at,s.id)
      from public.team_priority_display_styles s where s.team_id=p_team_id),'[]'::jsonb));
end $$;
revoke all on function public.list_team_priority_display_styles(uuid) from public, anon, authenticated, service_role;
grant execute on function public.list_team_priority_display_styles(uuid) to authenticated;

create or replace function public.upsert_team_priority_display_style(
  p_team_id uuid, p_style_id uuid, p_name text, p_tiers jsonb, p_expected_revision integer default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_name text := btrim(coalesce(p_name,''));
  v_tiers jsonb := p_tiers;
  v_key text;
  v_order integer;
  v_count integer;
  v_existing public.team_priority_display_styles%rowtype;
begin
  if p_team_id is null then raise exception 'Choose a team.' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('sokubuy.team-priority-display-styles/'||p_team_id::text,0));
  perform 1 from public.teams where id=p_team_id for key share;
  if not private.can_manage_team_priority_display_styles(p_team_id,v_actor) then raise insufficient_privilege; end if;
  if not private.valid_priority_display_style_name(v_name) then
    raise exception 'Invalid priority display style name.' using errcode='22023';
  end if;
  -- Trim only actual string labels, preserving unknown keys and types for rejection.
  foreach v_key in array array['must','high','normal','low','casual'] loop
    if jsonb_typeof(p_tiers->v_key->'label')='string' then
      v_tiers:=jsonb_set(v_tiers,array[v_key,'label'],to_jsonb(btrim(p_tiers->v_key->>'label')),false);
    end if;
  end loop;
  if not private.valid_priority_display_tiers(v_tiers) then
    raise exception 'Invalid priority display tiers.' using errcode='22023';
  end if;
  if p_style_id is null then
    if p_expected_revision is not null and p_expected_revision<>0 then
      raise exception 'A new style has no prior revision.' using errcode='22023';
    end if;
    select count(*),coalesce(max(sort_order)+1,0) into v_count,v_order
      from public.team_priority_display_styles where team_id=p_team_id;
    if v_count>=30 then raise exception 'A team can have up to 30 priority display styles.' using errcode='23514'; end if;
    insert into public.team_priority_display_styles(team_id,name,tiers,sort_order,created_by)
      values(p_team_id,v_name,v_tiers,v_order,v_actor) returning * into v_existing;
  else
    select * into v_existing from public.team_priority_display_styles
      where (team_id,id)=(p_team_id,p_style_id) for update;
    if not found then raise exception 'Priority display style not found in this team.' using errcode='22023'; end if;
    if p_expected_revision is not null and v_existing.revision<>p_expected_revision then
      raise exception 'Priority display style changed; reload before saving.' using errcode='PT409';
    end if;
    update public.team_priority_display_styles set name=v_name,tiers=v_tiers,
      revision=v_existing.revision+1,updated_at=clock_timestamp()
      where (team_id,id)=(p_team_id,p_style_id) returning * into v_existing;
  end if;
  return private.priority_display_style_json(v_existing);
end $$;
revoke all on function public.upsert_team_priority_display_style(uuid,uuid,text,jsonb,integer) from public, anon, authenticated, service_role;
grant execute on function public.upsert_team_priority_display_style(uuid,uuid,text,jsonb,integer) to authenticated;

create or replace function public.delete_team_priority_display_style(p_team_id uuid,p_style_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_reset_count integer;
begin
  if p_team_id is null or p_style_id is null then raise exception 'Choose a team style.' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('sokubuy.team-priority-display-styles/'||p_team_id::text,0));
  perform 1 from public.teams where id=p_team_id for key share;
  if not private.can_manage_team_priority_display_styles(p_team_id,v_actor) then raise insufficient_privilege; end if;
  perform 1 from public.team_priority_display_styles where (team_id,id)=(p_team_id,p_style_id) for update;
  if not found then raise exception 'Priority display style not found in this team.' using errcode='22023'; end if;
  update public.events set priority_display_preset='standard',priority_display_style_id=null
    where team_id=p_team_id and priority_display_style_id=p_style_id;
  get diagnostics v_reset_count=row_count;
  delete from public.team_priority_display_styles where (team_id,id)=(p_team_id,p_style_id);
  return jsonb_build_object('deletedId',p_style_id,'resetEventCount',v_reset_count);
end $$;
revoke all on function public.delete_team_priority_display_style(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.delete_team_priority_display_style(uuid,uuid) to authenticated;

create or replace function public.update_event_priority_display_style(
  p_team_id uuid, p_event_id uuid, p_preset text, p_style_id uuid default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
begin
  if p_team_id is null or p_event_id is null then raise exception 'Choose an activity.' using errcode='22023'; end if;
  -- Serialize with style deletion before taking an event lock.
  perform pg_advisory_xact_lock(hashtextextended('sokubuy.team-priority-display-styles/'||p_team_id::text,0));
  perform 1 from public.teams where id=p_team_id for key share;
  perform 1 from public.events where (team_id,id)=(p_team_id,p_event_id) for update;
  if not found or not private.can_manage_event_lifecycle(p_team_id,p_event_id) then raise insufficient_privilege; end if;
  if p_preset is null or p_preset not in ('standard','numeric_asc','numeric_desc','stars','custom')
    or (p_preset='custom' and not exists (
      select from public.team_priority_display_styles s where (s.team_id,s.id)=(p_team_id,p_style_id)))
    or (p_preset<>'custom' and p_style_id is not null) then
    raise exception 'Invalid priority display preset or team style.' using errcode='22023';
  end if;
  update public.events set priority_display_preset=p_preset,priority_display_style_id=p_style_id
    where (team_id,id)=(p_team_id,p_event_id);
  return jsonb_build_object('teamId',p_team_id,'eventId',p_event_id,
    'priorityDisplayStyle',private.event_priority_display_style_json(p_team_id,p_preset,p_style_id));
end $$;
revoke all on function public.update_event_priority_display_style(uuid,uuid,text,uuid) from public, anon, authenticated, service_role;
grant execute on function public.update_event_priority_display_style(uuid,uuid,text,uuid) to authenticated;

-- Extend the current deployed projections in place. Exact, single anchors
-- protect the Wave 1-7 payloads (including the sparse catalog and hall chat)
-- and preserve D3 slugs, roles, signatures, volatility and grants.
do $$
declare
  surface record;
  src text;
  addition text;
begin
  for surface in select * from (values
    ('private.list_my_access_spaces()'::regprocedure, $a$'priorityMode', e.priority_mode,$a$, 'e'),
    ('private.list_team_activity_directory(uuid)'::regprocedure, $a$'priorityMode', e.priority_mode,$a$, 'e'),
    ('private.field_edits_snapshot(uuid,uuid)'::regprocedure, $a$'tasks', v_tasks,$a$, 'v_event'),
    ('private.list_customer_portal_links(uuid,uuid)'::regprocedure, $a$'eventPriorityMode', e.priority_mode,$a$, 'e'),
    ('public.customer_portal_intake_snapshot(text,text)'::regprocedure, $a$'intakeId', i.id,$a$, 'e')
  ) as reads(fn, anchor, event_var) loop
    src:=pg_get_functiondef(surface.fn);
    if position($key$'priorityDisplayStyle'$key$ in src)>0 then continue; end if;
    if cardinality(string_to_array(src,surface.anchor))<>2 then
      raise exception 'Unexpected priority projection in %.',surface.fn;
    end if;
    addition:=format($fmt$
    'priorityDisplayStyle', private.event_priority_display_style_json(%1$I.team_id, %1$I.priority_display_preset, %1$I.priority_display_style_id),$fmt$,
      surface.event_var);
    src:=replace(src,surface.anchor,surface.anchor||addition);
    if surface.fn='private.list_customer_portal_links(uuid,uuid)'::regprocedure then
      src:=replace(src,'v_team_member := exists(',
        'if v_actor is distinct from auth.uid() then raise insufficient_privilege; end if;
  v_team_member := exists(');
    elsif surface.fn='public.customer_portal_intake_snapshot(text,text)'::regprocedure then
      -- This read also serves unauthenticated visitors. Keep the existing
      -- token resolver mandatory for every account and for anonymous calls.
      src:=replace(src,'begin' || chr(10),$guard$begin
  if auth.uid() is null and nullif(btrim(p_token),'') is null then raise insufficient_privilege; end if;
$guard$);
    end if;
    execute src;
  end loop;

  -- Preserve historical JSON parity on default ('standard') events in customer_portal_snapshot,
  -- matching Wave 1's conditional aiBoothNoteEnabled pattern while returning active styles.
  src:=pg_get_functiondef('public.customer_portal_snapshot(text,text)'::regprocedure);
  if position($key$'priorityDisplayStyle'$key$ in src)=0 then
    addition:=$anchor$|| case when v_event.ai_booth_note_enabled then jsonb_build_object('aiBoothNoteEnabled',true) else '{}'::jsonb end,$anchor$;
    if cardinality(string_to_array(src,addition))<>2 then
      raise exception 'Unexpected priority projection in public.customer_portal_snapshot(text,text).';
    end if;
    src:=replace(src,addition,
      $rep$|| case when v_event.ai_booth_note_enabled then jsonb_build_object('aiBoothNoteEnabled',true) else '{}'::jsonb end || case when v_event.priority_display_preset <> 'standard' and (private.event_priority_display_style_json(v_event.team_id, v_event.priority_display_preset, v_event.priority_display_style_id)->>'preset') <> 'standard' then jsonb_build_object('priorityDisplayStyle', private.event_priority_display_style_json(v_event.team_id, v_event.priority_display_preset, v_event.priority_display_style_id)) else '{}'::jsonb end,$rep$);
    src:=replace(src,'begin' || chr(10),$guard$begin
  if auth.uid() is null and nullif(btrim(p_token),'') is null then raise insufficient_privilege; end if;
$guard$);
    execute src;
  end if;
end $$;

CREATE OR REPLACE FUNCTION public.get_field_sync_watermarks(p_team_id uuid, p_event_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 set search_path = ''
AS $function$
declare
  actor uuid := private.member_actor();
  result jsonb;
begin
  select jsonb_build_object(
    'event_revision', e.last_revision, 'schedule_revision', e.field_schedule_revision,
    'field_data_watermark', md5(jsonb_build_array(coalesce(v.field_data, 0), coalesce(t.field_data, 0),
      e.last_revision, e.name, e.status, e.priority_mode, e.membership_mode,
      e.priority_display_preset, e.priority_display_style_id, coalesce(pds.revision, 0),
      e.assignment_enabled, e.ai_booth_note_enabled, e.dual_deferral_enabled, e.require_task_products,
      extract(epoch from e.starts_at), extract(epoch from e.ends_at))::text),
    'marks_watermark', md5(jsonb_build_array(coalesce(v.marks, 0), coalesce(t.marks, 0), e.membership_mode)::text),
    'routes_watermark', md5(jsonb_build_array(coalesce(v.routes, 0), coalesce(t.routes, 0), e.membership_mode,
      team.members_can_manage_route_visibility, team.members_can_delete_routes, pref.style)::text),
    'deferrals_watermark', md5(jsonb_build_array(coalesce(v.deferrals, 0), coalesce(t.deferrals, 0), e.membership_mode,
      e.dual_deferral_enabled, e.field_schedule_revision, extract(epoch from e.starts_at), extract(epoch from e.ends_at))::text)
  ) into result
  from public.events e
  join public.teams team on team.id = e.team_id
  cross join private.event_user_day_scope(p_team_id, p_event_id, actor) access
  left join public.team_priority_display_styles pds
    on (pds.team_id, pds.id) = (e.team_id, e.priority_display_style_id)
  left join public.user_field_route_style_defaults pref on pref.user_id = actor
  left join private.field_sync_versions v on (v.team_id, v.event_id) = (e.team_id, e.id)
  left join private.field_sync_versions t on t.team_id = e.team_id and t.event_id is null
  where (e.team_id, e.id) = (p_team_id, p_event_id)
    and (access.has_full or cardinality(access.allowed_days) > 0);
  if not found then
    raise exception 'This activity is unavailable.' using errcode = '42501';
  end if;
  return result;
end;
$function$;

notify pgrst, 'reload schema';
commit;
