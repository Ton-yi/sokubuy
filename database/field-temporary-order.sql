-- Extend the field add command inside its existing transaction and receipt.
begin;

create function private.set_temporary_reference_price() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  new.reference_unit_price_minor:=private.field_integer(new.raw_payload->'referenceUnitPriceMinor',0,9007199254740991);
  return new;
end $$;
create trigger temporary_reference_price before insert on public.source_requests for each row
  when (new.source_system='stallrun.field.temporary' and new.raw_payload->>'type'='add' and new.raw_payload ? 'referenceUnitPriceMinor')
  execute function private.set_temporary_reference_price();

create function private.set_temporary_product_images() returns trigger
language plpgsql security invoker set search_path='' as $$
declare v_request public.source_requests%rowtype; v_id uuid; v_images jsonb;
begin
  select * into strict v_request from public.source_requests r where (r.team_id,r.event_id,r.id)=(new.team_id,new.event_id,new.source_request_id);
  if v_request.source_system<>'stallrun.field.temporary' or v_request.raw_payload->>'type' is distinct from 'add'
    or not (v_request.raw_payload ?| array['temporaryTaskId','productImages']) then return new; end if;
  v_id:=(v_request.raw_payload->>'temporaryTaskId')::uuid;
  v_images:=v_request.raw_payload->'productImages';
  if v_id is null or jsonb_typeof(v_images) is distinct from 'array' or jsonb_array_length(v_images)=0 then
    raise exception 'Provide the attached product images and their task ID.' using errcode='22023';
  end if;
  if exists(select 1 from jsonb_array_elements_text(v_images) paths(path) where split_part(path,'/',4)<>'field') then
    raise exception 'Choose a field product image.' using errcode='22023';
  end if;
  new.field_product_images:=private.task_entry_images(v_images,new.team_id,new.event_id,new.event_booth_id,v_id::text,private.member_actor());
  new.id:=v_id;
  return new;
end $$;
create trigger temporary_product_images before insert on public.booth_tasks for each row
  execute function private.set_temporary_product_images();
revoke all on function private.set_temporary_reference_price(),private.set_temporary_product_images() from public,anon,authenticated,service_role;

create or replace view private.task_booth_effective_requests as
select r.team_id,r.event_id,r.id,
  case when e.source_request_id is not null then e.customer_id else r.customer_id end customer_id,
  coalesce(e.item_name,r.item_name) item_name,
  coalesce(e.quantity_requested,r.quantity_requested) quantity_requested,
  coalesce(e.has_reference_price,r.customer_demand_id is not null or
    (r.source_system='stallrun.field.temporary' and r.reference_unit_price_minor is not null)) has_reference_price,
  case when e.source_request_id is not null then e.reference_unit_price_minor else r.reference_unit_price_minor end reference_unit_price_minor,
  case when e.source_request_id is not null then e.max_unit_price_minor else r.max_unit_price_minor end max_unit_price_minor,
  coalesce(e.priority,r.priority) priority,
  case when e.source_request_id is not null then e.note else r.note end note
from public.source_requests r
left join private.task_booth_request_edits e on (e.team_id,e.event_id,e.source_request_id)=(r.team_id,r.event_id,r.id);

-- Both desktop and field uploads carry the destination booth before the task exists.
-- The field prefix grants only the new product-upload permission to an eligible runner.
create or replace function private.task_entry_image_path(p_path text) returns text[]
language sql immutable strict security invoker set search_path='' as $$
  select regexp_match(p_path,'^([0-9a-f-]{36})/([0-9a-f-]{36})/([0-9a-f-]{36})/(?:field/)?([0-9a-f-]{36}|note)/([0-9a-f-]{36})-([0-9a-f-]{36})\.(jpg|jpeg|png|webp|heic|heif)$');
$$;

create function private.can_upload_temporary_product_image(p_path text) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from private.task_entry_image_path(p_path) staged(parts)
    join public.event_booths b on (b.team_id::text,b.event_id::text,b.id::text)=(parts[1],parts[2],parts[3])
    join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    where split_part(p_path,'/',4)='field' and parts[4]<>'note' and parts[5]=(select auth.uid())::text and private.my_event_day_operation(b.team_id,b.event_id,m.event_day)
      and private.task_entry_day_open(b.team_id,b.event_id,m.event_day) and private.task_entry_current_booth(b,m))
$$;
revoke all on function private.can_upload_temporary_product_image(text) from public,anon,authenticated,service_role;
grant execute on function private.can_upload_temporary_product_image(text) to authenticated;
create policy temporary_product_image_upload on storage.objects for insert to authenticated
  with check (bucket_id='stallrun-demand-images' and owner_id=(select auth.uid())::text and private.can_upload_temporary_product_image(name));

notify pgrst,'reload schema';
commit;
