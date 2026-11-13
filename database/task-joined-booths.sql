-- A combined activity booth references the actual a and b map units.
begin;

create table private.task_joined_booths (
  team_id uuid not null,
  event_id uuid not null,
  id uuid not null default gen_random_uuid(),
  event_map_id uuid not null,
  booth_a_id uuid not null,
  booth_b_id uuid not null,
  note text not null default '' check (length(note)<=2000),
  image_paths jsonb not null default '[]'::jsonb check (jsonb_typeof(image_paths)='array' and jsonb_array_length(image_paths)<=10),
  version bigint check (version>0),
  primary key (team_id,event_id,id),
  unique (team_id,event_id,id,booth_a_id),
  unique (team_id,event_id,booth_a_id),
  unique (team_id,event_id,booth_b_id),
  foreign key (team_id,event_id,event_map_id) references public.event_maps(team_id,event_id,id),
  foreign key (team_id,event_id,booth_a_id) references public.event_booths(team_id,event_id,id),
  foreign key (team_id,event_id,booth_b_id) references public.event_booths(team_id,event_id,id),
  check (booth_a_id<>booth_b_id)
);
alter table private.task_joined_booths enable row level security;
revoke all on private.task_joined_booths from public,anon,authenticated,service_role;
create index task_joined_booths_map on private.task_joined_booths(team_id,event_id,event_map_id);

alter table public.source_requests add column joined_booth_id uuid,
  add constraint source_requests_joined_booth_fk foreign key (team_id,event_id,joined_booth_id,event_booth_id)
    references private.task_joined_booths(team_id,event_id,id,booth_a_id),
  add constraint source_requests_joined_booth_anchor check (joined_booth_id is null or event_booth_id is not null);
alter table public.booth_tasks add column field_joined_booth_id uuid,
  add constraint booth_tasks_joined_booth_fk foreign key (team_id,event_id,field_joined_booth_id)
    references private.task_joined_booths(team_id,event_id,id),
  add constraint booth_tasks_joined_booth_location check (field_joined_booth_id is null or field_location_code is not null);

create or replace view private.field_task_locations as
select t.team_id,t.event_id,t.id task_id,t.source_request_id,t.archived_at,
  coalesce(t.field_location_day,original_map.event_day) event_day,
  coalesce(t.field_location_hall_id,original_map.hall_id) hall_id,
  case when j.id is not null then j.booth_a_id when t.field_location_code is null then original.id else matched.id end mapped_booth_id,
  case when t.field_location_code is null then original_map.id else target_map.id end map_id,
  original.id source_booth_id,
  case when j.id is not null then j.id when t.field_location_code is null then original.id else coalesce(matched.id,
    md5(concat_ws('/',t.team_id,t.event_id,coalesce(t.field_location_day,original_map.event_day),
      coalesce(t.field_location_hall_id,original_map.hall_id),t.field_location_code))::uuid) end booth_group_id,
  coalesce(joined_a.normalized_booth_code||'b',matched.normalized_booth_code,t.field_location_code,original.normalized_booth_code) booth_code,
  j.id joined_booth_id,
  case when j.id is not null then array[j.booth_a_id,j.booth_b_id] end joined_booth_ids,
  case when j.id is not null then array[joined_a.normalized_booth_code,joined_b.normalized_booth_code] end joined_booth_codes
from public.booth_tasks t
join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
join public.event_booths original on (original.team_id,original.event_id,original.id)=(t.team_id,t.event_id,t.event_booth_id)
join public.event_maps original_map on (original_map.team_id,original_map.event_id,original_map.id)=(original.team_id,original.event_id,original.event_map_id)
left join public.event_maps target_map on t.field_location_code is not null
  and (target_map.team_id,target_map.event_id,target_map.hall_id)=(t.team_id,t.event_id,coalesce(t.field_location_hall_id,original_map.hall_id))
  and target_map.event_day is not distinct from coalesce(t.field_location_day,original_map.event_day)
left join public.event_booths matched on (matched.team_id,matched.event_id,matched.event_map_id)=(t.team_id,t.event_id,target_map.id)
  and matched.normalized_booth_code=coalesce(private.demand_booth_code(t.field_location_code,target_map.template_snapshot->'rules'),t.field_location_code)
left join private.task_joined_booths j on (j.team_id,j.event_id,j.id,j.event_map_id)=(t.team_id,t.event_id,
  case when t.field_location_code is null then r.joined_booth_id else t.field_joined_booth_id end,
  case when t.field_location_code is null then original_map.id else target_map.id end)
left join public.event_booths joined_a on (joined_a.team_id,joined_a.event_id,joined_a.id)=(j.team_id,j.event_id,j.booth_a_id)
left join public.event_booths joined_b on (joined_b.team_id,joined_b.event_id,joined_b.id)=(j.team_id,j.event_id,j.booth_b_id);

create function private.joined_booth_note(p_booth private.task_joined_booths) returns jsonb
language sql stable strict security invoker set search_path='' as $$
  select jsonb_build_object('text',p_booth.note,
    'images',private.field_demand_image_projection('[]'::jsonb,p_booth.image_paths),'version',p_booth.version::text);
$$;

create function private.ensure_task_joined_booth(p_a public.event_booths,p_b_id uuid) returns uuid
language plpgsql volatile strict security invoker set search_path='' as $$
declare
  v_b public.event_booths%rowtype;
  v_map public.event_maps%rowtype;
  v_id uuid;
begin
  select * into v_b from public.event_booths b
    where (b.team_id,b.event_id,b.id)=(p_a.team_id,p_a.event_id,p_b_id);
  select * into strict v_map from public.event_maps m
    where (m.team_id,m.event_id,m.id)=(p_a.team_id,p_a.event_id,p_a.event_map_id);
  if v_b.id is null or (v_b.event_map_id,v_b.cell_key,v_b.unit_suffix) is distinct from (p_a.event_map_id,p_a.cell_key,'b')
    or p_a.unit_suffix<>'a' or left(p_a.normalized_booth_code,-1)<>left(v_b.normalized_booth_code,-1)
    or not private.task_entry_current_booth(p_a,v_map) or not private.task_entry_current_booth(v_b,v_map) then
    raise exception 'Select the two halves of the same booth.' using errcode='22023';
  end if;
  insert into private.task_joined_booths(team_id,event_id,event_map_id,booth_a_id,booth_b_id)
    values(p_a.team_id,p_a.event_id,p_a.event_map_id,p_a.id,v_b.id)
    on conflict (team_id,event_id,booth_a_id) do nothing returning id into v_id;
  if v_id is null then
    select j.id into strict v_id from private.task_joined_booths j
      where (j.team_id,j.event_id,j.event_map_id,j.booth_a_id,j.booth_b_id)=(p_a.team_id,p_a.event_id,p_a.event_map_id,p_a.id,v_b.id);
  end if;
  return v_id;
end;
$$;

create function private.is_joined_booth_label(p_code text) returns boolean
language sql immutable strict security invoker set search_path='' as $$
  select private.event_map_prefix(p_code) collate "C" ~ '^[A-Za-zぁ-ゖァ-ヺー]+[-‐‑‒–—―−]?[0-9]+ab$';
$$;

create function private.resolve_task_joined_booth(p_team uuid,p_event uuid,p_day date,p_hall uuid,p_code text) returns uuid
language plpgsql volatile security invoker set search_path='' as $$
declare
  v_map public.event_maps%rowtype;
  v_a public.event_booths%rowtype;
  v_b uuid;
  v_parts text[];
  v_a_code text;
begin
  select * into v_map from public.event_maps m
    where (m.team_id,m.event_id,m.hall_id)=(p_team,p_event,p_hall) and m.event_day is not distinct from p_day;
  v_parts:=regexp_match(private.event_map_prefix(p_code) collate "C",'^([A-Za-zぁ-ゖァ-ヺー]+)[-‐‑‒–—―−]?([0-9]+)ab$');
  if v_map.id is not null and v_parts is not null then
    v_a_code:=private.demand_booth_code(v_parts[1]||case when v_map.template_snapshot #>> '{rules,format}'='hyphenated'
      then '-' else '' end||coalesce(nullif(ltrim(v_parts[2],'0'),''),'0')||'a',v_map.template_snapshot->'rules');
    select * into v_a from public.event_booths a where (a.team_id,a.event_id,a.event_map_id,a.normalized_booth_code)
      =(p_team,p_event,v_map.id,v_a_code) and a.unit_suffix='a';
    if v_a.id is not null then
      select b.id into v_b from public.event_booths b where (b.team_id,b.event_id,b.event_map_id,b.cell_key,b.unit_suffix)
        =(p_team,p_event,v_map.id,v_a.cell_key,'b') and b.normalized_booth_code=left(v_a_code,-1)||'b';
    end if;
  end if;
  if v_b is null then
    raise exception 'The destination map does not contain both booth halves.' using errcode='22023';
  end if;
  return private.ensure_task_joined_booth(v_a,v_b);
end;
$$;

create function private.check_task_booth_overlap(p_team uuid,p_event uuid,p_booth uuid,p_joined uuid,p_exclude uuid) returns void
language plpgsql stable security invoker set search_path='' as $$
declare
  v_joined private.task_joined_booths%rowtype;
begin
  if p_joined is not null then
    select * into strict v_joined from private.task_joined_booths j where (j.team_id,j.event_id,j.id)=(p_team,p_event,p_joined);
    if exists(select 1 from private.field_task_locations l where (l.team_id,l.event_id)=(p_team,p_event)
      and l.task_id is distinct from p_exclude and l.archived_at is null and l.joined_booth_id is null
      and l.mapped_booth_id in (v_joined.booth_a_id,v_joined.booth_b_id)) then
      raise exception 'An independent booth task already uses one of these halves.' using errcode='23P01';
    end if;
  elsif p_booth is not null and exists(
    select 1 from private.task_joined_booths j
    join private.field_task_locations l on (l.team_id,l.event_id,l.joined_booth_id)=(j.team_id,j.event_id,j.id)
    where (j.team_id,j.event_id)=(p_team,p_event) and p_booth in (j.booth_a_id,j.booth_b_id)
      and l.task_id is distinct from p_exclude and l.archived_at is null) then
    raise exception 'A joined booth task already uses this half.' using errcode='23P01';
  end if;
end;
$$;

-- Enforce overlap in every writer, including ordinary imported and temporary tasks.
create function private.guard_task_booth_overlap() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  v_booth uuid:=new.event_booth_id;
  v_map public.event_maps%rowtype;
  v_target_map public.event_maps%rowtype;
  v_joined uuid;
begin
  if new.archived_at is not null then return new; end if;
  if tg_op='UPDATE' and (new.event_booth_id,new.field_location_day,new.field_location_code,new.field_location_hall_id,
    new.field_joined_booth_id,new.archived_at) is not distinct from (old.event_booth_id,old.field_location_day,
    old.field_location_code,old.field_location_hall_id,old.field_joined_booth_id,old.archived_at) then return new; end if;
  perform 1 from public.events e where (e.team_id,e.id)=(new.team_id,new.event_id) for update;
  if new.field_location_code is null then
    select r.joined_booth_id into v_joined from public.source_requests r
      where (r.team_id,r.event_id,r.id)=(new.team_id,new.event_id,new.source_request_id);
  else
    select m.* into v_map from public.event_booths b join public.event_maps m
      on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
      where (b.team_id,b.event_id,b.id)=(new.team_id,new.event_id,new.event_booth_id);
    select m.* into v_target_map from public.event_maps m where (m.team_id,m.event_id,m.hall_id)
      =(new.team_id,new.event_id,coalesce(new.field_location_hall_id,v_map.hall_id))
      and m.event_day is not distinct from coalesce(new.field_location_day,v_map.event_day);
    if new.field_joined_booth_id is not null then
      select j.id,j.booth_a_id into v_joined,v_booth from private.task_joined_booths j
        where (j.team_id,j.event_id,j.id,j.event_map_id)=(new.team_id,new.event_id,new.field_joined_booth_id,v_target_map.id);
      if v_joined is null then
        raise exception 'The destination map does not contain both booth halves.' using errcode='22023';
      end if;
    else
      select b.id into v_booth from public.event_booths b where (b.team_id,b.event_id,b.event_map_id,b.normalized_booth_code)
        =(new.team_id,new.event_id,v_target_map.id,coalesce(private.demand_booth_code(new.field_location_code,
          v_target_map.template_snapshot->'rules'),new.field_location_code));
    end if;
  end if;
  perform private.check_task_booth_overlap(new.team_id,new.event_id,v_booth,v_joined,new.id);
  return new;
end;
$$;

create trigger task_booth_overlap_guard before insert or update of event_booth_id,field_location_day,
  field_location_code,field_location_hall_id,field_joined_booth_id,archived_at on public.booth_tasks
  for each row execute function private.guard_task_booth_overlap();

revoke all on function private.joined_booth_note(private.task_joined_booths),
  private.ensure_task_joined_booth(public.event_booths,uuid),private.is_joined_booth_label(text),
  private.resolve_task_joined_booth(uuid,uuid,date,uuid,text),private.check_task_booth_overlap(uuid,uuid,uuid,uuid,uuid),
  private.guard_task_booth_overlap() from public,anon,authenticated,service_role;

create or replace function private.task_entry_catalog(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_can_manage boolean;
  v_team_member boolean;
  v_days jsonb;
  v_halls jsonb;
  v_customers jsonb;
  v_can_add boolean;
begin
  if not private.has_full_event_access(p_team_id,p_event_id,v_actor)
    and not private.has_day_event_access(p_team_id,p_event_id,v_actor) then
    raise exception 'This activity is unavailable.' using errcode='42501';
  end if;
  v_can_manage:=private.can_manage_event(p_team_id,p_event_id);
  v_team_member:=exists(select 1 from public.team_members member
    where (member.team_id,member.user_id)=(p_team_id,v_actor) and member.membership_kind='member' and member.status='active');
  select coalesce(jsonb_agg(d.day order by d.day),'[]'::jsonb) into v_days
  from public.event_days d where (d.team_id,d.event_id)=(p_team_id,p_event_id)
    and private.can_operate_event_day(p_team_id,p_event_id,v_actor,d.day);
  if v_days='[]'::jsonb and private.can_operate_event_day(p_team_id,p_event_id,v_actor,null)
    and not exists(select 1 from public.event_days d where (d.team_id,d.event_id)=(p_team_id,p_event_id)) then
    v_days:='[null]'::jsonb;
  end if;
  with locations as (
    select c.event_day,c.hall_id from private.event_map_halls c where (c.team_id,c.event_id)=(p_team_id,p_event_id)
    union
    select m.event_day,m.hall_id from public.event_maps m where (m.team_id,m.event_id)=(p_team_id,p_event_id)
  ), booth_usage as materialized (
    select l.booth_group_id from private.field_task_locations l
    where (l.team_id,l.event_id)=(p_team_id,p_event_id) and l.archived_at is null
    group by l.booth_group_id
  ), halls as (
    select l.event_day,h.id,h.name,v.id venue_id,v.name venue_name,m.id map_id,m.template_snapshot
    from locations l
    join public.halls h on (h.team_id,h.id)=(p_team_id,l.hall_id)
    join public.venues v on (v.team_id,v.id)=(p_team_id,h.venue_id)
    left join public.event_maps m on (m.team_id,m.event_id,m.hall_id)=(p_team_id,p_event_id,h.id)
      and m.event_day is not distinct from l.event_day
    where h.archived_at is null and v.archived_at is null
      and private.can_operate_event_day(p_team_id,p_event_id,v_actor,l.event_day)
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',h.id,'day',h.event_day,'name',h.name,
    'venueId',h.venue_id,'venueName',h.venue_name,'mapId',h.map_id,'numbering',h.template_snapshot->'rules',
    'canAdd',v_can_manage and booths.items is not null and private.task_entry_day_open(p_team_id,p_event_id,h.event_day),
    'booths',coalesce(booths.items,'[]'::jsonb)) order by h.event_day,h.venue_name,h.name,h.id),'[]'::jsonb),
    v_can_manage and coalesce(bool_or(booths.items is not null and private.task_entry_day_open(p_team_id,p_event_id,h.event_day)),false)
  into v_halls,v_can_add
  from halls h
  left join lateral (
    select jsonb_agg(jsonb_build_object('id',b.id,'code',b.normalized_booth_code,
      'prefix',u.value->>'prefix','number',u.value->'number','suffix',b.unit_suffix,'cellId',b.cell_key,
      'hasIndependentTasks',independent.booth_group_id is not null)
      || case when n.version is not null then jsonb_build_object('note',private.task_entry_booth_note(n)) else '{}'::jsonb end
      || case when j.id is not null then jsonb_build_object('joinedBooth',jsonb_build_object(
        'id',j.id,'code',a.normalized_booth_code||'b','boothIds',jsonb_build_array(a.id,other_half.id),
        'boothCodes',jsonb_build_array(a.normalized_booth_code,other_half.normalized_booth_code),
        'hasTasks',combined.booth_group_id is not null)
        || case when j.version is not null then jsonb_build_object('note',private.joined_booth_note(j)) else '{}'::jsonb end)
        else '{}'::jsonb end
      order by u.value->>'prefix',(u.value->>'number')::bigint,b.unit_suffix,b.id) items
    from jsonb_array_elements(h.template_snapshot->'units') u(value)
    join public.event_booths b on (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,h.map_id)
      and (b.cell_key,b.unit_suffix,b.normalized_booth_code)=(u.value->>'cellId',u.value->>'suffix',u.value->>'code')
    left join private.booth_task_notes n on (n.team_id,n.event_id,n.event_booth_id)=(b.team_id,b.event_id,b.id)
    left join booth_usage independent on independent.booth_group_id=b.id
    left join private.task_joined_booths j on (j.team_id,j.event_id,j.event_map_id)=(b.team_id,b.event_id,b.event_map_id)
      and ((b.unit_suffix='a' and j.booth_a_id=b.id) or (b.unit_suffix='b' and j.booth_b_id=b.id))
    left join public.event_booths a on (a.team_id,a.event_id,a.id)=(j.team_id,j.event_id,j.booth_a_id)
    left join public.event_booths other_half on (other_half.team_id,other_half.event_id,other_half.id)=(j.team_id,j.event_id,j.booth_b_id)
    left join booth_usage combined on combined.booth_group_id=j.id
  ) booths on true;
  select coalesce(jsonb_agg(c.name order by c.name),'[]'::jsonb) into v_customers from (
    select distinct private.task_entry_customer_name(c.display_name) name from private.demand_customers c
    where c.team_id=p_team_id and (v_team_member and v_can_manage or exists(
      select 1 from public.source_requests r join private.field_task_locations l
        on (l.team_id,l.event_id,l.source_request_id)=(r.team_id,r.event_id,r.id)
      where (r.team_id,r.event_id,r.customer_id)=(p_team_id,p_event_id,c.id) and l.archived_at is null
        and private.can_operate_event_day(p_team_id,p_event_id,v_actor,l.event_day)))
  ) c where c.name<>'';
  return jsonb_build_object('days',v_days,'halls',v_halls,'customers',v_customers,'canAdd',v_can_add);
end;
$$;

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
  v_note_version bigint;
  v_previous_note_text text;
  v_previous_note_images jsonb;
  v_hash text;
  v_name text;
  v_name_ref text;
  v_customer_id uuid;
  v_priority text;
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
  v_priority:=p_command->>'priority';
  if v_name='' or v_priority is null or v_priority not in ('high','normal','low') then
    raise exception 'Enter a customer name and a valid priority.' using errcode='22023';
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

create or replace function private.list_demand_tasks(p_team_id uuid,p_event_id uuid,p_after uuid)
returns setof jsonb language plpgsql stable security definer set search_path='' as $$
declare v_user uuid := private.member_actor();
begin
  if not private.has_full_event_access(p_team_id,p_event_id,v_user)
    and not private.has_day_event_access(p_team_id,p_event_id,v_user) then
    raise exception 'This activity is unavailable.' using errcode='42501';
  end if;
  return query
    select jsonb_build_object(
      'taskId',t.id,'taskVersion',t.version::text,'requestId',r.id,'eventBoothId',l.booth_group_id,'eventMapId',coalesce(l.map_id::text,''),
      'boothIsMapped',l.mapped_booth_id is not null,'eventDay',l.event_day,'venueName',v.name,'hallName',h.name,
      'boothCode',l.booth_code,'sourceSystem',coalesce(c.source_system,r.source_system),'customerRef',coalesce(c.customer_ref,r.id::text),
      'customerName',coalesce(c.display_name,'未指定客户'),'itemName',r.item_name,'quantityRequested',r.quantity_requested,'unitLabel',coalesce(r.unit_label,'件'),
      'maxUnitPriceMinor',r.max_unit_price_minor,'priority',r.priority,'requestImage',private.field_demand_image_projection(r.request_images,t.field_request_images),'note',r.note,
      'boothCustomerNote',n.note,'boothImage',coalesce(d.images,'[]'::jsonb),'boothURL',d.booth_url,
      'assignedTo',null,'executionStatus',t.execution_status,'resultStatus',t.result_status)
      || case when r.customer_demand_id is not null then jsonb_build_object('customerDemandId',r.customer_demand_id,
        'referenceUnitPriceMinor',r.reference_unit_price_minor) else '{}'::jsonb end
      || case when l.joined_booth_id is not null then jsonb_build_object(
        'joinedBoothIds',l.joined_booth_ids,'joinedBoothCodes',l.joined_booth_codes)
        || case when joined_note.version is not null then jsonb_build_object('boothTaskNote',private.joined_booth_note(joined_note))
          else '{}'::jsonb end
        when booth_note.version is not null then jsonb_build_object('boothTaskNote',private.task_entry_booth_note(booth_note))
        else '{}'::jsonb end
    from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    left join private.demand_customers c on (c.team_id,c.id)=(r.team_id,r.customer_id)
    join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    join public.halls h on (h.team_id,h.id)=(l.team_id,l.hall_id)
    join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    left join private.demand_booth_details d on (d.team_id,d.event_id,d.event_booth_id)=(l.team_id,l.event_id,l.source_booth_id)
    left join private.demand_booth_customer_notes n on (n.team_id,n.event_id,n.event_booth_id,n.customer_id)=(l.team_id,l.event_id,l.source_booth_id,c.id)
    left join private.task_joined_booths joined_note on (joined_note.team_id,joined_note.event_id,joined_note.id)
      =(l.team_id,l.event_id,l.joined_booth_id)
    left join private.booth_task_notes booth_note on (booth_note.team_id,booth_note.event_id,booth_note.event_booth_id)
      =(l.team_id,l.event_id,l.mapped_booth_id)
    where (t.team_id,t.event_id)=(p_team_id,p_event_id) and (p_after is null or t.id>p_after)
      and l.archived_at is null
      and private.can_operate_event_day(t.team_id,t.event_id,v_user,l.event_day)
    order by t.id limit 100;
end;
$$;

create or replace function private.field_demand_image_allowed(p_path text,p_write boolean) returns boolean
language sql stable security definer set search_path='' as $$
  with staged as (select private.task_entry_image_path(p_path) parts),
  task_path as (select private.field_demand_image_path(p_path) parts)
  select case
    when p_write and (select parts from staged) is not null then exists(
      select 1 from staged
      join public.event_booths b on b.team_id::text=parts[1] and b.event_id::text=parts[2] and b.id::text=parts[3]
      join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
      join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
      join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
      where parts[5]=(select auth.uid())::text and private.my_event_day_operation(b.team_id,b.event_id,m.event_day)
        and private.can_manage_event(b.team_id,b.event_id) and private.task_entry_day_open(b.team_id,b.event_id,m.event_day)
        and private.task_entry_current_booth(b,m))
    when not p_write and (select parts[4] from staged)='note' then exists(
      select 1 from staged
      join private.booth_task_notes n on n.team_id::text=parts[1] and n.event_id::text=parts[2] and n.event_booth_id::text=parts[3]
      where n.image_paths ? p_path
        and private.my_event_day_operation(n.team_id,n.event_id,private.event_booth_day(n.team_id,n.event_id,n.event_booth_id)))
      or exists(select 1 from staged
        join private.task_joined_booths j on j.team_id::text=parts[1] and j.event_id::text=parts[2] and j.booth_a_id::text=parts[3]
        where j.image_paths ? p_path
          and private.my_event_day_operation(j.team_id,j.event_id,private.event_booth_day(j.team_id,j.event_id,j.booth_a_id)))
    else exists(select 1 from task_path
      join private.field_task_locations l on l.team_id::text=parts[1] and l.event_id::text=parts[2] and l.task_id::text=parts[3]
      join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(l.team_id,l.event_id,l.task_id)
      where l.archived_at is null and private.my_event_day_operation(l.team_id,l.event_id,l.event_day)
        and case when p_write then parts[4]=(select auth.uid())::text else t.field_request_images ? p_path end)
  end;
$$;

create or replace function private.field_task_location_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid := private.member_actor();
  v_type text := p_command->>'type';
  v_command_type text;
  v_hash text;
  v_previous public.operation_receipts%rowtype;
  v_event public.events%rowtype;
  v_task public.booth_tasks%rowtype;
  v_before private.field_task_locations%rowtype;
  v_after private.field_task_locations%rowtype;
  v_target_day date;
  v_target_hall uuid;
  v_target_code text;
  v_explicit_day date;
  v_explicit_hall uuid;
  v_explicit_code text;
  v_target_joined_id uuid;
  v_item jsonb;
  v_original_images jsonb;
  v_images jsonb;
  v_image text;
  v_path text[];
  v_changes jsonb := '[]'::jsonb;
  v_change jsonb;
  v_revision bigint;
  v_response jsonb;
  v_count integer;
  v_reminder_change text;
  v_reminder_due timestamptz;
  v_reminder_fits boolean;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object'
    or v_type is null or v_type not in ('relocate','remove','images')
    or jsonb_typeof(p_command->'items') is distinct from 'array' or octet_length(p_command::text)>32768 then
    raise exception 'Invalid task correction.' using errcode='22023';
  end if;
  v_count := jsonb_array_length(p_command->'items');
  if v_count not between 1 and 100 or (select count(distinct item->>'taskId') from jsonb_array_elements(p_command->'items') item)<>v_count
    or (v_type='remove' and p_command ?| array['targetDay','boothCode','targetBoothId','requestImages'])
    or (v_type='images' and (not (p_command ? 'requestImages') or p_command ?| array['targetDay','boothCode','targetBoothId']))
    or (v_type='relocate' and not (p_command ?| array['targetDay','boothCode','targetBoothId','requestImages'])) then
    raise exception 'Choose tasks and specify a valid correction.' using errcode='22023';
  end if;
  if p_command ? 'targetDay' then
    if jsonb_typeof(p_command->'targetDay') not in ('string','null')
      or (p_command->>'targetDay' is not null and p_command->>'targetDay' !~ '^\d{4}-\d{2}-\d{2}$') then
      raise exception 'Choose an activity day.' using errcode='22023';
    end if;
    v_explicit_day := (p_command->>'targetDay')::date;
  end if;
  if p_command ? 'boothCode' then
    v_explicit_code := translate(private.demand_location_key(private.demand_text(p_command->'boothCode',1,80,'booth code')),'－‐‑‒–—―−','--------');
    if v_explicit_code='' or v_explicit_code ~ '[[:cntrl:]]' then
      raise exception 'Enter a booth code.' using errcode='22023';
    end if;
  end if;
  if p_command ? 'requestImages' then
    if v_count<>1 or jsonb_typeof(p_command->'requestImages') is distinct from 'array' then
      raise exception 'Edit demand images for one task at a time.' using errcode='22023';
    end if;
    v_images := p_command->'requestImages';
    if jsonb_array_length(v_images)>10 or exists (select 1 from jsonb_array_elements(v_images) i where jsonb_typeof(i)<>'string')
      or (select count(distinct value) from jsonb_array_elements_text(v_images))<>jsonb_array_length(v_images) then
      raise exception 'Up to ten distinct demand images are supported.' using errcode='22023';
    end if;
  end if;
  if not private.has_full_event_access(p_team_id,p_event_id,v_actor) and not private.has_day_event_access(p_team_id,p_event_id,v_actor) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not private.has_full_event_access(p_team_id,p_event_id,v_actor) and not private.has_day_event_access(p_team_id,p_event_id,v_actor) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;

  v_command_type := 'field_task_'||v_type;
  v_hash := encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  select * into v_previous from public.operation_receipts r where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if (v_previous.actor_id,v_previous.command_type,v_previous.payload_hash) is distinct from (v_actor,v_command_type,v_hash) then
      raise exception 'This operation identifier has already been used.' using errcode='23505';
    end if;
    return v_previous.response;
  end if;
  select * into strict v_event from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);
  if v_event.status in ('closed','archived') or exists(select 1 from public.settlement_versions s where (s.team_id,s.event_id)=(p_team_id,p_event_id) and s.status='finalized') then
    raise exception 'The activity has already closed or settled.' using errcode='23514';
  end if;
  if p_command ? 'targetDay' then
    if (v_explicit_day is not null and not exists(select 1 from public.event_days d where (d.team_id,d.event_id,d.day)=(p_team_id,p_event_id,v_explicit_day)))
      or (v_explicit_day is null and exists(select 1 from public.event_days d where (d.team_id,d.event_id)=(p_team_id,p_event_id))) then
      raise exception 'Choose an existing activity day.' using errcode='22023';
    end if;
  end if;
  if p_command ? 'targetBoothId' then
    select m.event_day,m.hall_id,b.normalized_booth_code into v_explicit_day,v_explicit_hall,v_explicit_code
    from public.event_booths b join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,(p_command->>'targetBoothId')::uuid)
      and (not (p_command ? 'targetDay') or m.event_day is not distinct from v_explicit_day)
      and (not (p_command ? 'boothCode') or b.normalized_booth_code=coalesce(private.demand_booth_code(v_explicit_code,m.template_snapshot->'rules'),v_explicit_code));
    if not found or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_explicit_day) then
      raise exception 'The selected map booth is unavailable.' using errcode='42501';
    end if;
  end if;

  for v_item in select value from jsonb_array_elements(p_command->'items') order by value->>'taskId' loop
    if jsonb_typeof(v_item) is distinct from 'object' or jsonb_typeof(v_item->'taskId') is distinct from 'string'
      or jsonb_typeof(v_item->'version') is distinct from 'string' or coalesce(v_item->>'version','') !~ '^[1-9][0-9]{0,18}$' then
      raise exception 'A task and its current version are required.' using errcode='22023';
    end if;
    select * into v_task from public.booth_tasks t where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,(v_item->>'taskId')::uuid);
    select * into v_before from private.field_task_locations l where (l.team_id,l.event_id,l.task_id)=(p_team_id,p_event_id,v_task.id);
    if not found or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_before.event_day) then
      raise exception 'The activity task is unavailable.' using errcode='42501';
    end if;
    if v_task.archived_at is not null or v_task.version::text is distinct from v_item->>'version' then
      raise exception 'The task changed. Refresh before retrying.' using errcode='40001';
    end if;
    v_target_day := v_before.event_day;
    v_target_hall := v_before.hall_id;
    v_target_code := v_before.booth_code;
    if p_command ?| array['targetDay','targetBoothId'] then v_target_day := v_explicit_day; end if;
    if p_command ? 'targetBoothId' then v_target_hall := v_explicit_hall; end if;
    if p_command ?| array['boothCode','targetBoothId'] then v_target_code := v_explicit_code; end if;
    if not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_target_day) then
      raise exception 'The destination activity day is unavailable.' using errcode='42501';
    end if;
    v_target_joined_id:=v_task.field_joined_booth_id;
    if p_command ?| array['targetDay','boothCode','targetBoothId'] then
      v_target_joined_id:=null;
      if private.is_joined_booth_label(v_target_code) then
        v_target_joined_id:=private.resolve_task_joined_booth(p_team_id,p_event_id,v_target_day,v_target_hall,v_target_code);
      end if;
    end if;
    v_change := jsonb_build_object('entity','booth_task','entityId',v_task.id,'taskId',v_task.id,
      'action',case when v_type='remove' then 'archive' else 'upsert' end,
      'eventDay',v_before.event_day,'fromEventDay',v_before.event_day,'toEventDay',v_target_day,
      'fromBoothCode',v_before.booth_code,'toBoothCode',v_target_code,'taskVersion',(v_task.version+1)::text);
    if v_images is not null then
      select r.request_images into strict v_original_images from public.source_requests r where r.id=v_task.source_request_id;
      for v_image in select value from jsonb_array_elements_text(v_images) loop
        if v_image like 'https://%' then
          perform private.demand_link(to_jsonb(v_image));
        else
          v_path := private.field_demand_image_path(v_image);
          if v_path is null or (v_path[1],v_path[2],v_path[3]) is distinct from (p_team_id::text,p_event_id::text,v_task.id::text)
            or (not coalesce(v_task.field_request_images ? v_image,false) and (v_path[4]<>v_actor::text
              or not exists(select 1 from storage.objects o where o.bucket_id='stallrun-demand-images' and o.name=v_image and o.owner_id=v_actor::text))) then
            raise exception 'The demand image is unavailable.' using errcode='42501';
          end if;
        end if;
      end loop;
      v_change := v_change || jsonb_build_object('beforeImageCount',jsonb_array_length(coalesce(v_task.field_request_images,v_original_images)),
        'afterImageCount',jsonb_array_length(v_images));
    end if;
    update public.booth_tasks t set
      field_location_day=case when p_command ?| array['targetDay','boothCode','targetBoothId'] then v_target_day else t.field_location_day end,
      field_location_code=case when p_command ?| array['targetDay','boothCode','targetBoothId'] then v_target_code else t.field_location_code end,
      field_location_hall_id=case when p_command ?| array['targetDay','boothCode','targetBoothId'] then v_target_hall else t.field_location_hall_id end,
      field_joined_booth_id=v_target_joined_id,
      field_request_images=coalesce(v_images,t.field_request_images),
      archived_at=case when v_type='remove' then clock_timestamp() else null end,
      version=version+1,updated_at=clock_timestamp()
    where t.id=v_task.id;
    select * into strict v_after from private.field_task_locations l where (l.team_id,l.event_id,l.task_id)=(p_team_id,p_event_id,v_task.id);
    v_change := v_change || jsonb_build_object('toBoothCode',v_after.booth_code);
    v_reminder_change := null;
    if v_type='remove' then
      update public.field_deferrals d set removed_at=clock_timestamp(),updated_at=clock_timestamp(),revision=revision+1
      where (d.team_id,d.event_id,d.task_id)=(p_team_id,p_event_id,v_task.id) and d.removed_at is null;
      if found then v_reminder_change := 'removed'; end if;
    elsif v_target_day is distinct from v_before.event_day then
      select ((d.due_at at time zone 'Asia/Tokyo') +
        (v_target_day-coalesce(v_before.event_day,(d.due_at at time zone 'Asia/Tokyo')::date))*interval '1 day') at time zone 'Asia/Tokyo'
      into v_reminder_due from public.field_deferrals d
      where (d.team_id,d.event_id,d.task_id)=(p_team_id,p_event_id,v_task.id) and d.removed_at is null;
      if found then
        v_reminder_fits := private.field_deferral_time_allowed(v_event,v_target_day,v_reminder_due);
        update public.field_deferrals d set due_at=case when v_reminder_fits then v_reminder_due else d.due_at end,
          removed_at=case when not v_reminder_fits then clock_timestamp() end,
          updated_at=clock_timestamp(),revision=revision+1
        where (d.team_id,d.event_id,d.task_id)=(p_team_id,p_event_id,v_task.id);
        v_reminder_change := case when v_reminder_fits then 'moved' else 'removed_outside_hours' end;
      end if;
    end if;
    if v_reminder_change is not null then v_change := v_change || jsonb_build_object('reminder',v_reminder_change); end if;
    v_changes := v_changes||jsonb_build_array(v_change);
  end loop;

  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(p_team_id,p_event_id,p_operation_id,v_command_type,v_changes) returning revision into v_revision;
  v_response := jsonb_build_object('revision',v_revision::text,'updatedCount',v_count);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,v_actor,v_command_type,v_hash,'accepted',v_revision,v_response);
  return v_response;
end;
$$;

create or replace function private.field_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_type text := p_command->>'type';
  v_command_type text;
  v_hash text;
  v_existing public.operation_receipts%rowtype;
  v_event public.events%rowtype;
  v_task public.booth_tasks%rowtype;
  v_request public.source_requests%rowtype;
  v_purchase public.purchase_records%rowtype;
  v_prev uuid;
  v_task_id uuid;
  v_task_version bigint;
  v_booth public.event_booths%rowtype;
  v_joined_id uuid;
  v_booth_id uuid;
  v_customer uuid;
  v_settlement uuid;
  v_version integer;
  v_total bigint;
  v_snapshot_hash text;
  v_quantity integer;
  v_price bigint;
  v_status text;
  v_note text;
  v_item_name text;
  v_customer_name text;
  v_changes jsonb := '[]'::jsonb;
  v_response jsonb;
  v_revision bigint;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object'
    or v_type is null or v_type not in ('record','mark','add','finalize') then
    raise exception 'Invalid field operation.' using errcode='22023';
  end if;
  v_command_type := 'field_'||v_type;
  if not private.has_full_event_access(p_team_id,p_event_id,v_user)
    and not private.has_day_event_access(p_team_id,p_event_id,v_user) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  -- Serialize assignment, membership and purchase writes in the same event.
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  if (v_type='finalize' and not private.can_manage_event(p_team_id,p_event_id))
    or (v_type<>'finalize' and not private.has_full_event_access(p_team_id,p_event_id,v_user)
      and not private.has_day_event_access(p_team_id,p_event_id,v_user)) then
    raise exception 'The account cannot perform this operation.' using errcode='42501';
  end if;
  v_hash := encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  select * into v_existing from public.operation_receipts r
    where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if v_existing.actor_id<>v_user or v_existing.command_type<>v_command_type or v_existing.payload_hash<>v_hash then
      raise exception 'This operation identifier has already been used.' using errcode='23505';
    end if;
    if not private.has_full_event_access(p_team_id,p_event_id,v_user) and (
      (v_type='add' and not private.can_operate_event_day(p_team_id,p_event_id,v_user,
        private.event_booth_day(p_team_id,p_event_id,coalesce((
          select j.booth_a_id from private.task_joined_booths j
          where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,(p_command->>'boothId')::uuid)
        ),(p_command->>'boothId')::uuid))))
      or (v_type in ('record','mark') and not private.can_operate_event_day(p_team_id,p_event_id,v_user,
        private.field_task_day(p_team_id,p_event_id,(p_command->>'taskId')::uuid)))
    ) then
      raise exception 'The activity day is unavailable.' using errcode='42501';
    end if;
    return v_existing.response;
  end if;

  select * into strict v_event from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);
  if v_event.status in ('closed','archived') or exists(
    select 1 from public.settlement_versions s
    where (s.team_id,s.event_id)=(p_team_id,p_event_id) and s.status='finalized'
  ) then raise exception 'The activity has finished.' using errcode='23514'; end if;

  if v_type='record' then
    v_task := private.field_task_for_write(p_team_id,p_event_id,p_command,null);
    v_task_id := v_task.id;
    v_quantity := private.field_integer(p_command->'quantity',0,1000000);
    if not (p_command ? 'unitPriceMinor') then
      raise exception 'Provide the unit price or an explicit null.' using errcode='22023';
    end if;
    if p_command->'unitPriceMinor'<>'null'::jsonb then
      v_price := private.field_integer(p_command->'unitPriceMinor',0,9007199254740991);
      if v_price::numeric*v_quantity>9007199254740991 then
        raise exception 'Purchase amount is outside the accepted range.' using errcode='22023';
      end if;
    end if;
    v_note := private.demand_text(p_command->'note',0,2000,'purchase note');
    v_status := p_command->>'resultStatus';
    if v_status is null or v_status not in ('purchased','partial','unavailable','cancelled') then
      raise exception 'Choose a purchase result.' using errcode='22023';
    end if;
    select * into strict v_request from public.source_requests r where r.id=v_task.source_request_id;
    select p.id into v_prev from private.field_latest_purchases(p_team_id,p_event_id) p where p.task_id=v_task.id;
    insert into public.purchase_records(team_id,event_id,task_id,source_request_id,quantity,
      unit_price_minor,result_status,note,supersedes_record_id,recorded_by)
    values(p_team_id,p_event_id,v_task.id,v_task.source_request_id,v_quantity,v_price,v_status,v_note,v_prev,v_user)
    returning * into v_purchase;
    update public.booth_tasks set execution_status='done',result_status=v_purchase.result_status,
      provisional_result=null,version=version+1,updated_at=now(),
      exception_flags=array_remove(array[
        case when v_purchase.result_status='partial' then 'partial_purchase' end,
        case when v_quantity>v_request.quantity_requested then 'over_purchase' end,
        case when v_quantity>0 and v_price>v_request.max_unit_price_minor then 'price_exceeds_limit' end
      ],null)
    where id=v_task.id;
    v_changes := jsonb_build_array(
      jsonb_build_object('entity','booth_task','entityId',v_task.id,'action','upsert'),
      jsonb_build_object('entity','purchase_record','entityId',v_purchase.id,'action','upsert')
    );
  elsif v_type='mark' then
    v_task := private.field_task_for_write(p_team_id,p_event_id,p_command,null);
    v_task_id := v_task.id;
    if v_task.execution_status='done' then
      raise exception 'A completed task cannot receive a provisional result.' using errcode='40001';
    end if;
    v_status := p_command->>'mark';
    if not (p_command ? 'mark') or (v_status is not null and v_status not in ('partial','unavailable')) then
      raise exception 'Choose a provisional result.' using errcode='22023';
    end if;
    update public.booth_tasks set provisional_result=v_status,version=version+1,updated_at=now()
      where id=v_task.id returning version into v_task_version;
    v_changes := jsonb_build_array(jsonb_build_object('entity','booth_task','entityId',v_task.id,'action','upsert'));
  elsif v_type='add' then
    if v_event.status='settling' then
      raise exception 'The activity no longer accepts new requests.' using errcode='23514';
    end if;
    v_booth_id:=(p_command->>'boothId')::uuid;
    select j.id,j.booth_a_id into v_joined_id,v_booth_id from private.task_joined_booths j
      where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,v_booth_id);
    if not found then v_booth_id:=(p_command->>'boothId')::uuid; end if;
    select * into v_booth from public.event_booths b
      where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,v_booth_id);
    if not found then raise exception 'Select a booth from the published activity map.' using errcode='22023'; end if;
    if not private.can_operate_event_day(p_team_id,p_event_id,v_user,
      private.event_booth_day(p_team_id,p_event_id,v_booth.id)) then
      raise exception 'The activity booth is unavailable.' using errcode='42501';
    end if;
    if p_command ? 'joinedBoothId' then
      if v_joined_id is not null or jsonb_typeof(p_command->'joinedBoothId') is distinct from 'string' then
        raise exception 'Select the two halves of the same booth.' using errcode='22023';
      end if;
      v_joined_id:=private.ensure_task_joined_booth(v_booth,(p_command->>'joinedBoothId')::uuid);
    end if;
    perform private.check_task_booth_overlap(p_team_id,p_event_id,v_booth.id,v_joined_id,null);
    v_item_name := btrim(private.demand_text(p_command->'itemName',1,300,'item name'));
    v_customer_name := btrim(private.demand_text(p_command->'customerName',1,200,'customer name'));
    v_note := private.demand_text(p_command->'note',0,2000,'request note');
    v_quantity := private.field_integer(p_command->'quantity',1,1000000);
    if not (p_command ? 'unitPriceMinor') then
      raise exception 'Provide the unit price or an explicit null.' using errcode='22023';
    end if;
    if p_command->'unitPriceMinor'<>'null'::jsonb then
      v_price := private.field_integer(p_command->'unitPriceMinor',0,9007199254740991);
    end if;
    insert into private.demand_customers(team_id,source_system,customer_ref,display_name)
      values(p_team_id,'stallrun.field.temporary',p_event_id::text||':'||p_operation_id::text,v_customer_name) returning id into v_customer;
    insert into public.source_requests(team_id,event_id,source_system,external_request_id,raw_payload,payload_hash,
      requested_booth_code,item_name,note,quantity_requested,max_unit_price_minor,event_booth_id,resolved_at,customer_id,unit_label,joined_booth_id)
    values(p_team_id,p_event_id,'stallrun.field.temporary',p_operation_id::text,p_command,v_hash,v_booth.normalized_booth_code,
      v_item_name,nullif(v_note,''),v_quantity,v_price,v_booth.id,now(),v_customer,'件',v_joined_id)
    returning * into v_request;
    insert into public.booth_tasks(team_id,event_id,source_request_id,event_booth_id)
      values(p_team_id,p_event_id,v_request.id,v_booth.id) returning id into v_task_id;
    v_changes := jsonb_build_array(
      jsonb_build_object('entity','source_request','entityId',v_request.id,'action','upsert'),
      jsonb_build_object('entity','booth_task','entityId',v_task_id,'action','upsert')
    );
  else
    if jsonb_typeof(p_command->'expectedRevision') is distinct from 'string'
      or v_event.last_revision::text is distinct from p_command->>'expectedRevision' then
      raise exception 'The activity changed. Review the latest settlement before confirming.' using errcode='40001';
    end if;
    select coalesce(max(s.version),0)+1 into v_version from public.settlement_versions s
      where (s.team_id,s.event_id)=(p_team_id,p_event_id);
    insert into public.settlement_versions(team_id,event_id,version,based_on_revision)
      values(p_team_id,p_event_id,v_version,v_event.last_revision) returning id into v_settlement;
    insert into public.settlement_lines(team_id,event_id,settlement_version_id,purchase_record_id,source_request_id)
      select p_team_id,p_event_id,v_settlement,p.id,p.source_request_id
      from private.field_latest_purchases(p_team_id,p_event_id) p;
    select encode(sha256(convert_to(coalesce(jsonb_agg(jsonb_build_object(
      'purchaseRecordId',l.purchase_record_id,'sourceRequestId',l.source_request_id,'quantity',l.quantity,
      'unitPriceMinor',l.unit_price_minor,'request',l.request_snapshot
    ) order by l.source_request_id),'[]'::jsonb)::text,'UTF8')),'hex')
      into v_snapshot_hash from public.settlement_lines l where l.settlement_version_id=v_settlement;
    -- The existing guard recomputes the total and rejects missing or unpriced facts.
    update public.settlement_versions set status='finalized',finalized_by=v_user,finalized_at=now(),
      snapshot_hash=v_snapshot_hash,total_minor=0 where id=v_settlement returning total_minor into v_total;
    v_changes := jsonb_build_array(jsonb_build_object('entity','settlement_version','entityId',v_settlement,'action','upsert'));
  end if;

  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(p_team_id,p_event_id,p_operation_id,v_command_type,v_changes) returning revision into v_revision;
  v_response := jsonb_strip_nulls(jsonb_build_object(
    'revision',v_revision::text,'taskId',v_task_id,'taskVersion',v_task_version::text,'purchaseId',v_purchase.id,
    'settlementId',v_settlement,'totalMinor',v_total
  ));
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,v_user,v_command_type,v_hash,'accepted',v_revision,v_response);
  return v_response;
end;
$$;

create or replace function private.guard_formal_settlement_task() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  v_team uuid;
  v_event uuid;
  v_old_day date;
  v_new_day date;
  v_changes_location boolean:=false;
begin
  if tg_op='INSERT' then
    v_team:=new.team_id;
    v_event:=new.event_id;
  else
    v_team:=old.team_id;
    v_event:=old.event_id;
    if tg_op='UPDATE' then
      v_changes_location:=(old.event_booth_id,old.field_location_day,old.field_location_code,old.field_location_hall_id,old.field_joined_booth_id,old.archived_at)
        is distinct from (new.event_booth_id,new.field_location_day,new.field_location_code,new.field_location_hall_id,new.field_joined_booth_id,new.archived_at);
      if not v_changes_location and (old.execution_status,old.result_status,old.provisional_result,old.exception_flags)
        is not distinct from (new.execution_status,new.result_status,new.provisional_result,new.exception_flags) then return new; end if;
    end if;
  end if;
  perform 1 from public.events where (team_id,id)=(v_team,v_event) for update;
  if tg_op<>'INSERT' then
    v_old_day:=coalesce(old.field_location_day,private.event_booth_day(v_team,v_event,old.event_booth_id));
  end if;
  if tg_op<>'DELETE' then
    v_new_day:=coalesce(new.field_location_day,private.event_booth_day(v_team,v_event,new.event_booth_id));
  end if;
  if tg_op='UPDATE' and v_changes_location and v_old_day is distinct from v_new_day
    and old.archived_at is null and new.archived_at is null and old.event_booth_id=new.event_booth_id
    and (old.execution_status,old.result_status,old.provisional_result,old.exception_flags)
      is not distinct from (new.execution_status,new.result_status,new.provisional_result,new.exception_flags)
    and private.field_settlement_transfer_authorized(v_team,v_event,old.id,v_old_day,v_new_day) then
    return new;
  end if;
  if (tg_op<>'INSERT' and private.field_settlement_day_frozen(v_team,v_event,v_old_day))
    or (tg_op<>'DELETE' and private.field_settlement_day_frozen(v_team,v_event,v_new_day))
    or (tg_op<>'INSERT' and (v_changes_location or tg_op='DELETE')
      and private.field_settlement_pending_arrival(v_team,v_event,old.id,v_old_day)) then
    raise exception 'This activity day has an immutable settlement. Submit a formal correction.' using errcode='23514';
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;

-- Keep the two physical IDs together when an applied map is replaced.
create or replace function private.event_map_replacement_plan(p_map public.event_maps,p_units jsonb,p_rules jsonb)
returns jsonb language sql stable security invoker set search_path='' as $$
  with new_units as (
    select u->>'code' code,u->>'cellId' cell_key,u->>'prefix' prefix,u->>'number' booth_number,u->>'suffix' suffix
    from jsonb_array_elements(p_units) u
  ), joined_pairs as (
    select j.id,j.booth_a_id,j.booth_b_id,a.code a_code,b.code b_code
    from private.task_joined_booths j
    join public.event_booths old_a on (old_a.team_id,old_a.event_id,old_a.id)=(j.team_id,j.event_id,j.booth_a_id)
    join lateral (
      select u->>'prefix' prefix,u->>'number' booth_number
      from jsonb_array_elements(p_map.template_snapshot->'units') u
      where u->>'cellId'=old_a.cell_key and u->>'suffix'='a'
    ) previous on true
    left join new_units a on (a.prefix,a.booth_number,a.suffix)=(previous.prefix,previous.booth_number,'a')
    left join new_units b on (b.cell_key,b.prefix,b.booth_number,b.suffix)=(a.cell_key,a.prefix,a.booth_number,'b')
    where (j.team_id,j.event_id,j.event_map_id)=(p_map.team_id,p_map.event_id,p_map.id)
  ), joined_halves as (
    select booth_a_id id,case when b_code is not null then a_code end code from joined_pairs
    union all
    select booth_b_id,b_code from joined_pairs
  ), effective_conflicts as (
    select distinct old_a.normalized_booth_code code
    from joined_pairs pair
    join public.event_booths old_a on old_a.id=pair.booth_a_id
    join private.field_task_locations l on (l.team_id,l.event_id,l.map_id)=(p_map.team_id,p_map.event_id,p_map.id)
      and l.joined_booth_id is null and l.archived_at is null
    join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(l.team_id,l.event_id,l.task_id)
    where t.field_location_code is not null
      and coalesce(private.demand_booth_code(t.field_location_code,p_rules),t.field_location_code) in (pair.a_code,pair.b_code)
      and exists(select 1 from private.field_task_locations j where (j.team_id,j.event_id,j.joined_booth_id)
        =(p_map.team_id,p_map.event_id,pair.id) and j.archived_at is null)
  ), old_booths as (
    select b.id,b.normalized_booth_code as old_code,
      j.id is not null or count(s.id)>0 or exists(select 1 from private.demand_booth_details d
        where (d.team_id,d.event_id,d.event_booth_id)=(b.team_id,b.event_id,b.id))
        or exists(select 1 from private.demand_booth_customer_notes d
        where (d.team_id,d.event_id,d.event_booth_id)=(b.team_id,b.event_id,b.id)) as required,
      case
        when j.id is not null then case when count(s.id) filter(where
          private.demand_booth_code(s.requested_booth_code,p_map.template_snapshot->'rules') is distinct from b.normalized_booth_code
          and c.code is distinct from j.code)=0 then j.code end
        when count(s.id)=0 then b.normalized_booth_code
        when count(distinct c.code)=1 and count(c.code)=count(s.id) then min(c.code) end as proposed_code
    from public.event_booths b
    left join joined_halves j on j.id=b.id
    left join public.source_requests s on (s.team_id,s.event_id,s.event_booth_id)=(b.team_id,b.event_id,b.id)
      and s.joined_booth_id is null
    left join new_units c on c.code=private.demand_booth_code(s.requested_booth_code,p_rules)
    where (b.team_id,b.event_id,b.event_map_id)=(p_map.team_id,p_map.event_id,p_map.id)
    group by b.id,j.id,j.code
  ), required as (
    select b.*,count(*) over(partition by b.proposed_code) as proposals
    from old_booths b where b.required
  ), bindings as (
    select r.id,r.proposed_code as code from required r join new_units c on c.code=r.proposed_code
    where r.proposals=1
    union all
    select b.id,b.old_code from old_booths b join new_units c on c.code=b.old_code
    where not b.required and not exists(select 1 from required r where r.proposed_code=b.old_code)
  )
  select jsonb_build_object(
    'blocked',coalesce((select jsonb_agg(blocked.code order by blocked.code) from (
      select r.old_code code from required r where not exists(select 1 from bindings b where b.id=r.id)
      union select code from effective_conflicts
    ) blocked),'[]'::jsonb),
    'matched_count',(select count(*) from required r join bindings b on b.id=r.id),
    'booth_count',jsonb_array_length(p_units),
    'bindings',coalesce((select jsonb_object_agg(b.code,b.id) from bindings b),'{}'::jsonb));
$$;

notify pgrst,'reload schema';
commit;
