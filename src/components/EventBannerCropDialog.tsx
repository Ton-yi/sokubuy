import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { Crop, ImagePlus, Loader2, RefreshCw, RotateCcw, Trash2, ZoomIn, ZoomOut } from 'lucide-react';
import {
  cropToCssImageTransform,
  type DualAspectBannerCrop,
} from '../lib/dual-aspect-crop.ts';
import {
  EVENT_BANNER_ACCEPTED_TYPES,
  EVENT_BANNER_ASPECT_RATIO,
  EVENT_BANNER_OUTPUT_HEIGHT,
  EVENT_BANNER_OUTPUT_WIDTH,
  bannerCropBoxStyle,
  clampBannerCrop,
  createCenteredBannerCrop,
  decodeEventBannerSource,
  eventBannerFallbackTone,
  eventBannerInitials,
  moveBannerCrop,
  renderCroppedBannerFile,
  resizeBannerCropFromCorner,
  scaleBannerCropCentered,
  type DecodedEventBannerSource,
  type EventBannerCropCorner,
  type EventBannerCropPoint,
  type EventBannerCropState,
  type EventBannerImageSize,
} from '../lib/event-banner.ts';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../ui/index.ts';
import { useWorkspaceMessages, type WorkspaceMessageKey } from '../i18n/workspace.ts';
import './event-banner-crop.css';

const DualAspectBannerCropDialog = lazy(() => import('./directory/DualAspectBannerCropDialog.tsx'));

/** Source photos are re-encoded to a 1280×720 WebP after cropping, so the picker accepts larger originals. */
const SOURCE_MAX_BYTES = 25 * 1024 * 1024;
const ACCEPT_ATTRIBUTE = EVENT_BANNER_ACCEPTED_TYPES.join(',');

function acceptsBannerType(type: string): boolean {
  return (EVENT_BANNER_ACCEPTED_TYPES as readonly string[]).includes(type);
}

// ---------- Display artwork (real image or soft tonal fallback) ----------

export type EventBannerArtSize = 'card' | 'thumb' | 'mini' | 'hero';

export function EventBannerArt({ eventId, name, url, crop, size = 'card', ratio = 'wide', className }: {
  eventId: string;
  name: string;
  url?: string | null | undefined;
  /** Optional normalized 16:9 + 9:16 crop rects for single-master dual-aspect banners. */
  crop?: DualAspectBannerCrop | null | undefined;
  size?: EventBannerArtSize;
  /** `wide`: 16:9 frame; `portrait`: 9:16 vertical thumb; `strip`: 3:1 header band. */
  ratio?: 'wide' | 'strip' | 'portrait';
  className?: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const showImage = Boolean(url) && failedUrl !== url;
  const activeRect = crop && ratio !== 'strip' ? (ratio === 'portrait' ? crop.portrait : crop.landscape) : null;
  const projectedStyle: CSSProperties | undefined = activeRect
    ? (() => {
        const t = cropToCssImageTransform(activeRect);
        return { width: t.widthPct, height: t.heightPct, left: t.leftPct, top: t.topPct };
      })()
    : undefined;
  return (
    <span className={`event-banner-art${className ? ` ${className}` : ''}`}
      data-tone={eventBannerFallbackTone(eventId)} data-size={size} data-ratio={ratio}
      data-has-image={showImage || undefined} aria-hidden="true">
      <span className="event-banner-art-fallback">
        <span className="event-banner-art-initial">{eventBannerInitials(name)}</span>
      </span>
      {showImage && url && (
        <img className="event-banner-art-image" src={url} alt="" loading="lazy" decoding="async" draggable={false}
          style={projectedStyle}
          data-projected={projectedStyle ? '' : undefined}
          data-loaded={loadedUrl === url || undefined}
          onLoad={() => setLoadedUrl(url)} onError={() => setFailedUrl(url)} />
      )}
    </span>
  );
}

// ---------- 16:9 crop panel ----------

const CORNERS: readonly EventBannerCropCorner[] = ['nw', 'ne', 'sw', 'se'];
const CORNER_LABEL_KEYS: Record<EventBannerCropCorner, WorkspaceMessageKey> = {
  nw: 'cropCornerNw', ne: 'cropCornerNe', sw: 'cropCornerSw', se: 'cropCornerSe',
};

type Gesture = {
  pointerId: number;
  kind: 'move' | 'resize';
  startImage: EventBannerCropPoint;
  base: EventBannerCropState;
  corner?: EventBannerCropCorner;
};

function cornerPoint(state: EventBannerCropState, corner: EventBannerCropCorner): EventBannerCropPoint {
  return {
    x: corner === 'nw' || corner === 'sw' ? state.x : state.x + state.width,
    y: corner === 'nw' || corner === 'ne' ? state.y : state.y + state.height,
  };
}

function cropLimits(imageSize: EventBannerImageSize) {
  const maxW = Math.min(imageSize.width, imageSize.height * EVENT_BANNER_ASPECT_RATIO);
  const minW = Math.min(maxW, Math.max(64, maxW * 0.15));
  return { maxW, minW, maxZoom: minW > 0 ? Math.max(1, maxW / minW) : 1 };
}

export interface EventBannerCropPanelProps {
  source: DecodedEventBannerSource;
  initialState?: EventBannerCropState | undefined;
  onConfirm: (file: File, state: EventBannerCropState) => void;
  onCancel: () => void;
  onBusyChange?: (busy: boolean) => void;
  confirmLabel?: string;
}

export function EventBannerCropPanel({ source, initialState, onConfirm, onCancel, onBusyChange, confirmLabel }: EventBannerCropPanelProps) {
  const { t } = useWorkspaceMessages();
  const resolvedConfirmLabel = confirmLabel ?? t('avatarCropConfirm');
  const imageSize = useMemo<EventBannerImageSize>(() => ({ width: source.width, height: source.height }), [source.width, source.height]);
  const initial = useCallback(
    () => (initialState ? clampBannerCrop(imageSize, initialState) : createCenteredBannerCrop(imageSize)),
    [imageSize, initialState],
  );
  const [crop, setCrop] = useState<EventBannerCropState>(initial);
  const [interacting, setInteracting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const stageRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const cropRef = useRef(crop);
  cropRef.current = crop;
  const abortRef = useRef<AbortController | undefined>(undefined);
  const busyCallback = useRef(onBusyChange);
  busyCallback.current = onBusyChange;

  useEffect(() => {
    setCrop(initial());
    setError('');
    setInteracting(false);
    gestureRef.current = null;
  }, [source.url, initial]);

  useEffect(() => () => {
    abortRef.current?.abort();
    busyCallback.current?.(false);
  }, []);

  const { maxW, maxZoom } = cropLimits(imageSize);
  const zoom = crop.width > 0 ? Math.min(maxZoom, Math.max(1, maxW / crop.width)) : 1;

  const zoomTo = useCallback((nextZoom: number) => {
    const current = cropRef.current;
    const target = Math.min(maxZoom, Math.max(1, nextZoom));
    const factor = (maxW / target) / current.width;
    if (!Number.isFinite(factor) || factor <= 0) return;
    setCrop(scaleBannerCropCentered(imageSize, current, factor));
  }, [imageSize, maxW, maxZoom]);

  // Wheel zoom needs a non-passive listener so the dialog body does not scroll underneath.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const handler = (event: WheelEvent) => {
      if (busy) return;
      event.preventDefault();
      const current = cropRef.current;
      const factor = event.deltaY > 0 ? 1.06 : 1 / 1.06;
      setCrop(scaleBannerCropCentered(imageSize, current, factor));
    };
    stage.addEventListener('wheel', handler, { passive: false });
    return () => stage.removeEventListener('wheel', handler);
  }, [imageSize, busy]);

  function imagePoint(clientX: number, clientY: number): EventBannerCropPoint | null {
    const rect = imageRef.current?.getBoundingClientRect() ?? stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: ((clientX - rect.left) / rect.width) * imageSize.width,
      y: ((clientY - rect.top) / rect.height) * imageSize.height,
    };
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (busy) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const point = imagePoint(event.clientX, event.clientY);
    if (!point) return;
    const target = event.target as HTMLElement | null;
    const corner = target?.closest<HTMLElement>('[data-crop-handle]')?.dataset.cropHandle as EventBannerCropCorner | undefined;
    const insideBox = Boolean(target?.closest('[data-crop-box]'));
    let base = cropRef.current;
    if (!corner && !insideBox) {
      // Clicking outside the frame recentres it under the pointer, then keeps dragging.
      base = clampBannerCrop(imageSize, { ...base, x: point.x - base.width / 2, y: point.y - base.height / 2 });
      setCrop(base);
    }
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* synthetic pointer */ }
    gestureRef.current = corner
      ? { pointerId: event.pointerId, kind: 'resize', startImage: point, base, corner }
      : { pointerId: event.pointerId, kind: 'move', startImage: point, base };
    setInteracting(true);
    event.preventDefault();
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    const point = imagePoint(event.clientX, event.clientY);
    if (!point) return;
    const dx = point.x - gesture.startImage.x;
    const dy = point.y - gesture.startImage.y;
    if (gesture.kind === 'move') {
      setCrop(moveBannerCrop(imageSize, gesture.base, dx, dy));
    } else if (gesture.corner) {
      const origin = cornerPoint(gesture.base, gesture.corner);
      setCrop(resizeBannerCropFromCorner(imageSize, gesture.base, gesture.corner, { x: origin.x + dx, y: origin.y + dy }));
    }
    event.preventDefault();
  }

  function handlePointerEnd(event: ReactPointerEvent<HTMLDivElement>) {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    try { event.currentTarget.releasePointerCapture(gesture.pointerId); } catch { /* already released */ }
    gestureRef.current = null;
    setInteracting(false);
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (busy) return;
    const current = cropRef.current;
    const step = Math.max(1, current.width * (event.shiftKey ? 0.08 : 0.02));
    const zoomStep = event.shiftKey ? 1.15 : 1.05;
    let handled = true;
    switch (event.key) {
      case 'ArrowLeft': setCrop(moveBannerCrop(imageSize, current, -step, 0)); break;
      case 'ArrowRight': setCrop(moveBannerCrop(imageSize, current, step, 0)); break;
      case 'ArrowUp': setCrop(moveBannerCrop(imageSize, current, 0, -step)); break;
      case 'ArrowDown': setCrop(moveBannerCrop(imageSize, current, 0, step)); break;
      case '+': case '=': setCrop(scaleBannerCropCentered(imageSize, current, 1 / zoomStep)); break;
      case '-': case '_': setCrop(scaleBannerCropCentered(imageSize, current, zoomStep)); break;
      case '0': case 'Home': setCrop(createCenteredBannerCrop(imageSize)); break;
      default: handled = false;
    }
    if (handled) event.preventDefault();
  }

  async function confirm() {
    if (busy) return;
    setBusy(true); setError('');
    busyCallback.current?.(true);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const state = clampBannerCrop(imageSize, cropRef.current);
      const file = await renderCroppedBannerFile(source, state, controller.signal);
      if (controller.signal.aborted) return;
      onConfirm(file, state);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : t('avatarCropFailed'));
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = undefined;
        setBusy(false);
        busyCallback.current?.(false);
      }
    }
  }

  const boxStyle = bannerCropBoxStyle(imageSize, crop) as CSSProperties;
  const spareX = imageSize.width - crop.width;
  const spareY = imageSize.height - crop.height;
  const previewStyle: CSSProperties = {
    backgroundImage: `url("${source.url}")`,
    backgroundSize: `${(imageSize.width / crop.width) * 100}% auto`,
    backgroundPosition: `${spareX > 0.5 ? (crop.x / spareX) * 100 : 50}% ${spareY > 0.5 ? (crop.y / spareY) * 100 : 50}%`,
  };

  return (
    <section className="event-banner-crop-panel" aria-busy={busy || undefined}>
      <div className="event-banner-crop-stage-wrap">
        <div ref={stageRef} className="event-banner-crop-stage" data-interacting={interacting || undefined}
          onPointerDown={handlePointerDown} onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd} onPointerCancel={handlePointerEnd} onLostPointerCapture={handlePointerEnd}
          onKeyDown={handleKeyDown} tabIndex={0} role="group"
          aria-label={t('bannerCropStageAria')}>
          <img ref={imageRef} className="event-banner-crop-image" src={source.url} width={source.width} height={source.height}
            alt="" draggable={false} />
          <div className="event-banner-crop-scrim" aria-hidden="true">
            <div className="event-banner-crop-scrim-cutout" style={boxStyle} />
          </div>
          <div className="event-banner-crop-box" data-crop-box="" data-interacting={interacting || undefined} style={boxStyle} aria-hidden="true">
            <div className="event-banner-crop-grid" aria-hidden="true"><span /><span /><span /><span /></div>
            {CORNERS.map(corner => (
              <button key={corner} type="button" tabIndex={-1} aria-label={t(CORNER_LABEL_KEYS[corner])}
                className={`event-banner-crop-handle event-banner-crop-handle--${corner}`} data-crop-handle={corner} />
            ))}
          </div>
        </div>
      </div>

      <div className="event-banner-crop-toolbar">
        <div className="event-banner-crop-zoom">
          <button type="button" className="event-banner-crop-icon-btn" aria-label={t('bannerCropZoomOut')} disabled={busy || zoom <= 1.001}
            onClick={() => zoomTo(zoom / 1.15)}><ZoomOut size={15} aria-hidden="true" /></button>
          <input type="range" className="event-banner-crop-range" aria-label={t('bannerCropZoomRange')}
            min={1} max={Math.max(1.01, maxZoom)} step={0.01} value={zoom} disabled={busy || maxZoom <= 1.001}
            onChange={event => zoomTo(Number(event.currentTarget.value))} />
          <button type="button" className="event-banner-crop-icon-btn" aria-label={t('bannerCropZoomIn')} disabled={busy || zoom >= maxZoom - 0.001}
            onClick={() => zoomTo(zoom * 1.15)}><ZoomIn size={15} aria-hidden="true" /></button>
          <Button type="button" variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={() => setCrop(createCenteredBannerCrop(imageSize))}>
            <RotateCcw size={13} aria-hidden="true" />{t('commonReset')}
          </Button>
        </div>
        <div className="event-banner-crop-preview-wrap">
          <span className="event-banner-crop-preview" style={previewStyle} aria-hidden="true" />
          <span className="event-banner-crop-meta ui-num">{t('bannerCropOutputMeta', { width: EVENT_BANNER_OUTPUT_WIDTH, height: EVENT_BANNER_OUTPUT_HEIGHT })}</span>
        </div>
      </div>

      {error && <p className="event-banner-crop-error" role="alert">{error}</p>}

      <div className="event-banner-crop-actions">
        <Button type="button" variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={onCancel}>{t('commonCancel')}</Button>
        <Button type="button" variant="primary" size="sm" scene="crisp" loading={busy} disabled={busy} onClick={() => void confirm()}>
          {busy ? t('avatarCropBusy') : resolvedConfirmLabel}
        </Button>
      </div>
    </section>
  );
}

export interface EventBannerCropDialogProps {
  open: boolean;
  source: DecodedEventBannerSource | null | undefined;
  initialState?: EventBannerCropState | undefined;
  onOpenChange: (open: boolean) => void;
  onConfirm: (file: File, state: EventBannerCropState) => void;
  confirmLabel?: string;
}

export default function EventBannerCropDialog({ open, source, initialState, onOpenChange, onConfirm, confirmLabel }: EventBannerCropDialogProps) {
  const { t } = useWorkspaceMessages();
  const [exporting, setExporting] = useState(false);
  const handleOpenChange = (next: boolean) => {
    if (!next && exporting) return;
    onOpenChange(next);
  };
  return (
    <Dialog open={open && Boolean(source)} onOpenChange={handleOpenChange} disablePointerDismissal>
      <DialogContent size="lg" scene="crisp" showClose={!exporting} closeLabel={t('avatarCropCloseAria')} className="event-banner-crop-dialog">
        {source && (
          <>
            <DialogHeader>
              <DialogTitle>{t('bannerCropDialogTitle')}</DialogTitle>
              <DialogDescription>{t('bannerCropDialogDesc')}</DialogDescription>
            </DialogHeader>
            <DialogBody>
              <EventBannerCropPanel source={source} initialState={initialState}
                {...(confirmLabel ? { confirmLabel } : {})}
                onBusyChange={setExporting}
                onConfirm={(file, state) => { onConfirm(file, state); onOpenChange(false); }}
                onCancel={() => handleOpenChange(false)} />
            </DialogBody>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ---------- Picker: click / drag & drop / clipboard paste → crop dialog ----------

function imageFilesFromClipboard(data: DataTransfer): File[] {
  const files = Array.from(data.files).filter(file => file.type.startsWith('image/'));
  if (files.length) return files;
  for (const item of Array.from(data.items)) {
    if (item.kind !== 'file' || !item.type.startsWith('image/')) continue;
    const file = item.getAsFile();
    if (file) files.push(file);
  }
  return files;
}

export interface EventBannerPicker {
  /** Hidden `<input type=file>` plus the crop dialog; render once anywhere inside the owner. */
  elements: ReactNode;
  openPicker: () => void;
  reopenCrop: () => void;
  reset: () => void;
  hasSource: boolean;
  decoding: boolean;
  dragging: boolean;
  error: string;
  clearError: () => void;
  /** Only intercepts pastes that carry an image, so text pasting keeps working in inputs. */
  onPaste: (event: ReactClipboardEvent<HTMLElement>) => void;
  dropHandlers: {
    onDragEnter: (event: ReactDragEvent<HTMLElement>) => void;
    onDragOver: (event: ReactDragEvent<HTMLElement>) => void;
    onDragLeave: (event: ReactDragEvent<HTMLElement>) => void;
    onDrop: (event: ReactDragEvent<HTMLElement>) => void;
  };
}

export function useEventBannerPicker({ disabled = false, onCropped, onDualCropped, previewTitle }: {
  disabled?: boolean;
  onCropped?: (file: File) => void;
  onDualCropped?: (result: { file: File; crop: DualAspectBannerCrop }) => void;
  previewTitle?: string;
}): EventBannerPicker {
  const { t } = useWorkspaceMessages();
  const inputRef = useRef<HTMLInputElement>(null);
  const [source, setSource] = useState<DecodedEventBannerSource | null>(null);
  const [cropState, setCropState] = useState<EventBannerCropState | undefined>();
  const [dualCropState, setDualCropState] = useState<DualAspectBannerCrop | undefined>();
  const [cropOpen, setCropOpen] = useState(false);
  const [decoding, setDecoding] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  const dragDepth = useRef(0);
  const sourceRef = useRef<DecodedEventBannerSource | null>(null);
  const decodeTicket = useRef(0);
  const croppedRef = useRef(onCropped);
  croppedRef.current = onCropped;
  const dualCroppedRef = useRef(onDualCropped);
  dualCroppedRef.current = onDualCropped;
  const dualMode = Boolean(onDualCropped);
  const blocked = disabled || decoding;

  useEffect(() => () => {
    decodeTicket.current += 1;
    sourceRef.current?.release();
    sourceRef.current = null;
  }, []);

  function replaceSource(next: DecodedEventBannerSource | null) {
    if (sourceRef.current && sourceRef.current !== next) sourceRef.current.release();
    sourceRef.current = next;
    setSource(next);
  }

  async function acceptFile(file: File) {
    if (!acceptsBannerType(file.type)) { setError(t('bannerErrType')); return; }
    if (file.size > SOURCE_MAX_BYTES) { setError(t('bannerErrTooLarge')); return; }
    const ticket = ++decodeTicket.current;
    setDecoding(true); setError('');
    try {
      const decoded = await decodeEventBannerSource(file);
      if (ticket !== decodeTicket.current) { decoded.release(); return; }
      replaceSource(decoded);
      setCropState(undefined);
      setDualCropState(undefined);
      setCropOpen(true);
    } catch (cause) {
      if (ticket === decodeTicket.current) setError(cause instanceof Error ? cause.message : t('bannerErrRead'));
    } finally {
      if (ticket === decodeTicket.current) setDecoding(false);
    }
  }

  function acceptFiles(files: readonly File[]) {
    if (blocked) return;
    const image = files.find(file => file.type.startsWith('image/'));
    if (!image) { setError(t('bannerErrPickOne')); return; }
    void acceptFile(image);
  }

  const hasFiles = (event: ReactDragEvent<HTMLElement>) => Array.from(event.dataTransfer.types).includes('Files');

  return {
    elements: <>
      <input ref={inputRef} type="file" accept={ACCEPT_ATTRIBUTE} hidden disabled={blocked} tabIndex={-1}
        onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void acceptFile(file);
        }} />
      {dualMode ? (
        cropOpen && source ? (
          <Suspense fallback={null}>
            <DualAspectBannerCropDialog
              open={cropOpen}
              source={source}
              initialCrop={dualCropState}
              previewTitle={previewTitle}
              onOpenChange={setCropOpen}
              onConfirmNew={result => {
                setDualCropState(result.crop);
                setError('');
                dualCroppedRef.current?.(result);
              }}
            />
          </Suspense>
        ) : null
      ) : (
        <EventBannerCropDialog open={cropOpen} source={source} initialState={cropState} onOpenChange={setCropOpen}
          onConfirm={(file, state) => { setCropState(state); setError(''); croppedRef.current?.(file); }} />
      )}
    </>,
    openPicker: () => { if (!blocked) inputRef.current?.click(); },
    reopenCrop: () => { if (!blocked && sourceRef.current) setCropOpen(true); },
    reset: () => { decodeTicket.current += 1; setDecoding(false); replaceSource(null); setCropState(undefined); setDualCropState(undefined); setCropOpen(false); },
    hasSource: Boolean(source),
    decoding,
    dragging,
    error,
    clearError: () => setError(''),
    onPaste: event => {
      // Spreadsheet and office apps put an image rendition next to copied text: inside a text
      // field the text wins, so typing a name by pasting keeps working.
      const target = event.target as HTMLElement | null;
      const editable = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
      if (editable && event.clipboardData.getData('text/plain').trim()) return;
      const files = imageFilesFromClipboard(event.clipboardData);
      if (!files.length) return;
      event.preventDefault();
      acceptFiles(files);
    },
    dropHandlers: {
      onDragEnter: event => {
        if (!hasFiles(event)) return;
        dragDepth.current += 1;
        if (!blocked) setDragging(true);
      },
      onDragOver: event => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = blocked ? 'none' : 'copy';
      },
      onDragLeave: event => {
        if (!hasFiles(event)) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      },
      onDrop: event => {
        dragDepth.current = 0;
        setDragging(false);
        if (!hasFiles(event)) return;
        event.preventDefault();
        acceptFiles(Array.from(event.dataTransfer.files));
      },
    },
  };
}

// ---------- Inline editor card (management panel) ----------

export interface EventBannerEditorProps {
  eventId: string;
  eventName: string;
  url: string | null | undefined;
  /** Stable stored banner path (used to key recrop dialog across signed URL refreshes). */
  bannerPath?: string | null | undefined;
  crop?: DualAspectBannerCrop | null | undefined;
  hasBanner: boolean;
  disabled?: boolean;
  working?: 'upload' | 'recrop' | 'remove' | null;
  onCropped?: (file: File) => void;
  onDualCropped?: (result: { file: File; crop: DualAspectBannerCrop }) => void;
  onRecrop?: (crop: DualAspectBannerCrop) => void;
  onRemove: () => void;
}

/**
 * The live 16:9 preview is itself the upload surface: click, drop or paste an image onto it.
 * No dashed drop zone — an empty banner shows the same soft artwork used on the activity card.
 */
export function EventBannerEditor({
  eventId, eventName, url, bannerPath, crop, hasBanner, disabled = false, working = null,
  onCropped, onDualCropped, onRecrop, onRemove,
}: EventBannerEditorProps) {
  const { t } = useWorkspaceMessages();
  const busy = Boolean(working);
  const [recropOpen, setRecropOpen] = useState(false);
  const picker = useEventBannerPicker({
    disabled: disabled || busy,
    onCropped,
    onDualCropped,
    previewTitle: eventName || t('bannerFallbackEventName'),
  });
  const blocked = disabled || busy || picker.decoding;
  const statusText = working === 'upload'
    ? t('bannerStatusUploading')
    : working === 'recrop'
      ? t('bannerStatusSavingCrop')
      : working === 'remove'
        ? t('bannerStatusRemoving')
        : picker.decoding
          ? t('bannerStatusReading')
          : '';
  return (
    <div className="event-banner-editor">
      <div className="event-banner-editor-card"
        role="button" tabIndex={blocked ? -1 : 0} aria-disabled={blocked || undefined}
        aria-label={hasBanner ? t('bannerPickerAriaReplace') : t('bannerPickerAriaUpload')}
        data-dragging={picker.dragging || undefined} data-busy={busy || picker.decoding || undefined}
        onClick={() => picker.openPicker()}
        onKeyDown={event => {
          if (event.target !== event.currentTarget) return;
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); picker.openPicker(); }
        }}
        onPaste={picker.onPaste} {...picker.dropHandlers}>
        <EventBannerArt eventId={eventId} name={eventName || t('bannerFallbackEventName')} url={url} crop={crop} size="hero" />
        <span className="event-banner-editor-hint" aria-hidden="true">
          <ImagePlus size={13} aria-hidden="true" />{t('bannerPickerHint')}
        </span>
        {(picker.dragging || statusText) && (
          <span className="event-banner-editor-overlay" role={statusText ? 'status' : undefined}>
            {statusText ? <><Loader2 size={16} className="animate-spin" aria-hidden="true" />{statusText}</> : <><ImagePlus size={18} aria-hidden="true" />{t('bannerPickerDropRelease')}</>}
          </span>
        )}
        <span className="event-banner-editor-actions" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
          {hasBanner ? (
            <>
              {url && onRecrop && (
                <button type="button" className="event-banner-chip" disabled={blocked} onClick={() => setRecropOpen(true)}>
                  <Crop size={12} aria-hidden="true" />{t('bannerAdjustCrop')}
                </button>
              )}
              <button type="button" className="event-banner-chip" disabled={blocked} onClick={() => picker.openPicker()}>
                <RefreshCw size={12} aria-hidden="true" />{t('bannerReplace')}
              </button>
              <button type="button" className="event-banner-chip" data-tone="danger" disabled={blocked} onClick={onRemove}>
                <Trash2 size={12} aria-hidden="true" />{t('commonRemove')}
              </button>
            </>
          ) : (
            <button type="button" className="event-banner-chip" data-tone="primary" disabled={blocked} onClick={() => picker.openPicker()}>
              <ImagePlus size={12} aria-hidden="true" />{t('bannerUpload')}
            </button>
          )}
        </span>
      </div>
      {picker.error && <p className="event-banner-error" role="alert">{picker.error}</p>}
      {picker.elements}
      {recropOpen && url && onRecrop && (
        <Suspense fallback={null}>
          <DualAspectBannerCropDialog
            open={recropOpen}
            existingUrl={url}
            bannerKey={bannerPath ?? eventId}
            initialCrop={crop}
            previewTitle={eventName || t('bannerFallbackEventName')}
            confirmLabel={t('bannerSaveDualCrop')}
            onOpenChange={setRecropOpen}
            onConfirmRecrop={nextCrop => onRecrop(nextCrop)}
          />
        </Suspense>
      )}
    </div>
  );
}
