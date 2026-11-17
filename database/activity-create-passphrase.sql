-- Apply after activity-initial-halls.sql. The activity and its optional
-- passphrase either commit together or both roll back.
begin;

create table private.activity_creation_passphrases (
  user_id uuid not null references auth.users(id),
  operation_id uuid not null,
  creates_team boolean not null,
  team_id uuid not null,
  event_id uuid not null unique,
  recovery_digest text not null,
  phrase_digest text not null,
  primary key(user_id,operation_id,creates_team),
  foreign key(team_id,event_id) references public.events(team_id,id)
);
alter table private.activity_creation_passphrases enable row level security;
revoke all on table private.activity_creation_passphrases from public,anon,authenticated,service_role;
create trigger activity_creation_passphrases_immutable before update or delete on private.activity_creation_passphrases
  for each row execute function private.reject_mutation();

create function private.create_activity_with_passphrase(
  p_create_team boolean,p_operation_id uuid,p_team_id uuid,p_team_name text,p_event_name text,
  p_display_name text,p_days date[],p_hours jsonb,p_member_ids uuid[],
  p_day_halls jsonb,p_new_venues jsonb,p_new_halls jsonb,p_passphrase text
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid:=private.member_actor();
  v_phrase text:=private.normalize_access_passphrase(p_passphrase);
  v_recovery_digest text;
  v_phrase_digest text;
  v_original private.activity_creation_passphrases%rowtype;
  v_created jsonb;
  v_team uuid;
  v_event uuid;
begin
  if p_operation_id is null or p_create_team is null
    or (p_create_team and (p_team_id is not null or p_member_ids is not null))
    or (not p_create_team and (p_team_id is null or p_team_name is not null or p_display_name is not null))
    or (p_passphrase is not null and not private.access_phrase_valid(v_phrase)) then
    raise exception 'Activity creation settings are invalid.' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(
    (case when p_create_team then 'stallrun.bootstrap/' else 'stallrun.event-create/' end)
    ||v_user::text||'/'||p_operation_id::text,0));
  select * into v_original from private.activity_creation_passphrases a
    where (a.user_id,a.operation_id,a.creates_team)=(v_user,p_operation_id,p_create_team);
  v_recovery_digest:=private.access_phrase_digest(jsonb_build_array(
    p_team_id,p_team_name,p_event_name,p_display_name,p_days,p_hours,p_member_ids,p_day_halls,p_new_venues,p_new_halls)::text);

  -- After a reload the browser has the original request and operation ID,
  -- but no passphrase. This path only checks for its committed receipt.
  if p_passphrase is null then
    if v_original.event_id is null then return null; end if;
    if v_original.recovery_digest<>v_recovery_digest then
      raise exception 'The activity creation operation was already used with different content.' using errcode='22023';
    end if;
    if not private.can_manage_event(v_original.team_id,v_original.event_id) then
      raise exception 'The activity is unavailable.' using errcode='42501';
    end if;
    return jsonb_build_object('teamId',v_original.team_id,'eventId',v_original.event_id,'duplicate',true);
  end if;

  v_phrase_digest:=private.access_phrase_digest(
    jsonb_build_array('activity-create-passphrase',v_user,p_operation_id,p_create_team,v_phrase)::text);
  if p_create_team then
    v_created:=private.create_team_and_event_with_halls(p_operation_id,p_team_name,p_event_name,p_display_name,
      p_days,p_hours,p_day_halls,p_new_venues,p_new_halls);
  else
    v_created:=private.create_team_event_with_halls(p_operation_id,p_team_id,p_event_name,p_days,p_hours,p_member_ids,
      p_day_halls,p_new_venues,p_new_halls);
  end if;
  v_team:=(v_created->>'teamId')::uuid;
  v_event:=(v_created->>'eventId')::uuid;

  if (v_created->>'duplicate')::boolean then
    if v_original.event_id is distinct from v_event or v_original.phrase_digest is distinct from v_phrase_digest then
      raise exception 'The activity creation operation was already used with different content.' using errcode='22023';
    end if;
    if not private.can_manage_event(v_team,v_event) then
      raise exception 'The activity is unavailable.' using errcode='42501';
    end if;
    return v_created;
  end if;

  perform private.save_access_role_settings(v_team,v_event,0,true,v_phrase,null,gen_random_uuid(),'member');
  insert into private.activity_creation_passphrases(user_id,operation_id,creates_team,team_id,event_id,recovery_digest,phrase_digest)
    values(v_user,p_operation_id,p_create_team,v_team,v_event,v_recovery_digest,v_phrase_digest);
  return v_created;
end $$;

create function public.create_team_event_with_halls_and_passphrase(
  p_operation_id uuid,p_team_id uuid,p_event_name text,p_days date[],p_hours jsonb,p_member_ids uuid[],
  p_day_halls jsonb,p_new_venues jsonb,p_new_halls jsonb,p_passphrase text
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.create_activity_with_passphrase(false,p_operation_id,p_team_id,null,p_event_name,null,p_days,p_hours,
    p_member_ids,p_day_halls,p_new_venues,p_new_halls,p_passphrase);
$$;

create function public.create_team_and_event_with_halls_and_passphrase(
  p_operation_id uuid,p_team_name text,p_event_name text,p_display_name text,p_days date[],p_hours jsonb,
  p_day_halls jsonb,p_new_venues jsonb,p_new_halls jsonb,p_passphrase text
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.create_activity_with_passphrase(true,p_operation_id,null,p_team_name,p_event_name,p_display_name,p_days,p_hours,
    null,p_day_halls,p_new_venues,p_new_halls,p_passphrase);
$$;

revoke all on function private.create_activity_with_passphrase(boolean,uuid,uuid,text,text,text,date[],jsonb,uuid[],jsonb,jsonb,jsonb,text),
  public.create_team_event_with_halls_and_passphrase(uuid,uuid,text,date[],jsonb,uuid[],jsonb,jsonb,jsonb,text),
  public.create_team_and_event_with_halls_and_passphrase(uuid,text,text,text,date[],jsonb,jsonb,jsonb,jsonb,text)
  from public,anon,authenticated,service_role;
grant execute on function private.create_activity_with_passphrase(boolean,uuid,uuid,text,text,text,date[],jsonb,uuid[],jsonb,jsonb,jsonb,text),
  public.create_team_event_with_halls_and_passphrase(uuid,uuid,text,date[],jsonb,uuid[],jsonb,jsonb,jsonb,text),
  public.create_team_and_event_with_halls_and_passphrase(uuid,text,text,text,date[],jsonb,jsonb,jsonb,jsonb,text)
  to authenticated;

notify pgrst,'reload schema';
commit;
