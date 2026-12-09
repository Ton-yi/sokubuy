begin;

-- A scoped detach reuses the event mutex and the transaction-local guard used by
-- event deletion. No client can insert a guard row. Every cleanup below is limited
-- to objects selected in this event, before taking down the published snapshot.
drop function public.detach_activity_map_location(uuid,uuid,text,uuid,uuid);
drop function private.detach_activity_map_location(uuid,uuid,text,uuid,uuid);

create function private.detach_activity_map_location(
  p_team_id uuid, p_event_id uuid, p_kind text, p_location_id uuid, p_operation_id uuid,
  p_confirm_cascade boolean default false, p_expected_task_count integer default null
) returns jsonb language plpgsql volatile security definer set search_path='' as $detach$
declare
  actor uuid;
  payload jsonb := jsonb_build_object('eventId',p_event_id,'kind',p_kind,'locationId',p_location_id);
  result jsonb;
  venue uuid;
  halls uuid[];
  maps uuid[];
  booths uuid[];
  groups_ uuid[];
  tasks uuid[];
  requests uuid[];
  demands uuid[];
  receipts uuid[];
  rooms uuid[];
  messages uuid[];
  active_count integer;
  rev bigint;
  cmd constant text := 'detach_activity_map_location';
begin
  if p_event_id is null or p_location_id is null or p_kind is null or p_kind not in ('venue','hall')
     or p_confirm_cascade is null or p_expected_task_count < 0 then
    raise exception 'Invalid activity location removal.' using errcode='22023';
  end if;
  actor := private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  -- Keep the original payload for legacy five-argument requests and their receipts.
  if p_confirm_cascade or p_expected_task_count is not null then
    payload := payload || jsonb_build_object('confirmCascade',p_confirm_cascade,'expectedTaskCount',p_expected_task_count);
  end if;
  result := private.map_asset_replay(p_team_id,p_operation_id,actor,cmd,payload);
  if result is not null then return result; end if;

  if p_kind='hall' then
    select h.venue_id into venue from public.halls h where (h.team_id,h.id)=(p_team_id,p_location_id);
    halls := array[p_location_id];
  else
    select v.id into venue from public.venues v where (v.team_id,v.id)=(p_team_id,p_location_id);
    halls := array(select h.id from public.halls h where (h.team_id,h.venue_id)=(p_team_id,venue));
  end if;
  if venue is null then raise exception 'The activity location is unavailable.' using errcode='23503'; end if;
  maps := array(select id from public.event_maps where team_id=p_team_id and event_id=p_event_id and hall_id=any(halls));
  booths := array(select id from public.event_booths where team_id=p_team_id and event_id=p_event_id and event_map_id=any(maps));
  groups_ := booths || array(select id from private.task_joined_booths where team_id=p_team_id and event_id=p_event_id and event_map_id=any(maps));
  tasks := array(select id from public.booth_tasks where team_id=p_team_id and event_id=p_event_id
                 and (field_location_hall_id=any(halls) or event_booth_id=any(booths) or field_joined_booth_id=any(groups_)));
  requests := array(select id from public.source_requests where team_id=p_team_id and event_id=p_event_id
                    and (event_booth_id=any(booths) or id in (select source_request_id from public.booth_tasks where id=any(tasks))));
  demands := array(select distinct customer_demand_id from public.source_requests
                   where id=any(requests) and customer_demand_id is not null);
  receipts := array(select id from private.field_booth_purchase_receipts where team_id=p_team_id and event_id=p_event_id
                    and (hall_id=any(halls) or booth_group_id=any(groups_) or id in
                      (select m.receipt_id from private.field_booth_purchase_members m where m.task_id=any(tasks))));
  select count(*) into active_count from public.booth_tasks where id=any(tasks) and archived_at is null;
  result := jsonb_build_object('teamId',p_team_id,'eventId',p_event_id,'kind',p_kind,'locationId',p_location_id,
                               'removed',false,'activeTaskCount',active_count);
  -- Include archived tasks, standalone booth expenses, and immutable snapshots from before a day transfer.
  if exists(select from public.settlement_lines l join public.settlement_versions v
              on (v.team_id,v.event_id,v.id)=(l.team_id,l.event_id,l.settlement_version_id)
            where (l.team_id,l.event_id)=(p_team_id,p_event_id) and l.source_request_id=any(requests) and v.status='finalized')
     or exists(select from public.booth_tasks t where t.id=any(tasks)
               and private.field_settlement_day_frozen(p_team_id,p_event_id,coalesce(t.field_location_day,private.event_booth_day(p_team_id,p_event_id,t.event_booth_id))))
     or exists(select from private.field_booth_purchase_receipts r where r.id=any(receipts)
               and private.field_settlement_day_frozen(p_team_id,p_event_id,r.event_day))
     or exists(select from private.field_settlement_versions v cross join lateral jsonb_array_elements(v.lines) l
               where (v.team_id,v.event_id)=(p_team_id,p_event_id) and l->>'taskId'=any(tasks::text[]))
     or exists(select from private.field_settlement_proposals p where (p.team_id,p.event_id)=(p_team_id,p_event_id)
               and (p.task_id=any(tasks) or p.demand_task_id=any(tasks) or p.expense_receipt_id=any(receipts)
                 or p.unallocated_item_id in (select id from private.field_booth_unallocated_items where receipt_id=any(receipts)))) then
    return result || jsonb_build_object('reason','settled_tasks');
  end if;
  -- Moving a task changes its field location, not the immutable request's
  -- source booth. Detaching that source would destroy a surviving hall's work.
  -- Likewise do not split a receipt shared by another task or a booth expense.
  if exists(select from private.field_task_locations l where (l.team_id,l.event_id)=(p_team_id,p_event_id)
            and l.task_id=any(tasks) and l.archived_at is null and not (l.hall_id=any(halls)))
     or exists(select from private.field_booth_purchase_members m where m.receipt_id=any(receipts) and not (m.task_id=any(tasks)))
     or exists(select from private.field_booth_purchase_receipts r where r.id=any(receipts)
               and not coalesce(r.hall_id=any(halls) or r.booth_group_id=any(groups_),false)
               and (r.has_booth_expense or exists(select from private.field_booth_unallocated_items u where u.receipt_id=r.id)))
     or exists(select from private.customer_demands d join public.source_requests s
               on (s.team_id,s.event_id,s.customer_demand_id)=(d.team_id,d.event_id,d.id)
               where (d.team_id,d.event_id)=(p_team_id,p_event_id) and d.event_booth_id=any(booths) and not (s.id=any(requests))) then
    return result || jsonb_build_object('reason','relocated_tasks');
  end if;
  if active_count>0 and (not p_confirm_cascade or (p_expected_task_count is not null and p_expected_task_count<>active_count)) then
    return result || jsonb_build_object('reason','active_tasks');
  end if;

  -- A venue room can serve other halls. Only tear it down when its venue loses
  -- the last activity hall (or is itself explicitly detached).
  if p_kind='venue' or (
    (cardinality(maps)>0 or exists(select from private.event_map_halls c where (c.team_id,c.event_id)=(p_team_id,p_event_id) and c.hall_id=any(halls))
     or exists(select from private.map_drafts d where (d.team_id,d.event_id)=(p_team_id,p_event_id) and d.hall_id=any(halls) and d.archived_at is null))
    and not exists(select from public.halls h where (h.team_id,h.venue_id)=(p_team_id,venue) and h.id<>p_location_id and
        (exists(select from private.event_map_halls c where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,h.id))
         or exists(select from public.event_maps m where (m.team_id,m.event_id,m.hall_id)=(p_team_id,p_event_id,h.id))
         or exists(select from private.map_drafts d where (d.team_id,d.event_id,d.hall_id)=(p_team_id,p_event_id,h.id) and d.archived_at is null)))) then
    rooms := array(select id from private.field_chat_rooms where team_id=p_team_id and event_id=p_event_id and venue_id=venue and kind='venue');
  end if;
  messages := array(select id from public.field_chat_messages where (team_id,event_id)=(p_team_id,p_event_id)
                    and (room_id=any(rooms) or task_id=any(tasks)));
  insert into private.event_purge_locks(team_id,event_id) values(p_team_id,p_event_id);

  delete from private.field_booth_expense_reviews where receipt_id=any(receipts);
  delete from private.field_booth_purchase_members where receipt_id=any(receipts) or task_id=any(tasks);
  delete from private.field_booth_purchase_receipts where team_id=p_team_id and event_id=p_event_id and id=any(receipts);
  delete from private.field_reconciliation_entries where team_id=p_team_id and event_id=p_event_id and task_id=any(tasks);
  delete from public.settlement_lines where team_id=p_team_id and event_id=p_event_id and source_request_id=any(requests);
  delete from public.purchase_records where team_id=p_team_id and event_id=p_event_id and task_id=any(tasks);

  delete from private.field_push_deliveries where team_id=p_team_id and event_id=p_event_id and
    (subject_id=any(messages) or subject_id=any(tasks) or subject_id in
      (select id from public.field_task_notifications where team_id=p_team_id and event_id=p_event_id and task_id=any(tasks))
     or subject_id in (select id from public.field_booth_deferrals where team_id=p_team_id and event_id=p_event_id
                       and (map_id=any(maps) or hall_id=any(halls) or booth_id=any(groups_))));
  delete from public.field_task_notifications where team_id=p_team_id and event_id=p_event_id and task_id=any(tasks);
  delete from private.field_task_comment_history where team_id=p_team_id and event_id=p_event_id and comment_id in
    (select id from public.field_task_comments where team_id=p_team_id and event_id=p_event_id and task_id=any(tasks));
  delete from public.field_task_comments where team_id=p_team_id and event_id=p_event_id and task_id=any(tasks);
  delete from private.field_task_assignments where team_id=p_team_id and event_id=p_event_id and task_id=any(tasks);
  delete from private.field_deferral_outcomes where team_id=p_team_id and event_id=p_event_id and task_id=any(tasks);
  delete from public.field_deferrals where team_id=p_team_id and event_id=p_event_id and task_id=any(tasks);
  delete from public.field_booth_deferrals where team_id=p_team_id and event_id=p_event_id
    and (map_id=any(maps) or hall_id=any(halls) or booth_id=any(groups_));
  delete from public.field_location_marks where team_id=p_team_id and event_id=p_event_id and (map_id=any(maps) or hall_id=any(halls) or message_id=any(messages));
  delete from private.field_chat_hall_mentions where team_id=p_team_id and event_id=p_event_id and (message_id=any(messages) or hall_id=any(halls));
  delete from private.field_chat_mentions where team_id=p_team_id and event_id=p_event_id and message_id=any(messages);
  delete from public.field_chat_messages where team_id=p_team_id and event_id=p_event_id and id=any(messages);
  delete from private.field_chat_rooms where team_id=p_team_id and event_id=p_event_id and id=any(rooms);
  delete from private.field_presence where team_id=p_team_id and event_id=p_event_id
    and (hall_id=any(halls) or (p_kind='venue' and venue_id=venue));
  delete from private.field_booth_product_edits where team_id=p_team_id and event_id=p_event_id and booth_id=any(groups_);
  delete from private.field_route_migration_items where team_id=p_team_id and event_id=p_event_id and route_id in
    (select id from public.field_routes where team_id=p_team_id and event_id=p_event_id and event_map_id=any(maps));

  update private.customer_portal_demand_uploads set deleted_at=coalesce(deleted_at,now())
    where team_id=p_team_id and event_id=p_event_id and (target_task_id=any(tasks) or target_booth_id=any(booths) or target_joined_booth_id=any(groups_));
  delete from private.task_booth_request_edits where team_id=p_team_id and event_id=p_event_id and source_request_id=any(requests);
  delete from public.booth_tasks where team_id=p_team_id and event_id=p_event_id and id=any(tasks);
  delete from public.source_requests where team_id=p_team_id and event_id=p_event_id and id=any(requests);
  delete from private.customer_demands d where (d.team_id,d.event_id)=(p_team_id,p_event_id)
    and (d.event_booth_id=any(booths) or d.id=any(demands))
    and not exists(select from public.source_requests s where (s.team_id,s.event_id,s.customer_demand_id)=(d.team_id,d.event_id,d.id));
  delete from private.activity_booth_catalog_exclusions where team_id=p_team_id and event_id=p_event_id and event_booth_id=any(booths);
  delete from private.activity_booth_circles where team_id=p_team_id and event_id=p_event_id and event_booth_id=any(booths);
  delete from private.booth_task_notes where team_id=p_team_id and event_id=p_event_id and event_booth_id=any(booths);
  delete from private.demand_joined_booth_customer_notes where team_id=p_team_id and event_id=p_event_id and event_booth_id=any(booths);
  delete from private.demand_joined_booth_details where team_id=p_team_id and event_id=p_event_id and event_booth_id=any(booths);
  delete from private.demand_joined_order_note_images where team_id=p_team_id and event_id=p_event_id and event_booth_id=any(booths);
  delete from private.demand_booth_customer_notes where team_id=p_team_id and event_id=p_event_id and event_booth_id=any(booths);
  delete from private.demand_booth_details where team_id=p_team_id and event_id=p_event_id and event_booth_id=any(booths);
  delete from private.demand_order_note_images where team_id=p_team_id and event_id=p_event_id and booth_id=any(booths);
  delete from private.task_joined_booths where team_id=p_team_id and event_id=p_event_id and event_map_id=any(maps);
  delete from public.event_booths where team_id=p_team_id and event_id=p_event_id and event_map_id=any(maps);
  delete from private.event_map_replacements where team_id=p_team_id and event_id=p_event_id and map_id=any(maps);
  delete from public.event_maps where team_id=p_team_id and event_id=p_event_id and id=any(maps);

  if p_kind='hall' then
    -- Preserve an implicit venue selection when removing its last legacy hall.
    insert into private.activity_map_venues(team_id,event_id,venue_id,attached_by)
      select p_team_id,p_event_id,venue,actor from public.venues v where (v.team_id,v.id)=(p_team_id,venue)
        and v.archived_at is null and exists(select from private.event_map_halls c
          where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,p_location_id)) on conflict do nothing;
  end if;
  update private.map_drafts d set archived_at=now() where (d.team_id,d.event_id)=(p_team_id,p_event_id)
    and d.archived_at is null and (d.hall_id=any(halls) or d.id in
      (select c.draft_id from private.event_map_halls c where (c.team_id,c.event_id)=(p_team_id,p_event_id) and c.hall_id=any(halls)));
  delete from private.event_map_halls where team_id=p_team_id and event_id=p_event_id and hall_id=any(halls);
  -- Remove only the event's pin to these template revisions. The shared
  -- template, its history and its image remain available from the catalogue.
  update private.activity_map_templates p set removed_at=now() from private.map_draft_versions v
    where (p.team_id,p.event_id)=(p_team_id,p_event_id) and p.removed_at is null
      and (v.team_id,v.draft_id,v.revision)=(p.team_id,p.template_id,p.template_revision) and v.hall_id=any(halls)
      and not exists(select from private.event_map_halls c where (c.team_id,c.event_id,c.applied_template_id,c.applied_template_revision)
        =(p.team_id,p.event_id,p.template_id,p.template_revision));
  delete from public.template_versions v using public.map_templates t
    where (t.team_id,t.event_id)=(p_team_id,p_event_id) and t.hall_id=any(halls)
      and (v.team_id,v.template_id)=(t.team_id,t.id)
      and not exists(select from public.event_maps m where m.template_version_id=v.id)
      and not exists(select from private.event_map_replacements r where r.previous_version_id=v.id or r.replacement_version_id=v.id);
  delete from public.map_templates t where (t.team_id,t.event_id)=(p_team_id,p_event_id) and t.hall_id=any(halls)
      and not exists(select from public.template_versions v where v.template_id=t.id);
  if p_kind='venue' then
    delete from private.activity_map_venues where team_id=p_team_id and event_id=p_event_id and venue_id=venue;
  end if;
  delete from private.event_purge_locks where team_id=p_team_id and event_id=p_event_id and transaction_id=txid_current();

  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(p_team_id,p_event_id,p_operation_id,cmd,
      jsonb_build_array(jsonb_build_object('entity','activity_map_location','entityId',p_location_id,'kind',p_kind,'action','remove')))
    returning revision into rev;
  result := result || jsonb_build_object('removed',true,'revision',rev::text);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,actor,cmd,encode(sha256(convert_to(payload::text,'UTF8')),'hex'),'accepted',rev,result);
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,event_id,payload,result)
    values(p_team_id,p_operation_id,actor,cmd,p_event_id,payload,result);
  return result;
end;
$detach$;

create function public.detach_activity_map_location(
  p_team_id uuid, p_event_id uuid, p_kind text, p_location_id uuid, p_operation_id uuid,
  p_confirm_cascade boolean default false, p_expected_task_count integer default null
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.detach_activity_map_location(p_team_id,p_event_id,p_kind,p_location_id,p_operation_id,p_confirm_cascade,p_expected_task_count);
$$;

revoke all on function private.detach_activity_map_location(uuid,uuid,text,uuid,uuid,boolean,integer),
  public.detach_activity_map_location(uuid,uuid,text,uuid,uuid,boolean,integer) from public,anon,authenticated,service_role;
grant execute on function private.detach_activity_map_location(uuid,uuid,text,uuid,uuid,boolean,integer),
  public.detach_activity_map_location(uuid,uuid,text,uuid,uuid,boolean,integer) to authenticated;

-- Overlay the display name in the catalogue; published and draft version metadata stays immutable.
create table private.hall_map_background_names (
  team_id uuid not null,
  hall_id uuid not null,
  image_hash text not null check (image_hash ~ '^[0-9a-f]{64}$'),
  name text not null check (char_length(name) between 1 and 200 and name !~ '[[:cntrl:]]'),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  primary key(team_id,hall_id,image_hash),
  foreign key(team_id,hall_id) references public.halls(team_id,id) on delete cascade
);
alter table private.hall_map_background_names enable row level security;
revoke all on private.hall_map_background_names from public, anon, authenticated, service_role;

create or replace function private.list_hall_map_backgrounds(p_team_id uuid,p_hall_id uuid)
returns table(image_hash text,image_path text,background jsonb,saved_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.member_actor();
  if not private.map_asset_capability(p_team_id,null,'read') or not exists(
    select 1 from public.halls h where (h.team_id,h.id)=(p_team_id,p_hall_id) and h.archived_at is null
  ) then
    raise exception 'The hall background library is unavailable.' using errcode='42501';
  end if;
  return query
    select distinct on (v.image_hash) v.image_hash,v.image_path,
      case when n.name is null then v.file->'background'
        else jsonb_set(v.file->'background','{name}',to_jsonb(n.name)) end, v.saved_at
      from private.map_draft_versions v
      join private.map_drafts d on (d.team_id,d.id)=(v.team_id,v.draft_id)
      join private.media_storage_objects o on o.bucket_id='stallrun-map-drafts' and o.name=v.image_path
      left join private.hall_map_background_names n
        on (n.team_id,n.hall_id,n.image_hash)=(v.team_id,v.hall_id,v.image_hash)
      where (v.team_id,v.hall_id)=(p_team_id,p_hall_id) and d.event_id is null
        and v.image_hash is not null and v.file ? 'background'
        and private.map_asset_image_matches(v.image_path,p_team_id,null,v.image_hash)
        and o.archived_at is null and not coalesce(o.is_delete_marker,false)
        and o.metadata->>'mimetype' in ('image/png','image/jpeg','image/webp')
        and case when jsonb_typeof(o.metadata->'size')='number' then (o.metadata->>'size')::numeric between 1 and 20971520 else false end
        and not exists(select 1 from private.hall_map_background_removals r
          where (r.team_id,r.hall_id,r.image_hash)=(v.team_id,v.hall_id,v.image_hash))
      order by v.image_hash,v.saved_at desc,v.draft_id,v.revision desc;
end;
$$;

create function private.rename_hall_map_background(p_team_id uuid,p_hall_id uuid,p_image_hash text,p_name text,p_operation_id uuid)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid := private.lock_map_asset_scope(p_team_id,null,'catalogue');
  -- Non-control whitespace trimmed by JavaScript String.trim(), including full-width space.
  new_name text := btrim(p_name,U&' \00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF');
  payload jsonb := jsonb_build_object('hallId',p_hall_id,'imageHash',p_image_hash,'name',new_name);
  receipt jsonb;
begin
  if p_hall_id is null or p_image_hash is null or p_image_hash !~ '^[0-9a-f]{64}$'
    or new_name is null or char_length(new_name) not between 1 and 200
    or p_name ~ '[[:cntrl:]]' or p_name ~ U&'[\007F-\009F]' then
    raise exception 'Invalid hall, image or background name.' using errcode='22023';
  end if;
  receipt := private.map_asset_replay(p_team_id,p_operation_id,actor,'rename_hall_map_background',payload);
  if receipt is not null then return receipt; end if;
  perform 1 from public.halls h where (h.team_id,h.id)=(p_team_id,p_hall_id) and h.archived_at is null for update;
  if not found then raise exception 'The team hall is unavailable.' using errcode='42501'; end if;
  if not exists(select 1 from private.list_hall_map_backgrounds(p_team_id,p_hall_id) b where b.image_hash=p_image_hash) then
    raise exception 'The hall background is no longer available.' using errcode='23503';
  end if;
  insert into private.hall_map_background_names(team_id,hall_id,image_hash,name,updated_by)
    values(p_team_id,p_hall_id,p_image_hash,new_name,actor)
    on conflict(team_id,hall_id,image_hash) do update set name=excluded.name,updated_by=excluded.updated_by,updated_at=clock_timestamp();
  receipt := payload || jsonb_build_object('teamId',p_team_id);
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,payload,result)
    values(p_team_id,p_operation_id,actor,'rename_hall_map_background',payload,receipt);
  return receipt;
end;
$$;

create function public.rename_hall_map_background(p_team_id uuid,p_hall_id uuid,p_image_hash text,p_name text,p_operation_id uuid)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.rename_hall_map_background(p_team_id,p_hall_id,p_image_hash,p_name,p_operation_id);
$$;
revoke all on function private.rename_hall_map_background(uuid,uuid,text,text,uuid),public.rename_hall_map_background(uuid,uuid,text,text,uuid)
  from public,anon,authenticated,service_role;
grant execute on function private.rename_hall_map_background(uuid,uuid,text,text,uuid),public.rename_hall_map_background(uuid,uuid,text,text,uuid)
  to authenticated;

notify pgrst, 'reload schema';
commit;
