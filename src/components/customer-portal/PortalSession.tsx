import {
  useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode,
} from 'react';
import {
  CustomerPortalAccessError, createCustomerPortalDemandImageDraft, ensurePortalDayBoothDictionariesLoaded,
  isCustomerPortalDemandImagePath, signCustomerPortalDemandImages, getCustomerPortalAnonClient,
  loadCustomerPortalSnapshot, parseCustomerPortalHash, type CustomerPortalCatalog, type CustomerPortalSnapshot,
} from '../../lib/customer-portal.ts';
import { PortalDictionaryMismatch } from '../../lib/customer-portal/portal-booth-dictionary-cache.ts';
import type {
  DemandImageDraft, PortalImagePreviewItem, SignedDemandImageEntry,
} from '../PortalDemandImages.tsx';
import {
  type Phase, type Panel, type EditSession, type AddSession, SIGN_BATCH_SIZE,
  clearAddSessionsWithRevoke, discardPathsFor, imageExpiryMs,
} from './portal-model.ts';
import { AlertTriangle, ShieldAlert } from 'lucide-react';
import { AppearanceSwitcher } from '../../ui/index.ts';
import type { AppearanceScene } from '../../lib/appearance.ts';
import { getLocale } from '../../i18n/index.ts';
import { getPortalTranslator, usePortalMessages } from '../../i18n/portal.ts';

export function usePortalSessionData(
  token: ReturnType<typeof parseCustomerPortalHash>,
  setPanel: (next: Panel) => void,
  dirtyRef: MutableRefObject<boolean>,
  setDirty: (next: boolean) => void,
) {
  const client = useMemo(() => getCustomerPortalAnonClient(), []);
  const [phase, setPhase] = useState<Phase>(token ? 'loading' : 'invalid');
  const [snapshot, setSnapshot] = useState<CustomerPortalSnapshot>();
  const [refreshError, setRefreshError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const editSessions = useRef<Map<string, EditSession>>(new Map());
  const addSessions = useRef<Map<number, AddSession>>(new Map());
  const editDrafts = useRef<Map<string, DemandImageDraft>>(new Map());
  const addDrafts = useRef<Map<number, DemandImageDraft>>(new Map());
  const [signedUrls, setSignedUrls] = useState<ReadonlyMap<string, SignedDemandImageEntry>>(() => new Map());
  const signedUrlsRef = useRef(signedUrls);
  const [failedImagePaths, setFailedImagePaths] = useState<ReadonlySet<string>>(() => new Set());
  const signingInFlightRef = useRef<Set<string>>(new Set());
  const retriedFailedUrlRef = useRef<Map<string, string>>(new Map());
  const signControllersRef = useRef<Set<AbortController>>(new Set());
  const [lightbox, setLightbox] = useState<{ title: string; items: readonly PortalImagePreviewItem[]; index: number } | null>(null);
  const loadSeq = useRef(0);
  const loadRequest = useRef<AbortController>(undefined);
  const activeDayRef = useRef<string | null | undefined>(undefined);
  const dayLoads = useRef(new Map<string | null, {
    controller: AbortController; promise: Promise<CustomerPortalCatalog | null>;
  }>());
  const cancelDayLoads = useCallback(() => {
    for (const request of dayLoads.current.values()) request.controller.abort();
    dayLoads.current.clear();
  }, []);
  const snapshotRef = useRef(snapshot);
  function getEditDraft(taskId: string) {
    let draft = editDrafts.current.get(taskId);
    if (!draft) {
      draft = createCustomerPortalDemandImageDraft(paths => discardPathsFor(client, token, paths));
      editDrafts.current.set(taskId, draft);
    }
    return draft;
  }

  function getAddDraft(sessionKey: number) {
    let draft = addDrafts.current.get(sessionKey);
    if (!draft) {
      draft = createCustomerPortalDemandImageDraft(paths => discardPathsFor(client, token, paths));
      addDrafts.current.set(sessionKey, draft);
    }
    return draft;
  }

  const discardAllDrafts = useCallback(() => {
    for (const draft of editDrafts.current.values()) draft.retain();
    for (const draft of addDrafts.current.values()) draft.retain();
    editDrafts.current.clear();
    addDrafts.current.clear();
  }, []);

  useEffect(() => {
    const controllers = signControllersRef.current;
    const sessions = addSessions.current;
    return () => {
      for (const controller of controllers) controller.abort();
      clearAddSessionsWithRevoke(sessions);
      discardAllDrafts();
    };
  }, [token, discardAllDrafts]);

  function seedSignedUrl(path: string, url: string, expiresAt: string) {
    const next = new Map(signedUrlsRef.current).set(path, { url, expiresAtMs: imageExpiryMs(expiresAt) });
    signedUrlsRef.current = next;
    setSignedUrls(next);
    retriedFailedUrlRef.current.delete(path);
    setFailedImagePaths(prev => {
      if (!prev.has(path)) return prev;
      const remaining = new Set(prev);
      remaining.delete(path);
      return remaining;
    });
  }

  const invalidateSession = useCallback(() => {
    loadRequest.current?.abort();
    cancelDayLoads();
    snapshotRef.current = undefined;
    setSnapshot(undefined);
    setPanel({ kind: 'none' });
    editSessions.current.clear();
    clearAddSessionsWithRevoke(addSessions.current);
    editDrafts.current.clear();
    addDrafts.current.clear();
    for (const controller of signControllersRef.current) controller.abort();
    setLightbox(null);
    dirtyRef.current = false;
    setDirty(false);
    setPhase('invalid');
  }, [setPanel, dirtyRef, setDirty, cancelDayLoads]);

  const load = useCallback(async (): Promise<CustomerPortalSnapshot | null> => {
    if (!token) { setPhase('invalid'); return null; }
    if (!client) { setPhase(previous => previous === 'ready' ? previous : 'unavailable'); return null; }
    const seq = ++loadSeq.current;
    loadRequest.current?.abort();
    const request = new AbortController();
    loadRequest.current = request;
    setRefreshing(true);
    try {
      const next = await loadCustomerPortalSnapshot(client, token, request.signal, {
        lazyByDay: true,
        activeDay: activeDayRef.current,
      });
      if (request.signal.aborted || seq !== loadSeq.current) return null;
      snapshotRef.current = next;
      setSnapshot(next);
      setPhase('ready');
      setRefreshError('');
      return next;
    } catch (cause) {
      if (request.signal.aborted || seq !== loadSeq.current) return null;
      if (cause instanceof CustomerPortalAccessError) {
        invalidateSession();
        return null;
      }
      setRefreshError(cause instanceof Error ? cause.message : getPortalTranslator(getLocale())('refreshErrorFallback'));
      setPhase(previous => previous === 'ready' ? previous : 'unavailable');
      return null;
    } finally {
      if (seq === loadSeq.current) setRefreshing(false);
    }
  }, [client, token, invalidateSession]);

  const ensureSignedUrls = useCallback(async (paths: readonly string[], force = false) => {
    if (!client || !token) return;
    const now = Date.now();
    const needed = [...new Set(paths)].filter(path => {
      if (!isCustomerPortalDemandImagePath(path) || signingInFlightRef.current.has(path)) return false;
      const entry = signedUrlsRef.current.get(path);
      return force || !entry || entry.expiresAtMs - now <= 60_000;
    });
    if (!needed.length) return;
    const controller = new AbortController();
    signControllersRef.current.add(controller);
    for (const path of needed) signingInFlightRef.current.add(path);
    let processed = 0;
    try {
      for (let i = 0; i < needed.length; i += SIGN_BATCH_SIZE) {
        if (controller.signal.aborted) break;
        const chunk = needed.slice(i, i + SIGN_BATCH_SIZE);
        try {
          const result = await signCustomerPortalDemandImages(client, token, chunk, controller.signal);
          if (controller.signal.aborted) break;
          const next = new Map(signedUrlsRef.current);
          const expiresAtMs = imageExpiryMs(result.expiresAt);
          for (const path of chunk) {
            const url = result.urls[path];
            if (!url) continue;
            next.set(path, { url, expiresAtMs });
            // A replacement URL gets one display attempt, even if the signer rotates it on every call.
            if (retriedFailedUrlRef.current.has(path)) retriedFailedUrlRef.current.set(path, url);
          }
          signedUrlsRef.current = next;
          setSignedUrls(next);
          setFailedImagePaths(prev => {
            const failed = new Set(prev);
            for (const path of chunk) {
              if (result.urls[path]) failed.delete(path);
              else failed.add(path);
            }
            return failed;
          });
        } catch (cause) {
          if (controller.signal.aborted) break;
          if (cause instanceof CustomerPortalAccessError) {
            void load();
            break;
          }
          setFailedImagePaths(prev => new Set([...prev, ...chunk]));
        } finally {
          for (const path of chunk) signingInFlightRef.current.delete(path);
          processed += chunk.length;
        }
      }
    } finally {
      // Release queued chunks if the link expired or the page closed before their turn.
      for (const path of needed.slice(processed)) signingInFlightRef.current.delete(path);
      signControllersRef.current.delete(controller);
    }
  }, [client, token, load]);

  useEffect(() => {
    const allPaths = (snapshot?.tasks ?? []).flatMap(task => task.demandImages);
    for (const session of editSessions.current.values()) allPaths.push(...session.fields.demandImages);
    for (const session of addSessions.current.values()) allPaths.push(...session.demandImages);
    void ensureSignedUrls(allPaths);
  }, [snapshot?.tasks, token, client, ensureSignedUrls]);

  function handleSignedImageError(path: string) {
    const url = signedUrlsRef.current.get(path)?.url ?? '';
    if (!url && signingInFlightRef.current.has(path)) return;
    if (retriedFailedUrlRef.current.get(path) !== url) {
      retriedFailedUrlRef.current.set(path, url);
      const next = new Map(signedUrlsRef.current);
      next.delete(path);
      signedUrlsRef.current = next;
      setSignedUrls(next);
      void ensureSignedUrls([path], true);
    } else if (!signingInFlightRef.current.has(path)) {
      setFailedImagePaths(prev => new Set(prev).add(path));
    }
  }

  function handleRetrySignedImage(path: string) {
    retriedFailedUrlRef.current.delete(path);
    const cache = new Map(signedUrlsRef.current);
    cache.delete(path);
    signedUrlsRef.current = cache;
    setSignedUrls(cache);
    setFailedImagePaths(prev => {
      const next = new Set(prev);
      next.delete(path);
      return next;
    });
    void ensureSignedUrls([path], true);
  }

  function openPreview(title: string, items: readonly PortalImagePreviewItem[], index: number) {
    if (!items.length) return;
    void ensureSignedUrls(items.flatMap(item => item.kind === 'demand' ? [item.path] : []));
    setLightbox({ title, items, index });
  }

  const portal = snapshot?.portal;
  const isLiveDirectThrough = Boolean(
    portal?.effectiveCanEdit && portal.allowRealtimeImport && portal.eventStatus === 'active',
  );
  const pollIntervalMs = isLiveDirectThrough ? 15_000 : 60_000;

  useEffect(() => {
    void load();
    const refresh = () => { if (document.visibilityState === 'visible') void load(); };
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      loadSeq.current += 1;
      loadRequest.current?.abort();
    };
  }, [load]);

  useEffect(() => {
    const refresh = () => { if (document.visibilityState === 'visible') void load(); };
    const timer = window.setInterval(refresh, pollIntervalMs);
    return () => window.clearInterval(timer);
  }, [load, pollIntervalMs]);

  const ensureDayLoaded = useCallback((targetDay: string | null): Promise<CustomerPortalCatalog | null> => {
    activeDayRef.current = targetDay;
    const catalog = snapshotRef.current?.catalog;
    if (!client || !token || !catalog) return Promise.resolve(null);
    const pending = (base: CustomerPortalCatalog) => base.halls.some(h => h.day === targetDay && h.boothsLoaded === false);
    if (!pending(catalog)) return Promise.resolve(catalog);
    const existing = dayLoads.current.get(targetDay);
    if (existing) return existing.promise;
    const controller = new AbortController();
    const { signal } = controller;
    const promise = (async () => {
      while (!signal.aborted) {
        const current = snapshotRef.current;
        if (!current?.catalog) return null;
        const base = current.catalog;
        if (!pending(base)) return base;
        try {
          const updated = await ensurePortalDayBoothDictionariesLoaded(base, client, token, targetDay, signal);
          if (signal.aborted) return null;
          // A refresh or another day won the race. Hydrate against its deferred hall map.
          if (snapshotRef.current?.catalog !== base) continue;
          if (updated !== base) {
            snapshotRef.current = { ...current, catalog: updated };
            setSnapshot(snapshotRef.current);
          }
          return pending(updated) ? null : updated;
        } catch (cause) {
          if (signal.aborted) return null;
          if (snapshotRef.current?.catalog !== base) continue;
          if (cause instanceof CustomerPortalAccessError) invalidateSession();
          else if (cause instanceof PortalDictionaryMismatch) return (await load())?.catalog ?? null;
          else setRefreshError(cause instanceof Error ? cause.message : getPortalTranslator(getLocale())('dayDictErrorFallback'));
          return null;
        }
      }
      return null;
    })().finally(() => {
      if (dayLoads.current.get(targetDay)?.controller === controller) dayLoads.current.delete(targetDay);
    });
    dayLoads.current.set(targetDay, { controller, promise });
    return promise;
  }, [client, token, invalidateSession, load]);

  useEffect(() => cancelDayLoads, [client, token, cancelDayLoads]);

  return {
    client, phase, snapshot, refreshError, refreshing, editSessions, addSessions, editDrafts, addDrafts,
    signedUrls, failedImagePaths, lightbox, setLightbox, getEditDraft, getAddDraft, discardAllDrafts,
    seedSignedUrl, load, ensureDayLoaded, handleSignedImageError, handleRetrySignedImage, openPreview, portal,
    isLiveDirectThrough,
  };
}

export function PortalTopbar({ scene: portalScene, languageSwitcher, children }: {
  scene: AppearanceScene; languageSwitcher?: ReactNode; children?: ReactNode;
}) {
  const { t } = usePortalMessages();
  return <header className="customer-portal__topbar">
    <div className="customer-portal__brand">
      <img src="/icon.svg" alt="" width="28" height="28" className="customer-portal__brand-mark" />
      <span>{t('brandShort')}</span>
    </div>
    <div className="customer-portal__topbar-main">{children}</div>
    <div className="customer-portal__topbar-actions" data-ui-root="" data-ui-scene={portalScene}>
      {languageSwitcher}
      <AppearanceSwitcher compact={portalScene === 'expressive'} variant="popover" scene={portalScene} side="bottom" align="end" />
    </div>
  </header>;
}

export function PortalSkeleton() {
  const { t } = usePortalMessages();
  return <div className="customer-portal__main" aria-busy="true">
    <p className="customer-portal__sr" role="status">{t('loadingSr')}</p>
    <div className="customer-portal__kpi" aria-hidden="true">
      {[0, 1, 2].map(index => <div key={index} className="customer-portal__kpi-card customer-portal__skeleton-card">
        <span className="customer-portal__skeleton-line" data-size="sm" />
        <span className="customer-portal__skeleton-line" data-size="lg" />
        <span className="customer-portal__skeleton-line" data-size="md" />
      </div>)}
    </div>
    <div className="customer-portal__table-wrap customer-portal__skeleton-list" aria-hidden="true">
      {[0, 1, 2, 3, 4, 5].map(index => <div key={index} className="customer-portal__skeleton-row">
        <span className="customer-portal__skeleton-line" data-size="lg" />
        <span className="customer-portal__skeleton-line" data-size="sm" />
        <span className="customer-portal__skeleton-line" data-size="md" />
      </div>)}
    </div>
  </div>;
}

export function PortalStateCard({ tone, title, message, action }: { tone: 'danger' | 'warn'; title: string; message: string; action?: ReactNode }) {
  const { t } = usePortalMessages();
  return <div className="customer-portal__main customer-portal__state">
    <section className="customer-portal__state-card" data-tone={tone} role={tone === 'danger' ? 'alert' : 'status'}>
      <span className="customer-portal__state-icon" aria-hidden="true">
        {tone === 'danger' ? <ShieldAlert size={22} /> : <AlertTriangle size={22} />}
      </span>
      <h1>{title}</h1>
      <p>{message}</p>
      <div className="customer-portal__state-actions">
        {action}
        <a href="#environment" className="customer-portal__home-link">{t('goHomeLink')}</a>
      </div>
    </section>
  </div>;
}
