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
  v_mode text;
  v_plan jsonb;
begin
  if v_name is null or length(v_name)>200 then
    raise exception '请输入有效的客户名（1–200 字）。' using errcode='22023';
  end if;
  if exists(select from public.settlement_versions where (team_id,event_id,status)=(p_team_id,p_event_id,'finalized')) then
    raise exception '活动已最终结算，无法修改或合并客户' using errcode='23514';
  end if;
  select null::uuid id,v_name display_name,0 tasks,null::uuid active_id into v_target;
  v_source:=v_target;
  for v_candidate in
    with counts as (
      select coalesce(e.customer_id,r.customer_id) id,count(t.id)::integer tasks
      from public.source_requests r
      left join private.task_booth_request_edits e on (e.team_id,e.event_id,e.source_request_id)=(r.team_id,r.event_id,r.id)
      left join public.booth_tasks t on (t.team_id,t.event_id,t.source_request_id)=(r.team_id,r.event_id,r.id)
      where (r.team_id,r.event_id)=(p_team_id,p_event_id) group by 1
    ), links as (
      select customer_id, (array_agg(id) filter (where revoked_at is null))[1] active_id
      from private.customer_portal_links where (team_id,event_id)=(p_team_id,p_event_id) group by customer_id
    )
    select c.id, c.display_name, coalesce(n.tasks,0) tasks, l.active_id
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
  v_plan:=jsonb_build_object('mode',v_mode,'sourceCustomerId',v_source.id,'targetCustomerId',v_target.id,
    'targetName',v_target.display_name,'sourceTaskCount',v_source.tasks,'targetTaskCount',v_target.tasks,
    'linkAction',case when v_mode='noop' or v_source.active_id is null then 'none'
      when v_target.active_id is null then 'transfer' else 'revoke' end);
  return v_plan || jsonb_build_object('previewKey',private.customer_portal_payload_hash(
    jsonb_build_array(p_team_id,p_event_id,v_plan,v_source.active_id,v_target.active_id)));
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
  v_source_link uuid;
  v_target_link uuid;
  v_tasks integer:=0;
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

    with moved as (
      insert into private.task_booth_request_edits(team_id,event_id,source_request_id,customer_id,
        item_name,quantity_requested,has_reference_price,reference_unit_price_minor,max_unit_price_minor,priority,note)
      select q.team_id,q.event_id,q.id,v_target,q.item_name,q.quantity_requested,q.has_reference_price,
        q.reference_unit_price_minor,q.max_unit_price_minor,q.priority,q.note
      from private.task_booth_effective_requests q join public.source_requests r on (r.team_id,r.event_id,r.id)=(q.team_id,q.event_id,q.id)
      where (q.team_id,q.event_id)=(p_team_id,p_event_id) and coalesce(q.customer_id,r.customer_id)=p_source_customer_id
      on conflict (team_id,event_id,source_request_id) do update set customer_id=excluded.customer_id
      returning source_request_id
    )
    update public.booth_tasks t set version=t.version+1,updated_at=clock_timestamp() from moved
      where (t.team_id,t.event_id,t.source_request_id)=(p_team_id,p_event_id,moved.source_request_id);
    get diagnostics v_tasks=row_count;
    -- A single-item reassignment may have separated the item buyer from the
    -- imported note owner. Only the former participates in task versioning.
    update private.task_booth_request_edits e set imported_note_customer_id=v_target
    from public.source_requests r where (e.team_id,e.event_id,e.source_request_id)=(r.team_id,r.event_id,r.id)
      and (e.team_id,e.event_id)=(p_team_id,p_event_id) and coalesce(e.imported_note_customer_id,r.customer_id)=p_source_customer_id;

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
    if v_source_link is not null and v_target_link is not null then
      insert into private.customer_portal_chat_permissions(team_id,event_id,link_id,room_id,permission,updated_by)
        select team_id,event_id,v_target_link,room_id,permission,v_actor from private.customer_portal_chat_permissions
        where (team_id,event_id,link_id)=(p_team_id,p_event_id,v_source_link) and permission in ('read','write')
        on conflict (link_id,room_id) do nothing;
      if found then update private.customer_portal_links set revision=revision+1,updated_at=clock_timestamp(),updated_by=v_actor
        where id=v_target_link; end if;
      update private.customer_portal_links set revoked_at=clock_timestamp(),revoked_by=v_actor,token_ciphertext=null where id=v_source_link;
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

notify pgrst,'reload schema';
commit;
