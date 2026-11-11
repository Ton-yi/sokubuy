-- Translate each import day number into the activity's chronological calendar day.
begin;

alter function private.demand_import_plan(uuid,uuid,jsonb,jsonb) rename to demand_import_plan_by_date;

create function private.demand_import_plan(p_team uuid,p_event uuid,p_document jsonb,p_overrides jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  v_dates date[];
  v_count integer;
  v_booth jsonb;
  v_booths jsonb:='[]';
  v_number numeric;
  v_date date;
  v_plan jsonb;
  v_rows jsonb;
begin
  if jsonb_typeof(p_document) is distinct from 'object' or octet_length(p_document::text)>524288
    or jsonb_typeof(p_document->'booths') is distinct from 'array' then
    return private.demand_import_plan_by_date(p_team,p_event,p_document,p_overrides);
  end if;
  if jsonb_array_length(p_document->'booths') not between 1 and 200 then
    return private.demand_import_plan_by_date(p_team,p_event,p_document,p_overrides);
  end if;

  select coalesce(array_agg(d.day order by d.day),'{}') into v_dates
  from public.event_days d where (d.team_id,d.event_id)=(p_team,p_event);
  v_count:=cardinality(v_dates);

  for v_booth in select value from jsonb_array_elements(p_document->'booths') loop
    if jsonb_typeof(v_booth) is distinct from 'object' then
      raise exception 'Each booth must be an object.' using errcode='22023';
    end if;
    v_date:=null;
    if v_booth ? 'day' then
      if v_booth ? 'eventDay' or jsonb_typeof(v_booth->'day') is distinct from 'number' then
        raise exception 'Provide a booth day number or a legacy activity date.' using errcode='22023';
      end if;
      v_number:=(v_booth->>'day')::numeric;
      if v_number<>trunc(v_number) or v_number not between 1 and greatest(1,v_count) then
        raise exception 'The booth day number does not match an activity day.' using errcode='22023';
      end if;
      v_date:=v_dates[v_number::integer];
    elsif not v_booth ? 'eventDay' then
      if v_count>1 then
        raise exception 'Each booth in a multi-day activity requires a day number.' using errcode='22023';
      end if;
      v_date:=v_dates[1];
    end if;
    v_booths:=v_booths||jsonb_build_array((v_booth-'day')||
      case when v_date is null then '{}'::jsonb else jsonb_build_object('eventDay',v_date) end);
  end loop;

  -- Reusing the dated matcher keeps the stored request identity and deduplication
  -- tied to the published booth, including when an older file is imported again.
  v_plan:=private.demand_import_plan_by_date(p_team,p_event,jsonb_set(p_document,'{booths}',v_booths),p_overrides);
  select jsonb_agg(r.value||jsonb_build_object('day',
    case when v_count=0 then 1 else array_position(v_dates,(r.value->>'eventDay')::date) end) order by r.position)
    into v_rows from jsonb_array_elements(v_plan->'rows') with ordinality r(value,position);
  return jsonb_set(v_plan,'{rows}',v_rows);
end;
$$;

revoke all on function private.demand_import_plan(uuid,uuid,jsonb,jsonb),private.demand_import_plan_by_date(uuid,uuid,jsonb,jsonb)
  from public,anon,authenticated;

notify pgrst,'reload schema';
commit;
