import assert from 'node:assert/strict';
import test from 'node:test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createBoothManagementWriter } from '../src/lib/booth-management.ts';
import { createTaskEntryWriter } from '../src/lib/task-entry.ts';
import { saveBoothPurchase } from '../src/lib/field-booth-purchase.ts';
import { FieldWriteRejectedError } from '../src/lib/field-operations.ts';
import { saveFieldPhoto } from '../src/lib/field-photos.ts';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import { MissingTaskImageError, saveTaskLocation, STORAGE_UPLOAD_TIMEOUT_MS, uploadPreparedDemandImage } from '../src/lib/field-task-location.ts';
import { uploadStorageBinary } from '../src/lib/storage-upload.ts';

const userId = '00000000-0000-4000-8000-000000000001';
const scope = { teamId: 'team', eventId: 'event', userId };
const auth = { getSession: async () => ({ data: { session: { user: { id: userId }, access_token: 'fixture' } } }) };
const photo = new File(['picture'], 'field.webp', { type: 'image/webp' });

function observeFetch() {
  let started!: (signal: AbortSignal) => void;
  const signal = new Promise<AbortSignal>(resolve => { started = resolve; });
  return { signal, started };
}

test('the installed Supabase client sends the binary, headers and cancellation signal to its configured fetch', async () => {
  const fetch = observeFetch();
  const client = createClient('https://example.test', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { 'x-custom-header': 'custom' }, fetch: async (url, init) => {
      assert.equal(String(url), 'https://example.test/storage/v1/object/images/task/field.webp');
      assert.equal(init?.method, 'POST');
      assert.equal(init?.body, photo);
      const headers = new Headers(init?.headers);
      assert.equal(headers.get('authorization'), 'Bearer fixture');
      assert.equal(headers.get('apikey'), 'test-key');
      assert.equal(headers.get('x-custom-header'), 'custom');
      assert.equal(headers.get('cache-control'), 'max-age=3600');
      assert.equal(headers.get('content-type'), 'image/webp');
      assert.equal(headers.get('x-upsert'), 'false');
      const signal = init!.signal!;
      fetch.started(signal);
      return new Promise<Response>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    } },
  });
  const lifetime = new AbortController();
  const upload = uploadStorageBinary(client, 'images', '//task//field.webp', photo, lifetime.signal, {
    headers: { Authorization: 'Bearer fixture' }, cacheControl: '3600',
  });
  const network = await Promise.race([fetch.signal, upload.then(() => assert.fail('upload did not start'))]);
  lifetime.abort();
  assert.equal(network.aborted, true);
  await assert.rejects(upload, { name: 'AbortError' });
});

test('prepared demand uploads abort the transport at 60 seconds and forward caller cancellation immediately', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  assert.equal(STORAGE_UPLOAD_TIMEOUT_MS, 60_000);
  for (const cancel of [true, false]) {
    const fetch = observeFetch();
    const client = { auth, storage: { url: 'https://example.test/storage/v1', fetch: (_url: string, init: RequestInit) => {
      fetch.started(init.signal!);
      return new Promise<Response>((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)));
    } } } as unknown as SupabaseClient;
    const lifetime = new AbortController();
    const upload = uploadPreparedDemandImage({ ...scope, client }, 'task/field.webp', photo, lifetime.signal);
    const network = await fetch.signal;
    t.mock.timers.tick(59_999);
    assert.equal(network.aborted, false);
    if (cancel) lifetime.abort();
    else t.mock.timers.tick(1);
    assert.equal(network.aborted, true);
    await assert.rejects(upload, cancel ? { name: 'AbortError' } : /上传未确认/);
  }
});

test('Storage exposes HTTP error status and message, and accepts a duplicate from an SDK-only client', async () => {
  const client = { storage: { url: 'https://example.test/storage/v1',
    fetch: async () => Response.json({ message: 'forbidden' }, { status: 403 }),
  } } as unknown as SupabaseClient;
  await assert.rejects(uploadStorageBinary(client, 'images', photo.name, photo), {
    message: 'forbidden', status: 403, statusCode: '403',
  });
  const storage = {
    setHeader(key: string, value: string) {
      assert.deepEqual([key, value], ['Authorization', 'Bearer fixture']);
      return this;
    },
    async upload(path: string, file: File, options: object) {
      assert.equal(path, photo.name);
      assert.equal(file, photo);
      assert.deepEqual(options, { contentType: photo.type, upsert: false, cacheControl: undefined });
      return { error: { statusCode: '409' } };
    },
  };
  const mock = { storage: { from: () => storage } } as unknown as SupabaseClient;
  await uploadStorageBinary(mock, 'images', photo.name, photo, undefined, { headers: { Authorization: 'Bearer fixture' } });
});

test('Storage recognizes duplicate response bodies and preserves service codes on other HTTP 400 errors', async () => {
  const upload = (body: object) => uploadStorageBinary({ storage: {
    url: 'https://example.test/storage/v1', fetch: async () => Response.json(body, { status: 400 }),
  } } as unknown as SupabaseClient, 'images', photo.name, photo);
  for (const body of [{ statusCode: '409', error: 'Duplicate' }, { statusCode: 409 },
    { error: 'Duplicate' }, { code: 'Duplicate' }, { code: 'ResourceAlreadyExists' }]) await upload(body);
  await assert.rejects(upload({ statusCode: '403', error: 'Forbidden' }),
    { status: 400, statusCode: '403', message: 'Forbidden' });
});

const purchaseRow = { taskId: 'task', taskVersion: '1', itemName: 'book', quantityRequested: 1,
  unitLabel: '册', maxUnitPriceMinor: 100 } as CloudDemandTask;
const pngPhoto = new File([Uint8Array.of(137,80,78,71,13,10,26,10,0,0,0,0,73,68,65,84)], 'note.png', { type: 'image/png' });

test('each upload bounds both session checks independently of the binary transfer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const signal = new AbortController().signal;
  const saves = [
    (client: SupabaseClient) => uploadPreparedDemandImage({ ...scope, client }, 'task/note.png', pngPhoto, signal),
    (client: SupabaseClient) => saveFieldPhoto(client, { ...scope, taskId: 'task' }, pngPhoto, 'id', signal),
    (client: SupabaseClient) => saveBoothPurchase(client, scope, 'op', [purchaseRow], new Map(), {
      outcome: 'purchased', products: [], amountMinor: 100, note: '', images: [{ id: 'one', file: pngPhoto }],
    }, signal),
  ];
  for (const save of saves) {
    for (const stallAt of [1, 2]) {
      let markStarted!: () => void;
      const started = new Promise<void>(resolve => { markStarted = resolve; });
      let checks = 0;
      let uploads = 0;
      const client = { auth: { getSession() {
        if (++checks !== stallAt) return auth.getSession();
        markStarted();
        return new Promise(() => {});
      } }, storage: { url: 'https://example.test/storage/v1', fetch: async () => {
        uploads++;
        t.mock.timers.tick(55_000);
        return new Response(null, { status: 200 });
      } } } as unknown as SupabaseClient;
      const saving = save(client);
      await Promise.race([started, saving.then(() => assert.fail('save bypassed stalled auth'))]);
      let timedOut = false;
      const rejected = assert.rejects(saving, /超时/).then(() => { timedOut = true; });
      t.mock.timers.tick(14_999);
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(timedOut, false);
      t.mock.timers.tick(1);
      await rejected;
      assert.equal(uploads, stallAt - 1);
      assert.equal(signal.aborted, false);
    }
  }
});

test('booth purchase image preparation rejects invalid photos definitively and preserves cancellation', async () => {
  const save = (file: File, signal = new AbortController().signal) => saveBoothPurchase({} as SupabaseClient,
    scope, 'operation', [purchaseRow], new Map(), {
      outcome: 'purchased', products: [], amountMinor: 100, note: '', images: [{ id: 'photo', file }],
    }, signal);
  const avif = new File(['unsupported'], 'photo.avif', { type: 'image/avif' });
  for (const file of [avif, new File([], 'empty.png'), new File(['unsupported by booth storage'], 'anim.gif', { type: 'image/gif' }),
    new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'camera.heic', { type: 'image/heic' })]) {
    await assert.rejects(save(file), FieldWriteRejectedError);
  }
  const controller = new AbortController();
  const pending = save(avif, controller.signal);
  controller.abort();
  await assert.rejects(pending, error => error instanceof DOMException && error.name === 'AbortError' && error === controller.signal.reason);
});

test('the booth purchase RPC has a separate 30-second deadline after sequential uploads', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const rpc = observeFetch();
  const uploads: AbortSignal[] = [];
  const client = { auth, storage: { url: 'https://example.test/storage/v1', fetch: async (_url: string, init: RequestInit) => {
    uploads.push(init.signal!);
    t.mock.timers.tick(55_000);
    init.signal!.throwIfAborted();
    return new Response(null, { status: 200 });
  } }, rpc: (name: string) => {
    assert.equal(name, 'record_field_booth_purchase');
    return { setHeader: () => ({ abortSignal: (signal: AbortSignal) => {
      rpc.started(signal);
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    } }) };
  } } as unknown as SupabaseClient;
  const signal = new AbortController().signal;
  const save = saveBoothPurchase(client, scope, 'operation', [purchaseRow], new Map(), {
    outcome: 'purchased', products: [], amountMinor: 100, note: '', images: [{ id: 'one', file: pngPhoto }, { id: 'two', file: pngPhoto }],
  }, signal);
  const deadline = await Promise.race([rpc.signal, save.then(() => assert.fail('RPC did not start'))]);
  assert.equal(uploads.length, 2);
  assert.notEqual(uploads[0], uploads[1]);
  t.mock.timers.tick(29_999);
  assert.equal(deadline.aborted, false);
  t.mock.timers.tick(1);
  await assert.rejects(save, /超时/);
  assert.equal(signal.aborted, false);
});

test('a task location edit distinguishes missing images from unrelated permission denials', async () => {
  function edit(error: { code: string; message: string }) {
    const client = { auth, rpc: () => ({ setHeader: () => ({ abortSignal: async () => ({ error }) }) }) } as unknown as SupabaseClient;
    return saveTaskLocation({ ...scope, client }, {
      type: 'edit', items: [{ taskId: 'task', version: '1' }], productImages: ['path'],
    }, 'operation', new AbortController().signal);
  }
  await assert.rejects(edit({ code: '23503', message: 'Missing object' }), MissingTaskImageError);
  await assert.rejects(edit({ code: '42501', message: 'The product image is unavailable.' }), MissingTaskImageError);
  await assert.rejects(edit({ code: '42501', message: 'Activity day unavailable.' }), error =>
    error instanceof Error && !(error instanceof MissingTaskImageError) && error.message.includes('无法编辑'));
});

for (const writer of ['entry', 'booth'] as const) {
  test(`${writer} encodes once per profile before deadlines and replays identical files, paths and RPCs`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const qualities: number[] = [];
    const canvas = {
      getContext: () => ({ drawImage() {} }),
      toBlob(callback: BlobCallback, type: string, quality: number) {
        qualities.push(quality);
        t.mock.timers.tick(120_000);
        callback(new Blob([String(quality)], { type }));
      },
    };
    const previous = ['Image', 'document'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    Object.defineProperty(globalThis, 'Image', { configurable: true, value: class {
      naturalWidth = 2048; naturalHeight = 1024; async decode() {}
    } });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => canvas } });
    t.after(() => {
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    });
    const png = new File([Uint8Array.of(137,80,78,71,13,10,26,10,0,0,0,0,73,68,65,84),
      new Uint8Array(350_000)], 'menu.png', { type: 'image/png' });
    const requests: { path: string; file: File }[] = [];
    const commands: Record<string, unknown>[] = [];
    let lostPath: string | undefined;
    const client = { auth,
      storage: { url: 'https://example.test/storage/v1', fetch: async (url: string, init: RequestInit) => {
        assert.deepEqual(qualities.filter(quality => quality !== undefined), [0.80, 0.82]);
        const path = new URL(url).pathname.split('/object/stallrun-demand-images/')[1];
        requests.push({ path, file: init.body as File });
        // Simulate a lost first response, followed by a duplicate on replay.
        if (!lostPath) {
          lostPath = path;
          throw new TypeError('connection lost');
        }
        if (path === lostPath && requests.filter(r => r.path === lostPath).length === 2) {
          return new Response(null, { status: 409 });
        }
        return new Response(null, { status: 200 });
      } },
      rpc(_name: string, args: Record<string, unknown>) {
        commands.push(args);
        return { setHeader: () => ({ abortSignal: async () => ({
          data: commands.length < 3 ? null : { taskIds: ['task'], revision: '2' },
          error: commands.length === 2 ? { code: '23503' } : null,
        }) }) };
      },
    } as unknown as SupabaseClient;
    const signal = new AbortController().signal;
    const entry = createTaskEntryWriter({ ...scope, client });
    const booth = createBoothManagementWriter({ ...scope, client });
    const save = writer === 'entry' ? () => entry({
      boothId: 'booth', customerName: 'customer', customerId: userId, anchorTaskId: 'anchor', priority: 'normal', boothNote: { text: '', version: null },
      catalogImages: [png], orderNote: { text: '', images: [png] },
      items: [{ name: 'book', referenceUnitPriceMinor: null, maxUnitPriceMinor: null, quantity: 1, productImages: [png] }],
    }, signal) : () => booth({ boothId: 'booth', expectedEventRevision: '1', catalogImages: [png],
      items: [{ taskId: 'task', version: '1', productImages: [png], noteImages: ['old.png', png] }],
    }, 'booth', signal);
    await assert.rejects(save(), /图片上传未确认/);
    await assert.rejects(save(), /暂时无法确认保存结果/);
    const count = requests.length;
    await assert.rejects(save(), /有图片尚未保存成功/);
    assert.equal(requests.length, count);
    await save();
    const byPath = (items: { path: string; file: File }[]) => [...items].sort((a, b) => a.path.localeCompare(b.path));
    assert.deepEqual(byPath(requests.slice(count)), byPath(requests.slice(1, count)));
    const lostReplays = requests.slice(0, count).filter(r => r.path === lostPath);
    assert.equal(lostReplays.length, 2);
    assert.equal(lostReplays[1].file, lostReplays[0].file);
    assert.equal(lostReplays[1].path, lostReplays[0].path);
    assert.equal(commands.length, 3);
    assert.deepEqual(commands[2], commands[0]);
    if (writer === 'entry') {
      const command = commands[0].p_command as { customerId: string; anchorTaskId: string };
      assert.equal(command.customerId, userId);
      assert.equal(command.anchorTaskId, 'anchor');
    }
    assert.deepEqual(commands[1], commands[0]);
    assert.deepEqual(qualities.filter(quality => quality !== undefined), [0.80, 0.82]);
    for (const { path, file } of requests) {
      assert.match(path, /\.webp$/);
      assert.equal(file.type, 'image/webp');
      assert.ok(JSON.stringify(commands[0].p_command).includes(path));
    }
  });
}
