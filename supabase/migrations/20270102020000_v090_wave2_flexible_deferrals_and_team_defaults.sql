-- v0.9.0 Wave 2. General is the only required list. Defaults belong to the event.
alter table public.events
  alter column deferral_lists set default '[{"id":"general","name":"","icon":"clock","color":"amber"}]'::jsonb,
  add column deferral_defaults jsonb not null default
    '{"defaultTime":"12:00","timeStep":10,"leadMinutes":0,"reminderTemplate":"{booth} · {time} 的滞后任务到了"}'::jsonb
    check (jsonb_typeof(deferral_defaults) = 'object');

-- Wave 1 stored inactive lists too, and allowed both built-ins to be reordered.
-- Preserve any list that still holds active unresolved booth deferrals and align
-- deferral_mode / dual_deferral_enabled with the retained list count.
with active_kinds as (
  select team_id, event_id, array_agg(distinct deferral_kind) as kinds
  from public.field_booth_deferrals
  where resolution is null
  group by team_id, event_id
), previous as (
  select e.team_id, e.id, e.deferral_mode, e.deferral_lists,
    coalesce(ak.kinds, '{}'::text[]) as active_kinds,
    coalesce(jsonb_path_query_first(e.deferral_lists, '$[*] ? (@.id == "general")'),
      '{"id":"general","name":"","icon":"clock","color":"amber"}'::jsonb) as general,
    coalesce(jsonb_path_query_first(e.deferral_lists, '$[*] ? (@.id == "signing")'),
      '{"id":"signing","name":"","icon":"pen","color":"violet"}'::jsonb) as signing
  from public.events e
  left join active_kinds ak on (ak.team_id, ak.event_id) = (e.team_id, e.id)
), kept as (
  select p.team_id, p.id, p.deferral_mode,
    case p.deferral_mode
      when 'single' then
        jsonb_build_array(p.general)
        || case when 'signing' = any(p.active_kinds) then jsonb_build_array(p.signing) else '[]'::jsonb end
        || coalesce((
          select jsonb_agg(item order by ord)
          from jsonb_array_elements(p.deferral_lists) with ordinality as lists(item, ord)
          where item->>'id' not in ('general', 'signing')
            and (item->>'id') = any(p.active_kinds)
        ), '[]'::jsonb)
      when 'dual' then
        jsonb_build_array(p.general, p.signing)
        || coalesce((
          select jsonb_agg(item order by ord)
          from jsonb_array_elements(p.deferral_lists) with ordinality as lists(item, ord)
          where item->>'id' not in ('general', 'signing')
            and (item->>'id') = any(p.active_kinds)
        ), '[]'::jsonb)
      else
        coalesce((
          select jsonb_agg(item order by (item->>'id' <> 'general'), ord)
          from jsonb_array_elements(p.deferral_lists) with ordinality as lists(item, ord)
        ), jsonb_build_array(p.general))
    end as lists
  from previous p
), backfill as (
  select team_id, id, lists,
    case
      when deferral_mode = 'multi' then 'multi'
      when jsonb_array_length(lists) <= 1 then 'single'
      when jsonb_array_length(lists) = 2 then 'dual'
      else 'multi'
    end as next_mode
  from kept
)
update public.events e set
  deferral_lists = b.lists,
  deferral_mode = b.next_mode,
  dual_deferral_enabled = (b.next_mode <> 'single')
from backfill b
where (e.team_id, e.id) = (b.team_id, b.id)
  and (e.deferral_lists is distinct from b.lists
    or e.deferral_mode is distinct from b.next_mode
    or e.dual_deferral_enabled is distinct from (b.next_mode <> 'single'));

create or replace function private.normalize_event_deferral_lists(p_lists jsonb)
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
  if jsonb_array_length(p_lists) < 1 then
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
  if not ('general' = any(v_ids)) then
    raise exception 'Built-in deferral lists cannot be deleted.' using errcode = '22023';
  end if;
  if v_ids[1] is distinct from 'general' then
    raise exception 'General deferral list must be first.' using errcode = '22023';
  end if;
  return v_result;
end $$;
revoke all on function private.normalize_event_deferral_lists(jsonb) from public, anon, authenticated, service_role;

create or replace function private.normalize_event_deferral_defaults(p_defaults jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  v_default_time text := p_defaults->>'defaultTime';
  v_time_step integer;
  v_lead_minutes integer;
  v_template text := p_defaults->>'reminderTemplate';
begin
  if jsonb_typeof(p_defaults) is distinct from 'object' then
    raise exception 'Expected a deferral defaults object.' using errcode = '22023';
  end if;
  if p_defaults - array['defaultTime','timeStep','leadMinutes','reminderTemplate'] <> '{}'::jsonb
    or jsonb_typeof(p_defaults->'defaultTime') is distinct from 'string'
    or v_default_time collate "C" !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    or jsonb_typeof(p_defaults->'timeStep') is distinct from 'number'
    or (p_defaults->>'timeStep') collate "C" !~ '^(5|10|15)$'
    or jsonb_typeof(p_defaults->'leadMinutes') is distinct from 'number'
    or (p_defaults->>'leadMinutes') collate "C" !~ '^(0|5|10|15|20|25|30|35|40|45)$'
    or jsonb_typeof(p_defaults->'reminderTemplate') is distinct from 'string'
    or v_template collate "C" ~ '[[:cntrl:]]' or char_length(v_template) > 240 then
    raise exception 'Invalid deferral defaults.' using errcode = '22023';
  end if;
  v_time_step := (p_defaults->>'timeStep')::integer;
  v_lead_minutes := (p_defaults->>'leadMinutes')::integer;
  v_template := btrim(v_template);
  if v_template = '' then
    v_template := '{booth} · {time} 的滞后任务到了';
  end if;
  return jsonb_build_object('defaultTime', v_default_time, 'timeStep', v_time_step,
    'leadMinutes', v_lead_minutes, 'reminderTemplate', v_template);
end $$;
revoke all on function private.normalize_event_deferral_defaults(jsonb) from public, anon, authenticated, service_role;

create or replace function public.update_event_preferences(p_team_id uuid, p_event_id uuid, p_preferences jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_event public.events%rowtype;
  v_next_mode text;
  v_next_dual boolean;
  v_next_lists jsonb;
  v_next_defaults jsonb;
  v_derived_mode text;
  v_expected_ids text[];
  v_current_ids text[];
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
      when key = 'expectedDeferralListIds' then jsonb_typeof(value) <> 'array'
      when key = 'deferralDefaults' then jsonb_typeof(value) <> 'object'
      else true
    end
  ) then
    raise exception 'Invalid event preference.' using errcode = '22023';
  end if;

  select * into strict v_event from public.events where (team_id, id) = (p_team_id, p_event_id);
  if p_preferences ? 'expectedDeferralListIds' then
    if jsonb_array_length(p_preferences->'expectedDeferralListIds') not between 1 and 12
      or exists (
        select 1 from jsonb_array_elements(p_preferences->'expectedDeferralListIds') elem
        where jsonb_typeof(elem) <> 'string' or (elem #>> '{}') collate "C" !~ '^[a-z][a-z0-9_-]{1,31}$'
      ) then
      raise exception 'Invalid expected deferral list IDs.' using errcode = '22023';
    end if;
    select array_agg(elem #>> '{}' order by ord) into v_expected_ids
      from jsonb_array_elements(p_preferences->'expectedDeferralListIds') with ordinality as t(elem, ord);
    if (select count(distinct id) from unnest(v_expected_ids) id) <> cardinality(v_expected_ids) then
      raise exception 'Invalid expected deferral list IDs.' using errcode = '22023';
    end if;
    select coalesce(array_agg(item->>'id' order by ord), '{}'::text[]) into v_current_ids
      from jsonb_array_elements(v_event.deferral_lists) with ordinality as t(item, ord);
    if v_current_ids is distinct from v_expected_ids then
      raise exception 'Deferral list membership changed.' using errcode = 'PT409';
    end if;
  end if;
  v_next_mode := v_event.deferral_mode;
  v_next_dual := v_event.dual_deferral_enabled;
  v_next_lists := v_event.deferral_lists;
  v_next_defaults := v_event.deferral_defaults;
  if p_preferences ? 'deferralDefaults' then
    v_next_defaults := private.normalize_event_deferral_defaults(p_preferences->'deferralDefaults');
  end if;

  if p_preferences ? 'deferralLists' then
    v_next_lists := private.normalize_event_deferral_lists(p_preferences->'deferralLists');
    v_derived_mode := case jsonb_array_length(v_next_lists) when 1 then 'single' when 2 then 'dual' else 'multi' end;
    if (p_preferences ? 'deferralMode' and p_preferences->>'deferralMode' <> v_derived_mode)
      or (p_preferences ? 'dualDeferralEnabled' and (p_preferences->>'dualDeferralEnabled')::boolean <> (v_derived_mode <> 'single')) then
      raise exception 'Conflicting deferral preferences.' using errcode = '22023';
    end if;
    v_next_mode := v_derived_mode;
    v_next_dual := v_derived_mode <> 'single';
  elsif p_preferences ? 'deferralMode' or p_preferences ? 'dualDeferralEnabled' then
    -- Legacy switches can request multi before the first custom list exists.
    if p_preferences ? 'deferralMode' then
      v_next_mode := p_preferences->>'deferralMode';
      v_next_dual := v_next_mode <> 'single';
      if p_preferences ? 'dualDeferralEnabled' and (p_preferences->>'dualDeferralEnabled')::boolean <> v_next_dual then
        raise exception 'Conflicting deferral preferences.' using errcode = '22023';
      end if;
    else
      v_next_dual := (p_preferences->>'dualDeferralEnabled')::boolean;
      v_next_mode := case when not v_next_dual then 'single' when v_event.deferral_mode = 'multi' then 'multi' else 'dual' end;
    end if;
    if v_next_mode = 'single' then
      v_next_lists := jsonb_build_array(v_next_lists->0);
    elsif jsonb_array_length(v_next_lists) < 2 then
      v_next_lists := v_next_lists || '{"id":"signing","name":"","icon":"pen","color":"violet"}'::jsonb;
    elsif v_next_mode = 'dual' and jsonb_array_length(v_next_lists) > 2 then
      v_next_lists := jsonb_build_array(v_next_lists->0,
        coalesce(jsonb_path_query_first(v_next_lists, '$[*] ? (@.id == "signing")'), v_next_lists->1));
    end if;
  end if;

  if p_preferences ? 'deferralLists' or v_next_lists is distinct from v_event.deferral_lists then
    select array_agg(item->>'id') into v_valid_ids from jsonb_array_elements(v_next_lists) item;
    perform 1 from public.field_booth_deferrals
      where (team_id, event_id) = (p_team_id, p_event_id) order by booth_id, deferral_kind for update;

    -- Return the booth to normal todo. Keep the original slot, delivery ID and terminal revision.
    update public.field_booth_deferrals
      set resolution = 'cancelled', resolved_at = clock_timestamp(), revision = revision + 1
      where (team_id, event_id) = (p_team_id, p_event_id)
        and resolution is null and deferral_kind <> all(v_valid_ids);

    if exists (
      select 1 from public.field_booth_deferrals
      where (team_id, event_id) = (p_team_id, p_event_id)
        and resolution is null and deferral_kind <> all(v_valid_ids)
    ) then
      raise exception 'Deferral list membership changed.' using errcode = 'PT409';
    end if;
  end if;

  update public.events e set
    assignment_enabled = coalesce((p_preferences->>'assignmentEnabled')::boolean, e.assignment_enabled),
    ai_booth_note_enabled = coalesce((p_preferences->>'aiBoothNoteEnabled')::boolean, e.ai_booth_note_enabled),
    dual_deferral_enabled = v_next_dual, deferral_mode = v_next_mode, deferral_lists = v_next_lists,
    deferral_defaults = v_next_defaults,
    require_task_products = coalesce((p_preferences->>'requireTaskProducts')::boolean, e.require_task_products),
    map_booth_hyphenated = coalesce((p_preferences->>'mapBoothHyphenated')::boolean, e.map_booth_hyphenated)
  where (e.team_id, e.id) = (p_team_id, p_event_id)
  returning jsonb_build_object(
    'assignmentEnabled', e.assignment_enabled, 'aiBoothNoteEnabled', e.ai_booth_note_enabled,
    'dualDeferralEnabled', e.dual_deferral_enabled, 'requireTaskProducts', e.require_task_products,
    'mapBoothHyphenated', e.map_booth_hyphenated, 'deferralMode', e.deferral_mode, 'deferralLists', e.deferral_lists,
    'deferralDefaults', e.deferral_defaults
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
       $old$'deferralLists', e.deferral_lists,$old$,
       $new$'deferralLists', e.deferral_lists, 'deferralDefaults', e.deferral_defaults,$new$),
      ('private.list_my_access_spaces()',
       $old$'deferralLists', e.deferral_lists,$old$,
       $new$'deferralLists', e.deferral_lists, 'deferralDefaults', e.deferral_defaults,$new$),
      ('private.list_team_activity_directory(uuid)',
       $old$'deferralLists', e.deferral_lists,$old$,
       $new$'deferralLists', e.deferral_lists, 'deferralDefaults', e.deferral_defaults,$new$),
      ('private.get_field_booth_deferrals(uuid,uuid)',
       $old$'deferralLists', e.deferral_lists,$old$,
       $new$'deferralLists', e.deferral_lists, 'deferralDefaults', e.deferral_defaults,$new$),
      ('public.get_field_sync_watermarks(uuid,uuid)',
       $old$e.map_booth_hyphenated, e.deferral_mode, e.deferral_lists,$old$,
       $new$e.map_booth_hyphenated, e.deferral_mode, e.deferral_lists, e.deferral_defaults,$new$),
      ('public.get_field_sync_watermarks(uuid,uuid)',
       $old$e.deferral_mode, e.deferral_lists, e.field_schedule_revision,$old$,
       $new$e.deferral_mode, e.deferral_lists, e.deferral_defaults, e.field_schedule_revision,$new$),
      -- Only change membership validation, after receipt replay and before any slot writes.
      ('private.write_field_booth_deferral(uuid,uuid,uuid,jsonb)',
       $old$  -- Allow updating an already-active residual custom-list deferral even after mode downgrade,
  -- while continuing to reject creating a new deferral in a non-configured or non-multi custom list.
  if v_kind = 'save' and v_slot not in ('general', 'signing')
    and not (v_current.id is not null and v_current.resolution is null)
    and not (
      v_event.deferral_mode = 'multi' and exists (
        select 1 from jsonb_array_elements(v_event.deferral_lists) item where item->>'id' = v_slot
      )
    ) then$old$,
       $new$  if v_kind = 'save' and not exists (
    select 1 from jsonb_array_elements(v_event.deferral_lists) item where item->>'id' = v_slot
  ) then$new$)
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
