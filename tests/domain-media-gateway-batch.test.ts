import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { MediaConfig } from '../supabase/functions/_shared/s3-media.ts';

// Exercise the Edge handler with real signing and isolated RPC / S3 fixtures under node:test or Vitest --globals.
const test = (globalThis as { test?: typeof import('node:test').test }).test ?? (await import('node:test')).test;
const { createMediaGatewayHandler } = await import(new URL('../supabase/functions/media-storage-gateway/index.ts', import.meta.url).href);
const config = {
  provider: 's3' as const, bucket: 'gateway-test', region: 'ap-northeast-1', accessKeyId: randomUUID(),
  secretAccessKey: randomUUID(), forcePathStyle: false, prefix: 'test', uploadTtl: 300, readTtl: 120,
};
const bucket = 'stallrun-demand-images', owner = randomUUID(), token = randomUUID();
const item = (path: string) => ({ bucket, path, mimeType: 'image/png', byteSize: 3 });
const row = (id: string) => ({
  id, status: 'pending', owner_id: owner, byte_size: 3, mime_type: 'image/png', object_key: id, storage_bucket: config.bucket,
});
type Args = Record<string, unknown>;
type Rpc = (name: string, args: Args) => { data?: unknown; error?: { code: string } };
const unexpected: Rpc = name => assert.fail(name);

function gateway(callerRpc: Rpc, serviceRpc: Rpc = unexpected, storage: MediaConfig = config) {
  const auth: string[] = [];
  const handle = createMediaGatewayHandler({
    config: storage, service: { rpc: serviceRpc },
    caller: () => ({ rpc: callerRpc, auth: { getUser(jwt: string) { auth.push(jwt); return { data: { user: { id: owner } } }; } } }),
  });
  function send(body: Args, authenticated = true): Promise<Response> {
    return handle(new Request('https://gateway.example.test', { method: 'POST', body: JSON.stringify(body),
      headers: authenticated ? { authorization: 'Bearer ' + token } : {} }));
  }
  return { auth, send };
}

function head(uploadId: string, size = 3) {
  return new Response(null, { headers: { etag: '"fixture"', 'content-length': String(size),
    'content-type': 'image/png', 'x-amz-meta-upload-id': uploadId } });
}

test('prepare_upload_batch authenticates once per request, keeps order, retries stale cleanup and isolates conflicts', async () => {
  const id = randomUUID(), stale = randomUUID(), digest = 'a'.repeat(64);
  let register = 0;
  const authorized: unknown[] = [], cleaned: unknown[] = [];
  const { auth, send } = gateway((name, args) => {
    assert.equal(name, 'media_authorize_upload');
    authorized.push(args.p_path);
    if (args.p_path === 'ready') return { data: { status: 'already_exists' } };
    if (args.p_path === 'denied') return { error: { code: '42501' } };
    return { data: { status: 'authorized', ownerId: owner } };
  }, (name, args) => {
    if (name === 'media_abort_pending_upload') {
      cleaned.push([args.p_upload_id, args.p_storage_deleted ?? false]);
      return { data: row(stale) };
    }
    assert.equal(name, 'media_register_pending_upload');
    assert.equal(args.p_owner_id, owner);
    if (args.p_path === 'busy') return { error: { code: 'PT409' } };
    assert.equal(args.p_path, 'fresh');
    assert.equal(args.p_sha256, digest);
    return { data: ++register === 1 ? { ...row(stale), status: 'cleanup_required' } : row(id) };
  });
  const savedFetch = globalThis.fetch;
  const storage: string[] = [];
  globalThis.fetch = async (_, init) => {
    storage.push(init!.method!);
    return init?.method === 'HEAD' ? head(stale) : new Response(null, { status: 204 });
  };
  try {
    const response = await send({ action: 'prepare_upload_batch', items: [
      { ...item('fresh'), sha256: digest }, item('ready'), item('denied'), item('busy'),
    ] });
    assert.equal(response.status, 200);
    const { items } = await response.json();
    assert.deepEqual(auth, [token]);
    assert.deepEqual(authorized.sort(), ['busy', 'denied', 'fresh', 'ready']);
    assert.deepEqual(items.slice(1), [{ mode: 'already_exists' }, { status: 403, error: 'Access denied' },
      { status: 409, error: 'Upload state changed' }]);
    assert.equal(items[0].mode, 's3');
    assert.equal(items[0].uploadId, id);
    assert.equal(items[0].headers['x-amz-meta-upload-id'], id);
    assert.equal(new URL(items[0].putUrl).pathname, '/test/' + bucket + '/fresh');
    assert.deepEqual(cleaned, [[stale, false], [stale, true]]);
    assert.deepEqual(storage, ['HEAD', 'DELETE']);
  } finally { globalThis.fetch = savedFetch; }
});

test('batch cleanup tolerates a concurrent completion and closes a reservation if signing fails', async () => {
  const stale = randomUUID(), id = randomUUID();
  let attempt = 0;
  const cleaned: unknown[] = [];
  const { send } = gateway(() => ({ data: { status: 'authorized', ownerId: owner } }), (name, args) => {
    if (name === 'media_abort_pending_upload') {
      if (args.p_upload_id === stale) return { error: { code: 'PT409' } };
      cleaned.push([args.p_upload_id, args.p_storage_deleted ?? false]);
      return { data: row(id) };
    }
    assert.equal(name, 'media_register_pending_upload');
    if (args.p_path === 'concurrent') return { data: ++attempt === 1
      ? { ...row(stale), status: 'cleanup_required' } : { status: 'already_exists' } };
    return { data: row(id) };
  }, { ...config, uploadTtl: 0 }); // Inject a presigner failure after registration.
  const savedFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(null, { status: 404 });
  try {
    const response = await send({ action: 'prepare_upload_batch', items: [item('concurrent'), item('unsigned')] });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).items, [{ mode: 'already_exists' }, { status: 503, error: 'Media service unavailable' }]);
    assert.deepEqual(cleaned, [[id, false], [id, true]]);
  } finally { globalThis.fetch = savedFetch; }
});

test('batch envelopes reject empty, oversized, malformed and duplicate input before any upload RPC', async () => {
  const id = randomUUID(), paths = Array.from({ length: 21 }, (_, i) => item('file-' + i));
  let calls = 0;
  const rpc = () => { calls++; return { data: { status: 'authorized', ownerId: owner } }; };
  const { auth, send } = gateway(rpc, rpc, { provider: 'supabase' });
  for (const items of [[], paths, [paths[0], { ...paths[0], byteSize: 5 }], [paths[0], null], [paths[0], { ...paths[1], byteSize: -1 }]]) {
    assert.equal((await send({ action: 'prepare_upload_batch', items })).status, 400);
  }
  for (const uploadIds of [[], paths.map(() => randomUUID()), [id, id.toUpperCase()], [id, 'malformed']]) {
    assert.equal((await send({ action: 'finalize_upload_batch', uploadIds })).status, 400);
  }
  assert.equal((await send({ action: 'prepare_upload_batch', items: [paths[0]] }, false)).status, 401);
  assert.equal(calls, 0);
  auth.length = 0;
  const result = await send({ action: 'prepare_upload_batch', items: paths.slice(0, 20) });
  assert.equal(result.status, 200);
  assert.deepEqual((await result.json()).items, Array.from({ length: 20 }, () => ({ mode: 'supabase_fallback' })));
  assert.deepEqual(auth, [token]);
  assert.equal(calls, 20);
});

test('finalize_upload_batch checks S3 concurrently, skips ready/foreign rows and aborts only mismatched bytes', async () => {
  const [valid, invalid, ready, foreign, offline] = Array.from({ length: 5 }, () => randomUUID());
  const finalized: unknown[] = [], aborted: unknown[] = [], removed: string[] = [], verified = new Set<string>();
  const { auth, send } = gateway(unexpected, (name, args) => {
    const id = String(args.p_upload_id);
    assert.equal(args.p_owner_id, owner);
    if (name === 'media_get_upload') return { data: { ...row(id), status: id === ready ? 'ready' : 'pending',
      owner_id: id === foreign ? randomUUID() : owner } };
    if (name === 'media_abort_pending_upload') {
      aborted.push([id, args.p_storage_deleted ?? false]);
      return { data: row(id) };
    }
    assert.equal(name, 'media_finalize_upload');
    assert.ok(verified.has(id));
    finalized.push([id, args.p_verified_byte_size, args.p_etag]);
    return { data: { status: 'ready' } };
  });
  const savedFetch = globalThis.fetch;
  let active = 0, peak = 0;
  let release!: () => void;
  const latch = new Promise<void>(resolve => { release = resolve; });
  const timeout = setTimeout(release, 1000);
  globalThis.fetch = async (target, init) => {
    const id = new URL(String(target)).pathname.slice(1);
    if (init?.method === 'DELETE') {
      assert.equal(new Headers(init.headers).get('if-match'), '"fixture"');
      removed.push(id);
      return new Response(null, { status: 204 });
    }
    assert.equal(init?.method, 'HEAD');
    peak = Math.max(peak, ++active);
    if (active > 1) release();
    await latch;
    active--;
    if (id === offline) return new Response(null, { status: 503 });
    verified.add(id);
    return head(id, id === invalid ? 5 : 3);
  };
  try {
    const response = await send({ action: 'finalize_upload_batch', uploadIds: [valid, invalid, ready, foreign, offline] });
    assert.equal(response.status, 200);
    assert.deepEqual(auth, [token]);
    assert.deepEqual((await response.json()).items, [{ status: 'ready' }, { status: 422, error: 'Uploaded object failed verification' },
      { status: 'ready' }, { status: 403, error: 'Upload unavailable' }, { status: 503, error: 'Media service unavailable' }]);
    assert.ok(peak > 1);
    assert.deepEqual(verified, new Set([valid, invalid]));
    assert.deepEqual(finalized, [[valid, 3, '"fixture"']]);
    assert.deepEqual(aborted, [[invalid, false], [invalid, true]]);
    assert.deepEqual(removed, [invalid]);
  } finally { clearTimeout(timeout); globalThis.fetch = savedFetch; }
});

test('sign_reads uses CloudFront by default and signs authorized directS3 reads with the same TTL cap', async () => {
  const privateKeyPem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const cloudFront = { domain: 'cdn.example.test', keyPairId: 'test-pair', privateKeyPem };
  const { send } = gateway((name, args) => {
    assert.equal(name, 'media_authorize_reads');
    assert.deepEqual(args, { p_bucket: bucket, p_paths: ['map', 'legacy', 'absent'] });
    return { data: { objects: [{ logical_path: 'map', object_key: 'test/map.png', storage_bucket: config.bucket }], fallbackPaths: ['legacy'] } };
  }, unexpected, { ...config, cloudFront });
  const body = { action: 'sign_reads', bucket, paths: ['map', 'legacy', 'absent'], expiresIn: 600 };
  for (const directS3 of [undefined, false, true]) {
    const response = await send({ ...body, directS3 });
    assert.equal(response.status, 200);
    const { urls, fallbackPaths } = await response.json();
    assert.deepEqual(Object.keys(urls), ['map']);
    assert.deepEqual(fallbackPaths, ['legacy']);
    const url = new URL(urls.map);
    assert.equal(url.pathname, '/test/map.png');
    if (directS3) {
      assert.equal(url.hostname, 'gateway-test.s3.ap-northeast-1.amazonaws.com');
      assert.equal(url.searchParams.get('X-Amz-Expires'), '120');
      assert.match(url.searchParams.get('X-Amz-Signature')!, /^[a-f0-9]{64}$/);
    } else {
      assert.equal(url.hostname, cloudFront.domain);
      assert.equal(url.searchParams.get('Key-Pair-Id'), cloudFront.keyPairId);
    }
  }
  assert.equal((await send({ ...body, directS3: 'true' })).status, 400);
});
