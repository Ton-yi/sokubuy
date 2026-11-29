-- Event-scoped tag changes. The original import, customer dictionary and settlement snapshots stay intact.
begin;

-- Imported pictures remain keyed by their original request. Remember the owner of the
-- accompanying booth note separately from later single-item customer edits.
alter table private.task_booth_request_edits add column imported_note_customer_id uuid,
  add foreign key (team_id,imported_note_customer_id) references private.demand_customers(team_id,id);

create or replace function private.list_demand_tasks(p_team_id uuid,p_event_id uuid,p_after uuid)
returns setof jsonb language sql stable security definer set search_path='' as $$
  select row.value || jsonb_build_object('boothCustomerNote',note.text,
      'orderNoteImages',private.field_demand_image_projection('[]',t.field_order_note_images))
    || jsonb_strip_nulls(jsonb_build_object('orderNoteCustomerId',
      case when edit.source_request_id is null then r.customer_id else edit.customer_id end))
    || case when owner.id is not null and (note.text is not null or coalesce(ji.images,i.images) is not null) then
      jsonb_build_object('importedOrderNote',jsonb_build_object('customerId',owner.id,'customerName',owner.display_name,
        'text',coalesce(note.text,''),'images',case when private.can_operate_event_day(p_team_id,p_event_id,
          private.member_actor(),private.event_booth_day(p_team_id,p_event_id,r.event_booth_id))
          then coalesce(ji.images,i.images,'[]') else '[]'::jsonb end)) else '{}'::jsonb end
  from private.list_demand_tasks_before_order_notes(p_team_id,p_event_id,p_after) with ordinality row(value,position)
  join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,(row.value->>'taskId')::uuid)
  join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
  left join private.task_booth_request_edits edit on (edit.team_id,edit.event_id,edit.source_request_id)=(r.team_id,r.event_id,r.id)
  left join private.demand_customers owner on (owner.team_id,owner.id)=(r.team_id,coalesce(edit.imported_note_customer_id,r.customer_id))
  left join private.demand_booth_customer_notes n on r.joined_booth_id is null
    and (n.team_id,n.event_id,n.event_booth_id,n.customer_id)=(r.team_id,r.event_id,r.event_booth_id,edit.imported_note_customer_id)
  left join private.demand_joined_booth_customer_notes jn on (jn.team_id,jn.event_id,jn.joined_booth_id,jn.customer_id)
    =(r.team_id,r.event_id,r.joined_booth_id,edit.imported_note_customer_id)
  cross join lateral (select case when edit.imported_note_customer_id is null then row.value->>'boothCustomerNote'
    else coalesce(jn.note,n.note) end as text) note
  left join private.demand_order_note_images i on r.joined_booth_id is null
    and (i.team_id,i.event_id,i.booth_id,i.customer_id)=(r.team_id,r.event_id,r.event_booth_id,r.customer_id)
  left join private.demand_joined_order_note_images ji on (ji.team_id,ji.event_id,ji.joined_booth_id,ji.customer_id)
    =(r.team_id,r.event_id,r.joined_booth_id,r.customer_id)
  order by row.position;
$$;

-- These append-only records may follow their own reassigned link. Every other
-- column (including future columns), ordinary updates and deletes remain guarded.
create function private.guard_portal_customer_reassignment() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
  before_row jsonb := to_jsonb(old);
  after_row jsonb := to_jsonb(new);
begin
  if tg_op='UPDATE' and (after_row - tg_argv[0])=(before_row - tg_argv[0])
    and (after_row -> tg_argv[0]) is distinct from (before_row -> tg_argv[0])
    and exists(select from private.customer_portal_links l where (l.team_id,l.event_id,l.id,l.customer_id)=
      (old.team_id,old.event_id,(after_row ->> tg_argv[1])::uuid,(after_row ->> tg_argv[0])::uuid)) then
    return new;
  end if;
  raise exception '% is append-only / immutable',tg_table_name using errcode='23514';
end $$;
revoke all on function private.guard_portal_customer_reassignment() from public,anon,authenticated,service_role;
create or replace trigger customer_portal_events_immutable before update or delete on private.customer_portal_events
  for each row execute function private.guard_portal_customer_reassignment('customer_id','link_id');
create or replace trigger field_chat_messages_immutable before update or delete on public.field_chat_messages
  for each row execute function private.guard_portal_customer_reassignment('portal_customer_id','portal_link_id');

-- Called only after the manager RPC has authorized and locked this event.
create function private.event_customer_rename_plan(p_team_id uuid,p_event_id uuid,p_source_customer_id uuid,p_target_name text)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  v_name text := private.customer_portal_valid_customer_name(p_target_name);
  v_source record;
  v_target record;
  v_candidate record;
  v_checked_at timestamptz := clock_timestamp(); -- Evaluated after acquiring the event lock.
  v_mode text;
  v_plan jsonb;
begin
  if v_name is null or length(v_name)>200 then
    raise exception '请输入有效的客户名（1–200 字）。' using errcode='22023';
  end if;
  if exists(select from public.events where (team_id,id)=(p_team_id,p_event_id) and status in ('closed','archived')) then
    raise exception '活动已关闭或归档，无法修改或合并客户' using errcode='23514';
  end if;
  if exists(select from public.settlement_versions where (team_id,event_id,status)=(p_team_id,p_event_id,'finalized')) then
    raise exception '活动已最终结算，无法修改或合并客户' using errcode='23514';
  end if;
  select null::uuid id,v_name display_name,0 tasks,null::uuid open_id,null::uuid usable_id into v_target;
  v_source:=v_target;
  for v_candidate in
    with counts as (
      select q.customer_id id,count(*)::integer tasks
      from public.booth_tasks t join private.task_booth_effective_requests q
        on (q.team_id,q.event_id,q.id)=(t.team_id,t.event_id,t.source_request_id)
      where (t.team_id,t.event_id)=(p_team_id,p_event_id) and t.archived_at is null group by q.customer_id
    ), links as (
      select customer_id,(array_agg(id) filter (where revoked_at is null))[1] open_id,
        (array_agg(id) filter (where revoked_at is null and (expires_at is null or expires_at>v_checked_at)))[1] usable_id
      from private.customer_portal_links where (team_id,event_id)=(p_team_id,p_event_id) group by customer_id
    )
    select c.id,c.display_name,coalesce(n.tasks,0) tasks,l.open_id,l.usable_id
    from private.demand_customers c left join counts n on n.id=c.id left join links l on l.customer_id=c.id
    where c.team_id=p_team_id and (n.id is not null or l.customer_id is not null)
      and (c.id=p_source_customer_id or private.task_entry_customer_name(c.display_name)=v_name)
      and not private.customer_portal_is_temporary_customer(p_team_id,c.id,c.source_system)
    order by (c.id=p_source_customer_id) desc, (c.source_system='stallrun.task-entry') desc,c.id
  loop
    if v_candidate.id=p_source_customer_id then v_source:=v_candidate; end if;
    if private.task_entry_customer_name(v_candidate.display_name)=v_name then
      if v_target.id is null then v_target:=v_candidate;
      elsif v_target.id<>p_source_customer_id then
        raise exception '本活动有多个同名客户，请先为其中一位改名。' using errcode='22023';
      end if;
    end if;
  end loop;
  if v_source.id is null then raise exception '本活动中找不到该客户。' using errcode='42501'; end if;
  v_mode:=case when v_target.id=v_source.id then 'noop' when v_target.id is null then 'rename' else 'merge' end;
  -- Use the task's current location, including day overrides and undated maps.
  -- Imported notes can still belong to the source after an individual item was reassigned.
  if exists(
    select from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    left join private.task_booth_request_edits e on (e.team_id,e.event_id,e.source_request_id)=(r.team_id,r.event_id,r.id)
    where (t.team_id,t.event_id)=(p_team_id,p_event_id) and t.archived_at is null
      and (coalesce(e.customer_id,r.customer_id)=p_source_customer_id
        or coalesce(e.imported_note_customer_id,r.customer_id)=p_source_customer_id
        or (v_mode='merge' and coalesce(e.imported_note_customer_id,r.customer_id)=v_target.id and (
          exists(select from private.demand_booth_customer_notes n where r.joined_booth_id is null
            and (n.team_id,n.event_id,n.event_booth_id,n.customer_id)=(r.team_id,r.event_id,r.event_booth_id,p_source_customer_id))
          or exists(select from private.demand_joined_booth_customer_notes n where
            (n.team_id,n.event_id,n.joined_booth_id,n.customer_id)=(r.team_id,r.event_id,r.joined_booth_id,p_source_customer_id)))))
      and private.field_settlement_day_frozen(p_team_id,p_event_id,private.field_task_day(p_team_id,p_event_id,t.id))
  ) then
    raise exception '涉及的活动日已正式结算，无法修改或合并客户' using errcode='23514';
  end if;
  v_plan:=jsonb_build_object('mode',v_mode,'sourceCustomerId',v_source.id,'targetCustomerId',v_target.id,
    'targetName',v_target.display_name,'sourceTaskCount',v_source.tasks,'targetTaskCount',v_target.tasks,
    'linkAction',case when v_mode='noop' then 'none'
      when v_source.usable_id is null then case when v_target.usable_id is null then 'unavailable' else 'keep' end
      when v_target.usable_id is not null then 'revoke'
      when v_target.open_id is not null then 'replace_expired' else 'transfer' end);
  return v_plan || jsonb_build_object('previewKey',private.customer_portal_payload_hash(
    jsonb_build_array(p_team_id,p_event_id,v_plan,v_source.open_id,v_target.open_id,v_source.usable_id,v_target.usable_id)));
end $$;

create function private.preview_event_customer_rename_merge(p_team_id uuid,p_event_id uuid,p_source_customer_id uuid,p_target_name text)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
begin
  perform private.customer_portal_manager(p_team_id,p_event_id);
  return private.event_customer_rename_plan(p_team_id,p_event_id,p_source_customer_id,p_target_name);
end $$;

create function private.execute_event_customer_rename_merge(p_team_id uuid,p_event_id uuid,p_source_customer_id uuid,
  p_target_name text,p_operation_id uuid,p_allow_merge boolean default false,p_expected_preview_key text default null)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.customer_portal_manager(p_team_id,p_event_id);
  v_scope text:='manager:'||v_actor;
  v_command constant text:='customer_rename_merge';
  v_name text:=private.task_entry_customer_name(p_target_name);
  v_hash text:=private.customer_portal_payload_hash(jsonb_build_array(p_team_id,p_event_id,p_source_customer_id,
    v_name,coalesce(p_allow_merge,false),p_expected_preview_key));
  v_plan jsonb;
  v_result jsonb;
  v_target uuid;
  v_target_name text;
  v_audit_link private.customer_portal_links;
  v_source_link uuid;
  v_target_link uuid;
  v_tasks integer:=0;
  v_pending_receipt_ids uuid[];
  v_revision bigint;
begin
  v_result:=private.customer_portal_replay(v_scope,p_operation_id,v_command,v_hash);
  if v_result is not null then return v_result; end if;
  v_plan:=private.event_customer_rename_plan(p_team_id,p_event_id,p_source_customer_id,p_target_name);
  if v_plan->>'mode'='merge' and p_allow_merge is not true then
    raise exception 'TARGET_EXISTS_REQUIRES_MERGE_CONFIRM' using errcode='23505';
  end if;
  if p_expected_preview_key is not null and p_expected_preview_key<>v_plan->>'previewKey' then
    raise exception '客户资料已变更，请重新确认。' using errcode='40001';
  end if;
  v_target:=(v_plan->>'targetCustomerId')::uuid;
  if v_plan->>'mode'<>'noop' then
    if v_target is null then
      v_target:=private.task_booth_edit_customer(p_team_id,v_name);
      -- A field-only temporary identity cannot acquire a portal link.
      if exists(select from private.demand_customers c where c.id=v_target
        and private.customer_portal_is_temporary_customer(p_team_id,c.id,c.source_system)) then
        insert into private.demand_customers(team_id,source_system,customer_ref,display_name)
          values(p_team_id,'stallrun.task-entry',encode(sha256(convert_to(v_name,'UTF8')),'hex'),v_name)
          on conflict (team_id,source_system,customer_ref) do nothing;
        v_target:=private.task_booth_edit_customer(p_team_id,v_name);
      end if;
    end if;

    select display_name into strict v_target_name from private.demand_customers where (team_id,id)=(p_team_id,v_target);
    with moved as (
      insert into private.task_booth_request_edits(team_id,event_id,source_request_id,customer_id,
        item_name,quantity_requested,has_reference_price,reference_unit_price_minor,max_unit_price_minor,priority,note)
      select q.team_id,q.event_id,q.id,v_target,q.item_name,q.quantity_requested,q.has_reference_price,
        q.reference_unit_price_minor,q.max_unit_price_minor,q.priority,q.note
      from private.task_booth_effective_requests q join public.booth_tasks t on (t.team_id,t.event_id,t.source_request_id)=(q.team_id,q.event_id,q.id)
      where (q.team_id,q.event_id)=(p_team_id,p_event_id) and q.customer_id=p_source_customer_id and t.archived_at is null
      on conflict (team_id,event_id,source_request_id) do update set customer_id=excluded.customer_id
      returning source_request_id
    ), bumped as (
      update public.booth_tasks t set version=t.version+1,updated_at=clock_timestamp() from moved
        where (t.team_id,t.event_id,t.source_request_id)=(p_team_id,p_event_id,moved.source_request_id)
          and t.archived_at is null returning t.id
    ), pending as (
      update private.field_booth_purchase_members m set customer_id=v_target,customer_name=v_target_name
        from bumped where m.task_id=bumped.id and m.active and m.quantity is null
        returning m.receipt_id
    )
    select (select count(*) from bumped),array(select distinct receipt_id from pending)
      into v_tasks,v_pending_receipt_ids;
    -- A single-item reassignment may have separated the item buyer from the
    -- imported note owner. Only the former participates in task versioning.
    update private.task_booth_request_edits e set imported_note_customer_id=v_target
    from public.source_requests r where (e.team_id,e.event_id,e.source_request_id)=(r.team_id,r.event_id,r.id)
      and (e.team_id,e.event_id)=(p_team_id,p_event_id) and coalesce(e.imported_note_customer_id,r.customer_id)=p_source_customer_id
      and exists(select from public.booth_tasks t where (t.team_id,t.event_id,t.source_request_id)=(r.team_id,r.event_id,r.id)
        and t.archived_at is null);

    -- Keep the target note on a booth collision, otherwise transfer the complete note.
    with moved as (delete from private.demand_booth_customer_notes
      where (team_id,event_id,customer_id)=(p_team_id,p_event_id,p_source_customer_id) returning *)
    insert into private.demand_booth_customer_notes(team_id,event_id,event_booth_id,customer_id,note)
      select team_id,event_id,event_booth_id,v_target,note from moved on conflict do nothing;
    with moved as (delete from private.demand_joined_booth_customer_notes
      where (team_id,event_id,customer_id)=(p_team_id,p_event_id,p_source_customer_id) returning *)
    insert into private.demand_joined_booth_customer_notes(team_id,event_id,joined_booth_id,event_booth_id,customer_id,note)
      select team_id,event_id,joined_booth_id,event_booth_id,v_target,note from moved on conflict do nothing;

    select id into v_source_link from private.customer_portal_links where
      (team_id,event_id,customer_id)=(p_team_id,p_event_id,p_source_customer_id) and revoked_at is null;
    select id into v_target_link from private.customer_portal_links where
      (team_id,event_id,customer_id)=(p_team_id,p_event_id,v_target) and revoked_at is null;
    if v_plan->>'linkAction'='revoke' then
      insert into private.customer_portal_chat_permissions(team_id,event_id,link_id,room_id,permission,updated_by)
        select team_id,event_id,v_target_link,room_id,permission,v_actor from private.customer_portal_chat_permissions
        where (team_id,event_id,link_id)=(p_team_id,p_event_id,v_source_link) and permission in ('read','write')
        on conflict (link_id,room_id) do nothing;
      if found then
        update private.customer_portal_links set revision=revision+1,updated_at=clock_timestamp(),updated_by=v_actor
          where id=v_target_link returning * into v_audit_link;
        perform private.customer_portal_audit(v_audit_link,'chat_permissions_updated',v_actor,jsonb_build_object('operationId',p_operation_id));
      end if;
    end if;
    if v_source_link is not null and v_target_link is not null then
      -- The unique unrevoked slot must be released even when one or both links have expired.
      update private.customer_portal_links set revoked_at=clock_timestamp(),revoked_by=v_actor,token_ciphertext=null,
        revision=revision+1,updated_at=clock_timestamp(),updated_by=v_actor
        where id=case when v_plan->>'linkAction'='replace_expired' then v_target_link else v_source_link end
        returning * into v_audit_link;
      perform private.customer_portal_audit(v_audit_link,'link_revoked',v_actor,jsonb_build_object('operationId',p_operation_id));
    end if;
    update private.customer_portal_links set customer_id=v_target,revision=revision+1,updated_at=clock_timestamp(),updated_by=v_actor
      where (team_id,event_id,customer_id)=(p_team_id,p_event_id,p_source_customer_id);
    update private.customer_portal_events set customer_id=v_target
      where (team_id,event_id,customer_id)=(p_team_id,p_event_id,p_source_customer_id);
    update public.field_chat_messages set portal_customer_id=v_target
      where (team_id,event_id,portal_customer_id)=(p_team_id,p_event_id,p_source_customer_id);
    update private.customer_portal_demand_uploads set customer_id=v_target
      where (team_id,event_id,customer_id)=(p_team_id,p_event_id,p_source_customer_id);

    insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
      values(p_team_id,p_event_id,p_operation_id,v_command,jsonb_build_array(jsonb_build_object(
        'entity',v_command,'entityId',v_target,'action','upsert'))) returning revision into v_revision;
    update private.field_booth_purchase_receipts set revision=v_revision
      where (team_id,event_id)=(p_team_id,p_event_id) and id=any(v_pending_receipt_ids);
  end if;
  v_result:=v_plan || jsonb_build_object('targetCustomerId',v_target,'changedTaskCount',v_tasks,
    'targetName',(select display_name from private.demand_customers where (team_id,id)=(p_team_id,v_target)));
  if v_revision is not null then
    insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
      values(p_team_id,p_event_id,p_operation_id,v_actor,v_command,v_hash,'accepted',v_revision,v_result);
  end if;
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(v_scope,p_operation_id,v_command,v_hash,v_result);
  return v_result;
end $$;

create function public.preview_event_customer_rename_merge(p_team_id uuid,p_event_id uuid,p_source_customer_id uuid,p_target_name text)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.preview_event_customer_rename_merge($1,$2,$3,$4);
$$;
create function public.execute_event_customer_rename_merge(p_team_id uuid,p_event_id uuid,p_source_customer_id uuid,
  p_target_name text,p_operation_id uuid,p_allow_merge boolean default false,p_expected_preview_key text default null)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.execute_event_customer_rename_merge($1,$2,$3,$4,$5,$6,$7);
$$;
revoke all on function private.event_customer_rename_plan(uuid,uuid,uuid,text),
  private.preview_event_customer_rename_merge(uuid,uuid,uuid,text),public.preview_event_customer_rename_merge(uuid,uuid,uuid,text),
  private.execute_event_customer_rename_merge(uuid,uuid,uuid,text,uuid,boolean,text),
  public.execute_event_customer_rename_merge(uuid,uuid,uuid,text,uuid,boolean,text) from public,anon,authenticated,service_role;
grant execute on function private.preview_event_customer_rename_merge(uuid,uuid,uuid,text),public.preview_event_customer_rename_merge(uuid,uuid,uuid,text),
  private.execute_event_customer_rename_merge(uuid,uuid,uuid,text,uuid,boolean,text),
  public.execute_event_customer_rename_merge(uuid,uuid,uuid,text,uuid,boolean,text) to authenticated;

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

notify pgrst,'reload schema';
commit;
