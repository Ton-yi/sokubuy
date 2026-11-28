import assert from 'node:assert/strict';
import test from 'node:test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createBoothManagementWriter } from '../src/lib/booth-management.ts';
import { createTaskEntryWriter } from '../src/lib/task-entry.ts';
import { STORAGE_UPLOAD_TIMEOUT_MS, uploadPreparedDemandImage } from '../src/lib/field-task-location.ts';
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
    const client = { auth,
      storage: { url: 'https://example.test/storage/v1', fetch: async (url: string, init: RequestInit) => {
        assert.deepEqual(qualities, [0.86, 0.82]);
        requests.push({ path: new URL(url).pathname.split('/object/stallrun-demand-images/')[1], file: init.body as File });
        // Simulate a lost first response, followed by a duplicate on replay.
        if (requests.length === 1) throw new TypeError('connection lost');
        return new Response(null, { status: requests.length === 2 ? 409 : 200 });
      } },
      rpc(_name: string, args: Record<string, unknown>) {
        commands.push(args);
        return { setHeader: () => ({ abortSignal: async () => ({
          data: commands.length === 1 ? null : { taskIds: ['task'], revision: '2' },
        }) }) };
      },
    } as unknown as SupabaseClient;
    const signal = new AbortController().signal;
    const entry = createTaskEntryWriter({ ...scope, client });
    const booth = createBoothManagementWriter({ ...scope, client });
    const save = writer === 'entry' ? () => entry({
      boothId: 'booth', customerName: 'customer', priority: 'normal', boothNote: { text: '', version: null },
      catalogImages: [png], orderNote: { text: '', images: [png] },
      items: [{ name: 'book', referenceUnitPriceMinor: null, maxUnitPriceMinor: null, quantity: 1, productImages: [png] }],
    }, signal) : () => booth({ boothId: 'booth', expectedEventRevision: '1', catalogImages: [png],
      items: [{ taskId: 'task', version: '1', productImages: [png], noteImages: ['old.png', png] }],
    }, 'booth', signal);
    await assert.rejects(save(), /图片上传未确认/);
    await assert.rejects(save(), /暂时无法确认保存结果/);
    const count = requests.length;
    await save();
    assert.equal(requests.length, count);
    assert.equal(requests[1].file, requests[0].file);
    assert.equal(requests[1].path, requests[0].path);
    assert.equal(commands.length, 2);
    assert.deepEqual(commands[1], commands[0]);
    assert.deepEqual(qualities, [0.86, 0.82]);
    for (const { path, file } of requests) {
      assert.match(path, /\.webp$/);
      assert.equal(file.type, 'image/webp');
      assert.ok(JSON.stringify(commands[0].p_command).includes(path));
    }
  });
}
