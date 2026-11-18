import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { sendFieldChatMessage } from '../src/lib/field-chat.ts';

const id = (value: number) => '00000000-0000-4000-8000-' + String(value).padStart(12, '0');

test('a retried photo preserves the original room, encoded object, caption and message ID after a lost receipt', async () => {
  const input = { teamId: id(1), eventId: id(2), userId: id(3), roomId: id(4), operationId: id(5),
    body: '原聊天室', files: [new File(['retained encoded bytes'], 'shelf.webp', { type: 'image/webp' })] };
  const paths: string[] = [];
  const posted = new Map<string, Record<string, unknown>>();
  let activeRoom = input.roomId;
  let calls = 0;
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: input.userId }, access_token: 'test' } } }) },
    storage: { from: () => ({ setHeader() { return this; }, async upload(path: string) {
      const existing = paths.includes(path);
      paths.push(path);
      return { error: existing ? { status: 409 } : null };
    } }) },
    rpc(name: string, args: Record<string, unknown>) {
      calls++;
      assert.equal(name, 'send_field_chat_room_message');
      assert.equal(args.p_room_id, input.roomId);
      assert.equal(args.p_body, input.body);
      const key = String(args.p_operation_id);
      assert.equal(key, input.operationId);
      const receipt = { id: key, roomId: args.p_room_id, sequence: '1', authorId: input.userId, authorName: '林',
        kind: 'message', body: args.p_body, taskId: null, taskLabel: null, images: args.p_images, mentionLabels: [], mentioned: false, createdAt: '2026-11-18T01:00:00Z' };
      if (posted.has(key)) assert.deepEqual(posted.get(key), receipt);
      posted.set(key, receipt);
      const reply = Promise.resolve(calls === 1 ? { error: { code: '504' } } : { data: receipt });
      return { setHeader() { return this; }, then: reply.then.bind(reply) };
    },
  } as unknown as SupabaseClient;
  await assert.rejects(sendFieldChatMessage(client, input), /尚未确认/);
  activeRoom = id(6);
  const delivered = await sendFieldChatMessage(client, structuredClone(input));
  assert.notEqual(delivered.roomId, activeRoom);
  assert.equal(delivered.id, input.operationId);
  assert.equal(paths.length, 2);
  assert.equal(paths[0], paths[1]);
  assert.equal(posted.size, 1);
});
