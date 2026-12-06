import { useEffect, useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { signEventBannerPaths } from '../lib/event-banner.ts';
import { mediaUrlExpiresAt } from '../lib/media-storage.ts';

// Signed event banner URLs are short-lived. One module cache is shared by every directory view
// (profile, team cards, list, split) so switching views or pages does not re-sign the same paths.
// The cache belongs to one account and is dropped as soon as another account asks for banners.

const FALLBACK_TTL_MS = 4 * 60_000;
const FAILURE_RETRY_MS = 60_000;
const REFRESH_MARGIN_MS = 30_000;
const SIGN_TIMEOUT_MS = 20_000;

interface CachedBanner {
  url: string;
  expiresAt: number;
}

let cacheOwner: string | null = null;
let cacheGeneration = 0;
const cache = new Map<string, CachedBanner>();
const inflight = new Set<string>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function claimCache(owner: string) {
  if (cacheOwner === owner) return;
  cacheOwner = owner;
  cacheGeneration += 1;
  cache.clear();
  inflight.clear();
}

/** Drops every cached URL (e.g. after sign-out). */
export function clearEventBannerCache() {
  cacheOwner = null;
  cacheGeneration += 1;
  cache.clear();
  inflight.clear();
  notify();
}

function uniquePaths(paths: readonly (string | null | undefined)[]): string[] {
  const set = new Set<string>();
  for (const path of paths) if (typeof path === 'string' && path) set.add(path);
  return [...set].sort();
}

function requestSignatures(client: SupabaseClient, userId: string, paths: string[]) {
  const generation = cacheGeneration;
  for (const path of paths) inflight.add(path);
  void signEventBannerPaths(client, userId, paths, AbortSignal.timeout(SIGN_TIMEOUT_MS)).then(signed => {
    if (generation !== cacheGeneration) return;
    const stamp = Date.now();
    for (const path of paths) {
      const url = signed.get(path);
      cache.set(path, url
        ? { url, expiresAt: mediaUrlExpiresAt(url) ?? stamp + FALLBACK_TTL_MS }
        : { url: '', expiresAt: stamp + FAILURE_RETRY_MS });
    }
  }).catch(() => {
    if (generation !== cacheGeneration) return;
    const stamp = Date.now();
    // Keep a still-valid earlier URL; otherwise back off before retrying.
    for (const path of paths) {
      const cached = cache.get(path);
      if (!cached?.url || cached.expiresAt <= stamp) cache.set(path, { url: '', expiresAt: stamp + FAILURE_RETRY_MS });
    }
  }).finally(() => {
    if (generation !== cacheGeneration) return;
    for (const path of paths) inflight.delete(path);
    notify();
  });
}

/**
 * Returns a map of banner storage path → signed URL for the given paths.
 * Paths that are still signing, failed, or have no stored image are simply absent, so callers
 * render the soft fallback artwork until a URL arrives.
 */
export function useEventBanners(
  client: SupabaseClient | null | undefined,
  userId: string | null | undefined,
  paths: readonly (string | null | undefined)[],
): ReadonlyMap<string, string> {
  const [version, setVersion] = useState(0);
  const key = uniquePaths(paths).join('\n');

  useEffect(() => {
    const listener = () => setVersion(value => value + 1);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, []);

  useEffect(() => {
    if (!client || !userId || !key) return;
    claimCache(userId);
    const list = key.split('\n');
    const now = Date.now();
    const missing = list.filter(path => {
      if (inflight.has(path)) return false;
      const cached = cache.get(path);
      return !cached || cached.expiresAt - REFRESH_MARGIN_MS <= now;
    });
    if (missing.length) requestSignatures(client, userId, missing);
    // Re-check shortly before the earliest URL in view expires.
    const expiries = list.map(path => cache.get(path)?.expiresAt).filter((value): value is number => typeof value === 'number');
    if (!expiries.length) return;
    const delay = Math.min(2_000_000_000, Math.max(5_000, Math.min(...expiries) - REFRESH_MARGIN_MS - now));
    const timer = setTimeout(() => setVersion(value => value + 1), delay);
    return () => clearTimeout(timer);
  }, [client, userId, key, version]);

  return useMemo(() => {
    const result = new Map<string, string>();
    if (!userId || cacheOwner !== userId) return result;
    const now = Date.now();
    for (const path of key ? key.split('\n') : []) {
      const cached = cache.get(path);
      if (cached?.url && cached.expiresAt > now) result.set(path, cached.url);
    }
    return result;
    // `version` re-reads the shared module cache after signing completes.
  }, [userId, key, version]);
}
