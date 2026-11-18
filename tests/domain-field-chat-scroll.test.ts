import assert from 'node:assert/strict';
import { test } from 'node:test';
import { endsAuthorGroup, fieldChatAtEnd, mergeFieldChatMessages } from '../src/lib/field-chat-scroll.ts';
import type { FieldChatMessage } from '../src/lib/field-chat.ts';

const message = (id: string, sequence: string): FieldChatMessage => ({
  id, sequence, authorId: 'user', authorName: '成员', body: '现场消息', kind: 'message',
  taskId: null, taskLabel: null, images: [], mentionLabels: [], mentioned: false,
  createdAt: '2026-11-11T00:00:00Z',
});

test('unchanged polling preserves the message list so it cannot trigger scroll-to-end', () => {
  const current = [message('first', '1'), message('second', '2')];
  assert.equal(mergeFieldChatMessages(current, structuredClone(current)), current);
  assert.equal(mergeFieldChatMessages(current, []), current);
});

test('new and changed messages merge without duplication and preserve bigint order', () => {
  const current = [message('second', '9007199254740993')];
  const updated = { ...current[0], mentioned: true, mentionLabels: ['東１２３'] };
  const next = mergeFieldChatMessages(current, [updated, message('first', '9007199254740992')]);
  assert.deepEqual(next.map(row => row.id), ['first', 'second']);
  assert.equal(next[1].mentioned, true);
  assert.equal(current[0].mentioned, false);
});

test('reading even slightly above the newest chat message disables following the end', () => {
  assert.equal(fieldChatAtEnd({ scrollHeight: 1000, clientHeight: 300, scrollTop: 675 }), false);
  assert.equal(fieldChatAtEnd({ scrollHeight: 1000, clientHeight: 300, scrollTop: 697 }), false);
  assert.equal(fieldChatAtEnd({ scrollHeight: 1000, clientHeight: 300, scrollTop: 699.5 }), true);
  assert.equal(fieldChatAtEnd({ scrollHeight: 1000, clientHeight: 300, scrollTop: 704 }), true);
  assert.equal(fieldChatAtEnd({ scrollHeight: 200, clientHeight: 300, scrollTop: 0 }), true);
});

test('chat and comment avatars mark the last message of every adjacent author group', () => {
  const entries = ['A', 'A', 'A', 'B', 'A', 'A'].map(authorId => ({ authorId }));
  assert.deepEqual(entries.map((_, i) => endsAuthorGroup(entries, i)), [false, false, true, true, false, true]);
  assert.equal(endsAuthorGroup([...entries, { authorId: 'A' }], entries.length - 1), false);
});
