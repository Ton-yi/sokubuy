import assert from 'node:assert/strict';
import { createHash, createHmac, generateKeyPairSync, randomBytes, randomUUID, verify } from 'node:crypto';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  buildMediaObjectKey, presignS3GetUrl, presignS3PutUrl, readS3MediaConfig, s3DeleteObject, s3HeadObject, s3PutObject,
  signCloudFrontUrl, signMediaReadUrl
} from '../supabase/functions/_shared/s3-media.ts';
import {
  uploadManagedMedia, downloadManagedMediaBlob, signManagedMediaPaths, listManagedFieldPhotos, discardManagedDraftMedia,
  signPortalNoticeImages
} from '../src/lib/media-storage.ts';
import { isSafePortalSignedImageUrl, isSafePortalSignedChatImageUrl } from '../src/lib/customer-portal.ts';

import { startNoticeRefresh } from '../src/lib/portal-notice-refresh.ts';
import { collectEventFieldPhotos } from '../src/lib/field-image-preload.ts';
const gatewayModule = await import(new URL('../supabase/functions/media-storage-gateway/index.ts', import.meta.url).href);
const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const bucket = 'stallrun-demand-images';
const config = {  
provider: 's3' as const, bucket: randomUUID(), region: 'auto', accessKeyId: randomUUID(), secretAccessKey: randomBytes(32).toString('hex'),
  endpoint: 'https://r2.example.test', forcePathStyle: true, prefix: 'sokubuy/staging', uploadTtl: 300, readTtl: 300
};
const key = buildMediaObjectKey(config.prefix, bucket, "a/東 %!'()+.png");
const team = randomUUID(), event = randomUUID(), room = randomUUID(), owner = randomUUID(), uploadId = randomUUID();
const token = randomBytes(32).toString('hex');

test('provider defaults, optional CDN, normalization and safe relative logical keys', () => {
  const env: Record<string, string> = {};
  const read = () => readS3MediaConfig({ get: key => env[key] });
  assert.equal(read().provider, 'supabase');
  Object.assign(env, {    
MEDIA_S3_BUCKET: config.bucket, MEDIA_S3_REGION: config.region, MEDIA_S3_ACCESS_KEY_ID: config.accessKeyId,
    MEDIA_S3_SECRET_ACCESS_KEY: config.secretAccessKey, MEDIA_CLOUDFRONT_DOMAIN: 'cdn.example.test'  
});
  const s3 = read();
  assert.equal(s3.provider, 's3');
  if (s3.provider === 's3') assert.deepEqual([s3.uploadTtl, s3.readTtl, s3.cloudFront], [300, 300, undefined]);
  assert.equal(buildMediaObjectKey('/sokubuy/staging/', bucket, 'a/b'), config.prefix + '/' + bucket + '/a/b');
  assert.equal(buildMediaObjectKey('', bucket, 'a'), bucket + '/a');
  for (const path of ['', '/a', 'a//b', 'a/', 'a/../b', 'a\\b', 'a\0b', 'a/./b', 'a\nb']) assert.throws(() => buildMediaObjectKey('', bucket, path));
  assert.throws(() => buildMediaObjectKey('../x', bucket, 'a'));
  env.MEDIA_STORAGE_PROVIDER = 'supabase';
  assert.equal(read().provider, 'supabase');
});

// Recalculate from the wire request with Node's HMAC implementation, including URI and header canonicalization.
function verifyRequest(method: string, target: string, headers: Headers, body?: Uint8Array) {
  const url = new URL(target), q = url.searchParams, auth = headers.get('authorization');
  const signedHeaders = q.get('X-Amz-SignedHeaders') ?? /SignedHeaders=([^,]+)/.exec(auth!)![1];
  const credential = q.get('X-Amz-Credential') ?? /Credential=([^,]+)/.exec(auth!)![1];
  const signature = q.get('X-Amz-Signature') ?? /Signature=([a-f0-9]+)/.exec(auth!)![1];
  const timestamp = q.get('X-Amz-Date') ?? headers.get('x-amz-date')!;
  const [id, date, region, service, term] = credential.split('/');
  assert.deepEqual([id, date, region, service, term], [config.accessKeyId, timestamp.slice(0, 8), config.region, 's3', 'aws4_request']);
  q.delete('X-Amz-Signature');
  const query = [...q.entries()].sort(([a], [b]) => a < b ? -1 : 1).map(([a, b]) => a + '=' + encodeURIComponent(b)).join('&');
  const headerString = signedHeaders.split(';').map(name => name + ':' + (name === 'host' ? url.host : headers.get(name)) + '\n').join('');
  const payload = auth ? digest(body ?? new Uint8Array()) : 'UNSIGNED-PAYLOAD';
  if (auth) assert.equal(headers.get('x-amz-content-sha256'), payload);
  const canonical = [method, url.pathname, query, headerString, signedHeaders, payload].join('\n');
  const scope = [date, region, service, term].join('/');
  let signing = Buffer.from('AWS4' + config.secretAccessKey);
  for (const value of [date, region, service, term]) signing = Buffer.from(createHmac('sha256', signing).update(value).digest());
  const expected = createHmac('sha256', signing).update(['AWS4-HMAC-SHA256', timestamp, scope, digest(canonical)].join('\n')).digest('hex');
  assert.equal(signature, expected);
}
test('SigV4 authenticates the actual PUT/GET URLs and the server PUT/HEAD/DELETE requests', async t => {
  const url = await presignS3PutUrl({ config, key, contentLength: 3, contentType: 'image/png' });
  assert.equal(new URL(url).pathname, '/' + config.bucket + '/' + config.prefix + '/' + bucket + '/a/%E6%9D%B1%20%25%21%27%28%29%2B.png');
  assert.equal(new URL(url).searchParams.get('X-Amz-SignedHeaders'), 'content-length;content-type;host;if-none-match');
  verifyRequest('PUT', url, new Headers({ 'content-length': '3', 'content-type': 'image/png', 'if-none-match': '*' }));
  for (const get of [await presignS3GetUrl({ config, key }), await signMediaReadUrl({ config, key })]) verifyRequest('GET', get, new Headers());
  const aws = await presignS3GetUrl({ config: { ...config, region: 'eu-west-1', endpoint: undefined, forcePathStyle: false }, key });
  assert.equal(new URL(aws).hostname, config.bucket + '.s3.eu-west-1.amazonaws.com');
  const methods: string[] = [];
  t.mock.method(globalThis, 'fetch', async (target: string, init: RequestInit) => {
    methods.push(init.method!);
    if (init.method === 'PUT') assert.equal(new Headers(init.headers).get('cache-control'), 'private, max-age=0');
    verifyRequest(init.method!, target, new Headers(init.headers), init.body as Uint8Array | undefined);
    return new Response(null, { headers: { 'content-length': '3', 'content-type': 'image/png', etag: 'tag' } });
  });
  assert.equal(await s3PutObject({ config, key, bytes: Uint8Array.of(1, 2, 3), contentType: 'image/png', cacheControl: '  private,  \t max-age=0   ' }), 'tag');
  assert.deepEqual(await s3HeadObject({ config, key }), { exists: true, contentLength: 3, contentType: 'image/png', etag: 'tag' });
  await s3DeleteObject({ config, key });
  assert.deepEqual(methods, ['PUT', 'HEAD', 'DELETE']);
});

test('CloudFront canned policy verifies with RSA-SHA1 for both PEM formats and escaped newlines', async () => {
  for (const modulusLength of [2048, 3072, 4096]) {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength });
    for (const type of ['pkcs1', 'pkcs8'] as const) {
      const privateKeyPem = privateKey.export({ type, format: 'pem' }).toString().replace(/\n/g, '\\n');
      const cloudFront = { domain: 'cdn.example.test', keyPairId: randomUUID(), privateKeyPem };
      for (const signed of [await signCloudFrontUrl({ ...cloudFront, key, expiresAtEpoch: 1900000000 }), await signMediaReadUrl({ config: { ...config, cloudFront }, key })]) {
        const url = new URL(signed), resource = url.origin + url.pathname;
        const sig = url.searchParams.get('Signature')!;
        assert.equal(url.searchParams.get('Key-Pair-Id'), cloudFront.keyPairId);
        assert.match(sig, /^[a-zA-Z0-9_~-]+$/);
        const policy = '{"Statement":[{"Resource":' + JSON.stringify(resource) + ',"Condition":{"DateLessThan":{"AWS:EpochTime":' + url.searchParams.get('Expires') + '}}}]}';
        assert.ok(verify('RSA-SHA1', Buffer.from(policy), publicKey, Buffer.from(sig.replace(/-/g, '+').replace(/_/g, '=').replace(/~/g, '/'), 'base64')));
      }
    }
  }
});

type Args = Record<string, unknown>;
function mockRpc(run: (name: string, args: Args) => unknown) {
  return { rpc: async (name: string, args: Args) => ({ data: await run(name, args), error: null }) };
}
function request(body: Args, bearer = true) {
  return new Request('https://edge.example.test/', { method: 'POST', headers: bearer ? { authorization: 'Bearer member' } : {}, body: JSON.stringify(body) });
}
test('gateway authorizes as caller, binds the reservation to the owner and claims pending bytes before DELETE', async t => {
  let status = 'pending', length: number | null = 3, headCode = 200, deleteCode = 204, reservation = uploadId;
  let storageDeleted = false, staleCleanup = false;
  const staleId = randomUUID(), staleOwner = randomUUID();
  const events: string[] = [];
  const row = { id: uploadId, byte_size: 3, mime_type: 'image/png', object_key: key, storage_bucket: config.bucket, owner_id: owner, logical_path: 'path' };
  const caller = {    
...mockRpc((name, args) => {
      events.push('caller/' + name);
      if (name === 'media_authorize_upload') return { status: 'authorized', ownerId: owner };
      if (name === 'media_authorize_reads' || name === 'media_authorize_draft_discard') return { objects: [row], fallbackPaths: ['legacy'] };
      if (name === 'media_list_event_field_photos') {
        assert.deepEqual(args, { p_team_id: team, p_event_id: event, p_after_path: 'cursor', p_limit: 10 });
        return { items: [], nextCursor: null, hasMore: false };
      }
      if (name === 'media_list_field_photos') return [row];
      assert.fail(name + JSON.stringify(args));
    }), auth: { getUser: async (jwt: string) => ({ data: { user: jwt === 'member' ? { id: owner } : null } }) }  
};
  const service = mockRpc((name, args) => {
    events.push('service/' + name);
    if (name === 'customer_portal_authorize_notice_image_reads') {
      assert.ok(['intake', 'portal'].includes(String(args.p_kind))); assert.equal(args.p_token, token);
      return { objects: [row], fallbackPaths: ['legacy'] };
    }
    if (name === 'media_mark_discarded') return { objects: [row], fallbackPaths: ['legacy'] };
    if (name === 'media_register_pending_upload') {
      assert.equal(args.p_owner_id, owner);
      if (staleCleanup) {
        staleCleanup = false;
        return { status: 'cleanup_required', id: staleId, owner_id: staleOwner, storage_bucket: config.bucket, object_key: row.object_key };
      }
      return { id: uploadId, status: 'pending' };
    }
    if (name === 'media_abort_pending_upload' && args.p_upload_id === staleId) {
      assert.equal(args.p_owner_id, staleOwner);
      return { ...row, id: staleId, owner_id: staleOwner, status: 'aborted' };
    }
    assert.equal(args.p_owner_id, owner); assert.equal(args.p_upload_id, uploadId);
    if (name === 'media_get_upload') return { ...row, status, storage_deleted_at: storageDeleted ? 'now' : null };
    if (name === 'media_finalize_upload') { assert.equal(args.p_verified_byte_size, 3); status = 'ready'; return { status }; }
    if (name === 'media_abort_pending_upload') { assert.ok(['aborted','pending'].includes(status)); status = 'aborted'; storageDeleted = args.p_storage_deleted === true; return row; }
    assert.fail(name);
  });
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    events.push(init.method!);
    if (init.method === 'DELETE') {
      if (events.at(-2) === 'HEAD') assert.equal(new Headers(init.headers).get('if-match'), '"object"');
      return new Response(null, { status: deleteCode });
    }
    assert.equal(init.method, 'HEAD'); return new Response(null, { status: headCode, headers: { 'content-type': 'image/png', etag: '"object"', 'x-amz-meta-upload-id': reservation, ...(length === null ? {} : { 'content-length': String(length) }) } });
  });
  const make = (storage: unknown) => gatewayModule.createMediaGatewayHandler({ config: storage, service, caller: () => caller });
  const run = (body: Args, bearer = true) => make(config)(request(body, bearer)) as Promise<Response>;
  const prepare = { action: 'prepare_upload', bucket, path: 'path', mimeType: 'image/png', byteSize: 3 };
  assert.equal((await run(prepare, false)).status, 401);
  assert.equal((await make({ provider: 'supabase' })(request(prepare)).then((r: Response) => r.json())).mode, 'supabase_fallback');
  assert.ok((await (await run(prepare)).json()).putUrl);
  const finalize = { action: 'finalize_upload', uploadId, ownerId: randomUUID(), byteSize: 9999 };
  assert.equal((await run(finalize)).status, 200);
  assert.equal(status, 'ready');
  assert.equal((await run({ action: 'abort_upload', uploadId })).status, 409);
  assert.equal(events.includes('DELETE'), false);
  for (const [code, bytes] of [[404, null], [200, 2]] as const) {
    status = 'pending'; length = bytes; headCode = code; events.length = 0;
    assert.equal((await run(finalize)).status, 422);
    assert.equal(events.includes('DELETE'), code === 200);
    assert.equal(storageDeleted, true);
  }
  status = 'pending'; headCode = 503; events.length = 0;
  assert.equal((await run(finalize)).status, 503);
  assert.deepEqual(events, ['service/media_get_upload', 'HEAD']);
  assert.equal(status, 'pending');
  headCode = 200; length = 3; deleteCode = 503;
  const abort = { action: 'abort_upload', uploadId };
  assert.equal((await (await run(abort)).json()).cleanupPending, true);
  assert.equal(status, 'aborted');
  reservation = randomUUID(); events.length = 0; deleteCode = 204;
  assert.equal((await (await run(abort)).json()).cleanupPending, true);
  assert.ok(!events.includes('DELETE'));
  reservation = uploadId;
  assert.equal((await (await run(abort)).json()).cleanupPending, false);
  assert.equal(storageDeleted, true);
  assert.equal((await run(abort)).status, 409);
  staleCleanup = true; reservation = staleId; events.length = 0; deleteCode = 204; headCode = 200;
  assert.equal((await (await run(prepare)).json()).uploadId, uploadId);
  assert.ok(events.includes('HEAD') && events.includes('DELETE'));
  reservation = uploadId;
  assert.equal((await run({ ...abort, uploadId: [uploadId] })).status, 400);
  assert.equal((await run({ action: 'sign_portal_notice_reads', kind: 'portal', token: [token], paths: [] }, false)).status, 403);
  assert.equal((await run({ action: 'sign_reads', padding: 'é'.repeat(32768) })).status, 413);
  let cancelled = false;
  const stream = new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(8192)); },
    cancel() { cancelled = true; }
  });
  const chunked = new Request('https://edge.example.test', { method: 'POST', body: stream, duplex: 'half',
    headers: { 'Content-Length': '12' } } as RequestInit);
  assert.equal((await make(config)(chunked)).status, 413);
  assert.equal(cancelled, true);
  assert.deepEqual(await (await run({ action: 'list_event_field_photos', teamId: team, eventId: event, afterPath: 'cursor', limit: 10 })).json(),
    { items: [], nextCursor: null, hasMore: false });
  const reads = await (await run({ action: 'sign_reads', bucket, paths: ['path', 'legacy'] })).json();
  assert.ok(reads.urls.path); assert.deepEqual(reads.fallbackPaths, ['legacy']);
  assert.equal((await run({ action: 'list_field_photos', teamId: team, eventId: event, taskId: room })).status, 200);
  assert.equal((await run({ action: 'discard_draft', bucket, paths: ['path'] })).status, 403);
  assert.equal((await run({ action: 'discard_draft', bucket: 'stallrun-portal-notice-images', paths: ['path'] })).status, 200);
  for (const kind of ['portal', 'intake']) {
    const result = await run({ action: 'sign_portal_notice_reads', kind, token, paths: ['path', 'legacy'] }, false);
    assert.ok((await result.json()).urls.path);
  }
  assert.equal((await run({ action: 'sign_portal_notice_reads', kind: 'intake', token: 'invalid', paths: [] }, false)).status, 403);
  assert.equal((await run({ action: 'unknown' })).status, 400);
});

for (const kind of ['demand', 'chat'] as const) {
  test('anonymous ' + kind + ' uploads, signs mixed objects and cleans only claimed drafts', async t => {
    const bytes = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
    const logicalBucket = kind === 'chat' ? 'stallrun-field-chat' : bucket;
    const path = ['portal', team, event, room, uploadId + (kind === 'chat' ? '-' + digest(bytes) : '') + '.png'].join('/');
    const oldPath = path.replace(uploadId, randomUUID());
    const row = { storage_bucket: config.bucket, logical_path: path, object_key: buildMediaObjectKey(config.prefix, logicalBucket, path) };
    let finalized = false, failFinalize = false, registered = false, attached = false;
    const calls: string[] = [];
    const rpc = async (name: string, args: Args) => {
      calls.push(name);
      if (name === 'customer_portal_prepare_' + kind + '_image_upload') return { data: { status: 'ready', bucket: logicalBucket, uploadId, storagePath: path } };
      if (name === 'media_register_pending_upload') return { data: { id: uploadId, status: 'pending' } };
      if (name === 'media_register_ready_object') {
        assert.equal(args.p_sha256, digest(bytes)); assert.equal(args.p_owner_id, null); registered = true; return { data: { status: 'ready' } };
      }
      if (name === 'customer_portal_finalize_' + kind + '_image_upload') {
        assert.ok(registered);
        if (failFinalize) return { error: { code: '40001', message: 'Conflict' } };
        finalized = true; return { data: {} };
      }
      if (name === 'customer_portal_authorize_' + kind + '_image_reads') return { data: { paths: [path, oldPath] } };
      if (name === 'media_lookup_objects') return { data: { objects: [row], fallbackPaths: [oldPath] } };
      if (name === 'customer_portal_claim_' + kind + '_image_discard') return { data: { discardPaths: attached ? [] : [path], cleanupPaths: attached ? [] : [path] } };
      if (name === 'media_mark_discarded') return { data: { objects: attached ? [] : [row], fallbackPaths: [] } };
      if (name.includes('_abort_') || name.includes('_complete_')) return { data: null };
      assert.fail(name);
    };
    const storage = {      
from: () => ({        
createSignedUrls: async (paths: string[]) => {
          assert.deepEqual(paths, [oldPath]); return { data: [{ path: oldPath, signedUrl: 'https://legacy.example.test/signed' }] };
        }      
})    
};
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      assert.ok(new URL(url).pathname.endsWith('/' + row.object_key)); calls.push(init.method!);
      if (init.method === 'PUT') assert.deepEqual(init.body, bytes);
      return new Response(null, { headers: { etag: 'test' } });
    });
    const mod = await import(new URL('../supabase/functions/customer-portal-' + kind + '-images/index.ts', import.meta.url).href);
    const handle = (mod.createChatImagesHandler ?? mod.createDemandImagesHandler)(() => ({ rpc, storage }), config);
    const post = (body: FormData | Args) => handle(new Request('https://edge.example.test/', {      
method: 'POST',
      headers: { 'x-customer-portal-token': token, ...(body instanceof FormData ? {} : { 'content-type': 'application/json' }) },
      body: body instanceof FormData ? body : JSON.stringify(body)    
})) as Promise<Response>;
    function form() {
      const data = new FormData(); data.set('file', new File([bytes], 'photo.png', { type: 'image/png' }));
      if (kind === 'chat') data.set('roomId', room); else data.set('mode', 'add');
      return data;
    }
    const uploaded = await post(form());
    assert.equal(uploaded.status, 200);
    const preview = await uploaded.json();
    assert.equal(preview.path, path); assert.ok(finalized); assert.equal(preview.putUrl, undefined);
    const validate = kind === 'chat' ? isSafePortalSignedChatImageUrl : isSafePortalSignedImageUrl;
    assert.equal(validate(null, preview.url, path), true);
    assert.equal(validate(null, preview.url, oldPath), false);
    const cdn = 'https://cdn.example.test/' + row.object_key + '?Expires=1900000000&Signature=Ab~-_&Key-Pair-Id=test';
    assert.equal(validate(null, cdn, path), true);
    assert.equal(validate(null, cdn, oldPath), false);
    assert.equal(validate(null, cdn.replace('1900000000', 'soon'), path), false);
    const signed = await (await post({ action: 'sign', roomId: room, paths: [path, oldPath] })).json();
    assert.ok(signed.urls[path].includes('X-Amz-Signature')); assert.ok(signed.urls[oldPath].includes('legacy'));
    attached = true; calls.length = 0;
    await post({ action: 'discard', roomId: room, paths: [path] });
    assert.ok(!calls.includes('DELETE'));
    attached = false; await post({ action: 'discard', roomId: room, paths: [path] });
    assert.ok(calls.indexOf('media_mark_discarded') < calls.indexOf('DELETE'));
    for (const inUse of [false, true]) {
      attached = inUse; failFinalize = true; calls.length = 0;
      assert.equal((await post(form())).status, 409);
      assert.equal(calls.includes('DELETE'), !inUse);
      assert.ok(calls.includes('customer_portal_abort_' + kind + '_image_upload'));
    }
  });
}

test('frontend combines only authorized reads, streams direct uploads, merges photo providers and handles explicit fallback', async t => {
  const actions: string[] = [], removed: string[] = [];
  let mode = 's3', putStatus = 200, finalizeFailure = 0;
  const raw = 'https://delivery.example.test/signed', legacy = 'legacy', pending = 'pending';
  const prefix = [team, event, room].join('/') + '/';
  const storage = {    
setHeader() { return this; }, upload: async () => { actions.push('legacyUpload'); return { error: null }; },
    createSignedUrls: async (paths: string[]) => ({ data: paths.map(path => ({ path, signedUrl: 'legacy:' + path })) }),
    download: async (path: string) => ({ data: new Blob([path]) }),
    list: async () => ({ data: [{ id: 'old', name: 'old', created_at: '2026-11-01' }, { id: 'both', name: 'both', created_at: '2026-11-02' }] }),
    remove: async (paths: string[]) => { removed.push(...paths); return {}; }  
};
  const client = {    
supabaseUrl: 'https://local.example.test', storage: { from: () => storage }, functions: {
      invoke: async (_name: string, options: { body: Args; headers: Record<string, string> }) => {
        const args = options.body; actions.push(String(args.action));
        if (mode === 'supabase_fallback' || (args.action === 'prepare_upload' && mode === 'already_exists')) return { data: { mode } };
        switch (args.action) {
          case 'prepare_upload': return { data: { mode, uploadId, putUrl: raw, headers: { 'content-type': 'image/png', 'if-none-match': '*' } } };
          case 'finalize_upload':
            if (finalizeFailure < 0) throw new TypeError('Network unavailable');
            if (finalizeFailure) return { error: Object.assign(new Error('HTTP'), { context: new Response(null, { status: finalizeFailure }) }) };
            return { data: { status: 'ready' } };
          case 'abort_upload': return { data: { status: 'aborted' } };
          case 'sign_reads':
          case 'sign_portal_notice_reads': {
            const paths = args.paths as string[];
            assert.ok(paths.length <= 100);
            return { data: { urls: paths.includes('ready') ? { ready: raw } : {}, fallbackPaths: paths.filter(p => p === legacy) } };
          }
          case 'list_field_photos': return {            
data: {              
objects: [{ logical_path: prefix + 'both', created_at: '2026-11-03', byte_size: 1 },
              { logical_path: prefix + 'new', created_at: '2026-11-04', byte_size: 1 }]            
}          
};
          case 'discard_draft': return { data: { fallbackPaths: [legacy] } };
          default: assert.fail(String(args.action));
        }
      },
    }  
} as unknown as SupabaseClient;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, raw);
    if (init.method === 'PUT') {
      assert.equal(new Headers(init.headers).get('if-none-match'), '*'); assert.ok(init.signal); actions.push('PUT');
      return new Response(null, { status: putStatus });
    }
    assert.equal(init.cache, 'no-store'); return new Response('direct');
  });
  const file = new Blob(['ok'], { type: 'image/png' });
  await uploadManagedMedia(client, bucket, pending, file);
  assert.deepEqual(actions, ['prepare_upload', 'PUT', 'finalize_upload']);
  for (finalizeFailure of [503, -1, 403]) {
    actions.length = 0;
    await assert.rejects(uploadManagedMedia(client, bucket, pending, file), finalizeFailure < 0 ? /Network/ : { status: finalizeFailure, statusCode: String(finalizeFailure) });
    assert.deepEqual(actions, ['prepare_upload', 'PUT', 'finalize_upload']);
  }
  finalizeFailure = 0;
  putStatus = 500; await assert.rejects(uploadManagedMedia(client, bucket, pending, file)); assert.equal(actions.at(-1), 'abort_upload');
  mode = 'already_exists'; actions.length = 0; await uploadManagedMedia(client, bucket, pending, file); assert.deepEqual(actions, ['prepare_upload']);
  mode = 's3'; const paths = ['ready', legacy, 'denied', ...Array.from({ length: 101 }, (_, i) => String(i))];
  assert.deepEqual([...await signManagedMediaPaths(client, bucket, paths)], [['ready', raw], [legacy, 'legacy:legacy']]);
  assert.equal(actions.filter(a => a === 'sign_reads').length, 2);
  assert.equal(await (await downloadManagedMediaBlob(client, bucket, 'ready')).text(), 'direct');
  assert.equal(await (await downloadManagedMediaBlob(client, bucket, legacy)).text(), legacy);
  await assert.rejects(downloadManagedMediaBlob(client, bucket, 'denied'));
  assert.deepEqual((await listManagedFieldPhotos(client, { teamId: team, eventId: event, taskId: room })).map(o => o.path), ['new', 'both', 'old'].map(p => prefix + p));
  await discardManagedDraftMedia(client, 'stallrun-portal-notice-images', ['ready', legacy, 'denied'], 'Bearer user');
  assert.deepEqual(removed, [legacy]);
  for (const kind of ['portal', 'intake'] as const) {
    const urls = await signPortalNoticeImages(client, kind, token, paths.slice(0, 3), (_client, path) => 'public:' + path);
    assert.deepEqual([...urls], [['ready', raw], [legacy, 'public:legacy']]);
  }
  mode = 'supabase_fallback'; await uploadManagedMedia(client, bucket, pending, file);
  assert.equal(actions.at(-1), 'legacyUpload');
  assert.equal((await signManagedMediaPaths(client, bucket, ['old'])).get('old'), 'legacy:old');
});


test('signers reject malformed locations, private origins, header injection and invalid deadlines', async () => {
  const env = { MEDIA_S3_BUCKET: config.bucket, MEDIA_S3_REGION: config.region, MEDIA_S3_ACCESS_KEY_ID: config.accessKeyId,
    MEDIA_S3_SECRET_ACCESS_KEY: config.secretAccessKey };
  function read(overrides: Record<string, string>) {
    const values: Record<string, string> = { ...env, ...overrides };
    return readS3MediaConfig({ get: name => values[name] });
  }
  for (const bucket of ['ab', 'Bad', 'a..b', '127.0.0.1', 'image/name', 'a'.repeat(64)]) assert.throws(() => read({ MEDIA_S3_BUCKET: bucket }));
  for (const region of ['auto/', 'us east', 'EU']) assert.throws(() => read({ MEDIA_S3_REGION: region }));
  for (const origin of ['http://cdn.example.test','https://localhost','https://img.localhost','https://127.1',
    'https://[::1]', 'https://169.254.169.254', 'https://instance-data.ec2.internal', 'https://metadata.google.internal',
    'https://example.test/a', 'https://example.test?q=x', 'https://user@example.test', 'https://example.test#x']) {
    assert.throws(() => read({ MEDIA_S3_ENDPOINT: origin }));
    assert.throws(() => read({ MEDIA_CLOUDFRONT_DOMAIN: origin }));
  }
  for (const value of [NaN, Infinity, 0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(presignS3GetUrl({ config, key, expiresIn: value }));
    await assert.rejects(presignS3PutUrl({ config, key, contentLength: 1, contentType: 'image/png', expiresIn: value }));
    await assert.rejects(signCloudFrontUrl({ domain: 'cdn.example.test', keyPairId: 'test', privateKeyPem: '', key, expiresAtEpoch: value }), /expiry/);
  }
  const put = await presignS3PutUrl({ config, key, contentLength: 1, contentType: 'image/png', expiresIn: 999999 });
  const get = await presignS3GetUrl({ config: { ...config, readTtl: 604800 }, key, expiresIn: 999999 });
  assert.equal(new URL(put).searchParams.get('X-Amz-Expires'), String(config.uploadTtl));
  assert.equal(new URL(get).searchParams.get('X-Amz-Expires'), '604800');
  for (const char of ['\n', '\r', '\0']) await assert.rejects(presignS3PutUrl({ config, key, contentType: 'image/png' + char, contentLength: 1 }));
});

test('notice refresh tolerates clock skew, retries transient failures, bounds image recovery and stops on revocation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 2_000_000_000_000 });
  let calls = 0, failure = 0;
  const grants = new Map([['p', 'https://cdn.example.test/p?Expires=1&Key-Pair-Id=test']]);
  const results: Map<string, string>[] = [];
  const handle = startNoticeRefresh(async () => {
    calls++;
    if (failure) throw Object.assign(new Error('Could not refresh'), { status: failure });
    return grants;
  }, urls => results.push(urls));
  await Promise.resolve();
  t.mock.timers.tick(14_999); assert.equal(calls, 1);
  failure = 503; t.mock.timers.tick(1); await Promise.resolve();
  assert.equal(results.at(-1), grants);
  t.mock.timers.tick(1_999); assert.equal(calls, 2);
  failure = 0; t.mock.timers.tick(1); await Promise.resolve(); assert.equal(calls, 3);
  for (let i = 0; i < 5; i++) { handle.imageFailed(); await Promise.resolve(); }
  assert.equal(calls, 5);
  failure = 403; t.mock.timers.tick(15_000); await Promise.resolve();
  assert.equal(results.at(-1)?.size, 0);
  handle.imageFailed(); t.mock.timers.tick(300_000); assert.equal(calls, 6);
  handle.stop();
});

test('event photo preload expands returned folders only, follows S3 cursors and rechecks the session on each page', async () => {
  const root = team + '/' + event;
  const folders: string[] = [], cursors: unknown[] = [], photos: string[] = [];
  let switched = false, switchOnPage = false;
  const storage = {
    setHeader() { return this; },
    async list(path: string) {
      folders.push(path);
      if (path === root) return { data: [{ name: room }, { name: 'stale' }] };
      if (path === root + '/stale') return { error: { statusCode: '403' } };
      return { data: [{ name: 'old', id: 'stored', metadata: { size: 42 } }] };
    }
  };
  const client = {
    supabaseUrl: 'https://example.test', storage: { from: () => storage },
    auth: { getSession: async () => ({ data: { session: { access_token: 'token', user: { id: switched ? team : owner } } } }) },
    functions: { invoke: async (_name: string, options: { body: Args; signal: AbortSignal; headers: HeadersInit }) => {
      assert.equal(options.body.action, 'list_event_field_photos');
      assert.equal(new Headers(options.headers).get('authorization'), 'Bearer token');
      assert.ok(options.signal);
      const cursor = options.body.afterPath;
      cursors.push(cursor);
      const path = root + '/' + room + (cursor ? '/z' : '/a');
      if (switchOnPage) switched = true;
      return { data: { items: [{ logical_path: path, byte_size: 12 }], hasMore: !cursor, nextCursor: cursor ? null : path } };
    } }
  } as unknown as SupabaseClient;
  const collect = () => collectEventFieldPhotos({ client, teamId: team, eventId: event, userId: owner },
    new AbortController().signal, row => photos.push(row.path), () => {});
  await collect();
  assert.deepEqual(folders.sort(), [root, root + '/' + room, root + '/stale'].sort());
  assert.deepEqual(cursors, [null, root + '/' + room + '/a']);
  assert.deepEqual(photos, ['old','a','z'].map(name => root + '/' + room + '/' + name));
  switchOnPage = true; photos.length = 0;
  await assert.rejects(collect(), /登录账号已变化/);
  assert.deepEqual(photos, [root + '/' + room + '/old']);
});

test('disabled S3 cleanup keeps externally stored or unclaimed portal drafts pending', async () => {
  const { portalMedia } = await import(new URL('../supabase/functions/_shared/portal-media.ts', import.meta.url).href);
  for (const bucket of ['stallrun-demand-images', 'stallrun-field-chat']) {
    let state = 'ready';
    const removes: string[][] = [];
    const client = { ...mockRpc((name, args) => {
      if (name === 'media_lookup_objects') return { objects: state === 'ready' ? [{}] : [], fallbackPaths: args.p_paths };
      assert.equal(name, 'media_mark_discarded');
      return { objects: state === 'pending' ? [{}] : [], fallbackPaths: state === 'legacy' ? args.p_paths : [] };
    }), storage: { from: () => ({ remove: async (paths: string[]) => { removes.push(paths); return {}; } }) } };
    const media = portalMedia(client, { provider: 'supabase' }, bucket);
    for (state of ['ready', 'pending', 'referenced']) assert.equal(await media.remove(['p']), false);
    assert.deepEqual(removes, []);
    state = 'legacy'; assert.equal(await media.remove(['p']), true);
    assert.deepEqual(removes, [['p']]);
  }
});

test('media gateway routes stallrun-account-avatars source and bio subpaths with null team/event scope', async () => {
  const registered: Args[] = [];
  const caller = {
    auth: { getUser: async () => ({ data: { user: { id: owner } }, error: null }) },
    ...mockRpc((name, args) => {
      assert.equal(name, 'media_authorize_upload');
      assert.equal(args.p_bucket, 'stallrun-account-avatars');
      return { status: 'authorized', ownerId: owner };
    }),
  };
  const service = mockRpc((name, args) => {
    assert.equal(name, 'media_register_pending_upload');
    registered.push(args);
    return { status: 'pending', id: uploadId };
  });
  const handle = gatewayModule.createMediaGatewayHandler({ config, service, caller: () => caller });
  for (const subpath of [`${owner}/source/${randomUUID()}.webp`, `${owner}/bio/${randomUUID()}.webp`]) {
    const res = await handle(request({
      action: 'prepare_upload',
      bucket: 'stallrun-account-avatars',
      path: subpath,
      mimeType: 'image/webp',
      byteSize: 512,
    }));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.mode, 's3');
  }
  assert.equal(registered.length, 2);
  for (const args of registered) {
    assert.equal(args.p_team_id, null);
    assert.equal(args.p_event_id, null);
    assert.equal(args.p_owner_id, owner);
  }
});
