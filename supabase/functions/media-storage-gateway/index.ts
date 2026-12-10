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
  if (bucket === 'stallrun-account-avatars') return { p_team_id: null, p_event_id: null };
  const [team, event] = bucket === 'stallrun-map-drafts' ? parts.slice(1, 3) : parts;
  return { p_team_id: uuid.test(team) ? team : null, p_event_id: uuid.test(event) ? event : null };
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

export function createMediaGatewayHandler({ config, service, caller }: Gateway) {
  return async (request: Request) => {
    try {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
      if (request.method !== 'POST') return reply({ error: 'Method not allowed' }, 405);
      const body = await readBody(request);
      if (!body || typeof body.action !== 'string') throw new MediaError(400, 'Invalid media request');
      const { action, bucket, path, paths } = body;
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
      if (action === 'prepare_upload') {
        if (typeof path !== 'string' || typeof bucket !== 'string' || typeof body.mimeType !== 'string' || !Number.isSafeInteger(body.byteSize)) throw new MediaError(400, 'Invalid media path');
        const args = { p_bucket: bucket, p_path: path, p_mime_type: body.mimeType, p_byte_size: body.byteSize, p_sha256: body.sha256 ?? null };
        const authorization = await mediaRpc(client, 'media_authorize_upload', args);
        if (authorization.status === 'already_exists') return reply({ mode: 'already_exists' });
        if (authorization.status !== 'authorized' || authorization.ownerId !== owner) throw new MediaError(403, 'Access denied');
        if (config.provider === 'supabase') return reply({ mode: 'supabase_fallback' });
        const key = buildMediaObjectKey(config.prefix, bucket, path);
        const registerArgs = {
          ...args, p_owner_id: owner, p_storage_bucket: config.bucket,
          p_object_key: key, p_region: config.region, ...scopeFor(bucket, path)
        };
        let pending = await mediaRpc(service, 'media_register_pending_upload', registerArgs);
        if (pending.status === 'cleanup_required') {
          let cleaned = false;
          let racedClosed = false;
          try {
            cleaned = await abort(service, config, { p_upload_id: pending.id, p_owner_id: pending.owner_id });
          } catch (cause) {
            // Concurrent abort_upload or finalize_upload can finish closing the stale row first.
            if (cause instanceof MediaError && cause.status === 409) racedClosed = true;
            else throw cause;
          }
          if (!cleaned && !racedClosed) {
            const retryPending = await mediaRpc(service, 'media_register_pending_upload', registerArgs);
            if (retryPending.status === 'already_exists') return reply({ mode: 'already_exists' });
            if (retryPending.status === 'pending' && typeof retryPending.id === 'string') {
              pending = retryPending;
            } else {
              throw new MediaError(409, 'Previous upload cleanup is still pending');
            }
          } else {
            pending = await mediaRpc(service, 'media_register_pending_upload', registerArgs);
          }
        }
        if (pending.status === 'already_exists') return reply({ mode: 'already_exists' });
        if (pending.status !== 'pending' || typeof pending.id !== 'string') throw new MediaError(409, 'Upload reservation is unavailable');
        const putUrl = await presignS3PutUrl({ config, key, contentType: body.mimeType, contentLength: body.byteSize, uploadId: pending.id });
        return reply({ mode: 's3', uploadId: pending.id, putUrl, headers: { 'content-type': body.mimeType, 'if-none-match': '*', 'x-amz-meta-upload-id': pending.id } });
      }
      if (action === 'sign_reads') {
        const result = await mediaRpc(client, 'media_authorize_reads', { p_bucket: bucket, p_paths: paths });
        const expiresIn = body.expiresIn;
        if (expiresIn !== undefined && (!Number.isSafeInteger(expiresIn) || expiresIn < 1)) throw new MediaError(400, 'Invalid expiry');
        return reply(await signResult(config, result, expiresIn));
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
      if (!['finalize_upload', 'abort_upload'].includes(action) || typeof body.uploadId !== 'string' || !uuid.test(body.uploadId)) throw new MediaError(400, 'Invalid upload action');
      if (config.provider !== 's3') throw new MediaError(503, 'Media storage unavailable');
      const args = { p_upload_id: body.uploadId, p_owner_id: owner };
      const row = await mediaRpc(service, 'media_get_upload', args);
      if (!row || row.id !== body.uploadId || row.owner_id !== owner) throw new MediaError(403, 'Upload unavailable');
      if (action === 'abort_upload') {
        if (row.status !== 'pending' && !(row.status === 'aborted' && !row.storage_deleted_at)) throw new MediaError(409, 'Upload is already complete');
        const removed = await abort(service, config, args);
        return reply({ status: 'aborted', cleanupPending: !removed });
      }
      if (row.status === 'ready') return reply({ status: 'ready' });
      const key = storedKey(config, row);
      if (row.status !== 'pending') throw new MediaError(409, 'Upload is already closed');
      const head = await s3HeadObject({ config, key });
      if (!head.exists || head.contentLength !== Number(row.byte_size) || head.contentType !== row.mime_type || head.uploadId !== row.id) {
        await abort(service, config, args);
        throw new MediaError(422, 'Uploaded object failed verification');
      }
      await mediaRpc(service, 'media_finalize_upload', { ...args, p_verified_byte_size: head.contentLength, p_etag: head.etag });
      return reply({ status: 'ready' });
    } catch (cause) {
      return cause instanceof MediaError ? reply({ error: cause.message }, cause.status) : reply({ error: 'Media service unavailable' }, 503);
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
