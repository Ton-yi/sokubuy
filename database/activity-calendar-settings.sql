-- Save the complete set of activity dates and their local hours in one operation.
begin;

create function private.set_event_schedule(p_team_id uuid,p_event_id uuid,p_days date[],p_hours jsonb,
  p_expected_revision bigint,p_expected_hour_revisions jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_previous_days date[];
  v_previous_hours jsonb;
  v_hour_revisions jsonb;
begin
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'An activity manager is required.' using errcode='42501';
  end if;
  if p_days is null or cardinality(p_days) not between 1 and 366 or array_ndims(p_days)<>1 or array_lower(p_days,1)<>1
    or exists(select 1 from unnest(p_days) with ordinality d(day,position)
      where d.day is null or d.day not between date '0001-01-01' and date '9999-12-31'
        or (d.position>1 and d.day<=p_days[d.position::integer-1]))
    or jsonb_typeof(p_hours) is distinct from 'array' or pg_column_size(p_hours)>65536
    or jsonb_typeof(p_expected_hour_revisions) is distinct from 'object' or pg_column_size(p_expected_hour_revisions)>65536
    or p_expected_revision is null or p_expected_revision<0 then
    raise exception 'Provide ascending activity dates with their hours and revisions.' using errcode='22023';
  end if;
  if jsonb_array_length(p_hours)<>cardinality(p_days)
    or exists(select 1 from jsonb_array_elements(p_hours) h(value) where case jsonb_typeof(h.value)
      when 'null' then false
      when 'object' then jsonb_typeof(h.value->'openTime') is distinct from 'string'
        or jsonb_typeof(h.value->'closeTime') is distinct from 'string'
        or (h.value-'openTime'-'closeTime')<>'{}'::jsonb
        or not private.valid_event_day_hours(h.value->>'openTime',h.value->>'closeTime')
      else true end) then
    raise exception 'Provide two distinct local clock times or null per activity day.' using errcode='22023';
  end if;
  select coalesce(array_agg(d.day order by d.day),'{}'),
    coalesce(jsonb_agg(case when d.open_time is null then 'null'::jsonb else
      jsonb_build_object('openTime',left(d.open_time::text,5),'closeTime',left(d.close_time::text,5)) end order by d.day),'[]'),
    coalesce(jsonb_object_agg(to_char(d.day,'YYYY-MM-DD'),d.hours_revision::text),'{}')
  into v_previous_days,v_previous_hours,v_hour_revisions
  from public.event_days d where (d.team_id,d.event_id)=(p_team_id,p_event_id);

  if p_days=v_previous_days and p_hours=v_previous_hours then
    return private.event_days_row(p_team_id,p_event_id);
  end if;
  if v_hour_revisions is distinct from p_expected_hour_revisions
    or not exists(select 1 from public.events e where (e.team_id,e.id,e.event_days_revision)=(p_team_id,p_event_id,p_expected_revision)) then
    raise exception 'The activity dates or hours changed.' using errcode='40001';
  end if;

  perform private.set_event_days(p_team_id,p_event_id,p_days,p_expected_revision);
  update public.event_days d set open_time=(h.value->>'openTime')::time,
    close_time=(h.value->>'closeTime')::time,hours_revision=d.hours_revision+1
  from jsonb_array_elements(p_hours) with ordinality h(value,position)
  where (d.team_id,d.event_id,d.day)=(p_team_id,p_event_id,p_days[h.position::integer])
    and (not (d.day=any(v_previous_days)) or (d.open_time,d.close_time) is distinct from
      ((h.value->>'openTime')::time,(h.value->>'closeTime')::time));
  return private.event_days_row(p_team_id,p_event_id);
end;
$$;

create function public.set_event_schedule(p_team_id uuid,p_event_id uuid,p_days date[],p_hours jsonb,
  p_expected_revision bigint,p_expected_hour_revisions jsonb) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.set_event_schedule(p_team_id,p_event_id,p_days,p_hours,p_expected_revision,p_expected_hour_revisions);
$$;

revoke all on function private.set_event_schedule(uuid,uuid,date[],jsonb,bigint,jsonb),
  public.set_event_schedule(uuid,uuid,date[],jsonb,bigint,jsonb) from public,anon,authenticated;
grant execute on function private.set_event_schedule(uuid,uuid,date[],jsonb,bigint,jsonb),
  public.set_event_schedule(uuid,uuid,date[],jsonb,bigint,jsonb) to authenticated;

notify pgrst,'reload schema';
commit;
