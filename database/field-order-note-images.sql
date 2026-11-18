-- Keep actual order-note attachments separate from catalogs, product images and purchase photos.
begin;

alter table public.booth_tasks add column field_order_note_images jsonb not null default '[]'
  check(jsonb_typeof(field_order_note_images)='array' and jsonb_array_length(field_order_note_images)<=10);
create table private.demand_order_note_images (
  team_id uuid not null, event_id uuid not null, booth_id uuid not null, customer_id uuid not null,
  images jsonb not null check(jsonb_typeof(images)='array' and jsonb_array_length(images) between 1 and 10),
  primary key(team_id,event_id,booth_id,customer_id),
  foreign key(team_id,event_id,booth_id) references public.event_booths(team_id,event_id,id),
  foreign key(team_id,customer_id) references private.demand_customers(team_id,id)
);
alter table private.demand_order_note_images enable row level security;
revoke all on private.demand_order_note_images from public,anon,authenticated,service_role;

-- Earlier imports may have arrived through the API with an explicit images array before the browser accepted it.
-- Only restore the role actually present in the preserved input. Old boothImage/requestImage remain catalog sources.
do $$
declare row record; pictures jsonb;
begin
  for row in select distinct b.committed_at,r.team_id,r.event_id,r.event_booth_id,r.customer_id,n->'images' as images
    from public.import_batches b join public.source_requests r on (r.team_id,r.event_id,r.import_batch_id)=(b.team_id,b.event_id,b.id)
    cross join lateral jsonb_array_elements(case when jsonb_typeof(b.input_snapshot#>'{document,boothCustomerNotes}')='array'
      then b.input_snapshot#>'{document,boothCustomerNotes}' else '[]'::jsonb end) n
    where b.status='committed' and r.customer_id is not null and n ? 'images'
      and (n->>'boothRef',n->>'customerRef')=(r.raw_payload->>'boothRef',r.raw_payload->>'customerRef')
    order by b.committed_at,r.team_id,r.event_id,r.event_booth_id,r.customer_id,n->'images'
  loop
    begin pictures:=private.demand_images(row.images); exception when invalid_parameter_value then continue; end;
    if pictures<>'[]' then
      insert into private.demand_order_note_images values(row.team_id,row.event_id,row.event_booth_id,row.customer_id,pictures) on conflict do nothing;
    end if;
  end loop;
end $$;

alter function private.demand_import_plan(uuid,uuid,jsonb,jsonb) rename to demand_import_plan_before_note_images;
create function private.demand_import_plan(p_team uuid,p_event uuid,p_document jsonb,p_overrides jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  note jsonb; notes jsonb:='[]'; attached jsonb:='{}'; seen jsonb:='{}'; pair text; images jsonb; plan jsonb; item jsonb;
  rows jsonb:='[]'; stored jsonb; can_commit boolean;
begin
  if jsonb_typeof(p_document->'boothCustomerNotes') is distinct from 'array' or
    not exists(select 1 from jsonb_array_elements(p_document->'boothCustomerNotes') n where n ? 'images') then
    return private.demand_import_plan_before_note_images(p_team,p_event,p_document,p_overrides);
  end if;
  if octet_length(p_document::text)>524288 or jsonb_array_length(p_document->'boothCustomerNotes')>200 then
    raise exception 'Import exceeds the size limit.' using errcode='22023';
  end if;
  for note in select value from jsonb_array_elements(p_document->'boothCustomerNotes') loop
    pair:=jsonb_build_array(private.demand_ref(note->'boothRef',200,'boothRef'),private.demand_ref(note->'customerRef',200,'customerRef'))::text;
    if seen ? pair then raise exception 'Duplicate customer booth note.' using errcode='22023'; end if;
    seen:=seen||jsonb_build_object(pair,true);
    images:=private.demand_images(note->'images');
    if images<>'[]' then attached:=attached||jsonb_build_object(pair,images); end if;
    if images='[]' or nullif(btrim(coalesce(note->>'note','')),'') is not null then
      notes:=notes||jsonb_build_array(note-'images');
    elsif note ? 'note' then perform private.demand_text(note->'note',0,2000,'customer booth note'); end if;
  end loop;
  plan:=private.demand_import_plan_before_note_images(p_team,p_event,jsonb_set(p_document,'{boothCustomerNotes}',notes),p_overrides);
  can_commit:=(plan->>'canCommit')::boolean;
  for item in select value from jsonb_array_elements(plan->'rows') loop
    pair:=jsonb_build_array(item->>'boothRef',item->>'customerRef')::text;
    seen:=seen-pair;
    images:=attached->pair;
    if images is not null and item->>'status' in ('ready','duplicate') then
      select n.images into stored from private.demand_order_note_images n join private.demand_customers c
        on (c.team_id,c.id)=(n.team_id,n.customer_id) where (n.team_id,n.event_id,n.booth_id)=(p_team,p_event,(item->>'eventBoothId')::uuid)
        and (c.source_system,c.customer_ref)=(p_document->>'sourceSystem',item->>'customerRef');
      if (stored is not null or item->>'status'='duplicate') and stored is distinct from images then
        item:=item||'{"status":"conflict"}'::jsonb; can_commit:=false;
      end if;
    end if;
    rows:=rows||jsonb_build_array(item);
  end loop;
  if seen<>'{}' then raise exception 'A customer booth note has no matching request.' using errcode='22023'; end if;
  return jsonb_build_object('rows',rows,'canCommit',can_commit);
end $$;
revoke all on function private.demand_import_plan(uuid,uuid,jsonb,jsonb),private.demand_import_plan_before_note_images(uuid,uuid,jsonb,jsonb)
  from public,anon,authenticated;

-- The importer's receipt and original snapshot already bind this request to the customer and physical booth.
create function private.capture_order_note() returns trigger language plpgsql volatile security definer set search_path='' as $$
declare pictures jsonb;
begin
  if new.source_system='stallrun.task-entry' and new.customer_demand_id is not null and new.raw_payload ? 'orderNote' then
    new.note:=nullif(private.demand_text(new.raw_payload#>'{orderNote,text}',0,2000,'customer booth note'),'');
  elsif new.import_batch_id is not null and new.customer_id is not null then
    select private.demand_images(n->'images') into pictures from public.import_batches b
      cross join lateral jsonb_array_elements(b.input_snapshot#>'{document,boothCustomerNotes}') n
      where (b.team_id,b.event_id,b.id)=(new.team_id,new.event_id,new.import_batch_id) and n ? 'images'
        and (n->>'boothRef',n->>'customerRef')=(new.raw_payload->>'boothRef',new.raw_payload->>'customerRef');
    if pictures is not null and pictures<>'[]' then
      insert into private.demand_order_note_images values(new.team_id,new.event_id,new.event_booth_id,new.customer_id,pictures) on conflict do nothing;
    end if;
  end if;
  return new;
end $$;
create trigger capture_order_note before insert on public.source_requests for each row execute function private.capture_order_note();

create function private.capture_entry_note_images() returns trigger language plpgsql volatile security definer set search_path='' as $$
declare pictures jsonb;
begin
  select r.raw_payload#>'{orderNote,images}' into pictures from public.source_requests r
    where (r.team_id,r.event_id,r.id)=(new.team_id,new.event_id,new.source_request_id)
      and r.source_system='stallrun.task-entry' and r.customer_demand_id is not null;
  if pictures is not null then
    new.field_order_note_images:=private.task_entry_images(pictures,new.team_id,new.event_id,new.event_booth_id,new.id::text,private.member_actor());
  end if;
  return new;
end $$;
create trigger capture_entry_note_images before insert on public.booth_tasks for each row execute function private.capture_entry_note_images();
revoke all on function private.capture_order_note(),private.capture_entry_note_images() from public,anon,authenticated;

-- Only the currently accessible task grants read access to the files it still uses as order notes.
create index booth_tasks_order_note_image_paths on public.booth_tasks using gin(field_order_note_images)
  where archived_at is null and field_order_note_images<>'[]'::jsonb;
create function private.can_read_order_note_image(p_path text) returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.booth_tasks t join private.field_task_locations l
    on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    where t.team_id::text=split_part(p_path,'/',1) and t.event_id::text=split_part(p_path,'/',2)
      and t.field_order_note_images<>'[]'::jsonb and t.field_order_note_images ? p_path and t.archived_at is null and private.my_event_day_operation(t.team_id,t.event_id,l.event_day));
$$;
revoke all on function private.can_read_order_note_image(text) from public,anon,authenticated;
grant execute on function private.can_read_order_note_image(text) to authenticated;
create policy field_order_note_image_read on storage.objects for select to authenticated
  using(bucket_id='stallrun-demand-images' and private.can_read_order_note_image(name));

-- The original projection owns pagination, historical compatibility and the accessible-day filter.
alter function private.list_demand_tasks(uuid,uuid,uuid) rename to list_demand_tasks_before_order_notes;
create function private.list_demand_tasks(p_team_id uuid,p_event_id uuid,p_after uuid)
returns setof jsonb language sql stable security definer set search_path='' as $$
  select row.value||jsonb_strip_nulls(jsonb_build_object('orderNoteCustomerId',e.customer_id))
    ||jsonb_build_object('orderNoteImages',private.field_demand_image_projection('[]',t.field_order_note_images))
    ||case when original.id is not null and (row.value->>'boothCustomerNote' is not null or i.images is not null) then
      jsonb_build_object('importedOrderNote',jsonb_build_object('customerId',original.id,'customerName',original.display_name,
        'text',coalesce(row.value->>'boothCustomerNote',''),'images',case when private.can_operate_event_day(p_team_id,p_event_id,
          private.member_actor(),private.event_booth_day(p_team_id,p_event_id,r.event_booth_id)) then coalesce(i.images,'[]') else '[]'::jsonb end))
      else '{}'::jsonb end
  from private.list_demand_tasks_before_order_notes(p_team_id,p_event_id,p_after) with ordinality row(value,position)
  join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,(row.value->>'taskId')::uuid)
  join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
  join private.task_booth_effective_requests e on (e.team_id,e.event_id,e.id)=(t.team_id,t.event_id,t.source_request_id)
  left join private.demand_customers original on (original.team_id,original.id)=(r.team_id,r.customer_id)
  left join private.demand_order_note_images i on (i.team_id,i.event_id,i.booth_id,i.customer_id)=(r.team_id,r.event_id,r.event_booth_id,r.customer_id)
  order by row.position;
$$;
revoke all on function private.list_demand_tasks_before_order_notes(uuid,uuid,uuid),private.list_demand_tasks(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function private.list_demand_tasks(uuid,uuid,uuid) to authenticated;

-- Compose the catalog/demand editor with the independent per-request note image role in one transaction.
create function private.task_booth_edit_with_order_images(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.member_actor(); booth uuid:=(p_command->>'boothId')::uuid; day date;
  digest text; prior private.field_booth_action_receipts%rowtype; stripped jsonb; result jsonb; rev bigint;
  item jsonb; task public.booth_tasks%rowtype; paths jsonb; changes jsonb:='[]'; ids jsonb:='[]';
begin
  perform private.lock_member_scope(p_team_id,p_event_id,array[actor]);
  select l.event_day into day from private.field_task_locations l where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,booth)
    and l.archived_at is null limit 1;
  if not found or not private.can_manage_event(p_team_id,p_event_id) or not private.can_operate_event_day(p_team_id,p_event_id,actor,day) then
    raise exception 'This booth cannot be edited.' using errcode='42501';
  end if;
  if p_operation_id is null or jsonb_typeof(p_command->'items') is distinct from 'array' or octet_length(p_command::text)>524288 then
    raise exception 'Invalid booth edit.' using errcode='22023';
  end if;
  digest:=encode(sha256(convert_to(jsonb_build_array('order_note_images',p_command)::text,'UTF8')),'hex');
  select * into prior from private.field_booth_action_receipts r where (r.team_id,r.event_id,r.operation_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if (prior.actor_id,prior.digest) is distinct from (actor,digest) then raise exception 'Operation ID reused.' using errcode='23505'; end if;
    return prior.response;
  end if;
  select jsonb_agg(i.value-'noteImages' order by i.position) into stripped from jsonb_array_elements(p_command->'items') with ordinality i(value,position);
  -- This verifies every input task, version, settlement, booth, expected event revision and all regular edit fields.
  result:=private.task_booth_edit(p_team_id,p_event_id,gen_random_uuid(),jsonb_set(p_command,'{items}',stripped));
  for item in select value from jsonb_array_elements(p_command->'items') where value ? 'noteImages' order by value->>'taskId' loop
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
create function public.task_booth_edit_with_order_images(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.task_booth_edit_with_order_images(p_team_id,p_event_id,p_operation_id,p_command);
$$;
revoke all on function private.task_booth_edit_with_order_images(uuid,uuid,uuid,jsonb),public.task_booth_edit_with_order_images(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function private.task_booth_edit_with_order_images(uuid,uuid,uuid,jsonb),public.task_booth_edit_with_order_images(uuid,uuid,uuid,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
