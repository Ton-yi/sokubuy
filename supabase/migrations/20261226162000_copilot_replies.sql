-- Save one response per user turn. Each proposal retains its own message, lease and receipt.
begin;
set local lock_timeout = '5s';

create or replace function private.ai_copilot_attachments_valid(
  p_user_id uuid, p_thread_id uuid, p_attachments jsonb
) returns boolean language sql immutable set search_path = '' as $$
  select case
    when jsonb_typeof(p_attachments) is distinct from 'array' then false
    when jsonb_array_length(p_attachments) > 8 then false
    else (
      select count(*) filter (
        where jsonb_typeof(item) = 'object'
          and item->>'bucket' = 'stallrun-copilot-images'
          and jsonb_typeof(item->'path') = 'string'
          and private.ai_copilot_image_path(p_user_id, p_thread_id, item->>'path')
          and (not (item ? 'mimeType') or item->>'mimeType' in ('image/jpeg','image/png','image/webp'))
      ) = jsonb_array_length(p_attachments)
      from jsonb_array_elements(p_attachments) as items(item)
    )
  end
$$;

alter table private.ai_copilot_messages
  add column source_message_id uuid references private.ai_copilot_messages(id) on delete cascade,
  add column reply_index smallint,
  add constraint ai_copilot_reply_index_check check (
    (source_message_id is null and reply_index is null) or
    (role = 'assistant' and source_message_id is not null and reply_index is not null and reply_index between 0 and 7)
  );
create unique index ai_copilot_one_reply_per_turn
  on private.ai_copilot_messages(source_message_id, reply_index) where source_message_id is not null;

create function private.ai_copilot_message_json(m private.ai_copilot_messages)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', m.id, 'threadId', m.thread_id, 'role', m.role, 'content', m.content,
    'attachments', m.attachments, 'navActions', m.nav_actions,
    'proposal', m.proposal, 'proposalStatus', m.proposal_status, 'executedResult', m.executed_result,
    'sourceMessageId', m.source_message_id,
    'sourceAttachments', coalesce((
      select q.attachments from private.ai_copilot_messages q
      where q.id = m.source_message_id and q.user_id = m.user_id and q.thread_id = m.thread_id and q.role = 'user'
    ), '[]'::jsonb),
    'createdAt', m.created_at, 'updatedAt', m.updated_at
  )
$$;
revoke all on function private.ai_copilot_message_json(private.ai_copilot_messages)
  from public, anon, authenticated, service_role;

create function public.ai_copilot_append_reply(
  p_thread_id uuid, p_source_message_id uuid, p_content text, p_nav_actions jsonb, p_proposals jsonb
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  actor uuid := private.member_actor();
  draft_count integer;
  saved jsonb;
  replies jsonb;
begin
  -- Same lock order as append_message. Wait for an in-flight append before looking up a retry.
  perform 1 from private.ai_copilot_threads
    where id = p_thread_id and user_id = actor and archived_at is null for update;
  if not found or not exists (
    select 1 from private.ai_copilot_messages
    where id = p_source_message_id and thread_id = p_thread_id and user_id = actor and role = 'user'
  ) then
    raise exception 'Question unavailable.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_proposals) is distinct from 'array' then
    raise exception 'Invalid proposals.' using errcode = '22023';
  end if;
  draft_count := jsonb_array_length(p_proposals);
  if draft_count > 8 or exists (
    select 1 from jsonb_array_elements(p_proposals) p
    where p->>'kind' is distinct from 'task_batch_proposal' or jsonb_typeof(p->'items') is distinct from 'array'
  ) then
    raise exception 'Invalid proposals.' using errcode = '22023';
  end if;
  if not exists (select 1 from private.ai_copilot_messages where source_message_id = p_source_message_id) then
    for i in 0..greatest(draft_count - 1, 0) loop
      saved := public.ai_copilot_append_message(
        p_thread_id, 'assistant', case when i = 0 then p_content else '' end, '[]'::jsonb,
        case when i = 0 then p_nav_actions else '[]'::jsonb end, p_proposals->i, null
      );
      update private.ai_copilot_messages set source_message_id = p_source_message_id, reply_index = i
        where id = (saved->>'id')::uuid and user_id = actor and thread_id = p_thread_id;
    end loop;
  end if;
  select jsonb_agg(private.ai_copilot_message_json(m) order by reply_index) into replies
    from private.ai_copilot_messages m
    where m.source_message_id = p_source_message_id and m.user_id = actor and m.thread_id = p_thread_id;
  return jsonb_build_object('messages', replies);
end;
$$;
revoke all on function public.ai_copilot_append_reply(uuid,uuid,text,jsonb,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.ai_copilot_append_reply(uuid,uuid,text,jsonb,jsonb) to authenticated;

create or replace function public.ai_copilot_list_messages(
  p_thread_id uuid, p_limit integer default 60
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := private.member_actor();
  v_thread private.ai_copilot_threads%rowtype;
  v_messages jsonb;
begin
  if p_thread_id is null then
    raise exception 'Missing thread ID.' using errcode = '22023';
  end if;
  select * into v_thread from private.ai_copilot_threads
    where id = p_thread_id and user_id = actor and archived_at is null;
  if not found then
    raise exception 'Copilot thread unavailable.' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(row_data order by created_at, reply_index, id), '[]'::jsonb)
    into v_messages from (
      select private.ai_copilot_message_json(m) as row_data, m.created_at, m.reply_index, m.id
      from private.ai_copilot_messages m where thread_id = p_thread_id and user_id = actor
      order by m.created_at desc, m.reply_index desc, m.id desc
      limit least(greatest(coalesce(p_limit,60),1),120)
    ) recent;
  return jsonb_build_object('thread', jsonb_build_object(
    'id', v_thread.id, 'title', v_thread.title, 'activeTeamId', v_thread.active_team_id,
    'activeEventId', v_thread.active_event_id, 'updatedAt', v_thread.updated_at
  ), 'messages', v_messages);
end;
$$;
notify pgrst, 'reload schema';
commit;
