-- Team membership supplies event access, while direct event access stays scoped.
begin;

alter table public.team_members drop constraint team_members_role_check;
alter table public.team_members add constraint team_members_role_check
  check (role in ('owner','admin','member','guest'));

alter table public.event_members add column absorbed_at timestamptz;
update public.event_members em set absorbed_at=statement_timestamp()
where em.status='active' and exists (select 1 from public.team_members tm
  where (tm.team_id,tm.user_id)=(em.team_id,em.user_id) and tm.membership_kind='member');

alter table public.booth_tasks drop constraint booth_tasks_team_id_event_id_assigned_to_fkey;
alter table public.booth_tasks add constraint booth_tasks_assignee_team_member
  foreign key (team_id,assigned_to) references public.team_members(team_id,user_id);

alter table private.access_passphrases
  add column join_role text not null default 'member' check(join_role in ('admin','member','guest')),
  add column reveal_cipher bytea,
  add constraint access_phrase_cipher_only_enabled check(enabled or reveal_cipher is null);

-- Formal membership takes precedence. An old event row remains available for
-- auditing and historical references, without adding a separate active grant.
create function private.event_participants(p_team uuid,p_event uuid)
returns table(user_id uuid,role text,display_name text,team_role text)
language sql stable security invoker set search_path='' as $$
  select tm.user_id,
    case when tm.membership_kind='event_guest' then em.role
      when tm.role in ('owner','admin') then 'lead'
      when tm.role='guest' then 'viewer' else 'runner' end,
    tm.display_name,case when tm.membership_kind='member' then tm.role end
  from public.team_members tm
  join public.events e on e.team_id=tm.team_id and e.id=p_event
  left join public.event_members em on (em.team_id,em.event_id,em.user_id)=(e.team_id,e.id,tm.user_id)
  where tm.team_id=p_team and tm.status='active' and
    (tm.membership_kind='member' or (em.status='active' and em.absorbed_at is null));
$$;
revoke all on function private.event_participants(uuid,uuid) from public,anon,authenticated;

create or replace function private.can_read_event(t uuid,e uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists(select 1 from public.team_members m
    where m.team_id=t and m.user_id=(select auth.uid()) and m.status='active'
      and (m.membership_kind='member' or exists(select 1 from public.event_members em
        where (em.team_id,em.event_id,em.user_id)=(t,e,m.user_id)
          and em.status='active' and em.absorbed_at is null)));
$$;

create or replace function private.can_manage_event(t uuid,e uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists(select 1 from public.team_members m
    where m.team_id=t and m.user_id=(select auth.uid()) and m.status='active' and
      ((m.membership_kind='member' and m.role in ('owner','admin')) or
       (m.membership_kind='event_guest' and exists(select 1 from public.event_members em
        where (em.team_id,em.event_id,em.user_id)=(t,e,m.user_id)
          and em.role='lead' and em.status='active' and em.absorbed_at is null))));
$$;

alter policy event_member_self on public.event_members
  using(user_id=(select auth.uid()) and status='active' and absorbed_at is null);

create or replace function private.member_access(p_team uuid,p_event uuid,p_user uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('canRead',member.user_id is not null,
    'canManage',coalesce(member.role='lead',false),
    'canManageLeads',coalesce(member.team_role in ('owner','admin'),false))
  from public.events e
  left join private.event_participants(p_team,p_event) member on member.user_id=p_user
  where (e.team_id,e.id)=(p_team,p_event);
$$;

create or replace function private.can_write_field(p_team_id uuid,p_event_id uuid,p_user_id uuid)
returns boolean language sql stable security invoker set search_path='' as $$
  select exists(select 1 from private.event_participants(p_team_id,p_event_id) member where member.user_id=p_user_id);
$$;

create or replace function private.map_asset_capability(p_team uuid,p_event uuid,p_capability text) returns boolean
language sql stable security invoker set search_path='' as $$
  select coalesce((select auth.jwt())->'is_anonymous'='false'::jsonb,false) and case
    when p_event is null and p_capability='read' then private.is_team_member(p_team)
    when p_event is null and p_capability in ('write','catalogue') then exists(
      select 1 from public.team_members m where m.team_id=p_team and m.user_id=(select auth.uid())
        and m.status='active' and m.membership_kind='member' and m.role in ('owner','admin'))
    when not exists(select 1 from public.events e where (e.team_id,e.id)=(p_team,p_event)) then false
    when p_capability='read' then private.can_read_event(p_team,p_event)
    when p_capability='write' then private.can_manage_event(p_team,p_event)
    else false end;
$$;

create or replace function private.get_event_members(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  v_user uuid:=private.member_actor();
  v_access jsonb:=private.member_access(p_team_id,p_event_id,v_user);
  v_members jsonb;
  v_invitations jsonb:='[]'::jsonb;
begin
  if coalesce((v_access->>'canRead')::boolean,false) is not true then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('userId',m.user_id,'displayName',m.display_name,
    'role',m.role,'teamRole',m.team_role,'status',m.status) order by m.display_name,m.user_id),'[]'::jsonb)
  into v_members from (
    select user_id,display_name,role,team_role,'active'::text as status
      from private.event_participants(p_team_id,p_event_id)
    union all
    select em.user_id,tm.display_name,em.role,null,'revoked'
      from public.event_members em join public.team_members tm on (tm.team_id,tm.user_id)=(em.team_id,em.user_id)
      where (em.team_id,em.event_id)=(p_team_id,p_event_id) and em.status='revoked'
        and em.absorbed_at is null and tm.membership_kind='event_guest' and tm.status='active'
        and (v_access->>'canManage')::boolean
  ) m;
  if (v_access->>'canManage')::boolean then
    select coalesce(jsonb_agg(jsonb_build_object('invitationId',i.id,'role',i.role,
      'status',case when i.status='pending' and i.expires_at<=now() then 'expired' else i.status end,
      'expiresAt',i.expires_at) order by i.created_at desc,i.id),'[]'::jsonb)
    into v_invitations from private.event_invitations i where (i.team_id,i.event_id)=(p_team_id,p_event_id);
  end if;
  return jsonb_build_object('canManage',(v_access->>'canManage')::boolean,
    'canManageLeads',(v_access->>'canManageLeads')::boolean,'members',v_members,'invitations',v_invitations);
end $$;

create or replace function private.list_my_access_spaces() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_user uuid:=private.member_actor(); v_teams jsonb; v_events jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'role',m.role,'membershipKind',m.membership_kind,
    'isMine',m.role in ('owner','admin'),'canManage',m.role in ('owner','admin')) order by t.name,t.id),'[]'::jsonb)
    into v_teams from public.teams t join public.team_members m on m.team_id=t.id and m.user_id=v_user
    where m.status='active' and m.membership_kind='member';
  select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'teamId',e.team_id,'name',e.name,'teamName',t.name,
    'teamRole',m.role,'role',case when m.membership_kind='event_guest' then em.role when m.role in ('owner','admin') then 'lead'
      when m.role='guest' then 'viewer' else 'runner' end,
    'status',e.status,'startsAt',e.starts_at,
    'isMine',private.can_manage_event(e.team_id,e.id),'canManage',private.can_manage_event(e.team_id,e.id),
    'isGuest',m.membership_kind='event_guest','membershipKind',m.membership_kind,'privacy',e.outsider_privacy,
    'canViewMemberProfiles',private.can_view_event_member_profiles(e.team_id,e.id)) order by e.starts_at nulls last,e.name,e.id),'[]'::jsonb)
    into v_events from public.team_members m
    join public.events e on e.team_id=m.team_id join public.teams t on t.id=e.team_id
    left join public.event_members em on (em.team_id,em.event_id,em.user_id)=(m.team_id,e.id,v_user)
    where m.user_id=v_user and m.status='active' and
      (m.membership_kind='member' or (em.status='active' and em.absorbed_at is null));
  return jsonb_build_object('teams',v_teams,'events',v_events);
end $$;

create function private.access_phrase_cipher(p_plain text,p_cipher bytea default null) returns bytea
language plpgsql volatile security invoker set search_path='' as $$
declare v_schema text; v_pepper text; v_value bytea;
begin
  select n.nspname into strict v_schema from pg_catalog.pg_extension e join pg_catalog.pg_namespace n on n.oid=e.extnamespace where e.extname='pgcrypto';
  select s.pepper||'/stallrun/passphrase-reveal/v1' into strict v_pepper from private.access_phrase_secret s where s.singleton;
  if p_plain is not null then
    execute format('select %I.pgp_sym_encrypt($1,$2,''cipher-algo=aes256'')',v_schema) into v_value using p_plain,v_pepper;
  elsif p_cipher is not null then
    execute format('select convert_to(%I.pgp_sym_decrypt($1,$2),''UTF8'')',v_schema) into v_value using p_cipher,v_pepper;
  end if;
  return v_value;
end $$;
revoke all on function private.access_phrase_cipher(text,bytea) from public,anon,authenticated;

create or replace function private.get_access_settings(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_user uuid:=private.member_actor(); v_row private.access_passphrases%rowtype; v_privacy text;
begin
  if p_team_id is null or (p_event_id is null and not exists(select 1 from public.team_members m
    where m.team_id=p_team_id and m.user_id=v_user and m.status='active' and m.membership_kind='member' and m.role in ('owner','admin')))
    or (p_event_id is not null and not private.can_manage_event(p_team_id,p_event_id)) then
    raise exception 'Access settings are unavailable.' using errcode='42501'; end if;
  if p_event_id is not null then
    select e.outsider_privacy into strict v_privacy from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);
  end if;
  select * into v_row from private.access_passphrases p
    where p.scope_kind=case when p_event_id is null then 'team' else 'event' end and p.scope_id=coalesce(p_event_id,p_team_id);
  return jsonb_build_object('teamId',p_team_id,'eventId',p_event_id,'enabled',coalesce(v_row.enabled,false),
    'revision',coalesce(v_row.revision,0),'privacy',v_privacy,'joinRole',coalesce(v_row.join_role,'member'),
    'passphrase',convert_from(private.access_phrase_cipher(null,v_row.reveal_cipher),'UTF8'));
end $$;

create or replace function private.save_access_role_settings(p_team_id uuid,p_event_id uuid,p_expected_revision integer,
  p_enabled boolean,p_passphrase text,p_privacy text,p_operation_id uuid,p_join_role text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid:=private.member_actor(); v_kind text:=case when p_event_id is null then 'team' else 'event' end;
  v_scope uuid:=coalesce(p_event_id,p_team_id); v_phrase text:=private.normalize_access_passphrase(p_passphrase);
  v_row private.access_passphrases%rowtype; v_receipt private.access_command_receipts%rowtype; v_digest text; v_result jsonb;
  v_lookup text; v_verifier text; v_cipher bytea;
begin
  if p_team_id is null or p_operation_id is null or p_expected_revision is null or p_expected_revision<0 or p_enabled is null
    or (p_privacy is not null and (p_event_id is null or p_privacy not in ('low','high')))
    or (p_join_role is not null and p_join_role not in ('admin','member','guest'))
    or (p_passphrase is not null and (not p_enabled or not private.access_phrase_valid(v_phrase))) then
    raise exception 'Access settings are invalid.' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('stallrun.access-command/'||v_user::text||'/'||p_operation_id::text,0));
  perform pg_advisory_xact_lock(hashtextextended('stallrun.access-scope/'||v_kind||'/'||v_scope::text,0));
  perform 1 from public.teams t where t.id=p_team_id for key share;
  if p_event_id is not null then perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  else perform 1 from public.team_members m where m.team_id=p_team_id and m.user_id=v_user for update; end if;
  perform private.get_access_settings(p_team_id,p_event_id);
  v_digest:=private.access_phrase_digest((jsonb_build_array(p_team_id,p_event_id,p_expected_revision,p_enabled,v_phrase,p_privacy)
    || case when p_join_role is null then '[]'::jsonb else jsonb_build_array(p_join_role) end)::text);
  select * into v_receipt from private.access_command_receipts r where r.user_id=v_user and r.operation_id=p_operation_id;
  if found then
    if v_receipt.command<>'save_access_settings' or v_receipt.request_digest<>v_digest then raise exception 'The operation was already used.' using errcode='22023'; end if;
    -- The receipt never stores a recoverable passphrase. Only reveal the
    -- currently active value when this receipt still describes the settings.
    v_result:=private.get_access_settings(p_team_id,p_event_id);
    if v_result->'revision'=v_receipt.result->'revision' then return v_result; end if;
    return v_receipt.result||jsonb_build_object('passphrase',null);
  end if;
  select * into v_row from private.access_passphrases p where p.scope_kind=v_kind and p.scope_id=v_scope for update;
  if coalesce(v_row.revision,0)<>p_expected_revision then raise exception 'Access settings changed; reload before saving.' using errcode='40001'; end if;
  if p_enabled then
    if v_phrase is null then
      if not coalesce(v_row.enabled,false) then raise exception 'A passphrase is required to enable joining.' using errcode='22023'; end if;
      v_lookup:=v_row.lookup_digest; v_verifier:=v_row.verifier; v_cipher:=v_row.reveal_cipher;
    else
      v_lookup:=private.access_phrase_digest(v_kind||'/'||v_phrase); v_verifier:=private.access_phrase_hash(v_phrase);
      v_cipher:=private.access_phrase_cipher(v_phrase);
    end if;
  end if;
  insert into private.access_passphrases(scope_kind,scope_id,team_id,event_id,enabled,revision,lookup_digest,verifier,updated_by,join_role,reveal_cipher)
    values(v_kind,v_scope,p_team_id,p_event_id,p_enabled,p_expected_revision+1,v_lookup,v_verifier,v_user,
      coalesce(p_join_role,v_row.join_role,'member'),v_cipher)
    on conflict(scope_kind,scope_id) do update set enabled=excluded.enabled,revision=excluded.revision,lookup_digest=excluded.lookup_digest,
      verifier=excluded.verifier,updated_by=excluded.updated_by,updated_at=clock_timestamp(),
      join_role=excluded.join_role,reveal_cipher=excluded.reveal_cipher;
  if p_privacy is not null then update public.events e set outsider_privacy=p_privacy where e.team_id=p_team_id and e.id=p_event_id; end if;
  v_result:=private.get_access_settings(p_team_id,p_event_id);
  insert into private.access_command_receipts(user_id,operation_id,command,request_digest,result)
    values(v_user,p_operation_id,'save_access_settings',v_digest,v_result-'passphrase');
  return v_result;
exception when unique_violation then
  -- The index's raw DETAIL contains the private HMAC lookup value. Keep the
  -- conventional conflict SQLSTATE, but never expose its key or another scope.
  raise exception 'The passphrase is already in use for this joining type. Choose another.'
    using errcode='23505',detail='The current settings were not changed.';
end $$;
create or replace function private.save_access_settings(p_team_id uuid,p_event_id uuid,p_expected_revision integer,
  p_enabled boolean,p_passphrase text,p_privacy text,p_operation_id uuid) returns jsonb
language sql volatile security definer set search_path='' as $$
  select private.save_access_role_settings(p_team_id,p_event_id,p_expected_revision,p_enabled,p_passphrase,p_privacy,p_operation_id,null);
$$;
create function public.save_access_role_settings(p_team_id uuid,p_event_id uuid,p_expected_revision integer,
  p_enabled boolean,p_passphrase text,p_join_role text,p_operation_id uuid) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.save_access_role_settings(p_team_id,p_event_id,p_expected_revision,p_enabled,p_passphrase,null,p_operation_id,p_join_role);
$$;
revoke all on function private.save_access_role_settings(uuid,uuid,integer,boolean,text,text,uuid,text),
  public.save_access_role_settings(uuid,uuid,integer,boolean,text,text,uuid) from public,anon,authenticated;
grant execute on function private.save_access_role_settings(uuid,uuid,integer,boolean,text,text,uuid,text),
  public.save_access_role_settings(uuid,uuid,integer,boolean,text,text,uuid) to authenticated;
comment on table private.access_passphrases is 'Private normalized passphrase HMAC lookup, bcrypt verifier, and optional encrypted manager-only reveal.';

create or replace function private.join_by_passphrase(p_kind text,p_passphrase text,p_display_name text,p_operation_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid:=private.member_actor(); v_phrase text:=private.normalize_access_passphrase(p_passphrase);
  v_name text:=btrim(normalize(p_display_name,NFKC)); v_row private.access_passphrases%rowtype;
  v_team_member public.team_members%rowtype; v_event_member public.event_members%rowtype;
  v_receipt private.access_command_receipts%rowtype; v_attempt private.access_join_attempts%rowtype;
  v_digest text; v_result jsonb; v_lookup text; v_duplicate boolean:=false; v_team_name text; v_event_name text;
  v_event_role text;
begin
  if p_operation_id is null or p_kind is null or p_kind not in ('team','event') or v_name is null or length(v_name) not between 1 and 80 or v_name ~ '[[:cntrl:]]' then
    raise exception 'Provide the joining type, display name and operation.' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('stallrun.access-command/'||v_user::text||'/'||p_operation_id::text,0));
  v_digest:=private.access_phrase_digest(jsonb_build_array(p_kind,v_phrase,v_name)::text);
  select * into v_receipt from private.access_command_receipts r where r.user_id=v_user and r.operation_id=p_operation_id;
  if found then
    if v_receipt.command<>'join_by_passphrase' or v_receipt.request_digest<>v_digest then raise exception 'The operation was already used.' using errcode='22023'; end if;
    if not (v_receipt.result->>'ok')::boolean then return v_receipt.result; end if;
    select * into v_team_member from public.team_members m where m.team_id=(v_receipt.result->>'teamId')::uuid and m.user_id=v_user;
    if v_team_member.status is distinct from 'active' or (p_kind='team' and v_team_member.membership_kind<>'member')
      or (p_kind='event' and not private.can_read_event(v_team_member.team_id,(v_receipt.result->>'eventId')::uuid)) then
      return jsonb_build_object('ok',false,'reason','unavailable'); end if;
    return v_receipt.result||jsonb_build_object('duplicate',true,'membershipKind',v_team_member.membership_kind);
  end if;
  -- Counts are persisted even on failure: do not raise after recording an attempt.
  insert into private.access_join_attempts(user_id,window_started_at,attempts) values(v_user,clock_timestamp(),0) on conflict do nothing;
  select * into strict v_attempt from private.access_join_attempts a where a.user_id=v_user for update;
  if v_attempt.window_started_at<=clock_timestamp()-interval '15 minutes' then
    update private.access_join_attempts set window_started_at=clock_timestamp(),attempts=0 where user_id=v_user returning * into v_attempt;
  end if;
  if v_attempt.attempts>=10 then
    v_result:=jsonb_build_object('ok',false,'reason','rate_limited','retryAfterSeconds',greatest(1,ceil(extract(epoch from v_attempt.window_started_at+interval '15 minutes'-clock_timestamp()))::integer));
  else
    update private.access_join_attempts set attempts=attempts+1 where user_id=v_user;
    v_result:=jsonb_build_object('ok',false,'reason','unavailable');
    if private.access_phrase_valid(v_phrase) then
      v_lookup:=private.access_phrase_digest(p_kind||'/'||v_phrase);
      select * into v_row from private.access_passphrases p where p.scope_kind=p_kind and p.enabled and p.lookup_digest=v_lookup;
      if found then
        perform pg_advisory_xact_lock(hashtextextended('stallrun.access-scope/'||p_kind||'/'||v_row.scope_id::text,0));
        perform 1 from public.teams t where t.id=v_row.team_id for key share;
        if p_kind='event' then perform private.lock_member_scope(v_row.team_id,v_row.event_id,array[v_user]);
        else perform 1 from public.team_members m where m.team_id=v_row.team_id and m.user_id=v_user for update; end if;
        select * into v_row from private.access_passphrases p where p.scope_kind=p_kind and p.scope_id=v_row.scope_id for update;
        if v_row.enabled and v_row.lookup_digest=v_lookup and private.access_phrase_hash(v_phrase,v_row.verifier)=v_row.verifier
          and (p_kind='team' or exists(select 1 from public.events e where e.team_id=v_row.team_id and e.id=v_row.event_id and e.status in ('draft','prepared','active'))) then
          select * into v_team_member from public.team_members m where m.team_id=v_row.team_id and m.user_id=v_user;
          if (v_team_member.user_id is null or v_team_member.status='active') then
            select * into v_event_member from public.event_members em where em.team_id=v_row.team_id and em.event_id=v_row.event_id and em.user_id=v_user;
            if p_kind='team' or v_team_member.membership_kind='member' or v_event_member.user_id is null or
              (v_event_member.status='active' and v_event_member.absorbed_at is null) then
              v_duplicate:=case when p_kind='team' then v_team_member.membership_kind='member'
                else v_team_member.membership_kind='member' or v_event_member.user_id is not null end;
              insert into public.team_members(team_id,user_id,role,status,display_name,membership_kind)
                values(v_row.team_id,v_user,case when p_kind='team' then v_row.join_role else 'member' end,
                  'active',v_name,case when p_kind='team' then 'member' else 'event_guest' end)
                on conflict(team_id,user_id) do nothing;
              select * into strict v_team_member from public.team_members m where m.team_id=v_row.team_id and m.user_id=v_user for update;
              if v_team_member.status='active' then
                if p_kind='team' and v_team_member.membership_kind='event_guest' then
                  update public.team_members set membership_kind='member',role=v_row.join_role
                    where team_id=v_row.team_id and user_id=v_user;
                  update public.event_members set absorbed_at=statement_timestamp()
                    where team_id=v_row.team_id and user_id=v_user and status='active' and absorbed_at is null;
                  v_team_member.membership_kind:='member';
                end if;
                if p_kind='event' and v_team_member.membership_kind='event_guest' then
                  v_event_role:=case v_row.join_role when 'admin' then 'lead' when 'guest' then 'viewer' else 'runner' end;
                  insert into public.event_members(team_id,event_id,user_id,role,status)
                    values(v_row.team_id,v_row.event_id,v_user,v_event_role,'active') on conflict do nothing;
                  select * into strict v_event_member from public.event_members em where em.team_id=v_row.team_id and em.event_id=v_row.event_id and em.user_id=v_user for update;
                end if;
                if p_kind='team' or v_team_member.membership_kind='member' or v_event_member.status='active' then
                  select t.name into v_team_name from public.teams t where t.id=v_row.team_id;
                  select e.name into v_event_name from public.events e where e.team_id=v_row.team_id and e.id=v_row.event_id;
                  v_result:=jsonb_build_object('ok',true,'teamId',v_row.team_id,'eventId',v_row.event_id,'teamName',v_team_name,'eventName',v_event_name,
                    'membershipKind',v_team_member.membership_kind,'duplicate',coalesce(v_duplicate,false));
                end if;
              end if;
            end if;
          end if;
        end if;
      end if;
    end if;
  end if;
  insert into private.access_command_receipts(user_id,operation_id,command,request_digest,result)
    values(v_user,p_operation_id,'join_by_passphrase',v_digest,v_result);
  return v_result;
end $$;

create or replace function private.accept_event_invitation(p_token text,p_display_name text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_invite private.event_invitations%rowtype;
  v_team_member public.team_members%rowtype;
  v_event_member public.event_members%rowtype;
  v_effective_role text;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$'
    or p_display_name is null or length(p_display_name)>80 or length(btrim(p_display_name))=0 then
    raise exception 'Provide the invitation and display name.' using errcode='22023';
  end if;
  -- This unlocked lookup discovers the scope only. Every decision is repeated
  -- after the shared activity/membership locks and the invitation row lock.
  select * into v_invite from private.event_invitations i
    where i.token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex');
  if not found then raise exception 'The invitation is unavailable.' using errcode='42501'; end if;
  perform private.lock_member_scope(v_invite.team_id,v_invite.event_id,array[v_user,v_invite.invited_by]);
  select * into v_invite from private.event_invitations i where i.id=v_invite.id for update;
  select * into v_team_member from public.team_members tm where tm.team_id=v_invite.team_id and tm.user_id=v_user;
  if found and v_team_member.status<>'active' then
    raise exception 'Team access was revoked; an invitation cannot restore it.' using errcode='42501';
  end if;
  select * into v_event_member from public.event_members em
    where em.team_id=v_invite.team_id and em.event_id=v_invite.event_id and em.user_id=v_user;
  select role into v_effective_role from private.event_participants(v_invite.team_id,v_invite.event_id) where user_id=v_user;
  if v_invite.status='accepted' then
    if v_invite.accepted_by is distinct from v_user or v_team_member.status is distinct from 'active'
      or v_effective_role is null then
      raise exception 'The invitation is unavailable.' using errcode='42501';
    end if;
    return jsonb_build_object('teamId',v_invite.team_id,'eventId',v_invite.event_id,
      'role',v_effective_role,'duplicate',true);
  end if;
  if v_invite.status<>'pending' or v_invite.expires_at<=clock_timestamp()
    or coalesce((private.member_access(v_invite.team_id,v_invite.event_id,v_invite.invited_by)->>'canManage')::boolean,false) is not true then
    raise exception 'The invitation is unavailable.' using errcode='42501';
  end if;
  if v_team_member.membership_kind='member' then
    return jsonb_build_object('teamId',v_invite.team_id,'eventId',v_invite.event_id,'role',v_effective_role,'duplicate',true);
  end if;
  if v_event_member.user_id is not null then
    if v_event_member.status='revoked' then
      raise exception 'Activity access was revoked; an invitation cannot restore it.' using errcode='42501';
    end if;
    raise exception 'The account already belongs to this activity.' using errcode='22023';
  end if;
  -- Different activities can invite the same new teammate concurrently. The
  -- unique member key serializes the insert; recheck any winner's status/role.
  insert into public.team_members(team_id,user_id,role,status,display_name,membership_kind)
    values(v_invite.team_id,v_user,'member','active',btrim(p_display_name),'event_guest') on conflict(team_id,user_id) do nothing;
  select * into v_team_member from public.team_members tm
    where tm.team_id=v_invite.team_id and tm.user_id=v_user for update;
  if v_team_member.status<>'active' then
    raise exception 'Team access was revoked; an invitation cannot restore it.' using errcode='42501';
  end if;
  if v_team_member.membership_kind='member' then
    select role into strict v_effective_role from private.event_participants(v_invite.team_id,v_invite.event_id) where user_id=v_user;
    return jsonb_build_object('teamId',v_invite.team_id,'eventId',v_invite.event_id,'role',v_effective_role,'duplicate',true);
  end if;
  -- A concurrent join to another activity can make the membership insert wait.
  -- Check the deadline again before consuming the invitation.
  if v_invite.expires_at<=clock_timestamp() then
    raise exception 'The invitation expired before acceptance completed.' using errcode='42501';
  end if;
  insert into public.event_members(team_id,event_id,user_id,role,status)
    values(v_invite.team_id,v_invite.event_id,v_user,v_invite.role,'active');
  update private.event_invitations set status='accepted',accepted_by=v_user,accepted_at=clock_timestamp() where id=v_invite.id;
  return jsonb_build_object('teamId',v_invite.team_id,'eventId',v_invite.event_id,'role',v_invite.role,'duplicate',false);
end;
$$;

create or replace function private.update_event_member(
  p_operation_id uuid,p_team_id uuid,p_event_id uuid,p_user_id uuid,
  p_expected_role text,p_expected_status text,p_role text,p_status text
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_access jsonb;
  v_payload jsonb;
  v_receipt private.member_command_receipts%rowtype;
  v_target public.event_members%rowtype;
  v_result jsonb;
begin
  if p_operation_id is null or p_team_id is null or p_event_id is null or p_user_id is null
    or p_expected_role is null or p_expected_role not in ('lead','runner','viewer')
    or p_expected_status is null or p_expected_status not in ('active','revoked')
    or p_role is null or p_role not in ('lead','runner','viewer')
    or p_status is null or p_status not in ('active','revoked') then
    raise exception 'Provide the operation and expected membership values.' using errcode='22023';
  end if;
  if p_user_id=v_user then raise exception 'Self role changes are not available.' using errcode='42501'; end if;
  v_payload := jsonb_build_object('teamId',p_team_id,'eventId',p_event_id,'userId',p_user_id,
    'expectedRole',p_expected_role,'expectedStatus',p_expected_status,'role',p_role,'status',p_status);
  perform pg_advisory_xact_lock(hashtextextended('stallrun.members/'||v_user::text||'/'||p_operation_id::text,0));
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user,p_user_id]);
  v_access := private.member_access(p_team_id,p_event_id,v_user);
  if coalesce((v_access->>'canManage')::boolean,false) is not true then
    raise exception 'An active activity manager is required.' using errcode='42501';
  end if;
  select * into v_target from public.event_members em
    where em.team_id=p_team_id and em.event_id=p_event_id and em.user_id=p_user_id and em.absorbed_at is null;
  if not found or not exists(select 1 from public.team_members tm
    where tm.team_id=p_team_id and tm.user_id=p_user_id and tm.status='active' and tm.membership_kind='event_guest') then
    raise exception 'The member is unavailable.' using errcode='42501';
  end if;
  if not (v_access->>'canManageLeads')::boolean and
    (v_target.role='lead' or p_role='lead' or (v_target.status='revoked' and p_status='active')) then
    raise exception 'Only a team owner or admin can perform this membership change.' using errcode='42501';
  end if;
  select * into v_receipt from private.member_command_receipts r where r.user_id=v_user and r.operation_id=p_operation_id;
  if found then
    if v_receipt.command_type<>'update_member' or v_receipt.payload is distinct from v_payload then
      raise exception 'The operation ID was used with different content.' using errcode='22023';
    end if;
    if v_target.role is distinct from v_receipt.result->>'role' or v_target.status is distinct from v_receipt.result->>'status' then
      raise exception 'The member changed after the original operation.' using errcode='40001';
    end if;
    return v_receipt.result||jsonb_build_object('duplicate',true);
  end if;
  if v_target.role<>p_expected_role or v_target.status<>p_expected_status then
    raise exception 'The member changed; refresh before applying another change.' using errcode='40001';
  end if;
  if v_target.role='lead' and v_target.status='active' and (p_role<>'lead' or p_status<>'active')
    and not exists(select 1 from private.event_participants(p_team_id,p_event_id) m
      where m.user_id<>p_user_id and m.role='lead') then
    raise exception 'The last active activity lead cannot be removed.' using errcode='23514';
  end if;
  update public.event_members set role=p_role,status=p_status
    where team_id=p_team_id and event_id=p_event_id and user_id=p_user_id;
  v_result := jsonb_build_object('userId',p_user_id,'role',p_role,'status',p_status,'duplicate',false);
  insert into private.member_command_receipts(user_id,operation_id,command_type,team_id,event_id,payload,result)
    values(v_user,p_operation_id,'update_member',p_team_id,p_event_id,v_payload,v_result);
  return v_result;
end;
$$;


create or replace function private.field_venue_members(p_team_id uuid,p_event_id uuid,p_venue_id uuid)
returns uuid[] language sql stable security invoker set search_path='' as $$
  select coalesce(array_agg(p.user_id order by p.user_id),array[]::uuid[])
  from private.field_presence p
  where (p.team_id,p.event_id,p.venue_id)=(p_team_id,p_event_id,p_venue_id)
    and private.can_write_field(p_team_id,p_event_id,p.user_id);
$$;

create or replace function private.get_field_presence(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_marks jsonb;
begin
  if v_user is distinct from p_expected_user_id or not private.can_read_event(p_team_id,p_event_id) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'userId',p.user_id,'displayName',tm.display_name,'venueId',v.id,'venueName',v.name,'markedAt',p.marked_at
  ) order by p.marked_at desc,p.user_id),'[]'::jsonb) into v_marks
  from private.field_presence p
  join public.venues v on (v.team_id,v.id)=(p.team_id,p.venue_id)
  join public.team_members tm on (tm.team_id,tm.user_id)=(p.team_id,p.user_id) and tm.status='active'
  where (p.team_id,p.event_id)=(p_team_id,p_event_id)
    and private.can_write_field(p_team_id,p_event_id,p.user_id);
  return v_marks;
end;
$$;

create or replace function private.send_field_chat_message(
  p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_expected_user uuid,p_kind text,p_body text,
  p_task_id uuid,p_images text[],p_mention_users uuid[],p_mention_all boolean,p_mention_venue_id uuid
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_body text:=btrim(coalesce(p_body,''));
  v_images text[]:=coalesce(p_images,array[]::text[]);
  v_users uuid[]:=coalesce(p_mention_users,array[]::uuid[]);
  v_all boolean:=coalesce(p_mention_all,false) or p_kind='rescue';
  v_hash text;
  v_path text;
  v_name text;
  v_label text;
  v_venue_name text;
  v_labels text[];
  v_venue_users uuid[];
  v_existing public.field_chat_messages%rowtype;
begin
  if p_expected_user is distinct from v_actor then
    raise exception 'The signed-in account changed.' using errcode='42501';
  end if;
  if p_operation_id is null or p_team_id is null or p_event_id is null
    or p_kind is null or p_kind not in ('message','rescue') or length(v_body)>3000
    or cardinality(v_images)>3 or cardinality(v_users)>40
    or (v_body='' and p_task_id is null and cardinality(v_images)=0)
    or (p_kind='rescue' and v_body='') then
    raise exception 'Provide a valid message, attachment or task.' using errcode='22023';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not coalesce((private.member_access(p_team_id,p_event_id,v_actor)->>'canRead')::boolean,false) then
    raise exception 'The activity chat is unavailable.' using errcode='42501';
  end if;
  v_hash:=encode(sha256(convert_to(jsonb_build_array(p_kind,v_body,p_task_id,v_images,v_users,v_all,p_mention_venue_id)::text,'UTF8')),'hex');
  select * into v_existing from public.field_chat_messages m
    where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if v_existing.author_id<>v_actor or v_existing.payload_hash<>v_hash then
      raise exception 'The chat operation is already used.' using errcode='23505';
    end if;
    return private.field_chat_message_json(v_existing,v_actor);
  end if;
  if p_task_id is not null then
    select b.normalized_booth_code||' · '||r.item_name into v_label
    from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
    where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,p_task_id);
    if not found then raise exception 'The task does not belong to this activity.' using errcode='22023'; end if;
  end if;
  if p_mention_venue_id is not null then
    select v.name into v_venue_name from public.venues v
    where (v.team_id,v.id)=(p_team_id,p_mention_venue_id)
      and exists(select 1 from public.halls h join public.event_maps m
        on m.team_id=h.team_id and m.hall_id=h.id
        where h.team_id=p_team_id and h.venue_id=v.id and m.event_id=p_event_id);
    if not found then raise exception 'The venue does not belong to this activity.' using errcode='22023'; end if;
  end if;
  if cardinality(v_images)<>(select count(distinct u.path) from unnest(v_images) u(path)) then
    raise exception 'Duplicate or missing attachment.' using errcode='22023';
  end if;
  foreach v_path in array v_images loop
    if not private.field_chat_image_path(v_path)
      or split_part(v_path,'/',1)<>p_team_id::text
      or split_part(v_path,'/',2)<>p_event_id::text
      or split_part(v_path,'/',3)<>v_actor::text
      or split_part(v_path,'/',4)<>p_operation_id::text
      or not exists(select 1 from storage.objects o where o.bucket_id='stallrun-field-chat' and o.name=v_path and o.owner_id=v_actor::text) then
      raise exception 'The image upload is unavailable.' using errcode='22023';
    end if;
  end loop;
  if exists(select 1 from unnest(v_users) u(id)
    where not private.can_write_field(p_team_id,p_event_id,u.id)) then
    raise exception 'A mentioned member is unavailable.' using errcode='22023';
  end if;
  select display_name into strict v_name from public.team_members where (team_id,user_id)=(p_team_id,v_actor);
  select coalesce(array_agg(tm.display_name order by tm.user_id),array[]::text[]) into v_labels
    from public.team_members tm where tm.team_id=p_team_id and tm.user_id=any(v_users);
  if v_all then v_labels:=array_prepend('全体成员',v_labels); end if;
  if v_venue_name is not null then v_labels:=array_append(v_labels,v_venue_name); end if;
  v_venue_users:=private.field_chat_venue_users(p_team_id,p_event_id,p_mention_venue_id);
  insert into public.field_chat_messages (
    team_id,event_id,id,author_id,author_name,kind,body,task_id,task_label,image_paths,mention_labels,mention_venue_id,payload_hash
  ) values (p_team_id,p_event_id,p_operation_id,v_actor,v_name,p_kind,v_body,p_task_id,v_label,v_images,v_labels,p_mention_venue_id,v_hash)
  returning * into v_existing;
  insert into private.field_chat_mentions(team_id,event_id,message_id,user_id)
    select p_team_id,p_event_id,p_operation_id,m.user_id
    from private.event_participants(p_team_id,p_event_id) m
    where m.user_id<>v_actor and (v_all or m.user_id=any(v_users) or m.user_id=any(v_venue_users));
  return private.field_chat_message_json(v_existing,v_actor);
end;
$$;

create or replace function private.field_push_candidates(
  p_subscription_id uuid default null,p_kind text default null,p_team_id uuid default null,
  p_event_id uuid default null,p_subject_id uuid default null
) returns table (
  subscription_id uuid,kind text,team_id uuid,event_id uuid,subject_id uuid,occurrence text,
  map_id uuid,task_id uuid,title text,body text,due_at timestamptz
) language sql stable security invoker set search_path='' as $$
  with eligible_subscribers as (
    select s.id,s.user_id,s.enrolled_at from private.field_push_subscriptions s
    where p_subscription_id is null or s.id=p_subscription_id
  )
  select s.id,'deferral'::text,d.team_id,d.event_id,d.task_id,
    extract(epoch from d.due_at)::text||':'||d.lead_minutes::text,
    b.event_map_id,d.task_id,'StallRun · 滞后提醒'::text,
    replace(replace(replace(d.message_template,'{booth}',b.normalized_booth_code),
      '{time}',to_char(d.due_at at time zone 'Asia/Tokyo','HH24:MI')),'{lead}',d.lead_minutes::text),
    d.due_at - make_interval(mins=>d.lead_minutes)
  from public.field_deferrals d
  join public.events e on (e.team_id,e.id)=(d.team_id,d.event_id)
  join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(d.team_id,d.event_id,d.task_id)
  join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
  join eligible_subscribers s on s.enrolled_at<=d.due_at
  where (p_kind is null or p_kind='deferral')
    and (p_team_id is null or d.team_id=p_team_id) and (p_event_id is null or d.event_id=p_event_id)
    and (p_subject_id is null or d.task_id=p_subject_id)
    and d.removed_at is null and e.status<>'archived'
    and statement_timestamp()>=d.due_at - make_interval(mins=>d.lead_minutes)
    and statement_timestamp()<=greatest(d.due_at,e.ends_at+interval '1 hour')+interval '1 hour'
    and private.member_access(d.team_id,d.event_id,s.user_id)->>'canRead'='true'
    and case d.audience_kind
      when 'self' then d.recipient_id=s.user_id
      when 'venue' then s.user_id=any(private.field_venue_members(d.team_id,d.event_id,d.audience_venue_id))
      else (d.audience_kind='all' or d.audience_user_id=s.user_id)
        and private.can_write_field(d.team_id,d.event_id,s.user_id)
    end
  union all
  select s.id,'chat'::text,m.team_id,m.event_id,m.id,''::text,
    coalesce(b.event_map_id,first_map.id),null::uuid,
    case when m.kind='rescue' then 'StallRun · 活动救援呼叫' else 'StallRun · 聊天提及' end,
    case when m.kind='rescue' then '有人在活动聊天发出了救援呼叫。' else '你在活动聊天中被提及。' end,
    m.created_at
  from public.events e
  join lateral (
    select recent.* from public.field_chat_messages recent where (recent.team_id,recent.event_id)=(e.team_id,e.id)
    order by recent.sequence desc limit 50
  ) m on true
  join lateral (
    select em.id from public.event_maps em where (em.team_id,em.event_id)=(e.team_id,e.id)
    order by em.created_at,em.id limit 1
  ) first_map on true
  left join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(m.team_id,m.event_id,m.task_id)
  left join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
  join eligible_subscribers s on s.enrolled_at<=m.created_at and s.user_id<>m.author_id
  where (p_kind is null or p_kind='chat')
    and (p_team_id is null or m.team_id=p_team_id) and (p_event_id is null or m.event_id=p_event_id)
    and (p_subject_id is null or m.id=p_subject_id)
    and e.status not in ('closed','archived')
    and private.member_access(m.team_id,m.event_id,s.user_id)->>'canRead'='true'
    and (exists(select 1 from private.field_chat_mentions n
      where (n.team_id,n.event_id,n.message_id,n.user_id)=(m.team_id,m.event_id,m.id,s.user_id))
      or s.user_id=any(private.field_venue_members(m.team_id,m.event_id,m.mention_venue_id)));
$$;

-- A scoped activity manager can select reusable assets for that activity
-- without a grant to the team's general library, historical templates or edits.
create function private.list_activity_map_assets(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_venues jsonb; v_halls jsonb; v_templates jsonb;
begin
  perform private.member_actor();
  if p_event_id is null or not private.map_asset_capability(p_team_id,p_event_id,'write') then
    raise exception 'Activity map assets are unavailable.' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(to_jsonb(v) order by v.name,v.id),'[]'::jsonb) into v_venues
    from public.venues v where v.team_id=p_team_id;
  select coalesce(jsonb_agg(to_jsonb(h) order by h.name,h.id),'[]'::jsonb) into v_halls
    from public.halls h where h.team_id=p_team_id;
  select coalesce(jsonb_agg(private.map_draft_row(v) order by v.saved_at desc,d.id),'[]'::jsonb) into v_templates
    from private.map_drafts d join private.map_draft_versions v on (v.team_id,v.draft_id,v.revision)=(d.team_id,d.id,d.revision)
    where d.team_id=p_team_id and d.event_id is null and d.hall_id is not null;
  return jsonb_build_object('venues',v_venues,'halls',v_halls,'templates',v_templates);
end $$;
create function public.list_activity_map_assets(p_team_id uuid,p_event_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select private.list_activity_map_assets(p_team_id,p_event_id);
$$;
revoke all on function private.list_activity_map_assets(uuid,uuid),public.list_activity_map_assets(uuid,uuid) from public,anon,authenticated;
grant execute on function private.list_activity_map_assets(uuid,uuid),public.list_activity_map_assets(uuid,uuid) to authenticated;

create or replace function private.can_access_map_draft_image(p_path text) returns boolean
language sql stable security definer set search_path='' as $$
  select case when p_path ~ '^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/){2}(?:template|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[0-9a-f]{64}$'
    then private.map_asset_capability(split_part(p_path,'/',2)::uuid,nullif(split_part(p_path,'/',3),'template')::uuid,'read')
      or (split_part(p_path,'/',3)='template' and exists(
        select 1 from private.map_draft_versions v join private.map_drafts d on (d.team_id,d.id)=(v.team_id,v.draft_id)
        where v.team_id=split_part(p_path,'/',2)::uuid and v.image_path=p_path and d.event_id is not null
          and private.map_asset_capability(d.team_id,d.event_id,'write')
      ))
    else false end;
$$;

commit;
