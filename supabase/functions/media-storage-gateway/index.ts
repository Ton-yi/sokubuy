import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.118.0';
import { buildMediaObjectKey, presignS3PutUrl, readS3MediaConfig, s3DeleteObject, s3HeadObject, type MediaConfig } from '../_shared/s3-media.ts';
import { discardClaimed, MediaError, mediaRpc, signResult, storedKey, type S3 } from '../_shared/media-registry.ts';

type Gateway = { config: MediaConfig; service: SupabaseClient; caller: (jwt: string) => SupabaseClient };
const headers = {
  'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info', 'cache-control': 'no-store'
};
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers });
const notice = 'stallrun-portal-notice-images';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function scopeFor(bucket: string, path: string) {
  const parts = path.split('/');
  if (bucket === 'stallrun-account-avatars' || bucket === 'stallrun-copilot-images') return { p_team_id: null, p_event_id: null };
  if (bucket === 'stallrun-team-assets') {
    return { p_team_id: uuid.test(parts[0] ?? '') ? parts[0] : null, p_event_id: null };
  }
  const [team, event] = bucket === 'stallrun-map-drafts' || bucket === 'stallrun-personal-note-images'
    ? parts.slice(1, 3) : parts;
  return { p_team_id: uuid.test(team ?? '') ? team : null, p_event_id: uuid.test(event ?? '') ? event : null };
}
async function readBody(request: Request) {
  const maxBytes = 64 * 1024;
  const tooLarge = () => new MediaError(413, 'Media request too large');
  if (Number(request.headers.get('content-length')) > maxBytes) throw tooLarge();
  const reader = request.body?.getReader();
  if (!reader) throw new MediaError(400, 'Missing media request');
  const decoder = new TextDecoder();
  let size = 0, json = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { void reader.cancel().catch(() => {}); throw tooLarge(); }
      json += decoder.decode(value, { stream: true });
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(json + decoder.decode()); }
  catch { throw new MediaError(400, 'Invalid media request'); }
}

async function abort(service: SupabaseClient, config: S3, args: Record<string, unknown>) {
  const row = await mediaRpc(service, 'media_abort_pending_upload', args);
  try {
    const key = storedKey(config, row);
    const head = await s3HeadObject({ config, key });
    if (head.exists) {
      if (head.uploadId !== args.p_upload_id || !head.etag) return false;
      try {
        await s3DeleteObject({ config, key, ifMatch: head.etag });
      } catch {
        const recheck = await s3HeadObject({ config, key });
        if (recheck.exists) {
          if (recheck.uploadId !== args.p_upload_id || !recheck.etag) return false;
          await s3DeleteObject({ config, key, ifMatch: recheck.etag });
        }
      }
    }
    await mediaRpc(service, 'media_abort_pending_upload', { ...args, p_storage_deleted: true });
    return true;
  } catch {
    // Keep the aborted reservation until a retry or grace period finishes cleanup.
    return false;
  }
}

type UploadItem = { bucket: string; path: string; mimeType: string; byteSize: number; sha256?: string | null };
type UploadContext = { client: SupabaseClient; service: SupabaseClient; config: MediaConfig; owner: string };

function validUpload(value: unknown): value is UploadItem {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<UploadItem>;
  return typeof item.bucket === 'string' && item.bucket.length > 0 &&
    typeof item.path === 'string' && item.path.length > 0 && item.path.length <= 1024 &&
    typeof item.mimeType === 'string' && item.mimeType.length > 0 &&
    typeof item.byteSize === 'number' && Number.isSafeInteger(item.byteSize) && item.byteSize > 0 &&
    (item.sha256 == null || (typeof item.sha256 === 'string' && /^[0-9a-f]{64}$/.test(item.sha256)));
}

function validUploadId(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value);
}

function readBatch<T>(value: unknown, valid: (item: unknown) => item is T, identity: (item: T) => string): T[] {
  if (!Array.isArray(value) || !value.length || value.length > 20 || !value.every(valid) ||
    new Set(value.map(identity)).size !== value.length) throw new MediaError(400, 'Invalid upload batch');
  return value;
}

function mediaFailure(cause: unknown) {
  return cause instanceof MediaError ? { status: cause.status, error: cause.message }
    : { status: 503, error: 'Media service unavailable' };
}

async function runBatch<T>(rows: T[], process: (row: T) => Promise<unknown>) {
  // Keep RPC / S3 concurrency bounded. A failed item must not hide sibling reservations from the client.
  const items = new Array<unknown>(rows.length);
  let next = 0;
  async function worker() {
    while (next < rows.length) {
      const index = next++;
      try { items[index] = await process(rows[index]); }
      catch (cause) { items[index] = mediaFailure(cause); }
    }
  }
  await Promise.all(Array.from({ length: Math.min(rows.length, 4) }, worker));
  return { items };
}

async function prepareUpload({ client, service, config, owner }: UploadContext, { bucket, path, mimeType, byteSize, sha256 }: UploadItem) {
  const args = { p_bucket: bucket, p_path: path, p_mime_type: mimeType, p_byte_size: byteSize, p_sha256: sha256 ?? null };
  const authorization = await mediaRpc(client, 'media_authorize_upload', args);
  if (authorization.status === 'already_exists') return { mode: 'already_exists' };
  if (authorization.status !== 'authorized' || authorization.ownerId !== owner) throw new MediaError(403, 'Access denied');
  if (config.provider === 'supabase') return { mode: 'supabase_fallback' };
  const key = buildMediaObjectKey(config.prefix, bucket, path);
  const registerArgs = {
    ...args, p_owner_id: owner, p_storage_bucket: config.bucket,
    p_object_key: key, p_region: config.region, ...scopeFor(bucket, path)
  };
  let pending = await mediaRpc(service, 'media_register_pending_upload', registerArgs);
  if (pending.status === 'cleanup_required') {
    try {
      await abort(service, config, { p_upload_id: pending.id, p_owner_id: pending.owner_id });
    } catch (cause) {
      // A concurrent abort or finalize can close the stale row before our cleanup.
      if (!(cause instanceof MediaError && cause.status === 409)) throw cause;
    }
    // Re-registration is authoritative even if deletion was still pending when we checked.
    pending = await mediaRpc(service, 'media_register_pending_upload', registerArgs);
    if (pending.status === 'cleanup_required') throw new MediaError(409, 'Previous upload cleanup is still pending');
  }
  if (pending.status === 'already_exists') return { mode: 'already_exists' };
  if (pending.status !== 'pending' || typeof pending.id !== 'string') throw new MediaError(409, 'Upload reservation is unavailable');
  const uploadId = pending.id;
  try {
    const putUrl = await presignS3PutUrl({ config, key, contentType: mimeType, contentLength: byteSize, uploadId });
    return { mode: 's3', uploadId, putUrl, headers: { 'content-type': mimeType, 'if-none-match': '*', 'x-amz-meta-upload-id': uploadId } };
  } catch (cause) {
    // No URL or reservation ID reached the client, so only the gateway can clean up here.
    await abort(service, config, { p_upload_id: uploadId, p_owner_id: owner }).catch(() => {});
    throw cause;
  }
}

async function finishUpload(service: SupabaseClient, config: S3, owner: string, uploadId: string, action: 'finalize_upload' | 'abort_upload') {
  const args = { p_upload_id: uploadId, p_owner_id: owner };
  const row = await mediaRpc(service, 'media_get_upload', args);
  if (!row || row.id !== uploadId || row.owner_id !== owner) throw new MediaError(403, 'Upload unavailable');
  if (action === 'abort_upload') {
    if (row.status !== 'pending' && !(row.status === 'aborted' && !row.storage_deleted_at)) throw new MediaError(409, 'Upload is already complete');
    const removed = await abort(service, config, args);
    return { status: 'aborted', cleanupPending: !removed };
  }
  if (row.status === 'ready') return { status: 'ready' };
  const key = storedKey(config, row);
  if (row.status !== 'pending') throw new MediaError(409, 'Upload is already closed');
  const head = await s3HeadObject({ config, key });
  if (!head.exists || head.contentLength !== Number(row.byte_size) || head.contentType !== row.mime_type || head.uploadId !== row.id) {
    await abort(service, config, args);
    throw new MediaError(422, 'Uploaded object failed verification');
  }
  await mediaRpc(service, 'media_finalize_upload', { ...args, p_verified_byte_size: head.contentLength, p_etag: head.etag });
  return { status: 'ready' };
}

export function createMediaGatewayHandler({ config, service, caller }: Gateway) {
  return async (request: Request) => {
    try {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
      if (request.method !== 'POST') return reply({ error: 'Method not allowed' }, 405);
      const body = await readBody(request);
      if (!body || typeof body.action !== 'string') throw new MediaError(400, 'Invalid media request');
      const { action, bucket, paths } = body;
      if (['sign_reads', 'discard_draft', 'sign_portal_notice_reads'].includes(action) &&
        (!Array.isArray(paths) || paths.length > 100 || paths.some(path => typeof path !== 'string' || !path || path.length > 1024))) {
        throw new MediaError(400, 'Invalid media paths');
      }
      if (action === 'sign_portal_notice_reads') {
        if (!['portal', 'intake'].includes(body.kind) || typeof body.token !== 'string' || !/^[0-9a-f]{64}$/.test(body.token)) throw new MediaError(403, 'Invalid share link');
        const result = await mediaRpc(service, 'customer_portal_authorize_notice_image_reads', { p_kind: body.kind, p_token: body.token, p_paths: paths });
        return reply(await signResult(config, result));
      }
      const jwt = /^Bearer (\S+)$/i.exec(request.headers.get('authorization') || '')?.[1];
      if (!jwt) throw new MediaError(401, 'Authentication required');
      const client = caller(jwt);
      const { data, error } = await client.auth.getUser(jwt);
      if (error || !data.user) throw new MediaError(401, 'Authentication required');
      const owner = data.user.id;
      if (action === 'prepare_upload' || action === 'prepare_upload_batch') {
        const context = { client, service, config, owner };
        if (action === 'prepare_upload') {
          if (!validUpload(body)) throw new MediaError(400, 'Invalid media path');
          return reply(await prepareUpload(context, body));
        }
        const items = readBatch(body.items, validUpload, item => JSON.stringify([item.bucket, item.path]));
        return reply(await runBatch(items, item => prepareUpload(context, item)));
      }
      if (action === 'sign_reads') {
        const { expiresIn, directS3 } = body;
        if (expiresIn !== undefined && (!Number.isSafeInteger(expiresIn) || expiresIn < 1)) throw new MediaError(400, 'Invalid expiry');
        if (directS3 !== undefined && typeof directS3 !== 'boolean') throw new MediaError(400, 'Invalid media delivery option');
        const result = await mediaRpc(client, 'media_authorize_reads', { p_bucket: bucket, p_paths: paths });
        return reply(await signResult(config, result, expiresIn, directS3));
      }
      if (action === 'list_event_field_photos') {
        return reply(await mediaRpc(client, 'media_list_event_field_photos', {
          p_team_id: body.teamId, p_event_id: body.eventId, p_after_path: body.afterPath ?? null, p_limit: body.limit ?? 100
        }));
      }
      if (action === 'list_field_photos') {
        const objects = await mediaRpc(client, 'media_list_field_photos', { p_team_id: body.teamId, p_event_id: body.eventId, p_task_id: body.taskId });
        return reply({ objects });
      }
      if (action === 'discard_draft') {
        if (bucket !== notice) throw new MediaError(403, 'Only unused notice drafts may be discarded');
        const result = await mediaRpc(client, 'media_authorize_draft_discard', { p_bucket: bucket, p_paths: paths });
        if (config.provider === 'supabase') return reply({ fallbackPaths: result.fallbackPaths });
        const approved = [...result.objects.map((o: { logical_path: string }) => o.logical_path), ...result.fallbackPaths];
        const claimed = await discardClaimed(service, config, bucket, approved);
        return reply({ fallbackPaths: claimed.fallbackPaths });
      }
      if (action === 'finalize_upload_batch') {
        const ids = readBatch(body.uploadIds, validUploadId, id => id.toLowerCase());
        if (config.provider !== 's3') throw new MediaError(503, 'Media storage unavailable');
        return reply(await runBatch(ids, id => finishUpload(service, config, owner, id.toLowerCase(), 'finalize_upload')));
      }
      if (!['finalize_upload', 'abort_upload'].includes(action) || !validUploadId(body.uploadId)) throw new MediaError(400, 'Invalid upload action');
      if (config.provider !== 's3') throw new MediaError(503, 'Media storage unavailable');
      return reply(await finishUpload(service, config, owner, body.uploadId.toLowerCase(), action));
    } catch (cause) {
      const { status, error } = mediaFailure(cause);
      return reply({ error }, status);
    }
  };
}

if (typeof Deno !== 'undefined' && typeof Deno.serve === 'function') {
  const { createClient } = await import('npm:@supabase/supabase-js@2.118.0');
  const url = Deno.env.get('SUPABASE_URL')!;
  const auth = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false };
  const service = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth });
  Deno.serve(createMediaGatewayHandler({    
config: readS3MediaConfig(Deno.env), service,
    caller: jwt => createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { auth, global: { headers: { Authorization: 'Bearer ' + jwt } } })  
}));
}
