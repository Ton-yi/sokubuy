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
       $new$if p_slot is not null and p_slot <> 'general' then return; end if;$new$)
    ) as patches(signature, anchor, replacement)
  loop
    v_definition := pg_get_functiondef(v_patch.signature::regprocedure);
    if cardinality(string_to_array(v_definition, v_patch.anchor)) <> 2 then
      raise exception 'Expected one patch anchor in %: %', v_patch.signature, v_patch.anchor;
    end if;
    execute replace(v_definition, v_patch.anchor, v_patch.replacement);
  end loop;
end $patch$;

create or replace function private.write_field_booth_deferral(p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_command jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_actor uuid:=private.member_actor(); v_manage boolean; v_event public.events%rowtype;
  v_slot text:=coalesce(p_command->>'deferralKind','general');
  v_kind text:=p_command->>'kind'; v_receipt private.field_deferral_receipts%rowtype;
  v_current public.field_booth_deferrals%rowtype; v_old public.field_deferrals%rowtype; v_loc private.field_task_locations%rowtype;
  v_task uuid:=(p_command->>'taskId')::uuid; v_booth uuid:=(p_command->>'boothId')::uuid;
  v_legacy uuid:=(p_command->>'legacyTaskId')::uuid; v_revision bigint:=(p_command->>'revision')::bigint;
  v_has_source_kind boolean:=(p_command ? 'expectedSourceKind') and p_command->'expectedSourceKind' <> 'null'::jsonb;
  v_has_source_rev boolean:=(p_command ? 'expectedSourceRevision') and p_command->'expectedSourceRevision' <> 'null'::jsonb;
  v_has_preserve boolean:=(p_command ? 'preserveRecipient') and p_command->'preserveRecipient' <> 'null'::jsonb;
  v_expected_source_kind text;
  v_expected_source_revision bigint;
  v_preserve_recipient boolean:=false;
  v_source_recipient uuid;
  v_next_recipient uuid;
  v_now timestamptz;
  v_due timestamptz; v_lead integer; v_template text; v_note text; v_resolution text;
  v_audience text; v_user uuid; v_venue uuid; v_owner uuid; v_existing_revision bigint; v_versions jsonb;
begin
  if jsonb_typeof(p_command) is distinct from 'object' or p_operation_id is null
    or pg_column_size(case when v_kind='resolve_complete' then p_command-'taskVersions' else p_command end)>8192
    or ((p_command ? 'deferralKind') and jsonb_typeof(p_command->'deferralKind') not in ('string', 'null'))
    or v_slot collate "C" !~ '^[a-z][a-z0-9_-]{1,31}$' or (v_slot <> 'general' and v_legacy is not null)
    or v_kind is null or v_kind not in ('save','resolve','resolve_complete','schedule')
    or v_kind='resolve_complete' and (p_command->>'resolution' is distinct from 'signed'
      or jsonb_typeof(p_command->'taskVersions') is distinct from 'object')
    or v_has_source_kind <> v_has_source_rev
    or ((v_has_source_kind or v_has_preserve) and v_kind <> 'save') then
    raise exception 'Invalid booth follow-up.' using errcode='22023';
  end if;
  if v_has_source_kind then
    if jsonb_typeof(p_command->'expectedSourceKind') <> 'string'
      or (p_command->>'expectedSourceKind') collate "C" !~ '^[a-z][a-z0-9_-]{1,31}$'
      or jsonb_typeof(p_command->'expectedSourceRevision') not in ('string', 'number')
      or (p_command->>'expectedSourceRevision') collate "C" !~ '^[1-9][0-9]*$' then
      raise exception 'Invalid source follow-up guard.' using errcode='22023';
    end if;
    v_expected_source_kind := p_command->>'expectedSourceKind';
    v_expected_source_revision := (p_command->>'expectedSourceRevision')::bigint;
  end if;
  if v_has_preserve then
    if jsonb_typeof(p_command->'preserveRecipient') <> 'boolean' then
      raise exception 'Invalid preserveRecipient flag.' using errcode='22023';
    end if;
    v_preserve_recipient := (p_command->>'preserveRecipient')::boolean;
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not private.can_write_field_deferrals(p_team_id,p_event_id,v_actor) then raise exception 'Activity unavailable.' using errcode='42501'; end if;
  select * into strict v_event from public.events where (team_id,id)=(p_team_id,p_event_id);
  v_manage:=coalesce((private.member_access(p_team_id,p_event_id,v_actor)->>'canManage')::boolean,false);
  if v_kind <> 'schedule' and v_booth is not null then
    perform pg_advisory_xact_lock(hashtextextended('field_booth_deferrals:' || p_team_id::text || ':' || p_event_id::text || ':' || v_booth::text, 0));
  end if;
  select * into v_receipt from private.field_deferral_receipts where (team_id,event_id,operation_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if v_receipt.actor_id<>v_actor or v_receipt.command is distinct from p_command then
      raise exception 'Follow-up operation already used.' using errcode='22023';
    end if;
    return private.get_field_booth_deferrals(p_team_id,p_event_id);
  end if;
  if v_kind='schedule' then
    perform private.write_field_deferral(p_team_id,p_event_id,p_operation_id,p_command);
    select * into strict v_event from public.events where (team_id,id)=(p_team_id,p_event_id);
    if exists(select 1 from public.field_booth_deferrals d where (d.team_id,d.event_id)=(p_team_id,p_event_id) and d.resolution is null
      and not private.field_deferral_time_allowed(v_event,d.event_day,d.due_at)) then
      raise exception 'A booth follow-up falls outside the new schedule.' using errcode='22023';
    end if;
    return private.get_field_booth_deferrals(p_team_id,p_event_id);
  end if;
  select * into v_current from public.field_booth_deferrals d where (d.team_id,d.event_id,d.booth_id)=(p_team_id,p_event_id,v_booth) and d.deferral_kind=v_slot;
  -- Allow updating an already-active residual custom-list deferral even after mode downgrade,
  -- while continuing to reject creating a new deferral in a non-configured or non-multi custom list.
  if v_kind = 'save' and v_slot not in ('general', 'signing')
    and not (v_current.id is not null and v_current.resolution is null)
    and not (
      v_event.deferral_mode = 'multi' and exists (
        select 1 from jsonb_array_elements(v_event.deferral_lists) item where item->>'id' = v_slot
      )
    ) then
    raise exception 'Unknown deferral list.' using errcode = '22023';
  end if;
  select * into v_loc from private.field_task_locations l where (l.team_id,l.event_id,l.task_id)=(p_team_id,p_event_id,v_task)
    and l.archived_at is null;
  if not found and v_current.id=v_task then
    v_loc.event_day:=v_current.event_day; v_loc.booth_group_id:=v_current.booth_id;
    v_loc.hall_id:=v_current.hall_id; v_loc.map_id:=v_current.map_id; v_loc.booth_code:=v_current.booth_code;
  end if;
  if v_loc.booth_group_id is null or v_booth is distinct from v_loc.booth_group_id or not (p_command ? 'eventDay')
    or (p_command->>'eventDay')::date is distinct from v_loc.event_day
    or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_loc.event_day) then
    raise exception 'Booth unavailable.' using errcode='42501';
  end if;
  if v_legacy is not null then
    select d.* into v_old from public.field_deferrals d join private.field_task_locations l
      on (l.team_id,l.event_id,l.task_id)=(d.team_id,d.event_id,d.task_id)
      where (d.team_id,d.event_id,d.task_id,l.booth_group_id)=(p_team_id,p_event_id,v_legacy,v_booth)
        and l.event_day is not distinct from v_loc.event_day and l.archived_at is null and d.removed_at is null;
    if not found then raise exception 'Follow-up changed.' using errcode='PT409'; end if;
    v_owner:=v_old.recipient_id; v_existing_revision:=v_old.revision;
  elsif v_current.id is not null and v_current.resolution is null then
    v_owner:=v_current.recipient_id; v_existing_revision:=v_current.revision;
  elsif v_slot='general' and exists(select 1 from private.field_booth_deferral_entries d where
      (team_id,event_id,booth_id)=(p_team_id,p_event_id,v_booth) and d.legacy and d.resolution is null) then
    raise exception 'Follow-up changed.' using errcode='PT409';
  end if;
  if v_owner is not null and v_owner<>v_actor and not v_manage then
    raise exception 'Follow-up belongs to another participant.' using errcode='42501';
  end if;
  if v_revision is distinct from v_existing_revision or (v_kind in ('resolve','resolve_complete') and v_existing_revision is null)
    or (v_kind='save' and v_legacy is not null and v_current.id is not null and v_current.resolution is null) then
    raise exception 'Follow-up changed.' using errcode='PT409';
  end if;
  if v_kind in ('resolve','resolve_complete') then
    v_resolution:=p_command->>'resolution';
    if v_resolution is null or v_resolution not in ('signed','cancelled') then raise exception 'Invalid follow-up outcome.' using errcode='22023'; end if;
    if v_kind='resolve_complete' then
      select coalesce(jsonb_object_agg(t.id::text,t.version::text),'{}'::jsonb) into v_versions
      from private.field_task_locations l join public.booth_tasks t on t.id=l.task_id
      where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,v_booth)
        and l.event_day is not distinct from v_loc.event_day and l.archived_at is null;
      if v_versions is distinct from p_command->'taskVersions' then
        raise exception 'Booth membership or tasks changed.' using errcode='PT409';
      end if;
      perform private.complete_field_booth_tasks(p_team_id,p_event_id,v_actor,null,v_booth,v_loc.event_day,null,true);
      perform private.resolve_open_booth_deferrals(p_team_id,p_event_id,v_booth,v_loc.event_day,v_actor,'signed',v_slot);
    elsif v_legacy is not null then
      perform private.write_field_deferral(p_team_id,p_event_id,gen_random_uuid(),jsonb_build_object('kind','resolve','taskId',v_legacy,
        'revision',v_revision,'resolution',v_resolution));
    else
      update public.field_booth_deferrals set revision=revision+1,resolution=v_resolution,resolved_at=clock_timestamp()
        where (team_id,event_id,booth_id)=(p_team_id,p_event_id,v_booth) and deferral_kind=v_slot;
    end if;
  else
    v_due:=(p_command->>'dueAt')::timestamptz; v_lead:=(p_command->>'leadMinutes')::integer;
    v_template:=btrim(p_command->>'messageTemplate'); v_note:=coalesce(btrim(p_command->>'signingNote'),'');
    v_audience:=p_command->'audience'->>'kind'; v_user:=(p_command->'audience'->>'userId')::uuid; v_venue:=(p_command->'audience'->>'venueId')::uuid;
    if not private.field_deferral_time_allowed(v_event,v_loc.event_day,v_due) or v_lead is null or v_lead not between 0 and 45 or v_lead%5<>0
      or v_template is null or length(v_template) not between 1 and 300 or length(v_note)>500 or v_audience is null or v_audience not in ('self','all','person','venue')
      or (v_audience='person') is distinct from (v_user is not null) or (v_audience='venue') is distinct from (v_venue is not null) then
      raise exception 'Invalid follow-up time or audience.' using errcode='22023';
    end if;
    if v_user is not null and not private.can_view_event_day_reminders(p_team_id,p_event_id,v_user,v_loc.event_day)
      or v_venue is not null and not exists(select 1 from public.event_maps m join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
        where (m.team_id,m.event_id,h.venue_id)=(p_team_id,p_event_id,v_venue) and m.event_day is not distinct from v_loc.event_day) then
      raise exception 'Reminder audience unavailable.' using errcode='22023';
    end if;

    -- Changing queues also resolves the previous recipient's reminder.
    if not v_manage and exists (
      select 1 from public.field_booth_deferrals d
      where (d.team_id, d.event_id, d.booth_id) = (p_team_id, p_event_id, v_booth)
        and d.deferral_kind <> v_slot and d.resolution is null and d.recipient_id <> v_actor
    ) then
      raise exception 'Follow-up belongs to another participant.' using errcode = '42501';
    end if;
    if v_slot <> 'general' and not v_manage and exists (
      select 1 from public.field_deferrals d join private.field_task_locations l
        on (l.team_id, l.event_id, l.task_id) = (d.team_id, d.event_id, d.task_id)
      where (l.team_id, l.event_id, l.booth_group_id) = (p_team_id, p_event_id, v_booth)
        and l.event_day is not distinct from v_loc.event_day and l.archived_at is null
        and d.removed_at is null and d.recipient_id <> v_actor
    ) then
      raise exception 'Follow-up belongs to another participant.' using errcode = '42501';
    end if;

    if v_expected_source_kind is not null then
      select d.recipient_id into v_source_recipient
      from public.field_booth_deferrals d
      where (d.team_id, d.event_id, d.booth_id) = (p_team_id, p_event_id, v_booth)
        and d.resolution is null
        and d.deferral_kind = v_expected_source_kind
        and d.revision = v_expected_source_revision;
      if not found and v_expected_source_kind = 'general' then
        select d.recipient_id into v_source_recipient
        from public.field_deferrals d join private.field_task_locations l
          on (l.team_id, l.event_id, l.task_id) = (d.team_id, d.event_id, d.task_id)
        where (l.team_id, l.event_id, l.booth_group_id) = (p_team_id, p_event_id, v_booth)
          and l.event_day is not distinct from v_loc.event_day and l.archived_at is null
          and d.removed_at is null and d.revision = v_expected_source_revision
        limit 1;
      end if;
      if not found then
        raise exception 'Follow-up changed.' using errcode = 'PT409';
      end if;
    elsif v_preserve_recipient then
      v_source_recipient := v_owner;
      if v_source_recipient is null then
        select d.recipient_id into v_source_recipient
        from public.field_booth_deferrals d
        where (d.team_id, d.event_id, d.booth_id) = (p_team_id, p_event_id, v_booth)
          and d.resolution is null
        limit 1;
      end if;
      if v_source_recipient is null then
        select d.recipient_id into v_source_recipient
        from public.field_deferrals d join private.field_task_locations l
          on (l.team_id, l.event_id, l.task_id) = (d.team_id, d.event_id, d.task_id)
        where (l.team_id, l.event_id, l.booth_group_id) = (p_team_id, p_event_id, v_booth)
          and l.event_day is not distinct from v_loc.event_day and l.archived_at is null
          and d.removed_at is null
        limit 1;
      end if;
    end if;

    v_next_recipient := case
      when v_preserve_recipient then coalesce(v_source_recipient, v_owner, v_actor)
      when v_audience = 'self' then v_actor
      else coalesce(v_owner, v_actor)
    end;

    update public.field_booth_deferrals
      set resolution = 'cancelled', resolved_at = clock_timestamp(), revision = revision + 1
      where (team_id, event_id, booth_id) = (p_team_id, p_event_id, v_booth)
        and deferral_kind <> v_slot
        and resolution is null;

    if v_slot <> 'general' then
      v_now := clock_timestamp();
      with resolved as (
        update public.field_deferrals d
        set removed_at = v_now, updated_at = v_now, revision = d.revision + 1
        from private.field_task_locations l
        where (l.team_id, l.event_id, l.booth_group_id) = (p_team_id, p_event_id, v_booth)
          and l.event_day is not distinct from v_loc.event_day and l.archived_at is null
          and (d.team_id, d.event_id, d.task_id) = (l.team_id, l.event_id, l.task_id) and d.removed_at is null
        returning d.team_id, d.event_id, d.task_id, d.revision, d.signing_note
      )
      insert into private.field_deferral_outcomes(team_id, event_id, task_id, terminal_revision, resolution, resolved_at, resolved_by, signing_note)
        select team_id, event_id, task_id, revision, 'cancelled', v_now, v_actor, signing_note from resolved;
    end if;
    if v_legacy is not null then
      update public.field_deferrals set removed_at=clock_timestamp(),updated_at=clock_timestamp(),revision=revision+1
        where (team_id,event_id,task_id)=(p_team_id,p_event_id,v_legacy);
    end if;
    insert into public.field_booth_deferrals as d(team_id,event_id,booth_id,deferral_kind,id,event_day,map_id,hall_id,booth_code,recipient_id,due_at,lead_minutes,
      message_template,signing_note,audience_kind,audience_user_id,audience_venue_id,revision)
    values(p_team_id,p_event_id,v_booth,v_slot,case when v_legacy is not null and not exists(select 1 from public.field_booth_deferrals prior where prior.id=v_legacy)
        then v_legacy else gen_random_uuid() end,v_loc.event_day,v_loc.map_id,v_loc.hall_id,v_loc.booth_code,
      v_next_recipient,v_due,v_lead,v_template,v_note,v_audience,v_user,v_venue,coalesce(v_revision,0)+1)
    on conflict(team_id,event_id,booth_id,deferral_kind) do update set revision=greatest(d.revision+1,excluded.revision),resolution=null,resolved_at=null,
      event_day=excluded.event_day,map_id=excluded.map_id,hall_id=excluded.hall_id,booth_code=excluded.booth_code,recipient_id=excluded.recipient_id,
      due_at=excluded.due_at,lead_minutes=excluded.lead_minutes,message_template=excluded.message_template,signing_note=excluded.signing_note,
      audience_kind=excluded.audience_kind,audience_user_id=excluded.audience_user_id,audience_venue_id=excluded.audience_venue_id;
  end if;
  insert into private.field_deferral_receipts(team_id,event_id,operation_id,actor_id,command) values(p_team_id,p_event_id,p_operation_id,v_actor,p_command);
  return private.get_field_booth_deferrals(p_team_id,p_event_id);
end $function$;

notify pgrst, 'reload schema';
