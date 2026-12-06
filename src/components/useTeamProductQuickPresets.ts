import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_PRODUCT_QUICK_PRESETS,
  loadTeamProductQuickPresets,
  saveTeamProductQuickPresets,
  type ProductQuickPreset,
  type ProductQuickPresetDraft,
  type TeamProductQuickPresetsScope,
  type TeamProductQuickPresetsSnapshot,
} from '../lib/team-product-quick-presets.ts';

type CacheEntry = {
  snapshot: TeamProductQuickPresetsSnapshot;
  fetchedAt: number;
};

let cacheOwnerUserId: string | null = null;
const cacheByKey = new Map<string, CacheEntry>();
const inFlightByKey = new Map<string, Promise<TeamProductQuickPresetsSnapshot>>();
const listeners = new Set<() => void>();

function notifyListeners() {
  for (const listener of listeners) {
    listener();
  }
}

function cacheKey(scope: TeamProductQuickPresetsScope): string {
  return `${scope.userId.toLowerCase()}:${scope.teamId.toLowerCase()}`;
}

function ensureCacheOwner(userId: string) {
  const normalized = userId.toLowerCase();
  if (cacheOwnerUserId !== null && cacheOwnerUserId !== normalized) {
    cacheByKey.clear();
    inFlightByKey.clear();
  }
  cacheOwnerUserId = normalized;
}

export function clearTeamProductQuickPresetsCache() {
  cacheOwnerUserId = null;
  cacheByKey.clear();
  inFlightByKey.clear();
  notifyListeners();
}

export function updateCachedTeamProductQuickPresets(
  scope: TeamProductQuickPresetsScope,
  snapshot: TeamProductQuickPresetsSnapshot,
) {
  ensureCacheOwner(scope.userId);
  cacheByKey.set(cacheKey(scope), { snapshot, fetchedAt: Date.now() });
  notifyListeners();
}

const STALE_MS = 60_000;

export type UseTeamProductQuickPresetsResult = {
  presets: readonly ProductQuickPreset[];
  revision: number;
  canManage: boolean;
  loading: boolean;
  unsupported: boolean;
  error: string;
  reload: () => Promise<TeamProductQuickPresetsSnapshot | null>;
  save: (drafts: readonly ProductQuickPresetDraft[], opId?: string) => Promise<TeamProductQuickPresetsSnapshot>;
};

export function useTeamProductQuickPresets(
  scope: TeamProductQuickPresetsScope | null | undefined,
): UseTeamProductQuickPresetsResult {
  const key = scope ? cacheKey(scope) : null;
  const [, setTick] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const scopeRef = useRef(scope);
  scopeRef.current = scope;

  useEffect(() => {
    const bump = () => setTick(n => n + 1);
    listeners.add(bump);
    return () => {
      listeners.delete(bump);
    };
  }, []);

  const cached = key && scope && cacheOwnerUserId === scope.userId.toLowerCase()
    ? cacheByKey.get(key)?.snapshot
    : undefined;

  const fetchLatest = useCallback(async (force: boolean): Promise<TeamProductQuickPresetsSnapshot | null> => {
    const active = scopeRef.current;
    if (!active) return null;
    ensureCacheOwner(active.userId);
    const activeKey = cacheKey(active);
    const existing = cacheByKey.get(activeKey);
    if (!force && existing && Date.now() - existing.fetchedAt < STALE_MS) {
      return existing.snapshot;
    }
    let promise = !force ? inFlightByKey.get(activeKey) : undefined;
    if (!promise) {
      promise = loadTeamProductQuickPresets(active);
      inFlightByKey.set(activeKey, promise);
      void promise.finally(() => {
        if (inFlightByKey.get(activeKey) === promise) {
          inFlightByKey.delete(activeKey);
        }
      });
    }
    setLoading(true);
    setError('');
    try {
      const snapshot = await promise;
      if (cacheOwnerUserId === active.userId.toLowerCase()) {
        cacheByKey.set(activeKey, { snapshot, fetchedAt: Date.now() });
        notifyListeners();
      }
      return snapshot;
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : '暂时无法读取商品名快捷词条。';
      setError(msg);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!scope) return;
    void fetchLatest(false);
  }, [key, scope?.eventId, fetchLatest]);

  const reload = useCallback(() => fetchLatest(true), [fetchLatest]);

  const save = useCallback(
    async (drafts: readonly ProductQuickPresetDraft[], opId?: string): Promise<TeamProductQuickPresetsSnapshot> => {
      const active = scopeRef.current;
      if (!active) {
        throw new Error('当前为离线或本地演练模式，无法保存团队快捷词条。');
      }
      const currentRevision = cacheByKey.get(cacheKey(active))?.snapshot.revision ?? 0;
      const saved = await saveTeamProductQuickPresets(active, {
        expectedRevision: currentRevision,
        presets: drafts,
        operationId: opId,
      });
      updateCachedTeamProductQuickPresets(active, saved);
      setError('');
      return saved;
    },
    [],
  );

  if (!scope) {
    return {
      presets: DEFAULT_PRODUCT_QUICK_PRESETS,
      revision: 0,
      canManage: false,
      loading: false,
      unsupported: false,
      error: '',
      reload,
      save,
    };
  }

  return {
    presets: cached?.presets ?? DEFAULT_PRODUCT_QUICK_PRESETS,
    revision: cached?.revision ?? 0,
    canManage: Boolean(cached?.canManage),
    loading,
    unsupported: Boolean(cached?.unsupported),
    error,
    reload,
    save,
  };
}
