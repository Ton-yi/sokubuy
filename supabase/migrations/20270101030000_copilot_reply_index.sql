-- Distinguish identical proposals in different batches during cross-device synchronization.
-- The existing thread-scoped RPCs serialize this value only for the owning user.
begin;
set local lock_timeout = '5s';

create or replace function private.ai_copilot_message_json(m private.ai_copilot_messages)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', m.id, 'threadId', m.thread_id, 'role', m.role, 'content', m.content,
    'attachments', m.attachments, 'navActions', m.nav_actions,
    'proposal', m.proposal, 'proposalStatus', m.proposal_status, 'executedResult', m.executed_result,
    'sourceMessageId', m.source_message_id, 'replyIndex', m.reply_index,
    'sourceAttachments', coalesce((
      select q.attachments from private.ai_copilot_messages q
      where q.id = m.source_message_id and q.user_id = m.user_id and q.thread_id = m.thread_id and q.role = 'user'
    ), '[]'::jsonb),
    'createdAt', m.created_at, 'updatedAt', m.updated_at
  )
$$;
revoke all on function private.ai_copilot_message_json(private.ai_copilot_messages)
  from public, anon, authenticated, service_role;

commit;
