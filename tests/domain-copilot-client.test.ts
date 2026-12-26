import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { appendCopilotReply, invokeSokubuyCopilot } from '../src/lib/ai-copilot.ts';
import { createReplyAttempt } from '../src/lib/copilot-replies.ts';

const userId = randomUUID(), threadId = randomUUID(), sourceId = randomUUID(), previewEventId = randomUUID();
const auth = { async getSession() { return { data: { session: { user: { id: userId }, access_token: 'test' } } }; } };

test('two cloud drafts survive a lost save acknowledgement with one model call and their original attachment', async () => {
  const proposals = ['A', 'B'].map(boothCode => ({ kind: 'task_batch_proposal', items: [], boothCode }));
  const messages = proposals.map(proposal => ({ id: randomUUID(), threadId, proposal, role: 'assistant',
    sourceMessageId: sourceId, sourceAttachments: [{ path: 'eighth.jpg' }], proposalStatus: 'pending' }));
  let charges = 0, saves = 0;
  const client = {
    auth,
    functions: { async invoke(name: string, { body }: { body: { previewEventId: string } }) {
      charges++;
      assert.equal(name, 'sokubuy-copilot');
      assert.equal(body.previewEventId, previewEventId);
      return { data: { reply: 'Drafts', proposals, proposal: proposals[0] } };
    } },
    rpc(name: string, args: Record<string, unknown>) {
      assert.equal(name, 'ai_copilot_append_reply');
      assert.equal(args.p_source_message_id, sourceId);
      assert.deepEqual(args.p_proposals, proposals);
      return { setHeader: async () => ++saves === 1 ? { error: { message: 'lost response' } } : { data: { messages } } };
    },
  } as unknown as SupabaseClient;
  const attempt = createReplyAttempt(
    () => invokeSokubuyCopilot(client, userId, { message: 'Order', previewEventId }),
    answer => appendCopilotReply(client, userId, threadId, sourceId, answer),
  );
  await assert.rejects(attempt, /COPILOT_APPEND_FAILED/);
  const saved = await attempt();
  assert.deepEqual(saved.map(row => row.proposal?.boothCode), ['A', 'B']);
  assert.equal(saved[1].sourceAttachments?.[0].path, 'eighth.jpg');
  assert.equal(charges, 1);
  assert.equal(saves, 2);
});

test('Copilot translates policy, quota, and unsettled refund responses without conflating them', async () => {
  for (const [status, detail, expected] of [
    [403, { targetEventAccess: 'unjoined_team_event' }, 'JOIN_REQUIRED'],
    [403, { error: 'team_required' }, 'TEAM_REQUIRED'],
    [429, { error: 'rate_limited' }, 'RATE_LIMITED'],
    [429, { error: 'quota_exceeded' }, 'QUOTA_EXCEEDED'],
    [503, { error: 'quota_refund_pending' }, 'REFUND_PENDING'],
  ] as const) {
    const client = { auth, functions: { invoke: async () => ({
      error: { context: Response.json(detail, { status }) },
    }) } } as unknown as SupabaseClient;
    await assert.rejects(invokeSokubuyCopilot(client, userId, { message: 'Order' }), { message: expected });
  }
});
