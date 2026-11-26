-- Stage 8C: booth info URL storage, validation, backfill, and RPC projections.
begin;

alter table public.event_booths
  add column info_url text,
  add column info_url_cleared boolean not null default false,
  add constraint event_booths_info_url_check check (
    info_url is null or (
      char_length(info_url) <= 2048
      and info_url ~* '^https?://(\[[0-9a-f]*:[0-9a-f]*:[0-9a-f:.]*\]|[^/?#:[:space:]　[:cntrl:]\\@\[\]<>"{}|^`%]+)(:([0-9]{1,4}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?([/?#]|$)'
      and info_url !~ '[[:space:]　[:cntrl:]]'
      and strpos(info_url, chr(92)) = 0
    )
  ),
  add constraint event_booths_info_url_cleared_check check (
    not (info_url is not null and info_url_cleared)
  );

alter table private.task_joined_booths
  add column info_url text,
  add column info_url_cleared boolean not null default false,
  add constraint task_joined_booths_info_url_check check (
    info_url is null or (
      char_length(info_url) <= 2048
      and info_url ~* '^https?://(\[[0-9a-f]*:[0-9a-f]*:[0-9a-f:.]*\]|[^/?#:[:space:]　[:cntrl:]\\@\[\]<>"{}|^`%]+)(:([0-9]{1,4}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?([/?#]|$)'
      and info_url !~ '[[:space:]　[:cntrl:]]'
      and strpos(info_url, chr(92)) = 0
    )
  ),
  add constraint task_joined_booths_info_url_cleared_check check (
    not (info_url is not null and info_url_cleared)
  );

-- Allow booth info URL updates while keeping published booth identity and geometry immutable.
create or replace function private.guard_event_booth_replacement() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if tg_op='UPDATE'
    and (to_jsonb(new)-array['info_url','info_url_cleared'])=(to_jsonb(old)-array['info_url','info_url_cleared'])
    and (new.info_url,new.info_url_cleared) is distinct from (old.info_url,old.info_url_cleared) then
    return new;
  end if;
  if exists (select 1 from private.event_map_replacements r join public.event_maps m
      on (m.team_id,m.event_id,m.id,m.template_version_id)=(r.team_id,r.event_id,r.map_id,r.replacement_version_id)
      where (r.team_id,r.event_id,r.map_id)=(old.team_id,old.event_id,old.event_map_id) and r.transaction_id=txid_current()
        and r.replacement_version_id::text=current_setting('stallrun.map_replacement',true)) then
    if tg_op='DELETE' then return old; end if;
    if (new.id,new.team_id,new.event_id,new.event_map_id)=(old.id,old.team_id,old.event_id,old.event_map_id) then return new; end if;
  end if;
  raise exception 'Immutable row in %.',tg_table_name using errcode='55000';
end;
$$;

drop trigger event_booth_snapshot on public.event_booths;
create trigger event_booth_snapshot
  before insert or update of team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry
  on public.event_booths
  for each row execute function private.validate_booth_snapshot();

update public.event_booths b
set info_url = d.booth_url
from private.demand_booth_details d
where (b.team_id,b.event_id,b.id) = (d.team_id,d.event_id,d.event_booth_id)
  and b.info_url is null
  and not b.info_url_cleared
  and d.booth_url is not null
  and char_length(d.booth_url) <= 2048
  and d.booth_url ~* '^https?://(\[[0-9a-f]*:[0-9a-f]*:[0-9a-f:.]*\]|[^/?#:[:space:]　[:cntrl:]\\@\[\]<>"{}|^`%]+)(:([0-9]{1,4}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?([/?#]|$)'
  and d.booth_url !~ '[[:space:]　[:cntrl:]]'
  and strpos(d.booth_url, chr(92)) = 0;

update private.task_joined_booths j
set info_url = d.booth_url
from private.demand_joined_booth_details d
where (j.team_id,j.event_id,j.id) = (d.team_id,d.event_id,d.joined_booth_id)
  and j.info_url is null
  and not j.info_url_cleared
  and d.booth_url is not null
  and char_length(d.booth_url) <= 2048
  and d.booth_url ~* '^https?://(\[[0-9a-f]*:[0-9a-f]*:[0-9a-f:.]*\]|[^/?#:[:space:]　[:cntrl:]\\@\[\]<>"{}|^`%]+)(:([0-9]{1,4}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?([/?#]|$)'
  and d.booth_url !~ '[[:space:]　[:cntrl:]]'
  and strpos(d.booth_url, chr(92)) = 0;

create or replace function private.booth_info_url_value(p_value jsonb) returns text
language plpgsql immutable security invoker set search_path='' as $$
declare
  v_raw text;
  v_url text;
begin
  if jsonb_typeof(p_value) is distinct from 'string' then
    raise exception 'Booth info URL must be an http:// or https:// URL.' using errcode='22023';
  end if;
  v_raw := p_value #>> '{}';
  if v_raw collate "C" ~ '[[:cntrl:]]' then
    raise exception 'Booth info URL must be an http:// or https:// URL without control characters.' using errcode='22023';
  end if;
  v_url := btrim(v_raw, ' 　');
  if v_url = '' or char_length(v_url) > 2048
    or v_url !~* '^https?://(\[[0-9a-f]*:[0-9a-f]*:[0-9a-f:.]*\]|[^/?#:[:space:]　[:cntrl:]\\@\[\]<>"{}|^`%]+)(:([0-9]{1,4}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?([/?#]|$)'
    or v_url ~ '[[:space:]　[:cntrl:]]'
    or strpos(v_url, chr(92)) > 0 then
    raise exception 'Booth info URL must be an http:// or https:// URL without credentials.' using errcode='22023';
  end if;
  return v_url;
end;
$$;

create or replace function private.parse_booth_info_url_patch(p_value jsonb) returns text
language plpgsql immutable security invoker set search_path='' as $$
declare
  v_raw text;
begin
  if p_value is null or p_value = 'null'::jsonb then
    return null;
  end if;
  if jsonb_typeof(p_value) is distinct from 'string' then
    return private.booth_info_url_value(p_value);
  end if;
  v_raw := p_value #>> '{}';
  if v_raw collate "C" !~ '[[:cntrl:]]' and btrim(v_raw, ' 　') = '' then
    return null;
  end if;
  return private.booth_info_url_value(p_value);
end;
$$;

create or replace function private.demand_booth_info_url(p_booth jsonb) returns text
language plpgsql immutable security invoker set search_path='' as $$
declare
  v_key text;
  v_candidate text;
  v_url text;
begin
  foreach v_key in array array['boothURL','boothUrl','infoUrl'] loop
    if p_booth ? v_key and p_booth->v_key <> 'null'::jsonb then
      v_candidate := private.booth_info_url_value(p_booth->v_key);
      if v_url is not null and v_candidate collate "C" is distinct from v_url then
        raise exception 'Conflicting booth URL values in import.' using errcode='22023';
      end if;
      v_url := v_candidate;
    end if;
  end loop;
  return v_url;
end;
$$;

create or replace function private.effective_booth_info_url(p_info_url text,p_cleared boolean,p_imported_url text) returns text
language sql immutable security invoker set search_path='' as $$
  select case when coalesce(p_cleared,false) then null else coalesce(p_info_url,p_imported_url) end;
$$;

create or replace function private.booth_group_info_url(p_team_id uuid,p_event_id uuid,p_booth_group_id uuid) returns text
language sql stable security invoker set search_path='' as $$
  select info_url from (
    select 1 as ord, private.effective_booth_info_url(j.info_url,j.info_url_cleared,jd.booth_url) as info_url
    from private.task_joined_booths j
    left join private.demand_joined_booth_details jd
      on (jd.team_id,jd.event_id,jd.joined_booth_id)=(j.team_id,j.event_id,j.id)
    where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,p_booth_group_id)
    union all
    select 2 as ord, private.effective_booth_info_url(b.info_url,b.info_url_cleared,d.booth_url) as info_url
    from public.event_booths b
    left join private.demand_booth_details d
      on (d.team_id,d.event_id,d.event_booth_id)=(b.team_id,b.event_id,b.id)
    where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,p_booth_group_id)
  ) resolved
  order by ord
  limit 1;
$$;

revoke all on function
  private.booth_info_url_value(jsonb),
  private.parse_booth_info_url_patch(jsonb),
  private.demand_booth_info_url(jsonb),
  private.effective_booth_info_url(text,boolean,text),
  private.booth_group_info_url(uuid,uuid,uuid)
  from public,anon,authenticated,service_role;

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
      'hasIndependentTasks',independent.booth_group_id is not null,'boothName',circle.booth_name,
      'boothInfoUrl',single_url.value,'boothURL',single_url.value,
      'catalogImages',private.activity_booth_catalog_images(b.team_id,b.event_id,b.id,null,n.image_paths))
      || case when n.version is not null then jsonb_build_object('note',private.task_entry_booth_note(n)) else '{}'::jsonb end
      || case when j.id is not null then jsonb_build_object('joinedBooth',jsonb_build_object(
        'id',j.id,'code',private.joined_booth_code(a.normalized_booth_code,a.unit_suffix,other_half.normalized_booth_code,other_half.unit_suffix),'boothIds',jsonb_build_array(a.id,other_half.id),
        'boothCodes',jsonb_build_array(a.normalized_booth_code,other_half.normalized_booth_code),
        'hasTasks',combined.booth_group_id is not null,'boothName',joined_circle.booth_name,
        'boothInfoUrl',joined_url.value,'boothURL',joined_url.value,
        'catalogImages',private.activity_booth_catalog_images(j.team_id,j.event_id,j.booth_a_id,j.id,j.image_paths))
        || case when j.version is not null then jsonb_build_object('note',private.joined_booth_note(j)) else '{}'::jsonb end)
        else '{}'::jsonb end
      order by u.value->>'prefix',(u.value->>'number')::bigint,b.unit_suffix,b.id) items
    from jsonb_array_elements(h.template_snapshot->'units') u(value)
    join public.event_booths b on (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,h.map_id)
      and (b.cell_key,b.unit_suffix,b.normalized_booth_code)=(u.value->>'cellId',u.value->>'suffix',u.value->>'code')
    left join private.booth_task_notes n on (n.team_id,n.event_id,n.event_booth_id)=(b.team_id,b.event_id,b.id)
    left join private.demand_booth_details details on (details.team_id,details.event_id,details.event_booth_id)
      =(b.team_id,b.event_id,b.id)
    left join private.activity_booth_circles circle on (circle.team_id,circle.event_id,circle.event_booth_id)
      =(b.team_id,b.event_id,b.id) and circle.joined_booth_id is null
    left join booth_usage independent on independent.booth_group_id=b.id
    left join private.task_joined_booths j on (j.team_id,j.event_id,j.event_map_id)=(b.team_id,b.event_id,b.event_map_id)
      and (j.booth_a_id=b.id or j.booth_b_id=b.id)
    left join public.event_booths a on (a.team_id,a.event_id,a.id)=(j.team_id,j.event_id,j.booth_a_id)
    left join public.event_booths other_half on (other_half.team_id,other_half.event_id,other_half.id)=(j.team_id,j.event_id,j.booth_b_id)
    left join private.demand_joined_booth_details joined_details on (joined_details.team_id,joined_details.event_id,joined_details.joined_booth_id)
      =(j.team_id,j.event_id,j.id)
    left join private.activity_booth_circles joined_circle
      on (joined_circle.team_id,joined_circle.event_id,joined_circle.event_booth_id,joined_circle.joined_booth_id)
      =(j.team_id,j.event_id,j.booth_a_id,j.id)
    left join booth_usage combined on combined.booth_group_id=j.id
    cross join lateral (select private.effective_booth_info_url(b.info_url,b.info_url_cleared,details.booth_url) value) single_url
    cross join lateral (select private.effective_booth_info_url(j.info_url,j.info_url_cleared,joined_details.booth_url) value) joined_url
  ) booths on true;
  select coalesce(jsonb_agg(c.name order by c.name),'[]'::jsonb) into v_customers from (
    select distinct private.task_entry_customer_name(c.display_name) name from private.demand_customers c
    where c.team_id=p_team_id and (v_team_member and v_can_manage or exists(
      select 1 from private.task_booth_effective_requests r join private.field_task_locations l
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
  select last_revision::text into strict v_event_revision from public.events e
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
      if v_after.priority is null or v_after.priority not in ('high','normal','low') then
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

create or replace function private.task_booth_edit_with_order_images(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.member_actor(); booth uuid:=(p_command->>'boothId')::uuid; day date;
  digest text; prior private.field_booth_action_receipts%rowtype; items jsonb:=coalesce(p_command->'items','[]'::jsonb);
  stripped jsonb; result jsonb; rev bigint;
  item jsonb; task public.booth_tasks%rowtype; paths jsonb; changes jsonb:='[]'; ids jsonb:='[]';
begin
  perform private.lock_member_scope(p_team_id,p_event_id,array[actor]);
  select l.event_day into day from private.field_task_locations l where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,booth)
    and l.archived_at is null limit 1;
  if not found or not private.can_manage_event(p_team_id,p_event_id) or not private.can_operate_event_day(p_team_id,p_event_id,actor,day) then
    raise exception 'This booth cannot be edited.' using errcode='42501';
  end if;
  if p_operation_id is null or jsonb_typeof(items) is distinct from 'array' or octet_length(p_command::text)>524288 then
    raise exception 'Invalid booth edit.' using errcode='22023';
  end if;
  digest:=encode(sha256(convert_to(jsonb_build_array('order_note_images',p_command)::text,'UTF8')),'hex');
  select * into prior from private.field_booth_action_receipts r where (r.team_id,r.event_id,r.operation_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if (prior.actor_id,prior.digest) is distinct from (actor,digest) then raise exception 'Operation ID reused.' using errcode='23505'; end if;
    return prior.response;
  end if;
  select coalesce(jsonb_agg(i.value-'noteImages' order by i.position),'[]'::jsonb) into stripped
    from jsonb_array_elements(items) with ordinality i(value,position);
  -- This verifies every input task, version, settlement, booth, expected event revision and all regular edit fields.
  result:=private.task_booth_edit(p_team_id,p_event_id,gen_random_uuid(),jsonb_set(p_command,'{items}',stripped,true));
  for item in select value from jsonb_array_elements(items) where value ? 'noteImages' order by value->>'taskId' loop
    select * into strict task from public.booth_tasks t where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,(item->>'taskId')::uuid);
    paths:=private.task_booth_edit_images(item->'noteImages',task.field_order_note_images,p_team_id,p_event_id,null,task.id,actor);
    if paths is distinct from task.field_order_note_images then
      update public.booth_tasks set field_order_note_images=paths,version=version+1,updated_at=clock_timestamp() where id=task.id;
      changes:=changes||jsonb_build_array(jsonb_build_object('entity','booth_task','entityId',task.id,'taskId',task.id,'action','upsert',
        'eventDay',day,'changedFields',jsonb_build_array('noteImages')));
      if not ((result->'taskIds') ? task.id::text) then ids:=ids||jsonb_build_array(task.id); end if;
    end if;
  end loop;
  if changes<>'[]' then
    insert into public.event_changes(team_id,event_id,op_id,command_type,changes) values(p_team_id,p_event_id,gen_random_uuid(),'task_booth_edit',changes)
      returning revision into rev;
    result:=jsonb_build_object('revision',rev::text,'taskIds',(result->'taskIds')||ids);
  end if;
  insert into private.field_booth_action_receipts values(p_team_id,p_event_id,p_operation_id,actor,digest,result);
  return result;
end $$;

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
  v_mapped_code text;
  v_storage_code text;
  v_long_input boolean:=false;
  v_explicit_day date;
  v_explicit_hall uuid;
  v_explicit_code text;
  v_target_joined_id uuid;
  v_explicit_booth public.event_booths%rowtype;
  v_explicit_joined_code text;
  v_canonical_joined text;
  v_second_booth public.event_booths%rowtype;
  v_target_map public.event_maps%rowtype;
  v_match record;
  v_item jsonb;
  v_product jsonb:=p_command->'product';
  v_item_name text;
  v_booth_name text;
  v_expected_booth_name text;
  v_changed_booth_name boolean;
  v_info_url text;
  v_info_url_cleared boolean;
  v_previous_info_url text;
  v_request public.source_requests%rowtype;
  v_original_images jsonb;
  v_product_images boolean;
  v_current_images jsonb;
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
    or v_type is null or v_type not in ('relocate','remove','images','edit')
    or jsonb_typeof(p_command->'items') is distinct from 'array' or octet_length(p_command::text)>32768 then
    raise exception 'Invalid task correction.' using errcode='22023';
  end if;
  v_count := jsonb_array_length(p_command->'items');
  if v_count not between 1 and 100 or (select count(distinct item->>'taskId') from jsonb_array_elements(p_command->'items') item)<>v_count
    or (p_command ?& array['requestImages','productImages'])
    or (v_type<>'edit' and p_command ?| array['product','targetJoinedBoothId','boothName','expectedBoothName','boothInfoUrl'])
    or (v_type='edit' and (v_count<>1
      or (p_command-array['type','items','product','productImages','targetDay','boothCode','targetBoothId',
        'targetJoinedBoothId','boothName','expectedBoothName','boothInfoUrl'])<>'{}'::jsonb
      or not (p_command ?| array['product','productImages','targetDay','boothCode','targetBoothId','boothName','boothInfoUrl'])
      or (p_command ? 'targetJoinedBoothId' and not (p_command ? 'targetBoothId'))
      or (p_command ? 'boothName')<>(p_command ? 'expectedBoothName')))
    or (v_type='remove' and p_command ?| array['targetDay','boothCode','targetBoothId','requestImages','productImages'])
    or (v_type='images' and (not (p_command ?| array['requestImages','productImages']) or p_command ?| array['targetDay','boothCode','targetBoothId']))
    or (v_type='relocate' and not (p_command ?| array['targetDay','boothCode','targetBoothId','requestImages','productImages'])) then
    raise exception 'Choose tasks and specify a valid correction.' using errcode='22023';
  end if;
  if v_type='edit' then
    if (p_command ? 'product' and (jsonb_typeof(v_product) is distinct from 'object' or v_product='{}'::jsonb
        or (v_product-array['itemName','quantityRequested','referenceUnitPriceMinor','maxUnitPriceMinor'])<>'{}'::jsonb))
      or (p_command ? 'targetBoothId' and jsonb_typeof(p_command->'targetBoothId') is distinct from 'string')
      or (p_command ? 'targetJoinedBoothId' and jsonb_typeof(p_command->'targetJoinedBoothId') is distinct from 'string') then
      raise exception 'Choose a map booth or provide valid product fields.' using errcode='22023';
    end if;
    if p_command ? 'boothName' then
      v_booth_name:=private.demand_text(p_command->'boothName',1,200,'booth circle name');
      if private.task_entry_customer_name(v_booth_name)='' then
        raise exception 'Enter a booth circle name.' using errcode='22023';
      end if;
      if p_command->'expectedBoothName'<>'null'::jsonb then
        v_expected_booth_name:=private.demand_text(p_command->'expectedBoothName',1,200,'expected booth circle name');
      end if;
    end if;
    if p_command ? 'boothInfoUrl' then
      v_info_url:=private.parse_booth_info_url_patch(p_command->'boothInfoUrl');
      v_info_url_cleared:=v_info_url is null;
    end if;
  end if;
  if p_command ? 'targetDay' then
    if jsonb_typeof(p_command->'targetDay') not in ('string','null')
      or (p_command->>'targetDay' is not null and p_command->>'targetDay' !~ '^\d{4}-\d{2}-\d{2}$') then
      raise exception 'Choose an activity day.' using errcode='22023';
    end if;
    v_explicit_day := (p_command->>'targetDay')::date;
  end if;
  if p_command ? 'boothCode' then
    -- A canonical pair can include an 80-character anchor, a separator and up to 16 digits.
    v_explicit_code := private.normalize_field_booth_text(private.demand_text(p_command->'boothCode',1,97,'booth code'));
    v_long_input := length(p_command->>'boothCode')>80;
    if v_explicit_code='' or v_explicit_code ~ '[[:cntrl:]]' then
      raise exception 'Enter a booth code.' using errcode='22023';
    end if;
  end if;
  if p_command ?| array['requestImages','productImages'] then
    v_images := coalesce(p_command->'productImages',p_command->'requestImages');
    if v_count<>1 or jsonb_typeof(v_images) is distinct from 'array' then
      raise exception 'Edit images for one task at a time.' using errcode='22023';
    end if;
    if jsonb_array_length(v_images)>10 or exists (select 1 from jsonb_array_elements(v_images) i where jsonb_typeof(i)<>'string')
      or (select count(distinct value) from jsonb_array_elements_text(v_images))<>jsonb_array_length(v_images) then
      raise exception 'Up to ten distinct task images are supported.' using errcode='22023';
    end if;
  end if;
  if not private.has_full_event_access(p_team_id,p_event_id,v_actor) and not private.has_day_event_access(p_team_id,p_event_id,v_actor) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not private.has_full_event_access(p_team_id,p_event_id,v_actor) and not private.has_day_event_access(p_team_id,p_event_id,v_actor) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;

  if v_type='edit' and not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'An activity manager is required.' using errcode='42501';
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
    v_explicit_joined_code:=case when p_command ? 'targetJoinedBoothId' then v_explicit_code end;
    select m.event_day,m.hall_id,b.normalized_booth_code into v_explicit_day,v_explicit_hall,v_explicit_code
    from public.event_booths b join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,(p_command->>'targetBoothId')::uuid)
      and (not (p_command ? 'targetDay') or m.event_day is not distinct from v_explicit_day)
      and (v_type<>'edit' or private.task_entry_current_booth(b,m))
      and (not (p_command ? 'boothCode') or p_command ? 'targetJoinedBoothId'
        or b.normalized_booth_code=coalesce(private.demand_booth_code(v_explicit_code,m.template_snapshot->'rules'),
          private.match_map_single_code(p_team_id,p_event_id,m.id,m.template_snapshot->'rules',v_explicit_code),v_explicit_code));
    if not found or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_explicit_day) then
      raise exception 'The selected map booth is unavailable.' using errcode='42501';
    end if;
    if p_command ? 'targetJoinedBoothId' then
      select b.* into strict v_explicit_booth from public.event_booths b
        where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,(p_command->>'targetBoothId')::uuid);
      select b.* into v_second_booth from public.event_booths b
        where (b.team_id,b.event_id,b.event_map_id,b.id)=(p_team_id,p_event_id,v_explicit_booth.event_map_id,(p_command->>'targetJoinedBoothId')::uuid);
      select * into strict v_target_map from public.event_maps m
        where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,v_explicit_booth.event_map_id);
      v_canonical_joined:=private.joined_booth_code(v_explicit_booth.normalized_booth_code,v_explicit_booth.unit_suffix,
        v_second_booth.normalized_booth_code,v_second_booth.unit_suffix);
      if v_second_booth.id is null or (v_explicit_joined_code is not null
        and v_explicit_joined_code is distinct from v_canonical_joined and not exists (
          select 1 from private.match_map_joined_booth(p_team_id,p_event_id,v_target_map.id,v_target_map.template_snapshot->'rules',v_explicit_joined_code) m
          where (m.booth_a_id,m.booth_b_id)=(v_explicit_booth.id,v_second_booth.id))) then
        raise exception 'Select the two halves of the same booth.' using errcode='22023';
      end if;
      v_explicit_code:=v_canonical_joined;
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
    if v_type='edit' and (not private.task_entry_day_open(p_team_id,p_event_id,v_before.event_day)
      or not private.task_entry_day_open(p_team_id,p_event_id,v_target_day)) then
      raise exception 'This activity day no longer accepts task edits.' using errcode='23514';
    end if;
    v_target_joined_id:=v_task.field_joined_booth_id;
    if p_command ?| array['targetDay','boothCode','targetBoothId'] then
      v_target_joined_id:=null;
      if p_command ? 'targetJoinedBoothId' then
        v_target_joined_id:=private.ensure_task_joined_booth(v_explicit_booth,(p_command->>'targetJoinedBoothId')::uuid);
      elsif not (p_command ? 'targetBoothId') and (p_command ? 'boothCode' or v_before.joined_booth_id is not null) then
        select m.* into v_target_map from public.event_maps m
          where (m.team_id,m.event_id,m.hall_id)=(p_team_id,p_event_id,v_target_hall)
            and m.event_day is not distinct from v_target_day;
        if not (p_command ? 'boothCode') or private.is_joined_booth_label(v_target_code) then
          v_target_joined_id:=private.resolve_task_joined_booth(p_team_id,p_event_id,v_target_day,v_target_hall,v_target_code);
          select resolved.booth_number into strict v_target_code
            from private.field_location_booth(p_team_id,p_event_id,v_target_map.id,v_target_joined_id) resolved;
        elsif v_target_map.id is not null then
          select * into v_match from private.match_map_joined_booth(p_team_id,p_event_id,v_target_map.id,v_target_map.template_snapshot->'rules',v_target_code);
          if found then
            select * into strict v_explicit_booth from public.event_booths b
              where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,v_match.booth_a_id);
            v_target_joined_id:=private.ensure_task_joined_booth(v_explicit_booth,v_match.booth_b_id);
            v_target_code:=v_match.joined_code;
          else
            select b.normalized_booth_code into v_mapped_code from public.event_booths b
              where (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,v_target_map.id)
                and b.normalized_booth_code=coalesce(private.demand_booth_code(v_target_code,v_target_map.template_snapshot->'rules'),
                  private.match_map_single_code(p_team_id,p_event_id,v_target_map.id,v_target_map.template_snapshot->'rules',v_target_code))
                and private.task_entry_current_booth(b,v_target_map);
            if found then v_target_code:=v_mapped_code; end if;
          end if;
        end if;
      end if;
    end if;
    if v_long_input and (v_target_joined_id is null or (p_command->>'boothCode') is distinct from v_target_code) then
      raise exception 'Only a mapped joined booth can have a display label longer than 80 characters.' using errcode='22023';
    end if;
    v_change := jsonb_build_object('entity','booth_task','entityId',v_task.id,'taskId',v_task.id,
      'action',case when v_type='remove' then 'archive' else 'upsert' end,
      'eventDay',v_before.event_day,'fromEventDay',v_before.event_day,'toEventDay',v_target_day,
      'fromBoothCode',v_before.booth_code,'toBoothCode',v_target_code,'taskVersion',(v_task.version+1)::text);
    if v_product is not null then
      v_item_name:=private.edit_field_task_product(v_task,v_before.event_day,v_product);
      v_change:=v_change||jsonb_build_object('taskLabel',v_item_name,
        'changedFields',(select jsonb_agg(key order by key) from jsonb_object_keys(v_product) key));
    end if;
    if v_images is not null then
      select * into strict v_request from public.source_requests r
        where (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,v_task.source_request_id);
      v_product_images := p_command ? 'productImages' or v_request.customer_demand_id is not null;
      if v_product_images then
        select coalesce(jsonb_agg(coalesce(i->>'path',i->>'url')),'[]'::jsonb) into v_current_images
          from jsonb_array_elements(private.task_product_images(v_task,v_request)) i;
        begin
          perform private.validate_task_product_images(v_images,v_task,v_request,v_actor);
        exception when foreign_key_violation then
          raise exception 'The product image is unavailable.' using errcode='42501';
        end;
      else
        if v_before.event_day is distinct from private.event_booth_day(p_team_id,p_event_id,v_task.event_booth_id)
          or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,
            private.event_booth_day(p_team_id,p_event_id,v_task.event_booth_id))
          or exists(select 1 from jsonb_array_elements_text(v_task.field_product_images) i(value) where v_images ? i.value) then
          raise exception 'Edit the catalog at the original activity booth.' using errcode='42501';
        end if;
        v_original_images:=v_request.request_images;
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
        v_current_images:=coalesce(v_task.field_request_images,v_original_images);
      end if;
      v_change := v_change || jsonb_build_object('beforeImageCount',jsonb_array_length(v_current_images),
        'afterImageCount',jsonb_array_length(v_images));
    end if;
    v_storage_code:=v_target_code;
    if v_target_joined_id is not null and length(v_target_code)>80 then
      -- The pair ID supplies the full display label in field_task_locations.
      select a.normalized_booth_code into strict v_storage_code
        from private.task_joined_booths j join public.event_booths a
          on (a.team_id,a.event_id,a.id)=(j.team_id,j.event_id,j.booth_a_id)
        where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,v_target_joined_id);
    end if;
    update public.booth_tasks t set
      field_location_day=case when p_command ?| array['targetDay','boothCode','targetBoothId'] then v_target_day else t.field_location_day end,
      field_location_code=case when p_command ?| array['targetDay','boothCode','targetBoothId'] then v_storage_code else t.field_location_code end,
      field_location_hall_id=case when p_command ?| array['targetDay','boothCode','targetBoothId'] then v_target_hall else t.field_location_hall_id end,
      field_joined_booth_id=v_target_joined_id,
      field_request_images=case when not v_product_images then coalesce(v_images,t.field_request_images) else t.field_request_images end,
      field_product_images=case when v_product_images then coalesce(v_images,t.field_product_images) else t.field_product_images end,
      archived_at=case when v_type='remove' then clock_timestamp() else null end,
      version=version+1,updated_at=clock_timestamp()
    where t.id=v_task.id;
    select * into strict v_after from private.field_task_locations l where (l.team_id,l.event_id,l.task_id)=(p_team_id,p_event_id,v_task.id);
    if v_type='edit' and p_command ?| array['boothCode','targetBoothId','boothName','boothInfoUrl']
      and not exists(select 1 from public.event_booths b
        join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
        join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
        join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
        where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,v_after.mapped_booth_id)
          and private.task_entry_current_booth(b,m)) then
      raise exception 'Choose a booth on the current activity map.' using errcode='22023';
    end if;
    v_change := v_change || jsonb_build_object('toBoothCode',v_after.booth_code);
    if p_command ? 'boothName' then
      v_changed_booth_name:=private.edit_field_task_booth_name(v_after,v_booth_name,v_expected_booth_name);
      if v_changed_booth_name then
        v_change:=v_change||jsonb_build_object('changedFields',
          coalesce(v_change->'changedFields','[]'::jsonb)||jsonb_build_array('boothName'));
      end if;
    end if;
    if p_command ? 'boothInfoUrl' then
      if v_after.joined_booth_id is null then
        select private.effective_booth_info_url(b.info_url,b.info_url_cleared,d.booth_url)
          into v_previous_info_url
          from public.event_booths b
          left join private.demand_booth_details d
            on (d.team_id,d.event_id,d.event_booth_id)=(b.team_id,b.event_id,b.id)
          where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,v_after.mapped_booth_id);
        update public.event_booths b
          set info_url=v_info_url,info_url_cleared=v_info_url_cleared
          where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,v_after.mapped_booth_id)
            and (b.info_url,b.info_url_cleared) is distinct from (v_info_url,v_info_url_cleared);
      else
        select private.effective_booth_info_url(j.info_url,j.info_url_cleared,jd.booth_url)
          into v_previous_info_url
          from private.task_joined_booths j
          left join private.demand_joined_booth_details jd
            on (jd.team_id,jd.event_id,jd.joined_booth_id)=(j.team_id,j.event_id,j.id)
          where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,v_after.joined_booth_id);
        update private.task_joined_booths j
          set info_url=v_info_url,info_url_cleared=v_info_url_cleared
          where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,v_after.joined_booth_id)
            and (j.info_url,j.info_url_cleared) is distinct from (v_info_url,v_info_url_cleared);
      end if;
      if v_info_url collate "C" is distinct from v_previous_info_url then
        v_change:=v_change||jsonb_build_object('changedFields',
          coalesce(v_change->'changedFields','[]'::jsonb)||jsonb_build_array('boothInfoUrl'));
      end if;
    end if;
    if v_type='edit' and (v_before.event_day,v_before.hall_id,v_before.booth_group_id) is distinct from
      (v_after.event_day,v_after.hall_id,v_after.booth_group_id) then
      v_change:=v_change||jsonb_build_object('locationChanged',true);
    end if;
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
      or v_priority not in ('high','normal','low') then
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

create or replace function private.commit_demand_import(p_team_id uuid,p_event_id uuid,p_batch_id uuid)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_batch public.import_batches%rowtype;
  v_plan jsonb;
  v_row jsonb;
  v_source text;
  v_customer uuid;
  v_booth uuid;
  v_booth_row public.event_booths%rowtype;
  v_joined_id uuid;
  v_request uuid;
  v_task uuid;
  v_revision bigint;
  v_added integer := 0;
  v_changes jsonb := '[]';
  v_operation uuid := gen_random_uuid();
  v_result jsonb;
begin
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  if not coalesce((private.member_access(p_team_id,p_event_id,v_user)->>'canManage')::boolean,false) then
    raise exception 'An active activity manager is required.' using errcode='42501';
  end if;
  select * into v_batch from public.import_batches
    where (team_id,event_id,id)=(p_team_id,p_event_id,p_batch_id)
      and created_by=v_user and adapter_key='stallrun.demand-import.v2' for update;
  if not found then raise exception 'This import preview is unavailable.' using errcode='42501'; end if;
  if v_batch.status='committed' then return v_batch.validation_report->'commitResult'; end if;
  if v_batch.status<>'preview' or v_batch.expires_at<=clock_timestamp() then
    raise exception 'The import preview expired.' using errcode='40001';
  end if;
  if v_batch.validation_report->'canCommit' is distinct from 'true'::jsonb then
    raise exception 'Resolve all unmatched or conflicting rows before importing.' using errcode='22023';
  end if;
  select last_revision into v_revision from public.events
    where (team_id,id)=(p_team_id,p_event_id) and status in ('draft','prepared','active');
  if not found or exists (select 1 from public.settlement_versions s
    where (s.team_id,s.event_id)=(p_team_id,p_event_id) and s.status='finalized') then
    raise exception 'This activity no longer accepts imports.' using errcode='42501';
  end if;

  v_plan := private.demand_import_plan(p_team_id,p_event_id,v_batch.input_snapshot->'document',v_batch.input_snapshot->'overrides');
  if exists (
    select 1 from jsonb_array_elements(v_plan->'rows') with ordinality fresh(value,position)
    join jsonb_array_elements(v_batch.validation_report->'rows') with ordinality old(value,position) using(position)
    where fresh.value->'eventBoothId' is distinct from old.value->'eventBoothId'
       or fresh.value->'joinedBoothBId' is distinct from old.value->'joinedBoothBId'
  ) then raise exception 'The event changed. Generate a new import preview.' using errcode='40001'; end if;
  if v_plan->'canCommit' is distinct from 'true'::jsonb then
    if exists (select 1 from jsonb_array_elements(v_plan->'rows') r where r->>'conflictReason'='occupied_half') then
      raise exception 'A joined booth and an independent task cannot occupy the same half.' using errcode='23P01';
    end if;
    raise exception 'The event changed. Generate a new import preview.' using errcode='40001';
  end if;

  v_source := v_batch.input_snapshot->'document'->>'sourceSystem';
  -- A stable order avoids opposite lock orders if two activities import the same customers.
  insert into private.demand_customers (team_id,source_system,customer_ref,display_name)
  select distinct p_team_id,v_source,r->>'customerRef',r->>'customerName'
  from jsonb_array_elements(v_plan->'rows') r where r->>'status'='ready' order by 3
  on conflict (team_id,source_system,customer_ref) do nothing;

  for v_row in select value from jsonb_array_elements(v_plan->'rows') where value->>'status'='ready' loop
    select id into v_customer from private.demand_customers
      where (team_id,source_system,customer_ref,display_name)=(p_team_id,v_source,v_row->>'customerRef',v_row->>'customerName');
    if not found then raise exception 'A customer changed. Generate a new import preview.' using errcode='40001'; end if;
    v_booth := (v_row->>'eventBoothId')::uuid;
    v_joined_id := null;
    if v_row->>'joinedBoothBId' is not null then
      select b.* into strict v_booth_row from public.event_booths b
        where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,v_booth);
      v_joined_id := private.ensure_task_joined_booth(v_booth_row,(v_row->>'joinedBoothBId')::uuid);
    end if;
    if v_row->'boothImage'<>'[]'::jsonb or v_row->>'boothURL' is not null then
      if v_joined_id is null then
        insert into private.demand_booth_details (team_id,event_id,event_booth_id,images,booth_url)
        values (p_team_id,p_event_id,v_booth,v_row->'boothImage',v_row->>'boothURL') on conflict do nothing;
      else
        insert into private.demand_joined_booth_details (team_id,event_id,joined_booth_id,event_booth_id,images,booth_url)
        values (p_team_id,p_event_id,v_joined_id,v_booth,v_row->'boothImage',v_row->>'boothURL') on conflict do nothing;
      end if;
    end if;
    if v_row->>'boothURL' is not null then
      if v_joined_id is null then
        update public.event_booths b
          set info_url=v_row->>'boothURL'
          where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,v_booth)
            and b.info_url is null and not b.info_url_cleared;
      else
        update private.task_joined_booths j
          set info_url=v_row->>'boothURL'
          where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,v_joined_id)
            and j.info_url is null and not j.info_url_cleared;
      end if;
    end if;
    if v_row->>'boothCustomerNote' is not null then
      if v_joined_id is null then
        insert into private.demand_booth_customer_notes (team_id,event_id,event_booth_id,customer_id,note)
        values (p_team_id,p_event_id,v_booth,v_customer,v_row->>'boothCustomerNote') on conflict do nothing;
      else
        insert into private.demand_joined_booth_customer_notes (team_id,event_id,joined_booth_id,event_booth_id,customer_id,note)
        values (p_team_id,p_event_id,v_joined_id,v_booth,v_customer,v_row->>'boothCustomerNote') on conflict do nothing;
      end if;
    end if;
    insert into public.source_requests (team_id,event_id,import_batch_id,source_system,external_request_id,raw_payload,
      payload_hash,requested_booth_code,item_name,item_image_url,note,quantity_requested,max_unit_price_minor,currency,
      priority,event_booth_id,joined_booth_id,resolved_at,customer_id,unit_label,request_images)
    values (p_team_id,p_event_id,p_batch_id,v_source,v_row->>'externalRequestId',v_row->'original',v_row->>'payloadHash',
      v_row->>'requestedBoothCode',v_row->>'itemName',v_row->'requestImage'->0->>'url',v_row->>'note',
      (v_row->>'quantityRequested')::integer,(v_row->>'maxUnitPriceMinor')::bigint,'JPY',v_row->>'priority',v_booth,v_joined_id,now(),
      v_customer,v_row->>'unitLabel',v_row->'requestImage') returning id into v_request;
    insert into public.booth_tasks (team_id,event_id,source_request_id,event_booth_id)
    values (p_team_id,p_event_id,v_request,v_booth) returning id into v_task;
    v_changes := v_changes || jsonb_build_array(
      jsonb_build_object('entity','source_request','entityId',v_request,'action','upsert'),
      jsonb_build_object('entity','booth_task','entityId',v_task,'action','upsert'));
    v_added := v_added+1;
  end loop;
  if v_added>0 then
    insert into public.event_changes (team_id,event_id,op_id,command_type,changes)
    values (p_team_id,p_event_id,v_operation,'commit_demand_import',v_changes) returning revision into v_revision;
  end if;
  v_result := jsonb_build_object('batchId',p_batch_id,'added',v_added,'duplicates',v_batch.row_count-v_added,
    'revision',v_revision::text);
  if v_added>0 then
    insert into public.operation_receipts (team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values (p_team_id,p_event_id,v_operation,v_user,'commit_demand_import',v_batch.payload_hash,'accepted',v_revision,v_result);
  end if;
  update public.import_batches set status='committed',committed_at=now(),
    validation_report=validation_report||jsonb_build_object('commitResult',v_result)
  where (team_id,event_id,id)=(p_team_id,p_event_id,p_batch_id);
  return v_result;
end;
$$;

-- The order-note wrapper adds attachments to this permission-filtered task projection.
create or replace function private.list_demand_tasks_before_order_notes(p_team_id uuid,p_event_id uuid,p_after uuid)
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
      'boothCode',l.booth_code,'boothName',circle.booth_name,'sourceSystem',coalesce(c.source_system,r.source_system),'customerRef',coalesce(c.customer_ref,r.id::text),
      'customerName',coalesce(c.display_name,'未指定客户'),'itemName',effective.item_name,'quantityRequested',effective.quantity_requested,'unitLabel',coalesce(r.unit_label,'件'),
      'maxUnitPriceMinor',effective.max_unit_price_minor,'priority',effective.priority,'note',effective.note,
      'requestImage',case when r.customer_demand_id is not null then private.task_product_images(t,r)
        when private.can_operate_event_day(l.team_id,l.event_id,v_user,private.event_booth_day(l.team_id,l.event_id,l.source_booth_id))
        then private.field_demand_image_projection(r.request_images,t.field_request_images) else '[]'::jsonb end,
      'productImages',private.task_product_images(t,r),
      'catalogImages',private.activity_booth_catalog_images(l.team_id,l.event_id,l.mapped_booth_id,l.joined_booth_id,
        case when l.joined_booth_id is not null then joined_note.image_paths else booth_note.image_paths end),
      'boothPhoto',null,
      'boothCustomerNote',coalesce(jn.note,n.note),'boothImage',case when private.can_operate_event_day(l.team_id,l.event_id,v_user,
        private.event_booth_day(l.team_id,l.event_id,l.source_booth_id)) then coalesce(jd.images,d.images,'[]'::jsonb) else '[]'::jsonb end,
      'boothURL',effective_url.value,
      'boothInfoUrl',effective_url.value,
      'assignedTo',null,'executionStatus',t.execution_status,'resultStatus',t.result_status)
      || case when r.customer_demand_id is not null then jsonb_build_object('customerDemandId',r.customer_demand_id) else '{}'::jsonb end
      || case when effective.has_reference_price then jsonb_build_object('referenceUnitPriceMinor',effective.reference_unit_price_minor)
        else '{}'::jsonb end
      || case when l.joined_booth_id is not null then jsonb_build_object(
        'joinedBoothIds',l.joined_booth_ids,'joinedBoothCodes',l.joined_booth_codes)
        || case when joined_note.version is not null then jsonb_build_object('boothTaskNote',private.joined_booth_note(joined_note))
          else '{}'::jsonb end
        when booth_note.version is not null then jsonb_build_object('boothTaskNote',private.task_entry_booth_note(booth_note))
        else '{}'::jsonb end
    from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    join private.task_booth_effective_requests effective on (effective.team_id,effective.event_id,effective.id)=(r.team_id,r.event_id,r.id)
    left join private.demand_customers c on (c.team_id,c.id)=(r.team_id,effective.customer_id)
    join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    join public.halls h on (h.team_id,h.id)=(l.team_id,l.hall_id)
    join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    left join private.demand_booth_details d on r.joined_booth_id is null
      and (d.team_id,d.event_id,d.event_booth_id)=(r.team_id,r.event_id,r.event_booth_id)
    left join private.demand_joined_booth_details jd on (jd.team_id,jd.event_id,jd.joined_booth_id)
      =(r.team_id,r.event_id,r.joined_booth_id)
    left join private.demand_booth_customer_notes n on r.joined_booth_id is null
      and (n.team_id,n.event_id,n.event_booth_id,n.customer_id)=(r.team_id,r.event_id,r.event_booth_id,r.customer_id)
    left join private.demand_joined_booth_customer_notes jn on (jn.team_id,jn.event_id,jn.joined_booth_id,jn.customer_id)
      =(r.team_id,r.event_id,r.joined_booth_id,r.customer_id)
    left join private.activity_booth_circles circle
      on (circle.team_id,circle.event_id,circle.event_booth_id)=(l.team_id,l.event_id,l.mapped_booth_id)
      and circle.joined_booth_id is not distinct from l.joined_booth_id
    left join private.task_joined_booths joined_note on (joined_note.team_id,joined_note.event_id,joined_note.id)
      =(l.team_id,l.event_id,l.joined_booth_id)
    left join private.booth_task_notes booth_note on (booth_note.team_id,booth_note.event_id,booth_note.event_booth_id)
      =(l.team_id,l.event_id,l.mapped_booth_id)
    left join public.event_booths mapped_booth on l.joined_booth_id is null
      and (mapped_booth.team_id,mapped_booth.event_id,mapped_booth.id)=(l.team_id,l.event_id,l.mapped_booth_id)
    left join private.demand_booth_details mapped_d on l.joined_booth_id is null
      and (mapped_d.team_id,mapped_d.event_id,mapped_d.event_booth_id)=(l.team_id,l.event_id,l.mapped_booth_id)
    left join private.demand_joined_booth_details mapped_jd on (mapped_jd.team_id,mapped_jd.event_id,mapped_jd.joined_booth_id)
      =(l.team_id,l.event_id,l.joined_booth_id)
    cross join lateral (
      select case
        when l.joined_booth_id is not null then
          private.effective_booth_info_url(joined_note.info_url,joined_note.info_url_cleared,mapped_jd.booth_url)
        when l.mapped_booth_id is not null then
          private.effective_booth_info_url(mapped_booth.info_url,mapped_booth.info_url_cleared,mapped_d.booth_url)
        else null
      end value
    ) effective_url
    where (t.team_id,t.event_id)=(p_team_id,p_event_id) and (p_after is null or t.id>p_after)
      and l.archived_at is null
      and private.can_operate_event_day(t.team_id,t.event_id,v_user,l.event_day)
    order by t.id limit 100;
end;
$$;

create or replace function private.field_reconciliation_request_report(p_team_id uuid,p_event_id uuid,p_event_day date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_event public.events%rowtype;
  v_full boolean := private.has_full_event_access(p_team_id,p_event_id,v_user);
  v_lines jsonb;
begin
  if (v_full is not true and private.has_day_event_access(p_team_id,p_event_id,v_user) is not true)
    or (p_event_day is not null and private.can_operate_event_day(p_team_id,p_event_id,v_user,p_event_day) is not true) then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;
  select * into strict v_event from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);

  with day_numbers as materialized (
    select d.day,row_number() over (order by d.day)::integer as day_number,
      v_full or private.can_operate_event_day(p_team_id,p_event_id,v_user,d.day) as can_read
      from public.event_days d where (d.team_id,d.event_id)=(p_team_id,p_event_id)
  ), ledger_lines as (
    select r.id,t.id task_id,coalesce(l.booth_group_id,b.id) booth_id,case when l.task_id is not null then l.event_day else m.event_day end event_day,d.day_number,v.name venue,h.name hall,
      coalesce(l.booth_code,b.normalized_booth_code,r.requested_booth_code) booth_code,circle.booth_name,
      case
        when eff_joined.id is not null then
          private.effective_booth_info_url(eff_joined.info_url,eff_joined.info_url_cleared,eff_jd.booth_url)
        when eff_booth.id is not null then
          private.effective_booth_info_url(eff_booth.info_url,eff_booth.info_url_cleared,eff_d.booth_url)
        else null
      end booth_info_url,
      effective.item_name,r.unit_label,effective.quantity_requested,prices.reference_price_minor,
      case when effective.quantity_requested=0 then 0 else effective.quantity_requested::numeric*prices.reference_price_minor end planned,
      c.display_name customer_name,c.customer_ref,c.source_system,p.id purchase_id,head.revision review_revision,
      coalesce(root.recorded_by,p.recorded_by) buyer_id,buyer.display_name buyer_name,
      coalesce(root.recorded_at,p.recorded_at) bought_at,
      confirmed.actor_id recorder_id,recorder.display_name recorder_name,confirmed.created_at reconciled_at,
      coalesce(confirmed.quantity,p.quantity) quantity,
      case when confirmed.revision is not null then confirmed.unit_price_minor else p.unit_price_minor end unit_price,
      case when confirmed.revision is not null then confirmed.amount_minor else p.amount_minor end actual,
      coalesce(confirmed.result_status,p.result_status) result_status,coalesce(confirmed.note,p.note) note,
      case when head.action='propose' then jsonb_build_object(
        'quantity',head.quantity,'unitPriceMinor',head.unit_price_minor,'amountMinor',head.amount_minor::text,
        'resultStatus',head.result_status,'note',head.note,'actorName',proposer.display_name,
        'proposedAt',head.created_at) end proposal
    from public.source_requests r
    join private.task_booth_effective_requests effective on (effective.team_id,effective.event_id,effective.id)=(r.team_id,r.event_id,r.id)
    cross join lateral (select case when effective.has_reference_price then effective.reference_unit_price_minor
      else effective.max_unit_price_minor end reference_price_minor) prices
    left join public.booth_tasks t on (t.team_id,t.event_id,t.source_request_id)=(r.team_id,r.event_id,r.id)
    left join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    left join public.event_booths b on (b.team_id,b.event_id,b.id)=(r.team_id,r.event_id,r.event_booth_id)
    left join private.activity_booth_circles circle
      on (circle.team_id,circle.event_id,circle.event_booth_id)
        =(r.team_id,r.event_id,case when l.task_id is not null then l.mapped_booth_id else b.id end)
      and circle.joined_booth_id is not distinct from
        (case when l.task_id is not null then l.joined_booth_id else r.joined_booth_id end)
    left join public.event_booths eff_booth
      on (case when l.task_id is not null then l.joined_booth_id else r.joined_booth_id end) is null
      and (eff_booth.team_id,eff_booth.event_id,eff_booth.id)
        =(r.team_id,r.event_id,case when l.task_id is not null then l.mapped_booth_id else b.id end)
    left join private.demand_booth_details eff_d
      on (case when l.task_id is not null then l.joined_booth_id else r.joined_booth_id end) is null
      and (eff_d.team_id,eff_d.event_id,eff_d.event_booth_id)
        =(r.team_id,r.event_id,case when l.task_id is not null then l.mapped_booth_id else b.id end)
    left join private.task_joined_booths eff_joined
      on (eff_joined.team_id,eff_joined.event_id,eff_joined.id)
        =(r.team_id,r.event_id,case when l.task_id is not null then l.joined_booth_id else r.joined_booth_id end)
    left join private.demand_joined_booth_details eff_jd
      on (eff_jd.team_id,eff_jd.event_id,eff_jd.joined_booth_id)
        =(r.team_id,r.event_id,case when l.task_id is not null then l.joined_booth_id else r.joined_booth_id end)
    left join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    left join day_numbers d on d.day=(case when l.task_id is not null then l.event_day else m.event_day end)
    left join public.halls h on (h.team_id,h.id)=(r.team_id,coalesce(l.hall_id,m.hall_id))
    left join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    left join private.demand_customers c on (c.team_id,c.id)=(r.team_id,effective.customer_id)
    left join private.field_latest_purchases(p_team_id,p_event_id) p on p.task_id=t.id
    left join public.purchase_records root on (root.team_id,root.event_id,root.source_request_id)=(r.team_id,r.event_id,r.id)
      and root.supersedes_record_id is null
    left join public.team_members buyer on (buyer.team_id,buyer.user_id)=(r.team_id,coalesce(root.recorded_by,p.recorded_by))
    left join lateral (
      select x.* from private.field_reconciliation_entries x
      where (x.team_id,x.event_id,x.task_id,x.purchase_record_id)=(r.team_id,r.event_id,t.id,p.id)
      order by x.revision desc limit 1
    ) head on true
    left join lateral (
      select x.* from private.field_reconciliation_entries x
      where (x.team_id,x.event_id,x.task_id,x.purchase_record_id)=(r.team_id,r.event_id,t.id,p.id)
        and x.action='confirm'
      order by x.revision desc limit 1
    ) confirmed on true
    left join public.team_members recorder on (recorder.team_id,recorder.user_id)=(r.team_id,confirmed.actor_id)
    left join public.team_members proposer on (proposer.team_id,proposer.user_id)=(r.team_id,head.actor_id)
    where (r.team_id,r.event_id)=(p_team_id,p_event_id)
      and l.archived_at is null
      and (p_event_day is null or d.day=p_event_day)
      and (v_full or d.can_read)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'requestId',l.id,'taskId',l.task_id,'boothId',l.booth_id,'boothCode',l.booth_code,'boothName',l.booth_name,'boothInfoUrl',l.booth_info_url,
    'eventDay',l.event_day,'dayNumber',l.day_number,'venueName',l.venue,'hallName',l.hall,
    'itemName',l.item_name,'unitLabel',l.unit_label,'quantityRequested',l.quantity_requested,
    'referencePriceMinor',l.reference_price_minor,'plannedMinor',l.planned::text,
    'actualMinor',l.actual::text,'correctionMinor',(l.actual-l.planned)::text,
    'quantity',l.quantity,'unitPriceMinor',l.unit_price,'resultStatus',l.result_status,'note',l.note,
    'customerName',l.customer_name,'customerRef',l.customer_ref,'customerSource',l.source_system,
    'purchaseId',l.purchase_id,'buyerId',l.buyer_id,'buyerName',l.buyer_name,'boughtAt',l.bought_at,
    'recorderId',l.recorder_id,'recorderName',l.recorder_name,'reconciledAt',l.reconciled_at,
    'reviewRevision',l.review_revision::text,'proposal',l.proposal
  ) order by l.event_day,l.venue,l.hall,l.booth_code,l.booth_id,l.item_name,l.id),'[]'::jsonb)
  into v_lines from ledger_lines l;
  return jsonb_build_object('eventName',v_event.name,'revision',v_event.last_revision::text,'lines',v_lines);
end;
$$;

create or replace function private.field_reconciliation_report(p_team_id uuid,p_event_id uuid,p_event_day date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.member_actor(); base jsonb:=private.field_reconciliation_request_report(p_team_id,p_event_id,p_event_day); merchandise jsonb; expenses jsonb; unallocated_lines jsonb;
begin
  select coalesce(jsonb_agg(case when r.id is null then line else line||jsonb_build_object('boothPricing',jsonb_build_object(
      'receiptId',r.id,'amountSource',r.amount_source,'productKey',m.product_key,'productRequestedQuantity',members.requested,
      'pendingRequestCount',case when m.quantity is null then members.pending else 0 end,'receiptAmountMinor',r.amount_minor,'productQuantity',p->'quantity',
      'productAmountMinor',p->'amountMinor','pendingAllocation',m.quantity is null,
      'referenceUnitPriceMinor',(p->>'key')::jsonb->1)||case when r.amount_source is not null then
        jsonb_build_object('actualUnitPriceMinor',p->'actualUnitPriceMinor') else '{}'::jsonb end) end order by ord),'[]'::jsonb) into merchandise
    from jsonb_array_elements(base->'lines') with ordinality entries(line,ord)
    left join private.field_booth_purchase_members m on m.task_id=(line->>'taskId')::uuid and m.active
      and (m.quantity is null or m.purchase_id=(line->>'purchaseId')::uuid)
    left join private.field_booth_purchase_receipts r on r.id=m.receipt_id and private.can_operate_event_day(r.team_id,r.event_id,actor,r.event_day)
    left join lateral (
      select sum(other.requested) requested, count(*) filter(where other.active and other.quantity is null) pending
      from private.field_booth_purchase_members other where other.receipt_id=r.id and other.product_key=m.product_key
    ) members on true
    left join lateral(select product from jsonb_array_elements(r.products) product where product->>'key'=m.product_key) item(p) on true;
  select coalesce(jsonb_agg(jsonb_build_object('requestId',r.id,'taskId',r.id,'boothExpenseId',r.id,'boothId',r.booth_group_id,'boothCode',r.booth_code,
    'boothInfoUrl',private.booth_group_info_url(r.team_id,r.event_id,r.booth_group_id),
    'eventDay',r.event_day,'dayNumber',case when r.event_day is not null then (select count(*) from public.event_days d
      where (d.team_id,d.event_id)=(r.team_id,r.event_id) and d.day<=r.event_day) end,
    'venueName',v.name,'hallName',h.name,'itemName','摊位费用','unitLabel','笔','quantityRequested',0,'referencePriceMinor',0,'plannedMinor','0',
    'actualMinor',a.amount::text,'correctionMinor',a.amount::text,'unitPriceMinor',a.amount,'quantity',1,'resultStatus','purchased',
    'customerName',null,'customerRef',null,'customerSource',null,'purchaseId',r.id,'buyerId',r.actor_id,'buyerName',buyer.display_name,'boughtAt',r.created_at,
    'recorderId',confirmed.actor_id,'recorderName',recorder.display_name,'reconciledAt',confirmed.created_at,'reviewRevision',head.revision::text,
    'originalReceiptAmountMinor',r.amount_minor,'note',coalesce(confirmed.note,r.note),'proposal',case when head.action='propose' then jsonb_build_object(
      'quantity',1,'unitPriceMinor',head.amount_minor,'amountMinor',head.amount_minor::text,'resultStatus','purchased','note',head.note,
      'actorName',proposer.display_name,'proposedAt',head.created_at) end) order by r.event_day,r.created_at,r.id),'[]'::jsonb) into expenses
    from private.field_booth_purchase_receipts r join public.halls h on (h.team_id,h.id)=(r.team_id,r.hall_id)
    join public.venues v on (v.team_id,v.id)=(r.team_id,h.venue_id) join public.team_members buyer on (buyer.team_id,buyer.user_id)=(r.team_id,r.actor_id)
    left join lateral(select x.* from private.field_booth_expense_reviews x where x.receipt_id=r.id order by revision desc limit 1) head on true
    left join lateral(select x.* from private.field_booth_expense_reviews x where x.receipt_id=r.id and x.action='confirm' order by revision desc limit 1) confirmed on true
    left join public.team_members proposer on (proposer.team_id,proposer.user_id)=(r.team_id,head.actor_id)
    left join public.team_members recorder on (recorder.team_id,recorder.user_id)=(r.team_id,confirmed.actor_id)
    cross join lateral(select case when confirmed.revision is not null then confirmed.amount_minor else r.amount_minor end amount) a
    where r.has_booth_expense and (r.team_id,r.event_id)=(p_team_id,p_event_id) and private.can_operate_event_day(r.team_id,r.event_id,actor,r.event_day)
      and (p_event_day is null or r.event_day=p_event_day) and exists(select 1 from private.field_booth_purchase_members m where m.receipt_id=r.id and m.active);
  select coalesce(jsonb_agg(jsonb_build_object(
    'taskId',u.id,'requestId',u.id,'unallocatedItemId',u.id,'purchaseId',u.receipt_id,
    'boothId',u.booth_group_id,'boothCode',u.booth_code,'boothName',u.booth_name,
    'boothInfoUrl',private.booth_group_info_url(u.team_id,u.event_id,u.booth_group_id),
    'venueName',u.venue_name,'hallName',u.hall_name,
    'eventDay',u.event_day,'dayNumber',case when u.event_day is not null then
      (select count(*) from public.event_days d where (d.team_id,d.event_id)=(u.team_id,u.event_id) and d.day<=u.event_day) end,
    'itemName',u.product_key::jsonb->>0,'unitLabel',u.product_key::jsonb->>2,'quantityRequested',0,
    'referencePriceMinor',u.product_key::jsonb->1,'plannedMinor','0','actualMinor',u.amount_minor::text,'correctionMinor',u.amount_minor::text,
    'quantity',u.quantity,'unitPriceMinor',u.unit_price_minor,
    'resultStatus',case when u.cancelled then 'cancelled' when u.quantity=0 then 'unavailable' else 'purchased' end,
    'customerName','未分配','customerRef',null,'customerSource',null,'note',u.note,
    'buyerId',u.actor_id,'buyerName',buyer.display_name,'boughtAt',u.created_at,
    'recorderId',u.recorder_id,'recorderName',recorder.display_name,'reconciledAt',u.reconciled_at,'reviewRevision',head.revision::text,
    'proposal',case when head.action='propose' then jsonb_build_object(
      'quantity',head.quantity,'unitPriceMinor',head.unit_price_minor,'amountMinor',head.amount_minor::text,
      'resultStatus',case when head.cancelled then 'cancelled' when head.quantity=0 then 'unavailable' else 'purchased' end,
      'note',head.note,'actorName',proposer.display_name,'proposedAt',head.created_at) end,
    'boothPricing',jsonb_build_object('receiptId',u.receipt_id,'productKey',u.product_key,'amountSource',u.amount_source,
      'receiptAmountMinor',u.receipt_amount_minor,'productQuantity',p->'quantity','productAmountMinor',p->'amountMinor',
      'productRequestedQuantity',(select sum(m.requested) from private.field_booth_purchase_members m
        where m.receipt_id=u.receipt_id and m.product_key=u.product_key),
      'referenceUnitPriceMinor',u.product_key::jsonb->1,'pendingRequestCount',0,'pendingAllocation',false)
      ||case when p?'actualUnitPriceMinor' then jsonb_build_object('actualUnitPriceMinor',p->'actualUnitPriceMinor') else '{}'::jsonb end
    ) order by u.event_day,u.created_at,u.id),'[]'::jsonb) into unallocated_lines
    from private.field_current_unallocated_items u
    join private.field_booth_purchase_receipts r on r.id=u.receipt_id
    cross join lateral jsonb_array_elements(r.products) products(p)
    join public.team_members buyer on (buyer.team_id,buyer.user_id)=(u.team_id,u.actor_id)
    left join public.team_members recorder on (recorder.team_id,recorder.user_id)=(u.team_id,u.recorder_id)
    left join lateral (select x.* from private.field_booth_unallocated_reviews x
      where x.unallocated_id=u.id order by x.revision desc limit 1) head on true
    left join public.team_members proposer on (proposer.team_id,proposer.user_id)=(u.team_id,head.actor_id)
    where (u.team_id,u.event_id)=(p_team_id,p_event_id) and p->>'key'=u.product_key
      and (p_event_day is null or u.event_day=p_event_day) and private.can_operate_event_day(u.team_id,u.event_id,actor,u.event_day);
  return base||jsonb_build_object('lines',merchandise||expenses||unallocated_lines);
end $$;

create or replace function private.event_map_replacement_plan(p_map public.event_maps,p_units jsonb,p_rules jsonb)
returns jsonb language sql stable security invoker set search_path='' as $$
  with new_units as (
    select u->>'code' code,u->>'cellId' cell_key,u->>'prefix' prefix,u->>'number' booth_number,u->>'suffix' suffix
    from jsonb_array_elements(p_units) u
  ), joined_pairs as (
    select j.id,j.booth_a_id,j.booth_b_id,a.code a_code,b.code b_code
    from private.task_joined_booths j
    join public.event_booths old_a on (old_a.team_id,old_a.event_id,old_a.id)=(j.team_id,j.event_id,j.booth_a_id)
    join public.event_booths old_b on (old_b.team_id,old_b.event_id,old_b.id)=(j.team_id,j.event_id,j.booth_b_id)
    join lateral jsonb_array_elements(p_map.template_snapshot->'units') prev_a on
      (prev_a->>'cellId',prev_a->>'suffix',prev_a->>'code')=(old_a.cell_key,old_a.unit_suffix,old_a.normalized_booth_code)
    join lateral jsonb_array_elements(p_map.template_snapshot->'units') prev_b on
      (prev_b->>'cellId',prev_b->>'suffix',prev_b->>'code')=(old_b.cell_key,old_b.unit_suffix,old_b.normalized_booth_code)
    left join new_units a on (a.prefix,a.booth_number,a.suffix)=(prev_a->>'prefix',prev_a->>'number',prev_a->>'suffix')
    left join new_units b on (b.cell_key,b.prefix,b.booth_number,b.suffix)=(a.cell_key,prev_b->>'prefix',prev_b->>'number',prev_b->>'suffix')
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
      j.id is not null or count(s.id)>0 or b.info_url is not null or b.info_url_cleared
        or exists(select 1 from private.demand_booth_details d
          where (d.team_id,d.event_id,d.event_booth_id)=(b.team_id,b.event_id,b.id))
        or exists(select 1 from private.demand_booth_customer_notes d
          where (d.team_id,d.event_id,d.event_booth_id)=(b.team_id,b.event_id,b.id)) as required,
      case
        when j.id is not null then case when count(s.id) filter(where
          private.demand_booth_code(s.requested_booth_code,p_map.template_snapshot->'rules') is distinct from b.normalized_booth_code
          and c.code is distinct from j.code)=0 then j.code end
        when count(s.id)=0 then coalesce((
          select case when count(*)=1 then min(n.code) end
          from jsonb_array_elements(p_map.template_snapshot->'units') prev
          join new_units n on (n.prefix,n.booth_number,n.suffix)=(prev->>'prefix',prev->>'number',prev->>'suffix')
          where (prev->>'cellId',prev->>'suffix',prev->>'code')=(b.cell_key,b.unit_suffix,b.normalized_booth_code)
        ),b.normalized_booth_code)
        when count(distinct c.code)=1 and count(c.code)=count(s.id) then min(c.code) end as proposed_code
    from public.event_booths b
    left join joined_halves j on j.id=b.id
    left join public.source_requests s on (s.team_id,s.event_id,s.event_booth_id)=(b.team_id,b.event_id,b.id)
      and s.joined_booth_id is null
    left join new_units c on c.code=coalesce(private.demand_booth_code(s.requested_booth_code,p_rules),
      -- A concatenated spelling may have resolved to a real single booth (A0102 -> A-0102).
      -- Retain that physical identity when the replacement changes padding or the separator.
      case when private.demand_booth_code(s.requested_booth_code,p_map.template_snapshot->'rules') is null
        and private.match_map_single_code(p_map.team_id,p_map.event_id,p_map.id,p_map.template_snapshot->'rules',
          s.requested_booth_code)=b.normalized_booth_code then (
        select n.code from jsonb_array_elements(p_map.template_snapshot->'units') prev
        join new_units n on (n.prefix,n.booth_number,n.suffix)=(prev->>'prefix',prev->>'number',prev->>'suffix')
        where (prev->>'cellId',prev->>'suffix',prev->>'code')=(b.cell_key,b.unit_suffix,b.normalized_booth_code)
      ) end)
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
