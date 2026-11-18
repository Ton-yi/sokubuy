-- Distinguish hall names in historical chat without changing messages or target access.
begin;

create or replace function private.field_chat_message_json(m public.field_chat_messages,p_actor uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'id',m.id,'roomId',m.room_id,'sequence',m.sequence::text,'authorId',m.author_id,'authorName',m.author_name,
    'body',m.body,'kind',m.kind,
    'taskId',case when scope.can_read_task then m.task_id end,
    'taskLabel',case when scope.can_read_task then m.task_label end,
    'referenceKind',case when scope.can_read_task and m.booth_reference then 'booth' end,
    'taskRestricted',not scope.can_read_task,
    'mark',marks.targets->0,'marks',coalesce(marks.targets,'[]'::jsonb),
    'images',m.image_paths,'mentionLabels',m.mention_labels,'createdAt',m.created_at,
    -- The writer appends one original display label per hall after all other targets.
    -- A hall may have one delivery row per date. Only its saved label is visible here.
    'hallMentionLabels',case when cardinality(m.mention_labels)=0 then '{}'::text[] else (
      select m.mention_labels[cardinality(m.mention_labels)-count(distinct h.hall_id)::integer+1:]
      from private.field_chat_hall_mentions h
      where (h.team_id,h.event_id,h.message_id)=(m.team_id,m.event_id,m.id)
    ) end,
    'mentioned',m.author_id<>p_actor and (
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

commit;
