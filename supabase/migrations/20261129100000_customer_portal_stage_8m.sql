-- Stage 8M: inherited room grants and controlled portal chat attachments.
begin;

alter table private.customer_portal_event_settings
  add column default_chat_permissions jsonb not null default '[]'::jsonb;
alter table private.customer_portal_profiles
  add column default_chat_permissions jsonb not null default '[]'::jsonb;
alter table private.customer_portal_links
  add column chat_permissions_override boolean not null default false;

update private.customer_portal_links l set chat_permissions_override=true
where exists (select from private.customer_portal_chat_permissions cp
  where (cp.team_id,cp.event_id,cp.link_id)=(l.team_id,l.event_id,l.id))
   or exists (select from private.customer_portal_events e
  where (e.team_id,e.event_id,e.link_id)=(l.team_id,l.event_id,l.id) and e.event_kind='chat_permissions_updated');

create function private.customer_portal_active_chat_grants(p_team_id uuid,p_event_id uuid,p_grants jsonb)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('roomId',r.id,'permission',g.permission) order by r.id),'[]'::jsonb)
  from jsonb_to_recordset(p_grants) g("roomId" uuid,permission text)
  join private.field_chat_rooms r on (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,g."roomId")
  where g.permission in ('read','write') and private.customer_portal_chat_room_active(r);
$$;

create function private.customer_portal_parse_chat_permissions(p_team_id uuid,p_event_id uuid,p_permissions jsonb)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare v_item jsonb; v_seen uuid[] := '{}'; v_room_id uuid; v_perm text;
begin
  if jsonb_typeof(p_permissions) is distinct from 'array' or jsonb_array_length(p_permissions)>200 then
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
  return private.customer_portal_active_chat_grants(p_team_id,p_event_id,p_permissions);
end $$;

create function private.customer_portal_effective_chat_permissions(l private.customer_portal_links)
returns table(room_id uuid,permission text) language sql stable security invoker set search_path = '' as $$
  select cp.room_id,cp.permission from private.customer_portal_chat_permissions cp
  join private.field_chat_rooms r on (r.team_id,r.event_id,r.id)=(cp.team_id,cp.event_id,cp.room_id)
  where l.chat_permissions_override and (cp.team_id,cp.event_id,cp.link_id)=(l.team_id,l.event_id,l.id)
    and cp.permission in ('read','write') and private.customer_portal_chat_room_active(r)
  union all
  select g."roomId",g.permission from private.customer_portal_event_settings s
  cross join lateral jsonb_to_recordset(private.customer_portal_active_chat_grants(
    s.team_id,s.event_id,s.default_chat_permissions)) g("roomId" uuid,permission text)
  where not l.chat_permissions_override and (s.team_id,s.event_id)=(l.team_id,l.event_id);
$$;

create or replace function private.clear_portal_chat_permissions_on_day_delete() returns trigger
language plpgsql security definer set search_path = '' as $$
declare removed_rooms text[];
begin
  select array_agg(r.id::text) into removed_rooms from private.field_chat_rooms r
    where (r.team_id,r.event_id,r.event_day)=(old.team_id,old.event_id,old.day);
  if removed_rooms is null then return old; end if;
  with removed as (
    delete from private.customer_portal_chat_permissions cp
    where (cp.team_id,cp.event_id)=(old.team_id,old.event_id) and cp.room_id::text=any(removed_rooms)
    returning cp.link_id
  )
  update private.customer_portal_links set revision=revision+1,updated_at=clock_timestamp()
    where id in (select link_id from removed);
  update private.customer_portal_event_settings s
    set default_chat_permissions=(select coalesce(jsonb_agg(g order by ord),'[]'::jsonb)
      from jsonb_array_elements(s.default_chat_permissions) with ordinality grants(g,ord)
      where not (g->>'roomId'=any(removed_rooms))), revision=s.revision+1, updated_at=clock_timestamp()
    where (s.team_id,s.event_id)=(old.team_id,old.event_id) and exists (
      select from jsonb_array_elements(s.default_chat_permissions) g where g->>'roomId'=any(removed_rooms));
  update private.customer_portal_profiles s
    set default_chat_permissions=(select coalesce(jsonb_agg(g order by ord),'[]'::jsonb)
      from jsonb_array_elements(s.default_chat_permissions) with ordinality grants(g,ord)
      where not (g->>'roomId'=any(removed_rooms))), revision=s.revision+1, updated_at=clock_timestamp()
    where (s.team_id,s.event_id)=(old.team_id,old.event_id) and exists (
      select from jsonb_array_elements(s.default_chat_permissions) g where g->>'roomId'=any(removed_rooms));
  return old;
end $$;

create or replace function private.customer_portal_event_settings_json(p_team_id uuid,p_event_id uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('configured',s.event_id is not null,'revision',coalesce(s.revision,0),
    'defaultAccessMode',coalesce(s.default_access_mode,'read_only'),
    'defaultExpiryDays',case when s.event_id is null then 30 else s.default_expiry_days end,
    'allowRealtimeImport',coalesce(s.allow_realtime_import,true),
    'cutoffLocked',coalesce(s.cutoff_locked,false),
    'defaultChatPermissions',private.customer_portal_active_chat_grants(s.team_id,s.event_id,s.default_chat_permissions),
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
    'defaultChatPermissions',private.customer_portal_active_chat_grants(p.team_id,p.event_id,p.default_chat_permissions),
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
  v_grants jsonb;
  v_allow_realtime boolean;
  v_cutoff_locked boolean;
begin
  v_result := private.customer_portal_replay(v_scope,p_operation_id,'event_settings_updated',v_hash);
  if v_result is not null then return v_result; end if;
  if p_expected_revision is null or p_expected_revision<0 or jsonb_typeof(p_settings) is distinct from 'object'
    or p_settings-array['defaultAccessMode','defaultExpiryDays','fieldPolicy','notice','sourceProfileId','allowRealtimeImport','cutoffLocked','defaultChatPermissions']<>'{}'::jsonb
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
  v_grants := case when p_settings ? 'defaultChatPermissions' then
    private.customer_portal_parse_chat_permissions(p_team_id,p_event_id,p_settings->'defaultChatPermissions')
    else coalesce(v_existing.default_chat_permissions,'[]'::jsonb) end;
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
    allow_realtime_import,cutoff_locked,default_chat_permissions,field_policy,
    notice_enabled,notice_title,notice_body,notice_images,notice_version,source_profile_id,source_profile_name,revision,updated_by,updated_at)
    values(p_team_id,p_event_id,p_settings->>'defaultAccessMode',v_expiry,v_allow_realtime,v_cutoff_locked,v_grants,p_settings->'fieldPolicy',
      v_notice.enabled,v_notice.title,v_notice.body,v_notice.images,v_notice_version,v_profile_id,v_profile_name,p_expected_revision+1,v_actor,clock_timestamp())
    on conflict (team_id,event_id) do update set default_access_mode=excluded.default_access_mode,
      default_expiry_days=excluded.default_expiry_days,allow_realtime_import=excluded.allow_realtime_import,
      default_chat_permissions=excluded.default_chat_permissions,cutoff_locked=excluded.cutoff_locked,field_policy=excluded.field_policy,notice_enabled=excluded.notice_enabled,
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
  v_grants jsonb;
  v_allow_realtime boolean;
  v_cutoff_locked boolean;
begin
  v_result := private.customer_portal_replay(v_scope,p_operation_id,'profile_saved',v_hash);
  if v_result is not null then return v_result; end if;
  if (p_profile_id is null and p_expected_revision is not null)
    or (p_profile_id is not null and coalesce(p_expected_revision,0)<1)
    or jsonb_typeof(p_payload) is distinct from 'object'
    or p_payload-array['name','description','isDefault','accessMode','defaultExpiryDays','fieldPolicy','notice','allowRealtimeImport','cutoffLocked','defaultChatPermissions']<>'{}'::jsonb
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
  v_grants := case when p_payload ? 'defaultChatPermissions' then
    private.customer_portal_parse_chat_permissions(p_team_id,p_event_id,p_payload->'defaultChatPermissions')
    else coalesce(v_profile.default_chat_permissions,'[]'::jsonb) end;
  v_allow_realtime := case when p_payload ? 'allowRealtimeImport'
    then (p_payload->>'allowRealtimeImport')::boolean else coalesce(v_profile.allow_realtime_import,true) end;
  v_cutoff_locked := case when p_payload ? 'cutoffLocked'
    then (p_payload->>'cutoffLocked')::boolean else coalesce(v_profile.cutoff_locked,false) end;
  if p_profile_id is null then
    insert into private.customer_portal_profiles(team_id,event_id,name,description,is_default,access_mode,default_expiry_days,
      allow_realtime_import,cutoff_locked,default_chat_permissions,field_policy,notice_enabled,notice_title,notice_body,notice_images,notice_version,created_by,updated_by)
      values(p_team_id,p_event_id,v_name,v_description,v_is_default,coalesce(p_payload->>'accessMode','editable'),v_expiry,
        v_allow_realtime,v_cutoff_locked,v_grants,p_payload->'fieldPolicy',v_notice.enabled,v_notice.title,v_notice.body,v_notice.images,v_notice.enabled::integer,v_actor,v_actor)
      returning * into v_profile;
  else
    update private.customer_portal_profiles set name=v_name,description=v_description,is_default=v_is_default,
      access_mode=coalesce(p_payload->>'accessMode','editable'),default_expiry_days=v_expiry,
      allow_realtime_import=v_allow_realtime,default_chat_permissions=v_grants,cutoff_locked=v_cutoff_locked,field_policy=p_payload->'fieldPolicy',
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
    'chatPermissionsOverride',l.chat_permissions_override,
    'chatPermissions', coalesce((
      select jsonb_agg(jsonb_build_object('roomId', cp.room_id, 'permission', cp.permission) order by cp.room_id)
      from private.customer_portal_effective_chat_permissions(l) cp
    ), '[]'::jsonb),
    'fieldPolicyOverride', l.field_policy_override, 'effectiveFieldPolicy', private.customer_portal_effective_field_policy(l),
    'noticeOverride', case when l.notice_override_enabled is not null then jsonb_build_object('enabled',l.notice_override_enabled,
      'title',l.notice_override_title,'body',l.notice_override_body,'images',l.notice_override_images,'version',l.notice_override_version) end,
    'effectiveNotice', private.customer_portal_effective_notice(l))
  from private.demand_customers c where (c.team_id, c.id) = (l.team_id, l.customer_id);
$$;

create or replace function private.set_customer_portal_chat_permissions(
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
  perform private.customer_portal_parse_chat_permissions(p_team_id,p_event_id,p_permissions);
  select * into v_link from private.customer_portal_links where (team_id,event_id,id)=(p_team_id,p_event_id,p_link_id) for update;
  if not found then raise exception 'This link is unavailable.' using errcode='42501'; end if;
  if v_link.revoked_at is not null then raise exception 'This link has been revoked.' using errcode='23514'; end if;
  if v_link.revision is distinct from p_expected_revision then raise exception 'Refresh this link before saving.' using errcode='40001'; end if;
  if not v_link.chat_permissions_override then
    insert into private.customer_portal_chat_permissions(team_id,event_id,link_id,room_id,permission,updated_by)
    select p_team_id,p_event_id,p_link_id,g.room_id,g.permission,v_actor
      from private.customer_portal_effective_chat_permissions(v_link) g;
  end if;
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
    set chat_permissions_override=true,updated_at=clock_timestamp(),updated_by=v_actor,revision=revision+1
    where id=p_link_id returning * into v_link;
  perform private.customer_portal_audit(v_link,'chat_permissions_updated',v_actor,
    jsonb_build_object('permissions',p_permissions));
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(v_scope,p_operation_id,'chat_permissions_updated',v_hash,
      jsonb_build_object('link',private.customer_portal_link_summary(v_link,false)));
  return jsonb_build_object('link',private.customer_portal_link_summary(v_link,true));
end $$;

drop function public.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamptz,boolean,uuid,integer,jsonb,jsonb);
drop function private.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamptz,boolean,uuid,integer,jsonb,jsonb);

drop function public.update_customer_portal_link(uuid,uuid,uuid,uuid,integer,text,timestamptz,text,jsonb,text,jsonb);
drop function private.update_customer_portal_link(uuid,uuid,uuid,uuid,integer,text,timestamptz,text,jsonb,text,jsonb);

drop function public.revoke_customer_portal_link(uuid,uuid,uuid,uuid,integer);
drop function private.revoke_customer_portal_link(uuid,uuid,uuid,uuid,integer);

drop function private.customer_portal_change_link(uuid,uuid,uuid,uuid,integer,text,text,timestamptz,text,jsonb,text,jsonb);

-- The shared task-entry helper trims name boundaries. Portal duplicate matching also
-- collapses the same Unicode whitespace inside imported names, preserving case.
create function private.customer_portal_name_for_match(p_name text) returns text
language sql immutable strict security invoker set search_path='' as $$
  select regexp_replace(private.task_entry_customer_name(p_name) collate "C",
    U&'[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+',' ','g');
$$;

create or replace function private.create_customer_portal_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,
  p_customer_id uuid default null,p_customer_name text default null,p_access_mode text default 'read_only',
  p_expires_at timestamptz default null,p_rotate boolean default false,
  p_expected_link_id uuid default null,p_expected_revision integer default null,
  p_field_policy_override jsonb default null,p_notice_override jsonb default null,
  p_realtime_mode text default 'keep',p_allow_realtime_import_override boolean default null,
  p_cutoff_locked boolean default null,p_chat_permissions_mode text default 'keep',p_chat_permissions jsonb default null,
  p_policy_mode text default null,p_notice_mode text default null) returns jsonb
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
      else jsonb_build_array(p_field_policy_override,p_notice_override) end
    || case when p_realtime_mode='keep' and p_allow_realtime_import_override is null and p_cutoff_locked is null
      and p_chat_permissions_mode='keep' and p_chat_permissions is null then '[]'::jsonb
      else jsonb_build_array(p_realtime_mode,p_allow_realtime_import_override,p_cutoff_locked,p_chat_permissions_mode,p_chat_permissions) end
    || case when coalesce(p_policy_mode,'keep')='keep' and coalesce(p_notice_mode,'keep')='keep' then '[]'::jsonb
      else jsonb_build_array(coalesce(p_policy_mode,'keep'),coalesce(p_notice_mode,'keep')) end);
  v_result jsonb;
  v_receipt jsonb;
  v_customer uuid:=p_customer_id;
  v_source_system text;
  v_existing private.customer_portal_links;
  v_grants jsonb;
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
  if (p_realtime_mode in ('keep','inherit','custom')) is not true
    or (p_realtime_mode='custom')<>(p_allow_realtime_import_override is not null)
    or (p_chat_permissions_mode in ('keep','inherit','custom')) is not true
    or (p_chat_permissions_mode='custom')<>(p_chat_permissions is not null) then
    raise exception 'Invalid override mode or value.' using errcode='22023';
  end if;
  if p_chat_permissions_mode='custom' then
    v_grants:=private.customer_portal_parse_chat_permissions(p_team_id,p_event_id,p_chat_permissions);
  end if;
  if coalesce(p_policy_mode,'keep') not in ('keep','inherit','custom') or coalesce(p_notice_mode,'keep') not in ('keep','inherit','custom')
    or (p_policy_mode='custom' and p_field_policy_override is null) or (p_policy_mode='inherit' and p_field_policy_override is not null)
    or (p_notice_mode='custom' and p_notice_override is null) or (p_notice_mode='inherit' and p_notice_override is not null) then
    raise exception 'Invalid policy or notice override mode or value.' using errcode='22023';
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
      and private.customer_portal_name_for_match(c.display_name)=private.customer_portal_name_for_match(v_name))
    limit 1;
    if p_customer_id is null then
      if found then raise exception using errcode='23505',message=v_duplicate_name; end if;
      raise exception 'Only team members can create new customer records.' using errcode='42501';
    elsif not found then
      raise exception 'This customer is unavailable.' using errcode='42501';
    end if;
  elsif p_customer_id is null then
    if exists(select from private.demand_customers c where c.team_id=p_team_id
      and private.customer_portal_name_for_match(c.display_name)=private.customer_portal_name_for_match(v_name)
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
    if p_notice_override is null and p_notice_mode is distinct from 'inherit' then
      perform private.customer_portal_check_image_access(v_existing.notice_override_images,p_team_id,p_event_id,v_actor);
    end if;
    update private.customer_portal_links set revoked_at=clock_timestamp(),revoked_by=v_actor,token_ciphertext=null,
      updated_at=clock_timestamp(),updated_by=v_actor,revision=revision+1 where id=v_existing.id;
  elsif found then
    raise exception 'A link already exists for this customer.' using errcode='23505';
  end if;
  v_policy_override:=coalesce(p_field_policy_override,case when p_rotate and p_policy_mode is distinct from 'inherit' then v_existing.field_policy_override end);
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
  elsif p_notice_mode='inherit' then
    v_existing.notice_override_enabled:=null;
    v_existing.notice_override_title:=null;
    v_existing.notice_override_body:=null;
    v_existing.notice_override_images:=null;
  end if;
  v_token:=private.customer_portal_random();
  insert into private.customer_portal_links(team_id,event_id,customer_id,access_mode,expires_at,token_hash,token_hint,
      token_ciphertext,created_by,updated_by,field_policy_override,
      notice_override_enabled,notice_override_title,notice_override_body,notice_override_images,notice_override_version,
      allow_realtime_import_override,cutoff_locked,chat_permissions_override)
    values(p_team_id,p_event_id,v_customer,p_access_mode,p_expires_at,private.customer_portal_digest(v_token),right(v_token,4),
      private.customer_portal_encrypt(v_token),v_actor,v_actor,v_policy_override,
      v_existing.notice_override_enabled,v_existing.notice_override_title,v_existing.notice_override_body,v_existing.notice_override_images,coalesce(v_existing.notice_override_version,0),
      case when p_realtime_mode='custom' then p_allow_realtime_import_override
        when p_rotate and p_realtime_mode='keep' then v_existing.allow_realtime_import_override end,
      coalesce(p_cutoff_locked,case when p_rotate then v_existing.cutoff_locked end,false),
      p_chat_permissions_mode='custom' or (p_rotate and p_chat_permissions_mode='keep' and v_existing.chat_permissions_override))
    returning * into v_link;
  if p_chat_permissions_mode='custom' then
    insert into private.customer_portal_chat_permissions(team_id,event_id,link_id,room_id,permission,updated_by)
    select v_link.team_id,v_link.event_id,v_link.id,g."roomId",g.permission,v_actor
      from jsonb_to_recordset(v_grants) g("roomId" uuid,permission text);
  elsif p_rotate and v_link.chat_permissions_override then
    insert into private.customer_portal_chat_permissions(team_id,event_id,link_id,room_id,permission,updated_by)
    select v_link.team_id,v_link.event_id,v_link.id,g.room_id,g.permission,v_actor
      from private.customer_portal_effective_chat_permissions(v_existing) g;
  end if;
  perform private.customer_portal_audit(v_link,case when p_rotate then 'link_rotated' else 'link_created' end,v_actor,
    jsonb_strip_nulls(jsonb_build_object('replacedLinkId',v_existing.id,'accessMode',p_access_mode,'expiresAt',p_expires_at)));
  v_receipt:=jsonb_build_object('link',private.customer_portal_link_summary(v_link,false),'token',null,'duplicate',true);
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(v_scope,p_operation_id,'link_created',v_hash,v_receipt);
  return jsonb_build_object('link',private.customer_portal_link_summary(v_link,true),'token',v_token,'duplicate',false);
end $$;

create or replace function private.customer_portal_change_link(p_team uuid,p_event uuid,p_op uuid,p_id uuid,p_version integer,
  p_kind text,p_mode text,p_expires timestamptz,
  p_policy_mode text default 'keep',p_field_policy_override jsonb default null,
  p_notice_mode text default 'keep',p_notice_override jsonb default null,
  p_realtime_mode text default 'keep',p_allow_realtime_import_override boolean default null,
  p_cutoff_locked boolean default null,p_chat_permissions_mode text default 'keep',p_chat_permissions jsonb default null) returns jsonb
language plpgsql volatile security invoker set search_path='' as $$
declare
  v_actor uuid:=private.customer_portal_manager(p_team,p_event);
  v_scope text:='manager:'||v_actor;
  v_hash text:=private.customer_portal_payload_hash(jsonb_build_array(p_team,p_event,p_id,p_version,p_mode,p_expires at time zone 'UTC')
    || case when p_policy_mode='keep' and p_notice_mode='keep' and p_field_policy_override is null and p_notice_override is null
      then '[]'::jsonb else jsonb_build_array(p_policy_mode,p_field_policy_override,p_notice_mode,p_notice_override) end
    || case when p_realtime_mode='keep' and p_allow_realtime_import_override is null and p_cutoff_locked is null
      and p_chat_permissions_mode='keep' and p_chat_permissions is null then '[]'::jsonb
      else jsonb_build_array(p_realtime_mode,p_allow_realtime_import_override,p_cutoff_locked,p_chat_permissions_mode,p_chat_permissions) end);
  v_grants jsonb;
  v_notice record;
  v_link private.customer_portal_links;
  v_result jsonb;
begin
  v_result:=private.customer_portal_replay(v_scope,p_op,p_kind,v_hash);
  if v_result is not null then
    if p_kind <> 'link_revoked' then
      select * into v_link from private.customer_portal_links where (team_id,event_id,id)=(p_team,p_event,p_id);
      if found and v_link.revoked_at is null and v_link.token_ciphertext is not null then
        return jsonb_set(v_result, '{link,token}', to_jsonb(private.customer_portal_decrypt(v_link.token_ciphertext)));
      end if;
    end if;
    return jsonb_set(v_result, '{link,token}', 'null'::jsonb);
  end if;
  select * into v_link from private.customer_portal_links where (team_id,event_id,id)=(p_team,p_event,p_id) for update;
  if not found then raise exception 'This link is unavailable.' using errcode='42501'; end if;
  if v_link.revoked_at is not null then raise exception 'This link has been revoked.' using errcode='23514'; end if;
  if p_kind <> 'link_revoked' and exists(select from private.demand_customers c
    where (c.team_id,c.id)=(p_team,v_link.customer_id)
      and private.customer_portal_is_temporary_customer(p_team,c.id,c.source_system)) then
    raise exception 'Temporary field additions cannot use share links.' using errcode='22023';
  end if;
  if v_link.revision is distinct from p_version then raise exception 'Refresh this link before saving.' using errcode='40001'; end if;
  if p_kind='link_revoked' then
    v_link.revoked_at:=clock_timestamp();
    v_link.revoked_by:=v_actor;
    v_link.token_ciphertext:=null;
  else
    perform private.customer_portal_settings(p_mode,case when p_expires is distinct from v_link.expires_at then p_expires end);
    if (p_policy_mode in ('keep','inherit','custom')) is not true or (p_notice_mode in ('keep','inherit','custom')) is not true
      or (p_policy_mode<>'custom' and p_field_policy_override is not null)
      or (p_notice_mode<>'custom' and p_notice_override is not null) then
      raise exception 'Invalid override mode or value.' using errcode='22023';
    end if;
    if p_policy_mode='custom' then
      if not private.customer_portal_valid_field_policy(p_field_policy_override) then
        raise exception 'Invalid field policy override.' using errcode='22023';
      end if;
      v_link.field_policy_override:=p_field_policy_override;
    elsif p_policy_mode='inherit' then
      v_link.field_policy_override:=null;
    end if;
    if p_notice_mode='custom' then
      select * into strict v_notice from private.customer_portal_parse_notice(p_notice_override,p_team,p_event,v_actor);
      if v_notice.enabled and (v_link.notice_override_enabled is distinct from true or v_link.notice_override_version=0
        or (v_link.notice_override_title,v_link.notice_override_body,v_link.notice_override_images) is distinct from (v_notice.title,v_notice.body,v_notice.images)) then
        v_link.notice_override_version:=v_link.notice_override_version+1;
      end if;
      v_link.notice_override_enabled:=v_notice.enabled;
      v_link.notice_override_title:=v_notice.title;
      v_link.notice_override_body:=v_notice.body;
      v_link.notice_override_images:=v_notice.images;
    elsif p_notice_mode='inherit' then
      v_link.notice_override_enabled:=null;
      v_link.notice_override_title:=null;
      v_link.notice_override_body:=null;
      v_link.notice_override_images:=null;
    else
      perform private.customer_portal_check_image_access(v_link.notice_override_images,p_team,p_event,v_actor);
    end if;
    if (p_realtime_mode in ('keep','inherit','custom')) is not true
      or (p_realtime_mode='custom')<>(p_allow_realtime_import_override is not null)
      or (p_chat_permissions_mode in ('keep','inherit','custom')) is not true
      or (p_chat_permissions_mode='custom')<>(p_chat_permissions is not null) then
      raise exception 'Invalid override mode or value.' using errcode='22023';
    end if;
    if p_chat_permissions_mode='custom' then
      v_grants:=private.customer_portal_parse_chat_permissions(p_team,p_event,p_chat_permissions);
    end if;
    if p_realtime_mode<>'keep' then
      v_link.allow_realtime_import_override:=p_allow_realtime_import_override;
    end if;
    v_link.cutoff_locked:=coalesce(p_cutoff_locked,v_link.cutoff_locked);
    if p_chat_permissions_mode<>'keep' then
      v_link.chat_permissions_override:=p_chat_permissions_mode='custom';
      delete from private.customer_portal_chat_permissions where link_id=v_link.id;
      if v_link.chat_permissions_override then
        insert into private.customer_portal_chat_permissions(team_id,event_id,link_id,room_id,permission,updated_by)
        select v_link.team_id,v_link.event_id,v_link.id,g."roomId",g.permission,v_actor
          from jsonb_to_recordset(v_grants) g("roomId" uuid,permission text);
      end if;
    end if;
    v_link.access_mode:=p_mode;
    v_link.expires_at:=p_expires;
  end if;
  update private.customer_portal_links set revoked_at=v_link.revoked_at,revoked_by=v_link.revoked_by,
    token_ciphertext=v_link.token_ciphertext,field_policy_override=v_link.field_policy_override,
    notice_override_enabled=v_link.notice_override_enabled,notice_override_title=v_link.notice_override_title,
    notice_override_body=v_link.notice_override_body,notice_override_images=v_link.notice_override_images,notice_override_version=v_link.notice_override_version,
    allow_realtime_import_override=v_link.allow_realtime_import_override,cutoff_locked=v_link.cutoff_locked,
    chat_permissions_override=v_link.chat_permissions_override,access_mode=v_link.access_mode,expires_at=v_link.expires_at,updated_at=clock_timestamp(),updated_by=v_actor,revision=revision+1
    where id=p_id returning * into v_link;
  perform private.customer_portal_audit(v_link,p_kind,v_actor,jsonb_build_object('accessMode',v_link.access_mode,'expiresAt',v_link.expires_at));
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(v_scope,p_op,p_kind,v_hash,jsonb_build_object('link',private.customer_portal_link_summary(v_link,false)));
  return jsonb_build_object('link',private.customer_portal_link_summary(v_link,true));
end $$;

create function private.update_customer_portal_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_link_id uuid,
  p_expected_revision integer,p_access_mode text,p_expires_at timestamptz default null,
  p_policy_mode text default 'keep',p_field_policy_override jsonb default null,
  p_notice_mode text default 'keep',p_notice_override jsonb default null,
  p_realtime_mode text default 'keep',p_allow_realtime_import_override boolean default null,
  p_cutoff_locked boolean default null,p_chat_permissions_mode text default 'keep',p_chat_permissions jsonb default null) returns jsonb
language sql volatile security definer set search_path='' as $$
  select private.customer_portal_change_link($1,$2,$3,$4,$5,'link_updated',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16);
$$;

create function public.update_customer_portal_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_link_id uuid,
  p_expected_revision integer,p_access_mode text,p_expires_at timestamptz default null,
  p_policy_mode text default 'keep',p_field_policy_override jsonb default null,
  p_notice_mode text default 'keep',p_notice_override jsonb default null,
  p_realtime_mode text default 'keep',p_allow_realtime_import_override boolean default null,
  p_cutoff_locked boolean default null,p_chat_permissions_mode text default 'keep',p_chat_permissions jsonb default null) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.update_customer_portal_link($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16);
$$;

create function public.create_customer_portal_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,
  p_customer_id uuid default null,p_customer_name text default null,p_access_mode text default 'read_only',
  p_expires_at timestamptz default null,p_rotate boolean default false,
  p_expected_link_id uuid default null,p_expected_revision integer default null,
  p_field_policy_override jsonb default null,p_notice_override jsonb default null,
  p_realtime_mode text default 'keep',p_allow_realtime_import_override boolean default null,
  p_cutoff_locked boolean default null,p_chat_permissions_mode text default 'keep',p_chat_permissions jsonb default null,
  p_policy_mode text default null,p_notice_mode text default null) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.create_customer_portal_link($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19);
$$;

create function private.revoke_customer_portal_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_link_id uuid,
  p_expected_revision integer) returns jsonb language sql volatile security definer set search_path='' as $$
  select private.customer_portal_change_link($1,$2,$3,$4,$5,'link_revoked',null,null);
$$;

create function public.revoke_customer_portal_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_link_id uuid,
  p_expected_revision integer) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.revoke_customer_portal_link($1,$2,$3,$4,$5);
$$;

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
  from private.customer_portal_effective_chat_permissions(v_link) cp
  join private.field_chat_rooms r on (r.team_id,r.event_id,r.id)=(v_link.team_id,v_link.event_id,cp.room_id)
  left join public.venues v on (v.team_id,v.id)=(r.team_id,r.venue_id);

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

  return jsonb_build_object('portal',jsonb_build_object('chatImagesSupported',true,'linkId',v_link.id,'eventName',v_event.name,
    'eventStatus',case when v_event.status='settling' then 'active' else v_event.status end,
    'eventClosed',v_closed,'eventFinalized',v_finalized,'customerName',v_customer,'accessMode',v_link.access_mode,'effectiveCanEdit',v_edit,
    'allowRealtimeImport',v_allow_realtime,'cutoffLocked',v_cutoff_locked,'writeLockReason',v_write_lock,
    'hasValidCustomerName',v_has_valid_name,'chatRooms',v_chat_rooms,
    'fieldPolicy',v_policy,'notice',v_notice,
    'expiresAt',v_link.expires_at,'tokenHint',v_link.token_hint,'revision',v_event.last_revision::text,'days',v_days,'frozenDays',v_frozen),
    'tasks',v_tasks,'catalog',case when v_edit and coalesce((v_policy->>'allowAdd')::boolean,true) then private.customer_portal_catalog(v_link.team_id,v_link.event_id,v_catalog_days) end);
end $$;

drop function public.customer_portal_list_chat_messages(text,uuid,bigint,bigint);
create function public.customer_portal_list_chat_messages(
  p_token text,p_room_id uuid,p_after bigint default null,p_before bigint default null,p_include_images boolean default false
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_link private.customer_portal_links:=private.customer_portal_resolve(p_token,false);
  v_messages jsonb;
begin
  if p_room_id is null or not exists(
    select 1 from private.customer_portal_effective_chat_permissions(v_link) cp where cp.room_id=p_room_id
  ) then
    raise exception 'This chat room is unavailable.' using errcode='42501';
  end if;
  if p_after is not null and p_before is not null then
    raise exception 'Choose one chat cursor.' using errcode='22023';
  end if;
  if p_after is not null then
    select coalesce(jsonb_agg(private.customer_portal_chat_message_json(m,v_link.customer_id,p_include_images is true) order by m.sequence),'[]'::jsonb)
    into v_messages from (
      select * from public.field_chat_messages
      where team_id=v_link.team_id and event_id=v_link.event_id and room_id=p_room_id and sequence>p_after
      order by sequence asc limit 50
    ) m;
  else
    select coalesce(jsonb_agg(private.customer_portal_chat_message_json(m,v_link.customer_id,p_include_images is true) order by m.sequence),'[]'::jsonb)
    into v_messages from (
      select * from public.field_chat_messages
      where team_id=v_link.team_id and event_id=v_link.event_id and room_id=p_room_id
        and (p_before is null or sequence<p_before)
      order by sequence desc limit 50
    ) m;
  end if;
  return v_messages;
end $$;

create function private.customer_portal_chat_image_path(p_path text) returns text[]
language sql immutable strict security invoker set search_path = '' as $$
  select regexp_match(
    p_path collate "C",
    '^portal/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-([0-9a-f]{64})\.(jpg|png|webp|gif)$'
  );
$$;

create or replace function private.can_access_field_chat_image(p_path text,p_upload boolean)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare
  v_parts text[];
  v_room uuid;
  v_message uuid;
begin
  if (select auth.jwt())->'is_anonymous' is distinct from 'false'::jsonb then
    return false;
  end if;
  v_parts:=private.customer_portal_chat_image_path(p_path);
  if v_parts is not null then
    if p_upload is distinct from false then return false; end if;
    return private.can_access_field_chat_room(v_parts[1]::uuid,v_parts[2]::uuid,v_parts[3]::uuid,(select auth.uid()))
      and exists(select from public.field_chat_messages m
        where (m.team_id,m.event_id,m.room_id)=(v_parts[1]::uuid,v_parts[2]::uuid,v_parts[3]::uuid)
          and m.author_kind='customer_portal' and cardinality(m.image_paths)>0 and m.image_paths @> array[p_path]);
  end if;
  if not private.field_chat_image_path(p_path) then return false; end if;
  v_parts:=string_to_array(p_path,'/');
  if cardinality(v_parts)=6 then
    v_room:=v_parts[4]::uuid;
    v_message:=v_parts[5]::uuid;
  else
    select r.id into v_room from private.field_chat_rooms r
      where (r.team_id,r.event_id,r.kind)=(v_parts[1]::uuid,v_parts[2]::uuid,'main');
    v_message:=v_parts[4]::uuid;
  end if;
  if not private.can_access_field_chat_room(v_parts[1]::uuid,v_parts[2]::uuid,v_room,(select auth.uid())) then return false; end if;
  if p_upload then return v_parts[3]=(select auth.uid())::text; end if;
  return exists(select 1 from public.field_chat_messages m
    where (m.team_id,m.event_id,m.room_id,m.id)=(v_parts[1]::uuid,v_parts[2]::uuid,v_room,v_message) and p_path=any(m.image_paths));
end;
$$;

create table private.customer_portal_chat_uploads (
  id uuid primary key,
  team_id uuid not null,
  event_id uuid not null,
  room_id uuid not null,
  link_id uuid not null references private.customer_portal_links(id),
  customer_id uuid not null,
  storage_path text not null unique check (private.customer_portal_chat_image_path(storage_path) is not null),
  sha256 text not null check (sha256 collate "C" ~ '^[0-9a-f]{64}$'),
  mime_type text not null check (mime_type in ('image/jpeg','image/png','image/webp','image/gif')),
  byte_size integer not null check (byte_size between 1 and 8388608),
  created_at timestamptz not null default now(),
  uploaded_at timestamptz,
  deleted_at timestamptz,
  storage_deleted_at timestamptz check (storage_deleted_at is null or deleted_at is not null),
  foreign key (team_id,event_id) references public.events(team_id,id),
  foreign key (team_id,event_id,room_id) references private.field_chat_rooms(team_id,event_id,id) on delete cascade,
  foreign key (team_id,customer_id) references private.demand_customers(team_id,id)
);
create index customer_portal_chat_upload_time_idx on private.customer_portal_chat_uploads(link_id,created_at desc);
create index customer_portal_chat_upload_active_idx on private.customer_portal_chat_uploads(team_id,event_id,room_id,link_id)
  where deleted_at is null;
create index customer_portal_chat_upload_cleanup_idx on private.customer_portal_chat_uploads(team_id,event_id,customer_id)
  where deleted_at is not null and storage_deleted_at is null;
create index if not exists field_chat_messages_portal_image_paths_idx on public.field_chat_messages using gin(image_paths)
  where cardinality(image_paths)>0;
alter table private.customer_portal_chat_uploads enable row level security;
revoke all on private.customer_portal_chat_uploads from public, anon, authenticated, service_role;
create policy deny_clients on private.customer_portal_chat_uploads for all to anon, authenticated using (false) with check (false);

create function private.customer_portal_chat_image_in_use(p_team_id uuid,p_event_id uuid,p_path text)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists(select from public.field_chat_messages m
    where (m.team_id,m.event_id)=(p_team_id,p_event_id)
      and cardinality(m.image_paths)>0 and m.image_paths @> array[p_path]);
$$;

create function private.customer_portal_chat_object_exists(p_path text)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists(select from storage.objects where bucket_id='stallrun-field-chat' and name=p_path
    and archived_at is null and not coalesce(is_delete_marker,false));
$$;

create function private.customer_portal_pending_chat_image_cleanup(p_link private.customer_portal_links, p_claimed jsonb)
returns table(path text, current_link boolean) language sql stable security invoker set search_path = '' as $$
  select u.storage_path, u.link_id=p_link.id
  from private.customer_portal_chat_uploads u
  where (u.team_id,u.event_id,u.customer_id)=(p_link.team_id,p_link.event_id,p_link.customer_id)
    and u.deleted_at is not null and u.storage_deleted_at is null and not (p_claimed ? u.storage_path)
    and not private.customer_portal_chat_image_in_use(u.team_id,u.event_id,u.storage_path)
  order by (u.link_id=p_link.id) desc,u.deleted_at,u.id
  limit (20-jsonb_array_length(p_claimed));
$$;

create function private.customer_portal_check_chat_image_write(p_link private.customer_portal_links,p_room_id uuid)
returns void language plpgsql stable security invoker set search_path = '' as $$
begin
  if p_link.access_mode<>'editable' then raise exception 'This share link is read-only.' using errcode='42501'; end if;
  if exists(select from public.events where (team_id,id)=(p_link.team_id,p_link.event_id) and status in ('closed','archived')) then
    raise exception 'This activity is closed.' using errcode='23514';
  end if;
  if private.customer_portal_effective_cutoff_locked(p_link) then
    raise exception 'This share link is cutoff locked.' using errcode='23514';
  end if;
  if not exists(select from private.customer_portal_effective_chat_permissions(p_link) g
    where g.room_id=p_room_id and g.permission='write') then
    raise exception 'Chat write access is unavailable for this room.' using errcode='42501';
  end if;
  if not exists(select from private.demand_customers c where (c.team_id,c.id)=(p_link.team_id,p_link.customer_id)
    and private.customer_portal_valid_customer_name(c.display_name) is not null) then
    raise exception 'A customer display name is required before sending chat messages.' using errcode='23514';
  end if;
end $$;

create function public.customer_portal_prepare_chat_image_upload(p_token text, p_room_id uuid, p_mime_type text,
  p_byte_size integer, p_sha256 text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_link private.customer_portal_links := private.customer_portal_resolve_locked(p_token);
  v_id uuid := gen_random_uuid(); v_path text; v_ext text; v_now timestamptz := clock_timestamp();
  v_cleanup_paths jsonb; v_link_has_cleanup boolean;
begin
  perform private.customer_portal_check_chat_image_write(v_link,p_room_id);
  v_ext:=case p_mime_type when 'image/jpeg' then 'jpg' when 'image/png' then 'png'
    when 'image/webp' then 'webp' when 'image/gif' then 'gif' end;
  if v_ext is null or p_byte_size is null or p_byte_size not between 1 and 8388608
    or p_sha256 is null or p_sha256 collate "C" !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid image type or byte size.' using errcode='22023';
  end if;
  update private.customer_portal_chat_uploads u set deleted_at=v_now
    where (u.team_id,u.event_id,u.customer_id)=(v_link.team_id,v_link.event_id,v_link.customer_id) and u.deleted_at is null
      and coalesce(u.uploaded_at,u.created_at)<v_now-interval '24 hours'
      and not private.customer_portal_chat_image_in_use(u.team_id,u.event_id,u.storage_path);
  select coalesce(jsonb_agg(path order by ordinality),'[]'),coalesce(bool_or(current_link),false)
    into v_cleanup_paths,v_link_has_cleanup
    from private.customer_portal_pending_chat_image_cleanup(v_link,'[]') with ordinality;
  if (select count(*) from private.customer_portal_chat_uploads u where u.link_id=v_link.id and u.storage_deleted_at is null
    and (u.uploaded_at is not null or u.deleted_at is not null or u.created_at>=v_now-interval '5 minutes')
    and not private.customer_portal_chat_image_in_use(u.team_id,u.event_id,u.storage_path))>=20 then
    if v_link_has_cleanup then return jsonb_build_object('status','cleanup_required','cleanupPaths',v_cleanup_paths); end if;
    raise exception 'Portal chat image draft quota exceeded.' using errcode='23514';
  end if;
  if (select count(*) from private.customer_portal_chat_uploads u where u.link_id=v_link.id and u.created_at>=v_now-interval '1 hour'
    and not (u.uploaded_at is null and u.deleted_at is not null and u.storage_deleted_at is not null))>=60 then
    raise exception 'Portal chat image hourly upload quota exceeded.' using errcode='23514';
  end if;
  if (select count(*) from private.customer_portal_chat_uploads where link_id=v_link.id and storage_deleted_at is null)>=200 then
    if v_link_has_cleanup then return jsonb_build_object('status','cleanup_required','cleanupPaths',v_cleanup_paths); end if;
    raise exception 'Portal chat image total quota exceeded.' using errcode='23514';
  end if;
  v_path:=format('portal/%s/%s/%s/%s-%s.%s',v_link.team_id,v_link.event_id,p_room_id,v_id,p_sha256,v_ext);
  insert into private.customer_portal_chat_uploads(id,team_id,event_id,link_id,customer_id,storage_path,mime_type,byte_size,
    room_id,sha256,created_at)
    values(v_id,v_link.team_id,v_link.event_id,v_link.id,v_link.customer_id,v_path,p_mime_type,p_byte_size,p_room_id,p_sha256,v_now);
  return jsonb_build_object('status','ready','uploadId',v_id,'storagePath',v_path,'bucket','stallrun-field-chat',
    'cleanupPaths',v_cleanup_paths);
end $$;

create function public.customer_portal_finalize_chat_image_upload(p_token text, p_upload_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_link private.customer_portal_links := private.customer_portal_resolve_locked(p_token);
  u private.customer_portal_chat_uploads;
begin
  if p_upload_id is null then raise exception 'Missing upload ID.' using errcode='22023'; end if;
  select * into u from private.customer_portal_chat_uploads where id=p_upload_id and link_id=v_link.id and deleted_at is null for update;
  if not found then raise exception 'This upload is unavailable.' using errcode='42501'; end if;
  perform private.customer_portal_check_chat_image_write(v_link,u.room_id);
  if u.uploaded_at is null and u.created_at<clock_timestamp()-interval '5 minutes' and
    (select count(*) from private.customer_portal_chat_uploads other where other.link_id=v_link.id
      and other.id<>u.id and other.storage_deleted_at is null and (other.uploaded_at is not null
        or other.deleted_at is not null or other.created_at>=clock_timestamp()-interval '5 minutes')
      and not private.customer_portal_chat_image_in_use(other.team_id,other.event_id,other.storage_path))>=20 then
    raise exception 'Portal chat image draft quota exceeded.' using errcode='23514';
  end if;
  if not private.customer_portal_chat_object_exists(u.storage_path) then
    raise exception 'Uploaded image object was not found in storage.' using errcode='23503';
  end if;
  update private.customer_portal_chat_uploads set uploaded_at=coalesce(uploaded_at,clock_timestamp()) where id=u.id;
  return jsonb_build_object('storagePath',u.storage_path);
end $$;

create function public.customer_portal_abort_chat_image_upload(p_upload_id uuid, p_storage_deleted boolean default false)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare u private.customer_portal_chat_uploads;
begin
  select * into u from private.customer_portal_chat_uploads where id=p_upload_id;
  if not found then return; end if;
  perform 1 from public.events where (team_id,id)=(u.team_id,u.event_id) for update;
  select * into u from private.customer_portal_chat_uploads where id=p_upload_id and storage_deleted_at is null for update;
  if not found then return; end if;
  if private.customer_portal_chat_image_in_use(u.team_id,u.event_id,u.storage_path) then
    raise exception 'This chat image is already attached.' using errcode='23514';
  end if;
  update private.customer_portal_chat_uploads set deleted_at=coalesce(deleted_at,clock_timestamp()),
      storage_deleted_at=case when p_storage_deleted then clock_timestamp() else storage_deleted_at end where id=u.id;
end $$;

create function public.customer_portal_complete_chat_image_cleanup(p_paths jsonb)
returns integer language plpgsql volatile security definer set search_path = '' as $$
declare v_paths text[]; v_count integer;
begin
  perform private.customer_portal_check_image_list(p_paths,20);
  v_paths:=array(select distinct value from jsonb_array_elements_text(p_paths));
  perform 1 from public.events e where (e.team_id,e.id) in (
    select u.team_id,u.event_id from private.customer_portal_chat_uploads u where u.storage_path=any(v_paths)
  ) order by e.team_id,e.id for update;
  update private.customer_portal_chat_uploads u set storage_deleted_at=clock_timestamp()
    where u.storage_path=any(v_paths) and u.deleted_at is not null and u.storage_deleted_at is null
      and not private.customer_portal_chat_image_in_use(u.team_id,u.event_id,u.storage_path);
  get diagnostics v_count=row_count;
  return v_count;
end $$;

create function public.customer_portal_authorize_chat_image_reads(p_token text,p_room_id uuid,p_paths jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_link private.customer_portal_links:=private.customer_portal_resolve(p_token,false);
  v_permission text; v_drafts boolean; v_paths jsonb;
begin
  select permission into v_permission from private.customer_portal_effective_chat_permissions(v_link) where room_id=p_room_id;
  if not found then raise exception 'This chat room is unavailable.' using errcode='42501'; end if;
  perform private.customer_portal_check_image_list(p_paths,50);
  select v_permission='write' and v_link.access_mode='editable' and not private.customer_portal_effective_cutoff_locked(v_link)
    and e.status not in ('closed','archived') and private.customer_portal_valid_customer_name(c.display_name) is not null
    into strict v_drafts from public.events e join private.demand_customers c on (c.team_id,c.id)=(e.team_id,v_link.customer_id)
    where (e.team_id,e.id)=(v_link.team_id,v_link.event_id);
  select coalesce(jsonb_agg(path order by pos),'[]') into v_paths from (
    select path,min(ord) pos from jsonb_array_elements_text(p_paths) with ordinality as i(path,ord) group by path
  ) paths
  where (private.customer_portal_chat_image_path(path))[1:3]=array[v_link.team_id::text,v_link.event_id::text,p_room_id::text]
    and private.customer_portal_chat_object_exists(path) and (
      (v_drafts and exists(select from private.customer_portal_chat_uploads u
        where (u.team_id,u.event_id,u.room_id,u.link_id,u.storage_path)=(v_link.team_id,v_link.event_id,p_room_id,v_link.id,path)
          and u.uploaded_at is not null and u.deleted_at is null))
      or exists(select from public.field_chat_messages m
        where (m.team_id,m.event_id,m.room_id)=(v_link.team_id,v_link.event_id,p_room_id)
          and m.author_kind='customer_portal' and cardinality(m.image_paths)>0 and m.image_paths @> array[path]));
  return jsonb_build_object('paths',v_paths);
end $$;

create function public.customer_portal_claim_chat_image_discard(p_token text,p_room_id uuid,p_paths jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_link private.customer_portal_links := private.customer_portal_resolve_locked(p_token); v_discard_paths jsonb; v_extra jsonb;
begin
  if v_link.access_mode<>'editable' then raise exception 'This share link is read-only.' using errcode='42501'; end if;
  if exists(select from public.events where (team_id,id)=(v_link.team_id,v_link.event_id) and status in ('closed','archived')) then
    raise exception 'This activity is closed.' using errcode='23514';
  end if;
  if not exists(select from private.field_chat_rooms r where (r.team_id,r.event_id,r.id)=(v_link.team_id,v_link.event_id,p_room_id)) then
    raise exception 'This chat room is unavailable.' using errcode='42501';
  end if;
  perform private.customer_portal_check_image_list(p_paths,20);
  with requested as (
    select path,min(ord) pos from jsonb_array_elements_text(p_paths) with ordinality as i(path,ord) group by path
  ), claimed as (
    update private.customer_portal_chat_uploads u set deleted_at=clock_timestamp() from requested r
      where (u.team_id,u.event_id,u.customer_id)=(v_link.team_id,v_link.event_id,v_link.customer_id)
        and (u.room_id,u.link_id)=(p_room_id,v_link.id) and u.deleted_at is null and u.storage_path=r.path
        and not private.customer_portal_chat_image_in_use(v_link.team_id,v_link.event_id,u.storage_path)
      returning u.storage_path,r.pos
  ) select coalesce(jsonb_agg(storage_path order by pos),'[]') into v_discard_paths from claimed;
  select coalesce(jsonb_agg(path order by ordinality),'[]') into v_extra
    from private.customer_portal_pending_chat_image_cleanup(v_link,v_discard_paths) with ordinality;
  return jsonb_build_object('discardPaths',v_discard_paths,'cleanupPaths',v_discard_paths||v_extra);
end $$;

alter table public.field_chat_messages drop constraint field_chat_messages_author_scope_check,
  add constraint field_chat_messages_author_scope_check check (
    (author_kind='member' and author_id is not null and portal_link_id is null and portal_customer_id is null)
    or (author_kind='customer_portal' and author_id is null and portal_link_id is not null and portal_customer_id is not null
        and kind='message' and task_id is null and cardinality(image_paths)<=3 and mention_venue_id is null)
  );

drop function private.customer_portal_chat_message_json(public.field_chat_messages,uuid);
create function private.customer_portal_chat_message_json(m public.field_chat_messages, p_customer_id uuid, p_include_images boolean)
returns jsonb language sql immutable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'id', m.id,
    'roomId', m.room_id,
    'sequence', m.sequence::text,
    'authorKind', m.author_kind,
    'authorName', m.author_name,
    'isOwn', (m.author_kind='customer_portal' and m.portal_customer_id=p_customer_id),
    'kind', m.kind,
    'body', case when not p_include_images and m.author_kind='customer_portal' and m.body='' then '（客户发送了图片）'
      else private.customer_portal_plain_chat_body(m.body) end,
    'imageCount', case when not p_include_images and m.author_kind='customer_portal' then 0 else cardinality(m.image_paths) end,
    'createdAt', m.created_at
  ) || case when p_include_images and m.author_kind='customer_portal' then jsonb_build_object('images',to_jsonb(m.image_paths)) else '{}'::jsonb end;
$$;

drop function public.customer_portal_send_chat_message(text,uuid,uuid,text);

create function public.customer_portal_send_chat_message(
  p_token text,p_operation_id uuid,p_room_id uuid,p_body text,p_images jsonb default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_link private.customer_portal_links:=private.customer_portal_resolve_locked(p_token);
  v_customer_name text;
  v_author_name text;
  v_body text;
  v_images text[];
  v_hash text;
  v_existing public.field_chat_messages%rowtype;
begin
  perform private.customer_portal_check_image_list(coalesce(p_images,'[]'::jsonb),3);
  v_images:=array(select value from jsonb_array_elements_text(p_images) with ordinality order by ordinality);
  if cardinality(v_images)>0 then
    perform private.customer_portal_check_chat_image_write(v_link,p_room_id);
    if (select count(distinct path) from unnest(v_images) path)<>cardinality(v_images)
      or exists(select from unnest(v_images) path where private.customer_portal_chat_image_path(path) is null
        or not private.customer_portal_chat_object_exists(path) or not exists(
          select from private.customer_portal_chat_uploads u where (u.team_id,u.event_id,u.room_id,u.link_id,u.customer_id,u.storage_path)
            =(v_link.team_id,v_link.event_id,p_room_id,v_link.id,v_link.customer_id,path)
            and u.uploaded_at is not null and u.deleted_at is null)) then
      raise exception 'This chat image is unavailable or expired.' using errcode='23503';
    end if;
  end if;
  if exists(select from public.events where (team_id,id)=(v_link.team_id,v_link.event_id) and status in ('closed','archived')) then
    raise exception 'This activity is closed.' using errcode='23514';
  end if;
  if p_room_id is null or not exists(
    select 1 from private.customer_portal_effective_chat_permissions(v_link) cp where cp.room_id=p_room_id and cp.permission='write'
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
  v_body:=coalesce(private.task_entry_customer_name(p_body),'');
  if (v_body='' and cardinality(v_images)=0) or length(v_body)>2000 then
    raise exception 'Provide a valid chat message.' using errcode='22023';
  end if;
  v_hash:=private.customer_portal_payload_hash(jsonb_build_array('customer_portal_chat',p_room_id,v_body)
    || case when cardinality(v_images)>0 then jsonb_build_array(to_jsonb(v_images)) else '[]'::jsonb end);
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
    return private.customer_portal_chat_message_json(v_existing,v_link.customer_id,p_images is not null);
  end if;
  insert into public.field_chat_messages (
    team_id,event_id,room_id,id,author_id,author_name,kind,body,
    task_id,task_label,image_paths,mention_labels,mention_venue_id,
    payload_hash,booth_reference,location_mark,
    author_kind,portal_link_id,portal_customer_id
  ) values (
    v_link.team_id,v_link.event_id,p_room_id,p_operation_id,null,v_author_name,'message',v_body,
    null,null,v_images,'{}',null,
    v_hash,false,false,
    'customer_portal',v_link.id,v_link.customer_id
  ) returning * into v_existing;
  perform private.customer_portal_audit(v_link,'chat_message_sent',null,
    jsonb_build_object('roomId',p_room_id,'messageId',v_existing.id));
  update private.customer_portal_links set last_edited_at=clock_timestamp() where id=v_link.id;
  return private.customer_portal_chat_message_json(v_existing,v_link.customer_id,p_images is not null);
end $$;

create or replace function private.execute_event_customer_rename_merge(p_team_id uuid,p_event_id uuid,p_source_customer_id uuid,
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
      -- Merge only missing effective rooms. Existing target grants win every collision.
      insert into private.customer_portal_chat_permissions(team_id,event_id,link_id,room_id,permission,updated_by)
      select p_team_id,p_event_id,v_target_link,g.room_id,g.permission,v_actor
        from private.customer_portal_links src cross join lateral private.customer_portal_effective_chat_permissions(src) g
        where src.id=v_source_link and not exists (
          select from private.customer_portal_links dst cross join lateral private.customer_portal_effective_chat_permissions(dst) existing
          where dst.id=v_target_link and existing.room_id=g.room_id)
        on conflict (link_id,room_id) do nothing;
      if found then
        -- Freeze the inherited part before switching this combined grant set to an override.
        insert into private.customer_portal_chat_permissions(team_id,event_id,link_id,room_id,permission,updated_by)
        select dst.team_id,dst.event_id,dst.id,g.room_id,g.permission,v_actor
          from private.customer_portal_links dst cross join lateral private.customer_portal_effective_chat_permissions(dst) g
          where dst.id=v_target_link and not dst.chat_permissions_override;
        update private.customer_portal_links set chat_permissions_override=true,revision=revision+1,updated_at=clock_timestamp(),updated_by=v_actor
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
    update private.customer_portal_chat_uploads set customer_id=v_target
      where (team_id,event_id,customer_id)=(p_team_id,p_event_id,p_source_customer_id);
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

revoke all on function
  private.customer_portal_name_for_match(text),
  private.customer_portal_active_chat_grants(uuid,uuid,jsonb),
  private.customer_portal_parse_chat_permissions(uuid,uuid,jsonb),
  private.customer_portal_effective_chat_permissions(private.customer_portal_links),
  private.clear_portal_chat_permissions_on_day_delete(),
  private.customer_portal_event_settings_json(uuid,uuid),
  private.customer_portal_profile_json(private.customer_portal_profiles),
  private.customer_portal_link_summary(private.customer_portal_links,boolean),
  private.customer_portal_change_link(uuid,uuid,uuid,uuid,integer,text,text,timestamptz,text,jsonb,text,jsonb,text,boolean,boolean,text,jsonb),
  private.customer_portal_chat_image_path(text),
  private.customer_portal_chat_image_in_use(uuid,uuid,text),
  private.customer_portal_chat_object_exists(text),
  private.customer_portal_pending_chat_image_cleanup(private.customer_portal_links,jsonb),
  private.customer_portal_check_chat_image_write(private.customer_portal_links,uuid),
  private.customer_portal_chat_message_json(public.field_chat_messages,uuid,boolean)
  from public, anon, authenticated, service_role;

revoke all on function
  private.update_customer_portal_event_settings(uuid,uuid,uuid,integer,jsonb),
  private.save_customer_portal_profile(uuid,uuid,uuid,uuid,integer,jsonb),
  private.set_customer_portal_chat_permissions(uuid,uuid,uuid,uuid,integer,jsonb),
  private.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamptz,boolean,uuid,integer,jsonb,jsonb,text,boolean,boolean,text,jsonb,text,text),
  private.update_customer_portal_link(uuid,uuid,uuid,uuid,integer,text,timestamptz,text,jsonb,text,jsonb,text,boolean,boolean,text,jsonb),
  public.update_customer_portal_link(uuid,uuid,uuid,uuid,integer,text,timestamptz,text,jsonb,text,jsonb,text,boolean,boolean,text,jsonb),
  public.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamptz,boolean,uuid,integer,jsonb,jsonb,text,boolean,boolean,text,jsonb,text,text),
  private.revoke_customer_portal_link(uuid,uuid,uuid,uuid,integer),
  public.revoke_customer_portal_link(uuid,uuid,uuid,uuid,integer),
  private.execute_event_customer_rename_merge(uuid,uuid,uuid,text,uuid,boolean,text),
  private.can_access_field_chat_image(text,boolean)
  from public, anon, authenticated, service_role;

grant execute on function
  private.update_customer_portal_event_settings(uuid,uuid,uuid,integer,jsonb),
  private.save_customer_portal_profile(uuid,uuid,uuid,uuid,integer,jsonb),
  private.set_customer_portal_chat_permissions(uuid,uuid,uuid,uuid,integer,jsonb),
  private.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamptz,boolean,uuid,integer,jsonb,jsonb,text,boolean,boolean,text,jsonb,text,text),
  private.update_customer_portal_link(uuid,uuid,uuid,uuid,integer,text,timestamptz,text,jsonb,text,jsonb,text,boolean,boolean,text,jsonb),
  public.update_customer_portal_link(uuid,uuid,uuid,uuid,integer,text,timestamptz,text,jsonb,text,jsonb,text,boolean,boolean,text,jsonb),
  public.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamptz,boolean,uuid,integer,jsonb,jsonb,text,boolean,boolean,text,jsonb,text,text),
  private.revoke_customer_portal_link(uuid,uuid,uuid,uuid,integer),
  public.revoke_customer_portal_link(uuid,uuid,uuid,uuid,integer),
  private.execute_event_customer_rename_merge(uuid,uuid,uuid,text,uuid,boolean,text),
  private.can_access_field_chat_image(text,boolean)
  to authenticated;

revoke all on function
  public.customer_portal_snapshot(text),
  public.customer_portal_list_chat_messages(text,uuid,bigint,bigint,boolean),
  public.customer_portal_send_chat_message(text,uuid,uuid,text,jsonb)
  from public, anon, authenticated, service_role;

grant execute on function
  public.customer_portal_snapshot(text),
  public.customer_portal_list_chat_messages(text,uuid,bigint,bigint,boolean),
  public.customer_portal_send_chat_message(text,uuid,uuid,text,jsonb)
  to anon, authenticated;

revoke all on function
  public.customer_portal_prepare_chat_image_upload(text,uuid,text,integer,text),
  public.customer_portal_finalize_chat_image_upload(text,uuid),
  public.customer_portal_abort_chat_image_upload(uuid,boolean),
  public.customer_portal_complete_chat_image_cleanup(jsonb),
  public.customer_portal_authorize_chat_image_reads(text,uuid,jsonb),
  public.customer_portal_claim_chat_image_discard(text,uuid,jsonb)
  from public, anon, authenticated, service_role;

grant execute on function
  public.customer_portal_prepare_chat_image_upload(text,uuid,text,integer,text),
  public.customer_portal_finalize_chat_image_upload(text,uuid),
  public.customer_portal_abort_chat_image_upload(uuid,boolean),
  public.customer_portal_complete_chat_image_cleanup(jsonb),
  public.customer_portal_authorize_chat_image_reads(text,uuid,jsonb),
  public.customer_portal_claim_chat_image_discard(text,uuid,jsonb)
  to service_role;

commit;
