begin;

-- Team-wide member administration. Event-only grants cannot administer a team.

alter table public.teams add column membership_revision bigint not null default 0
  check (membership_revision >= 0);
alter table public.team_members add column former_owner boolean not null default false;

create table private.team_member_command_receipts (
  user_id uuid not null references auth.users(id),
  operation_id uuid not null,
  request jsonb not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (user_id,operation_id)
);
alter table private.team_member_command_receipts enable row level security;
revoke all on table private.team_member_command_receipts from public,anon,authenticated;
create trigger team_member_command_receipt_immutable before update or delete on private.team_member_command_receipts
  for each row execute function private.reject_mutation();

create function private.get_team_members(p_team_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  v_user uuid:=private.member_actor();
  v_role text;
  v_revision bigint;
  v_members jsonb;
begin
  select m.role,t.membership_revision into v_role,v_revision
  from public.team_members m join public.teams t on t.id=m.team_id
  where m.team_id=p_team_id and m.user_id=v_user and m.status='active' and m.membership_kind='member';
  if not found then raise exception '团队成员名单仅对团队成员开放。' using errcode='42501'; end if;

  select jsonb_agg(jsonb_build_object('userId',m.user_id,'displayName',m.display_name,
    'role',m.role,'formerOwner',m.former_owner)
    order by case m.role when 'owner' then 0 when 'admin' then 1 else 2 end,m.display_name,m.user_id)
  into v_members
  from public.team_members m
  where m.team_id=p_team_id and m.status='active' and m.membership_kind='member';
  return jsonb_build_object('teamId',p_team_id,'revision',v_revision::text,'canManage',v_role in ('owner','admin'),
    'canTransferOwnership',v_role='owner','members',v_members);
end;
$$;

create function private.update_team_member(
  p_team_id uuid,p_target_user_id uuid,p_operation_id uuid,p_action text,p_expected_revision bigint,
  p_role text,p_display_name text
) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_actor_role text;
  v_target public.team_members%rowtype;
  v_revision bigint;
  v_name text:=nullif(btrim(p_display_name),'');
  v_request jsonb;
  v_receipt private.team_member_command_receipts%rowtype;
  v_result jsonb;
begin
  if p_team_id is null or p_target_user_id is null or p_operation_id is null
    or p_expected_revision is null or p_expected_revision<0 or p_action is null
    or p_action not in ('set_role','remove','transfer_ownership')
    or (p_action='set_role' and (p_role is null or p_role not in ('admin','member')))
    or (p_action<>'set_role' and p_role is not null)
    or (p_action<>'transfer_ownership' and v_name is not null)
    or length(v_name)>80 then
    raise exception '团队成员操作参数无效。' using errcode='22023';
  end if;
  v_request:=jsonb_build_object('teamId',p_team_id,'targetUserId',p_target_user_id,'action',p_action,
    'revision',p_expected_revision::text,'role',p_role,'displayName',v_name);
  perform pg_advisory_xact_lock(hashtextextended('stallrun.team-members/'||v_actor||'/'||p_operation_id,0));

  -- Serialize administration for a team while leaving foreign key checks and
  -- ordinary joins free to take key-share locks on the team.
  select t.membership_revision into v_revision from public.teams t where t.id=p_team_id for no key update;
  if not found then raise exception '团队不可用。' using errcode='42501'; end if;
  perform 1 from public.team_members m where m.team_id=p_team_id and m.user_id in (v_actor,p_target_user_id)
    order by m.user_id for update;
  select m.role into v_actor_role from public.team_members m
  where m.team_id=p_team_id and m.user_id=v_actor and m.status='active' and m.membership_kind='member';
  if not found then raise exception '团队不可用。' using errcode='42501'; end if;

  select * into v_receipt from private.team_member_command_receipts
  where user_id=v_actor and operation_id=p_operation_id;
  if found then
    if v_receipt.request is distinct from v_request then
      raise exception '此操作已用于其他请求，请刷新成员名单。' using errcode='22023';
    end if;
    return v_receipt.result||jsonb_build_object('duplicate',true);
  end if;
  if v_actor_role not in ('owner','admin') then
    raise exception '只有拥有者和管理者可以调整团队成员。' using errcode='42501';
  end if;
  if p_expected_revision<>v_revision then
    raise exception '团队成员已有变更，请刷新后重试。' using errcode='40001';
  end if;
  select * into v_target from public.team_members m where m.team_id=p_team_id and m.user_id=p_target_user_id;

  if p_action='transfer_ownership' then
    if v_actor_role<>'owner' then
      raise exception '只有当前拥有者可以交接团队。' using errcode='42501';
    end if;
    if p_target_user_id=v_actor or (v_target.role='owner' and v_target.status='active') then
      raise exception '请选择另一位账号接任。' using errcode='22023';
    end if;
    perform 1 from auth.users u where u.id=p_target_user_id and u.is_anonymous is false for key share;
    if not found then raise exception '找不到这个已注册账号，请核对账号 ID。' using errcode='22023'; end if;
    update public.team_members set role='admin',former_owner=true
    where team_id=p_team_id and user_id=v_actor;
    insert into public.team_members(team_id,user_id,role,status,membership_kind,display_name)
    values(p_team_id,p_target_user_id,'owner','active','member',coalesce(v_name,'新拥有者'))
    on conflict (team_id,user_id) do update
      set role='owner',status='active',membership_kind='member',former_owner=false;
    update public.event_members set absorbed_at=statement_timestamp()
    where team_id=p_team_id and user_id=p_target_user_id and status='active' and absorbed_at is null;
  else
    if v_target.user_id is null or v_target.status<>'active' or v_target.membership_kind<>'member' then
      raise exception '该成员的团队权限已有变更，请刷新后重试。' using errcode='40001';
    end if;
    if v_target.role='owner' then
      raise exception '拥有者的角色只能通过交接调整。' using errcode='42501';
    end if;
    if p_action='remove' then
      if v_target.role='admin' then
        raise exception '请先将该管理者调整为一般者，再移出团队。' using errcode='42501';
      end if;
      update public.team_members set status='revoked' where team_id=p_team_id and user_id=p_target_user_id;
    else
      update public.team_members set role=p_role where team_id=p_team_id and user_id=p_target_user_id;
    end if;
  end if;
  if not exists(select 1 from public.team_members m where m.team_id=p_team_id and m.status='active'
    and m.membership_kind='member' and m.role in ('owner','admin')) then
    raise exception '团队至少要保留一位拥有者或管理者。请先晋升另一位成员。' using errcode='23514';
  end if;

  update public.teams set membership_revision=membership_revision+1 where id=p_team_id
  returning membership_revision into v_revision;
  v_result:=jsonb_build_object('teamId',p_team_id,'revision',v_revision::text,'duplicate',false);
  insert into private.team_member_command_receipts(user_id,operation_id,request,result)
  values(v_actor,p_operation_id,v_request,v_result);
  return v_result;
end;
$$;

create function public.get_team_members(p_team_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select private.get_team_members(p_team_id);
$$;
create function public.update_team_member(
  p_team_id uuid,p_target_user_id uuid,p_operation_id uuid,p_action text,p_expected_revision bigint,
  p_role text default null,p_display_name text default null
) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.update_team_member(p_team_id,p_target_user_id,p_operation_id,p_action,p_expected_revision,p_role,p_display_name);
$$;
revoke all on function public.get_team_members(uuid),private.get_team_members(uuid),
  public.update_team_member(uuid,uuid,uuid,text,bigint,text,text),
  private.update_team_member(uuid,uuid,uuid,text,bigint,text,text) from public,anon,authenticated;
grant execute on function public.get_team_members(uuid),private.get_team_members(uuid),
  public.update_team_member(uuid,uuid,uuid,text,bigint,text,text),
  private.update_team_member(uuid,uuid,uuid,text,bigint,text,text) to authenticated;

notify pgrst,'reload schema';

-- Independently editable Tokyo business hours for each activity day.

alter table public.event_days
  add column open_time time(0),
  add column close_time time(0),
  add column hours_revision bigint not null default 0 check (hours_revision >= 0),
  add constraint event_day_hours_valid check (
    (open_time is null and close_time is null) or
    (open_time is not null and close_time is not null and open_time <> close_time
      and open_time < time '24:00' and close_time < time '24:00'
      and extract(second from open_time) = 0 and extract(second from close_time) = 0)
  );

-- Carry forward legacy hours where they unambiguously describe one calendar day.
update public.event_days d set open_time=(e.starts_at at time zone 'Asia/Tokyo')::time,
  close_time=(e.ends_at at time zone 'Asia/Tokyo')::time,hours_revision=1
from public.events e
where (d.team_id,d.event_id)=(e.team_id,e.id)
  and d.day=(e.starts_at at time zone 'Asia/Tokyo')::date
  and e.ends_at>e.starts_at and e.ends_at<e.starts_at+interval '24 hours'
  and date_trunc('minute',e.starts_at)=e.starts_at and date_trunc('minute',e.ends_at)=e.ends_at
  and not exists(select 1 from public.event_days other
    where (other.team_id,other.event_id)=(d.team_id,d.event_id) and other.day<>d.day);

create function private.event_day_hours_json(p_day public.event_days) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('date',p_day.day,'openTime',left(p_day.open_time::text,5),
    'closeTime',left(p_day.close_time::text,5),'revision',p_day.hours_revision::text);
$$;

create or replace function private.event_days_row(p_team_id uuid,p_event_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('days',coalesce(d.days,'[]'::jsonb),'revision',e.event_days_revision::text,
    'schedules',coalesce(d.schedules,'[]'::jsonb))
  from public.events e cross join lateral (
    select jsonb_agg(day_row.day order by day_row.day) as days,
      jsonb_agg(private.event_day_hours_json(day_row) order by day_row.day) as schedules
    from public.event_days day_row where (day_row.team_id,day_row.event_id)=(e.team_id,e.id)
  ) d
  where (e.team_id,e.id)=(p_team_id,p_event_id);
$$;

create function private.valid_event_day_hours(p_open text,p_close text) returns boolean
language sql immutable security invoker set search_path='' as $$
  select (p_open is null and p_close is null) or coalesce(
    p_open ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and
    p_close ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and p_open<>p_close,false);
$$;

create function private.set_event_day_hours(p_team_id uuid,p_event_id uuid,p_day date,
  p_open_time text,p_close_time text,p_expected_revision bigint) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_day public.event_days%rowtype;
begin
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'An activity manager is required.' using errcode='42501';
  end if;
  if not private.valid_event_day_hours(p_open_time,p_close_time) then
    raise exception 'Provide two distinct local clock times or leave both blank.' using errcode='22023';
  end if;
  select * into v_day from public.event_days d where (d.team_id,d.event_id,d.day)=(p_team_id,p_event_id,p_day);
  if not found then raise exception 'The activity day is unavailable.' using errcode='40001'; end if;
  if v_day.hours_revision>0 and v_day.open_time is not distinct from p_open_time::time
    and v_day.close_time is not distinct from p_close_time::time then
    return private.event_day_hours_json(v_day);
  end if;
  if v_day.hours_revision is distinct from p_expected_revision then
    raise exception 'Activity day hours changed.' using errcode='40001';
  end if;
  update public.event_days d set open_time=p_open_time::time,close_time=p_close_time::time,hours_revision=d.hours_revision+1
    where (d.team_id,d.event_id,d.day)=(p_team_id,p_event_id,p_day) returning * into v_day;
  return private.event_day_hours_json(v_day);
end;
$$;

create function public.set_event_day_hours(p_team_id uuid,p_event_id uuid,p_day date,
  p_open_time text,p_close_time text,p_expected_revision bigint) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.set_event_day_hours(p_team_id,p_event_id,p_day,p_open_time,p_close_time,p_expected_revision);
$$;

create table private.activity_initial_hours (
  event_id uuid primary key references public.events(id),
  hours jsonb not null check (jsonb_typeof(hours)='array')
);
alter table private.activity_initial_hours enable row level security;
revoke all on table private.activity_initial_hours from public,anon,authenticated;
create trigger activity_initial_hours_immutable before update or delete on private.activity_initial_hours
  for each row execute function private.reject_mutation();

create function private.create_activity_with_schedule(p_create_team boolean,p_operation_id uuid,p_team_id uuid,
  p_team_name text,p_event_name text,p_display_name text,p_days date[],p_hours jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_created jsonb;
  v_team uuid;
  v_event uuid;
  v_initial_hours jsonb;
begin
  if jsonb_typeof(p_hours) is distinct from 'array' or pg_column_size(p_hours)>65536 then
    raise exception 'Provide one pair of hours or null for each activity day.' using errcode='22023';
  end if;
  if jsonb_array_length(p_hours) is distinct from cardinality(p_days) then
    raise exception 'Provide one pair of hours or null for each activity day.' using errcode='22023';
  end if;
  if exists(select 1 from jsonb_array_elements(p_hours) h(value) where case jsonb_typeof(h.value)
    when 'null' then false
    when 'object' then jsonb_typeof(h.value->'openTime') is distinct from 'string'
      or jsonb_typeof(h.value->'closeTime') is distinct from 'string'
      or (h.value-'openTime'-'closeTime')<>'{}'::jsonb
      or not private.valid_event_day_hours(h.value->>'openTime',h.value->>'closeTime')
    else true end) then
    raise exception 'Provide two distinct local clock times per scheduled day.' using errcode='22023';
  end if;
  v_created:=private.create_activity_with_days(p_create_team,p_operation_id,p_team_id,p_team_name,p_event_name,p_display_name,p_days);
  v_team:=(v_created->>'teamId')::uuid;
  v_event:=(v_created->>'eventId')::uuid;
  if (v_created->>'duplicate')::boolean then
    select i.hours into v_initial_hours from private.activity_initial_hours i where i.event_id=v_event;
    if v_initial_hours is distinct from p_hours then
      raise exception 'The operation ID was already used with different activity hours.' using errcode='22023';
    end if;
    return v_created;
  end if;
  update public.event_days d set open_time=(h.value->>'openTime')::time,close_time=(h.value->>'closeTime')::time,hours_revision=1
  from jsonb_array_elements(p_hours) with ordinality h(value,ordinal)
  where (d.team_id,d.event_id,d.day)=(v_team,v_event,p_days[h.ordinal::integer]);
  insert into private.activity_initial_hours(event_id,hours) values(v_event,p_hours);
  return v_created;
end;
$$;

create function public.create_team_and_event_with_schedule(p_operation_id uuid,p_team_name text,p_event_name text,
  p_display_name text,p_days date[],p_hours jsonb) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.create_activity_with_schedule(true,p_operation_id,null,p_team_name,p_event_name,p_display_name,p_days,p_hours);
$$;

create function public.create_team_event_with_schedule(p_operation_id uuid,p_team_id uuid,p_event_name text,
  p_days date[],p_hours jsonb) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.create_activity_with_schedule(false,p_operation_id,p_team_id,null,p_event_name,null,p_days,p_hours);
$$;

create function private.field_deferral_time_allowed(p_event public.events,p_day date,p_due timestamptz) returns boolean
language plpgsql stable security invoker set search_path='' as $$
declare v_day public.event_days%rowtype; v_start timestamptz; v_end timestamptz;
begin
  if p_due is null or not isfinite(p_due) then return false; end if;
  if p_day is not null then
    select * into v_day from public.event_days d where (d.team_id,d.event_id,d.day)=(p_event.team_id,p_event.id,p_day);
    if v_day.hours_revision>0 then
      if v_day.open_time is null then return (p_due at time zone 'Asia/Tokyo')::date=p_day; end if;
      v_start:=(p_day+v_day.open_time) at time zone 'Asia/Tokyo';
      v_end:=(p_day+case when v_day.close_time<v_day.open_time then 1 else 0 end+v_day.close_time) at time zone 'Asia/Tokyo';
      return p_due between v_start+interval '1 hour' and v_end+interval '1 hour';
    end if;
    if (p_due at time zone 'Asia/Tokyo')::date<>p_day then return false; end if;
  end if;
  if p_event.starts_at is not null and p_event.ends_at is not null and
    (p_day is null or p_day between (p_event.starts_at at time zone 'Asia/Tokyo')::date and (p_event.ends_at at time zone 'Asia/Tokyo')::date) then
    return p_due between p_event.starts_at+interval '1 hour' and p_event.ends_at+interval '1 hour';
  end if;
  return true;
end;
$$;

revoke all on function private.event_day_hours_json(public.event_days),private.valid_event_day_hours(text,text),
  private.field_deferral_time_allowed(public.events,date,timestamptz),
  private.set_event_day_hours(uuid,uuid,date,text,text,bigint),public.set_event_day_hours(uuid,uuid,date,text,text,bigint),
  private.create_activity_with_schedule(boolean,uuid,uuid,text,text,text,date[],jsonb),
  public.create_team_and_event_with_schedule(uuid,text,text,text,date[],jsonb),
  public.create_team_event_with_schedule(uuid,uuid,text,date[],jsonb) from public,anon,authenticated;
grant execute on function private.event_day_hours_json(public.event_days),
  private.set_event_day_hours(uuid,uuid,date,text,text,bigint),public.set_event_day_hours(uuid,uuid,date,text,text,bigint),
  private.create_activity_with_schedule(boolean,uuid,uuid,text,text,text,date[],jsonb),
  public.create_team_and_event_with_schedule(uuid,text,text,text,date[],jsonb),
  public.create_team_event_with_schedule(uuid,uuid,text,date[],jsonb) to authenticated;

notify pgrst,'reload schema';

-- Activity-day participation and independent roster/reminder visibility.

create table private.event_day_members (
  team_id uuid not null,
  event_id uuid not null,
  user_id uuid not null,
  day date not null,
  active boolean not null default true,
  primary key (team_id,event_id,user_id,day),
  foreign key (team_id,event_id,day) references public.event_days(team_id,event_id,day) on delete cascade,
  foreign key (team_id,user_id) references public.team_members(team_id,user_id)
);
create index event_day_members_roster on private.event_day_members(team_id,event_id,day,user_id) where active;
create index event_day_members_team_user on private.event_day_members(team_id,user_id);

create table private.event_day_visibility (
  team_id uuid not null,
  event_id uuid not null,
  user_id uuid not null,
  all_days boolean not null,
  days date[] not null,
  primary key (team_id,event_id,user_id),
  foreign key (team_id,event_id) references public.events(team_id,id) on delete cascade,
  foreign key (team_id,user_id) references public.team_members(team_id,user_id),
  check (not all_days or cardinality(days)=0)
);
create index event_day_visibility_team_user on private.event_day_visibility(team_id,user_id);

create table private.event_day_invites (
  team_id uuid not null,
  event_id uuid not null,
  day date not null,
  digest text not null unique,
  cipher bytea not null,
  primary key (team_id,event_id,day),
  foreign key (team_id,event_id,day) references public.event_days(team_id,event_id,day) on delete cascade
);
alter table private.event_day_members enable row level security;
alter table private.event_day_visibility enable row level security;
alter table private.event_day_invites enable row level security;
revoke all on private.event_day_members,private.event_day_visibility,private.event_day_invites from public,anon,authenticated;

create function private.has_full_event_access(t uuid,e uuid,u uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from private.event_participants(t,e) member where member.user_id=u);
$$;

create function private.has_day_event_access(t uuid,e uuid,u uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from private.event_day_members d
    join public.team_members m on (m.team_id,m.user_id)=(d.team_id,d.user_id)
    where (d.team_id,d.event_id,d.user_id)=(t,e,u) and d.active and m.status='active');
$$;

create function private.can_operate_event_day(t uuid,e uuid,u uuid,d date) returns boolean
language sql stable security definer set search_path='' as $$
  select private.has_full_event_access(t,e,u) or exists(
    select 1 from private.event_day_members member
    join public.team_members m on (m.team_id,m.user_id)=(member.team_id,member.user_id)
    where (member.team_id,member.event_id,member.user_id,member.day)=(t,e,u,d)
      and member.active and m.status='active');
$$;

create function private.can_view_event_day_people(t uuid,e uuid,u uuid,d date) returns boolean
language sql stable security definer set search_path='' as $$
  select private.can_operate_event_day(t,e,u,d) or (
    d is not null and private.has_day_event_access(t,e,u) and exists(
      select 1 from private.event_day_visibility v
      join public.event_days calendar on (calendar.team_id,calendar.event_id)=(v.team_id,v.event_id)
      where (v.team_id,v.event_id,v.user_id,calendar.day)=(t,e,u,d)
        and (v.all_days or d=any(v.days))));
$$;

create function private.can_view_event_day_reminders(t uuid,e uuid,u uuid,d date) returns boolean
language sql stable security invoker set search_path='' as $$
  select private.can_view_event_day_people(t,e,u,d);
$$;

create function private.event_day_participants(t uuid,e uuid,d date)
returns table(user_id uuid,role text,display_name text,team_role text)
language sql stable security invoker set search_path='' as $$
  select m.user_id,m.role,m.display_name,m.team_role from private.event_participants(t,e) m
  union all
  select m.user_id,'runner',m.display_name,null
  from private.event_day_members member
  join public.team_members m on (m.team_id,m.user_id)=(member.team_id,member.user_id)
  where (member.team_id,member.event_id,member.day)=(t,e,d) and member.active and m.status='active'
    and not private.has_full_event_access(t,e,m.user_id);
$$;

create function private.event_booth_day(t uuid,e uuid,b uuid) returns date
language sql stable security invoker set search_path='' as $$
  select m.event_day from public.event_booths booth
  join public.event_maps m on (m.team_id,m.event_id,m.id)=(booth.team_id,booth.event_id,booth.event_map_id)
  where (booth.team_id,booth.event_id,booth.id)=(t,e,b);
$$;

create function private.field_task_day(t uuid,e uuid,task uuid) returns date
language sql stable security invoker set search_path='' as $$
  select private.event_booth_day(t,e,task_row.event_booth_id) from public.booth_tasks task_row
  where (task_row.team_id,task_row.event_id,task_row.id)=(t,e,task);
$$;

-- Client-callable predicates bind the identity to the current request.
create function private.my_event_day_access(t uuid,e uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select coalesce((select auth.jwt())->'is_anonymous'='false'::jsonb,false)
    and private.has_day_event_access(t,e,(select auth.uid()));
$$;
create function private.my_event_day_operation(t uuid,e uuid,d date) returns boolean
language sql stable security definer set search_path='' as $$
  select coalesce((select auth.jwt())->'is_anonymous'='false'::jsonb,false)
    and private.can_operate_event_day(t,e,(select auth.uid()),d);
$$;
create function private.my_event_booth_access(t uuid,e uuid,b uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select private.my_event_day_operation(t,e,private.event_booth_day(t,e,b));
$$;
create function private.my_field_task_access(t uuid,e uuid,task uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select private.my_event_day_operation(t,e,private.field_task_day(t,e,task));
$$;

alter policy event_read on public.events using (private.can_read_event(team_id,id) or private.my_event_day_access(team_id,id));
alter policy event_days_read on public.event_days using (private.can_read_event(team_id,event_id) or private.my_event_day_access(team_id,event_id));
alter policy event_member_read on public.event_maps using (private.can_read_event(team_id,event_id) or private.my_event_day_operation(team_id,event_id,event_day));
alter policy event_member_read on public.event_booths using (private.can_read_event(team_id,event_id) or private.my_event_booth_access(team_id,event_id,id));
alter policy event_member_read on public.source_requests using (private.can_read_event(team_id,event_id) or private.my_event_booth_access(team_id,event_id,event_booth_id));
alter policy event_member_read on public.booth_tasks using (private.can_read_event(team_id,event_id) or private.my_event_booth_access(team_id,event_id,event_booth_id));
alter policy event_member_read on public.purchase_records using (private.can_read_event(team_id,event_id) or private.my_field_task_access(team_id,event_id,task_id));

-- If the client reads the published source version, only versions referenced
-- by a visible map are added to its usual template access.
alter policy member_read on public.template_versions using (
  exists(select 1 from public.map_templates t where (t.team_id,t.id)=(template_versions.team_id,template_versions.template_id))
  or exists(select 1 from public.event_maps m where (m.team_id,m.template_version_id)=(template_versions.team_id,template_versions.id))
);

create function private.get_my_event_day_scope(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  v_user uuid:=private.member_actor();
  v_full boolean:=private.has_full_event_access(p_team_id,p_event_id,v_user);
begin
  if not v_full and not private.has_day_event_access(p_team_id,p_event_id,v_user) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  return (select jsonb_build_object('full',v_full,
    'days',coalesce(jsonb_agg(d.day order by d.day) filter(
      where private.can_operate_event_day(p_team_id,p_event_id,v_user,d.day)),'[]'::jsonb),
    'visibleDays',coalesce(jsonb_agg(d.day order by d.day) filter(
      where private.can_view_event_day_people(p_team_id,p_event_id,v_user,d.day)),'[]'::jsonb))
    from public.event_days d where (d.team_id,d.event_id)=(p_team_id,p_event_id));
end $$;

create function private.get_event_day_roster(p_team_id uuid,p_event_id uuid,p_day date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_user uuid:=private.member_actor();
begin
  if not private.can_view_event_day_people(p_team_id,p_event_id,v_user,p_day) then
    raise exception 'The activity day roster is unavailable.' using errcode='42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'userId',m.user_id,'displayName',m.display_name,'role',m.role,'teamRole',m.team_role
  ) order by m.display_name,m.user_id),'[]'::jsonb) from private.event_day_participants(p_team_id,p_event_id,p_day) m);
end $$;

create function private.get_event_day_access_settings(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.member_actor();
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'An activity manager is required.' using errcode='42501';
  end if;
  return jsonb_build_object(
    'invites',(select coalesce(jsonb_agg(jsonb_build_object('day',i.day,
      'code',convert_from(private.access_phrase_cipher(null,i.cipher),'UTF8')) order by i.day),'[]'::jsonb)
      from private.event_day_invites i where (i.team_id,i.event_id)=(p_team_id,p_event_id)),
    'members',(select coalesce(jsonb_agg(jsonb_build_object('userId',m.user_id,'displayName',m.display_name,
      'days',d.days,'revokedDays',d.revoked_days,'allDays',coalesce(v.all_days,false),
      'visibleDays',coalesce(to_jsonb(v.days),'[]'::jsonb)) order by m.display_name,m.user_id),'[]'::jsonb)
      from (
        select member.user_id,
          coalesce(array_agg(member.day order by member.day) filter(where member.active),'{}') as days,
          coalesce(array_agg(member.day order by member.day) filter(where not member.active),'{}') as revoked_days
        from private.event_day_members member where (member.team_id,member.event_id)=(p_team_id,p_event_id)
        group by member.user_id
      ) d
      join public.team_members m on (m.team_id,m.user_id)=(p_team_id,d.user_id) and m.status='active'
      left join private.event_day_visibility v on (v.team_id,v.event_id,v.user_id)=(p_team_id,p_event_id,m.user_id)
      where not private.has_full_event_access(p_team_id,p_event_id,m.user_id))
  );
end $$;

create function private.set_event_day_invite(p_team_id uuid,p_event_id uuid,p_day date,p_enabled boolean) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare v_user uuid:=private.member_actor(); v_code text;
begin
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'An activity manager is required.' using errcode='42501';
  end if;
  if p_enabled is null or not exists(select 1 from public.event_days d
    where (d.team_id,d.event_id,d.day)=(p_team_id,p_event_id,p_day)) then
    raise exception 'Choose an activity date.' using errcode='22023';
  end if;
  if p_enabled then
    v_code:=replace(gen_random_uuid()::text,'-','');
    insert into private.event_day_invites(team_id,event_id,day,digest,cipher)
    values (p_team_id,p_event_id,p_day,private.access_phrase_digest('day/'||v_code),private.access_phrase_cipher(v_code))
    on conflict (team_id,event_id,day) do update set digest=excluded.digest,cipher=excluded.cipher;
  else
    delete from private.event_day_invites where (team_id,event_id,day)=(p_team_id,p_event_id,p_day);
  end if;
  return private.get_event_day_access_settings(p_team_id,p_event_id);
end $$;

create function private.join_event_day(p_code text,p_display_name text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid:=private.member_actor();
  v_code text:=lower(btrim(p_code));
  v_name text:=btrim(normalize(p_display_name,NFKC));
  v_digest text;
  v_invite private.event_day_invites%rowtype;
  v_member public.team_members%rowtype;
begin
  if v_name is null or length(v_name) not between 1 and 80 or v_code is null or v_code !~ '^[a-f0-9]{32}$' then
    raise exception 'Provide a valid invitation code and display name.' using errcode='22023';
  end if;
  v_digest:=private.access_phrase_digest('day/'||v_code);
  select * into v_invite from private.event_day_invites i where i.digest=v_digest;
  if not found then raise exception 'The invitation is unavailable.' using errcode='42501'; end if;
  perform 1 from public.teams where id=v_invite.team_id for key share;
  perform private.lock_member_scope(v_invite.team_id,v_invite.event_id,array[v_user]);
  if not exists(select 1 from private.event_day_invites i join public.events e on (e.team_id,e.id)=(i.team_id,i.event_id)
    where (i.team_id,i.event_id,i.day,i.digest)=(v_invite.team_id,v_invite.event_id,v_invite.day,v_digest)
      and e.status in ('draft','prepared','active')) then
    raise exception 'The invitation is unavailable.' using errcode='42501';
  end if;
  insert into public.team_members(team_id,user_id,role,status,display_name,membership_kind)
    values(v_invite.team_id,v_user,'member','active',v_name,'event_guest') on conflict do nothing;
  select * into strict v_member from public.team_members m where (m.team_id,m.user_id)=(v_invite.team_id,v_user) for update;
  if v_member.status<>'active' then
    raise exception 'The invitation is unavailable.' using errcode='42501';
  end if;
  if not private.has_full_event_access(v_invite.team_id,v_invite.event_id,v_user) then
    if exists(select 1 from private.event_day_members d
      where (d.team_id,d.event_id,d.user_id,d.day)=(v_invite.team_id,v_invite.event_id,v_user,v_invite.day)
        and not d.active) then
      raise exception 'The invitation is unavailable.' using errcode='42501';
    end if;
    insert into private.event_day_members(team_id,event_id,user_id,day)
      values(v_invite.team_id,v_invite.event_id,v_user,v_invite.day) on conflict do nothing;
  end if;
  return jsonb_build_object('teamId',v_invite.team_id,'eventId',v_invite.event_id,'day',v_invite.day);
end $$;

create function private.set_event_day_visibility(p_team_id uuid,p_event_id uuid,p_user_id uuid,p_all_days boolean,p_days date[]) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare v_user uuid:=private.member_actor(); v_days date[];
begin
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user,p_user_id]);
  if not private.can_manage_event(p_team_id,p_event_id) or not private.has_day_event_access(p_team_id,p_event_id,p_user_id)
    or private.has_full_event_access(p_team_id,p_event_id,p_user_id) then
    raise exception 'An activity manager and active day member are required.' using errcode='42501';
  end if;
  if p_all_days is null or p_days is null or cardinality(p_days)>366 or coalesce(array_ndims(p_days),1)>1
    or exists(select 1 from unnest(p_days) input(day) where not exists(select 1 from public.event_days d
      where (d.team_id,d.event_id,d.day)=(p_team_id,p_event_id,input.day))) then
    raise exception 'Choose valid activity dates.' using errcode='22023';
  end if;
  select coalesce(array_agg(distinct day order by day),'{}') into v_days from unnest(p_days) input(day) where not p_all_days;
  if not p_all_days and cardinality(v_days)=0 then
    delete from private.event_day_visibility where (team_id,event_id,user_id)=(p_team_id,p_event_id,p_user_id);
  else
    insert into private.event_day_visibility(team_id,event_id,user_id,all_days,days)
    values (p_team_id,p_event_id,p_user_id,p_all_days,v_days)
    on conflict (team_id,event_id,user_id) do update set all_days=excluded.all_days,days=excluded.days;
  end if;
  return private.get_event_day_access_settings(p_team_id,p_event_id);
end $$;

create function private.set_event_day_member_active(p_team_id uuid,p_event_id uuid,p_user_id uuid,p_day date,p_active boolean) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare v_user uuid:=private.member_actor();
begin
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user,p_user_id]);
  if not private.can_manage_event(p_team_id,p_event_id) or private.has_full_event_access(p_team_id,p_event_id,p_user_id) then
    raise exception 'An activity manager is required.' using errcode='42501';
  end if;
  update private.event_day_members d set active=p_active
  where (d.team_id,d.event_id,d.user_id,d.day)=(p_team_id,p_event_id,p_user_id,p_day) and p_active is not null;
  if not found then raise exception 'No matching activity day membership.' using errcode='22023'; end if;
  if not private.has_day_event_access(p_team_id,p_event_id,p_user_id) then
    delete from private.event_day_visibility where (team_id,event_id,user_id)=(p_team_id,p_event_id,p_user_id);
  end if;
  return private.get_event_day_access_settings(p_team_id,p_event_id);
end $$;

create function private.revoke_departed_event_day_access() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  update private.event_day_members set active=false where (team_id,user_id)=(new.team_id,new.user_id) and active;
  delete from private.event_day_visibility where (team_id,user_id)=(new.team_id,new.user_id);
  return new;
end $$;
create trigger team_departure_revoke_day_access after update of status on public.team_members
for each row when (old.status='active' and new.status<>'active') execute function private.revoke_departed_event_day_access();


-- Retain one latest manual venue mark per activity, with its date when known.
alter table private.field_presence add column event_day date;

create or replace function private.save_field_presence(
  p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_venue_id uuid
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
begin
  if v_user is distinct from p_expected_user_id or not private.can_read_event(p_team_id,p_event_id) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  if not private.can_read_event(p_team_id,p_event_id) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  if p_venue_id is null then
    delete from private.field_presence where (team_id,event_id,user_id)=(p_team_id,p_event_id,v_user);
    return private.get_field_presence(p_team_id,p_event_id,v_user);
  end if;
  if not exists(select 1 from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id) and e.status not in ('closed','archived')) then
    raise exception 'Venue marking is closed for this activity.' using errcode='42501';
  end if;
  if not exists(select 1 from public.event_maps m join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
    where (m.team_id,m.event_id,h.venue_id)=(p_team_id,p_event_id,p_venue_id)) then
    raise exception 'Choose a published venue in this activity.' using errcode='22023';
  end if;
  insert into private.field_presence (team_id,event_id,user_id,venue_id,marked_at)
    values (p_team_id,p_event_id,v_user,p_venue_id,clock_timestamp())
  on conflict (team_id,event_id,user_id) do update set venue_id=excluded.venue_id,marked_at=excluded.marked_at,event_day=null;
  return private.get_field_presence(p_team_id,p_event_id,v_user);
end;
$$;

create function private.event_day_venue_members(t uuid,e uuid,d date,v uuid) returns uuid[]
language sql stable security invoker set search_path='' as $$
  select coalesce(array_agg(p.user_id order by p.user_id),'{}')
  from private.field_presence p
  where (p.team_id,p.event_id,p.venue_id)=(t,e,v) and p.event_day is not distinct from d
    and private.can_view_event_day_reminders(t,e,p.user_id,d);
$$;

create function private.get_field_day_presence(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_day date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_user uuid:=private.member_actor();
begin
  if v_user is distinct from p_expected_user_id or not private.can_view_event_day_people(p_team_id,p_event_id,v_user,p_day) then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'userId',p.user_id,'displayName',m.display_name,'venueId',v.id,'venueName',v.name,'markedAt',p.marked_at
  ) order by p.marked_at desc,p.user_id),'[]'::jsonb)
    from private.event_day_participants(p_team_id,p_event_id,p_day) m
    join private.field_presence p on (p.team_id,p.event_id,p.user_id)=(p_team_id,p_event_id,m.user_id)
    join public.venues v on (v.team_id,v.id)=(p.team_id,p.venue_id)
    where p.event_day is not distinct from p_day and exists (select 1 from public.event_maps em join public.halls h on (h.team_id,h.id)=(em.team_id,em.hall_id)
      where (em.team_id,em.event_id,h.venue_id)=(p_team_id,p_event_id,v.id)
        and em.event_day is not distinct from p_day));
end $$;

create function private.set_field_day_presence(
  p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_day date,p_venue_id uuid
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_user uuid:=private.member_actor();
begin
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  if v_user is distinct from p_expected_user_id or not private.can_operate_event_day(p_team_id,p_event_id,v_user,p_day) then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;
  if p_venue_id is null then
    delete from private.field_presence where (team_id,event_id,user_id)=(p_team_id,p_event_id,v_user);
  else
    if not exists(select 1 from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id) and e.status not in ('closed','archived')) then
      raise exception 'Venue marking is closed for this activity.' using errcode='42501';
    end if;
    if not exists(select 1 from public.event_maps m join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
      where (m.team_id,m.event_id,h.venue_id)=(p_team_id,p_event_id,p_venue_id)
        and m.event_day is not distinct from p_day) then
      raise exception 'Choose a published venue for this activity day.' using errcode='22023';
    end if;
    insert into private.field_presence (team_id,event_id,user_id,venue_id,marked_at,event_day)
      values (p_team_id,p_event_id,v_user,p_venue_id,clock_timestamp(),p_day)
    on conflict (team_id,event_id,user_id) do update set
      venue_id=excluded.venue_id,marked_at=excluded.marked_at,event_day=excluded.event_day;
  end if;
  return private.get_field_day_presence(p_team_id,p_event_id,v_user,p_day);
end $$;

create or replace function private.list_my_access_spaces() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_user uuid:=private.member_actor(); v_teams jsonb; v_events jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'role',m.role,'membershipKind',m.membership_kind,
    'isMine',m.role in ('owner','admin'),'canManage',m.role in ('owner','admin')) order by t.name,t.id),'[]'::jsonb)
    into v_teams from public.teams t join public.team_members m on m.team_id=t.id and m.user_id=v_user
    where m.status='active' and m.membership_kind='member';
  select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'teamId',e.team_id,'name',e.name,'teamName',t.name,
    'teamRole',m.role,'role',case when m.membership_kind='event_guest' then case when em.status='active' and em.absorbed_at is null then em.role else 'runner' end when m.role in ('owner','admin') then 'lead'
      when m.role='guest' then 'viewer' else 'runner' end,
    'status',e.status,'startsAt',e.starts_at,
    'isMine',private.can_manage_event(e.team_id,e.id),'canManage',private.can_manage_event(e.team_id,e.id),
    'isGuest',m.membership_kind='event_guest','membershipKind',m.membership_kind,'privacy',e.outsider_privacy,
    'canViewMemberProfiles',private.can_view_event_member_profiles(e.team_id,e.id)) order by e.starts_at nulls last,e.name,e.id),'[]'::jsonb)
    into v_events from public.team_members m
    join public.events e on e.team_id=m.team_id join public.teams t on t.id=e.team_id
    left join public.event_members em on (em.team_id,em.event_id,em.user_id)=(m.team_id,e.id,v_user)
    where m.user_id=v_user and m.status='active' and
      (m.membership_kind='member' or (em.status='active' and em.absorbed_at is null)
        or private.has_day_event_access(e.team_id,e.id,v_user));
  return jsonb_build_object('teams',v_teams,'events',v_events);
end $$;

create or replace function private.list_demand_tasks(p_team_id uuid,p_event_id uuid,p_after uuid)
returns setof jsonb language plpgsql stable security definer set search_path='' as $$
declare v_user uuid := private.member_actor();
begin
  if not private.has_full_event_access(p_team_id,p_event_id,v_user)
    and not private.has_day_event_access(p_team_id,p_event_id,v_user) then
    raise exception 'This activity is unavailable.' using errcode='42501';
  end if;
  return query
    select jsonb_build_object(
      'taskId',t.id,'requestId',r.id,'eventBoothId',b.id,'eventMapId',m.id,'eventDay',m.event_day,'venueName',v.name,'hallName',h.name,
      'boothCode',b.normalized_booth_code,'sourceSystem',coalesce(c.source_system,r.source_system),'customerRef',coalesce(c.customer_ref,r.id::text),
      'customerName',coalesce(c.display_name,'未指定客户'),'itemName',r.item_name,'quantityRequested',r.quantity_requested,'unitLabel',coalesce(r.unit_label,'件'),
      'maxUnitPriceMinor',r.max_unit_price_minor,'priority',r.priority,'requestImage',r.request_images,'note',r.note,
      'boothCustomerNote',n.note,'boothImage',coalesce(d.images,'[]'::jsonb),'boothURL',d.booth_url,
      'assignedTo',t.assigned_to,'executionStatus',t.execution_status,'resultStatus',t.result_status)
    from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    left join private.demand_customers c on (c.team_id,c.id)=(r.team_id,r.customer_id)
    join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
    join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
    join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    left join private.demand_booth_details d on (d.team_id,d.event_id,d.event_booth_id)=(b.team_id,b.event_id,b.id)
    left join private.demand_booth_customer_notes n on (n.team_id,n.event_id,n.event_booth_id,n.customer_id)=(b.team_id,b.event_id,b.id,c.id)
    where (t.team_id,t.event_id)=(p_team_id,p_event_id) and (p_after is null or t.id>p_after)
      and private.can_operate_event_day(t.team_id,t.event_id,v_user,m.event_day)
    order by t.id limit 100;
end;
$$;

create or replace function private.field_snapshot(p_team_id uuid,p_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_event public.events%rowtype;
  v_final public.settlement_versions%rowtype;
  v_open boolean;
  v_full boolean:=private.has_full_event_access(p_team_id,p_event_id,v_user);
  v_tasks jsonb;
  v_remaining integer;
  v_pending_prices integer;
  v_known numeric;
begin
  if not v_full and not private.has_day_event_access(p_team_id,p_event_id,v_user) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  select * into strict v_event from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);
  select * into v_final from public.settlement_versions s
  where (s.team_id,s.event_id)=(p_team_id,p_event_id) and s.status='finalized'
  order by s.version desc limit 1;
  v_open := v_event.status not in ('closed','archived') and v_final.id is null;

  select coalesce(jsonb_agg(jsonb_build_object(
    'taskId',t.id,'version',t.version::text,'assignedTo',t.assigned_to,
    'executionStatus',t.execution_status,'resultStatus',t.result_status,'provisional',t.provisional_result,
    'purchase',case when p.id is not null then jsonb_build_object(
      'id',p.id,'quantity',p.quantity,'unitPriceMinor',p.unit_price_minor,
      'amountMinor',p.amount_minor,'note',p.note,'resultStatus',p.result_status,
      'recordedBy',p.recorded_by,'recordedAt',p.recorded_at
    ) else null end
  ) order by t.id),'[]'::jsonb),
    count(*) filter (where p.id is null)::integer,
    count(*) filter (where p.id is not null and p.amount_minor is null)::integer,
    coalesce(sum(p.amount_minor),0)
    into v_tasks,v_remaining,v_pending_prices,v_known
  from public.booth_tasks t
  left join private.field_latest_purchases(p_team_id,p_event_id) p on p.task_id=t.id
  where (t.team_id,t.event_id)=(p_team_id,p_event_id)
    and private.can_operate_event_day(t.team_id,t.event_id,v_user,private.event_booth_day(t.team_id,t.event_id,t.event_booth_id));

  -- Older unresolved requests may not yet have a booth task. They still block
  -- settlement, so report them among the remaining original requests.
  select v_remaining+count(*)::integer into v_remaining from public.source_requests r
  where (r.team_id,r.event_id)=(p_team_id,p_event_id) and (v_full or
    private.can_operate_event_day(r.team_id,r.event_id,v_user,private.event_booth_day(r.team_id,r.event_id,r.event_booth_id))) and not exists(
    select 1 from public.booth_tasks t where (t.team_id,t.event_id,t.source_request_id)=(r.team_id,r.event_id,r.id)
  );

  return jsonb_build_object(
    'tasks',v_tasks,'revision',v_event.last_revision::text,'startsAt',v_event.starts_at,
    'canWrite',v_open,
    'canFinalize',v_open and private.can_manage_event(p_team_id,p_event_id),
    'finalized',v_final.id is not null,'settlementId',case when v_full then v_final.id end,
    'remainingCount',v_remaining,'pendingPriceCount',v_pending_prices,
    'knownTotalMinor',case when v_known<=9007199254740991 then v_known end,
    'totalMinor',case when v_full and v_final.id is not null then v_final.total_minor
      when jsonb_array_length(v_tasks)>0 and v_remaining=0 and v_pending_prices=0
        and v_known<=9007199254740991 then v_known end
  );
end;
$$;

create or replace function private.field_task_for_write(p_team_id uuid,p_event_id uuid,p_item jsonb,p_user uuid)
returns public.booth_tasks language plpgsql volatile security invoker set search_path='' as $$
declare v_task public.booth_tasks%rowtype;
begin
  if jsonb_typeof(p_item) is distinct from 'object'
    or jsonb_typeof(p_item->'version') is distinct from 'string'
    or coalesce(p_item->>'version','') !~ '^[1-9][0-9]{0,18}$' then
    raise exception 'A task and its current version are required.' using errcode='22023';
  end if;
  select * into v_task from public.booth_tasks t
  where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,(p_item->>'taskId')::uuid);
  if found and not private.can_operate_event_day(p_team_id,p_event_id,private.member_actor(),
      private.event_booth_day(p_team_id,p_event_id,v_task.event_booth_id)) then
    raise exception 'The activity task is unavailable.' using errcode='42501';
  end if;
  if v_task.id is null or v_task.version::text is distinct from p_item->>'version'
    or (p_user is not null and v_task.assigned_to is not null and v_task.assigned_to<>p_user) then
    raise exception 'The task is no longer available at this version.' using errcode='40001';
  end if;
  return v_task;
end;
$$;

create or replace function private.field_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_type text := p_command->>'type';
  v_command_type text;
  v_hash text;
  v_existing public.operation_receipts%rowtype;
  v_event public.events%rowtype;
  v_task public.booth_tasks%rowtype;
  v_request public.source_requests%rowtype;
  v_purchase public.purchase_records%rowtype;
  v_prev uuid;
  v_task_id uuid;
  v_assignee uuid;
  v_task_version bigint;
  v_booth public.event_booths%rowtype;
  v_customer uuid;
  v_settlement uuid;
  v_version integer;
  v_total bigint;
  v_snapshot_hash text;
  v_quantity integer;
  v_price bigint;
  v_status text;
  v_note text;
  v_item_name text;
  v_customer_name text;
  v_changes jsonb := '[]'::jsonb;
  v_response jsonb;
  v_entry jsonb;
  v_revision bigint;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object'
    or v_type is null or v_type not in ('claim','handoff','record','mark','add','finalize') then
    raise exception 'Invalid field operation.' using errcode='22023';
  end if;
  v_command_type := 'field_'||v_type;
  if not private.has_full_event_access(p_team_id,p_event_id,v_user)
    and not private.has_day_event_access(p_team_id,p_event_id,v_user) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  if v_type='handoff' then
    if not (p_command ? 'assigneeId')
      or jsonb_typeof(p_command->'assigneeId') not in ('null','string') then
      raise exception 'Choose an eligible assignee or release the task.' using errcode='22023';
    end if;
    v_assignee := (p_command->>'assigneeId')::uuid;
  end if;
  -- Serialize assignment, membership and purchase writes in the same event.
  perform private.lock_member_scope(p_team_id,p_event_id,array_remove(array[v_user,v_assignee],null));
  if (v_type='finalize' and not private.can_manage_event(p_team_id,p_event_id))
    or (v_type<>'finalize' and not private.has_full_event_access(p_team_id,p_event_id,v_user)
      and not private.has_day_event_access(p_team_id,p_event_id,v_user)) then
    raise exception 'The account cannot perform this operation.' using errcode='42501';
  end if;
  v_hash := encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  select * into v_existing from public.operation_receipts r
    where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if v_existing.actor_id<>v_user or v_existing.command_type<>v_command_type or v_existing.payload_hash<>v_hash then
      raise exception 'This operation identifier has already been used.' using errcode='23505';
    end if;
    if not private.has_full_event_access(p_team_id,p_event_id,v_user) and (
      (v_type='claim' and exists(select 1 from jsonb_array_elements(p_command->'items') item
        where not private.can_operate_event_day(p_team_id,p_event_id,v_user,
          private.field_task_day(p_team_id,p_event_id,(item->>'taskId')::uuid))))
      or (v_type='add' and not private.can_operate_event_day(p_team_id,p_event_id,v_user,
        private.event_booth_day(p_team_id,p_event_id,(p_command->>'boothId')::uuid)))
      or (v_type in ('record','mark','handoff') and not private.can_operate_event_day(p_team_id,p_event_id,v_user,
        private.field_task_day(p_team_id,p_event_id,(p_command->>'taskId')::uuid)))
    ) then
      raise exception 'The activity day is unavailable.' using errcode='42501';
    end if;
    return v_existing.response;
  end if;

  select * into strict v_event from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);
  if v_event.status in ('closed','archived') or exists(
    select 1 from public.settlement_versions s
    where (s.team_id,s.event_id)=(p_team_id,p_event_id) and s.status='finalized'
  ) then raise exception 'The activity has finished.' using errcode='23514'; end if;

  if v_type='claim' then
    if jsonb_typeof(p_command->'items') is distinct from 'array' then
      raise exception 'Task selections are required.' using errcode='22023';
    end if;
    if jsonb_array_length(p_command->'items') not between 1 and 100 then
      raise exception 'Select between one and one hundred tasks.' using errcode='22023';
    end if;
    for v_entry in select value from jsonb_array_elements(p_command->'items') loop
      v_task := private.field_task_for_write(p_team_id,p_event_id,v_entry,v_user);
      if v_task.execution_status='done' then
        raise exception 'A completed task cannot be claimed.' using errcode='40001';
      end if;
      update public.booth_tasks set assigned_to=v_user,version=version+1,updated_at=now()
        where id=v_task.id;
      v_changes := v_changes||jsonb_build_array(
        jsonb_build_object('entity','booth_task','entityId',v_task.id,'action','upsert')
      );
    end loop;
  elsif v_type='handoff' then
    -- A manager can recover tasks assigned to a participant who has lost access.
    -- All other actors are still limited to their own current assignment.
    v_task := private.field_task_for_write(p_team_id,p_event_id,p_command,
      case when private.can_manage_event(p_team_id,p_event_id) then null else v_user end);
    if v_task.assigned_to is null or v_task.execution_status='done' then
      raise exception 'Only a claimed, unfinished task can be handed off.' using errcode='40001';
    end if;
    if v_task.assigned_to is not distinct from v_assignee then
      raise exception 'Choose a different assignee.' using errcode='22023';
    end if;
    if v_assignee is not null and not private.can_operate_event_day(p_team_id,p_event_id,v_assignee,
      private.event_booth_day(p_team_id,p_event_id,v_task.event_booth_id)) then
      raise exception 'The new assignee cannot work on this activity.' using errcode='42501';
    end if;
    v_task_id := v_task.id;
    update public.booth_tasks set assigned_to=v_assignee,execution_status='assigned',
      version=version+1,updated_at=now() where id=v_task.id returning version into v_task_version;
    v_changes := jsonb_build_array(jsonb_build_object('entity','booth_task','entityId',v_task.id,
      'action','upsert','assignedFrom',v_task.assigned_to,'assignedTo',v_assignee));
  elsif v_type='record' then
    v_task := private.field_task_for_write(p_team_id,p_event_id,p_command,v_user);
    v_task_id := v_task.id;
    v_quantity := private.field_integer(p_command->'quantity',0,1000000);
    if not (p_command ? 'unitPriceMinor') then
      raise exception 'Provide the unit price or an explicit null.' using errcode='22023';
    end if;
    if p_command->'unitPriceMinor'<>'null'::jsonb then
      v_price := private.field_integer(p_command->'unitPriceMinor',0,9007199254740991);
      if v_price::numeric*v_quantity>9007199254740991 then
        raise exception 'Purchase amount is outside the accepted range.' using errcode='22023';
      end if;
    end if;
    v_note := private.demand_text(p_command->'note',0,2000,'purchase note');
    v_status := p_command->>'resultStatus';
    if v_status is null or v_status not in ('purchased','partial','unavailable','cancelled') then
      raise exception 'Choose a purchase result.' using errcode='22023';
    end if;
    select * into strict v_request from public.source_requests r where r.id=v_task.source_request_id;
    select p.id into v_prev from private.field_latest_purchases(p_team_id,p_event_id) p where p.task_id=v_task.id;
    insert into public.purchase_records(team_id,event_id,task_id,source_request_id,quantity,
      unit_price_minor,result_status,note,supersedes_record_id,recorded_by)
    values(p_team_id,p_event_id,v_task.id,v_task.source_request_id,v_quantity,v_price,v_status,v_note,v_prev,v_user)
    returning * into v_purchase;
    update public.booth_tasks set assigned_to=v_user,execution_status='done',result_status=v_purchase.result_status,
      provisional_result=null,version=version+1,updated_at=now(),
      exception_flags=array_remove(array[
        case when v_purchase.result_status='partial' then 'partial_purchase' end,
        case when v_quantity>v_request.quantity_requested then 'over_purchase' end,
        case when v_quantity>0 and v_price>v_request.max_unit_price_minor then 'price_exceeds_limit' end
      ],null)
    where id=v_task.id;
    v_changes := jsonb_build_array(
      jsonb_build_object('entity','booth_task','entityId',v_task.id,'action','upsert'),
      jsonb_build_object('entity','purchase_record','entityId',v_purchase.id,'action','upsert')
    );
  elsif v_type='mark' then
    v_task := private.field_task_for_write(p_team_id,p_event_id,p_command,v_user);
    v_task_id := v_task.id;
    if v_task.execution_status='done' then
      raise exception 'A completed task cannot receive a provisional result.' using errcode='40001';
    end if;
    v_status := p_command->>'mark';
    if not (p_command ? 'mark') or (v_status is not null and v_status not in ('partial','unavailable')) then
      raise exception 'Choose a provisional result.' using errcode='22023';
    end if;
    update public.booth_tasks set provisional_result=v_status,version=version+1,updated_at=now()
      where id=v_task.id returning version into v_task_version;
    v_changes := jsonb_build_array(jsonb_build_object('entity','booth_task','entityId',v_task.id,'action','upsert'));
  elsif v_type='add' then
    if v_event.status='settling' then
      raise exception 'The activity no longer accepts new requests.' using errcode='23514';
    end if;
    select * into v_booth from public.event_booths b
      where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,(p_command->>'boothId')::uuid);
    if not found then raise exception 'Select a booth from the published activity map.' using errcode='22023'; end if;
    if not private.can_operate_event_day(p_team_id,p_event_id,v_user,
      private.event_booth_day(p_team_id,p_event_id,v_booth.id)) then
      raise exception 'The activity booth is unavailable.' using errcode='42501';
    end if;
    v_item_name := btrim(private.demand_text(p_command->'itemName',1,300,'item name'));
    v_customer_name := btrim(private.demand_text(p_command->'customerName',1,200,'customer name'));
    v_note := private.demand_text(p_command->'note',0,2000,'request note');
    v_quantity := private.field_integer(p_command->'quantity',1,1000000);
    if not (p_command ? 'unitPriceMinor') then
      raise exception 'Provide the unit price or an explicit null.' using errcode='22023';
    end if;
    if p_command->'unitPriceMinor'<>'null'::jsonb then
      v_price := private.field_integer(p_command->'unitPriceMinor',0,9007199254740991);
    end if;
    insert into private.demand_customers(team_id,source_system,customer_ref,display_name)
      values(p_team_id,'stallrun.field.temporary',p_event_id::text||':'||p_operation_id::text,v_customer_name) returning id into v_customer;
    insert into public.source_requests(team_id,event_id,source_system,external_request_id,raw_payload,payload_hash,
      requested_booth_code,item_name,note,quantity_requested,max_unit_price_minor,event_booth_id,resolved_at,customer_id,unit_label)
    values(p_team_id,p_event_id,'stallrun.field.temporary',p_operation_id::text,p_command,v_hash,v_booth.normalized_booth_code,
      v_item_name,nullif(v_note,''),v_quantity,v_price,v_booth.id,now(),v_customer,'件')
    returning * into v_request;
    insert into public.booth_tasks(team_id,event_id,source_request_id,event_booth_id)
      values(p_team_id,p_event_id,v_request.id,v_booth.id) returning id into v_task_id;
    v_changes := jsonb_build_array(
      jsonb_build_object('entity','source_request','entityId',v_request.id,'action','upsert'),
      jsonb_build_object('entity','booth_task','entityId',v_task_id,'action','upsert')
    );
  else
    if jsonb_typeof(p_command->'expectedRevision') is distinct from 'string'
      or v_event.last_revision::text is distinct from p_command->>'expectedRevision' then
      raise exception 'The activity changed. Review the latest settlement before confirming.' using errcode='40001';
    end if;
    select coalesce(max(s.version),0)+1 into v_version from public.settlement_versions s
      where (s.team_id,s.event_id)=(p_team_id,p_event_id);
    insert into public.settlement_versions(team_id,event_id,version,based_on_revision)
      values(p_team_id,p_event_id,v_version,v_event.last_revision) returning id into v_settlement;
    insert into public.settlement_lines(team_id,event_id,settlement_version_id,purchase_record_id,source_request_id)
      select p_team_id,p_event_id,v_settlement,p.id,p.source_request_id
      from private.field_latest_purchases(p_team_id,p_event_id) p;
    select encode(sha256(convert_to(coalesce(jsonb_agg(jsonb_build_object(
      'purchaseRecordId',l.purchase_record_id,'sourceRequestId',l.source_request_id,'quantity',l.quantity,
      'unitPriceMinor',l.unit_price_minor,'request',l.request_snapshot
    ) order by l.source_request_id),'[]'::jsonb)::text,'UTF8')),'hex')
      into v_snapshot_hash from public.settlement_lines l where l.settlement_version_id=v_settlement;
    -- The existing guard recomputes the total and rejects missing or unpriced facts.
    update public.settlement_versions set status='finalized',finalized_by=v_user,finalized_at=now(),
      snapshot_hash=v_snapshot_hash,total_minor=0 where id=v_settlement returning total_minor into v_total;
    v_changes := jsonb_build_array(jsonb_build_object('entity','settlement_version','entityId',v_settlement,'action','upsert'));
  end if;

  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(p_team_id,p_event_id,p_operation_id,v_command_type,v_changes) returning revision into v_revision;
  v_response := jsonb_strip_nulls(jsonb_build_object(
    'revision',v_revision::text,'taskId',v_task_id,'taskVersion',v_task_version::text,'purchaseId',v_purchase.id,
    'settlementId',v_settlement,'totalMinor',v_total
  ));
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,v_user,v_command_type,v_hash,'accepted',v_revision,v_response);
  return v_response;
end;
$$;

create or replace function private.can_write_field_deferrals(p_team_id uuid,p_event_id uuid,p_actor uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select private.has_full_event_access(p_team_id,p_event_id,p_actor) or private.has_day_event_access(p_team_id,p_event_id,p_actor);
$$;

create or replace function private.get_field_deferrals(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid := private.member_actor();
  v_access jsonb := private.member_access(p_team_id,p_event_id,v_actor);
  v_manage boolean := coalesce((v_access->>'canManage')::boolean,false);
  v_can_write boolean := private.can_write_field_deferrals(p_team_id,p_event_id,v_actor);
  v_result jsonb;
begin
  if not v_can_write then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  select jsonb_build_object(
    'teamId',e.team_id,'eventId',e.id,'userId',v_actor,
    'startsAt',e.starts_at,'endsAt',e.ends_at,'scheduleRevision',e.field_schedule_revision::text,
    'canManage',v_manage,'canWrite',v_can_write,'serverNow',statement_timestamp(),
    'outcomes',coalesce((select jsonb_agg(jsonb_build_object(
      'taskId',o.task_id,'resolution',o.resolution,'resolvedAt',o.resolved_at,'signingNote',o.signing_note
    ) order by o.resolved_at desc,o.task_id)
      from private.field_deferral_outcomes o
      join public.field_deferrals d on (d.team_id,d.event_id,d.task_id)=(o.team_id,o.event_id,o.task_id)
        and d.removed_at is not null and d.revision=o.terminal_revision
      where o.team_id=e.team_id and o.event_id=e.id
        and private.can_operate_event_day(o.team_id,o.event_id,v_actor,private.field_task_day(o.team_id,o.event_id,o.task_id))),'[]'::jsonb),
    'rows',coalesce((select jsonb_agg(jsonb_build_object(
      'taskId',d.task_id,'eventDay',m.event_day,'dueAt',d.due_at,'leadMinutes',d.lead_minutes,'messageTemplate',d.message_template,
      'signingNote',d.signing_note,'recipientId',d.recipient_id,'revision',d.revision::text,
      'boothCode',b.normalized_booth_code,'itemName',r.item_name,'recipientName',tm.display_name,
      'audience',jsonb_strip_nulls(jsonb_build_object('kind',d.audience_kind,'userId',d.audience_user_id,'venueId',d.audience_venue_id)),
      'audienceLabel',case d.audience_kind when 'all' then '全体成员' when 'person' then target.display_name
        when 'venue' then venue.name else tm.display_name end,
      'notifyMe',case d.audience_kind
        when 'all' then true
        when 'person' then d.audience_user_id=v_actor
        when 'venue' then coalesce(v_actor=any(private.event_day_venue_members(d.team_id,d.event_id,m.event_day,d.audience_venue_id)),false)
        else d.recipient_id=v_actor end,
      'canEdit',private.can_operate_event_day(d.team_id,d.event_id,v_actor,m.event_day) and (d.recipient_id=v_actor or v_manage)
    ) order by d.due_at,d.task_id)
      from public.field_deferrals d
      join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(d.team_id,d.event_id,d.task_id)
      join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
      join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
      join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
      join public.team_members tm on (tm.team_id,tm.user_id)=(d.team_id,d.recipient_id)
      left join public.team_members target on (target.team_id,target.user_id)=(d.team_id,d.audience_user_id)
      left join public.venues venue on (venue.team_id,venue.id)=(d.team_id,d.audience_venue_id)
      where d.team_id=e.team_id and d.event_id=e.id and d.removed_at is null
        and private.can_view_event_day_reminders(d.team_id,d.event_id,v_actor,m.event_day)),'[]'::jsonb)
  ) into v_result from public.events e where e.team_id=p_team_id and e.id=p_event_id;
  return v_result;
end $$;

create or replace function private.write_field_deferral(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid := private.member_actor();
  v_manage boolean;
  v_event public.events%rowtype;
  v_previous private.field_deferral_receipts%rowtype;
  v_existing public.field_deferrals%rowtype;
  v_kind text := p_command->>'kind';
  v_task_id uuid;
  v_revision bigint;
  v_due timestamptz;
  v_event_day date;
  v_start timestamptz;
  v_end timestamptz;
  v_lead integer;
  v_template text;
  v_note text;
  v_audience text;
  v_audience_user uuid;
  v_audience_venue uuid;
  v_resolution text;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object'
    or pg_column_size(p_command) > 8192 or v_kind is null or v_kind not in ('schedule','save','remove','resolve') then
    raise exception 'Invalid deferral command.' using errcode='22023';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  select * into strict v_event from public.events where team_id=p_team_id and id=p_event_id;
  v_manage := coalesce((private.member_access(p_team_id,p_event_id,v_actor)->>'canManage')::boolean,false);
  if (v_kind='schedule' and not v_manage)
    or (v_kind<>'schedule' and not private.can_write_field_deferrals(p_team_id,p_event_id,v_actor)) then
    raise exception 'The activity does not permit this follow-up action.' using errcode='42501';
  end if;

  select * into v_previous from private.field_deferral_receipts
    where team_id=p_team_id and event_id=p_event_id and operation_id=p_operation_id;
  if found then
    if v_previous.actor_id<>v_actor or v_previous.command is distinct from p_command then
      raise exception 'Operation identifier already used.' using errcode='22023';
    end if;
    return private.get_field_deferrals(p_team_id,p_event_id);
  end if;

  v_revision := (p_command->>'revision')::bigint;
  if v_kind='schedule' then
    v_start := (p_command->>'startsAt')::timestamptz;
    v_end := (p_command->>'endsAt')::timestamptz;
    if v_revision is distinct from v_event.field_schedule_revision then
      raise exception 'Activity schedule changed.' using errcode='40001';
    end if;
    if v_start is null or v_end is null or not isfinite(v_start) or not isfinite(v_end) or v_start>=v_end then
      raise exception 'Activity start and end times are required.' using errcode='22023';
    end if;
    if exists (select 1 from public.field_deferrals d
        join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(d.team_id,d.event_id,d.task_id)
        join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
        join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
        where (d.team_id,d.event_id)=(p_team_id,p_event_id) and d.removed_at is null
          and (m.event_day is null or m.event_day between (v_start at time zone 'Asia/Tokyo')::date and (v_end at time zone 'Asia/Tokyo')::date)
          and not exists(select 1 from public.event_days day where
            (day.team_id,day.event_id,day.day)=(m.team_id,m.event_id,m.event_day) and day.hours_revision>0)
          and d.due_at not between v_start+interval '1 hour' and v_end+interval '1 hour') then
      raise exception 'A scheduled follow-up is outside the new activity time range.' using errcode='22023';
    end if;
    update public.events set starts_at=v_start,ends_at=v_end,field_schedule_revision=field_schedule_revision+1
      where team_id=p_team_id and id=p_event_id;
  else
    v_task_id := (p_command->>'taskId')::uuid;
    select m.event_day into v_event_day from public.booth_tasks t
      join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
      join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
      where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,v_task_id);
    if not found or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_event_day) then
      raise exception 'The activity task is unavailable.' using errcode='42501';
    end if;
    select * into v_existing from public.field_deferrals d where (d.team_id,d.event_id,d.task_id)=(p_team_id,p_event_id,v_task_id);
    if v_existing.task_id is not null and v_existing.removed_at is null then
      if v_existing.recipient_id<>v_actor and not v_manage then
        raise exception 'Only the follow-up recipient or an activity manager can edit it.' using errcode='42501';
      end if;
      if v_revision is distinct from v_existing.revision then
        raise exception 'Follow-up changed.' using errcode='40001';
      end if;
    elsif v_revision is not null or v_kind in ('remove','resolve') then
      raise exception 'Follow-up changed.' using errcode='40001';
    end if;

    if v_kind in ('remove','resolve') then
      if v_kind='resolve' then
        v_resolution := p_command->>'resolution';
        if v_resolution is null or v_resolution not in ('signed','cancelled') then
          raise exception 'Invalid follow-up resolution.' using errcode='22023';
        end if;
        insert into private.field_deferral_outcomes(
          team_id,event_id,task_id,terminal_revision,resolution,resolved_at,resolved_by,signing_note
        ) values(p_team_id,p_event_id,v_task_id,v_existing.revision+1,v_resolution,now(),v_actor,v_existing.signing_note);
      end if;
      update public.field_deferrals set removed_at=now(),updated_at=now(),revision=revision+1
        where (team_id,event_id,task_id)=(p_team_id,p_event_id,v_task_id);
    else
      v_due := (p_command->>'dueAt')::timestamptz;
      v_lead := (p_command->>'leadMinutes')::integer;
      v_template := btrim(p_command->>'messageTemplate');
      v_note := coalesce(btrim(p_command->>'signingNote'),'');
      v_audience := p_command->'audience'->>'kind';
      v_audience_user := (p_command->'audience'->>'userId')::uuid;
      v_audience_venue := (p_command->'audience'->>'venueId')::uuid;
      if not private.field_deferral_time_allowed(v_event,v_event_day,v_due)
        or v_lead is null or v_lead not between 0 and 45 or v_lead % 5 <> 0
        or v_template is null or length(v_template) not between 1 and 300 or length(v_note)>500
        or v_audience is null or v_audience not in ('self','all','person','venue')
        or (v_audience='person') is distinct from (v_audience_user is not null)
        or (v_audience='venue') is distinct from (v_audience_venue is not null) then
        raise exception 'Invalid follow-up time or reminder.' using errcode='22023';
      end if;
      if v_audience='person' and not private.can_view_event_day_reminders(p_team_id,p_event_id,v_audience_user,v_event_day) then
        raise exception 'The reminder participant is unavailable.' using errcode='22023';
      end if;
      if v_audience='venue' and not exists(select 1 from public.event_maps m join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
          where (m.team_id,m.event_id,h.venue_id)=(p_team_id,p_event_id,v_audience_venue)
            and m.event_day is not distinct from v_event_day) then
        raise exception 'The reminder venue is unavailable.' using errcode='22023';
      end if;
      insert into public.field_deferrals as d(team_id,event_id,task_id,recipient_id,due_at,lead_minutes,message_template,signing_note,
          audience_kind,audience_user_id,audience_venue_id)
      values(p_team_id,p_event_id,v_task_id,v_actor,v_due,v_lead,v_template,v_note,v_audience,v_audience_user,v_audience_venue)
      on conflict (team_id,event_id,task_id) do update set
        recipient_id=case when d.removed_at is null and v_audience<>'self' then d.recipient_id else excluded.recipient_id end,
        due_at=excluded.due_at,lead_minutes=excluded.lead_minutes,message_template=excluded.message_template,
        audience_kind=excluded.audience_kind,audience_user_id=excluded.audience_user_id,audience_venue_id=excluded.audience_venue_id,
        signing_note=excluded.signing_note,revision=d.revision+1,updated_at=now(),removed_at=null;
    end if;
  end if;
  insert into private.field_deferral_receipts(team_id,event_id,operation_id,actor_id,command)
    values(p_team_id,p_event_id,p_operation_id,v_actor,p_command);
  return private.get_field_deferrals(p_team_id,p_event_id);
end $$;

create or replace function private.field_photo_allowed(p_name text,p_write boolean)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare
  v_user uuid := auth.uid();
  v_uuid constant text := '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';
  v_path text[];
  v_team uuid;
  v_event uuid;
begin
  if v_user is null or auth.jwt()->'is_anonymous' is distinct from 'false'::jsonb then return false; end if;
  v_path := regexp_match(p_name,'^'||v_uuid||'/'||v_uuid||'/'||v_uuid||'/'||v_uuid||'-'||v_uuid||'$');
  if v_path is null then return false; end if;
  v_team := v_path[1]::uuid;
  v_event := v_path[2]::uuid;
  if p_write and (v_path[4]::uuid<>v_user) then
    return false;
  end if;
  return exists(
    select 1 from public.booth_tasks t where (t.team_id,t.event_id,t.id)=(v_team,v_event,v_path[3]::uuid)
      and private.can_operate_event_day(v_team,v_event,v_user,private.event_booth_day(t.team_id,t.event_id,t.event_booth_id))
  );
end;
$$;

create function private.field_deferral_push_candidates(
  p_subscription_id uuid default null,p_kind text default null,p_team_id uuid default null,
  p_event_id uuid default null,p_subject_id uuid default null
) returns table (
  subscription_id uuid,kind text,team_id uuid,event_id uuid,subject_id uuid,occurrence text,
  map_id uuid,task_id uuid,title text,body text,due_at timestamptz
) language sql stable security invoker set search_path='' as $$
  with eligible_subscribers as (
    select s.id,s.user_id,s.enrolled_at from private.field_push_subscriptions s
    where p_subscription_id is null or s.id=p_subscription_id
  )
  select s.id,'deferral'::text,d.team_id,d.event_id,d.task_id,
    extract(epoch from d.due_at)::text||':'||d.lead_minutes::text,
    case when private.can_operate_event_day(d.team_id,d.event_id,s.user_id,m.event_day)
      then b.event_map_id else coalesce((
        select allowed.id from public.event_maps allowed
        where (allowed.team_id,allowed.event_id)=(d.team_id,d.event_id)
          and private.can_operate_event_day(d.team_id,d.event_id,s.user_id,allowed.event_day)
        order by allowed.event_day,allowed.created_at,allowed.id limit 1
      ),b.event_map_id) end,d.task_id,'StallRun · 滞后提醒'::text,
    replace(replace(replace(d.message_template,'{booth}',b.normalized_booth_code),
      '{time}',to_char(d.due_at at time zone 'Asia/Tokyo','HH24:MI')),'{lead}',d.lead_minutes::text),
    d.due_at - make_interval(mins=>d.lead_minutes)
  from public.field_deferrals d
  join public.events e on (e.team_id,e.id)=(d.team_id,d.event_id)
  join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(d.team_id,d.event_id,d.task_id)
  join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
  join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
  join eligible_subscribers s on s.enrolled_at<=d.due_at
  where (p_kind is null or p_kind='deferral')
    and (p_team_id is null or d.team_id=p_team_id) and (p_event_id is null or d.event_id=p_event_id)
    and (p_subject_id is null or d.task_id=p_subject_id)
    and d.removed_at is null and e.status<>'archived'
    and statement_timestamp()>=d.due_at - make_interval(mins=>d.lead_minutes)
    and statement_timestamp()<=greatest(d.due_at,e.ends_at+interval '1 hour')+interval '1 hour'
    and private.can_view_event_day_reminders(d.team_id,d.event_id,s.user_id,m.event_day)
    and case d.audience_kind
      when 'self' then d.recipient_id=s.user_id
      when 'venue' then s.user_id=any(private.event_day_venue_members(d.team_id,d.event_id,m.event_day,d.audience_venue_id))
      else (d.audience_kind='all' or d.audience_user_id=s.user_id)
    end;
$$;

create function public.get_my_event_day_scope(p_team_id uuid,p_event_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select private.get_my_event_day_scope(p_team_id,p_event_id);
$$;
revoke all on function public.get_my_event_day_scope(uuid,uuid),private.get_my_event_day_scope(uuid,uuid) from public,anon,authenticated;
grant execute on function public.get_my_event_day_scope(uuid,uuid),private.get_my_event_day_scope(uuid,uuid) to authenticated;

create function public.get_event_day_roster(p_team_id uuid,p_event_id uuid,p_day date) returns jsonb
language sql stable security invoker set search_path='' as $$
  select private.get_event_day_roster(p_team_id,p_event_id,p_day);
$$;
revoke all on function public.get_event_day_roster(uuid,uuid,date),private.get_event_day_roster(uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.get_event_day_roster(uuid,uuid,date),private.get_event_day_roster(uuid,uuid,date) to authenticated;

create function public.get_event_day_access_settings(p_team_id uuid,p_event_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select private.get_event_day_access_settings(p_team_id,p_event_id);
$$;
revoke all on function public.get_event_day_access_settings(uuid,uuid),private.get_event_day_access_settings(uuid,uuid) from public,anon,authenticated;
grant execute on function public.get_event_day_access_settings(uuid,uuid),private.get_event_day_access_settings(uuid,uuid) to authenticated;

create function public.set_event_day_invite(p_team_id uuid,p_event_id uuid,p_day date,p_enabled boolean) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.set_event_day_invite(p_team_id,p_event_id,p_day,p_enabled);
$$;
revoke all on function public.set_event_day_invite(uuid,uuid,date,boolean),private.set_event_day_invite(uuid,uuid,date,boolean) from public,anon,authenticated;
grant execute on function public.set_event_day_invite(uuid,uuid,date,boolean),private.set_event_day_invite(uuid,uuid,date,boolean) to authenticated;

create function public.join_event_day(p_code text,p_display_name text) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.join_event_day(p_code,p_display_name);
$$;
revoke all on function public.join_event_day(text,text),private.join_event_day(text,text) from public,anon,authenticated;
grant execute on function public.join_event_day(text,text),private.join_event_day(text,text) to authenticated;

create function public.set_event_day_visibility(p_team_id uuid,p_event_id uuid,p_user_id uuid,p_all_days boolean,p_days date[]) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.set_event_day_visibility(p_team_id,p_event_id,p_user_id,p_all_days,p_days);
$$;
revoke all on function public.set_event_day_visibility(uuid,uuid,uuid,boolean,date[]),private.set_event_day_visibility(uuid,uuid,uuid,boolean,date[]) from public,anon,authenticated;
grant execute on function public.set_event_day_visibility(uuid,uuid,uuid,boolean,date[]),private.set_event_day_visibility(uuid,uuid,uuid,boolean,date[]) to authenticated;

create function public.set_event_day_member_active(p_team_id uuid,p_event_id uuid,p_user_id uuid,p_day date,p_active boolean) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.set_event_day_member_active(p_team_id,p_event_id,p_user_id,p_day,p_active);
$$;
revoke all on function public.set_event_day_member_active(uuid,uuid,uuid,date,boolean),private.set_event_day_member_active(uuid,uuid,uuid,date,boolean) from public,anon,authenticated;
grant execute on function public.set_event_day_member_active(uuid,uuid,uuid,date,boolean),private.set_event_day_member_active(uuid,uuid,uuid,date,boolean) to authenticated;

create function public.get_field_day_presence(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_day date) returns jsonb
language sql stable security invoker set search_path='' as $$
  select private.get_field_day_presence(p_team_id,p_event_id,p_expected_user_id,p_day);
$$;
revoke all on function public.get_field_day_presence(uuid,uuid,uuid,date),private.get_field_day_presence(uuid,uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.get_field_day_presence(uuid,uuid,uuid,date),private.get_field_day_presence(uuid,uuid,uuid,date) to authenticated;

create function public.set_field_day_presence(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_day date,p_venue_id uuid) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.set_field_day_presence(p_team_id,p_event_id,p_expected_user_id,p_day,p_venue_id);
$$;
revoke all on function public.set_field_day_presence(uuid,uuid,uuid,date,uuid),private.set_field_day_presence(uuid,uuid,uuid,date,uuid) from public,anon,authenticated;
grant execute on function public.set_field_day_presence(uuid,uuid,uuid,date,uuid),private.set_field_day_presence(uuid,uuid,uuid,date,uuid) to authenticated;

revoke all on function
  private.has_full_event_access(uuid,uuid,uuid),private.has_day_event_access(uuid,uuid,uuid),
  private.can_operate_event_day(uuid,uuid,uuid,date),private.can_view_event_day_people(uuid,uuid,uuid,date),
  private.can_view_event_day_reminders(uuid,uuid,uuid,date),private.event_day_participants(uuid,uuid,date),
  private.event_booth_day(uuid,uuid,uuid),private.field_task_day(uuid,uuid,uuid),
  private.my_event_day_access(uuid,uuid),private.my_event_day_operation(uuid,uuid,date),
  private.my_event_booth_access(uuid,uuid,uuid),private.my_field_task_access(uuid,uuid,uuid),
  private.revoke_departed_event_day_access(),private.event_day_venue_members(uuid,uuid,date,uuid),
  private.field_deferral_push_candidates(uuid,text,uuid,uuid,uuid)
from public,anon,authenticated;
grant execute on function private.my_event_day_access(uuid,uuid),private.my_event_day_operation(uuid,uuid,date),
  private.my_event_booth_access(uuid,uuid,uuid),private.my_field_task_access(uuid,uuid,uuid) to authenticated;

notify pgrst,'reload schema';

-- Activity main chat, dated chat, and optional venue rooms within a date.
-- Apply after the activity-day access migration.

create table private.field_chat_rooms (
  team_id uuid not null,event_id uuid not null,id uuid not null default gen_random_uuid(),
  kind text not null check(kind in ('main','day','venue')),
  event_day date,venue_id uuid,
  primary key(team_id,event_id,id),
  unique nulls not distinct(team_id,event_id,kind,event_day,venue_id),
  foreign key(team_id,event_id) references public.events(team_id,id) on delete cascade,
  foreign key(team_id,venue_id) references public.venues(team_id,id),
  check ((kind='main' and event_day is null and venue_id is null)
    or (kind='day' and venue_id is null)
    or (kind='venue' and event_day is not null and venue_id is not null))
);
create index field_chat_room_venue on private.field_chat_rooms(team_id,venue_id) where venue_id is not null;
create table private.field_chat_main_grants (
  team_id uuid not null,event_id uuid not null,user_id uuid not null,
  primary key(team_id,event_id,user_id),
  foreign key(team_id,event_id) references public.events(team_id,id) on delete cascade,
  foreign key(team_id,user_id) references public.team_members(team_id,user_id)
);
create index field_chat_main_grant_user on private.field_chat_main_grants(team_id,user_id);
alter table private.field_chat_rooms enable row level security;
alter table private.field_chat_main_grants enable row level security;
revoke all on private.field_chat_rooms,private.field_chat_main_grants from public,anon,authenticated;

create function private.clear_inactive_field_chat_main_grant() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if not private.has_day_event_access(old.team_id,old.event_id,old.user_id)
    and not private.has_full_event_access(old.team_id,old.event_id,old.user_id) then
    delete from private.field_chat_main_grants g
    where (g.team_id,g.event_id,g.user_id)=(old.team_id,old.event_id,old.user_id);
  end if;
  return old;
end;
$$;
create trigger field_chat_clear_inactive_main_grant
  after update of active or delete on private.event_day_members
  for each row when (old.active) execute function private.clear_inactive_field_chat_main_grant();

insert into private.field_chat_rooms(team_id,event_id,kind)
select team_id,id,'main' from public.events;
insert into private.field_chat_rooms(team_id,event_id,kind,event_day)
select e.team_id,e.id,'day',d.day from public.events e left join public.event_days d
  on (d.team_id,d.event_id)=(e.team_id,e.id);

create function private.create_default_field_chat_rooms() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_table_name='events' then
    insert into private.field_chat_rooms(team_id,event_id,kind)
      values (new.team_id,new.id,'main'),(new.team_id,new.id,'day');
  else
    -- On the first schedule assignment, keep the undated room's identity and messages.
    if new.day=(select min(d.day) from public.event_days d where (d.team_id,d.event_id)=(new.team_id,new.event_id)) then
      update private.field_chat_rooms r set event_day=new.day
      where (r.team_id,r.event_id,r.kind)=(new.team_id,new.event_id,'day') and r.event_day is null
        and not exists(select 1 from private.field_chat_rooms prior
          where (prior.team_id,prior.event_id,prior.kind,prior.event_day)=(new.team_id,new.event_id,'day',new.day));
    end if;
    insert into private.field_chat_rooms(team_id,event_id,kind,event_day) values (new.team_id,new.event_id,'day',new.day)
      on conflict do nothing;
  end if;
  return new;
end;
$$;
create trigger field_chat_rooms_after_event after insert on public.events
  for each row execute function private.create_default_field_chat_rooms();
create trigger field_chat_rooms_after_day after insert on public.event_days
  for each row execute function private.create_default_field_chat_rooms();

-- Removed calendar days keep their history in case the date is restored.
create function private.restore_undated_field_chat_room() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if not exists(select 1 from public.event_days d where (d.team_id,d.event_id)=(old.team_id,old.event_id)) then
    insert into private.field_chat_rooms(team_id,event_id,kind) values (old.team_id,old.event_id,'day')
      on conflict do nothing;
  end if;
  return old;
end;
$$;
create trigger field_chat_rooms_after_day_removed after delete on public.event_days
  for each row execute function private.restore_undated_field_chat_room();

alter table public.field_chat_messages add column room_id uuid;
alter table public.field_chat_messages disable trigger field_chat_messages_immutable;
update public.field_chat_messages m set room_id=r.id
from private.field_chat_rooms r where (r.team_id,r.event_id,r.kind)=(m.team_id,m.event_id,'main');
alter table public.field_chat_messages enable trigger field_chat_messages_immutable;
alter table public.field_chat_messages alter column room_id set not null,
  add foreign key(team_id,event_id,room_id) references private.field_chat_rooms(team_id,event_id,id);
create index field_chat_room_sequence on public.field_chat_messages(team_id,event_id,room_id,sequence desc);

create function private.can_access_field_chat_room(t uuid,e uuid,r uuid,u uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from private.field_chat_rooms room
    where (room.team_id,room.event_id,room.id)=(t,e,r) and case
      when room.kind='main' then private.has_full_event_access(t,e,u) or
        (private.has_day_event_access(t,e,u) and exists(select 1 from private.field_chat_main_grants g
          where (g.team_id,g.event_id,g.user_id)=(t,e,u)))
      when room.event_day is null then private.has_full_event_access(t,e,u) and not exists(
        select 1 from public.event_days d where (d.team_id,d.event_id)=(t,e))
      else private.can_operate_event_day(t,e,u,room.event_day) and exists(
        select 1 from public.event_days d where (d.team_id,d.event_id,d.day)=(t,e,room.event_day))
    end);
$$;

create function private.can_read_field_chat_room(t uuid,e uuid,r uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select coalesce((select auth.jwt())->'is_anonymous'='false'::jsonb,false)
    and private.can_access_field_chat_room(t,e,r,(select auth.uid()));
$$;
drop policy field_chat_event_read on public.field_chat_messages;
create policy field_chat_room_read on public.field_chat_messages for select to authenticated
  using (private.can_read_field_chat_room(team_id,event_id,room_id));
-- Realtime subscribers can identify new rows. Structured task details go
-- through the room RPC, which checks the reader's access to the task's date.
revoke select on public.field_chat_messages from authenticated;
grant select (team_id,event_id,id,sequence,author_id,author_name,kind,body,image_paths,mention_labels,
  mention_venue_id,payload_hash,created_at,room_id) on public.field_chat_messages to authenticated;

create or replace function private.field_chat_image_path(p_path text) returns boolean
language sql immutable security invoker set search_path='' as $$
  select coalesce(p_path ~ '^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/){4,5}[1-3]-[0-9a-f]{64}\.(jpg|png|webp|gif)$',false);
$$;

create or replace function private.can_access_field_chat_image(p_path text,p_upload boolean)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare
  v_parts text[];
  v_room uuid;
  v_message uuid;
begin
  if not private.field_chat_image_path(p_path)
    or (select auth.jwt())->'is_anonymous' is distinct from 'false'::jsonb then
    return false;
  end if;
  v_parts:=string_to_array(p_path,'/');
  if cardinality(v_parts)=6 then
    v_room:=v_parts[4]::uuid;
    v_message:=v_parts[5]::uuid;
  else
    select r.id into v_room from private.field_chat_rooms r
      where (r.team_id,r.event_id,r.kind)=(v_parts[1]::uuid,v_parts[2]::uuid,'main');
    v_message:=v_parts[4]::uuid;
  end if;
  if not private.can_access_field_chat_room(v_parts[1]::uuid,v_parts[2]::uuid,v_room,(select auth.uid())) then return false; end if;
  if p_upload then return v_parts[3]=(select auth.uid())::text; end if;
  return exists(select 1 from public.field_chat_messages m
    where (m.team_id,m.event_id,m.room_id,m.id)=(v_parts[1]::uuid,v_parts[2]::uuid,v_room,v_message) and p_path=any(m.image_paths));
end;
$$;

create function private.field_chat_venue_marked(t uuid,e uuid,r uuid,v uuid,u uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists(select 1 from private.field_presence p
    join private.field_chat_rooms room on (room.team_id,room.event_id,room.id)=(p.team_id,p.event_id,r)
    where (p.team_id,p.event_id,p.user_id,p.venue_id)=(t,e,u,v)
      and (room.kind='main' or p.event_day is not distinct from room.event_day));
$$;

create function private.field_chat_venue_in_day(t uuid,e uuid,d date,v uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists(select 1 from public.halls h where (h.team_id,h.venue_id)=(t,v)
    and (exists(select 1 from public.event_maps m where (m.team_id,m.event_id,m.hall_id)=(t,e,h.id)
      and m.event_day is not distinct from d)
      or exists(select 1 from private.event_map_halls eh where (eh.team_id,eh.event_id,eh.hall_id)=(t,e,h.id)
        and eh.event_day is not distinct from d)));
$$;

create or replace function private.field_chat_message_json(m public.field_chat_messages,p_actor uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'id',m.id,'roomId',m.room_id,'sequence',m.sequence::text,'authorId',m.author_id,'authorName',m.author_name,
    'body',m.body,'kind',m.kind,
    'taskId',case when scope.can_read_task then m.task_id end,
    'taskLabel',case when scope.can_read_task then m.task_label end,
    'taskRestricted',not scope.can_read_task,
    'images',m.image_paths,'mentionLabels',m.mention_labels,'createdAt',m.created_at,
    'mentioned',m.author_id<>p_actor and (
      exists(select 1 from private.field_chat_mentions n
        where (n.team_id,n.event_id,n.message_id,n.user_id)=(m.team_id,m.event_id,m.id,p_actor))
      or private.field_chat_venue_marked(m.team_id,m.event_id,m.room_id,m.mention_venue_id,p_actor)
    )
  )
  from (select m.task_id is null or private.can_operate_event_day(m.team_id,m.event_id,p_actor,
    private.field_task_day(m.team_id,m.event_id,m.task_id)) as can_read_task) scope;
$$;

create function private.list_field_chat_room_messages(
  p_team_id uuid,p_event_id uuid,p_room_id uuid,p_after bigint,p_before bigint
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_messages jsonb;
begin
  if not private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,v_actor) then
    raise exception 'The activity chat is unavailable.' using errcode='42501';
  end if;
  if p_after is not null and p_before is not null then
    raise exception 'Choose one chat cursor.' using errcode='22023';
  end if;
  if p_after is not null then
    select coalesce(jsonb_agg(private.field_chat_message_json(m,v_actor) order by m.sequence),'[]'::jsonb)
    into v_messages from (
      select * from public.field_chat_messages
      where team_id=p_team_id and event_id=p_event_id and room_id=p_room_id and sequence>p_after
      order by sequence limit 50
    ) m;
  else
    select coalesce(jsonb_agg(private.field_chat_message_json(m,v_actor) order by m.sequence),'[]'::jsonb)
    into v_messages from (
      select * from public.field_chat_messages
      where team_id=p_team_id and event_id=p_event_id and room_id=p_room_id and (p_before is null or sequence<p_before)
      order by sequence desc limit 50
    ) m;
  end if;
  return v_messages;
end;
$$;

create function private.send_field_chat_room_message(
  p_team_id uuid,p_event_id uuid,p_room_id uuid,p_operation_id uuid,p_expected_user uuid,p_kind text,p_body text,
  p_task_id uuid,p_images text[],p_mention_users uuid[],p_mention_all boolean,p_mention_venue_id uuid
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_body text:=btrim(coalesce(p_body,''));
  v_images text[]:=coalesce(p_images,array[]::text[]);
  v_users uuid[]:=coalesce(p_mention_users,array[]::uuid[]);
  v_all boolean:=coalesce(p_mention_all,false) or p_kind='rescue';
  v_hash text;
  v_path text;
  v_name text;
  v_label text;
  v_venue_name text;
  v_labels text[];
  v_room private.field_chat_rooms%rowtype;
  v_existing public.field_chat_messages%rowtype;
begin
  if p_expected_user is distinct from v_actor then
    raise exception 'The signed-in account changed.' using errcode='42501';
  end if;
  if p_operation_id is null or p_team_id is null or p_event_id is null
    or p_kind is null or p_kind not in ('message','rescue') or length(v_body)>3000
    or cardinality(v_images)>3 or cardinality(v_users)>40
    or (v_body='' and p_task_id is null and cardinality(v_images)=0)
    or (p_kind='rescue' and v_body='') then
    raise exception 'Provide a valid message, attachment or task.' using errcode='22023';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor] || v_users);
  if not private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,v_actor) then
    raise exception 'The activity chat is unavailable.' using errcode='42501';
  end if;
  select * into strict v_room from private.field_chat_rooms where (team_id,event_id,id)=(p_team_id,p_event_id,p_room_id);
  v_hash:=encode(sha256(convert_to(jsonb_build_array(p_kind,v_body,p_task_id,v_images,v_users,v_all,p_mention_venue_id)::text,'UTF8')),'hex');
  select * into v_existing from public.field_chat_messages m
    where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if v_existing.room_id<>p_room_id or v_existing.author_id<>v_actor or v_existing.payload_hash<>v_hash then
      raise exception 'The chat operation is already used.' using errcode='23505';
    end if;
    return private.field_chat_message_json(v_existing,v_actor);
  end if;
  if p_task_id is not null then
    select b.normalized_booth_code||' · '||r.item_name into v_label
    from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
    join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,p_task_id)
      and (v_room.kind='main' or m.event_day is not distinct from v_room.event_day)
      and private.can_operate_event_day(p_team_id,p_event_id,v_actor,m.event_day);
    if not found then raise exception 'The task does not belong to this activity.' using errcode='22023'; end if;
  end if;
  if p_mention_venue_id is not null then
    select v.name into v_venue_name from public.venues v
    where (v.team_id,v.id)=(p_team_id,p_mention_venue_id)
      and exists(select 1 from public.halls h join public.event_maps m
        on m.team_id=h.team_id and m.hall_id=h.id
        where h.team_id=p_team_id and h.venue_id=v.id and m.event_id=p_event_id
          and (v_room.kind='main' or m.event_day is not distinct from v_room.event_day));
    if not found then raise exception 'The venue does not belong to this activity.' using errcode='22023'; end if;
  end if;
  if cardinality(v_images)<>(select count(distinct u.path) from unnest(v_images) u(path)) then
    raise exception 'Duplicate or missing attachment.' using errcode='22023';
  end if;
  foreach v_path in array v_images loop
    if not private.field_chat_image_path(v_path)
      or split_part(v_path,'/',1)<>p_team_id::text
      or split_part(v_path,'/',2)<>p_event_id::text
      or split_part(v_path,'/',3)<>v_actor::text
      or not (case when split_part(v_path,'/',6)<>'' then
        split_part(v_path,'/',4)=p_room_id::text and split_part(v_path,'/',5)=p_operation_id::text
        else v_room.kind='main' and split_part(v_path,'/',4)=p_operation_id::text end)
      or not exists(select 1 from storage.objects o where o.bucket_id='stallrun-field-chat' and o.name=v_path and o.owner_id=v_actor::text) then
      raise exception 'The image upload is unavailable.' using errcode='22023';
    end if;
  end loop;
  if exists(select 1 from unnest(v_users) u(id)
    where not private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,u.id)) then
    raise exception 'A mentioned member is unavailable.' using errcode='22023';
  end if;
  select display_name into strict v_name from public.team_members where (team_id,user_id)=(p_team_id,v_actor);
  select coalesce(array_agg(tm.display_name order by tm.user_id),array[]::text[]) into v_labels
    from public.team_members tm where tm.team_id=p_team_id and tm.user_id=any(v_users);
  if v_all then v_labels:=array_prepend('全体成员',v_labels); end if;
  if v_venue_name is not null then v_labels:=array_append(v_labels,v_venue_name); end if;
  insert into public.field_chat_messages (
    team_id,event_id,room_id,id,author_id,author_name,kind,body,task_id,task_label,image_paths,mention_labels,mention_venue_id,payload_hash
  ) values (p_team_id,p_event_id,p_room_id,p_operation_id,v_actor,v_name,p_kind,v_body,p_task_id,v_label,v_images,v_labels,p_mention_venue_id,v_hash)
  returning * into v_existing;
  insert into private.field_chat_mentions(team_id,event_id,message_id,user_id)
    select p_team_id,p_event_id,p_operation_id,m.user_id
    from public.team_members m
    where m.team_id=p_team_id and m.status='active' and m.user_id<>v_actor
      and private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,m.user_id)
      and (v_all or m.user_id=any(v_users) or private.field_chat_venue_marked(p_team_id,p_event_id,p_room_id,p_mention_venue_id,m.user_id));
  return private.field_chat_message_json(v_existing,v_actor);
end;
$$;

create function private.list_field_chat_rooms(p_team_id uuid,p_event_id uuid,p_event_day date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_manage boolean:=private.can_manage_event(p_team_id,p_event_id);
begin
  if not private.can_operate_event_day(p_team_id,p_event_id,v_actor,p_event_day)
    or not exists(select 1 from private.field_chat_rooms room
      where (room.team_id,room.event_id,room.kind)=(p_team_id,p_event_id,'day')
        and room.event_day is not distinct from p_event_day
        and private.can_access_field_chat_room(p_team_id,p_event_id,room.id,v_actor)) then
    raise exception 'This activity day chat is unavailable.' using errcode='42501';
  end if;
  return jsonb_build_object(
    'rooms',(select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'kind',r.kind,
      'eventDay',r.event_day,'venueId',r.venue_id,'label',case r.kind
        when 'main' then '主聊天室' when 'day' then '当天聊天室' else v.name end
      ) order by case r.kind when 'day' then 0 when 'venue' then 1 else 2 end,v.name,r.id),'[]'::jsonb)
      from private.field_chat_rooms r left join public.venues v on (v.team_id,v.id)=(r.team_id,r.venue_id)
      where (r.team_id,r.event_id)=(p_team_id,p_event_id)
        and (r.kind='main' or r.event_day is not distinct from p_event_day)
        and private.can_access_field_chat_room(p_team_id,p_event_id,r.id,v_actor)),
    'canManage',v_manage,
    'venueOptions',case when v_manage and p_event_day is not null then
      (select coalesce(jsonb_agg(jsonb_build_object('id',v.id,'name',v.name) order by v.name,v.id),'[]'::jsonb)
      from public.venues v where v.team_id=p_team_id and private.field_chat_venue_in_day(p_team_id,p_event_id,p_event_day,v.id))
      else '[]'::jsonb end
  );
end;
$$;

create function private.list_field_chat_room_members(p_team_id uuid,p_event_id uuid,p_room_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_actor uuid:=private.member_actor();
begin
  if not private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,v_actor) then
    raise exception 'The activity chat is unavailable.' using errcode='42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('userId',tm.user_id,'displayName',tm.display_name)
    order by tm.display_name,tm.user_id),'[]'::jsonb)
    from public.team_members tm where tm.team_id=p_team_id and tm.status='active'
      and private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,tm.user_id));
end;
$$;

create function private.create_field_chat_venue_room(p_team_id uuid,p_event_id uuid,p_event_day date,p_venue_id uuid,p_expected_user_id uuid)
returns uuid language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_room uuid;
begin
  if v_actor is distinct from p_expected_user_id then
    raise exception 'The signed-in account changed.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'Only activity managers can create venue chat rooms.' using errcode='42501';
  end if;
  if p_event_day is null or not private.field_chat_venue_in_day(p_team_id,p_event_id,p_event_day,p_venue_id) then
    raise exception 'Choose a venue configured for this activity day.' using errcode='22023';
  end if;
  insert into private.field_chat_rooms(team_id,event_id,kind,event_day,venue_id)
    values (p_team_id,p_event_id,'venue',p_event_day,p_venue_id) on conflict do nothing;
  select r.id into strict v_room from private.field_chat_rooms r
    where (r.team_id,r.event_id,r.kind,r.event_day,r.venue_id)=(p_team_id,p_event_id,'venue',p_event_day,p_venue_id);
  return v_room;
end;
$$;

create function private.list_field_chat_main_grants(p_team_id uuid,p_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform private.member_actor();
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'Only activity managers can see main chat access.' using errcode='42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('userId',m.user_id,'displayName',m.display_name,'granted',g.user_id is not null)
    order by m.display_name,m.user_id),'[]'::jsonb)
    from public.team_members m left join private.field_chat_main_grants g
      on (g.team_id,g.event_id,g.user_id)=(m.team_id,p_event_id,m.user_id)
    where m.team_id=p_team_id and m.status='active'
      and not private.has_full_event_access(p_team_id,p_event_id,m.user_id)
      and private.has_day_event_access(p_team_id,p_event_id,m.user_id));
end;
$$;

create function private.set_field_chat_main_grant(p_team_id uuid,p_event_id uuid,p_user_id uuid,p_granted boolean,p_expected_user_id uuid)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_actor uuid:=private.member_actor();
begin
  if v_actor is distinct from p_expected_user_id then
    raise exception 'The signed-in account changed.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor,p_user_id]);
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'Only activity managers can edit main chat access.' using errcode='42501';
  end if;
  if p_user_id is null or p_granted is null or (p_granted and
    (private.has_full_event_access(p_team_id,p_event_id,p_user_id) or not private.has_day_event_access(p_team_id,p_event_id,p_user_id))) then
    raise exception 'Choose an active day-only member.' using errcode='22023';
  end if;
  if p_granted then
    insert into private.field_chat_main_grants(team_id,event_id,user_id)
      values (p_team_id,p_event_id,p_user_id) on conflict do nothing;
  else
    delete from private.field_chat_main_grants g where (g.team_id,g.event_id,g.user_id)=(p_team_id,p_event_id,p_user_id);
  end if;
  return private.list_field_chat_main_grants(p_team_id,p_event_id);
end;
$$;

-- Legacy clients and stored references keep using the activity main room.
create or replace function private.list_field_chat(
  p_team_id uuid,p_event_id uuid,p_after bigint,p_before bigint
) returns jsonb language sql stable security definer set search_path='' as $$
  select private.list_field_chat_room_messages(p_team_id,p_event_id,
    (select id from private.field_chat_rooms where (team_id,event_id,kind)=(p_team_id,p_event_id,'main')),p_after,p_before)
$$;
create or replace function private.send_field_chat_message(
  p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_expected_user uuid,p_kind text,p_body text,
  p_task_id uuid,p_images text[],p_mention_users uuid[],p_mention_all boolean,p_mention_venue_id uuid
) returns jsonb language sql volatile security definer set search_path='' as $$
  select private.send_field_chat_room_message(p_team_id,p_event_id,
    (select id from private.field_chat_rooms where (team_id,event_id,kind)=(p_team_id,p_event_id,'main')),
    p_operation_id,p_expected_user,p_kind,p_body,p_task_id,p_images,p_mention_users,p_mention_all,p_mention_venue_id)
$$;

create function public.list_field_chat_rooms(p_team_id uuid,p_event_id uuid,p_event_day date)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_chat_rooms(p_team_id,p_event_id,p_event_day)
$$;
create function public.list_field_chat_room_messages(p_team_id uuid,p_event_id uuid,p_room_id uuid,p_after bigint default null,p_before bigint default null)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_chat_room_messages(p_team_id,p_event_id,p_room_id,p_after,p_before)
$$;
create function public.send_field_chat_room_message(p_team_id uuid,p_event_id uuid,p_room_id uuid,p_operation_id uuid,p_expected_user uuid,p_kind text,p_body text,p_task_id uuid,p_images text[],p_mention_users uuid[],p_mention_all boolean,p_mention_venue_id uuid)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.send_field_chat_room_message(p_team_id,p_event_id,p_room_id,p_operation_id,p_expected_user,p_kind,p_body,p_task_id,p_images,p_mention_users,p_mention_all,p_mention_venue_id)
$$;
create function public.list_field_chat_room_members(p_team_id uuid,p_event_id uuid,p_room_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_chat_room_members(p_team_id,p_event_id,p_room_id)
$$;
create function public.create_field_chat_venue_room(p_team_id uuid,p_event_id uuid,p_event_day date,p_venue_id uuid,p_expected_user_id uuid)
returns uuid language sql volatile security invoker set search_path='' as $$
  select private.create_field_chat_venue_room(p_team_id,p_event_id,p_event_day,p_venue_id,p_expected_user_id)
$$;
create function public.list_field_chat_main_grants(p_team_id uuid,p_event_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_chat_main_grants(p_team_id,p_event_id)
$$;
create function public.set_field_chat_main_grant(p_team_id uuid,p_event_id uuid,p_user_id uuid,p_granted boolean,p_expected_user_id uuid)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.set_field_chat_main_grant(p_team_id,p_event_id,p_user_id,p_granted,p_expected_user_id)
$$;

revoke all on function
  private.clear_inactive_field_chat_main_grant(),
  private.create_default_field_chat_rooms(),
  private.restore_undated_field_chat_room(),
  private.can_access_field_chat_room(uuid,uuid,uuid,uuid),
  private.field_chat_venue_marked(uuid,uuid,uuid,uuid,uuid),
  private.field_chat_venue_in_day(uuid,uuid,date,uuid),
  private.list_field_chat_rooms(uuid,uuid,date),
  public.list_field_chat_rooms(uuid,uuid,date),
  private.list_field_chat_room_messages(uuid,uuid,uuid,bigint,bigint),
  public.list_field_chat_room_messages(uuid,uuid,uuid,bigint,bigint),
  private.send_field_chat_room_message(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid),
  public.send_field_chat_room_message(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid),
  private.list_field_chat_room_members(uuid,uuid,uuid),
  public.list_field_chat_room_members(uuid,uuid,uuid),
  private.create_field_chat_venue_room(uuid,uuid,date,uuid,uuid),
  public.create_field_chat_venue_room(uuid,uuid,date,uuid,uuid),
  private.list_field_chat_main_grants(uuid,uuid),
  public.list_field_chat_main_grants(uuid,uuid),
  private.set_field_chat_main_grant(uuid,uuid,uuid,boolean,uuid),
  public.set_field_chat_main_grant(uuid,uuid,uuid,boolean,uuid),
  private.can_read_field_chat_room(uuid,uuid,uuid)
from public,anon,authenticated;
grant execute on function
  private.list_field_chat_rooms(uuid,uuid,date),
  public.list_field_chat_rooms(uuid,uuid,date),
  private.list_field_chat_room_messages(uuid,uuid,uuid,bigint,bigint),
  public.list_field_chat_room_messages(uuid,uuid,uuid,bigint,bigint),
  private.send_field_chat_room_message(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid),
  public.send_field_chat_room_message(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid),
  private.list_field_chat_room_members(uuid,uuid,uuid),
  public.list_field_chat_room_members(uuid,uuid,uuid),
  private.create_field_chat_venue_room(uuid,uuid,date,uuid,uuid),
  public.create_field_chat_venue_room(uuid,uuid,date,uuid,uuid),
  private.list_field_chat_main_grants(uuid,uuid),
  public.list_field_chat_main_grants(uuid,uuid),
  private.set_field_chat_main_grant(uuid,uuid,uuid,boolean,uuid),
  public.set_field_chat_main_grant(uuid,uuid,uuid,boolean,uuid),
  private.can_read_field_chat_room(uuid,uuid,uuid)
to authenticated;

create or replace function private.field_push_candidates(
  p_subscription_id uuid default null,p_kind text default null,p_team_id uuid default null,
  p_event_id uuid default null,p_subject_id uuid default null
) returns table (
  subscription_id uuid,kind text,team_id uuid,event_id uuid,subject_id uuid,occurrence text,
  map_id uuid,task_id uuid,title text,body text,due_at timestamptz
) language sql stable security invoker set search_path='' as $$
  select * from private.field_deferral_push_candidates(p_subscription_id,p_kind,p_team_id,p_event_id,p_subject_id)
  union all
  select s.id,'chat'::text,m.team_id,m.event_id,m.id,''::text,
    target_map.id,r.id,
    case when m.kind='rescue' then 'StallRun · 活动救援呼叫' else 'StallRun · 聊天提及' end,
    case when m.kind='rescue' then '有人在活动聊天发出了救援呼叫。' else '你在活动聊天中被提及。' end,
    m.created_at
  from public.events e
  join private.field_chat_rooms r on (r.team_id,r.event_id)=(e.team_id,e.id)
  join lateral (
    select recent.* from public.field_chat_messages recent
    where (recent.team_id,recent.event_id,recent.room_id)=(r.team_id,r.event_id,r.id)
      and (p_subject_id is null or recent.id=p_subject_id)
    order by recent.sequence desc limit 50
  ) m on true
  join private.field_push_subscriptions s on s.enrolled_at<=m.created_at and s.user_id<>m.author_id
  left join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(m.team_id,m.event_id,m.task_id)
  left join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
  join lateral (
    select em.id from public.event_maps em join public.halls h on (h.team_id,h.id)=(em.team_id,em.hall_id)
    where (em.team_id,em.event_id)=(e.team_id,e.id)
      and (r.kind='main' or em.event_day is not distinct from r.event_day)
      and private.can_operate_event_day(e.team_id,e.id,s.user_id,em.event_day)
    order by (em.id is not distinct from b.event_map_id) desc,
      (h.venue_id is not distinct from r.venue_id) desc,em.created_at,em.id limit 1
  ) target_map on true
  where (p_kind is null or p_kind='chat') and (p_subscription_id is null or s.id=p_subscription_id)
    and (p_team_id is null or e.team_id=p_team_id) and (p_event_id is null or e.id=p_event_id)
    and e.status not in ('closed','archived')
    and private.can_access_field_chat_room(r.team_id,r.event_id,r.id,s.user_id)
    and (exists(select 1 from private.field_chat_mentions n
      where (n.team_id,n.event_id,n.message_id,n.user_id)=(m.team_id,m.event_id,m.id,s.user_id))
      or private.field_chat_venue_marked(m.team_id,m.event_id,m.room_id,m.mention_venue_id,s.user_id));
$$;

-- Activity-day ledger review. Purchase observations and historical settlement snapshots stay immutable.

create table private.field_reconciliation_entries (
  team_id uuid not null,
  event_id uuid not null,
  revision bigint not null check (revision > 0),
  previous_revision bigint,
  task_id uuid not null,
  source_request_id uuid not null,
  purchase_record_id uuid not null,
  action text not null check (action in ('propose','confirm')),
  quantity integer not null check (quantity between 0 and 1000000),
  unit_price_minor bigint check (unit_price_minor between 0 and 9007199254740991),
  amount_minor bigint generated always as (case when quantity=0 then 0
    when unit_price_minor is null then null else quantity::bigint * unit_price_minor end) stored
    check (amount_minor between 0 and 9007199254740991),
  result_status text not null check (result_status in ('purchased','partial','unavailable','cancelled')),
  note text not null check (length(note)<=2000),
  actor_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (team_id,event_id,revision),
  foreign key (team_id,event_id,previous_revision) references private.field_reconciliation_entries(team_id,event_id,revision),
  foreign key (team_id,event_id,task_id,source_request_id) references public.booth_tasks(team_id,event_id,id,source_request_id),
  foreign key (team_id,event_id,purchase_record_id,source_request_id) references public.purchase_records(team_id,event_id,id,source_request_id),
  foreign key (team_id,actor_id) references public.team_members(team_id,user_id),
  check (previous_revision is null or previous_revision<revision),
  check ((result_status in ('unavailable','cancelled') and quantity=0)
    or (result_status in ('purchased','partial') and quantity>0))
);
create index field_reconciliation_latest on private.field_reconciliation_entries
  (team_id,event_id,task_id,purchase_record_id,revision desc);
create index field_reconciliation_confirmed on private.field_reconciliation_entries
  (team_id,event_id,task_id,purchase_record_id,revision desc) where action='confirm';
alter table private.field_reconciliation_entries enable row level security;
revoke all on private.field_reconciliation_entries from public,anon,authenticated;
create trigger field_reconciliation_immutable before update or delete on private.field_reconciliation_entries
  for each row execute function private.reject_mutation();

create function private.field_reconciliation_report(p_team_id uuid,p_event_id uuid,p_event_day date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_event public.events%rowtype;
  v_full boolean := private.has_full_event_access(p_team_id,p_event_id,v_user);
  v_lines jsonb;
begin
  if (v_full is not true and private.has_day_event_access(p_team_id,p_event_id,v_user) is not true)
    or (p_event_day is not null and private.can_operate_event_day(p_team_id,p_event_id,v_user,p_event_day) is not true) then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;
  select * into strict v_event from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);

  with day_numbers as materialized (
    select d.day,row_number() over (order by d.day)::integer as day_number,
      v_full or private.can_operate_event_day(p_team_id,p_event_id,v_user,d.day) as can_read
      from public.event_days d where (d.team_id,d.event_id)=(p_team_id,p_event_id)
  ), ledger_lines as (
    select r.id,t.id task_id,b.id booth_id,m.event_day,d.day_number,v.name venue,h.name hall,
      coalesce(b.normalized_booth_code,r.requested_booth_code) booth_code,
      r.item_name,r.unit_label,r.quantity_requested,r.max_unit_price_minor,
      case when r.quantity_requested=0 then 0 else r.quantity_requested::numeric*r.max_unit_price_minor end planned,
      c.display_name customer_name,c.customer_ref,c.source_system,p.id purchase_id,head.revision review_revision,
      coalesce(root.recorded_by,p.recorded_by) buyer_id,buyer.display_name buyer_name,
      coalesce(root.recorded_at,p.recorded_at) bought_at,
      confirmed.actor_id recorder_id,recorder.display_name recorder_name,confirmed.created_at reconciled_at,
      coalesce(confirmed.quantity,p.quantity) quantity,
      case when confirmed.revision is not null then confirmed.unit_price_minor else p.unit_price_minor end unit_price,
      case when confirmed.revision is not null then confirmed.amount_minor else p.amount_minor end actual,
      coalesce(confirmed.result_status,p.result_status) result_status,coalesce(confirmed.note,p.note) note,
      case when head.action='propose' then jsonb_build_object(
        'quantity',head.quantity,'unitPriceMinor',head.unit_price_minor,'amountMinor',head.amount_minor::text,
        'resultStatus',head.result_status,'note',head.note,'actorName',proposer.display_name,
        'proposedAt',head.created_at) end proposal
    from public.source_requests r
    left join public.booth_tasks t on (t.team_id,t.event_id,t.source_request_id)=(r.team_id,r.event_id,r.id)
    left join public.event_booths b on (b.team_id,b.event_id,b.id)=(r.team_id,r.event_id,r.event_booth_id)
    left join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    left join day_numbers d on d.day=m.event_day
    left join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
    left join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    left join private.demand_customers c on (c.team_id,c.id)=(r.team_id,r.customer_id)
    left join private.field_latest_purchases(p_team_id,p_event_id) p on p.task_id=t.id
    left join public.purchase_records root on (root.team_id,root.event_id,root.source_request_id)=(r.team_id,r.event_id,r.id)
      and root.supersedes_record_id is null
    left join public.team_members buyer on (buyer.team_id,buyer.user_id)=(r.team_id,coalesce(root.recorded_by,p.recorded_by))
    left join lateral (
      select x.* from private.field_reconciliation_entries x
      where (x.team_id,x.event_id,x.task_id,x.purchase_record_id)=(r.team_id,r.event_id,t.id,p.id)
      order by x.revision desc limit 1
    ) head on true
    left join lateral (
      select x.* from private.field_reconciliation_entries x
      where (x.team_id,x.event_id,x.task_id,x.purchase_record_id)=(r.team_id,r.event_id,t.id,p.id)
        and x.action='confirm'
      order by x.revision desc limit 1
    ) confirmed on true
    left join public.team_members recorder on (recorder.team_id,recorder.user_id)=(r.team_id,confirmed.actor_id)
    left join public.team_members proposer on (proposer.team_id,proposer.user_id)=(r.team_id,head.actor_id)
    where (r.team_id,r.event_id)=(p_team_id,p_event_id)
      and (p_event_day is null or m.event_day=p_event_day)
      and (v_full or d.can_read)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'requestId',l.id,'taskId',l.task_id,'boothId',l.booth_id,'boothCode',l.booth_code,
    'eventDay',l.event_day,'dayNumber',l.day_number,'venueName',l.venue,'hallName',l.hall,
    'itemName',l.item_name,'unitLabel',l.unit_label,'quantityRequested',l.quantity_requested,
    'referencePriceMinor',l.max_unit_price_minor,'plannedMinor',l.planned::text,
    'actualMinor',l.actual::text,'correctionMinor',(l.actual-l.planned)::text,
    'quantity',l.quantity,'unitPriceMinor',l.unit_price,'resultStatus',l.result_status,'note',l.note,
    'customerName',l.customer_name,'customerRef',l.customer_ref,'customerSource',l.source_system,
    'purchaseId',l.purchase_id,'buyerId',l.buyer_id,'buyerName',l.buyer_name,'boughtAt',l.bought_at,
    'recorderId',l.recorder_id,'recorderName',l.recorder_name,'reconciledAt',l.reconciled_at,
    'reviewRevision',l.review_revision::text,'proposal',l.proposal
  ) order by l.event_day,l.venue,l.hall,l.booth_code,l.booth_id,l.item_name,l.id),'[]'::jsonb)
  into v_lines from ledger_lines l;
  return jsonb_build_object('eventName',v_event.name,'revision',v_event.last_revision::text,'lines',v_lines);
end;
$$;

create function private.field_reconciliation_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_action text := p_command->>'type';
  v_command_type text;
  v_hash text;
  v_existing public.operation_receipts%rowtype;
  v_task public.booth_tasks%rowtype;
  v_purchase public.purchase_records%rowtype;
  v_head private.field_reconciliation_entries%rowtype;
  v_event_day date;
  v_requested integer;
  v_quantity integer;
  v_price bigint;
  v_status text;
  v_note text;
  v_revision bigint;
  v_response jsonb;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object'
    or v_action is null or v_action not in ('propose','confirm')
    or jsonb_typeof(p_command->'taskId') is distinct from 'string'
    or jsonb_typeof(p_command->'purchaseId') is distinct from 'string'
    or not (p_command ? 'reviewRevision') or jsonb_typeof(p_command->'reviewRevision') not in ('string','null')
    or coalesce(p_command->>'reviewRevision','1') !~ '^[1-9][0-9]{0,18}$' then
    raise exception 'Invalid reconciliation operation.' using errcode='22023';
  end if;
  if private.has_full_event_access(p_team_id,p_event_id,v_user) is not true
    and private.has_day_event_access(p_team_id,p_event_id,v_user) is not true then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  select t.* into v_task from public.booth_tasks t
    where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,(p_command->>'taskId')::uuid);
  v_event_day := private.event_booth_day(p_team_id,p_event_id,v_task.event_booth_id);
  if v_task.id is null or private.can_operate_event_day(p_team_id,p_event_id,v_user,v_event_day) is not true then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;

  v_command_type := 'field_reconciliation_'||v_action;
  v_hash := encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  select * into v_existing from public.operation_receipts r
    where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if (v_existing.actor_id,v_existing.command_type,v_existing.payload_hash)<>(v_user,v_command_type,v_hash) then
      raise exception 'This operation identifier has already been used.' using errcode='23505';
    end if;
    return v_existing.response;
  end if;

  select p.* into v_purchase from private.field_latest_purchases(p_team_id,p_event_id) p where p.task_id=v_task.id;
  if v_purchase.id is distinct from (p_command->>'purchaseId')::uuid then
    raise exception 'The purchase record changed. Review the latest ledger line.' using errcode='40001';
  end if;
  select x.* into v_head from private.field_reconciliation_entries x
    where (x.team_id,x.event_id,x.task_id,x.purchase_record_id)=(p_team_id,p_event_id,v_task.id,v_purchase.id)
    order by x.revision desc limit 1;
  if v_head.revision::text is distinct from p_command->>'reviewRevision'
    or (v_action='confirm' and v_head.action='confirm') then
    raise exception 'The reconciliation changed. Review the latest ledger line.' using errcode='40001';
  end if;

  if v_action='propose' then
    v_quantity := private.field_integer(p_command->'quantity',0,1000000);
    if not (p_command ? 'unitPriceMinor') or jsonb_typeof(p_command->'cancelled') is distinct from 'boolean' then
      raise exception 'Provide the unit price or an explicit null and the cancellation state.' using errcode='22023';
    end if;
    if p_command->'unitPriceMinor'<>'null'::jsonb then
      v_price := private.field_integer(p_command->'unitPriceMinor',0,9007199254740991);
      if v_price::numeric*v_quantity>9007199254740991 then
        raise exception 'Purchase amount is outside the accepted range.' using errcode='22023';
      end if;
    end if;
    select r.quantity_requested into strict v_requested from public.source_requests r
      where (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,v_task.source_request_id);
    v_status := case when v_quantity=0 then case when (p_command->>'cancelled')::boolean then 'cancelled' else 'unavailable' end
      when v_quantity<v_requested then 'partial' else 'purchased' end;
    v_note := private.demand_text(p_command->'note',0,2000,'reconciliation note');
  elsif v_head.action='propose' then
    v_quantity := v_head.quantity;
    v_price := v_head.unit_price_minor;
    v_status := v_head.result_status;
    v_note := v_head.note;
  else
    v_quantity := v_purchase.quantity;
    v_price := v_purchase.unit_price_minor;
    v_status := v_purchase.result_status;
    v_note := v_purchase.note;
  end if;

  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(p_team_id,p_event_id,p_operation_id,v_command_type,jsonb_build_array(jsonb_build_object(
      'entity','field_reconciliation','entityId',v_task.id,'eventDay',v_event_day,'action','upsert')))
    returning revision into v_revision;
  insert into private.field_reconciliation_entries(team_id,event_id,revision,previous_revision,task_id,source_request_id,
    purchase_record_id,action,quantity,unit_price_minor,result_status,note,actor_id)
    values(p_team_id,p_event_id,v_revision,v_head.revision,v_task.id,v_task.source_request_id,
      v_purchase.id,v_action,v_quantity,v_price,v_status,v_note,v_user);
  v_response := jsonb_build_object('revision',v_revision::text,'taskId',v_task.id);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,v_user,v_command_type,v_hash,'accepted',v_revision,v_response);
  return v_response;
end;
$$;

create function public.field_reconciliation_report(p_team_id uuid,p_event_id uuid,p_event_day date default null)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.field_reconciliation_report(p_team_id,p_event_id,p_event_day);
$$;

create function public.field_reconciliation_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.field_reconciliation_command(p_team_id,p_event_id,p_operation_id,p_command);
$$;

revoke all on function private.field_reconciliation_report(uuid,uuid,date),public.field_reconciliation_report(uuid,uuid,date),
  private.field_reconciliation_command(uuid,uuid,uuid,jsonb),public.field_reconciliation_command(uuid,uuid,uuid,jsonb)
  from public,anon,authenticated;
grant execute on function private.field_reconciliation_report(uuid,uuid,date),public.field_reconciliation_report(uuid,uuid,date),
  private.field_reconciliation_command(uuid,uuid,uuid,jsonb),public.field_reconciliation_command(uuid,uuid,uuid,jsonb)
  to authenticated;
notify pgrst,'reload schema';

-- A published activity-day map can adopt another pinned revision of the same hall.
-- Keep live map and booth identities while recording the previous exact publication.

create table private.event_map_replacements (
  team_id uuid not null,
  event_id uuid not null,
  map_id uuid not null,
  previous_version_id uuid not null,
  replacement_version_id uuid not null,
  source_template_id uuid not null,
  source_template_revision integer not null,
  previous_map jsonb not null,
  previous_booths jsonb not null,
  replaced_by uuid not null,
  replaced_at timestamptz not null default clock_timestamp(),
  transaction_id bigint not null default txid_current(),
  primary key (team_id,event_id,map_id,previous_version_id),
  foreign key (team_id,event_id,map_id) references public.event_maps(team_id,event_id,id),
  foreign key (team_id,previous_version_id) references public.template_versions(team_id,id),
  foreign key (team_id,replacement_version_id) references public.template_versions(team_id,id),
  foreign key (team_id,event_id,source_template_id,source_template_revision)
    references private.activity_map_templates(team_id,event_id,template_id,template_revision),
  foreign key (team_id,replaced_by) references public.team_members(team_id,user_id)
);
alter table private.event_map_replacements enable row level security;
revoke all on private.event_map_replacements from public,anon,authenticated;
create trigger event_map_replacements_immutable before update or delete on private.event_map_replacements
  for each row execute function private.reject_mutation();

-- Two codes can exchange cells. Validate the final projection instead of the
-- intermediate order in which PostgreSQL updates its rows.
alter table public.event_booths
  drop constraint event_booths_team_id_event_id_event_map_id_normalized_booth_key,
  drop constraint event_booths_team_id_event_id_event_map_id_cell_key_unit_su_key,
  add constraint event_booths_map_code_key unique (team_id,event_id,event_map_id,normalized_booth_code) deferrable,
  add constraint event_booths_map_cell_suffix_key unique (team_id,event_id,event_map_id,cell_key,unit_suffix) deferrable;

create or replace function private.guard_event_map_calendar() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if tg_op='UPDATE' then
    if old.event_day is null and new.event_day is not null
      and (to_jsonb(new)-'event_day')=(to_jsonb(old)-'event_day')
      and new.event_day=(select min(d.day) from public.event_days d where (d.team_id,d.event_id)=(old.team_id,old.event_id)) then
      return new;
    end if;
    if (to_jsonb(new)-array['template_version_id','name','template_snapshot','template_content_hash'])
        =(to_jsonb(old)-array['template_version_id','name','template_snapshot','template_content_hash'])
      and exists (select 1 from private.event_map_replacements r
        where (r.team_id,r.event_id,r.map_id,r.previous_version_id,r.replacement_version_id)
          =(old.team_id,old.event_id,old.id,old.template_version_id,new.template_version_id)
          and r.transaction_id=txid_current()
          and r.replacement_version_id::text=current_setting('stallrun.map_replacement',true)) then
      return new;
    end if;
  end if;
  raise exception 'Immutable row in %.',tg_table_name using errcode='55000';
end;
$$;

create function private.guard_event_booth_replacement() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if exists (select 1 from private.event_map_replacements r join public.event_maps m
      on (m.team_id,m.event_id,m.id,m.template_version_id)=(r.team_id,r.event_id,r.map_id,r.replacement_version_id)
      where (r.team_id,r.event_id,r.map_id)=(old.team_id,old.event_id,old.event_map_id) and r.transaction_id=txid_current()
        and r.replacement_version_id::text=current_setting('stallrun.map_replacement',true)) then
    if tg_op='DELETE' then return old; end if;
    if (new.id,new.team_id,new.event_id,new.event_map_id)=(old.id,old.team_id,old.event_id,old.event_map_id) then return new; end if;
  end if;
  raise exception 'Immutable row in %.',tg_table_name using errcode='55000';
end;
$$;
drop trigger event_booth_immutable on public.event_booths;
create trigger event_booth_immutable before update or delete on public.event_booths
  for each row execute function private.guard_event_booth_replacement();
drop trigger event_booth_snapshot on public.event_booths;
create trigger event_booth_snapshot before insert or update on public.event_booths
  for each row execute function private.validate_booth_snapshot();
create trigger event_map_replace_copy before update of template_version_id on public.event_maps
  for each row when (new.template_version_id is distinct from old.template_version_id) execute function private.copy_map_snapshot();

create function private.event_map_replacement_source(p_map public.event_maps,p_template_id uuid,p_template_revision integer)
returns private.map_draft_versions
language plpgsql stable security invoker set search_path='' as $$
declare v_source private.map_draft_versions%rowtype;
begin
  select v.* into v_source from private.activity_map_templates p join private.map_draft_versions v
    on (v.team_id,v.draft_id,v.revision)=(p.team_id,p.template_id,p.template_revision)
    where (p.team_id,p.event_id,p.template_id,p.template_revision)
      =(p_map.team_id,p_map.event_id,p_template_id,p_template_revision)
      and v.hall_id=p_map.hall_id;
  if not found then raise exception 'Choose a pinned template revision for this hall.' using errcode='23503'; end if;
  return v_source;
end;
$$;

create function private.event_map_replacement_plan(p_map public.event_maps,p_units jsonb,p_rules jsonb)
returns jsonb language sql stable security invoker set search_path='' as $$
  with new_codes as (
    select u->>'code' as code from jsonb_array_elements(p_units) u
  ), old_booths as (
    select b.id,b.normalized_booth_code as old_code,
      count(s.id)>0 or exists(select 1 from private.demand_booth_details d
        where (d.team_id,d.event_id,d.event_booth_id)=(b.team_id,b.event_id,b.id))
        or exists(select 1 from private.demand_booth_customer_notes d
        where (d.team_id,d.event_id,d.event_booth_id)=(b.team_id,b.event_id,b.id)) as required,
      case when count(s.id)=0 then b.normalized_booth_code
        when count(distinct c.code)=1 and count(c.code)=count(s.id) then min(c.code) end as proposed_code
    from public.event_booths b left join public.source_requests s
      on (s.team_id,s.event_id,s.event_booth_id)=(b.team_id,b.event_id,b.id)
    left join new_codes c on c.code=private.demand_booth_code(s.requested_booth_code,p_rules)
    where (b.team_id,b.event_id,b.event_map_id)=(p_map.team_id,p_map.event_id,p_map.id)
    group by b.id
  ), required as (
    select b.*,count(*) over(partition by b.proposed_code) as proposals
    from old_booths b where b.required
  ), bindings as (
    select r.id,r.proposed_code as code from required r join new_codes c on c.code=r.proposed_code
    where r.proposals=1
    union all
    select b.id,b.old_code from old_booths b join new_codes c on c.code=b.old_code
    where not b.required and not exists(select 1 from required r where r.proposed_code=b.old_code)
  )
  select jsonb_build_object(
    'blocked',coalesce((select jsonb_agg(r.old_code order by r.old_code) from required r
      where not exists(select 1 from bindings b where b.id=r.id)),'[]'::jsonb),
    'matched_count',(select count(*) from required r join bindings b on b.id=r.id),
    'booth_count',jsonb_array_length(p_units),
    'bindings',coalesce((select jsonb_object_agg(b.code,b.id) from bindings b),'{}'::jsonb));
$$;

create function private.preview_event_map_replacement(
  p_team_id uuid,p_event_id uuid,p_map_id uuid,p_template_id uuid,p_template_revision integer
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_map public.event_maps%rowtype;
  v_source private.map_draft_versions%rowtype;
  v_plan jsonb;
begin
  perform private.member_actor();
  if p_event_id is null or not private.map_asset_capability(p_team_id,p_event_id,'write') then
    raise exception 'An active activity manager is required.' using errcode='42501';
  end if;
  select * into v_map from public.event_maps m where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,p_map_id);
  if not found then raise exception 'The published map is unavailable.' using errcode='23503'; end if;
  v_source := private.event_map_replacement_source(v_map,p_template_id,p_template_revision);
  v_plan := private.event_map_replacement_plan(v_map,
    private.derive_event_map_units(v_source.file->'cells',v_source.file->'numbering'),v_source.file->'numbering');
  return (v_plan-'bindings') || jsonb_build_object('template_version_id',v_map.template_version_id);
end;
$$;

create function private.replace_event_map(
  p_team_id uuid,p_event_id uuid,p_map_id uuid,p_expected_version_id uuid,
  p_template_id uuid,p_template_revision integer,p_operation_id uuid
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid;
  v_command constant text := 'replace_event_map';
  v_receipt public.operation_receipts%rowtype;
  v_map public.event_maps%rowtype;
  v_version public.template_versions%rowtype;
  v_source private.map_draft_versions%rowtype;
  v_name text;
  v_path text;
  v_cells jsonb;
  v_rules jsonb;
  v_groups jsonb;
  v_background jsonb;
  v_units jsonb;
  v_plan jsonb;
  v_payload_hash text;
  v_content_hash text;
  v_version_id uuid;
  v_revision bigint;
  v_result jsonb;
begin
  if p_event_id is null or p_map_id is null or p_expected_version_id is null or p_template_id is null
    or p_template_revision is null or p_operation_id is null then
    raise exception 'The map, expected version, template and operation are required.' using errcode='22023';
  end if;
  v_actor := private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  v_payload_hash := encode(sha256(convert_to(jsonb_build_array(
    p_map_id,p_expected_version_id,p_template_id,p_template_revision)::text,'UTF8')),'hex');
  select * into v_receipt from public.operation_receipts r
    where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if (v_receipt.actor_id,v_receipt.command_type,v_receipt.payload_hash) is distinct from (v_actor,v_command,v_payload_hash) then
      raise exception 'The operation ID was used with different content.' using errcode='22023';
    end if;
    return v_receipt.response;
  end if;
  if not exists (select 1 from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id)
    and e.status in ('draft','prepared','active')) then
    raise exception 'The activity no longer accepts maps.' using errcode='42501';
  end if;
  select * into v_map from public.event_maps m where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,p_map_id) for update;
  if not found then raise exception 'The published map is unavailable.' using errcode='23503'; end if;
  if v_map.template_version_id<>p_expected_version_id then
    raise exception 'The published map changed. Preview again.' using errcode='40001';
  end if;
  v_source := private.event_map_replacement_source(v_map,p_template_id,p_template_revision);
  v_name := btrim(v_source.file->>'name');
  v_cells := v_source.file->'cells';
  v_rules := v_source.file->'numbering';
  v_groups := coalesce(v_source.file->'groups','[]'::jsonb);
  v_background := coalesce(v_source.file->'background','{}'::jsonb);
  v_units := private.derive_event_map_units(v_cells,v_rules);
  perform private.validate_event_map_groups(v_cells,v_groups);
  v_plan := private.event_map_replacement_plan(v_map,v_units,v_rules);
  if v_plan->'blocked'<>'[]'::jsonb then
    raise exception 'Existing requests cannot be uniquely matched to the replacement map.' using errcode='23514';
  end if;
  if v_source.image_hash is not null then
    v_path := p_team_id::text||'/'||p_event_id::text||'/'||p_operation_id::text;
    if not exists (select 1 from storage.objects o where o.bucket_id='stallrun-event-maps' and o.name=v_path
      and o.owner_id=v_actor::text and o.archived_at is null and not coalesce(o.is_delete_marker,false)
      and o.metadata->>'mimetype' in ('image/png','image/jpeg','image/webp')
      and case when jsonb_typeof(o.metadata->'size')='number'
        then (o.metadata->>'size')::numeric between 1 and 8388608 else false end) then
      raise exception 'The map image has not been uploaded.' using errcode='23503';
    end if;
    v_background := v_background||jsonb_build_object('path',v_path);
  end if;
  select * into strict v_version from public.template_versions v where (v.team_id,v.id)=(p_team_id,v_map.template_version_id);
  v_content_hash := encode(sha256(convert_to((jsonb_build_object('schemaVersion',1,'cells',v_cells,
    'units',v_units,'rules',v_rules,'background',v_background)
    || case when v_groups='[]'::jsonb then '{}'::jsonb else jsonb_build_object('groups',v_groups) end)::text,'UTF8')),'hex');
  insert into public.template_versions(team_id,template_id,version,status,cells,units,rules,background,groups,content_hash,published_at)
    values (p_team_id,v_version.template_id,
      (select max(v.version)+1 from public.template_versions v where (v.team_id,v.template_id)=(p_team_id,v_version.template_id)),
      'published',v_cells,v_units,v_rules,v_background,v_groups,v_content_hash,now()) returning id into v_version_id;
  insert into private.event_map_replacements(team_id,event_id,map_id,previous_version_id,replacement_version_id,
      source_template_id,source_template_revision,previous_map,previous_booths,replaced_by)
    select p_team_id,p_event_id,v_map.id,v_map.template_version_id,v_version_id,p_template_id,p_template_revision,
      to_jsonb(v_map),coalesce(jsonb_agg(to_jsonb(b) order by b.normalized_booth_code),'[]'::jsonb),v_actor
    from public.event_booths b where (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,v_map.id);
  perform set_config('stallrun.map_replacement',v_version_id::text,true);
  update public.event_maps m set template_version_id=v_version_id,name=v_name where m.id=v_map.id;

  set constraints public.event_booths_map_code_key,public.event_booths_map_cell_suffix_key deferred;
  delete from public.event_booths b where (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,v_map.id)
    and not exists(select 1 from jsonb_each_text(v_plan->'bindings') x where x.value=b.id::text);
  update public.event_booths b set cell_key=u->>'cellId',unit_suffix=u->>'suffix',normalized_booth_code=u->>'code',geometry=u->'hitArea'
    from jsonb_array_elements(v_units) u
    where (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,v_map.id)
      and b.id=(v_plan->'bindings'->>(u->>'code'))::uuid;
  insert into public.event_booths(team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry)
    select p_team_id,p_event_id,v_map.id,u->>'cellId',u->>'suffix',u->>'code',u->'hitArea'
    from jsonb_array_elements(v_units) u where not (v_plan->'bindings' ? (u->>'code'));
  set constraints public.event_booths_map_code_key,public.event_booths_map_cell_suffix_key immediate;
  perform set_config('stallrun.map_replacement','',true);

  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values (p_team_id,p_event_id,p_operation_id,v_command,
      jsonb_build_array(jsonb_build_object('entity','event_map','entityId',v_map.id,'action','upsert')))
    returning revision into v_revision;
  v_result := jsonb_build_object('id',v_map.id,'hall_id',v_map.hall_id,'event_day',v_map.event_day,
    'booth_count',jsonb_array_length(v_units),'revision',v_revision::text);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values (p_team_id,p_event_id,p_operation_id,v_actor,v_command,v_payload_hash,'accepted',v_revision,v_result);
  return v_result;
end;
$$;

create function public.preview_event_map_replacement(
  p_team_id uuid,p_event_id uuid,p_map_id uuid,p_template_id uuid,p_template_revision integer
) returns jsonb language sql stable security invoker set search_path='' as $$
  select private.preview_event_map_replacement(p_team_id,p_event_id,p_map_id,p_template_id,p_template_revision);
$$;
create function public.replace_event_map(
  p_team_id uuid,p_event_id uuid,p_map_id uuid,p_expected_version_id uuid,
  p_template_id uuid,p_template_revision integer,p_operation_id uuid
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.replace_event_map(p_team_id,p_event_id,p_map_id,p_expected_version_id,p_template_id,p_template_revision,p_operation_id);
$$;
revoke all on function private.guard_event_booth_replacement(),
  private.event_map_replacement_source(public.event_maps,uuid,integer),
  private.event_map_replacement_plan(public.event_maps,jsonb,jsonb),
  private.preview_event_map_replacement(uuid,uuid,uuid,uuid,integer),
  private.replace_event_map(uuid,uuid,uuid,uuid,uuid,integer,uuid),
  public.preview_event_map_replacement(uuid,uuid,uuid,uuid,integer),
  public.replace_event_map(uuid,uuid,uuid,uuid,uuid,integer,uuid) from public,anon,authenticated;
grant execute on function private.preview_event_map_replacement(uuid,uuid,uuid,uuid,integer),
  private.replace_event_map(uuid,uuid,uuid,uuid,uuid,integer,uuid),
  public.preview_event_map_replacement(uuid,uuid,uuid,uuid,integer),
  public.replace_event_map(uuid,uuid,uuid,uuid,uuid,integer,uuid) to authenticated;

notify pgrst,'reload schema';

commit;
