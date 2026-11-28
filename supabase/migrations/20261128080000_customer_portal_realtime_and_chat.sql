-- Stage 8F: Reserved external hub contract, realtime bidirectional import & cutoff lock controls,
-- and scoped customer field chat authorization & messaging.
begin;

-- 1. Reserved Main-System External Order Contract (public.source_requests)
alter table public.source_requests
  add column source_type text not null default 'manual'
    check (source_type in ('manual','portal','external_hub')),
  add column external_order_id text
    check (external_order_id is null or (length(btrim(external_order_id)) between 1 and 200 and external_order_id collate "C" !~ '[[:cntrl:]]')),
  add column external_item_id text
    check (external_item_id is null or (length(btrim(external_item_id)) between 1 and 200 and external_item_id collate "C" !~ '[[:cntrl:]]')),
  add constraint source_requests_external_item_requires_order
    check (external_item_id is null or external_order_id is not null);

create unique index source_requests_external_hub_item_uidx
  on public.source_requests(team_id,event_id,external_order_id,external_item_id)
  where source_type='external_hub' and external_item_id is not null;

alter table public.source_requests disable trigger source_request_immutable;
update public.source_requests
  set source_type='portal'
  where source_system='stallrun.customer-portal' and source_type='manual';
alter table public.source_requests enable trigger source_request_immutable;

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
      'boothCode',l.booth_code,'boothName',circle.booth_name,'sourceSystem',coalesce(c.source_system,r.source_system),
      'sourceType',r.source_type,'externalOrderId',r.external_order_id,'externalItemId',r.external_item_id,
      'customerRef',coalesce(c.customer_ref,r.id::text),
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

-- 2. Realtime Bidirectional Import, Cutoff Lock & Chat Permission Schema
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'private.customer_portal_links'::regclass
      and contype = 'u'
      and conkey = (
        select array_agg(attnum order by ord)
        from unnest(array['team_id','event_id','id']) with ordinality cols(name, ord)
        join pg_attribute a on a.attrelid = 'private.customer_portal_links'::regclass and a.attname = cols.name and not a.attisdropped
      )
  ) then
    alter table private.customer_portal_links
      add constraint customer_portal_links_team_event_id_key unique (team_id,event_id,id);
  end if;
end $$;

alter table private.customer_portal_event_settings
  add column allow_realtime_import boolean not null default true,
  add column cutoff_locked boolean not null default false;

alter table private.customer_portal_profiles
  add column allow_realtime_import boolean not null default true,
  add column cutoff_locked boolean not null default false;

alter table private.customer_portal_links
  add column allow_realtime_import_override boolean,
  add column cutoff_locked boolean not null default false;

create table private.customer_portal_chat_permissions (
  team_id uuid not null,
  event_id uuid not null,
  link_id uuid not null,
  room_id uuid not null,
  permission text not null check (permission in ('none','read','write')),
  updated_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now(),
  primary key (link_id,room_id),
  foreign key (team_id,event_id,link_id) references private.customer_portal_links(team_id,event_id,id) on delete cascade,
  foreign key (team_id,event_id,room_id) references private.field_chat_rooms(team_id,event_id,id) on delete cascade
);
create index customer_portal_chat_permissions_event_link_idx
  on private.customer_portal_chat_permissions(team_id,event_id,link_id);
alter table private.customer_portal_chat_permissions enable row level security;
revoke all on private.customer_portal_chat_permissions from public, anon, authenticated, service_role;
create policy deny_clients on private.customer_portal_chat_permissions
  for all to anon, authenticated using (false) with check (false);

create function private.clear_portal_chat_permissions_on_day_delete() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from private.customer_portal_chat_permissions cp
  using private.field_chat_rooms r
  where (cp.team_id,cp.event_id,cp.room_id)=(r.team_id,r.event_id,r.id)
    and (r.team_id,r.event_id)=(old.team_id,old.event_id)
    and r.event_day=old.day;
  return old;
end $$;
create trigger customer_portal_chat_permissions_after_day_removed
  after delete on public.event_days
  for each row execute function private.clear_portal_chat_permissions_on_day_delete();

do $$
declare v_name text;
begin
  for v_name in
    select conname from pg_constraint
    where conrelid = 'private.customer_portal_events'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%event_kind%'
  loop
    execute format('alter table private.customer_portal_events drop constraint %I', v_name);
  end loop;
end $$;
alter table private.customer_portal_events
  add constraint customer_portal_events_event_kind_check check (event_kind in (
    'link_created','link_rotated','link_updated','link_revoked',
    'portal_accessed','demand_added','demand_edited','demand_removed',
    'chat_permissions_updated','chat_message_sent'
  ));

-- 3. Extend public.field_chat_messages for Customer Portal Authors
alter table public.field_chat_messages
  add column author_kind text not null default 'member' check (author_kind in ('member','customer_portal')),
  add column portal_link_id uuid,
  add column portal_customer_id uuid;

alter table public.field_chat_messages
  alter column author_id drop not null,
  add constraint field_chat_messages_portal_link_fk
    foreign key (team_id,event_id,portal_link_id) references private.customer_portal_links(team_id,event_id,id),
  add constraint field_chat_messages_portal_customer_fk
    foreign key (team_id,portal_customer_id) references private.demand_customers(team_id,id),
  add constraint field_chat_messages_author_scope_check check (
    (author_kind='member' and author_id is not null and portal_link_id is null and portal_customer_id is null)
    or (author_kind='customer_portal' and author_id is null and portal_link_id is not null and portal_customer_id is not null
        and kind='message' and task_id is null and cardinality(image_paths)=0 and mention_venue_id is null)
  );

grant select (author_kind, portal_customer_id) on public.field_chat_messages to authenticated;

-- 4. Lock, Chat Room & Message Helpers
create function private.customer_portal_effective_allow_realtime_import(l private.customer_portal_links)
returns boolean language sql stable security invoker set search_path = '' as $$
  select coalesce(
    l.allow_realtime_import_override,
    (select s.allow_realtime_import from private.customer_portal_event_settings s
      where (s.team_id,s.event_id)=(l.team_id,l.event_id)),
    true
  );
$$;

create function private.customer_portal_effective_cutoff_locked(l private.customer_portal_links)
returns boolean language sql stable security invoker set search_path = '' as $$
  select l.cutoff_locked or coalesce(
    (select s.cutoff_locked from private.customer_portal_event_settings s
      where (s.team_id,s.event_id)=(l.team_id,l.event_id)),
    false
  );
$$;

create function private.customer_portal_link_write_lock_reason(l private.customer_portal_links)
returns text language sql stable security invoker set search_path = '' as $$
  select case
    when exists(select from public.events where (team_id,id)=(l.team_id,l.event_id) and status in ('closed','archived'))
      then 'event_closed'
    when exists(select from public.settlement_versions where (team_id,event_id)=(l.team_id,l.event_id) and status='finalized')
      then 'event_finalized'
    when private.customer_portal_effective_cutoff_locked(l)
      then 'cutoff_locked'
    when exists(select from public.events where (team_id,id)=(l.team_id,l.event_id) and status in ('active','settling'))
      and not private.customer_portal_effective_allow_realtime_import(l)
      then 'realtime_import_disabled'
  end;
$$;

create function private.customer_portal_task_lock_reason(p_link private.customer_portal_links, p_task public.booth_tasks, p_day date)
returns text language sql stable security invoker set search_path = '' as $$
  select coalesce(
    private.customer_portal_link_write_lock_reason(p_link),
    private.customer_portal_task_lock_reason(p_link.team_id, p_link.event_id, p_task, p_day)
  );
$$;

create function private.customer_portal_chat_room_active(r private.field_chat_rooms)
returns boolean language sql stable security invoker set search_path = '' as $$
  select case
    when r.kind='main' then true
    when r.event_day is null then not exists(
      select 1 from public.event_days d where (d.team_id,d.event_id)=(r.team_id,r.event_id))
    else exists(
      select 1 from public.event_days d where (d.team_id,d.event_id,d.day)=(r.team_id,r.event_id,r.event_day))
  end;
$$;

create function private.customer_portal_resolve_locked(p_token text) returns private.customer_portal_links
language plpgsql volatile security invoker set search_path='' as $$
declare v_link private.customer_portal_links; v_hash text;
begin
  if length(p_token)=64 and p_token collate "C" ~ '^[0-9a-f]{64}$' then
    v_hash:=private.customer_portal_digest(p_token);
    perform 1 from public.events e join private.customer_portal_links l on (e.team_id,e.id)=(l.team_id,l.event_id)
      where l.token_hash=v_hash and l.revoked_at is null and (l.expires_at is null or l.expires_at>clock_timestamp())
      for update of e;
    if found then
      select * into v_link from private.customer_portal_links l where l.token_hash=v_hash and l.revoked_at is null
        and (l.expires_at is null or l.expires_at>clock_timestamp()) for update;
    end if;
  end if;
  if v_link.id is null then
    raise exception 'This share link is invalid, expired, or has been revoked.' using errcode='42501';
  end if;
  return v_link;
end $$;

create function private.customer_portal_valid_customer_name(p_name text) returns text
language sql immutable security invoker set search_path = '' as $$
  select case
    when p_name is null or p_name collate "C" ~ U&'[\0001-\001F\007F-\009F]' then null
    else nullif(private.task_entry_customer_name(p_name), '')
  end;
$$;

create function private.customer_portal_plain_chat_body(p_body text) returns text
language plpgsql immutable security invoker set search_path = '' as $$
declare
  v_pat constant text := '([@＠]{2}\[([^][:space:]]+)\]\(([^()[:space:]]+)\))';
  v_rest text := p_body;
  v_out text := '';
  v_match text[];
  v_pos integer;
  v_code text;
  v_decoded text;
begin
  if p_body is null or p_body !~ v_pat then
    return p_body;
  end if;
  loop
    v_match := regexp_match(v_rest, v_pat);
    exit when v_match is null;
    v_pos := strpos(v_rest, v_match[1]);
    v_code := v_match[2];
    if length(v_code) > 960 or length(v_match[3]) > 2400 then
      v_out := v_out || substr(v_rest, 1, v_pos + 1);
      v_rest := substr(v_rest, v_pos + 2);
      continue;
    end if;
    if strpos(v_code, '%') > 0 and v_code !~ '%([^[:xdigit:]]|[[:xdigit:]]([^[:xdigit:]]|$)|$)' then
      begin
        select convert_from(decode(string_agg(
          case when length(piece[1]) = 3 then right(piece[1], 2)
               else encode(convert_to(piece[1], 'UTF8'), 'hex') end,
          '' order by pos), 'hex'), 'UTF8')
        into v_decoded
        from regexp_matches(v_code, '(%[[:xdigit:]]{2}|.)', 'g') with ordinality as parts(piece, pos);
      exception when invalid_parameter_value or character_not_in_repertoire then
        v_decoded := v_code;
      end;
    else
      v_decoded := v_code;
    end if;
    v_out := v_out || substr(v_rest, 1, v_pos - 1) || coalesce(v_decoded, v_code);
    v_rest := substr(v_rest, v_pos + length(v_match[1]));
  end loop;
  return v_out || v_rest;
end $$;

create function private.customer_portal_chat_message_json(m public.field_chat_messages, p_customer_id uuid)
returns jsonb language sql immutable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'id', m.id,
    'roomId', m.room_id,
    'sequence', m.sequence::text,
    'authorKind', m.author_kind,
    'authorName', m.author_name,
    'isOwn', (m.author_kind='customer_portal' and m.portal_customer_id=p_customer_id),
    'kind', m.kind,
    'body', private.customer_portal_plain_chat_body(m.body),
    'imageCount', cardinality(m.image_paths),
    'createdAt', m.created_at
  );
$$;

-- 5. Update Staff Chat Projection, Writer Replay Guard, Avatars & Push Candidates for Nullable author_id
create or replace function private.field_chat_message_json(m public.field_chat_messages,p_actor uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'id',m.id,'roomId',m.room_id,'sequence',m.sequence::text,'authorId',coalesce(m.author_id,m.portal_customer_id),'authorName',m.author_name,
    'authorKind',m.author_kind,'portalCustomerId',m.portal_customer_id,
    'body',m.body,'kind',m.kind,
    'taskId',case when scope.can_read_task then m.task_id end,
    'taskLabel',case when scope.can_read_task then m.task_label end,
    'referenceKind',case when scope.can_read_task and m.booth_reference then 'booth' end,
    'taskRestricted',not scope.can_read_task,
    'mark',marks.targets->0,'marks',coalesce(marks.targets,'[]'::jsonb),
    'images',m.image_paths,'mentionLabels',m.mention_labels,'createdAt',m.created_at,
    'hallMentionLabels',case when cardinality(m.mention_labels)=0 then '{}'::text[] else (
      select m.mention_labels[cardinality(m.mention_labels)-count(distinct h.hall_id)::integer+1:]
      from private.field_chat_hall_mentions h
      where (h.team_id,h.event_id,h.message_id)=(m.team_id,m.event_id,m.id)
    ) end,
    'mentioned',m.author_id is distinct from p_actor and (
      exists(select 1 from private.field_chat_mentions n
        where (n.team_id,n.event_id,n.message_id,n.user_id)=(m.team_id,m.event_id,m.id,p_actor))
      or private.field_chat_venue_marked(m.team_id,m.event_id,m.room_id,m.mention_venue_id,p_actor)
      or private.field_chat_hall_marked(m.team_id,m.event_id,m.id,p_actor)
    )
  )
  from (select m.task_id is null or private.can_operate_event_day(m.team_id,m.event_id,p_actor,
    private.field_task_day(m.team_id,m.event_id,m.task_id)) as can_read_task) scope
  cross join lateral (
    select jsonb_agg(private.field_location_target_json(f) order by f.sequence) as targets
    from public.field_location_marks f
    where m.location_mark and (f.team_id,f.event_id,f.message_id)=(m.team_id,m.event_id,m.id)
      and private.can_operate_event_day(f.team_id,f.event_id,p_actor,f.event_day)
  ) marks;
$$;

create or replace function private.write_field_chat_room_message_with_marks(
  p_team_id uuid,p_event_id uuid,p_room_id uuid,p_operation_id uuid,p_expected_user uuid,p_kind text,p_body text,
  p_task_id uuid,p_images text[],p_mention_users uuid[],p_mention_all boolean,p_mention_venue_id uuid,p_mention_hall_ids uuid[],p_booth_reference boolean,p_mark_targets jsonb
) returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_body text:=btrim(coalesce(p_body,''));
  v_images text[]:=coalesce(p_images,array[]::text[]);
  v_users uuid[]:=coalesce(p_mention_users,array[]::uuid[]);
  v_all boolean:=coalesce(p_mention_all,false) or p_kind='rescue';
  v_halls uuid[]:=coalesce(p_mention_hall_ids,array[]::uuid[]);
  v_mark_targets jsonb;
  v_target record;
  v_is_mark boolean;
  v_payload jsonb;
  v_hash text;
  v_path text;
  v_name text;
  v_label text;
  v_venue_name text;
  v_hall_labels text[];
  v_labels text[];
  v_room private.field_chat_rooms%rowtype;
  v_existing public.field_chat_messages%rowtype;
begin
  if p_expected_user is distinct from v_actor then
    raise exception 'The signed-in account changed.' using errcode='42501';
  end if;
  if jsonb_typeof(p_mark_targets) is distinct from 'array' or jsonb_array_length(p_mark_targets)>40 then
    raise exception 'Choose up to 40 locations to mark.' using errcode='22023';
  end if;
  if exists(select 1 from jsonb_array_elements(p_mark_targets) target(value)
    where jsonb_typeof(target.value) is distinct from 'object' or (target.value->>'mapId') is null) then
    raise exception 'Each mark requires a map.' using errcode='22023';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('mapId',target.map_id,'boothId',target.booth_id)
    order by target.position),'[]'::jsonb) into v_mark_targets
  from (
    select (value->>'mapId')::uuid map_id,(value->>'boothId')::uuid booth_id,min(position) as position
    from jsonb_array_elements(p_mark_targets) with ordinality selected(value,position)
    group by 1,2
  ) target;
  v_is_mark:=jsonb_array_length(v_mark_targets)>0;
  if p_operation_id is null or p_team_id is null or p_event_id is null
    or p_kind is null or p_kind not in ('message','rescue') or length(v_body)>3000
    or cardinality(v_images)>3 or cardinality(v_users)>40 or cardinality(v_halls)>40
    or (v_body='' and p_task_id is null and cardinality(v_images)=0 and not v_is_mark)
    or p_booth_reference is null or (p_booth_reference and p_task_id is null)
    or (cardinality(v_halls)>0 and p_mention_venue_id is not null)
    or (p_kind='rescue' and v_body='') then
    raise exception 'Provide a valid message, attachment or task.' using errcode='22023';
  end if;
  if cardinality(v_halls)<>(select count(distinct h.id) from unnest(v_halls) h(id)) then
    raise exception 'Duplicate or missing mentioned hall.' using errcode='22023';
  end if;
  select coalesce(array_agg(h.id order by h.id),array[]::uuid[]) into v_halls from unnest(v_halls) h(id);
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor] || v_users);
  if not private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,v_actor) then
    raise exception 'The activity chat is unavailable.' using errcode='42501';
  end if;
  select * into strict v_room from private.field_chat_rooms where (team_id,event_id,id)=(p_team_id,p_event_id,p_room_id);
  v_payload:=jsonb_build_array(p_kind,v_body,p_task_id,v_images,v_users,v_all,p_mention_venue_id);
  if cardinality(v_halls)>0 then v_payload:=v_payload||jsonb_build_array(v_halls); end if;
  if p_booth_reference then v_payload:=v_payload||jsonb_build_array('booth'::text); end if;
  if v_is_mark then v_payload:=v_payload||jsonb_build_array('location-mark'::text,v_mark_targets); end if;
  v_hash:=encode(sha256(convert_to(v_payload::text,'UTF8')),'hex');
  select * into v_existing from public.field_chat_messages m
    where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if v_existing.room_id<>p_room_id or v_existing.author_kind<>'member'
      or v_existing.author_id is distinct from v_actor or v_existing.payload_hash<>v_hash then
      raise exception 'The chat operation is already used.' using errcode='23505';
    end if;
    return private.field_chat_message_json(v_existing,v_actor);
  end if;
  if p_task_id is not null then
    select case when p_booth_reference then concat_ws(' · ',l.booth_code,circle.booth_name)
      else l.booth_code||' · '||r.item_name end into v_label
    from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    left join private.activity_booth_circles circle on p_booth_reference
      and (circle.team_id,circle.event_id,circle.event_booth_id)=(l.team_id,l.event_id,l.mapped_booth_id)
      and circle.joined_booth_id is not distinct from l.joined_booth_id
    where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,p_task_id) and l.archived_at is null
      and (v_room.kind='main' or l.event_day is not distinct from v_room.event_day)
      and private.can_operate_event_day(p_team_id,p_event_id,v_actor,l.event_day);
    if not found then raise exception 'The task does not belong to this activity.' using errcode='22023'; end if;
  end if;
  if p_mention_venue_id is not null then
    select v.name into v_venue_name from public.venues v
    where (v.team_id,v.id)=(p_team_id,p_mention_venue_id)
      and exists(select 1 from public.halls h join public.event_maps m
        on m.team_id=h.team_id and m.hall_id=h.id
        where h.team_id=p_team_id and h.venue_id=v.id and m.event_id=p_event_id
          and (v_room.kind='main' or m.event_day is not distinct from v_room.event_day));
    if not found then raise exception 'The venue does not belong to this activity.' using errcode='22023'; end if;
  end if;
  if cardinality(v_halls)>0 then
    select array_agg(case when h.name_count>1 then h.hall_name||'（'||h.venue_name||'）' else h.hall_name end
      order by h.venue_name,h.hall_name,h.hall_id) into v_hall_labels
    from (select distinct_halls.*,count(*) over (partition by distinct_halls.hall_name) as name_count
      from (select distinct r.hall_id,r.hall_name,r.venue_name
        from private.field_chat_room_hall_days(p_team_id,p_event_id,p_room_id,v_actor) r) distinct_halls) h
    where h.hall_id=any(v_halls);
    if coalesce(cardinality(v_hall_labels),0)<>cardinality(v_halls) then
      raise exception 'A mentioned hall is unavailable.' using errcode='22023';
    end if;
  end if;
  if cardinality(v_images)<>(select count(distinct u.path) from unnest(v_images) u(path)) then
    raise exception 'Duplicate or missing attachment.' using errcode='22023';
  end if;
  foreach v_path in array v_images loop
    if not private.field_chat_image_path(v_path)
      or split_part(v_path,'/',1)<>p_team_id::text
      or split_part(v_path,'/',2)<>p_event_id::text
      or split_part(v_path,'/',3)<>v_actor::text
      or not (case when split_part(v_path,'/',6)<>'' then
        split_part(v_path,'/',4)=p_room_id::text and split_part(v_path,'/',5)=p_operation_id::text
        else v_room.kind='main' and split_part(v_path,'/',4)=p_operation_id::text end)
      or not exists(select 1 from storage.objects o where o.bucket_id='stallrun-field-chat' and o.name=v_path and o.owner_id=v_actor::text) then
      raise exception 'The image upload is unavailable.' using errcode='22023';
    end if;
  end loop;
  if exists(select 1 from unnest(v_users) u(id)
    where not private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,u.id)) then
    raise exception 'A mentioned member is unavailable.' using errcode='22023';
  end if;
  select display_name into strict v_name from public.team_members where (team_id,user_id)=(p_team_id,v_actor);
  select coalesce(array_agg(tm.display_name order by tm.user_id),array[]::text[]) into v_labels
    from public.team_members tm where tm.team_id=p_team_id and tm.user_id=any(v_users);
  if v_all then v_labels:=array_prepend('全体成员',v_labels); end if;
  if v_venue_name is not null then v_labels:=array_append(v_labels,v_venue_name); end if;
  if v_hall_labels is not null then v_labels:=v_labels||v_hall_labels; end if;
  insert into public.field_chat_messages (
    team_id,event_id,room_id,id,author_id,author_name,kind,body,task_id,task_label,image_paths,mention_labels,mention_venue_id,payload_hash,booth_reference,location_mark
  ) values (p_team_id,p_event_id,p_room_id,p_operation_id,v_actor,v_name,p_kind,v_body,p_task_id,v_label,v_images,v_labels,p_mention_venue_id,v_hash,p_booth_reference,v_is_mark)
  returning * into v_existing;
  if cardinality(v_halls)>0 then
    insert into private.field_chat_hall_mentions(team_id,event_id,message_id,hall_id,event_day)
      select distinct p_team_id,p_event_id,p_operation_id,h.hall_id,h.event_day
      from private.field_chat_room_hall_days(p_team_id,p_event_id,p_room_id,v_actor) h
      where h.hall_id=any(v_halls);
  end if;
  insert into private.field_chat_mentions(team_id,event_id,message_id,user_id)
    select p_team_id,p_event_id,p_operation_id,m.user_id
    from public.team_members m
    where m.team_id=p_team_id and m.status='active' and m.user_id<>v_actor
      and private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,m.user_id)
      and (v_all or m.user_id=any(v_users)
        or private.field_chat_venue_marked(p_team_id,p_event_id,p_room_id,p_mention_venue_id,m.user_id)
        or private.field_chat_hall_marked(p_team_id,p_event_id,p_operation_id,m.user_id));
  if v_is_mark then
    for v_target in
      select input.map_id,coalesce(b.booth_id,input.booth_id) booth_id
      from (
        select (value->>'mapId')::uuid map_id,(value->>'boothId')::uuid booth_id,position
        from jsonb_array_elements(v_mark_targets) with ordinality selected(value,position)
      ) input
      left join lateral private.field_location_booth(p_team_id,p_event_id,input.map_id,input.booth_id) b on input.booth_id is not null
      group by input.map_id,coalesce(b.booth_id,input.booth_id)
      order by min(input.position)
    loop
      perform private.write_field_location_mark(p_team_id,p_event_id,v_actor,gen_random_uuid(),
        v_target.map_id,v_target.booth_id,p_operation_id);
    end loop;
  end if;
  return private.field_chat_message_json(v_existing,v_actor);
end;
$$;

create or replace function private.can_read_field_chat_avatar(p_path text,p_owner text) returns boolean
language plpgsql stable security definer set search_path='' as $$
declare
  v_reader uuid:=(select auth.uid());
  v_author uuid;
begin
  if v_reader is null or (select auth.jwt())->'is_anonymous' is distinct from 'false'::jsonb
    or p_owner is null or p_owner !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  v_author:=p_owner::uuid;
  if p_path is null or p_path is distinct from private.current_field_chat_avatar_path(v_author) then return false; end if;
  return exists(
    select 1 from (
      select distinct m.team_id,m.event_id,m.room_id
      from public.field_chat_messages m
      where m.author_id is not null and m.author_id=v_author
    ) r
    where private.can_access_field_chat_room(r.team_id,r.event_id,r.room_id,v_reader)
      and private.can_access_field_chat_room(r.team_id,r.event_id,r.room_id,v_author)
  );
end;
$$;

create or replace function private.list_field_chat_author_avatars(p_team_id uuid,p_event_id uuid,p_room_id uuid,p_author_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_reader uuid:=private.member_actor();
begin
  if p_author_ids is null or cardinality(p_author_ids)>100 then
    raise exception 'Too many chat authors.' using errcode='22023';
  end if;
  if not private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,v_reader) then
    raise exception 'The activity chat is unavailable.' using errcode='42501';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object('authorId',a.id,'path',a.path))
    from (
      select author.id,private.current_field_chat_avatar_path(author.id) as path
      from (select distinct id from unnest(p_author_ids) as authors(id) where id is not null) author
      where private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,author.id)
        and exists(
          select 1 from public.field_chat_messages m
          where m.author_id is not null
            and (m.author_id,m.team_id,m.event_id,m.room_id)=(author.id,p_team_id,p_event_id,p_room_id)
        )
    ) a
    join storage.objects s on s.bucket_id='stallrun-account-avatars' and s.name=a.path and s.owner_id=a.id::text
  ),'[]'::jsonb);
end;
$$;

create or replace function private.field_push_candidates(
  p_subscription_id uuid default null,p_kind text default null,p_team_id uuid default null,
  p_event_id uuid default null,p_subject_id uuid default null
) returns table (
  subscription_id uuid,kind text,team_id uuid,event_id uuid,subject_id uuid,occurrence text,
  map_id uuid,task_id uuid,title text,body text,due_at timestamptz
) language sql stable security invoker set search_path='' as $$
  select * from private.field_deferral_push_candidates(p_subscription_id,p_kind,p_team_id,p_event_id,p_subject_id)
  union all
  select s.id,'chat'::text,m.team_id,m.event_id,m.id,''::text,
    target_map.id,r.id,
    case when m.kind='rescue' then 'ソクバイ · 活动救援呼叫' else 'ソクバイ · 聊天提及' end,
    case when m.kind='rescue' then '有人在活动聊天发出了救援呼叫。' else '你在活动聊天中被提及。' end,
    m.created_at
  from public.events e
  join private.field_chat_rooms r on (r.team_id,r.event_id)=(e.team_id,e.id)
  join lateral (
    select recent.* from public.field_chat_messages recent
    where (recent.team_id,recent.event_id,recent.room_id)=(r.team_id,r.event_id,r.id)
      and (p_subject_id is null or recent.id=p_subject_id)
    order by recent.sequence desc limit 50
  ) m on true
  join private.field_push_subscriptions s on s.enrolled_at<=m.created_at and s.user_id is distinct from m.author_id
  left join private.field_presence mark on (mark.team_id,mark.event_id,mark.user_id)=(m.team_id,m.event_id,s.user_id)
    and private.field_chat_hall_marked(m.team_id,m.event_id,m.id,s.user_id)
  left join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(m.team_id,m.event_id,m.task_id)
  left join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
  join lateral (
    select em.id from public.event_maps em join public.halls h on (h.team_id,h.id)=(em.team_id,em.hall_id)
    where (em.team_id,em.event_id)=(e.team_id,e.id)
      and (r.kind='main' or em.event_day is not distinct from r.event_day)
      and private.can_operate_event_day(e.team_id,e.id,s.user_id,em.event_day)
    order by (em.id is not distinct from b.event_map_id) desc,
      (mark.hall_id is not null and em.hall_id=mark.hall_id and em.event_day is not distinct from mark.event_day) desc,
      (h.venue_id is not distinct from r.venue_id) desc,em.created_at,em.id limit 1
  ) target_map on true
  where (p_kind is null or p_kind='chat') and (p_subscription_id is null or s.id=p_subscription_id)
    and (p_team_id is null or e.team_id=p_team_id) and (p_event_id is null or e.id=p_event_id)
    and e.status not in ('closed','archived')
    and private.can_access_field_chat_room(r.team_id,r.event_id,r.id,s.user_id)
    and (exists(select 1 from private.field_chat_mentions n
      where (n.team_id,n.event_id,n.message_id,n.user_id)=(m.team_id,m.event_id,m.id,s.user_id))
      or private.field_chat_venue_marked(m.team_id,m.event_id,m.room_id,m.mention_venue_id,s.user_id)
      or mark.hall_id is not null);
$$;

-- 6. Update Event Settings, Profiles, Link Summaries, Link Listing & Rotation
create or replace function private.customer_portal_event_settings_json(p_team_id uuid,p_event_id uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('configured',s.event_id is not null,'revision',coalesce(s.revision,0),
    'defaultAccessMode',coalesce(s.default_access_mode,'read_only'),
    'defaultExpiryDays',case when s.event_id is null then 30 else s.default_expiry_days end,
    'allowRealtimeImport',coalesce(s.allow_realtime_import,true),
    'cutoffLocked',coalesce(s.cutoff_locked,false),
    'fieldPolicy',coalesce(s.field_policy,private.customer_portal_default_field_policy()),
    'notice',jsonb_build_object('enabled',coalesce(s.notice_enabled,false),'title',coalesce(s.notice_title,''),
      'body',coalesce(s.notice_body,''),'images',coalesce(s.notice_images,'[]'::jsonb),'version',coalesce(s.notice_version,0)),
    'sourceProfileId',s.source_profile_id,
    'sourceProfileName',s.source_profile_name,'updatedAt',s.updated_at)
  from (values (p_team_id,p_event_id)) target(team_id,event_id)
  left join private.customer_portal_event_settings s using (team_id,event_id);
$$;

create or replace function private.customer_portal_profile_json(p private.customer_portal_profiles) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('profileId',p.id,'name',p.name,'description',p.description,'isDefault',p.is_default,
    'accessMode',p.access_mode,'defaultExpiryDays',p.default_expiry_days,
    'allowRealtimeImport',p.allow_realtime_import,'cutoffLocked',p.cutoff_locked,
    'fieldPolicy',p.field_policy,
    'notice',jsonb_build_object('enabled',p.notice_enabled,'title',p.notice_title,'body',p.notice_body,'images',p.notice_images,
      'version',p.notice_version),'revision',p.revision,'updatedAt',p.updated_at);
$$;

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
  v_allow_realtime boolean;
  v_cutoff_locked boolean;
begin
  v_result := private.customer_portal_replay(v_scope,p_operation_id,'event_settings_updated',v_hash);
  if v_result is not null then return v_result; end if;
  if p_expected_revision is null or p_expected_revision<0 or jsonb_typeof(p_settings) is distinct from 'object'
    or p_settings-array['defaultAccessMode','defaultExpiryDays','fieldPolicy','notice','sourceProfileId','allowRealtimeImport','cutoffLocked']<>'{}'::jsonb
    or not (p_settings ?& array['defaultAccessMode','fieldPolicy','notice'])
    or (p_settings->>'defaultAccessMode' in ('read_only','editable')) is not true
    or (p_settings ? 'allowRealtimeImport' and jsonb_typeof(p_settings->'allowRealtimeImport') is distinct from 'boolean')
    or (p_settings ? 'cutoffLocked' and jsonb_typeof(p_settings->'cutoffLocked') is distinct from 'boolean')
    or not private.customer_portal_valid_field_policy(p_settings->'fieldPolicy') then
    raise exception 'Invalid portal event settings.' using errcode='22023';
  end if;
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
    allow_realtime_import,cutoff_locked,field_policy,
    notice_enabled,notice_title,notice_body,notice_images,notice_version,source_profile_id,source_profile_name,revision,updated_by,updated_at)
    values(p_team_id,p_event_id,p_settings->>'defaultAccessMode',v_expiry,v_allow_realtime,v_cutoff_locked,p_settings->'fieldPolicy',
      v_notice.enabled,v_notice.title,v_notice.body,v_notice.images,v_notice_version,v_profile_id,v_profile_name,p_expected_revision+1,v_actor,clock_timestamp())
    on conflict (team_id,event_id) do update set default_access_mode=excluded.default_access_mode,
      default_expiry_days=excluded.default_expiry_days,allow_realtime_import=excluded.allow_realtime_import,
      cutoff_locked=excluded.cutoff_locked,field_policy=excluded.field_policy,notice_enabled=excluded.notice_enabled,
      notice_title=excluded.notice_title,notice_body=excluded.notice_body,notice_images=excluded.notice_images,notice_version=excluded.notice_version,
      source_profile_id=excluded.source_profile_id,source_profile_name=excluded.source_profile_name,revision=excluded.revision,
      updated_by=excluded.updated_by,updated_at=excluded.updated_at;
  v_result := jsonb_build_object('eventSettings',private.customer_portal_event_settings_json(p_team_id,p_event_id));
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(v_scope,p_operation_id,'event_settings_updated',v_hash,v_result);
  return v_result;
end $$;

create or replace function private.save_customer_portal_profile(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_profile_id uuid default null,
  p_expected_revision integer default null,p_payload jsonb default '{}'::jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.customer_portal_manager(p_team_id,p_event_id);
  v_scope text := 'manager:'||v_actor;
  v_hash text := private.customer_portal_payload_hash(jsonb_build_array(p_team_id,p_event_id,p_profile_id,p_expected_revision,p_payload));
  v_result jsonb;
  v_profile private.customer_portal_profiles;
  v_notice record;
  v_expiry integer;
  v_name text;
  v_description text;
  v_is_default boolean;
  v_allow_realtime boolean;
  v_cutoff_locked boolean;
begin
  v_result := private.customer_portal_replay(v_scope,p_operation_id,'profile_saved',v_hash);
  if v_result is not null then return v_result; end if;
  if (p_profile_id is null and p_expected_revision is not null)
    or (p_profile_id is not null and coalesce(p_expected_revision,0)<1)
    or jsonb_typeof(p_payload) is distinct from 'object'
    or p_payload-array['name','description','isDefault','accessMode','defaultExpiryDays','fieldPolicy','notice','allowRealtimeImport','cutoffLocked']<>'{}'::jsonb
    or not (p_payload ?& array['name','fieldPolicy','notice'])
    or (p_payload ? 'isDefault' and jsonb_typeof(p_payload->'isDefault') is distinct from 'boolean')
    or (p_payload ? 'accessMode' and (p_payload->>'accessMode' in ('read_only','editable')) is not true)
    or (p_payload ? 'allowRealtimeImport' and jsonb_typeof(p_payload->'allowRealtimeImport') is distinct from 'boolean')
    or (p_payload ? 'cutoffLocked' and jsonb_typeof(p_payload->'cutoffLocked') is distinct from 'boolean')
    or not private.customer_portal_valid_field_policy(p_payload->'fieldPolicy') then
    raise exception 'Invalid portal profile.' using errcode='22023';
  end if;
  select t.name,t.description into strict v_name,v_description
    from private.customer_portal_parse_profile_text(p_payload->'name',p_payload->'description') t;
  v_is_default := coalesce((p_payload->>'isDefault')::boolean,false);
  if p_payload->'defaultExpiryDays'<>'null'::jsonb then
    v_expiry := private.field_integer(p_payload->'defaultExpiryDays',1,365);
  end if;
  select * into strict v_notice from private.customer_portal_parse_notice(p_payload->'notice',p_team_id,p_event_id,v_actor);

  if p_profile_id is null then
    if (select count(*) from private.customer_portal_profiles where (team_id,event_id)=(p_team_id,p_event_id) and archived_at is null)>=30 then
      raise exception 'An event can have at most 30 active portal profiles.' using errcode='23514';
    end if;
  else
    select * into v_profile from private.customer_portal_profiles
      where (team_id,event_id,id)=(p_team_id,p_event_id,p_profile_id) and archived_at is null for update;
    if not found then raise exception 'This portal profile is unavailable.' using errcode='42501'; end if;
    if v_profile.revision is distinct from p_expected_revision then
      raise exception 'This portal profile changed. Refresh before saving.' using errcode='40001';
    end if;
  end if;
  if exists (select from private.customer_portal_profiles where (team_id,event_id)=(p_team_id,p_event_id) and archived_at is null
    and id is distinct from p_profile_id and lower(btrim(name))=lower(v_name)) then
    raise exception 'A portal profile with this name already exists.' using errcode='23505';
  end if;
  if v_is_default then
    update private.customer_portal_profiles set is_default=false,revision=revision+1,updated_by=v_actor,updated_at=clock_timestamp()
      where (team_id,event_id)=(p_team_id,p_event_id) and archived_at is null and is_default and id is distinct from p_profile_id;
  end if;
  v_allow_realtime := case when p_payload ? 'allowRealtimeImport'
    then (p_payload->>'allowRealtimeImport')::boolean else coalesce(v_profile.allow_realtime_import,true) end;
  v_cutoff_locked := case when p_payload ? 'cutoffLocked'
    then (p_payload->>'cutoffLocked')::boolean else coalesce(v_profile.cutoff_locked,false) end;
  if p_profile_id is null then
    insert into private.customer_portal_profiles(team_id,event_id,name,description,is_default,access_mode,default_expiry_days,
      allow_realtime_import,cutoff_locked,field_policy,notice_enabled,notice_title,notice_body,notice_images,notice_version,created_by,updated_by)
      values(p_team_id,p_event_id,v_name,v_description,v_is_default,coalesce(p_payload->>'accessMode','editable'),v_expiry,
        v_allow_realtime,v_cutoff_locked,p_payload->'fieldPolicy',v_notice.enabled,v_notice.title,v_notice.body,v_notice.images,v_notice.enabled::integer,v_actor,v_actor)
      returning * into v_profile;
  else
    update private.customer_portal_profiles set name=v_name,description=v_description,is_default=v_is_default,
      access_mode=coalesce(p_payload->>'accessMode','editable'),default_expiry_days=v_expiry,
      allow_realtime_import=v_allow_realtime,cutoff_locked=v_cutoff_locked,field_policy=p_payload->'fieldPolicy',
      notice_version=notice_version + case when v_notice.enabled and (not notice_enabled or notice_version=0
        or (notice_title,notice_body,notice_images) is distinct from (v_notice.title,v_notice.body,v_notice.images)) then 1 else 0 end,
      notice_enabled=v_notice.enabled,notice_title=v_notice.title,notice_body=v_notice.body,notice_images=v_notice.images,
      revision=revision+1,updated_by=v_actor,updated_at=clock_timestamp() where (team_id,event_id,id)=(p_team_id,p_event_id,p_profile_id) returning * into v_profile;
  end if;
  v_result := jsonb_build_object('profile',private.customer_portal_profile_json(v_profile));
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(v_scope,p_operation_id,'profile_saved',v_hash,v_result);
  return v_result;
end $$;

create or replace function private.customer_portal_link_summary(l private.customer_portal_links, p_include_token boolean default false)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'linkId', l.id, 'customerId', l.customer_id, 'customerName', c.display_name, 'accessMode', l.access_mode,
    'status', case when l.revoked_at is not null then 'revoked' when l.expires_at <= clock_timestamp() then 'expired' else 'active' end,
    'token', case when p_include_token and l.revoked_at is null and l.token_ciphertext is not null
                  then private.customer_portal_decrypt(l.token_ciphertext) else null end,
    'tokenHint', l.token_hint, 'expiresAt', l.expires_at, 'revokedAt', l.revoked_at,
    'createdAt', l.created_at, 'updatedAt', l.updated_at, 'lastAccessedAt', l.last_accessed_at,
    'lastEditedAt', l.last_edited_at, 'revision', l.revision,
    'allowRealtimeImportOverride', l.allow_realtime_import_override,
    'effectiveAllowRealtimeImport', private.customer_portal_effective_allow_realtime_import(l),
    'cutoffLocked', l.cutoff_locked,
    'effectiveCutoffLocked', private.customer_portal_effective_cutoff_locked(l),
    'chatPermissions', coalesce((
      select jsonb_agg(jsonb_build_object('roomId', cp.room_id, 'permission', cp.permission) order by cp.room_id)
      from private.customer_portal_chat_permissions cp
      join private.field_chat_rooms r on (r.team_id, r.event_id, r.id) = (cp.team_id, cp.event_id, cp.room_id)
      where (cp.team_id, cp.event_id, cp.link_id) = (l.team_id, l.event_id, l.id)
        and cp.permission in ('read','write')
        and private.customer_portal_chat_room_active(r)
    ), '[]'::jsonb),
    'fieldPolicyOverride', l.field_policy_override, 'effectiveFieldPolicy', private.customer_portal_effective_field_policy(l),
    'noticeOverride', case when l.notice_override_enabled is not null then jsonb_build_object('enabled',l.notice_override_enabled,
      'title',l.notice_override_title,'body',l.notice_override_body,'images',l.notice_override_images,'version',l.notice_override_version) end,
    'effectiveNotice', private.customer_portal_effective_notice(l))
  from private.demand_customers c where (c.team_id, c.id) = (l.team_id, l.customer_id);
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
  select jsonb_build_object('eventId',e.id,'eventName',e.name,'eventStatus',case when e.status='settling' then 'active' else e.status end,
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

create or replace function private.create_customer_portal_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,
  p_customer_id uuid default null,p_customer_name text default null,p_access_mode text default 'read_only',
  p_expires_at timestamptz default null,p_rotate boolean default false,
  p_expected_link_id uuid default null,p_expected_revision integer default null,
  p_field_policy_override jsonb default null,p_notice_override jsonb default null) returns jsonb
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
      else jsonb_build_array(p_field_policy_override,p_notice_override) end);
  v_result jsonb;
  v_receipt jsonb;
  v_customer uuid:=p_customer_id;
  v_source_system text;
  v_existing private.customer_portal_links;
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
  if p_field_policy_override is not null and not private.customer_portal_valid_field_policy(p_field_policy_override) then
    raise exception 'Invalid field policy override.' using errcode='22023';
  end if;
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
      and private.task_entry_customer_name(c.display_name)=v_name)
    limit 1;
    if p_customer_id is null then
      if found then raise exception using errcode='23505',message=v_duplicate_name; end if;
      raise exception 'Only team members can create new customer records.' using errcode='42501';
    elsif not found then
      raise exception 'This customer is unavailable.' using errcode='42501';
    end if;
  elsif p_customer_id is null then
    if exists(select from private.demand_customers c where c.team_id=p_team_id
      and private.task_entry_customer_name(c.display_name)=v_name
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
    if p_notice_override is null then
      perform private.customer_portal_check_image_access(v_existing.notice_override_images,p_team_id,p_event_id,v_actor);
    end if;
    update private.customer_portal_links set revoked_at=clock_timestamp(),revoked_by=v_actor,token_ciphertext=null,
      updated_at=clock_timestamp(),updated_by=v_actor,revision=revision+1 where id=v_existing.id;
  elsif found then
    raise exception 'A link already exists for this customer.' using errcode='23505';
  end if;
  v_policy_override:=coalesce(p_field_policy_override,case when p_rotate then v_existing.field_policy_override end);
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
  end if;
  v_token:=private.customer_portal_random();
  insert into private.customer_portal_links(team_id,event_id,customer_id,access_mode,expires_at,token_hash,token_hint,
      token_ciphertext,created_by,updated_by,field_policy_override,
      notice_override_enabled,notice_override_title,notice_override_body,notice_override_images,notice_override_version,
      allow_realtime_import_override,cutoff_locked)
    values(p_team_id,p_event_id,v_customer,p_access_mode,p_expires_at,private.customer_portal_digest(v_token),right(v_token,4),
      private.customer_portal_encrypt(v_token),v_actor,v_actor,v_policy_override,
      v_existing.notice_override_enabled,v_existing.notice_override_title,v_existing.notice_override_body,v_existing.notice_override_images,coalesce(v_existing.notice_override_version,0),
      case when p_rotate then v_existing.allow_realtime_import_override end,
      case when p_rotate then coalesce(v_existing.cutoff_locked,false) else false end)
    returning * into v_link;
  if p_rotate then
    insert into private.customer_portal_chat_permissions(team_id,event_id,link_id,room_id,permission,updated_by,updated_at)
    select cp.team_id,cp.event_id,v_link.id,cp.room_id,cp.permission,v_actor,clock_timestamp()
    from private.customer_portal_chat_permissions cp
    join private.field_chat_rooms r on (r.team_id,r.event_id,r.id)=(cp.team_id,cp.event_id,cp.room_id)
    where (cp.team_id,cp.event_id,cp.link_id)=(p_team_id,p_event_id,v_existing.id)
      and cp.permission in ('read','write')
      and private.customer_portal_chat_room_active(r);
  end if;
  perform private.customer_portal_audit(v_link,case when p_rotate then 'link_rotated' else 'link_created' end,v_actor,
    jsonb_strip_nulls(jsonb_build_object('replacedLinkId',v_existing.id,'accessMode',p_access_mode,'expiresAt',p_expires_at)));
  v_receipt:=jsonb_build_object('link',private.customer_portal_link_summary(v_link,false),'token',null,'duplicate',true);
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(v_scope,p_operation_id,'link_created',v_hash,v_receipt);
  return jsonb_build_object('link',private.customer_portal_link_summary(v_link,true),'token',v_token,'duplicate',false);
end $$;

-- 7. New Manager RPCs: Link Controls & Chat Permissions
create function private.set_customer_portal_link_controls(
  p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_link_id uuid,p_expected_revision integer,
  p_realtime_mode text default 'keep',p_allow_realtime_import_override boolean default null,p_cutoff_locked boolean default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid:=private.customer_portal_manager(p_team_id,p_event_id);
  v_scope text:='manager:'||v_actor;
  v_hash text:=private.customer_portal_payload_hash(jsonb_build_array(
    p_team_id,p_event_id,p_link_id,p_expected_revision,p_realtime_mode,p_allow_realtime_import_override,p_cutoff_locked));
  v_link private.customer_portal_links;
  v_result jsonb;
begin
  v_result:=private.customer_portal_replay(v_scope,p_operation_id,'link_controls_updated',v_hash);
  if v_result is not null then
    select * into v_link from private.customer_portal_links where (team_id,event_id,id)=(p_team_id,p_event_id,p_link_id);
    if found and v_link.revoked_at is null and v_link.token_ciphertext is not null then
      return jsonb_set(v_result, '{link,token}', to_jsonb(private.customer_portal_decrypt(v_link.token_ciphertext)));
    end if;
    return jsonb_set(v_result, '{link,token}', 'null'::jsonb);
  end if;
  if p_link_id is null or p_expected_revision is null or p_expected_revision<=0
    or p_realtime_mode is null or p_realtime_mode not in ('keep','inherit','custom')
    or (p_realtime_mode='custom' and p_allow_realtime_import_override is null)
    or (p_realtime_mode<>'custom' and p_allow_realtime_import_override is not null) then
    raise exception 'Invalid link control settings.' using errcode='22023';
  end if;
  select * into v_link from private.customer_portal_links where (team_id,event_id,id)=(p_team_id,p_event_id,p_link_id) for update;
  if not found then raise exception 'This link is unavailable.' using errcode='42501'; end if;
  if v_link.revoked_at is not null then raise exception 'This link has been revoked.' using errcode='23514'; end if;
  if v_link.revision is distinct from p_expected_revision then raise exception 'Refresh this link before saving.' using errcode='40001'; end if;
  if p_realtime_mode='custom' then
    v_link.allow_realtime_import_override:=p_allow_realtime_import_override;
  elsif p_realtime_mode='inherit' then
    v_link.allow_realtime_import_override:=null;
  end if;
  if p_cutoff_locked is not null then
    v_link.cutoff_locked:=p_cutoff_locked;
  end if;
  update private.customer_portal_links
    set allow_realtime_import_override=v_link.allow_realtime_import_override,
        cutoff_locked=v_link.cutoff_locked,
        updated_at=clock_timestamp(),updated_by=v_actor,revision=revision+1
    where id=p_link_id returning * into v_link;
  perform private.customer_portal_audit(v_link,'link_updated',v_actor,
    jsonb_build_object('allowRealtimeImportOverride',v_link.allow_realtime_import_override,'cutoffLocked',v_link.cutoff_locked));
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(v_scope,p_operation_id,'link_controls_updated',v_hash,
      jsonb_build_object('link',private.customer_portal_link_summary(v_link,false)));
  return jsonb_build_object('link',private.customer_portal_link_summary(v_link,true));
end $$;

create function public.set_customer_portal_link_controls(
  p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_link_id uuid,p_expected_revision integer,
  p_realtime_mode text default 'keep',p_allow_realtime_import_override boolean default null,p_cutoff_locked boolean default null
) returns jsonb language sql volatile security invoker set search_path = '' as $$
  select private.set_customer_portal_link_controls($1,$2,$3,$4,$5,$6,$7,$8);
$$;

create function private.set_customer_portal_chat_permissions(
  p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_link_id uuid,p_expected_revision integer,p_permissions jsonb
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid:=private.customer_portal_manager(p_team_id,p_event_id);
  v_scope text:='manager:'||v_actor;
  v_hash text:=private.customer_portal_payload_hash(jsonb_build_array(
    p_team_id,p_event_id,p_link_id,p_expected_revision,p_permissions));
  v_link private.customer_portal_links;
  v_result jsonb;
  v_item jsonb;
  v_room_id uuid;
  v_perm text;
  v_seen uuid[]:='{}';
begin
  v_result:=private.customer_portal_replay(v_scope,p_operation_id,'chat_permissions_updated',v_hash);
  if v_result is not null then
    select * into v_link from private.customer_portal_links where (team_id,event_id,id)=(p_team_id,p_event_id,p_link_id);
    if found and v_link.revoked_at is null and v_link.token_ciphertext is not null then
      return jsonb_set(v_result, '{link,token}', to_jsonb(private.customer_portal_decrypt(v_link.token_ciphertext)));
    end if;
    return jsonb_set(v_result, '{link,token}', 'null'::jsonb);
  end if;
  if p_link_id is null or p_expected_revision is null or p_expected_revision<=0
    or jsonb_typeof(p_permissions) is distinct from 'array'
    or jsonb_array_length(p_permissions)>50 then
    raise exception 'Invalid chat permissions payload.' using errcode='22023';
  end if;
  for v_item in select value from jsonb_array_elements(p_permissions) loop
    if jsonb_typeof(v_item) is distinct from 'object'
      or not (v_item ?& array['roomId','permission'])
      or v_item-array['roomId','permission']<>'{}'::jsonb
      or jsonb_typeof(v_item->'permission') is distinct from 'string' then
      raise exception 'Invalid chat permission entry.' using errcode='22023';
    end if;
    v_room_id:=private.customer_portal_uuid(v_item->'roomId');
    v_perm:=v_item->>'permission';
    if v_perm not in ('none','read','write') or v_room_id=any(v_seen) then
      raise exception 'Invalid or duplicate chat room permission.' using errcode='22023';
    end if;
    if not exists(select 1 from private.field_chat_rooms r
      where (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,v_room_id)
        and (v_perm='none' or private.customer_portal_chat_room_active(r))) then
      raise exception 'Chat room does not belong to this activity.' using errcode='22023';
    end if;
    v_seen:=array_append(v_seen,v_room_id);
  end loop;
  select * into v_link from private.customer_portal_links where (team_id,event_id,id)=(p_team_id,p_event_id,p_link_id) for update;
  if not found then raise exception 'This link is unavailable.' using errcode='42501'; end if;
  if v_link.revoked_at is not null then raise exception 'This link has been revoked.' using errcode='23514'; end if;
  if v_link.revision is distinct from p_expected_revision then raise exception 'Refresh this link before saving.' using errcode='40001'; end if;
  for v_item in select value from jsonb_array_elements(p_permissions) loop
    v_room_id:=(v_item->>'roomId')::uuid;
    v_perm:=v_item->>'permission';
    if v_perm='none' then
      delete from private.customer_portal_chat_permissions
        where (team_id,event_id,link_id,room_id)=(p_team_id,p_event_id,p_link_id,v_room_id);
    else
      insert into private.customer_portal_chat_permissions(team_id,event_id,link_id,room_id,permission,updated_by,updated_at)
        values(p_team_id,p_event_id,p_link_id,v_room_id,v_perm,v_actor,clock_timestamp())
        on conflict (link_id,room_id) do update
          set permission=excluded.permission,updated_by=excluded.updated_by,updated_at=excluded.updated_at;
    end if;
  end loop;
  update private.customer_portal_links
    set updated_at=clock_timestamp(),updated_by=v_actor,revision=revision+1
    where id=p_link_id returning * into v_link;
  perform private.customer_portal_audit(v_link,'chat_permissions_updated',v_actor,
    jsonb_build_object('permissions',p_permissions));
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(v_scope,p_operation_id,'chat_permissions_updated',v_hash,
      jsonb_build_object('link',private.customer_portal_link_summary(v_link,false)));
  return jsonb_build_object('link',private.customer_portal_link_summary(v_link,true));
end $$;

create function public.set_customer_portal_chat_permissions(
  p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_link_id uuid,p_expected_revision integer,p_permissions jsonb
) returns jsonb language sql volatile security invoker set search_path = '' as $$
  select private.set_customer_portal_chat_permissions($1,$2,$3,$4,$5,$6);
$$;

-- 8. Enforce Link Write Lock in Upload Scope & Demand Write RPCs + Update Snapshot
create or replace function private.customer_portal_check_upload_scope(p_link private.customer_portal_links, p_status text, p_mode text,
  p_task_id uuid, p_booth_id uuid, p_check_capacity boolean)
returns void language plpgsql stable security invoker set search_path = '' as $$
declare v_day date; v_row record; v_write_lock text;
begin
  v_write_lock:=private.customer_portal_link_write_lock_reason(p_link);
  if v_write_lock='cutoff_locked' then
    raise exception 'This share link is cutoff locked.' using errcode='23514';
  elsif v_write_lock='realtime_import_disabled' then
    raise exception 'Realtime import is disabled while the event is active.' using errcode='23514';
  end if;
  if p_mode='add' then
    if not coalesce((private.customer_portal_effective_field_policy(p_link)->>'allowAdd')::boolean,true) then
      raise exception 'Adding new demands is disabled for this share link.' using errcode='23514';
    end if;
    if p_task_id is not null then raise exception 'Task ID is not allowed when adding demands.' using errcode='22023'; end if;
    if p_status not in ('draft','prepared','active') then raise exception 'This activity no longer accepts requests.' using errcode='23514'; end if;
    if p_booth_id is not null then
      select m.event_day into v_day from public.event_booths b
        join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
        join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
        join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
        where (b.team_id,b.event_id,b.id)=(p_link.team_id,p_link.event_id,p_booth_id) and private.task_entry_current_booth(b,m);
      if not found then raise exception 'Choose a booth from the current activity map.' using errcode='40001'; end if;
      if not private.task_entry_day_open(p_link.team_id,p_link.event_id,v_day) then
        raise exception 'This activity day no longer accepts requests.' using errcode='23514';
      end if;
    else
      if exists(select 1 from public.event_days d where (d.team_id,d.event_id)=(p_link.team_id,p_link.event_id)) then
        if not exists(select 1 from public.event_days d
          where (d.team_id,d.event_id)=(p_link.team_id,p_link.event_id)
            and private.task_entry_day_open(p_link.team_id,p_link.event_id,d.day)) then
          raise exception 'This activity no longer accepts requests.' using errcode='23514';
        end if;
      elsif not private.task_entry_day_open(p_link.team_id,p_link.event_id,null) then
        raise exception 'This activity no longer accepts requests.' using errcode='23514';
      end if;
    end if;
  elsif p_mode='edit' then
    if p_task_id is null or p_booth_id is not null then raise exception 'Provide a task ID when editing demand images.' using errcode='22023'; end if;
    select t as task,r as request,l.event_day into v_row from public.booth_tasks t
      join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
      join private.task_booth_effective_requests q on (q.team_id,q.event_id,q.id)=(r.team_id,r.event_id,r.id)
      join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
      where (t.team_id,t.event_id,q.customer_id,t.id)=(p_link.team_id,p_link.event_id,p_link.customer_id,p_task_id)
        and t.archived_at is null;
    if not found then raise exception 'This task is unavailable.' using errcode='42501'; end if;
    if private.customer_portal_task_lock_reason(p_link.team_id,p_link.event_id,v_row.task,v_row.event_day) is not null then
      raise exception 'This task is locked.' using errcode='23514';
    end if;
    if p_check_capacity and (select count(*) from jsonb_array_elements(private.task_product_images(v_row.task,v_row.request)) i
      where not ((select private.customer_portal_task_demand_images(v_row.task,p_link)) ? coalesce(i->>'path',i->>'url')))>=10 then
      raise exception 'This task already has the maximum number of product images.' using errcode='23514';
    end if;
  else
    raise exception 'Invalid upload scope.' using errcode='22023';
  end if;
end $$;

create or replace function public.customer_portal_authorize_demand_image_reads(p_token text, p_paths jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_link private.customer_portal_links := private.customer_portal_resolve(p_token,false); v_drafts boolean; v_paths jsonb;
begin
  perform private.customer_portal_check_image_list(p_paths,50);
  v_drafts := (v_link.access_mode='editable' and private.customer_portal_link_write_lock_reason(v_link) is null);
  select coalesce(jsonb_agg(path order by pos),'[]') into v_paths
  from (select path,min(ord) pos from jsonb_array_elements_text(p_paths) with ordinality as i(path,ord) group by path) paths
  join private.customer_portal_demand_uploads u on (u.team_id,u.event_id,u.customer_id,u.storage_path)
    =(v_link.team_id,v_link.event_id,v_link.customer_id,path)
  where u.uploaded_at is not null and u.deleted_at is null and private.customer_portal_demand_image_path(path) is not null
    and private.customer_portal_demand_object_exists(path) and ((v_drafts and u.link_id=v_link.id) or exists(
      select from public.booth_tasks t join private.task_booth_effective_requests q on (q.team_id,q.event_id,q.id)=(t.team_id,t.event_id,t.source_request_id)
      where (t.team_id,t.event_id,q.customer_id)=(v_link.team_id,v_link.event_id,v_link.customer_id) and t.archived_at is null
        and t.field_product_images <> '[]'::jsonb and t.field_product_images ? path));
  return jsonb_build_object('paths',v_paths);
end $$;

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
  from private.customer_portal_chat_permissions cp
  join private.field_chat_rooms r on (r.team_id,r.event_id,r.id)=(cp.team_id,cp.event_id,cp.room_id)
  left join public.venues v on (v.team_id,v.id)=(r.team_id,r.venue_id)
  where (cp.team_id,cp.event_id,cp.link_id)=(v_link.team_id,v_link.event_id,v_link.id)
    and cp.permission in ('read','write')
    and private.customer_portal_chat_room_active(r);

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
    'locked',reason.value is not null,'lockReason',reason.value)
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

  return jsonb_build_object('portal',jsonb_build_object('linkId',v_link.id,'eventName',v_event.name,
    'eventStatus',case when v_event.status='settling' then 'active' else v_event.status end,
    'eventClosed',v_closed,'eventFinalized',v_finalized,'customerName',v_customer,'accessMode',v_link.access_mode,'effectiveCanEdit',v_edit,
    'allowRealtimeImport',v_allow_realtime,'cutoffLocked',v_cutoff_locked,'writeLockReason',v_write_lock,
    'hasValidCustomerName',v_has_valid_name,'chatRooms',v_chat_rooms,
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
  v_item jsonb; v_name text; v_note text; v_priority text; v_policy jsonb; v_field text; v_write_lock text;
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
  if v_policy->>'priority'='hidden' and p_command ? 'priority' then
    raise exception 'Field "priority" is disabled for this share link.' using errcode='23514';
  elsif v_policy->>'priority'='required' and p_command->>'priority' is null then
    raise exception 'Field "priority" is required for this share link.' using errcode='22023';
  end if;
  v_priority:=coalesce(p_command->>'priority','normal');
  if v_priority not in ('high','normal','low') then raise exception 'Invalid priority.' using errcode='22023'; end if;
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
  v_policy jsonb; v_field text; v_write_lock text;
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
    if v_policy->>'priority'='required' and v_patch->'priority'='null'::jsonb then
      raise exception 'Field "priority" is required for this share link.' using errcode='22023';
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
      v_priority:=v_patch->>'priority';
      if v_priority is null or v_priority not in ('high','normal','low') then raise exception 'Invalid priority.' using errcode='22023'; end if;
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

-- 9. Public Token-Scoped Customer Portal Chat RPCs
create function public.customer_portal_list_chat_messages(
  p_token text,p_room_id uuid,p_after bigint default null,p_before bigint default null
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_link private.customer_portal_links:=private.customer_portal_resolve(p_token,false);
  v_messages jsonb;
begin
  if p_room_id is null or not exists(
    select 1 from private.customer_portal_chat_permissions cp
    join private.field_chat_rooms r on (r.team_id,r.event_id,r.id)=(cp.team_id,cp.event_id,cp.room_id)
    where (cp.team_id,cp.event_id,cp.link_id,cp.room_id)=(v_link.team_id,v_link.event_id,v_link.id,p_room_id)
      and cp.permission in ('read','write')
      and private.customer_portal_chat_room_active(r)
  ) then
    raise exception 'This chat room is unavailable.' using errcode='42501';
  end if;
  if p_after is not null and p_before is not null then
    raise exception 'Choose one chat cursor.' using errcode='22023';
  end if;
  if p_after is not null then
    select coalesce(jsonb_agg(private.customer_portal_chat_message_json(m,v_link.customer_id) order by m.sequence),'[]'::jsonb)
    into v_messages from (
      select * from public.field_chat_messages
      where team_id=v_link.team_id and event_id=v_link.event_id and room_id=p_room_id and sequence>p_after
      order by sequence asc limit 50
    ) m;
  else
    select coalesce(jsonb_agg(private.customer_portal_chat_message_json(m,v_link.customer_id) order by m.sequence),'[]'::jsonb)
    into v_messages from (
      select * from public.field_chat_messages
      where team_id=v_link.team_id and event_id=v_link.event_id and room_id=p_room_id
        and (p_before is null or sequence<p_before)
      order by sequence desc limit 50
    ) m;
  end if;
  return v_messages;
end $$;

create function public.customer_portal_send_chat_message(
  p_token text,p_operation_id uuid,p_room_id uuid,p_body text
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_link private.customer_portal_links:=private.customer_portal_resolve_locked(p_token);
  v_customer_name text;
  v_author_name text;
  v_body text;
  v_hash text;
  v_existing public.field_chat_messages%rowtype;
begin
  if exists(select from public.events where (team_id,id)=(v_link.team_id,v_link.event_id) and status in ('closed','archived')) then
    raise exception 'This activity is closed.' using errcode='23514';
  end if;
  if p_room_id is null or not exists(
    select 1 from private.customer_portal_chat_permissions cp
    join private.field_chat_rooms r on (r.team_id,r.event_id,r.id)=(cp.team_id,cp.event_id,cp.room_id)
    where (cp.team_id,cp.event_id,cp.link_id,cp.room_id)=(v_link.team_id,v_link.event_id,v_link.id,p_room_id)
      and cp.permission='write'
      and private.customer_portal_chat_room_active(r)
  ) then
    raise exception 'Chat write access is unavailable for this room.' using errcode='42501';
  end if;
  select display_name into strict v_customer_name from private.demand_customers
    where (team_id,id)=(v_link.team_id,v_link.customer_id);
  v_author_name:=private.customer_portal_valid_customer_name(v_customer_name);
  if v_author_name is null then
    raise exception 'A customer display name is required before sending chat messages.' using errcode='23514';
  end if;
  if p_operation_id is null or p_body is null
    or p_body collate "C" ~ U&'[\0001-\0008\000B\000C\000E-\001F\007F-\009F]' then
    raise exception 'Provide a valid chat message.' using errcode='22023';
  end if;
  v_body:=nullif(private.task_entry_customer_name(p_body),'');
  if v_body is null or length(v_body)>2000 then
    raise exception 'Provide a valid chat message.' using errcode='22023';
  end if;
  v_hash:=private.customer_portal_payload_hash(jsonb_build_array('customer_portal_chat',p_room_id,v_body));
  select * into v_existing from public.field_chat_messages m
    where (m.team_id,m.event_id,m.id)=(v_link.team_id,v_link.event_id,p_operation_id);
  if found then
    if v_existing.author_kind<>'customer_portal'
      or v_existing.portal_link_id is distinct from v_link.id
      or v_existing.portal_customer_id is distinct from v_link.customer_id
      or v_existing.room_id is distinct from p_room_id
      or v_existing.payload_hash is distinct from v_hash then
      raise exception 'The chat operation is already used.' using errcode='23505';
    end if;
    return private.customer_portal_chat_message_json(v_existing,v_link.customer_id);
  end if;
  insert into public.field_chat_messages (
    team_id,event_id,room_id,id,author_id,author_name,kind,body,
    task_id,task_label,image_paths,mention_labels,mention_venue_id,
    payload_hash,booth_reference,location_mark,
    author_kind,portal_link_id,portal_customer_id
  ) values (
    v_link.team_id,v_link.event_id,p_room_id,p_operation_id,null,v_author_name,'message',v_body,
    null,null,'{}','{}',null,
    v_hash,false,false,
    'customer_portal',v_link.id,v_link.customer_id
  ) returning * into v_existing;
  perform private.customer_portal_audit(v_link,'chat_message_sent',null,
    jsonb_build_object('roomId',p_room_id,'messageId',v_existing.id));
  update private.customer_portal_links set last_edited_at=clock_timestamp() where id=v_link.id;
  return private.customer_portal_chat_message_json(v_existing,v_link.customer_id);
end $$;

-- 10. Strict Function ACLs
revoke all on function
  private.clear_portal_chat_permissions_on_day_delete(),
  private.customer_portal_effective_allow_realtime_import(private.customer_portal_links),
  private.customer_portal_effective_cutoff_locked(private.customer_portal_links),
  private.customer_portal_link_write_lock_reason(private.customer_portal_links),
  private.customer_portal_task_lock_reason(private.customer_portal_links,public.booth_tasks,date),
  private.customer_portal_chat_room_active(private.field_chat_rooms),
  private.customer_portal_resolve_locked(text),
  private.customer_portal_valid_customer_name(text),
  private.customer_portal_plain_chat_body(text),
  private.customer_portal_chat_message_json(public.field_chat_messages,uuid)
  from public, anon, authenticated, service_role;

revoke all on function
  private.set_customer_portal_link_controls(uuid,uuid,uuid,uuid,integer,text,boolean,boolean),
  public.set_customer_portal_link_controls(uuid,uuid,uuid,uuid,integer,text,boolean,boolean),
  private.set_customer_portal_chat_permissions(uuid,uuid,uuid,uuid,integer,jsonb),
  public.set_customer_portal_chat_permissions(uuid,uuid,uuid,uuid,integer,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function
  private.set_customer_portal_link_controls(uuid,uuid,uuid,uuid,integer,text,boolean,boolean),
  public.set_customer_portal_link_controls(uuid,uuid,uuid,uuid,integer,text,boolean,boolean),
  private.set_customer_portal_chat_permissions(uuid,uuid,uuid,uuid,integer,jsonb),
  public.set_customer_portal_chat_permissions(uuid,uuid,uuid,uuid,integer,jsonb)
  to authenticated;

revoke all on function
  public.customer_portal_list_chat_messages(text,uuid,bigint,bigint),
  public.customer_portal_send_chat_message(text,uuid,uuid,text)
  from public, anon, authenticated, service_role;
grant execute on function
  public.customer_portal_list_chat_messages(text,uuid,bigint,bigint),
  public.customer_portal_send_chat_message(text,uuid,uuid,text)
  to anon, authenticated;

notify pgrst, 'reload schema';
commit;
