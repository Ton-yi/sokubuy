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

type InFlightEntry = {
  promise: Promise<TeamProductQuickPresetsSnapshot>;
  writeEpoch: number;
};

let cacheOwnerUserId: string | null = null;
const cacheByKey = new Map<string, CacheEntry>();
const writeEpochByKey = new Map<string, number>();
const inFlightByKey = new Map<string, InFlightEntry>();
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
    writeEpochByKey.clear();
    inFlightByKey.clear();
  }
  cacheOwnerUserId = normalized;
}

export function clearTeamProductQuickPresetsCache() {
  cacheOwnerUserId = null;
  cacheByKey.clear();
  writeEpochByKey.clear();
  inFlightByKey.clear();
  notifyListeners();
}

export function updateCachedTeamProductQuickPresets(
  scope: TeamProductQuickPresetsScope,
  snapshot: TeamProductQuickPresetsSnapshot,
) {
  ensureCacheOwner(scope.userId);
  const key = cacheKey(scope);
  writeEpochByKey.set(key, (writeEpochByKey.get(key) ?? 0) + 1);
  cacheByKey.set(key, { snapshot, fetchedAt: Date.now() });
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
  save: (
    drafts: readonly ProductQuickPresetDraft[],
    opId?: string,
    signal?: AbortSignal,
  ) => Promise<TeamProductQuickPresetsSnapshot>;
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
  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const saveControllersRef = useRef<Set<AbortController>>(new Set());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    loadSeqRef.current += 1;
    setLoading(false);
    setError('');
    const controllers = saveControllersRef.current;
    return () => {
      loadSeqRef.current += 1;
      for (const controller of controllers) {
        controller.abort(new DOMException('保存已取消。', 'AbortError'));
      }
      controllers.clear();
    };
  }, [key]);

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
    const seq = ++loadSeqRef.current;
    const isCurrent = () =>
      mountedRef.current
      && loadSeqRef.current === seq
      && scopeRef.current != null
      && cacheKey(scopeRef.current) === activeKey;

    const existing = cacheByKey.get(activeKey);
    if (!force && existing && Date.now() - existing.fetchedAt < STALE_MS) {
      if (isCurrent()) {
        setError('');
        setLoading(false);
      }
      return existing.snapshot;
    }
    let entry = !force ? inFlightByKey.get(activeKey) : undefined;
    if (!entry) {
      const promise = loadTeamProductQuickPresets(active);
      const created: InFlightEntry = {
        promise,
        writeEpoch: writeEpochByKey.get(activeKey) ?? 0,
      };
      entry = created;
      inFlightByKey.set(activeKey, created);
      const cleanup = () => {
        if (inFlightByKey.get(activeKey) === created) {
          inFlightByKey.delete(activeKey);
        }
      };
      void promise.then(cleanup, cleanup);
    }
    setLoading(true);
    setError('');
    try {
      const snapshot = await entry.promise;
      if (cacheOwnerUserId === active.userId.toLowerCase()) {
        if ((writeEpochByKey.get(activeKey) ?? 0) === entry.writeEpoch) {
          cacheByKey.set(activeKey, { snapshot, fetchedAt: Date.now() });
          notifyListeners();
        } else {
          return cacheByKey.get(activeKey)?.snapshot ?? snapshot;
        }
      }
      return snapshot;
    } catch (cause) {
      if (isCurrent()) {
        const msg = cause instanceof Error ? cause.message : '暂时无法读取商品名快捷词条。';
        setError(msg);
      }
      return null;
    } finally {
      if (isCurrent()) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!scope) return;
    void fetchLatest(false);
  }, [key, scope?.eventId, fetchLatest]);

  const reload = useCallback(() => fetchLatest(true), [fetchLatest]);

  const save = useCallback(
    async (
      drafts: readonly ProductQuickPresetDraft[],
      opId?: string,
      signal?: AbortSignal,
    ): Promise<TeamProductQuickPresetsSnapshot> => {
      signal?.throwIfAborted();
      const active = scopeRef.current;
      if (!active) {
        throw new Error('当前为离线或本地演练模式，无法保存团队快捷词条。');
      }
      const activeKey = cacheKey(active);
      const currentRevision = cacheByKey.get(activeKey)?.snapshot.revision ?? 0;
      const controller = new AbortController();
      const onExternalAbort = () => controller.abort(signal?.reason);
      signal?.addEventListener('abort', onExternalAbort, { once: true });
      saveControllersRef.current.add(controller);
      try {
        const saved = await saveTeamProductQuickPresets(
          active,
          {
            expectedRevision: currentRevision,
            presets: drafts,
            operationId: opId,
          },
          controller.signal,
        );
        controller.signal.throwIfAborted();
        const latest = scopeRef.current;
        if (latest && cacheKey(latest) === activeKey) {
          updateCachedTeamProductQuickPresets(active, saved);
          setError('');
        }
        return saved;
      } finally {
        saveControllersRef.current.delete(controller);
        signal?.removeEventListener('abort', onExternalAbort);
      }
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
