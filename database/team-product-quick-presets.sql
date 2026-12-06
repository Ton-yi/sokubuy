-- Team-level product quick-input presets and customer portal visibility toggle.
-- Preserves existing teams with a default "新作" overwrite preset and keeps
-- anonymous portal access strictly isolated to valid links with the toggle enabled.
begin;

-- ============================================================================
-- 1. Team Product Quick Presets Validation & Tables
-- ============================================================================

-- Matches either <= 6 UTF-8 bytes (up to 2 CJK chars or 6 ASCII chars or small emoji)
-- or a single Emoji grapheme cluster (e.g. VS16 / keycap / flag / skin-tone / ZWJ),
-- with no leading/trailing whitespace and no control characters.
create or replace function private.valid_product_quick_preset_short_label(p_value text)
returns boolean
language sql immutable security invoker set search_path = '' as $$
  select
    p_value is not null
    and char_length(p_value) >= 1
    and p_value = btrim(
      p_value,
      U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'
    )
    and p_value collate "C" !~ U&'[\0001-\001F\007F-\009F]'
    and (
      octet_length(p_value) between 1 and 6
      or (
        octet_length(p_value) <= 32
        and p_value ~ U&'^(?:[0-9#*](?:\FE0F)?\20E3|[\+01F1E6-\+01F1FF]{2}|\+01F3F4[\+0E0020-\+0E007E]{1,14}\+0E007F|[\231A-\231B\23E9-\23F3\23F8-\23FA\25AA-\25AB\25B6\25C0\25FB-\25FE\2600-\27BF\2934-\2935\2B05-\2B07\2B1B-\2B1C\2B50\2B55\3030\303D\3297\3299\+01F000-\+01F1E5\+01F200-\+01F3FA\+01F400-\+01FAFF](?:\FE0F)?[\+01F3FB-\+01F3FF]?(?:\FE0F)?(?:\200D[\231A-\231B\23E9-\23F3\23F8-\23FA\25AA-\25AB\25B6\25C0\25FB-\25FE\2600-\27BF\2934-\2935\2B05-\2B07\2B1B-\2B1C\2B50\2B55\3030\303D\3297\3299\+01F000-\+01F1E5\+01F200-\+01F3FA\+01F400-\+01FAFF](?:\FE0F)?[\+01F3FB-\+01F3FF]?(?:\FE0F)?){0,5})$'
      )
    );
$$;
revoke all on function private.valid_product_quick_preset_short_label(text)
  from public, anon, authenticated, service_role;

create or replace function private.valid_product_quick_preset_fill_text(p_value text)
returns boolean
language sql immutable security invoker set search_path = '' as $$
  select
    p_value is not null
    and char_length(p_value) between 1 and 120
    and length(btrim(
      p_value,
      U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'
    )) > 0
    and p_value collate "C" !~ U&'[\0001-\001F\007F-\009F]';
$$;
revoke all on function private.valid_product_quick_preset_fill_text(text)
  from public, anon, authenticated, service_role;

create table private.team_product_quick_preset_states (
  team_id uuid primary key references public.teams(id) on delete cascade,
  revision integer not null default 1 check (revision >= 1),
  last_operation_id uuid,
  last_payload_hash text,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table private.team_product_quick_preset_states enable row level security;
revoke all on private.team_product_quick_preset_states from public, anon, authenticated, service_role;
create policy deny_clients on private.team_product_quick_preset_states
  for all to anon, authenticated using (false) with check (false);

create table private.team_product_quick_presets (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  sort_order integer not null check (sort_order >= 0),
  short_label text not null check (private.valid_product_quick_preset_short_label(short_label)),
  fill_text text not null check (private.valid_product_quick_preset_fill_text(fill_text)),
  apply_mode text not null check (apply_mode in ('overwrite', 'prefix', 'suffix')),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (team_id, sort_order) deferrable initially deferred
);
create index team_product_quick_presets_team_sort_idx
  on private.team_product_quick_presets (team_id, sort_order, id);

alter table private.team_product_quick_presets enable row level security;
revoke all on private.team_product_quick_presets from public, anon, authenticated, service_role;
create policy deny_clients on private.team_product_quick_presets
  for all to anon, authenticated using (false) with check (false);

-- Seed default "新作" preset for existing teams that have not been customized yet.
insert into private.team_product_quick_presets (team_id, sort_order, short_label, fill_text, apply_mode)
select t.id, 0, '新作', '新作', 'overwrite'
from public.teams t
where not exists (
  select 1 from private.team_product_quick_preset_states s where s.team_id = t.id
)
  and not exists (
  select 1 from private.team_product_quick_presets p where p.team_id = t.id
);

insert into private.team_product_quick_preset_states (team_id, revision)
select t.id, 1
from public.teams t
on conflict (team_id) do nothing;

-- Automatically seed default "新作" preset whenever a new team is created.
create or replace function private.seed_team_product_quick_presets_on_team_insert()
returns trigger
language plpgsql volatile security definer set search_path = '' as $$
begin
  insert into private.team_product_quick_preset_states (team_id, revision, updated_by)
    values (new.id, 1, new.created_by)
    on conflict (team_id) do nothing;
  insert into private.team_product_quick_presets (
    team_id, sort_order, short_label, fill_text, apply_mode, created_by, updated_by
  )
    select new.id, 0, '新作', '新作', 'overwrite', new.created_by, new.created_by
    where not exists (
      select 1 from private.team_product_quick_presets p where p.team_id = new.id
    );
  return new;
end $$;
revoke all on function private.seed_team_product_quick_presets_on_team_insert()
  from public, anon, authenticated, service_role;

drop trigger if exists team_product_quick_presets_seed_on_team_insert on public.teams;
create trigger team_product_quick_presets_seed_on_team_insert
  after insert on public.teams
  for each row execute function private.seed_team_product_quick_presets_on_team_insert();

-- ============================================================================
-- 2. Team Product Quick Presets Permission Helpers & RPCs
-- ============================================================================

create or replace function private.can_read_team_product_quick_presets(
  p_team_id uuid, p_user_id uuid, p_event_id uuid default null
) returns boolean
language sql stable security invoker set search_path = '' as $$
  select
    p_team_id is not null
    and p_user_id is not null
    and (
      exists (
        select 1 from public.team_members m
        where (m.team_id, m.user_id) = (p_team_id, p_user_id)
          and m.status = 'active'
          and m.membership_kind = 'member'
      )
      or (
        p_event_id is not null
        and exists (
          select 1 from public.team_members m
          where (m.team_id, m.user_id) = (p_team_id, p_user_id)
            and m.status = 'active'
        )
        and (
          private.has_full_event_access(p_team_id, p_event_id, p_user_id)
          or private.has_day_event_access(p_team_id, p_event_id, p_user_id)
        )
      )
    );
$$;
revoke all on function private.can_read_team_product_quick_presets(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function private.can_manage_team_product_quick_presets(
  p_team_id uuid, p_user_id uuid
) returns boolean
language sql stable security invoker set search_path = '' as $$
  select
    p_team_id is not null
    and p_user_id is not null
    and exists (
      select 1 from public.team_members m
      where (m.team_id, m.user_id) = (p_team_id, p_user_id)
        and m.status = 'active'
        and m.membership_kind = 'member'
        and m.role in ('owner', 'admin')
    );
$$;
revoke all on function private.can_manage_team_product_quick_presets(uuid, uuid)
  from public, anon, authenticated, service_role;

-- Public projection for both authenticated snapshots and authorized anon customer portals.
-- Strips all internal metadata (teamId, actor IDs, timestamps).
create or replace function private.team_product_quick_presets_public_json(p_team_id uuid)
returns jsonb
language sql stable security invoker set search_path = '' as $$
  select case
    when exists (select 1 from private.team_product_quick_preset_states s where s.team_id = p_team_id)
      or exists (select 1 from private.team_product_quick_presets p where p.team_id = p_team_id)
    then coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'id', p.id,
            'sortOrder', p.sort_order,
            'shortLabel', p.short_label,
            'fillText', p.fill_text,
            'applyMode', p.apply_mode
          )
          order by p.sort_order, p.id
        )
        from private.team_product_quick_presets p
        where p.team_id = p_team_id
      ),
      '[]'::jsonb
    )
    else jsonb_build_array(
      jsonb_build_object(
        'id', '00000000-0000-0000-0000-000000000001',
        'sortOrder', 0,
        'shortLabel', '新作',
        'fillText', '新作',
        'applyMode', 'overwrite'
      )
    )
  end;
$$;
revoke all on function private.team_product_quick_presets_public_json(uuid)
  from public, anon, authenticated, service_role;

create or replace function private.list_team_product_quick_presets(
  p_team_id uuid, p_event_id uuid default null
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_revision integer;
begin
  if p_team_id is null then
    raise exception 'Team ID is required.' using errcode = '22023';
  end if;
  if not private.can_read_team_product_quick_presets(p_team_id, v_actor, p_event_id) then
    raise exception 'Team product quick presets are unavailable.' using errcode = '42501';
  end if;
  select s.revision into v_revision
    from private.team_product_quick_preset_states s
    where s.team_id = p_team_id;
  return jsonb_build_object(
    'teamId', p_team_id,
    'revision', coalesce(v_revision, 0),
    'canManage', private.can_manage_team_product_quick_presets(p_team_id, v_actor),
    'presets', private.team_product_quick_presets_public_json(p_team_id)
  );
end $$;
revoke all on function private.list_team_product_quick_presets(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.list_team_product_quick_presets(uuid, uuid) to authenticated;

create or replace function public.list_team_product_quick_presets(
  p_team_id uuid, p_event_id uuid default null
) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select private.list_team_product_quick_presets(p_team_id, p_event_id);
$$;
revoke all on function public.list_team_product_quick_presets(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.list_team_product_quick_presets(uuid, uuid) to authenticated;

create or replace function private.save_team_product_quick_presets(
  p_team_id uuid, p_operation_id uuid, p_expected_revision integer, p_presets jsonb
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_trim constant text := U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
  v_state private.team_product_quick_preset_states%rowtype;
  v_item jsonb;
  v_idx integer := 0;
  v_id uuid;
  v_short_label text;
  v_fill_text text;
  v_apply_mode text;
  v_canonical jsonb := '[]'::jsonb;
  v_seen_ids uuid[] := array[]::uuid[];
  v_kept_ids uuid[] := array[]::uuid[];
  v_payload_hash text;
  v_new_revision integer;
begin
  if p_team_id is null or p_operation_id is null
    or p_expected_revision is null or p_expected_revision < 0
    or p_presets is null or jsonb_typeof(p_presets) is distinct from 'array'
    or octet_length(p_presets::text) > 65536
    or jsonb_array_length(p_presets) > 30 then
    raise exception 'Invalid product quick presets payload.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('sokubuy.team-product-quick-presets/' || p_team_id::text, 0));
  perform 1 from public.teams t where t.id = p_team_id for key share;
  perform 1 from public.team_members m where (m.team_id, m.user_id) = (p_team_id, v_actor) for share;

  if not private.can_manage_team_product_quick_presets(p_team_id, v_actor) then
    raise exception 'Only team owners and admins can manage product quick presets.' using errcode = '42501';
  end if;

  for v_item in select value from jsonb_array_elements(p_presets) loop
    if jsonb_typeof(v_item) is distinct from 'object'
      or not (v_item ?& array['shortLabel', 'fillText', 'applyMode'])
      or (v_item - array['id', 'shortLabel', 'fillText', 'applyMode']) <> '{}'::jsonb
      or jsonb_typeof(v_item->'shortLabel') is distinct from 'string'
      or jsonb_typeof(v_item->'fillText') is distinct from 'string'
      or jsonb_typeof(v_item->'applyMode') is distinct from 'string' then
      raise exception 'Invalid product quick preset entry.' using errcode = '22023';
    end if;

    v_id := null;
    if v_item ? 'id' and v_item->'id' <> 'null'::jsonb then
      if jsonb_typeof(v_item->'id') is distinct from 'string' then
        raise exception 'Invalid product quick preset ID.' using errcode = '22023';
      end if;
      begin
        v_id := (v_item->>'id')::uuid;
      exception when invalid_text_representation then
        raise exception 'Invalid product quick preset ID.' using errcode = '22023';
      end;
      if v_id = '00000000-0000-0000-0000-000000000001'::uuid then
        v_id := null;
      elsif v_id = any(v_seen_ids) then
        raise exception 'Duplicate product quick preset ID.' using errcode = '22023';
      else
        v_seen_ids := array_append(v_seen_ids, v_id);
      end if;
    end if;

    v_apply_mode := v_item->>'applyMode';
    if v_apply_mode not in ('overwrite', 'prefix', 'suffix') then
      raise exception 'Invalid apply mode for product quick preset.' using errcode = '22023';
    end if;

    v_short_label := btrim(v_item->>'shortLabel', v_trim);
    if not private.valid_product_quick_preset_short_label(v_short_label) then
      raise exception 'Short label must be <= 6 bytes or a single emoji.' using errcode = '22023';
    end if;

    v_fill_text := case
      when v_apply_mode = 'overwrite' then btrim(v_item->>'fillText', v_trim)
      else v_item->>'fillText'
    end;
    if not private.valid_product_quick_preset_fill_text(v_fill_text) then
      raise exception 'Fill text must be 1 to 120 non-control characters.' using errcode = '22023';
    end if;

    v_canonical := v_canonical || jsonb_build_array(jsonb_build_object(
      'id', v_id,
      'sortOrder', v_idx,
      'shortLabel', v_short_label,
      'fillText', v_fill_text,
      'applyMode', v_apply_mode
    ));
    v_idx := v_idx + 1;
  end loop;

  v_payload_hash := encode(
    sha256(convert_to(jsonb_build_array(p_team_id, p_expected_revision, v_canonical)::text, 'UTF8')),
    'hex'
  );

  select * into v_state
    from private.team_product_quick_preset_states s
    where s.team_id = p_team_id
    for update;

  if found and v_state.last_operation_id = p_operation_id then
    if v_state.last_payload_hash is distinct from v_payload_hash then
      raise exception 'This operation identifier has already been used.' using errcode = '23505';
    end if;
    return jsonb_build_object(
      'teamId', p_team_id,
      'revision', v_state.revision,
      'canManage', true,
      'presets', private.team_product_quick_presets_public_json(p_team_id)
    );
  end if;

  if coalesce(v_state.revision, 0) is distinct from p_expected_revision then
    raise exception 'Product quick presets changed. Refresh before saving.' using errcode = '40001';
  end if;

  -- Reject any caller-supplied preset ID that belongs to a different team.
  if cardinality(v_seen_ids) > 0 and exists (
    select 1 from private.team_product_quick_presets p
    where p.id = any(v_seen_ids) and p.team_id <> p_team_id
  ) then
    raise exception 'Invalid product quick preset ID.' using errcode = '22023';
  end if;

  -- Collect IDs that currently belong to this team and are kept in the new list.
  select coalesce(array_agg(p.id), array[]::uuid[]) into v_kept_ids
    from private.team_product_quick_presets p
    where p.team_id = p_team_id and p.id = any(v_seen_ids);

  delete from private.team_product_quick_presets p
    where p.team_id = p_team_id and not (p.id = any(v_kept_ids));

  for v_item in select value from jsonb_array_elements(v_canonical) loop
    v_idx := (v_item->>'sortOrder')::integer;
    v_id := nullif(v_item->>'id', '')::uuid;
    v_short_label := v_item->>'shortLabel';
    v_fill_text := v_item->>'fillText';
    v_apply_mode := v_item->>'applyMode';

    if v_id is not null and v_id = any(v_kept_ids) then
      update private.team_product_quick_presets
        set sort_order = v_idx,
            short_label = v_short_label,
            fill_text = v_fill_text,
            apply_mode = v_apply_mode,
            updated_by = v_actor,
            updated_at = clock_timestamp()
        where id = v_id and team_id = p_team_id;
    else
      insert into private.team_product_quick_presets (
        id, team_id, sort_order, short_label, fill_text, apply_mode, created_by, updated_by
      ) values (
        gen_random_uuid(),
        p_team_id, v_idx, v_short_label, v_fill_text, v_apply_mode, v_actor, v_actor
      );
    end if;
  end loop;

  v_new_revision := coalesce(v_state.revision, 0) + 1;
  insert into private.team_product_quick_preset_states (
    team_id, revision, last_operation_id, last_payload_hash, updated_by, updated_at
  ) values (
    p_team_id, v_new_revision, p_operation_id, v_payload_hash, v_actor, clock_timestamp()
  )
  on conflict (team_id) do update set
    revision = excluded.revision,
    last_operation_id = excluded.last_operation_id,
    last_payload_hash = excluded.last_payload_hash,
    updated_by = excluded.updated_by,
    updated_at = excluded.updated_at;

  return jsonb_build_object(
    'teamId', p_team_id,
    'revision', v_new_revision,
    'canManage', true,
    'presets', private.team_product_quick_presets_public_json(p_team_id)
  );
end $$;
revoke all on function private.save_team_product_quick_presets(uuid, uuid, integer, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function private.save_team_product_quick_presets(uuid, uuid, integer, jsonb) to authenticated;

create or replace function public.save_team_product_quick_presets(
  p_team_id uuid, p_operation_id uuid, p_expected_revision integer, p_presets jsonb
) returns jsonb
language sql volatile security invoker set search_path = '' as $$
  select private.save_team_product_quick_presets(p_team_id, p_operation_id, p_expected_revision, p_presets);
$$;
revoke all on function public.save_team_product_quick_presets(uuid, uuid, integer, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.save_team_product_quick_presets(uuid, uuid, integer, jsonb) to authenticated;

-- ============================================================================
-- 3. Customer Portal Visibility Toggle (`show_product_quick_presets`)
-- ============================================================================

alter table private.customer_portal_event_settings
  add column if not exists show_product_quick_presets boolean not null default true;

alter table private.customer_portal_profiles
  add column if not exists show_product_quick_presets boolean not null default true;

alter table private.customer_portal_links
  add column if not exists show_product_quick_presets boolean not null default true;

alter table private.customer_portal_intake_links
  add column if not exists show_product_quick_presets boolean not null default true;

-- Effective visibility:
--   - When a link has a custom field_policy_override, its own column controls visibility.
--   - When inheriting (field_policy_override is null), it follows the event default
--     unless the link column itself was explicitly set to false.
create or replace function private.customer_portal_effective_show_product_quick_presets(
  l private.customer_portal_links
) returns boolean
language sql stable security invoker set search_path = '' as $$
  select case
    when l.field_policy_override is not null then l.show_product_quick_presets
    else l.show_product_quick_presets and coalesce(
      (
        select s.show_product_quick_presets
        from private.customer_portal_event_settings s
        where (s.team_id, s.event_id) = (l.team_id, l.event_id)
      ),
      true
    )
  end;
$$;
revoke all on function private.customer_portal_effective_show_product_quick_presets(private.customer_portal_links)
  from public, anon, authenticated, service_role;

create or replace function private.customer_portal_intake_effective_show_product_quick_presets(
  i private.customer_portal_intake_links
) returns boolean
language sql stable security invoker set search_path = '' as $$
  select case
    when i.field_policy_override is not null then i.show_product_quick_presets
    else i.show_product_quick_presets and coalesce(
      (
        select s.show_product_quick_presets
        from private.customer_portal_event_settings s
        where (s.team_id, s.event_id) = (i.team_id, i.event_id)
      ),
      true
    )
  end;
$$;
revoke all on function private.customer_portal_intake_effective_show_product_quick_presets(private.customer_portal_intake_links)
  from public, anon, authenticated, service_role;

-- 3A. Event settings & profile JSON projections + writers

create or replace function private.customer_portal_event_settings_json(p_team_id uuid, p_event_id uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'configured', s.event_id is not null,
    'revision', coalesce(s.revision, 0),
    'intakeDefaults', private.customer_portal_intake_defaults(
      s.intake_max_claims, s.intake_max_visits, s.intake_verification_mode,
      s.intake_verification_question, s.intake_verification_secret_ciphertext
    ),
    'defaultAccessMode', coalesce(s.default_access_mode, 'read_only'),
    'defaultExpiryDays', case when s.event_id is null then 30 else s.default_expiry_days end,
    'allowRealtimeImport', coalesce(s.allow_realtime_import, true),
    'cutoffLocked', coalesce(s.cutoff_locked, false),
    'showProductQuickPresets', coalesce(s.show_product_quick_presets, true),
    'defaultChatPermissions', private.customer_portal_active_chat_grants(s.team_id, s.event_id, s.default_chat_permissions),
    'fieldPolicy', coalesce(s.field_policy, private.customer_portal_default_field_policy()),
    'notice', jsonb_build_object(
      'enabled', coalesce(s.notice_enabled, false),
      'title', coalesce(s.notice_title, ''),
      'body', coalesce(s.notice_body, ''),
      'images', coalesce(s.notice_images, '[]'::jsonb),
      'version', coalesce(s.notice_version, 0)
    ),
    'sourceProfileId', s.source_profile_id,
    'sourceProfileName', s.source_profile_name,
    'updatedAt', s.updated_at
  )
  from (values (p_team_id, p_event_id)) target(team_id, event_id)
  left join private.customer_portal_event_settings s using (team_id, event_id);
$$;
revoke all on function private.customer_portal_event_settings_json(uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function private.customer_portal_profile_json(p private.customer_portal_profiles) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'intakeDefaults', private.customer_portal_intake_defaults(
      p.intake_max_claims, p.intake_max_visits, p.intake_verification_mode,
      p.intake_verification_question, p.intake_verification_secret_ciphertext
    ),
    'profileId', p.id,
    'name', p.name,
    'description', p.description,
    'isDefault', p.is_default,
    'accessMode', p.access_mode,
    'defaultExpiryDays', p.default_expiry_days,
    'allowRealtimeImport', p.allow_realtime_import,
    'cutoffLocked', p.cutoff_locked,
    'showProductQuickPresets', p.show_product_quick_presets,
    'defaultChatPermissions', private.customer_portal_active_chat_grants(p.team_id, p.event_id, p.default_chat_permissions),
    'fieldPolicy', p.field_policy,
    'notice', jsonb_build_object(
      'enabled', p.notice_enabled,
      'title', p.notice_title,
      'body', p.notice_body,
      'images', p.notice_images,
      'version', p.notice_version
    ),
    'revision', p.revision,
    'updatedAt', p.updated_at
  );
$$;
revoke all on function private.customer_portal_profile_json(private.customer_portal_profiles)
  from public, anon, authenticated, service_role;

create or replace function private.save_customer_portal_profile(
  p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_profile_id uuid default null,
  p_expected_revision integer default null, p_payload jsonb default '{}'::jsonb
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.customer_portal_manager(p_team_id, p_event_id);
  v_scope text := 'manager:' || v_actor;
  v_hash text := private.customer_portal_payload_hash(
    jsonb_build_array(p_team_id, p_event_id, p_profile_id, p_expected_revision, p_payload)
  );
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
  v_show_quick_presets boolean;
begin
  if p_payload ? 'intakeDefaults' then v_hash := private.customer_portal_digest(v_hash); end if;
  v_result := private.customer_portal_replay(v_scope, p_operation_id, 'profile_saved', v_hash);
  if v_result ? 'cipher' then return private.customer_portal_decrypt_text(decode(v_result->>'cipher', 'hex'))::jsonb; end if;
  if v_result is not null then return v_result; end if;

  if (p_profile_id is null and p_expected_revision is not null)
    or (p_profile_id is not null and coalesce(p_expected_revision, 0) < 1)
    or jsonb_typeof(p_payload) is distinct from 'object'
    or p_payload - array[
      'name', 'description', 'isDefault', 'accessMode', 'defaultExpiryDays',
      'fieldPolicy', 'notice', 'allowRealtimeImport', 'cutoffLocked',
      'showProductQuickPresets', 'defaultChatPermissions', 'intakeDefaults'
    ] <> '{}'::jsonb
    or not (p_payload ?& array['name', 'fieldPolicy', 'notice'])
    or (p_payload ? 'isDefault' and jsonb_typeof(p_payload->'isDefault') is distinct from 'boolean')
    or (p_payload ? 'accessMode' and (p_payload->>'accessMode' in ('read_only', 'editable')) is not true)
    or (p_payload ? 'allowRealtimeImport' and jsonb_typeof(p_payload->'allowRealtimeImport') is distinct from 'boolean')
    or (p_payload ? 'cutoffLocked' and jsonb_typeof(p_payload->'cutoffLocked') is distinct from 'boolean')
    or (p_payload ? 'showProductQuickPresets' and jsonb_typeof(p_payload->'showProductQuickPresets') is distinct from 'boolean')
    or not private.customer_portal_valid_field_policy(p_payload->'fieldPolicy') then
    raise exception 'Invalid portal profile.' using errcode = '22023';
  end if;
  select t.name, t.description into strict v_name, v_description
    from private.customer_portal_parse_profile_text(p_payload->'name', p_payload->'description') t;
  v_is_default := coalesce((p_payload->>'isDefault')::boolean, false);
  if p_payload->'defaultExpiryDays' <> 'null'::jsonb then
    v_expiry := private.field_integer(p_payload->'defaultExpiryDays', 1, 365);
  end if;
  select * into strict v_notice from private.customer_portal_parse_notice(p_payload->'notice', p_team_id, p_event_id, v_actor);

  if p_profile_id is null then
    if (select count(*) from private.customer_portal_profiles where (team_id, event_id) = (p_team_id, p_event_id) and archived_at is null) >= 30 then
      raise exception 'An event can have at most 30 active portal profiles.' using errcode = '23514';
    end if;
  else
    select * into v_profile from private.customer_portal_profiles
      where (team_id, event_id, id) = (p_team_id, p_event_id, p_profile_id) and archived_at is null for update;
    if not found then raise exception 'This portal profile is unavailable.' using errcode = '42501'; end if;
    if v_profile.revision is distinct from p_expected_revision then
      raise exception 'This portal profile changed. Refresh before saving.' using errcode = '40001';
    end if;
  end if;
  if exists (select from private.customer_portal_profiles where (team_id, event_id) = (p_team_id, p_event_id) and archived_at is null
    and id is distinct from p_profile_id and lower(btrim(name)) = lower(v_name)) then
    raise exception 'A portal profile with this name already exists.' using errcode = '23505';
  end if;
  if v_is_default then
    update private.customer_portal_profiles set is_default = false, revision = revision + 1, updated_by = v_actor, updated_at = clock_timestamp()
      where (team_id, event_id) = (p_team_id, p_event_id) and archived_at is null and is_default and id is distinct from p_profile_id;
  end if;
  v_grants := case when p_payload ? 'defaultChatPermissions' then
    private.customer_portal_parse_chat_permissions(p_team_id, p_event_id, p_payload->'defaultChatPermissions')
    else coalesce(v_profile.default_chat_permissions, '[]'::jsonb) end;
  v_allow_realtime := case when p_payload ? 'allowRealtimeImport'
    then (p_payload->>'allowRealtimeImport')::boolean else coalesce(v_profile.allow_realtime_import, true) end;
  v_cutoff_locked := case when p_payload ? 'cutoffLocked'
    then (p_payload->>'cutoffLocked')::boolean else coalesce(v_profile.cutoff_locked, false) end;
  v_show_quick_presets := case when p_payload ? 'showProductQuickPresets'
    then (p_payload->>'showProductQuickPresets')::boolean else coalesce(v_profile.show_product_quick_presets, true) end;
  if p_profile_id is null then
    insert into private.customer_portal_profiles(
      team_id, event_id, name, description, is_default, access_mode, default_expiry_days,
      allow_realtime_import, cutoff_locked, show_product_quick_presets, default_chat_permissions,
      field_policy, notice_enabled, notice_title, notice_body, notice_images, notice_version, created_by, updated_by
    )
    values(
      p_team_id, p_event_id, v_name, v_description, v_is_default, coalesce(p_payload->>'accessMode', 'editable'), v_expiry,
      v_allow_realtime, v_cutoff_locked, v_show_quick_presets, v_grants,
      p_payload->'fieldPolicy', v_notice.enabled, v_notice.title, v_notice.body, v_notice.images, v_notice.enabled::integer, v_actor, v_actor
    )
    returning * into v_profile;
  else
    update private.customer_portal_profiles set
      name = v_name,
      description = v_description,
      is_default = v_is_default,
      access_mode = coalesce(p_payload->>'accessMode', 'editable'),
      default_expiry_days = v_expiry,
      allow_realtime_import = v_allow_realtime,
      default_chat_permissions = v_grants,
      cutoff_locked = v_cutoff_locked,
      show_product_quick_presets = v_show_quick_presets,
      field_policy = p_payload->'fieldPolicy',
      notice_version = notice_version + case when v_notice.enabled and (not notice_enabled or notice_version = 0
        or (notice_title, notice_body, notice_images) is distinct from (v_notice.title, v_notice.body, v_notice.images)) then 1 else 0 end,
      notice_enabled = v_notice.enabled,
      notice_title = v_notice.title,
      notice_body = v_notice.body,
      notice_images = v_notice.images,
      revision = revision + 1,
      updated_by = v_actor,
      updated_at = clock_timestamp()
    where (team_id, event_id, id) = (p_team_id, p_event_id, p_profile_id)
    returning * into v_profile;
  end if;
  if p_payload ? 'intakeDefaults' then
    update private.customer_portal_profiles s set
      intake_max_claims = d.max_claims,
      intake_max_visits = d.max_visits,
      intake_verification_mode = d.verification_mode,
      intake_verification_question = d.verification_question,
      intake_verification_secret_ciphertext = d.secret
    from private.customer_portal_parse_intake_defaults(p_payload->'intakeDefaults') d
    where (s.team_id, s.event_id) = (p_team_id, p_event_id) and s.id = v_profile.id
    returning s.* into v_profile;
  end if;
  v_result := jsonb_build_object('profile', private.customer_portal_profile_json(v_profile));
  insert into private.customer_portal_receipts(scope_key, operation_id, command_type, payload_hash, response)
    values(v_scope, p_operation_id, 'profile_saved', v_hash,
      jsonb_build_object('cipher', encode(private.customer_portal_encrypt_text(v_result::text), 'hex')));
  return v_result;
end $$;
revoke all on function private.save_customer_portal_profile(uuid, uuid, uuid, uuid, integer, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function private.save_customer_portal_profile(uuid, uuid, uuid, uuid, integer, jsonb) to authenticated;

create or replace function private.update_customer_portal_event_settings(
  p_team_id uuid, p_event_id uuid, p_operation_id uuid,
  p_expected_revision integer, p_settings jsonb
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.customer_portal_manager(p_team_id, p_event_id);
  v_scope text := 'manager:' || v_actor;
  v_hash text := private.customer_portal_payload_hash(
    jsonb_build_array(p_team_id, p_event_id, p_expected_revision, p_settings)
  );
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
  v_show_quick_presets boolean;
begin
  if p_settings ? 'intakeDefaults' then v_hash := private.customer_portal_digest(v_hash); end if;
  v_result := private.customer_portal_replay(v_scope, p_operation_id, 'event_settings_updated', v_hash);
  if v_result ? 'cipher' then return private.customer_portal_decrypt_text(decode(v_result->>'cipher', 'hex'))::jsonb; end if;
  if v_result is not null then return v_result; end if;

  if p_expected_revision is null or p_expected_revision < 0 or jsonb_typeof(p_settings) is distinct from 'object'
    or p_settings - array[
      'defaultAccessMode', 'defaultExpiryDays', 'fieldPolicy', 'notice', 'sourceProfileId',
      'allowRealtimeImport', 'cutoffLocked', 'showProductQuickPresets', 'defaultChatPermissions', 'intakeDefaults'
    ] <> '{}'::jsonb
    or not (p_settings ?& array['defaultAccessMode', 'fieldPolicy', 'notice'])
    or (p_settings->>'defaultAccessMode' in ('read_only', 'editable')) is not true
    or (p_settings ? 'allowRealtimeImport' and jsonb_typeof(p_settings->'allowRealtimeImport') is distinct from 'boolean')
    or (p_settings ? 'cutoffLocked' and jsonb_typeof(p_settings->'cutoffLocked') is distinct from 'boolean')
    or (p_settings ? 'showProductQuickPresets' and jsonb_typeof(p_settings->'showProductQuickPresets') is distinct from 'boolean')
    or not private.customer_portal_valid_field_policy(p_settings->'fieldPolicy') then
    raise exception 'Invalid portal event settings.' using errcode = '22023';
  end if;
  perform private.customer_portal_check_event_priorities(p_team_id, p_event_id, p_settings->'fieldPolicy');
  if p_settings->'defaultExpiryDays' <> 'null'::jsonb then
    v_expiry := private.field_integer(p_settings->'defaultExpiryDays', 1, 365);
  end if;
  select * into strict v_notice from private.customer_portal_parse_notice(p_settings->'notice', p_team_id, p_event_id, v_actor);
  if p_settings ? 'sourceProfileId' and p_settings->'sourceProfileId' <> 'null'::jsonb then
    v_profile_id := private.customer_portal_uuid(p_settings->'sourceProfileId');
  end if;

  select * into v_existing from private.customer_portal_event_settings
    where (team_id, event_id) = (p_team_id, p_event_id) for update;
  if not (p_settings ? 'sourceProfileId') then
    v_profile_id := v_existing.source_profile_id;
    v_profile_name := v_existing.source_profile_name;
  elsif p_settings->'sourceProfileId' = 'null'::jsonb then
    v_profile_id := null;
    v_profile_name := null;
  else
    if v_existing.event_id is not null and v_existing.source_profile_id is not distinct from v_profile_id then
      v_profile_name := v_existing.source_profile_name;
    else
      select name into v_profile_name from private.customer_portal_profiles
        where (team_id, event_id, id) = (p_team_id, p_event_id, v_profile_id) and archived_at is null for key share;
      if not found then raise exception 'This portal profile is unavailable.' using errcode = '42501'; end if;
    end if;
  end if;
  if coalesce(v_existing.revision, 0) is distinct from p_expected_revision then
    raise exception 'Portal event settings changed. Refresh before saving.' using errcode = '40001';
  end if;
  v_grants := case when p_settings ? 'defaultChatPermissions' then
    private.customer_portal_parse_chat_permissions(p_team_id, p_event_id, p_settings->'defaultChatPermissions')
    else coalesce(v_existing.default_chat_permissions, '[]'::jsonb) end;
  v_allow_realtime := case when p_settings ? 'allowRealtimeImport'
    then (p_settings->>'allowRealtimeImport')::boolean else coalesce(v_existing.allow_realtime_import, true) end;
  v_cutoff_locked := case when p_settings ? 'cutoffLocked'
    then (p_settings->>'cutoffLocked')::boolean else coalesce(v_existing.cutoff_locked, false) end;
  v_show_quick_presets := case when p_settings ? 'showProductQuickPresets'
    then (p_settings->>'showProductQuickPresets')::boolean else coalesce(v_existing.show_product_quick_presets, true) end;
  v_notice_version := coalesce(v_existing.notice_version, 0);
  if v_notice.enabled and (v_existing.notice_enabled is distinct from true or v_notice_version = 0
    or (v_existing.notice_title, v_existing.notice_body, v_existing.notice_images) is distinct from (v_notice.title, v_notice.body, v_notice.images)) then
    v_notice_version := v_notice_version + 1;
  end if;
  insert into private.customer_portal_event_settings(
    team_id, event_id, default_access_mode, default_expiry_days,
    allow_realtime_import, cutoff_locked, show_product_quick_presets, default_chat_permissions, field_policy,
    notice_enabled, notice_title, notice_body, notice_images, notice_version,
    source_profile_id, source_profile_name, revision, updated_by, updated_at
  )
  values(
    p_team_id, p_event_id, p_settings->>'defaultAccessMode', v_expiry,
    v_allow_realtime, v_cutoff_locked, v_show_quick_presets, v_grants, p_settings->'fieldPolicy',
    v_notice.enabled, v_notice.title, v_notice.body, v_notice.images, v_notice_version,
    v_profile_id, v_profile_name, p_expected_revision + 1, v_actor, clock_timestamp()
  )
  on conflict (team_id, event_id) do update set
    default_access_mode = excluded.default_access_mode,
    default_expiry_days = excluded.default_expiry_days,
    allow_realtime_import = excluded.allow_realtime_import,
    default_chat_permissions = excluded.default_chat_permissions,
    cutoff_locked = excluded.cutoff_locked,
    show_product_quick_presets = excluded.show_product_quick_presets,
    field_policy = excluded.field_policy,
    notice_enabled = excluded.notice_enabled,
    notice_title = excluded.notice_title,
    notice_body = excluded.notice_body,
    notice_images = excluded.notice_images,
    notice_version = excluded.notice_version,
    source_profile_id = excluded.source_profile_id,
    source_profile_name = excluded.source_profile_name,
    revision = excluded.revision,
    updated_by = excluded.updated_by,
    updated_at = excluded.updated_at;
  if p_settings ? 'intakeDefaults' then
    update private.customer_portal_event_settings s set
      intake_max_claims = d.max_claims,
      intake_max_visits = d.max_visits,
      intake_verification_mode = d.verification_mode,
      intake_verification_question = d.verification_question,
      intake_verification_secret_ciphertext = d.secret
    from private.customer_portal_parse_intake_defaults(p_settings->'intakeDefaults') d
    where (s.team_id, s.event_id) = (p_team_id, p_event_id);
  end if;
  v_result := jsonb_build_object('eventSettings', private.customer_portal_event_settings_json(p_team_id, p_event_id));
  insert into private.customer_portal_receipts(scope_key, operation_id, command_type, payload_hash, response)
    values(v_scope, p_operation_id, 'event_settings_updated', v_hash,
      jsonb_build_object('cipher', encode(private.customer_portal_encrypt_text(v_result::text), 'hex')));
  return v_result;
end $$;
revoke all on function private.update_customer_portal_event_settings(uuid, uuid, uuid, integer, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function private.update_customer_portal_event_settings(uuid, uuid, uuid, integer, jsonb) to authenticated;

-- 3B. Customer Portal Link Summary & Create / Update / Revoke RPCs

create or replace function private.customer_portal_link_summary(
  l private.customer_portal_links, p_include_token boolean default false
) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'linkId', l.id,
    'customerId', l.customer_id,
    'customerName', identity->>'displayName',
    'customerIdentity', identity,
    'sourceIntakeId', l.source_intake_id,
    'sourceIntakeLabel', (select label from private.customer_portal_intake_links where id = l.source_intake_id),
    'hasRecoveryPin', l.recovery_pin_hash is not null,
    'recoveryPinLocked', l.recovery_pin_locked_at is not null,
    'accessMode', l.access_mode,
    'status', case when l.revoked_at is not null then 'revoked' when l.expires_at <= clock_timestamp() then 'expired' else 'active' end,
    'token', case when p_include_token and l.revoked_at is null and l.token_ciphertext is not null
                  then private.customer_portal_decrypt(l.token_ciphertext) else null end,
    'tokenHint', l.token_hint,
    'expiresAt', l.expires_at,
    'revokedAt', l.revoked_at,
    'createdAt', l.created_at,
    'updatedAt', l.updated_at,
    'lastAccessedAt', l.last_accessed_at,
    'lastEditedAt', l.last_edited_at,
    'revision', l.revision,
    'allowRealtimeImportOverride', l.allow_realtime_import_override,
    'effectiveAllowRealtimeImport', private.customer_portal_effective_allow_realtime_import(l),
    'cutoffLocked', l.cutoff_locked,
    'effectiveCutoffLocked', private.customer_portal_effective_cutoff_locked(l),
    'showProductQuickPresets', l.show_product_quick_presets,
    'effectiveShowProductQuickPresets', private.customer_portal_effective_show_product_quick_presets(l),
    'chatPermissionsOverride', l.chat_permissions_override,
    'chatPermissions', coalesce((
      select jsonb_agg(jsonb_build_object('roomId', cp.room_id, 'permission', cp.permission) order by cp.room_id)
      from private.customer_portal_effective_chat_permissions(l) cp
    ), '[]'::jsonb),
    'fieldPolicyOverride', l.field_policy_override,
    'effectiveFieldPolicy', private.customer_portal_effective_field_policy(l),
    'noticeOverride', case when l.notice_override_enabled is not null then jsonb_build_object(
      'enabled', l.notice_override_enabled,
      'title', l.notice_override_title,
      'body', l.notice_override_body,
      'images', l.notice_override_images,
      'version', l.notice_override_version
    ) end,
    'effectiveNotice', private.customer_portal_effective_notice(l)
  )
  from private.event_customer_identity_json(l.team_id, l.event_id, l.customer_id) identity;
$$;
revoke all on function private.customer_portal_link_summary(private.customer_portal_links, boolean)
  from public, anon, authenticated, service_role;

drop function public.create_customer_portal_link(
  uuid, uuid, uuid, uuid, text, text, timestamptz, boolean, uuid, integer,
  jsonb, jsonb, text, boolean, boolean, text, jsonb, text, text
);
drop function private.create_customer_portal_link(
  uuid, uuid, uuid, uuid, text, text, timestamptz, boolean, uuid, integer,
  jsonb, jsonb, text, boolean, boolean, text, jsonb, text, text
);
drop function public.update_customer_portal_link(
  uuid, uuid, uuid, uuid, integer, text, timestamptz, text, jsonb, text, jsonb,
  text, boolean, boolean, text, jsonb
);
drop function private.update_customer_portal_link(
  uuid, uuid, uuid, uuid, integer, text, timestamptz, text, jsonb, text, jsonb,
  text, boolean, boolean, text, jsonb
);
drop function public.revoke_customer_portal_link(uuid, uuid, uuid, uuid, integer);
drop function private.revoke_customer_portal_link(uuid, uuid, uuid, uuid, integer);
drop function private.customer_portal_change_link(
  uuid, uuid, uuid, uuid, integer, text, text, timestamptz, text, jsonb, text, jsonb,
  text, boolean, boolean, text, jsonb
);

create function private.create_customer_portal_link(
  p_team_id uuid, p_event_id uuid, p_operation_id uuid,
  p_customer_id uuid default null, p_customer_name text default null, p_access_mode text default 'read_only',
  p_expires_at timestamptz default null, p_rotate boolean default false,
  p_expected_link_id uuid default null, p_expected_revision integer default null,
  p_field_policy_override jsonb default null, p_notice_override jsonb default null,
  p_realtime_mode text default 'keep', p_allow_realtime_import_override boolean default null,
  p_cutoff_locked boolean default null, p_chat_permissions_mode text default 'keep', p_chat_permissions jsonb default null,
  p_policy_mode text default null, p_notice_mode text default null,
  p_show_product_quick_presets boolean default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.customer_portal_manager(p_team_id, p_event_id);
  v_scope text := 'manager:' || v_actor;
  v_name text := nullif(private.task_entry_customer_name(p_customer_name), '');
  v_duplicate_name constant text := 'A customer with this name already exists. Select the customer from the list.';
  v_team_member boolean;
  v_hash text := private.customer_portal_payload_hash(
    jsonb_build_array(
      p_team_id, p_event_id, p_customer_id, p_customer_name,
      p_access_mode, p_expires_at at time zone 'UTC', p_rotate, p_expected_link_id, p_expected_revision
    )
    || case when p_field_policy_override is null and p_notice_override is null then '[]'::jsonb
      else jsonb_build_array(p_field_policy_override, p_notice_override) end
    || case when p_realtime_mode = 'keep' and p_allow_realtime_import_override is null and p_cutoff_locked is null
      and p_chat_permissions_mode = 'keep' and p_chat_permissions is null then '[]'::jsonb
      else jsonb_build_array(p_realtime_mode, p_allow_realtime_import_override, p_cutoff_locked, p_chat_permissions_mode, p_chat_permissions) end
    || case when coalesce(p_policy_mode, 'keep') = 'keep' and coalesce(p_notice_mode, 'keep') = 'keep' then '[]'::jsonb
      else jsonb_build_array(coalesce(p_policy_mode, 'keep'), coalesce(p_notice_mode, 'keep')) end
    || case when p_show_product_quick_presets is null then '[]'::jsonb
      else jsonb_build_array('showProductQuickPresets', p_show_product_quick_presets) end
  );
  v_result jsonb;
  v_receipt jsonb;
  v_customer uuid := p_customer_id;
  v_source_system text;
  v_existing private.customer_portal_links;
  v_grants jsonb;
  v_policy_override jsonb;
  v_show_quick_presets boolean;
  v_notice record;
  v_token text;
  v_link private.customer_portal_links;
begin
  v_result := private.customer_portal_replay(v_scope, p_operation_id, 'link_created', v_hash);
  if v_result is not null then
    select * into v_link from private.customer_portal_links
      where (team_id, event_id, id) = (p_team_id, p_event_id, (v_result #>> '{link,linkId}')::uuid);
    return jsonb_set(v_result, '{link,token}', case when found and v_link.revoked_at is null and v_link.token_ciphertext is not null
      then to_jsonb(private.customer_portal_decrypt(v_link.token_ciphertext)) else 'null'::jsonb end);
  end if;
  if (p_realtime_mode in ('keep', 'inherit', 'custom')) is not true
    or (p_realtime_mode = 'custom') <> (p_allow_realtime_import_override is not null)
    or (p_chat_permissions_mode in ('keep', 'inherit', 'custom')) is not true
    or (p_chat_permissions_mode = 'custom') <> (p_chat_permissions is not null) then
    raise exception 'Invalid override mode or value.' using errcode = '22023';
  end if;
  if p_chat_permissions_mode = 'custom' then
    v_grants := private.customer_portal_parse_chat_permissions(p_team_id, p_event_id, p_chat_permissions);
  end if;
  if coalesce(p_policy_mode, 'keep') not in ('keep', 'inherit', 'custom') or coalesce(p_notice_mode, 'keep') not in ('keep', 'inherit', 'custom')
    or (p_policy_mode = 'custom' and p_field_policy_override is null) or (p_policy_mode = 'inherit' and p_field_policy_override is not null)
    or (p_notice_mode = 'custom' and p_notice_override is null) or (p_notice_mode = 'inherit' and p_notice_override is not null) then
    raise exception 'Invalid policy or notice override mode or value.' using errcode = '22023';
  end if;
  if p_field_policy_override is not null and not private.customer_portal_valid_field_policy(p_field_policy_override) then
    raise exception 'Invalid field policy override.' using errcode = '22023';
  end if;
  perform private.customer_portal_check_event_priorities(p_team_id, p_event_id, p_field_policy_override);
  if p_notice_override is not null then
    select * into strict v_notice from private.customer_portal_parse_notice(p_notice_override, p_team_id, p_event_id, v_actor);
  end if;
  perform private.customer_portal_settings(p_access_mode, p_expires_at);
  if (p_customer_id is null) = (v_name is null) or p_rotate is null then
    raise exception 'Choose one customer or enter one name.' using errcode = '22023';
  end if;
  if p_rotate and (p_expected_link_id is null or p_expected_revision is null or p_expected_revision <= 0) then
    raise exception 'Choose the current link and revision before rotating.' using errcode = '22023';
  elsif not p_rotate and (p_expected_link_id is not null or p_expected_revision is not null) then
    raise exception 'Link expectations apply only to rotation.' using errcode = '22023';
  end if;
  v_team_member := exists(select from public.team_members tm where (tm.team_id, tm.user_id) = (p_team_id, v_actor)
    and tm.membership_kind = 'member' and tm.status = 'active');
  if p_customer_id is null then
    v_name := nullif(private.task_entry_customer_name(private.demand_text(to_jsonb(p_customer_name), 1, 200, 'customer name')), '');
  end if;
  if not v_team_member then
    with event_customers as (
      select q.customer_id from public.booth_tasks t join private.task_booth_effective_requests q
        on (q.team_id, q.event_id, q.id) = (t.team_id, t.event_id, t.source_request_id)
      where (t.team_id, t.event_id) = (p_team_id, p_event_id) and t.archived_at is null
      union
      select l.customer_id from private.customer_portal_links l where (l.team_id, l.event_id) = (p_team_id, p_event_id)
    )
    select c.id, c.source_system into v_customer, v_source_system
    from event_customers ec join private.demand_customers c on (c.team_id, c.id) = (p_team_id, ec.customer_id)
    where c.id = p_customer_id or (p_customer_id is null and not private.customer_portal_is_temporary_customer(p_team_id, c.id, c.source_system)
      and private.customer_portal_name_for_match(c.display_name) = private.customer_portal_name_for_match(v_name))
    limit 1;
    if p_customer_id is null then
      if found then raise exception using errcode = '23505', message = v_duplicate_name; end if;
      raise exception 'Only team members can create new customer records.' using errcode = '42501';
    elsif not found then
      raise exception 'This customer is unavailable.' using errcode = '42501';
    end if;
  elsif p_customer_id is null then
    if exists(select from private.demand_customers c where c.team_id = p_team_id
      and private.customer_portal_name_for_match(c.display_name) = private.customer_portal_name_for_match(v_name)
      and not private.customer_portal_is_temporary_customer(p_team_id, c.id, c.source_system)) then
      raise exception using errcode = '23505', message = v_duplicate_name;
    end if;
    insert into private.demand_customers(team_id, source_system, customer_ref, display_name)
      values(p_team_id, 'stallrun.task-entry', encode(sha256(convert_to(v_name, 'UTF8')), 'hex'), v_name)
      on conflict (team_id, source_system, customer_ref) do nothing returning id into v_customer;
    if v_customer is null then raise exception using errcode = '23505', message = v_duplicate_name; end if;
  else
    select c.source_system into v_source_system from private.demand_customers c
      where (c.team_id, c.id) = (p_team_id, p_customer_id);
    if not found then raise exception 'This customer is unavailable.' using errcode = '42501'; end if;
  end if;
  if private.customer_portal_is_temporary_customer(p_team_id, v_customer, v_source_system) then
    raise exception 'Temporary field additions cannot use share links.' using errcode = '22023';
  end if;
  select * into v_existing from private.customer_portal_links where (team_id, event_id, customer_id) = (p_team_id, p_event_id, v_customer)
    and revoked_at is null for update;
  if p_rotate then
    if not found or (v_existing.id, v_existing.revision) is distinct from (p_expected_link_id, p_expected_revision) then
      raise exception 'The share link changed. Refresh before rotating.' using errcode = '40001';
    end if;
    if p_notice_override is null and p_notice_mode is distinct from 'inherit' then
      perform private.customer_portal_check_image_access(v_existing.notice_override_images, p_team_id, p_event_id, v_actor);
    end if;
    update private.customer_portal_links set revoked_at = clock_timestamp(), revoked_by = v_actor, token_ciphertext = null,
      updated_at = clock_timestamp(), updated_by = v_actor, revision = revision + 1 where id = v_existing.id;
  elsif found then
    raise exception 'A link already exists for this customer.' using errcode = '23505';
  end if;
  v_policy_override := coalesce(p_field_policy_override, case when p_rotate and p_policy_mode is distinct from 'inherit' then v_existing.field_policy_override end);
  v_show_quick_presets := case
    when p_show_product_quick_presets is not null then p_show_product_quick_presets
    when v_policy_override is null then true
    when p_rotate and v_existing.field_policy_override is not null then coalesce(v_existing.show_product_quick_presets, true)
    else coalesce((
      select s.show_product_quick_presets
      from private.customer_portal_event_settings s
      where (s.team_id, s.event_id) = (p_team_id, p_event_id)
    ), true)
  end;
  if p_notice_override is not null then
    if v_notice.enabled and (v_existing.notice_override_enabled is distinct from true or coalesce(v_existing.notice_override_version, 0) = 0
      or (v_existing.notice_override_title, v_existing.notice_override_body, v_existing.notice_override_images)
        is distinct from (v_notice.title, v_notice.body, v_notice.images)) then
      v_existing.notice_override_version := coalesce(v_existing.notice_override_version, 0) + 1;
    end if;
    v_existing.notice_override_enabled := v_notice.enabled;
    v_existing.notice_override_title := v_notice.title;
    v_existing.notice_override_body := v_notice.body;
    v_existing.notice_override_images := v_notice.images;
  elsif p_notice_mode = 'inherit' then
    v_existing.notice_override_enabled := null;
    v_existing.notice_override_title := null;
    v_existing.notice_override_body := null;
    v_existing.notice_override_images := null;
  end if;
  v_token := private.customer_portal_random();
  insert into private.customer_portal_links(
    team_id, event_id, customer_id, access_mode, expires_at, token_hash, token_hint,
    token_ciphertext, source_intake_id, created_by, updated_by, field_policy_override,
    notice_override_enabled, notice_override_title, notice_override_body, notice_override_images, notice_override_version,
    allow_realtime_import_override, cutoff_locked, show_product_quick_presets, chat_permissions_override
  )
  values(
    p_team_id, p_event_id, v_customer, p_access_mode, p_expires_at, private.customer_portal_digest(v_token), right(v_token, 4),
    private.customer_portal_encrypt(v_token), case when p_rotate then v_existing.source_intake_id end, v_actor, v_actor, v_policy_override,
    v_existing.notice_override_enabled, v_existing.notice_override_title, v_existing.notice_override_body, v_existing.notice_override_images, coalesce(v_existing.notice_override_version, 0),
    case when p_realtime_mode = 'custom' then p_allow_realtime_import_override
      when p_rotate and p_realtime_mode = 'keep' then v_existing.allow_realtime_import_override end,
    coalesce(p_cutoff_locked, case when p_rotate then v_existing.cutoff_locked end, false),
    v_show_quick_presets,
    p_chat_permissions_mode = 'custom' or (p_rotate and p_chat_permissions_mode = 'keep' and v_existing.chat_permissions_override)
  )
  returning * into v_link;
  if p_chat_permissions_mode = 'custom' then
    insert into private.customer_portal_chat_permissions(team_id, event_id, link_id, room_id, permission, updated_by)
    select v_link.team_id, v_link.event_id, v_link.id, g."roomId", g.permission, v_actor
      from jsonb_to_recordset(v_grants) g("roomId" uuid, permission text);
  elsif p_rotate and v_link.chat_permissions_override then
    insert into private.customer_portal_chat_permissions(team_id, event_id, link_id, room_id, permission, updated_by)
    select v_link.team_id, v_link.event_id, v_link.id, g.room_id, g.permission, v_actor
      from private.customer_portal_effective_chat_permissions(v_existing) g;
  end if;
  perform private.customer_portal_audit(v_link, case when p_rotate then 'link_rotated' else 'link_created' end, v_actor,
    jsonb_strip_nulls(jsonb_build_object('replacedLinkId', v_existing.id, 'accessMode', p_access_mode, 'expiresAt', p_expires_at)));
  v_receipt := jsonb_build_object('link', private.customer_portal_link_summary(v_link, false), 'token', null, 'duplicate', true);
  insert into private.customer_portal_receipts(scope_key, operation_id, command_type, payload_hash, response)
    values(v_scope, p_operation_id, 'link_created', v_hash, v_receipt);
  return jsonb_build_object('link', private.customer_portal_link_summary(v_link, true), 'token', v_token, 'duplicate', false);
end $$;
revoke all on function private.create_customer_portal_link(
  uuid, uuid, uuid, uuid, text, text, timestamptz, boolean, uuid, integer,
  jsonb, jsonb, text, boolean, boolean, text, jsonb, text, text, boolean
) from public, anon, authenticated, service_role;
grant execute on function private.create_customer_portal_link(
  uuid, uuid, uuid, uuid, text, text, timestamptz, boolean, uuid, integer,
  jsonb, jsonb, text, boolean, boolean, text, jsonb, text, text, boolean
) to authenticated;

create function public.create_customer_portal_link(
  p_team_id uuid, p_event_id uuid, p_operation_id uuid,
  p_customer_id uuid default null, p_customer_name text default null, p_access_mode text default 'read_only',
  p_expires_at timestamptz default null, p_rotate boolean default false,
  p_expected_link_id uuid default null, p_expected_revision integer default null,
  p_field_policy_override jsonb default null, p_notice_override jsonb default null,
  p_realtime_mode text default 'keep', p_allow_realtime_import_override boolean default null,
  p_cutoff_locked boolean default null, p_chat_permissions_mode text default 'keep', p_chat_permissions jsonb default null,
  p_policy_mode text default null, p_notice_mode text default null,
  p_show_product_quick_presets boolean default null
) returns jsonb
language sql volatile security invoker set search_path = '' as $$
  select private.create_customer_portal_link(
    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20
  );
$$;
revoke all on function public.create_customer_portal_link(
  uuid, uuid, uuid, uuid, text, text, timestamptz, boolean, uuid, integer,
  jsonb, jsonb, text, boolean, boolean, text, jsonb, text, text, boolean
) from public, anon, authenticated, service_role;
grant execute on function public.create_customer_portal_link(
  uuid, uuid, uuid, uuid, text, text, timestamptz, boolean, uuid, integer,
  jsonb, jsonb, text, boolean, boolean, text, jsonb, text, text, boolean
) to authenticated;

create function private.customer_portal_change_link(
  p_team uuid, p_event uuid, p_op uuid, p_id uuid, p_version integer,
  p_kind text, p_mode text, p_expires timestamptz,
  p_policy_mode text default 'keep', p_field_policy_override jsonb default null,
  p_notice_mode text default 'keep', p_notice_override jsonb default null,
  p_realtime_mode text default 'keep', p_allow_realtime_import_override boolean default null,
  p_cutoff_locked boolean default null, p_chat_permissions_mode text default 'keep', p_chat_permissions jsonb default null,
  p_show_product_quick_presets boolean default null
) returns jsonb
language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_actor uuid := private.customer_portal_manager(p_team, p_event);
  v_scope text := 'manager:' || v_actor;
  v_hash text := private.customer_portal_payload_hash(
    jsonb_build_array(p_team, p_event, p_id, p_version, p_mode, p_expires at time zone 'UTC')
    || case when p_policy_mode = 'keep' and p_notice_mode = 'keep' and p_field_policy_override is null and p_notice_override is null
      then '[]'::jsonb else jsonb_build_array(p_policy_mode, p_field_policy_override, p_notice_mode, p_notice_override) end
    || case when p_realtime_mode = 'keep' and p_allow_realtime_import_override is null and p_cutoff_locked is null
      and p_chat_permissions_mode = 'keep' and p_chat_permissions is null then '[]'::jsonb
      else jsonb_build_array(p_realtime_mode, p_allow_realtime_import_override, p_cutoff_locked, p_chat_permissions_mode, p_chat_permissions) end
    || case when p_show_product_quick_presets is null then '[]'::jsonb
      else jsonb_build_array('showProductQuickPresets', p_show_product_quick_presets) end
  );
  v_grants jsonb;
  v_notice record;
  v_link private.customer_portal_links;
  v_result jsonb;
begin
  v_result := private.customer_portal_replay(v_scope, p_op, p_kind, v_hash);
  if v_result is not null then
    if p_kind <> 'link_revoked' then
      select * into v_link from private.customer_portal_links where (team_id, event_id, id) = (p_team, p_event, p_id);
      if found and v_link.revoked_at is null and v_link.token_ciphertext is not null then
        return jsonb_set(v_result, '{link,token}', to_jsonb(private.customer_portal_decrypt(v_link.token_ciphertext)));
      end if;
    end if;
    return jsonb_set(v_result, '{link,token}', 'null'::jsonb);
  end if;
  select * into v_link from private.customer_portal_links where (team_id, event_id, id) = (p_team, p_event, p_id) for update;
  if not found then raise exception 'This link is unavailable.' using errcode = '42501'; end if;
  if v_link.revoked_at is not null then raise exception 'This link has been revoked.' using errcode = '23514'; end if;
  if p_kind <> 'link_revoked' and exists(select from private.demand_customers c
    where (c.team_id, c.id) = (p_team, v_link.customer_id)
      and private.customer_portal_is_temporary_customer(p_team, c.id, c.source_system)) then
    raise exception 'Temporary field additions cannot use share links.' using errcode = '22023';
  end if;
  if v_link.revision is distinct from p_version then raise exception 'Refresh this link before saving.' using errcode = '40001'; end if;
  if p_kind = 'link_revoked' then
    v_link.revoked_at := clock_timestamp();
    v_link.revoked_by := v_actor;
    v_link.token_ciphertext := null;
  else
    perform private.customer_portal_settings(p_mode, case when p_expires is distinct from v_link.expires_at then p_expires end);
    if (p_policy_mode in ('keep', 'inherit', 'custom')) is not true or (p_notice_mode in ('keep', 'inherit', 'custom')) is not true
      or (p_policy_mode <> 'custom' and p_field_policy_override is not null)
      or (p_notice_mode <> 'custom' and p_notice_override is not null) then
      raise exception 'Invalid override mode or value.' using errcode = '22023';
    end if;
    if p_policy_mode = 'custom' then
      if not private.customer_portal_valid_field_policy(p_field_policy_override) then
        raise exception 'Invalid field policy override.' using errcode = '22023';
      end if;
      perform private.customer_portal_check_event_priorities(p_team, p_event, p_field_policy_override);
      if p_show_product_quick_presets is null and v_link.field_policy_override is null then
        v_link.show_product_quick_presets := coalesce((
          select s.show_product_quick_presets
          from private.customer_portal_event_settings s
          where (s.team_id, s.event_id) = (p_team, p_event)
        ), true);
      end if;
      v_link.field_policy_override := p_field_policy_override;
    elsif p_policy_mode = 'inherit' then
      v_link.field_policy_override := null;
    end if;
    if p_show_product_quick_presets is not null then
      v_link.show_product_quick_presets := p_show_product_quick_presets;
    elsif p_policy_mode = 'inherit' then
      v_link.show_product_quick_presets := true;
    end if;
    if p_notice_mode = 'custom' then
      select * into strict v_notice from private.customer_portal_parse_notice(p_notice_override, p_team, p_event, v_actor);
      if v_notice.enabled and (v_link.notice_override_enabled is distinct from true or v_link.notice_override_version = 0
        or (v_link.notice_override_title, v_link.notice_override_body, v_link.notice_override_images) is distinct from (v_notice.title, v_notice.body, v_notice.images)) then
        v_link.notice_override_version := v_link.notice_override_version + 1;
      end if;
      v_link.notice_override_enabled := v_notice.enabled;
      v_link.notice_override_title := v_notice.title;
      v_link.notice_override_body := v_notice.body;
      v_link.notice_override_images := v_notice.images;
    elsif p_notice_mode = 'inherit' then
      v_link.notice_override_enabled := null;
      v_link.notice_override_title := null;
      v_link.notice_override_body := null;
      v_link.notice_override_images := null;
    else
      perform private.customer_portal_check_image_access(v_link.notice_override_images, p_team, p_event, v_actor);
    end if;
    if (p_realtime_mode in ('keep', 'inherit', 'custom')) is not true
      or (p_realtime_mode = 'custom') <> (p_allow_realtime_import_override is not null)
      or (p_chat_permissions_mode in ('keep', 'inherit', 'custom')) is not true
      or (p_chat_permissions_mode = 'custom') <> (p_chat_permissions is not null) then
      raise exception 'Invalid override mode or value.' using errcode = '22023';
    end if;
    if p_chat_permissions_mode = 'custom' then
      v_grants := private.customer_portal_parse_chat_permissions(p_team, p_event, p_chat_permissions);
    end if;
    if p_realtime_mode <> 'keep' then
      v_link.allow_realtime_import_override := p_allow_realtime_import_override;
    end if;
    v_link.cutoff_locked := coalesce(p_cutoff_locked, v_link.cutoff_locked);
    if p_chat_permissions_mode <> 'keep' then
      v_link.chat_permissions_override := p_chat_permissions_mode = 'custom';
      delete from private.customer_portal_chat_permissions where link_id = v_link.id;
      if v_link.chat_permissions_override then
        insert into private.customer_portal_chat_permissions(team_id, event_id, link_id, room_id, permission, updated_by)
        select v_link.team_id, v_link.event_id, v_link.id, g."roomId", g.permission, v_actor
          from jsonb_to_recordset(v_grants) g("roomId" uuid, permission text);
      end if;
    end if;
    v_link.access_mode := p_mode;
    v_link.expires_at := p_expires;
  end if;
  update private.customer_portal_links set
    revoked_at = v_link.revoked_at,
    revoked_by = v_link.revoked_by,
    token_ciphertext = v_link.token_ciphertext,
    field_policy_override = v_link.field_policy_override,
    notice_override_enabled = v_link.notice_override_enabled,
    notice_override_title = v_link.notice_override_title,
    notice_override_body = v_link.notice_override_body,
    notice_override_images = v_link.notice_override_images,
    notice_override_version = v_link.notice_override_version,
    allow_realtime_import_override = v_link.allow_realtime_import_override,
    cutoff_locked = v_link.cutoff_locked,
    show_product_quick_presets = v_link.show_product_quick_presets,
    chat_permissions_override = v_link.chat_permissions_override,
    access_mode = v_link.access_mode,
    expires_at = v_link.expires_at,
    updated_at = clock_timestamp(),
    updated_by = v_actor,
    revision = revision + 1
  where id = p_id
  returning * into v_link;
  perform private.customer_portal_audit(v_link, p_kind, v_actor, jsonb_build_object('accessMode', v_link.access_mode, 'expiresAt', v_link.expires_at));
  insert into private.customer_portal_receipts(scope_key, operation_id, command_type, payload_hash, response)
    values(v_scope, p_op, p_kind, v_hash, jsonb_build_object('link', private.customer_portal_link_summary(v_link, false)));
  return jsonb_build_object('link', private.customer_portal_link_summary(v_link, true));
end $$;
revoke all on function private.customer_portal_change_link(
  uuid, uuid, uuid, uuid, integer, text, text, timestamptz, text, jsonb, text, jsonb,
  text, boolean, boolean, text, jsonb, boolean
) from public, anon, authenticated, service_role;

create function private.update_customer_portal_link(
  p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_link_id uuid,
  p_expected_revision integer, p_access_mode text, p_expires_at timestamptz default null,
  p_policy_mode text default 'keep', p_field_policy_override jsonb default null,
  p_notice_mode text default 'keep', p_notice_override jsonb default null,
  p_realtime_mode text default 'keep', p_allow_realtime_import_override boolean default null,
  p_cutoff_locked boolean default null, p_chat_permissions_mode text default 'keep', p_chat_permissions jsonb default null,
  p_show_product_quick_presets boolean default null
) returns jsonb
language sql volatile security definer set search_path = '' as $$
  select private.customer_portal_change_link(
    $1, $2, $3, $4, $5, 'link_updated', $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17
  );
$$;
revoke all on function private.update_customer_portal_link(
  uuid, uuid, uuid, uuid, integer, text, timestamptz, text, jsonb, text, jsonb,
  text, boolean, boolean, text, jsonb, boolean
) from public, anon, authenticated, service_role;
grant execute on function private.update_customer_portal_link(
  uuid, uuid, uuid, uuid, integer, text, timestamptz, text, jsonb, text, jsonb,
  text, boolean, boolean, text, jsonb, boolean
) to authenticated;

create function public.update_customer_portal_link(
  p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_link_id uuid,
  p_expected_revision integer, p_access_mode text, p_expires_at timestamptz default null,
  p_policy_mode text default 'keep', p_field_policy_override jsonb default null,
  p_notice_mode text default 'keep', p_notice_override jsonb default null,
  p_realtime_mode text default 'keep', p_allow_realtime_import_override boolean default null,
  p_cutoff_locked boolean default null, p_chat_permissions_mode text default 'keep', p_chat_permissions jsonb default null,
  p_show_product_quick_presets boolean default null
) returns jsonb
language sql volatile security invoker set search_path = '' as $$
  select private.update_customer_portal_link(
    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17
  );
$$;
revoke all on function public.update_customer_portal_link(
  uuid, uuid, uuid, uuid, integer, text, timestamptz, text, jsonb, text, jsonb,
  text, boolean, boolean, text, jsonb, boolean
) from public, anon, authenticated, service_role;
grant execute on function public.update_customer_portal_link(
  uuid, uuid, uuid, uuid, integer, text, timestamptz, text, jsonb, text, jsonb,
  text, boolean, boolean, text, jsonb, boolean
) to authenticated;

create function private.revoke_customer_portal_link(
  p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_link_id uuid, p_expected_revision integer
) returns jsonb
language sql volatile security definer set search_path = '' as $$
  select private.customer_portal_change_link($1, $2, $3, $4, $5, 'link_revoked', null, null);
$$;
revoke all on function private.revoke_customer_portal_link(uuid, uuid, uuid, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function private.revoke_customer_portal_link(uuid, uuid, uuid, uuid, integer) to authenticated;

create function public.revoke_customer_portal_link(
  p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_link_id uuid, p_expected_revision integer
) returns jsonb
language sql volatile security invoker set search_path = '' as $$
  select private.revoke_customer_portal_link($1, $2, $3, $4, $5);
$$;
revoke all on function public.revoke_customer_portal_link(uuid, uuid, uuid, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.revoke_customer_portal_link(uuid, uuid, uuid, uuid, integer) to authenticated;

-- 3C. Public Intake Mother Link Summary, Payload Application, Manage & Claim

create or replace function private.customer_portal_intake_summary(i private.customer_portal_intake_links) returns jsonb
language sql stable set search_path = '' as $$
  select private.customer_portal_intake_defaults(
    i.max_claims, i.max_visits, i.verification_mode, i.verification_question, i.verification_secret_ciphertext
  )
    || jsonb_build_object(
      'intakeId', i.id,
      'label', i.label,
      'status', case when i.revoked_at is not null then 'revoked'
        when i.expires_at <= clock_timestamp() then 'expired'
        when i.max_claims > 0 and i.claim_count >= i.max_claims then 'full'
        when i.max_visits > 0 and i.visit_count >= i.max_visits then 'visit_limit_reached'
        else 'active' end,
      'token', private.customer_portal_decrypt(i.token_ciphertext),
      'tokenHint', i.token_hint,
      'expiresAt', i.expires_at,
      'revokedAt', i.revoked_at,
      'claimCount', i.claim_count,
      'visitCount', i.visit_count,
      'activeSpawnedCount', counts.active,
      'spawnedWithRecordedCount', counts.recorded,
      'accessMode', i.access_mode,
      'childExpiryMode', i.child_expiry_mode,
      'childExpiryDays', i.child_expiry_days,
      'allowRealtimeImportOverride', i.allow_realtime_import_override,
      'cutoffLocked', i.cutoff_locked,
      'showProductQuickPresets', i.show_product_quick_presets,
      'effectiveShowProductQuickPresets', private.customer_portal_intake_effective_show_product_quick_presets(i),
      'fieldPolicyOverride', i.field_policy_override,
      'effectiveFieldPolicy', coalesce(i.field_policy_override, s.field_policy, private.customer_portal_default_field_policy()),
      'noticeOverride', case when i.notice_override_enabled is not null then jsonb_build_object(
        'enabled', i.notice_override_enabled,
        'title', i.notice_override_title,
        'body', i.notice_override_body,
        'images', i.notice_override_images,
        'version', i.notice_override_version
      ) end,
      'effectiveNotice', private.customer_portal_intake_notice(i),
      'chatPermissionsOverride', i.chat_permissions_override,
      'chatPermissions', i.chat_permissions_grants,
      'effectiveChatPermissions', private.customer_portal_active_chat_grants(
        i.team_id, i.event_id,
        case when i.chat_permissions_override then i.chat_permissions_grants else s.default_chat_permissions end
      ),
      'lastClaimedAt', i.last_claimed_at,
      'lastVisitedAt', i.last_visited_at,
      'createdAt', i.created_at,
      'updatedAt', i.updated_at,
      'revision', i.revision
    )
  from (
    select
      count(*) filter (where l.revoked_at is null and (l.expires_at is null or l.expires_at > clock_timestamp())) active,
      count(*) filter (where private.customer_portal_intake_recorded(l)) recorded
    from private.customer_portal_links l
    where (l.team_id, l.event_id, l.source_intake_id) = (i.team_id, i.event_id, i.id)
  ) counts
  left join private.customer_portal_event_settings s on (s.team_id, s.event_id) = (i.team_id, i.event_id);
$$;
revoke all on function private.customer_portal_intake_summary(private.customer_portal_intake_links)
  from public, anon, authenticated, service_role;

create or replace function private.customer_portal_apply_intake_payload(
  i private.customer_portal_intake_links, p jsonb, actor uuid
) returns private.customer_portal_intake_links
language plpgsql volatile set search_path = '' as $$
declare
  defaults jsonb;
  parsed record;
  notice record;
  key text;
  verification_keys constant text[] := array['maxClaims', 'maxVisits', 'verificationMode', 'verificationQuestion', 'passcode', 'answers'];
begin
  if jsonb_typeof(p) is distinct from 'object' or
    (p - verification_keys) - array[
      'label', 'expiresAt', 'accessMode', 'childExpiryMode', 'childExpiryDays',
      'allowRealtimeImportOverride', 'cutoffLocked', 'showProductQuickPresets',
      'fieldPolicyOverride', 'noticeOverride', 'chatPermissionsOverride', 'chatPermissions'
    ] <> '{}' then
    raise exception 'Invalid intake payload.' using errcode = '22023';
  end if;
  if p ?| verification_keys then
    defaults := private.customer_portal_intake_defaults(
      i.max_claims, i.max_visits, i.verification_mode, i.verification_question, i.verification_secret_ciphertext
    );
    if p ? 'verificationMode' and (p->>'verificationMode') is distinct from i.verification_mode then
      defaults := defaults - array['verificationQuestion', 'passcode', 'answers'];
    end if;
    select * into strict parsed from private.customer_portal_parse_intake_defaults(defaults ||
      (select coalesce(jsonb_object_agg(k, v), '{}') from jsonb_each(p) x(k, v) where k = any(verification_keys)));
    i.max_claims := parsed.max_claims;
    i.max_visits := parsed.max_visits;
    i.verification_mode := parsed.verification_mode;
    i.verification_question := parsed.verification_question;
    i.verification_secret_ciphertext := parsed.secret;
  end if;
  foreach key in array array['label', 'accessMode', 'childExpiryMode'] loop
    if p ? key and jsonb_typeof(p->key) <> 'string' then raise exception 'Invalid %.', key using errcode = '22023'; end if;
  end loop;
  foreach key in array array['cutoffLocked', 'chatPermissionsOverride', 'allowRealtimeImportOverride', 'showProductQuickPresets'] loop
    if p ? key and jsonb_typeof(p->key) <> 'boolean'
      and not (key in ('allowRealtimeImportOverride', 'showProductQuickPresets') and p->key = 'null') then
      raise exception 'Invalid %.', key using errcode = '22023';
    end if;
  end loop;
  i.label := coalesce(p->>'label', i.label);
  i.access_mode := coalesce(p->>'accessMode', i.access_mode);
  i.child_expiry_mode := coalesce(p->>'childExpiryMode', i.child_expiry_mode);
  if p ? 'childExpiryDays' then
    i.child_expiry_days := case when p->'childExpiryDays' <> 'null' then private.field_integer(p->'childExpiryDays', 1, 365) end;
  elsif i.child_expiry_mode <> 'days' then i.child_expiry_days := null;
  end if;
  if length(i.label) > 120 or i.access_mode not in ('editable', 'read_only') or i.child_expiry_mode not in ('days', 'inherit', 'never', 'until_event_end')
    or (i.child_expiry_mode = 'days') <> (i.child_expiry_days is not null) then raise exception 'Invalid intake settings.' using errcode = '22023'; end if;
  if p ? 'expiresAt' then
    if jsonb_typeof(p->'expiresAt') not in ('null', 'string') or (p->>'expiresAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}([Tt ]|$)' then
      raise exception 'Invalid expiry.' using errcode = '22023';
    end if;
    i.expires_at := (p->>'expiresAt')::timestamptz;
    if not isfinite(i.expires_at) or i.expires_at <= clock_timestamp() then raise exception 'Invalid expiry.' using errcode = '22023'; end if;
  end if;
  if p ? 'allowRealtimeImportOverride' then i.allow_realtime_import_override := (p->>'allowRealtimeImportOverride')::boolean; end if;
  i.cutoff_locked := coalesce((p->>'cutoffLocked')::boolean, i.cutoff_locked);
  if p ? 'fieldPolicyOverride' then
    if not (p ? 'showProductQuickPresets') and i.field_policy_override is null and nullif(p->'fieldPolicyOverride', 'null'::jsonb) is not null then
      i.show_product_quick_presets := coalesce((
        select s.show_product_quick_presets
        from private.customer_portal_event_settings s
        where (s.team_id, s.event_id) = (i.team_id, i.event_id)
      ), true);
    end if;
    i.field_policy_override := nullif(p->'fieldPolicyOverride', 'null'::jsonb);
    if i.field_policy_override is not null then
      if not private.customer_portal_valid_field_policy(i.field_policy_override) then raise exception 'Invalid field policy.' using errcode = '22023'; end if;
      perform private.customer_portal_check_event_priorities(i.team_id, i.event_id, i.field_policy_override);
    end if;
  end if;
  if p ? 'showProductQuickPresets' then
    i.show_product_quick_presets := case when p->'showProductQuickPresets' = 'null'::jsonb then true else (p->>'showProductQuickPresets')::boolean end;
  elsif p ? 'fieldPolicyOverride' and i.field_policy_override is null then
    i.show_product_quick_presets := true;
  end if;
  if p ? 'noticeOverride' then
    if p->'noticeOverride' = 'null' then
      i.notice_override_enabled := null; i.notice_override_title := null; i.notice_override_body := null; i.notice_override_images := null;
    else
      select * into strict notice from private.customer_portal_parse_notice(p->'noticeOverride', i.team_id, i.event_id, actor);
      if notice.enabled and (i.notice_override_enabled is distinct from true or
        (notice.title, notice.body, notice.images) is distinct from (i.notice_override_title, i.notice_override_body, i.notice_override_images)) then
        i.notice_override_version := i.notice_override_version + 1;
      end if;
      i.notice_override_enabled := notice.enabled; i.notice_override_title := notice.title;
      i.notice_override_body := notice.body; i.notice_override_images := notice.images;
    end if;
  end if;
  i.chat_permissions_override := coalesce((p->>'chatPermissionsOverride')::boolean, i.chat_permissions_override);
  if p ? 'chatPermissions' then i.chat_permissions_grants := private.customer_portal_parse_chat_permissions(i.team_id, i.event_id, p->'chatPermissions'); end if;
  return i;
end $$;
revoke all on function private.customer_portal_apply_intake_payload(private.customer_portal_intake_links, jsonb, uuid)
  from public, anon, authenticated, service_role;

create or replace function private.customer_portal_manage_intake(
  t uuid, e uuid, op uuid, id_arg uuid, expected integer, p jsonb, command text
) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  actor uuid := private.customer_portal_manager(t, e);
  scope text := 'manager:' || actor;
  fingerprint text := private.customer_portal_digest(jsonb_build_array(t, e, id_arg, expected, p)::text);
  result jsonb; receipt jsonb; token text;
  i private.customer_portal_intake_links;
  l private.customer_portal_links;
  revoked integer := 0; recorded integer := 0;
begin
  receipt := private.customer_portal_replay(scope, op, command, fingerprint);
  if receipt is not null then
    if command = 'intake_bulk_revoke' then return receipt; end if;
    result := private.customer_portal_decrypt_text(decode(receipt->>'cipher', 'hex'))::jsonb;
    select private.customer_portal_decrypt(token_ciphertext) into token from private.customer_portal_intake_links
      where (team_id, event_id, id) = (t, e, (result #>> '{intakeLink,intakeId}')::uuid) and revoked_at is null;
    result := jsonb_set(result, '{intakeLink,token}', coalesce(to_jsonb(token), 'null'));
    if command = 'intake_created' then result := result || jsonb_build_object('token', token); end if;
    return result;
  end if;
  if command = 'intake_created' then
    token := private.customer_portal_random();
    insert into private.customer_portal_intake_links(team_id, event_id, created_by, updated_by, access_mode, token_hash, token_hint, token_ciphertext)
      values(t, e, actor, actor, coalesce((select default_access_mode from private.customer_portal_event_settings where (team_id, event_id) = (t, e)), 'editable'),
        private.customer_portal_digest(token), right(token, 4), private.customer_portal_encrypt(token)) returning * into i;
  else
    select * into i from private.customer_portal_intake_links where (team_id, event_id, id) = (t, e, id_arg) for update;
    if not found then raise exception 'Intake unavailable.' using errcode = '42501'; end if;
    if command <> 'intake_bulk_revoke' then
      if i.revision is distinct from expected then raise exception 'Intake changed. Refresh before saving.' using errcode = '40001'; end if;
      if i.revoked_at is not null then raise exception 'Intake revoked.' using errcode = '42501'; end if;
    end if;
  end if;
  if command in ('intake_updated', 'intake_created') then
    i := private.customer_portal_apply_intake_payload(i, p, actor);
    update private.customer_portal_intake_links set
      label = i.label,
      expires_at = i.expires_at,
      max_claims = i.max_claims,
      max_visits = i.max_visits,
      verification_mode = i.verification_mode,
      verification_question = i.verification_question,
      verification_secret_ciphertext = i.verification_secret_ciphertext,
      access_mode = i.access_mode,
      child_expiry_mode = i.child_expiry_mode,
      child_expiry_days = i.child_expiry_days,
      allow_realtime_import_override = i.allow_realtime_import_override,
      cutoff_locked = i.cutoff_locked,
      show_product_quick_presets = i.show_product_quick_presets,
      field_policy_override = i.field_policy_override,
      notice_override_enabled = i.notice_override_enabled,
      notice_override_title = i.notice_override_title,
      notice_override_body = i.notice_override_body,
      notice_override_images = i.notice_override_images,
      notice_override_version = i.notice_override_version,
      chat_permissions_override = i.chat_permissions_override,
      chat_permissions_grants = i.chat_permissions_grants,
      updated_at = clock_timestamp(),
      updated_by = actor,
      revision = i.revision + (command = 'intake_updated')::integer
    where id = i.id
    returning * into i;
  elsif command = 'intake_revoked' then
    update private.customer_portal_intake_links set revoked_at = clock_timestamp(), revoked_by = actor, token_ciphertext = null,
      updated_at = clock_timestamp(), updated_by = actor, revision = revision + 1 where id = i.id returning * into i;
  elsif command = 'intake_bulk_revoke' then
    for l in update private.customer_portal_links set revoked_at = clock_timestamp(), revoked_by = actor, token_ciphertext = null,
      updated_at = clock_timestamp(), updated_by = actor, revision = revision + 1 where (team_id, event_id, source_intake_id) = (t, e, i.id)
      and revoked_at is null returning *
    loop
      revoked := revoked + 1;
      recorded := recorded + private.customer_portal_intake_recorded(l)::integer;
      perform private.customer_portal_audit(l, 'link_revoked', actor, jsonb_build_object('reason', 'intake_bulk_revoke', 'sourceIntakeId', i.id));
    end loop;
    result := jsonb_build_object('intakeId', i.id, 'revokedCount', revoked, 'affectedRecordedCount', recorded);
  end if;
  if command = 'intake_bulk_revoke' then receipt := result;
  else
    result := jsonb_build_object('intakeLink', private.customer_portal_intake_summary(i));
    receipt := jsonb_build_object('cipher', encode(private.customer_portal_encrypt_text((result #- '{intakeLink,token}')::text), 'hex'));
    if command = 'intake_created' then result := result || jsonb_build_object('token', token); end if;
  end if;
  insert into private.customer_portal_receipts(scope_key, operation_id, command_type, payload_hash, response)
    values(scope, op, command, fingerprint, receipt);
  return result;
end $$;
revoke all on function private.customer_portal_manage_intake(uuid, uuid, uuid, uuid, integer, jsonb, text)
  from public, anon, authenticated, service_role;

create or replace function public.customer_portal_intake_claim(
  p_token text, p_operation_id uuid, p_customer_name text,
  p_verification_input text default null, p_visitor_key text default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  i private.customer_portal_intake_links := private.customer_portal_intake_auth_lock(p_token);
  scope text := 'intake:' || i.id;
  scopes text[] := array[scope || ':claim:' || private.customer_portal_intake_visitor_scope(p_visitor_key)];
  failure_scopes text[] := array_append(scopes, scope || ':gate_global');
  base text := private.customer_portal_valid_customer_name(p_customer_name);
  fingerprint text := private.customer_portal_digest(jsonb_build_array(base, p_verification_input)::text);
  v_event_end timestamptz;
  retry integer; result jsonb; token text; cid uuid; affected_peer uuid; lid uuid := gen_random_uuid(); l private.customer_portal_links;
begin
  i := private.customer_portal_intake_resolve(p_token);
  if base is null or length(base) > 200 then raise exception 'Invalid customer name.' using errcode = '22023'; end if;
  if private.customer_portal_intake_event_closed(i.team_id, i.event_id) then raise exception 'Event closed.' using errcode = '23514'; end if;
  retry := private.customer_portal_intake_retry(failure_scopes);
  if retry > 0 then return jsonb_build_object('ok', false, 'reason', 'rate_limited', 'retryAfterSeconds', retry); end if;
  if i.verification_mode <> 'none' then
    if not private.customer_portal_intake_gate(i, p_verification_input) then return private.customer_portal_intake_failure(failure_scopes, 'verification_failed'); end if;
    delete from private.customer_portal_intake_auth_failures where scope_key = any(scopes);
  end if;
  result := private.customer_portal_replay(scope, p_operation_id, 'intake_claimed', fingerprint);
  if result is not null then
    select * into l from private.customer_portal_links where (team_id, event_id, source_intake_id, id) = (i.team_id, i.event_id, i.id, (result->>'linkId')::uuid)
      and revoked_at is null and (expires_at is null or expires_at > clock_timestamp()) and token_hash = result->>'tokenHash';
    if not found then raise exception 'Claimed link unavailable.' using errcode = '42501'; end if;
    return (result - 'tokenHash') || jsonb_build_object('token', private.customer_portal_decrypt(l.token_ciphertext));
  end if;
  if i.child_expiry_mode = 'until_event_end' then
    v_event_end := private.customer_portal_event_end_at(i.team_id, i.event_id);
    if v_event_end is not null and v_event_end <= clock_timestamp() then
      raise exception 'Event closed.' using errcode = '23514';
    end if;
  end if;
  if i.max_claims > 0 and i.claim_count >= i.max_claims then raise exception 'Claim limit reached.' using errcode = '23514'; end if;
  if not private.customer_portal_intake_visit(i, p_visitor_key) then raise exception 'Visit limit reached.' using errcode = '23514'; end if;
  insert into private.demand_customers(team_id, source_system, customer_ref, display_name)
    values(i.team_id, 'stallrun.public-intake', i.event_id::text || ':' || lid, base) returning id into cid;
  token := private.customer_portal_random();
  insert into private.customer_portal_links(
    id, team_id, event_id, customer_id, access_mode, token_hash, token_hint, token_ciphertext, source_intake_id,
    expires_at, allow_realtime_import_override, cutoff_locked, show_product_quick_presets, field_policy_override,
    notice_override_enabled, notice_override_title, notice_override_body, notice_override_images, notice_override_version,
    chat_permissions_override, created_by, updated_by
  )
  values(
    lid, i.team_id, i.event_id, cid, i.access_mode, private.customer_portal_digest(token), right(token, 4), private.customer_portal_encrypt(token), i.id,
    case i.child_expiry_mode
      when 'inherit' then i.expires_at
      when 'until_event_end' then v_event_end
      when 'days' then clock_timestamp() + make_interval(days => i.child_expiry_days)
      when 'never' then null
    end,
    i.allow_realtime_import_override, i.cutoff_locked, i.show_product_quick_presets, i.field_policy_override,
    i.notice_override_enabled, i.notice_override_title, i.notice_override_body, i.notice_override_images, i.notice_override_version,
    i.chat_permissions_override, i.created_by, i.created_by
  )
  returning * into l;
  if i.chat_permissions_override then
    insert into private.customer_portal_chat_permissions(team_id, event_id, link_id, room_id, permission, updated_by)
      select i.team_id, i.event_id, lid, g."roomId", g.permission, i.created_by from jsonb_to_recordset(
        private.customer_portal_active_chat_grants(i.team_id, i.event_id, i.chat_permissions_grants)) g("roomId" uuid, permission text);
  end if;
  insert into private.event_customer_identities(team_id, event_id, customer_id, base_name, name_suffix)
    values(i.team_id, i.event_id, cid, base, private.event_customer_generate_suffix(i.team_id, i.event_id, base));
  perform private.event_customer_ensure_collision_suffixes(i.team_id, i.event_id, base);
  -- Only the second active namesake changes a previously unsuffixed peer's label.
  select peer.customer_id into affected_peer from (
    select n.customer_id, count(*) over () peers from private.event_customer_identities_map(i.team_id, i.event_id) n
    where private.customer_portal_name_for_match(n.base_name) = private.customer_portal_name_for_match(base)
  ) peer where peers = 2 and peer.customer_id <> cid and exists (
    select from public.booth_tasks t join private.task_booth_effective_requests r
      on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
    where (t.team_id, t.event_id, r.customer_id) = (i.team_id, i.event_id, peer.customer_id) and t.archived_at is null);
  if affected_peer is not null then
    insert into public.event_changes(team_id, event_id, op_id, command_type, changes)
      values(i.team_id, i.event_id, gen_random_uuid(), 'customer_identity_updated',
        jsonb_build_array(jsonb_build_object('entity', 'customer_identity_updated', 'action', 'upsert', 'entityId', affected_peer)));
  end if;
  update private.customer_portal_intake_links set claim_count = claim_count + 1, last_claimed_at = clock_timestamp() where id = i.id;
  perform private.customer_portal_audit(l, 'intake_claimed', null, '{}');
  select jsonb_build_object('ok', true, 'linkId', lid, 'customerName', display_name, 'baseName', base_name, 'nameSuffix', name_suffix,
    'hasCollision', has_collision, 'expiresAt', l.expires_at) into strict result from private.event_customer_identity_info(i.team_id, i.event_id, cid);
  insert into private.customer_portal_receipts(scope_key, operation_id, command_type, payload_hash, response)
    values(scope, p_operation_id, 'intake_claimed', fingerprint, result || jsonb_build_object('tokenHash', l.token_hash));
  return result || jsonb_build_object('token', token);
end $$;
revoke all on function public.customer_portal_intake_claim(text, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.customer_portal_intake_claim(text, uuid, text, text, text) to anon, authenticated;

-- 3D. Anonymous Customer Portal Snapshot (Strictly Scoped Team Presets)

create or replace function public.customer_portal_snapshot(p_token text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_link private.customer_portal_links := private.customer_portal_resolve(p_token, false);
  v_policy jsonb; v_notice jsonb;
  v_event public.events;
  v_closed boolean; v_finalized boolean; v_edit boolean;
  v_allow_realtime boolean; v_cutoff_locked boolean; v_show_quick_presets boolean;
  v_quick_presets jsonb;
  v_write_lock text; v_has_valid_name boolean;
  identity jsonb;
  v_customer text; v_days jsonb; v_catalog_days jsonb; v_frozen jsonb; v_tasks jsonb; v_chat_rooms jsonb;
begin
  if v_link.last_accessed_at is null or v_link.last_accessed_at < clock_timestamp() - interval '60 seconds'
    or not exists(select from private.customer_portal_events where link_id = v_link.id and event_kind = 'portal_accessed'
    and occurred_at >= clock_timestamp() - interval '5 minutes') then
    v_link := private.customer_portal_lock_for_access(v_link);
    if v_link.last_accessed_at is null or v_link.last_accessed_at < clock_timestamp() - interval '60 seconds' then
      update private.customer_portal_links set last_accessed_at = clock_timestamp() where id = v_link.id and revoked_at is null;
    end if;
    if not exists(select from private.customer_portal_events where link_id = v_link.id and event_kind = 'portal_accessed'
      and occurred_at >= clock_timestamp() - interval '5 minutes') then
      perform private.customer_portal_audit(v_link, 'portal_accessed', null, '{}');
    end if;
  end if;
  v_policy := private.customer_portal_effective_field_policy(v_link);
  v_notice := private.customer_portal_effective_notice(v_link);
  select * into strict v_event from public.events where (team_id, id) = (v_link.team_id, v_link.event_id);
  identity := private.event_customer_identity_json(v_link.team_id, v_link.event_id, v_link.customer_id);
  v_customer := identity->>'displayName';
  v_closed := v_event.status in ('closed', 'archived');
  v_finalized := exists(select from public.settlement_versions where (team_id, event_id) = (v_link.team_id, v_link.event_id) and status = 'finalized');
  v_allow_realtime := private.customer_portal_effective_allow_realtime_import(v_link);
  v_cutoff_locked := private.customer_portal_effective_cutoff_locked(v_link);
  v_show_quick_presets := private.customer_portal_effective_show_product_quick_presets(v_link);
  v_write_lock := case
    when v_closed then 'event_closed'
    when v_finalized then 'event_finalized'
    when v_cutoff_locked then 'cutoff_locked'
    when v_event.status in ('active', 'settling') and not v_allow_realtime then 'realtime_import_disabled'
  end;
  v_has_valid_name := private.customer_portal_valid_customer_name(v_customer) is not null;
  v_edit := v_link.access_mode = 'editable' and v_write_lock is null;
  v_quick_presets := case when v_edit and v_show_quick_presets
    then private.team_product_quick_presets_public_json(v_link.team_id)
    else '[]'::jsonb
  end;
  select coalesce(jsonb_agg(day order by day), '[]'::jsonb) into v_days from public.event_days where (team_id, event_id) = (v_link.team_id, v_link.event_id);
  v_catalog_days := case when v_days = '[]'::jsonb then '[null]'::jsonb else v_days end;
  select coalesce(jsonb_agg(day order by day), '[]'::jsonb) into v_frozen from jsonb_array_elements_text(v_catalog_days) d(day)
    where private.field_settlement_day_frozen(v_link.team_id, v_link.event_id, day::date);

  select coalesce(jsonb_agg(jsonb_build_object(
    'roomId', r.id, 'kind', r.kind, 'eventDay', r.event_day, 'venueId', r.venue_id,
    'label', coalesce(r.custom_name, case r.kind when 'main' then '主聊天室' when 'day' then '当天聊天室' else v.name end),
    'permission', cp.permission,
    'canSend', (cp.permission = 'write' and v_has_valid_name and not v_closed)
  ) order by case r.kind when 'main' then 0 when 'day' then 1 else 2 end, r.event_day nulls first, v.name nulls first, r.id), '[]'::jsonb)
  into v_chat_rooms
  from private.customer_portal_effective_chat_permissions(v_link) cp
  join private.field_chat_rooms r on (r.team_id, r.event_id, r.id) = (v_link.team_id, v_link.event_id, cp.room_id)
  left join public.venues v on (v.team_id, v.id) = (r.team_id, r.venue_id);

  with customer_tasks as materialized (
    select t, r, l, q.item_name, q.quantity_requested, q.reference_unit_price_minor, q.max_unit_price_minor, q.priority, q.note
    from public.booth_tasks t join public.source_requests r on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
    join private.task_booth_effective_requests q on (q.team_id, q.event_id, q.id) = (r.team_id, r.event_id, r.id)
    join private.field_task_locations l on (l.team_id, l.event_id, l.task_id) = (t.team_id, t.event_id, t.id)
    where (t.team_id, t.event_id, q.customer_id) = (v_link.team_id, v_link.event_id, v_link.customer_id) and t.archived_at is null
  ), settled_days as (
    select distinct (ct.l).event_day from customer_tasks ct
  ), settled_heads as materialized (
    select d.event_day, h.lines, h.created_at from settled_days d
    cross join lateral private.field_settlement_head(v_link.team_id, v_link.event_id, d.event_day) h
  ), settled_lines as materialized (
    select h.event_day, h.created_at, (line->>'taskId')::uuid task_id, (line->>'requestId')::uuid request_id, line
    from settled_heads h cross join lateral jsonb_array_elements(h.lines) as entries(line)
    where not (line ?| array['boothExpenseId', 'unallocatedItemId'])
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'taskId', (ct.t).id, 'taskVersion', (ct.t).version::text, 'requestId', (ct.r).id, 'eventBoothId', (ct.l).booth_group_id, 'eventMapId', coalesce((ct.l).map_id::text, ''),
    'boothIsMapped', (ct.l).mapped_booth_id is not null, 'eventDay', (ct.l).event_day, 'venueName', v.name, 'hallName', h.name,
    'boothCode', (ct.l).booth_code, 'boothName', c.booth_name, 'boothInfoUrl', case when (ct.l).mapped_booth_id is not null then
      private.booth_group_info_url((ct.l).team_id, (ct.l).event_id, (ct.l).booth_group_id) end,
    'sourceType', (ct.r).source_type, 'externalOrderId', (ct.r).external_order_id, 'externalItemId', (ct.r).external_item_id,
    'itemName', ct.item_name, 'quantityRequested', ct.quantity_requested, 'unitLabel', coalesce((ct.r).unit_label, '件'),
    'referenceUnitPriceMinor', ct.reference_unit_price_minor, 'maxUnitPriceMinor', ct.max_unit_price_minor, 'priority', ct.priority, 'note', ct.note,
    'demandImages', private.customer_portal_task_demand_images(ct.t, v_link),
    'externalImages', private.customer_portal_images(ct.t, ct.r, ct.l), 'executionStatus', (ct.t).execution_status,
    'resultStatus', case when sl.line is not null then sl.line->>'resultStatus' else (ct.t).result_status end, 'provisional', (ct.t).provisional_result,
    'purchase', case when sl.line is not null then jsonb_build_object('quantity', (sl.line->>'quantity')::integer,
      'unitPriceMinor', (sl.line->>'unitPriceMinor')::bigint, 'amountMinor', (sl.line->>'actualMinor')::bigint,
      'resultStatus', sl.line->>'resultStatus', 'recordedAt', coalesce(p.recorded_at, (sl.line->>'boughtAt')::timestamptz, sl.created_at))
    when p.id is not null then jsonb_build_object('quantity', coalesce(x.quantity, p.quantity),
      'unitPriceMinor', case when x.revision is not null then x.unit_price_minor else p.unit_price_minor end,
      'amountMinor', case when x.revision is not null then x.amount_minor else p.amount_minor end,
      'resultStatus', coalesce(x.result_status, p.result_status), 'recordedAt', p.recorded_at) end,
    'pendingAllocation', exists(select from private.field_booth_purchase_members m join private.field_booth_purchase_receipts b on b.id = m.receipt_id
      where (b.team_id, b.event_id, m.task_id) = ((ct.t).team_id, (ct.t).event_id, (ct.t).id) and m.active and m.quantity is null),
    'settlementFrozen', private.field_settlement_day_frozen((ct.t).team_id, (ct.t).event_id, (ct.l).event_day),
    'settlementLocationLocked', private.field_settlement_pending_arrival((ct.t).team_id, (ct.t).event_id, (ct.t).id, (ct.l).event_day),
    'locked', reason.value is not null, 'lockReason', reason.value,
    'priorityLocked', reason.value is not null or ((ct.r).customer_demand_id is not null
      and private.customer_portal_demand_priority_locked(v_link, (ct.r).customer_demand_id)))
    || case when (ct.l).joined_booth_id is null then '{}'::jsonb else jsonb_build_object('joinedBoothIds', (ct.l).joined_booth_ids,
      'joinedBoothCodes', (ct.l).joined_booth_codes) end order by (ct.l).event_day, h.name, (ct.l).booth_code, (ct.t).id), '[]'::jsonb) into v_tasks
  from customer_tasks ct
  join public.halls h on (h.team_id, h.id) = ((ct.l).team_id, (ct.l).hall_id) join public.venues v on (v.team_id, v.id) = (h.team_id, h.venue_id)
  left join private.activity_booth_circles c on (c.team_id, c.event_id, c.event_booth_id) = ((ct.l).team_id, (ct.l).event_id, (ct.l).mapped_booth_id)
    and c.joined_booth_id is not distinct from (ct.l).joined_booth_id
  left join private.field_latest_purchases(v_link.team_id, v_link.event_id) p on p.task_id = (ct.t).id
  left join settled_lines sl on sl.event_day is not distinct from (ct.l).event_day and sl.task_id = (ct.t).id and sl.request_id = (ct.r).id
  left join lateral (select e.* from private.field_reconciliation_entries e where
    (e.team_id, e.event_id, e.task_id, e.purchase_record_id) = ((ct.t).team_id, (ct.t).event_id, (ct.t).id, p.id) and e.action = 'confirm'
    order by e.revision desc limit 1) x on true
  cross join lateral (select private.customer_portal_task_lock_reason((ct.t).team_id, (ct.t).event_id, ct.t, (ct.l).event_day) value) reason;

  return jsonb_build_object(
    'portal', jsonb_build_object(
      'chatImagesSupported', true,
      'linkId', v_link.id,
      'eventName', v_event.name,
      'eventStatus', case when v_event.status = 'settling' then 'active' else v_event.status end,
      'identity', identity || jsonb_build_object(
        'canEditIdentity', not v_closed and not v_finalized
          and not private.event_customer_has_frozen_tasks(v_link.team_id, v_link.event_id, v_link.customer_id)
      ),
      'recoveryPin', jsonb_build_object(
        'enabled', v_link.recovery_pin_hash is not null,
        'updatedAt', v_link.recovery_pin_updated_at,
        'locked', v_link.recovery_pin_locked_at is not null,
        'fromPublicIntake', v_link.source_intake_id is not null
      ),
      'eventClosed', v_closed,
      'eventFinalized', v_finalized,
      'customerName', v_customer,
      'accessMode', v_link.access_mode,
      'effectiveCanEdit', v_edit,
      'allowRealtimeImport', v_allow_realtime,
      'cutoffLocked', v_cutoff_locked,
      'showProductQuickPresets', v_show_quick_presets,
      'productQuickPresets', v_quick_presets,
      'writeLockReason', v_write_lock,
      'hasValidCustomerName', v_has_valid_name,
      'chatRooms', v_chat_rooms,
      'priorityMode', v_event.priority_mode,
      'allowedPriorities', private.customer_portal_effective_allowed_priorities(v_event.priority_mode, v_policy),
      'fieldPolicy', v_policy,
      'notice', v_notice,
      'expiresAt', v_link.expires_at,
      'tokenHint', v_link.token_hint,
      'revision', v_event.last_revision::text,
      'days', v_days,
      'frozenDays', v_frozen
    ),
    'tasks', v_tasks,
    'catalog', case when v_edit and coalesce((v_policy->>'allowAdd')::boolean, true) then
      private.customer_portal_catalog_with_prices(
        v_link.team_id, v_link.event_id, v_catalog_days,
        coalesce((v_policy->>'referenceUnitPriceMinor') is distinct from 'hidden', true)
      ) end
  );
end $$;
revoke all on function public.customer_portal_snapshot(text)
  from public, anon, authenticated, service_role;
grant execute on function public.customer_portal_snapshot(text) to anon, authenticated;

notify pgrst, 'reload schema';

commit;
