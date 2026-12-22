begin;
set local lock_timeout = '5s';

-- A clean route identifies a target. It never confers membership.
create or replace function private.valid_route_slug(p_slug text) returns boolean
language sql immutable set search_path = '' as $$
  select p_slug is not null
    and p_slug collate "C" ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$'
    and p_slug not in (
      'join','portal','intake','field','fixture','ux-lab','login','overview','model','roadmap',
      'api','admin','assets','maps','team-maps','map-editor','import','lab','environment',
      'rehearsal-tasks','tasks','settings','auth','oauth','callback','public','static','health',
      'status','robots','favicon','manifest','sw','service-worker','day','event','team','teams','events'
    );
$$;
revoke all on function private.valid_route_slug(text) from public, anon, authenticated, service_role;

alter table public.teams add column if not exists slug text;
alter table public.events add column if not exists slug text;
do $$
begin
  if not exists (select from pg_constraint where conrelid='public.teams'::regclass and conname='teams_slug_check') then
    alter table public.teams add constraint teams_slug_check check (slug is null or private.valid_route_slug(slug));
  end if;
  if not exists (select from pg_constraint where conrelid='public.events'::regclass and conname='events_slug_check') then
    alter table public.events add constraint events_slug_check check (slug is null or private.valid_route_slug(slug));
  end if;
end $$;
create unique index if not exists teams_slug_unique_idx on public.teams (slug) where slug is not null;
create unique index if not exists events_team_slug_unique_idx on public.events (team_id, slug) where slug is not null;

create or replace function public.update_team_slug(p_team_id uuid, p_slug text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_slug text := nullif(lower(btrim(coalesce(p_slug, ''))), '');
begin
  if p_team_id is null then raise exception 'Choose a team.' using errcode='22023'; end if;
  perform 1 from public.teams where id=p_team_id for update;
  if not found or not exists (
    select from public.team_members m where (m.team_id,m.user_id)=(p_team_id,v_user)
      and m.membership_kind='member' and m.status='active' and m.role in ('owner','admin')
  ) then raise exception 'A team manager is required.' using errcode='42501'; end if;
  if v_slug is not null and not private.valid_route_slug(v_slug) then
    raise exception 'Invalid team slug.' using errcode='22023';
  end if;
  update public.teams set slug=v_slug where id=p_team_id;
  return jsonb_build_object('teamId',p_team_id,'slug',v_slug);
exception when unique_violation then
  raise exception 'This team slug is already in use.' using errcode='23505';
end $$;
revoke all on function public.update_team_slug(uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.update_team_slug(uuid,text) to authenticated;

create or replace function public.update_event_slug(p_team_id uuid, p_event_id uuid, p_slug text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_slug text := nullif(lower(btrim(coalesce(p_slug, ''))), '');
begin
  if p_team_id is null or p_event_id is null then raise exception 'Choose an activity.' using errcode='22023'; end if;
  perform 1 from public.teams where id=p_team_id for key share;
  perform 1 from public.events where (team_id,id)=(p_team_id,p_event_id) for update;
  if not found or not private.can_manage_event_lifecycle(p_team_id,p_event_id) then
    raise exception 'An activity manager is required.' using errcode='42501';
  end if;
  if v_slug is not null and not private.valid_route_slug(v_slug) then
    raise exception 'Invalid activity slug.' using errcode='22023';
  end if;
  update public.events set slug=v_slug where (team_id,id)=(p_team_id,p_event_id);
  return jsonb_build_object('teamId',p_team_id,'eventId',p_event_id,'slug',v_slug);
exception when unique_violation then
  raise exception 'This activity slug is already in use in this team.' using errcode='23505';
end $$;
revoke all on function public.update_event_slug(uuid,uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.update_event_slug(uuid,uuid,text) to authenticated;

-- Number the entire schedule before checking the caller's particular day.
create or replace function private.route_event_day(p_team_id uuid,p_event_id uuid,p_day_key text)
returns table(event_day date,day_index integer) language plpgsql stable set search_path = '' as $$
declare
  v_index integer;
  v_date date;
begin
  if p_day_key ~ '^[1-9][0-9]{0,9}$' then
    v_index := p_day_key::integer;
  elsif p_day_key ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    v_date := p_day_key::date;
  else return;
  end if;
  return query
    select d.day,d.idx from (
      select ed.day,row_number() over (order by ed.day)::integer as idx
      from public.event_days ed where (ed.team_id,ed.event_id)=(p_team_id,p_event_id)
    ) d where d.idx=v_index or d.day=v_date;
exception when datetime_field_overflow or invalid_datetime_format or numeric_value_out_of_range then
  return;
end $$;
revoke all on function private.route_event_day(uuid,uuid,text) from public, anon, authenticated, service_role;

create or replace function public.resolve_clean_route_target(
  p_team_key text, p_event_key text default null, p_day_key text default null
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_team_key text := nullif(lower(btrim(p_team_key)),'');
  v_event_key text := nullif(lower(btrim(p_event_key)),'');
  v_day_key text := nullif(btrim(p_day_key),'');
  v_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_missing constant jsonb := '{"found":false}';
  v_team public.teams%rowtype;
  v_event public.events%rowtype;
  v_kind text;
  v_has_full boolean;
  v_has_day boolean;
  v_can_manage_lifecycle boolean;
  v_resolved_day date;
  v_day_index integer;
begin
  if v_team_key ~ v_uuid then
    select * into v_team from public.teams t where t.id=v_team_key::uuid;
  elsif private.valid_route_slug(v_team_key) then
    select * into v_team from public.teams t where t.slug=v_team_key;
  else return v_missing;
  end if;
  if not found then return v_missing; end if;
  select m.membership_kind into v_kind from public.team_members m
    where (m.team_id,m.user_id)=(v_team.id,v_user) and m.status='active';
  if not found then return v_missing; end if;

  if v_event_key is null then
    if v_day_key is not null or v_kind <> 'member' then return v_missing; end if;
  else
    if v_event_key ~ v_uuid then
      select * into v_event from public.events e where (e.team_id,e.id)=(v_team.id,v_event_key::uuid);
    elsif private.valid_route_slug(v_event_key) then
      select * into v_event from public.events e where (e.team_id,e.slug)=(v_team.id,v_event_key);
    else return v_missing;
    end if;
    if not found then return v_missing; end if;
    v_has_full := private.has_full_event_access(v_team.id,v_event.id,v_user);
    v_has_day := private.has_day_event_access(v_team.id,v_event.id,v_user);
    v_can_manage_lifecycle := private.can_manage_event_lifecycle(v_team.id,v_event.id);
    if not (v_has_full or v_has_day or v_can_manage_lifecycle) then return v_missing; end if;
    if v_day_key is not null then
      select d.event_day,d.day_index into v_resolved_day,v_day_index
        from private.route_event_day(v_team.id,v_event.id,v_day_key) d;
      if not found or not (v_can_manage_lifecycle or
        private.can_operate_event_day(v_team.id,v_event.id,v_user,v_resolved_day)) then return v_missing; end if;
    end if;
  end if;
  return jsonb_build_object('found',true,
    'scope',case when v_event.id is null then 'team' when v_resolved_day is null then 'event' else 'day' end,
    'teamId',v_team.id,'teamSlug',v_team.slug,'teamName',v_team.name,
    'eventId',v_event.id,'eventSlug',v_event.slug,'eventName',v_event.name,
    'eventDay',v_resolved_day,'dayIndex',v_day_index);
end $$;
revoke all on function public.resolve_clean_route_target(text,text,text) from public, anon, authenticated, service_role;
grant execute on function public.resolve_clean_route_target(text,text,text) to authenticated;

-- Retain every existing verifier, cipher, revision and active lookup.
alter table private.access_passphrases
  add column if not exists slot_id uuid not null default gen_random_uuid(),
  add column if not exists event_day date,
  drop constraint if exists access_passphrases_check;
alter table private.event_day_members add column if not exists role text not null default 'runner';

do $$
declare
  phrases constant regclass := 'private.access_passphrases'::regclass;
  receipts constant regclass := 'private.access_command_receipts'::regclass;
begin
  if exists (select from pg_constraint where conrelid=phrases and contype='p' and cardinality(conkey)=2) then
    alter table private.access_passphrases drop constraint access_passphrases_pkey;
  end if;
  if not exists (select from pg_constraint where conrelid=phrases and contype='p') then
    alter table private.access_passphrases add constraint access_passphrases_pkey primary key (slot_id);
  end if;
  if not exists (select from pg_constraint where conrelid=phrases and conname='access_passphrases_scope_consistency_check') then
    alter table private.access_passphrases drop constraint if exists access_passphrases_scope_kind_check;
    alter table private.access_passphrases add constraint access_passphrases_scope_kind_check
      check (scope_kind in ('team','event','day'));
    alter table private.access_passphrases add constraint access_passphrases_scope_consistency_check check (
      (scope_kind='team' and scope_id=team_id and event_id is null and event_day is null)
      or (scope_kind='event' and scope_id=event_id and event_id is not null and event_day is null)
      or (scope_kind='day' and scope_id=event_id and event_id is not null and event_day is not null
        and join_role in ('member','guest'))
    );
  end if;
  if not exists (select from pg_constraint where conrelid=phrases and conname='access_passphrases_event_day_fkey') then
    alter table private.access_passphrases add constraint access_passphrases_event_day_fkey
      foreign key (team_id,event_id,event_day) references public.event_days(team_id,event_id,day) on delete cascade;
  end if;
  if not exists (select from pg_constraint where conrelid=receipts and conname='access_command_receipts_command_check'
    and pg_get_constraintdef(oid) like '%join_by_scoped_passphrase%') then
    alter table private.access_command_receipts drop constraint if exists access_command_receipts_command_check;
    alter table private.access_command_receipts add constraint access_command_receipts_command_check
      check (command in ('save_access_settings','join_by_passphrase','set_access_passphrase_slot','join_by_scoped_passphrase'));
  end if;
  if not exists (select from pg_constraint where conrelid='private.event_day_members'::regclass and conname='event_day_members_role_check') then
    alter table private.event_day_members add constraint event_day_members_role_check check (role in ('runner','viewer'));
  end if;
end $$;

create unique index if not exists access_passphrases_team_event_role_slot_idx
  on private.access_passphrases (scope_kind,scope_id,join_role) where event_day is null;
create unique index if not exists access_passphrases_day_role_slot_idx
  on private.access_passphrases (team_id,event_id,event_day,join_role) where event_day is not null;
create index if not exists access_passphrases_event_day_idx
  on private.access_passphrases (team_id,event_id,event_day) where event_day is not null;

CREATE OR REPLACE FUNCTION private.event_day_participants(t uuid, e uuid, d date)
 RETURNS TABLE(user_id uuid, role text, display_name text, team_role text)
 LANGUAGE sql
 STABLE
 set search_path = ''
AS $function$
  select m.user_id,m.role,m.display_name,m.team_role from private.event_participants(t,e) m
  union all
  select m.user_id,member.role,m.display_name,null
  from private.event_day_members member
  join public.team_members m on (m.team_id,m.user_id)=(member.team_id,member.user_id)
  where (member.team_id,member.event_id,member.day)=(t,e,d) and member.active and m.status='active'
    and not private.has_full_event_access(t,e,m.user_id);
$function$;

-- Patch only the projection points, retaining profile summaries, day filtering,
-- schedules, dual banners, effective bounds and later read optimizations.
do $$
declare
  src text;
begin
  src := pg_get_functiondef('private.list_my_access_spaces()'::regprocedure);
  if position($key$'teamSlug', t.slug$key$ in src)=0 then
    src := replace(src, $old$'id', t.id, 'name', t.name,$old$, $new$'id', t.id, 'name', t.name, 'slug', t.slug,$new$);
    src := replace(src, $old$'name', e.name, 'teamName', t.name,$old$,
      $new$'name', e.name, 'teamName', t.name, 'slug', e.slug, 'teamSlug', t.slug,$new$);
    src := replace(src, $old$coalesce(participant.role, 'runner')$old$,
      $new$coalesce(participant.role, case when exists (
      select from private.event_day_members dm
      where (dm.team_id, dm.event_id, dm.user_id) = (e.team_id, e.id, v_user)
        and dm.active and dm.role = 'runner'
    ) then 'runner' else 'viewer' end)$new$);
    if position($key$'slug', t.slug$key$ in src)=0 or position($key$'teamSlug', t.slug$key$ in src)=0
      or position($key$dm.role = 'runner'$key$ in src)=0 then raise exception 'Unexpected access spaces definition.'; end if;
    execute src;
  end if;

  src := pg_get_functiondef('public.get_team_profile(uuid)'::regprocedure);
  if position($key$'slug', t.slug$key$ in src)=0 then
    src := replace(src, $old$'teamId', t.id, 'teamName', t.name,$old$,
      $new$'teamId', t.id, 'teamName', t.name, 'slug', t.slug,$new$);
    src := replace(src, 'where t.id = p_team_id and', 'where t.id = p_team_id and v_actor = (select auth.uid()) and');
    if position($key$'slug', t.slug$key$ in src)=0 then raise exception 'Unexpected team profile definition.'; end if;
    execute src;
  end if;

  src := pg_get_functiondef('private.list_team_activity_directory(uuid)'::regprocedure);
  if position($key$'teamSlug', v_team_slug$key$ in src)=0 then
    src := replace(src, 'v_name text;', 'v_name text; v_team_slug text;');
    src := replace(src, 'select t.name, m.role into v_name, v_role',
      'select t.name, m.role, t.slug into v_name, v_role, v_team_slug');
    src := replace(src, $old$'name', e.name,$old$, $new$'name', e.name, 'slug', e.slug,$new$);
    src := replace(src, $old$'teamName', v_name,$old$, $new$'teamName', v_name, 'teamSlug', v_team_slug,$new$);
    if position('v_role, v_team_slug' in src)=0 or position($key$'slug', e.slug$key$ in src)=0
      or position($key$'teamSlug', v_team_slug$key$ in src)=0 then raise exception 'Unexpected directory definition.'; end if;
    execute src;
  end if;
end $$;

-- The original single-slot editor follows the most recently updated enabled role.
CREATE OR REPLACE FUNCTION private.get_access_settings(p_team_id uuid, p_event_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 set search_path = ''
AS $function$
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
    where p.scope_kind=case when p_event_id is null then 'team' else 'event' end and p.scope_id=coalesce(p_event_id,p_team_id)
    and p.event_day is null
    order by p.enabled desc,p.updated_at desc,p.revision desc,
      case p.join_role when 'member' then 0 when 'guest' then 1 else 2 end limit 1;
  return jsonb_build_object('teamId',p_team_id,'eventId',p_event_id,'enabled',coalesce(v_row.enabled,false),
    'revision',coalesce(v_row.revision,0),'privacy',v_privacy,'joinRole',coalesce(v_row.join_role,'member'),
    'passphrase',convert_from(private.access_phrase_cipher(null,v_row.reveal_cipher),'UTF8'));
end $function$;

CREATE OR REPLACE FUNCTION private.save_access_role_settings(p_team_id uuid, p_event_id uuid, p_expected_revision integer, p_enabled boolean, p_passphrase text, p_privacy text, p_operation_id uuid, p_join_role text)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 set search_path = ''
AS $function$
declare
  v_user uuid:=private.member_actor(); v_kind text:=case when p_event_id is null then 'team' else 'event' end;
  v_scope uuid:=coalesce(p_event_id,p_team_id); v_phrase text:=private.normalize_access_passphrase(p_passphrase);
  v_row private.access_passphrases%rowtype; v_receipt private.access_command_receipts%rowtype; v_digest text; v_result jsonb;
  v_lookup text; v_verifier text; v_cipher bytea;
  v_target private.access_passphrases%rowtype;
  v_saved private.access_passphrases%rowtype;
  v_privacy text;
  v_slot_count integer := 0;
  v_role text;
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
  if p_event_id is not null then
    select e.outsider_privacy into strict v_privacy from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);
  end if;
  v_digest:=private.access_phrase_digest((jsonb_build_array(p_team_id,p_event_id,p_expected_revision,p_enabled,v_phrase,p_privacy)
    || case when p_join_role is null then '[]'::jsonb else jsonb_build_array(p_join_role) end)::text);
  select * into v_receipt from private.access_command_receipts r where r.user_id=v_user and r.operation_id=p_operation_id;
  if found then
    if v_receipt.command<>'save_access_settings' or v_receipt.request_digest<>v_digest then raise exception 'The operation was already used.' using errcode='22023'; end if;
    -- The receipt never stores a recoverable passphrase. Only reveal the
    -- currently active value when this receipt still describes the same slot.
    select * into v_saved from private.access_passphrases p
      where p.scope_kind=v_kind and p.scope_id=v_scope and p.event_day is null
        and p.join_role=v_receipt.result->>'joinRole';
    if found and to_jsonb(v_saved.revision)=v_receipt.result->'revision' then
      return jsonb_build_object('teamId',p_team_id,'eventId',p_event_id,'enabled',v_saved.enabled,
        'revision',v_saved.revision,'privacy',v_privacy,'joinRole',v_saved.join_role,
        'passphrase',convert_from(private.access_phrase_cipher(null,v_saved.reveal_cipher),'UTF8'));
    end if;
    return v_receipt.result||jsonb_build_object('passphrase',null);
  end if;
  perform 1 from private.access_passphrases p where p.scope_kind=v_kind and p.scope_id=v_scope
    and p.event_day is null order by p.slot_id for update;
  select count(*) into v_slot_count from private.access_passphrases p
    where p.scope_kind=v_kind and p.scope_id=v_scope and p.event_day is null;
  select * into v_row from private.access_passphrases p where p.scope_kind=v_kind and p.scope_id=v_scope
    and p.event_day is null
    order by p.enabled desc,p.updated_at desc,p.revision desc,
      case p.join_role when 'member' then 0 when 'guest' then 1 else 2 end limit 1;
  if coalesce(v_row.revision,0)<>p_expected_revision then raise exception 'Access settings changed; reload before saving.' using errcode='PT409'; end if;
  v_role:=coalesce(p_join_role,v_row.join_role,'member');
  if v_slot_count>1 then
    -- Multiple per-role slots already exist in this scope: reject ambiguous or
    -- cross-slot legacy writes instead of silently disabling sibling slots.
    if p_join_role is null or v_row.join_role<>p_join_role then
      raise exception 'Access settings changed; reload before saving.' using errcode='PT409';
    end if;
  end if;
  if p_enabled then
    if v_phrase is null then
      if not coalesce(v_row.enabled,false) then raise exception 'A passphrase is required to enable joining.' using errcode='22023'; end if;
      v_lookup:=v_row.lookup_digest; v_verifier:=v_row.verifier; v_cipher:=v_row.reveal_cipher;
    else
      v_lookup:=private.access_phrase_digest(v_kind||'/'||v_phrase); v_verifier:=private.access_phrase_hash(v_phrase);
      v_cipher:=private.access_phrase_cipher(v_phrase);
    end if;
  end if;
  if v_row.slot_id is null then
    insert into private.access_passphrases(scope_kind,scope_id,team_id,event_id,enabled,revision,
      lookup_digest,verifier,updated_by,join_role,reveal_cipher,updated_at)
    values(v_kind,v_scope,p_team_id,p_event_id,p_enabled,1,v_lookup,v_verifier,v_user,v_role,v_cipher,clock_timestamp())
    returning * into strict v_saved;
  else
    select * into v_target from private.access_passphrases p
      where p.scope_kind=v_kind and p.scope_id=v_scope and p.event_day is null and p.join_role=v_role;
    if not found then
      v_target:=v_row;
    elsif v_target.slot_id<>v_row.slot_id then
      -- Only reachable in single-slot mode if a sibling somehow existed; guard strictly.
      raise exception 'Access settings changed; reload before saving.' using errcode='PT409';
    end if;
    update private.access_passphrases set enabled=p_enabled,join_role=v_role,
      revision=greatest(v_target.revision,p_expected_revision)+1,lookup_digest=v_lookup,verifier=v_verifier,
      reveal_cipher=v_cipher,updated_by=v_user,updated_at=clock_timestamp() where slot_id=v_target.slot_id
      returning * into strict v_saved;
  end if;
  if p_privacy is not null then
    update public.events e set outsider_privacy=p_privacy where e.team_id=p_team_id and e.id=p_event_id;
    v_privacy:=p_privacy;
  end if;
  v_result:=jsonb_build_object('teamId',p_team_id,'eventId',p_event_id,'enabled',v_saved.enabled,
    'revision',v_saved.revision,'privacy',v_privacy,'joinRole',v_saved.join_role,
    'passphrase',convert_from(private.access_phrase_cipher(null,v_saved.reveal_cipher),'UTF8'));
  insert into private.access_command_receipts(user_id,operation_id,command,request_digest,result)
    values(v_user,p_operation_id,'save_access_settings',v_digest,v_result-'passphrase');
  return v_result;
exception when unique_violation then
  -- The index's raw DETAIL contains the private HMAC lookup value. Keep the
  -- conventional conflict SQLSTATE, but never expose its key or another scope.
  raise exception 'The passphrase is already in use for this joining type. Choose another.'
    using errcode='23505',detail='The current settings were not changed.';
end $function$;

-- Only called with an already verified, locked slot. Keep selected-event
-- role inheritance and promotion identical for both generations of clients.
create or replace function private.apply_passphrase_membership(v_row private.access_passphrases, v_name text)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  p_kind text := v_row.scope_kind;
  v_team_member public.team_members%rowtype;
  v_event_member public.event_members%rowtype;
  v_duplicate boolean := false;
  v_selected boolean := false;
  v_can_inherit_team_role boolean := false;
  v_event_role text;
  v_team_name text;
  v_event_name text;
  v_result jsonb;
begin
  if p_kind='day' then
    if exists (select from private.event_day_members d
      where (d.team_id,d.event_id,d.user_id,d.day)=(v_row.team_id,v_row.event_id,v_user,v_row.event_day)
        and not d.active) then return null; end if;
    insert into public.team_members(team_id,user_id,role,status,display_name,membership_kind)
      values(v_row.team_id,v_user,'member','active',v_name,'event_guest') on conflict do nothing;
    select * into v_team_member from public.team_members m
      where (m.team_id,m.user_id)=(v_row.team_id,v_user) for update;
    if v_team_member.status is distinct from 'active' then return null; end if;
    v_duplicate := private.has_full_event_access(v_row.team_id,v_row.event_id,v_user);
    if not v_duplicate then
      insert into private.event_day_members(team_id,event_id,user_id,day,active,role)
        values(v_row.team_id,v_row.event_id,v_user,v_row.event_day,true,
          case when v_row.join_role='guest' then 'viewer' else 'runner' end)
        on conflict do nothing;
      v_duplicate := not found;
    end if;
    return jsonb_build_object('ok',true,'teamId',v_row.team_id,'eventId',v_row.event_id,
      'membershipKind',v_team_member.membership_kind,'duplicate',v_duplicate);
  end if;

  if p_kind='event' then
    select e.membership_mode='selected' into v_selected from public.events e
      where (e.team_id,e.id)=(v_row.team_id,v_row.event_id);
  end if;
  select * into v_team_member from public.team_members m where m.team_id=v_row.team_id and m.user_id=v_user;
  if (v_team_member.user_id is null or v_team_member.status='active') then
    select * into v_event_member from public.event_members em where em.team_id=v_row.team_id and em.event_id=v_row.event_id and em.user_id=v_user;
    if p_kind='team' or (not v_selected and v_team_member.membership_kind='member') or v_event_member.user_id is null or
      (v_event_member.status='active' and v_event_member.absorbed_at is null) then
      v_duplicate:=case when p_kind='team' then v_team_member.membership_kind='member'
        else (not v_selected and v_team_member.membership_kind='member') or v_event_member.user_id is not null end;
      insert into public.team_members(team_id,user_id,role,status,display_name,membership_kind)
        values(v_row.team_id,v_user,case when p_kind='team' then v_row.join_role else 'member' end,
          'active',v_name,case when p_kind='team' then 'member' else 'event_guest' end)
        on conflict(team_id,user_id) do nothing;
      select * into strict v_team_member from public.team_members m where m.team_id=v_row.team_id and m.user_id=v_user for update;
      if v_team_member.status='active' then
        if p_kind='team' and v_team_member.membership_kind='event_guest' then
          update public.team_members set membership_kind='member',role=v_row.join_role
            where team_id=v_row.team_id and user_id=v_user;
          -- A team join replaces inherited grants only. Explicit
          -- activity roles survive promotion into formal membership.
          update public.event_members em set absorbed_at=statement_timestamp()
            from public.events e
            where em.team_id=v_row.team_id and em.user_id=v_user and em.status='active' and em.absorbed_at is null
              and (e.team_id,e.id)=(em.team_id,em.event_id) and e.membership_mode='legacy';
          v_team_member.membership_kind:='member';
        end if;
        if p_kind='event' and (v_selected or v_team_member.membership_kind='event_guest') then
          -- Honor inactive day revocations before inheriting elevated
          -- management roles from formal team membership, matching directory self-join.
          v_can_inherit_team_role:=v_team_member.membership_kind='member'
            and not exists(
              select 1 from private.event_day_members d
              where (d.team_id,d.event_id,d.user_id)=(v_row.team_id,v_row.event_id,v_user) and not d.active
            );
          v_event_role:=case
            when v_can_inherit_team_role and v_team_member.role='owner' then 'owner'
            when v_can_inherit_team_role and v_team_member.role='admin' then 'lead'
            when v_row.join_role='admin' then 'lead'
            when v_row.join_role='guest' then 'viewer'
            else 'runner'
          end;
          insert into public.event_members(team_id,event_id,user_id,role,status)
            values(v_row.team_id,v_row.event_id,v_user,v_event_role,'active') on conflict do nothing;
          select * into strict v_event_member from public.event_members em where em.team_id=v_row.team_id and em.event_id=v_row.event_id and em.user_id=v_user for update;
        end if;
        if p_kind='team' or (not v_selected and v_team_member.membership_kind='member') or
          (v_event_member.status='active' and v_event_member.absorbed_at is null) then
          select t.name into v_team_name from public.teams t where t.id=v_row.team_id;
          select e.name into v_event_name from public.events e where e.team_id=v_row.team_id and e.id=v_row.event_id;
          v_result:=jsonb_build_object('ok',true,'teamId',v_row.team_id,'eventId',v_row.event_id,'teamName',v_team_name,'eventName',v_event_name,
            'membershipKind',v_team_member.membership_kind,'duplicate',coalesce(v_duplicate,false));
        end if;
      end if;
    end if;
  end if;
  return v_result;
end $$;
revoke all on function private.apply_passphrase_membership(private.access_passphrases,text) from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.join_by_passphrase(p_kind text, p_passphrase text, p_display_name text, p_operation_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 set search_path = ''
AS $function$
declare
  v_user uuid:=private.member_actor(); v_phrase text:=private.normalize_access_passphrase(p_passphrase);
  v_name text:=btrim(normalize(p_display_name,NFKC)); v_row private.access_passphrases%rowtype;
  v_team_member public.team_members%rowtype;
  v_receipt private.access_command_receipts%rowtype; v_attempt private.access_join_attempts%rowtype;
  v_digest text; v_result jsonb; v_lookup text;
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
        select * into v_row from private.access_passphrases p where p.slot_id=v_row.slot_id for update;
        if v_row.enabled and v_row.lookup_digest=v_lookup and private.access_phrase_hash(v_phrase,v_row.verifier)=v_row.verifier
          and (p_kind='team' or exists(select 1 from public.events e where e.team_id=v_row.team_id and e.id=v_row.event_id and e.status in ('draft','prepared','active'))) then
          v_result:=coalesce(private.apply_passphrase_membership(v_row,v_name),v_result);
        end if;
      end if;
    end if;
  end if;
  insert into private.access_command_receipts(user_id,operation_id,command,request_digest,result)
    values(v_user,p_operation_id,'join_by_passphrase',v_digest,v_result);
  return v_result;
end $function$;

create or replace function public.list_access_passphrase_slots(
  p_team_id uuid, p_event_id uuid default null, p_event_day date default null
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_scope text := case when p_event_id is null then 'team' when p_event_day is null then 'event' else 'day' end;
  v_base jsonb;
  v_privacy text;
  v_slots jsonb;
begin
  if p_team_id is null or (p_event_day is not null and p_event_id is null) then
    raise exception 'Choose a valid scope.' using errcode='22023';
  end if;
  if (p_event_id is null and not exists (
    select from public.team_members m where (m.team_id,m.user_id)=(p_team_id,v_user)
      and m.membership_kind='member' and m.status='active' and m.role in ('owner','admin')
  )) or (p_event_id is not null and not private.can_manage_event(p_team_id,p_event_id)) then
    raise exception 'Access settings are unavailable.' using errcode='42501';
  end if;
  if p_event_day is not null and not exists (select from public.event_days d
    where (d.team_id,d.event_id,d.day)=(p_team_id,p_event_id,p_event_day)) then
    raise exception 'Choose an activity date.' using errcode='22023';
  end if;
  select jsonb_build_object('scope',v_scope,'teamId',t.id,'eventId',e.id,'eventDay',p_event_day,
    'teamSlug',t.slug,'eventSlug',e.slug), e.outsider_privacy into v_base,v_privacy
    from public.teams t left join public.events e on (e.team_id,e.id)=(t.id,p_event_id) where t.id=p_team_id;
  select jsonb_agg(v_base || jsonb_build_object('joinRole',r.role,'enabled',coalesce(p.enabled,false),
      'revision',coalesce(p.revision,0),'passphrase',convert_from(private.access_phrase_cipher(null,p.reveal_cipher),'UTF8'))
      order by r.ord) into v_slots
    from unnest(array['member','admin','guest']) with ordinality r(role,ord)
    left join private.access_passphrases p on p.scope_kind=v_scope and p.scope_id=coalesce(p_event_id,p_team_id)
      and p.team_id=p_team_id and p.event_day is not distinct from p_event_day and p.join_role=r.role
    where v_scope<>'day' or r.role<>'admin';
  return v_base || jsonb_build_object('privacy',v_privacy,'slots',v_slots);
end $$;
revoke all on function public.list_access_passphrase_slots(uuid,uuid,date) from public, anon, authenticated, service_role;
grant execute on function public.list_access_passphrase_slots(uuid,uuid,date) to authenticated;

create or replace function public.set_access_passphrase_slot(
  p_team_id uuid, p_event_id uuid default null, p_event_day date default null, p_join_role text default null,
  p_expected_revision integer default null, p_enabled boolean default null, p_passphrase text default null,
  p_operation_id uuid default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_scope text := case when p_event_id is null then 'team' when p_event_day is null then 'event' else 'day' end;
  v_id uuid := coalesce(p_event_id,p_team_id);
  v_phrase text := private.normalize_access_passphrase(p_passphrase);
  v_row private.access_passphrases%rowtype;
  v_receipt private.access_command_receipts%rowtype;
  v_digest text;
  v_lookup text;
  v_verifier text;
  v_cipher bytea;
  v_result jsonb;
begin
  if p_team_id is null or p_operation_id is null or p_expected_revision is null or p_expected_revision<0
    or p_enabled is null or p_join_role is null or p_join_role not in ('member','admin','guest')
    or (p_event_day is not null and (p_event_id is null or p_join_role='admin'))
    or (p_passphrase is not null and (not p_enabled or not private.access_phrase_valid(v_phrase))) then
    raise exception 'Access settings are invalid.' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('stallrun.access-command/'||v_user||'/'||p_operation_id,0));
  perform pg_advisory_xact_lock(hashtextextended('stallrun.access-scope/'||v_scope||'/'||v_id,0));
  perform pg_advisory_xact_lock(hashtextextended('sokubuy.access-slot/'||v_scope||'/'||v_id||'/'||
    coalesce(to_char(p_event_day,'YYYY-MM-DD'),'')||'/'||p_join_role,0));
  perform 1 from public.teams where id=p_team_id for key share;
  if p_event_id is not null then
    perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  else
    perform 1 from public.team_members m where (m.team_id,m.user_id)=(p_team_id,v_user) for update;
  end if;

  -- Check live management and day access even on retries. Use the same
  -- projection for empty slots, retained secrets and newly rotated values.
  select s into strict v_result from jsonb_array_elements(
    public.list_access_passphrase_slots(p_team_id,p_event_id,p_event_day)->'slots') s where s->>'joinRole'=p_join_role;
  v_digest := private.access_phrase_digest(jsonb_build_array(p_team_id,p_event_id,p_event_day,p_join_role,
    p_expected_revision,p_enabled,v_phrase)::text);
  select * into v_receipt from private.access_command_receipts r where (r.user_id,r.operation_id)=(v_user,p_operation_id);
  if found then
    if v_receipt.command<>'set_access_passphrase_slot' or v_receipt.request_digest<>v_digest then
      raise exception 'The operation was already used.' using errcode='22023';
    end if;
    if v_result->'revision'=v_receipt.result->'revision' then return v_result; end if;
    return v_receipt.result || jsonb_build_object('passphrase',null);
  end if;

  select * into v_row from private.access_passphrases p
    where p.scope_kind=v_scope and p.scope_id=v_id and p.team_id=p_team_id
      and p.event_day is not distinct from p_event_day and p.join_role=p_join_role for update;
  if coalesce(v_row.revision,0)<>p_expected_revision then
    raise exception 'Access settings changed; reload before saving.' using errcode='PT409';
  end if;
  if p_enabled then
    if v_phrase is null then
      if not coalesce(v_row.enabled,false) then
        raise exception 'A passphrase is required to enable joining.' using errcode='22023';
      end if;
      v_lookup:=v_row.lookup_digest; v_verifier:=v_row.verifier; v_cipher:=v_row.reveal_cipher;
    else
      v_lookup:=private.access_phrase_digest(v_scope||'/'||v_phrase);
      if v_scope='day' and exists (select from private.event_day_invites i where i.digest=v_lookup) then
        raise unique_violation;
      end if;
      v_verifier:=private.access_phrase_hash(v_phrase);
      v_cipher:=private.access_phrase_cipher(v_phrase);
    end if;
  end if;
  insert into private.access_passphrases(slot_id,scope_kind,scope_id,team_id,event_id,event_day,join_role,
    enabled,revision,lookup_digest,verifier,reveal_cipher,updated_by,updated_at)
  values(coalesce(v_row.slot_id,gen_random_uuid()),v_scope,v_id,p_team_id,p_event_id,p_event_day,p_join_role,
    p_enabled,p_expected_revision+1,v_lookup,v_verifier,v_cipher,v_user,clock_timestamp())
  on conflict(slot_id) do update set enabled=excluded.enabled,revision=excluded.revision,
    lookup_digest=excluded.lookup_digest,verifier=excluded.verifier,reveal_cipher=excluded.reveal_cipher,
    updated_by=excluded.updated_by,updated_at=excluded.updated_at;
  v_result:=v_result || jsonb_build_object('enabled',p_enabled,'revision',p_expected_revision+1,
    'passphrase',case when p_enabled then coalesce(v_phrase,v_result->>'passphrase') end);
  insert into private.access_command_receipts(user_id,operation_id,command,request_digest,result)
    values(v_user,p_operation_id,'set_access_passphrase_slot',v_digest,v_result-'passphrase');
  return v_result;
exception when unique_violation then
  raise exception 'The passphrase is already in use for this joining type. Choose another.' using errcode='23505';
end $$;
revoke all on function public.set_access_passphrase_slot(uuid,uuid,date,text,integer,boolean,text,uuid) from public, anon, authenticated, service_role;
grant execute on function public.set_access_passphrase_slot(uuid,uuid,date,text,integer,boolean,text,uuid) to authenticated;

-- Fail closed without exceptions for invalid credentials or target keys.
-- A legacy code takes the same lock and authorization path as a day slot.
create or replace function private.try_scoped_passphrase(
  p_scope text, v_phrase text, v_name text, p_team_key text, p_event_key text, p_day_key text
) returns jsonb language plpgsql volatile set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_lookup text;
  v_row private.access_passphrases%rowtype;
  v_legacy boolean := false;
  v_team public.teams%rowtype;
  v_event public.events%rowtype;
  v_result jsonb;
begin
  if not private.access_phrase_valid(v_phrase) then return null; end if;
  v_lookup:=private.access_phrase_digest(p_scope||'/'||v_phrase);
  select * into v_row from private.access_passphrases p
    where p.scope_kind=p_scope and p.enabled and p.lookup_digest=v_lookup;
  if not found then
    if p_scope<>'day' or lower(v_phrase) !~ '^[a-f0-9]{32}$' then return null; end if;
    v_lookup:=private.access_phrase_digest('day/'||lower(v_phrase));
    select i.team_id,i.event_id,i.day into v_row.team_id,v_row.event_id,v_row.event_day
      from private.event_day_invites i where i.digest=v_lookup;
    if not found then return null; end if;
    v_legacy:=true;
    v_row.scope_kind:='day';
    v_row.scope_id:=v_row.event_id;
    v_row.join_role:='member';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('stallrun.access-scope/'||p_scope||'/'||v_row.scope_id,0));
  select * into v_team from public.teams t where t.id=v_row.team_id for key share;
  if not found then return null; end if;
  if p_scope='team' then
    perform 1 from public.team_members m where (m.team_id,m.user_id)=(v_row.team_id,v_user) for update;
  else
    perform private.lock_member_scope(v_row.team_id,v_row.event_id,array[v_user]);
    select * into v_event from public.events e where (e.team_id,e.id)=(v_row.team_id,v_row.event_id)
      and e.status in ('draft','prepared','active');
    if not found then return null; end if;
  end if;
  if v_legacy then
    perform 1 from private.event_day_invites i
      where (i.team_id,i.event_id,i.day,i.digest)=(v_row.team_id,v_row.event_id,v_row.event_day,v_lookup) for update;
    if not found then return null; end if;
  else
    select * into v_row from private.access_passphrases p where p.slot_id=v_row.slot_id for update;
    if not found or not v_row.enabled or v_row.lookup_digest is distinct from v_lookup
      or private.access_phrase_hash(v_phrase,v_row.verifier) is distinct from v_row.verifier then return null; end if;
  end if;

  if p_team_key is not null and lower(btrim(p_team_key))<>v_team.id::text
    and lower(btrim(p_team_key)) is distinct from v_team.slug then return null; end if;
  if p_event_key is not null and (p_scope='team' or (lower(btrim(p_event_key))<>v_event.id::text
    and lower(btrim(p_event_key)) is distinct from v_event.slug)) then return null; end if;
  if p_day_key is not null and (p_scope<>'day' or not exists (
    select from private.route_event_day(v_row.team_id,v_row.event_id,btrim(p_day_key)) d
    where d.event_day=v_row.event_day
  )) then return null; end if;

  v_result:=private.apply_passphrase_membership(v_row,v_name);
  return v_result || jsonb_build_object('scope',p_scope,'eventDay',v_row.event_day,'joinRole',v_row.join_role,
    'teamName',v_team.name,'teamSlug',v_team.slug,'eventName',v_event.name,'eventSlug',v_event.slug);
exception when insufficient_privilege or foreign_key_violation or unique_violation then
  -- An activity may have been removed between lookup and lock acquisition.
  return null;
end $$;
revoke all on function private.try_scoped_passphrase(text,text,text,text,text,text) from public, anon, authenticated, service_role;

create or replace function public.join_by_scoped_passphrase(
  p_scope text, p_passphrase text, p_display_name text, p_operation_id uuid,
  p_team_key text default null, p_event_key text default null, p_day_key text default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_phrase text := private.normalize_access_passphrase(p_passphrase);
  v_name text := btrim(normalize(p_display_name,NFKC));
  v_receipt private.access_command_receipts%rowtype;
  v_attempt private.access_join_attempts%rowtype;
  v_digest text;
  v_result jsonb;
  v_team uuid;
  v_event uuid;
  v_kind text;
begin
  if p_operation_id is null or p_scope is null or p_scope not in ('team','event','day')
    or v_name is null or length(v_name) not between 1 and 80 or v_name ~ '[[:cntrl:]]' then
    raise exception 'Provide the joining type, display name and operation.' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('stallrun.access-command/'||v_user||'/'||p_operation_id,0));
  v_digest:=private.access_phrase_digest(jsonb_build_array(p_scope,v_phrase,v_name,p_team_key,p_event_key,p_day_key)::text);
  select * into v_receipt from private.access_command_receipts r where (r.user_id,r.operation_id)=(v_user,p_operation_id);
  if found then
    if v_receipt.command<>'join_by_scoped_passphrase' or v_receipt.request_digest<>v_digest then
      raise exception 'The operation was already used.' using errcode='22023';
    end if;
    if not (v_receipt.result->>'ok')::boolean then return v_receipt.result; end if;
    v_team:=(v_receipt.result->>'teamId')::uuid;
    v_event:=(v_receipt.result->>'eventId')::uuid;
    select m.membership_kind into v_kind from public.team_members m
      where (m.team_id,m.user_id)=(v_team,v_user) and m.status='active';
    if not found or (p_scope='team' and v_kind<>'member')
      or (p_scope='event' and not private.has_full_event_access(v_team,v_event,v_user))
      or (p_scope='day' and not exists (
        select from public.event_days d where (d.team_id,d.event_id,d.day)=(v_team,v_event,(v_receipt.result->>'eventDay')::date)
          and private.can_operate_event_day(v_team,v_event,v_user,d.day)
      )) then return jsonb_build_object('ok',false,'reason','unavailable'); end if;
    return v_receipt.result || jsonb_build_object('duplicate',true,'membershipKind',v_kind);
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
    v_result:=coalesce(private.try_scoped_passphrase(p_scope,v_phrase,v_name,p_team_key,p_event_key,p_day_key),v_result);
  end if;
  insert into private.access_command_receipts(user_id,operation_id,command,request_digest,result)
    values(v_user,p_operation_id,'join_by_scoped_passphrase',v_digest,v_result);
  return v_result;
end $$;
revoke all on function public.join_by_scoped_passphrase(text,text,text,uuid,text,text,text) from public, anon, authenticated, service_role;
grant execute on function public.join_by_scoped_passphrase(text,text,text,uuid,text,text,text) to authenticated;

notify pgrst, 'reload schema';
commit;
