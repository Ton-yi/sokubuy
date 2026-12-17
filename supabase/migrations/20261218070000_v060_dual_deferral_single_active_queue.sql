begin;
set local lock_timeout = '5s';

-- Keep concurrent writes out between ranking the old slots and installing the index.
lock table public.field_booth_deferrals in share row exclusive mode;
lock table public.field_deferrals in share row exclusive mode;
with ranked as (
  select id, row_number() over (
    partition by team_id, event_id, booth_id
    order by revision desc, case when deferral_kind = 'signing' then 1 else 0 end desc, id desc
  ) as position
  from public.field_booth_deferrals
  where resolution is null
)
update public.field_booth_deferrals d
set resolution = 'cancelled', resolved_at = clock_timestamp(), revision = d.revision + 1
from ranked r
where r.id = d.id and r.position > 1;

-- A surviving booth reminder takes precedence over older task-based reminders.
with cancelled as (
  update public.field_deferrals d
  set removed_at = clock_timestamp(), updated_at = clock_timestamp(), revision = d.revision + 1
  from private.field_task_locations l
  join public.field_booth_deferrals b
    on (b.team_id, b.event_id, b.booth_id) = (l.team_id, l.event_id, l.booth_group_id)
  where (d.team_id, d.event_id, d.task_id) = (l.team_id, l.event_id, l.task_id)
    and d.removed_at is null and b.resolution is null
  returning d.team_id, d.event_id, d.task_id, d.revision, d.removed_at, d.recipient_id, d.signing_note
)
insert into private.field_deferral_outcomes(team_id, event_id, task_id, terminal_revision, resolution, resolved_at, resolved_by, signing_note)
  select team_id, event_id, task_id, revision, 'cancelled', removed_at, recipient_id, signing_note from cancelled;

create unique index if not exists field_booth_deferrals_one_active_per_booth
  on public.field_booth_deferrals (team_id, event_id, booth_id) where resolution is null;

CREATE OR REPLACE FUNCTION private.write_field_deferral(p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_command jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  v_loc private.field_task_locations%rowtype;
  v_current_booth uuid;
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

  -- Serialize saves with the booth writer before reading the shared receipt.
  if v_kind = 'save' then
    select l.booth_group_id into v_loc.booth_group_id
    from private.field_task_locations l
    where (l.team_id, l.event_id, l.task_id) = (p_team_id, p_event_id, (p_command->>'taskId')::uuid)
      and l.archived_at is null;
    if v_loc.booth_group_id is not null then
      perform pg_advisory_xact_lock(hashtextextended('field_booth_deferrals:' || p_team_id::text || ':' || p_event_id::text || ':' || v_loc.booth_group_id::text, 0));
    end if;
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
      raise exception 'Activity schedule changed.' using errcode='PT409';
    end if;
    if v_start is null or v_end is null or not isfinite(v_start) or not isfinite(v_end) or v_start>=v_end then
      raise exception 'Activity start and end times are required.' using errcode='22023';
    end if;
    if exists (select 1 from public.field_deferrals d
        join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(d.team_id,d.event_id,d.task_id)
        join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
        where (d.team_id,d.event_id)=(p_team_id,p_event_id) and d.removed_at is null
          and (l.event_day is null or l.event_day between (v_start at time zone 'Asia/Tokyo')::date and (v_end at time zone 'Asia/Tokyo')::date)
          and not exists(select 1 from public.event_days day where
            (day.team_id,day.event_id,day.day)=(l.team_id,l.event_id,l.event_day) and day.hours_revision>0)
          and d.due_at not between v_start+interval '1 hour' and v_end+interval '1 hour') then
      raise exception 'A scheduled follow-up is outside the new activity time range.' using errcode='22023';
    end if;
    update public.events set starts_at=v_start,ends_at=v_end,field_schedule_revision=field_schedule_revision+1
      where team_id=p_team_id and id=p_event_id;
  else
    v_task_id := (p_command->>'taskId')::uuid;
    select l.event_day, l.booth_group_id into v_event_day, v_current_booth from public.booth_tasks t
      join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
      where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,v_task_id) and l.archived_at is null;
    if not found or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_event_day) then
      raise exception 'The activity task is unavailable.' using errcode='42501';
    end if;
    -- A task may have moved while the save waited on its original booth.
    if v_kind = 'save' and v_current_booth is distinct from v_loc.booth_group_id then
      raise exception 'Follow-up changed.' using errcode = 'PT409';
    end if;
    select * into v_existing from public.field_deferrals d where (d.team_id,d.event_id,d.task_id)=(p_team_id,p_event_id,v_task_id);
    if v_existing.task_id is not null and v_existing.removed_at is null then
      if v_existing.recipient_id<>v_actor and not v_manage then
        raise exception 'Only the follow-up recipient or an activity manager can edit it.' using errcode='42501';
      end if;
      if v_revision is distinct from v_existing.revision then
        raise exception 'Follow-up changed.' using errcode='PT409';
      end if;
    elsif v_revision is not null or v_kind in ('remove','resolve') then
      raise exception 'Follow-up changed.' using errcode='PT409';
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

      if not v_manage and exists (
        select 1 from public.field_booth_deferrals d
        where (d.team_id, d.event_id, d.booth_id) = (p_team_id, p_event_id, v_loc.booth_group_id)
          and d.resolution is null and d.recipient_id <> v_actor
      ) then
        raise exception 'Follow-up belongs to another participant.' using errcode = '42501';
      end if;
      update public.field_booth_deferrals
        set resolution = 'cancelled', resolved_at = clock_timestamp(), revision = revision + 1
        where (team_id, event_id, booth_id) = (p_team_id, p_event_id, v_loc.booth_group_id)
          and resolution is null;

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
end $function$;

CREATE OR REPLACE FUNCTION private.write_field_booth_deferral(p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_command jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid:=private.member_actor(); v_manage boolean; v_event public.events%rowtype;
  v_slot text:=coalesce(p_command->>'deferralKind','general');
  v_kind text:=p_command->>'kind'; v_receipt private.field_deferral_receipts%rowtype;
  v_current public.field_booth_deferrals%rowtype; v_old public.field_deferrals%rowtype; v_loc private.field_task_locations%rowtype;
  v_task uuid:=(p_command->>'taskId')::uuid; v_booth uuid:=(p_command->>'boothId')::uuid;
  v_legacy uuid:=(p_command->>'legacyTaskId')::uuid; v_revision bigint:=(p_command->>'revision')::bigint;
  v_now timestamptz;
  v_due timestamptz; v_lead integer; v_template text; v_note text; v_resolution text;
  v_audience text; v_user uuid; v_venue uuid; v_owner uuid; v_existing_revision bigint; v_versions jsonb;
begin
  if jsonb_typeof(p_command) is distinct from 'object' or p_operation_id is null
    or pg_column_size(case when v_kind='resolve_complete' then p_command-'taskVersions' else p_command end)>8192
    or v_slot not in ('general','signing') or (v_slot='signing' and v_legacy is not null)
    or v_kind is null or v_kind not in ('save','resolve','resolve_complete','schedule')
    or v_kind='resolve_complete' and (p_command->>'resolution' is distinct from 'signed'
      or jsonb_typeof(p_command->'taskVersions') is distinct from 'object') then
    raise exception 'Invalid booth follow-up.' using errcode='22023';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not private.can_write_field_deferrals(p_team_id,p_event_id,v_actor) then raise exception 'Activity unavailable.' using errcode='42501'; end if;
  select * into strict v_event from public.events where (team_id,id)=(p_team_id,p_event_id);
  v_manage:=coalesce((private.member_access(p_team_id,p_event_id,v_actor)->>'canManage')::boolean,false);
  if v_kind <> 'schedule' and v_booth is not null then
    perform pg_advisory_xact_lock(hashtextextended('field_booth_deferrals:' || p_team_id::text || ':' || p_event_id::text || ':' || v_booth::text, 0));
  end if;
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
  select * into v_current from public.field_booth_deferrals d where (d.team_id,d.event_id,d.booth_id)=(p_team_id,p_event_id,v_booth) and d.deferral_kind=v_slot;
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
    if not found then raise exception 'Follow-up changed.' using errcode='PT409'; end if;
    v_owner:=v_old.recipient_id; v_existing_revision:=v_old.revision;
  elsif v_current.id is not null and v_current.resolution is null then
    v_owner:=v_current.recipient_id; v_existing_revision:=v_current.revision;
  elsif v_slot='general' and exists(select 1 from private.field_booth_deferral_entries d where
      (team_id,event_id,booth_id)=(p_team_id,p_event_id,v_booth) and d.legacy and d.resolution is null) then
    raise exception 'Follow-up changed.' using errcode='PT409';
  end if;
  if v_owner is not null and v_owner<>v_actor and not v_manage then
    raise exception 'Follow-up belongs to another participant.' using errcode='42501';
  end if;
  if v_revision is distinct from v_existing_revision or (v_kind in ('resolve','resolve_complete') and v_existing_revision is null)
    or (v_kind='save' and v_legacy is not null and v_current.id is not null and v_current.resolution is null) then
    raise exception 'Follow-up changed.' using errcode='PT409';
  end if;
  if v_kind in ('resolve','resolve_complete') then
    v_resolution:=p_command->>'resolution';
    if v_resolution is null or v_resolution not in ('signed','cancelled') then raise exception 'Invalid follow-up outcome.' using errcode='22023'; end if;
    if v_kind='resolve_complete' then
      select coalesce(jsonb_object_agg(t.id::text,t.version::text),'{}'::jsonb) into v_versions
      from private.field_task_locations l join public.booth_tasks t on t.id=l.task_id
      where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,v_booth)
        and l.event_day is not distinct from v_loc.event_day and l.archived_at is null;
      if v_versions is distinct from p_command->'taskVersions' then
        raise exception 'Booth membership or tasks changed.' using errcode='PT409';
      end if;
      perform private.complete_field_booth_tasks(p_team_id,p_event_id,v_actor,null,v_booth,v_loc.event_day,null,true);
      perform private.resolve_open_booth_deferrals(p_team_id,p_event_id,v_booth,v_loc.event_day,v_actor,'signed',v_slot);
    elsif v_legacy is not null then
      perform private.write_field_deferral(p_team_id,p_event_id,gen_random_uuid(),jsonb_build_object('kind','resolve','taskId',v_legacy,
        'revision',v_revision,'resolution',v_resolution));
    else
      update public.field_booth_deferrals set revision=revision+1,resolution=v_resolution,resolved_at=clock_timestamp()
        where (team_id,event_id,booth_id)=(p_team_id,p_event_id,v_booth) and deferral_kind=v_slot;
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

    -- Changing queues also resolves the previous recipient's reminder.
    if not v_manage and exists (
      select 1 from public.field_booth_deferrals d
      where (d.team_id, d.event_id, d.booth_id) = (p_team_id, p_event_id, v_booth)
        and d.deferral_kind <> v_slot and d.resolution is null and d.recipient_id <> v_actor
    ) then
      raise exception 'Follow-up belongs to another participant.' using errcode = '42501';
    end if;
    if v_slot = 'signing' and not v_manage and exists (
      select 1 from public.field_deferrals d join private.field_task_locations l
        on (l.team_id, l.event_id, l.task_id) = (d.team_id, d.event_id, d.task_id)
      where (l.team_id, l.event_id, l.booth_group_id) = (p_team_id, p_event_id, v_booth)
        and l.event_day is not distinct from v_loc.event_day and l.archived_at is null
        and d.removed_at is null and d.recipient_id <> v_actor
    ) then
      raise exception 'Follow-up belongs to another participant.' using errcode = '42501';
    end if;

    update public.field_booth_deferrals
      set resolution = 'cancelled', resolved_at = clock_timestamp(), revision = revision + 1
      where (team_id, event_id, booth_id) = (p_team_id, p_event_id, v_booth)
        and deferral_kind <> v_slot
        and resolution is null;

    if v_slot = 'signing' then
      v_now := clock_timestamp();
      with resolved as (
        update public.field_deferrals d
        set removed_at = v_now, updated_at = v_now, revision = d.revision + 1
        from private.field_task_locations l
        where (l.team_id, l.event_id, l.booth_group_id) = (p_team_id, p_event_id, v_booth)
          and l.event_day is not distinct from v_loc.event_day and l.archived_at is null
          and (d.team_id, d.event_id, d.task_id) = (l.team_id, l.event_id, l.task_id) and d.removed_at is null
        returning d.team_id, d.event_id, d.task_id, d.revision, d.signing_note
      )
      insert into private.field_deferral_outcomes(team_id, event_id, task_id, terminal_revision, resolution, resolved_at, resolved_by, signing_note)
        select team_id, event_id, task_id, revision, 'cancelled', v_now, v_actor, signing_note from resolved;
    end if;
    if v_legacy is not null then
      update public.field_deferrals set removed_at=clock_timestamp(),updated_at=clock_timestamp(),revision=revision+1
        where (team_id,event_id,task_id)=(p_team_id,p_event_id,v_legacy);
    end if;
    insert into public.field_booth_deferrals as d(team_id,event_id,booth_id,deferral_kind,id,event_day,map_id,hall_id,booth_code,recipient_id,due_at,lead_minutes,
      message_template,signing_note,audience_kind,audience_user_id,audience_venue_id,revision)
    values(p_team_id,p_event_id,v_booth,v_slot,case when v_legacy is not null and not exists(select 1 from public.field_booth_deferrals prior where prior.id=v_legacy)
        then v_legacy else gen_random_uuid() end,v_loc.event_day,v_loc.map_id,v_loc.hall_id,v_loc.booth_code,
      case when v_audience='self' then v_actor else coalesce(v_owner,v_actor) end,v_due,v_lead,v_template,v_note,v_audience,v_user,v_venue,coalesce(v_revision,0)+1)
    on conflict(team_id,event_id,booth_id,deferral_kind) do update set revision=greatest(d.revision+1,excluded.revision),resolution=null,resolved_at=null,
      event_day=excluded.event_day,map_id=excluded.map_id,hall_id=excluded.hall_id,booth_code=excluded.booth_code,recipient_id=excluded.recipient_id,
      due_at=excluded.due_at,lead_minutes=excluded.lead_minutes,message_template=excluded.message_template,signing_note=excluded.signing_note,
      audience_kind=excluded.audience_kind,audience_user_id=excluded.audience_user_id,audience_venue_id=excluded.audience_venue_id;
  end if;
  insert into private.field_deferral_receipts(team_id,event_id,operation_id,actor_id,command) values(p_team_id,p_event_id,p_operation_id,v_actor,p_command);
  return private.get_field_booth_deferrals(p_team_id,p_event_id);
end $function$;

notify pgrst, 'reload schema';
commit;
