begin;

create table private.customer_portal_intake_links (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null, event_id uuid not null,
  label text not null default '' check (length(label)<=120),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  token_hint text not null check (token_hint ~ '^[0-9a-f]{4}$'),
  token_ciphertext bytea check (octet_length(token_ciphertext)>0),
  expires_at timestamptz check (isfinite(expires_at)),
  revoked_at timestamptz, revoked_by uuid references auth.users(id),
  check ((revoked_at is null) = (revoked_by is null)),
  check (revoked_at is null or token_ciphertext is null),
  max_claims integer not null default 0 check (max_claims between 0 and 10000),
  max_visits integer not null default 0 check (max_visits between 0 and 1000000),
  verification_mode text not null default 'none' check (verification_mode in ('none','passcode','qa')),
  verification_question text not null default '' check (length(verification_question)<=300),
  verification_secret_ciphertext bytea check (octet_length(verification_secret_ciphertext)>0),
  check (
    (verification_mode = 'none' and verification_question = '' and verification_secret_ciphertext is null)
    or (verification_mode = 'passcode' and verification_question = '' and verification_secret_ciphertext is not null)
    or (verification_mode = 'qa' and length(btrim(verification_question)) between 1 and 300 and verification_secret_ciphertext is not null)
  ),
  claim_count integer not null default 0 check (claim_count>=0),
  visit_count integer not null default 0 check (visit_count>=0),
  access_mode text not null default 'editable' check (access_mode in ('read_only','editable')),
  child_expiry_mode text not null default 'inherit' check (child_expiry_mode in ('inherit','days','never')),
  child_expiry_days integer check ((child_expiry_mode='days')=(child_expiry_days is not null)
    and (child_expiry_days is null or child_expiry_days between 1 and 365)),
  allow_realtime_import_override boolean, cutoff_locked boolean not null default false,
  field_policy_override jsonb check (field_policy_override is null or private.customer_portal_valid_field_policy(field_policy_override)),
  notice_override_enabled boolean, notice_override_title text, notice_override_body text, notice_override_images jsonb,
  notice_override_version integer not null default 0 check (notice_override_version>=0),
  check ((notice_override_enabled is null and notice_override_title is null and notice_override_body is null and notice_override_images is null)
    or (notice_override_enabled is not null and notice_override_title is not null and notice_override_body is not null
      and notice_override_images is not null and private.customer_portal_valid_notice_images(notice_override_images,team_id,event_id)
      and length(notice_override_title)<=120 and length(notice_override_body)<=4000
      and (not notice_override_enabled or (private.task_entry_customer_name(notice_override_title)<>''
        and (private.task_entry_customer_name(notice_override_body)<>'' or jsonb_array_length(notice_override_images)>0)
        and notice_override_version>=1)))),
  chat_permissions_override boolean not null default false,
  chat_permissions_grants jsonb not null default '[]' check (jsonb_typeof(chat_permissions_grants)='array'),
  revision integer not null default 1 check (revision>0),
  created_by uuid not null references auth.users(id), created_at timestamptz not null default now(),
  updated_by uuid not null references auth.users(id), updated_at timestamptz not null default now(),
  last_claimed_at timestamptz, last_visited_at timestamptz,
  foreign key (team_id,event_id) references public.events(team_id,id),
  foreign key (team_id,created_by) references public.team_members(team_id,user_id),
  unique (team_id,event_id,id)
);

create table private.customer_portal_intake_visits (
  intake_id uuid not null references private.customer_portal_intake_links(id) on delete cascade,
  visitor_hash text not null check (visitor_hash ~ '^[0-9a-f]{64}$'),
  first_visited_at timestamptz not null default now(),
  primary key (intake_id,visitor_hash)
);

create table private.customer_portal_intake_auth_failures (
  scope_key text primary key,
  window_started_at timestamptz not null default now(),
  failures integer not null default 0 check (failures>=0),
  locked_until timestamptz
);

alter table private.customer_portal_links
  add column source_intake_id uuid references private.customer_portal_intake_links(id),
  add foreign key (team_id,event_id,source_intake_id) references private.customer_portal_intake_links(team_id,event_id,id),
  add column recovery_pin_hash text check (length(recovery_pin_hash)>=20),
  add column recovery_pin_updated_at timestamptz,
  add column recovery_pin_failed_total integer not null default 0 check (recovery_pin_failed_total>=0),
  add column recovery_pin_locked_at timestamptz;
create index customer_portal_links_source_intake_idx on private.customer_portal_links(team_id,event_id,source_intake_id)
  where source_intake_id is not null;

alter table private.customer_portal_events drop constraint customer_portal_events_event_kind_check,
  alter column link_id drop not null,
  add constraint customer_portal_events_link_scope_check check
    (link_id is not null or (event_kind='customer_identity_updated' and actor_kind='manager')),
  add constraint customer_portal_events_event_kind_check check (event_kind in (
    'link_created','link_rotated','link_updated','link_revoked','portal_accessed','demand_added','demand_edited','demand_removed',
    'chat_permissions_updated','chat_message_sent','intake_claimed','intake_pin_set','intake_pin_cleared','intake_pin_recovered',
    'customer_identity_updated'));

create table private.event_customer_identities (
  team_id uuid not null, event_id uuid not null, customer_id uuid not null,
  base_name text not null check (length(btrim(base_name)) between 1 and 200),
  name_suffix text not null check (length(btrim(name_suffix)) between 1 and 16 and name_suffix !~ '#'),
  updated_at timestamptz not null default now(),
  primary key (team_id,event_id,customer_id),
  foreign key (team_id,event_id) references public.events(team_id,id) on delete cascade,
  foreign key (team_id,customer_id) references private.demand_customers(team_id,id)
);
create unique index event_customer_identities_unique_suffix on private.event_customer_identities(
  team_id,event_id,private.customer_portal_name_for_match(base_name),lower(btrim(name_suffix)));

alter table private.customer_portal_intake_links enable row level security;
revoke all on private.customer_portal_intake_links from public, anon, authenticated, service_role;
create policy deny_clients on private.customer_portal_intake_links for all to anon, authenticated using (false) with check (false);

alter table private.customer_portal_intake_visits enable row level security;
revoke all on private.customer_portal_intake_visits from public, anon, authenticated, service_role;
create policy deny_clients on private.customer_portal_intake_visits for all to anon, authenticated using (false) with check (false);

alter table private.customer_portal_intake_auth_failures enable row level security;
revoke all on private.customer_portal_intake_auth_failures from public, anon, authenticated, service_role;
create policy deny_clients on private.customer_portal_intake_auth_failures for all to anon, authenticated using (false) with check (false);

alter table private.event_customer_identities enable row level security;
revoke all on private.event_customer_identities from public, anon, authenticated, service_role;
create policy deny_clients on private.event_customer_identities for all to anon, authenticated using (false) with check (false);

alter table private.customer_portal_profiles
  add column intake_max_claims integer not null default 0 check (intake_max_claims between 0 and 10000),
  add column intake_max_visits integer not null default 0 check (intake_max_visits between 0 and 1000000),
  add column intake_verification_mode text not null default 'none' check (intake_verification_mode in ('none','passcode','qa')),
  add column intake_verification_question text not null default '' check (length(intake_verification_question)<=300),
  add column intake_verification_secret_ciphertext bytea check (octet_length(intake_verification_secret_ciphertext)>0),
  add check (
    (intake_verification_mode = 'none' and intake_verification_question = '' and intake_verification_secret_ciphertext is null)
    or (intake_verification_mode = 'passcode' and intake_verification_question = '' and intake_verification_secret_ciphertext is not null)
    or (intake_verification_mode = 'qa' and length(btrim(intake_verification_question)) between 1 and 300 and intake_verification_secret_ciphertext is not null)
  );

alter table private.customer_portal_event_settings
  add column intake_max_claims integer not null default 0 check (intake_max_claims between 0 and 10000),
  add column intake_max_visits integer not null default 0 check (intake_max_visits between 0 and 1000000),
  add column intake_verification_mode text not null default 'none' check (intake_verification_mode in ('none','passcode','qa')),
  add column intake_verification_question text not null default '' check (length(intake_verification_question)<=300),
  add column intake_verification_secret_ciphertext bytea check (octet_length(intake_verification_secret_ciphertext)>0),
  add check (
    (intake_verification_mode = 'none' and intake_verification_question = '' and intake_verification_secret_ciphertext is null)
    or (intake_verification_mode = 'passcode' and intake_verification_question = '' and intake_verification_secret_ciphertext is not null)
    or (intake_verification_mode = 'qa' and length(btrim(intake_verification_question)) between 1 and 300 and intake_verification_secret_ciphertext is not null)
  );

create function private.customer_portal_encrypt_text(p_plain text) returns bytea
language plpgsql volatile strict set search_path = '' as $$
declare v_schema name; v_result bytea; v_key text;
begin
  select n.nspname into strict v_schema from pg_catalog.pg_extension e
    join pg_catalog.pg_namespace n on n.oid=e.extnamespace where e.extname='pgcrypto';
  select cipher_key into strict v_key from private.customer_portal_secret where singleton;
  execute format('select %I.pgp_sym_encrypt($1,$2,''cipher-algo=aes256, compress-algo=0'')',v_schema) into v_result using p_plain,v_key;
  return v_result;
end $$;

create function private.customer_portal_decrypt_text(p_ciphertext bytea) returns text
language plpgsql stable strict set search_path = '' as $$
declare v_schema name; v_result text; v_key text;
begin
  select n.nspname into strict v_schema from pg_catalog.pg_extension e
    join pg_catalog.pg_namespace n on n.oid=e.extnamespace where e.extname='pgcrypto';
  select cipher_key into strict v_key from private.customer_portal_secret where singleton;
  execute format('select %I.pgp_sym_decrypt($1,$2)',v_schema) into v_result using p_ciphertext,v_key;
  return v_result;
end $$;

create function private.customer_portal_hash_pin(p_pin text) returns text
language plpgsql volatile strict set search_path = '' as $$
declare v_schema name; v_result text;
begin
  select n.nspname into strict v_schema from pg_catalog.pg_extension e
    join pg_catalog.pg_namespace n on n.oid=e.extnamespace where e.extname='pgcrypto';
  execute format('select %1$I.crypt($1,%1$I.gen_salt(''bf'',10))',v_schema) into v_result using p_pin;
  return v_result;
end $$;

create function private.customer_portal_verify_pin(p_pin text,p_hash text) returns boolean
language plpgsql stable strict set search_path = '' as $$
declare v_schema name; v_result boolean;
begin
  select n.nspname into strict v_schema from pg_catalog.pg_extension e
    join pg_catalog.pg_namespace n on n.oid=e.extnamespace where e.extname='pgcrypto';
  execute format('select %I.crypt($1,$2)=$2',v_schema) into v_result using p_pin,p_hash;
  return v_result;
end $$;

create function private.customer_portal_normalize_verification_answer(p_input text) returns text
language sql immutable strict set search_path = '' as $$
  select lower(btrim(regexp_replace(p_input,U&'[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+',' ','g')));
$$;

create function private.customer_portal_intake_defaults(p_claims integer,p_visits integer,p_mode text,p_question text,p_cipher bytea)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('maxClaims',coalesce(p_claims,0),'maxVisits',coalesce(p_visits,0),
    'verificationMode',coalesce(p_mode,'none'),'verificationQuestion',coalesce(p_question,''),
    'passcode',case when p_mode='passcode' then private.customer_portal_decrypt_text(p_cipher) else '' end,
    'answers',case when p_mode='qa' then private.customer_portal_decrypt_text(p_cipher)::jsonb else '[]'::jsonb end);
$$;

-- Validate a complete configuration. The same parser serves profiles, event defaults and mother links.
create function private.customer_portal_parse_intake_defaults(p jsonb)
returns table(max_claims integer,max_visits integer,verification_mode text,verification_question text,secret bytea)
language plpgsql volatile set search_path = '' as $$
declare answers jsonb:=coalesce(p->'answers','[]'); passcode text:=coalesce(p->>'passcode','');
begin
  if jsonb_typeof(p) is distinct from 'object' or p-array['maxClaims','maxVisits','verificationMode','verificationQuestion','passcode','answers']<>'{}'
    or (p?'passcode' and jsonb_typeof(p->'passcode')<>'string')
    or (p?'verificationQuestion' and jsonb_typeof(p->'verificationQuestion')<>'string')
    or (p?'verificationMode' and jsonb_typeof(p->'verificationMode')<>'string')
    or jsonb_typeof(answers)<>'array' then
    raise exception 'Invalid intake verification settings.' using errcode='22023';
  end if;
  max_claims:=private.field_integer(coalesce(p->'maxClaims','0'),0,10000);
  max_visits:=private.field_integer(coalesce(p->'maxVisits','0'),0,1000000);
  verification_mode:=coalesce(p->>'verificationMode','none');
  verification_question:=coalesce(p->>'verificationQuestion','');
  if verification_mode not in ('none','passcode','qa')
    or (verification_mode='passcode' and length(passcode) not between 1 and 80)
    or (verification_mode<>'passcode' and passcode<>'')
    or (verification_mode<>'qa' and (verification_question<>'' or answers<>'[]'))
    or (verification_mode='qa' and (length(verification_question)>300 or length(btrim(verification_question))=0
      or jsonb_array_length(answers) not between 1 and 20
      or exists(select from jsonb_array_elements(answers) a where jsonb_typeof(a)<>'string'
        or length(a#>>'{}')>120 or private.customer_portal_normalize_verification_answer(a#>>'{}')='')
      or exists(select from jsonb_array_elements_text(answers) a group by private.customer_portal_normalize_verification_answer(a)
        having count(*)>1))) then
    raise exception 'Invalid intake verification settings.' using errcode='22023';
  end if;
  secret:=private.customer_portal_encrypt_text(case verification_mode when 'passcode' then passcode when 'qa' then answers::text end);
  return next;
end $$;

create function private.event_active_customer_ids(p_team_id uuid,p_event_id uuid) returns table(customer_id uuid)
language sql stable set search_path = '' as $$
  select l.customer_id from private.customer_portal_links l where (l.team_id,l.event_id)=(p_team_id,p_event_id) and l.revoked_at is null
  union
  select r.customer_id from public.booth_tasks t join private.task_booth_effective_requests r
    on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    where (t.team_id,t.event_id)=(p_team_id,p_event_id) and t.archived_at is null and r.customer_id is not null;
$$;

create function private.event_customer_identities_map(p_team_id uuid,p_event_id uuid)
returns table(customer_id uuid,base_name text,name_suffix text,has_collision boolean,display_name text)
language sql stable set search_path = '' as $$
  with roster as (
    select c.id,coalesce(i.base_name,c.display_name) base,i.name_suffix suffix
    from private.event_active_customer_ids(p_team_id,p_event_id) a
    join private.demand_customers c on (c.team_id,c.id)=(p_team_id,a.customer_id)
    left join private.event_customer_identities i on (i.team_id,i.event_id,i.customer_id)=(p_team_id,p_event_id,c.id)
  ), labels as (
    select *, count(*) over (partition by private.customer_portal_name_for_match(base))>1 collision from roster
  )
  select id,base,suffix,collision,case when collision and suffix is not null then base||' #'||suffix else base end from labels;
$$;
revoke all on function private.event_customer_identities_map(uuid,uuid) from public, anon, authenticated, service_role;

create function private.event_customer_identity_info(p_team_id uuid,p_event_id uuid,p_customer_id uuid)
returns table(base_name text,name_suffix text,has_collision boolean,display_name text)
language sql stable set search_path = '' as $$
  with names as (
    select coalesce(i.base_name,c.display_name) base,i.name_suffix suffix
    from private.demand_customers c left join private.event_customer_identities i
      on (i.team_id,i.event_id,i.customer_id)=(p_team_id,p_event_id,c.id)
    where (c.team_id,c.id)=(p_team_id,p_customer_id)
  )
  select base,suffix,collision,base || case when collision and suffix is not null then ' #'||suffix else '' end
  from names cross join lateral (
    select exists(select from private.event_active_customer_ids(p_team_id,p_event_id) own
      where own.customer_id=p_customer_id) and exists(select from private.event_active_customer_ids(p_team_id,p_event_id) a
      join private.demand_customers c on (c.team_id,c.id)=(p_team_id,a.customer_id)
      left join private.event_customer_identities i on (i.team_id,i.event_id,i.customer_id)=(p_team_id,p_event_id,c.id)
      where c.id<>p_customer_id and private.customer_portal_name_for_match(coalesce(i.base_name,c.display_name))
        =private.customer_portal_name_for_match(names.base)) collision
  ) matches;
$$;

create function private.event_customer_identity_json(t uuid,e uuid,c uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('baseName',base_name,'nameSuffix',name_suffix,'hasCollision',has_collision,'displayName',display_name)
  from private.event_customer_identity_info(t,e,c);
$$;

create function private.event_customer_generate_suffix(p_team_id uuid,p_event_id uuid,p_base_name text) returns text
language plpgsql volatile set search_path = '' as $$
declare alphabet constant text:='23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; bytes bytea; code text;
begin
  loop
    bytes:=decode(private.customer_portal_random(),'hex');
    select string_agg(substr(alphabet,1+get_byte(bytes,n)%32,1),'' order by n) into code from generate_series(0,3) n;
    if not exists(select from private.event_customer_identities i where (i.team_id,i.event_id)=(p_team_id,p_event_id)
      and private.customer_portal_name_for_match(i.base_name)=private.customer_portal_name_for_match(p_base_name)
      and lower(btrim(i.name_suffix))=lower(code)) then return code; end if;
  end loop;
end $$;

create function private.event_customer_ensure_collision_suffixes(p_team_id uuid,p_event_id uuid,p_base_name text) returns void
language plpgsql volatile set search_path = '' as $$
declare r record;
begin
  for r in select c.id,c.display_name,i.customer_id,count(*) over () peers
    from private.event_active_customer_ids(p_team_id,p_event_id) a join private.demand_customers c on c.id=a.customer_id
    left join private.event_customer_identities i on (i.team_id,i.event_id,i.customer_id)=(p_team_id,p_event_id,c.id)
    where private.customer_portal_name_for_match(coalesce(i.base_name,c.display_name))=private.customer_portal_name_for_match(p_base_name)
    order by c.id
  loop
    if r.peers>1 and r.customer_id is null then
      insert into private.event_customer_identities(team_id,event_id,customer_id,base_name,name_suffix)
        values(p_team_id,p_event_id,r.id,r.display_name,private.event_customer_generate_suffix(p_team_id,p_event_id,r.display_name));
    end if;
  end loop;
end $$;

-- Staff can activate another same-name customer after a claim, including by restoring
-- an archived task. All supported writers already hold the event lock at this point.
create function private.event_customer_on_activation() returns trigger
language plpgsql volatile security definer set search_path = '' as $$
declare c uuid; base text;
begin
  if tg_table_name='customer_portal_links' then
    c:=new.customer_id;
    -- Intake claims explicitly assign their own suffix before checking peers.
    if tg_op='INSERT' and new.source_intake_id is not null then return new; end if;
  elsif tg_table_name='booth_tasks' then
    select customer_id into c from private.task_booth_effective_requests
      where (team_id,event_id,id)=(new.team_id,new.event_id,new.source_request_id);
  else
    if not exists(select from public.booth_tasks t where (t.team_id,t.event_id,t.source_request_id)=
      (new.team_id,new.event_id,new.source_request_id) and t.archived_at is null) then return new; end if;
    select customer_id into c from private.task_booth_effective_requests
      where (team_id,event_id,id)=(new.team_id,new.event_id,new.source_request_id);
  end if;
  if c is null then return new; end if;
  if tg_table_name<>'customer_portal_links' and exists(select from private.customer_portal_links l
    where (l.team_id,l.event_id,l.customer_id)=(new.team_id,new.event_id,c) and l.revoked_at is null) then return new; end if;
  select coalesce(i.base_name,d.display_name) into strict base from private.demand_customers d
    left join private.event_customer_identities i on (i.team_id,i.event_id,i.customer_id)=(new.team_id,new.event_id,d.id)
    where (d.team_id,d.id)=(new.team_id,c);
  perform private.event_customer_ensure_collision_suffixes(new.team_id,new.event_id,base);
  return new;
end $$;
revoke all on function private.event_customer_on_activation() from public, anon, authenticated, service_role;

create trigger event_customer_link_activation after insert or update of customer_id,revoked_at on private.customer_portal_links
  for each row when (new.revoked_at is null) execute function private.event_customer_on_activation();
create trigger event_customer_task_activation after insert or update of archived_at,source_request_id on public.booth_tasks
  for each row when (new.archived_at is null) execute function private.event_customer_on_activation();
create trigger event_customer_request_reassigned after insert or update of customer_id on private.task_booth_request_edits
  for each row execute function private.event_customer_on_activation();

-- Legacy links and imports can already contain distinct customers with the same name.
do $$
declare r record;
begin
  for r in select e.team_id,e.id,private.customer_portal_name_for_match(c.display_name) base
    from public.events e cross join lateral private.event_active_customer_ids(e.team_id,e.id) a
    join private.demand_customers c on (c.team_id,c.id)=(e.team_id,a.customer_id)
    group by e.team_id,e.id,private.customer_portal_name_for_match(c.display_name) having count(*)>1
  loop
    perform private.event_customer_ensure_collision_suffixes(r.team_id,r.id,r.base);
  end loop;
end $$;

-- Only notice fields cross into the public snapshot. Never serialize the intake row to the client.
create function private.customer_portal_intake_notice(i private.customer_portal_intake_links) returns jsonb
language sql stable set search_path = '' as $$
  select private.customer_portal_effective_notice(jsonb_populate_record(null::private.customer_portal_links,
    jsonb_build_object('team_id',i.team_id,'event_id',i.event_id,'notice_override_enabled',i.notice_override_enabled,
      'notice_override_title',i.notice_override_title,'notice_override_body',i.notice_override_body,
      'notice_override_images',i.notice_override_images,'notice_override_version',i.notice_override_version)));
$$;

create function private.customer_portal_intake_recorded(l private.customer_portal_links) returns boolean
language sql stable set search_path = '' as $$
  select exists(select from public.booth_tasks t join private.task_booth_effective_requests r
    on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    where (t.team_id,t.event_id,r.customer_id)=(l.team_id,l.event_id,l.customer_id) and t.archived_at is null
      and (t.result_status<>'not_recorded' or exists(select from public.purchase_records p
        where (p.team_id,p.event_id,p.task_id)=(t.team_id,t.event_id,t.id))));
$$;

create function private.customer_portal_intake_summary(i private.customer_portal_intake_links) returns jsonb
language sql stable set search_path = '' as $$
  select private.customer_portal_intake_defaults(i.max_claims,i.max_visits,i.verification_mode,i.verification_question,i.verification_secret_ciphertext)
    || jsonb_build_object('intakeId',i.id,'label',i.label,'status',case when i.revoked_at is not null then 'revoked'
      when i.expires_at<=clock_timestamp() then 'expired' when i.max_claims>0 and i.claim_count>=i.max_claims then 'full'
      when i.max_visits>0 and i.visit_count>=i.max_visits then 'visit_limit_reached' else 'active' end,
      'token',private.customer_portal_decrypt(i.token_ciphertext),'tokenHint',i.token_hint,'expiresAt',i.expires_at,
      'revokedAt',i.revoked_at,'claimCount',i.claim_count,'visitCount',i.visit_count,'activeSpawnedCount',counts.active,
      'spawnedWithRecordedCount',counts.recorded,'accessMode',i.access_mode,'childExpiryMode',i.child_expiry_mode,
      'childExpiryDays',i.child_expiry_days,'allowRealtimeImportOverride',i.allow_realtime_import_override,'cutoffLocked',i.cutoff_locked,
      'fieldPolicyOverride',i.field_policy_override,'effectiveFieldPolicy',coalesce(i.field_policy_override,s.field_policy,private.customer_portal_default_field_policy()),
      'noticeOverride',case when i.notice_override_enabled is not null then jsonb_build_object('enabled',i.notice_override_enabled,
        'title',i.notice_override_title,'body',i.notice_override_body,'images',i.notice_override_images,'version',i.notice_override_version) end,
      'effectiveNotice',private.customer_portal_intake_notice(i),'chatPermissionsOverride',i.chat_permissions_override,
      'chatPermissions',i.chat_permissions_grants,'effectiveChatPermissions',private.customer_portal_active_chat_grants(i.team_id,i.event_id,
        case when i.chat_permissions_override then i.chat_permissions_grants else s.default_chat_permissions end),
      'lastClaimedAt',i.last_claimed_at,'lastVisitedAt',i.last_visited_at,'createdAt',i.created_at,'updatedAt',i.updated_at,'revision',i.revision)
  from (select count(*) filter(where l.revoked_at is null and (l.expires_at is null or l.expires_at>clock_timestamp())) active,
    count(*) filter(where private.customer_portal_intake_recorded(l)) recorded
    from private.customer_portal_links l where (l.team_id,l.event_id,l.source_intake_id)=(i.team_id,i.event_id,i.id)) counts
  left join private.customer_portal_event_settings s on (s.team_id,s.event_id)=(i.team_id,i.event_id);
$$;

create function private.customer_portal_apply_intake_payload(i private.customer_portal_intake_links,p jsonb,actor uuid)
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
  if length(i.label)>120 or i.access_mode not in ('editable','read_only') or i.child_expiry_mode not in ('days','inherit','never')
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

create function private.customer_portal_manage_intake(t uuid,e uuid,op uuid,id_arg uuid,expected integer,p jsonb,command text)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare
  actor uuid:=private.customer_portal_manager(t,e);
  scope text:='manager:'||actor;
  fingerprint text:=private.customer_portal_digest(jsonb_build_array(t,e,id_arg,expected,p)::text);
  result jsonb; receipt jsonb; token text;
  i private.customer_portal_intake_links;
  l private.customer_portal_links;
  revoked integer:=0; recorded integer:=0;
begin
  receipt:=private.customer_portal_replay(scope,op,command,fingerprint);
  if receipt is not null then
    if command='intake_bulk_revoke' then return receipt; end if;
    result:=private.customer_portal_decrypt_text(decode(receipt->>'cipher','hex'))::jsonb;
    select private.customer_portal_decrypt(token_ciphertext) into token from private.customer_portal_intake_links
      where (team_id,event_id,id)=(t,e,(result#>>'{intakeLink,intakeId}')::uuid) and revoked_at is null;
    result:=jsonb_set(result,'{intakeLink,token}',coalesce(to_jsonb(token),'null'));
    if command='intake_created' then result:=result||jsonb_build_object('token',token); end if;
    return result;
  end if;
  if command='intake_created' then
    token:=private.customer_portal_random();
    insert into private.customer_portal_intake_links(team_id,event_id,created_by,updated_by,access_mode,token_hash,token_hint,token_ciphertext)
      values(t,e,actor,actor,coalesce((select default_access_mode from private.customer_portal_event_settings where (team_id,event_id)=(t,e)),'editable'),
        private.customer_portal_digest(token),right(token,4),private.customer_portal_encrypt(token)) returning * into i;
  else
    select * into i from private.customer_portal_intake_links where (team_id,event_id,id)=(t,e,id_arg) for update;
    if not found then raise exception 'Intake unavailable.' using errcode='42501'; end if;
    if command<>'intake_bulk_revoke' then
      if i.revision is distinct from expected then raise exception 'Intake changed. Refresh before saving.' using errcode='40001'; end if;
      if i.revoked_at is not null then raise exception 'Intake revoked.' using errcode='42501'; end if;
    end if;
  end if;
  if command in ('intake_updated','intake_created') then
    i:=private.customer_portal_apply_intake_payload(i,p,actor);
    update private.customer_portal_intake_links set label=i.label,expires_at=i.expires_at,max_claims=i.max_claims,max_visits=i.max_visits,
      verification_mode=i.verification_mode,verification_question=i.verification_question,verification_secret_ciphertext=i.verification_secret_ciphertext,
      access_mode=i.access_mode,child_expiry_mode=i.child_expiry_mode,child_expiry_days=i.child_expiry_days,
      allow_realtime_import_override=i.allow_realtime_import_override,cutoff_locked=i.cutoff_locked,field_policy_override=i.field_policy_override,
      notice_override_enabled=i.notice_override_enabled,notice_override_title=i.notice_override_title,notice_override_body=i.notice_override_body,
      notice_override_images=i.notice_override_images,notice_override_version=i.notice_override_version,
      chat_permissions_override=i.chat_permissions_override,chat_permissions_grants=i.chat_permissions_grants,
      updated_at=clock_timestamp(),updated_by=actor,revision=i.revision+(command='intake_updated')::integer where id=i.id returning * into i;
  elsif command='intake_revoked' then
    update private.customer_portal_intake_links set revoked_at=clock_timestamp(),revoked_by=actor,token_ciphertext=null,
      updated_at=clock_timestamp(),updated_by=actor,revision=revision+1 where id=i.id returning * into i;
  elsif command='intake_bulk_revoke' then
    for l in update private.customer_portal_links set revoked_at=clock_timestamp(),revoked_by=actor,token_ciphertext=null,
      updated_at=clock_timestamp(),updated_by=actor,revision=revision+1 where (team_id,event_id,source_intake_id)=(t,e,i.id)
      and revoked_at is null returning *
    loop
      revoked:=revoked+1;
      recorded:=recorded+private.customer_portal_intake_recorded(l)::integer;
      perform private.customer_portal_audit(l,'link_revoked',actor,jsonb_build_object('reason','intake_bulk_revoke','sourceIntakeId',i.id));
    end loop;
    result:=jsonb_build_object('intakeId',i.id,'revokedCount',revoked,'affectedRecordedCount',recorded);
  end if;
  if command='intake_bulk_revoke' then receipt:=result;
  else
    result:=jsonb_build_object('intakeLink',private.customer_portal_intake_summary(i));
    receipt:=jsonb_build_object('cipher',encode(private.customer_portal_encrypt_text((result#-'{intakeLink,token}')::text),'hex'));
    if command='intake_created' then result:=result||jsonb_build_object('token',token); end if;
  end if;
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(scope,op,command,fingerprint,receipt);
  return result;
end $$;

create function private.create_customer_portal_intake_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_payload jsonb)
returns jsonb language sql volatile security definer set search_path = '' as $$
  select private.customer_portal_manage_intake(p_team_id,p_event_id,p_operation_id,null,null,p_payload,'intake_created');
$$;
revoke all on function private.create_customer_portal_intake_link(uuid,uuid,uuid,jsonb) from public, anon, authenticated, service_role;
grant execute on function private.create_customer_portal_intake_link(uuid,uuid,uuid,jsonb) to authenticated;

create function public.create_customer_portal_intake_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_payload jsonb)
returns jsonb language sql volatile security invoker set search_path = '' as $$
  select private.create_customer_portal_intake_link(p_team_id,p_event_id,p_operation_id,p_payload);
$$;

create function private.update_customer_portal_intake_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_intake_id uuid,p_expected_revision integer,p_payload jsonb)
returns jsonb language sql volatile security definer set search_path = '' as $$
  select private.customer_portal_manage_intake(p_team_id,p_event_id,p_operation_id,p_intake_id,p_expected_revision,p_payload,'intake_updated');
$$;
revoke all on function private.update_customer_portal_intake_link(uuid,uuid,uuid,uuid,integer,jsonb) from public, anon, authenticated, service_role;
grant execute on function private.update_customer_portal_intake_link(uuid,uuid,uuid,uuid,integer,jsonb) to authenticated;

create function public.update_customer_portal_intake_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_intake_id uuid,p_expected_revision integer,p_payload jsonb)
returns jsonb language sql volatile security invoker set search_path = '' as $$
  select private.update_customer_portal_intake_link(p_team_id,p_event_id,p_operation_id,p_intake_id,p_expected_revision,p_payload);
$$;

create function private.revoke_customer_portal_intake_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_intake_id uuid,p_expected_revision integer)
returns jsonb language sql volatile security definer set search_path = '' as $$
  select private.customer_portal_manage_intake(p_team_id,p_event_id,p_operation_id,p_intake_id,p_expected_revision,null,'intake_revoked');
$$;
revoke all on function private.revoke_customer_portal_intake_link(uuid,uuid,uuid,uuid,integer) from public, anon, authenticated, service_role;
grant execute on function private.revoke_customer_portal_intake_link(uuid,uuid,uuid,uuid,integer) to authenticated;

create function public.revoke_customer_portal_intake_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_intake_id uuid,p_expected_revision integer)
returns jsonb language sql volatile security invoker set search_path = '' as $$
  select private.revoke_customer_portal_intake_link(p_team_id,p_event_id,p_operation_id,p_intake_id,p_expected_revision);
$$;

create function private.revoke_intake_spawned_portal_links(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_intake_id uuid)
returns jsonb language sql volatile security definer set search_path = '' as $$
  select private.customer_portal_manage_intake(p_team_id,p_event_id,p_operation_id,p_intake_id,null,null,'intake_bulk_revoke');
$$;
revoke all on function private.revoke_intake_spawned_portal_links(uuid,uuid,uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function private.revoke_intake_spawned_portal_links(uuid,uuid,uuid,uuid) to authenticated;

create function public.revoke_intake_spawned_portal_links(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_intake_id uuid)
returns jsonb language sql volatile security invoker set search_path = '' as $$
  select private.revoke_intake_spawned_portal_links(p_team_id,p_event_id,p_operation_id,p_intake_id);
$$;

create function private.customer_portal_intake_event_closed(t uuid,e uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists(select from public.events where (team_id,id)=(t,e) and status in ('closed','archived'))
    or exists(select from public.settlement_versions where (team_id,event_id,status)=(t,e,'finalized'));
$$;

create function private.customer_portal_intake_resolve(token text) returns private.customer_portal_intake_links
language plpgsql volatile set search_path = '' as $$
declare i private.customer_portal_intake_links; digest text;
begin
  if length(token)=64 and token collate "C" ~ '^[0-9a-f]{64}$' then
    digest:=private.customer_portal_digest(token);
    perform from public.events e join private.customer_portal_intake_links m on (m.team_id,m.event_id)=(e.team_id,e.id)
      where m.token_hash=digest and m.revoked_at is null and (m.expires_at is null or m.expires_at>clock_timestamp()) for update of e;
    if found then
      select * into i from private.customer_portal_intake_links where token_hash=digest and revoked_at is null
        and (expires_at is null or expires_at>clock_timestamp()) for update;
    end if;
  end if;
  if i.id is null then raise exception 'This share link is invalid, expired, or has been revoked.' using errcode='42501'; end if;
  return i;
end $$;

-- Claims and recoveries serialize authentication attempts per mother. Acquire this
-- mutex before any event lock so a PIN comparison never stalls another intake's event operations.
create function private.customer_portal_intake_auth_lock(token text) returns private.customer_portal_intake_links
language plpgsql volatile set search_path = '' as $$
declare i private.customer_portal_intake_links; digest text;
begin
  if token collate "C" ~ '^[0-9a-f]{64}$' then
    digest:=private.customer_portal_digest(token);
    select * into i from private.customer_portal_intake_links where token_hash=digest and revoked_at is null
      and (expires_at is null or expires_at>clock_timestamp());
    if found then
      perform pg_advisory_xact_lock(hashtextextended('intake-auth:'||i.id,0));
      select * into i from private.customer_portal_intake_links where token_hash=digest and revoked_at is null
        and (expires_at is null or expires_at>clock_timestamp());
    end if;
  end if;
  if i.id is null then raise exception 'This share link is invalid, expired, or has been revoked.' using errcode='42501'; end if;
  return i;
end $$;
revoke all on function private.customer_portal_intake_auth_lock(text) from public, anon, authenticated, service_role;

create function private.customer_portal_intake_visit(i private.customer_portal_intake_links,visitor text) returns boolean
language plpgsql volatile set search_path = '' as $$
declare digest text;
begin
  if length(visitor) between 8 and 128 then digest:=private.customer_portal_digest('visit:'||i.id||':'||visitor);
  elsif i.max_visits=0 then return true;
  else digest:=private.customer_portal_random();
  end if;
  if exists(select from private.customer_portal_intake_visits where (intake_id,visitor_hash)=(i.id,digest)) then return true; end if;
  if i.max_visits>0 and i.visit_count>=i.max_visits then return false; end if;
  insert into private.customer_portal_intake_visits(intake_id,visitor_hash) values(i.id,digest);
  update private.customer_portal_intake_links set visit_count=visit_count+1,last_visited_at=clock_timestamp() where id=i.id;
  return true;
end $$;

create function public.customer_portal_intake_snapshot(p_token text,p_visitor_key text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare i private.customer_portal_intake_links:=private.customer_portal_intake_resolve(p_token);
  e public.events; reason text;
begin
  select * into strict e from public.events where (team_id,id)=(i.team_id,i.event_id);
  if private.customer_portal_intake_event_closed(i.team_id,i.event_id) then reason:='event_closed';
  elsif not private.customer_portal_intake_visit(i,p_visitor_key) then reason:='visit_limit_reached';
  elsif i.max_claims>0 and i.claim_count>=i.max_claims then reason:='claim_limit_reached';
  end if;
  return jsonb_build_object('intakeId',i.id,'label',i.label,'eventName',e.name,'eventStatus',case when e.status='settling' then 'active' else e.status end,
    'eventPriorityMode',e.priority_mode,'available',reason is null,'unavailableReason',reason,'canRecoverExisting',true,
    'claimCount',i.claim_count,'maxClaims',i.max_claims,'accessMode',i.access_mode,'verificationMode',i.verification_mode,
    'verificationQuestion',i.verification_question,'notice',private.customer_portal_intake_notice(i),'expiresAt',i.expires_at);
end $$;

create function private.customer_portal_intake_gate(i private.customer_portal_intake_links,answer text) returns boolean
language sql stable set search_path = '' as $$
  select case i.verification_mode when 'none' then true when 'passcode' then
    coalesce(answer=private.customer_portal_decrypt_text(i.verification_secret_ciphertext),false)
    else exists(select from jsonb_array_elements_text(private.customer_portal_decrypt_text(i.verification_secret_ciphertext)::jsonb) a
      where private.customer_portal_normalize_verification_answer(a)=private.customer_portal_normalize_verification_answer(answer)) end;
$$;

create function private.customer_portal_intake_visitor_scope(visitor text) returns text
language sql stable set search_path = '' as $$
  select case when length(visitor) between 8 and 128 then private.customer_portal_digest(visitor) else 'global' end;
$$;

-- All authentication attempts hold the same per-intake mutex. A rejection that
-- changes counters is a normal return so the RPC transaction can commit it.
create function private.customer_portal_intake_retry(scopes text[]) returns integer
language sql volatile set search_path = '' as $$
  select coalesce(max(greatest(1,ceil(extract(epoch from locked_until-clock_timestamp()))::integer)),0)
    from private.customer_portal_intake_auth_failures where scope_key=any(scopes) and locked_until>clock_timestamp();
$$;

create function private.customer_portal_intake_failure(scopes text[],reason text) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare ts timestamptz:=clock_timestamp(); retry integer;
begin
  insert into private.customer_portal_intake_auth_failures as f(scope_key,window_started_at,failures)
    select s,ts,1 from unnest(scopes) s
    on conflict (scope_key) do update set
      failures=case when f.window_started_at<=ts-interval '15 minutes' then 1 else f.failures+1 end,
      locked_until=case when f.window_started_at>ts-interval '15 minutes'
        and f.failures+1 >= case when split_part(f.scope_key,':',-1)='gate_global' then 20 else 5 end then ts+interval '15 minutes' end,
      window_started_at=case when f.window_started_at<=ts-interval '15 minutes' then ts else f.window_started_at end;
  retry:=private.customer_portal_intake_retry(scopes);
  return jsonb_build_object('ok',false,'reason',case when retry>0 then 'rate_limited' else reason end,'retryAfterSeconds',retry);
end $$;

create function public.customer_portal_intake_claim(p_token text,p_operation_id uuid,p_customer_name text,
  p_verification_input text default null,p_visitor_key text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  i private.customer_portal_intake_links:=private.customer_portal_intake_auth_lock(p_token);
  scope text:='intake:'||i.id;
  scopes text[]:=array[scope||':claim:'||private.customer_portal_intake_visitor_scope(p_visitor_key)];
  failure_scopes text[]:=array_append(scopes,scope||':gate_global');
  base text:=private.customer_portal_valid_customer_name(p_customer_name);
  fingerprint text:=private.customer_portal_digest(jsonb_build_array(base,p_verification_input)::text);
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
  if i.max_claims>0 and i.claim_count>=i.max_claims then raise exception 'Claim limit reached.' using errcode='23514'; end if;
  if not private.customer_portal_intake_visit(i,p_visitor_key) then raise exception 'Visit limit reached.' using errcode='23514'; end if;
  insert into private.demand_customers(team_id,source_system,customer_ref,display_name)
    values(i.team_id,'stallrun.public-intake',i.event_id::text||':'||lid,base) returning id into cid;
  token:=private.customer_portal_random();
  insert into private.customer_portal_links(id,team_id,event_id,customer_id,access_mode,token_hash,token_hint,token_ciphertext,source_intake_id,
    expires_at,allow_realtime_import_override,cutoff_locked,field_policy_override,notice_override_enabled,notice_override_title,
    notice_override_body,notice_override_images,notice_override_version,chat_permissions_override,created_by,updated_by)
    values(lid,i.team_id,i.event_id,cid,i.access_mode,private.customer_portal_digest(token),right(token,4),private.customer_portal_encrypt(token),i.id,
      case i.child_expiry_mode when 'inherit' then i.expires_at when 'days' then clock_timestamp()+make_interval(days=>i.child_expiry_days) end,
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

-- Count every active namesake, including links with unset or locked PINs.
create function private.customer_portal_recovery_candidates(i private.customer_portal_intake_links,
  full_base text, split_base text, suffix text) returns setof private.customer_portal_links
language sql stable set search_path = '' as $$
  select l.* from private.customer_portal_links l
    join private.demand_customers c on (c.team_id,c.id)=(l.team_id,l.customer_id)
    left join private.event_customer_identities n on (n.team_id,n.event_id,n.customer_id)=(l.team_id,l.event_id,l.customer_id)
    cross join lateral (select private.customer_portal_name_for_match(coalesce(n.base_name,c.display_name)) base) normalized
    where (l.team_id,l.event_id,l.source_intake_id)=(i.team_id,i.event_id,i.id) and l.revoked_at is null
      and (l.expires_at is null or l.expires_at>clock_timestamp())
      and (normalized.base=full_base or (normalized.base=split_base and lower(btrim(n.name_suffix))=suffix));
$$;
revoke all on function private.customer_portal_recovery_candidates(private.customer_portal_intake_links,text,text,text)
  from public, anon, authenticated, service_role;

create function public.customer_portal_intake_recover_link(p_token text,p_customer_name text,p_pin text,
  p_verification_input text default null,p_visitor_key text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  i private.customer_portal_intake_links:=private.customer_portal_intake_auth_lock(p_token);
  full_base text:=private.customer_portal_name_for_match(p_customer_name);
  parts text[]:=regexp_match(full_base,'^(.*)#([^#]+)$');
  base text:=private.customer_portal_name_for_match(parts[1]);
  suffix text:=nullif(lower(private.task_entry_customer_name(parts[2])),'');
  scope text:='intake:'||i.id; scopes text[]:=array[scope||':recover:'||private.customer_portal_intake_visitor_scope(p_visitor_key)];
  all_scopes text[]; ids uuid[]; retry integer; candidate private.customer_portal_links; winner private.customer_portal_links;
  dummy constant text:='$2a$10$abcdefghijklmnopqrstuuG2VaM9i9lD9KDAzIJgMX9MKQFmkI.KW';
  ambiguous constant jsonb:='{"ok":false,"reason":"ambiguous_name","retryAfterSeconds":0}';
  gate_ok boolean; usable boolean; correct boolean; checked_hash text;
begin
  all_scopes:=array[scopes[1],scope||':gate_global'];
  retry:=private.customer_portal_intake_retry(all_scopes);
  if retry>0 then return jsonb_build_object('ok',false,'reason','rate_limited','retryAfterSeconds',retry); end if;

  gate_ok:=private.customer_portal_intake_gate(i,p_verification_input);
  if gate_ok then
    select array_agg(l.id) into ids from private.customer_portal_recovery_candidates(i,full_base,base,suffix) l;
    if cardinality(ids)>1 then return ambiguous; end if;
    if ids is not null then
      select * into candidate from private.customer_portal_links where id=ids[1];
      scopes:=array_append(scopes,scope||':recover_name:'||candidate.id);
      all_scopes:=array_append(scopes,scope||':gate_global');
      retry:=private.customer_portal_intake_retry(array[scope||':recover_name:'||candidate.id]);
      if retry>0 then return jsonb_build_object('ok',false,'reason','rate_limited','retryAfterSeconds',retry); end if;
    end if;
  end if;

  usable:=gate_ok and candidate.recovery_pin_hash is not null and candidate.recovery_pin_locked_at is null and candidate.token_ciphertext is not null;
  checked_hash:=case when usable then candidate.recovery_pin_hash else dummy end;
  -- Exactly one comparison on all credential paths. Only a real, selected hash can authorize recovery.
  correct:=private.customer_portal_verify_pin(case when p_pin collate "C" ~ '^[0-9]{6}$' then p_pin else '' end,checked_hash);
  if not (usable and correct and coalesce(p_pin collate "C" ~ '^[0-9]{6}$',false)) then
    if usable then
      update private.customer_portal_links set recovery_pin_failed_total=recovery_pin_failed_total+1,
        recovery_pin_locked_at=case when recovery_pin_failed_total+1>=15 then clock_timestamp() end
        where id=candidate.id and source_intake_id=i.id and recovery_pin_hash=checked_hash
          and recovery_pin_updated_at is not distinct from candidate.recovery_pin_updated_at
          and recovery_pin_locked_at is null and revoked_at is null and (expires_at is null or expires_at>clock_timestamp());
    end if;
    return private.customer_portal_intake_failure(all_scopes,'invalid_credentials');
  end if;

  -- Take the audit FK's shared parent lock only after bcrypt, before locking the child.
  -- All identity, rotation and mother-link writers take FOR UPDATE on this event.
  perform from public.events where (team_id,id)=(i.team_id,i.event_id) for key share;
  if not exists(select from private.customer_portal_intake_links m where m.id=i.id and m.token_hash=i.token_hash
    and m.revoked_at is null and (m.expires_at is null or m.expires_at>clock_timestamp())
    and private.customer_portal_intake_gate(m,p_verification_input)) then
    return private.customer_portal_intake_failure(all_scopes,'invalid_credentials');
  end if;
  select array_agg(l.id) into ids from private.customer_portal_recovery_candidates(i,full_base,base,suffix) l;
  if cardinality(ids)>1 then return ambiguous; end if;
  select * into winner from private.customer_portal_links l where l.id=candidate.id and l.id=any(ids)
    and l.source_intake_id=i.id and l.revoked_at is null and (l.expires_at is null or l.expires_at>clock_timestamp())
    and l.recovery_pin_locked_at is null and l.recovery_pin_hash=checked_hash and l.token_ciphertext is not null
    and l.recovery_pin_updated_at is not distinct from candidate.recovery_pin_updated_at for update;
  if not found then return private.customer_portal_intake_failure(all_scopes,'invalid_credentials'); end if;
  update private.customer_portal_links set recovery_pin_failed_total=0 where id=winner.id;
  delete from private.customer_portal_intake_auth_failures where scope_key=any(scopes);
  perform private.customer_portal_audit(winner,'intake_pin_recovered',null,'{}');
  return (select jsonb_build_object('ok',true,'token',private.customer_portal_decrypt(winner.token_ciphertext),'linkId',winner.id,
    'baseName',base_name,'nameSuffix',name_suffix,'hasCollision',has_collision,'customerName',display_name)
    from private.event_customer_identity_info(i.team_id,i.event_id,winner.customer_id));
end $$;

create function public.customer_portal_set_recovery_pin(p_token text,p_operation_id uuid,p_pin text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  l private.customer_portal_links:=private.customer_portal_resolve_locked(p_token);
  scope text:='portal:'||l.id; enabled boolean:=coalesce(p_pin,'')<>'';
  command text:=case when enabled then 'intake_pin_set' else 'intake_pin_cleared' end;
  fingerprint text:=private.customer_portal_digest(jsonb_build_array(coalesce(p_pin,''))::text); result jsonb;
begin
  if exists(select from public.events where (team_id,id)=(l.team_id,l.event_id) and status in ('closed','archived')) then
    raise exception 'Event closed.' using errcode='23514';
  end if;
  if l.source_intake_id is null then
    raise exception '只有通过公开招募链接加入的客户才能设置 6 位跨设备找回码。' using errcode='23514';
  end if;
  result:=private.customer_portal_replay(scope,p_operation_id,command,fingerprint);
  if result is not null then return result; end if;
  if enabled and p_pin collate "C" !~ '^[0-9]{6}$' then raise exception '请输入 6 位数字找回码。' using errcode='22023'; end if;
  update private.customer_portal_links set recovery_pin_hash=case when enabled then private.customer_portal_hash_pin(p_pin) end,
    recovery_pin_updated_at=case when enabled then clock_timestamp() end,recovery_pin_failed_total=0,recovery_pin_locked_at=null
    where id=l.id returning * into l;
  perform private.customer_portal_audit(l,command,null,'{}');
  result:=jsonb_build_object('enabled',enabled,'updatedAt',l.recovery_pin_updated_at,'locked',false);
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(scope,p_operation_id,command,fingerprint,result);
  return result;
end $$;

create function private.event_customer_write_identity(t uuid,e uuid,c uuid,base_input text,suffix_input text) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  base text:=private.customer_portal_valid_customer_name(base_input);
  suffix text:=nullif(private.task_entry_customer_name(suffix_input),''); explicit_suffix boolean:=suffix is not null;
begin
  if base is null or length(base)>200 or (suffix is not null and (length(suffix)>16 or suffix collate "C" ~ '[#[:cntrl:][:space:]]'
    or private.customer_portal_normalize_verification_answer(suffix) like '% %')) then
    raise exception 'Invalid customer name or suffix.' using errcode='22023';
  end if;
  if not explicit_suffix then
    select name_suffix into suffix from private.event_customer_identities where (team_id,event_id,customer_id)=(t,e,c);
  end if;
  if exists(select from private.event_customer_identities i where (i.team_id,i.event_id)=(t,e) and i.customer_id<>c
    and private.customer_portal_name_for_match(i.base_name)=private.customer_portal_name_for_match(base)
    and lower(btrim(i.name_suffix))=lower(suffix)) then
    if explicit_suffix then raise exception '此尾码已被同名客户使用，请更换其他尾码。' using errcode='23505'; end if;
    suffix:=null;
  end if;
  insert into private.event_customer_identities(team_id,event_id,customer_id,base_name,name_suffix)
    values(t,e,c,base,coalesce(suffix,private.event_customer_generate_suffix(t,e,base)))
    on conflict (team_id,event_id,customer_id) do update set base_name=excluded.base_name,name_suffix=excluded.name_suffix,updated_at=clock_timestamp();
  -- Intake identities originate in this event. A subsequently shared identity must retain its historical name.
  -- Serialize with FK checks in other events before taking the fresh snapshot of references below.
  perform from private.demand_customers d where (d.team_id,d.id)=(t,c) and d.source_system='stallrun.public-intake' for update;
  update private.demand_customers d set display_name=base where (d.team_id,d.id)=(t,c) and d.source_system='stallrun.public-intake'
    and starts_with(d.customer_ref,e::text||':')
    and not exists(select from private.customer_portal_links where customer_id=c and event_id<>e)
    and not exists(select from public.source_requests where customer_id=c and event_id<>e)
    and not exists(select from private.customer_demands where customer_id=c and event_id<>e)
    and not exists(select from private.demand_booth_customer_notes where customer_id=c and event_id<>e)
    and not exists(select from private.demand_joined_booth_customer_notes where customer_id=c and event_id<>e)
    and not exists(select from private.demand_order_note_images where customer_id=c and event_id<>e)
    and not exists(select from private.demand_joined_order_note_images where customer_id=c and event_id<>e)
    and not exists(select from private.field_booth_purchase_members m join private.field_booth_purchase_receipts r on r.id=m.receipt_id
      where m.customer_id=c and r.event_id<>e)
    and not exists(select from private.task_booth_request_edits where (customer_id=c or imported_note_customer_id=c) and event_id<>e)
    and not exists(select from private.event_customer_identities where customer_id=c and event_id<>e);
  perform private.event_customer_ensure_collision_suffixes(t,e,base);
  return private.event_customer_identity_json(t,e,c);
end $$;

create function private.event_customer_has_frozen_tasks(t uuid,e uuid,c uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists(select from public.booth_tasks task
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(task.team_id,task.event_id,task.source_request_id)
    left join private.task_booth_request_edits edit on (edit.team_id,edit.event_id,edit.source_request_id)=(r.team_id,r.event_id,r.id)
    where (task.team_id,task.event_id)=(t,e) and task.archived_at is null
      and c in (coalesce(edit.customer_id,r.customer_id),coalesce(edit.imported_note_customer_id,r.customer_id))
      and private.field_settlement_day_frozen(t,e,private.field_task_day(t,e,task.id)));
$$;
revoke all on function private.event_customer_has_frozen_tasks(uuid,uuid,uuid) from public, anon, authenticated, service_role;

create function private.customer_portal_change_identity(t uuid,e uuid,c uuid,op uuid,base text,suffix text,actor uuid,l private.customer_portal_links)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare scope text:=case when actor is null then 'portal:'||l.id else 'manager:'||actor end;
  fingerprint text:=private.customer_portal_payload_hash(jsonb_build_array(t,e,c,base,suffix)); result jsonb; previous_name text;
begin
  if private.customer_portal_intake_event_closed(t,e) then raise exception 'Event closed.' using errcode='23514'; end if;
  result:=private.customer_portal_replay(scope,op,'customer_identity_updated',fingerprint);
  if result is not null then return result; end if;
  if not exists(select from private.event_active_customer_ids(t,e) a where a.customer_id=c) then
    raise exception 'Event customer unavailable.' using errcode='42501';
  end if;
  if private.event_customer_has_frozen_tasks(t,e,c) then
    raise exception '涉及的活动日已正式结算，无法修改客户。' using errcode='23514';
  end if;
  select display_name into strict previous_name from private.event_customer_identity_info(t,e,c);
  result:=private.event_customer_write_identity(t,e,c,base,suffix);
  if previous_name is distinct from result->>'displayName' then
    insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
      values(t,e,gen_random_uuid(),'customer_identity_updated',
        jsonb_build_array(jsonb_build_object('entity','customer_identity_updated','entityId',c,'action','upsert')));
  end if;
  if l.id is not null then
    perform private.customer_portal_audit(l,'customer_identity_updated',actor,'{}');
  else
    -- A customer with only tasks still has an event identity and no portal link to attach.
    insert into private.customer_portal_events(team_id,event_id,customer_id,event_kind,actor_kind,actor_user_id)
      values(t,e,c,'customer_identity_updated','manager',actor);
  end if;
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(scope,op,'customer_identity_updated',fingerprint,result);
  return result;
end $$;

create function public.customer_portal_update_identity(p_token text,p_operation_id uuid,p_base_name text,p_name_suffix text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare l private.customer_portal_links:=private.customer_portal_resolve_locked(p_token);
begin
  return private.customer_portal_change_identity(l.team_id,l.event_id,l.customer_id,p_operation_id,p_base_name,p_name_suffix,null,l);
end $$;

create function private.update_event_customer_identity(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_customer_id uuid,
  p_base_name text,p_name_suffix text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare actor uuid:=private.customer_portal_manager(p_team_id,p_event_id); l private.customer_portal_links;
begin
  select * into l from private.customer_portal_links where (team_id,event_id,customer_id)=(p_team_id,p_event_id,p_customer_id)
    order by revoked_at nulls first,created_at desc,id limit 1 for update;
  return private.customer_portal_change_identity(p_team_id,p_event_id,p_customer_id,p_operation_id,p_base_name,p_name_suffix,actor,l);
end $$;
revoke all on function private.update_event_customer_identity(uuid,uuid,uuid,uuid,text,text) from public, anon, authenticated, service_role;
grant execute on function private.update_event_customer_identity(uuid,uuid,uuid,uuid,text,text) to authenticated;

create function public.update_event_customer_identity(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_customer_id uuid,
  p_base_name text,p_name_suffix text default null) returns jsonb language sql volatile security invoker set search_path = '' as $$
  select private.update_event_customer_identity(p_team_id,p_event_id,p_operation_id,p_customer_id,p_base_name,p_name_suffix);
$$;

create or replace function private.customer_portal_event_settings_json(p_team_id uuid,p_event_id uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('configured',s.event_id is not null,'revision',coalesce(s.revision,0),
    'intakeDefaults',private.customer_portal_intake_defaults(s.intake_max_claims,s.intake_max_visits,s.intake_verification_mode,s.intake_verification_question,s.intake_verification_secret_ciphertext),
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
  select jsonb_build_object('intakeDefaults',private.customer_portal_intake_defaults(p.intake_max_claims,p.intake_max_visits,p.intake_verification_mode,p.intake_verification_question,p.intake_verification_secret_ciphertext),
    'profileId',p.id,'name',p.name,'description',p.description,'isDefault',p.is_default,
    'accessMode',p.access_mode,'defaultExpiryDays',p.default_expiry_days,
    'allowRealtimeImport',p.allow_realtime_import,'cutoffLocked',p.cutoff_locked,
    'defaultChatPermissions',private.customer_portal_active_chat_grants(p.team_id,p.event_id,p.default_chat_permissions),
    'fieldPolicy',p.field_policy,
    'notice',jsonb_build_object('enabled',p.notice_enabled,'title',p.notice_title,'body',p.notice_body,'images',p.notice_images,
      'version',p.notice_version),'revision',p.revision,'updatedAt',p.updated_at);
$$;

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
  if p_payload?'intakeDefaults' then v_hash:=private.customer_portal_digest(v_hash); end if;
  v_result := private.customer_portal_replay(v_scope,p_operation_id,'profile_saved',v_hash);
  if v_result ? 'cipher' then return private.customer_portal_decrypt_text(decode(v_result->>'cipher','hex'))::jsonb; end if;
  if v_result is not null then return v_result; end if;

  if (p_profile_id is null and p_expected_revision is not null)
    or (p_profile_id is not null and coalesce(p_expected_revision,0)<1)
    or jsonb_typeof(p_payload) is distinct from 'object'
    or p_payload-array['name','description','isDefault','accessMode','defaultExpiryDays','fieldPolicy','notice','allowRealtimeImport','cutoffLocked','defaultChatPermissions','intakeDefaults']<>'{}'::jsonb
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
  if p_payload?'intakeDefaults' then
    update private.customer_portal_profiles s set intake_max_claims=d.max_claims,intake_max_visits=d.max_visits,
      intake_verification_mode=d.verification_mode,intake_verification_question=d.verification_question,intake_verification_secret_ciphertext=d.secret
      from private.customer_portal_parse_intake_defaults(p_payload->'intakeDefaults') d
      where (s.team_id,s.event_id)=(p_team_id,p_event_id) and s.id=v_profile.id returning s.* into v_profile;
  end if;
  v_result := jsonb_build_object('profile',private.customer_portal_profile_json(v_profile));
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(v_scope,p_operation_id,'profile_saved',v_hash,jsonb_build_object('cipher',encode(private.customer_portal_encrypt_text(v_result::text),'hex')));
  return v_result;
end $$;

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
  if p_settings?'intakeDefaults' then v_hash:=private.customer_portal_digest(v_hash); end if;
  v_result := private.customer_portal_replay(v_scope,p_operation_id,'event_settings_updated',v_hash);
  if v_result ? 'cipher' then return private.customer_portal_decrypt_text(decode(v_result->>'cipher','hex'))::jsonb; end if;
  if v_result is not null then return v_result; end if;

  if p_expected_revision is null or p_expected_revision<0 or jsonb_typeof(p_settings) is distinct from 'object'
    or p_settings-array['defaultAccessMode','defaultExpiryDays','fieldPolicy','notice','sourceProfileId','allowRealtimeImport','cutoffLocked','defaultChatPermissions','intakeDefaults']<>'{}'::jsonb
    or not (p_settings ?& array['defaultAccessMode','fieldPolicy','notice'])
    or (p_settings->>'defaultAccessMode' in ('read_only','editable')) is not true
    or (p_settings ? 'allowRealtimeImport' and jsonb_typeof(p_settings->'allowRealtimeImport') is distinct from 'boolean')
    or (p_settings ? 'cutoffLocked' and jsonb_typeof(p_settings->'cutoffLocked') is distinct from 'boolean')
    or not private.customer_portal_valid_field_policy(p_settings->'fieldPolicy') then
    raise exception 'Invalid portal event settings.' using errcode='22023';
  end if;
  perform private.customer_portal_check_event_priorities(p_team_id,p_event_id,p_settings->'fieldPolicy');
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
  if p_settings?'intakeDefaults' then
    update private.customer_portal_event_settings s set intake_max_claims=d.max_claims,intake_max_visits=d.max_visits,
      intake_verification_mode=d.verification_mode,intake_verification_question=d.verification_question,intake_verification_secret_ciphertext=d.secret
      from private.customer_portal_parse_intake_defaults(p_settings->'intakeDefaults') d
      where (s.team_id,s.event_id)=(p_team_id,p_event_id);
  end if;
  v_result := jsonb_build_object('eventSettings',private.customer_portal_event_settings_json(p_team_id,p_event_id));
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(v_scope,p_operation_id,'event_settings_updated',v_hash,jsonb_build_object('cipher',encode(private.customer_portal_encrypt_text(v_result::text),'hex')));
  return v_result;
end $$;

create or replace function private.customer_portal_check_image_access(p_images jsonb,p_team uuid,p_event uuid,p_actor uuid) returns void
language plpgsql stable security invoker set search_path='' as $$
begin
  if exists (select from jsonb_array_elements_text(p_images) path where not exists (
    select from storage.objects o where o.bucket_id='stallrun-portal-notice-images' and o.name=path and (
      o.owner_id=p_actor::text
      or exists (select from private.customer_portal_event_settings s where (s.team_id,s.event_id)=(p_team,p_event) and s.notice_images ? path)
      or exists (select from private.customer_portal_profiles p where (p.team_id,p.event_id)=(p_team,p_event) and p.archived_at is null and p.notice_images ? path)
      or exists (select from private.customer_portal_intake_links i where (i.team_id,i.event_id)=(p_team,p_event) and i.revoked_at is null and i.notice_override_images ? path)
      or exists (select from private.customer_portal_links l where (l.team_id,l.event_id)=(p_team,p_event) and l.revoked_at is null and l.notice_override_images ? path)
    ))) then
    raise exception 'This portal notice image is unavailable.' using errcode='42501';
  end if;
end $$;

create or replace function private.customer_portal_notice_image_in_use(p_name text) returns boolean
language plpgsql volatile security definer set search_path='' as $$
declare
  v_team uuid;
  v_event uuid;
begin
  if private.can_manage_portal_notice_image(p_name,false) is not true then return false; end if;
  v_team := split_part(p_name,'/',1)::uuid;
  v_event := split_part(p_name,'/',2)::uuid;
  -- Notice writes hold FOR UPDATE on this event. Check references after any pending write commits.
  perform 1 from public.events where (team_id,id)=(v_team,v_event) for key share;
  return exists(select from private.customer_portal_event_settings s
      where (s.team_id,s.event_id)=(v_team,v_event) and s.notice_images ? p_name)
    or exists(select from private.customer_portal_profiles p
      where (p.team_id,p.event_id)=(v_team,v_event) and p.notice_images ? p_name)
    or exists(select from private.customer_portal_intake_links i where (i.team_id,i.event_id)=(v_team,v_event) and i.revoked_at is null and i.notice_override_images ? p_name)
    or exists(select from private.customer_portal_links l
      where (l.team_id,l.event_id)=(v_team,v_event) and l.revoked_at is null and l.notice_override_images ? p_name);
end $$;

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
  update private.customer_portal_intake_links i set chat_permissions_grants=(
    select coalesce(jsonb_agg(g order by ord),'[]') from jsonb_array_elements(i.chat_permissions_grants) with ordinality grants(g,ord)
    where not (g->>'roomId'=any(removed_rooms))), revision=i.revision+1,updated_at=clock_timestamp()
    where (i.team_id,i.event_id)=(old.team_id,old.event_id) and exists(
      select from jsonb_array_elements(i.chat_permissions_grants) g where g->>'roomId'=any(removed_rooms));
  return old;
end $$;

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
  perform private.customer_portal_check_event_priorities(p_team_id,p_event_id,p_field_policy_override);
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
      token_ciphertext,source_intake_id,created_by,updated_by,field_policy_override,
      notice_override_enabled,notice_override_title,notice_override_body,notice_override_images,notice_override_version,
      allow_realtime_import_override,cutoff_locked,chat_permissions_override)
    values(p_team_id,p_event_id,v_customer,p_access_mode,p_expires_at,private.customer_portal_digest(v_token),right(v_token,4),
      private.customer_portal_encrypt(v_token),case when p_rotate then v_existing.source_intake_id end,v_actor,v_actor,v_policy_override,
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

create or replace function private.task_entry_add(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_source constant text:='stallrun.task-entry';
  v_command constant text:='task_entry_add';
  v_existing public.operation_receipts%rowtype;
  v_booth public.event_booths%rowtype;
  v_map public.event_maps%rowtype;
  v_day date;
  v_joined_id uuid;
  v_booth_name text;
  v_current_booth_name text;
  v_expected_booth_name text;
  v_info_url text;
  v_info_url_cleared boolean;
  v_note_version bigint;
  v_previous_note_text text;
  v_previous_note_images jsonb;
  v_hash text;
  v_name text;
  v_name_ref text;
  v_customer_id uuid;
  v_anchor_task_id uuid;
  v_priority text; v_priority_mode text;
  v_note_command jsonb:=p_command->'boothNote';
  v_note_text text;
  v_note_images jsonb;
  v_items jsonb:=p_command->'items';
  v_item jsonb;
  v_task_id uuid;
  v_request_id uuid;
  v_item_name text;
  v_quantity integer;
  v_price bigint;
  v_limit bigint;
  v_images jsonb;
  v_task_ids uuid[]:=array[]::uuid[];
  v_changes jsonb:='[]'::jsonb;
  v_revision bigint;
  v_response jsonb;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text)>131072
    or jsonb_typeof(p_command->'boothId') is distinct from 'string' or jsonb_typeof(v_items) is distinct from 'array' then
    raise exception 'Choose a booth and enter the products to purchase.' using errcode='22023';
  end if;
  if jsonb_array_length(v_items) not between 1 and 50 then
    raise exception 'Enter between one and fifty products.' using errcode='22023';
  end if;
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'An activity manager is required.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'An activity manager is required.' using errcode='42501';
  end if;
  select b.* into v_booth from public.event_booths b
  join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
  join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
  join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
  where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,(p_command->>'boothId')::uuid);
  if not found then
    raise exception 'Choose a booth from the current activity map.' using errcode='40001';
  end if;
  select * into strict v_map from public.event_maps m where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,v_booth.event_map_id);
  v_day:=v_map.event_day;
  if not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_day) then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;
  v_hash:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  select * into v_existing from public.operation_receipts r
    where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if (v_existing.actor_id,v_existing.command_type,v_existing.payload_hash) is distinct from (v_actor,v_command,v_hash) then
      raise exception 'This operation identifier has already been used.' using errcode='23505';
    end if;
    return v_existing.response;
  end if;
  if not private.task_entry_current_booth(v_booth,v_map) then
    raise exception 'Choose a booth from the current activity map.' using errcode='40001';
  end if;
  if p_command ? 'joinedBoothId' then
    if jsonb_typeof(p_command->'joinedBoothId') is distinct from 'string' then
      raise exception 'Select the two halves of the same booth.' using errcode='22023';
    end if;
    v_joined_id:=private.ensure_task_joined_booth(v_booth,(p_command->>'joinedBoothId')::uuid);
  end if;
  perform private.check_task_booth_overlap(p_team_id,p_event_id,v_booth.id,v_joined_id,null);
  if not private.task_entry_day_open(p_team_id,p_event_id,v_day) then
    raise exception 'The activity day no longer accepts requests.' using errcode='23514';
  end if;
  v_name:=private.task_entry_customer_name(private.demand_text(p_command->'customerName',1,case when p_command?'customerId' then 218 else 200 end,'customer name'));
  select priority_mode into strict v_priority_mode from public.events where (team_id,id)=(p_team_id,p_event_id);
  v_priority:=case when p_command ? 'priority' then p_command->>'priority' else 'normal' end;
  if v_name='' or v_priority is null or not (private.event_priority_mode_allows(v_priority_mode,v_priority) or (v_priority_mode='off' and v_priority='normal')) then
    raise exception 'Enter a customer name and a valid priority.' using errcode='22023';
  end if;

  if p_command ? 'boothName' then
    v_booth_name:=private.demand_text(p_command->'boothName',1,200,'booth circle name');
    if private.task_entry_customer_name(v_booth_name)='' then
      raise exception 'Enter a booth circle name.' using errcode='22023';
    end if;
    if p_command ? 'expectedBoothName' and p_command->'expectedBoothName'<>'null'::jsonb then
      v_expected_booth_name:=private.demand_text(p_command->'expectedBoothName',1,200,'expected booth circle name');
    end if;
    -- The activity row lock serializes this check with other entry commands and map replacements.
    select c.booth_name into v_current_booth_name
      from private.activity_booth_circles c
      where (c.team_id,c.event_id,c.event_booth_id)=(p_team_id,p_event_id,v_booth.id)
        and c.joined_booth_id is not distinct from v_joined_id;
    if v_booth_name collate "C" is distinct from v_current_booth_name then
      if v_expected_booth_name collate "C" is distinct from v_current_booth_name then
        raise exception 'The booth circle name changed. Refresh before saving.' using errcode='40001';
      end if;
      insert into private.activity_booth_circles(team_id,event_id,event_booth_id,joined_booth_id,booth_name)
        values(p_team_id,p_event_id,v_booth.id,v_joined_id,v_booth_name)
      on conflict (team_id,event_id,event_booth_id,joined_booth_id) do update set booth_name=excluded.booth_name;
    end if;
  end if;

  if p_command ? 'boothInfoUrl' then
    v_info_url:=private.parse_booth_info_url_patch(p_command->'boothInfoUrl');
    v_info_url_cleared:=v_info_url is null;
    if v_joined_id is null then
      update public.event_booths b
        set info_url=v_info_url,info_url_cleared=v_info_url_cleared
        where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,v_booth.id)
          and (b.info_url,b.info_url_cleared) is distinct from (v_info_url,v_info_url_cleared);
    else
      update private.task_joined_booths j
        set info_url=v_info_url,info_url_cleared=v_info_url_cleared
        where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,v_joined_id)
          and (j.info_url,j.info_url_cleared) is distinct from (v_info_url,v_info_url_cleared);
    end if;
  end if;

  if v_note_command is not null then
    if jsonb_typeof(v_note_command) is distinct from 'object'
      or not (v_note_command ? 'version')
      or jsonb_typeof(v_note_command->'version') not in ('string','null') then
      raise exception 'Provide the current booth note version.' using errcode='22023';
    end if;
    if v_joined_id is null then
      select n.version,n.note,n.image_paths into v_note_version,v_previous_note_text,v_previous_note_images
      from private.booth_task_notes n where (n.team_id,n.event_id,n.event_booth_id)=(p_team_id,p_event_id,v_booth.id);
    else
      select j.version,j.note,j.image_paths into v_note_version,v_previous_note_text,v_previous_note_images
      from private.task_joined_booths j where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,v_joined_id);
    end if;
    if v_note_version::text is distinct from v_note_command->>'version' then
      raise exception 'The booth note changed. Refresh before saving.' using errcode='40001';
    end if;
    v_note_text:=private.demand_text(v_note_command->'text',0,2000,'booth note');
    v_note_images:=coalesce(v_previous_note_images,'[]'::jsonb)||
      private.task_entry_images(v_note_command->'images',p_team_id,p_event_id,v_booth.id,'note',v_actor);
    select coalesce(jsonb_agg(path order by position),'[]'::jsonb) into v_note_images from (
      select image.path,min(image.position) position from jsonb_array_elements_text(v_note_images) with ordinality image(path,position)
      group by image.path
    ) unique_images;
    if jsonb_array_length(v_note_images)>10 then
      raise exception 'Up to ten booth note images are allowed.' using errcode='22023';
    end if;
    if (v_note_text,v_note_images) is distinct from (coalesce(v_previous_note_text,''),coalesce(v_previous_note_images,'[]'::jsonb)) then
      if v_joined_id is null then
        insert into private.booth_task_notes as current_note(team_id,event_id,event_booth_id,note,image_paths,version)
          values(p_team_id,p_event_id,v_booth.id,v_note_text,v_note_images,1)
        on conflict (team_id,event_id,event_booth_id) do update set
          note=excluded.note,image_paths=excluded.image_paths,version=current_note.version+1;
      else
        update private.task_joined_booths j set note=v_note_text,image_paths=v_note_images,version=coalesce(j.version,0)+1
        where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,v_joined_id);
      end if;
    end if;
  end if;

  if p_command ? 'customerId' or p_command ? 'anchorTaskId' then
    if jsonb_typeof(p_command->'customerId') is distinct from 'string' then
      raise exception 'Invalid customer ID.' using errcode='22023';
    end if;
    begin
      v_customer_id:=(p_command->>'customerId')::uuid;
    exception when invalid_text_representation then
      raise exception 'Invalid customer ID.' using errcode='22023';
    end;
    if p_command ? 'anchorTaskId' then
      if jsonb_typeof(p_command->'anchorTaskId') is distinct from 'string' then
        raise exception 'Invalid anchor task ID.' using errcode='22023';
      end if;
      begin
        v_anchor_task_id:=(p_command->>'anchorTaskId')::uuid;
      exception when invalid_text_representation then
        raise exception 'Invalid anchor task ID.' using errcode='22023';
      end;
      perform 1 from public.booth_tasks t
        join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
        left join private.task_booth_request_edits e on (e.team_id,e.event_id,e.source_request_id)=(r.team_id,r.event_id,r.id)
        join private.demand_customers c on (c.team_id,c.id)=(t.team_id,coalesce(e.customer_id,r.customer_id))
        where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,v_anchor_task_id) and t.archived_at is null
          and c.id=v_customer_id and (private.task_entry_customer_name(c.display_name)=v_name or exists (
        select from private.event_customer_identity_info(p_team_id,p_event_id,c.id) n
        where v_name in (private.task_entry_customer_name(n.base_name),private.task_entry_customer_name(n.display_name))))
        for update of t;
      if not found then
        raise exception 'The task customer changed. Refresh before saving.' using errcode='40001';
      end if;
    elsif not exists(select from private.demand_customers c where (c.team_id,c.id)=(p_team_id,v_customer_id)
      and (private.task_entry_customer_name(c.display_name)=v_name or exists (
        select from private.event_customer_identity_info(p_team_id,p_event_id,c.id) n
        where v_name in (private.task_entry_customer_name(n.base_name),private.task_entry_customer_name(n.display_name))))) then
      raise exception 'The selected customer no longer matches.' using errcode='40001';
    end if;
  else
    select c.id into v_customer_id from private.demand_customers c
      where c.team_id=p_team_id and private.task_entry_customer_name(c.display_name)=v_name
      order by (c.source_system=v_source) desc,(c.source_system='stallrun.field.temporary'),c.id limit 1;
    if v_customer_id is null then
      v_name_ref:=encode(sha256(convert_to(v_name,'UTF8')),'hex');
      insert into private.demand_customers(team_id,source_system,customer_ref,display_name)
        values(p_team_id,v_source,v_name_ref,v_name) on conflict (team_id,source_system,customer_ref) do nothing;
      select c.id into v_customer_id from private.demand_customers c
        where (c.team_id,c.source_system,c.customer_ref)=(p_team_id,v_source,v_name_ref)
          and c.display_name=v_name;
      if v_customer_id is null then
        raise exception 'The customer name could not be matched.' using errcode='23505';
      end if;
    end if;
  end if;
  insert into private.customer_demands(team_id,event_id,id,event_booth_id,customer_id,priority)
    values(p_team_id,p_event_id,p_operation_id,v_booth.id,v_customer_id,v_priority);

  for v_item in select value from jsonb_array_elements(v_items) loop
    if jsonb_typeof(v_item) is distinct from 'object' or jsonb_typeof(v_item->'taskId') is distinct from 'string'
      or not (v_item ?& array['referenceUnitPriceMinor','maxUnitPriceMinor']) then
      raise exception 'Provide a task ID and prices for every product.' using errcode='22023';
    end if;
    v_task_id:=(v_item->>'taskId')::uuid;
    if v_task_id=any(v_task_ids) then
      raise exception 'Each product needs its own task ID.' using errcode='22023';
    end if;
    v_item_name:=private.task_entry_customer_name(private.demand_text(v_item->'name',1,300,'item name'));
    if v_item_name='' then
      raise exception 'Enter the product name.' using errcode='22023';
    end if;
    v_quantity:=private.field_integer(v_item->'quantity',1,1000000);
    v_price:=case when v_item->'referenceUnitPriceMinor'<>'null'::jsonb
      then private.field_integer(v_item->'referenceUnitPriceMinor',0,9007199254740991) end;
    v_limit:=case when v_item->'maxUnitPriceMinor'<>'null'::jsonb
      then private.field_integer(v_item->'maxUnitPriceMinor',0,9007199254740991) end;
    v_images:=private.task_entry_images(v_item->'images',p_team_id,p_event_id,v_booth.id,v_task_id::text,v_actor);
    insert into public.source_requests(team_id,event_id,source_system,external_request_id,raw_payload,payload_hash,
      requested_booth_code,item_name,quantity_requested,max_unit_price_minor,reference_unit_price_minor,priority,
      event_booth_id,resolved_at,customer_id,customer_demand_id,joined_booth_id)
    values(p_team_id,p_event_id,v_source,v_task_id::text,v_item,encode(sha256(convert_to(v_item::text,'UTF8')),'hex'),
      v_booth.normalized_booth_code,v_item_name,v_quantity,v_limit,v_price,v_priority,v_booth.id,now(),v_customer_id,p_operation_id,v_joined_id)
    returning id into v_request_id;
    insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id,field_request_images)
      values(v_task_id,p_team_id,p_event_id,v_request_id,v_booth.id,v_images);
    v_task_ids:=array_append(v_task_ids,v_task_id);
    v_changes:=v_changes||jsonb_build_array(
      jsonb_build_object('entity','source_request','entityId',v_request_id,'action','upsert'),
      jsonb_build_object('entity','booth_task','entityId',v_task_id,'action','upsert','eventDay',v_day));
  end loop;
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(p_team_id,p_event_id,p_operation_id,v_command,v_changes) returning revision into v_revision;
  v_response:=jsonb_build_object('taskIds',to_jsonb(v_task_ids),'revision',v_revision::text);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,v_actor,v_command,v_hash,'accepted',v_revision,v_response);
  return v_response;
end;
$$;

create or replace function private.customer_portal_link_summary(l private.customer_portal_links, p_include_token boolean default false)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'linkId', l.id, 'customerId', l.customer_id, 'customerName', identity->>'displayName', 'customerIdentity',identity,
    'sourceIntakeId',l.source_intake_id,'sourceIntakeLabel',(select label from private.customer_portal_intake_links where id=l.source_intake_id),
    'hasRecoveryPin',l.recovery_pin_hash is not null,'recoveryPinLocked',l.recovery_pin_locked_at is not null, 'accessMode', l.access_mode,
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
  from private.event_customer_identity_json(l.team_id,l.event_id,l.customer_id) identity;
$$;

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
    'intakeLinks',coalesce((select jsonb_agg(private.customer_portal_intake_summary(i) order by i.created_at desc,i.id)
      from private.customer_portal_intake_links i where (i.team_id,i.event_id)=(p_team_id,p_event_id)),'[]'),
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

create or replace function public.customer_portal_snapshot(p_token text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_link private.customer_portal_links:=private.customer_portal_resolve(p_token,false);
  v_policy jsonb; v_notice jsonb;
  v_event public.events;
  v_closed boolean; v_finalized boolean; v_edit boolean;
  v_allow_realtime boolean; v_cutoff_locked boolean; v_write_lock text; v_has_valid_name boolean;
  identity jsonb;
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
  identity:=private.event_customer_identity_json(v_link.team_id,v_link.event_id,v_link.customer_id);
  v_customer:=identity->>'displayName';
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
    'locked',reason.value is not null,'lockReason',reason.value,
    'priorityLocked',reason.value is not null or ((ct.r).customer_demand_id is not null
      and private.customer_portal_demand_priority_locked(v_link,(ct.r).customer_demand_id)))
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
    'identity',identity||jsonb_build_object('canEditIdentity',not v_closed and not v_finalized
      and not private.event_customer_has_frozen_tasks(v_link.team_id,v_link.event_id,v_link.customer_id)),
    'recoveryPin',jsonb_build_object('enabled',v_link.recovery_pin_hash is not null,'updatedAt',v_link.recovery_pin_updated_at,
      'locked',v_link.recovery_pin_locked_at is not null,'fromPublicIntake',v_link.source_intake_id is not null),
    'eventClosed',v_closed,'eventFinalized',v_finalized,'customerName',v_customer,'accessMode',v_link.access_mode,'effectiveCanEdit',v_edit,
    'allowRealtimeImport',v_allow_realtime,'cutoffLocked',v_cutoff_locked,'writeLockReason',v_write_lock,
    'hasValidCustomerName',v_has_valid_name,'chatRooms',v_chat_rooms,
    'priorityMode',v_event.priority_mode,'allowedPriorities',private.customer_portal_effective_allowed_priorities(v_event.priority_mode,v_policy),
    'fieldPolicy',v_policy,'notice',v_notice,
    'expiresAt',v_link.expires_at,'tokenHint',v_link.token_hint,'revision',v_event.last_revision::text,'days',v_days,'frozenDays',v_frozen),
    'tasks',v_tasks,'catalog',case when v_edit and coalesce((v_policy->>'allowAdd')::boolean,true) then
      private.customer_portal_catalog_with_prices(v_link.team_id,v_link.event_id,v_catalog_days,
        coalesce((v_policy->>'referenceUnitPriceMinor') is distinct from 'hidden',true)) end);
end $$;

create or replace function private.list_demand_tasks_before_order_notes(p_team_id uuid,p_event_id uuid,p_after uuid)
returns setof jsonb language plpgsql stable security definer set search_path='' as $$
declare v_user uuid := private.member_actor();
begin
  if not private.has_full_event_access(p_team_id,p_event_id,v_user)
    and not private.has_day_event_access(p_team_id,p_event_id,v_user) then
    raise exception 'This activity is unavailable.' using errcode='42501';
  end if;
  return query
    with labels as materialized (select * from private.event_customer_identities_map(p_team_id,p_event_id))
    select jsonb_build_object(
      'taskId',t.id,'taskVersion',t.version::text,'requestId',r.id,'eventBoothId',l.booth_group_id,'eventMapId',coalesce(l.map_id::text,''),
      'boothIsMapped',l.mapped_booth_id is not null,'eventDay',l.event_day,'venueName',v.name,'hallName',h.name,
      'boothCode',l.booth_code,'boothName',circle.booth_name,'sourceSystem',coalesce(c.source_system,r.source_system),
      'sourceType',r.source_type,'externalOrderId',r.external_order_id,'externalItemId',r.external_item_id,
      'customerRef',coalesce(c.customer_ref,r.id::text),
      'customerName',coalesce(labels.display_name,'未指定客户'),'itemName',effective.item_name,'quantityRequested',effective.quantity_requested,'unitLabel',coalesce(r.unit_label,'件'),
      'maxUnitPriceMinor',effective.max_unit_price_minor,'priority',effective.priority,'note',effective.note,
      'requestImage',case when r.customer_demand_id is not null then private.task_product_images(t,r)
        when private.can_operate_event_day(l.team_id,l.event_id,v_user,private.event_booth_day(l.team_id,l.event_id,l.source_booth_id))
        then private.field_demand_image_projection(r.request_images,t.field_request_images) else '[]'::jsonb end,
      'productImages',private.task_product_images(t,r),
      'catalogImages',private.activity_booth_catalog_images(l.team_id,l.event_id,l.mapped_booth_id,l.joined_booth_id,
        case when l.joined_booth_id is not null then joined_note.image_paths else booth_note.image_paths end),
      'boothPhoto',null,
      'boothCustomerNote',coalesce(jn.note,n.note),'boothImage',case when private.can_operate_event_day(l.team_id,l.event_id,v_user,
        private.event_booth_day(l.team_id,l.event_id,l.source_booth_id)) then coalesce(jd.images,d.images,'[]'::jsonb) else '[]'::jsonb end,
      'boothURL',effective_url.value,
      'boothInfoUrl',effective_url.value,
      'assignedTo',null,'executionStatus',t.execution_status,'resultStatus',t.result_status)
      || case when r.customer_demand_id is not null then jsonb_build_object('customerDemandId',r.customer_demand_id) else '{}'::jsonb end
      || case when effective.has_reference_price then jsonb_build_object('referenceUnitPriceMinor',effective.reference_unit_price_minor)
        else '{}'::jsonb end
      || case when l.joined_booth_id is not null then jsonb_build_object(
        'joinedBoothIds',l.joined_booth_ids,'joinedBoothCodes',l.joined_booth_codes)
        || case when joined_note.version is not null then jsonb_build_object('boothTaskNote',private.joined_booth_note(joined_note))
          else '{}'::jsonb end
        when booth_note.version is not null then jsonb_build_object('boothTaskNote',private.task_entry_booth_note(booth_note))
        else '{}'::jsonb end
    from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    join private.task_booth_effective_requests effective on (effective.team_id,effective.event_id,effective.id)=(r.team_id,r.event_id,r.id)
    left join labels on labels.customer_id=effective.customer_id
    left join private.demand_customers c on (c.team_id,c.id)=(r.team_id,effective.customer_id)
    join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    join public.halls h on (h.team_id,h.id)=(l.team_id,l.hall_id)
    join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    left join private.demand_booth_details d on r.joined_booth_id is null
      and (d.team_id,d.event_id,d.event_booth_id)=(r.team_id,r.event_id,r.event_booth_id)
    left join private.demand_joined_booth_details jd on (jd.team_id,jd.event_id,jd.joined_booth_id)
      =(r.team_id,r.event_id,r.joined_booth_id)
    left join private.demand_booth_customer_notes n on r.joined_booth_id is null
      and (n.team_id,n.event_id,n.event_booth_id,n.customer_id)=(r.team_id,r.event_id,r.event_booth_id,r.customer_id)
    left join private.demand_joined_booth_customer_notes jn on (jn.team_id,jn.event_id,jn.joined_booth_id,jn.customer_id)
      =(r.team_id,r.event_id,r.joined_booth_id,r.customer_id)
    left join private.activity_booth_circles circle
      on (circle.team_id,circle.event_id,circle.event_booth_id)=(l.team_id,l.event_id,l.mapped_booth_id)
      and circle.joined_booth_id is not distinct from l.joined_booth_id
    left join private.task_joined_booths joined_note on (joined_note.team_id,joined_note.event_id,joined_note.id)
      =(l.team_id,l.event_id,l.joined_booth_id)
    left join private.booth_task_notes booth_note on (booth_note.team_id,booth_note.event_id,booth_note.event_booth_id)
      =(l.team_id,l.event_id,l.mapped_booth_id)
    left join public.event_booths mapped_booth on l.joined_booth_id is null
      and (mapped_booth.team_id,mapped_booth.event_id,mapped_booth.id)=(l.team_id,l.event_id,l.mapped_booth_id)
    left join private.demand_booth_details mapped_d on l.joined_booth_id is null
      and (mapped_d.team_id,mapped_d.event_id,mapped_d.event_booth_id)=(l.team_id,l.event_id,l.mapped_booth_id)
    left join private.demand_joined_booth_details mapped_jd on (mapped_jd.team_id,mapped_jd.event_id,mapped_jd.joined_booth_id)
      =(l.team_id,l.event_id,l.joined_booth_id)
    cross join lateral (
      select case
        when l.joined_booth_id is not null then
          private.effective_booth_info_url(joined_note.info_url,joined_note.info_url_cleared,mapped_jd.booth_url)
        when l.mapped_booth_id is not null then
          private.effective_booth_info_url(mapped_booth.info_url,mapped_booth.info_url_cleared,mapped_d.booth_url)
        else null
      end value
    ) effective_url
    where (t.team_id,t.event_id)=(p_team_id,p_event_id) and (p_after is null or t.id>p_after)
      and l.archived_at is null
      and private.can_operate_event_day(t.team_id,t.event_id,v_user,l.event_day)
    order by t.id limit 100;
end;
$$;

create or replace function private.list_demand_tasks(p_team_id uuid,p_event_id uuid,p_after uuid)
returns setof jsonb language sql stable security definer set search_path='' as $$
  select row.value || jsonb_build_object('boothCustomerNote',note.text,
      'orderNoteImages',private.field_demand_image_projection('[]',t.field_order_note_images))
    || jsonb_strip_nulls(jsonb_build_object('orderNoteCustomerId',
      case when edit.source_request_id is null then r.customer_id else edit.customer_id end))
    || case when owner.id is not null and (note.text is not null or coalesce(ji.images,i.images) is not null) then
      jsonb_build_object('importedOrderNote',jsonb_build_object('customerId',owner.id,'customerName',(select display_name from private.event_customer_identity_info(p_team_id,p_event_id,owner.id)),
        'text',coalesce(note.text,''),'images',case when private.can_operate_event_day(p_team_id,p_event_id,
          private.member_actor(),private.event_booth_day(p_team_id,p_event_id,r.event_booth_id))
          then coalesce(ji.images,i.images,'[]') else '[]'::jsonb end)) else '{}'::jsonb end
  from private.list_demand_tasks_before_order_notes(p_team_id,p_event_id,p_after) with ordinality row(value,position)
  join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,(row.value->>'taskId')::uuid)
  join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
  left join private.task_booth_request_edits edit on (edit.team_id,edit.event_id,edit.source_request_id)=(r.team_id,r.event_id,r.id)
  left join private.demand_customers owner on (owner.team_id,owner.id)=(r.team_id,coalesce(edit.imported_note_customer_id,r.customer_id))
  left join private.demand_booth_customer_notes n on r.joined_booth_id is null
    and (n.team_id,n.event_id,n.event_booth_id,n.customer_id)=(r.team_id,r.event_id,r.event_booth_id,edit.imported_note_customer_id)
  left join private.demand_joined_booth_customer_notes jn on (jn.team_id,jn.event_id,jn.joined_booth_id,jn.customer_id)
    =(r.team_id,r.event_id,r.joined_booth_id,edit.imported_note_customer_id)
  cross join lateral (select case when edit.imported_note_customer_id is null then row.value->>'boothCustomerNote'
    else coalesce(jn.note,n.note) end as text) note
  left join private.demand_order_note_images i on r.joined_booth_id is null
    and (i.team_id,i.event_id,i.booth_id,i.customer_id)=(r.team_id,r.event_id,r.event_booth_id,r.customer_id)
  left join private.demand_joined_order_note_images ji on (ji.team_id,ji.event_id,ji.joined_booth_id,ji.customer_id)
    =(r.team_id,r.event_id,r.joined_booth_id,r.customer_id)
  order by row.position;
$$;

create or replace function private.field_reconciliation_request_report(p_team_id uuid,p_event_id uuid,p_event_day date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_event public.events%rowtype;
  v_full boolean := private.has_full_event_access(p_team_id,p_event_id,v_user);
  v_lines jsonb;
begin
  if (v_full is not true and private.has_day_event_access(p_team_id,p_event_id,v_user) is not true)
    or (p_event_day is not null and private.can_operate_event_day(p_team_id,p_event_id,v_user,p_event_day) is not true) then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;
  select * into strict v_event from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);

  with day_numbers as materialized (
    select d.day,row_number() over (order by d.day)::integer as day_number,
      v_full or private.can_operate_event_day(p_team_id,p_event_id,v_user,d.day) as can_read
      from public.event_days d where (d.team_id,d.event_id)=(p_team_id,p_event_id)
  ), ledger_lines as (
    select r.id,t.id task_id,coalesce(l.booth_group_id,b.id) booth_id,case when l.task_id is not null then l.event_day else m.event_day end event_day,d.day_number,v.name venue,h.name hall,
      coalesce(l.booth_code,b.normalized_booth_code,r.requested_booth_code) booth_code,circle.booth_name,
      case
        when eff_joined.id is not null then
          private.effective_booth_info_url(eff_joined.info_url,eff_joined.info_url_cleared,eff_jd.booth_url)
        when eff_booth.id is not null then
          private.effective_booth_info_url(eff_booth.info_url,eff_booth.info_url_cleared,eff_d.booth_url)
        else null
      end booth_info_url,
      effective.item_name,r.unit_label,effective.quantity_requested,prices.reference_price_minor,
      case when effective.quantity_requested=0 then 0 else effective.quantity_requested::numeric*prices.reference_price_minor end planned,
      (select display_name from private.event_customer_identity_info(p_team_id,p_event_id,c.id)) customer_name,c.customer_ref,c.source_system,p.id purchase_id,head.revision review_revision,
      coalesce(root.recorded_by,p.recorded_by) buyer_id,buyer.display_name buyer_name,
      coalesce(root.recorded_at,p.recorded_at) bought_at,
      confirmed.actor_id recorder_id,recorder.display_name recorder_name,confirmed.created_at reconciled_at,
      coalesce(confirmed.quantity,p.quantity) quantity,
      case when confirmed.revision is not null then confirmed.unit_price_minor else p.unit_price_minor end unit_price,
      case when confirmed.revision is not null then confirmed.amount_minor else p.amount_minor end actual,
      coalesce(confirmed.result_status,p.result_status) result_status,coalesce(confirmed.note,p.note) note,
      case when head.action='propose' then jsonb_build_object(
        'quantity',head.quantity,'unitPriceMinor',head.unit_price_minor,'amountMinor',head.amount_minor::text,
        'resultStatus',head.result_status,'note',head.note,'actorName',proposer.display_name,
        'proposedAt',head.created_at) end proposal
    from public.source_requests r
    join private.task_booth_effective_requests effective on (effective.team_id,effective.event_id,effective.id)=(r.team_id,r.event_id,r.id)
    cross join lateral (select case when effective.has_reference_price then effective.reference_unit_price_minor
      else effective.max_unit_price_minor end reference_price_minor) prices
    left join public.booth_tasks t on (t.team_id,t.event_id,t.source_request_id)=(r.team_id,r.event_id,r.id)
    left join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    left join public.event_booths b on (b.team_id,b.event_id,b.id)=(r.team_id,r.event_id,r.event_booth_id)
    left join private.activity_booth_circles circle
      on (circle.team_id,circle.event_id,circle.event_booth_id)
        =(r.team_id,r.event_id,case when l.task_id is not null then l.mapped_booth_id else b.id end)
      and circle.joined_booth_id is not distinct from
        (case when l.task_id is not null then l.joined_booth_id else r.joined_booth_id end)
    left join public.event_booths eff_booth
      on (case when l.task_id is not null then l.joined_booth_id else r.joined_booth_id end) is null
      and (eff_booth.team_id,eff_booth.event_id,eff_booth.id)
        =(r.team_id,r.event_id,case when l.task_id is not null then l.mapped_booth_id else b.id end)
    left join private.demand_booth_details eff_d
      on (case when l.task_id is not null then l.joined_booth_id else r.joined_booth_id end) is null
      and (eff_d.team_id,eff_d.event_id,eff_d.event_booth_id)
        =(r.team_id,r.event_id,case when l.task_id is not null then l.mapped_booth_id else b.id end)
    left join private.task_joined_booths eff_joined
      on (eff_joined.team_id,eff_joined.event_id,eff_joined.id)
        =(r.team_id,r.event_id,case when l.task_id is not null then l.joined_booth_id else r.joined_booth_id end)
    left join private.demand_joined_booth_details eff_jd
      on (eff_jd.team_id,eff_jd.event_id,eff_jd.joined_booth_id)
        =(r.team_id,r.event_id,case when l.task_id is not null then l.joined_booth_id else r.joined_booth_id end)
    left join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    left join day_numbers d on d.day=(case when l.task_id is not null then l.event_day else m.event_day end)
    left join public.halls h on (h.team_id,h.id)=(r.team_id,coalesce(l.hall_id,m.hall_id))
    left join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    left join private.demand_customers c on (c.team_id,c.id)=(r.team_id,effective.customer_id)
    left join private.field_latest_purchases(p_team_id,p_event_id) p on p.task_id=t.id
    left join public.purchase_records root on (root.team_id,root.event_id,root.source_request_id)=(r.team_id,r.event_id,r.id)
      and root.supersedes_record_id is null
    left join public.team_members buyer on (buyer.team_id,buyer.user_id)=(r.team_id,coalesce(root.recorded_by,p.recorded_by))
    left join lateral (
      select x.* from private.field_reconciliation_entries x
      where (x.team_id,x.event_id,x.task_id,x.purchase_record_id)=(r.team_id,r.event_id,t.id,p.id)
      order by x.revision desc limit 1
    ) head on true
    left join lateral (
      select x.* from private.field_reconciliation_entries x
      where (x.team_id,x.event_id,x.task_id,x.purchase_record_id)=(r.team_id,r.event_id,t.id,p.id)
        and x.action='confirm'
      order by x.revision desc limit 1
    ) confirmed on true
    left join public.team_members recorder on (recorder.team_id,recorder.user_id)=(r.team_id,confirmed.actor_id)
    left join public.team_members proposer on (proposer.team_id,proposer.user_id)=(r.team_id,head.actor_id)
    where (r.team_id,r.event_id)=(p_team_id,p_event_id)
      and l.archived_at is null
      and (p_event_day is null or d.day=p_event_day)
      and (v_full or d.can_read)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'requestId',l.id,'taskId',l.task_id,'boothId',l.booth_id,'boothCode',l.booth_code,'boothName',l.booth_name,'boothInfoUrl',l.booth_info_url,
    'eventDay',l.event_day,'dayNumber',l.day_number,'venueName',l.venue,'hallName',l.hall,
    'itemName',l.item_name,'unitLabel',l.unit_label,'quantityRequested',l.quantity_requested,
    'referencePriceMinor',l.reference_price_minor,'plannedMinor',l.planned::text,
    'actualMinor',l.actual::text,'correctionMinor',(l.actual-l.planned)::text,
    'quantity',l.quantity,'unitPriceMinor',l.unit_price,'resultStatus',l.result_status,'note',l.note,
    'customerName',l.customer_name,'customerRef',l.customer_ref,'customerSource',l.source_system,
    'purchaseId',l.purchase_id,'buyerId',l.buyer_id,'buyerName',l.buyer_name,'boughtAt',l.bought_at,
    'recorderId',l.recorder_id,'recorderName',l.recorder_name,'reconciledAt',l.reconciled_at,
    'reviewRevision',l.review_revision::text,'proposal',l.proposal
  ) order by l.event_day,l.venue,l.hall,l.booth_code,l.booth_id,l.item_name,l.id),'[]'::jsonb)
  into v_lines from ledger_lines l;
  return jsonb_build_object('eventName',v_event.name,'revision',v_event.last_revision::text,'lines',v_lines);
end;
$$;

-- Project labels onto the already-authorized task set once, including events without product edits.
create or replace function private.field_edits_snapshot(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare base jsonb:=private.field_booth_purchase_snapshot(p_team_id,p_event_id); adjusted jsonb;
begin
  with labels as materialized (select * from private.event_customer_identities_map(p_team_id,p_event_id)),
  scopes as (
    select distinct ed.booth_id,ed.event_day from private.field_booth_product_edits ed
    where (ed.team_id,ed.event_id)=(p_team_id,p_event_id) and private.can_operate_event_day(p_team_id,p_event_id,private.member_actor(),ed.event_day)
  ), edits as (
    select unnest(g.task_ids) id,ed.fields from scopes s cross join lateral private.field_edit_products(p_team_id,p_event_id,s.booth_id,s.event_day) g
    join private.field_booth_product_edits ed on (ed.team_id,ed.event_id,ed.booth_id,ed.product_key,ed.roster)=(p_team_id,p_event_id,s.booth_id,g.product_key,g.roster)
      and ed.event_day is not distinct from s.event_day
  )
  select coalesce(jsonb_agg(task||jsonb_build_object('customerName',labels.display_name)
    ||case when edits.id is not null then jsonb_build_object('boothProductEdit',edits.fields) else '{}'::jsonb end order by ord),'[]')
    into adjusted from jsonb_array_elements(base->'tasks') with ordinality tasks(task,ord)
    join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,(task->>'taskId')::uuid)
    left join private.task_booth_effective_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    left join labels on labels.customer_id=r.customer_id
    left join edits on edits.id=t.id;
  return jsonb_set(base,'{tasks}',adjusted);
end $$;

create or replace function private.list_field_booth_purchase_allocations(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_event_day date,p_all_days boolean)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.member_actor(); result jsonb;
begin
  if actor is distinct from p_expected_user_id or not(
    private.has_full_event_access(p_team_id,p_event_id,actor) or private.has_day_event_access(p_team_id,p_event_id,actor))
    or (not p_all_days and private.can_operate_event_day(p_team_id,p_event_id,actor,p_event_day) is not true) then
    raise exception 'Activity day unavailable.' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'revision',r.revision::text,'eventDay',r.event_day,'boothCode',r.booth_code,
      'note',r.note,'amountSource',r.amount_source,'amountMinor',r.amount_minor,'products',pending.products) order by r.event_day,r.created_at,r.id),'[]'::jsonb) into result
    from private.field_booth_purchase_receipts r cross join lateral (
      select jsonb_agg(jsonb_build_object('key',p->>'key','quantity',p->'quantity','amountMinor',p->'amountMinor',
        'name',(p->>'key')::jsonb->>0,'unitLabel',(p->>'key')::jsonb->>2,'requests',unassigned.requests)||case when p?'actualUnitPriceMinor' then jsonb_build_object(
        'actualUnitPriceMinor',p->'actualUnitPriceMinor','referenceUnitPriceMinor',p->'referenceUnitPriceMinor') else '{}'::jsonb end order by ord) products
      from jsonb_array_elements(r.products) with ordinality product(p,ord)
      cross join lateral (select jsonb_agg(jsonb_build_object('taskId',m.task_id,'customerName',coalesce((select display_name from private.event_customer_identity_info(p_team_id,p_event_id,m.customer_id)),m.customer_name),
        'requested',m.requested) order by m.customer_name,m.task_id) requests from private.field_booth_purchase_members m
        where m.receipt_id=r.id and m.active and m.quantity is null and m.product_key=p->>'key') unassigned
      where unassigned.requests is not null
    ) pending where (r.team_id,r.event_id)=(p_team_id,p_event_id) and (p_all_days or r.event_day is not distinct from p_event_day)
      and private.can_operate_event_day(p_team_id,p_event_id,actor,r.event_day) and pending.products is not null;
  return result;
end $$;

create or replace function private.field_chat_message_json(m public.field_chat_messages,p_actor uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'id',m.id,'roomId',m.room_id,'sequence',m.sequence::text,'authorId',coalesce(m.author_id,m.portal_customer_id),'authorName',case when m.author_kind='customer_portal' then coalesce((select display_name from
      private.event_customer_identity_info(m.team_id,m.event_id,m.portal_customer_id)),m.author_name) else m.author_name end,
    'authorKind',m.author_kind,'portalCustomerId',m.portal_customer_id,
    'body',m.body,'kind',m.kind,
    'taskId',case when scope.can_read_task then m.task_id end,
    'taskLabel',case when scope.can_read_task then m.task_label end,
    'referenceKind',case when scope.can_read_task and m.booth_reference then 'booth' end,
    'taskRestricted',not scope.can_read_task,
    'mark',marks.targets->0,'marks',coalesce(marks.targets,'[]'::jsonb),
    'images',m.image_paths,'mentionLabels',m.mention_labels,'createdAt',m.created_at,
    'hallMentionLabels',case when cardinality(m.mention_labels)=0 then '{}'::text[] else (
      select m.mention_labels[cardinality(m.mention_labels)-count(distinct h.hall_id)::integer+1:]
      from private.field_chat_hall_mentions h
      where (h.team_id,h.event_id,h.message_id)=(m.team_id,m.event_id,m.id)
    ) end,
    'mentioned',m.author_id is distinct from p_actor and (
      exists(select 1 from private.field_chat_mentions n
        where (n.team_id,n.event_id,n.message_id,n.user_id)=(m.team_id,m.event_id,m.id,p_actor))
      or private.field_chat_venue_marked(m.team_id,m.event_id,m.room_id,m.mention_venue_id,p_actor)
      or private.field_chat_hall_marked(m.team_id,m.event_id,m.id,p_actor)
    )
  )
  from (select m.task_id is null or private.can_operate_event_day(m.team_id,m.event_id,p_actor,
    private.field_task_day(m.team_id,m.event_id,m.task_id)) as can_read_task) scope
  cross join lateral (
    select jsonb_agg(private.field_location_target_json(f) order by f.sequence) as targets
    from public.field_location_marks f
    where m.location_mark and (f.team_id,f.event_id,f.message_id)=(m.team_id,m.event_id,m.id)
      and private.can_operate_event_day(f.team_id,f.event_id,p_actor,f.event_day)
  ) marks;
$$;

create or replace function private.customer_portal_chat_message_json(m public.field_chat_messages, p_customer_id uuid, p_include_images boolean)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'id', m.id,
    'roomId', m.room_id,
    'sequence', m.sequence::text,
    'authorKind', m.author_kind,
    'authorName', case when m.author_kind='customer_portal' then coalesce((select display_name from
      private.event_customer_identity_info(m.team_id,m.event_id,m.portal_customer_id)),m.author_name) else m.author_name end,
    'isOwn', (m.author_kind='customer_portal' and m.portal_customer_id=p_customer_id),
    'kind', m.kind,
    'body', case when not p_include_images and m.author_kind='customer_portal' and m.body='' then '（客户发送了图片）'
      else private.customer_portal_plain_chat_body(m.body) end,
    'imageCount', case when not p_include_images and m.author_kind='customer_portal' then 0 else cardinality(m.image_paths) end,
    'createdAt', m.created_at
  ) || case when p_include_images and m.author_kind='customer_portal' then jsonb_build_object('images',to_jsonb(m.image_paths)) else '{}'::jsonb end;
$$;

create or replace function private.event_customer_rename_plan(p_team_id uuid,p_event_id uuid,p_source_customer_id uuid,p_target_name text)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  v_name text := private.customer_portal_valid_customer_name(p_target_name);
  v_source record;
  v_target record;
  v_candidate record;
  v_checked_at timestamptz := clock_timestamp(); -- Evaluated after acquiring the event lock.
  v_match_rank integer:=0;
  v_mode text;
  v_plan jsonb;
begin
  if v_name is null or length(v_name)>218 then
    raise exception '请输入有效的客户名（1–200 字）。' using errcode='22023';
  end if;
  if exists(select from public.events where (team_id,id)=(p_team_id,p_event_id) and status in ('closed','archived')) then
    raise exception '活动已关闭或归档，无法修改或合并客户' using errcode='23514';
  end if;
  if exists(select from public.settlement_versions where (team_id,event_id,status)=(p_team_id,p_event_id,'finalized')) then
    raise exception '活动已最终结算，无法修改或合并客户' using errcode='23514';
  end if;
  select null::uuid id,v_name display_name,0 tasks,null::uuid open_id,null::uuid usable_id into v_target;
  v_source:=v_target;
  for v_candidate in
    with counts as (
      select q.customer_id id,count(*)::integer tasks
      from public.booth_tasks t join private.task_booth_effective_requests q
        on (q.team_id,q.event_id,q.id)=(t.team_id,t.event_id,t.source_request_id)
      where (t.team_id,t.event_id)=(p_team_id,p_event_id) and t.archived_at is null group by q.customer_id
    ), links as (
      select customer_id,(array_agg(id) filter (where revoked_at is null))[1] open_id,
        (array_agg(id) filter (where revoked_at is null and (expires_at is null or expires_at>v_checked_at)))[1] usable_id
      from private.customer_portal_links where (team_id,event_id)=(p_team_id,p_event_id) group by customer_id
    )
    select c.id,coalesce(labels.display_name,i.base_name,c.display_name) display_name,
      coalesce(i.base_name,c.display_name) base_name,coalesce(n.tasks,0) tasks,l.open_id,l.usable_id,
      case when labels.has_collision and labels.display_name=v_name then 2
        when private.task_entry_customer_name(coalesce(i.base_name,c.display_name))=v_name then 1 else 0 end match_rank
    from private.demand_customers c left join counts n on n.id=c.id left join links l on l.customer_id=c.id
    left join private.event_customer_identities i on (i.team_id,i.event_id,i.customer_id)=(p_team_id,p_event_id,c.id)
    left join private.event_customer_identities_map(p_team_id,p_event_id) labels on labels.customer_id=c.id
    where c.team_id=p_team_id and (n.id is not null or l.customer_id is not null)
      and (c.id=p_source_customer_id or private.task_entry_customer_name(coalesce(i.base_name,c.display_name))=v_name
        or labels.display_name=v_name)
      and not private.customer_portal_is_temporary_customer(p_team_id,c.id,c.source_system)
    order by match_rank desc,(c.id=p_source_customer_id) desc,(c.source_system='stallrun.task-entry') desc,c.id
  loop
    if v_candidate.id=p_source_customer_id then v_source:=v_candidate; end if;
    if v_candidate.match_rank>0 then
      if v_target.id is null then v_target:=v_candidate; v_match_rank:=v_candidate.match_rank;
      elsif v_candidate.match_rank=v_match_rank and (v_match_rank=2 or v_target.id<>p_source_customer_id) then
        raise exception '本活动有多个同名客户，请先为其中一位改名。' using errcode='22023';
      end if;
    end if;
  end loop;
  if v_source.id is null then raise exception '本活动中找不到该客户。' using errcode='42501'; end if;
  if v_target.id is null and length(v_name)>200 then raise exception '客户名不能超过 200 字。' using errcode='22023'; end if;
  v_mode:=case when v_target.id=v_source.id then 'noop' when v_target.id is null then 'rename' else 'merge' end;
  -- Use the task's current location, including day overrides and undated maps.
  -- Imported notes can still belong to the source after an individual item was reassigned.
  if exists(
    select from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    left join private.task_booth_request_edits e on (e.team_id,e.event_id,e.source_request_id)=(r.team_id,r.event_id,r.id)
    where (t.team_id,t.event_id)=(p_team_id,p_event_id) and t.archived_at is null
      and (coalesce(e.customer_id,r.customer_id)=p_source_customer_id
        or coalesce(e.imported_note_customer_id,r.customer_id)=p_source_customer_id
        or (v_mode='merge' and coalesce(e.imported_note_customer_id,r.customer_id)=v_target.id and (
          exists(select from private.demand_booth_customer_notes n where r.joined_booth_id is null
            and (n.team_id,n.event_id,n.event_booth_id,n.customer_id)=(r.team_id,r.event_id,r.event_booth_id,p_source_customer_id))
          or exists(select from private.demand_joined_booth_customer_notes n where
            (n.team_id,n.event_id,n.joined_booth_id,n.customer_id)=(r.team_id,r.event_id,r.joined_booth_id,p_source_customer_id)))))
      and private.field_settlement_day_frozen(p_team_id,p_event_id,private.field_task_day(p_team_id,p_event_id,t.id))
  ) then
    raise exception '涉及的活动日已正式结算，无法修改或合并客户' using errcode='23514';
  end if;
  v_plan:=jsonb_build_object('mode',v_mode,'sourceCustomerId',v_source.id,'targetCustomerId',v_target.id,
    'targetName',v_target.display_name,'sourceTaskCount',v_source.tasks,'targetTaskCount',v_target.tasks,
    'linkAction',case when v_mode='noop' then 'none'
      when v_source.usable_id is null then case when v_target.usable_id is null then 'unavailable' else 'keep' end
      when v_target.usable_id is not null then 'revoke'
      when v_target.open_id is not null then 'replace_expired' else 'transfer' end);
  return v_plan || jsonb_build_object('previewKey',private.customer_portal_payload_hash(
    jsonb_build_array(p_team_id,p_event_id,v_plan,v_source.open_id,v_target.open_id,v_source.usable_id,v_target.usable_id)));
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

    -- Reuse a dictionary entry only when it has no history in this event.
    if v_plan->>'mode'='rename' and (
      exists(select from private.event_active_customer_ids(p_team_id,p_event_id) a where a.customer_id=v_target)
      or exists(select from private.customer_portal_links where (team_id,event_id,customer_id)=(p_team_id,p_event_id,v_target))
      or exists(select from private.event_customer_identities where (team_id,event_id,customer_id)=(p_team_id,p_event_id,v_target))
      or exists(select from public.source_requests where (team_id,event_id,customer_id)=(p_team_id,p_event_id,v_target))
      or exists(select from public.field_chat_messages where (team_id,event_id,portal_customer_id)=(p_team_id,p_event_id,v_target))
      or exists(select from private.demand_booth_customer_notes where (team_id,event_id,customer_id)=(p_team_id,p_event_id,v_target))
      or exists(select from private.demand_joined_booth_customer_notes where (team_id,event_id,customer_id)=(p_team_id,p_event_id,v_target))) then
      insert into private.demand_customers(team_id,source_system,customer_ref,display_name)
        values(p_team_id,'stallrun.task-entry',gen_random_uuid()::text,v_name) returning id into v_target;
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
      where (team_id,event_id,customer_id)=(p_team_id,p_event_id,p_source_customer_id) and link_id is not null;
    update public.field_chat_messages set portal_customer_id=v_target
      where (team_id,event_id,portal_customer_id)=(p_team_id,p_event_id,p_source_customer_id);
    update private.customer_portal_chat_uploads set customer_id=v_target
      where (team_id,event_id,customer_id)=(p_team_id,p_event_id,p_source_customer_id);
    update private.customer_portal_demand_uploads set customer_id=v_target
      where (team_id,event_id,customer_id)=(p_team_id,p_event_id,p_source_customer_id);

    delete from private.event_customer_identities where (team_id,event_id,customer_id)=(p_team_id,p_event_id,p_source_customer_id);
    if v_plan->>'mode'='rename' then
      perform private.event_customer_write_identity(p_team_id,p_event_id,v_target,v_name,null);
    else
      perform private.event_customer_ensure_collision_suffixes(p_team_id,p_event_id,
        (select base_name from private.event_customer_identity_info(p_team_id,p_event_id,v_target)));
    end if;
    insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
      values(p_team_id,p_event_id,p_operation_id,v_command,jsonb_build_array(jsonb_build_object(
        'entity',v_command,'entityId',v_target,'action','upsert'))) returning revision into v_revision;
    update private.field_booth_purchase_receipts set revision=v_revision
      where (team_id,event_id)=(p_team_id,p_event_id) and id=any(v_pending_receipt_ids);
  end if;
  v_result:=v_plan || jsonb_build_object('targetCustomerId',v_target,'changedTaskCount',v_tasks,
    'targetName',(select display_name from private.event_customer_identity_info(p_team_id,p_event_id,v_target)));
  if v_revision is not null then
    insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
      values(p_team_id,p_event_id,p_operation_id,v_actor,v_command,v_hash,'accepted',v_revision,v_result);
  end if;
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(v_scope,p_operation_id,v_command,v_hash,v_result);
  return v_result;
end $$;

create or replace function public.customer_portal_send_chat_message(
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
  select display_name into strict v_customer_name from private.event_customer_identity_info(v_link.team_id,v_link.event_id,v_link.customer_id);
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

revoke all on function private.customer_portal_encrypt_text(text) from public, anon, authenticated, service_role;
revoke all on function private.customer_portal_decrypt_text(bytea) from public, anon, authenticated, service_role;
revoke all on function private.customer_portal_hash_pin(text) from public, anon, authenticated, service_role;
revoke all on function private.customer_portal_verify_pin(text,text) from public, anon, authenticated, service_role;
revoke all on function private.customer_portal_normalize_verification_answer(text) from public, anon, authenticated, service_role;
revoke all on function private.customer_portal_intake_defaults(integer,integer,text,text,bytea) from public, anon, authenticated, service_role;
revoke all on function private.customer_portal_parse_intake_defaults(jsonb) from public, anon, authenticated, service_role;
revoke all on function private.event_active_customer_ids(uuid,uuid) from public, anon, authenticated, service_role;
revoke all on function private.event_customer_identity_info(uuid,uuid,uuid) from public, anon, authenticated, service_role;
revoke all on function private.event_customer_identity_json(uuid,uuid,uuid) from public, anon, authenticated, service_role;
revoke all on function private.event_customer_generate_suffix(uuid,uuid,text) from public, anon, authenticated, service_role;
revoke all on function private.event_customer_ensure_collision_suffixes(uuid,uuid,text) from public, anon, authenticated, service_role;
revoke all on function private.customer_portal_intake_notice(private.customer_portal_intake_links) from public, anon, authenticated, service_role;
revoke all on function private.customer_portal_intake_recorded(private.customer_portal_links) from public, anon, authenticated, service_role;
revoke all on function private.customer_portal_intake_summary(private.customer_portal_intake_links) from public, anon, authenticated, service_role;
revoke all on function private.customer_portal_apply_intake_payload(private.customer_portal_intake_links,jsonb,uuid) from public, anon, authenticated, service_role;
revoke all on function private.customer_portal_manage_intake(uuid,uuid,uuid,uuid,integer,jsonb,text) from public, anon, authenticated, service_role;
revoke all on function public.create_customer_portal_intake_link(uuid,uuid,uuid,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.create_customer_portal_intake_link(uuid,uuid,uuid,jsonb) to authenticated;
revoke all on function public.update_customer_portal_intake_link(uuid,uuid,uuid,uuid,integer,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.update_customer_portal_intake_link(uuid,uuid,uuid,uuid,integer,jsonb) to authenticated;
revoke all on function public.revoke_customer_portal_intake_link(uuid,uuid,uuid,uuid,integer) from public, anon, authenticated, service_role;
grant execute on function public.revoke_customer_portal_intake_link(uuid,uuid,uuid,uuid,integer) to authenticated;
revoke all on function public.revoke_intake_spawned_portal_links(uuid,uuid,uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_intake_spawned_portal_links(uuid,uuid,uuid,uuid) to authenticated;
revoke all on function private.customer_portal_intake_event_closed(uuid,uuid) from public, anon, authenticated, service_role;
revoke all on function private.customer_portal_intake_resolve(text) from public, anon, authenticated, service_role;
revoke all on function private.customer_portal_intake_visit(private.customer_portal_intake_links,text) from public, anon, authenticated, service_role;
revoke all on function public.customer_portal_intake_snapshot(text,text) from public, anon, authenticated, service_role;
grant execute on function public.customer_portal_intake_snapshot(text,text) to anon, authenticated;
revoke all on function private.customer_portal_intake_gate(private.customer_portal_intake_links,text) from public, anon, authenticated, service_role;
revoke all on function private.customer_portal_intake_visitor_scope(text) from public, anon, authenticated, service_role;
revoke all on function private.customer_portal_intake_retry(text[]) from public, anon, authenticated, service_role;
revoke all on function private.customer_portal_intake_failure(text[],text) from public, anon, authenticated, service_role;
revoke all on function public.customer_portal_intake_claim(text,uuid,text,text,text) from public, anon, authenticated, service_role;
grant execute on function public.customer_portal_intake_claim(text,uuid,text,text,text) to anon, authenticated;
revoke all on function public.customer_portal_intake_recover_link(text,text,text,text,text) from public, anon, authenticated, service_role;
grant execute on function public.customer_portal_intake_recover_link(text,text,text,text,text) to anon, authenticated;
revoke all on function public.customer_portal_set_recovery_pin(text,uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.customer_portal_set_recovery_pin(text,uuid,text) to anon, authenticated;
revoke all on function private.event_customer_write_identity(uuid,uuid,uuid,text,text) from public, anon, authenticated, service_role;
revoke all on function private.customer_portal_change_identity(uuid,uuid,uuid,uuid,text,text,uuid,private.customer_portal_links) from public, anon, authenticated, service_role;
revoke all on function public.customer_portal_update_identity(text,uuid,text,text) from public, anon, authenticated, service_role;
grant execute on function public.customer_portal_update_identity(text,uuid,text,text) to anon, authenticated;
revoke all on function public.update_event_customer_identity(uuid,uuid,uuid,uuid,text,text) from public, anon, authenticated, service_role;
grant execute on function public.update_event_customer_identity(uuid,uuid,uuid,uuid,text,text) to authenticated;

commit;
