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

export async function uploadStorageBinary(
  client: SupabaseClient, bucket: string, path: string, file: Blob | File,
  signal?: AbortSignal, options: StorageUploadOptions = {},
): Promise<void> {
  const { storageUrl, supabaseKey } = client as unknown as { storageUrl?: URL; supabaseKey?: string };
  const transport = client.storage as unknown as StorageTransport;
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
      throw Object.assign(new Error(body?.message || body?.error || response.statusText), {
        status: response.status, statusCode: String(response.status),
      });
    }

    let storage = client.storage.from(bucket);
    for (const [key, value] of Object.entries(options.headers ?? {})) storage = storage.setHeader(key, value);
    const { error } = await storage.upload(path, file, { contentType, upsert, cacheControl: options.cacheControl });
    if (error && error.status !== 409 && error.statusCode !== '409') throw error;
  }, options.timeoutMs ?? STORAGE_UPLOAD_TIMEOUT_MS);
}
