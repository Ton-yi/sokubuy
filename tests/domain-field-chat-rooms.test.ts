import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createFieldChatVenueRoom, FieldChatError } from '../src/lib/field-chat.ts';

const id = (tail: string) => '00000000-0000-4000-8000-' + tail.padStart(12, '0');
const scope = { teamId: id('11'), eventId: id('22'), userId: id('33') };
const venue = id('44');
const room = id('55');

function clientWithRpc(rpc: (name: string, args: Record<string, unknown>) => { data?: unknown; error?: unknown }): SupabaseClient {
  return {
    auth: { async getSession() { return { data: { session: { user: { id: scope.userId }, access_token: 'test-token' } } }; } },
    rpc(name: string, args: Record<string, unknown>) {
      const response = Promise.resolve(rpc(name, args));
      return { setHeader() { return this; }, then: response.then.bind(response) };
    },
  } as unknown as SupabaseClient;
}

test('venue room creation sends name and selected venue together and repeats the same request', async () => {
  const calls: Record<string, unknown>[] = [];
  const client = clientWithRpc((name, args) => {
    assert.equal(name, 'create_named_field_chat_venue_room');
    calls.push(args);
    return { data: room };
  });
  assert.equal(await createFieldChatVenueRoom(client, scope, '2026-12-20', venue, '　东馆现场联络  '), room);
  assert.equal(await createFieldChatVenueRoom(client, scope, '2026-12-20', venue, '东馆现场联络'), room);
  assert.deepEqual(calls, Array(2).fill({
    p_team_id: scope.teamId, p_event_id: scope.eventId, p_expected_user_id: scope.userId,
    p_event_day: '2026-12-20', p_venue_id: venue, p_name: '东馆现场联络',
  }));
});

test('venue room creation requires a usable name and venue before writing', async () => {
  let writes = 0;
  const client = clientWithRpc(() => { writes++; return { data: room }; });
  for (const name of [' ', '　\t', '😀'.repeat(81), '东馆\n联络']) {
    await assert.rejects(createFieldChatVenueRoom(client, scope, '2026-12-20', venue, name),
      (error: unknown) => error instanceof FieldChatError && error.rejected);
  }
  await assert.rejects(createFieldChatVenueRoom(client, scope, '2026-12-20', '', '东馆联络'), /已有场馆/);
  assert.equal(writes, 0);
  await createFieldChatVenueRoom(client, scope, '2026-12-20', venue, '😀'.repeat(80));
  assert.equal(writes, 1);
});

test('concurrent venue room creation reports conflict without attempting a rename', async () => {
  let calls = 0;
  const client = clientWithRpc(name => {
    assert.equal(name, 'create_named_field_chat_venue_room');
    calls++;
    return { error: { code: 'PT409' } };
  });
  await assert.rejects(createFieldChatVenueRoom(client, scope, '2026-12-20', venue, '东馆联络'),
    (error: unknown) => error instanceof FieldChatError && error.conflict && /已创建/.test(error.message));
  assert.equal(calls, 1);
});
