import test from 'node:test';
import assert from 'node:assert/strict';
import { createReplyAttempt, resolveReplySource, pendingReplyGroup, priorityForMode, proposalTarget } from '../src/lib/copilot-replies.ts';
import type { CopilotMessage, CopilotProposal } from '../src/lib/ai-copilot.ts';

test('retrying persistence after a lost receipt never pays for a second inference', async () => {
  let charged = 0;
  let persisted = 0;
  const submit = createReplyAttempt(async () => ({ result: ++charged }), async value => {
    if (++persisted === 1) throw new Error('lost receipt');
    return value.result;
  });
  await assert.rejects(submit, /lost receipt/);
  assert.equal(await submit(), 1);
  assert.equal(charged, 1);
  assert.equal(persisted, 2);
});

test('a failed inference can retry and a concurrent click shares the request', async () => {
  let attempts = 0;
  const submit = createReplyAttempt(async () => {
    if (++attempts === 1) throw new Error('upstream unavailable');
    return 'reply';
  }, async text => text);
  await assert.rejects(submit);
  assert.deepEqual(await Promise.all([submit(), submit()]), ['reply', 'reply']);
  assert.equal(attempts, 2);
});

const user = (id: string) => ({ id, role: 'user', threadId: 't', attachments: [{ path: id }] } as CopilotMessage);
const card = (id: string, sourceMessageId?: string) => ({
  id, threadId: 't', sourceMessageId, role: 'assistant', proposal: { items: [] }, proposalStatus: 'pending',
} as unknown as CopilotMessage);

test('interleaved devices resolve only the original attachment and batch only pending siblings', () => {
  const a = user('a'), b = user('b'), first = card('1', 'a'), second = card('2', 'a');
  const rows = [a, b, first, card('3','b'), second, { ...card('4','a'), proposalStatus: 'dismissed' as const }];
  assert.equal(resolveReplySource(rows, first)?.id, 'a');
  assert.deepEqual(pendingReplyGroup(rows, first).map(row => row.id), ['1', '2']);
  assert.equal(resolveReplySource([b, first], first), undefined);
  const old = card('legacy');
  assert.equal(resolveReplySource([a, b, old], old), undefined);
  assert.deepEqual(pendingReplyGroup(rows, old), []);
});

test('priority follows the destination event after switching a draft', () => {
  assert.equal(priorityForMode('must', 'off'), 'normal');
  assert.equal(priorityForMode('casual', 'three_tier'), 'low');
  assert.equal(priorityForMode('must', 'five_tier'), 'must');
});

test('a saved preview requires explicit join until the current workspace confirms write access', () => {
  const preview = { eventId: null, previewEventId: 'e', teamId: 't', targetEventAccess: 'unjoined_team_event',
    canJoinToWrite: true, canManageEvent: false, priorityMode: 'five_tier' } as CopilotProposal;
  assert.deepEqual(proposalTarget(preview, []), { id: 'e', join: true, writable: false, priorityMode: 'five_tier' });
  const joined = { id: 'e', teamId: 't', canManage: true, priorityMode: 'off' as const };
  assert.deepEqual(proposalTarget(preview, [joined]), { id: 'e', join: false, writable: true, priorityMode: 'off' });
  assert.equal(proposalTarget(preview, [{ ...joined, teamId: 'different' }]).writable, false);
  const old = { ...preview, eventId: 'e', previewEventId: null, canManageEvent: true, targetEventAccess: 'writable' as const };
  assert.equal(proposalTarget(old, [{ ...joined, canManage: false }]).writable, false);
  assert.equal(proposalTarget({ ...preview, canJoinToWrite: false }, []).join, false);
});
