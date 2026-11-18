import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { downloadFieldTaskCommentImage, loadFieldTaskComments, subscribeFieldTaskCommentSaves, writeFieldTaskComment } from '../src/lib/field-task-comments.ts';

const id = (tail: string) => '00000000-0000-4000-8000-' + tail.padStart(12, '0');
const scope = { teamId: id('11'), eventId: id('22'), taskId: id('33'), userId: id('44') };
const operationId = id('55');
const bytes = 'fixture photo bytes';
const imageFile = new File([bytes], 'photo.png', { type: 'image/png' });
const digest = createHash('sha256').update(bytes).digest('hex');
const image = [scope.teamId, scope.eventId, scope.userId, scope.taskId, operationId, `1-${digest}.png`].join('/');
const comment = {
  id: operationId, taskId: scope.taskId, authorId: scope.userId, authorName: '测试人', body: '@高桥 现场有货',
  images: [image], mentionUserIds: [id('66')], mentionAll: false, mentionHallIds: [], mentionLabels: ['高桥'],
  createdAt: '2026-11-11T01:00:00.000Z', editedAt: null, version: '1',
};

function authenticatedClient(options: {
  rpc: (name: string, args: Record<string, unknown>) => unknown;
  upload?: (path: string, file: File) => unknown;
  download?: (path: string) => Blob;
}): SupabaseClient {
  return {
    auth: { async getSession() { return { data: { session: { user: { id: scope.userId }, access_token: 'test-token' } } }; } },
    rpc(name: string, args: Record<string, unknown>) {
      const response = Promise.resolve({ data: options.rpc(name, args), error: null });
      return { setHeader(header: string, value: string) {
        assert.equal(header, 'Authorization');
        assert.equal(value, 'Bearer test-token');
        return this;
      }, then: response.then.bind(response) };
    },
    storage: { from(bucket: string) {
      assert.equal(bucket, 'stallrun-field-task-comments');
      return {
        setHeader() { return this; },
        async upload(path: string, file: File) { return { error: options.upload?.(path, file) ?? null }; },
        async download(path: string) { return { data: options.download?.(path), error: null }; },
      };
    } },
  } as unknown as SupabaseClient;
}

test('task comment retries the same operation and attachment after an upload response is lost', async () => {
  const requests: Record<string, unknown>[] = [];
  let uploads = 0;
  const client = authenticatedClient({
    rpc(name, args) { assert.equal(name, 'write_field_task_comment'); requests.push(args); return comment; },
    upload(path, file) {
      assert.equal(path, image);
      assert.equal(file, imageFile);
      return ++uploads === 1 ? null : { statusCode: '409', message: 'Duplicate' };
    },
  });
  const draft = {
    operationId, body: comment.body, keptImages: [], files: [imageFile],
    mentionUsers: [id('66'), id('66')], mentionAll: false, mentionHallIds: [],
  };
  assert.deepEqual(await writeFieldTaskComment(client, scope, draft), comment);
  assert.deepEqual(await writeFieldTaskComment(client, scope, draft), comment);
  assert.deepEqual(requests[0], requests[1]);
  assert.deepEqual(requests[0].p_images, [image]);
  assert.deepEqual(requests[0].p_mention_users, [id('66')]);
});

test('task comment attachments cannot point to another task or open mismatched content', async () => {
  const client = authenticatedClient({
    rpc: () => [{ ...comment, images: [image.replace(scope.taskId, id('99'))] }],
    download: () => new Blob(['different bytes']),
  });
  await assert.rejects(loadFieldTaskComments(client, scope), /核对/);
  await assert.rejects(downloadFieldTaskCommentImage(client, scope, image), /无法读取/);
});

test('a booth comment edit uses its original task and refreshes its workspace only after a confirmed write', async () => {
  const edit = { ...comment, version: '2' };
  let confirmed = false;
  const client = authenticatedClient({ rpc(name, args) {
    assert.equal(name, 'write_field_booth_comment');
    assert.equal(args.p_task_id, scope.taskId);
    assert.equal(args.p_comment_id, comment.id);
    assert.equal(args.p_expected_version, '1');
    assert.deepEqual(args.p_mention_users, comment.mentionUserIds);
    return confirmed ? edit : null;
  } });
  const saved: string[] = [];
  const local = subscribeFieldTaskCommentSaves(scope, row => saved.push(row.id));
  const other = subscribeFieldTaskCommentSaves({ ...scope, userId: id('77') }, () => saved.push('wrong account'));
  const draft = { operationId: id('88'), boothScope: true, comment, body: comment.body, keptImages: comment.images, files: [],
    mentionUsers: comment.mentionUserIds, mentionAll: false, mentionHallIds: [] };
  try {
    await assert.rejects(writeFieldTaskComment(client, scope, draft));
    assert.deepEqual(saved, []);
    confirmed = true;
    assert.deepEqual(await writeFieldTaskComment(client, scope, draft), edit);
    assert.deepEqual(saved, [comment.id]);
  } finally { local(); other(); }
});
