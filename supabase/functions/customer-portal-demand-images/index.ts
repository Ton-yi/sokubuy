import { isConflictCode } from '../_shared/conflict-code.ts';
import { portalMedia, type PortalMedia } from '../_shared/portal-media.ts';
import { readS3MediaConfig, type MediaConfig } from '../_shared/s3-media.ts';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.118.0';

const bucket = 'stallrun-demand-images';
const maxImageBytes = 8 * 1024 * 1024;
const maxMultipartBytes = 9 * 1024 * 1024;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, apikey, authorization, x-client-info, x-customer-portal-token',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
};
const unavailable = 'Image service is temporarily unavailable.';
const denied = 'This share link is invalid, expired, or has been revoked.';

class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function invalid(): never { throw new HttpError(400, 'invalid_request', 'Invalid image request.'); }
function tooLarge(): never { throw new HttpError(413, 'file_too_large', 'Image file exceeds the 8 MiB limit.'); }
function unsupported(message: string): never { throw new HttpError(415, 'unsupported_media_type', message); }
function reply(body: unknown, status = 200) { return Response.json(body, { status, headers: cors }); }
function expiry(ttl: number) { return new Date(Date.now() + ttl * 1000).toISOString(); }

export function parseTokenHeader(request: Request) {
  const value = request.headers.get('x-customer-portal-token');
  if (!value || !/^[0-9a-f]{64}$/i.test(value)) throw new HttpError(403, 'access_denied', denied);
  return value.toLowerCase();
}

function handleRpcError(error: { code: string; message: string }): never {
  if (error.code === '42501') {
    if (error.message === 'This share link is read-only.') throw new HttpError(403, 'read_only', 'This share link is read-only.');
    throw new HttpError(403, 'access_denied', denied);
  }
  if (isConflictCode(error.code)) throw new HttpError(409, 'conflict', 'Refresh the task or booth before retrying.');
  if (error.code === '23514') {
    if (/^Portal demand image (draft|hourly upload|total) quota exceeded\.$/.test(error.message)) {
      throw new HttpError(429, 'quota_exceeded', 'Image upload quota exceeded.');
    }
    if (error.message === 'Adding new demands is disabled for this share link.') {
      throw new HttpError(403, 'policy_disabled', 'Adding demands is disabled.');
    }
    if (error.message === 'Catalog image upload is disabled for this share link.') {
      throw new HttpError(403, 'policy_disabled', 'Catalog image upload is disabled.');
    }
    if (error.message === 'This booth already has catalog images.') {
      throw new HttpError(409, 'catalog_already_exists', 'This booth already has catalog images.');
    }
    throw new HttpError(403, 'locked', 'This task or activity is locked.');
  }
  if (error.code === '22023' || error.code === '22P02') invalid();
  throw new HttpError(503, 'unavailable', unavailable);
}

async function cappedBody(request: Request, limit: number) {
  if (Number(request.headers.get('content-length')) > limit) tooLarge();
  const reader = request.body?.getReader();
  if (!reader) invalid();
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        void reader.cancel().catch(() => {});
        tooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

export function sniffImageMime(bytes: Uint8Array) {
  const starts = (signature: number[], at = 0) => signature.every((byte, index) => bytes[at + index] === byte);
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts([137, 80, 78, 71, 13, 10, 26, 10])) return 'image/png';
  if (starts([82, 73, 70, 70]) && starts([87, 69, 66, 80], 8)) return 'image/webp';
  if (starts([71, 73, 70, 56]) && (bytes[4] === 55 || bytes[4] === 57) && bytes[5] === 97) return 'image/gif';
  return unsupported('Only JPEG, PNG, WebP, and GIF images are supported.');
}

export function validateUploadMetadata(file: File, mime: ReturnType<typeof sniffImageMime>) {
  const type = file.type.toLowerCase().split(';')[0].trim();
  if (type && type !== 'application/octet-stream' && (type === 'image/jpg' ? 'image/jpeg' : type) !== mime) {
    unsupported('Image content does not match the declared file type.');
  }
  const extension = /\.([^.]*)$/.exec(file.name)?.[1].toLowerCase();
  const allowed = mime === 'image/jpeg' ? ['jpeg', 'jpg', 'jfif'] : [mime.slice(6)];
  if (extension !== undefined && !allowed.includes(extension)) unsupported('Image content does not match the filename extension.');
}

async function bestEffort(run: () => PromiseLike<unknown>) {
  try { await run(); } catch { /* A failed cleanup must not mask the original outcome. */ }
}

async function removeFromStorage(media: PortalMedia, paths: string[]): Promise<boolean> {
  try {
    return await media.remove(paths);
  } catch { return false; }
}

async function removeFromStorageAndComplete(client: SupabaseClient, media: PortalMedia, paths: string[]): Promise<boolean> {
  if (!paths.length) return true;
  if (!await removeFromStorage(media, paths)) return false;
  try {
    const result = await client.rpc('customer_portal_complete_demand_image_cleanup', { p_paths: paths });
    return !result.error;
  } catch { return false; }
}

async function upload(client: SupabaseClient, media: PortalMedia, token: string, request: Request, contentType: string) {
  const body = await cappedBody(request, maxMultipartBytes);
  let form: FormData;
  try { form = await new Response(body, { headers: { 'content-type': contentType } }).formData(); }
  catch { return invalid(); }
  const file = form.get('file');
  const mode = form.get('mode');
  const taskId = form.get('taskId');
  const boothId = form.get('boothId');
  const joinedBoothId = form.get('joinedBoothId');
  if (!(file instanceof File) || (mode !== 'add' && mode !== 'edit' && mode !== 'catalog')) invalid();
  if (mode === 'edit' && (typeof taskId !== 'string' || !uuid.test(taskId) || boothId !== null || joinedBoothId !== null)) invalid();
  if (mode === 'add' && (taskId !== null || joinedBoothId !== null || (boothId !== null && (typeof boothId !== 'string' || !uuid.test(boothId))))) invalid();
  if (mode === 'catalog') {
    if (taskId !== null || typeof boothId !== 'string' || !uuid.test(boothId)) invalid();
    if (joinedBoothId !== null && (typeof joinedBoothId !== 'string' || !uuid.test(joinedBoothId) || joinedBoothId.toLowerCase() === boothId.toLowerCase())) {
      invalid();
    }
  }
  if (!file.size) invalid();
  if (file.size > maxImageBytes) tooLarge();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = sniffImageMime(bytes);
  validateUploadMetadata(file, mime);
  const prepare = async () => {
    const { data, error } = mode === 'catalog'
      ? await client.rpc('portal_catalog_image_prepare_upload', {
        p_token: token, p_mime_type: mime, p_byte_size: bytes.byteLength, p_booth_id: boothId, p_joined_booth_id: joinedBoothId,
      })
      : await client.rpc('customer_portal_prepare_demand_image_upload', {
        p_token: token, p_scope_mode: mode, p_task_id: taskId, p_booth_id: boothId, p_byte_size: bytes.byteLength, p_mime_type: mime,
      });
    if (error) handleRpcError(error);
    return data;
  };
  let data = await prepare();
  if (data?.status === 'cleanup_required') {
    const quotaError = new HttpError(429, 'quota_exceeded', 'Image upload quota exceeded.');
    if (!await removeFromStorageAndComplete(client, media, data.cleanupPaths ?? [])) throw quotaError;
    data = await prepare();
    if (data?.status !== 'ready') throw quotaError;
  } else if (data?.status !== 'ready') {
    throw new HttpError(503, 'unavailable', unavailable);
  } else if (Array.isArray(data.cleanupPaths) && data.cleanupPaths.length) {
    await removeFromStorageAndComplete(client, media, data.cleanupPaths);
  }
  const { uploadId, storagePath } = data;
  const abort = async () => {
    // A lost finalize response can arrive after the database committed. Claim the
    // unused reservation before deleting bytes so a concurrently attached image survives.
    await bestEffort(async () => {
      const args = { p_upload_id: uploadId, p_storage_deleted: false };
      const claim = await client.rpc('customer_portal_abort_demand_image_upload', args);
      if (!claim.error && await removeFromStorage(media, [storagePath])) {
        await client.rpc('customer_portal_abort_demand_image_upload', { ...args, p_storage_deleted: true });
      }
    });
  };
  try {
    await media.upload(storagePath, bytes, mime);
  } catch {
    await abort();
    throw new HttpError(503, 'upload_failed', 'Failed to store image. Please retry.');
  }
  try {
    const result = await client.rpc('customer_portal_finalize_demand_image_upload', { p_token: token, p_upload_id: uploadId });
    if (result.error) {
      if (isConflictCode(result.error.code) || ['42501', '23514'].includes(result.error.code)) handleRpcError(result.error);
      throw new HttpError(503, 'unavailable', unavailable);
    }
  } catch (cause) {
    await abort();
    throw cause;
  }
  try {
    const url = await media.preview(storagePath);
    return reply({ path: storagePath, url, mimeType: mime, size: bytes.byteLength, expiresAt: expiry(media.ttl) });
  } catch {
    throw new HttpError(503, 'sign_failed', 'Image uploaded but preview signing failed. Please refresh.');
  }
}

async function handleJson(client: SupabaseClient, media: PortalMedia, token: string, request: Request) {
  const bytes = await cappedBody(request, 64 * 1024);
  let body;
  try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { return invalid(); }
  if (!body || (body.action !== 'sign' && body.action !== 'discard') || !Array.isArray(body.paths)
    || body.paths.length > (body.action === 'sign' ? 50 : 20) || !body.paths.every((path: unknown) => typeof path === 'string')) invalid();
  const args = { p_token: token, p_paths: body.paths };
  if (body.action === 'discard') {
    const { data, error } = await client.rpc('customer_portal_claim_demand_image_discard', args);
    if (error) {
      if (error.code === '23514') throw new HttpError(403, 'locked', 'This task or activity is locked.');
      handleRpcError(error);
    }
    const discarded: string[] = data.discardPaths;
    const cleanupPaths: string[] = data.cleanupPaths ?? discarded;
    if (cleanupPaths.length) await removeFromStorageAndComplete(client, media, cleanupPaths);
    return reply({ discarded });
  }
  const { data, error } = await client.rpc('customer_portal_authorize_demand_image_reads', args);
  if (error) {
    if (error.code === '42501') throw new HttpError(403, 'access_denied', denied);
    handleRpcError(error);
  }
  const paths: string[] = data.paths;
  const urls = await media.sign(paths);
  return reply({ urls, expiresAt: expiry(media.ttl) });
}

export function createDemandImagesHandler(getClient: () => SupabaseClient | null, config: MediaConfig = { provider: 'supabase' }) {
  return async (request: Request): Promise<Response> => {
    try {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
      if (request.method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'Method not allowed.');
      const token = parseTokenHeader(request);
      const client = getClient();
      if (!client) throw new HttpError(503, 'unavailable', unavailable);
      const media = portalMedia(client, config, bucket);
      const contentType = request.headers.get('content-type') ?? '';
      switch (contentType.split(';')[0].trim().toLowerCase()) {
        case 'multipart/form-data': return await upload(client, media, token, request, contentType);
        case 'application/json': return await handleJson(client, media, token, request);
        default: unsupported('Unsupported Content-Type.');
      }
    } catch (cause) {
      const error = cause instanceof HttpError ? cause : new HttpError(503, 'unavailable', unavailable);
      return reply({ code: error.code, error: error.message }, error.status);
    }
  };
}

if (typeof Deno !== 'undefined' && typeof Deno.serve === 'function') {
  const { createClient } = await import('npm:@supabase/supabase-js@2.118.0');
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const client = url && key ? createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  }) : null;
  Deno.serve(createDemandImagesHandler(() => client, readS3MediaConfig(Deno.env)));
}
