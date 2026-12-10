import type { SupabaseClient } from '@supabase/supabase-js';
import { withFieldRequestDeadline } from './field-operations.ts';

export const STORAGE_UPLOAD_TIMEOUT_MS = 60_000;

export type StorageUploadOptions = {
  contentType?: string;
  cacheControl?: string;
  upsert?: boolean;
  headers?: Record<string, string>;
  timeoutMs?: number;
};

// The SDK's storage transport holds the authenticated fetch, but upload() does
// not forward a signal. Keep access to these runtime properties in one place.
type StorageTransport = { url?: string; headers?: HeadersInit; fetch?: typeof fetch };

function isDuplicateStorageError(body?: { statusCode?: unknown; error?: unknown; code?: unknown; status?: unknown; message?: unknown } | null): boolean {
  return String(body?.statusCode) === '409' || body?.error === 'Duplicate'
    || (String(body?.statusCode ?? body?.status) === '400' && /^(?:asset|resource|the resource) already exists\.?$/i.test(String(body?.message)))
    || body?.code === 'Duplicate' || body?.code === 'ResourceAlreadyExists';
}

async function uploadLegacyBinary(
  client: SupabaseClient, bucket: string, path: string, file: Blob | File,
  signal?: AbortSignal, options: StorageUploadOptions = {},
): Promise<void> {
  const { storageUrl, supabaseKey } = client as unknown as { storageUrl?: URL; supabaseKey?: string };
  const transport = (client.storage ?? {}) as unknown as StorageTransport;
  const url = storageUrl?.origin ? storageUrl.href : transport.url;
  const contentType = options.contentType || file.type || 'application/octet-stream';
  const upsert = options.upsert ?? false;
  await withFieldRequestDeadline(signal ?? new AbortController().signal, async deadline => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      const headers = new Headers(transport.headers);
      if (supabaseKey) headers.set('apikey', supabaseKey);
      for (const [key, value] of Object.entries(options.headers ?? {})) headers.set(key, value);
      headers.set('content-type', contentType);
      headers.set('x-upsert', String(upsert));
      if (options.cacheControl) headers.set('cache-control', `max-age=${options.cacheControl}`);
      const cleanPath = path.split('/').filter(Boolean).map(encodeURIComponent).join('/');
      const endpoint = `${url.replace(/\/+$/, '')}/object/${encodeURIComponent(bucket)}/${cleanPath}`;
      const fetcher = transport.fetch ?? globalThis.fetch;
      const response = await fetcher(endpoint, { method: 'POST', headers, body: file, signal: deadline });
      if (response.ok || response.status === 409) return;
      const body = await response.json().catch(() => null);
      if (isDuplicateStorageError(body)) return;
      throw Object.assign(new Error(body?.message || body?.error || response.statusText), {
        status: response.status, statusCode: String(body?.statusCode ?? response.status),
      });
    }

    let storage = client.storage.from(bucket);
    for (const [key, value] of Object.entries(options.headers ?? {})) storage = storage.setHeader(key, value) ?? storage;
    const { error } = await storage.upload(path, file, { contentType, upsert, cacheControl: options.cacheControl });
    if (error && error.status !== 409 && !isDuplicateStorageError(error)) throw error;
  }, options.timeoutMs ?? STORAGE_UPLOAD_TIMEOUT_MS);
}

type GatewayResult = {
  mode?: string; status?: string; uploadId?: string; putUrl?: string; headers?: Record<string, string>;
  items?: { logical_path: string; byte_size: number }[]; nextCursor?: string | null; hasMore?: boolean;
  urls?: Record<string, string>; fallbackPaths?: string[]; objects?: { logical_path: string; created_at: string; byte_size: number }[]
};
const fallback: GatewayResult = { mode: 'supabase_fallback' };

async function gateway(client: SupabaseClient | null, body: Record<string, unknown>, signal?: AbortSignal, bearer?: string): Promise<GatewayResult> {
  signal?.throwIfAborted();
  if (!client || !/^https?:\/\//.test(String(client['functionsUrl'] ?? client['supabaseUrl'] ?? '')) || !client.functions?.invoke) return fallback;
  const { data, error } = await client.functions.invoke('media-storage-gateway', { body, signal, headers: bearer ? { Authorization: bearer } : undefined });
  signal?.throwIfAborted();
  if (error) {
    // Staged rollout: the Supabase relay explicitly reports a missing function.
    const response = error.context;
    if (response instanceof Response && response.status === 404) {
      const body = await response.clone().json().catch(() => null);
      if (body?.code === 'NOT_FOUND') return fallback;
    }
    if (response instanceof Response) throw Object.assign(error, { status: response.status, statusCode: String(response.status) });
    throw error;
  }
  if (!data || typeof data !== 'object') throw new Error('Invalid media gateway response');
  return data;
}
function storageFor(client: SupabaseClient, bucket: string, bearer?: string) {
  const storage = client.storage.from(bucket);
  return bearer ? storage.setHeader('Authorization', bearer) ?? storage : storage;
}

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function isGatewayConflict(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { status, statusCode } = error as { status?: unknown; statusCode?: unknown };
  return status === 409 || String(statusCode) === '409';
}

export async function uploadManagedMedia(client: SupabaseClient, bucket: string, path: string, file: Blob, signal?: AbortSignal, options: StorageUploadOptions = {}) {
  if (!bucket.startsWith('stallrun-')) return uploadLegacyBinary(client, bucket, path, file, signal, options);
  const bearer = options.headers?.Authorization;
  const active = signal ?? new AbortController().signal;
  const mimeType = options.contentType || file.type || 'application/octet-stream';
  const prepareArgs = { action: 'prepare_upload', bucket, path, mimeType, byteSize: file.size };
  let prepared: GatewayResult;
  try {
    prepared = await withFieldRequestDeadline(active, deadline => gateway(client, prepareArgs, deadline, bearer));
  } catch (cause) {
    if (!active.aborted && isGatewayConflict(cause)) {
      // Recover once from a fleeting concurrent abort_upload finishing on the same path.
      await waitAbortable(250, active);
      prepared = await withFieldRequestDeadline(active, deadline => gateway(client, prepareArgs, deadline, bearer));
    } else {
      throw cause;
    }
  }
  if (prepared.mode === 'supabase_fallback') return uploadLegacyBinary(client, bucket, path, file, signal, options);
  if (prepared.mode === 'already_exists') return;
  if (prepared.mode !== 's3' || !prepared.putUrl || !prepared.uploadId) throw new Error('Invalid upload reservation');
  const { putUrl, uploadId } = prepared;
  try {
    await withFieldRequestDeadline(active, async deadline => {
      const response = await fetch(putUrl, { method: 'PUT', body: file, headers: prepared.headers, signal: deadline, redirect: 'error', credentials: 'omit' });
      // An immutable PUT can have succeeded before its acknowledgement reached the browser.
      if (!response.ok && response.status !== 412) throw new Error('图片上传未确认。');
    }, options.timeoutMs ?? STORAGE_UPLOAD_TIMEOUT_MS);
  } catch (cause) {
    const cleanup = gateway(client, { action: 'abort_upload', uploadId }, AbortSignal.timeout(5_000), bearer).catch(() => { });
    if (!active.aborted) await cleanup;
    throw cause;
  }
  const result = await withFieldRequestDeadline(active, deadline => gateway(client, { action: 'finalize_upload', uploadId }, deadline, bearer));
  if (result.status !== 'ready') throw new Error('图片上传未确认。');
}

// AWS signs absolute deadlines. A shorter configured TTL must also bound UI caches.
export function mediaUrlExpiresAt(url: string): number | undefined {
  try {
    const query = new URL(url).searchParams;
    if (query.has('Key-Pair-Id')) {
      const seconds = Number(query.get('Expires'));
      if (Number.isSafeInteger(seconds) && seconds > 0) return seconds * 1000;
    }
    const date = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(query.get('X-Amz-Date') ?? '');
    const ttl = Number(query.get('X-Amz-Expires'));
    if (date && Number.isSafeInteger(ttl) && ttl > 0) {
      return Date.UTC(+date[1], +date[2] - 1, +date[3], +date[4], +date[5], +date[6]) + ttl * 1000;
    }
  } catch { /* Relative legacy URLs use the caller's normal cache lifetime. */ }
}

async function readBatch(client: SupabaseClient, bucket: string, paths: string[], expiresIn: number, signal?: AbortSignal, bearer?: string) {
  const result = await gateway(client, { action: 'sign_reads', bucket, paths, expiresIn }, signal, bearer);
  return { urls: result.urls ?? {}, legacy: result.mode === 'supabase_fallback' ? paths : (result.fallbackPaths ?? []).filter(p => paths.includes(p)) };
}
export async function signManagedMediaPaths(client: SupabaseClient, bucket: string, paths: readonly string[], expiresIn = 300, signal?: AbortSignal, bearer?: string) {
  const unique = [...new Set(paths)], urls = new Map<string, string>();
  for (let i = 0; i < unique.length; i += 100) {
    const batch = unique.slice(i, i + 100);
    const signed = await readBatch(client, bucket, batch, expiresIn, signal, bearer);
    for (const [path, url] of Object.entries(signed.urls)) if (batch.includes(path)) urls.set(path, url);
    if (signed.legacy.length) {
      const { data, error } = await storageFor(client, bucket, bearer).createSignedUrls(signed.legacy, expiresIn);
      if (error) throw error;
      for (const row of data ?? []) if (!row.error && row.path && signed.legacy.includes(row.path) && row.signedUrl) urls.set(row.path, row.signedUrl);
    }
  }
  signal?.throwIfAborted();
  return urls;
}

export async function downloadManagedMediaBlob(client: SupabaseClient, bucket: string, path: string, signal?: AbortSignal, bearer?: string): Promise<Blob> {
  const { urls, legacy } = await readBatch(client, bucket, [path], 300, signal, bearer);
  if (Object.hasOwn(urls, path)) {
    const response = await fetch(urls[path], { signal, cache: 'no-store', credentials: 'omit', redirect: 'error' });
    if (response.ok) return response.blob();
  } else if (legacy.includes(path)) {
    const { data, error } = await storageFor(client, bucket, bearer).download(path, {}, { signal, cache: 'no-store' });
    if (!error && data) return data;
  }
  throw new Error('图片暂时无法读取。');
}

export async function listManagedEventFieldPhotos(client: SupabaseClient, teamId: string, eventId: string,
  afterPath: string | null, signal: AbortSignal, bearer: string) {
  const result = await gateway(client, { action: 'list_event_field_photos', teamId, eventId, afterPath }, signal, bearer);
  if (result.mode === 'supabase_fallback') return { items: [], nextCursor: null };
  if (!Array.isArray(result.items) || typeof result.hasMore !== 'boolean' || (result.hasMore &&
    (!result.nextCursor || result.nextCursor <= (afterPath ?? '') || result.nextCursor !== result.items.at(-1)?.logical_path))) {
    throw new Error('Invalid photo inventory page');
  }
  return { items: result.items, nextCursor: result.hasMore ? result.nextCursor! : null };
}

type Photo = { path: string; createdAt: string; size?: number };
export async function listManagedFieldPhotos(client: SupabaseClient, scope: { teamId: string; eventId: string; taskId: string }, signal?: AbortSignal, bearer?: string, allLegacy = false) {
  const { teamId, eventId, taskId } = scope;
  const prefix = [teamId, eventId, taskId, ''].join('/');
  const result = await gateway(client, { action: 'list_field_photos', teamId, eventId, taskId }, signal, bearer);
  const photos = new Map<string, Photo>();
  const storage = storageFor(client, 'stallrun-field-photos', bearer);
  let previous: string | undefined;
  for (let offset = 0; ; offset += 100) {
    signal?.throwIfAborted();
    const { data, error } = await storage.list(prefix.slice(0, -1), { limit: 100, offset, sortBy: { column: allLegacy ? 'name' : 'created_at', order: allLegacy ? 'asc' : 'desc' } }, { signal });
    if (error) throw error;
    for (const row of data ?? []) if (row.id) photos.set(prefix + row.name, { path: prefix + row.name, createdAt: row.created_at ?? '', size: row.metadata?.size });
    if (!allLegacy || !data || data.length < 100) break;
    const last = data.at(-1)?.name;
    if (last === previous) throw new Error('实拍图清单有变化，请重试。');
    previous = last;
  }
  for (const row of result.objects ?? []) if (row.logical_path.startsWith(prefix)) photos.set(row.logical_path, { path: row.logical_path, createdAt: row.created_at, size: row.byte_size });
  const sorted = [...photos.values()].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.path.localeCompare(b.path));
  return allLegacy ? sorted : sorted.slice(0, 100);
}

export async function discardManagedDraftMedia(client: SupabaseClient, bucket: string, paths: string[], bearer: string) {
  if (bucket !== 'stallrun-portal-notice-images') throw new Error('Only notice drafts may be discarded');
  const result = await gateway(client, { action: 'discard_draft', bucket, paths }, undefined, bearer);
  const legacy = result.mode === 'supabase_fallback' ? paths : (result.fallbackPaths ?? []).filter(path => paths.includes(path));
  if (legacy.length) await storageFor(client, bucket, bearer).remove(legacy);
}

export async function signPortalNoticeImages(client: SupabaseClient | null, kind: 'portal' | 'intake', token: string, paths: readonly string[],
  resolveLegacy: (client: SupabaseClient | null, path: string) => string | null, signal?: AbortSignal) {
  const result = await gateway(client, { action: 'sign_portal_notice_reads', kind, token, paths }, signal);
  const urls = new Map(Object.entries(result.urls ?? {}).filter(([path]) => paths.includes(path)));
  for (const path of result.mode === 'supabase_fallback' ? paths : result.fallbackPaths ?? []) {
    if (!paths.includes(path)) continue;
    const url = resolveLegacy(client, path);
    if (url) urls.set(path, url);
  }
  return urls;
}

