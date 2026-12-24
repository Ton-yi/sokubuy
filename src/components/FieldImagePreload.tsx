import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, Download, Images, Map as MapIcon, RefreshCw, Shield, ShieldCheck, Square } from 'lucide-react';
import {
  initialPreloadProgress,
  preloadFieldOfflineBundle,
  readFieldOfflinePrepReadiness,
  type FieldOfflinePrepReadiness,
  type FieldOfflinePrepScope,
  type PreloadProgress,
} from '../lib/field-image-preload.ts';
import type { EventMapRow } from '../lib/event-maps.ts';
import { readFieldImageCacheSummary, type FieldImageCacheSummary } from '../lib/field-image-byte-store.ts';
import { getLocale } from '../i18n/index.ts';
import { getFieldDeepTranslator, useFieldDeepMessages } from '../i18n/field-deep.ts';
import './field-offline-resilience.css';

type HookScope = Omit<FieldOfflinePrepScope, 'projectRef'> & {
  projectRef?: string;
  maps?: readonly EventMapRow[];
  eventDay?: string | null;
};

type View = { scopeKey: string; progress?: PreloadProgress; message?: string; running: boolean };
type StoredReadiness = { scopeKey: string; summary: FieldImageCacheSummary; readiness: FieldOfflinePrepReadiness };

export function useFieldImagePreload(
  { client, projectRef = 'local', teamId, eventId, userId, maps, eventDay }: HookScope,
  enabled: boolean,
) {
  const scopeKey = JSON.stringify([projectRef, userId, teamId, eventId]);
  const mapsRef = useRef<readonly EventMapRow[]>(maps ?? []);
  mapsRef.current = maps ?? [];
  const eventDayRef = useRef<string | null | undefined>(eventDay);
  eventDayRef.current = eventDay;
  const scope = useMemo(
    () => ({ client, projectRef, teamId, eventId, userId }),
    [client, projectRef, teamId, eventId, userId],
  );
  const request = useRef<AbortController>(undefined);
  const summaryToken = useRef(0);
  const [snapshot, setSnapshot] = useState<View>();
  const [stored, setStored] = useState<StoredReadiness>();

  const refreshSummary = useCallback(() => {
    if (!enabled) return;
    const token = ++summaryToken.current;
    void Promise.all([
      readFieldImageCacheSummary(scope),
      readFieldOfflinePrepReadiness(scope, mapsRef.current),
    ]).then(([summary, readiness]) => {
      if (summaryToken.current === token) setStored({ scopeKey, summary, readiness });
    }).catch(() => { /* Keep the last known summary; the byte store already degrades to empty. */ });
  }, [scope, scopeKey, enabled]);

  useEffect(() => {
    setSnapshot(undefined);
    refreshSummary();
    return () => {
      summaryToken.current++;
      request.current?.abort();
      request.current = undefined;
    };
  }, [scopeKey, enabled, refreshSummary]);

  const mapIdsSignature = maps?.map(m => `${m.id}:${m.template_version_id ?? ''}`).join(',') ?? '';
  useEffect(() => {
    if (enabled && mapIdsSignature) refreshSummary();
  }, [enabled, mapIdsSignature, refreshSummary]);

  const current = enabled && snapshot?.scopeKey === scopeKey ? snapshot : undefined;
  const summary = enabled && stored?.scopeKey === scopeKey ? stored.summary : undefined;
  const readiness = enabled && stored?.scopeKey === scopeKey ? stored.readiness : undefined;

  function start() {
    if (!enabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setSnapshot({ scopeKey, running: true, progress: { ...initialPreloadProgress, phase: 'maps', mapsTotal: mapsRef.current.length, mapsReady: 0 } });
    void preloadFieldOfflineBundle(
      { ...scope, maps: mapsRef.current, eventDay: eventDayRef.current },
      controller.signal,
      progress => {
        if (!controller.signal.aborted) setSnapshot({ scopeKey, progress, running: true });
      },
    ).then(progress => {
      if (controller.signal.aborted) return;
      setSnapshot({ scopeKey, progress, running: false });
      refreshSummary();
    }).catch(error => {
      if (controller.signal.aborted) return;
      setSnapshot({
        scopeKey,
        running: false,
        message: error instanceof Error ? error.message : getFieldDeepTranslator(getLocale())('preloadInterruptedError'),
      });
      refreshSummary();
    }).finally(() => {
      if (request.current === controller) request.current = undefined;
    });
  }

  function stop() {
    request.current?.abort();
    request.current = undefined;
    setSnapshot({ scopeKey, running: false, message: getFieldDeepTranslator(getLocale())('preloadStoppedMsg') });
    refreshSummary();
  }

  return { current, summary, readiness, start, stop, refreshSummary };
}

const KiB = 1024;
const MiB = 1024 * KiB;
function formatCacheSize(bytes: number) {
  if (bytes >= MiB) return `${(bytes / MiB).toFixed(1)} MB`;
  if (bytes >= KiB) return `${Math.round(bytes / KiB)} KB`;
  return `${bytes} B`;
}

type PrepState = 'ready' | 'active' | 'partial' | 'pending';

/** One checklist row: topic icon, label, and a status pill whose mark also reads without colour. */
function PrepRow({ state, icon, label, value, size }: {
  state: PrepState; icon: ReactNode; label: string; value: string; size?: string;
}) {
  return (
    <li className="field-offline-checklist__row" data-state={state}>
      <span className="field-offline-checklist__icon" aria-hidden="true">{icon}</span>
      <span className="field-offline-checklist__body">
        <span className="field-offline-checklist__label">{label}</span>
        <span className="field-offline-checklist__value">
          {size && <span className="field-offline-checklist__size">{size}</span>}
          <span className="field-offline-checklist__pill">
            {state === 'ready'
              ? <Check size={12} strokeWidth={3} aria-hidden="true" />
              : <i className="field-offline-checklist__dot" aria-hidden="true" />}
            <span>{value}</span>
          </span>
        </span>
      </span>
    </li>
  );
}

function doneText(p: PreloadProgress, t: ReturnType<typeof getFieldDeepTranslator>) {
  if (p.mapsTotal !== undefined && p.mapsTotal > 0 && !p.mapsFailed && !p.failed && !p.notStored && !p.partialDiscovery) {
    return t('preloadPrepDoneSummary', {
      mapsReady: p.mapsReady ?? 0,
      mapsTotal: p.mapsTotal,
      retained: p.retained,
      total: p.total,
    });
  }
  if (!p.total && !p.mapsFailed) {
    return p.partialDiscovery ? t('preloadPartialEmptyMsg') : t('preloadNoImagesMsg');
  }
  const parts = [
    p.mapsFailed && t('preloadPrepMapsFailedPart', { count: p.mapsFailed }),
    p.partialDiscovery ? t('preloadPartialDiscoveryPart') : '',
    p.total > 0 && t('preloadSummaryPart', { total: p.total, retained: p.retained, offlineSuffix: p.retained ? t('preloadOfflineSuffix') : '' }),
    p.inline && t('preloadInlinePart', { count: p.inline }),
    p.notStored && t('preloadNotStoredPart', { count: p.notStored }),
    p.failed && t('preloadFailedPart', { count: p.failed }),
  ].filter(Boolean);
  return parts.join(t('preloadDoneJoin')) + t('preloadDoneEnd');
}

export function FieldImagePreload({ current, summary, readiness, start, stop, refreshSummary }: ReturnType<typeof useFieldImagePreload>) {
  const { locale, t } = useFieldDeepMessages();
  // Re-read durable readiness each time the panel opens.
  useEffect(() => { refreshSummary?.(); }, [refreshSummary]);

  const p = current?.progress;
  const running = current?.running ?? false;
  const incomplete = p?.phase === 'done' && Boolean(p.failed || p.mapsFailed || p.partialDiscovery);
  const mapsRunFailed = p?.phase === 'done' && Boolean(p.mapsFailed);
  const manifest = summary?.manifestTotal !== undefined && summary.manifestTotal > 0 ? summary.manifestTotal : undefined;
  const manifestReady = manifest !== undefined && summary?.manifestReadyCount !== undefined
    ? Math.min(summary.manifestReadyCount, manifest)
    : undefined;
  const hasCachedBytes = summary !== undefined && summary.count > 0;
  const imagesComplete = manifest !== undefined && manifestReady !== undefined && manifestReady >= manifest;

  const mapsTotal = p?.mapsTotal ?? readiness?.mapsTotal ?? 0;
  const mapsReady = (running || mapsRunFailed) && p?.mapsReady !== undefined
    ? p.mapsReady
    : Math.max(p?.mapsReady ?? 0, readiness?.mapsReady ?? 0);
  const mapsComplete = mapsTotal > 0 && mapsReady >= mapsTotal && !mapsRunFailed;

  const snapshotReady = Boolean(p?.snapshotSaved || (readiness?.hasMapsSnapshot && readiness?.hasTaskSnapshot));
  const shellAssetsCached = Boolean(p?.appShellReady || readiness?.appShell?.shellCached);
  const swReady = readiness?.appShell
    ? (!readiness.appShell.swSupported || readiness.appShell.swControlled)
    : Boolean(p?.appShellReady);
  const shellReady = shellAssetsCached && swReady;
  const chunksReady = Boolean(p?.chunksWarmed || readiness?.appShell?.chunksWarmed);
  const reopenState: 'ready' | 'partial' | 'pending' =
    snapshotReady && shellReady && chunksReady && (mapsTotal === 0 || mapsComplete)
      ? 'ready'
      : (snapshotReady || mapsReady > 0 || hasCachedBytes || shellAssetsCached || chunksReady)
        ? 'partial'
        : 'pending';

  const allComplete = !incomplete && (mapsTotal === 0 || mapsComplete) && imagesComplete && reopenState === 'ready';
  const hasAnyProgress = mapsReady > 0 || manifestReady !== undefined || hasCachedBytes || snapshotReady;
  const ActionIcon = running ? Square : allComplete ? RefreshCw : Download;

  const warmingMaps = running && p?.phase === 'maps';
  // While images load, the pill follows live progress instead of the last stored summary.
  const loading = running && p?.phase === 'load' ? p : undefined;
  const mapsState: PrepState = mapsComplete ? 'ready' : warmingMaps ? 'active' : mapsReady > 0 ? 'partial' : 'pending';
  const imagesState: PrepState = loading
    ? 'active'
    : imagesComplete ? 'ready' : hasCachedBytes || manifestReady ? 'partial' : 'pending';
  const bar = warmingMaps && mapsTotal > 0
    ? { value: mapsReady, max: mapsTotal }
    : loading ? { value: loading.processed, max: Math.max(1, loading.total) } : undefined;

  const action = running
    ? t('preloadStopBtn')
    : allComplete
      ? t('preloadPrepUpdateBtn')
      : hasAnyProgress
        ? t('preloadPrepResumeBtn')
        : t('preloadPrepStartBtn');

  const imagesLabel = loading && loading.total > 0
    ? t('preloadImagesRowValue', { ready: loading.retained, total: loading.total })
    : manifest !== undefined && manifestReady !== undefined
      ? t('preloadImagesRowValue', { ready: manifestReady, total: manifest })
      : hasCachedBytes
        ? (locale === 'zh-CN' ? `已缓存 ${summary.count} 张（离线可用）` : t('preloadImagesRowCachedOnly', { count: summary.count }))
        : t('preloadImagesRowEmpty');

  const reopenLabel = reopenState === 'ready'
    ? t('preloadReopenReady')
    : reopenState === 'partial'
      ? t('preloadReopenPartial')
      : t('preloadReopenPending');

  const status = current?.message ?? (
    p?.phase === 'maps'
      ? (mapsTotal > 0
        ? t('preloadWarmingMaps', { ready: mapsReady, total: mapsTotal })
        : t('preloadWarmingMapsPreparing'))
      : p?.phase === 'collect'
        ? t('preloadCollecting', { total: p.total })
        : p?.phase === 'load'
          ? t('preloadLoading', { processed: p.processed, total: p.total, retained: p.retained })
          : p?.phase === 'done'
            ? doneText(p, t)
            : allComplete
              ? t('preloadAllReadyHint')
              : hasAnyProgress
                ? t('preloadResumeHint')
                : t('preloadDefaultHint')
  );

  return (
    <section className="field-image-preload" aria-label={t('preloadSectionAria')}>
      <div className="field-offline-prep" data-ready={(allComplete && !running) || undefined}>
        <ul className="field-offline-checklist" role="list">
          <PrepRow
            state={mapsState}
            icon={<MapIcon size={16} />}
            label={t('preloadMapsRowLabel')}
            value={t('preloadMapsRowValue', { ready: mapsReady, total: mapsTotal })}
          />
          <PrepRow
            state={imagesState}
            icon={<Images size={16} />}
            label={t('preloadImagesRowLabel')}
            value={imagesLabel}
            size={summary && summary.bytes > 0 ? formatCacheSize(summary.bytes) : undefined}
          />
          <PrepRow
            state={reopenState}
            icon={reopenState === 'ready' ? <ShieldCheck size={16} /> : <Shield size={16} />}
            label={t('preloadReopenRowLabel')}
            value={reopenLabel}
          />
        </ul>
        {/* Keyed by phase so the fill restarts instead of sliding backwards between maps and images. */}
        {bar && (
          <progress key={p?.phase} className="field-offline-prep__progress" aria-label={t('preloadProgressAria')} {...bar} />
        )}
      </div>

      <button
        type="button"
        className={`${running || allComplete ? 'secondary' : 'primary'} field-offline-prep__cta`}
        onClick={running ? stop : start}
      >
        <ActionIcon size={17} aria-hidden="true" /><span>{action}</span>
      </button>
      <small role="status" className="field-offline-prep__status" data-tone={incomplete ? 'warning' : undefined}>{status}</small>
    </section>
  );
}
