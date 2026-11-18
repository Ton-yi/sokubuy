-- Read the existing task comments for the current booth and day in one timeline.
begin;

create function private.list_field_booth_comments(p_team_id uuid, p_event_id uuid, p_task_id uuid, p_before timestamptz, p_before_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_day date := private.require_field_task_comment_day(p_team_id,p_event_id,p_task_id,private.member_actor());
  v_booth uuid;
begin
  if (p_before is null) <> (p_before_id is null) then
    raise exception 'A timestamp and comment cursor are both required.' using errcode='22023';
  end if;
  select l.booth_group_id into v_booth from private.field_task_locations l
    where (l.team_id,l.event_id,l.task_id)=(p_team_id,p_event_id,p_task_id)
      and l.archived_at is null and l.event_day is not distinct from v_day;
  if not found or v_booth is null then
    raise exception 'The booth is unavailable.' using errcode='42501';
  end if;
  return (
    select coalesce(jsonb_agg(private.field_task_comment_json(page.comment) order by page.created_at desc,page.id desc),'[]'::jsonb)
    from (select c as comment,c.created_at,c.id from public.field_task_comments c
      join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(c.team_id,c.event_id,c.task_id)
      where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,v_booth)
        and l.archived_at is null and l.event_day is not distinct from v_day
        and (p_before is null or (c.created_at,c.id)<(p_before,p_before_id))
      order by c.created_at desc,c.id desc limit 100) page
  );
end;
$$;

create function public.list_field_booth_comments(
  p_team_id uuid,p_event_id uuid,p_task_id uuid,p_before timestamptz default null,p_before_id uuid default null
) returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_booth_comments(p_team_id,p_event_id,p_task_id,p_before,p_before_id);
$$;

revoke all on function private.list_field_booth_comments(uuid,uuid,uuid,timestamptz,uuid),
  public.list_field_booth_comments(uuid,uuid,uuid,timestamptz,uuid) from public,anon,authenticated;
grant execute on function private.list_field_booth_comments(uuid,uuid,uuid,timestamptz,uuid),
  public.list_field_booth_comments(uuid,uuid,uuid,timestamptz,uuid) to authenticated;

commit;
