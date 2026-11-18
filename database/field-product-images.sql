-- Edit one product's images in their original customer rows in a single field operation.
begin;

create function private.save_field_product_images(
  p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,
  p_booth_id uuid,p_event_day date,p_product_key jsonb,p_versions jsonb,p_images jsonb
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.member_actor(); digest text; previous private.field_booth_action_receipts%rowtype;
  versions jsonb; entry record; task uuid; product_key jsonb; response jsonb;
begin
  if actor is distinct from p_expected_user_id then raise exception 'Account changed.' using errcode='42501'; end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[actor]);
  if not private.can_operate_event_day(p_team_id,p_event_id,actor,p_event_day) then
    raise exception 'Activity day unavailable.' using errcode='42501';
  end if;
  if p_operation_id is null or p_booth_id is null or jsonb_typeof(p_versions) is distinct from 'object'
    or jsonb_typeof(p_images) is distinct from 'object' or p_images='{}'::jsonb
    or jsonb_typeof(p_product_key) is distinct from 'array' then
    raise exception 'Provide the product, its changed images and the current booth.' using errcode='22023';
  end if;
  digest:=encode(sha256(convert_to(jsonb_build_array('product_images',p_booth_id,p_event_day,p_product_key,p_versions,p_images)::text,'UTF8')),'hex');
  select * into previous from private.field_booth_action_receipts r where (r.team_id,r.event_id,r.operation_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if (previous.actor_id,previous.digest) is distinct from (actor,digest) then raise exception 'Operation ID already used.' using errcode='23505'; end if;
    return previous.response;
  end if;
  select jsonb_object_agg(t.id::text,t.version::text) into versions from public.booth_tasks t
    join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,p_booth_id)
      and l.event_day is not distinct from p_event_day and l.archived_at is null;
  if versions is distinct from p_versions then raise exception 'Booth membership changed.' using errcode='40001'; end if;
  for entry in select key,value from jsonb_each(p_images) order by key loop
    task:=entry.key::uuid;
    if not versions ? entry.key then raise exception 'Task outside this booth.' using errcode='22023'; end if;
    select jsonb_build_array(d.item_name,
      case when d.has_reference_price then d.reference_unit_price_minor when r.customer_demand_id is null then d.max_unit_price_minor end, coalesce(r.unit_label,'件'))
      into strict product_key
      from public.booth_tasks t join private.task_booth_effective_requests d
        on (d.team_id,d.event_id,d.id)=(t.team_id,t.event_id,t.source_request_id)
      join public.source_requests r on (r.team_id,r.event_id,r.id)=(d.team_id,d.event_id,d.id)
      where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,task);
    if product_key is distinct from p_product_key then raise exception 'Task belongs to another product.' using errcode='40001'; end if;
    perform private.field_task_location_command(p_team_id,p_event_id,gen_random_uuid(),
      jsonb_build_object('type','images','items',jsonb_build_array(jsonb_build_object('taskId',task,'version',versions->>entry.key)),
      'productImages',entry.value));
  end loop;
  response:=jsonb_build_object('operationId',p_operation_id,'boothId',p_booth_id);
  insert into private.field_booth_action_receipts(team_id,event_id,operation_id,actor_id,digest,response)
    values(p_team_id,p_event_id,p_operation_id,actor,digest,response);
  return response;
end $$;

create function public.save_field_product_images(
  p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,
  p_booth_id uuid,p_event_day date,p_product_key jsonb,p_versions jsonb,p_images jsonb
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.save_field_product_images(p_team_id,p_event_id,p_expected_user_id,p_operation_id,p_booth_id,p_event_day,p_product_key,p_versions,p_images)
$$;
revoke all on function public.save_field_product_images(uuid,uuid,uuid,uuid,uuid,date,jsonb,jsonb,jsonb),
  private.save_field_product_images(uuid,uuid,uuid,uuid,uuid,date,jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.save_field_product_images(uuid,uuid,uuid,uuid,uuid,date,jsonb,jsonb,jsonb),
  private.save_field_product_images(uuid,uuid,uuid,uuid,uuid,date,jsonb,jsonb,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
