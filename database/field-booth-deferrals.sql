-- Schedule one return visit for a booth, independently of which customer rows it currently contains.
begin;

create table public.field_booth_deferrals (
  team_id uuid not null, event_id uuid not null, booth_id uuid not null,
  id uuid not null default gen_random_uuid() unique,
  event_day date, map_id uuid, hall_id uuid not null, booth_code text not null, recipient_id uuid not null,
  due_at timestamptz not null check(isfinite(due_at)),
  lead_minutes integer not null check(lead_minutes between 0 and 45 and lead_minutes % 5 = 0),
  message_template text not null check(length(btrim(message_template)) between 1 and 300),
  signing_note text not null check(length(signing_note)<=500),
  audience_kind text not null check(audience_kind in ('self','all','person','venue')),
  audience_user_id uuid, audience_venue_id uuid, revision bigint not null default 1 check(revision>0),
  resolution text check(resolution in ('signed','cancelled')), resolved_at timestamptz,
  primary key(team_id,event_id,booth_id),
  foreign key(team_id,event_id) references public.events(team_id,id) on delete cascade,
  foreign key(team_id,recipient_id) references public.team_members(team_id,user_id),
  foreign key(team_id,audience_user_id) references public.team_members(team_id,user_id),
  foreign key(team_id,audience_venue_id) references public.venues(team_id,id),
  check ((audience_kind='person')=(audience_user_id is not null) and (audience_kind='venue')=(audience_venue_id is not null)),
  check ((resolution is null)=(resolved_at is null))
);
create index field_booth_deferrals_active_due on public.field_booth_deferrals(due_at) where resolution is null;
alter table public.field_booth_deferrals enable row level security;
revoke all on public.field_booth_deferrals from public,anon,authenticated,service_role;
grant select(team_id,event_id,booth_id) on public.field_booth_deferrals to authenticated;
-- First-day adoption keeps mapped and joined IDs; the unmapped identity includes the date and hall.
create or replace function private.adopt_undated_event_maps(p_team uuid,p_event uuid,p_day date) returns void
language plpgsql volatile security invoker set search_path='' as $$
declare v_event public.events%rowtype; v_legacy_tasks uuid[];
begin
  if p_day is null then return; end if;
  select array_agg(l.task_id) into v_legacy_tasks from private.field_task_locations l join public.field_deferrals d
    on (d.team_id,d.event_id,d.task_id)=(l.team_id,l.event_id,l.task_id)
    where (l.team_id,l.event_id)=(p_team,p_event) and l.event_day is null and l.archived_at is null and d.removed_at is null;
  update private.map_drafts d set event_day=p_day where (d.team_id,d.event_id)=(p_team,p_event) and d.event_day is null;
  update private.event_map_halls c set event_day=p_day where (c.team_id,c.event_id)=(p_team,p_event) and c.event_day is null;
  update public.event_maps m set event_day=p_day where (m.team_id,m.event_id)=(p_team,p_event) and m.event_day is null;
  select * into strict v_event from public.events where (team_id,id)=(p_team,p_event);
  update public.field_deferrals d set due_at=(p_day+(d.due_at at time zone 'Asia/Tokyo')::time) at time zone 'Asia/Tokyo',
    updated_at=clock_timestamp(),revision=d.revision+1
    where (d.team_id,d.event_id)=(p_team,p_event) and d.task_id=any(v_legacy_tasks) and not private.field_deferral_time_allowed(v_event,p_day,d.due_at);
  update public.field_booth_deferrals d set event_day=p_day,revision=d.revision+1,
    booth_id=case when d.booth_id=md5(concat_ws('/',p_team,p_event,d.hall_id,d.booth_code))::uuid then
      md5(concat_ws('/',p_team,p_event,p_day,d.hall_id,d.booth_code))::uuid else d.booth_id end,
    due_at=case when d.resolution is not null or private.field_deferral_time_allowed(v_event,p_day,d.due_at) then d.due_at
      else (p_day+(d.due_at at time zone 'Asia/Tokyo')::time) at time zone 'Asia/Tokyo' end
    where (d.team_id,d.event_id)=(p_team,p_event) and d.event_day is null;
end $$;
revoke all on function private.adopt_undated_event_maps(uuid,uuid,date) from public,anon,authenticated,service_role;

create function private.my_event_day_reminder_access(t uuid,e uuid,d date) returns boolean
language sql stable security definer set search_path='' as $$
  select coalesce((select auth.jwt())->'is_anonymous'='false'::jsonb,false)
    and private.can_view_event_day_reminders(t,e,(select auth.uid()),d)
$$;
revoke all on function private.my_event_day_reminder_access(uuid,uuid,date) from public,anon,authenticated;
grant execute on function private.my_event_day_reminder_access(uuid,uuid,date) to authenticated;
create policy field_booth_deferrals_read on public.field_booth_deferrals for select to authenticated
  using (private.my_event_day_reminder_access(team_id,event_id,event_day));

do $$ begin
  if exists(select 1 from pg_publication where pubname='supabase_realtime') then
    alter publication supabase_realtime add table public.field_booth_deferrals;
  end if;
end $$;

-- Old task follow-ups keep their original audience, due time, outcome and delivery identity.
create view private.field_booth_deferral_entries as
select d.team_id,d.event_id,d.id as delivery_id,coalesce(l.task_id,d.id) as task_id,
  d.booth_id,d.event_day,coalesce(l.map_id,d.map_id) as map_id,coalesce(l.booth_code,d.booth_code) as booth_code,
  d.recipient_id,d.due_at,d.lead_minutes,d.message_template,d.signing_note,
  d.audience_kind,d.audience_user_id,d.audience_venue_id,d.revision,d.resolution,d.resolved_at,false as legacy
from public.field_booth_deferrals d
left join lateral (
  select l.task_id,l.map_id,l.booth_code from private.field_task_locations l
  where (l.team_id,l.event_id,l.booth_group_id)=(d.team_id,d.event_id,d.booth_id)
    and l.event_day is not distinct from d.event_day and l.archived_at is null order by l.task_id limit 1
) l on true
union all
select d.team_id,d.event_id,
  case when exists(select 1 from public.field_booth_deferrals n where n.id=d.task_id)
    then md5('legacy-field-reminder/'||d.task_id::text)::uuid else d.task_id end,
  d.task_id,l.booth_group_id,l.event_day,l.map_id,l.booth_code,
  d.recipient_id,d.due_at,d.lead_minutes,d.message_template,d.signing_note,
  d.audience_kind,d.audience_user_id,d.audience_venue_id,d.revision,o.resolution,o.resolved_at,true
from public.field_deferrals d
join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(d.team_id,d.event_id,d.task_id)
left join private.field_deferral_outcomes o on (o.team_id,o.event_id,o.task_id,o.terminal_revision)=(d.team_id,d.event_id,d.task_id,d.revision)
where l.archived_at is null and (d.removed_at is null or o.task_id is not null);
revoke all on private.field_booth_deferral_entries from public,anon,authenticated,service_role;

create function private.get_field_booth_deferrals(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_manage boolean:=coalesce((private.member_access(p_team_id,p_event_id,v_actor)->>'canManage')::boolean,false);
begin
  if not private.can_write_field_deferrals(p_team_id,p_event_id,v_actor) then
    raise exception 'Activity unavailable.' using errcode='42501';
  end if;
  return (select jsonb_build_object('teamId',e.team_id,'eventId',e.id,'userId',v_actor,'startsAt',e.starts_at,'endsAt',e.ends_at,
    'scheduleRevision',e.field_schedule_revision::text,'canManage',v_manage,'canWrite',true,'serverNow',statement_timestamp(),
    'rows',coalesce(records.rows,'[]'::jsonb),'outcomes',coalesce(records.outcomes,'[]'::jsonb))
    from public.events e cross join lateral (
      select jsonb_agg(jsonb_build_object(
        'taskId',d.task_id,'deferralId',d.delivery_id,'boothId',d.booth_id,'eventDay',d.event_day,'legacy',d.legacy,
        'dueAt',d.due_at,'leadMinutes',d.lead_minutes,'messageTemplate',d.message_template,'signingNote',d.signing_note,
        'recipientId',d.recipient_id,'recipientName',tm.display_name,'revision',d.revision::text,'boothCode',d.booth_code,'itemName','返摊',
        'audience',jsonb_strip_nulls(jsonb_build_object('kind',d.audience_kind,'userId',d.audience_user_id,'venueId',d.audience_venue_id)),
        'audienceLabel',case d.audience_kind when 'all' then '全体成员' when 'person' then target.display_name when 'venue' then v.name else tm.display_name end,
        'notifyMe',case d.audience_kind when 'all' then true when 'person' then d.audience_user_id=v_actor
          when 'venue' then coalesce(v_actor=any(private.event_day_venue_members(d.team_id,d.event_id,d.event_day,d.audience_venue_id)),false)
          else d.recipient_id=v_actor end,
        'canEdit',private.can_operate_event_day(d.team_id,d.event_id,v_actor,d.event_day) and (d.recipient_id=v_actor or v_manage)
      ) order by d.due_at,d.delivery_id) filter(where d.resolution is null) as rows,
      jsonb_agg(jsonb_build_object('taskId',d.task_id,'deferralId',d.delivery_id,'boothId',d.booth_id,'eventDay',d.event_day,'legacy',d.legacy,
        'resolution',d.resolution,'resolvedAt',d.resolved_at,'signingNote',d.signing_note) order by d.resolved_at desc)
        filter(where d.resolution is not null and private.can_operate_event_day(d.team_id,d.event_id,v_actor,d.event_day)) as outcomes
      from private.field_booth_deferral_entries d
      join public.team_members tm on (tm.team_id,tm.user_id)=(d.team_id,d.recipient_id)
      left join public.team_members target on (target.team_id,target.user_id)=(d.team_id,d.audience_user_id)
      left join public.venues v on (v.team_id,v.id)=(d.team_id,d.audience_venue_id)
      where (d.team_id,d.event_id)=(e.team_id,e.id) and private.can_view_event_day_reminders(d.team_id,d.event_id,v_actor,d.event_day)
    ) records where (e.team_id,e.id)=(p_team_id,p_event_id));
end $$;

create function private.write_field_booth_deferral(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor(); v_manage boolean; v_event public.events%rowtype;
  v_kind text:=p_command->>'kind'; v_receipt private.field_deferral_receipts%rowtype;
  v_current public.field_booth_deferrals%rowtype; v_old public.field_deferrals%rowtype; v_loc private.field_task_locations%rowtype;
  v_task uuid:=(p_command->>'taskId')::uuid; v_booth uuid:=(p_command->>'boothId')::uuid;
  v_legacy uuid:=(p_command->>'legacyTaskId')::uuid; v_revision bigint:=(p_command->>'revision')::bigint;
  v_due timestamptz; v_lead integer; v_template text; v_note text; v_resolution text;
  v_audience text; v_user uuid; v_venue uuid; v_owner uuid; v_existing_revision bigint;
begin
  if jsonb_typeof(p_command) is distinct from 'object' or pg_column_size(p_command)>8192 or p_operation_id is null
    or v_kind is null or v_kind not in ('save','resolve','schedule') then
    raise exception 'Invalid booth follow-up.' using errcode='22023';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not private.can_write_field_deferrals(p_team_id,p_event_id,v_actor) then raise exception 'Activity unavailable.' using errcode='42501'; end if;
  select * into strict v_event from public.events where (team_id,id)=(p_team_id,p_event_id);
  v_manage:=coalesce((private.member_access(p_team_id,p_event_id,v_actor)->>'canManage')::boolean,false);
  select * into v_receipt from private.field_deferral_receipts where (team_id,event_id,operation_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if v_receipt.actor_id<>v_actor or v_receipt.command is distinct from p_command then
      raise exception 'Follow-up operation already used.' using errcode='22023';
    end if;
    return private.get_field_booth_deferrals(p_team_id,p_event_id);
  end if;
  if v_kind='schedule' then
    -- The existing schedule writer validates legacy follow-ups and all event-level permissions.
    perform private.write_field_deferral(p_team_id,p_event_id,p_operation_id,p_command);
    select * into strict v_event from public.events where (team_id,id)=(p_team_id,p_event_id);
    if exists(select 1 from public.field_booth_deferrals d where (d.team_id,d.event_id)=(p_team_id,p_event_id) and d.resolution is null
      and not private.field_deferral_time_allowed(v_event,d.event_day,d.due_at)) then
      raise exception 'A booth follow-up falls outside the new schedule.' using errcode='22023';
    end if;
    return private.get_field_booth_deferrals(p_team_id,p_event_id);
  end if;
  select * into v_current from public.field_booth_deferrals d where (d.team_id,d.event_id,d.booth_id)=(p_team_id,p_event_id,v_booth);
  select * into v_loc from private.field_task_locations l where (l.team_id,l.event_id,l.task_id)=(p_team_id,p_event_id,v_task)
    and l.archived_at is null;
  if not found and v_current.id=v_task then
    v_loc.event_day:=v_current.event_day; v_loc.booth_group_id:=v_current.booth_id;
    v_loc.hall_id:=v_current.hall_id; v_loc.map_id:=v_current.map_id; v_loc.booth_code:=v_current.booth_code;
  end if;
  if v_loc.booth_group_id is null or v_booth is distinct from v_loc.booth_group_id or not (p_command ? 'eventDay')
    or (p_command->>'eventDay')::date is distinct from v_loc.event_day
    or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_loc.event_day) then
    raise exception 'Booth unavailable.' using errcode='42501';
  end if;
  if v_legacy is not null then
    select d.* into v_old from public.field_deferrals d join private.field_task_locations l
      on (l.team_id,l.event_id,l.task_id)=(d.team_id,d.event_id,d.task_id)
      where (d.team_id,d.event_id,d.task_id,l.booth_group_id)=(p_team_id,p_event_id,v_legacy,v_booth)
        and l.event_day is not distinct from v_loc.event_day and l.archived_at is null and d.removed_at is null;
    if not found then raise exception 'Follow-up changed.' using errcode='40001'; end if;
    v_owner:=v_old.recipient_id; v_existing_revision:=v_old.revision;
  elsif v_current.id is not null and v_current.resolution is null then
    v_owner:=v_current.recipient_id; v_existing_revision:=v_current.revision;
  elsif exists(select 1 from private.field_booth_deferral_entries d where
      (team_id,event_id,booth_id)=(p_team_id,p_event_id,v_booth) and d.legacy and d.resolution is null) then
    raise exception 'Follow-up changed.' using errcode='40001';
  end if;
  if v_owner is not null and v_owner<>v_actor and not v_manage then
    raise exception 'Follow-up belongs to another participant.' using errcode='42501';
  end if;
  if v_revision is distinct from v_existing_revision or (v_kind='resolve' and v_existing_revision is null)
    or (v_kind='save' and v_legacy is not null and v_current.id is not null and v_current.resolution is null) then
    raise exception 'Follow-up changed.' using errcode='40001';
  end if;
  if v_kind='resolve' then
    v_resolution:=p_command->>'resolution';
    if v_resolution is null or v_resolution not in ('signed','cancelled') then raise exception 'Invalid follow-up outcome.' using errcode='22023'; end if;
    if v_legacy is not null then
      perform private.write_field_deferral(p_team_id,p_event_id,gen_random_uuid(),jsonb_build_object('kind','resolve','taskId',v_legacy,
        'revision',v_revision,'resolution',v_resolution));
    else
      update public.field_booth_deferrals set revision=revision+1,resolution=v_resolution,resolved_at=clock_timestamp()
        where (team_id,event_id,booth_id)=(p_team_id,p_event_id,v_booth);
    end if;
  else
    v_due:=(p_command->>'dueAt')::timestamptz; v_lead:=(p_command->>'leadMinutes')::integer;
    v_template:=btrim(p_command->>'messageTemplate'); v_note:=coalesce(btrim(p_command->>'signingNote'),'');
    v_audience:=p_command->'audience'->>'kind'; v_user:=(p_command->'audience'->>'userId')::uuid; v_venue:=(p_command->'audience'->>'venueId')::uuid;
    if not private.field_deferral_time_allowed(v_event,v_loc.event_day,v_due) or v_lead is null or v_lead not between 0 and 45 or v_lead%5<>0
      or v_template is null or length(v_template) not between 1 and 300 or length(v_note)>500 or v_audience is null or v_audience not in ('self','all','person','venue')
      or (v_audience='person') is distinct from (v_user is not null) or (v_audience='venue') is distinct from (v_venue is not null) then
      raise exception 'Invalid follow-up time or audience.' using errcode='22023';
    end if;
    if v_user is not null and not private.can_view_event_day_reminders(p_team_id,p_event_id,v_user,v_loc.event_day)
      or v_venue is not null and not exists(select 1 from public.event_maps m join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
        where (m.team_id,m.event_id,h.venue_id)=(p_team_id,p_event_id,v_venue) and m.event_day is not distinct from v_loc.event_day) then
      raise exception 'Reminder audience unavailable.' using errcode='22023';
    end if;
    if v_legacy is not null then
      update public.field_deferrals set removed_at=clock_timestamp(),updated_at=clock_timestamp(),revision=revision+1
        where (team_id,event_id,task_id)=(p_team_id,p_event_id,v_legacy);
    end if;
    insert into public.field_booth_deferrals as d(team_id,event_id,booth_id,id,event_day,map_id,hall_id,booth_code,recipient_id,due_at,lead_minutes,
      message_template,signing_note,audience_kind,audience_user_id,audience_venue_id,revision)
    values(p_team_id,p_event_id,v_booth,case when v_legacy is not null and not exists(select 1 from public.field_booth_deferrals prior where prior.id=v_legacy)
        then v_legacy else gen_random_uuid() end,v_loc.event_day,v_loc.map_id,v_loc.hall_id,v_loc.booth_code,
      case when v_audience='self' then v_actor else coalesce(v_owner,v_actor) end,v_due,v_lead,v_template,v_note,v_audience,v_user,v_venue,coalesce(v_revision,0)+1)
    on conflict(team_id,event_id,booth_id) do update set revision=greatest(d.revision+1,excluded.revision),resolution=null,resolved_at=null,
      event_day=excluded.event_day,map_id=excluded.map_id,hall_id=excluded.hall_id,booth_code=excluded.booth_code,recipient_id=excluded.recipient_id,
      due_at=excluded.due_at,lead_minutes=excluded.lead_minutes,message_template=excluded.message_template,signing_note=excluded.signing_note,
      audience_kind=excluded.audience_kind,audience_user_id=excluded.audience_user_id,audience_venue_id=excluded.audience_venue_id;
  end if;
  insert into private.field_deferral_receipts(team_id,event_id,operation_id,actor_id,command) values(p_team_id,p_event_id,p_operation_id,v_actor,p_command);
  return private.get_field_booth_deferrals(p_team_id,p_event_id);
end $$;

create function public.get_field_booth_deferrals(p_team_id uuid,p_event_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$select private.get_field_booth_deferrals(p_team_id,p_event_id)$$;
create function public.write_field_booth_deferral(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb) returns jsonb
language sql volatile security invoker set search_path='' as $$select private.write_field_booth_deferral(p_team_id,p_event_id,p_operation_id,p_command)$$;

revoke all on function private.get_field_booth_deferrals(uuid,uuid),public.get_field_booth_deferrals(uuid,uuid),
  private.write_field_booth_deferral(uuid,uuid,uuid,jsonb),public.write_field_booth_deferral(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function private.get_field_booth_deferrals(uuid,uuid),public.get_field_booth_deferrals(uuid,uuid),
  private.write_field_booth_deferral(uuid,uuid,uuid,jsonb),public.write_field_booth_deferral(uuid,uuid,uuid,jsonb) to authenticated;

create or replace function private.field_deferral_push_candidates(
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
  select s.id,'deferral'::text,d.team_id,d.event_id,d.delivery_id,
    extract(epoch from d.due_at)::text||':'||d.lead_minutes::text,
    case when private.can_operate_event_day(d.team_id,d.event_id,s.user_id,d.event_day)
      and d.map_id is not null then d.map_id else coalesce((
        select allowed.id from public.event_maps allowed
        where (allowed.team_id,allowed.event_id)=(d.team_id,d.event_id)
          and private.can_operate_event_day(d.team_id,d.event_id,s.user_id,allowed.event_day)
        order by allowed.event_day,allowed.created_at,allowed.id limit 1
      ),d.map_id) end,d.task_id,'StallRun · 滞后提醒'::text,
    replace(replace(replace(d.message_template,'{booth}',d.booth_code),
      '{time}',to_char(d.due_at at time zone 'Asia/Tokyo','HH24:MI')),'{lead}',d.lead_minutes::text),
    d.due_at - make_interval(mins=>d.lead_minutes)
  from private.field_booth_deferral_entries d
  join public.events e on (e.team_id,e.id)=(d.team_id,d.event_id)
  join eligible_subscribers s on s.enrolled_at<=d.due_at
  where (p_kind is null or p_kind='deferral')
    and (p_team_id is null or d.team_id=p_team_id) and (p_event_id is null or d.event_id=p_event_id)
    and (p_subject_id is null or d.delivery_id=p_subject_id)
    and d.resolution is null and e.status<>'archived'
    and statement_timestamp()>=d.due_at - make_interval(mins=>d.lead_minutes)
    and statement_timestamp()<=greatest(d.due_at,e.ends_at+interval '1 hour')+interval '1 hour'
    and private.can_view_event_day_reminders(d.team_id,d.event_id,s.user_id,d.event_day)
    and case d.audience_kind
      when 'self' then d.recipient_id=s.user_id
      when 'venue' then s.user_id=any(private.event_day_venue_members(d.team_id,d.event_id,d.event_day,d.audience_venue_id))
      else (d.audience_kind='all' or d.audience_user_id=s.user_id)
    end;
$$;

notify pgrst,'reload schema';
commit;
