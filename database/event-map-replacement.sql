-- A published activity-day map can adopt another pinned revision of the same hall.
-- Keep live map and booth identities while recording the previous exact publication.
begin;

create table private.event_map_replacements (
  team_id uuid not null,
  event_id uuid not null,
  map_id uuid not null,
  previous_version_id uuid not null,
  replacement_version_id uuid not null,
  source_template_id uuid not null,
  source_template_revision integer not null,
  previous_map jsonb not null,
  previous_booths jsonb not null,
  replaced_by uuid not null,
  replaced_at timestamptz not null default clock_timestamp(),
  transaction_id bigint not null default txid_current(),
  primary key (team_id,event_id,map_id,previous_version_id),
  foreign key (team_id,event_id,map_id) references public.event_maps(team_id,event_id,id),
  foreign key (team_id,previous_version_id) references public.template_versions(team_id,id),
  foreign key (team_id,replacement_version_id) references public.template_versions(team_id,id),
  foreign key (team_id,event_id,source_template_id,source_template_revision)
    references private.activity_map_templates(team_id,event_id,template_id,template_revision),
  foreign key (team_id,replaced_by) references public.team_members(team_id,user_id)
);
alter table private.event_map_replacements enable row level security;
revoke all on private.event_map_replacements from public,anon,authenticated;
create trigger event_map_replacements_immutable before update or delete on private.event_map_replacements
  for each row execute function private.reject_mutation();

-- Two codes can exchange cells. Validate the final projection instead of the
-- intermediate order in which PostgreSQL updates its rows.
alter table public.event_booths
  drop constraint event_booths_team_id_event_id_event_map_id_normalized_booth_key,
  drop constraint event_booths_team_id_event_id_event_map_id_cell_key_unit_su_key,
  add constraint event_booths_map_code_key unique (team_id,event_id,event_map_id,normalized_booth_code) deferrable,
  add constraint event_booths_map_cell_suffix_key unique (team_id,event_id,event_map_id,cell_key,unit_suffix) deferrable;

create or replace function private.guard_event_map_calendar() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if tg_op='UPDATE' then
    if old.event_day is null and new.event_day is not null
      and (to_jsonb(new)-'event_day')=(to_jsonb(old)-'event_day')
      and new.event_day=(select min(d.day) from public.event_days d where (d.team_id,d.event_id)=(old.team_id,old.event_id)) then
      return new;
    end if;
    if (to_jsonb(new)-array['template_version_id','name','template_snapshot','template_content_hash'])
        =(to_jsonb(old)-array['template_version_id','name','template_snapshot','template_content_hash'])
      and exists (select 1 from private.event_map_replacements r
        where (r.team_id,r.event_id,r.map_id,r.previous_version_id,r.replacement_version_id)
          =(old.team_id,old.event_id,old.id,old.template_version_id,new.template_version_id)
          and r.transaction_id=txid_current()
          and r.replacement_version_id::text=current_setting('stallrun.map_replacement',true)) then
      return new;
    end if;
  end if;
  raise exception 'Immutable row in %.',tg_table_name using errcode='55000';
end;
$$;

create function private.guard_event_booth_replacement() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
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
drop trigger event_booth_immutable on public.event_booths;
create trigger event_booth_immutable before update or delete on public.event_booths
  for each row execute function private.guard_event_booth_replacement();
drop trigger event_booth_snapshot on public.event_booths;
create trigger event_booth_snapshot before insert or update on public.event_booths
  for each row execute function private.validate_booth_snapshot();
create trigger event_map_replace_copy before update of template_version_id on public.event_maps
  for each row when (new.template_version_id is distinct from old.template_version_id) execute function private.copy_map_snapshot();

create function private.event_map_replacement_source(p_map public.event_maps,p_template_id uuid,p_template_revision integer)
returns private.map_draft_versions
language plpgsql stable security invoker set search_path='' as $$
declare v_source private.map_draft_versions%rowtype;
begin
  select v.* into v_source from private.activity_map_templates p join private.map_draft_versions v
    on (v.team_id,v.draft_id,v.revision)=(p.team_id,p.template_id,p.template_revision)
    where (p.team_id,p.event_id,p.template_id,p.template_revision)
      =(p_map.team_id,p_map.event_id,p_template_id,p_template_revision)
      and v.hall_id=p_map.hall_id;
  if not found then raise exception 'Choose a pinned template revision for this hall.' using errcode='23503'; end if;
  return v_source;
end;
$$;

create function private.event_map_replacement_plan(p_map public.event_maps,p_units jsonb,p_rules jsonb)
returns jsonb language sql stable security invoker set search_path='' as $$
  with new_codes as (
    select u->>'code' as code from jsonb_array_elements(p_units) u
  ), old_booths as (
    select b.id,b.normalized_booth_code as old_code,
      count(s.id)>0 or exists(select 1 from private.demand_booth_details d
        where (d.team_id,d.event_id,d.event_booth_id)=(b.team_id,b.event_id,b.id))
        or exists(select 1 from private.demand_booth_customer_notes d
        where (d.team_id,d.event_id,d.event_booth_id)=(b.team_id,b.event_id,b.id)) as required,
      case when count(s.id)=0 then b.normalized_booth_code
        when count(distinct c.code)=1 and count(c.code)=count(s.id) then min(c.code) end as proposed_code
    from public.event_booths b left join public.source_requests s
      on (s.team_id,s.event_id,s.event_booth_id)=(b.team_id,b.event_id,b.id)
    left join new_codes c on c.code=private.demand_booth_code(s.requested_booth_code,p_rules)
    where (b.team_id,b.event_id,b.event_map_id)=(p_map.team_id,p_map.event_id,p_map.id)
    group by b.id
  ), required as (
    select b.*,count(*) over(partition by b.proposed_code) as proposals
    from old_booths b where b.required
  ), bindings as (
    select r.id,r.proposed_code as code from required r join new_codes c on c.code=r.proposed_code
    where r.proposals=1
    union all
    select b.id,b.old_code from old_booths b join new_codes c on c.code=b.old_code
    where not b.required and not exists(select 1 from required r where r.proposed_code=b.old_code)
  )
  select jsonb_build_object(
    'blocked',coalesce((select jsonb_agg(r.old_code order by r.old_code) from required r
      where not exists(select 1 from bindings b where b.id=r.id)),'[]'::jsonb),
    'matched_count',(select count(*) from required r join bindings b on b.id=r.id),
    'booth_count',jsonb_array_length(p_units),
    'bindings',coalesce((select jsonb_object_agg(b.code,b.id) from bindings b),'{}'::jsonb));
$$;

create function private.preview_event_map_replacement(
  p_team_id uuid,p_event_id uuid,p_map_id uuid,p_template_id uuid,p_template_revision integer
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_map public.event_maps%rowtype;
  v_source private.map_draft_versions%rowtype;
  v_plan jsonb;
begin
  perform private.member_actor();
  if p_event_id is null or not private.map_asset_capability(p_team_id,p_event_id,'write') then
    raise exception 'An active activity manager is required.' using errcode='42501';
  end if;
  select * into v_map from public.event_maps m where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,p_map_id);
  if not found then raise exception 'The published map is unavailable.' using errcode='23503'; end if;
  v_source := private.event_map_replacement_source(v_map,p_template_id,p_template_revision);
  v_plan := private.event_map_replacement_plan(v_map,
    private.derive_event_map_units(v_source.file->'cells',v_source.file->'numbering'),v_source.file->'numbering');
  return (v_plan-'bindings') || jsonb_build_object('template_version_id',v_map.template_version_id);
end;
$$;

create function private.replace_event_map(
  p_team_id uuid,p_event_id uuid,p_map_id uuid,p_expected_version_id uuid,
  p_template_id uuid,p_template_revision integer,p_operation_id uuid
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid;
  v_command constant text := 'replace_event_map';
  v_receipt public.operation_receipts%rowtype;
  v_map public.event_maps%rowtype;
  v_version public.template_versions%rowtype;
  v_source private.map_draft_versions%rowtype;
  v_name text;
  v_path text;
  v_cells jsonb;
  v_rules jsonb;
  v_groups jsonb;
  v_background jsonb;
  v_units jsonb;
  v_plan jsonb;
  v_payload_hash text;
  v_content_hash text;
  v_version_id uuid;
  v_revision bigint;
  v_result jsonb;
begin
  if p_event_id is null or p_map_id is null or p_expected_version_id is null or p_template_id is null
    or p_template_revision is null or p_operation_id is null then
    raise exception 'The map, expected version, template and operation are required.' using errcode='22023';
  end if;
  v_actor := private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  v_payload_hash := encode(sha256(convert_to(jsonb_build_array(
    p_map_id,p_expected_version_id,p_template_id,p_template_revision)::text,'UTF8')),'hex');
  select * into v_receipt from public.operation_receipts r
    where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if (v_receipt.actor_id,v_receipt.command_type,v_receipt.payload_hash) is distinct from (v_actor,v_command,v_payload_hash) then
      raise exception 'The operation ID was used with different content.' using errcode='22023';
    end if;
    return v_receipt.response;
  end if;
  if not exists (select 1 from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id)
    and e.status in ('draft','prepared','active')) then
    raise exception 'The activity no longer accepts maps.' using errcode='42501';
  end if;
  select * into v_map from public.event_maps m where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,p_map_id) for update;
  if not found then raise exception 'The published map is unavailable.' using errcode='23503'; end if;
  if v_map.template_version_id<>p_expected_version_id then
    raise exception 'The published map changed. Preview again.' using errcode='40001';
  end if;
  v_source := private.event_map_replacement_source(v_map,p_template_id,p_template_revision);
  v_name := btrim(v_source.file->>'name');
  v_cells := v_source.file->'cells';
  v_rules := v_source.file->'numbering';
  v_groups := coalesce(v_source.file->'groups','[]'::jsonb);
  v_background := coalesce(v_source.file->'background','{}'::jsonb);
  v_units := private.derive_event_map_units(v_cells,v_rules);
  perform private.validate_event_map_groups(v_cells,v_groups);
  v_plan := private.event_map_replacement_plan(v_map,v_units,v_rules);
  if v_plan->'blocked'<>'[]'::jsonb then
    raise exception 'Existing requests cannot be uniquely matched to the replacement map.' using errcode='23514';
  end if;
  if v_source.image_hash is not null then
    v_path := p_team_id::text||'/'||p_event_id::text||'/'||p_operation_id::text;
    if not exists (select 1 from storage.objects o where o.bucket_id='stallrun-event-maps' and o.name=v_path
      and o.owner_id=v_actor::text and o.archived_at is null and not coalesce(o.is_delete_marker,false)
      and o.metadata->>'mimetype' in ('image/png','image/jpeg','image/webp')
      and case when jsonb_typeof(o.metadata->'size')='number'
        then (o.metadata->>'size')::numeric between 1 and 8388608 else false end) then
      raise exception 'The map image has not been uploaded.' using errcode='23503';
    end if;
    v_background := v_background||jsonb_build_object('path',v_path);
  end if;
  select * into strict v_version from public.template_versions v where (v.team_id,v.id)=(p_team_id,v_map.template_version_id);
  v_content_hash := encode(sha256(convert_to((jsonb_build_object('schemaVersion',1,'cells',v_cells,
    'units',v_units,'rules',v_rules,'background',v_background)
    || case when v_groups='[]'::jsonb then '{}'::jsonb else jsonb_build_object('groups',v_groups) end)::text,'UTF8')),'hex');
  insert into public.template_versions(team_id,template_id,version,status,cells,units,rules,background,groups,content_hash,published_at)
    values (p_team_id,v_version.template_id,
      (select max(v.version)+1 from public.template_versions v where (v.team_id,v.template_id)=(p_team_id,v_version.template_id)),
      'published',v_cells,v_units,v_rules,v_background,v_groups,v_content_hash,now()) returning id into v_version_id;
  insert into private.event_map_replacements(team_id,event_id,map_id,previous_version_id,replacement_version_id,
      source_template_id,source_template_revision,previous_map,previous_booths,replaced_by)
    select p_team_id,p_event_id,v_map.id,v_map.template_version_id,v_version_id,p_template_id,p_template_revision,
      to_jsonb(v_map),coalesce(jsonb_agg(to_jsonb(b) order by b.normalized_booth_code),'[]'::jsonb),v_actor
    from public.event_booths b where (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,v_map.id);
  perform set_config('stallrun.map_replacement',v_version_id::text,true);
  update public.event_maps m set template_version_id=v_version_id,name=v_name where m.id=v_map.id;

  set constraints public.event_booths_map_code_key,public.event_booths_map_cell_suffix_key deferred;
  delete from public.event_booths b where (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,v_map.id)
    and not exists(select 1 from jsonb_each_text(v_plan->'bindings') x where x.value=b.id::text);
  update public.event_booths b set cell_key=u->>'cellId',unit_suffix=u->>'suffix',normalized_booth_code=u->>'code',geometry=u->'hitArea'
    from jsonb_array_elements(v_units) u
    where (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,v_map.id)
      and b.id=(v_plan->'bindings'->>(u->>'code'))::uuid;
  insert into public.event_booths(team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry)
    select p_team_id,p_event_id,v_map.id,u->>'cellId',u->>'suffix',u->>'code',u->'hitArea'
    from jsonb_array_elements(v_units) u where not (v_plan->'bindings' ? (u->>'code'));
  set constraints public.event_booths_map_code_key,public.event_booths_map_cell_suffix_key immediate;
  perform set_config('stallrun.map_replacement','',true);

  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values (p_team_id,p_event_id,p_operation_id,v_command,
      jsonb_build_array(jsonb_build_object('entity','event_map','entityId',v_map.id,'action','upsert')))
    returning revision into v_revision;
  v_result := jsonb_build_object('id',v_map.id,'hall_id',v_map.hall_id,'event_day',v_map.event_day,
    'booth_count',jsonb_array_length(v_units),'revision',v_revision::text);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values (p_team_id,p_event_id,p_operation_id,v_actor,v_command,v_payload_hash,'accepted',v_revision,v_result);
  return v_result;
end;
$$;

create function public.preview_event_map_replacement(
  p_team_id uuid,p_event_id uuid,p_map_id uuid,p_template_id uuid,p_template_revision integer
) returns jsonb language sql stable security invoker set search_path='' as $$
  select private.preview_event_map_replacement(p_team_id,p_event_id,p_map_id,p_template_id,p_template_revision);
$$;
create function public.replace_event_map(
  p_team_id uuid,p_event_id uuid,p_map_id uuid,p_expected_version_id uuid,
  p_template_id uuid,p_template_revision integer,p_operation_id uuid
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.replace_event_map(p_team_id,p_event_id,p_map_id,p_expected_version_id,p_template_id,p_template_revision,p_operation_id);
$$;
revoke all on function private.guard_event_booth_replacement(),
  private.event_map_replacement_source(public.event_maps,uuid,integer),
  private.event_map_replacement_plan(public.event_maps,jsonb,jsonb),
  private.preview_event_map_replacement(uuid,uuid,uuid,uuid,integer),
  private.replace_event_map(uuid,uuid,uuid,uuid,uuid,integer,uuid),
  public.preview_event_map_replacement(uuid,uuid,uuid,uuid,integer),
  public.replace_event_map(uuid,uuid,uuid,uuid,uuid,integer,uuid) from public,anon,authenticated;
grant execute on function private.preview_event_map_replacement(uuid,uuid,uuid,uuid,integer),
  private.replace_event_map(uuid,uuid,uuid,uuid,uuid,integer,uuid),
  public.preview_event_map_replacement(uuid,uuid,uuid,uuid,integer),
  public.replace_event_map(uuid,uuid,uuid,uuid,uuid,integer,uuid) to authenticated;

notify pgrst,'reload schema';
commit;
