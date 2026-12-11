import { isConflictCode } from './conflict-code.ts';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.118.0';
import { s3DeleteObject, signMediaReadUrl, type MediaConfig } from './s3-media.ts';

export type S3 = Extract<MediaConfig, { provider: 's3' }>;
type MediaRow = { logical_path: string; object_key: string; storage_bucket: string };
export type ReadResult = { objects: MediaRow[]; fallbackPaths: string[]; deletedPaths?: string[] };

export class MediaError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
export async function mediaRpc(client: SupabaseClient, name: string, args: Record<string, unknown>) {
  const { data, error } = await client.rpc(name, args);
  if (error) {
    if (error.code === '42501') throw new MediaError(403, 'Access denied');
    if (error.code === '54000') throw new MediaError(429, 'Upload limit reached');
    if (isConflictCode(error.code) || error.code === '23505') throw new MediaError(409, 'Upload state changed');
    if (['22023', '22P02', '23514'].includes(error.code)) throw new MediaError(400, 'Invalid media request');
    throw new MediaError(503, 'Media service unavailable');
  }
  return data;
}
export function storedKey(config: S3, row: Pick<MediaRow, 'storage_bucket' | 'object_key'>) {
  if (row.storage_bucket !== config.bucket) throw new MediaError(503, 'Media storage unavailable');
  return row.object_key;
}
export async function signResult(config: MediaConfig, result: ReadResult, expiresIn?: number, directS3 = false) {
  const urls: Record<string, string> = Object.create(null);
  if (result.objects.length && config.provider !== 's3') throw new MediaError(503, 'Media storage unavailable');
  if (config.provider === 's3') await Promise.all(result.objects.map(async row => {
    urls[row.logical_path] = await signMediaReadUrl({ config, key: storedKey(config, row), expiresIn, directS3 });
  }));
  return { urls, fallbackPaths: result.fallbackPaths };
}
// Claim and recheck references inside the same DB transaction. Retries can finish a prior
// discard even when the object's bytes disappeared before the acknowledgement was recorded.
export async function discardClaimed(client: SupabaseClient, config: S3, bucket: string, paths: string[]) {
  const args = { p_bucket: bucket, p_paths: paths };
  const claimed: ReadResult = await mediaRpc(client, 'media_mark_discarded', args);
  for (const row of claimed.objects) {
    await s3DeleteObject({ config, key: storedKey(config, row) });
    await mediaRpc(client, 'media_mark_discarded', { ...args, p_paths: [row.logical_path], p_storage_deleted: true });
  }
  return claimed;
}
