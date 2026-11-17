import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { sendFieldChatMessage } from '../src/lib/field-chat.ts';

const id = (tail: number) => '00000000-0000-4000-8000-' + String(tail).padStart(12, '0');
const scope = { teamId: id(1), eventId: id(2), userId: id(3), roomId: id(4), operationId: id(5) };
const hall = { mapId: id(6), hallId: id(7), hallName: '西館', boothId: null, boothNumber: null };
const booth = { ...hall, boothId: id(8), boothNumber: 'A-01' };
const receipt = {
  id: scope.operationId, roomId: scope.roomId, sequence: '9007199254740993',
  authorId: scope.userId, authorName: '林', kind: 'message', body: '',
  taskId: null, taskLabel: null, images: [], mentionLabels: [], mentioned: false, createdAt: '2026-11-18T01:00:00Z',
};

function clientWithRpc(rpc: (name: string, args: Record<string, unknown>) => unknown): SupabaseClient {
  return {
    auth: { async getSession() { return { data: { session: { user: { id: scope.userId }, access_token: 'test-token' } } }; } },
    rpc(name: string, args: Record<string, unknown>) {
      const response = Promise.resolve(rpc(name, args));
      return { setHeader() { return this; }, then: response.then.bind(response) };
    },
  } as unknown as SupabaseClient;
}

test('a mark-only message and its retry send the same operation and deduplicated targets together', async () => {
  const calls: Record<string, unknown>[] = [];
  const client = clientWithRpc((name, args) => {
    assert.equal(name, 'send_field_chat_room_message_with_mark');
    calls.push(args);
    return { data: { ...receipt, mark: hall, marks: [hall, booth] } };
  });
  const input = { ...scope, body: '', markTargets: [hall, booth, hall] };
  const message = await sendFieldChatMessage(client, input);
  await sendFieldChatMessage(client, input);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(calls[0].p_operation_id, scope.operationId);
  assert.equal(calls[0].p_body, '');
  assert.deepEqual(calls[0].p_mark_targets, [{ mapId: hall.mapId, boothId: null }, { mapId: booth.mapId, boothId: booth.boothId }]);
  assert.equal(message.sequence, receipt.sequence);
  assert.deepEqual(message.marks, [hall, booth]);
});

test('a mixed location mark keeps existing reference and mentions, while a plain mention uses the existing procedure', async () => {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const client = clientWithRpc((name, args) => {
    calls.push({ name, args });
    return { data: calls.length === 1
      ? { ...receipt, body: '集合', taskId: id(9), referenceKind: 'booth', mark: hall, marks: [hall] }
      : { ...receipt, body: '集合', mark: null, marks: [] } };
  });
  await sendFieldChatMessage(client, {
    ...scope, body: '集合', taskId: id(9), referenceKind: 'booth',
    markTargets: [hall], mentionHallIds: [hall.hallId], mentionUsers: [id(10)],
  });
  await sendFieldChatMessage(client, { ...scope, body: '集合', mentionUsers: [id(10)] });
  assert.equal(calls[0].name, 'send_field_chat_room_message_with_mark');
  assert.equal(calls[0].args.p_booth_reference, true);
  assert.deepEqual(calls[0].args.p_mention_hall_ids, [hall.hallId]);
  assert.deepEqual(calls[0].args.p_mention_users, [id(10)]);
  assert.equal(calls[1].name, 'send_field_chat_room_message');
  assert.equal(Object.hasOwn(calls[1].args, 'p_mark_targets'), false);
});
