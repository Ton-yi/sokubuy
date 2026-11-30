-- Item 9. Preserve stored priorities when display/input modes change.
begin;

alter table public.events add column if not exists priority_mode text not null default 'three_tier'
  check (priority_mode in ('three_tier','five_tier','off'));

do $$
declare rel regclass; c record;
begin
  foreach rel in array array['public.source_requests'::regclass,'private.customer_demands'::regclass,
    'private.task_booth_request_edits'::regclass] loop
    for c in select conname from pg_constraint where conrelid=rel and contype='c'
      and pg_get_constraintdef(oid) ilike '%priority%' loop
      execute format('alter table %s drop constraint %I',rel,c.conname);
    end loop;
    execute format('alter table %s add constraint %I check (priority in (''must'',''high'',''normal'',''low'',''casual''))',
      rel,(select relname from pg_class where oid=rel)||'_priority_check');
  end loop;
end $$;

create function private.valid_priority(p_value text) returns boolean
language sql immutable set search_path='' as $$
  select p_value in ('must','high','normal','low','casual')
$$;

create function private.event_priority_mode_allows(p_mode text,p_priority text) returns boolean
language sql immutable set search_path='' as $$
  select case p_mode when 'five_tier' then private.valid_priority(p_priority)
    when 'three_tier' then p_priority in ('high','normal','low') else false end
$$;

create function private.customer_portal_effective_allowed_priorities(p_event_mode text,p_policy jsonb) returns jsonb
language sql immutable set search_path='' as $$
  select coalesce(jsonb_agg(tier order by ord),'[]'::jsonb)
    from unnest(array['must','high','normal','low','casual']) with ordinality tiers(tier,ord)
    where private.event_priority_mode_allows(p_event_mode,tier)
      and p_policy->>'priority' is distinct from 'hidden'
      and (jsonb_typeof(p_policy->'allowedPriorities') is distinct from 'array' or (p_policy->'allowedPriorities') ? tier)
$$;

create function private.customer_portal_check_event_priorities(p_team uuid,p_event uuid,p_policy jsonb) returns void
language plpgsql stable set search_path='' as $$
declare v_mode text;
begin
  if p_policy ? 'allowedPriorities' and p_policy->>'priority'<>'hidden' then
    select priority_mode into strict v_mode from public.events where (team_id,id)=(p_team,p_event);
    if v_mode<>'off' and private.customer_portal_effective_allowed_priorities(v_mode,p_policy)='[]'::jsonb then
      raise exception 'Choose at least one priority tier available for this event.' using errcode='22023';
    end if;
  end if;
end $$;

create table private.event_priority_mode_inits (
  team_id uuid not null,
  event_id uuid not null,
  operation_id uuid not null,
  priority_mode text not null check (priority_mode in ('three_tier','five_tier','off')),
  primary key (team_id,event_id),
  foreign key (team_id,event_id) references public.events(team_id,id) on delete cascade
);
alter table private.event_priority_mode_inits enable row level security;
revoke all on private.event_priority_mode_inits from public,anon,authenticated,service_role;

create function private.update_event_priority_mode(p_team_id uuid,p_event_id uuid,p_priority_mode text,p_init_operation_id uuid default null) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid := private.member_actor();
  v_op uuid := gen_random_uuid();
  v_revision bigint;
  v_mode text;
  v_response jsonb;
begin
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if private.can_manage_event(p_team_id,p_event_id) is not true then
    raise exception 'An activity manager is required.' using errcode='42501';
  end if;
  if p_priority_mode is null or p_priority_mode not in ('three_tier','five_tier','off') then
    raise exception 'Invalid event priority mode.' using errcode='22023';
  end if;
  -- Serialize initialization with manual edits. Even a manual edit to the default
  -- mode closes the creation window, so a lost creation response can be retried.
  select priority_mode,last_revision into strict v_mode,v_revision from public.events
    where (team_id,id)=(p_team_id,p_event_id) for update;
  insert into private.event_priority_mode_inits(team_id,event_id,operation_id,priority_mode)
    values(p_team_id,p_event_id,coalesce(p_init_operation_id,v_op),p_priority_mode)
    on conflict (team_id,event_id) do nothing;
  if p_init_operation_id is not null and not found then
    return jsonb_build_object('teamId',p_team_id,'eventId',p_event_id,'priorityMode',v_mode,'revision',v_revision::text);
  end if;

  update public.events set priority_mode=p_priority_mode where (team_id,id)=(p_team_id,p_event_id);
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(p_team_id,p_event_id,v_op,'update_event_priority_mode',jsonb_build_array(jsonb_build_object(
      'entity','event','entityId',p_event_id,'action','upsert','priorityMode',p_priority_mode)))
    returning revision into v_revision;
  v_response:=jsonb_build_object('teamId',p_team_id,'eventId',p_event_id,'priorityMode',p_priority_mode,'revision',v_revision::text);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,v_op,v_actor,'update_event_priority_mode',
      encode(sha256(convert_to(jsonb_build_array(p_priority_mode,p_init_operation_id)::text,'UTF8')),'hex'),'accepted',v_revision,v_response);
  return v_response;
end $$;

create function public.update_event_priority_mode(p_team_id uuid,p_event_id uuid,p_priority_mode text,p_init_operation_id uuid default null) returns jsonb
language sql volatile security definer set search_path='' as $$
  select private.update_event_priority_mode(p_team_id,p_event_id,p_priority_mode,p_init_operation_id)
$$;

create or replace function private.customer_portal_valid_field_policy(p_policy jsonb) returns boolean
language sql immutable security invoker set search_path = '' as $$
  select case when jsonb_typeof(p_policy) is distinct from 'object' then false else
    p_policy ?& array['allowAdd','allowRemove','referenceUnitPriceMinor','maxUnitPriceMinor','priority','note']
    and p_policy - array['allowAdd','allowRemove','referenceUnitPriceMinor','maxUnitPriceMinor','priority','note','allowedPriorities'] = '{}'::jsonb
    and jsonb_typeof(p_policy->'allowAdd') = 'boolean' and jsonb_typeof(p_policy->'allowRemove') = 'boolean'
    and not exists (select from unnest(array['referenceUnitPriceMinor','maxUnitPriceMinor','priority','note']) k
      where jsonb_typeof(p_policy->k) is distinct from 'string' or p_policy->>k not in ('hidden','optional','required'))
    and case when not (p_policy ? 'allowedPriorities') then true
      when jsonb_typeof(p_policy->'allowedPriorities') <> 'array' then false
      else jsonb_array_length(p_policy->'allowedPriorities') between (case when p_policy->>'priority'='hidden' then 0 else 1 end) and 5
        and (select count(*)=count(distinct value) and coalesce(bool_and(jsonb_typeof(value)='string'
          and private.valid_priority(value #>> '{}')),true) from jsonb_array_elements(p_policy->'allowedPriorities'))
      end
  end;
$$;

create or replace function private.list_my_access_spaces() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_user uuid:=private.member_actor(); v_teams jsonb; v_events jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'role',m.role,'membershipKind',m.membership_kind,
    'isMine',m.role in ('owner','admin'),'canManage',m.role in ('owner','admin')) order by t.name,t.id),'[]'::jsonb)
    into v_teams from public.teams t join public.team_members m on m.team_id=t.id and m.user_id=v_user
    where m.status='active' and m.membership_kind='member';
  select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'teamId',e.team_id,'priorityMode',e.priority_mode,'name',e.name,'teamName',t.name,
    'teamRole',m.role,'role',case when participant.role='owner' then 'lead'
      else coalesce(participant.role,'runner') end,'status',e.status,'startsAt',e.starts_at,
    'isMine',private.can_manage_event(e.team_id,e.id),'canManage',private.can_manage_event(e.team_id,e.id),
    'isGuest',m.membership_kind='event_guest','membershipKind',m.membership_kind,'privacy',e.outsider_privacy,
    'canViewMemberProfiles',private.can_view_event_member_profiles(e.team_id,e.id))
    || case when participant.role='owner' or participant.team_role='owner'
      then jsonb_build_object('activityRole','owner') else '{}'::jsonb end
    order by e.starts_at nulls last,e.name,e.id),'[]'::jsonb)
    into v_events from public.team_members m
    join public.events e on e.team_id=m.team_id join public.teams t on t.id=e.team_id
    left join lateral (select p.role,p.team_role from private.event_participants(e.team_id,e.id) p
      where p.user_id=v_user) participant on true
    where m.user_id=v_user and m.status='active' and
      (participant.role is not null or private.has_day_event_access(e.team_id,e.id,v_user));
  return jsonb_build_object('teams',v_teams,'events',v_events);
end $$;

create or replace function public.field_snapshot(p_team_id uuid,p_event_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$ select private.field_edits_snapshot(p_team_id,p_event_id) || jsonb_build_object('priorityMode',
    (select e.priority_mode from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id))) $$;

create or replace function private.task_entry_add(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_source constant text:='stallrun.task-entry';
  v_command constant text:='task_entry_add';
  v_existing public.operation_receipts%rowtype;
  v_booth public.event_booths%rowtype;
  v_map public.event_maps%rowtype;
  v_day date;
  v_joined_id uuid;
  v_booth_name text;
  v_current_booth_name text;
  v_expected_booth_name text;
  v_info_url text;
  v_info_url_cleared boolean;
  v_note_version bigint;
  v_previous_note_text text;
  v_previous_note_images jsonb;
  v_hash text;
  v_name text;
  v_name_ref text;
  v_customer_id uuid;
  v_anchor_task_id uuid;
  v_priority text; v_priority_mode text;
  v_note_command jsonb:=p_command->'boothNote';
  v_note_text text;
  v_note_images jsonb;
  v_items jsonb:=p_command->'items';
  v_item jsonb;
  v_task_id uuid;
  v_request_id uuid;
  v_item_name text;
  v_quantity integer;
  v_price bigint;
  v_limit bigint;
  v_images jsonb;
  v_task_ids uuid[]:=array[]::uuid[];
  v_changes jsonb:='[]'::jsonb;
  v_revision bigint;
  v_response jsonb;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text)>131072
    or jsonb_typeof(p_command->'boothId') is distinct from 'string' or jsonb_typeof(v_items) is distinct from 'array' then
    raise exception 'Choose a booth and enter the products to purchase.' using errcode='22023';
  end if;
  if jsonb_array_length(v_items) not between 1 and 50 then
    raise exception 'Enter between one and fifty products.' using errcode='22023';
  end if;
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'An activity manager is required.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'An activity manager is required.' using errcode='42501';
  end if;
  select b.* into v_booth from public.event_booths b
  join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
  join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
  join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
  where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,(p_command->>'boothId')::uuid);
  if not found then
    raise exception 'Choose a booth from the current activity map.' using errcode='40001';
  end if;
  select * into strict v_map from public.event_maps m where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,v_booth.event_map_id);
  v_day:=v_map.event_day;
  if not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_day) then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;
  v_hash:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  select * into v_existing from public.operation_receipts r
    where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if (v_existing.actor_id,v_existing.command_type,v_existing.payload_hash) is distinct from (v_actor,v_command,v_hash) then
      raise exception 'This operation identifier has already been used.' using errcode='23505';
    end if;
    return v_existing.response;
  end if;
  if not private.task_entry_current_booth(v_booth,v_map) then
    raise exception 'Choose a booth from the current activity map.' using errcode='40001';
  end if;
  if p_command ? 'joinedBoothId' then
    if jsonb_typeof(p_command->'joinedBoothId') is distinct from 'string' then
      raise exception 'Select the two halves of the same booth.' using errcode='22023';
    end if;
    v_joined_id:=private.ensure_task_joined_booth(v_booth,(p_command->>'joinedBoothId')::uuid);
  end if;
  perform private.check_task_booth_overlap(p_team_id,p_event_id,v_booth.id,v_joined_id,null);
  if not private.task_entry_day_open(p_team_id,p_event_id,v_day) then
    raise exception 'The activity day no longer accepts requests.' using errcode='23514';
  end if;
  v_name:=private.task_entry_customer_name(private.demand_text(p_command->'customerName',1,200,'customer name'));
  select priority_mode into strict v_priority_mode from public.events where (team_id,id)=(p_team_id,p_event_id);
  v_priority:=case when p_command ? 'priority' then p_command->>'priority' else 'normal' end;
  if v_name='' or v_priority is null or not (private.event_priority_mode_allows(v_priority_mode,v_priority) or (v_priority_mode='off' and v_priority='normal')) then
    raise exception 'Enter a customer name and a valid priority.' using errcode='22023';
  end if;

  if p_command ? 'boothName' then
    v_booth_name:=private.demand_text(p_command->'boothName',1,200,'booth circle name');
    if private.task_entry_customer_name(v_booth_name)='' then
      raise exception 'Enter a booth circle name.' using errcode='22023';
    end if;
    if p_command ? 'expectedBoothName' and p_command->'expectedBoothName'<>'null'::jsonb then
      v_expected_booth_name:=private.demand_text(p_command->'expectedBoothName',1,200,'expected booth circle name');
    end if;
    -- The activity row lock serializes this check with other entry commands and map replacements.
    select c.booth_name into v_current_booth_name
      from private.activity_booth_circles c
      where (c.team_id,c.event_id,c.event_booth_id)=(p_team_id,p_event_id,v_booth.id)
        and c.joined_booth_id is not distinct from v_joined_id;
    if v_booth_name collate "C" is distinct from v_current_booth_name then
      if v_expected_booth_name collate "C" is distinct from v_current_booth_name then
        raise exception 'The booth circle name changed. Refresh before saving.' using errcode='40001';
      end if;
      insert into private.activity_booth_circles(team_id,event_id,event_booth_id,joined_booth_id,booth_name)
        values(p_team_id,p_event_id,v_booth.id,v_joined_id,v_booth_name)
      on conflict (team_id,event_id,event_booth_id,joined_booth_id) do update set booth_name=excluded.booth_name;
    end if;
  end if;

  if p_command ? 'boothInfoUrl' then
    v_info_url:=private.parse_booth_info_url_patch(p_command->'boothInfoUrl');
    v_info_url_cleared:=v_info_url is null;
    if v_joined_id is null then
      update public.event_booths b
        set info_url=v_info_url,info_url_cleared=v_info_url_cleared
        where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,v_booth.id)
          and (b.info_url,b.info_url_cleared) is distinct from (v_info_url,v_info_url_cleared);
    else
      update private.task_joined_booths j
        set info_url=v_info_url,info_url_cleared=v_info_url_cleared
        where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,v_joined_id)
          and (j.info_url,j.info_url_cleared) is distinct from (v_info_url,v_info_url_cleared);
    end if;
  end if;

  if v_note_command is not null then
    if jsonb_typeof(v_note_command) is distinct from 'object'
      or not (v_note_command ? 'version')
      or jsonb_typeof(v_note_command->'version') not in ('string','null') then
      raise exception 'Provide the current booth note version.' using errcode='22023';
    end if;
    if v_joined_id is null then
      select n.version,n.note,n.image_paths into v_note_version,v_previous_note_text,v_previous_note_images
      from private.booth_task_notes n where (n.team_id,n.event_id,n.event_booth_id)=(p_team_id,p_event_id,v_booth.id);
    else
      select j.version,j.note,j.image_paths into v_note_version,v_previous_note_text,v_previous_note_images
      from private.task_joined_booths j where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,v_joined_id);
    end if;
    if v_note_version::text is distinct from v_note_command->>'version' then
      raise exception 'The booth note changed. Refresh before saving.' using errcode='40001';
    end if;
    v_note_text:=private.demand_text(v_note_command->'text',0,2000,'booth note');
    v_note_images:=coalesce(v_previous_note_images,'[]'::jsonb)||
      private.task_entry_images(v_note_command->'images',p_team_id,p_event_id,v_booth.id,'note',v_actor);
    select coalesce(jsonb_agg(path order by position),'[]'::jsonb) into v_note_images from (
      select image.path,min(image.position) position from jsonb_array_elements_text(v_note_images) with ordinality image(path,position)
      group by image.path
    ) unique_images;
    if jsonb_array_length(v_note_images)>10 then
      raise exception 'Up to ten booth note images are allowed.' using errcode='22023';
    end if;
    if (v_note_text,v_note_images) is distinct from (coalesce(v_previous_note_text,''),coalesce(v_previous_note_images,'[]'::jsonb)) then
      if v_joined_id is null then
        insert into private.booth_task_notes as current_note(team_id,event_id,event_booth_id,note,image_paths,version)
          values(p_team_id,p_event_id,v_booth.id,v_note_text,v_note_images,1)
        on conflict (team_id,event_id,event_booth_id) do update set
          note=excluded.note,image_paths=excluded.image_paths,version=current_note.version+1;
      else
        update private.task_joined_booths j set note=v_note_text,image_paths=v_note_images,version=coalesce(j.version,0)+1
        where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,v_joined_id);
      end if;
    end if;
  end if;

  if p_command ? 'customerId' or p_command ? 'anchorTaskId' then
    if jsonb_typeof(p_command->'customerId') is distinct from 'string' then
      raise exception 'Invalid customer ID.' using errcode='22023';
    end if;
    begin
      v_customer_id:=(p_command->>'customerId')::uuid;
    exception when invalid_text_representation then
      raise exception 'Invalid customer ID.' using errcode='22023';
    end;
    if p_command ? 'anchorTaskId' then
      if jsonb_typeof(p_command->'anchorTaskId') is distinct from 'string' then
        raise exception 'Invalid anchor task ID.' using errcode='22023';
      end if;
      begin
        v_anchor_task_id:=(p_command->>'anchorTaskId')::uuid;
      exception when invalid_text_representation then
        raise exception 'Invalid anchor task ID.' using errcode='22023';
      end;
      perform 1 from public.booth_tasks t
        join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
        left join private.task_booth_request_edits e on (e.team_id,e.event_id,e.source_request_id)=(r.team_id,r.event_id,r.id)
        join private.demand_customers c on (c.team_id,c.id)=(t.team_id,coalesce(e.customer_id,r.customer_id))
        where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,v_anchor_task_id) and t.archived_at is null
          and c.id=v_customer_id and private.task_entry_customer_name(c.display_name)=v_name
        for update of t;
      if not found then
        raise exception 'The task customer changed. Refresh before saving.' using errcode='40001';
      end if;
    elsif not exists(select from private.demand_customers c where (c.team_id,c.id)=(p_team_id,v_customer_id)
      and private.task_entry_customer_name(c.display_name)=v_name) then
      raise exception 'The selected customer no longer matches.' using errcode='40001';
    end if;
  else
    select c.id into v_customer_id from private.demand_customers c
      where c.team_id=p_team_id and private.task_entry_customer_name(c.display_name)=v_name
      order by (c.source_system=v_source) desc,(c.source_system='stallrun.field.temporary'),c.id limit 1;
    if v_customer_id is null then
      v_name_ref:=encode(sha256(convert_to(v_name,'UTF8')),'hex');
      insert into private.demand_customers(team_id,source_system,customer_ref,display_name)
        values(p_team_id,v_source,v_name_ref,v_name) on conflict (team_id,source_system,customer_ref) do nothing;
      select c.id into v_customer_id from private.demand_customers c
        where (c.team_id,c.source_system,c.customer_ref)=(p_team_id,v_source,v_name_ref)
          and c.display_name=v_name;
      if v_customer_id is null then
        raise exception 'The customer name could not be matched.' using errcode='23505';
      end if;
    end if;
  end if;
  insert into private.customer_demands(team_id,event_id,id,event_booth_id,customer_id,priority)
    values(p_team_id,p_event_id,p_operation_id,v_booth.id,v_customer_id,v_priority);

  for v_item in select value from jsonb_array_elements(v_items) loop
    if jsonb_typeof(v_item) is distinct from 'object' or jsonb_typeof(v_item->'taskId') is distinct from 'string'
      or not (v_item ?& array['referenceUnitPriceMinor','maxUnitPriceMinor']) then
      raise exception 'Provide a task ID and prices for every product.' using errcode='22023';
    end if;
    v_task_id:=(v_item->>'taskId')::uuid;
    if v_task_id=any(v_task_ids) then
      raise exception 'Each product needs its own task ID.' using errcode='22023';
    end if;
    v_item_name:=private.task_entry_customer_name(private.demand_text(v_item->'name',1,300,'item name'));
    if v_item_name='' then
      raise exception 'Enter the product name.' using errcode='22023';
    end if;
    v_quantity:=private.field_integer(v_item->'quantity',1,1000000);
    v_price:=case when v_item->'referenceUnitPriceMinor'<>'null'::jsonb
      then private.field_integer(v_item->'referenceUnitPriceMinor',0,9007199254740991) end;
    v_limit:=case when v_item->'maxUnitPriceMinor'<>'null'::jsonb
      then private.field_integer(v_item->'maxUnitPriceMinor',0,9007199254740991) end;
    v_images:=private.task_entry_images(v_item->'images',p_team_id,p_event_id,v_booth.id,v_task_id::text,v_actor);
    insert into public.source_requests(team_id,event_id,source_system,external_request_id,raw_payload,payload_hash,
      requested_booth_code,item_name,quantity_requested,max_unit_price_minor,reference_unit_price_minor,priority,
      event_booth_id,resolved_at,customer_id,customer_demand_id,joined_booth_id)
    values(p_team_id,p_event_id,v_source,v_task_id::text,v_item,encode(sha256(convert_to(v_item::text,'UTF8')),'hex'),
      v_booth.normalized_booth_code,v_item_name,v_quantity,v_limit,v_price,v_priority,v_booth.id,now(),v_customer_id,p_operation_id,v_joined_id)
    returning id into v_request_id;
    insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id,field_request_images)
      values(v_task_id,p_team_id,p_event_id,v_request_id,v_booth.id,v_images);
    v_task_ids:=array_append(v_task_ids,v_task_id);
    v_changes:=v_changes||jsonb_build_array(
      jsonb_build_object('entity','source_request','entityId',v_request_id,'action','upsert'),
      jsonb_build_object('entity','booth_task','entityId',v_task_id,'action','upsert','eventDay',v_day));
  end loop;
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(p_team_id,p_event_id,p_operation_id,v_command,v_changes) returning revision into v_revision;
  v_response:=jsonb_build_object('taskIds',to_jsonb(v_task_ids),'revision',v_revision::text);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,v_actor,v_command,v_hash,'accepted',v_revision,v_response);
  return v_response;
end;
$$;

create or replace function private.task_booth_edit(
  p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_command constant text:='task_booth_edit';
  v_hash text;
  v_previous public.operation_receipts%rowtype;
  v_event_revision text;
  v_booth_id uuid;
  v_location private.field_task_locations%rowtype;
  v_booth_name text;
  v_previous_name text;
  v_info_url text;
  v_info_url_cleared boolean;
  v_previous_info_url text;
  v_note jsonb;
  v_note_text text;
  v_note_images jsonb;
  v_old_note_text text;
  v_old_note_images jsonb;
  v_items jsonb:=coalesce(p_command->'items','[]'::jsonb);
  v_item jsonb;
  v_task public.booth_tasks%rowtype;
  v_request public.source_requests%rowtype;
  v_priority_mode text;
  v_before private.task_booth_effective_requests%rowtype;
  v_after private.task_booth_effective_requests%rowtype;
  v_customer_name text;
  v_images jsonb;
  v_product_images jsonb;
  v_old_images jsonb;
  v_groups uuid[]:='{}';
  v_task_ids uuid[]:='{}';
  v_changes jsonb:='[]'::jsonb;
  v_shared boolean:=false;
  v_revision bigint;
  v_response jsonb;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text)>262144
    or (p_command-array['boothId','expectedEventRevision','boothName','boothNote','boothInfoUrl','catalogImages','items'])<>'{}'::jsonb
    or jsonb_typeof(p_command->'boothId') is distinct from 'string'
    or jsonb_typeof(p_command->'expectedEventRevision') is distinct from 'string'
    or p_command->>'expectedEventRevision' !~ '^[0-9]{1,19}$'
    or jsonb_typeof(v_items) is distinct from 'array' then
    raise exception 'Provide the booth and its current activity revision.' using errcode='22023';
  end if;
  if jsonb_array_length(v_items)>200
    or (select count(distinct value->>'taskId') from jsonb_array_elements(v_items))<>jsonb_array_length(v_items)
    or (jsonb_array_length(v_items)=0 and not (p_command ?| array['boothName','boothNote','boothInfoUrl','catalogImages'])) then
    raise exception 'Provide distinct edited task items or booth details.' using errcode='22023';
  end if;
  v_booth_id:=(p_command->>'boothId')::uuid;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'An activity manager is required.' using errcode='42501';
  end if;
  v_hash:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  select * into v_previous from public.operation_receipts r
    where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if (v_previous.actor_id,v_previous.command_type,v_previous.payload_hash) is distinct from (v_actor,v_command,v_hash) then
      raise exception 'This operation identifier has already been used.' using errcode='23505';
    end if;
    return v_previous.response;
  end if;
  select priority_mode,last_revision::text into strict v_priority_mode,v_event_revision from public.events e
    where (e.team_id,e.id)=(p_team_id,p_event_id);
  if v_event_revision is distinct from p_command->>'expectedEventRevision' then
    raise exception 'The activity changed. Refresh the booth before saving.' using errcode='40001';
  end if;
  select l.* into v_location from private.field_task_locations l
    where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,v_booth_id)
      and l.archived_at is null and l.mapped_booth_id is not null
    order by l.task_id limit 1;
  if not found or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_location.event_day) then
    raise exception 'The selected booth is unavailable.' using errcode='42501';
  end if;
  if not private.task_entry_day_open(p_team_id,p_event_id,v_location.event_day) then
    raise exception 'This activity day no longer accepts task edits.' using errcode='23514';
  end if;
  if p_command ? 'boothName' then
    if p_command->'boothName'<>'null'::jsonb then
      v_booth_name:=private.demand_text(p_command->'boothName',1,200,'booth circle name');
      if private.task_entry_customer_name(v_booth_name)='' then
        raise exception 'Enter a booth circle name or clear it.' using errcode='22023';
      end if;
    end if;
    select c.booth_name into v_previous_name from private.activity_booth_circles c
      where (c.team_id,c.event_id,c.event_booth_id)=(p_team_id,p_event_id,v_location.mapped_booth_id)
        and c.joined_booth_id is not distinct from v_location.joined_booth_id;
    if v_booth_name collate "C" is distinct from v_previous_name then
      if v_booth_name is null then
        delete from private.activity_booth_circles c
          where (c.team_id,c.event_id,c.event_booth_id)=(p_team_id,p_event_id,v_location.mapped_booth_id)
            and c.joined_booth_id is not distinct from v_location.joined_booth_id;
      else
        insert into private.activity_booth_circles(team_id,event_id,event_booth_id,joined_booth_id,booth_name)
          values(p_team_id,p_event_id,v_location.mapped_booth_id,v_location.joined_booth_id,v_booth_name)
          on conflict (team_id,event_id,event_booth_id,joined_booth_id) do update set booth_name=excluded.booth_name;
      end if;
      v_shared:=true;
    end if;
  end if;
  if p_command ? 'boothInfoUrl' then
    v_info_url:=private.parse_booth_info_url_patch(p_command->'boothInfoUrl');
    v_info_url_cleared:=v_info_url is null;
    if v_location.joined_booth_id is null then
      select private.effective_booth_info_url(b.info_url,b.info_url_cleared,d.booth_url)
        into v_previous_info_url
        from public.event_booths b
        left join private.demand_booth_details d
          on (d.team_id,d.event_id,d.event_booth_id)=(b.team_id,b.event_id,b.id)
        where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,v_location.mapped_booth_id);
      update public.event_booths b
        set info_url=v_info_url,info_url_cleared=v_info_url_cleared
        where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,v_location.mapped_booth_id)
          and (b.info_url,b.info_url_cleared) is distinct from (v_info_url,v_info_url_cleared);
    else
      select private.effective_booth_info_url(j.info_url,j.info_url_cleared,jd.booth_url)
        into v_previous_info_url
        from private.task_joined_booths j
        left join private.demand_joined_booth_details jd
          on (jd.team_id,jd.event_id,jd.joined_booth_id)=(j.team_id,j.event_id,j.id)
        where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,v_location.joined_booth_id);
      update private.task_joined_booths j
        set info_url=v_info_url,info_url_cleared=v_info_url_cleared
        where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,v_location.joined_booth_id)
          and (j.info_url,j.info_url_cleared) is distinct from (v_info_url,v_info_url_cleared);
    end if;
    if v_info_url collate "C" is distinct from v_previous_info_url then
      v_shared:=true;
    end if;
  end if;
  if p_command ?| array['boothNote','catalogImages'] then
    v_note:=p_command->'boothNote';
    if p_command ? 'boothNote' and (jsonb_typeof(v_note) is distinct from 'object'
      or (v_note-array['text','images'])<>'{}'::jsonb or not (v_note ? 'text')
      or (p_command ? 'catalogImages' and v_note ? 'images')) then
      raise exception 'Provide booth note text and one list of catalog images.' using errcode='22023';
    end if;
    if v_location.joined_booth_id is null then
      select n.note,n.image_paths into v_old_note_text,v_old_note_images from private.booth_task_notes n
        where (n.team_id,n.event_id,n.event_booth_id)=(p_team_id,p_event_id,v_location.mapped_booth_id);
    else
      select j.note,j.image_paths into strict v_old_note_text,v_old_note_images from private.task_joined_booths j
        where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,v_location.joined_booth_id);
    end if;
    v_note_text:=case when p_command ? 'boothNote' then private.demand_text(v_note->'text',0,2000,'customer booth note')
      else coalesce(v_old_note_text,'') end;
    v_note_images:=coalesce(v_old_note_images,'[]'::jsonb);
    if p_command ? 'catalogImages' then
      v_note_images:=private.edit_activity_booth_catalog(p_team_id,p_event_id,v_location.mapped_booth_id,
        v_location.joined_booth_id,v_actor,p_command->'catalogImages',v_note_images);
      v_shared:=true;
    elsif v_note ? 'images' then
      v_note_images:=private.task_booth_edit_images(v_note->'images',v_old_note_images,p_team_id,p_event_id,v_location.mapped_booth_id,null,v_actor);
    end if;
    if (v_note_text,v_note_images) is distinct from (coalesce(v_old_note_text,''),coalesce(v_old_note_images,'[]'::jsonb)) then
      if v_location.joined_booth_id is null then
        insert into private.booth_task_notes as current_note(team_id,event_id,event_booth_id,note,image_paths,version)
          values(p_team_id,p_event_id,v_location.mapped_booth_id,v_note_text,v_note_images,1)
          on conflict (team_id,event_id,event_booth_id) do update
            set note=excluded.note,image_paths=excluded.image_paths,version=current_note.version+1;
      else
        update private.task_joined_booths j set note=v_note_text,image_paths=v_note_images,version=coalesce(j.version,0)+1
          where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,v_location.joined_booth_id);
      end if;
      v_shared:=true;
    end if;
  end if;

  for v_item in select value from jsonb_array_elements(v_items) order by value->>'taskId' loop
    if jsonb_typeof(v_item) is distinct from 'object'
      or (v_item-array['taskId','version','customerName','itemName','quantityRequested','referenceUnitPriceMinor',
        'maxUnitPriceMinor','priority','note','images','productImages'])<>'{}'::jsonb
      or (v_item ?& array['images','productImages'])
      or jsonb_typeof(v_item->'taskId') is distinct from 'string'
      or jsonb_typeof(v_item->'version') is distinct from 'string' then
      raise exception 'Provide each edited task and its current version.' using errcode='22023';
    end if;
    select t.* into v_task from public.booth_tasks t
      join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
      where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,(v_item->>'taskId')::uuid)
        and l.booth_group_id=v_booth_id and l.archived_at is null;
    if not found then raise exception 'The edited task does not belong to this booth.' using errcode='42501'; end if;
    if v_task.version::text is distinct from v_item->>'version' then
      raise exception 'The task changed. Refresh the booth before saving.' using errcode='40001';
    end if;
    select * into strict v_request from public.source_requests r
      where (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,v_task.source_request_id);
    select * into strict v_before from private.task_booth_effective_requests r
      where (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,v_task.source_request_id);
    v_after:=v_before;
    if v_item ? 'customerName' then
      v_customer_name:=private.task_entry_customer_name(private.demand_text(v_item->'customerName',1,200,'customer name'));
      if v_customer_name='' then raise exception 'Enter the customer name.' using errcode='22023'; end if;
      if not exists(select 1 from private.demand_customers c where (c.team_id,c.id)=(p_team_id,v_before.customer_id)
        and c.display_name=v_customer_name) then
        v_after.customer_id:=private.task_booth_edit_customer(p_team_id,v_customer_name);
      end if;
    end if;
    if v_item ? 'itemName' then
      v_after.item_name:=private.task_entry_customer_name(private.demand_text(v_item->'itemName',1,300,'item name'));
      if v_after.item_name='' then raise exception 'Enter the product name.' using errcode='22023'; end if;
    end if;
    if v_item ? 'quantityRequested' then
      v_after.quantity_requested:=private.field_integer(v_item->'quantityRequested',0,1000000);
    end if;
    if v_item ? 'referenceUnitPriceMinor' then
      v_after.has_reference_price:=true;
      v_after.reference_unit_price_minor:=case when v_item->'referenceUnitPriceMinor'<>'null'::jsonb
        then private.field_integer(v_item->'referenceUnitPriceMinor',0,9007199254740991) end;
    end if;
    if v_item ? 'maxUnitPriceMinor' then
      v_after.max_unit_price_minor:=case when v_item->'maxUnitPriceMinor'<>'null'::jsonb
        then private.field_integer(v_item->'maxUnitPriceMinor',0,9007199254740991) end;
    end if;
    if v_item ? 'priority' then
      v_after.priority:=v_item->>'priority';
      if v_after.priority is null or not private.valid_priority(v_after.priority)
        or (v_after.priority is distinct from v_before.priority and not private.event_priority_mode_allows(v_priority_mode,v_after.priority)) then
        raise exception 'Choose a valid task priority.' using errcode='22023';
      end if;
    end if;
    if (v_after.customer_id,v_after.item_name,v_after.quantity_requested,v_after.has_reference_price,
      v_after.reference_unit_price_minor,v_after.max_unit_price_minor,v_after.priority) is distinct from
      (v_before.customer_id,v_before.item_name,v_before.quantity_requested,v_before.has_reference_price,
      v_before.reference_unit_price_minor,v_before.max_unit_price_minor,v_before.priority)
      and (v_task.execution_status='done' or exists(select 1 from public.purchase_records p
        where (p.team_id,p.event_id,p.task_id)=(p_team_id,p_event_id,v_task.id))
        or private.field_settlement_pending_arrival(p_team_id,p_event_id,v_task.id,v_location.event_day)) then
      raise exception 'Purchased task demand values cannot be changed.' using errcode='23514';
    end if;
    if v_request.customer_demand_id is not null and (v_after.customer_id,v_after.priority) is distinct from
      (v_before.customer_id,v_before.priority) then
      v_groups:=array_append(v_groups,v_request.customer_demand_id);
    end if;
    if v_item ? 'note' then
      v_after.note:=case when v_item->'note'<>'null'::jsonb then
        nullif(private.demand_text(v_item->'note',0,2000,'customer booth note'),'') end;
    end if;
    v_images:=v_task.field_request_images;
    v_product_images:=v_task.field_product_images;
    if v_item ? 'productImages' or (v_item ? 'images' and v_request.customer_demand_id is not null) then
      v_product_images:=private.validate_task_product_images(coalesce(v_item->'productImages',v_item->'images'),
        v_task,v_request,v_actor);
    elsif v_item ? 'images' then
      if (v_task.event_booth_id,v_request.joined_booth_id) is distinct from
        (v_location.mapped_booth_id,v_location.joined_booth_id)
        or exists(select 1 from jsonb_array_elements_text(v_task.field_product_images) i(value) where v_item->'images' ? i.value) then
        raise exception 'Edit the catalog at the original activity booth.' using errcode='42501';
      end if;
      select coalesce(jsonb_agg(coalesce(i->>'path',i->>'url')),'[]'::jsonb) into v_old_images
        from jsonb_array_elements(private.field_demand_image_projection(v_request.request_images,v_task.field_request_images)) i;
      v_images:=private.task_booth_edit_images(v_item->'images',v_old_images,p_team_id,p_event_id,null,v_task.id,v_actor);
    end if;
    if v_after is distinct from v_before then
      insert into private.task_booth_request_edits(team_id,event_id,source_request_id,customer_id,item_name,quantity_requested,
        has_reference_price,reference_unit_price_minor,max_unit_price_minor,priority,note)
      values(p_team_id,p_event_id,v_task.source_request_id,v_after.customer_id,v_after.item_name,v_after.quantity_requested,
        v_after.has_reference_price,v_after.reference_unit_price_minor,v_after.max_unit_price_minor,v_after.priority,v_after.note)
      on conflict (team_id,event_id,source_request_id) do update set
        customer_id=excluded.customer_id,item_name=excluded.item_name,quantity_requested=excluded.quantity_requested,
        has_reference_price=excluded.has_reference_price,reference_unit_price_minor=excluded.reference_unit_price_minor,
        max_unit_price_minor=excluded.max_unit_price_minor,priority=excluded.priority,note=excluded.note;
    end if;
    if v_after is distinct from v_before or (v_images,v_product_images) is distinct from
      (v_task.field_request_images,v_task.field_product_images) then
      update public.booth_tasks t set version=version+1,updated_at=clock_timestamp(),
        field_request_images=v_images,field_product_images=v_product_images
        where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,v_task.id);
      v_task_ids:=array_append(v_task_ids,v_task.id);
      v_changes:=v_changes||jsonb_build_array(jsonb_build_object(
        'entity','booth_task','entityId',v_task.id,'taskId',v_task.id,'action','upsert',
        'eventDay',v_location.event_day,'boothCode',v_location.booth_code,'taskLabel',v_after.item_name,
        'changedFields',(select jsonb_agg(key order by key) from jsonb_object_keys(v_item-array['taskId','version']) key)));
    end if;
  end loop;

  if exists(
    select 1 from private.field_task_locations l
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(l.team_id,l.event_id,l.source_request_id)
    join private.task_booth_effective_requests effective on (effective.team_id,effective.event_id,effective.id)=(r.team_id,r.event_id,r.id)
    where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,v_booth_id) and l.archived_at is null
      and r.customer_demand_id=any(v_groups)
    group by r.customer_demand_id having count(distinct (effective.customer_id,effective.priority))>1
  ) then
    raise exception 'Update the customer and priority together for this booth demand group.' using errcode='23514';
  end if;
  if v_shared then
    v_changes:=v_changes||coalesce((select jsonb_agg(jsonb_build_object(
      'entity','booth_task','entityId',l.task_id,'taskId',l.task_id,'action','upsert',
      'eventDay',l.event_day,'boothCode',l.booth_code,'taskLabel',r.item_name) order by l.task_id)
      from private.field_task_locations l
      join private.task_booth_effective_requests r on (r.team_id,r.event_id,r.id)=(l.team_id,l.event_id,l.source_request_id)
      where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,v_booth_id)
        and l.archived_at is null and not (l.task_id=any(v_task_ids))), '[]'::jsonb);
  end if;
  if v_changes='[]'::jsonb then
    return jsonb_build_object('revision',v_event_revision,'taskIds','[]'::jsonb);
  end if;
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(p_team_id,p_event_id,p_operation_id,v_command,v_changes) returning revision into v_revision;
  v_response:=jsonb_build_object('revision',v_revision::text,'taskIds',to_jsonb(v_task_ids));
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,v_actor,v_command,v_hash,'accepted',v_revision,v_response);
  return v_response;
end;
$$;

create or replace function private.demand_import_plan_by_date(p_team uuid,p_event uuid,p_document jsonb,p_overrides jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  v_source text;
  v_customers jsonb := '{}';
  v_booths jsonb := '{}';
  v_notes jsonb := '{}';
  v_seen_pairs jsonb := '{}';
  v_seen_ids jsonb := '{}';
  v_rows jsonb := '[]';
  v_row jsonb;
  v_ref text;
  v_customer_ref text;
  v_name text;
  v_customer_id uuid;
  v_booth_ref text;
  v_code text;
  v_venue text;
  v_hall text;
  v_event_day date;
  v_booth jsonb;
  v_resolved jsonb;
  v_target uuid;
  v_joined_b uuid;
  v_override_text text;
  v_booth_images jsonb;
  v_booth_url text;
  v_stored_images jsonb;
  v_stored_url text;
  v_stored_note text;
  v_pair_id uuid;
  v_note_key text;
  v_booth_note text;
  v_item text;
  v_unit text;
  v_priority text;
  v_priority_mode text := (select e.priority_mode from public.events e where (e.team_id,e.id)=(p_team,p_event));
  v_note text;
  v_request_images jsonb;
  v_quantity numeric;
  v_price numeric;
  v_normalized jsonb;
  v_hash text;
  v_existing public.source_requests%rowtype;
  v_status text;
  v_can_commit boolean := true;
begin
  if jsonb_typeof(p_document) is distinct from 'object' or octet_length(p_document::text)>524288
    or p_document->>'format' is distinct from 'stallrun.demand-import.v2'
    or p_document->>'currency' is distinct from 'JPY'
    or jsonb_typeof(p_overrides) is distinct from 'object' or octet_length(p_overrides::text)>65536 then
    raise exception 'Provide a valid v2 demand file and booth overrides.' using errcode='22023';
  end if;
  v_source := private.demand_ref(p_document->'sourceSystem',80,'sourceSystem');
  if jsonb_typeof(p_document->'customers') is distinct from 'array'
    or jsonb_typeof(p_document->'booths') is distinct from 'array'
    or jsonb_typeof(p_document->'requests') is distinct from 'array'
    or jsonb_typeof(coalesce(p_document->'boothCustomerNotes','[]')) is distinct from 'array' then
    raise exception 'Demand lists must be JSON arrays.' using errcode='22023';
  end if;
  if jsonb_array_length(p_document->'customers') not between 1 and 200
    or jsonb_array_length(p_document->'booths') not between 1 and 200
    or jsonb_array_length(p_document->'requests') not between 1 and 200
    or jsonb_array_length(coalesce(p_document->'boothCustomerNotes','[]'))>200 then
    raise exception 'The demand file exceeds the permitted row counts.' using errcode='22023';
  end if;

  for v_row in select value from jsonb_array_elements(p_document->'customers') loop
    v_ref := private.demand_ref(v_row->'customerRef',200,'customerRef');
    v_name := private.demand_text(v_row->'displayName',1,200,'displayName');
    if v_customers ? v_ref then raise exception 'Duplicate customer reference.' using errcode='22023'; end if;
    v_customers := v_customers || jsonb_build_object(v_ref,v_name);
  end loop;

  for v_row in select value from jsonb_array_elements(p_document->'booths') loop
    v_ref := private.demand_ref(v_row->'boothRef',200,'boothRef');
    if v_booths ? v_ref then raise exception 'Duplicate booth reference.' using errcode='22023'; end if;
    v_venue := private.demand_text(v_row->'venueName',1,200,'venueName');
    v_hall := private.demand_text(v_row->'hallName',1,120,'hallName');
    v_code := private.demand_text(v_row->'boothCode',1,80,'boothCode');
    v_event_day := null;
    if v_row ? 'eventDay' then
      if jsonb_typeof(v_row->'eventDay') is distinct from 'string' or v_row->>'eventDay' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        raise exception 'Provide a valid activity date.' using errcode='22023';
      end if;
      begin
        v_event_day := private.event_effective_day(p_team,p_event,(v_row->>'eventDay')::date);
      exception when invalid_datetime_format or datetime_field_overflow then
        raise exception 'Provide a valid activity date.' using errcode='22023';
      end;
    end if;
    v_booth_images := private.demand_images(v_row->'boothImage');
    v_booth_url := private.demand_booth_info_url(v_row);
    -- A selected joined suggestion must identify both halves of a candidate from this map search.
    -- Existing manual overrides are still a single physical booth UUID.
    if jsonb_typeof(p_overrides->v_ref)='object' then
      v_resolved := private.demand_resolve_booth(p_team,p_event,v_venue,v_hall,v_code,null,v_event_day);
      select candidate into v_booth from jsonb_array_elements(v_resolved->'candidates') candidate
        where p_overrides->v_ref = jsonb_build_object('eventBoothId',candidate->'eventBoothId',
          'joinedBoothBId',candidate->'joinedBoothBId') and candidate ? 'joinedBoothBId';
      if not found then raise exception 'Invalid joined booth override.' using errcode='22023'; end if;
      v_resolved := jsonb_build_object('status','ready','target',v_booth,'candidates',jsonb_build_array(v_booth));
    else
      v_override_text := p_overrides->>v_ref;
      if p_overrides ? v_ref and (jsonb_typeof(p_overrides->v_ref) is distinct from 'string'
        or v_override_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
        raise exception 'Invalid booth override.' using errcode='22023';
      end if;
      v_resolved := private.demand_resolve_booth(p_team,p_event,v_venue,v_hall,v_code,v_override_text::uuid,v_event_day);
    end if;
    if v_resolved->>'status'='invalid_override' then
      raise exception 'The selected booth is unavailable in this activity.' using errcode='22023';
    end if;
    v_booths := v_booths || jsonb_build_object(v_ref,v_resolved||jsonb_build_object(
      'boothCode',v_code,'eventDay',coalesce(v_resolved->'target'->>'eventDay',v_event_day::text),'venueName',v_venue,'hallName',v_hall,'boothImage',v_booth_images,'boothURL',v_booth_url));
  end loop;
  if exists (select 1 from jsonb_object_keys(p_overrides) k where not v_booths ? k) then
    raise exception 'The file does not contain an overridden booth reference.' using errcode='22023';
  end if;

  for v_row in select value from jsonb_array_elements(coalesce(p_document->'boothCustomerNotes','[]')) loop
    v_booth_ref := private.demand_ref(v_row->'boothRef',200,'boothRef');
    v_customer_ref := private.demand_ref(v_row->'customerRef',200,'customerRef');
    v_note_key := jsonb_build_array(v_booth_ref,v_customer_ref)::text;
    if not v_booths ? v_booth_ref or not v_customers ? v_customer_ref or v_notes ? v_note_key then
      raise exception 'Invalid or duplicate customer booth note.' using errcode='22023';
    end if;
    v_notes := v_notes || jsonb_build_object(v_note_key,private.demand_text(v_row->'note',1,2000,'customer booth note'));
  end loop;

  for v_row in select value from jsonb_array_elements(p_document->'requests') loop
    v_ref := private.demand_ref(v_row->'externalRequestId',200,'externalRequestId');
    v_booth_ref := private.demand_ref(v_row->'boothRef',200,'boothRef');
    v_customer_ref := private.demand_ref(v_row->'customerRef',200,'customerRef');
    if v_seen_ids ? v_ref or not v_booths ? v_booth_ref or not v_customers ? v_customer_ref then
      raise exception 'Invalid or duplicate demand reference.' using errcode='22023';
    end if;
    v_seen_ids := v_seen_ids || jsonb_build_object(v_ref,true);
    v_booth := v_booths->v_booth_ref;
    v_name := v_customers->>v_customer_ref;
    select * into v_existing from public.source_requests r where
      (r.team_id,r.event_id,r.source_system,r.external_request_id)=(p_team,p_event,v_source,v_ref);

    -- After a numbering change, only this previously imported request owns its preserved target.
    -- New requests at the same boothRef use the current map's own match.
    if not (p_overrides ? v_booth_ref) and v_existing.requested_booth_code=v_booth->>'boothCode' then
      select jsonb_build_object('eventBoothId',a.id,'eventDay',m.event_day,'venueName',v.name,'hallName',h.name)
        || case when v_existing.joined_booth_id is null then jsonb_build_object('boothCode',a.normalized_booth_code)
          else jsonb_build_object('joinedBoothBId',b.id,'boothCode',
            private.joined_booth_code(a.normalized_booth_code,a.unit_suffix,b.normalized_booth_code,b.unit_suffix)) end
      into v_resolved
      from public.event_booths a
      join public.event_maps m on (m.team_id,m.event_id,m.id)=(a.team_id,a.event_id,a.event_map_id)
      left join private.task_joined_booths j on (j.team_id,j.event_id,j.event_map_id,j.booth_a_id,j.id)
        =(a.team_id,a.event_id,m.id,a.id,v_existing.joined_booth_id)
      left join public.event_booths b on (b.team_id,b.event_id,b.event_map_id,b.id)=(j.team_id,j.event_id,m.id,j.booth_b_id)
      join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
      join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
      where (a.team_id,a.event_id,a.id)=(p_team,p_event,v_existing.event_booth_id)
        and m.event_day is not distinct from (v_booth->>'eventDay')::date
        and private.demand_location_key(v.name)=private.demand_location_key(v_booth->>'venueName')
        and private.demand_location_key(h.name)=private.demand_location_key(v_booth->>'hallName')
        and private.task_entry_current_booth(a,m)
        and (v_existing.joined_booth_id is null or (b.id is not null and private.task_entry_current_booth(b,m)));
      if found then
        v_booth := v_booth || jsonb_build_object('status','ready','target',v_resolved,'candidates',jsonb_build_array(v_resolved));
      end if;
    end if;
    v_target := (v_booth->'target'->>'eventBoothId')::uuid;
    v_joined_b := (v_booth#>>'{target,joinedBoothBId}')::uuid;
    v_item := private.demand_text(v_row->'itemName',1,300,'itemName');
    v_unit := private.demand_text(v_row->'unitLabel',1,24,'unitLabel');
    v_priority := private.demand_text(coalesce(v_row->'priority','"normal"'::jsonb),1,10,'priority');
    v_note := private.demand_text(coalesce(v_row->'note','""'::jsonb),0,2000,'note');
    v_request_images := private.demand_images(v_row->'requestImage');
    v_note_key := jsonb_build_array(v_booth_ref,v_customer_ref)::text;
    v_seen_pairs := v_seen_pairs || jsonb_build_object(v_note_key,true);
    v_booth_note := v_notes->>v_note_key;

    if jsonb_typeof(v_row->'quantityRequested') is distinct from 'number'
      or coalesce(jsonb_typeof(v_row->'maxUnitPriceMinor'),'absent') not in ('number','null')
      or private.valid_priority(v_priority) is not true then
      raise exception 'Invalid quantity, price or priority.' using errcode='22023';
    end if;
    v_quantity := (v_row->>'quantityRequested')::numeric;
    v_price := (v_row->>'maxUnitPriceMinor')::numeric;
    if v_quantity not between 1 and 1000000 or trunc(v_quantity)<>v_quantity
      or (v_price is not null and (v_price not between 0 and 9007199254740991 or trunc(v_price)<>v_price)) then
      raise exception 'Demand quantities and prices must be bounded integers.' using errcode='22023';
    end if;

    v_normalized := jsonb_build_object('customerRef',v_customer_ref,'customerName',v_name,'eventBoothId',v_target,
      'itemName',v_item,'unitLabel',v_unit,'quantityRequested',v_quantity::integer,'maxUnitPriceMinor',v_price::bigint,
      'priority',v_priority,'note',v_note,'requestImage',v_request_images)
      || case when v_joined_b is not null then jsonb_build_object('joinedBoothBId',v_joined_b) else '{}'::jsonb end;
    v_hash := encode(sha256(convert_to(v_normalized::text,'UTF8')),'hex');
    v_status := v_booth->>'status';
    if v_status='ready' then
      select c.id into v_customer_id from private.demand_customers c where
        (c.team_id,c.source_system,c.customer_ref)=(p_team,v_source,v_customer_ref);
      if v_joined_b is null then
        select d.images,d.booth_url into v_stored_images,v_stored_url from private.demand_booth_details d
        where (d.team_id,d.event_id,d.event_booth_id)=(p_team,p_event,v_target);
        select n.note into v_stored_note from private.demand_booth_customer_notes n
        where (n.team_id,n.event_id,n.event_booth_id,n.customer_id)=(p_team,p_event,v_target,v_customer_id);
      else
        select j.id into v_pair_id from private.task_joined_booths j
        where (j.team_id,j.event_id,j.booth_a_id,j.booth_b_id)=(p_team,p_event,v_target,v_joined_b);
        select d.images,d.booth_url into v_stored_images,v_stored_url from private.demand_joined_booth_details d
        where (d.team_id,d.event_id,d.joined_booth_id)=(p_team,p_event,v_pair_id);
        select n.note into v_stored_note from private.demand_joined_booth_customer_notes n
        where (n.team_id,n.event_id,n.joined_booth_id,n.customer_id)=(p_team,p_event,v_pair_id,v_customer_id);
      end if;
      if exists (select 1 from private.demand_customers c where c.id=v_customer_id and c.display_name<>v_name)
        or (v_stored_images is not null and (
          (v_booth->'boothImage'<>'[]'::jsonb and v_stored_images is distinct from v_booth->'boothImage')
          or (v_booth->>'boothURL' is not null and v_stored_url is distinct from v_booth->>'boothURL')))
        or v_booth_note<>v_stored_note then
        v_status := 'conflict';
      elsif v_existing.id is not null then
        v_status := case when v_existing.payload_hash=v_hash and v_existing.event_booth_id=v_target
          and ((v_joined_b is null and v_existing.joined_booth_id is null) or exists (
            select 1 from private.task_joined_booths j where (j.team_id,j.event_id,j.id,j.booth_a_id,j.booth_b_id)
              = (p_team,p_event,v_existing.joined_booth_id,v_target,v_joined_b)))
          and exists (select 1 from public.booth_tasks t where
            (t.team_id,t.event_id,t.source_request_id)=(p_team,p_event,v_existing.id))
          and ((v_booth->'boothImage'='[]'::jsonb and v_booth->>'boothURL' is null) or v_stored_images is not null)
          and (v_booth_note is null or v_stored_note is not null)
          then 'duplicate' else 'conflict' end;
      elsif v_joined_b is not null and exists (
        select 1 from private.field_task_locations l where (l.team_id,l.event_id)=(p_team,p_event)
          and l.archived_at is null and l.joined_booth_id is null and l.mapped_booth_id in (v_target,v_joined_b)
      ) or v_joined_b is null and exists (
        select 1 from private.task_joined_booths j join private.field_task_locations l
          on (l.team_id,l.event_id,l.joined_booth_id)=(j.team_id,j.event_id,j.id)
        where (j.team_id,j.event_id)=(p_team,p_event) and v_target in (j.booth_a_id,j.booth_b_id) and l.archived_at is null
      ) then
        v_status := 'conflict';
        v_normalized := v_normalized || '{"conflictReason":"occupied_half"}'::jsonb;
      end if;
    end if;
    if v_status <> 'duplicate' and not (private.event_priority_mode_allows(v_priority_mode,v_priority)
      or (v_priority_mode='off' and v_priority='normal')) then
      raise exception 'Invalid quantity, price or priority.' using errcode='22023';
    end if;
    v_can_commit := v_can_commit and v_status in ('ready','duplicate');
    v_rows := v_rows || jsonb_build_array(v_normalized||jsonb_build_object(
      'externalRequestId',v_ref,'boothRef',v_booth_ref,'venueName',v_booth->>'venueName',
      'hallName',v_booth->>'hallName','requestedBoothCode',v_booth->>'boothCode',
      'boothCode',v_booth->>'boothCode',
      'eventDay',v_booth->>'eventDay','status',v_status,
      'candidates',v_booth->'candidates','payloadHash',v_hash,'boothCustomerNote',v_booth_note,
      'boothImage',v_booth->'boothImage','boothURL',v_booth->>'boothURL','original',v_row));
  end loop;
  -- Compare actual request targets after replay resolution. Unused booth definitions
  -- still reserve their map targets; different references may never share a half.
  if exists (
    with targets as (
      select r->>'boothRef' ref,r target from jsonb_array_elements(v_rows) r
      union all
      select b.key,b.value->'target' from jsonb_each(v_booths) b
      where not exists (select 1 from jsonb_array_elements(v_rows) r where r->>'boothRef'=b.key)
    )
    select 1 from targets cross join lateral (values (target->>'eventBoothId'),(target->>'joinedBoothBId')) halves(id)
    where id is not null group by id having min(ref)<>max(ref)
  ) then raise exception 'Multiple booth references resolve to the same booth.' using errcode='22023'; end if;
  if exists (select 1 from jsonb_object_keys(v_notes) k where not v_seen_pairs ? k) then
    raise exception 'A booth customer note has no matching request.' using errcode='22023';
  end if;

  return jsonb_build_object('canCommit',v_can_commit,'rows',v_rows);
end;
$$;

create or replace function private.list_customer_portal_links(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.customer_portal_manager(p_team_id,p_event_id);
  v_team_member boolean;
  v_result jsonb;
begin
  v_team_member:=exists(select from public.team_members m where (m.team_id,m.user_id)=(p_team_id,v_actor)
    and m.membership_kind='member' and m.status='active');
  with links as materialized (
    select l.customer_id,l.created_at,l.id,l.revoked_at,private.customer_portal_link_summary(l,true) summary
    from private.customer_portal_links l where (l.team_id,l.event_id)=(p_team_id,p_event_id)
  ), counts as (
    select r.customer_id,count(*) tasks,count(*) filter (where t.result_status<>'not_recorded' or exists(
      select from public.purchase_records p where (p.team_id,p.event_id,p.task_id)=(t.team_id,t.event_id,t.id))) recorded
    from public.booth_tasks t join private.task_booth_effective_requests r
      on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    where (t.team_id,t.event_id)=(p_team_id,p_event_id) and t.archived_at is null group by r.customer_id
  ), recent as (
    select a.*,c.display_name customer_name,case when a.actor_kind='manager' then coalesce(nullif(tm.display_name,''),'成员')
      else '客户自主维护（'||coalesce(nullif(c.display_name,''),'客户')||'）' end actor_name
    from private.customer_portal_events a
    join private.demand_customers c on (c.team_id,c.id)=(a.team_id,a.customer_id)
    left join public.team_members tm on (tm.team_id,tm.user_id)=(a.team_id,a.actor_user_id)
    where (a.team_id,a.event_id)=(p_team_id,p_event_id)
      and a.event_kind in ('link_created','link_rotated','link_updated','link_revoked',
        'portal_accessed','demand_added','demand_edited','demand_removed')
    order by a.occurred_at desc,a.id limit 50
  ), extended_recent as (
    select a.*,c.display_name customer_name,case when a.actor_kind='manager' then coalesce(nullif(tm.display_name,''),'成员')
      else '客户自主维护（'||coalesce(nullif(c.display_name,''),'客户')||'）' end actor_name
    from private.customer_portal_events a
    join private.demand_customers c on (c.team_id,c.id)=(a.team_id,a.customer_id)
    left join public.team_members tm on (tm.team_id,tm.user_id)=(a.team_id,a.actor_user_id)
    where (a.team_id,a.event_id)=(p_team_id,p_event_id)
    order by a.occurred_at desc,a.id limit 50
  )
  select jsonb_build_object('eventId',e.id,'eventName',e.name,'eventPriorityMode',e.priority_mode,'eventStatus',case when e.status='settling' then 'active' else e.status end,
    'isTeamMember',v_team_member,
    'eventSettings',private.customer_portal_event_settings_json(p_team_id,p_event_id),
    'profiles',coalesce((select jsonb_agg(private.customer_portal_profile_json(p)
      order by p.is_default desc,p.updated_at desc,p.id) from private.customer_portal_profiles p
      where (p.team_id,p.event_id)=(p_team_id,p_event_id) and p.archived_at is null),'[]'::jsonb),
    'chatRooms',coalesce((select jsonb_agg(private.field_chat_room_json(r,v.name)
      order by case r.kind when 'main' then 0 when 'day' then 1 else 2 end, r.event_day nulls first, v.name nulls first, r.id)
      from private.field_chat_rooms r
      left join public.venues v on (v.team_id,v.id)=(r.team_id,r.venue_id)
      where (r.team_id,r.event_id)=(p_team_id,p_event_id)
        and private.customer_portal_chat_room_active(r)),'[]'::jsonb),
    'links',coalesce((select jsonb_agg(summary order by created_at desc,id) from links),'[]'::jsonb),
    'customers',coalesce((select jsonb_agg(jsonb_build_object('customerId',c.id,'customerName',c.display_name,
      'sourceSystem',case when c.source_system='stallrun.field.temporary' then 'stallrun.task-entry' else c.source_system end,
      'taskCount',coalesce(n.tasks,0),'recordedCount',coalesce(n.recorded,0),
      'activeLink',(select summary from links l where l.customer_id=c.id and l.revoked_at is null))
      order by scope.in_event desc,c.display_name,c.id) from private.demand_customers c left join counts n on n.customer_id=c.id
      cross join lateral (select coalesce(n.tasks,0)>0 or exists(select from links l where l.customer_id=c.id) as in_event) scope
      where c.team_id=p_team_id and not private.customer_portal_is_temporary_customer(p_team_id,c.id,c.source_system)
        and (v_team_member or scope.in_event)),'[]'::jsonb),
    'recentEvents',coalesce((select jsonb_agg(jsonb_build_object('id',id,'linkId',link_id,'customerId',customer_id,
      'customerName',customer_name,'eventKind',event_kind,'actorKind',actor_kind,'actorName',actor_name,
      'details',details,'occurredAt',occurred_at) order by occurred_at desc,id) from recent),'[]'::jsonb),
    'extendedRecentEvents',coalesce((select jsonb_agg(jsonb_build_object('id',id,'linkId',link_id,'customerId',customer_id,
      'customerName',customer_name,'eventKind',event_kind,'actorKind',actor_kind,'actorName',actor_name,
      'details',details,'occurredAt',occurred_at) order by occurred_at desc,id) from extended_recent),'[]'::jsonb))
    into strict v_result from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);
  return v_result;
end $$;

create or replace function private.update_customer_portal_event_settings(p_team_id uuid,p_event_id uuid,p_operation_id uuid,
  p_expected_revision integer,p_settings jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.customer_portal_manager(p_team_id,p_event_id);
  v_scope text := 'manager:'||v_actor;
  v_hash text := private.customer_portal_payload_hash(jsonb_build_array(p_team_id,p_event_id,p_expected_revision,p_settings));
  v_result jsonb;
  v_existing private.customer_portal_event_settings;
  v_notice record;
  v_notice_version integer;
  v_expiry integer;
  v_profile_id uuid;
  v_profile_name text;
  v_grants jsonb;
  v_allow_realtime boolean;
  v_cutoff_locked boolean;
begin
  v_result := private.customer_portal_replay(v_scope,p_operation_id,'event_settings_updated',v_hash);
  if v_result is not null then return v_result; end if;
  if p_expected_revision is null or p_expected_revision<0 or jsonb_typeof(p_settings) is distinct from 'object'
    or p_settings-array['defaultAccessMode','defaultExpiryDays','fieldPolicy','notice','sourceProfileId','allowRealtimeImport','cutoffLocked','defaultChatPermissions']<>'{}'::jsonb
    or not (p_settings ?& array['defaultAccessMode','fieldPolicy','notice'])
    or (p_settings->>'defaultAccessMode' in ('read_only','editable')) is not true
    or (p_settings ? 'allowRealtimeImport' and jsonb_typeof(p_settings->'allowRealtimeImport') is distinct from 'boolean')
    or (p_settings ? 'cutoffLocked' and jsonb_typeof(p_settings->'cutoffLocked') is distinct from 'boolean')
    or not private.customer_portal_valid_field_policy(p_settings->'fieldPolicy') then
    raise exception 'Invalid portal event settings.' using errcode='22023';
  end if;
  perform private.customer_portal_check_event_priorities(p_team_id,p_event_id,p_settings->'fieldPolicy');
  if p_settings->'defaultExpiryDays'<>'null'::jsonb then
    v_expiry := private.field_integer(p_settings->'defaultExpiryDays',1,365);
  end if;
  select * into strict v_notice from private.customer_portal_parse_notice(p_settings->'notice',p_team_id,p_event_id,v_actor);
  if p_settings ? 'sourceProfileId' and p_settings->'sourceProfileId'<>'null'::jsonb then
    v_profile_id := private.customer_portal_uuid(p_settings->'sourceProfileId');
  end if;

  select * into v_existing from private.customer_portal_event_settings
    where (team_id,event_id)=(p_team_id,p_event_id) for update;
  if not (p_settings ? 'sourceProfileId') then
    v_profile_id := v_existing.source_profile_id;
    v_profile_name := v_existing.source_profile_name;
  elsif p_settings->'sourceProfileId'='null'::jsonb then
    v_profile_id := null;
    v_profile_name := null;
  else
    if v_existing.event_id is not null and v_existing.source_profile_id is not distinct from v_profile_id then
      v_profile_name := v_existing.source_profile_name;
    else
      select name into v_profile_name from private.customer_portal_profiles
        where (team_id,event_id,id)=(p_team_id,p_event_id,v_profile_id) and archived_at is null for key share;
      if not found then raise exception 'This portal profile is unavailable.' using errcode='42501'; end if;
    end if;
  end if;
  if coalesce(v_existing.revision,0) is distinct from p_expected_revision then
    raise exception 'Portal event settings changed. Refresh before saving.' using errcode='40001';
  end if;
  v_grants := case when p_settings ? 'defaultChatPermissions' then
    private.customer_portal_parse_chat_permissions(p_team_id,p_event_id,p_settings->'defaultChatPermissions')
    else coalesce(v_existing.default_chat_permissions,'[]'::jsonb) end;
  v_allow_realtime := case when p_settings ? 'allowRealtimeImport'
    then (p_settings->>'allowRealtimeImport')::boolean else coalesce(v_existing.allow_realtime_import,true) end;
  v_cutoff_locked := case when p_settings ? 'cutoffLocked'
    then (p_settings->>'cutoffLocked')::boolean else coalesce(v_existing.cutoff_locked,false) end;
  v_notice_version := coalesce(v_existing.notice_version,0);
  if v_notice.enabled and (v_existing.notice_enabled is distinct from true or v_notice_version=0
    or (v_existing.notice_title,v_existing.notice_body,v_existing.notice_images) is distinct from (v_notice.title,v_notice.body,v_notice.images)) then
    v_notice_version := v_notice_version+1;
  end if;
  insert into private.customer_portal_event_settings(team_id,event_id,default_access_mode,default_expiry_days,
    allow_realtime_import,cutoff_locked,default_chat_permissions,field_policy,
    notice_enabled,notice_title,notice_body,notice_images,notice_version,source_profile_id,source_profile_name,revision,updated_by,updated_at)
    values(p_team_id,p_event_id,p_settings->>'defaultAccessMode',v_expiry,v_allow_realtime,v_cutoff_locked,v_grants,p_settings->'fieldPolicy',
      v_notice.enabled,v_notice.title,v_notice.body,v_notice.images,v_notice_version,v_profile_id,v_profile_name,p_expected_revision+1,v_actor,clock_timestamp())
    on conflict (team_id,event_id) do update set default_access_mode=excluded.default_access_mode,
      default_expiry_days=excluded.default_expiry_days,allow_realtime_import=excluded.allow_realtime_import,
      default_chat_permissions=excluded.default_chat_permissions,cutoff_locked=excluded.cutoff_locked,field_policy=excluded.field_policy,notice_enabled=excluded.notice_enabled,
      notice_title=excluded.notice_title,notice_body=excluded.notice_body,notice_images=excluded.notice_images,notice_version=excluded.notice_version,
      source_profile_id=excluded.source_profile_id,source_profile_name=excluded.source_profile_name,revision=excluded.revision,
      updated_by=excluded.updated_by,updated_at=excluded.updated_at;
  v_result := jsonb_build_object('eventSettings',private.customer_portal_event_settings_json(p_team_id,p_event_id));
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(v_scope,p_operation_id,'event_settings_updated',v_hash,v_result);
  return v_result;
end $$;

create or replace function private.create_customer_portal_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,
  p_customer_id uuid default null,p_customer_name text default null,p_access_mode text default 'read_only',
  p_expires_at timestamptz default null,p_rotate boolean default false,
  p_expected_link_id uuid default null,p_expected_revision integer default null,
  p_field_policy_override jsonb default null,p_notice_override jsonb default null,
  p_realtime_mode text default 'keep',p_allow_realtime_import_override boolean default null,
  p_cutoff_locked boolean default null,p_chat_permissions_mode text default 'keep',p_chat_permissions jsonb default null,
  p_policy_mode text default null,p_notice_mode text default null) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.customer_portal_manager(p_team_id,p_event_id);
  v_scope text:='manager:'||v_actor;
  v_name text:=nullif(private.task_entry_customer_name(p_customer_name),'');
  v_duplicate_name constant text:='A customer with this name already exists. Select the customer from the list.';
  v_team_member boolean;
  v_hash text:=private.customer_portal_payload_hash(jsonb_build_array(p_team_id,p_event_id,p_customer_id,p_customer_name,
    p_access_mode,p_expires_at at time zone 'UTC',p_rotate,p_expected_link_id,p_expected_revision)
    || case when p_field_policy_override is null and p_notice_override is null then '[]'::jsonb
      else jsonb_build_array(p_field_policy_override,p_notice_override) end
    || case when p_realtime_mode='keep' and p_allow_realtime_import_override is null and p_cutoff_locked is null
      and p_chat_permissions_mode='keep' and p_chat_permissions is null then '[]'::jsonb
      else jsonb_build_array(p_realtime_mode,p_allow_realtime_import_override,p_cutoff_locked,p_chat_permissions_mode,p_chat_permissions) end
    || case when coalesce(p_policy_mode,'keep')='keep' and coalesce(p_notice_mode,'keep')='keep' then '[]'::jsonb
      else jsonb_build_array(coalesce(p_policy_mode,'keep'),coalesce(p_notice_mode,'keep')) end);
  v_result jsonb;
  v_receipt jsonb;
  v_customer uuid:=p_customer_id;
  v_source_system text;
  v_existing private.customer_portal_links;
  v_grants jsonb;
  v_policy_override jsonb;
  v_notice record;
  v_token text;
  v_link private.customer_portal_links;
begin
  v_result:=private.customer_portal_replay(v_scope,p_operation_id,'link_created',v_hash);
  if v_result is not null then
    select * into v_link from private.customer_portal_links
      where (team_id,event_id,id)=(p_team_id,p_event_id,(v_result #>> '{link,linkId}')::uuid);
    return jsonb_set(v_result, '{link,token}', case when found and v_link.revoked_at is null and v_link.token_ciphertext is not null
      then to_jsonb(private.customer_portal_decrypt(v_link.token_ciphertext)) else 'null'::jsonb end);
  end if;
  if (p_realtime_mode in ('keep','inherit','custom')) is not true
    or (p_realtime_mode='custom')<>(p_allow_realtime_import_override is not null)
    or (p_chat_permissions_mode in ('keep','inherit','custom')) is not true
    or (p_chat_permissions_mode='custom')<>(p_chat_permissions is not null) then
    raise exception 'Invalid override mode or value.' using errcode='22023';
  end if;
  if p_chat_permissions_mode='custom' then
    v_grants:=private.customer_portal_parse_chat_permissions(p_team_id,p_event_id,p_chat_permissions);
  end if;
  if coalesce(p_policy_mode,'keep') not in ('keep','inherit','custom') or coalesce(p_notice_mode,'keep') not in ('keep','inherit','custom')
    or (p_policy_mode='custom' and p_field_policy_override is null) or (p_policy_mode='inherit' and p_field_policy_override is not null)
    or (p_notice_mode='custom' and p_notice_override is null) or (p_notice_mode='inherit' and p_notice_override is not null) then
    raise exception 'Invalid policy or notice override mode or value.' using errcode='22023';
  end if;
  if p_field_policy_override is not null and not private.customer_portal_valid_field_policy(p_field_policy_override) then
    raise exception 'Invalid field policy override.' using errcode='22023';
  end if;
  perform private.customer_portal_check_event_priorities(p_team_id,p_event_id,p_field_policy_override);
  if p_notice_override is not null then
    select * into strict v_notice from private.customer_portal_parse_notice(p_notice_override,p_team_id,p_event_id,v_actor);
  end if;
  perform private.customer_portal_settings(p_access_mode,p_expires_at);
  if (p_customer_id is null)=(v_name is null) or p_rotate is null then
    raise exception 'Choose one customer or enter one name.' using errcode='22023';
  end if;
  if p_rotate and (p_expected_link_id is null or p_expected_revision is null or p_expected_revision<=0) then
    raise exception 'Choose the current link and revision before rotating.' using errcode='22023';
  elsif not p_rotate and (p_expected_link_id is not null or p_expected_revision is not null) then
    raise exception 'Link expectations apply only to rotation.' using errcode='22023';
  end if;
  v_team_member:=exists(select from public.team_members tm where (tm.team_id,tm.user_id)=(p_team_id,v_actor)
    and tm.membership_kind='member' and tm.status='active');
  if p_customer_id is null then
    v_name:=nullif(private.task_entry_customer_name(private.demand_text(to_jsonb(p_customer_name),1,200,'customer name')),'');
  end if;
  if not v_team_member then
    with event_customers as (
      select q.customer_id from public.booth_tasks t join private.task_booth_effective_requests q
        on (q.team_id,q.event_id,q.id)=(t.team_id,t.event_id,t.source_request_id)
      where (t.team_id,t.event_id)=(p_team_id,p_event_id) and t.archived_at is null
      union
      select l.customer_id from private.customer_portal_links l where (l.team_id,l.event_id)=(p_team_id,p_event_id)
    )
    select c.id,c.source_system into v_customer,v_source_system
    from event_customers ec join private.demand_customers c on (c.team_id,c.id)=(p_team_id,ec.customer_id)
    where c.id=p_customer_id or (p_customer_id is null and not private.customer_portal_is_temporary_customer(p_team_id,c.id,c.source_system)
      and private.customer_portal_name_for_match(c.display_name)=private.customer_portal_name_for_match(v_name))
    limit 1;
    if p_customer_id is null then
      if found then raise exception using errcode='23505',message=v_duplicate_name; end if;
      raise exception 'Only team members can create new customer records.' using errcode='42501';
    elsif not found then
      raise exception 'This customer is unavailable.' using errcode='42501';
    end if;
  elsif p_customer_id is null then
    if exists(select from private.demand_customers c where c.team_id=p_team_id
      and private.customer_portal_name_for_match(c.display_name)=private.customer_portal_name_for_match(v_name)
      and not private.customer_portal_is_temporary_customer(p_team_id,c.id,c.source_system)) then
      raise exception using errcode='23505',message=v_duplicate_name;
    end if;
    insert into private.demand_customers(team_id,source_system,customer_ref,display_name)
      values(p_team_id,'stallrun.task-entry',encode(sha256(convert_to(v_name,'UTF8')),'hex'),v_name)
      on conflict (team_id,source_system,customer_ref) do nothing returning id into v_customer;
    if v_customer is null then raise exception using errcode='23505',message=v_duplicate_name; end if;
  else
    select c.source_system into v_source_system from private.demand_customers c
      where (c.team_id,c.id)=(p_team_id,p_customer_id);
    if not found then raise exception 'This customer is unavailable.' using errcode='42501'; end if;
  end if;
  if private.customer_portal_is_temporary_customer(p_team_id,v_customer,v_source_system) then
    raise exception 'Temporary field additions cannot use share links.' using errcode='22023';
  end if;
  select * into v_existing from private.customer_portal_links where (team_id,event_id,customer_id)=(p_team_id,p_event_id,v_customer)
    and revoked_at is null for update;
  if p_rotate then
    if not found or (v_existing.id,v_existing.revision) is distinct from (p_expected_link_id,p_expected_revision) then
      raise exception 'The share link changed. Refresh before rotating.' using errcode='40001';
    end if;
    if p_notice_override is null and p_notice_mode is distinct from 'inherit' then
      perform private.customer_portal_check_image_access(v_existing.notice_override_images,p_team_id,p_event_id,v_actor);
    end if;
    update private.customer_portal_links set revoked_at=clock_timestamp(),revoked_by=v_actor,token_ciphertext=null,
      updated_at=clock_timestamp(),updated_by=v_actor,revision=revision+1 where id=v_existing.id;
  elsif found then
    raise exception 'A link already exists for this customer.' using errcode='23505';
  end if;
  v_policy_override:=coalesce(p_field_policy_override,case when p_rotate and p_policy_mode is distinct from 'inherit' then v_existing.field_policy_override end);
  if p_notice_override is not null then
    if v_notice.enabled and (v_existing.notice_override_enabled is distinct from true or coalesce(v_existing.notice_override_version,0)=0
      or (v_existing.notice_override_title,v_existing.notice_override_body,v_existing.notice_override_images)
        is distinct from (v_notice.title,v_notice.body,v_notice.images)) then
      v_existing.notice_override_version:=coalesce(v_existing.notice_override_version,0)+1;
    end if;
    v_existing.notice_override_enabled:=v_notice.enabled;
    v_existing.notice_override_title:=v_notice.title;
    v_existing.notice_override_body:=v_notice.body;
    v_existing.notice_override_images:=v_notice.images;
  elsif p_notice_mode='inherit' then
    v_existing.notice_override_enabled:=null;
    v_existing.notice_override_title:=null;
    v_existing.notice_override_body:=null;
    v_existing.notice_override_images:=null;
  end if;
  v_token:=private.customer_portal_random();
  insert into private.customer_portal_links(team_id,event_id,customer_id,access_mode,expires_at,token_hash,token_hint,
      token_ciphertext,created_by,updated_by,field_policy_override,
      notice_override_enabled,notice_override_title,notice_override_body,notice_override_images,notice_override_version,
      allow_realtime_import_override,cutoff_locked,chat_permissions_override)
    values(p_team_id,p_event_id,v_customer,p_access_mode,p_expires_at,private.customer_portal_digest(v_token),right(v_token,4),
      private.customer_portal_encrypt(v_token),v_actor,v_actor,v_policy_override,
      v_existing.notice_override_enabled,v_existing.notice_override_title,v_existing.notice_override_body,v_existing.notice_override_images,coalesce(v_existing.notice_override_version,0),
      case when p_realtime_mode='custom' then p_allow_realtime_import_override
        when p_rotate and p_realtime_mode='keep' then v_existing.allow_realtime_import_override end,
      coalesce(p_cutoff_locked,case when p_rotate then v_existing.cutoff_locked end,false),
      p_chat_permissions_mode='custom' or (p_rotate and p_chat_permissions_mode='keep' and v_existing.chat_permissions_override))
    returning * into v_link;
  if p_chat_permissions_mode='custom' then
    insert into private.customer_portal_chat_permissions(team_id,event_id,link_id,room_id,permission,updated_by)
    select v_link.team_id,v_link.event_id,v_link.id,g."roomId",g.permission,v_actor
      from jsonb_to_recordset(v_grants) g("roomId" uuid,permission text);
  elsif p_rotate and v_link.chat_permissions_override then
    insert into private.customer_portal_chat_permissions(team_id,event_id,link_id,room_id,permission,updated_by)
    select v_link.team_id,v_link.event_id,v_link.id,g.room_id,g.permission,v_actor
      from private.customer_portal_effective_chat_permissions(v_existing) g;
  end if;
  perform private.customer_portal_audit(v_link,case when p_rotate then 'link_rotated' else 'link_created' end,v_actor,
    jsonb_strip_nulls(jsonb_build_object('replacedLinkId',v_existing.id,'accessMode',p_access_mode,'expiresAt',p_expires_at)));
  v_receipt:=jsonb_build_object('link',private.customer_portal_link_summary(v_link,false),'token',null,'duplicate',true);
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(v_scope,p_operation_id,'link_created',v_hash,v_receipt);
  return jsonb_build_object('link',private.customer_portal_link_summary(v_link,true),'token',v_token,'duplicate',false);
end $$;

create or replace function private.customer_portal_change_link(p_team uuid,p_event uuid,p_op uuid,p_id uuid,p_version integer,
  p_kind text,p_mode text,p_expires timestamptz,
  p_policy_mode text default 'keep',p_field_policy_override jsonb default null,
  p_notice_mode text default 'keep',p_notice_override jsonb default null,
  p_realtime_mode text default 'keep',p_allow_realtime_import_override boolean default null,
  p_cutoff_locked boolean default null,p_chat_permissions_mode text default 'keep',p_chat_permissions jsonb default null) returns jsonb
language plpgsql volatile security invoker set search_path='' as $$
declare
  v_actor uuid:=private.customer_portal_manager(p_team,p_event);
  v_scope text:='manager:'||v_actor;
  v_hash text:=private.customer_portal_payload_hash(jsonb_build_array(p_team,p_event,p_id,p_version,p_mode,p_expires at time zone 'UTC')
    || case when p_policy_mode='keep' and p_notice_mode='keep' and p_field_policy_override is null and p_notice_override is null
      then '[]'::jsonb else jsonb_build_array(p_policy_mode,p_field_policy_override,p_notice_mode,p_notice_override) end
    || case when p_realtime_mode='keep' and p_allow_realtime_import_override is null and p_cutoff_locked is null
      and p_chat_permissions_mode='keep' and p_chat_permissions is null then '[]'::jsonb
      else jsonb_build_array(p_realtime_mode,p_allow_realtime_import_override,p_cutoff_locked,p_chat_permissions_mode,p_chat_permissions) end);
  v_grants jsonb;
  v_notice record;
  v_link private.customer_portal_links;
  v_result jsonb;
begin
  v_result:=private.customer_portal_replay(v_scope,p_op,p_kind,v_hash);
  if v_result is not null then
    if p_kind <> 'link_revoked' then
      select * into v_link from private.customer_portal_links where (team_id,event_id,id)=(p_team,p_event,p_id);
      if found and v_link.revoked_at is null and v_link.token_ciphertext is not null then
        return jsonb_set(v_result, '{link,token}', to_jsonb(private.customer_portal_decrypt(v_link.token_ciphertext)));
      end if;
    end if;
    return jsonb_set(v_result, '{link,token}', 'null'::jsonb);
  end if;
  select * into v_link from private.customer_portal_links where (team_id,event_id,id)=(p_team,p_event,p_id) for update;
  if not found then raise exception 'This link is unavailable.' using errcode='42501'; end if;
  if v_link.revoked_at is not null then raise exception 'This link has been revoked.' using errcode='23514'; end if;
  if p_kind <> 'link_revoked' and exists(select from private.demand_customers c
    where (c.team_id,c.id)=(p_team,v_link.customer_id)
      and private.customer_portal_is_temporary_customer(p_team,c.id,c.source_system)) then
    raise exception 'Temporary field additions cannot use share links.' using errcode='22023';
  end if;
  if v_link.revision is distinct from p_version then raise exception 'Refresh this link before saving.' using errcode='40001'; end if;
  if p_kind='link_revoked' then
    v_link.revoked_at:=clock_timestamp();
    v_link.revoked_by:=v_actor;
    v_link.token_ciphertext:=null;
  else
    perform private.customer_portal_settings(p_mode,case when p_expires is distinct from v_link.expires_at then p_expires end);
    if (p_policy_mode in ('keep','inherit','custom')) is not true or (p_notice_mode in ('keep','inherit','custom')) is not true
      or (p_policy_mode<>'custom' and p_field_policy_override is not null)
      or (p_notice_mode<>'custom' and p_notice_override is not null) then
      raise exception 'Invalid override mode or value.' using errcode='22023';
    end if;
    if p_policy_mode='custom' then
      if not private.customer_portal_valid_field_policy(p_field_policy_override) then
        raise exception 'Invalid field policy override.' using errcode='22023';
      end if;
      perform private.customer_portal_check_event_priorities(p_team,p_event,p_field_policy_override);
      v_link.field_policy_override:=p_field_policy_override;
    elsif p_policy_mode='inherit' then
      v_link.field_policy_override:=null;
    end if;
    if p_notice_mode='custom' then
      select * into strict v_notice from private.customer_portal_parse_notice(p_notice_override,p_team,p_event,v_actor);
      if v_notice.enabled and (v_link.notice_override_enabled is distinct from true or v_link.notice_override_version=0
        or (v_link.notice_override_title,v_link.notice_override_body,v_link.notice_override_images) is distinct from (v_notice.title,v_notice.body,v_notice.images)) then
        v_link.notice_override_version:=v_link.notice_override_version+1;
      end if;
      v_link.notice_override_enabled:=v_notice.enabled;
      v_link.notice_override_title:=v_notice.title;
      v_link.notice_override_body:=v_notice.body;
      v_link.notice_override_images:=v_notice.images;
    elsif p_notice_mode='inherit' then
      v_link.notice_override_enabled:=null;
      v_link.notice_override_title:=null;
      v_link.notice_override_body:=null;
      v_link.notice_override_images:=null;
    else
      perform private.customer_portal_check_image_access(v_link.notice_override_images,p_team,p_event,v_actor);
    end if;
    if (p_realtime_mode in ('keep','inherit','custom')) is not true
      or (p_realtime_mode='custom')<>(p_allow_realtime_import_override is not null)
      or (p_chat_permissions_mode in ('keep','inherit','custom')) is not true
      or (p_chat_permissions_mode='custom')<>(p_chat_permissions is not null) then
      raise exception 'Invalid override mode or value.' using errcode='22023';
    end if;
    if p_chat_permissions_mode='custom' then
      v_grants:=private.customer_portal_parse_chat_permissions(p_team,p_event,p_chat_permissions);
    end if;
    if p_realtime_mode<>'keep' then
      v_link.allow_realtime_import_override:=p_allow_realtime_import_override;
    end if;
    v_link.cutoff_locked:=coalesce(p_cutoff_locked,v_link.cutoff_locked);
    if p_chat_permissions_mode<>'keep' then
      v_link.chat_permissions_override:=p_chat_permissions_mode='custom';
      delete from private.customer_portal_chat_permissions where link_id=v_link.id;
      if v_link.chat_permissions_override then
        insert into private.customer_portal_chat_permissions(team_id,event_id,link_id,room_id,permission,updated_by)
        select v_link.team_id,v_link.event_id,v_link.id,g."roomId",g.permission,v_actor
          from jsonb_to_recordset(v_grants) g("roomId" uuid,permission text);
      end if;
    end if;
    v_link.access_mode:=p_mode;
    v_link.expires_at:=p_expires;
  end if;
  update private.customer_portal_links set revoked_at=v_link.revoked_at,revoked_by=v_link.revoked_by,
    token_ciphertext=v_link.token_ciphertext,field_policy_override=v_link.field_policy_override,
    notice_override_enabled=v_link.notice_override_enabled,notice_override_title=v_link.notice_override_title,
    notice_override_body=v_link.notice_override_body,notice_override_images=v_link.notice_override_images,notice_override_version=v_link.notice_override_version,
    allow_realtime_import_override=v_link.allow_realtime_import_override,cutoff_locked=v_link.cutoff_locked,
    chat_permissions_override=v_link.chat_permissions_override,access_mode=v_link.access_mode,expires_at=v_link.expires_at,updated_at=clock_timestamp(),updated_by=v_actor,revision=revision+1
    where id=p_id returning * into v_link;
  perform private.customer_portal_audit(v_link,p_kind,v_actor,jsonb_build_object('accessMode',v_link.access_mode,'expiresAt',v_link.expires_at));
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(v_scope,p_op,p_kind,v_hash,jsonb_build_object('link',private.customer_portal_link_summary(v_link,false)));
  return jsonb_build_object('link',private.customer_portal_link_summary(v_link,true));
end $$;

create function private.customer_portal_demand_priority_locked(v_link private.customer_portal_links,p_demand_id uuid)
returns boolean language sql stable security invoker set search_path='' as $$
  select exists (
    select from public.source_requests r
    join public.booth_tasks t on (t.team_id,t.event_id,t.source_request_id)=(r.team_id,r.event_id,r.id)
    join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    where (r.team_id,r.event_id,r.customer_demand_id)=(v_link.team_id,v_link.event_id,p_demand_id)
      and t.archived_at is null and private.customer_portal_task_lock_reason(v_link,t,l.event_day) is not null
  )
$$;

create or replace function public.customer_portal_snapshot(p_token text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_link private.customer_portal_links:=private.customer_portal_resolve(p_token,false);
  v_policy jsonb; v_notice jsonb;
  v_event public.events;
  v_closed boolean; v_finalized boolean; v_edit boolean;
  v_allow_realtime boolean; v_cutoff_locked boolean; v_write_lock text; v_has_valid_name boolean;
  v_customer text; v_days jsonb; v_catalog_days jsonb; v_frozen jsonb; v_tasks jsonb; v_chat_rooms jsonb;
begin
  if v_link.last_accessed_at is null or v_link.last_accessed_at<clock_timestamp()-interval '60 seconds'
    or not exists(select from private.customer_portal_events where link_id=v_link.id and event_kind='portal_accessed'
    and occurred_at>=clock_timestamp()-interval '5 minutes') then
    v_link:=private.customer_portal_lock_for_access(v_link);
    if v_link.last_accessed_at is null or v_link.last_accessed_at<clock_timestamp()-interval '60 seconds' then
      update private.customer_portal_links set last_accessed_at=clock_timestamp() where id=v_link.id and revoked_at is null;
    end if;
    if not exists(select from private.customer_portal_events where link_id=v_link.id and event_kind='portal_accessed'
      and occurred_at>=clock_timestamp()-interval '5 minutes') then
      perform private.customer_portal_audit(v_link,'portal_accessed',null,'{}');
    end if;
  end if;
  v_policy:=private.customer_portal_effective_field_policy(v_link);
  v_notice:=private.customer_portal_effective_notice(v_link);
  select * into strict v_event from public.events where (team_id,id)=(v_link.team_id,v_link.event_id);
  select display_name into strict v_customer from private.demand_customers where (team_id,id)=(v_link.team_id,v_link.customer_id);
  v_closed:=v_event.status in ('closed','archived');
  v_finalized:=exists(select from public.settlement_versions where (team_id,event_id)=(v_link.team_id,v_link.event_id) and status='finalized');
  v_allow_realtime:=private.customer_portal_effective_allow_realtime_import(v_link);
  v_cutoff_locked:=private.customer_portal_effective_cutoff_locked(v_link);
  v_write_lock:=case
    when v_closed then 'event_closed'
    when v_finalized then 'event_finalized'
    when v_cutoff_locked then 'cutoff_locked'
    when v_event.status in ('active','settling') and not v_allow_realtime then 'realtime_import_disabled'
  end;
  v_has_valid_name:=private.customer_portal_valid_customer_name(v_customer) is not null;
  v_edit:=v_link.access_mode='editable' and v_write_lock is null;
  select coalesce(jsonb_agg(day order by day),'[]'::jsonb) into v_days from public.event_days where (team_id,event_id)=(v_link.team_id,v_link.event_id);
  v_catalog_days:=case when v_days='[]'::jsonb then '[null]'::jsonb else v_days end;
  select coalesce(jsonb_agg(day order by day),'[]'::jsonb) into v_frozen from jsonb_array_elements_text(v_catalog_days) d(day)
    where private.field_settlement_day_frozen(v_link.team_id,v_link.event_id,day::date);

  select coalesce(jsonb_agg(jsonb_build_object(
    'roomId',r.id,'kind',r.kind,'eventDay',r.event_day,'venueId',r.venue_id,
    'label',coalesce(r.custom_name,case r.kind when 'main' then '主聊天室' when 'day' then '当天聊天室' else v.name end),
    'permission',cp.permission,
    'canSend',(cp.permission='write' and v_has_valid_name and not v_closed)
  ) order by case r.kind when 'main' then 0 when 'day' then 1 else 2 end, r.event_day nulls first, v.name nulls first, r.id),'[]'::jsonb)
  into v_chat_rooms
  from private.customer_portal_effective_chat_permissions(v_link) cp
  join private.field_chat_rooms r on (r.team_id,r.event_id,r.id)=(v_link.team_id,v_link.event_id,cp.room_id)
  left join public.venues v on (v.team_id,v.id)=(r.team_id,r.venue_id);

  with customer_tasks as materialized (
    select t,r,l,q.item_name,q.quantity_requested,q.reference_unit_price_minor,q.max_unit_price_minor,q.priority,q.note
    from public.booth_tasks t join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    join private.task_booth_effective_requests q on (q.team_id,q.event_id,q.id)=(r.team_id,r.event_id,r.id)
    join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    where (t.team_id,t.event_id,q.customer_id)=(v_link.team_id,v_link.event_id,v_link.customer_id) and t.archived_at is null
  ), settled_days as (
    select distinct (ct.l).event_day from customer_tasks ct
  ), settled_heads as materialized (
    select d.event_day,h.lines,h.created_at from settled_days d
    cross join lateral private.field_settlement_head(v_link.team_id,v_link.event_id,d.event_day) h
  ), settled_lines as materialized (
    select h.event_day,h.created_at,(line->>'taskId')::uuid task_id,(line->>'requestId')::uuid request_id,line
    from settled_heads h cross join lateral jsonb_array_elements(h.lines) as entries(line)
    where not (line ?| array['boothExpenseId','unallocatedItemId'])
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'taskId',(ct.t).id,'taskVersion',(ct.t).version::text,'requestId',(ct.r).id,'eventBoothId',(ct.l).booth_group_id,'eventMapId',coalesce((ct.l).map_id::text,''),
    'boothIsMapped',(ct.l).mapped_booth_id is not null,'eventDay',(ct.l).event_day,'venueName',v.name,'hallName',h.name,
    'boothCode',(ct.l).booth_code,'boothName',c.booth_name,'boothInfoUrl',case when (ct.l).mapped_booth_id is not null then
      private.booth_group_info_url((ct.l).team_id,(ct.l).event_id,(ct.l).booth_group_id) end,
    'sourceType',(ct.r).source_type,'externalOrderId',(ct.r).external_order_id,'externalItemId',(ct.r).external_item_id,
    'itemName',ct.item_name,'quantityRequested',ct.quantity_requested,'unitLabel',coalesce((ct.r).unit_label,'件'),
    'referenceUnitPriceMinor',ct.reference_unit_price_minor,'maxUnitPriceMinor',ct.max_unit_price_minor,'priority',ct.priority,'note',ct.note,
    'demandImages',private.customer_portal_task_demand_images(ct.t,v_link),
    'externalImages',private.customer_portal_images(ct.t,ct.r,ct.l),'executionStatus',(ct.t).execution_status,
    'resultStatus',case when sl.line is not null then sl.line->>'resultStatus' else (ct.t).result_status end,'provisional',(ct.t).provisional_result,
    'purchase',case when sl.line is not null then jsonb_build_object('quantity',(sl.line->>'quantity')::integer,
      'unitPriceMinor',(sl.line->>'unitPriceMinor')::bigint,'amountMinor',(sl.line->>'actualMinor')::bigint,
      'resultStatus',sl.line->>'resultStatus','recordedAt',coalesce(p.recorded_at,(sl.line->>'boughtAt')::timestamptz,sl.created_at))
    when p.id is not null then jsonb_build_object('quantity',coalesce(x.quantity,p.quantity),
      'unitPriceMinor',case when x.revision is not null then x.unit_price_minor else p.unit_price_minor end,
      'amountMinor',case when x.revision is not null then x.amount_minor else p.amount_minor end,
      'resultStatus',coalesce(x.result_status,p.result_status),'recordedAt',p.recorded_at) end,
    'pendingAllocation',exists(select from private.field_booth_purchase_members m join private.field_booth_purchase_receipts b on b.id=m.receipt_id
      where (b.team_id,b.event_id,m.task_id)=((ct.t).team_id,(ct.t).event_id,(ct.t).id) and m.active and m.quantity is null),
    'settlementFrozen',private.field_settlement_day_frozen((ct.t).team_id,(ct.t).event_id,(ct.l).event_day),
    'settlementLocationLocked',private.field_settlement_pending_arrival((ct.t).team_id,(ct.t).event_id,(ct.t).id,(ct.l).event_day),
    'locked',reason.value is not null,'lockReason',reason.value,
    'priorityLocked',reason.value is not null or ((ct.r).customer_demand_id is not null
      and private.customer_portal_demand_priority_locked(v_link,(ct.r).customer_demand_id)))
    || case when (ct.l).joined_booth_id is null then '{}'::jsonb else jsonb_build_object('joinedBoothIds',(ct.l).joined_booth_ids,
      'joinedBoothCodes',(ct.l).joined_booth_codes) end order by (ct.l).event_day,h.name,(ct.l).booth_code,(ct.t).id),'[]'::jsonb) into v_tasks
  from customer_tasks ct
  join public.halls h on (h.team_id,h.id)=((ct.l).team_id,(ct.l).hall_id) join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
  left join private.activity_booth_circles c on (c.team_id,c.event_id,c.event_booth_id)=((ct.l).team_id,(ct.l).event_id,(ct.l).mapped_booth_id)
    and c.joined_booth_id is not distinct from (ct.l).joined_booth_id
  left join private.field_latest_purchases(v_link.team_id,v_link.event_id) p on p.task_id=(ct.t).id
  left join settled_lines sl on sl.event_day is not distinct from (ct.l).event_day and sl.task_id=(ct.t).id and sl.request_id=(ct.r).id
  left join lateral (select e.* from private.field_reconciliation_entries e where
    (e.team_id,e.event_id,e.task_id,e.purchase_record_id)=((ct.t).team_id,(ct.t).event_id,(ct.t).id,p.id) and e.action='confirm'
    order by e.revision desc limit 1) x on true
  cross join lateral (select private.customer_portal_task_lock_reason((ct.t).team_id,(ct.t).event_id,ct.t,(ct.l).event_day) value) reason;

  return jsonb_build_object('portal',jsonb_build_object('chatImagesSupported',true,'linkId',v_link.id,'eventName',v_event.name,
    'eventStatus',case when v_event.status='settling' then 'active' else v_event.status end,
    'eventClosed',v_closed,'eventFinalized',v_finalized,'customerName',v_customer,'accessMode',v_link.access_mode,'effectiveCanEdit',v_edit,
    'allowRealtimeImport',v_allow_realtime,'cutoffLocked',v_cutoff_locked,'writeLockReason',v_write_lock,
    'hasValidCustomerName',v_has_valid_name,'chatRooms',v_chat_rooms,
    'priorityMode',v_event.priority_mode,'allowedPriorities',private.customer_portal_effective_allowed_priorities(v_event.priority_mode,v_policy),
    'fieldPolicy',v_policy,'notice',v_notice,
    'expiresAt',v_link.expires_at,'tokenHint',v_link.token_hint,'revision',v_event.last_revision::text,'days',v_days,'frozenDays',v_frozen),
    'tasks',v_tasks,'catalog',case when v_edit and coalesce((v_policy->>'allowAdd')::boolean,true) then private.customer_portal_catalog(v_link.team_id,v_link.event_id,v_catalog_days) end);
end $$;

create or replace function public.customer_portal_add_demand(p_token text,p_operation_id uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_link private.customer_portal_links:=private.customer_portal_resolve(p_token,true);
  v_hash text:=private.customer_portal_payload_hash(p_command);
  v_result jsonb:=private.customer_portal_replay('portal:'||v_link.id,p_operation_id,'customer_portal_add',v_hash);
  v_event_op_id uuid:=gen_random_uuid();
  v_booth public.event_booths; v_day date; v_booth_id uuid; v_other uuid; v_joined uuid;
  v_item jsonb; v_name text; v_note text; v_priority text; v_allowed jsonb; v_policy jsonb; v_field text; v_write_lock text;
  v_request uuid; v_task_id uuid; v_ids uuid[]:='{}'; v_changes jsonb:='[]';
begin
  if v_result is not null then return v_result; end if;
  v_write_lock:=private.customer_portal_link_write_lock_reason(v_link);
  if v_write_lock='cutoff_locked' then
    raise exception 'This share link is cutoff locked.' using errcode='23514';
  elsif v_write_lock='realtime_import_disabled' then
    raise exception 'Realtime import is disabled while the event is active.' using errcode='23514';
  end if;
  v_policy:=private.customer_portal_effective_field_policy(v_link);
  if not coalesce((v_policy->>'allowAdd')::boolean,true) then
    raise exception 'Adding new demands is disabled for this share link.' using errcode='23514';
  end if;
  if jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text)>131072 or
    p_command-array['boothId','joinedBoothId','priority','note','items']<>'{}'::jsonb or
    jsonb_typeof(p_command->'items') is distinct from 'array' then
    raise exception 'Provide a booth and products.' using errcode='22023';
  end if;
  if jsonb_array_length(p_command->'items') not between 1 and 50 then raise exception 'Enter 1 to 50 products.' using errcode='22023'; end if;
  select private.customer_portal_effective_allowed_priorities(e.priority_mode,v_policy) into strict v_allowed
    from public.events e where (e.team_id,e.id)=(v_link.team_id,v_link.event_id);
  if v_allowed='[]'::jsonb then
    if p_command ? 'priority' then raise exception 'Field "priority" is disabled for this share link.' using errcode='23514'; end if;
    v_priority:='normal';
  elsif v_policy->>'priority'='required' and p_command->>'priority' is null then
    raise exception 'Field "priority" is required for this share link.' using errcode='22023';
  elsif p_command->>'priority' is not null then
    v_priority:=p_command->>'priority';
    if not (v_allowed ? v_priority) then
      raise exception 'Selected priority tier is disabled for this share link.' using errcode='22023';
    end if;
  else
    v_priority:=case when v_allowed ? 'normal' then 'normal' else v_allowed ->> (jsonb_array_length(v_allowed) / 2) end;
  end if;
  if v_policy->>'note'='hidden' and p_command ? 'note' then
    raise exception 'Field "note" is disabled for this share link.' using errcode='23514';
  end if;
  for v_item in select value from jsonb_array_elements(p_command->'items') loop
    if jsonb_typeof(v_item) is distinct from 'object' or
      v_item-array['taskId','name','quantity','referenceUnitPriceMinor','maxUnitPriceMinor','images']<>'{}'::jsonb then
      raise exception 'Provide only product fields and prices.' using errcode='22023';
    end if;
    if v_item ? 'images' then perform private.customer_portal_validate_demand_images(v_item->'images',v_link); end if;
    foreach v_field in array array['referenceUnitPriceMinor','maxUnitPriceMinor'] loop
      if v_policy->>v_field='hidden' and v_item ? v_field then
        raise exception 'Field "%" is disabled for this share link.',v_field using errcode='23514';
      elsif v_policy->>v_field='required' and v_item->>v_field is null then
        raise exception 'Field "%" is required for this share link.',v_field using errcode='22023';
      elsif v_item->>v_field is not null then
        perform private.field_integer(v_item->v_field,0,9007199254740991);
      end if;
    end loop;
    v_task_id:=private.customer_portal_uuid(v_item->'taskId');
    if v_task_id=any(v_ids) then raise exception 'Each item needs its own task ID.' using errcode='22023'; end if;
    v_ids:=array_append(v_ids,v_task_id);
  end loop;
  if p_command ? 'note' and p_command->'note'<>'null'::jsonb then
    v_note:=private.demand_text(p_command->'note',0,2000,'note');
    if private.task_entry_customer_name(v_note)='' then v_note:=null; end if;
  end if;
  if v_policy->>'note'='required' and v_note is null then
    raise exception 'Field "note" is required for this share link.' using errcode='22023';
  end if;
  v_booth_id:=private.customer_portal_uuid(p_command->'boothId');
  select b.* into v_booth from public.event_booths b
    join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
    join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
    where (b.team_id,b.event_id,b.id)=(v_link.team_id,v_link.event_id,v_booth_id) and private.task_entry_current_booth(b,m);
  if not found then raise exception 'Choose a booth from the current activity map.' using errcode='40001'; end if;
  select event_day into strict v_day from public.event_maps where id=v_booth.event_map_id;
  if not private.task_entry_day_open(v_link.team_id,v_link.event_id,v_day) then
    raise exception 'This activity day no longer accepts requests.' using errcode='23514';
  end if;
  if p_command ? 'joinedBoothId' and p_command->'joinedBoothId'<>'null'::jsonb then
    v_other:=private.customer_portal_uuid(p_command->'joinedBoothId');
    if not exists(select from public.event_booths b join public.event_maps m on m.id=b.event_map_id
      where (b.team_id,b.event_id,b.event_map_id,b.id)=(v_link.team_id,v_link.event_id,v_booth.event_map_id,v_other)
        and private.task_entry_current_booth(b,m)) then
      raise exception 'Choose a booth from the current activity map.' using errcode='40001';
    end if;
    v_joined:=private.ensure_task_joined_booth(v_booth,v_other);
  end if;
  perform private.check_task_booth_overlap(v_link.team_id,v_link.event_id,v_booth.id,v_joined,null);
  insert into private.customer_demands(team_id,event_id,id,event_booth_id,customer_id,priority)
    values(v_link.team_id,v_link.event_id,v_event_op_id,v_booth.id,v_link.customer_id,v_priority);
  for v_item in select value from jsonb_array_elements(p_command->'items') loop
    v_task_id:=(v_item->>'taskId')::uuid;
    v_name:=private.task_entry_customer_name(private.demand_text(v_item->'name',1,300,'item name'));
    if v_name='' then raise exception 'Enter the product name.' using errcode='22023'; end if;
    insert into public.source_requests(team_id,event_id,source_system,source_type,external_request_id,raw_payload,payload_hash,requested_booth_code,
      item_name,quantity_requested,reference_unit_price_minor,max_unit_price_minor,priority,note,event_booth_id,resolved_at,
      customer_id,customer_demand_id,unit_label,joined_booth_id)
      values(v_link.team_id,v_link.event_id,'stallrun.customer-portal','portal',v_task_id::text,v_item,private.customer_portal_payload_hash(v_item),
        v_booth.normalized_booth_code,v_name,private.field_integer(v_item->'quantity',1,1000000),
        case when v_item ? 'referenceUnitPriceMinor' and v_item->'referenceUnitPriceMinor'<>'null'::jsonb then private.field_integer(v_item->'referenceUnitPriceMinor',0,9007199254740991) end,
        case when v_item ? 'maxUnitPriceMinor' and v_item->'maxUnitPriceMinor'<>'null'::jsonb then private.field_integer(v_item->'maxUnitPriceMinor',0,9007199254740991) end,
        v_priority,v_note,v_booth.id,clock_timestamp(),v_link.customer_id,v_event_op_id,null,v_joined) returning id into v_request;
    insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id,field_product_images)
      values(v_task_id,v_link.team_id,v_link.event_id,v_request,v_booth.id,nullif(v_item->'images','[]'::jsonb));
    v_changes:=v_changes||jsonb_build_array(jsonb_build_object('entity','source_request','entityId',v_request,'action','upsert'),
      jsonb_build_object('entity','booth_task','entityId',v_task_id,'action','upsert','taskLabel',v_name,'eventDay',v_day,'taskVersion','1'));
  end loop;
  return private.customer_portal_finish(v_link,p_operation_id,v_event_op_id,'customer_portal_add','demand_added',v_hash,v_changes,
    jsonb_build_object('taskIds',v_ids));
end $$;

create or replace function private.customer_portal_change_task(v_link private.customer_portal_links,p_operation_id uuid,p_command jsonb,p_remove boolean)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare
  v_type text:=case when p_remove then 'customer_portal_remove' else 'customer_portal_edit' end;
  v_hash text:=private.customer_portal_payload_hash(p_command);
  v_response jsonb:=private.customer_portal_replay('portal:'||v_link.id,p_operation_id,v_type,v_hash);
  v_event_op_id uuid:=gen_random_uuid();
  v_task_id uuid; v_task public.booth_tasks; v_task_label text; v_day date; v_group uuid; v_priority text;
  v_allowed jsonb; v_policy jsonb; v_field text; v_write_lock text;
  v_patch jsonb; v_version bigint; v_changes jsonb:='[]';
  v_request public.source_requests; v_new_demand_images jsonb; v_combined_images jsonb;
  v_row record; v_effective private.task_booth_effective_requests;
begin
  if v_response is not null then return v_response; end if;
  v_write_lock:=private.customer_portal_link_write_lock_reason(v_link);
  if v_write_lock='cutoff_locked' then
    raise exception 'This share link is cutoff locked.' using errcode='23514';
  elsif v_write_lock='realtime_import_disabled' then
    raise exception 'Realtime import is disabled while the event is active.' using errcode='23514';
  end if;
  v_policy:=private.customer_portal_effective_field_policy(v_link);
  if p_remove and not coalesce((v_policy->>'allowRemove')::boolean,true) then
    raise exception 'Removing demands is disabled for this share link.' using errcode='23514';
  end if;
  if jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text)>131072 or
    jsonb_typeof(p_command->'expectedVersion') is distinct from 'string' or p_command->>'expectedVersion' !~ '^[1-9][0-9]{0,18}$' then
    raise exception 'Provide a task and current version.' using errcode='22023';
  end if;
  v_task_id:=private.customer_portal_uuid(p_command->'taskId');
  v_patch:=p_command-array['taskId','expectedVersion'];
  if (p_remove and v_patch<>'{}'::jsonb) or (not p_remove and (v_patch='{}'::jsonb or
    v_patch-array['itemName','quantityRequested','referenceUnitPriceMinor','maxUnitPriceMinor','priority','note','demandImages']<>'{}'::jsonb)) then
    raise exception 'Invalid task fields.' using errcode='22023';
  end if;
  if not p_remove then
    foreach v_field in array array['referenceUnitPriceMinor','maxUnitPriceMinor','priority','note'] loop
      if v_policy->>v_field='hidden' and v_patch ? v_field then
        raise exception 'Field "%" is disabled for this share link.',v_field using errcode='23514';
      end if;
    end loop;
    if v_patch ? 'priority' then
      select private.customer_portal_effective_allowed_priorities(e.priority_mode,v_policy) into strict v_allowed
    from public.events e where (e.team_id,e.id)=(v_link.team_id,v_link.event_id);
      if v_allowed='[]'::jsonb then raise exception 'Field "priority" is disabled for this share link.' using errcode='23514'; end if;
      v_priority:=v_patch->>'priority';
      if v_priority is null and v_policy->>'priority'='required' then
        raise exception 'Field "priority" is required for this share link.' using errcode='22023';
      end if;
      if v_priority is null or not (v_allowed ? v_priority) then
        raise exception 'Selected priority tier is disabled for this share link.' using errcode='22023';
      end if;
    end if;
  end if;
  select t as task,q.item_name as task_label into v_row from public.booth_tasks t join private.task_booth_effective_requests q
    on (q.team_id,q.event_id,q.id)=(t.team_id,t.event_id,t.source_request_id)
    where (t.team_id,t.event_id,q.customer_id,t.id)=(v_link.team_id,v_link.event_id,v_link.customer_id,v_task_id)
      and t.archived_at is null for update of t;
  if not found then raise exception 'This task is unavailable.' using errcode='42501'; end if;
  v_task:=v_row.task;
  v_task_label:=v_row.task_label;
  if v_task.version::text<>p_command->>'expectedVersion' then raise exception 'Refresh this task before saving.' using errcode='40001'; end if;
  select event_day into strict v_day from private.field_task_locations where task_id=v_task_id;
  if private.customer_portal_task_lock_reason(v_link,v_task,v_day) is not null then
    raise exception 'This task is locked.' using errcode='23514';
  end if;
  if p_remove then
    update public.booth_tasks set archived_at=clock_timestamp(),updated_at=clock_timestamp(),version=version+1 where id=v_task_id returning version into v_version;
    update public.field_deferrals set removed_at=clock_timestamp(),updated_at=clock_timestamp(),revision=revision+1
      where (team_id,event_id,task_id)=(v_link.team_id,v_link.event_id,v_task_id) and removed_at is null;
    v_changes:=jsonb_build_array(jsonb_build_object('entity','booth_task','entityId',v_task_id,'action','archive',
      'taskVersion',v_version::text,'eventDay',v_day,'taskLabel',v_task_label));
  else
    if v_patch ? 'priority' then
      select r.customer_demand_id into v_group from public.source_requests r join private.task_booth_effective_requests q
        on (q.team_id,q.event_id,q.id)=(r.team_id,r.event_id,r.id) where r.id=v_task.source_request_id and q.priority<>v_priority;
    end if;
    if v_patch ? 'demandImages' then
      v_new_demand_images:=private.customer_portal_validate_demand_images(v_patch->'demandImages',v_link,v_task);
      select * into strict v_request from public.source_requests where id=v_task.source_request_id;
      select coalesce(jsonb_agg(ref order by pos),'[]') || v_new_demand_images into v_combined_images
      from jsonb_array_elements(private.task_product_images(v_task,v_request)) with ordinality as images(i,pos)
      cross join lateral (select coalesce(i->>'path',i->>'url') ref) existing
      where ref is not null and not ((select private.customer_portal_task_demand_images(v_task,v_link)) ? ref);
      if jsonb_array_length(v_combined_images)>10 then
        raise exception 'Up to ten product images are allowed per task.' using errcode='22023';
      end if;
    end if;
    perform private.edit_field_task_product(v_task,v_day,v_patch);
    for v_row in select t as task,q as effective,l.event_day from public.booth_tasks t
      join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
      join private.task_booth_effective_requests q on (q.team_id,q.event_id,q.id)=(r.team_id,r.event_id,r.id)
      join private.field_task_locations l on l.task_id=t.id
      where (t.team_id,t.event_id)=(v_link.team_id,v_link.event_id) and t.archived_at is null
        and (t.id=v_task_id or r.customer_demand_id=v_group) order by t.id for update of t
    loop
      v_effective:=v_row.effective;
      if v_effective.customer_id is distinct from v_link.customer_id or
        private.customer_portal_task_lock_reason(v_link,v_row.task,v_row.event_day) is not null then
        raise exception 'This demand includes a locked task.' using errcode='23514';
      end if;
      if (v_row.task).id=v_task_id then
        if v_patch ? 'note' then
          v_effective.note:=case when v_patch->'note'<>'null'::jsonb then
            private.demand_text(v_patch->'note',0,2000,'note') end;
        end if;
        if private.task_entry_customer_name(v_effective.note)='' then v_effective.note:=null; end if;
        if v_policy->>'referenceUnitPriceMinor'='required' and v_effective.reference_unit_price_minor is null then
          raise exception 'Field "referenceUnitPriceMinor" is required for this share link.' using errcode='22023';
        end if;
        if v_policy->>'maxUnitPriceMinor'='required' and v_effective.max_unit_price_minor is null then
          raise exception 'Field "maxUnitPriceMinor" is required for this share link.' using errcode='22023';
        end if;
        if v_policy->>'note'='required' and v_effective.note is null then
          raise exception 'Field "note" is required for this share link.' using errcode='22023';
        end if;
      end if;
      insert into private.task_booth_request_edits(team_id,event_id,source_request_id,customer_id,item_name,quantity_requested,
        has_reference_price,reference_unit_price_minor,max_unit_price_minor,priority,note)
        values(v_effective.team_id,v_effective.event_id,v_effective.id,v_effective.customer_id,v_effective.item_name,v_effective.quantity_requested,
          v_effective.has_reference_price,v_effective.reference_unit_price_minor,v_effective.max_unit_price_minor,
          coalesce(v_priority,v_effective.priority),v_effective.note)
        on conflict (team_id,event_id,source_request_id) do update set priority=excluded.priority,note=excluded.note;
      if (v_row.task).id=v_task_id and v_combined_images is not null then
        update public.booth_tasks set field_product_images=v_combined_images,version=version+1,updated_at=clock_timestamp()
          where id=v_task_id returning version into v_version;
      else
        update public.booth_tasks set version=version+1,updated_at=clock_timestamp() where id=(v_row.task).id returning version into v_version;
      end if;
      if (v_row.task).id=v_task_id then v_response:=jsonb_build_object('taskVersion',v_version::text); end if;
      v_changes:=v_changes||jsonb_build_array(jsonb_build_object('entity','booth_task','entityId',(v_row.task).id,
        'action','upsert','taskVersion',v_version::text,'eventDay',v_row.event_day,'taskLabel',v_effective.item_name) || case when (v_row.task).id=v_task_id and v_combined_images is not null
          then jsonb_build_object('afterImageCount',jsonb_array_length(v_combined_images)) else '{}'::jsonb end);
    end loop;
  end if;
  return private.customer_portal_finish(v_link,p_operation_id,v_event_op_id,v_type,case when p_remove then 'demand_removed' else 'demand_edited' end,
    v_hash,v_changes,jsonb_build_object('taskId',v_task_id)||coalesce(v_response,'{}'::jsonb));
end $$;

create function private.customer_portal_update_booth_priority(v_link private.customer_portal_links,p_operation_id uuid,p_command jsonb)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare
  v_type constant text := 'customer_portal_booth_priority';
  v_hash text := private.customer_portal_payload_hash(p_command);
  v_replay jsonb := private.customer_portal_replay('portal:'||v_link.id,p_operation_id,v_type,v_hash);
  v_booth uuid; v_day date; v_priority text; v_allowed jsonb; v_lock text;
  v_matched uuid[]; v_targets jsonb; v_versions jsonb := '{}'; v_changes jsonb := '[]';
  v_task record; v_version bigint;
begin
  if v_replay is not null then return v_replay; end if;
  v_lock := private.customer_portal_link_write_lock_reason(v_link);
  if v_lock is not null then raise exception 'This share link is locked: %',v_lock using errcode='23514'; end if;
  select private.customer_portal_effective_allowed_priorities(e.priority_mode,private.customer_portal_effective_field_policy(v_link))
    into strict v_allowed from public.events e where (e.team_id,e.id)=(v_link.team_id,v_link.event_id);
  if v_allowed='[]'::jsonb then
    raise exception 'Field "priority" is disabled for this share link.' using errcode='23514';
  end if;
  if jsonb_typeof(p_command) is distinct from 'object'
    or p_command-array['eventBoothId','eventDay','priority','expectedVersions']<>'{}'::jsonb then
    raise exception 'Invalid booth priority fields.' using errcode='22023';
  end if;
  v_booth := private.customer_portal_uuid(p_command->'eventBoothId');
  v_priority := p_command->>'priority';
  if v_priority is null or not (v_allowed ? v_priority) then
    raise exception 'Selected priority tier is disabled for this share link.' using errcode='22023';
  end if;
  if p_command->>'eventDay' is not null then
    if p_command->>'eventDay' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      raise exception 'Invalid event day.' using errcode='22023';
    end if;
    begin
      v_day := (p_command->>'eventDay')::date;
    exception when datetime_field_overflow or invalid_datetime_format then
      raise exception 'Invalid event day.' using errcode='22023';
    end;
  end if;
  if p_command ? 'expectedVersions' then
    if jsonb_typeof(p_command->'expectedVersions') is distinct from 'object' then
      raise exception 'Invalid task versions.' using errcode='22023';
    end if;
    for v_task in select key,value from jsonb_each(p_command->'expectedVersions') loop
      perform private.customer_portal_uuid(to_jsonb(v_task.key));
      if jsonb_typeof(v_task.value)<>'string' or (v_task.value #>> '{}') !~ '^[1-9][0-9]*$' then
        raise exception 'Invalid task version.' using errcode='22023';
      end if;
    end loop;
  end if;

  -- The token resolver already holds the event and link locks. Lock the complete booth roster
  -- in task order before deciding which demand groups remain editable.
  select array_agg(id) into v_matched from (
    select t.id from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    join private.task_booth_effective_requests q on (q.team_id,q.event_id,q.id)=(r.team_id,r.event_id,r.id)
    join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    where (t.team_id,t.event_id,q.customer_id)=(v_link.team_id,v_link.event_id,v_link.customer_id)
      and t.archived_at is null and l.booth_group_id=v_booth and l.event_day is not distinct from v_day
    order by t.id for update of t
  ) matched;
  if v_matched is null then raise exception 'This booth is unavailable.' using errcode='42501'; end if;

  select jsonb_object_agg(t.id,t.version::text) into v_targets
    from public.booth_tasks t join public.source_requests r on r.id=t.source_request_id
    where t.id=any(v_matched) and private.customer_portal_task_lock_reason(v_link,t,v_day) is null
      and (r.customer_demand_id is null or not private.customer_portal_demand_priority_locked(v_link,r.customer_demand_id));
  if v_targets is null then raise exception 'This booth is locked.' using errcode='23514'; end if;
  if p_command ? 'expectedVersions' and p_command->'expectedVersions'<>v_targets then
    raise exception 'Refresh this booth before saving.' using errcode='40001';
  end if;

  for v_task in select t.id as task_id,q.* from jsonb_object_keys(v_targets) ids(id)
    join public.booth_tasks t on t.id=ids.id::uuid
    join private.task_booth_effective_requests q on (q.team_id,q.event_id,q.id)=(t.team_id,t.event_id,t.source_request_id)
    order by t.id loop
    insert into private.task_booth_request_edits(team_id,event_id,source_request_id,customer_id,item_name,quantity_requested,
      has_reference_price,reference_unit_price_minor,max_unit_price_minor,priority,note)
    values(v_task.team_id,v_task.event_id,v_task.id,v_task.customer_id,v_task.item_name,v_task.quantity_requested,
      v_task.has_reference_price,v_task.reference_unit_price_minor,v_task.max_unit_price_minor,v_priority,v_task.note)
    on conflict (team_id,event_id,source_request_id) do update set priority=excluded.priority;
    update public.booth_tasks set version=version+1,updated_at=clock_timestamp() where id=v_task.task_id returning version into v_version;
    v_versions:=v_versions||jsonb_build_object(v_task.task_id,v_version::text);
    v_changes:=v_changes||jsonb_build_array(jsonb_build_object('entity','booth_task','entityId',v_task.task_id,'action','upsert',
      'taskVersion',v_version::text,'eventDay',v_day,'taskLabel',v_task.item_name));
  end loop;
  return private.customer_portal_finish(v_link,p_operation_id,gen_random_uuid(),v_type,'demand_edited',v_hash,v_changes,
    jsonb_build_object('eventBoothId',v_booth,'eventDay',v_day,'priority',v_priority,'updatedTaskVersions',v_versions));
end $$;

create function public.customer_portal_update_booth_priority(p_token text,p_operation_id uuid,p_command jsonb) returns jsonb
language sql volatile security definer set search_path='' as $$
  select private.customer_portal_update_booth_priority(private.customer_portal_resolve(p_token,true),p_operation_id,p_command)
$$;

-- Only the token-authenticating entry point accepts calls from portal clients.
revoke all on function private.customer_portal_update_booth_priority(private.customer_portal_links,uuid,jsonb),
  public.customer_portal_update_booth_priority(text,uuid,jsonb),
  private.update_event_priority_mode(uuid,uuid,text,uuid), public.update_event_priority_mode(uuid,uuid,text,uuid),
  private.customer_portal_demand_priority_locked(private.customer_portal_links,uuid),
  private.valid_priority(text), private.event_priority_mode_allows(text,text),
  private.customer_portal_effective_allowed_priorities(text,jsonb), private.customer_portal_check_event_priorities(uuid,uuid,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.customer_portal_update_booth_priority(text,uuid,jsonb) to anon,authenticated;
grant execute on function private.update_event_priority_mode(uuid,uuid,text,uuid),public.update_event_priority_mode(uuid,uuid,text,uuid) to authenticated;

commit;
