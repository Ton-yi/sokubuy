-- v0.9.0 Wave 1. The event owns the display separator and the list configuration.
alter table public.events
  add column if not exists deferral_mode text not null default 'single'
    check (deferral_mode in ('single', 'dual', 'multi')),
  add column if not exists deferral_lists jsonb not null default
    '[{"id":"general","name":"","icon":"clock","color":"amber"},{"id":"signing","name":"","icon":"pen","color":"violet"}]'::jsonb
    check (jsonb_typeof(deferral_lists) = 'array');

update public.events set deferral_mode = case when dual_deferral_enabled then 'dual' else 'single' end;

create function private.normalize_event_deferral_lists(p_lists jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  v_item jsonb;
  v_ids text[] := '{}';
  v_result jsonb := '[]';
  v_id text;
  v_name text;
  v_icon text;
  v_color text;
begin
  if jsonb_typeof(p_lists) is distinct from 'array' then
    raise exception 'Expected an array of deferral lists.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_lists) < 2 then
    raise exception 'Built-in deferral lists cannot be deleted.' using errcode = '22023';
  elsif jsonb_array_length(p_lists) > 12 then
    raise exception 'Expected at most 12 deferral lists.' using errcode = '22023';
  end if;
  for v_item in select value from jsonb_array_elements(p_lists) loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'Expected a deferral list object.' using errcode = '22023';
    end if;
    if v_item - array['id','name','icon','color','builtIn'] <> '{}'::jsonb
      or jsonb_typeof(v_item->'id') is distinct from 'string'
      or jsonb_typeof(v_item->'name') is distinct from 'string'
      or jsonb_typeof(v_item->'icon') is distinct from 'string'
      or jsonb_typeof(v_item->'color') is distinct from 'string' then
      raise exception 'Invalid deferral list fields.' using errcode = '22023';
    end if;
    v_id := v_item->>'id';
    v_name := btrim(v_item->>'name');
    v_icon := v_item->>'icon';
    v_color := v_item->>'color';
    if v_id collate "C" !~ '^[a-z][a-z0-9_-]{1,31}$' or v_id = any(v_ids) then
      raise exception 'Invalid or duplicate deferral list ID.' using errcode = '22023';
    end if;
    if v_name collate "C" ~ '[[:cntrl:]]' or char_length(v_name) > 10
      or (v_name = '' and v_id not in ('general', 'signing')) then
      raise exception 'Invalid deferral list name.' using errcode = '22023';
    end if;
    if v_icon not in ('clock','pen','star','flag','bookmark','tag','flame','bell','shopping-bag','sparkles','heart','zap')
      or v_color not in ('amber','violet','rose','sky','emerald','indigo','orange','teal','pink','slate') then
      raise exception 'Invalid deferral list icon or color.' using errcode = '22023';
    end if;
    v_ids := array_append(v_ids, v_id);
    v_result := v_result || jsonb_build_object('id', v_id, 'name', v_name, 'icon', v_icon, 'color', v_color);
  end loop;
  if not (v_ids @> array['general','signing']) then
    raise exception 'Built-in deferral lists cannot be deleted.' using errcode = '22023';
  end if;
  return v_result;
end $$;
revoke all on function private.normalize_event_deferral_lists(jsonb) from public, anon, authenticated, service_role;

-- Only replace the single-column kind check. Keep the slot primary key and Wave 5 partial unique index.
do $$
declare
  v_constraint name;
begin
  for v_constraint in
    select c.conname from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attname = 'deferral_kind'
    where c.conrelid = 'public.field_booth_deferrals'::regclass and c.contype = 'c'
      and c.conkey = array[a.attnum]
  loop
    execute format('alter table public.field_booth_deferrals drop constraint %I', v_constraint);
  end loop;
end $$;
alter table public.field_booth_deferrals add constraint field_booth_deferrals_kind_check
  check (deferral_kind collate "C" ~ '^[a-z][a-z0-9_-]{1,31}$');

-- Existing map publication and copy functions still call these compatibility hooks.
create or replace function private.align_event_map_formats(team uuid, ev uuid, actor uuid, enabled boolean)
returns void language plpgsql set search_path = '' as $$ begin return; end $$;
create or replace function private.record_activity_map_format(team uuid, ev uuid, fmt text, actor uuid)
returns void language plpgsql set search_path = '' as $$ begin return; end $$;
revoke all on function private.align_event_map_formats(uuid,uuid,uuid,boolean),
  private.record_activity_map_format(uuid,uuid,text,uuid) from public, anon, authenticated, service_role;

create or replace function public.update_event_preferences(p_team_id uuid, p_event_id uuid, p_preferences jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_event public.events%rowtype;
  v_next_mode text;
  v_next_dual boolean;
  v_next_lists jsonb;
  v_valid_ids text[];
  v_prefs jsonb;
begin
  -- The booth writer takes this same event lock before checking the configured lists.
  perform private.lock_member_scope(p_team_id, p_event_id, array[v_actor]);
  if private.can_manage_event(p_team_id, p_event_id) is not true then
    raise exception 'An activity manager is required.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_preferences) is distinct from 'object' or p_preferences = '{}'::jsonb then
    raise exception 'Expected event preferences.' using errcode = '22023';
  end if;
  if exists (
    select from jsonb_each(p_preferences)
    where case
      when key in ('assignmentEnabled','aiBoothNoteEnabled','dualDeferralEnabled','requireTaskProducts','mapBoothHyphenated')
        then jsonb_typeof(value) <> 'boolean'
      when key = 'deferralMode' then jsonb_typeof(value) <> 'string' or value #>> '{}' not in ('single','dual','multi')
      when key = 'deferralLists' then jsonb_typeof(value) <> 'array'
      else true
    end
  ) then
    raise exception 'Invalid event preference.' using errcode = '22023';
  end if;

  select * into strict v_event from public.events where (team_id, id) = (p_team_id, p_event_id);
  v_next_mode := v_event.deferral_mode;
  v_next_dual := v_event.dual_deferral_enabled;
  v_next_lists := v_event.deferral_lists;
  if p_preferences ? 'deferralMode' then
    v_next_mode := p_preferences->>'deferralMode';
    v_next_dual := v_next_mode <> 'single';
    if p_preferences ? 'dualDeferralEnabled' and v_next_dual <> (p_preferences->>'dualDeferralEnabled')::boolean then
      raise exception 'Conflicting deferral preferences.' using errcode = '22023';
    end if;
  elsif p_preferences ? 'dualDeferralEnabled' then
    v_next_dual := (p_preferences->>'dualDeferralEnabled')::boolean;
    v_next_mode := case when not v_next_dual then 'single' when v_event.deferral_mode = 'multi' then 'multi' else 'dual' end;
  end if;

  if p_preferences ? 'deferralLists' then
    v_next_lists := private.normalize_event_deferral_lists(p_preferences->'deferralLists');
    select array_agg(item->>'id') into v_valid_ids from jsonb_array_elements(v_next_lists) item;
    perform 1 from public.field_booth_deferrals
      where (team_id, event_id) = (p_team_id, p_event_id) order by booth_id, deferral_kind for update;

    -- Consume the resolved destination before changing the primary key. Keep the active
    -- delivery ID, timing and audience, and invalidate stale revisions of both slots.
    with affected as materialized (
      select booth_id, revision as active_rev from public.field_booth_deferrals
      where (team_id, event_id) = (p_team_id, p_event_id)
        and resolution is null and deferral_kind <> all(v_valid_ids)
    ), removed as (
      delete from public.field_booth_deferrals d using affected a
      where (d.team_id, d.event_id, d.booth_id) = (p_team_id, p_event_id, a.booth_id)
        and d.deferral_kind = 'general' and d.resolution is not null
      returning d.booth_id, d.revision
    ), revisions as (
      select a.booth_id, a.active_rev, max(r.revision) as old_gen_rev
      from affected a left join removed r using (booth_id) group by a.booth_id, a.active_rev
    )
    update public.field_booth_deferrals d
      set deferral_kind = 'general', revision = greatest(coalesce(r.old_gen_rev, 0), r.active_rev) + 1
      from revisions r
      where (d.team_id, d.event_id, d.booth_id) = (p_team_id, p_event_id, r.booth_id)
        and d.resolution is null and d.deferral_kind <> all(v_valid_ids);

    if exists (select from public.field_booth_deferrals
      where (team_id, event_id) = (p_team_id, p_event_id) and resolution is null
      group by booth_id having count(*) > 1 or bool_or(deferral_kind <> all(v_valid_ids))) then
      raise exception 'Deferral list membership changed.' using errcode = 'PT409';
    end if;
  end if;

  update public.events e set
    assignment_enabled = coalesce((p_preferences->>'assignmentEnabled')::boolean, e.assignment_enabled),
    ai_booth_note_enabled = coalesce((p_preferences->>'aiBoothNoteEnabled')::boolean, e.ai_booth_note_enabled),
    dual_deferral_enabled = v_next_dual, deferral_mode = v_next_mode, deferral_lists = v_next_lists,
    require_task_products = coalesce((p_preferences->>'requireTaskProducts')::boolean, e.require_task_products),
    map_booth_hyphenated = coalesce((p_preferences->>'mapBoothHyphenated')::boolean, e.map_booth_hyphenated)
  where (e.team_id, e.id) = (p_team_id, p_event_id)
  returning jsonb_build_object(
    'assignmentEnabled', e.assignment_enabled, 'aiBoothNoteEnabled', e.ai_booth_note_enabled,
    'dualDeferralEnabled', e.dual_deferral_enabled, 'requireTaskProducts', e.require_task_products,
    'mapBoothHyphenated', e.map_booth_hyphenated, 'deferralMode', e.deferral_mode, 'deferralLists', e.deferral_lists
  ) into strict v_prefs;
  perform private.record_map_preference_change(p_team_id, p_event_id, v_actor, 'update_event_preferences',
    jsonb_build_object('entity','event','entityId',p_event_id,'action','upsert') || v_prefs, v_prefs);
  return v_prefs;
end $$;
revoke all on function public.update_event_preferences(uuid,uuid,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.update_event_preferences(uuid,uuid,jsonb) to authenticated;

-- Guard every source edit so a divergent hosted definition aborts the migration.
-- CREATE OR REPLACE preserves each original security mode, search_path and EXECUTE ACL.
do $patch$
declare
  v_patch record;
  v_definition text;
begin
  for v_patch in
    select * from (values
      ('public.field_snapshot(uuid,uuid)',
       $old$'dualDeferralEnabled', e.dual_deferral_enabled$old$,
       $new$'deferralMode', e.deferral_mode, 'deferralLists', e.deferral_lists,
      'dualDeferralEnabled', e.dual_deferral_enabled$new$),
      ('private.list_my_access_spaces()',
       $old$'dualDeferralEnabled', e.dual_deferral_enabled$old$,
       $new$'deferralMode', e.deferral_mode, 'deferralLists', e.deferral_lists,
    'dualDeferralEnabled', e.dual_deferral_enabled$new$),
      ('private.list_team_activity_directory(uuid)',
       $old$'dualDeferralEnabled', e.dual_deferral_enabled$old$,
       $new$'deferralMode', e.deferral_mode, 'deferralLists', e.deferral_lists,
    'dualDeferralEnabled', e.dual_deferral_enabled$new$),
      ('private.get_field_booth_deferrals(uuid,uuid)',
       $old$'scheduleRevision', e.field_schedule_revision::text$old$,
       $new$'deferralMode', e.deferral_mode, 'deferralLists', e.deferral_lists,
      'mapBoothHyphenated', e.map_booth_hyphenated, 'scheduleRevision', e.field_schedule_revision::text$new$),
      ('public.get_field_sync_watermarks(uuid,uuid)',
       $old$e.dual_deferral_enabled, e.require_task_products,$old$,
       $new$e.dual_deferral_enabled, e.require_task_products,
      e.map_booth_hyphenated, e.deferral_mode, e.deferral_lists,$new$),
      ('public.get_field_sync_watermarks(uuid,uuid)',
       $old$e.dual_deferral_enabled, e.field_schedule_revision,$old$,
       $new$e.dual_deferral_enabled, e.deferral_mode, e.deferral_lists, e.field_schedule_revision,$new$),
      ('public.customer_portal_snapshot(text,text)',
       $old$'priorityMode', v_event.priority_mode,$old$,
       $new$'mapBoothHyphenated', v_event.map_booth_hyphenated,
      'priorityMode', v_event.priority_mode,$new$),
      ('private.prepare_field_push_job(text,uuid,uuid)',
       $old$reminder.deferral_kind='signing' then jsonb_build_object('deferralKind','signing')$old$,
       $new$reminder.deferral_kind is not null and reminder.deferral_kind <> 'general'
    then jsonb_build_object('deferralKind', reminder.deferral_kind)$new$),
      ('private.resolve_open_booth_deferrals(uuid,uuid,uuid,date,uuid,text,text)',
       $old$if p_slot='signing' then return; end if;$old$,
       $new$if p_slot is not null and p_slot <> 'general' then return; end if;$new$),
      ('private.write_field_booth_deferral(uuid,uuid,uuid,jsonb)',
       $old$v_slot not in ('general','signing') or (v_slot='signing' and v_legacy is not null)$old$,
       $new$jsonb_typeof(p_command->'deferralKind') not in ('string', 'null')
    or v_slot collate "C" !~ '^[a-z][a-z0-9_-]{1,31}$' or (v_slot <> 'general' and v_legacy is not null)$new$),
      -- Check new saves after the receipt lookup so a replay survives list removal.
      ('private.write_field_booth_deferral(uuid,uuid,uuid,jsonb)',
       $old$if v_kind='schedule' then$old$,
       $new$if v_kind = 'save' and v_slot not in ('general', 'signing') and not (
    v_event.deferral_mode = 'multi' and exists (
      select 1 from jsonb_array_elements(v_event.deferral_lists) item where item->>'id' = v_slot
    )
  ) then
    raise exception 'Unknown deferral list.' using errcode = '22023';
  end if;
  if v_kind='schedule' then$new$),
      ('private.write_field_booth_deferral(uuid,uuid,uuid,jsonb)',
       $old$if v_slot = 'signing' and not v_manage$old$,
       $new$if v_slot <> 'general' and not v_manage$new$),
      ('private.write_field_booth_deferral(uuid,uuid,uuid,jsonb)',
       $old$if v_slot = 'signing' then$old$,
       $new$if v_slot <> 'general' then$new$)
    ) as patches(signature, anchor, replacement)
  loop
    v_definition := pg_get_functiondef(v_patch.signature::regprocedure);
    if cardinality(string_to_array(v_definition, v_patch.anchor)) <> 2 then
      raise exception 'Expected one patch anchor in %: %', v_patch.signature, v_patch.anchor;
    end if;
    execute replace(v_definition, v_patch.anchor, v_patch.replacement);
  end loop;
end $patch$;

notify pgrst, 'reload schema';
