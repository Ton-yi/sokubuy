import { useEffect, useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  accountAvatarBucket,
  checkAccountAvatar,
  loadMemberAvatarEntries,
} from '../lib/account-profile.ts';
import { downloadManagedMediaBlob } from '../lib/media-storage.ts';

const validId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const emptyUrls: ReadonlyMap<string, string> = new Map();

async function memberBearer(client: SupabaseClient, userId: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const { data, error } = await client.auth.getSession();
  signal.throwIfAborted();
  const session = data.session;
  if (error || session?.user.id !== userId || session.user.is_anonymous === true || !session.access_token) {
    throw new Error('无法核对成员头像的登录状态。');
  }
  return `Bearer ${session.access_token}`;
}

export function useMemberAvatarUrls(
  client: SupabaseClient | null | undefined,
  viewerUserId: string,
  targetUserIds: readonly string[],
): ReadonlyMap<string, string> {
  const idsKey = [...new Set(targetUserIds.filter(id => validId.test(id)))].sort().join(',');
  const cache = useMemo(() => ({
    request: null as AbortController | null,
    requested: new Set<string>(),
    urls: new Map<string, string>(),
    objectUrls: new Set<string>(),
  }), [client, viewerUserId]);
  const [display, setDisplay] = useState<{ cache: typeof cache; urls: ReadonlyMap<string, string> }>();

  useEffect(() => {
    const request = new AbortController();
    cache.request = request;
    return () => {
      request.abort();
      for (const url of cache.objectUrls) URL.revokeObjectURL(url);
      cache.objectUrls.clear();
      cache.urls.clear();
      cache.requested.clear();
    };
  }, [cache]);

  useEffect(() => {
    const signal = cache.request?.signal;
    if (!client || !signal || !idsKey || !validId.test(viewerUserId)) return;

    async function loadBatch(missing: string[], activeSignal: AbortSignal) {
      try {
        const entries = await loadMemberAvatarEntries(client!, viewerUserId, missing, activeSignal);
        if (!entries.length || activeSignal.aborted) return;
        let dirty = false;
        const downloadable = entries.filter(item => Boolean(item.path));
        for (const item of entries) {
          if (!item.path && item.fallbackUrl) {
            cache.urls.set(item.userId, item.fallbackUrl);
            dirty = true;
          }
        }
        if (dirty) setDisplay({ cache, urls: new Map(cache.urls) });
        if (!downloadable.length) return;

        const bearer = await memberBearer(client!, viewerUserId, activeSignal);
        for (let index = 0; index < downloadable.length; index += 4) {
          const chunk = downloadable.slice(index, index + 4);
          const downloads = await Promise.allSettled(chunk.map(async item => {
            const blob = await downloadManagedMediaBlob(client!, accountAvatarBucket, item.path!, activeSignal, bearer);
            checkAccountAvatar(blob);
            return blob;
          }));
          await memberBearer(client!, viewerUserId, activeSignal);
          downloads.forEach((result, offset) => {
            const targetId = chunk[offset].userId;
            if (result.status === 'fulfilled') {
              const previous = cache.urls.get(targetId);
              if (previous && cache.objectUrls.has(previous)) {
                URL.revokeObjectURL(previous);
                cache.objectUrls.delete(previous);
              }
              const objectUrl = URL.createObjectURL(result.value);
              cache.objectUrls.add(objectUrl);
              cache.urls.set(targetId, objectUrl);
            } else {
              cache.requested.delete(targetId);
            }
          });
          if (!activeSignal.aborted) setDisplay({ cache, urls: new Map(cache.urls) });
        }
      } catch {
        if (!activeSignal.aborted) {
          for (const id of missing) {
            if (!cache.urls.has(id)) cache.requested.delete(id);
          }
        }
      }
    }

    const pending = idsKey.split(',').filter(id => !cache.requested.has(id));
    for (const id of pending) cache.requested.add(id);
    for (let index = 0; index < pending.length; index += 50) {
      void loadBatch(pending.slice(index, index + 50), signal);
    }
  }, [client, viewerUserId, idsKey, cache]);

  return display?.cache === cache ? display.urls : emptyUrls;
}
