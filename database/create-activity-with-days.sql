-- Create the activity and its first calendar as one retryable command.
-- Requires the existing creation RPCs and the event-days migration.
begin;

create table private.activity_initial_days (
  event_id uuid primary key references public.events(id),
  days date[] not null check (cardinality(days) between 1 and 366)
);
alter table private.activity_initial_days enable row level security;
revoke all on table private.activity_initial_days from public,anon,authenticated;
create trigger activity_initial_days_immutable before update or delete on private.activity_initial_days
  for each row execute function private.reject_mutation();

create function private.create_activity_with_days(
  p_create_team boolean,p_operation_id uuid,p_team_id uuid,p_team_name text,p_event_name text,p_display_name text,p_days date[]
) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_days date[];
  v_created jsonb;
  v_team_id uuid;
  v_event_id uuid;
  v_initial_days date[];
begin
  if p_days is null or array_ndims(p_days) is distinct from 1 or cardinality(p_days) not between 1 and 366
    or exists(select 1 from unnest(p_days) as d(day) where d.day is null or d.day not between date '0001-01-01' and date '9999-12-31') then
    raise exception 'Provide at least one valid activity date.' using errcode='22023';
  end if;
  select array_agg(distinct d.day order by d.day) into v_days from unnest(p_days) as d(day);
  if v_days is distinct from p_days then
    raise exception 'Activity dates must be unique and in chronological order.' using errcode='22023';
  end if;

  -- These functions own the account checks and creation receipt locks. In
  -- particular, a replay must still be authorized after membership changes.
  if p_create_team then
    v_created:=private.bootstrap_team_and_event(p_operation_id,p_team_name,p_event_name,p_display_name);
  else
    v_created:=private.create_team_event(p_operation_id,p_team_id,p_event_name);
  end if;
  v_team_id:=(v_created->>'teamId')::uuid;
  v_event_id:=(v_created->>'eventId')::uuid;

  if (v_created->>'duplicate')::boolean then
    select d.days into v_initial_days from private.activity_initial_days d where d.event_id=v_event_id;
    if v_initial_days is distinct from v_days then
      raise exception 'The operation ID was already used with different activity dates.' using errcode='22023';
    end if;
    return v_created;
  end if;

  perform private.set_event_days(v_team_id,v_event_id,v_days,0);
  insert into private.activity_initial_days(event_id,days) values(v_event_id,v_days);
  return v_created;
end;
$$;

create function public.create_team_and_event_with_days(
  p_operation_id uuid,p_team_name text,p_event_name text,p_display_name text,p_days date[]
) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.create_activity_with_days(true,p_operation_id,null,p_team_name,p_event_name,p_display_name,p_days);
$$;

create function public.create_team_event_with_days(p_operation_id uuid,p_team_id uuid,p_event_name text,p_days date[])
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.create_activity_with_days(false,p_operation_id,p_team_id,null,p_event_name,null,p_days);
$$;

revoke all on function private.create_activity_with_days(boolean,uuid,uuid,text,text,text,date[]),
  public.create_team_and_event_with_days(uuid,text,text,text,date[]),public.create_team_event_with_days(uuid,uuid,text,date[])
  from public,anon,authenticated;
grant execute on function private.create_activity_with_days(boolean,uuid,uuid,text,text,text,date[]),
  public.create_team_and_event_with_days(uuid,text,text,text,date[]),public.create_team_event_with_days(uuid,uuid,text,date[])
  to authenticated;

notify pgrst,'reload schema';
commit;
