import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import {
  AVATAR_CROP_BUTTON_ZOOM_STEP,
  AVATAR_CROP_MAX_ZOOM,
  AVATAR_CROP_MIN_ZOOM,
  AVATAR_CROP_ZOOM_STEP,
  avatarCropImageStyle,
  clampAvatarCropState,
  computeWheelZoomMultiplier,
  createInitialAvatarCropState,
  panAvatarCrop,
  renderCroppedAvatarFile,
  zoomAvatarCropAtPoint,
  zoomAvatarCropCentered,
  type AvatarCropPoint,
  type AvatarCropState,
  type DecodedAvatarSource,
} from '../lib/avatar-crop.ts';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../ui/index.ts';
import './avatar-crop-dialog.css';

export type AvatarCropPanelProps = {
  source: DecodedAvatarSource;
  initialState?: AvatarCropState;
  onConfirm: (file: File, state: AvatarCropState) => void;
  onCancel: () => void;
  onBusyChange?: (busy: boolean) => void;
  showHeader?: boolean;
  confirmLabel?: string;
  cancelLabel?: string;
  title?: string;
  description?: string;
};

function isInitialCropState(state: AvatarCropState): boolean {
  return Math.abs(state.zoom - AVATAR_CROP_MIN_ZOOM) < 1e-4
    && Math.abs(state.offsetX) < 1e-4
    && Math.abs(state.offsetY) < 1e-4;
}

export function AvatarCropPanel({
  source,
  initialState,
  onConfirm,
  onCancel,
  onBusyChange,
  showHeader = true,
  confirmLabel = '确认裁切',
  cancelLabel = '取消',
  title = '裁切头像',
  description = '拖动图片调整位置，滚轮或双指缩放。最终输出 1:1 正方形头像。',
}: AvatarCropPanelProps) {
  const headingId = useId();
  const descriptionId = useId();
  const imageSize = useMemo(
    () => ({ width: source.width, height: source.height }),
    [source.width, source.height],
  );

  const [state, setState] = useState<AvatarCropState>(() =>
    initialState ? clampAvatarCropState(imageSize, initialState) : createInitialAvatarCropState());
  const [viewportSize, setViewportSize] = useState(0);
  const [interacting, setInteracting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const stageRef = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, AvatarCropPoint>());
  const gesture = useRef<{ lastSingle: AvatarCropPoint | null; lastDistance: number; lastMid: AvatarCropPoint | null }>({
    lastSingle: null,
    lastDistance: 0,
    lastMid: null,
  });
  const abortRef = useRef<AbortController | undefined>(undefined);
  const busyCallbackRef = useRef(onBusyChange);
  busyCallbackRef.current = onBusyChange;
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    setState(initialState ? clampAvatarCropState(imageSize, initialState) : createInitialAvatarCropState());
    setError('');
    setInteracting(false);
    pointers.current.clear();
    gesture.current = { lastSingle: null, lastDistance: 0, lastMid: null };
  }, [source.url, imageSize, initialState]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      busyCallbackRef.current?.(false);
    };
  }, []);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const syncSize = () => {
      const width = el.getBoundingClientRect().width || el.clientWidth;
      if (Number.isFinite(width) && width > 0) setViewportSize(width);
    };
    syncSize();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(entries => {
      for (const entry of entries) {
        const size = entry.contentRect.width;
        if (Number.isFinite(size) && size > 0) setViewportSize(size);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      const multiplier = computeWheelZoomMultiplier(event.deltaY, event.deltaMode, event.ctrlKey);
      if (multiplier === 1 || rect.width <= 0) return;
      setState(previous => zoomAvatarCropAtPoint(imageSize, previous, previous.zoom * multiplier, { x: px, y: py }, { x: px, y: py }, rect.width));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [imageSize]);

  const stageCoords = useCallback((event: ReactPointerEvent<HTMLDivElement>): AvatarCropPoint => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }, []);

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (busy || (event.pointerType === 'mouse' && event.button !== 0)) return;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* synthetic or unsupported capture */ }
    const point = stageCoords(event);
    pointers.current.set(event.pointerId, point);
    const active = [...pointers.current.values()];
    if (active.length >= 2) {
      const [a, b] = active;
      gesture.current.lastDistance = Math.hypot(a.x - b.x, a.y - b.y);
      gesture.current.lastMid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      gesture.current.lastSingle = null;
    } else {
      gesture.current.lastSingle = point;
      gesture.current.lastDistance = 0;
      gesture.current.lastMid = null;
    }
    setInteracting(true);
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (!pointers.current.has(event.pointerId)) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const point: AvatarCropPoint = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    pointers.current.set(event.pointerId, point);
    const active = [...pointers.current.values()];
    const vp = rect.width > 0 ? rect.width : viewportSize;
    if (active.length >= 2) {
      const [a, b] = active;
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      const mid: AvatarCropPoint = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const prevDistance = gesture.current.lastDistance;
      const prevMid = gesture.current.lastMid ?? mid;
      if (prevDistance > 0 && vp > 0) {
        const ratio = distance / prevDistance;
        setState(previous => zoomAvatarCropAtPoint(imageSize, previous, previous.zoom * ratio, prevMid, mid, vp));
      }
      gesture.current.lastDistance = distance;
      gesture.current.lastMid = mid;
      gesture.current.lastSingle = null;
    } else {
      const prev = gesture.current.lastSingle;
      if (prev && vp > 0) {
        const dx = point.x - prev.x;
        const dy = point.y - prev.y;
        if (dx !== 0 || dy !== 0) {
          setState(previous => panAvatarCrop(imageSize, previous, { x: dx, y: dy }, vp));
        }
      }
      gesture.current.lastSingle = point;
      gesture.current.lastDistance = 0;
      gesture.current.lastMid = null;
    }
  }

  function releasePointer(event: ReactPointerEvent<HTMLDivElement>) {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.delete(event.pointerId);
    try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* already released */ }
    const remaining = [...pointers.current.values()];
    if (remaining.length === 1) {
      gesture.current.lastSingle = remaining[0];
      gesture.current.lastDistance = 0;
      gesture.current.lastMid = null;
    } else if (remaining.length >= 2) {
      const [a, b] = remaining;
      gesture.current.lastDistance = Math.hypot(a.x - b.x, a.y - b.y);
      gesture.current.lastMid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      gesture.current.lastSingle = null;
    } else {
      gesture.current.lastSingle = null;
      gesture.current.lastDistance = 0;
      gesture.current.lastMid = null;
      setInteracting(false);
    }
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (busy) return;
    const rect = stageRef.current?.getBoundingClientRect();
    const vp = rect && rect.width > 0 ? rect.width : viewportSize;
    const step = event.shiftKey ? 24 : 8;
    let handled = true;
    switch (event.key) {
      case 'ArrowLeft':
        setState(previous => panAvatarCrop(imageSize, previous, { x: -step, y: 0 }, vp || 1));
        break;
      case 'ArrowRight':
        setState(previous => panAvatarCrop(imageSize, previous, { x: step, y: 0 }, vp || 1));
        break;
      case 'ArrowUp':
        setState(previous => panAvatarCrop(imageSize, previous, { x: 0, y: -step }, vp || 1));
        break;
      case 'ArrowDown':
        setState(previous => panAvatarCrop(imageSize, previous, { x: 0, y: step }, vp || 1));
        break;
      case '+':
      case '=':
        setState(previous => zoomAvatarCropCentered(imageSize, previous, previous.zoom + AVATAR_CROP_BUTTON_ZOOM_STEP));
        break;
      case '-':
      case '_':
        setState(previous => zoomAvatarCropCentered(imageSize, previous, previous.zoom - AVATAR_CROP_BUTTON_ZOOM_STEP));
        break;
      case '0':
        setState(createInitialAvatarCropState());
        break;
      default:
        handled = false;
    }
    if (handled) event.preventDefault();
  }

  function zoomByButton(delta: number) {
    setState(previous => zoomAvatarCropCentered(imageSize, previous, previous.zoom + delta));
  }

  function setZoom(nextZoom: number) {
    setState(previous => zoomAvatarCropCentered(imageSize, previous, nextZoom));
  }

  function resetCrop() {
    setState(createInitialAvatarCropState());
  }

  async function handleConfirm() {
    if (busy) return;
    setBusy(true);
    busyCallbackRef.current?.(true);
    setError('');
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const clampedState = clampAvatarCropState(imageSize, stateRef.current);
      const file = await renderCroppedAvatarFile(source, clampedState, controller.signal);
      if (controller.signal.aborted) return;
      onConfirm(file, clampedState);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : '裁切失败，请重试。');
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = undefined;
        setBusy(false);
        busyCallbackRef.current?.(false);
      }
    }
  }

  const style = avatarCropImageStyle(imageSize, state, viewportSize);
  const zoomPercent = Math.round(state.zoom * 100);
  const atInitial = isInitialCropState(state);

  return (
    <section
      className="avatar-crop-panel"
      aria-labelledby={showHeader ? headingId : undefined}
      aria-describedby={showHeader ? descriptionId : undefined}
      aria-busy={busy || undefined}
    >
      {showHeader && (
        <header className="avatar-crop-panel-header">
          <h2 id={headingId} className="avatar-crop-panel-title">{title}</h2>
          <p id={descriptionId} className="avatar-crop-panel-description">{description}</p>
        </header>
      )}
      <div
        ref={stageRef}
        className="avatar-crop-stage"
        data-interacting={interacting || undefined}
        role="application"
        aria-label="头像裁切区域，方向键调整位置，加减键缩放，0 键重置。"
        tabIndex={0}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={releasePointer}
        onPointerCancel={releasePointer}
        onLostPointerCapture={releasePointer}
        onKeyDown={handleKeyDown}
      >
        <div className="avatar-crop-stage-canvas">
          <img
            className="avatar-crop-image"
            src={source.url}
            alt=""
            draggable={false}
            style={style}
          />
        </div>
        <div className="avatar-crop-overlay" aria-hidden="true">
          <div className="avatar-crop-overlay-circle" />
          <div className="avatar-crop-overlay-grid" data-visible={interacting || undefined}>
            <span /><span /><span /><span />
          </div>
          <div className="avatar-crop-overlay-frame" />
        </div>
      </div>
      <div className="avatar-crop-controls">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          scene="crisp"
          aria-label="缩小"
          disabled={busy || state.zoom <= AVATAR_CROP_MIN_ZOOM + 1e-4}
          onClick={() => zoomByButton(-AVATAR_CROP_BUTTON_ZOOM_STEP)}
        >
          <ZoomOut size={14} aria-hidden="true" />
        </Button>
        <input
          type="range"
          className="avatar-crop-range"
          min={AVATAR_CROP_MIN_ZOOM}
          max={AVATAR_CROP_MAX_ZOOM}
          step={AVATAR_CROP_ZOOM_STEP}
          value={state.zoom}
          aria-label="缩放比例"
          disabled={busy}
          onChange={event => setZoom(Number(event.currentTarget.value))}
        />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          scene="crisp"
          aria-label="放大"
          disabled={busy || state.zoom >= AVATAR_CROP_MAX_ZOOM - 1e-4}
          onClick={() => zoomByButton(AVATAR_CROP_BUTTON_ZOOM_STEP)}
        >
          <ZoomIn size={14} aria-hidden="true" />
        </Button>
        <span className="avatar-crop-zoom-value" aria-live="polite">{zoomPercent}%</span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          scene="crisp"
          className="avatar-crop-reset"
          aria-label="重置裁切"
          disabled={busy || atInitial}
          onClick={resetCrop}
        >
          <RotateCcw size={14} aria-hidden="true" />重置
        </Button>
      </div>
      {error && <p className="avatar-crop-error" role="alert">{error}</p>}
      <div className="avatar-crop-actions">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          scene="crisp"
          disabled={busy}
          onClick={onCancel}
        >
          {cancelLabel}
        </Button>
        <Button
          type="button"
          variant="primary"
          size="sm"
          scene="crisp"
          loading={busy}
          onClick={() => void handleConfirm()}
        >
          {busy ? '正在裁切…' : confirmLabel}
        </Button>
      </div>
    </section>
  );
}

export type AvatarCropDialogProps = {
  open: boolean;
  source: DecodedAvatarSource | undefined;
  initialState?: AvatarCropState;
  onOpenChange: (open: boolean) => void;
  onConfirm: (file: File, state: AvatarCropState) => void;
};

export default function AvatarCropDialog({ open, source, initialState, onOpenChange, onConfirm }: AvatarCropDialogProps) {
  const [exporting, setExporting] = useState(false);

  const handleOpenChange = (next: boolean) => {
    if (!next && exporting) return;
    onOpenChange(next);
  };

  const handleConfirm = (file: File, state: AvatarCropState) => {
    onConfirm(file, state);
    onOpenChange(false);
  };

  return (
    <Dialog open={open && !!source} onOpenChange={handleOpenChange} disablePointerDismissal>
      <DialogContent size="sm" scene="crisp" showClose={!exporting} closeLabel="取消裁切" className="avatar-crop-dialog">
        {source && (
          <>
            <DialogHeader>
              <DialogTitle>裁切头像</DialogTitle>
              <DialogDescription>拖动图片调整位置，滚轮或双指缩放。最终输出 1:1 正方形头像。</DialogDescription>
            </DialogHeader>
            <DialogBody>
              <AvatarCropPanel
                source={source}
                initialState={initialState}
                showHeader={false}
                onBusyChange={setExporting}
                onConfirm={handleConfirm}
                onCancel={() => handleOpenChange(false)}
              />
            </DialogBody>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
