import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTaskEntryWriter } from '../src/lib/task-entry.ts';
import { createBoothManagementWriter } from '../src/lib/booth-management.ts';
import { downloadManagedMediaBlob, signManagedMediaPaths } from '../src/lib/media-storage.ts';

const test = (globalThis as { test?: typeof import('node:test').test }).test ?? (await import('node:test')).test;
const bucket = 'stallrun-demand-images';
const ids = { userId: randomUUID(), teamId: randomUUID(), eventId: randomUUID() };
const boothId = randomUUID();
const file = (n: number) => new File([Uint8Array.of(137,80,78,71,13,10,26,10,0,0,0,0,73,68,65,84,n)], n + '.png', { type: 'image/png' });
type Item = { path: string; bucket: string; mimeType: string; byteSize: number };
type Action = { action: string; uploadId: string; items: Item[]; uploadIds: string[]; directS3?: boolean; path: string };
const reservation = (uploadId: string) => ({ mode: 's3', uploadId, putUrl: 'https://storage.example/' + uploadId,
  headers: { 'x-amz-meta-upload-id': uploadId } });
const unsupported = () => ({ error: { context: Response.json({ error: 'Invalid upload action' }, { status: 400 }) } });

function fixture(reply: (body: Action) => object) {
  const calls: Action[] = [], auth: string[] = [], commands: object[] = [];
  let checks = 0, userId: string = ids.userId;
  const client = {
    supabaseUrl: 'https://fixture.example',
    auth: { async getSession() {
      checks++;
      return { data: { session: { user: { id: userId }, access_token: 'fixture-' + checks } } };
    } },
    functions: { async invoke(_name: string, { body, headers }: { body: Action; headers?: { Authorization: string } }) {
      calls.push(body);
      auth.push(headers?.Authorization ?? '');
      return reply(body);
    } },
    rpc(_name: string, args: { p_command: object }) {
      commands.push(args.p_command);
      return { setHeader: () => ({ abortSignal: async () => ({ data: { taskIds: ['task'], revision: '9' }, error: null }) }) };
    },
  } as unknown as SupabaseClient;
  return { client, calls, auth, commands, checks: () => checks, switchUser: () => { userId = randomUUID(); } };
}

function writer(client: SupabaseClient, files: File[], kind: 'task' | 'booth' = 'task') {
  const scope = { ...ids, client };
  if (kind === 'booth') {
    const save = createBoothManagementWriter(scope);
    const taskId = randomUUID();
    return (signal = new AbortController().signal) => save({ boothId, expectedEventRevision: '1',
      items: [{ taskId, version: '1', productImages: files }] }, boothId, signal);
  }
  const save = createTaskEntryWriter(scope);
  return (signal = new AbortController().signal) => save({ boothId, customerName: 'A', priority: 'normal',
    items: [{ name: 'Book', quantity: 1, referenceUnitPriceMinor: null, maxUnitPriceMinor: null, productImages: files }] }, signal);
}

async function withFetch(replacement: typeof fetch, run: () => Promise<void>) {
  const original = globalThis.fetch;
  globalThis.fetch = replacement;
  try { await run(); } finally { globalThis.fetch = original; }
}

test('blob downloads request direct S3 while ordinary signed image URLs keep CDN routing', async () => {
  const f = fixture(body => ({ data: { urls: { photo: body.directS3 ? 'https://storage.example/photo' : 'https://cdn.example/photo' } } }));
  await withFetch(async url => new Response(String(url)), async () => {
    const signed = await signManagedMediaPaths(f.client, bucket, ['photo']);
    assert.equal(signed.get('photo'), 'https://cdn.example/photo');
    assert.equal(await (await downloadManagedMediaBlob(f.client, bucket, 'photo')).text(), 'https://storage.example/photo');
    assert.equal(f.calls[1].directS3, true);
  });
});

for (const kind of ['task', 'booth'] as const) {
  test(kind + ' starts preparing siblings together, pins one upload bearer and bounds parallel PUTs at three', async () => {
    const files = Array.from({ length: 6 }, (_, i) => file(i));
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Set<number>();
    files.forEach((image, i) => {
      const slice = image.slice.bind(image);
      image.slice = (...args) => {
        const part = slice(...args);
        const bytes = part.arrayBuffer.bind(part);
        part.arrayBuffer = async () => { started.add(i); if (i < 2) await gate; return bytes(); };
        return part;
      };
    });
    const f = fixture(body => {
      if (body.action === 'prepare_upload_batch') return { data: { items: body.items.map((_, i) =>
        i ? reservation(String(i)) : { mode: 'already_exists' }) } };
      if (body.action === 'finalize_upload_batch') return { data: { items: body.uploadIds.map(() => ({ status: 'ready' })) } };
      return { data: { mode: 'already_exists' } };
    });
    let running = 0, peak = 0;
    const puts: number[] = [];
    await withFetch(async (url, init) => {
      assert.equal(init?.method, 'PUT');
      const n = Number(new URL(String(url)).pathname.slice(1));
      assert.equal((init.body as File).name, n + '.png');
      assert.equal(new Headers(init.headers).get('x-amz-meta-upload-id'), String(n));
      puts.push(n);
      peak = Math.max(peak, ++running);
      await new Promise<void>(resolve => setImmediate(resolve));
      running--;
      return new Response(null, { status: n === 3 ? 412 : 200 });
    }, async () => {
      const pending = writer(f.client, files, kind)();
      await new Promise<void>(resolve => setImmediate(resolve));
      const inFirstWave = [...started];
      release();
      await pending;
      assert.deepEqual(inFirstWave, [0, 1], 'cold files must share the two precompression slots');
      assert.deepEqual(f.calls.map(c => c.action), ['prepare_upload_batch', 'finalize_upload_batch']);
      assert.equal(f.calls[0].items.length, 6);
      assert.ok(f.calls[0].items.every(item => item.bucket === bucket && item.mimeType === 'image/png' && item.byteSize === files[0].size));
      assert.deepEqual(f.calls[1].uploadIds, ['1', '2', '3', '4', '5']);
      assert.deepEqual(puts.sort(), [1, 2, 3, 4, 5]);
      assert.equal(peak, 3);
      assert.deepEqual(f.auth, ['Bearer fixture-1', 'Bearer fixture-1']);
      assert.ok(f.checks() <= 3, 'session checks must not scale with the image count');
      assert.equal(f.commands.length, 1);
    });
  });
}

test('a failed PUT and a failed verification are cleaned up, finalized siblings survive writer retry', async () => {
  const batches: Item[][] = [], aborted: string[] = [];
  const f = fixture(body => {
    if (body.action === 'prepare_upload_batch') {
      batches.push(body.items);
      return { data: { items: body.items.map((_, i) => batches.length === 1 ? reservation(String(i)) : { mode: 'already_exists' }) } };
    }
    if (body.action === 'abort_upload') { aborted.push(body.uploadId); return { data: { status: 'aborted' } }; }
    if (body.action === 'finalize_upload_batch') {
      return { data: { items: body.uploadIds.map(id => id === '2' ? { status: 422, error: 'verification' } : { status: 'ready' }) } };
    }
    return { data: { mode: 'already_exists' } };
  });
  await withFetch(async url => new Response(null, { status: String(url).endsWith('/1') ? 500 : 200 }), async () => {
    const save = writer(f.client, [file(0), file(1), file(2), file(3)]);
    await assert.rejects(save(), /图片上传未确认/);
    assert.equal(f.commands.length, 0);
    assert.deepEqual(aborted.sort(), ['1', '2']);
    assert.deepEqual(f.calls.find(c => c.action === 'finalize_upload_batch')?.uploadIds, ['0','2','3']);
    await save();
    assert.deepEqual(batches[1], [batches[0][1], batches[0][2]]);
    assert.equal(f.commands.length, 1);
  });
});

test('only an unknown batch action falls back to old single uploads, never a permission denial', async () => {
  for (const permitted of [true, false]) {
    const f = fixture(body => body.action === 'prepare_upload_batch'
      ? permitted ? unsupported() : { error: { context: Response.json({ error: 'Access denied' }, { status: 403 }) } }
      : { data: { mode: 'already_exists' } });
    const save = writer(f.client, [file(1), file(2)]);
    if (permitted) await save(); else await assert.rejects(save(), /图片上传未确认/);
    assert.deepEqual(f.calls.map(c => c.action), permitted
      ? ['prepare_upload_batch', 'prepare_upload', 'prepare_upload'] : ['prepare_upload_batch']);
    assert.equal(f.commands.length, Number(permitted));
  }
});

test('a rolling gateway downgrade finalizes existing reservations without repeating PUTs', async () => {
  const f = fixture(body => {
    if (body.action === 'prepare_upload_batch') return { data: { items: [reservation('a'), reservation('b')] } };
    if (body.action === 'finalize_upload_batch') return unsupported();
    return { data: { status: 'ready', mode: 'already_exists' } };
  });
  let puts = 0;
  await withFetch(async () => { puts++; return new Response(); }, async () => {
    await writer(f.client, [file(1), file(2)])();
    assert.equal(puts, 2);
    assert.deepEqual(f.calls.map(c => c.action), ['prepare_upload_batch','finalize_upload_batch','finalize_upload','finalize_upload']);
  });
});

test('batches split at twenty, and switching accounts during upload prevents the task write', async () => {
  const f = fixture(body => {
    if (body.action === 'prepare_upload_batch') {
      if (body.items.length === 1) f.switchUser();
      return { data: { items: body.items.map(() => ({ mode: 'already_exists' })) } };
    }
    return { data: { mode: 'already_exists' } };
  });
  await assert.rejects(writer(f.client, Array.from({ length: 21 }, (_, i) => file(i)))(), /登录账号已变化/);
  assert.deepEqual(f.calls.map(c => c.items.length), [20, 1]);
  assert.equal(f.commands.length, 0);
});

test('cancel during a PUT releases all reservations including queued files and never finalizes', async () => {
  const lifetime = new AbortController();
  const aborted: string[] = [];
  const f = fixture(body => {
    if (body.action === 'prepare_upload_batch') return { data: { items: body.items.map((_, i) => reservation('id' + i)) } };
    if (body.action === 'abort_upload') aborted.push(body.uploadId);
    return { data: { mode: 'already_exists' } };
  });
  let puts = 0;
  await withFetch(async () => {
    puts++;
    lifetime.abort();
    throw lifetime.signal.reason;
  }, async () => {
    await assert.rejects(writer(f.client, Array.from({ length: 5 }, (_, i) => file(i)))(lifetime.signal), { name: 'AbortError' });
    assert.ok(puts > 0 && puts <= 3);
    assert.deepEqual(aborted.sort(), ['id0', 'id1', 'id2', 'id3', 'id4']);
    assert.ok(!f.calls.some(c => c.action.startsWith('finalize')));
    assert.equal(f.commands.length, 0);
  });
});

test('a single prepare conflict retries only the affected file and a repeated photo keeps its position', async () => {
  const shared = file(1);
  const f = fixture(body => {
    if (body.action === 'prepare_upload_batch') return { data: { items: [
      { mode: 'already_exists' }, { error: 'Previous upload cleanup is still pending', status: 409 },
    ] } };
    return { data: { mode: 'already_exists' } };
  });
  await writer(f.client, [shared, file(2), shared])();
  assert.equal(f.calls[0].action, 'prepare_upload_batch');
  const paths = f.calls[0].items.map(i => i.path);
  assert.equal(paths.length, 2);
  assert.equal(f.calls[1].action, 'prepare_upload');
  assert.equal(f.calls[1].path, paths[1]);
  assert.deepEqual((f.commands[0] as { items: { images: string[] }[] }).items[0].images, [...paths, paths[0]]);
});
