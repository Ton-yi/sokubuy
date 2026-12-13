import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { CheckCircle2, Download, HardDrive, Square } from 'lucide-react';
import { initialPreloadProgress, preloadFieldEventImages, type PreloadProgress } from '../lib/field-image-preload.ts';
import type { FieldImageScope } from '../lib/field-image-bytes.ts';
import { readFieldImageCacheSummary, type FieldImageCacheSummary } from '../lib/field-image-byte-store.ts';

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
      setSnapshot({ scope, running: false, message: error instanceof Error ? error.message : '图片预载中断，请重试。' });
      refreshSummary();
    }).finally(() => {
      if (request.current === controller) request.current = undefined;
    });
  }
  function stop() {
    request.current?.abort();
    request.current = undefined;
    setSnapshot({ scope, running: false, message: '已停止预载。再次开始时会复用已保存的图片。' });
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

function doneText(p: PreloadProgress) {
  if (!p.total) {
    return p.partialDiscovery
      ? '部分图片来源读取失败，暂未发现可预载图片，请稍后重试。'
      : '本次活动暂无可预载的图片。';
  }
  const parts = [
    p.partialDiscovery ? '部分图片来源读取失败，已先预载可用图片，稍后可重试' : '',
    `共 ${p.total} 张，已缓存 ${p.retained} 张${p.retained ? '（离线可用）' : ''}`,
    p.inline && `${p.inline} 张内嵌图无需下载`,
    p.notStored && `${p.notStored} 张受缓存容量或图片来源限制未留存`,
    p.failed && `${p.failed} 张读取失败，可再次预载`,
  ].filter(Boolean);
  return parts.join('，') + '。';
}

export function FieldImagePreload({ current, summary, start, stop, refreshSummary }: ReturnType<typeof useFieldImagePreload>) {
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

  const action = running ? '停止预载'
    : complete ? '更新活动图片预载'
    : (manifestReady !== undefined || hasCachedBytes) ? '重新检查并补齐预载'
    : '预载本次活动所有图片';
  const readiness = manifest !== undefined && manifestReady !== undefined
    ? (manifestReady > 0
      ? `本机已就绪 ${manifestReady} / ${manifest} 张（离线可用）`
      : `本机已就绪 0 / ${manifest} 张（待预载）`)
    : hasCachedBytes ? `本机已缓存 ${summary.count} 张（离线可用）` : undefined;
  const status = current?.message ?? (p?.phase === 'collect' ? `正在查找活动图片，已找到 ${p.total} 张…`
    : p?.phase === 'load' ? `已处理 ${p.processed} / ${p.total} 张 · 本机已缓存 ${p.retained} 张`
    : p?.phase === 'done' ? doneText(p)
    : complete ? '活动图片已全部留存在本机，离线时可直接查看。'
    : (manifestReady !== undefined || hasCachedBytes) ? '可补齐尚未留存的图片。退出设置后仍会继续。'
    : '按设备可用空间预载。退出设置后仍会继续。');

  return <section className="field-image-preload" aria-label="活动图片预载">
    {showReadiness && readiness && <div style={readinessRow}>
      <ReadinessIcon size={16} aria-hidden="true" style={{ flex: 'none', color: complete ? 'var(--ui-accent)' : 'var(--ui-ink-secondary)' }} />
      <span style={readinessText}>{readiness}</span>
      {summary && summary.bytes > 0 && <span style={sizeBadge}>{formatCacheSize(summary.bytes)}</span>}
    </div>}
    <button type="button" className="secondary" onClick={running ? stop : start}>
      <ActionIcon size={17} aria-hidden="true" />{action}
    </button>
    {running && p?.phase === 'load' && <progress aria-label="活动图片预载进度" value={p.processed} max={Math.max(1, p.total)} />}
    <small role="status" style={numeric}>{status}</small>
  </section>;
}
