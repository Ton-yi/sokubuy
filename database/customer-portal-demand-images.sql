begin;

update storage.buckets
set public = false,
    file_size_limit = 10485760,
    allowed_mime_types = array['image/jpeg','image/png','image/webp','image/gif','image/heic','image/heif']
where id = 'stallrun-demand-images';

create function private.customer_portal_demand_image_path(p_path text) returns text[]
language sql immutable strict security invoker set search_path = '' as $$
  select regexp_match(
    p_path collate "C",
    '^portal/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(jpg|png|webp|gif)$'
  );
$$;

create index if not exists booth_tasks_product_image_paths on public.booth_tasks using gin(field_product_images)
  where archived_at is null and field_product_images is not null and field_product_images <> '[]'::jsonb;

create or replace function private.field_demand_image_allowed(p_path text,p_write boolean) returns boolean
language sql stable security definer set search_path='' as $$
  with portal as (select private.customer_portal_demand_image_path(p_path) parts),
  staged as (select private.task_entry_image_path(p_path) parts),
  task_path as (select private.field_demand_image_path(p_path) parts)
  select case
    when (select parts from portal) is not null then
      not p_write and exists(
        select 1 from portal
        join public.booth_tasks t on t.team_id::text = parts[1] and t.event_id::text = parts[2]
        join private.field_task_locations l on (l.team_id, l.event_id, l.task_id) = (t.team_id, t.event_id, t.id)
        where t.archived_at is null and l.archived_at is null
          and t.field_product_images <> '[]'::jsonb and t.field_product_images ? p_path
          and private.my_event_day_operation(l.team_id, l.event_id, l.event_day))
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
    when p_write then exists(select 1 from task_path
      join private.field_task_locations l on l.team_id::text=parts[1] and l.event_id::text=parts[2] and l.task_id::text=parts[3]
      where l.archived_at is null and parts[4]=(select auth.uid())::text
        and private.my_event_day_operation(l.team_id,l.event_id,l.event_day))
    else exists(select 1 from task_path
      join public.booth_tasks t on t.id::text=parts[3] and t.team_id::text=parts[1] and t.event_id::text=parts[2]
      join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
      left join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
      where (l.archived_at is null and l.task_id is not null
        and private.my_event_day_operation(l.team_id,l.event_id,l.event_day)
        and coalesce(t.field_product_images,case when r.customer_demand_id is not null then t.field_request_images end) ? p_path)
      or (r.customer_demand_id is null and t.field_request_images ? p_path
        and private.my_event_day_operation(t.team_id,t.event_id,private.event_booth_day(t.team_id,t.event_id,t.event_booth_id))
        and not exists(select 1 from private.activity_booth_catalog_exclusions e
          where (e.team_id,e.event_id,e.event_booth_id)=(t.team_id,t.event_id,t.event_booth_id)
            and e.joined_booth_id is not distinct from r.joined_booth_id and e.image_refs ? p_path)))
  end;
$$;

create table private.customer_portal_demand_uploads (
  id uuid primary key,
  team_id uuid not null,
  event_id uuid not null,
  link_id uuid not null references private.customer_portal_links(id),
  customer_id uuid not null,
  storage_path text not null unique check (private.customer_portal_demand_image_path(storage_path) is not null),
  mime_type text not null check (mime_type in ('image/jpeg','image/png','image/webp','image/gif')),
  byte_size integer not null check (byte_size between 1 and 8388608),
  scope_mode text not null check (scope_mode in ('add','edit')),
  target_task_id uuid,
  target_booth_id uuid,
  created_at timestamptz not null default now(),
  uploaded_at timestamptz,
  deleted_at timestamptz,
  storage_deleted_at timestamptz check (storage_deleted_at is null or deleted_at is not null),
  foreign key (team_id, event_id) references public.events(team_id, id),
  foreign key (team_id, customer_id) references private.demand_customers(team_id, id),
  check ((scope_mode = 'add' and target_task_id is null) or (scope_mode = 'edit' and target_task_id is not null and target_booth_id is null))
);
create index customer_portal_demand_uploads_link_created on private.customer_portal_demand_uploads(link_id, created_at desc);
create index customer_portal_demand_uploads_customer_active on private.customer_portal_demand_uploads(team_id, event_id, customer_id)
  where deleted_at is null;
create index customer_portal_demand_uploads_pending_cleanup on private.customer_portal_demand_uploads(team_id, event_id, customer_id)
  where deleted_at is not null and storage_deleted_at is null;
alter table private.customer_portal_demand_uploads enable row level security;
revoke all on private.customer_portal_demand_uploads from public, anon, authenticated, service_role;
create policy deny_clients on private.customer_portal_demand_uploads for all to anon, authenticated using (false) with check (false);

create function private.customer_portal_demand_image_in_use(p_team_id uuid, p_event_id uuid, p_path text)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists(select from public.booth_tasks t
    where (t.team_id,t.event_id) = (p_team_id,p_event_id)
      and (t.field_product_images ? p_path or t.field_request_images ? p_path or t.field_order_note_images ? p_path));
$$;

create function private.customer_portal_task_demand_images(p_task public.booth_tasks, p_link private.customer_portal_links)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(path order by first_position), '[]') from (
    select path, min(pos) first_position
    from jsonb_array_elements_text(p_task.field_product_images) with ordinality as images(path,pos)
    join private.customer_portal_demand_uploads u
      on (u.team_id,u.event_id,u.customer_id,u.storage_path) = (p_link.team_id,p_link.event_id,p_link.customer_id,path)
    where private.customer_portal_demand_image_path(path) is not null and u.deleted_at is null and u.uploaded_at is not null
    group by path
  ) saved;
$$;

create function private.customer_portal_demand_object_exists(p_path text)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists(select from storage.objects where bucket_id='stallrun-demand-images' and name=p_path
    and archived_at is null and not coalesce(is_delete_marker,false));
$$;

create function private.customer_portal_check_image_list(p_paths jsonb, p_limit integer)
returns void language plpgsql immutable security invoker set search_path = '' as $$
begin
  if jsonb_typeof(p_paths) is distinct from 'array' then
    raise exception 'Provide a list of image paths.' using errcode='22023';
  end if;
  if jsonb_array_length(p_paths)>p_limit or exists(select from jsonb_array_elements(p_paths) i where jsonb_typeof(i)<>'string') then
    raise exception 'Invalid image list.' using errcode='22023';
  end if;
end $$;

create function private.customer_portal_validate_demand_images(p_images jsonb, p_link private.customer_portal_links,
  p_task public.booth_tasks default null)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare v_path text; v_saved jsonb := '[]';
begin
  perform private.customer_portal_check_image_list(p_images,6);
  if (select count(distinct value) from jsonb_array_elements_text(p_images))<>jsonb_array_length(p_images) then
    raise exception 'Provide distinct image paths.' using errcode='22023';
  end if;
  if p_task.id is not null then v_saved:=private.customer_portal_task_demand_images(p_task,p_link); end if;
  for v_path in select value from jsonb_array_elements_text(p_images) loop
    if private.customer_portal_demand_image_path(v_path) is null then
      raise exception 'Invalid image path.' using errcode='22023';
    end if;
    if v_saved ? v_path then continue; end if;
    if not private.customer_portal_demand_object_exists(v_path) or not exists(
      select from private.customer_portal_demand_uploads u where
        (u.team_id,u.event_id,u.link_id,u.customer_id,u.storage_path)=(p_link.team_id,p_link.event_id,p_link.id,p_link.customer_id,v_path)
        and u.uploaded_at is not null and u.deleted_at is null) then
      raise exception 'This demand image is unavailable or expired.' using errcode='23503';
    end if;
  end loop;
  return p_images;
end $$;

create function private.customer_portal_image_event_status(p_link private.customer_portal_links)
returns text language plpgsql stable security invoker set search_path = '' as $$
declare v_status text;
begin
  select status into strict v_status from public.events where (team_id,id)=(p_link.team_id,p_link.event_id);
  if v_status in ('closed','archived') then raise exception 'This activity is closed.' using errcode='23514'; end if;
  if exists(select from public.settlement_versions where (team_id,event_id)=(p_link.team_id,p_link.event_id) and status='finalized') then
    raise exception 'This activity has been finalized.' using errcode='23514';
  end if;
  return v_status;
end $$;

create function private.customer_portal_check_upload_scope(p_link private.customer_portal_links, p_status text, p_mode text,
  p_task_id uuid, p_booth_id uuid, p_check_capacity boolean)
returns void language plpgsql stable security invoker set search_path = '' as $$
declare v_day date; v_row record;
begin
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

-- Newly claimed paths take the first slots in a discard batch. Prefer the current
-- link for remaining slots so a blocked upload can recover its own quota first.
create function private.customer_portal_pending_demand_image_cleanup(p_link private.customer_portal_links, p_claimed jsonb)
returns table(path text, current_link boolean) language sql stable security invoker set search_path = '' as $$
  select u.storage_path, u.link_id=p_link.id
  from private.customer_portal_demand_uploads u
  where (u.team_id,u.event_id,u.customer_id)=(p_link.team_id,p_link.event_id,p_link.customer_id)
    and u.deleted_at is not null and u.storage_deleted_at is null and not (p_claimed ? u.storage_path)
    and not private.customer_portal_demand_image_in_use(u.team_id,u.event_id,u.storage_path)
  order by (u.link_id=p_link.id) desc,u.deleted_at,u.id
  limit (20-jsonb_array_length(p_claimed));
$$;

create function public.customer_portal_prepare_demand_image_upload(p_token text, p_scope_mode text, p_mime_type text,
  p_byte_size integer, p_task_id uuid default null, p_booth_id uuid default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_link private.customer_portal_links := private.customer_portal_resolve(p_token,true);
  v_status text := private.customer_portal_image_event_status(v_link);
  v_id uuid := gen_random_uuid(); v_path text; v_ext text; v_now timestamptz := clock_timestamp();
  v_cleanup_paths jsonb; v_link_has_cleanup boolean;
begin
  v_ext:=case p_mime_type when 'image/jpeg' then 'jpg' when 'image/png' then 'png'
    when 'image/webp' then 'webp' when 'image/gif' then 'gif' end;
  if v_ext is null or p_byte_size is null or p_byte_size not between 1 and 8388608 then
    raise exception 'Invalid image type or byte size.' using errcode='22023';
  end if;
  perform private.customer_portal_check_upload_scope(v_link,v_status,p_scope_mode,p_task_id,p_booth_id,true);
  update private.customer_portal_demand_uploads u set deleted_at=v_now
    where (u.team_id,u.event_id,u.customer_id)=(v_link.team_id,v_link.event_id,v_link.customer_id) and u.deleted_at is null
      and coalesce(u.uploaded_at,u.created_at)<v_now-interval '24 hours'
      and not private.customer_portal_demand_image_in_use(u.team_id,u.event_id,u.storage_path);
  select coalesce(jsonb_agg(path order by ordinality),'[]'),coalesce(bool_or(current_link),false)
    into v_cleanup_paths,v_link_has_cleanup
    from private.customer_portal_pending_demand_image_cleanup(v_link,'[]') with ordinality;
  if (select count(*) from private.customer_portal_demand_uploads u where u.link_id=v_link.id and u.storage_deleted_at is null
    and (u.uploaded_at is not null or u.deleted_at is not null or u.created_at>=v_now-interval '5 minutes')
    and not private.customer_portal_demand_image_in_use(u.team_id,u.event_id,u.storage_path))>=20 then
    if v_link_has_cleanup then return jsonb_build_object('status','cleanup_required','cleanupPaths',v_cleanup_paths); end if;
    raise exception 'Portal demand image draft quota exceeded.' using errcode='23514';
  end if;
  if (select count(*) from private.customer_portal_demand_uploads u where u.link_id=v_link.id and u.created_at>=v_now-interval '1 hour'
    and not (u.uploaded_at is null and u.deleted_at is not null and u.storage_deleted_at is not null))>=60 then
    raise exception 'Portal demand image hourly upload quota exceeded.' using errcode='23514';
  end if;
  if (select count(*) from private.customer_portal_demand_uploads where link_id=v_link.id and storage_deleted_at is null)>=200 then
    if v_link_has_cleanup then return jsonb_build_object('status','cleanup_required','cleanupPaths',v_cleanup_paths); end if;
    raise exception 'Portal demand image total quota exceeded.' using errcode='23514';
  end if;
  v_path:=format('portal/%s/%s/%s/%s.%s',v_link.team_id,v_link.event_id,v_link.id,v_id,v_ext);
  insert into private.customer_portal_demand_uploads(id,team_id,event_id,link_id,customer_id,storage_path,mime_type,byte_size,
    scope_mode,target_task_id,target_booth_id,created_at)
    values(v_id,v_link.team_id,v_link.event_id,v_link.id,v_link.customer_id,v_path,p_mime_type,p_byte_size,p_scope_mode,p_task_id,p_booth_id,v_now);
  return jsonb_build_object('status','ready','uploadId',v_id,'storagePath',v_path,'bucket','stallrun-demand-images',
    'cleanupPaths',v_cleanup_paths);
end $$;

create function public.customer_portal_finalize_demand_image_upload(p_token text, p_upload_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_link private.customer_portal_links := private.customer_portal_resolve(p_token,true);
  v_status text := private.customer_portal_image_event_status(v_link);
  u private.customer_portal_demand_uploads;
begin
  if p_upload_id is null then raise exception 'Missing upload ID.' using errcode='22023'; end if;
  select * into u from private.customer_portal_demand_uploads where id=p_upload_id and link_id=v_link.id and deleted_at is null for update;
  if not found then raise exception 'This upload is unavailable.' using errcode='42501'; end if;
  perform private.customer_portal_check_upload_scope(v_link,v_status,u.scope_mode,u.target_task_id,u.target_booth_id,false);
  if not private.customer_portal_demand_object_exists(u.storage_path) then
    raise exception 'Uploaded image object was not found in storage.' using errcode='23503';
  end if;
  update private.customer_portal_demand_uploads set uploaded_at=coalesce(uploaded_at,clock_timestamp()) where id=u.id;
  return jsonb_build_object('storagePath',u.storage_path);
end $$;

create function public.customer_portal_abort_demand_image_upload(p_upload_id uuid, p_storage_deleted boolean default false)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare u private.customer_portal_demand_uploads;
begin
  select * into u from private.customer_portal_demand_uploads where id=p_upload_id;
  if not found then return; end if;
  perform 1 from public.events where (team_id,id)=(u.team_id,u.event_id) for update;
  select * into u from private.customer_portal_demand_uploads where id=p_upload_id and storage_deleted_at is null for update;
  if found and (u.uploaded_at is null or not private.customer_portal_demand_image_in_use(u.team_id,u.event_id,u.storage_path)) then
    update private.customer_portal_demand_uploads set deleted_at=coalesce(deleted_at,clock_timestamp()),
      storage_deleted_at=case when p_storage_deleted then clock_timestamp() else storage_deleted_at end where id=u.id;
  end if;
end $$;

create function public.customer_portal_complete_demand_image_cleanup(p_paths jsonb)
returns integer language plpgsql volatile security definer set search_path = '' as $$
declare v_paths text[]; v_count integer;
begin
  perform private.customer_portal_check_image_list(p_paths,20);
  v_paths:=array(select distinct value from jsonb_array_elements_text(p_paths));
  perform 1 from public.events e where (e.team_id,e.id) in (
    select u.team_id,u.event_id from private.customer_portal_demand_uploads u where u.storage_path=any(v_paths)
  ) order by e.team_id,e.id for update;
  update private.customer_portal_demand_uploads u set storage_deleted_at=clock_timestamp()
    where u.storage_path=any(v_paths) and u.deleted_at is not null and u.storage_deleted_at is null
      and not private.customer_portal_demand_image_in_use(u.team_id,u.event_id,u.storage_path);
  get diagnostics v_count=row_count;
  return v_count;
end $$;

create function public.customer_portal_authorize_demand_image_reads(p_token text, p_paths jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_link private.customer_portal_links := private.customer_portal_resolve(p_token,false); v_drafts boolean; v_paths jsonb;
begin
  perform private.customer_portal_check_image_list(p_paths,50);
  select v_link.access_mode='editable' and e.status not in ('closed','archived') and not exists(
    select from public.settlement_versions where (team_id,event_id)=(e.team_id,e.id) and status='finalized')
    into strict v_drafts from public.events e where (e.team_id,e.id)=(v_link.team_id,v_link.event_id);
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

create function public.customer_portal_claim_demand_image_discard(p_token text, p_paths jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_link private.customer_portal_links := private.customer_portal_resolve(p_token,true); v_discard_paths jsonb; v_extra jsonb;
begin
  perform private.customer_portal_image_event_status(v_link);
  perform private.customer_portal_check_image_list(p_paths,20);
  with requested as (
    select path,min(ord) pos from jsonb_array_elements_text(p_paths) with ordinality as i(path,ord) group by path
  ), claimed as (
    update private.customer_portal_demand_uploads u set deleted_at=clock_timestamp() from requested r
      where (u.team_id,u.event_id,u.customer_id)=(v_link.team_id,v_link.event_id,v_link.customer_id)
        and u.deleted_at is null and u.storage_path=r.path
        and not private.customer_portal_demand_image_in_use(v_link.team_id,v_link.event_id,u.storage_path)
      returning u.storage_path,r.pos
  ) select coalesce(jsonb_agg(storage_path order by pos),'[]') into v_discard_paths from claimed;
  select coalesce(jsonb_agg(path order by ordinality),'[]') into v_extra
    from private.customer_portal_pending_demand_image_cleanup(v_link,v_discard_paths) with ordinality;
  return jsonb_build_object('discardPaths',v_discard_paths,'cleanupPaths',v_discard_paths||v_extra);
end $$;

create or replace function public.customer_portal_snapshot(p_token text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_link private.customer_portal_links:=private.customer_portal_resolve(p_token,false);
  v_policy jsonb; v_notice jsonb;
  v_event public.events;
  v_closed boolean; v_finalized boolean; v_edit boolean;
  v_customer text; v_days jsonb; v_catalog_days jsonb; v_frozen jsonb; v_tasks jsonb;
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
  v_edit:=v_link.access_mode='editable' and not v_closed and not v_finalized;
  select coalesce(jsonb_agg(day order by day),'[]'::jsonb) into v_days from public.event_days where (team_id,event_id)=(v_link.team_id,v_link.event_id);
  v_catalog_days:=case when v_days='[]'::jsonb then '[null]'::jsonb else v_days end;
  select coalesce(jsonb_agg(day order by day),'[]'::jsonb) into v_frozen from jsonb_array_elements_text(v_catalog_days) d(day)
    where private.field_settlement_day_frozen(v_link.team_id,v_link.event_id,day::date);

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
  v_item jsonb; v_name text; v_note text; v_priority text; v_policy jsonb; v_field text;
  v_request uuid; v_task_id uuid; v_ids uuid[]:='{}'; v_changes jsonb:='[]';
begin
  if v_result is not null then return v_result; end if;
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
    insert into public.source_requests(team_id,event_id,source_system,external_request_id,raw_payload,payload_hash,requested_booth_code,
      item_name,quantity_requested,reference_unit_price_minor,max_unit_price_minor,priority,note,event_booth_id,resolved_at,
      customer_id,customer_demand_id,unit_label,joined_booth_id)
      values(v_link.team_id,v_link.event_id,'stallrun.customer-portal',v_task_id::text,v_item,private.customer_portal_payload_hash(v_item),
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
  v_policy jsonb; v_field text;
  v_patch jsonb; v_version bigint; v_changes jsonb:='[]';
  v_request public.source_requests; v_new_demand_images jsonb; v_combined_images jsonb;
  v_row record; v_effective private.task_booth_effective_requests;
begin
  if v_response is not null then return v_response; end if;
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
  if private.customer_portal_task_lock_reason(v_link.team_id,v_link.event_id,v_task,v_day) is not null then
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
        private.customer_portal_task_lock_reason(v_link.team_id,v_link.event_id,v_row.task,v_row.event_day) is not null then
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

revoke all on function private.customer_portal_demand_image_path(text),
  private.customer_portal_pending_demand_image_cleanup(private.customer_portal_links,jsonb),
  private.customer_portal_demand_image_in_use(uuid,uuid,text),
  private.customer_portal_task_demand_images(public.booth_tasks,private.customer_portal_links),
  private.customer_portal_demand_object_exists(text),
  private.customer_portal_check_image_list(jsonb,integer),
  private.customer_portal_validate_demand_images(jsonb,private.customer_portal_links,public.booth_tasks),
  private.customer_portal_image_event_status(private.customer_portal_links),
  private.customer_portal_check_upload_scope(private.customer_portal_links,text,text,uuid,uuid,boolean)
  from public, anon, authenticated, service_role;
revoke all on function public.customer_portal_prepare_demand_image_upload(text,text,text,integer,uuid,uuid),
  public.customer_portal_finalize_demand_image_upload(text,uuid),
  public.customer_portal_abort_demand_image_upload(uuid,boolean),
  public.customer_portal_complete_demand_image_cleanup(jsonb),
  public.customer_portal_authorize_demand_image_reads(text,jsonb),
  public.customer_portal_claim_demand_image_discard(text,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.customer_portal_prepare_demand_image_upload(text,text,text,integer,uuid,uuid),
  public.customer_portal_finalize_demand_image_upload(text,uuid),
  public.customer_portal_abort_demand_image_upload(uuid,boolean),
  public.customer_portal_complete_demand_image_cleanup(jsonb),
  public.customer_portal_authorize_demand_image_reads(text,jsonb),
  public.customer_portal_claim_demand_image_discard(text,jsonb)
  to service_role;

notify pgrst, 'reload schema';
commit;
