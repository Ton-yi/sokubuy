begin;

-- The existing pepper continues to authenticate all previously issued tokens.
alter table private.customer_portal_secret add column cipher_key text;
insert into private.customer_portal_secret(singleton, pepper, cipher_key)
  values (true, private.customer_portal_random(), private.customer_portal_random())
  on conflict (singleton) do update
  set cipher_key = coalesce(private.customer_portal_secret.cipher_key, excluded.cipher_key);
alter table private.customer_portal_secret
  alter column cipher_key set not null,
  add constraint customer_portal_secret_cipher_key_check check (length(cipher_key) >= 64);
revoke all on private.customer_portal_secret from public, anon, authenticated, service_role;

alter table private.customer_portal_links
  add column token_ciphertext bytea,
  add constraint customer_portal_links_revoked_ciphertext_check
    check (revoked_at is null or token_ciphertext is null),
  add constraint customer_portal_links_ciphertext_nonempty_check
    check (token_ciphertext is null or octet_length(token_ciphertext) > 0);

create function private.customer_portal_encrypt(p_token text) returns bytea
language plpgsql volatile strict security invoker set search_path = '' as $$
declare
  v_schema name;
  v_cipher_key text;
  v_ciphertext bytea;
begin
  if length(p_token) <> 64 or p_token collate "C" !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid customer portal token.' using errcode = '22023';
  end if;
  select n.nspname into strict v_schema from pg_catalog.pg_extension e
    join pg_catalog.pg_namespace n on n.oid = e.extnamespace where e.extname = 'pgcrypto';
  select cipher_key into strict v_cipher_key from private.customer_portal_secret where singleton;
  execute format('select %I.pgp_sym_encrypt($1, $2, ''cipher-algo=aes256, compress-algo=0'')', v_schema)
    into v_ciphertext using p_token, v_cipher_key;
  return v_ciphertext;
end $$;

create function private.customer_portal_decrypt(p_ciphertext bytea) returns text
language plpgsql stable strict security invoker set search_path = '' as $$
declare
  v_schema name;
  v_cipher_key text;
  v_token text;
begin
  select n.nspname into strict v_schema from pg_catalog.pg_extension e
    join pg_catalog.pg_namespace n on n.oid = e.extnamespace where e.extname = 'pgcrypto';
  select cipher_key into strict v_cipher_key from private.customer_portal_secret where singleton;
  execute format('select %I.pgp_sym_decrypt($1, $2)', v_schema) into v_token using p_ciphertext, v_cipher_key;
  if v_token is null or length(v_token) <> 64 or v_token collate "C" !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid decrypted customer portal token.' using errcode = 'XX000';
  end if;
  return v_token;
end $$;

revoke all on function private.customer_portal_encrypt(text), private.customer_portal_decrypt(bytea)
  from public, anon, authenticated, service_role;

drop function private.customer_portal_link_summary(private.customer_portal_links);
create function private.customer_portal_link_summary(l private.customer_portal_links, p_include_token boolean default false)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'linkId', l.id, 'customerId', l.customer_id, 'customerName', c.display_name, 'accessMode', l.access_mode,
    'status', case when l.revoked_at is not null then 'revoked' when l.expires_at <= clock_timestamp() then 'expired' else 'active' end,
    'token', case when p_include_token and l.revoked_at is null and l.token_ciphertext is not null
                  then private.customer_portal_decrypt(l.token_ciphertext) else null end,
    'tokenHint', l.token_hint, 'expiresAt', l.expires_at, 'revokedAt', l.revoked_at,
    'createdAt', l.created_at, 'updatedAt', l.updated_at, 'lastAccessedAt', l.last_accessed_at,
    'lastEditedAt', l.last_edited_at, 'revision', l.revision)
  from private.demand_customers c where (c.team_id, c.id) = (l.team_id, l.customer_id);
$$;
revoke all on function private.customer_portal_link_summary(private.customer_portal_links, boolean)
  from public, anon, authenticated, service_role;

create function private.customer_portal_is_temporary_customer(p_team_id uuid, p_customer_id uuid, p_source_system text)
returns boolean language sql stable security invoker set search_path = '' as $$
  select p_source_system = 'stallrun.field.temporary'
    and not exists (
      select from private.customer_demands d where (d.team_id,d.customer_id)=(p_team_id,p_customer_id)
    )
    and not exists (
      select from public.booth_tasks t
      join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
      left join private.task_booth_request_edits e on (e.team_id,e.event_id,e.source_request_id)=(r.team_id,r.event_id,r.id)
      where t.team_id=p_team_id and t.archived_at is null and coalesce(e.customer_id,r.customer_id)=p_customer_id
        and (r.source_system <> 'stallrun.field.temporary'
          or (e.customer_id is not null and e.customer_id is distinct from r.customer_id))
    );
$$;
revoke all on function private.customer_portal_is_temporary_customer(uuid,uuid,text)
  from public, anon, authenticated, service_role;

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
  ), counts as (
    select r.customer_id,count(*) tasks,count(*) filter (where t.result_status<>'not_recorded' or exists(
      select from public.purchase_records p where (p.team_id,p.event_id,p.task_id)=(t.team_id,t.event_id,t.id))) recorded
    from public.booth_tasks t join private.task_booth_effective_requests r
      on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    where (t.team_id,t.event_id)=(p_team_id,p_event_id) and t.archived_at is null group by r.customer_id
  ), recent as (
    select a.*,c.display_name customer_name,case when a.actor_kind='manager' then coalesce(nullif(tm.display_name,''),'成员')
      else '客户自主维护（'||coalesce(nullif(c.display_name,''),'客户')||'）' end actor_name
    from private.customer_portal_events a
    join private.demand_customers c on (c.team_id,c.id)=(a.team_id,a.customer_id)
    left join public.team_members tm on (tm.team_id,tm.user_id)=(a.team_id,a.actor_user_id)
    where (a.team_id,a.event_id)=(p_team_id,p_event_id) order by a.occurred_at desc,a.id limit 50
  )
  -- The five-state portal API presents a still-open legacy settling event as active.
  select jsonb_build_object('eventId',e.id,'eventName',e.name,'eventStatus',case when e.status='settling' then 'active' else e.status end,
    'links',coalesce((select jsonb_agg(summary order by created_at desc,id) from links),'[]'::jsonb),
    'customers',coalesce((select jsonb_agg(jsonb_build_object('customerId',c.id,'customerName',c.display_name,
      'sourceSystem',case when c.source_system='stallrun.field.temporary' then 'stallrun.task-entry' else c.source_system end,
      'taskCount',coalesce(n.tasks,0),'recordedCount',coalesce(n.recorded,0),
      'activeLink',(select summary from links l where l.customer_id=c.id and l.revoked_at is null))
      order by scope.in_event desc,c.display_name,c.id) from private.demand_customers c left join counts n on n.customer_id=c.id
      cross join lateral (select coalesce(n.tasks,0)>0 or exists(select from links l where l.customer_id=c.id) as in_event) scope
      where c.team_id=p_team_id and not private.customer_portal_is_temporary_customer(p_team_id,c.id,c.source_system)
        and (v_team_member or scope.in_event)),'[]'::jsonb),
    'recentEvents',coalesce((select jsonb_agg(jsonb_build_object('id',id,'linkId',link_id,'customerId',customer_id,
      'customerName',customer_name,'eventKind',event_kind,'actorKind',actor_kind,'actorName',actor_name,
      'details',details,'occurredAt',occurred_at) order by occurred_at desc,id) from recent),'[]'::jsonb))
    into strict v_result from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);
  return v_result;
end $$;

create or replace function private.create_customer_portal_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,
  p_customer_id uuid default null,p_customer_name text default null,p_access_mode text default 'read_only',
  p_expires_at timestamptz default null,p_rotate boolean default false,
  p_expected_link_id uuid default null,p_expected_revision integer default null) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.customer_portal_manager(p_team_id,p_event_id);
  v_scope text:='manager:'||v_actor;
  v_name text:=nullif(private.task_entry_customer_name(p_customer_name),'');
  v_duplicate_name constant text:='A customer with this name already exists. Select the customer from the list.';
  v_team_member boolean;
  v_hash text:=private.customer_portal_payload_hash(jsonb_build_array(p_team_id,p_event_id,p_customer_id,p_customer_name,
    p_access_mode,p_expires_at at time zone 'UTC',p_rotate,p_expected_link_id,p_expected_revision));
  v_result jsonb;
  v_receipt jsonb;
  v_customer uuid:=p_customer_id;
  v_source_system text;
  v_existing private.customer_portal_links;
  v_token text;
  v_link private.customer_portal_links;
begin
  v_result:=private.customer_portal_replay(v_scope,p_operation_id,'link_created',v_hash);
  if v_result is not null then
    -- Stage 8E-1 receipts predate the nested token field. Keep their other fields intact.
    select * into v_link from private.customer_portal_links
      where (team_id,event_id,id)=(p_team_id,p_event_id,(v_result #>> '{link,linkId}')::uuid);
    return jsonb_set(v_result, '{link,token}', case when found and v_link.revoked_at is null and v_link.token_ciphertext is not null
      then to_jsonb(private.customer_portal_decrypt(v_link.token_ciphertext)) else 'null'::jsonb end);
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
      and private.task_entry_customer_name(c.display_name)=v_name)
    limit 1;
    if p_customer_id is null then
      if found then raise exception using errcode='23505',message=v_duplicate_name; end if;
      raise exception 'Only team members can create new customer records.' using errcode='42501';
    elsif not found then
      raise exception 'This customer is unavailable.' using errcode='42501';
    end if;
  elsif p_customer_id is null then
    if exists(select from private.demand_customers c where c.team_id=p_team_id
      and private.task_entry_customer_name(c.display_name)=v_name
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
    update private.customer_portal_links set revoked_at=clock_timestamp(),revoked_by=v_actor,token_ciphertext=null,
      updated_at=clock_timestamp(),updated_by=v_actor,revision=revision+1 where id=v_existing.id;
  elsif found then
    raise exception 'A link already exists for this customer.' using errcode='23505';
  end if;
  v_token:=private.customer_portal_random();
  insert into private.customer_portal_links(team_id,event_id,customer_id,access_mode,expires_at,token_hash,token_hint,
      token_ciphertext,created_by,updated_by)
    values(p_team_id,p_event_id,v_customer,p_access_mode,p_expires_at,private.customer_portal_digest(v_token),right(v_token,4),
      private.customer_portal_encrypt(v_token),v_actor,v_actor)
    returning * into v_link;
  perform private.customer_portal_audit(v_link,case when p_rotate then 'link_rotated' else 'link_created' end,v_actor,
    jsonb_strip_nulls(jsonb_build_object('replacedLinkId',v_existing.id,'accessMode',p_access_mode,'expiresAt',p_expires_at)));
  v_receipt:=jsonb_build_object('link',private.customer_portal_link_summary(v_link,false),'token',null,'duplicate',true);
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(v_scope,p_operation_id,'link_created',v_hash,v_receipt);
  return jsonb_build_object('link',private.customer_portal_link_summary(v_link,true),'token',v_token,'duplicate',false);
end $$;

create or replace function private.customer_portal_change_link(p_team uuid,p_event uuid,p_op uuid,p_id uuid,p_version integer,
  p_kind text,p_mode text,p_expires timestamptz) returns jsonb
language plpgsql volatile set search_path='' as $$
declare
  v_actor uuid:=private.customer_portal_manager(p_team,p_event);
  v_scope text:='manager:'||v_actor;
  v_hash text:=private.customer_portal_payload_hash(jsonb_build_array(p_team,p_event,p_id,p_version,p_mode,p_expires at time zone 'UTC'));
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
    perform private.customer_portal_settings(p_mode,p_expires);
    v_link.access_mode:=p_mode;
    v_link.expires_at:=p_expires;
  end if;
  update private.customer_portal_links set revoked_at=v_link.revoked_at,revoked_by=v_link.revoked_by,
    token_ciphertext=v_link.token_ciphertext,
    access_mode=v_link.access_mode,expires_at=v_link.expires_at,updated_at=clock_timestamp(),updated_by=v_actor,revision=revision+1
    where id=p_id returning * into v_link;
  perform private.customer_portal_audit(v_link,p_kind,v_actor,jsonb_build_object('accessMode',v_link.access_mode,'expiresAt',v_link.expires_at));
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(v_scope,p_op,p_kind,v_hash,jsonb_build_object('link',private.customer_portal_link_summary(v_link,false)));
  return jsonb_build_object('link',private.customer_portal_link_summary(v_link,true));
end $$;

revoke all on function private.customer_portal_change_link(uuid,uuid,uuid,uuid,integer,text,text,timestamptz),
  private.list_customer_portal_links(uuid,uuid),
  private.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamptz,boolean,uuid,integer)
  from public, anon, authenticated, service_role;
grant execute on function private.list_customer_portal_links(uuid,uuid),
  private.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamptz,boolean,uuid,integer)
  to authenticated;

notify pgrst, 'reload schema';
commit;
