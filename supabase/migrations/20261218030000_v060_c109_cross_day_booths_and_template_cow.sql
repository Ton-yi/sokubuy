begin;
set local lock_timeout = '5s';

-- A -> B -> A -> B now revisits the same immutable snapshot. Keep every
-- replacement (including multiple changes in one transaction), never upsert history.
alter table private.event_map_replacements
  add column replacement_id bigint generated always as identity,
  drop constraint event_map_replacements_pkey,
  add primary key (team_id,event_id,map_id,previous_version_id,replacement_id);

-- The old catalog joins assumed an immutable version could be visited only
-- once. Resolve source metadata from the last visit, preserving all audit rows.
create index event_map_replacement_visits on private.event_map_replacements
  (team_id,event_id,map_id,replacement_version_id,replacement_id desc);
create view private.latest_event_map_replacements with (security_invoker=true) as
  select r.* from private.event_map_replacements r where not exists(
    select from private.event_map_replacements later
    where (later.team_id,later.event_id,later.map_id,later.replacement_version_id)
      =(r.team_id,r.event_id,r.map_id,r.replacement_version_id)
      and later.replacement_id>r.replacement_id
  );
revoke all on private.latest_event_map_replacements from public,anon,authenticated,service_role;

do $history$
declare fn regprocedure; body text; ddl text; anchor text;
begin
  foreach fn in array array[
    'private.current_activity_map_sources(uuid,uuid)'::regprocedure,
    'private.event_map_configuration_row(private.event_map_halls)'::regprocedure,
    'private.event_map_configuration_summary_row(private.event_map_halls)'::regprocedure,
    'private.ensure_activity_map_template(uuid,uuid,uuid,date,uuid,text,text)'::regprocedure
  ] loop
    select prosrc,pg_get_functiondef(oid) into strict body,ddl from pg_proc where oid=fn;
    anchor:='private.event_map_replacements r';
    if strpos(body,anchor)=0 or strpos(substr(body,strpos(body,anchor)+1),anchor)>0 then
      raise exception 'Unexpected publication history join in %',fn;
    end if;
    execute replace(ddl,body,replace(body,anchor,'private.latest_event_map_replacements r'));
  end loop;

  -- An upgraded hall may have a different parent for every day. Include the
  -- removed maps' historical parents BEFORE their history is purged. Retain
  -- both existing NOT EXISTS guards, including all other days' replacements.
  fn:='private.detach_activity_map_location(uuid,uuid,text,uuid,uuid,boolean,integer,date)'::regprocedure;
  select prosrc,pg_get_functiondef(oid) into strict body,ddl from pg_proc where oid=fn;
  anchor:='where m.id=any(maps));';
  if strpos(body,anchor)=0 or strpos(substr(body,strpos(body,anchor)+1),anchor)>0
    or strpos(body,'not exists(select from public.event_maps m where m.template_version_id = v.id)')=0
    or strpos(body,'not exists(select from private.event_map_replacements r where r.previous_version_id = v.id')=0 then
    raise exception 'Unexpected day removal guards';
  end if;
  execute replace(ddl,body,replace(body,anchor,$parents$where m.id=any(maps)
      union select v.template_id from private.event_map_replacements r
        join public.template_versions v on v.team_id=r.team_id and v.id in (r.previous_version_id,r.replacement_version_id)
      where (r.team_id,r.event_id)=(p_team_id,p_event_id) and r.map_id=any(maps));$parents$));
end $history$;
revoke all on function private.current_activity_map_sources(uuid,uuid),
  private.event_map_configuration_row(private.event_map_halls),
  private.event_map_configuration_summary_row(private.event_map_halls) from public,anon,authenticated,service_role;
revoke all on function private.ensure_activity_map_template(uuid,uuid,uuid,date,uuid,text,text),
  private.detach_activity_map_location(uuid,uuid,text,uuid,uuid,boolean,integer,date) from public,anon,service_role;

-- All three publication paths already hold the activity write lock. This also
-- serializes creation of the first parent. Search ALL pre-CoW parents in scope.
create function private.find_or_publish_event_template_version(
  p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_name text,p_schema_version integer,
  p_cells jsonb,p_units jsonb,p_rules jsonb,p_background jsonb,p_groups jsonb,
  p_zoom_rule jsonb,p_label_style jsonb,p_content_hash text
) returns uuid language plpgsql volatile security invoker set search_path='' as $$
declare parent_id uuid; version_id uuid;
begin
  select t.id into parent_id from public.map_templates t
    where (t.team_id,t.event_id,t.hall_id)=(p_team_id,p_event_id,p_hall_id)
    order by t.id limit 1 for update;
  if not found then
    insert into public.map_templates(team_id,event_id,hall_id,name)
      values(p_team_id,p_event_id,p_hall_id,p_name) returning id into parent_id;
  else
    select v.id into version_id from public.map_templates t join public.template_versions v
      on (v.team_id,v.template_id)=(t.team_id,t.id)
      where (t.team_id,t.event_id,t.hall_id)=(p_team_id,p_event_id,p_hall_id)
        and v.status='published' and v.content_hash=p_content_hash
        and (v.schema_version,v.cells,v.units,v.rules,v.background,v.groups,v.zoom_rule,v.label_style)
          is not distinct from (p_schema_version,p_cells,p_units,p_rules,p_background,p_groups,p_zoom_rule,p_label_style)
      order by t.id,v.version limit 1;
    if found then return version_id; end if;
  end if;
  insert into public.template_versions(team_id,template_id,version,status,schema_version,cells,units,rules,
    background,groups,zoom_rule,label_style,content_hash,published_at)
  values(p_team_id,parent_id,(select coalesce(max(v.version),0)+1 from public.template_versions v
    where (v.team_id,v.template_id)=(p_team_id,parent_id)),'published',p_schema_version,p_cells,p_units,
    p_rules,p_background,p_groups,p_zoom_rule,p_label_style,p_content_hash,now()) returning id into version_id;
  return version_id;
end $$;
revoke all on function private.find_or_publish_event_template_version(uuid,uuid,uuid,text,integer,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,text)
  from public,anon,authenticated,service_role;

-- Replace only snapshot allocation. Keep the audited draft/receipt, rematching,
-- route and separator logic in place, including the success-only format hooks.
do $publish$
declare patch record; body text; ddl text; start_at integer; stop_at integer;
begin
  for patch in select * from (values
    ('private.apply_activity_map_for_day_impl(uuid,uuid,uuid,uuid,integer,integer,uuid,date,boolean)'::regprocedure,
     'insert into public.map_templates(', 'update private.event_map_halls c set draft_id = v_effective_id',
     'v_version_id := private.find_or_publish_event_template_version(p_team_id,p_event_id,p_hall_id,v_name,1,
       v_cells,v_units,v_rules,v_background,v_groups,v_zoom_rule,v_label_style,v_content_hash);'),
    ('private.replace_event_map(uuid,uuid,uuid,uuid,uuid,integer,uuid)'::regprocedure,
     'insert into public.template_versions(', 'update private.event_map_halls c set draft_id = v_effective_id',
     'v_version_id := private.find_or_publish_event_template_version(p_team_id,p_event_id,v_map.hall_id,v_name,1,
       v_cells,v_units,v_rules,v_background,v_groups,v_zoom_rule,v_label_style,v_content_hash);'),
    ('private.reformat_event_map(public.event_maps,text,uuid)'::regprocedure,
     'select id into target_template from public.map_templates', 'insert into private.event_map_replacements(',
     'next_version:=private.find_or_publish_event_template_version(m.team_id,m.event_id,m.hall_id,m.name,v.schema_version,
       v.cells,units,rules,v.background,v.groups,v.zoom_rule,v.label_style,next_hash);')
  ) p(fn,first_line,next_line,allocation) loop
    select prosrc,pg_get_functiondef(oid) into strict body,ddl from pg_proc where oid=patch.fn;
    start_at:=strpos(body,patch.first_line);
    stop_at:=strpos(body,patch.next_line);
    if start_at=0 or stop_at<=start_at or strpos(substr(body,start_at+1),patch.first_line)>0
      or strpos(substr(body,stop_at+1),patch.next_line)>0
      or (patch.allocation like 'v_version_id%' and strpos(substr(body,stop_at),'perform private.record_activity_map_format(')=0) then
      raise exception 'Unexpected publication block in %',patch.fn;
    end if;
    execute replace(ddl,body,substr(body,1,start_at-1)||patch.allocation||chr(10)||'  '||substr(body,stop_at));
  end loop;
end $publish$;

-- Path lookups used to be anchored by the original booth ID.
create index if not exists booth_task_note_paths_lookup on private.booth_task_notes using gin(image_paths);
create index if not exists task_joined_booth_paths_lookup on private.task_joined_booths using gin(image_paths);

-- A shared note is readable through any authorized referencing day. Keep the
-- original write/portal/product predicates and Storage policy entry point.
do $reads$
declare fn regprocedure:='private.field_demand_image_allowed(text,boolean)'::regprocedure;
  ddl text:=pg_get_functiondef(fn);
begin
  if strpos(ddl,'and n.event_booth_id=parts[3]::uuid')=0 or strpos(ddl,'and j.booth_a_id=parts[3]::uuid')=0 then
    raise exception 'Unexpected note read predicates';
  end if;
  execute replace(replace(ddl,'and n.event_booth_id=parts[3]::uuid',''),'and j.booth_a_id=parts[3]::uuid','');
end $reads$;

create function private.event_catalog_image_allowed(p_team uuid,p_event uuid,p_path text,p_actor uuid)
returns boolean language plpgsql stable security invoker set search_path='' as $$
declare parts text[]:=private.task_entry_image_path(p_path); obj private.media_objects;
  portal text[]:=private.customer_portal_demand_image_path(p_path);
begin
  if portal is not null then
    -- Portal product access alone must never authorize copying a portal photo.
    if (portal[1],portal[2]) is distinct from (p_team::text,p_event::text) then return false; end if;
  elsif (parts[1],parts[2],parts[4]) is distinct from (p_team::text,p_event::text,'note'::text) then
    return false;
  end if;
  select * into obj from private.media_objects
    where logical_bucket='stallrun-demand-images' and logical_path=p_path;
  if found and (obj.status<>'ready' or obj.storage_deleted_at is not null or
    obj.team_id is distinct from p_team or obj.event_id is distinct from p_event) then return false; end if;
  if portal is not null then
    return exists(select from private.booth_task_notes n
      where (n.team_id,n.event_id)=(p_team,p_event) and n.image_paths ? p_path
        and private.can_operate_event_day(p_team,p_event,p_actor,private.event_booth_day(p_team,p_event,n.event_booth_id)))
      or exists(select from private.task_joined_booths j
      where (j.team_id,j.event_id)=(p_team,p_event) and j.image_paths ? p_path
        and private.can_operate_event_day(p_team,p_event,p_actor,private.event_booth_day(p_team,p_event,j.booth_a_id)));
  end if;
  -- Includes legacy notes without an S3 registry row. The original booth can
  -- have been detached, so authority follows the remaining references.
  if private.field_demand_image_allowed(p_path,false) then return true; end if;
  -- Unattached uploads must still belong to the caller on a visible source day.
  return obj.id is not null and obj.owner_id=p_actor and parts[5]=p_actor::text and exists(
    select from public.event_booths b join public.event_maps m on m.id=b.event_map_id
    where (b.team_id,b.event_id)=(p_team,p_event) and b.id=parts[3]::uuid and b.is_current_unit
      and private.can_operate_event_day(p_team,p_event,p_actor,m.event_day));
end $$;
revoke all on function private.event_catalog_image_allowed(uuid,uuid,text,uuid) from public,anon,authenticated,service_role;

-- Both catalog edit paths and entry call this validator. Do not relax task image ownership.
create or replace function private.task_entry_images(p_paths jsonb,p_team_id uuid,p_event_id uuid,p_booth_id uuid,p_target text,p_actor uuid)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare v_path text; v_parts text[];
begin
  if jsonb_typeof(p_paths) is distinct from 'array' then
    raise exception 'Provide a list of attached images.' using errcode='22023';
  end if;
  if jsonb_array_length(p_paths)>10 or exists(select 1 from jsonb_array_elements(p_paths) image where jsonb_typeof(image)<>'string')
    or (select count(distinct value) from jsonb_array_elements_text(p_paths))<>jsonb_array_length(p_paths) then
    raise exception 'Up to ten distinct images are allowed.' using errcode='22023';
  end if;
  for v_path in select value from jsonb_array_elements_text(p_paths) loop
    v_parts:=private.task_entry_image_path(v_path);
    if p_target='note' then
      if private.event_catalog_image_allowed(p_team_id,p_event_id,v_path,p_actor) then continue; end if;
      if private.customer_portal_demand_image_path(v_path) is not null
        and (split_part(v_path,'/',2),split_part(v_path,'/',3))=(p_team_id::text,p_event_id::text) then
        raise exception 'An attached portal image is unavailable.' using errcode='23503';
      end if;
      -- Legacy native Storage uploads have no media_objects row.
      if exists(select from private.media_objects where logical_bucket='stallrun-demand-images' and logical_path=v_path)
        or (v_parts[1],v_parts[2],v_parts[3],v_parts[4],v_parts[5]) is distinct from
          (p_team_id::text,p_event_id::text,p_booth_id::text,p_target,p_actor::text)
        or not exists(select from private.media_storage_objects o where o.bucket_id='stallrun-demand-images'
          and o.name=v_path and o.owner_id=p_actor::text and o.archived_at is null and not coalesce(o.is_delete_marker,false)) then
        raise exception 'Unavailable catalog path.' using errcode='22023';
      end if;
    elsif (v_parts[1],v_parts[2],v_parts[3],v_parts[4],v_parts[5]) is distinct from
        (p_team_id::text,p_event_id::text,p_booth_id::text,p_target,p_actor::text)
      or not exists(select 1 from private.media_storage_objects o where o.bucket_id='stallrun-demand-images' and o.name=v_path
        and o.owner_id=p_actor::text and o.archived_at is null and not coalesce(o.is_delete_marker,false)) then
      raise exception 'An attached image is unavailable.' using errcode='23503';
    end if;
  end loop;
  return p_paths;
end $$;
revoke all on function private.task_entry_images(jsonb,uuid,uuid,uuid,text,uuid) from public,anon,authenticated,service_role;

-- Only manage staged note objects here. Portal/private task media have their own lifecycle.
create function private.release_unused_catalog_images() returns trigger
language plpgsql volatile security invoker set search_path='' as $$
declare kept jsonb:='[]';
begin
  if tg_op='UPDATE' then
    if new.image_paths is not distinct from old.image_paths then return null; end if;
    kept:=coalesce(new.image_paths,'[]');
  end if;
  update private.media_objects o set status='discarded',discarded_at=clock_timestamp()
    from jsonb_array_elements_text(old.image_paths) removed(path)
    where (o.team_id,o.event_id)=(old.team_id,old.event_id) and o.status='ready'
      and o.logical_bucket='stallrun-demand-images' and o.logical_path=removed.path
      and (private.task_entry_image_path(removed.path))[4]='note' and not (kept ? removed.path)
      and not exists(select from private.booth_task_notes n where (n.team_id,n.event_id)=(old.team_id,old.event_id)
        and n.image_paths ? removed.path)
      and not exists(select from private.task_joined_booths j where (j.team_id,j.event_id)=(old.team_id,old.event_id)
        and j.image_paths ? removed.path)
      and not exists(select from public.booth_tasks t where (t.team_id,t.event_id)=(old.team_id,old.event_id)
        and (t.field_request_images ? removed.path or t.field_product_images ? removed.path or t.field_order_note_images ? removed.path));
  return null;
end $$;
revoke all on function private.release_unused_catalog_images() from public,anon,authenticated,service_role;
create trigger release_unused_catalog_images after update of image_paths or delete on private.booth_task_notes
  for each row when (old.image_paths<>'[]'::jsonb) execute function private.release_unused_catalog_images();
create trigger release_unused_catalog_images after update of image_paths or delete on private.task_joined_booths
  for each row when (old.image_paths<>'[]'::jsonb) execute function private.release_unused_catalog_images();

-- Called under the existing event/member lock, after source edits, before the
-- change and receipt. A target is a current physical unit, never a client UUID.
create function private.sync_booth_to_event_days(
  team uuid,ev uuid,actor uuid,source_id uuid,source_pair uuid,days jsonb
) returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare
  src record; dest public.event_booths; partner uuid; pair_id uuid;
  label text; url_ text; note_ text; paths jsonb; partner_code text;
  item jsonb; d date; synced date[]:='{}'; skipped date[]:='{}'; changes jsonb:='[]';
begin
  if jsonb_typeof(days) is distinct from 'array' then
    raise exception 'Expected an array of activity dates.' using errcode='22023';
  end if;
  select b.*,m.event_day,m.hall_id into strict src from public.event_booths b
    join public.event_maps m on (m.team_id,m.event_id,m.id)=(team,ev,b.event_map_id)
    where (b.team_id,b.event_id,b.id)=(team,ev,source_id) and b.is_current_unit;
  select c.booth_name into label from private.activity_booth_circles c
    where (c.team_id,c.event_id,c.event_booth_id)=(team,ev,source_id) and c.joined_booth_id is not distinct from source_pair;
  if source_pair is null then
    select private.effective_booth_info_url(src.info_url,src.info_url_cleared,
      (select b.booth_url from private.demand_booth_details b where (b.team_id,b.event_id,b.event_booth_id)=(team,ev,source_id))) into url_;
    select n.note,n.image_paths into note_,paths from private.booth_task_notes n
      where (n.team_id,n.event_id,n.event_booth_id)=(team,ev,source_id);
  else
    select private.effective_booth_info_url(j.info_url,j.info_url_cleared,b.booth_url),j.note,j.image_paths,u.normalized_booth_code
      into strict url_,note_,paths,partner_code from private.task_joined_booths j
      join public.event_booths u on u.id=j.booth_b_id and u.is_current_unit
      left join private.demand_joined_booth_details b on (b.team_id,b.event_id,b.joined_booth_id)=(team,ev,j.id)
      where (j.team_id,j.event_id,j.id,j.booth_a_id)=(team,ev,source_pair,source_id);
  end if;
  paths:=coalesce(paths,'[]');
  note_:=coalesce(note_,'');
  if exists(select from jsonb_array_elements_text(paths) image(path)
    where private.event_catalog_image_allowed(team,ev,path,actor) is not true) then
    raise exception 'Unavailable catalog path.' using errcode='22023';
  end if;
  for item in select value from jsonb_array_elements(days) loop
    if jsonb_typeof(item)<>'string' or item#>>'{}' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      raise exception 'Invalid sync date.' using errcode='22023';
    end if;
    begin
      d:=(item#>>'{}')::date;
    exception when datetime_field_overflow or invalid_datetime_format then
      raise exception 'Invalid sync date.' using errcode='22023';
    end;
    if d=src.event_day or d=any(synced) or d=any(skipped) or not exists(
      select from public.event_days e where (e.team_id,e.event_id,e.day)=(team,ev,d)) then
      raise exception 'Choose distinct other activity dates.' using errcode='22023';
    end if;
    if private.can_operate_event_day(team,ev,actor,d) is not true or not private.task_entry_day_open(team,ev,d) then
      skipped:=array_append(skipped,d); continue;
    end if;
    select b.* into dest from public.event_maps m join public.event_booths b
      on (b.team_id,b.event_id,b.event_map_id)=(team,ev,m.id)
      where (m.team_id,m.event_id,m.hall_id,m.event_day)=(team,ev,src.hall_id,d)
        and b.is_current_unit and b.normalized_booth_code=src.normalized_booth_code;
    if not found then skipped:=array_append(skipped,d); continue; end if;
    pair_id:=null;
    begin
      if source_pair is not null then
        select b.id into partner from public.event_booths b where b.event_map_id=dest.event_map_id
          and b.cell_key=dest.cell_key and b.is_current_unit and b.normalized_booth_code=partner_code;
        if not found then skipped:=array_append(skipped,d); continue; end if;
        pair_id:=private.ensure_task_joined_booth(dest,partner);
      end if;
      perform private.check_task_booth_overlap(team,ev,dest.id,pair_id,null);
    exception when exclusion_violation or invalid_parameter_value or no_data_found then
      skipped:=array_append(skipped,d); continue;
    end;
    if label is null then
      delete from private.activity_booth_circles c where (c.team_id,c.event_id,c.event_booth_id)=(team,ev,dest.id)
        and c.joined_booth_id is not distinct from pair_id;
    else
      insert into private.activity_booth_circles as c(team_id,event_id,event_booth_id,joined_booth_id,booth_name)
        values(team,ev,dest.id,pair_id,label)
        on conflict (team_id,event_id,event_booth_id,joined_booth_id) do update set booth_name=excluded.booth_name
          where c.booth_name is distinct from excluded.booth_name;
    end if;
    if pair_id is null then
      update public.event_booths set info_url=url_,info_url_cleared=url_ is null
        where id=dest.id and (info_url,info_url_cleared) is distinct from (url_,url_ is null);
      insert into private.booth_task_notes as n(team_id,event_id,event_booth_id,note,image_paths,version)
        values(team,ev,dest.id,note_,paths,1)
        on conflict(team_id,event_id,event_booth_id) do update set note=excluded.note,image_paths=excluded.image_paths,version=n.version+1
        where (n.note,n.image_paths) is distinct from (excluded.note,excluded.image_paths);
    else
      update private.task_joined_booths j set info_url=url_,info_url_cleared=url_ is null,
        note=note_,image_paths=paths,version=coalesce(j.version,0)+1
        where j.id=pair_id and (j.info_url,j.info_url_cleared,j.note,j.image_paths)
          is distinct from (url_,url_ is null,note_,paths);
    end if;
    synced:=array_append(synced,d);
    changes:=changes||jsonb_build_object('entity','event_booth','entityId',coalesce(pair_id,dest.id),'eventDay',d,'action','upsert');
  end loop;
  return jsonb_build_object('syncedDays',synced,'skippedSyncDays',skipped,'changes',changes);
end $$;
revoke all on function private.sync_booth_to_event_days(uuid,uuid,uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;

-- Keep existing invoker RPCs and their private implementation ACLs intact.
-- The original payload hash includes the requested days. Replay returns above
-- the hook, even for a sync-only edit where every target was skipped.
do $commands$
declare fn regprocedure; ddl text; body text; patched text; is_edit boolean; anchor text; call_args text;
begin
  foreach fn in array array['private.task_entry_add(uuid,uuid,uuid,jsonb)'::regprocedure,
    'private.task_booth_edit(uuid,uuid,uuid,jsonb)'::regprocedure] loop
    select prosrc,pg_get_functiondef(oid),proname='task_booth_edit' into strict body,ddl,is_edit from pg_proc where oid=fn;
    patched:=replace(body,'v_response jsonb;','v_response jsonb; v_sync jsonb:=''{}'';');
    if is_edit then
      patched:=replace(patched,'''catalogImages'', ''items'']','''catalogImages'', ''items'', ''syncBoothToEventDays'']');
      patched:=replace(patched,'''boothInfoUrl'', ''catalogImages'']','''boothInfoUrl'', ''catalogImages'', ''syncBoothToEventDays'']');
      patched:=replace(patched,'''boothNote'', ''catalogImages'']) then','''boothNote'', ''catalogImages'', ''syncBoothToEventDays'']) then');
      anchor:='if v_changes = ''[]''::jsonb then';
      call_args:='v_location.mapped_booth_id,v_location.joined_booth_id';
    else
      anchor:='insert into public.event_changes(';
      call_args:='v_booth.id,v_joined_id';
    end if;
    if strpos(patched,anchor)=0 or strpos(substr(patched,strpos(patched,anchor)+1),anchor)>0
      or strpos(patched,'v_sync jsonb')=0 or strpos(patched,'insert into public.operation_receipts(')=0 then
      raise exception 'Unexpected task sync entry point in %',fn;
    end if;
    patched:=replace(patched,anchor,format($hook$if p_command ? 'syncBoothToEventDays' then
    v_sync:=private.sync_booth_to_event_days(p_team_id,p_event_id,v_actor,%s,p_command->'syncBoothToEventDays');
    v_changes:=v_changes||(v_sync->'changes');
    if v_changes='[]'::jsonb then
      v_changes:=jsonb_build_array(jsonb_build_object('entity','event_booth','entityId',p_command->>'boothId','action','upsert'));
    end if;
  end if;
  $hook$,call_args)||anchor);
    patched:=replace(patched,'insert into public.operation_receipts(',
      'v_response:=v_response||(v_sync-''changes''); insert into public.operation_receipts(');
    execute replace(ddl,body,patched);
  end loop;
  -- The outer RPC normally rebuilds the response if it bumps the revision
  -- again for an order photo. Merge those two keys into the inner receipt.
  fn:='private.task_booth_edit_with_order_images(uuid,uuid,uuid,jsonb)'::regprocedure;
  select prosrc,pg_get_functiondef(oid) into strict body,ddl from pg_proc where oid=fn;
  anchor:='result := jsonb_build_object(''revision'', rev::text, ''taskIds'', (result->''taskIds'') || ids);';
  if strpos(body,anchor)=0 then raise exception 'Unexpected order photo receipt'; end if;
  patched:=replace(body,anchor,replace(anchor,'result := ','result := result || '));
  execute replace(ddl,body,patched);
end $commands$;

create or replace function public.task_entry_booth_meta(p_team_id uuid, p_event_id uuid, p_booth_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_full boolean; v_days date[]; v_target record; v_meta jsonb; candidates jsonb; pairs jsonb;
begin
  select has_full,allowed_days into v_full,v_days
  from private.event_user_day_scope(p_team_id,p_event_id,private.member_actor());
  if not coalesce(v_full,false) and coalesce(cardinality(v_days),0)=0 then
    raise exception 'This activity is unavailable.' using errcode='42501';
  end if;
  select b.id,b.normalized_booth_code,b.unit_prefix,b.unit_number,b.unit_suffix,b.cell_key,
    m.id map_id,m.hall_id,m.event_day,e.last_revision into v_target
  from (
    select * from public.event_booths
    where (team_id,event_id)=(p_team_id,p_event_id) and is_current_unit
      and id=coalesce((select booth_a_id from private.task_joined_booths
        where (team_id,event_id,id)=(p_team_id,p_event_id,p_booth_id)),p_booth_id)
    offset 0
  ) b
  join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
  join public.events e on (e.team_id,e.id)=(m.team_id,m.event_id)
  join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
  join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
  where v_full or m.event_day=any(v_days);
  if not found then raise exception 'Booth is unavailable.' using errcode='42501'; end if;
  select payload into strict v_meta from private.catalog_booth_metadata(
    p_team_id,p_event_id,array[v_target.map_id],false,true,v_target.id);
  -- Scope the indexed physical lookups before evaluating private metadata.
  -- Expose pair candidates separately for the first entry on a new joined booth.
  with siblings as materialized (
    select m.id map_id,m.event_day,b.id,b.normalized_booth_code
    from public.event_maps m cross join lateral (
      -- The map/code key is unique across current AND historical rows. Filter
      -- after the lookup to avoid scanning the partial map-order indexes on
      -- freshly published (not yet analyzed) maps.
      select id,normalized_booth_code,is_current_unit from public.event_booths b
      where (b.team_id,b.event_id,b.event_map_id,b.normalized_booth_code)
        =(p_team_id,p_event_id,m.id,v_target.normalized_booth_code)
      limit 1
    ) b
    where b.is_current_unit and (m.team_id,m.event_id,m.hall_id)=(p_team_id,p_event_id,v_target.hall_id)
      and m.event_day<>v_target.event_day and (v_full or m.event_day=any(v_days))
  ), points as materialized (
    select s.*,x.payload from siblings s cross join lateral private.catalog_booth_metadata(
      p_team_id,p_event_id,array[s.map_id],false,true,s.id) x
  ), options as (
    select p.event_day,q.pair,jsonb_build_object('day',p.event_day,'mapId',p.map_id,'boothId',q.data->'id',
      'code',coalesce(q.data->>'code',p.normalized_booth_code),'boothName',q.data->'boothName',
      'boothInfoUrl',q.data->'boothInfoUrl','boothURL',q.data->'boothURL','note',q.data->'note',
      'catalogImages',q.data->'catalogImages','existingProducts',q.data->'existingProducts',
      'boothCodes',q.data->'boothCodes') entry
    from points p cross join lateral (values(false,p.payload),(true,p.payload->'joinedBooth')) q(pair,data)
    where (not q.pair or (q.data#>>'{boothCodes,0}'=v_target.normalized_booth_code and
      (v_target.id=p_booth_id or q.data->'boothCodes'=v_meta#>'{joinedBooth,boothCodes}')))
      and (nullif(q.data->>'boothName','') is not null or nullif(q.data->>'boothInfoUrl','') is not null
        or nullif(q.data#>>'{note,text}','') is not null or jsonb_array_length(q.data->'catalogImages')>0
        or jsonb_array_length(q.data->'existingProducts')>0)
  )
  select coalesce(jsonb_agg(entry order by event_day) filter(where not pair),'[]'),
         coalesce(jsonb_agg(entry order by event_day) filter(where pair),'[]')
    into candidates,pairs from options;
  return jsonb_build_object('crossDayBooths',case when v_target.id=p_booth_id then candidates else pairs end,
    'revision',v_target.last_revision::text,'mapId',v_target.map_id,'day',v_target.event_day,
    'booth',v_meta||jsonb_build_object('code',v_target.normalized_booth_code,'prefix',v_target.unit_prefix,
      'number',v_target.unit_number,'suffix',v_target.unit_suffix,'cellId',v_target.cell_key))
    || case when v_target.id=p_booth_id and pairs<>'[]' then jsonb_build_object('crossDayJoinedBooths',pairs) else '{}'::jsonb end;
end;
$$;
revoke all on function public.task_entry_booth_meta(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.task_entry_booth_meta(uuid,uuid,uuid) to authenticated;

-- Invoker wrappers and Storage RLS depend on the pre-existing authenticated
-- privileges of these entry points. Do not grant access to any new private helper.
revoke all on function private.apply_activity_map_for_day_impl(uuid,uuid,uuid,uuid,integer,integer,uuid,date,boolean),
  private.reformat_event_map(public.event_maps,text,uuid) from public,anon,authenticated,service_role;
revoke all on function private.replace_event_map(uuid,uuid,uuid,uuid,uuid,integer,uuid),
  private.task_entry_add(uuid,uuid,uuid,jsonb),private.task_booth_edit(uuid,uuid,uuid,jsonb),
  private.task_booth_edit_with_order_images(uuid,uuid,uuid,jsonb),
  private.field_demand_image_allowed(text,boolean) from public,anon,service_role;

notify pgrst, 'reload schema';
commit;
