import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.118.0';
import { buildMediaObjectKey, s3PutObject, sha256, signMediaReadUrl, type MediaConfig } from './s3-media.ts';
import { discardClaimed, mediaRpc, signResult } from './media-registry.ts';

export function portalMedia(client: SupabaseClient, config: MediaConfig, bucket: string) {
  const s3 = config.provider === 's3' ? config : null;
  const ttl = s3 ? Math.min(600, s3.readTtl) : 600;
  return {
    ttl,
    async upload(path: string, bytes: Uint8Array<ArrayBuffer>, mime: string, digest?: string) {
      if (!s3) {
        const { error } = await client.storage.from(bucket).upload(path, bytes, { contentType: mime, upsert: false });
        if (error) throw error;
        return;
      }
      const key = buildMediaObjectKey(s3.prefix, bucket, path);
      const hash = digest ?? await sha256(bytes);
      const [, team, event] = path.split('/');
      const reservation = {
        p_bucket: bucket, p_path: path, p_storage_bucket: s3.bucket, p_object_key: key, p_region: s3.region,
        p_team_id: team, p_event_id: event, p_owner_id: null, p_byte_size: bytes.length, p_mime_type: mime, p_sha256: hash
      };
      await mediaRpc(client, 'media_register_pending_upload', reservation);
      const etag = await s3PutObject({ config: s3, key, bytes, contentType: mime });
      await mediaRpc(client, 'media_register_ready_object', { ...reservation, p_etag: etag });
    },
    async remove(paths: string[]) {
      if (s3) {
        // The claim RPC locks the event and checks both the reservation and current business references.
        const result = await discardClaimed(client, s3, bucket, paths);
        if (result.objects.length + result.fallbackPaths.length + (result.deletedPaths?.length ?? 0) !== new Set(paths).size) return false;
        paths = result.fallbackPaths;
      } else if (paths.length) {
        const args = { p_bucket: bucket, p_paths: paths };
        const lookup = await mediaRpc(client, 'media_lookup_objects', args);
        if (lookup.objects.length) return false;
        // A pending/discarded S3 reservation is absent from ready-only lookups.
        // Require a current business claim and an explicitly legacy path before removal.
        const claim = await mediaRpc(client, 'media_mark_discarded', args);
        if (claim.fallbackPaths.length !== new Set(paths).size || !paths.every(p => claim.fallbackPaths.includes(p))) return false;
        paths = claim.fallbackPaths;
      }
      return !paths.length || !(await client.storage.from(bucket).remove(paths)).error;
    },
    async preview(path: string) {
      if (s3) return signMediaReadUrl({ config: s3, key: buildMediaObjectKey(s3.prefix, bucket, path), expiresIn: ttl });
      const { data, error } = await client.storage.from(bucket).createSignedUrl(path, ttl);
      if (error || !data?.signedUrl) throw new Error('Unable to sign preview');
      return data.signedUrl;
    },
    async sign(paths: string[]) {
      let urls: Record<string, string> = {};
      if (s3 && paths.length) {
        const result = await mediaRpc(client, 'media_lookup_objects', { p_bucket: bucket, p_paths: paths });
        const signed = await signResult(s3, result, ttl);
        urls = signed.urls;
        paths = signed.fallbackPaths;
      }
      if (paths.length) {
        const signed = await client.storage.from(bucket).createSignedUrls(paths, ttl);
        if (signed.error) throw signed.error;
        for (const row of signed.data) if (row.path && paths.includes(row.path) && row.signedUrl && !row.error) urls[row.path] = row.signedUrl;
      }
      return urls;
    },
  };
}
export type PortalMedia = ReturnType<typeof portalMedia>;
