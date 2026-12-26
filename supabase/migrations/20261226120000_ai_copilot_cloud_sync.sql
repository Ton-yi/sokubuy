-- Wave G2: In-app AI Copilot with cross-device cloud sync and strictly isolated private media.
--   - Private RLS deny_clients tables: ai_copilot_user_prefs, ai_copilot_threads, ai_copilot_messages.
--   - Controlled bucket stallrun-copilot-images (<user_id>/<thread_id>/<uuid>.(webp|jpg|png)).
--   - Self-isolated SECURITY DEFINER RPCs enforcing private.member_actor() (non-anon, non-suspended).
begin;
set local lock_timeout = '5s';

-- 1. Register controlled private bucket stallrun-copilot-images
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('stallrun-copilot-images', 'stallrun-copilot-images', false, 8388608, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set name = excluded.name,
      public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

do $$
declare
  v_constraint name;
begin
  for v_constraint in select conname from pg_constraint
    where conrelid = 'private.media_objects'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) ~ '\mlogical_bucket\M'
  loop
    execute format('alter table private.media_objects drop constraint %I', v_constraint);
  end loop;
  alter table private.media_objects add constraint media_objects_logical_bucket_check
    check (logical_bucket in (
      'stallrun-account-avatars', 'stallrun-booth-notes', 'stallrun-copilot-images',
      'stallrun-demand-images', 'stallrun-event-banners', 'stallrun-event-maps',
      'stallrun-field-chat', 'stallrun-field-photos', 'stallrun-field-task-comments',
      'stallrun-map-drafts', 'stallrun-personal-note-images', 'stallrun-portal-notice-images',
      'stallrun-team-assets'
    ));
end;
$$;

-- 2. Private Copilot tables with strict RLS deny_clients
create table private.ai_copilot_user_prefs (
  user_id uuid primary key references auth.users(id) on delete cascade,
  desktop_entry_mode text not null default 'floating'
    check (desktop_entry_mode in ('floating', 'sidebar')),
  updated_at timestamptz not null default clock_timestamp()
);
alter table private.ai_copilot_user_prefs enable row level security;
revoke all on private.ai_copilot_user_prefs from public, anon, authenticated, service_role;
create policy deny_clients on private.ai_copilot_user_prefs for all to anon, authenticated
  using (false) with check (false);

create table private.ai_copilot_threads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null default '' check (char_length(title) <= 120),
  active_team_id uuid null,
  active_event_id uuid null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  archived_at timestamptz null
);
create index ai_copilot_threads_user_active_idx
  on private.ai_copilot_threads(user_id, updated_at desc, id)
  where archived_at is null;
alter table private.ai_copilot_threads enable row level security;
revoke all on private.ai_copilot_threads from public, anon, authenticated, service_role;
create policy deny_clients on private.ai_copilot_threads for all to anon, authenticated
  using (false) with check (false);

create or replace function private.ai_copilot_image_path(
  p_user_id uuid, p_thread_id uuid, p_path text
) returns boolean language sql immutable strict set search_path = '' as $$
  select p_path collate "C" ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(webp|jpg|png)$'
    and split_part(p_path, '/', 1) = p_user_id::text
    and split_part(p_path, '/', 2) = p_thread_id::text
$$;

create or replace function private.ai_copilot_attachments_valid(
  p_user_id uuid, p_thread_id uuid, p_attachments jsonb
) returns boolean language sql immutable set search_path = '' as $$
  select case
    when jsonb_typeof(p_attachments) is distinct from 'array' then false
    when jsonb_array_length(p_attachments) > 4 then false
    else (
      select count(*) filter (
        where jsonb_typeof(item) = 'object'
          and item->>'bucket' = 'stallrun-copilot-images'
          and item ? 'path'
          and jsonb_typeof(item->'path') = 'string'
          and private.ai_copilot_image_path(p_user_id, p_thread_id, item->>'path')
          and (not (item ? 'mimeType') or item->>'mimeType' in ('image/jpeg', 'image/png', 'image/webp'))
      ) = jsonb_array_length(p_attachments)
      from jsonb_array_elements(p_attachments) as items(item)
    )
  end
$$;

create table private.ai_copilot_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references private.ai_copilot_threads(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null default '' check (char_length(content) <= 16000),
  attachments jsonb not null default '[]'::jsonb
    check (private.ai_copilot_attachments_valid(user_id, thread_id, attachments)),
  nav_actions jsonb not null default '[]'::jsonb
    check (jsonb_typeof(nav_actions) = 'array' and jsonb_array_length(nav_actions) <= 8),
  proposal jsonb null check (proposal is null or (jsonb_typeof(proposal) = 'object' and octet_length(proposal::text) <= 65536)),
  proposal_status text null check (proposal_status is null or proposal_status in ('pending', 'executed', 'dismissed')),
  executed_result jsonb null check (executed_result is null or (jsonb_typeof(executed_result) = 'object' and octet_length(executed_result::text) <= 32768)),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  check ((proposal is null and proposal_status is null) or (proposal is not null and proposal_status is not null))
);
create index ai_copilot_messages_thread_created_idx
  on private.ai_copilot_messages(thread_id, created_at asc, id);
create index ai_copilot_messages_user_thread_idx
  on private.ai_copilot_messages(user_id, thread_id, created_at asc);
alter table private.ai_copilot_messages enable row level security;
revoke all on private.ai_copilot_messages from public, anon, authenticated, service_role;
create policy deny_clients on private.ai_copilot_messages for all to anon, authenticated
  using (false) with check (false);

-- 3. Controlled Media Access for stallrun-copilot-images (strict auth.uid() = user_id + non-anon + own thread)
create or replace function private.can_access_copilot_image(
  p_path text, p_write boolean, p_owner text default null
) returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_path_user uuid;
  v_thread_id uuid;
begin
  if v_user is null
    or (select auth.jwt()) -> 'is_anonymous' is distinct from 'false'::jsonb
    or not exists (select 1 from auth.users u where u.id = v_user and not u.is_anonymous)
    or private.is_current_user_platform_suspended()
    or private.media_safe_path(p_path) is not true
    or p_path collate "C" !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(webp|jpg|png)$' then
    return false;
  end if;
  v_path_user := split_part(p_path, '/', 1)::uuid;
  v_thread_id := split_part(p_path, '/', 2)::uuid;
  if v_path_user <> v_user then
    return false;
  end if;
  if coalesce(p_write, false) then
    return (p_owner is null or p_owner = v_user::text) and exists (
      select 1 from private.ai_copilot_threads t
      where t.id = v_thread_id and t.user_id = v_user and t.archived_at is null
    );
  end if;
  return p_owner is not null and p_owner = v_user::text and exists (
    select 1 from private.ai_copilot_threads t
    where t.id = v_thread_id and t.user_id = v_user
  );
end;
$$;

create policy copilot_image_select on storage.objects for select to authenticated
  using (bucket_id = 'stallrun-copilot-images' and owner_id = (select auth.uid())::text
    and private.can_access_copilot_image(name, false, owner_id));
create policy copilot_image_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'stallrun-copilot-images' and owner_id = (select auth.uid())::text
    and private.can_access_copilot_image(name, true, owner_id));
create policy copilot_image_delete on storage.objects for delete to authenticated
  using (bucket_id = 'stallrun-copilot-images' and owner_id = (select auth.uid())::text
    and private.can_access_copilot_image(name, true, owner_id));

-- Extend private.media_allowed and public.media_authorize_reads surgically
do $$
declare
  v_src text;
  v_anchor text;
begin
  v_src := pg_get_functiondef('private.media_allowed(text,text,boolean,text)'::regprocedure);
  if position('stallrun-copilot-images' in v_src) = 0 then
    v_anchor := $a$when 'stallrun-team-assets' then private.can_access_team_asset(p_path, p_write, p_owner)$a$;
    if cardinality(string_to_array(v_src, v_anchor)) <> 2 then
      raise exception 'Unexpected private.media_allowed anchor.';
    end if;
    v_src := replace(v_src, v_anchor, v_anchor || E'\n    when ''stallrun-copilot-images'' then private.can_access_copilot_image(p_path, p_write, p_owner)');
    execute v_src;
  end if;

  v_src := pg_get_functiondef('public.media_authorize_reads(text,text[])'::regprocedure);
  if position('stallrun-copilot-images' in v_src) = 0 then
    v_anchor := $b$'stallrun-personal-note-images', 'stallrun-team-assets'$b$;
    if cardinality(string_to_array(v_src, v_anchor)) <> 2 then
      raise exception 'Unexpected public.media_authorize_reads v_needs_owner anchor.';
    end if;
    v_src := replace(v_src, v_anchor, $r$'stallrun-personal-note-images', 'stallrun-team-assets', 'stallrun-copilot-images'$r$);
    execute v_src;
  end if;
end;
$$;

-- 4. Self-isolated Copilot Preferences, Threads, Messages & Workspace Summary RPCs
create or replace function public.ai_copilot_get_prefs()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_mode text;
  v_updated timestamptz;
begin
  select p.desktop_entry_mode, p.updated_at into v_mode, v_updated
  from private.ai_copilot_user_prefs p where p.user_id = v_actor;
  return jsonb_build_object(
    'desktopEntryMode', coalesce(v_mode, 'floating'),
    'updatedAt', v_updated
  );
end;
$$;

create or replace function public.ai_copilot_set_prefs(p_desktop_entry_mode text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_mode text := lower(btrim(coalesce(p_desktop_entry_mode, '')));
  v_row private.ai_copilot_user_prefs%rowtype;
begin
  if v_mode not in ('floating', 'sidebar') then
    raise exception 'Invalid desktop entry mode.' using errcode = '22023';
  end if;
  insert into private.ai_copilot_user_prefs(user_id, desktop_entry_mode, updated_at)
  values (v_actor, v_mode, clock_timestamp())
  on conflict (user_id) do update
    set desktop_entry_mode = excluded.desktop_entry_mode,
        updated_at = clock_timestamp()
  returning * into v_row;
  return jsonb_build_object(
    'desktopEntryMode', v_row.desktop_entry_mode,
    'updatedAt', v_row.updated_at
  );
end;
$$;

create or replace function public.ai_copilot_list_threads(p_limit integer default 30)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_limit integer := least(greatest(coalesce(p_limit, 30), 1), 60);
  v_threads jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id,
    'title', t.title,
    'activeTeamId', t.active_team_id,
    'activeEventId', t.active_event_id,
    'createdAt', t.created_at,
    'updatedAt', t.updated_at,
    'messageCount', (select count(*)::integer from private.ai_copilot_messages m where m.thread_id = t.id)
  ) order by t.updated_at desc, t.id desc), '[]'::jsonb)
  into v_threads
  from (
    select * from private.ai_copilot_threads
    where user_id = v_actor and archived_at is null
    order by updated_at desc, id desc
    limit v_limit
  ) t;
  return jsonb_build_object('threads', v_threads);
end;
$$;

create or replace function public.ai_copilot_create_thread(
  p_title text default null,
  p_active_team_id uuid default null,
  p_active_event_id uuid default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_title text := left(btrim(regexp_replace(coalesce(p_title, ''), '[[:cntrl:]]+', ' ', 'g')), 120);
  v_row private.ai_copilot_threads%rowtype;
begin
  insert into private.ai_copilot_threads(user_id, title, active_team_id, active_event_id)
  values (v_actor, v_title, p_active_team_id, p_active_event_id)
  returning * into v_row;
  return jsonb_build_object(
    'id', v_row.id,
    'title', v_row.title,
    'activeTeamId', v_row.active_team_id,
    'activeEventId', v_row.active_event_id,
    'createdAt', v_row.created_at,
    'updatedAt', v_row.updated_at,
    'messageCount', 0
  );
end;
$$;

create or replace function public.ai_copilot_delete_thread(p_thread_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_updated integer;
begin
  if p_thread_id is null then
    raise exception 'Missing thread ID.' using errcode = '22023';
  end if;
  update private.ai_copilot_threads
    set archived_at = clock_timestamp(), updated_at = clock_timestamp()
    where id = p_thread_id and user_id = v_actor and archived_at is null;
  get diagnostics v_updated = row_count;
  if v_updated = 0 then
    raise exception 'Copilot thread unavailable.' using errcode = '42501';
  end if;
  return jsonb_build_object('id', p_thread_id, 'archived', true);
end;
$$;

create or replace function public.ai_copilot_list_messages(
  p_thread_id uuid,
  p_limit integer default 60
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_limit integer := least(greatest(coalesce(p_limit, 60), 1), 120);
  v_thread private.ai_copilot_threads%rowtype;
  v_messages jsonb;
begin
  if p_thread_id is null then
    raise exception 'Missing thread ID.' using errcode = '22023';
  end if;
  select * into v_thread from private.ai_copilot_threads
    where id = p_thread_id and user_id = v_actor and archived_at is null;
  if not found then
    raise exception 'Copilot thread unavailable.' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', m.id,
    'threadId', m.thread_id,
    'role', m.role,
    'content', m.content,
    'attachments', m.attachments,
    'navActions', m.nav_actions,
    'proposal', m.proposal,
    'proposalStatus', m.proposal_status,
    'executedResult', m.executed_result,
    'createdAt', m.created_at,
    'updatedAt', m.updated_at
  ) order by m.created_at asc, m.id asc), '[]'::jsonb)
  into v_messages
  from (
    select * from private.ai_copilot_messages
    where thread_id = p_thread_id and user_id = v_actor
    order by created_at desc, id desc
    limit v_limit
  ) m;
  return jsonb_build_object(
    'thread', jsonb_build_object(
      'id', v_thread.id,
      'title', v_thread.title,
      'activeTeamId', v_thread.active_team_id,
      'activeEventId', v_thread.active_event_id,
      'updatedAt', v_thread.updated_at
    ),
    'messages', v_messages
  );
end;
$$;

create or replace function public.ai_copilot_append_message(
  p_thread_id uuid,
  p_role text,
  p_content text,
  p_attachments jsonb default '[]'::jsonb,
  p_nav_actions jsonb default '[]'::jsonb,
  p_proposal jsonb default null,
  p_proposal_status text default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_thread private.ai_copilot_threads%rowtype;
  v_content text := coalesce(p_content, '');
  v_attachments jsonb := coalesce(p_attachments, '[]'::jsonb);
  v_nav_actions jsonb := coalesce(p_nav_actions, '[]'::jsonb);
  v_proposal jsonb := case when p_proposal is null or p_proposal = 'null'::jsonb then null else p_proposal end;
  v_proposal_status text := case when v_proposal is null then null else coalesce(nullif(btrim(p_proposal_status), ''), 'pending') end;
  v_row private.ai_copilot_messages%rowtype;
  v_auto_title text;
begin
  if p_thread_id is null or p_role not in ('user', 'assistant') then
    raise exception 'Invalid copilot message target or role.' using errcode = '22023';
  end if;
  select * into v_thread from private.ai_copilot_threads
    where id = p_thread_id and user_id = v_actor and archived_at is null for update;
  if not found then
    raise exception 'Copilot thread unavailable.' using errcode = '42501';
  end if;
  if char_length(v_content) > 16000
    or not private.ai_copilot_attachments_valid(v_actor, p_thread_id, v_attachments)
    or jsonb_typeof(v_nav_actions) <> 'array' or jsonb_array_length(v_nav_actions) > 8
    or (v_proposal is not null and (jsonb_typeof(v_proposal) <> 'object' or octet_length(v_proposal::text) > 65536))
    or (v_proposal_status is not null and v_proposal_status not in ('pending', 'executed', 'dismissed')) then
    raise exception 'Invalid copilot message payload.' using errcode = '22023';
  end if;
  if btrim(v_content) = '' and jsonb_array_length(v_attachments) = 0 and v_proposal is null then
    raise exception 'Copilot message must not be empty.' using errcode = '22023';
  end if;
  insert into private.ai_copilot_messages(
    thread_id, user_id, role, content, attachments, nav_actions, proposal, proposal_status
  ) values (
    p_thread_id, v_actor, p_role, v_content, v_attachments, v_nav_actions, v_proposal, v_proposal_status
  ) returning * into v_row;

  v_auto_title := v_thread.title;
  if v_auto_title = '' and p_role = 'user' and btrim(v_content) <> '' then
    v_auto_title := left(btrim(regexp_replace(v_content, '[[:cntrl:]\s]+', ' ', 'g')), 48);
  end if;
  update private.ai_copilot_threads
    set title = v_auto_title, updated_at = v_row.created_at
    where id = p_thread_id;

  return jsonb_build_object(
    'id', v_row.id,
    'threadId', v_row.thread_id,
    'role', v_row.role,
    'content', v_row.content,
    'attachments', v_row.attachments,
    'navActions', v_row.nav_actions,
    'proposal', v_row.proposal,
    'proposalStatus', v_row.proposal_status,
    'executedResult', v_row.executed_result,
    'createdAt', v_row.created_at,
    'updatedAt', v_row.updated_at,
    'threadTitle', v_auto_title
  );
end;
$$;

create or replace function public.ai_copilot_update_proposal_status(
  p_message_id uuid,
  p_status text,
  p_executed_result jsonb default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_msg private.ai_copilot_messages%rowtype;
  v_result jsonb := case when p_executed_result is null or p_executed_result = 'null'::jsonb then null else p_executed_result end;
begin
  if p_message_id is null or p_status not in ('executed', 'dismissed') then
    raise exception 'Invalid proposal status update.' using errcode = '22023';
  end if;
  if v_result is not null and (jsonb_typeof(v_result) <> 'object' or octet_length(v_result::text) > 32768) then
    raise exception 'Invalid proposal execution result.' using errcode = '22023';
  end if;
  select * into v_msg from private.ai_copilot_messages
    where id = p_message_id and user_id = v_actor for update;
  if not found then
    raise exception 'Copilot message unavailable.' using errcode = '42501';
  end if;
  if v_msg.proposal is null then
    raise exception 'This message does not contain an executable proposal.' using errcode = '22023';
  end if;
  if v_msg.proposal_status <> 'pending' then
    raise exception 'This proposal has already been resolved.' using errcode = 'PT409';
  end if;
  update private.ai_copilot_messages
    set proposal_status = p_status,
        executed_result = v_result,
        updated_at = clock_timestamp()
    where id = p_message_id
    returning * into v_msg;
  update private.ai_copilot_threads
    set updated_at = v_msg.updated_at
    where id = v_msg.thread_id;
  return jsonb_build_object(
    'id', v_msg.id,
    'threadId', v_msg.thread_id,
    'proposalStatus', v_msg.proposal_status,
    'executedResult', v_msg.executed_result,
    'updatedAt', v_msg.updated_at
  );
end;
$$;

-- Read-only workspace context for Copilot: strictly scoped to caller's authorized teams & events.
create or replace function public.ai_copilot_read_workspace_summary(
  p_team_id uuid default null,
  p_event_id uuid default null
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_spaces jsonb := private.list_my_access_spaces();
  v_events jsonb := '[]'::jsonb;
  v_active_event jsonb := null;
  v_event_row record;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', e->>'id',
    'teamId', e->>'teamId',
    'teamName', e->>'teamName',
    'name', e->>'name',
    'searchKeywords', e->>'searchKeywords',
    'status', e->>'status',
    'canManage', (e->>'canManage')::boolean,
    'days', coalesce(e->'days', '[]'::jsonb),
    'taskCount', coalesce((e->>'taskCount')::integer, 0),
    'priorityMode', e->>'priorityMode'
  )), '[]'::jsonb)
  into v_events
  from (
    select item as e from jsonb_array_elements(coalesce(v_spaces->'events', '[]'::jsonb)) item
    order by
      case when (item->>'id') = coalesce(p_event_id::text, '') then 0
           when (item->>'status') = 'active' then 1
           when (item->>'status') in ('prepared', 'draft') then 2
           else 3 end,
      item->>'name'
    limit 25
  ) ranked;

  if p_team_id is not null and p_event_id is not null then
    select e.team_id, e.id, e.name, e.search_keywords, e.status, e.priority_mode, e.require_task_products
    into v_event_row
    from public.events e
    where (e.team_id, e.id) = (p_team_id, p_event_id)
      and (private.has_full_event_access(e.team_id, e.id, v_actor)
        or private.has_day_event_access(e.team_id, e.id, v_actor));

    if found then
      v_active_event := jsonb_build_object(
        'teamId', v_event_row.team_id,
        'eventId', v_event_row.id,
        'name', v_event_row.name,
        'searchKeywords', v_event_row.search_keywords,
        'status', v_event_row.status,
        'priorityMode', v_event_row.priority_mode,
        'requireTaskProducts', v_event_row.require_task_products,
        'canManage', private.can_manage_event(v_event_row.team_id, v_event_row.id),
        'days', coalesce((
          select jsonb_agg(d.day order by d.day)
          from public.event_days d
          where (d.team_id, d.event_id) = (v_event_row.team_id, v_event_row.id)
            and private.can_operate_event_day(v_event_row.team_id, v_event_row.id, v_actor, d.day)
        ), '[]'::jsonb),
        'halls', coalesce((
          select jsonb_agg(jsonb_build_object(
            'hallId', h.id,
            'name', h.name,
            'venueName', v.name,
            'day', m.event_day,
            'prefixes', coalesce((
              select jsonb_agg(distinct u->>'prefix' order by u->>'prefix')
              from jsonb_array_elements(coalesce(m.template_snapshot->'units', '[]'::jsonb)) u
              where nullif(btrim(u->>'prefix'), '') is not null
            ), '[]'::jsonb)
          ) order by m.event_day, v.name, h.name)
          from public.event_maps m
          join public.halls h on (h.team_id, h.id) = (m.team_id, m.hall_id) and h.archived_at is null
          join public.venues v on (v.team_id, v.id) = (h.team_id, h.venue_id) and v.archived_at is null
          where (m.team_id, m.event_id) = (v_event_row.team_id, v_event_row.id)
            and private.can_operate_event_day(v_event_row.team_id, v_event_row.id, v_actor, m.event_day)
        ), '[]'::jsonb),
        'customers', coalesce((
          select jsonb_agg(c_name order by c_cnt desc, c_name)
          from (
            select c.display_name as c_name, count(*) as c_cnt
            from public.booth_tasks bt
            join public.source_requests sr on (sr.team_id, sr.event_id, sr.id) = (bt.team_id, bt.event_id, bt.source_request_id)
            join private.demand_customers c on (c.team_id, c.id) = (sr.team_id, sr.customer_id)
            where (bt.team_id, bt.event_id) = (v_event_row.team_id, v_event_row.id)
              and bt.archived_at is null
              and (private.has_full_event_access(v_event_row.team_id, v_event_row.id, v_actor)
                or private.can_operate_event_day(v_event_row.team_id, v_event_row.id, v_actor,
                  coalesce(bt.field_location_day, private.event_booth_day(bt.team_id, bt.event_id, bt.event_booth_id))))
            group by c.display_name
            order by c_cnt desc, c.display_name
            limit 40
          ) top_c
        ), '[]'::jsonb),
        'stats', (
          select jsonb_build_object(
            'totalTasks', count(*)::integer,
            'purchasedTasks', count(*) filter (where bt.result_status = 'purchased')::integer,
            'partialTasks', count(*) filter (where bt.result_status = 'partial')::integer,
            'unavailableTasks', count(*) filter (where bt.result_status = 'unavailable')::integer,
            'pendingTasks', count(*) filter (where bt.result_status = 'not_recorded')::integer
          )
          from public.booth_tasks bt
          where (bt.team_id, bt.event_id) = (v_event_row.team_id, v_event_row.id)
            and bt.archived_at is null
            and (private.has_full_event_access(v_event_row.team_id, v_event_row.id, v_actor)
              or private.can_operate_event_day(v_event_row.team_id, v_event_row.id, v_actor,
                coalesce(bt.field_location_day, private.event_booth_day(bt.team_id, bt.event_id, bt.event_booth_id))))
        )
      );
    end if;
  end if;

  return jsonb_build_object(
    'teams', coalesce(v_spaces->'teams', '[]'::jsonb),
    'events', v_events,
    'activeEvent', v_active_event
  );
end;
$$;

revoke all on function
  private.ai_copilot_image_path(uuid, uuid, text),
  private.ai_copilot_attachments_valid(uuid, uuid, jsonb),
  private.can_access_copilot_image(text, boolean, text),
  public.ai_copilot_get_prefs(),
  public.ai_copilot_set_prefs(text),
  public.ai_copilot_list_threads(integer),
  public.ai_copilot_create_thread(text, uuid, uuid),
  public.ai_copilot_delete_thread(uuid),
  public.ai_copilot_list_messages(uuid, integer),
  public.ai_copilot_append_message(uuid, text, text, jsonb, jsonb, jsonb, text),
  public.ai_copilot_update_proposal_status(uuid, text, jsonb),
  public.ai_copilot_read_workspace_summary(uuid, uuid)
  from public, anon, authenticated, service_role;

grant execute on function
  private.can_access_copilot_image(text, boolean, text),
  public.ai_copilot_get_prefs(),
  public.ai_copilot_set_prefs(text),
  public.ai_copilot_list_threads(integer),
  public.ai_copilot_create_thread(text, uuid, uuid),
  public.ai_copilot_delete_thread(uuid),
  public.ai_copilot_list_messages(uuid, integer),
  public.ai_copilot_append_message(uuid, text, text, jsonb, jsonb, jsonb, text),
  public.ai_copilot_update_proposal_status(uuid, text, jsonb),
  public.ai_copilot_read_workspace_summary(uuid, uuid)
  to authenticated;

notify pgrst, 'reload schema';
commit;
