-- Account-wide personal mark templates and activity-wide shared templates. A missing shared row uses client defaults.
begin;

create table private.personal_field_mark_commands (
  user_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null default 1, operation_id uuid not null, items jsonb not null check (jsonb_typeof(items)='array')
);
create table private.shared_field_mark_commands (
  team_id uuid not null, event_id uuid not null,
  revision bigint not null default 1, operation_id uuid not null, items jsonb not null check (jsonb_typeof(items)='array'),
  primary key(team_id,event_id), foreign key(team_id,event_id) references public.events(team_id,id) on delete cascade
);
alter table private.personal_field_mark_commands enable row level security;
alter table private.shared_field_mark_commands enable row level security;
revoke all on private.personal_field_mark_commands,private.shared_field_mark_commands from public,anon,authenticated;

create function private.list_field_mark_commands(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_actor uuid:=private.member_actor();
begin
  if v_actor is distinct from p_expected_user_id or not (private.has_full_event_access(p_team_id,p_event_id,v_actor)
    or private.has_day_event_access(p_team_id,p_event_id,v_actor)) then
    raise exception 'Field commands unavailable for this actor or activity.' using errcode='42501';
  end if;
  return jsonb_build_object('canManage', private.can_manage_event(p_team_id,p_event_id),
    'personal',(select jsonb_build_object('revision',s.revision::text,'operationId',s.operation_id,'items',s.items) from private.personal_field_mark_commands s where s.user_id=v_actor),
    'shared',(select jsonb_build_object('revision',s.revision::text,'operationId',s.operation_id,'items',s.items) from private.shared_field_mark_commands s
      where (s.team_id,s.event_id)=(p_team_id,p_event_id)));
end;
$$;

create function private.set_field_mark_commands(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_scope text,
  p_expected_revision bigint,p_operation_id uuid,p_items jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_actor uuid:=private.member_actor(); v_snapshot jsonb; v_current jsonb; item jsonb;
  v_trim constant text:=U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
begin
  if v_actor is distinct from p_expected_user_id then raise exception 'Account changed.' using errcode='42501'; end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  v_snapshot:=private.list_field_mark_commands(p_team_id,p_event_id,v_actor);
  if p_scope='shared' and not (v_snapshot->>'canManage')::boolean then
    raise exception 'Only an activity manager can edit shared commands.' using errcode='42501';
  end if;
  if p_scope is null or p_scope not in ('personal','shared') or p_operation_id is null or p_items is null or jsonb_typeof(p_items)<>'array' then
    raise exception 'Invalid command settings.' using errcode='22023';
  end if;
  if jsonb_array_length(p_items)>100 or length(p_items::text)>1000000 then raise exception 'Too many commands.' using errcode='22023'; end if;
  for item in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(item)<>'object' then raise exception 'Invalid command.' using errcode='22023'; end if;
    if jsonb_typeof(item->'id') is distinct from 'string' or (item->>'id') collate "C" !~ '^[a-zA-Z0-9_-]{1,80}$'
      or jsonb_typeof(item->'label') is distinct from 'string' or length(btrim(item->>'label',v_trim))=0 or length(item->>'label')>80
      or (item->>'label') collate "C" ~ '[[:cntrl:]]' or jsonb_typeof(item->'template') is distinct from 'string'
      or length(btrim(item->>'template',v_trim))=0 or length(item->>'template')>2000 or item - array['id','label','template'] <> '{}'::jsonb then
      raise exception 'Invalid command label or template.' using errcode='22023';
    end if;
  end loop;
  if exists(select 1 from jsonb_array_elements(p_items) element group by element->>'id' having count(*)>1) then
    raise exception 'Duplicate command ID.' using errcode='22023';
  end if;
  if p_scope='personal' then
    insert into private.personal_field_mark_commands(user_id,operation_id,items)
      select v_actor,p_operation_id,p_items where p_expected_revision is null on conflict do nothing;
    if not found then
      update private.personal_field_mark_commands set revision=revision+1,operation_id=p_operation_id,items=p_items
        where user_id=v_actor and revision=p_expected_revision and operation_id<>p_operation_id;
    end if;
  else
    insert into private.shared_field_mark_commands(team_id,event_id,operation_id,items)
      select p_team_id,p_event_id,p_operation_id,p_items where p_expected_revision is null on conflict do nothing;
    if not found then
      update private.shared_field_mark_commands set revision=revision+1,operation_id=p_operation_id,items=p_items
        where (team_id,event_id)=(p_team_id,p_event_id) and revision=p_expected_revision and operation_id<>p_operation_id;
    end if;
  end if;
  v_snapshot:=private.list_field_mark_commands(p_team_id,p_event_id,v_actor);
  v_current:=v_snapshot->p_scope;
  if v_current->>'operationId' is distinct from p_operation_id::text or v_current->'items' is distinct from p_items then
    raise exception 'The commands changed. Reload before making another edit.' using errcode='40001';
  end if;
  return v_snapshot;
end;
$$;

create function public.list_field_mark_commands(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_mark_commands(p_team_id,p_event_id,p_expected_user_id);
$$;
create function public.set_field_mark_commands(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_scope text,
  p_expected_revision bigint,p_operation_id uuid,p_items jsonb)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.set_field_mark_commands(p_team_id,p_event_id,p_expected_user_id,p_scope,p_expected_revision,p_operation_id,p_items);
$$;
revoke all on function private.list_field_mark_commands(uuid,uuid,uuid),public.list_field_mark_commands(uuid,uuid,uuid),
  private.set_field_mark_commands(uuid,uuid,uuid,text,bigint,uuid,jsonb),public.set_field_mark_commands(uuid,uuid,uuid,text,bigint,uuid,jsonb) from public,anon,authenticated;
grant execute on function private.list_field_mark_commands(uuid,uuid,uuid),public.list_field_mark_commands(uuid,uuid,uuid),
  private.set_field_mark_commands(uuid,uuid,uuid,text,bigint,uuid,jsonb),public.set_field_mark_commands(uuid,uuid,uuid,text,bigint,uuid,jsonb) to authenticated;

commit;
