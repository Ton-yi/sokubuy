begin;

-- The days/mode consistency check references two columns and must stay in force.
do $$
declare
  v_constraint name;
begin
  for v_constraint in
    select c.conname
    from pg_catalog.pg_constraint c
    join pg_catalog.pg_attribute a on a.attrelid = c.conrelid and a.attname = 'child_expiry_mode'
    where c.conrelid = 'private.customer_portal_intake_links'::regclass
      and c.contype = 'c' and array_length(c.conkey, 1) = 1 and c.conkey[1] = a.attnum
  loop
    execute format('alter table private.customer_portal_intake_links drop constraint %I', v_constraint);
  end loop;
end $$;

alter table private.customer_portal_intake_links
  add constraint customer_portal_intake_links_child_expiry_mode_check
  check (child_expiry_mode in ('inherit','until_event_end','days','never'));

create or replace function private.customer_portal_event_end_at(p_team_id uuid, p_event_id uuid) returns timestamptz
language plpgsql stable set search_path = '' as $$
declare
  v_ends_at timestamptz;
  v_day record;
begin
  select e.ends_at into v_ends_at from public.events e
    where (e.team_id, e.id) = (p_team_id, p_event_id);
  select d.day, d.open_time, d.close_time into v_day from public.event_days d
    where (d.team_id, d.event_id) = (p_team_id, p_event_id)
    order by d.day desc limit 1;

  if found then
    if v_day.close_time is not null then
      return (v_day.day + case when v_day.open_time is not null and v_day.close_time < v_day.open_time then 1 else 0 end
              + v_day.close_time) at time zone 'Asia/Tokyo';
    end if;
    if v_ends_at is not null and (v_ends_at at time zone 'Asia/Tokyo')::date >= v_day.day then
      return v_ends_at;
    end if;
    return (v_day.day + time '23:59:59') at time zone 'Asia/Tokyo';
  end if;
  return v_ends_at;
end $$;
revoke all on function private.customer_portal_event_end_at(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function private.customer_portal_apply_intake_payload(i private.customer_portal_intake_links,p jsonb,actor uuid)
returns private.customer_portal_intake_links language plpgsql volatile set search_path = '' as $$
declare
  defaults jsonb;
  parsed record;
  notice record;
  key text;
  verification_keys constant text[]:=array['maxClaims','maxVisits','verificationMode','verificationQuestion','passcode','answers'];
begin
  if jsonb_typeof(p) is distinct from 'object' or
    (p-verification_keys)-array['label','expiresAt','accessMode','childExpiryMode','childExpiryDays','allowRealtimeImportOverride',
      'cutoffLocked','fieldPolicyOverride','noticeOverride','chatPermissionsOverride','chatPermissions']<>'{}' then
    raise exception 'Invalid intake payload.' using errcode='22023';
  end if;
  if p ?| verification_keys then
    defaults:=private.customer_portal_intake_defaults(i.max_claims,i.max_visits,i.verification_mode,i.verification_question,i.verification_secret_ciphertext);
    if p?'verificationMode' and (p->>'verificationMode') is distinct from i.verification_mode then
      defaults:=defaults-array['verificationQuestion','passcode','answers'];
    end if;
    select * into strict parsed from private.customer_portal_parse_intake_defaults(defaults ||
      (select coalesce(jsonb_object_agg(k,v),'{}') from jsonb_each(p) x(k,v) where k=any(verification_keys)));
    i.max_claims:=parsed.max_claims;
    i.max_visits:=parsed.max_visits;
    i.verification_mode:=parsed.verification_mode;
    i.verification_question:=parsed.verification_question;
    i.verification_secret_ciphertext:=parsed.secret;
  end if;
  foreach key in array array['label','accessMode','childExpiryMode'] loop
    if p?key and jsonb_typeof(p->key)<>'string' then raise exception 'Invalid %.',key using errcode='22023'; end if;
  end loop;
  foreach key in array array['cutoffLocked','chatPermissionsOverride','allowRealtimeImportOverride'] loop
    if p?key and jsonb_typeof(p->key)<>'boolean' and not (key='allowRealtimeImportOverride' and p->key='null') then
      raise exception 'Invalid %.',key using errcode='22023';
    end if;
  end loop;
  i.label:=coalesce(p->>'label',i.label);
  i.access_mode:=coalesce(p->>'accessMode',i.access_mode);
  i.child_expiry_mode:=coalesce(p->>'childExpiryMode',i.child_expiry_mode);
  if p?'childExpiryDays' then
    i.child_expiry_days:=case when p->'childExpiryDays'<>'null' then private.field_integer(p->'childExpiryDays',1,365) end;
  elsif i.child_expiry_mode<>'days' then i.child_expiry_days:=null;
  end if;
  if length(i.label)>120 or i.access_mode not in ('editable','read_only') or i.child_expiry_mode not in ('days','inherit','never','until_event_end')
    or (i.child_expiry_mode='days')<>(i.child_expiry_days is not null) then raise exception 'Invalid intake settings.' using errcode='22023'; end if;
  if p?'expiresAt' then
    if jsonb_typeof(p->'expiresAt') not in ('null','string') or (p->>'expiresAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}([Tt ]|$)' then
      raise exception 'Invalid expiry.' using errcode='22023';
    end if;
    i.expires_at:=(p->>'expiresAt')::timestamptz;
    if not isfinite(i.expires_at) or i.expires_at<=clock_timestamp() then raise exception 'Invalid expiry.' using errcode='22023'; end if;
  end if;
  if p?'allowRealtimeImportOverride' then i.allow_realtime_import_override:=(p->>'allowRealtimeImportOverride')::boolean; end if;
  i.cutoff_locked:=coalesce((p->>'cutoffLocked')::boolean,i.cutoff_locked);
  if p?'fieldPolicyOverride' then
    i.field_policy_override:=nullif(p->'fieldPolicyOverride','null'::jsonb);
    if i.field_policy_override is not null then
      if not private.customer_portal_valid_field_policy(i.field_policy_override) then raise exception 'Invalid field policy.' using errcode='22023'; end if;
      perform private.customer_portal_check_event_priorities(i.team_id,i.event_id,i.field_policy_override);
    end if;
  end if;
  if p?'noticeOverride' then
    if p->'noticeOverride'='null' then
      i.notice_override_enabled:=null; i.notice_override_title:=null; i.notice_override_body:=null; i.notice_override_images:=null;
    else
      select * into strict notice from private.customer_portal_parse_notice(p->'noticeOverride',i.team_id,i.event_id,actor);
      if notice.enabled and (i.notice_override_enabled is distinct from true or
        (notice.title,notice.body,notice.images) is distinct from (i.notice_override_title,i.notice_override_body,i.notice_override_images)) then
        i.notice_override_version:=i.notice_override_version+1;
      end if;
      i.notice_override_enabled:=notice.enabled; i.notice_override_title:=notice.title;
      i.notice_override_body:=notice.body; i.notice_override_images:=notice.images;
    end if;
  end if;
  i.chat_permissions_override:=coalesce((p->>'chatPermissionsOverride')::boolean,i.chat_permissions_override);
  if p?'chatPermissions' then i.chat_permissions_grants:=private.customer_portal_parse_chat_permissions(i.team_id,i.event_id,p->'chatPermissions'); end if;
  return i;
end $$;
revoke all on function private.customer_portal_apply_intake_payload(private.customer_portal_intake_links,jsonb,uuid) from public, anon, authenticated, service_role;

create or replace function public.customer_portal_intake_snapshot(p_token text,p_visitor_key text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare i private.customer_portal_intake_links:=private.customer_portal_intake_resolve(p_token);
  e public.events; reason text;
begin
  select * into strict e from public.events where (team_id,id)=(i.team_id,i.event_id);
  if private.customer_portal_intake_event_closed(i.team_id,i.event_id)
    or (i.child_expiry_mode = 'until_event_end' and private.customer_portal_event_end_at(i.team_id,i.event_id) <= clock_timestamp()) then
    reason:='event_closed';
  elsif not private.customer_portal_intake_visit(i,p_visitor_key) then reason:='visit_limit_reached';
  elsif i.max_claims>0 and i.claim_count>=i.max_claims then reason:='claim_limit_reached';
  end if;
  return jsonb_build_object('intakeId',i.id,'label',i.label,'eventName',e.name,'eventStatus',case when e.status='settling' then 'active' else e.status end,
    'eventPriorityMode',e.priority_mode,'available',reason is null,'unavailableReason',reason,'canRecoverExisting',true,
    'claimCount',i.claim_count,'maxClaims',i.max_claims,'accessMode',i.access_mode,'verificationMode',i.verification_mode,
    'verificationQuestion',i.verification_question,'notice',private.customer_portal_intake_notice(i),'expiresAt',i.expires_at);
end $$;
revoke all on function public.customer_portal_intake_snapshot(text,text) from public, anon, authenticated, service_role;
grant execute on function public.customer_portal_intake_snapshot(text,text) to anon, authenticated;

create or replace function public.customer_portal_intake_claim(p_token text,p_operation_id uuid,p_customer_name text,
  p_verification_input text default null,p_visitor_key text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  i private.customer_portal_intake_links:=private.customer_portal_intake_auth_lock(p_token);
  scope text:='intake:'||i.id;
  scopes text[]:=array[scope||':claim:'||private.customer_portal_intake_visitor_scope(p_visitor_key)];
  failure_scopes text[]:=array_append(scopes,scope||':gate_global');
  base text:=private.customer_portal_valid_customer_name(p_customer_name);
  fingerprint text:=private.customer_portal_digest(jsonb_build_array(base,p_verification_input)::text);
  v_event_end timestamptz;
  retry integer; result jsonb; token text; cid uuid; affected_peer uuid; lid uuid:=gen_random_uuid(); l private.customer_portal_links;
begin
  i:=private.customer_portal_intake_resolve(p_token);
  if base is null or length(base)>200 then raise exception 'Invalid customer name.' using errcode='22023'; end if;
  if private.customer_portal_intake_event_closed(i.team_id,i.event_id) then raise exception 'Event closed.' using errcode='23514'; end if;
  retry:=private.customer_portal_intake_retry(failure_scopes);
  if retry>0 then return jsonb_build_object('ok',false,'reason','rate_limited','retryAfterSeconds',retry); end if;
  if i.verification_mode<>'none' then
    if not private.customer_portal_intake_gate(i,p_verification_input) then return private.customer_portal_intake_failure(failure_scopes,'verification_failed'); end if;
    delete from private.customer_portal_intake_auth_failures where scope_key=any(scopes);
  end if;
  result:=private.customer_portal_replay(scope,p_operation_id,'intake_claimed',fingerprint);
  if result is not null then
    select * into l from private.customer_portal_links where (team_id,event_id,source_intake_id,id)=(i.team_id,i.event_id,i.id,(result->>'linkId')::uuid)
      and revoked_at is null and (expires_at is null or expires_at>clock_timestamp()) and token_hash=result->>'tokenHash';
    if not found then raise exception 'Claimed link unavailable.' using errcode='42501'; end if;
    return (result-'tokenHash')||jsonb_build_object('token',private.customer_portal_decrypt(l.token_ciphertext));
  end if;
  if i.child_expiry_mode = 'until_event_end' then
    v_event_end := private.customer_portal_event_end_at(i.team_id,i.event_id);
    if v_event_end is not null and v_event_end <= clock_timestamp() then
      raise exception 'Event closed.' using errcode='23514';
    end if;
  end if;
  if i.max_claims>0 and i.claim_count>=i.max_claims then raise exception 'Claim limit reached.' using errcode='23514'; end if;
  if not private.customer_portal_intake_visit(i,p_visitor_key) then raise exception 'Visit limit reached.' using errcode='23514'; end if;
  insert into private.demand_customers(team_id,source_system,customer_ref,display_name)
    values(i.team_id,'stallrun.public-intake',i.event_id::text||':'||lid,base) returning id into cid;
  token:=private.customer_portal_random();
  insert into private.customer_portal_links(id,team_id,event_id,customer_id,access_mode,token_hash,token_hint,token_ciphertext,source_intake_id,
    expires_at,allow_realtime_import_override,cutoff_locked,field_policy_override,notice_override_enabled,notice_override_title,
    notice_override_body,notice_override_images,notice_override_version,chat_permissions_override,created_by,updated_by)
    values(lid,i.team_id,i.event_id,cid,i.access_mode,private.customer_portal_digest(token),right(token,4),private.customer_portal_encrypt(token),i.id,
      case i.child_expiry_mode
        when 'inherit' then i.expires_at
        when 'until_event_end' then v_event_end
        when 'days' then clock_timestamp()+make_interval(days=>i.child_expiry_days)
        when 'never' then null
      end,
      i.allow_realtime_import_override,i.cutoff_locked,i.field_policy_override,i.notice_override_enabled,i.notice_override_title,
      i.notice_override_body,i.notice_override_images,i.notice_override_version,i.chat_permissions_override,i.created_by,i.created_by) returning * into l;
  if i.chat_permissions_override then
    insert into private.customer_portal_chat_permissions(team_id,event_id,link_id,room_id,permission,updated_by)
      select i.team_id,i.event_id,lid,g."roomId",g.permission,i.created_by from jsonb_to_recordset(
        private.customer_portal_active_chat_grants(i.team_id,i.event_id,i.chat_permissions_grants)) g("roomId" uuid,permission text);
  end if;
  insert into private.event_customer_identities(team_id,event_id,customer_id,base_name,name_suffix)
    values(i.team_id,i.event_id,cid,base,private.event_customer_generate_suffix(i.team_id,i.event_id,base));
  perform private.event_customer_ensure_collision_suffixes(i.team_id,i.event_id,base);
  -- Only the second active namesake changes a previously unsuffixed peer's label.
  select peer.customer_id into affected_peer from (
    select n.customer_id,count(*) over () peers from private.event_customer_identities_map(i.team_id,i.event_id) n
    where private.customer_portal_name_for_match(n.base_name)=private.customer_portal_name_for_match(base)
  ) peer where peers=2 and peer.customer_id<>cid and exists (
    select from public.booth_tasks t join private.task_booth_effective_requests r
      on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    where (t.team_id,t.event_id,r.customer_id)=(i.team_id,i.event_id,peer.customer_id) and t.archived_at is null);
  if affected_peer is not null then
    insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
      values(i.team_id,i.event_id,gen_random_uuid(),'customer_identity_updated',
        jsonb_build_array(jsonb_build_object('entity','customer_identity_updated','action','upsert','entityId',affected_peer)));
  end if;
  update private.customer_portal_intake_links set claim_count=claim_count+1,last_claimed_at=clock_timestamp() where id=i.id;
  perform private.customer_portal_audit(l,'intake_claimed',null,'{}');
  select jsonb_build_object('ok',true,'linkId',lid,'customerName',display_name,'baseName',base_name,'nameSuffix',name_suffix,
    'hasCollision',has_collision,'expiresAt',l.expires_at) into strict result from private.event_customer_identity_info(i.team_id,i.event_id,cid);
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(scope,p_operation_id,'intake_claimed',fingerprint,result||jsonb_build_object('tokenHash',l.token_hash));
  return result||jsonb_build_object('token',token);
end $$;
revoke all on function public.customer_portal_intake_claim(text,uuid,text,text,text) from public, anon, authenticated, service_role;
grant execute on function public.customer_portal_intake_claim(text,uuid,text,text,text) to anon, authenticated;

create or replace function private.list_customer_portal_links(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.customer_portal_manager(p_team_id,p_event_id);
  v_team_member boolean;
  v_result jsonb;
begin
  v_team_member:=exists(select from public.team_members m where (m.team_id,m.user_id)=(p_team_id,v_actor)
    and m.membership_kind='member' and m.status='active');
  with links as materialized (
    select l.customer_id,l.created_at,l.id,l.revoked_at,private.customer_portal_link_summary(l,true) summary
    from private.customer_portal_links l where (l.team_id,l.event_id)=(p_team_id,p_event_id)
  ), intake_links as materialized (
    select i.created_at,i.id,i.child_expiry_mode,private.customer_portal_intake_summary(i) summary
    from private.customer_portal_intake_links i where (i.team_id,i.event_id)=(p_team_id,p_event_id)
  ), counts as (
    select r.customer_id,count(*) tasks,count(*) filter (where t.result_status<>'not_recorded' or exists(
      select from public.purchase_records p where (p.team_id,p.event_id,p.task_id)=(t.team_id,t.event_id,t.id))) recorded
    from public.booth_tasks t join private.task_booth_effective_requests r
      on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    where (t.team_id,t.event_id)=(p_team_id,p_event_id) and t.archived_at is null group by r.customer_id
  ), recent as (
    select a.*,n.display_name customer_name,case when a.actor_kind='manager' then coalesce(nullif(tm.display_name,''),'成员')
      else '客户自主维护（'||coalesce(nullif(n.display_name,''),'客户')||'）' end actor_name
    from private.customer_portal_events a
    join private.demand_customers c on (c.team_id,c.id)=(a.team_id,a.customer_id)
    cross join lateral private.event_customer_identity_info(a.team_id,a.event_id,a.customer_id) n
    left join public.team_members tm on (tm.team_id,tm.user_id)=(a.team_id,a.actor_user_id)
    where (a.team_id,a.event_id)=(p_team_id,p_event_id)
      and a.event_kind in ('link_created','link_rotated','link_updated','link_revoked',
        'portal_accessed','demand_added','demand_edited','demand_removed')
    order by a.occurred_at desc,a.id limit 50
  ), extended_recent as (
    select a.*,n.display_name customer_name,case when a.actor_kind='manager' then coalesce(nullif(tm.display_name,''),'成员')
      else '客户自主维护（'||coalesce(nullif(n.display_name,''),'客户')||'）' end actor_name
    from private.customer_portal_events a
    join private.demand_customers c on (c.team_id,c.id)=(a.team_id,a.customer_id)
    cross join lateral private.event_customer_identity_info(a.team_id,a.event_id,a.customer_id) n
    left join public.team_members tm on (tm.team_id,tm.user_id)=(a.team_id,a.actor_user_id)
    where (a.team_id,a.event_id)=(p_team_id,p_event_id)
      -- The deployed manager client strictly decodes these ten event kinds.
      and a.event_kind in ('link_created','link_rotated','link_updated','link_revoked','portal_accessed',
        'demand_added','demand_edited','demand_removed','chat_permissions_updated','chat_message_sent')
    order by a.occurred_at desc,a.id limit 50
  ), intake_recent as (
    select a.*,n.display_name customer_name,case when a.actor_kind='manager' then coalesce(nullif(tm.display_name,''),'成员')
      else '客户自主维护（'||coalesce(nullif(n.display_name,''),'客户')||'）' end actor_name
    from private.customer_portal_events a
    join private.demand_customers c on (c.team_id,c.id)=(a.team_id,a.customer_id)
    cross join lateral private.event_customer_identity_info(a.team_id,a.event_id,a.customer_id) n
    left join public.team_members tm on (tm.team_id,tm.user_id)=(a.team_id,a.actor_user_id)
    where (a.team_id,a.event_id)=(p_team_id,p_event_id)
      and a.event_kind in ('intake_claimed','intake_pin_set','intake_pin_cleared','intake_pin_recovered','customer_identity_updated')
    order by a.occurred_at desc,a.id limit 50
  )
  select jsonb_build_object('eventId',e.id,'eventName',e.name,'eventPriorityMode',e.priority_mode,'eventStatus',case when e.status='settling' then 'active' else e.status end,
    'eventEndsAt',private.customer_portal_event_end_at(p_team_id,p_event_id),
    'isTeamMember',v_team_member,
    'eventSettings',private.customer_portal_event_settings_json(p_team_id,p_event_id),
    'profiles',coalesce((select jsonb_agg(private.customer_portal_profile_json(p)
      order by p.is_default desc,p.updated_at desc,p.id) from private.customer_portal_profiles p
      where (p.team_id,p.event_id)=(p_team_id,p_event_id) and p.archived_at is null),'[]'::jsonb),
    'chatRooms',coalesce((select jsonb_agg(private.field_chat_room_json(r,v.name)
      order by case r.kind when 'main' then 0 when 'day' then 1 else 2 end, r.event_day nulls first, v.name nulls first, r.id)
      from private.field_chat_rooms r
      left join public.venues v on (v.team_id,v.id)=(r.team_id,r.venue_id)
      where (r.team_id,r.event_id)=(p_team_id,p_event_id)
        and private.customer_portal_chat_room_active(r)),'[]'::jsonb),
    'intakeLinks',coalesce((select jsonb_agg(case when child_expiry_mode='until_event_end'
      then summary || '{"childExpiryMode":"never"}'::jsonb else summary end order by created_at desc,id) from intake_links),'[]'),
    'extendedIntakeLinks',coalesce((select jsonb_agg(summary order by created_at desc,id) from intake_links),'[]'),
    'links',coalesce((select jsonb_agg(summary order by created_at desc,id) from links),'[]'::jsonb),
    'customers',coalesce((select jsonb_agg(jsonb_build_object('customerId',c.id,'customerName',identity->>'displayName','customerIdentity',identity,
      'sourceSystem',case when c.source_system='stallrun.field.temporary' then 'stallrun.task-entry' else c.source_system end,
      'taskCount',coalesce(n.tasks,0),'recordedCount',coalesce(n.recorded,0),
      'activeLink',(select summary from links l where l.customer_id=c.id and l.revoked_at is null))
      order by scope.in_event desc,identity->>'displayName',c.id) from private.demand_customers c left join counts n on n.customer_id=c.id
      cross join lateral (select coalesce(n.tasks,0)>0 or exists(select from links l where l.customer_id=c.id) as in_event) scope
      cross join lateral private.event_customer_identity_json(p_team_id,p_event_id,c.id) identity
      where c.team_id=p_team_id and not private.customer_portal_is_temporary_customer(p_team_id,c.id,c.source_system)
        and (v_team_member or scope.in_event)),'[]'::jsonb),
    'recentEvents',coalesce((select jsonb_agg(jsonb_build_object('id',id,'linkId',link_id,'customerId',customer_id,
      'customerName',customer_name,'eventKind',event_kind,'actorKind',actor_kind,'actorName',actor_name,
      'details',details,'occurredAt',occurred_at) order by occurred_at desc,id) from recent),'[]'::jsonb),
    'intakeRecentEvents',coalesce((select jsonb_agg(jsonb_build_object('id',id,'linkId',link_id,'customerId',customer_id,
      'customerName',customer_name,'eventKind',event_kind,'actorKind',actor_kind,'actorName',actor_name,
      'details',details,'occurredAt',occurred_at) order by occurred_at desc,id) from intake_recent),'[]'::jsonb),
    'extendedRecentEvents',coalesce((select jsonb_agg(jsonb_build_object('id',id,'linkId',link_id,'customerId',customer_id,
      'customerName',customer_name,'eventKind',event_kind,'actorKind',actor_kind,'actorName',actor_name,
      'details',details,'occurredAt',occurred_at) order by occurred_at desc,id) from extended_recent),'[]'::jsonb))
    into strict v_result from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);
  return v_result;
end $$;
revoke all on function private.list_customer_portal_links(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function private.list_customer_portal_links(uuid,uuid) to authenticated;

notify pgrst, 'reload schema';

commit;
