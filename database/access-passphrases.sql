-- Team/event joining uses permanent Auth identities and private, revocable passphrases.
-- Apply after team-map-assets.sql. Existing team members keep their current access.
begin;
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

alter table public.team_members add column membership_kind text not null default 'member'
  check(membership_kind in ('member','event_guest'));
alter table public.team_members add constraint event_guests_cannot_own_team
  check(membership_kind='member' or role='member');
alter table public.events add column outsider_privacy text not null default 'high'
  check(outsider_privacy in ('low','high'));

create table private.access_phrase_secret (
  singleton boolean primary key default true check(singleton),
  pepper text not null
);
insert into private.access_phrase_secret values(true,gen_random_uuid()::text||gen_random_uuid()::text);
create table private.access_passphrases (
  scope_kind text not null check(scope_kind in ('team','event')),
  scope_id uuid not null,
  team_id uuid not null references public.teams(id),
  event_id uuid,
  enabled boolean not null,
  revision integer not null check(revision>0),
  lookup_digest text,
  verifier text,
  updated_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now(),
  primary key(scope_kind,scope_id),
  foreign key(team_id,event_id) references public.events(team_id,id),
  check((scope_kind='team' and scope_id=team_id and event_id is null) or
    (scope_kind='event' and scope_id=event_id and event_id is not null)),
  check((enabled and lookup_digest is not null and verifier is not null) or
    (not enabled and lookup_digest is null and verifier is null))
);
create unique index access_phrase_active_lookup on private.access_passphrases(scope_kind,lookup_digest) where enabled;
create index access_passphrases_event on private.access_passphrases(team_id,event_id);
create index access_passphrases_editor on private.access_passphrases(updated_by);
create table private.access_join_attempts (
  user_id uuid primary key references auth.users(id),
  window_started_at timestamptz not null,
  attempts integer not null check(attempts>=0)
);
create table private.access_command_receipts (
  user_id uuid not null references auth.users(id),
  operation_id uuid not null,
  command text not null check(command in ('save_access_settings','join_by_passphrase')),
  request_digest text not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key(user_id,operation_id)
);
do $$ declare table_name text; begin
  foreach table_name in array array['access_phrase_secret','access_passphrases','access_join_attempts','access_command_receipts'] loop
    execute format('alter table private.%I enable row level security',table_name);
    execute format('revoke all on table private.%I from public,anon,authenticated',table_name);
    execute format('create policy deny_clients on private.%I for all to anon,authenticated using(false) with check(false)',table_name);
  end loop;
end $$;
create trigger access_command_receipts_immutable before update or delete on private.access_command_receipts
  for each row execute function private.reject_mutation();

-- A guest membership exists only to retain the event-member composite FK.
-- It is deliberately not a reusable team asset membership.
create or replace function private.is_team_member(t uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select (select auth.uid()) is not null and exists(select 1 from public.team_members m
    where m.team_id=t and m.user_id=(select auth.uid()) and m.status='active' and m.membership_kind='member');
$$;
alter policy event_member_self on public.event_members
  using(user_id=(select auth.uid()) and status='active');
-- can_read_event / can_manage_event already require a live active team row and
-- this exact event membership (or owner/admin). Guests cannot have team roles.

-- Only the halls/venues actually used by an authorized published event are exposed.
create policy event_published_hall_read on public.halls for select to authenticated
  using(exists(select 1 from public.event_maps m where m.team_id=halls.team_id and m.hall_id=halls.id));
create policy event_published_venue_read on public.venues for select to authenticated
  using(exists(select 1 from public.halls h join public.event_maps m on m.team_id=h.team_id and m.hall_id=h.id
    where h.team_id=venues.team_id and h.venue_id=venues.id));
alter policy member_read on public.map_templates using(
  (event_id is null and private.is_team_member(team_id)) or
  (event_id is not null and private.can_read_event(team_id,event_id)));

create function private.normalize_access_passphrase(p_value text) returns text
language sql immutable security invoker set search_path='' as $$
  select btrim(normalize(p_value,NFKC));
$$;
create function private.access_phrase_digest(p_value text) returns text
language plpgsql stable security invoker set search_path='' as $$
declare v_schema text; v_pepper text; v_result text;
begin
  select n.nspname into strict v_schema from pg_catalog.pg_extension e join pg_catalog.pg_namespace n on n.oid=e.extnamespace where e.extname='pgcrypto';
  select s.pepper into strict v_pepper from private.access_phrase_secret s where s.singleton;
  execute format('select encode(%I.hmac($1,$2,''sha256''),''hex'')',v_schema) into v_result using p_value,v_pepper;
  return v_result;
end $$;
create function private.access_phrase_hash(p_value text,p_existing text default null) returns text
language plpgsql volatile security invoker set search_path='' as $$
declare v_schema text; v_result text;
begin
  select n.nspname into strict v_schema from pg_catalog.pg_extension e join pg_catalog.pg_namespace n on n.oid=e.extnamespace where e.extname='pgcrypto';
  -- Hash first so all accepted UTF-8 input bytes affect bcrypt's <=72-byte input.
  execute format('select %I.crypt(encode(sha256(convert_to($1,''UTF8'')),''hex''),coalesce($2,%I.gen_salt(''bf'',10)))',v_schema,v_schema)
    into v_result using p_value,p_existing;
  return v_result;
end $$;
create function private.access_phrase_valid(p_value text) returns boolean
language sql immutable security invoker set search_path='' as $$
  select p_value is not null and length(p_value) between 12 and 64 and octet_length(p_value)<=128
    and p_value !~ '[[:cntrl:]]';
$$;

create function private.can_view_event_member_profiles(p_team uuid,p_event uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select private.can_read_event(p_team,p_event) and (private.is_team_member(p_team) or private.can_manage_event(p_team,p_event)
    or exists(select 1 from public.events e where e.team_id=p_team and e.id=p_event and e.outsider_privacy='low'));
$$;

create function private.get_access_settings(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_user uuid:=private.member_actor(); v_row private.access_passphrases%rowtype; v_privacy text;
begin
  if p_team_id is null or (p_event_id is null and not exists(select 1 from public.team_members m
    where m.team_id=p_team_id and m.user_id=v_user and m.status='active' and m.membership_kind='member' and m.role in ('owner','admin')))
    or (p_event_id is not null and not private.can_manage_event(p_team_id,p_event_id)) then
    raise exception 'Access settings are unavailable.' using errcode='42501'; end if;
  if p_event_id is not null then select e.outsider_privacy into strict v_privacy from public.events e where e.team_id=p_team_id and e.id=p_event_id; end if;
  select * into v_row from private.access_passphrases p where p.scope_kind=case when p_event_id is null then 'team' else 'event' end
    and p.scope_id=coalesce(p_event_id,p_team_id);
  return jsonb_build_object('teamId',p_team_id,'eventId',p_event_id,'enabled',coalesce(v_row.enabled,false),'revision',coalesce(v_row.revision,0),'privacy',v_privacy);
end $$;

create function private.save_access_settings(p_team_id uuid,p_event_id uuid,p_expected_revision integer,
  p_enabled boolean,p_passphrase text,p_privacy text,p_operation_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid:=private.member_actor(); v_kind text:=case when p_event_id is null then 'team' else 'event' end;
  v_scope uuid:=coalesce(p_event_id,p_team_id); v_phrase text:=private.normalize_access_passphrase(p_passphrase);
  v_row private.access_passphrases%rowtype; v_receipt private.access_command_receipts%rowtype; v_digest text; v_result jsonb;
  v_lookup text; v_verifier text;
begin
  if p_team_id is null or p_operation_id is null or p_expected_revision is null or p_expected_revision<0 or p_enabled is null
    or (p_privacy is not null and (p_event_id is null or p_privacy not in ('low','high')))
    or (p_passphrase is not null and (not p_enabled or not private.access_phrase_valid(v_phrase))) then
    raise exception 'Access settings are invalid.' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('stallrun.access-command/'||v_user::text||'/'||p_operation_id::text,0));
  perform pg_advisory_xact_lock(hashtextextended('stallrun.access-scope/'||v_kind||'/'||v_scope::text,0));
  perform 1 from public.teams t where t.id=p_team_id for key share;
  if p_event_id is not null then perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  else perform 1 from public.team_members m where m.team_id=p_team_id and m.user_id=v_user for update; end if;
  perform private.get_access_settings(p_team_id,p_event_id);
  v_digest:=private.access_phrase_digest(jsonb_build_array(p_team_id,p_event_id,p_expected_revision,p_enabled,v_phrase,p_privacy)::text);
  select * into v_receipt from private.access_command_receipts r where r.user_id=v_user and r.operation_id=p_operation_id;
  if found then
    if v_receipt.command<>'save_access_settings' or v_receipt.request_digest<>v_digest then raise exception 'The operation was already used.' using errcode='22023'; end if;
    return v_receipt.result;
  end if;
  select * into v_row from private.access_passphrases p where p.scope_kind=v_kind and p.scope_id=v_scope for update;
  if coalesce(v_row.revision,0)<>p_expected_revision then raise exception 'Access settings changed; reload before saving.' using errcode='40001'; end if;
  if p_enabled then
    if v_phrase is null then
      if not coalesce(v_row.enabled,false) then raise exception 'A passphrase is required to enable joining.' using errcode='22023'; end if;
      v_lookup:=v_row.lookup_digest; v_verifier:=v_row.verifier;
    else v_lookup:=private.access_phrase_digest(v_kind||'/'||v_phrase); v_verifier:=private.access_phrase_hash(v_phrase); end if;
  end if;
  insert into private.access_passphrases(scope_kind,scope_id,team_id,event_id,enabled,revision,lookup_digest,verifier,updated_by)
    values(v_kind,v_scope,p_team_id,p_event_id,p_enabled,p_expected_revision+1,v_lookup,v_verifier,v_user)
    on conflict(scope_kind,scope_id) do update set enabled=excluded.enabled,revision=excluded.revision,lookup_digest=excluded.lookup_digest,
      verifier=excluded.verifier,updated_by=excluded.updated_by,updated_at=clock_timestamp();
  if p_privacy is not null then update public.events e set outsider_privacy=p_privacy where e.team_id=p_team_id and e.id=p_event_id; end if;
  v_result:=private.get_access_settings(p_team_id,p_event_id);
  insert into private.access_command_receipts(user_id,operation_id,command,request_digest,result)
    values(v_user,p_operation_id,'save_access_settings',v_digest,v_result);
  return v_result;
end $$;

create function private.join_by_passphrase(p_kind text,p_passphrase text,p_display_name text,p_operation_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid:=private.member_actor(); v_phrase text:=private.normalize_access_passphrase(p_passphrase);
  v_name text:=btrim(normalize(p_display_name,NFKC)); v_row private.access_passphrases%rowtype;
  v_team_member public.team_members%rowtype; v_event_member public.event_members%rowtype;
  v_receipt private.access_command_receipts%rowtype; v_attempt private.access_join_attempts%rowtype;
  v_digest text; v_result jsonb; v_lookup text; v_duplicate boolean:=false; v_team_name text; v_event_name text;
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
    return v_receipt.result||jsonb_build_object('duplicate',true);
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
            if p_kind='team' or v_event_member.user_id is null or v_event_member.status='active' then
              v_duplicate:=case when p_kind='team' then v_team_member.membership_kind='member' else v_event_member.user_id is not null end;
              insert into public.team_members(team_id,user_id,role,status,display_name,membership_kind)
                values(v_row.team_id,v_user,'member','active',v_name,case when p_kind='team' then 'member' else 'event_guest' end)
                on conflict(team_id,user_id) do nothing;
              select * into strict v_team_member from public.team_members m where m.team_id=v_row.team_id and m.user_id=v_user for update;
              if v_team_member.status='active' then
                if p_kind='team' and v_team_member.membership_kind='event_guest' then
                  update public.team_members set membership_kind='member' where team_id=v_row.team_id and user_id=v_user;
                  v_team_member.membership_kind:='member';
                end if;
                if p_kind='event' then
                  insert into public.event_members(team_id,event_id,user_id,role,status) values(v_row.team_id,v_row.event_id,v_user,'runner','active') on conflict do nothing;
                  select * into strict v_event_member from public.event_members em where em.team_id=v_row.team_id and em.event_id=v_row.event_id and em.user_id=v_user for update;
                end if;
                if p_kind='team' or v_event_member.status='active' then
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

create function private.list_my_access_spaces() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_user uuid:=private.member_actor(); v_teams jsonb; v_events jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'role',m.role,'membershipKind',m.membership_kind,
    'isMine',m.role in ('owner','admin'),'canManage',m.role in ('owner','admin')) order by t.name,t.id),'[]'::jsonb)
    into v_teams from public.teams t join public.team_members m on m.team_id=t.id and m.user_id=v_user
    where m.status='active' and m.membership_kind='member';
  select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'teamId',e.team_id,'name',e.name,'teamName',t.name,
    'teamRole',m.role,'role',coalesce(em.role,'lead'),'status',e.status,'startsAt',e.starts_at,
    'isMine',m.role in ('owner','admin') or (em.status='active' and em.role='lead'),
    'canManage',m.role in ('owner','admin') or (em.status='active' and em.role='lead'),
    'isGuest',m.membership_kind='event_guest','membershipKind',m.membership_kind,'privacy',e.outsider_privacy,
    'canViewMemberProfiles',private.can_view_event_member_profiles(e.team_id,e.id)) order by e.starts_at nulls last,e.name,e.id),'[]'::jsonb)
    into v_events from public.events e join public.teams t on t.id=e.team_id
    join public.team_members m on m.team_id=e.team_id and m.user_id=v_user and m.status='active'
    left join public.event_members em on em.team_id=e.team_id and em.event_id=e.id and em.user_id=v_user
    where m.role in ('owner','admin') or em.status='active';
  return jsonb_build_object('teams',v_teams,'events',v_events);
end $$;

-- Existing single-use activity invitations also create event-only memberships.
create or replace function private.accept_event_invitation(p_token text,p_display_name text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_invite private.event_invitations%rowtype;
  v_team_member public.team_members%rowtype;
  v_event_member public.event_members%rowtype;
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
  if v_invite.status='accepted' then
    if v_invite.accepted_by is distinct from v_user or v_team_member.status is distinct from 'active'
      or v_event_member.status is distinct from 'active' then
      raise exception 'The invitation is unavailable.' using errcode='42501';
    end if;
    return jsonb_build_object('teamId',v_invite.team_id,'eventId',v_invite.event_id,
      'role',v_event_member.role,'duplicate',true);
  end if;
  if v_invite.status<>'pending' or v_invite.expires_at<=clock_timestamp()
    or coalesce((private.member_access(v_invite.team_id,v_invite.event_id,v_invite.invited_by)->>'canManage')::boolean,false) is not true then
    raise exception 'The invitation is unavailable.' using errcode='42501';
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

-- Event-only guests must explicitly join the team before becoming activity leads.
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
    where em.team_id=p_team_id and em.event_id=p_event_id and em.user_id=p_user_id;
  if not found or not exists(select 1 from public.team_members tm
    where tm.team_id=p_team_id and tm.user_id=p_user_id and tm.status='active') then
    raise exception 'The member is unavailable.' using errcode='42501';
  end if;
  if p_role='lead' and p_status='active' and not exists(select 1 from public.team_members tm
    where tm.team_id=p_team_id and tm.user_id=p_user_id and tm.membership_kind='member') then
    raise exception 'An event guest must join the team before becoming a lead.' using errcode='22023';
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
    and not exists(select 1 from public.event_members em join public.team_members tm
      on tm.team_id=em.team_id and tm.user_id=em.user_id
      where em.team_id=p_team_id and em.event_id=p_event_id and em.user_id<>p_user_id
        and em.role='lead' and em.status='active' and tm.status='active') then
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

create function public.get_access_settings(p_team_id uuid,p_event_id uuid default null) returns jsonb
language sql stable security invoker set search_path='' as $$select private.get_access_settings(p_team_id,p_event_id);$$;
create function public.save_access_settings(p_team_id uuid,p_event_id uuid,p_expected_revision integer,p_enabled boolean,p_passphrase text,p_privacy text,p_operation_id uuid) returns jsonb
language sql volatile security invoker set search_path='' as $$select private.save_access_settings(p_team_id,p_event_id,p_expected_revision,p_enabled,p_passphrase,p_privacy,p_operation_id);$$;
create function public.join_by_passphrase(p_kind text,p_passphrase text,p_display_name text,p_operation_id uuid) returns jsonb
language sql volatile security invoker set search_path='' as $$select private.join_by_passphrase(p_kind,p_passphrase,p_display_name,p_operation_id);$$;
create function public.list_my_access_spaces() returns jsonb
language sql stable security invoker set search_path='' as $$select private.list_my_access_spaces();$$;

revoke all on function private.normalize_access_passphrase(text),private.access_phrase_digest(text),private.access_phrase_hash(text,text),private.access_phrase_valid(text) from public,anon,authenticated;
revoke all on function private.can_view_event_member_profiles(uuid,uuid) from public,anon,authenticated;
grant execute on function private.can_view_event_member_profiles(uuid,uuid) to authenticated;
revoke all on function private.get_access_settings(uuid,uuid),private.save_access_settings(uuid,uuid,integer,boolean,text,text,uuid),
  private.join_by_passphrase(text,text,text,uuid),private.list_my_access_spaces() from public,anon,authenticated;
revoke all on function public.get_access_settings(uuid,uuid),public.save_access_settings(uuid,uuid,integer,boolean,text,text,uuid),
  public.join_by_passphrase(text,text,text,uuid),public.list_my_access_spaces() from public,anon,authenticated;
grant execute on function private.get_access_settings(uuid,uuid),private.save_access_settings(uuid,uuid,integer,boolean,text,text,uuid),
  private.join_by_passphrase(text,text,text,uuid),private.list_my_access_spaces() to authenticated;
grant execute on function public.get_access_settings(uuid,uuid),public.save_access_settings(uuid,uuid,integer,boolean,text,text,uuid),
  public.join_by_passphrase(text,text,text,uuid),public.list_my_access_spaces() to authenticated;
comment on table private.access_passphrases is 'Private HMAC lookup and salted bcrypt verifier; never returns passphrases, digests or verifier to clients.';
comment on column public.events.outsider_privacy is 'High allows necessary activity information; extended personal profile access is denied to event-only guests. Low permits future member profile view inside this activity only.';
commit;
