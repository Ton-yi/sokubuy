import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { CheckCircle2, Download, HardDrive, Square } from 'lucide-react';
import { initialPreloadProgress, preloadFieldEventImages, type PreloadProgress } from '../lib/field-image-preload.ts';
import type { FieldImageScope } from '../lib/field-image-bytes.ts';
import { readFieldImageCacheSummary, type FieldImageCacheSummary } from '../lib/field-image-byte-store.ts';
import { getLocale } from '../i18n/index.ts';
import { getFieldDeepTranslator, useFieldDeepMessages } from '../i18n/field-deep.ts';

type View = { scope: FieldImageScope; progress?: PreloadProgress; message?: string; running: boolean };
type StoredSummary = { scope: FieldImageScope; summary: FieldImageCacheSummary };

export function useFieldImagePreload({ client, teamId, eventId, userId }: FieldImageScope, enabled: boolean) {
  const scope = useMemo(() => ({ client, teamId, eventId, userId }), [client, teamId, eventId, userId]);
  const request = useRef<AbortController>(undefined);
  // Every summary read takes a new token; scope changes and unmount also bump it,
  // so only the latest read for the current scope may write state.
  const summaryToken = useRef(0);
  const [snapshot, setSnapshot] = useState<View>();
  const [stored, setStored] = useState<StoredSummary>();

  const refreshSummary = useCallback(() => {
    if (!enabled) return;
    const token = ++summaryToken.current;
    void readFieldImageCacheSummary(scope).then(summary => {
      if (summaryToken.current === token) setStored({ scope, summary });
    }).catch(() => { /* Keep the last known summary; the byte store already degrades to empty. */ });
  }, [scope, enabled]);

  useEffect(() => {
    setSnapshot(undefined);
    refreshSummary();
    return () => {
      summaryToken.current++;
      request.current?.abort();
      request.current = undefined;
    };
  }, [scope, enabled, refreshSummary]);

  const current = enabled && snapshot?.scope === scope ? snapshot : undefined;
  const summary = enabled && stored?.scope === scope ? stored.summary : undefined;

  function start() {
    if (!enabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setSnapshot({ scope, running: true, progress: initialPreloadProgress });
    void preloadFieldEventImages(scope, controller.signal, progress => {
      if (!controller.signal.aborted) setSnapshot({ scope, progress, running: true });
    }).then(progress => {
      if (controller.signal.aborted) return;
      setSnapshot({ scope, progress, running: false });
      refreshSummary();
    }).catch(error => {
      if (controller.signal.aborted) return;
      setSnapshot({ scope, running: false, message: error instanceof Error ? error.message : getFieldDeepTranslator(getLocale())('preloadInterruptedError') });
      refreshSummary();
    }).finally(() => {
      if (request.current === controller) request.current = undefined;
    });
  }
  function stop() {
    request.current?.abort();
    request.current = undefined;
    setSnapshot({ scope, running: false, message: getFieldDeepTranslator(getLocale())('preloadStoppedMsg') });
    refreshSummary();
  }
  return { current, summary, start, stop, refreshSummary };
}

const KiB = 1024;
const MiB = 1024 * KiB;
function formatCacheSize(bytes: number) {
  if (bytes >= MiB) return `${(bytes / MiB).toFixed(1)} MB`;
  if (bytes >= KiB) return `${Math.round(bytes / KiB)} KB`;
  return `${bytes} B`;
}

const numeric: CSSProperties = { fontVariantNumeric: 'tabular-nums' };
const readinessRow: CSSProperties = {
  ...numeric,
  display: 'flex', alignItems: 'center', gap: 8, minWidth: 0,
  fontSize: 13, fontWeight: 600, lineHeight: 1.4, color: 'var(--ui-ink)',
};
const readinessText: CSSProperties = { flex: '1 1 auto', minWidth: 0, overflowWrap: 'anywhere' };
const sizeBadge: CSSProperties = {
  ...numeric,
  flex: 'none', padding: '2px 8px', borderRadius: 999,
  border: '1px solid var(--ui-border-hairline)', background: 'var(--ui-surface-high)',
  color: 'var(--ui-ink-secondary)', fontSize: 12, fontWeight: 500, lineHeight: 1.4,
};

function doneText(p: PreloadProgress, t: ReturnType<typeof getFieldDeepTranslator>) {
  if (!p.total) {
    return p.partialDiscovery ? t('preloadPartialEmptyMsg') : t('preloadNoImagesMsg');
  }
  const parts = [
    p.partialDiscovery ? t('preloadPartialDiscoveryPart') : '',
    t('preloadSummaryPart', { total: p.total, retained: p.retained, offlineSuffix: p.retained ? t('preloadOfflineSuffix') : '' }),
    p.inline && t('preloadInlinePart', { count: p.inline }),
    p.notStored && t('preloadNotStoredPart', { count: p.notStored }),
    p.failed && t('preloadFailedPart', { count: p.failed }),
  ].filter(Boolean);
  return parts.join(t('preloadDoneJoin')) + t('preloadDoneEnd');
}

export function FieldImagePreload({ current, summary, start, stop, refreshSummary }: ReturnType<typeof useFieldImagePreload>) {
  const { locale, t } = useFieldDeepMessages();
  // Re-read durable readiness each time the panel opens.
  useEffect(() => { refreshSummary(); }, [refreshSummary]);

  const p = current?.progress;
  const running = current?.running ?? false;
  const manifest = summary?.manifestTotal !== undefined && summary.manifestTotal > 0 ? summary.manifestTotal : undefined;
  const manifestReady = manifest !== undefined && summary?.manifestReadyCount !== undefined
    ? Math.min(summary.manifestReadyCount, manifest)
    : undefined;
  const hasCachedBytes = summary !== undefined && summary.count > 0;
  const showReadiness = !running && (manifestReady !== undefined || hasCachedBytes);
  const complete = manifest !== undefined && manifestReady !== undefined && manifestReady >= manifest;
  const ReadinessIcon = complete ? CheckCircle2 : HardDrive;
  const ActionIcon = running ? Square : Download;

  const action = running ? t('preloadStopBtn')
    : complete ? t('preloadUpdateBtn')
    : (manifestReady !== undefined || hasCachedBytes) ? t('preloadResumeBtn')
    : t('preloadStartBtn');
  const readiness = manifest !== undefined && manifestReady !== undefined
    ? (manifestReady > 0
      ? (locale === 'zh-CN' ? `本机已就绪 ${manifestReady} / ${manifest} 张（离线可用）` : t('preloadReadyOnline', { ready: manifestReady, total: manifest }))
      : t('preloadReadyPending', { total: manifest }))
    : hasCachedBytes
      ? (locale === 'zh-CN' ? `本机已缓存 ${summary.count} 张（离线可用）` : t('preloadCachedCount', { count: summary.count }))
      : undefined;
  const status = current?.message ?? (p?.phase === 'collect' ? t('preloadCollecting', { total: p.total })
    : p?.phase === 'load' ? t('preloadLoading', { processed: p.processed, total: p.total, retained: p.retained })
    : p?.phase === 'done' ? doneText(p, t)
    : complete ? t('preloadAllReadyHint')
    : (manifestReady !== undefined || hasCachedBytes) ? t('preloadResumeHint')
    : t('preloadDefaultHint'));

  return <section className="field-image-preload" aria-label={t('preloadSectionAria')}>
    {showReadiness && readiness && <div style={readinessRow}>
      <ReadinessIcon size={16} aria-hidden="true" style={{ flex: 'none', color: complete ? 'var(--ui-accent)' : 'var(--ui-ink-secondary)' }} />
      <span style={readinessText}>{readiness}</span>
      {summary && summary.bytes > 0 && <span style={sizeBadge}>{formatCacheSize(summary.bytes)}</span>}
    </div>}
    <button type="button" className="secondary" onClick={running ? stop : start}>
      <ActionIcon size={17} aria-hidden="true" />{action}
    </button>
    {running && p?.phase === 'load' && <progress aria-label={t('preloadProgressAria')} value={p.processed} max={Math.max(1, p.total)} />}
    <small role="status" style={numeric}>{status}</small>
  </section>;
}
