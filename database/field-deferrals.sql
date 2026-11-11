-- Additive event follow-ups. Purchase records and completion stay independent.
alter table public.events
  add column ends_at timestamptz,
  add column field_schedule_revision bigint not null default 0 check (field_schedule_revision >= 0),
  add constraint events_field_schedule check (
    ends_at is null or (starts_at is not null and isfinite(starts_at) and isfinite(ends_at) and starts_at < ends_at)
  );

create table public.field_deferrals (
  team_id uuid not null,
  event_id uuid not null,
  task_id uuid not null,
  recipient_id uuid not null,
  audience_kind text not null check (audience_kind in ('self','all','person','venue')),
  audience_user_id uuid,
  audience_venue_id uuid,
  due_at timestamptz not null check (isfinite(due_at)),
  lead_minutes integer not null check (lead_minutes between 0 and 45 and lead_minutes % 5 = 0),
  message_template text not null check (length(btrim(message_template)) between 1 and 300),
  signing_note text not null default '' check (length(signing_note) <= 500),
  revision bigint not null default 1 check (revision > 0),
  updated_at timestamptz not null default now(),
  removed_at timestamptz,
  primary key (team_id,event_id,task_id),
  foreign key (team_id,event_id,task_id) references public.booth_tasks(team_id,event_id,id),
  foreign key (team_id,recipient_id) references public.team_members(team_id,user_id),
  foreign key (team_id,audience_user_id) references public.team_members(team_id,user_id),
  foreign key (team_id,audience_venue_id) references public.venues(team_id,id),
  check ((audience_kind='person')=(audience_user_id is not null) and (audience_kind='venue')=(audience_venue_id is not null))
);
create index field_deferrals_active_due on public.field_deferrals(team_id,event_id,due_at) where removed_at is null;
create index field_deferrals_recipient on public.field_deferrals(team_id,recipient_id);
create index field_deferrals_audience_user on public.field_deferrals(team_id,audience_user_id);
create index field_deferrals_audience_venue on public.field_deferrals(team_id,audience_venue_id);
alter table public.field_deferrals enable row level security;
revoke all on public.field_deferrals from public,anon,authenticated;
grant select on public.field_deferrals to authenticated;
create policy field_deferrals_activity_read on public.field_deferrals for select to authenticated
  using ((select auth.jwt()->'is_anonymous') = 'false'::jsonb and private.can_read_event(team_id,event_id));

create table private.field_deferral_receipts (
  team_id uuid not null,
  event_id uuid not null,
  operation_id uuid not null,
  actor_id uuid not null,
  command jsonb not null,
  primary key (team_id,event_id,operation_id),
  foreign key (team_id,event_id) references public.events(team_id,id),
  foreign key (team_id,actor_id) references public.team_members(team_id,user_id)
);
create index field_deferral_receipts_actor on private.field_deferral_receipts(team_id,actor_id);
alter table private.field_deferral_receipts enable row level security;
revoke all on private.field_deferral_receipts from public,anon,authenticated;

create function private.can_write_field_deferrals(p_team_id uuid,p_event_id uuid,p_actor uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select coalesce((private.member_access(p_team_id,p_event_id,p_actor)->>'canManage')::boolean,false)
    or exists(select 1 from public.event_members em
      join public.team_members tm on tm.team_id=em.team_id and tm.user_id=em.user_id
      where em.team_id=p_team_id and em.event_id=p_event_id and em.user_id=p_actor
        and tm.status='active' and em.status='active' and em.role='runner');
$$;

create function private.get_field_deferrals(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid := private.member_actor();
  v_access jsonb := private.member_access(p_team_id,p_event_id,v_actor);
  v_manage boolean := coalesce((v_access->>'canManage')::boolean,false);
  v_can_write boolean := private.can_write_field_deferrals(p_team_id,p_event_id,v_actor);
  v_is_participant boolean := exists(select 1 from public.event_members em
    where (em.team_id,em.event_id,em.user_id)=(p_team_id,p_event_id,v_actor) and em.status='active');
  v_result jsonb;
begin
  if v_access->>'canRead' is distinct from 'true' then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  select jsonb_build_object(
    'teamId',e.team_id,'eventId',e.id,'userId',v_actor,
    'startsAt',e.starts_at,'endsAt',e.ends_at,'scheduleRevision',e.field_schedule_revision::text,
    'canManage',v_manage,'canWrite',v_can_write,'serverNow',statement_timestamp(),
    'rows',coalesce((select jsonb_agg(jsonb_build_object(
      'taskId',d.task_id,'dueAt',d.due_at,'leadMinutes',d.lead_minutes,'messageTemplate',d.message_template,
      'signingNote',d.signing_note,'recipientId',d.recipient_id,'revision',d.revision::text,
      'boothCode',b.normalized_booth_code,'itemName',r.item_name,'recipientName',tm.display_name,
      'audience',jsonb_strip_nulls(jsonb_build_object('kind',d.audience_kind,'userId',d.audience_user_id,'venueId',d.audience_venue_id)),
      'audienceLabel',case d.audience_kind when 'all' then '全体成员' when 'person' then target.display_name
        when 'venue' then venue.name else tm.display_name end,
      'notifyMe',case d.audience_kind
        when 'all' then v_is_participant
        when 'person' then v_is_participant and d.audience_user_id=v_actor
        when 'venue' then coalesce(v_actor=any(private.field_venue_members(d.team_id,d.event_id,d.audience_venue_id)),false)
        else d.recipient_id=v_actor end,
      'canEdit',v_can_write and (d.recipient_id=v_actor or v_manage)
    ) order by d.due_at,d.task_id)
      from public.field_deferrals d
      join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(d.team_id,d.event_id,d.task_id)
      join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
      join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
      join public.team_members tm on (tm.team_id,tm.user_id)=(d.team_id,d.recipient_id)
      left join public.team_members target on (target.team_id,target.user_id)=(d.team_id,d.audience_user_id)
      left join public.venues venue on (venue.team_id,venue.id)=(d.team_id,d.audience_venue_id)
      where d.team_id=e.team_id and d.event_id=e.id and d.removed_at is null),'[]'::jsonb)
  ) into v_result from public.events e where e.team_id=p_team_id and e.id=p_event_id;
  return v_result;
end $$;

create function private.write_field_deferral(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb) returns jsonb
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
  v_start timestamptz;
  v_end timestamptz;
  v_lead integer;
  v_template text;
  v_note text;
  v_audience text;
  v_audience_user uuid;
  v_audience_venue uuid;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object'
    or pg_column_size(p_command) > 8192 or v_kind is null or v_kind not in ('schedule','save','remove') then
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
    if exists (select 1 from public.field_deferrals d where d.team_id=p_team_id and d.event_id=p_event_id
        and d.removed_at is null and d.due_at not between v_start+interval '1 hour' and v_end+interval '1 hour') then
      raise exception 'A scheduled follow-up is outside the new activity time range.' using errcode='22023';
    end if;
    update public.events set starts_at=v_start,ends_at=v_end,field_schedule_revision=field_schedule_revision+1
      where team_id=p_team_id and id=p_event_id;
  else
    v_task_id := (p_command->>'taskId')::uuid;
    if not exists(select 1 from public.booth_tasks t where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,v_task_id)) then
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
    elsif v_revision is not null or v_kind='remove' then
      raise exception 'Follow-up changed.' using errcode='40001';
    end if;

    if v_kind='remove' then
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
      if v_event.starts_at is null or v_event.ends_at is null or v_due is null or not isfinite(v_due)
        or v_due not between v_event.starts_at+interval '1 hour' and v_event.ends_at+interval '1 hour'
        or v_lead is null or v_lead not between 0 and 45 or v_lead % 5 <> 0
        or v_template is null or length(v_template) not between 1 and 300 or length(v_note)>500
        or v_audience is null or v_audience not in ('self','all','person','venue')
        or (v_audience='person') is distinct from (v_audience_user is not null)
        or (v_audience='venue') is distinct from (v_audience_venue is not null) then
        raise exception 'Invalid follow-up time or reminder.' using errcode='22023';
      end if;
      if v_audience='person' and not exists(select 1 from public.event_members em join public.team_members tm
          on (tm.team_id,tm.user_id)=(em.team_id,em.user_id)
          where (em.team_id,em.event_id,em.user_id)=(p_team_id,p_event_id,v_audience_user)
            and em.status='active' and tm.status='active') then
        raise exception 'The reminder participant is unavailable.' using errcode='22023';
      end if;
      if v_audience='venue' and not exists(select 1 from public.event_maps m join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
          where (m.team_id,m.event_id,h.venue_id)=(p_team_id,p_event_id,v_audience_venue)) then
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

create function public.get_field_deferrals(p_team_id uuid,p_event_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select private.get_field_deferrals(p_team_id,p_event_id);
$$;
create function public.write_field_deferral(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.write_field_deferral(p_team_id,p_event_id,p_operation_id,p_command);
$$;

revoke all on function private.can_write_field_deferrals(uuid,uuid,uuid),
  private.get_field_deferrals(uuid,uuid),private.write_field_deferral(uuid,uuid,uuid,jsonb),
  public.get_field_deferrals(uuid,uuid),public.write_field_deferral(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function private.get_field_deferrals(uuid,uuid),private.write_field_deferral(uuid,uuid,uuid,jsonb),
  public.get_field_deferrals(uuid,uuid),public.write_field_deferral(uuid,uuid,uuid,jsonb) to authenticated;

-- Soft removal emits an UPDATE under the same read policy as other changes.
do $$ begin
  if exists(select 1 from pg_publication where pubname='supabase_realtime')
    and not exists(select 1 from pg_publication_tables where pubname='supabase_realtime'
      and schemaname='public' and tablename='field_deferrals') then
    alter publication supabase_realtime add table public.field_deferrals;
  end if;
end $$;
