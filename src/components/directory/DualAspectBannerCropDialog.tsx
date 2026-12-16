import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { AlertTriangle, Loader2, Monitor, Move, RefreshCw, RotateCcw, Smartphone } from 'lucide-react';
import {
  clampNormCrop,
  createDefaultDualBannerCrop,
  createDefaultNormCrop,
  cropToCssImageTransform,
  LANDSCAPE_ASPECT,
  moveNormCrop,
  PORTRAIT_ASPECT,
  scaleNormCropCentered,
  type DualAspectBannerCrop,
  type ImageAspectSize,
  type NormCropRect,
} from '../../lib/dual-aspect-crop.ts';
import { renderBannerMasterFile, type DecodedEventBannerSource } from '../../lib/event-banner.ts';
import {
  Button,
  Dialog,
  DialogCompactHeader,
  DialogContent,
  DialogDescription,
  DialogScrollBody,
  DialogStickyFooter,
  DialogTitle,
} from '../../ui/index.ts';
import './dual-aspect-banner.css';

type CropMode = 'landscape' | 'portrait';
type ImageLoadState = 'loading' | 'ready' | 'error';

const ASPECTS: Record<CropMode, number> = {
  landscape: LANDSCAPE_ASPECT,
  portrait: PORTRAIT_ASPECT,
};
const KEY_STEP = 0.01;
const KEY_STEP_FAST = 0.05;
const KEY_ZOOM = 1.05;

interface DragState {
  pointerId: number;
  x: number;
  y: number;
  width: number;
  height: number;
  start: NormCropRect;
  mode: CropMode;
}

const pct = (value: number) => `${(value * 100).toFixed(3)}%`;
const rectBoxStyle = (rect: NormCropRect): CSSProperties => ({
  left: pct(rect.x),
  top: pct(rect.y),
  width: pct(rect.width),
  height: pct(rect.height),
});

function projectedImgStyle(rect: NormCropRect): CSSProperties {
  const t = cropToCssImageTransform(rect);
  return { width: t.widthPct, height: t.heightPct, left: t.leftPct, top: t.topPct };
}

function clampDualCrop(size: ImageAspectSize, raw: DualAspectBannerCrop | null | undefined): DualAspectBannerCrop {
  return raw
    ? {
        landscape: clampNormCrop(size, raw.landscape, LANDSCAPE_ASPECT),
        portrait: clampNormCrop(size, raw.portrait, PORTRAIT_ASPECT),
      }
    : createDefaultDualBannerCrop(size);
}

export interface DualAspectBannerCropDialogProps {
  open: boolean;
  /** Newly picked local file source (encoded into a single master file on confirm). */
  source?: DecodedEventBannerSource | null | undefined;
  /** Already-uploaded banner URL for re-cropping without re-uploading. */
  existingUrl?: string | null | undefined;
  /** Stable identifier (e.g. bannerPath) so signed-URL refreshes preserve in-progress edits. */
  bannerKey?: string | null | undefined;
  initialCrop?: DualAspectBannerCrop | null | undefined;
  previewTitle?: string | undefined;
  title?: string | undefined;
  confirmLabel?: string | undefined;
  onOpenChange: (open: boolean) => void;
  onConfirmNew?: ((result: { file: File; crop: DualAspectBannerCrop }) => void) | undefined;
  onConfirmRecrop?: ((crop: DualAspectBannerCrop) => void) | undefined;
}

function DualCropSession({
  imageUrl,
  source,
  initialCrop,
  previewTitle,
  title,
  confirmLabel,
  onBusyChange,
  onConfirmNew,
  onConfirmRecrop,
  onCancel,
}: {
  imageUrl: string;
  source?: DecodedEventBannerSource | null | undefined;
  initialCrop?: DualAspectBannerCrop | null | undefined;
  previewTitle: string;
  title: string;
  confirmLabel: string;
  onBusyChange: (busy: boolean) => void;
  onConfirmNew?: ((result: { file: File; crop: DualAspectBannerCrop }) => void) | undefined;
  onConfirmRecrop?: ((crop: DualAspectBannerCrop) => void) | undefined;
  onCancel: () => void;
}) {
  const hintId = useId();
  const sourceSize: ImageAspectSize | null = source ? { width: source.width, height: source.height } : null;
  const [size, setSize] = useState<ImageAspectSize | null>(sourceSize);
  const [loadState, setLoadState] = useState<ImageLoadState>(sourceSize ? 'ready' : 'loading');
  const [retryCount, setRetryCount] = useState(0);
  const [mode, setMode] = useState<CropMode>('landscape');
  const [crop, setCrop] = useState<DualAspectBannerCrop | null>(() =>
    sourceSize ? clampDualCrop(sourceSize, initialCrop) : null,
  );
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const imgRef = useRef<HTMLImageElement | null>(null);
  const initialCropRef = useRef(initialCrop);
  const initializedRef = useRef(Boolean(sourceSize));
  const latest = useRef({ crop, size });
  latest.current = { crop, size };
  const dragRef = useRef<DragState | null>(null);
  const pendingRef = useRef<{ x: number; y: number } | null>(null);
  const frameRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => {
    if (frameRef.current) window.cancelAnimationFrame(frameRef.current);
    abortRef.current?.abort();
  }, []);

  const handleNaturalDimensions = useCallback((nw: number, nh: number) => {
    if (nw <= 0 || nh <= 0) return;
    const realSize: ImageAspectSize = { width: nw, height: nh };
    setLoadState('ready');
    setSize(prev => (prev && prev.width === nw && prev.height === nh ? prev : realSize));
    if (!initializedRef.current) {
      initializedRef.current = true;
      setCrop(clampDualCrop(realSize, initialCropRef.current));
    }
  }, []);

  const hasSource = Boolean(source);
  const lastUrlRef = useRef(imageUrl);

  // Auto-recover from a transient load error if a fresh signed URL arrives for the same banner.
  useEffect(() => {
    if (lastUrlRef.current === imageUrl) return;
    lastUrlRef.current = imageUrl;
    if (!hasSource && loadState === 'error') {
      setLoadState('loading');
    }
  }, [hasSource, imageUrl, loadState]);

  // Catch already-cached images where load completes synchronously before React attaches onLoad.
  useEffect(() => {
    if (hasSource || loadState !== 'loading') return;
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      handleNaturalDimensions(img.naturalWidth, img.naturalHeight);
    }
  }, [hasSource, loadState, imageUrl, retryCount, handleNaturalDimensions]);

  const ready = loadState === 'ready' && size !== null && crop !== null;
  const controlsLocked = busy || !ready;
  const aspect = ASPECTS[mode];
  const siblingMode: CropMode = mode === 'landscape' ? 'portrait' : 'landscape';
  const activeRect = crop ? crop[mode] : null;
  const siblingRect = crop ? crop[siblingMode] : null;
  const fullWidth = size ? Math.max(createDefaultNormCrop(size, aspect, 1).width, 1e-6) : 1;
  const scalePct = activeRect ? Math.round(Math.min(1, activeRect.width / fullWidth) * 100) : 100;

  function commitRect(target: CropMode, next: NormCropRect) {
    setCrop(prev => (prev ? { ...prev, [target]: next } : prev));
  }

  function flush() {
    frameRef.current = 0;
    const drag = dragRef.current;
    const point = pendingRef.current;
    const currentSize = latest.current.size;
    if (!drag || !point || !currentSize) return;
    const dx = (point.x - drag.x) / drag.width;
    const dy = (point.y - drag.y) / drag.height;
    commitRect(drag.mode, moveNormCrop(currentSize, drag.start, dx, dy, ASPECTS[drag.mode]));
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (controlsLocked || !activeRect || dragRef.current) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      width: box.width,
      height: box.height,
      start: activeRect,
      mode,
    };
    pendingRef.current = null;
    setDragging(true);
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (event.pointerType === 'mouse' && (event.buttons & 1) === 0) {
      endDrag(event);
      return;
    }
    pendingRef.current = { x: event.clientX, y: event.clientY };
    if (!frameRef.current) frameRef.current = window.requestAnimationFrame(flush);
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (frameRef.current) window.cancelAnimationFrame(frameRef.current);
    flush();
    dragRef.current = null;
    pendingRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setDragging(false);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (controlsLocked || !size || !activeRect) return;
    const step = event.shiftKey ? KEY_STEP_FAST : KEY_STEP;
    const moves: Partial<Record<string, [number, number]>> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const delta = moves[event.key];
    if (delta) {
      event.preventDefault();
      commitRect(mode, moveNormCrop(size, activeRect, delta[0], delta[1], aspect));
    } else if (['+', '=', '-', '_'].includes(event.key)) {
      event.preventDefault();
      const factor = event.key === '-' || event.key === '_' ? 1 / KEY_ZOOM : KEY_ZOOM;
      commitRect(mode, scaleNormCropCentered(size, activeRect, factor, aspect));
    }
  }

  function onZoom(event: ChangeEvent<HTMLInputElement>) {
    if (!size || !activeRect) return;
    const target = Number(event.target.value) / 100;
    const currentScale = activeRect.width / fullWidth;
    if (!Number.isFinite(target) || currentScale <= 0) return;
    commitRect(mode, scaleNormCropCentered(size, activeRect, target / currentScale, aspect));
  }

  function resetAll() {
    if (!size) return;
    setCrop(createDefaultDualBannerCrop(size));
    setError('');
  }

  function retryLoad() {
    setError('');
    setLoadState('loading');
    setRetryCount(value => value + 1);
  }

  async function handleConfirm() {
    if (controlsLocked || !crop) return;
    setError('');
    if (!source) {
      onConfirmRecrop?.(crop);
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    onBusyChange(true);
    try {
      const file = await renderBannerMasterFile(source, controller.signal);
      if (controller.signal.aborted) return;
      onConfirmNew?.({ file, crop });
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : '横幅处理失败，请重试。');
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setBusy(false);
      onBusyChange(false);
    }
  }

  return (
    <>
      <DialogCompactHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>上传单张原图，分别为桌面 16:9 卡片与手机 9:16 列表选定构图；后续可随时无损重调。</DialogDescription>
      </DialogCompactHeader>

      <DialogScrollBody className="dual-crop-scroll">
        <div className="dual-crop-panel">
          <div className="dual-crop-toolbar">
            <div className="dual-crop-mode-tabs" role="group" aria-label="切换裁切比例">
              <button type="button" className="dual-crop-mode-btn" aria-pressed={mode === 'landscape'}
                disabled={controlsLocked} onClick={() => setMode('landscape')}>
                <Monitor size={14} aria-hidden="true" />
                <span>16:9 桌面卡片</span>
              </button>
              <button type="button" className="dual-crop-mode-btn" aria-pressed={mode === 'portrait'}
                disabled={controlsLocked} onClick={() => setMode('portrait')}>
                <Smartphone size={14} aria-hidden="true" />
                <span>9:16 手机列表</span>
              </button>
            </div>
            <Button variant="ghost" size="sm" scene="crisp" disabled={controlsLocked} onClick={resetAll}>
              <RotateCcw size={13} aria-hidden="true" />重置双选区
            </Button>
          </div>

          <div className="dual-crop-body">
            <div className="dual-crop-stage-wrap">
              <div className="dual-crop-stage-box">
                {loadState === 'error' ? (
                  <div className="dual-crop-stage-status" role="alert">
                    <AlertTriangle size={18} aria-hidden="true" />
                    <p>横幅原图暂时无法加载，请检查网络或重试后再保存裁切。</p>
                    <Button variant="secondary" size="sm" scene="crisp" onClick={retryLoad}>
                      <RefreshCw size={13} aria-hidden="true" />重新加载图片
                    </Button>
                  </div>
                ) : (
                  <div
                    className="dual-crop-stage"
                    role="application"
                    tabIndex={ready ? 0 : -1}
                    aria-label={mode === 'landscape' ? '拖动或按方向键调整 16:9 裁切选区' : '拖动或按方向键调整 9:16 裁切选区'}
                    aria-describedby={hintId}
                    data-dragging={dragging ? 'true' : 'false'}
                    data-ready={ready ? 'true' : 'false'}
                    onPointerDown={onPointerDown}
                    onPointerMove={onPointerMove}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                    onKeyDown={onKeyDown}
                  >
                    <img
                      key={retryCount}
                      ref={imgRef}
                      className="dual-crop-source-img"
                      src={imageUrl}
                      alt=""
                      draggable={false}
                      onLoad={ev => handleNaturalDimensions(ev.currentTarget.naturalWidth, ev.currentTarget.naturalHeight)}
                      onError={() => {
                        if (!initializedRef.current) setLoadState('error');
                      }}
                    />
                    {!ready && (
                      <div className="dual-crop-stage-loading" role="status">
                        <Loader2 size={18} className="animate-spin" aria-hidden="true" />
                        <span>正在读取原图尺寸…</span>
                      </div>
                    )}
                    {ready && activeRect && siblingRect && (
                      <>
                        <div className="dual-crop-scrim" aria-hidden="true">
                          <div className="dual-crop-cutout" style={rectBoxStyle(activeRect)} />
                        </div>
                        <div className="dual-crop-ghost" style={rectBoxStyle(siblingRect)} aria-hidden="true" />
                        <div className="dual-crop-active-rect" style={rectBoxStyle(activeRect)} aria-hidden="true">
                          <span className="dual-crop-active-tag">
                            <Move size={10} aria-hidden="true" />
                            {mode === 'landscape' ? '16:9' : '9:16'}
                          </span>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>

              <div className="dual-crop-controls">
                <label className="dual-crop-zoom-label">
                  <span>选区范围</span>
                  <input type="range" min={20} max={100} step={1} value={scalePct} disabled={controlsLocked} onChange={onZoom} />
                  <span className="ui-num">{scalePct}%</span>
                </label>
              </div>
              <p id={hintId} className="dual-crop-hint">
                拖动选区或使用方向键、+/- 调整；虚线框为另一比例的参考范围。
              </p>
            </div>

            <div className="dual-crop-previews">
              <div className="dual-crop-preview-card" data-active={mode === 'landscape' ? 'true' : 'false'}>
                <div className="dual-crop-preview-head">
                  <span>16:9 桌面卡片</span>
                  <span className="ui-num">16:9</span>
                </div>
                <div className="dual-crop-preview-frame" data-aspect="landscape">
                  {ready && crop && (
                    <img className="dual-crop-projected-img" src={imageUrl} alt="" draggable={false}
                      style={projectedImgStyle(crop.landscape)} />
                  )}
                </div>
              </div>

              <div className="dual-crop-preview-card" data-active={mode === 'portrait' ? 'true' : 'false'}>
                <div className="dual-crop-preview-head">
                  <span>9:16 手机列表</span>
                  <span className="ui-num">9:16</span>
                </div>
                <div className="dual-crop-preview-row">
                  <div className="dual-crop-preview-frame" data-aspect="portrait">
                    {ready && crop && (
                      <img className="dual-crop-projected-img" src={imageUrl} alt="" draggable={false}
                        style={projectedImgStyle(crop.portrait)} />
                    )}
                  </div>
                  <div className="dual-crop-preview-meta">
                    <strong>{previewTitle || '活动标题'}</strong>
                    <span>同一原图双比例展示</span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {error && <p className="dual-crop-error" role="alert">{error}</p>}
        </div>
      </DialogScrollBody>

      <DialogStickyFooter className="dual-crop-footer">
        <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={onCancel}>取消</Button>
        <Button variant="primary" size="sm" scene="crisp" disabled={controlsLocked} onClick={() => void handleConfirm()}>
          {busy && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
          {busy ? '正在处理…' : confirmLabel}
        </Button>
      </DialogStickyFooter>
    </>
  );
}

export default function DualAspectBannerCropDialog({
  open,
  source,
  existingUrl,
  bannerKey,
  initialCrop,
  previewTitle = '',
  title = '双比例横幅裁切（16:9 ＋ 9:16）',
  confirmLabel = '确认双比例裁切',
  onOpenChange,
  onConfirmNew,
  onConfirmRecrop,
}: DualAspectBannerCropDialogProps) {
  const [exporting, setExporting] = useState(false);
  const imageUrl = source?.url ?? existingUrl ?? '';
  const sessionKey = source ? `new:${source.url}` : `recrop:${bannerKey ?? 'existing'}`;
  const handleOpenChange = (next: boolean) => {
    if (!next && exporting) return;
    onOpenChange(next);
  };
  return (
    <Dialog open={open && Boolean(imageUrl)} onOpenChange={handleOpenChange} disablePointerDismissal>
      <DialogContent size="lg" scene="crisp" scrollable showClose={!exporting} closeLabel="取消裁切" className="dual-crop-dialog">
        {imageUrl && (
          <DualCropSession
            key={sessionKey}
            imageUrl={imageUrl}
            source={source}
            initialCrop={initialCrop}
            previewTitle={previewTitle}
            title={title}
            confirmLabel={confirmLabel}
            onBusyChange={setExporting}
            onConfirmNew={result => { onConfirmNew?.(result); onOpenChange(false); }}
            onConfirmRecrop={nextCrop => { onConfirmRecrop?.(nextCrop); onOpenChange(false); }}
            onCancel={() => handleOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
