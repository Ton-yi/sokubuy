import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  clearTeamAssetCache, forgetTeamAssetUrls, peekSignedTeamAssetUrl, peekTeamAssetSignature,
  signTeamAssetPaths, subscribeTeamAssetCache,
} from './team-profile.ts';

export const forgetTeamAssets = forgetTeamAssetUrls;
export const clearTeamAssetsCache = clearTeamAssetCache;
const RETRY_MS = 60_000;

// The service owns both pending requests and short-lived URLs. Never copy a URL into
// component state, where a render after a client/account switch could reuse it.
export function useTeamAssets(
  client: SupabaseClient | null | undefined,
  userId: string | null | undefined,
  paths: readonly (string | null | undefined)[],
): ReadonlyMap<string, string> {
  const key = JSON.stringify([...new Set(paths.filter((p): p is string => !!p))].sort());
  const [, refresh] = useState(0);

  useEffect(() => {
    if (!client || !userId || key === '[]') return;
    const list: string[] = JSON.parse(key);
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let busy = false;
    const render = () => refresh(v => v + 1);
    async function update() {
      if (!client || !userId || stopped || busy) return;
      busy = true;
      clearTimeout(timer);
      try {
        await signTeamAssetPaths(client, userId, list, AbortSignal.timeout(20_000));
      } catch {
        // Authentication failures invalidate the service cache. Missing paths use the retry delay.
      } finally {
        busy = false;
        if (!stopped) {
          render();
          const now = Date.now();
          const next = list.map(path => peekTeamAssetSignature(client, userId, path)?.renewAt ?? now + RETRY_MS);
          timer = setTimeout(update, Math.max(1_000, Math.min(...next) - now));
        }
      }
    }
    const unsubscribe = subscribeTeamAssetCache(() => {
      render();
      if (!busy && list.some(path => !peekSignedTeamAssetUrl(client, userId, path))) {
        clearTimeout(timer);
        timer = setTimeout(update, 1_000);
      }
    });
    void update();
    return () => {
      stopped = true;
      clearTimeout(timer);
      unsubscribe();
    };
  }, [client, userId, key]);

  const urls = new Map<string, string>();
  if (client && userId) {
    for (const path of paths) {
      const url = path && peekSignedTeamAssetUrl(client, userId, path);
      if (url && path) urls.set(path, url);
    }
  }
  return urls;
}
