import { useEffect, useMemo, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { initialPreloadProgress, preloadFieldEventImages, type PreloadProgress } from '../lib/field-image-preload.ts';
import type { FieldImageScope } from '../lib/field-image-bytes.ts';

type View = { scope: FieldImageScope; progress?: PreloadProgress; message?: string; running: boolean };

export function useFieldImagePreload({ client, teamId, eventId, userId }: FieldImageScope, enabled: boolean) {
  const scope = useMemo(() => ({ client, teamId, eventId, userId }), [client, teamId, eventId, userId]);
  const request = useRef<AbortController>(undefined);
  const [snapshot, setSnapshot] = useState<View>();
  useEffect(() => {
    setSnapshot(undefined);
    return () => { request.current?.abort(); request.current = undefined; };
  }, [scope, enabled]);

  const current = enabled && snapshot?.scope === scope ? snapshot : undefined;
  function start() {
    if (!enabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setSnapshot({ scope, running: true, progress: initialPreloadProgress });
    void preloadFieldEventImages(scope, controller.signal, progress => {
      if (!controller.signal.aborted) setSnapshot({ scope, progress, running: true });
    }).then(progress => {
      if (!controller.signal.aborted) setSnapshot({ scope, progress, running: false });
    }).catch(error => {
      if (!controller.signal.aborted) setSnapshot({ scope, running: false, message: error instanceof Error ? error.message : '图片预载中断，请重试。' });
    }).finally(() => {
      if (request.current === controller) request.current = undefined;
    });
  }
  function stop() {
    request.current?.abort();
    request.current = undefined;
    setSnapshot({ scope, running: false, message: '已停止预载。再次开始时会复用已保存的图片。' });
  }
  return { current, start, stop };
}

export function FieldImagePreload({ current, start, stop }: ReturnType<typeof useFieldImagePreload>) {
  const p = current?.progress;
  return <section className="field-image-preload" aria-label="活动图片预载">
    <button type="button" className="secondary" onClick={current?.running ? stop : start}>
      <Download size={17} aria-hidden="true" />{current?.running ? '停止预载' : '预载本次活动所有图片'}
    </button>
    {p?.phase === 'load' && <progress aria-label="活动图片预载进度" value={p.processed} max={Math.max(1, p.total)} />}
    <small role="status">{current?.message ?? (p?.phase === 'collect' ? `正在查找活动图片，已找到 ${p.total} 张…`
      : p?.phase === 'load' ? `已处理 ${p.processed} / ${p.total} 张`
      : p?.phase === 'done' ? (p.total ? [`共 ${p.total} 张，已缓存 ${p.retained} 张`,
        p.inline && `${p.inline} 张内嵌图无需下载`, p.notStored && `${p.notStored} 张受缓存容量或图片来源限制未留存`,
        p.failed && `${p.failed} 张读取失败，可再次预载`].filter(Boolean).join('，') + '。' : '本次活动暂无可预载的图片。')
      : '按设备可用空间预载。退出设置后仍会继续。')}</small>
  </section>;
}
