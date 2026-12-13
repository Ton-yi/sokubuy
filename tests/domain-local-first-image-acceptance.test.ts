import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import {
  FieldImageBytes,
  fieldImageBytes,
  fieldPrivateImageAge,
  syncFieldImageByteActor,
  type FieldImageScope,
} from '../src/lib/field-image-bytes.ts';
import * as byteStoreMod from '../src/lib/field-image-byte-store.ts';
import type { FieldImageByteScope } from '../src/lib/field-image-byte-store.ts';
import { useFieldImageSource, type FieldImageGalleryEntry, type FieldImageSource } from '../src/lib/field-image-gallery.ts';
import * as preloadMod from '../src/lib/field-image-preload.ts';
import {
  clearFieldMediaCache,
  discardOtherFieldMediaActors,
  fieldMediaCache,
  fieldMediaPathKey,
  readFieldAttachmentBytes,
  releaseFieldMediaCache,
  signFieldMediaPaths,
} from '../src/lib/field-media-cache.ts';

const REPO_ROOT = new URL('../', import.meta.url);

function readSource(relativePath: string): string {
  return readFileSync(new URL(relativePath, REPO_ROOT), 'utf8');
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\r\n]*/g, '$1');
}

type SignMode =
  | { kind: 'ok'; urls?: (bucket: string, paths: string[]) => Record<string, string> }
  | { kind: 'legacy-fallback' }
  | { kind: 'offline' }
  | { kind: 'http-status'; status: number; message?: string }
  | { kind: 'timeout' }
  | { kind: 'omit-all' }
  | { kind: 'hang'; onPending?: (abort: () => void) => void };

type SignCallRecord = {
  via: 'gateway' | 'legacy';
  bucket: string;
  paths: string[];
  expiresIn: number | undefined;
};

type MockQueryResult = { data: unknown; error: unknown };

function createThenableQuery(resolve: () => Promise<MockQueryResult> | MockQueryResult) {
  let promise: Promise<MockQueryResult> | undefined;
  const run = () => (promise ??= Promise.resolve().then(resolve));
  const chain: Record<string, unknown> = {
    eq: () => chain,
    neq: () => chain,
    gt: () => chain,
    order: () => chain,
    limit: () => chain,
    range: () => chain,
    setHeader: () => chain,
    abortSignal: () => chain,
    maybeSingle: () => chain,
    overrideTypes: () => chain,
    then: (onFulfilled?: (value: MockQueryResult) => unknown, onRejected?: (reason: unknown) => unknown) =>
      run().then(onFulfilled, onRejected),
    catch: (onRejected?: (reason: unknown) => unknown) => run().catch(onRejected),
    finally: (onFinally?: () => void) => run().finally(onFinally),
  };
  return chain;
}

function createAcceptanceMockClient(options: {
  userId?: string;
  signMode?: SignMode;
  fromHandler?: (table: string, selectFields: string) => MockQueryResult | Promise<MockQueryResult>;
  rpcHandler?: (name: string, args: Record<string, unknown>) => MockQueryResult | Promise<MockQueryResult>;
  photoListHandler?: (dir: string) => MockQueryResult | Promise<MockQueryResult>;
  managedPhotosHandler?: () => { items: { logical_path: string; byte_size: number }[]; hasMore: boolean; nextCursor: string | null } | Promise<{ items: { logical_path: string; byte_size: number }[]; hasMore: boolean; nextCursor: string | null }>;
} = {}) {
  const userId = options.userId ?? randomUUID();
  let currentUserId: string | null = userId;
  let mode: SignMode = options.signMode ?? { kind: 'ok' };
  const signCalls: SignCallRecord[] = [];
  const selectCalls: { table: string; fields: string }[] = [];

  const client = {
    supabaseUrl: 'https://acceptance.supabase.example',
    auth: {
      async getSession() {
        if (!currentUserId) return { data: { session: null }, error: null };
        return {
          data: {
            session: {
              user: { id: currentUserId, is_anonymous: false },
              access_token: `token-${currentUserId}`,
            },
          },
          error: null,
        };
      },
    },
    functions: {
      async invoke(_name: string, params: { body: Record<string, unknown>; signal?: AbortSignal }) {
        const body = params.body;
        if (body.action === 'list_event_field_photos') {
          if (options.managedPhotosHandler) {
            return { data: await options.managedPhotosHandler(), error: null };
          }
          return { data: { items: [], hasMore: false, nextCursor: null }, error: null };
        }
        if (body.action === 'sign_reads') {
          const bucket = String(body.bucket ?? '');
          const paths = Array.isArray(body.paths) ? body.paths.map(String) : [];
          const expiresIn = typeof body.expiresIn === 'number' ? body.expiresIn : undefined;
          signCalls.push({ via: 'gateway', bucket, paths, expiresIn });

          const activeMode = mode;
          if (activeMode.kind === 'legacy-fallback') {
            return { data: { mode: 'supabase_fallback' }, error: null };
          }
          if (activeMode.kind === 'offline') {
            throw new TypeError('Failed to fetch');
          }
          if (activeMode.kind === 'timeout') {
            throw new Error('连接超时，未及时收到服务器响应。');
          }
          if (activeMode.kind === 'http-status') {
            const response = new Response(JSON.stringify({ error: activeMode.message ?? `HTTP ${activeMode.status}` }), {
              status: activeMode.status,
              headers: { 'content-type': 'application/json' },
            });
            return {
              data: null,
              error: Object.assign(new Error(activeMode.message ?? `HTTP ${activeMode.status}`), {
                status: activeMode.status,
                statusCode: String(activeMode.status),
                context: response,
              }),
            };
          }
          if (activeMode.kind === 'omit-all') {
            return { data: { urls: {}, fallbackPaths: [] }, error: null };
          }
          if (activeMode.kind === 'hang') {
            return await new Promise((resolve) => {
              let settled = false;
              const finish = () => {
                if (settled) return;
                settled = true;
                resolve({ data: { urls: {} }, error: null });
              };
              params.signal?.addEventListener('abort', finish, { once: true });
              activeMode.onPending?.(finish);
            });
          }
          const urls = activeMode.urls
            ? activeMode.urls(bucket, paths)
            : Object.fromEntries(paths.map(path => [path, `https://cdn.example/${bucket}/${encodeURIComponent(path)}`]));
          return { data: { urls, fallbackPaths: [] }, error: null };
        }
        return { data: { mode: 'supabase_fallback' }, error: null };
      },
    },
    storage: {
      from(bucket: string) {
        const api = {
          setHeader: () => api,
          async createSignedUrls(paths: string[], expiresIn: number) {
            signCalls.push({ via: 'legacy', bucket, paths: [...paths], expiresIn });
            if (mode.kind === 'offline') throw new TypeError('Failed to fetch');
            if (mode.kind === 'timeout') throw new Error('连接超时，未及时收到服务器响应。');
            if (mode.kind === 'http-status') {
              return {
                data: null,
                error: Object.assign(new Error(mode.message ?? `HTTP ${mode.status}`), {
                  status: mode.status,
                  statusCode: String(mode.status),
                }),
              };
            }
            if (mode.kind === 'omit-all') {
              return { data: paths.map(path => ({ path, signedUrl: '', error: 'Object not found' })), error: null };
            }
            return {
              data: paths.map(path => ({
                path,
                signedUrl: `https://storage.example/${bucket}/${encodeURIComponent(path)}`,
                error: null,
              })),
              error: null,
            };
          },
          async list(directory: string) {
            if (options.photoListHandler) return options.photoListHandler(directory);
            return { data: [], error: null };
          },
        };
        return api;
      },
    },
    from(table: string) {
      return {
        select(fields: string) {
          selectCalls.push({ table, fields });
          return createThenableQuery(() =>
            options.fromHandler ? options.fromHandler(table, fields) : { data: [], error: null },
          );
        },
      };
    },
    rpc(name: string, args: Record<string, unknown> = {}) {
      return createThenableQuery(() =>
        options.rpcHandler ? options.rpcHandler(name, args) : { data: [], error: null },
      );
    },
  } as unknown as SupabaseClient;

  return {
    client,
    userId,
    signCalls,
    selectCalls,
    setSignMode(next: SignMode) { mode = next; },
    setUserId(next: string | null) { currentUserId = next; },
  };
}

// ============================================================================
// Invariant 1: Local-First hit & zero network on offline / timeout / 503
// ============================================================================

test('Invariant 1: cached map background, chat, and comment attachments return cached Blob under offline / 503 / timeout without clearing cache', async t => {
  const cases: { bucket: string; mode: SignMode; label: string }[] = [
    { bucket: 'stallrun-event-maps', mode: { kind: 'offline' }, label: 'offline' },
    { bucket: 'stallrun-field-chat', mode: { kind: 'http-status', status: 503, message: 'Service Unavailable' }, label: 'HTTP 503' },
    { bucket: 'stallrun-field-task-comments', mode: { kind: 'timeout' }, label: 'timeout' },
  ];

  t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('Offline: fetch must not be called for cached attachments');
  });

  for (const { bucket, mode, label } of cases) {
    const mock = createAcceptanceMockClient({ signMode: { kind: 'ok' } });
    const scope: FieldImageScope = {
      client: mock.client,
      userId: mock.userId,
      teamId: randomUUID(),
      eventId: randomUUID(),
    };
    const path = `${scope.teamId}/${scope.eventId}/${randomUUID()}`;
    const key = fieldMediaPathKey(bucket, path);
    const payloadText = `cached-image-bytes:${bucket}:${label}`;

    // Pre-populate byte cache cleanly while online.
    await fieldImageBytes(mock.client).read(
      scope,
      key,
      fieldPrivateImageAge,
      async () => ({ blob: new Blob([payloadText], { type: 'image/png' }) }),
    );
    // Clear RAM URL cache so any signing attempt would have to hit the network.
    releaseFieldMediaCache(scope);
    mock.signCalls.length = 0;

    // Switch signing backend to offline / 503 / timeout.
    mock.setSignMode(mode);

    let downloadCalls = 0;
    const forbiddenDownload = async () => {
      downloadCalls++;
      throw new Error(`Unexpected network download during ${label} cache hit for ${bucket}`);
    };

    const firstHit = await readFieldAttachmentBytes(scope, bucket, path, forbiddenDownload, async () => true);
    assert.equal(await firstHit.text(), payloadText, `${bucket} (${label}) must return cached Blob`);
    assert.equal(downloadCalls, 0, `${bucket} (${label}) must not invoke download on cache hit`);

    // Allow any async background/SWR revalidation to settle and verify cache was NOT cleared.
    await new Promise(resolve => setTimeout(resolve, 35));

    const secondHit = await readFieldAttachmentBytes(scope, bucket, path, forbiddenDownload, async () => true);
    assert.equal(await secondHit.text(), payloadText, `${bucket} (${label}) must retain cache on subsequent read`);
    assert.equal(downloadCalls, 0, `${bucket} (${label}) subsequent read must still hit cache without downloading`);
  }
});

test('Invariant 1b: cached attachment read returns promptly without blocking on hanging signing network', async t => {
  let releaseHang: (() => void) | undefined;
  const mock = createAcceptanceMockClient({ signMode: { kind: 'ok' } });
  const scope: FieldImageScope = {
    client: mock.client,
    userId: mock.userId,
    teamId: randomUUID(),
    eventId: randomUUID(),
  };
  const bucket = 'stallrun-event-maps';
  const path = `${scope.teamId}/${scope.eventId}/${randomUUID()}`;
  const key = fieldMediaPathKey(bucket, path);

  await fieldImageBytes(mock.client).read(
    scope,
    key,
    fieldPrivateImageAge,
    async () => ({ blob: new Blob(['instant-map-bg'], { type: 'image/webp' }) }),
  );
  releaseFieldMediaCache(scope);

  t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('Network unreachable');
  });
  mock.setSignMode({
    kind: 'hang',
    onPending: (finish) => { releaseHang = finish; },
  });

  try {
    const start = Date.now();
    const blob = await Promise.race([
      readFieldAttachmentBytes(scope, bucket, path, async () => {
        throw new Error('download must not run');
      }, async () => true),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('readFieldAttachmentBytes blocked on signing network')), 300)),
    ]);
    assert.equal(await blob.text(), 'instant-map-bg');
    assert.ok(Date.now() - start < 300, 'Local-first read must return without waiting for signing');
  } finally {
    releaseHang?.();
  }
});

// ============================================================================
// Invariant 2: Explicit 401/403 / denial, accessLost, logout/actor switch,
//              corrupted blob, and strict [userId, teamId, eventId] isolation
// ============================================================================

test('Invariant 2a: explicit 401 / 403 / sign_reads omission clears cached bytes, while 503 / timeout does not', async () => {
  const revocations: { label: string; mode: SignMode; shouldReject: boolean }[] = [
    { label: 'HTTP 401', mode: { kind: 'http-status', status: 401, message: 'Unauthorized' }, shouldReject: true },
    { label: 'HTTP 403', mode: { kind: 'http-status', status: 403, message: 'Forbidden' }, shouldReject: true },
    { label: 'explicit sign_reads omission', mode: { kind: 'omit-all' }, shouldReject: false },
  ];

  for (const { label, mode, shouldReject } of revocations) {
    const mock = createAcceptanceMockClient({ signMode: { kind: 'ok' } });
    const scope: FieldImageScope = {
      client: mock.client,
      userId: mock.userId,
      teamId: randomUUID(),
      eventId: randomUUID(),
    };
    const bucket = 'stallrun-demand-images';
    const path = `${scope.teamId}/${scope.eventId}/task/secret.png`;
    const key = fieldMediaPathKey(bucket, path);

    await fieldImageBytes(mock.client).read(
      scope,
      key,
      fieldPrivateImageAge,
      async () => ({ blob: new Blob(['sensitive-cached'], { type: 'image/png' }) }),
    );
    releaseFieldMediaCache(scope);

    // Transient 503 must NOT clear cached bytes.
    mock.setSignMode({ kind: 'http-status', status: 503, message: 'Service Unavailable' });
    await assert.rejects(() => signFieldMediaPaths(scope, bucket, [path]));
    let redownloadsAfter503 = 0;
    const stillCached = await fieldImageBytes(mock.client).read(
      scope,
      key,
      fieldPrivateImageAge,
      async () => {
        redownloadsAfter503++;
        return { blob: new Blob(['unexpected'], { type: 'image/png' }) };
      },
    );
    assert.equal(await stillCached.text(), 'sensitive-cached', `${label}: 503 must not evict cached bytes`);
    assert.equal(redownloadsAfter503, 0);

    // Explicit auth denial / revocation MUST clear the cached byte entry.
    mock.setSignMode(mode);
    if (shouldReject) {
      await assert.rejects(() => signFieldMediaPaths(scope, bucket, [path]));
    } else {
      const signed = await signFieldMediaPaths(scope, bucket, [path]);
      assert.equal(signed.has(path), false);
    }

    let redownloadsAfterRevoke = 0;
    const afterRevoke = await fieldImageBytes(mock.client).read(
      scope,
      key,
      fieldPrivateImageAge,
      async () => {
        redownloadsAfterRevoke++;
        return { blob: new Blob(['refetched-after-clear'], { type: 'image/png' }) };
      },
    );
    assert.equal(redownloadsAfterRevoke, 1, `${label} must clear cached bytes so next read misses cache`);
    assert.equal(await afterRevoke.text(), 'refetched-after-clear');
  }
});

test('Invariant 2b: accessLost (clearFieldMediaCache), actor switch/logout, and corrupted blob verify() clear cache', async () => {
  const mock = createAcceptanceMockClient({ signMode: { kind: 'ok' } });
  const userA = mock.userId;
  const userB = randomUUID();
  const teamId = randomUUID();
  const event1 = randomUUID();
  const event2 = randomUUID();
  const scopeA1: FieldImageScope = { client: mock.client, userId: userA, teamId, eventId: event1 };
  const scopeA2: FieldImageScope = { client: mock.client, userId: userA, teamId, eventId: event2 };
  const scopeB1: FieldImageScope = { client: mock.client, userId: userB, teamId, eventId: event1 };
  const bucket = 'stallrun-field-chat';
  const path = `${teamId}/${event1}/msg.png`;
  const key = fieldMediaPathKey(bucket, path);

  // 1. accessLost -> clearFieldMediaCache(scopeA1) clears scopeA1 only, keeping scopeA2 intact.
  await fieldMediaCache(scopeA1).urls.read([key], async () => new Map([[key, 'https://cdn.example/a1']]));
  await fieldMediaCache(scopeA2).urls.read([key], async () => new Map([[key, 'https://cdn.example/a2']]));
  await fieldImageBytes(mock.client).read(scopeA1, key, fieldPrivateImageAge, async () => ({ blob: new Blob(['a1-bytes']) }));
  await fieldImageBytes(mock.client).read(scopeA2, key, fieldPrivateImageAge, async () => ({ blob: new Blob(['a2-bytes']) }));

  await clearFieldMediaCache(scopeA1);
  assert.equal(fieldMediaCache(scopeA1).urls.peek(key), undefined);
  assert.equal(fieldMediaCache(scopeA2).urls.peek(key), 'https://cdn.example/a2');
  let a1Reloads = 0;
  await fieldImageBytes(mock.client).read(scopeA1, key, fieldPrivateImageAge, async () => {
    a1Reloads++;
    return { blob: new Blob(['a1-reloaded']) };
  });
  assert.equal(a1Reloads, 1, 'clearFieldMediaCache must evict byte cache for revoked scope');
  let a2Reloads = 0;
  assert.equal(await (await fieldImageBytes(mock.client).read(scopeA2, key, fieldPrivateImageAge, async () => {
    a2Reloads++;
    return { blob: new Blob(['unused']) };
  })).text(), 'a2-bytes');
  assert.equal(a2Reloads, 0, 'clearFieldMediaCache must not touch sibling event scope');

  // 2. Actor switch & logout clear other actors' caches.
  await fieldMediaCache(scopeA1).urls.read([key], async () => new Map([[key, 'https://cdn.example/a1']]));
  await fieldMediaCache(scopeB1).urls.read([key], async () => new Map([[key, 'https://cdn.example/b1']]));
  await fieldImageBytes(mock.client).read(scopeB1, key, fieldPrivateImageAge, async () => ({ blob: new Blob(['b1-bytes']) }));

  await syncFieldImageByteActor(mock.client, userB);
  discardOtherFieldMediaActors(mock.client, userB);
  assert.equal(fieldMediaCache(scopeA1).urls.peek(key), undefined);
  assert.equal(fieldMediaCache(scopeB1).urls.peek(key), 'https://cdn.example/b1');
  await assert.rejects(() => fieldImageBytes(mock.client).read(scopeA1, key, fieldPrivateImageAge, async () => ({ blob: new Blob(['x']) })), /账号/);

  // Switching back to userA must miss because userA's old cached bytes were purged.
  await syncFieldImageByteActor(mock.client, userA);
  let userAReloads = 0;
  await fieldImageBytes(mock.client).read(scopeA1, key, fieldPrivateImageAge, async () => {
    userAReloads++;
    return { blob: new Blob(['a1-fresh']) };
  });
  assert.equal(userAReloads, 1);

  // Full logout (null) clears all actors.
  await syncFieldImageByteActor(mock.client, null);
  discardOtherFieldMediaActors(mock.client, null);
  assert.equal(fieldMediaCache(scopeB1).urls.peek(key), undefined);

  // 3. Corrupted cached blob (verify returns false) clears cache and forces fresh download.
  const corruptMock = createAcceptanceMockClient({ signMode: { kind: 'ok' } });
  const corruptScope: FieldImageScope = { client: corruptMock.client, userId: corruptMock.userId, teamId, eventId: event1 };
  const corruptKey = fieldMediaPathKey(bucket, path);
  await fieldImageBytes(corruptMock.client).read(corruptScope, corruptKey, fieldPrivateImageAge, async () => ({
    blob: new Blob(['corrupted-payload'], { type: 'image/png' }),
  }));

  let freshDownloads = 0;
  const repaired = await readFieldAttachmentBytes(
    corruptScope,
    bucket,
    path,
    async () => {
      freshDownloads++;
      return new Blob(['valid-payload'], { type: 'image/png' });
    },
    async bytes => (await bytes.text()) === 'valid-payload',
  );
  assert.equal(freshDownloads, 1, 'verify(bytes) === false must clear corrupted cache and re-download');
  assert.equal(await repaired.text(), 'valid-payload');
});

test('Invariant 2c: strict [userId, teamId, eventId] isolation across FieldImageBytes and fieldMediaCache', async () => {
  const mock = createAcceptanceMockClient({ signMode: { kind: 'ok' } });
  const u1 = randomUUID(), u2 = randomUUID();
  const t1 = randomUUID(), t2 = randomUUID();
  const e1 = randomUUID(), e2 = randomUUID();
  const base: FieldImageScope = { client: mock.client, userId: u1, teamId: t1, eventId: e1 };
  const others: { axis: string; scope: FieldImageScope }[] = [
    { axis: 'userId', scope: { client: mock.client, userId: u2, teamId: t1, eventId: e1 } },
    { axis: 'teamId', scope: { client: mock.client, userId: u1, teamId: t2, eventId: e1 } },
    { axis: 'eventId', scope: { client: mock.client, userId: u1, teamId: t1, eventId: e2 } },
  ];

  const key = fieldMediaPathKey('stallrun-demand-images', 'shared/object.png');
  const diskRows = new Map<string, { blob: Blob; expires: number }>();
  const diskKey = (s: FieldImageByteScope, k: string) => JSON.stringify([s.userId, s.teamId, s.eventId, k]);
  const bytesStore = new FieldImageBytes({
    read: async (s, k) => diskRows.get(diskKey(s, k)),
    write: async (s, k, blob, age) => { diskRows.set(diskKey(s, k), { blob, expires: Date.now() + age }); },
    remove: async (s, k) => {
      if (k !== undefined) diskRows.delete(diskKey(s, k));
      else for (const id of [...diskRows.keys()]) if (id.startsWith(JSON.stringify([s.userId, s.teamId, s.eventId]).slice(0, -1))) diskRows.delete(id);
    },
  });

  await fieldMediaCache(base).urls.read([key], async () => new Map([[key, 'https://cdn.example/base']]));
  await bytesStore.read(base, key, fieldPrivateImageAge, async () => ({ blob: new Blob(['base-secret']) }));
  await fieldImageBytes(mock.client).read(base, key, fieldPrivateImageAge, async () => ({ blob: new Blob(['base-mem']) }));

  for (const { axis, scope } of others) {
    assert.equal(fieldMediaCache(scope).urls.peek(key), undefined, `fieldMediaCache must isolate by ${axis}`);
    let diskMiss = false;
    const isolatedDisk = await bytesStore.read(scope, key, fieldPrivateImageAge, async () => {
      diskMiss = true;
      return { blob: new Blob([`other-${axis}`]) };
    });
    assert.equal(diskMiss, true, `FieldImageBytes disk/memory must isolate by ${axis}`);
    assert.equal(await isolatedDisk.text(), `other-${axis}`);

    let memMiss = false;
    const isolatedMem = await fieldImageBytes(mock.client).read(scope, key, fieldPrivateImageAge, async () => {
      memMiss = true;
      return { blob: new Blob([`mem-${axis}`]) };
    });
    assert.equal(memMiss, true, `fieldImageBytes(client) must isolate by ${axis}`);
    assert.equal(await isolatedMem.text(), `mem-${axis}`);
  }
});

// ============================================================================
// Invariant 3: 16ms coalescing batcher (max 100/batch) & 1800s TTL / 25-min RAM
// ============================================================================

test('Invariant 3a: signFieldMediaPaths coalesces back-to-back calls within 16ms window and caps each batch at 100 paths', async () => {
  const mock = createAcceptanceMockClient({ signMode: { kind: 'ok' } });
  const scope: FieldImageScope = {
    client: mock.client,
    userId: mock.userId,
    teamId: randomUUID(),
    eventId: randomUUID(),
  };
  const bucket = 'stallrun-demand-images';

  // 1. 3 separate single-key calls in the same window coalesce into 1 backend sign call.
  const [r1, r2, r3] = await Promise.all([
    signFieldMediaPaths(scope, bucket, ['p/1.png']),
    signFieldMediaPaths(scope, bucket, ['p/2.png']),
    signFieldMediaPaths(scope, bucket, ['p/3.png']),
  ]);
  assert.equal(r1.get('p/1.png'), `https://cdn.example/${bucket}/p%2F1.png`);
  assert.equal(r2.get('p/2.png'), `https://cdn.example/${bucket}/p%2F2.png`);
  assert.equal(r3.get('p/3.png'), `https://cdn.example/${bucket}/p%2F3.png`);
  assert.equal(mock.signCalls.length, 1, `Expected 3 concurrent single-key calls to coalesce into 1 batch, got ${mock.signCalls.length}`);
  assert.deepEqual([...mock.signCalls[0].paths].sort(), ['p/1.png', 'p/2.png', 'p/3.png']);

  // 2. 125 separate single-key calls in the same window coalesce and split into 2 batches: 100 + 25.
  mock.signCalls.length = 0;
  const keys125 = Array.from({ length: 125 }, (_, i) => `bulk/item-${String(i).padStart(3, '0')}.png`);
  const results125 = await Promise.all(keys125.map(path => signFieldMediaPaths(scope, bucket, [path])));
  for (let i = 0; i < keys125.length; i++) {
    assert.ok(results125[i].get(keys125[i]), `Missing signed URL for ${keys125[i]}`);
  }
  assert.equal(mock.signCalls.length, 2, `Expected 125 keys to split into 2 batches (100 + 25), got ${mock.signCalls.length}`);
  const batchSizes = mock.signCalls.map(call => call.paths.length).sort((a, b) => b - a);
  assert.deepEqual(batchSizes, [100, 25]);
  for (const call of mock.signCalls) {
    assert.ok(call.paths.length <= 100, `Batch size ${call.paths.length} exceeded 100`);
  }
});

test('Invariant 3b: signFieldMediaPaths requests expiresIn=1800s and RAM URL cache holds entries for ~25 minutes (1_500_000ms)', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_750_000_000_000 });

  // Gateway path: verify expiresIn === 1800 and 25-min RAM retention.
  const gwMock = createAcceptanceMockClient({ signMode: { kind: 'ok' } });
  const gwScope: FieldImageScope = {
    client: gwMock.client,
    userId: gwMock.userId,
    teamId: randomUUID(),
    eventId: randomUUID(),
  };
  const bucket = 'stallrun-demand-images';
  const path = 'ttl/catalog.png';
  const cacheKey = fieldMediaPathKey(bucket, path);

  const first = await signFieldMediaPaths(gwScope, bucket, [path]);
  assert.ok(first.get(path));
  assert.equal(gwMock.signCalls.length, 1);
  assert.equal(gwMock.signCalls[0].via, 'gateway');
  assert.equal(gwMock.signCalls[0].expiresIn, 1800, 'signFieldMediaPaths must request expiresIn = 1800 seconds');

  // After 20 minutes (1_200_000ms), entry must STILL be cached in RAM without re-signing.
  t.mock.timers.tick(20 * 60 * 1000);
  assert.ok(fieldMediaCache(gwScope).urls.peek(cacheKey), 'URL must remain cached in RAM after 20 minutes');
  await signFieldMediaPaths(gwScope, bucket, [path]);
  assert.equal(gwMock.signCalls.length, 1, 'Signing within 25-min RAM TTL must not hit network');

  // After 26 minutes total (+6 min = 1_560_000ms > 1_500_000ms), entry must expire and re-sign.
  t.mock.timers.tick(6 * 60 * 1000);
  assert.equal(fieldMediaCache(gwScope).urls.peek(cacheKey), undefined, 'URL must expire after 25 minutes');
  await signFieldMediaPaths(gwScope, bucket, [path]);
  assert.equal(gwMock.signCalls.length, 2, 'Expired URL must trigger fresh sign');

  // Legacy fallback path (createSignedUrls): verify expiresIn === 1800 as well.
  const legacyMock = createAcceptanceMockClient({ signMode: { kind: 'legacy-fallback' } });
  const legacyScope: FieldImageScope = {
    client: legacyMock.client,
    userId: legacyMock.userId,
    teamId: randomUUID(),
    eventId: randomUUID(),
  };
  const legacyResult = await signFieldMediaPaths(legacyScope, bucket, [path]);
  assert.ok(legacyResult.get(path));
  const legacySign = legacyMock.signCalls.find(call => call.via === 'legacy');
  assert.ok(legacySign, 'Expected legacy createSignedUrls fallback call');
  assert.equal(legacySign.expiresIn, 1800, 'Legacy createSignedUrls fallback must also request expiresIn = 1800 seconds');
});

// ============================================================================
// Invariant 4: Preload refactor (no template_snapshot, fault tolerance,
//              4-tier priority order, batch 100 / concurrency 6, readiness)
// ============================================================================

test('Invariant 4a: field-image-preload.ts never queries template_snapshot, tolerates source failures independently, and preserves 4-tier priority order', async () => {
  const preloadSource = stripComments(readSource('src/lib/field-image-preload.ts'));
  assert.ok(
    !preloadSource.includes('template_snapshot'),
    'src/lib/field-image-preload.ts MUST NOT query giant template_snapshot column from event_maps',
  );

  const collectFn = (preloadMod as Record<string, unknown>).collectFieldEventImages as
    | ((scope: FieldImageScope, signal: AbortSignal, update?: (count: number) => void) => Promise<preloadMod.PreloadImage[]>)
    | undefined;
  if (typeof collectFn !== 'function') {
    assert.fail('src/lib/field-image-preload.ts must export collectFieldEventImages(scope, signal, update) for testable prioritized collection');
  }

  const teamId = randomUUID();
  const eventId = randomUUID();
  const mapId = randomUUID();
  const taskId = randomUUID();
  const roomId = randomUUID();
  const mapBgPath = `${teamId}/${eventId}/${randomUUID()}`;
  const catalogPath = `${teamId}/${eventId}/${taskId}/catalog.png`;
  const productPath = `${teamId}/${eventId}/${taskId}/product.png`;
  const notePath = `${teamId}/${eventId}/${taskId}/note.png`;
  const boothNotePath = `${teamId}/${eventId}/${taskId}/booth-note.png`;
  const fieldPhotoPath = `${teamId}/${eventId}/${taskId}/photo-1.jpg`;
  const chatPath = `${teamId}/${eventId}/chat-1.jpg`;
  const commentPath = `${teamId}/${eventId}/comment-1.jpg`;

  const demandTask = {
    taskId,
    requestId: randomUUID(),
    eventMapId: mapId,
    eventBoothId: randomUUID(),
    boothCode: 'A-01a',
    venueName: '東京ビッグサイト',
    hallName: '東456',
    customerRef: 'C1',
    customerName: '客户A',
    itemName: '新刊',
    quantityRequested: 1,
    unitLabel: '本',
    maxUnitPriceMinor: 1000,
    note: null,
    boothCustomerNote: null,
    boothURL: null,
    priority: 'high',
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
    catalogImages: [{ path: catalogPath, url: '', alt: 'catalog' }],
    productImages: [{ path: productPath, url: '', alt: 'product' }],
    orderNoteImages: [{ path: notePath, url: '', alt: 'note' }],
  } as CloudDemandTask;

  // 1. All 6 sources healthy: verify no template_snapshot query + exact 4-tier priority ordering.
  const healthyMock = createAcceptanceMockClient({
    rpcHandler(name) {
      if (name === 'list_demand_tasks') return { data: [demandTask], error: null };
      if (name === 'list_field_booth_purchase_images') return { data: [boothNotePath], error: null };
      return { data: [], error: null };
    },
    fromHandler(table) {
      if (table === 'event_maps') {
        const bg = { bucket: 'stallrun-event-maps', path: mapBgPath };
        return {
          data: [{
            id: mapId,
            background: bg,
            template: { background: bg },
            template_version: { background: bg },
            template_versions: { background: bg },
          }],
          error: null,
        };
      }
      if (table === 'field_chat_messages') {
        return { data: [{ id: randomUUID(), image_paths: [chatPath], owner: roomId, room_id: roomId }], error: null };
      }
      if (table === 'field_task_comments') {
        return { data: [{ id: randomUUID(), image_paths: [commentPath], owner: taskId, task_id: taskId }], error: null };
      }
      return { data: [], error: null };
    },
    managedPhotosHandler: () => ({
      items: [{ logical_path: fieldPhotoPath, byte_size: 1024 }],
      hasMore: false,
      nextCursor: null,
    }),
  });
  const healthyScope: FieldImageScope = { client: healthyMock.client, userId: healthyMock.userId, teamId, eventId };
  const collected = await collectFn(healthyScope, new AbortController().signal, () => {});

  for (const query of healthyMock.selectCalls.filter(call => call.table === 'event_maps')) {
    assert.ok(!query.fields.includes('template_snapshot'), `event_maps select must not include template_snapshot: ${query.fields}`);
  }

  const bucketOf = (item: preloadMod.PreloadImage) => (item.kind === 'storage' ? item.bucket : item.kind);
  const tierOf = (item: preloadMod.PreloadImage): number => {
    const b = bucketOf(item);
    if (b === 'stallrun-event-maps' || b === 'stallrun-map-drafts') return 1;
    if (b === 'stallrun-demand-images' || b === 'stallrun-booth-notes' || item.kind !== 'storage') return 2;
    if (b === 'stallrun-field-photos') return 3;
    if (b === 'stallrun-field-chat' || b === 'stallrun-field-task-comments') return 4;
    return 99;
  };

  const tiers = collected.map(tierOf);
  assert.ok(tiers.includes(1), 'Collected items must include Tier 1 map backgrounds');
  assert.ok(tiers.includes(2), 'Collected items must include Tier 2 demand/note images');
  assert.ok(tiers.includes(3), 'Collected items must include Tier 3 field photos');
  assert.ok(tiers.includes(4), 'Collected items must include Tier 4 chat & comment attachments');
  for (let i = 1; i < tiers.length; i++) {
    assert.ok(
      tiers[i] >= tiers[i - 1],
      `Priority order violated at index ${i}: expected monotonic 1->2->3->4, got [${tiers.join(', ')}]`,
    );
  }

  // 2. Independent fault tolerance: chat & comment queries fail, yet map backgrounds + demand images still collect cleanly!
  const partialFailMock = createAcceptanceMockClient({
    rpcHandler(name) {
      if (name === 'list_demand_tasks') return { data: [demandTask], error: null };
      if (name === 'list_field_booth_purchase_images') return { data: null, error: { message: 'notes temporarily unavailable' } };
      return { data: [], error: null };
    },
    fromHandler(table) {
      if (table === 'event_maps') {
        const bg = { bucket: 'stallrun-event-maps', path: mapBgPath };
        return {
          data: [{
            id: mapId,
            background: bg,
            template: { background: bg },
            template_version: { background: bg },
            template_versions: { background: bg },
          }],
          error: null,
        };
      }
      if (table === 'field_chat_messages') {
        return { data: null, error: { message: 'chat table query failed' } };
      }
      if (table === 'field_task_comments') {
        return { data: null, error: { message: 'comment table query failed' } };
      }
      return { data: [], error: null };
    },
    photoListHandler: () => ({ data: null, error: { message: 'storage list failed' } }),
  });
  const faultScope: FieldImageScope = { client: partialFailMock.client, userId: partialFailMock.userId, teamId, eventId };
  const surviving = await collectFn(faultScope, new AbortController().signal, () => {});
  const survivingPaths = surviving.flatMap(item => item.kind === 'storage' ? [item.path] : []);
  assert.ok(survivingPaths.includes(mapBgPath), 'Map background must still be collected when non-core sources fail');
  assert.ok(survivingPaths.includes(catalogPath), 'Demand catalog image must still be collected when non-core sources fail');
  assert.ok(survivingPaths.includes(productPath), 'Demand product image must still be collected when non-core sources fail');
});

test('Invariant 4b: warmEventImages uses batch size 100 and download concurrency 6', async () => {
  const signal = new AbortController().signal;
  const items: preloadMod.PreloadImage[] = Array.from({ length: 125 }, (_, i) => ({
    kind: 'storage',
    key: `k-${i}`,
    bucket: 'stallrun-demand-images',
    path: `p-${i}`,
  }));

  const stored = new Map<string, number>();
  const prepareBatchSizes: number[] = [];
  let active = 0;
  let peakConcurrency = 0;

  const result = await preloadMod.warmEventImages(
    items,
    {
      budget: { count: 4096, bytes: 512 * 1024 * 1024 },
      prepare: async batch => {
        prepareBatchSizes.push(batch.length);
      },
      stored: async () => new Map(stored),
      load: async item => {
        active++;
        peakConcurrency = Math.max(peakConcurrency, active);
        await new Promise(resolve => setTimeout(resolve, 10));
        stored.set(item.key, 1024);
        active--;
      },
      finishWrites: async () => {},
    },
    signal,
    () => {},
  );

  assert.equal(result.retained, 125);
  assert.deepEqual(prepareBatchSizes, [100, 25], `warmEventImages must batch by 100 (not 12), got [${prepareBatchSizes.join(', ')}]`);
  assert.equal(peakConcurrency, 6, `warmEventImages must use download concurrency 6 (not 3), got ${peakConcurrency}`);
});

test('Invariant 4c: field-image-byte-store and FieldImagePreload expose persistent local readiness summary on reopen', async () => {
  const readSummary = (byteStoreMod as Record<string, unknown>).readFieldImageCacheSummary as
    | ((scope: FieldImageByteScope) => Promise<{ count: number; preloadedCount?: number; bytes: number; updatedAt?: number | null }>)
    | undefined;
  if (typeof readSummary !== 'function') {
    assert.fail('src/lib/field-image-byte-store.ts must export readFieldImageCacheSummary(scope) for persistent local readiness');
  }

  // Without IndexedDB in Node, summary helper must degrade safely without throwing.
  const emptySummary = await readSummary({ userId: randomUUID(), teamId: randomUUID(), eventId: randomUUID() });
  assert.equal(emptySummary.count, 0);
  assert.equal(emptySummary.bytes, 0);

  const preloadUiSource = stripComments(readSource('src/components/FieldImagePreload.tsx'));
  assert.match(
    preloadUiSource,
    /\breadFieldImageCacheSummary\b/,
    'FieldImagePreload.tsx must load persistent readiness summary via readFieldImageCacheSummary on mount/reopen',
  );
  assert.match(
    preloadUiSource,
    /离线|已缓存/,
    'FieldImagePreload.tsx must surface cached/offline-ready summary state instead of resetting blank',
  );
});

// ============================================================================
// Invariant 5: Component local-first wiring checks (static + behavioral)
// ============================================================================

test('Invariant 5a: FieldCachedImage attempts local cache read before signing and supports optional/empty src', () => {
  const source = stripComments(readSource('src/components/FieldCachedImage.tsx'));

  // Must accept optional src so callers can mount with { scope, bucket, path } without pre-signing.
  assert.match(
    source,
    /\bsrc\?\s*:\s*string\b/,
    'FieldCachedImage Props must accept optional src?: string for local-first mounting with { scope, bucket, path }',
  );

  // Must invoke fieldImageBytes(...).read BEFORE any signFieldMediaPaths call in the component body.
  const fnStart = source.indexOf('export default function FieldCachedImage');
  assert.ok(fnStart >= 0, 'FieldCachedImage default export not found');
  const body = source.slice(fnStart);
  const cacheReadIndex = body.indexOf('fieldImageBytes(');
  const signCallIndex = body.indexOf('signFieldMediaPaths(');
  assert.ok(cacheReadIndex >= 0, 'FieldCachedImage must read from fieldImageBytes');
  assert.ok(
    signCallIndex === -1 || cacheReadIndex < signCallIndex,
    'FieldCachedImage must read from fieldImageBytes FIRST and only call signFieldMediaPaths inside cache-miss download',
  );
});

test('Invariant 5b: LiveFieldTaskCard does not gate FieldCachedImage behind signDemandImages or its own IntersectionObserver(80px)', () => {
  const source = stripComments(readSource('src/components/LiveFieldTaskCard.tsx'));
  assert.doesNotMatch(
    source,
    /\bsignDemandImages\b/,
    'LiveFieldTaskCard.tsx must NOT import or call signDemandImages',
  );
  assert.doesNotMatch(
    source,
    /\bnew\s+IntersectionObserver\b/,
    'LiveFieldTaskCard.tsx must NOT maintain its own IntersectionObserver for signing previews',
  );
  assert.doesNotMatch(
    source,
    /rootMargin\s*:\s*['"]80px['"]/,
    'LiveFieldTaskCard.tsx must NOT keep the legacy 80px signing observer',
  );
  assert.match(
    source,
    /<FieldCachedImage\b/,
    'LiveFieldTaskCard.tsx must still render FieldCachedImage directly for demand thumbnails',
  );
});

test('Invariant 5c: useFieldImageSource allows immediate local-first display without blocking on signDemandImages', () => {
  const source = stripComments(readSource('src/lib/field-image-gallery.ts'));
  assert.doesNotMatch(
    source,
    /\bsignDemandImages\s*\(/,
    'useFieldImageSource in src/lib/field-image-gallery.ts must NOT call signDemandImages to gate rendering',
  );

  // Behavioral check via React SSR probe: private path entry must immediately expose
  // { scope, bucket, path } with loading: false and failed: false (zero signing gate).
  const mock = createAcceptanceMockClient({ signMode: { kind: 'offline' } });
  const scope = { client: mock.client, teamId: randomUUID(), eventId: randomUUID(), userId: mock.userId };
  const path = `${scope.teamId}/${scope.eventId}/task/catalog-1.png`;
  const entries: FieldImageGalleryEntry[] = [
    { id: 'catalog:1', kind: 'catalog', label: '品书图 1', image: { path, url: '', alt: '封面' } },
  ];

  let observed: FieldImageSource[] = [];
  function Probe() {
    const result = useFieldImageSource(scope, entries);
    observed = result.images;
    return null;
  }
  renderToStaticMarkup(React.createElement(Probe));

  assert.equal(observed.length, 1);
  assert.equal(observed[0].resource.bucket, 'stallrun-demand-images');
  assert.equal(observed[0].resource.path, path);
  assert.equal(observed[0].loading, false, 'useFieldImageSource must not mark path-backed entries as loading before signing');
  assert.equal(observed[0].failed, false, 'useFieldImageSource must not mark path-backed entries as failed when unsigned');
});

test('Invariant 5d: FieldBoothPurchaseEditor has zero raw <img> tags and uses FieldCachedImage', () => {
  const source = stripComments(readSource('src/components/FieldBoothPurchaseEditor.tsx'));
  assert.doesNotMatch(
    source,
    /<img\b/,
    'src/components/FieldBoothPurchaseEditor.tsx must have ZERO raw <img> tags',
  );
  assert.match(
    source,
    /<FieldCachedImage\b/,
    'src/components/FieldBoothPurchaseEditor.tsx must use FieldCachedImage for preview images',
  );
});
