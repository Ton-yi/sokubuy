import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Crop, Trash2 } from 'lucide-react';
import {
  avatarCropBoxStyle,
  avatarCropCornerPoint,
  clampAvatarCropState,
  createAvatarCropFromDrag,
  createCenteredAvatarCrop,
  isValidAvatarCropState,
  moveAvatarCrop,
  renderCroppedAvatarFile,
  resizeAvatarCropFromCorner,
  scaleAvatarCropCentered,
  type AvatarCropCorner,
  type AvatarCropPoint,
  type AvatarCropState,
  type AvatarImageSize,
  type DecodedAvatarSource,
} from '../lib/avatar-crop.ts';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../ui/index.ts';
import { useWorkspaceMessages, type WorkspaceMessageKey } from '../i18n/workspace.ts';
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

const CORNERS: readonly AvatarCropCorner[] = ['nw', 'ne', 'sw', 'se'] as const;
const CORNER_LABEL_KEYS: Record<AvatarCropCorner, WorkspaceMessageKey> = {
  nw: 'cropCornerNw',
  ne: 'cropCornerNe',
  sw: 'cropCornerSw',
  se: 'cropCornerSe',
};

const DRAW_THRESHOLD_CSS = 4;

type GestureKind = 'draw' | 'move' | 'resize';
type GestureState = {
  pointerId: number;
  kind: GestureKind;
  startCss: AvatarCropPoint;
  startImage: AvatarCropPoint;
  started: boolean;
  corner?: AvatarCropCorner;
  moveBase?: AvatarCropState;
};

function cssToImagePoint(
  clientX: number,
  clientY: number,
  rect: DOMRect,
  imageSize: AvatarImageSize,
): AvatarCropPoint {
  if (rect.width <= 0 || rect.height <= 0) {
    return { x: 0, y: 0 };
  }
  return {
    x: ((clientX - rect.left) / rect.width) * imageSize.width,
    y: ((clientY - rect.top) / rect.height) * imageSize.height,
  };
}

function formatSizePx(size: number): string {
  const rounded = Math.round(size);
  return `${rounded} × ${rounded} px`;
}

export function AvatarCropPanel({
  source,
  initialState,
  onConfirm,
  onCancel,
  onBusyChange,
  showHeader = true,
  confirmLabel,
  cancelLabel,
  title,
  description,
}: AvatarCropPanelProps) {
  const { t } = useWorkspaceMessages();
  const resolvedConfirmLabel = confirmLabel ?? t('avatarCropConfirm');
  const resolvedCancelLabel = cancelLabel ?? t('commonCancel');
  const resolvedTitle = title ?? t('avatarCropTitle');
  const resolvedDescription = description ?? t('avatarCropDesc');
  const headingId = useId();
  const descriptionId = useId();
  const imageSize = useMemo<AvatarImageSize>(
    () => ({ width: source.width, height: source.height }),
    [source.width, source.height],
  );

  const [selection, setSelection] = useState<AvatarCropState | null>(() => {
    if (!isValidAvatarCropState(imageSize, initialState)) return null;
    return clampAvatarCropState(imageSize, initialState);
  });
  const [interacting, setInteracting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const stageRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const gestureRef = useRef<GestureState | null>(null);
  const selectionRef = useRef<AvatarCropState | null>(selection);
  selectionRef.current = selection;
  const abortRef = useRef<AbortController | undefined>(undefined);
  const busyCallbackRef = useRef(onBusyChange);
  busyCallbackRef.current = onBusyChange;

  useEffect(() => {
    if (!isValidAvatarCropState(imageSize, initialState)) {
      setSelection(null);
    } else {
      setSelection(clampAvatarCropState(imageSize, initialState));
    }
    setError('');
    setInteracting(false);
    gestureRef.current = null;
  }, [source.url, imageSize, initialState]);

  useEffect(() => () => {
    abortRef.current?.abort();
    busyCallbackRef.current?.(false);
  }, []);

  const getImageRect = useCallback((): DOMRect | null => {
    const img = imageRef.current;
    if (img) {
      const rect = img.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return rect;
    }
    const stage = stageRef.current;
    if (stage) {
      const rect = stage.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return rect;
    }
    return null;
  }, []);

  const endGesture = useCallback((event?: ReactPointerEvent<HTMLElement>) => {
    const gesture = gestureRef.current;
    if (gesture && event) {
      try { event.currentTarget.releasePointerCapture(gesture.pointerId); } catch { /* already released */ }
    }
    gestureRef.current = null;
    setInteracting(false);
  }, []);

  function handleStagePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (busy) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const rect = getImageRect();
    if (!rect) return;
    const target = event.target as HTMLElement | null;
    const handleEl = target?.closest<HTMLElement>('[data-crop-handle]');
    const boxEl = target?.closest<HTMLElement>('[data-crop-box]');

    const startCss: AvatarCropPoint = { x: event.clientX, y: event.clientY };
    const startImage = cssToImagePoint(event.clientX, event.clientY, rect, imageSize);

    if (handleEl) {
      const corner = handleEl.dataset.cropHandle as AvatarCropCorner | undefined;
      const current = selectionRef.current;
      if (!corner || !current) return;
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* synthetic */ }
      gestureRef.current = {
        pointerId: event.pointerId,
        kind: 'resize',
        startCss,
        startImage,
        started: true,
        corner,
        moveBase: current,
      };
      setInteracting(true);
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    if (boxEl && selectionRef.current) {
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* synthetic */ }
      gestureRef.current = {
        pointerId: event.pointerId,
        kind: 'move',
        startCss,
        startImage,
        started: true,
        moveBase: selectionRef.current,
      };
      setInteracting(true);
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* synthetic */ }
    gestureRef.current = {
      pointerId: event.pointerId,
      kind: 'draw',
      startCss,
      startImage,
      started: false,
    };
    event.preventDefault();
  }

  function handleStagePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    const rect = getImageRect();
    if (!rect) return;
    const currentImage = cssToImagePoint(event.clientX, event.clientY, rect, imageSize);

    if (gesture.kind === 'draw') {
      const dx = event.clientX - gesture.startCss.x;
      const dy = event.clientY - gesture.startCss.y;
      if (!gesture.started) {
        if (Math.hypot(dx, dy) < DRAW_THRESHOLD_CSS) return;
        gesture.started = true;
        setInteracting(true);
      }
      const next = createAvatarCropFromDrag(imageSize, gesture.startImage, currentImage);
      if (next) setSelection(next);
      event.preventDefault();
      return;
    }

    if (gesture.kind === 'move' && gesture.moveBase) {
      const delta: AvatarCropPoint = {
        x: currentImage.x - gesture.startImage.x,
        y: currentImage.y - gesture.startImage.y,
      };
      setSelection(moveAvatarCrop(imageSize, gesture.moveBase, delta));
      event.preventDefault();
      return;
    }

    if (gesture.kind === 'resize' && gesture.corner && gesture.moveBase) {
      const origCorner = avatarCropCornerPoint(gesture.moveBase, gesture.corner);
      const displacedCorner: AvatarCropPoint = {
        x: origCorner.x + (currentImage.x - gesture.startImage.x),
        y: origCorner.y + (currentImage.y - gesture.startImage.y),
      };
      const next = resizeAvatarCropFromCorner(imageSize, gesture.moveBase, gesture.corner, displacedCorner);
      setSelection(next);
      event.preventDefault();
    }
  }

  function handleStagePointerEnd(event: ReactPointerEvent<HTMLDivElement>) {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    endGesture(event);
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (busy) return;
    const current = selectionRef.current;
    const shortEdge = Math.min(imageSize.width, imageSize.height);
    const step = Math.max(1, Math.round(shortEdge * (event.shiftKey ? 0.05 : 0.015)));
    const scaleStep = Math.max(1, Math.round(shortEdge * (event.shiftKey ? 0.08 : 0.03)));
    let handled = true;
    switch (event.key) {
      case 'Enter':
      case ' ':
        if (!current) {
          setSelection(createCenteredAvatarCrop(imageSize));
          setError('');
        } else {
          handled = false;
        }
        break;
      case 'ArrowLeft':
        if (current) setSelection(moveAvatarCrop(imageSize, current, { x: -step, y: 0 }));
        break;
      case 'ArrowRight':
        if (current) setSelection(moveAvatarCrop(imageSize, current, { x: step, y: 0 }));
        break;
      case 'ArrowUp':
        if (current) setSelection(moveAvatarCrop(imageSize, current, { x: 0, y: -step }));
        break;
      case 'ArrowDown':
        if (current) setSelection(moveAvatarCrop(imageSize, current, { x: 0, y: step }));
        break;
      case '+':
      case '=':
        if (current) setSelection(scaleAvatarCropCentered(imageSize, current, scaleStep));
        break;
      case '-':
      case '_':
        if (current) setSelection(scaleAvatarCropCentered(imageSize, current, -scaleStep));
        break;
      case 'Delete':
      case 'Backspace':
        setSelection(null);
        break;
      default:
        handled = false;
    }
    if (handled) event.preventDefault();
  }

  function clearSelection() {
    setSelection(null);
    setError('');
  }

  const hasValidSelection = selection !== null && isValidAvatarCropState(imageSize, selection);

  async function handleConfirm() {
    if (busy) return;
    if (!hasValidSelection || !selection) {
      setError(t('avatarCropNeedSelection'));
      return;
    }
    setBusy(true);
    busyCallbackRef.current?.(true);
    setError('');
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const clamped = clampAvatarCropState(imageSize, selection);
      const file = await renderCroppedAvatarFile(source, clamped, controller.signal);
      if (controller.signal.aborted) return;
      onConfirm(file, clamped);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : t('avatarCropFailed'));
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = undefined;
        setBusy(false);
        busyCallbackRef.current?.(false);
      }
    }
  }

  const boxStyle: CSSProperties | undefined = selection
    ? avatarCropBoxStyle(imageSize, selection) as CSSProperties
    : undefined;
  const statusText = hasValidSelection && selection
    ? t('avatarCropSelectedSize', { size: formatSizePx(selection.size) })
    : t('avatarCropDragPrompt');
  return (
    <section
      className="avatar-crop-panel"
      aria-labelledby={showHeader ? headingId : undefined}
      aria-describedby={showHeader ? descriptionId : undefined}
      aria-busy={busy || undefined}
    >
      {showHeader && (
        <header className="avatar-crop-panel-header">
          <h2 id={headingId} className="avatar-crop-panel-title">{resolvedTitle}</h2>
          <p id={descriptionId} className="avatar-crop-panel-description">{resolvedDescription}</p>
        </header>
      )}

      <div className="avatar-crop-stage-wrap">
        <div
          ref={stageRef}
          className="avatar-crop-stage"
          data-interacting={interacting || undefined}
          data-has-selection={hasValidSelection || undefined}
          onPointerDown={handleStagePointerDown}
          onPointerMove={handleStagePointerMove}
          onPointerUp={handleStagePointerEnd}
          onPointerCancel={handleStagePointerEnd}
          onLostPointerCapture={handleStagePointerEnd}
          onKeyDown={handleKeyDown}
          tabIndex={0}
          role="group"
          aria-label={t('avatarCropStageAria')}
        >
          <img
            ref={imageRef}
            className="avatar-crop-image"
            src={source.url}
            width={source.width}
            height={source.height}
            alt=""
            draggable={false}
          />

          {selection && boxStyle && (
            <>
              <div className="avatar-crop-scrim" aria-hidden="true">
                <div className="avatar-crop-scrim-cutout" style={boxStyle} />
              </div>
              <div
                className="avatar-crop-box"
                data-crop-box=""
                data-interacting={interacting || undefined}
                style={boxStyle}
                role="application"
                tabIndex={0}
                aria-label={t('avatarCropSelectionAria')}
              >
                <div className="avatar-crop-circle-guide" aria-hidden="true" />
                <div className="avatar-crop-grid" data-interacting={interacting || undefined} aria-hidden="true">
                  <span /><span /><span /><span />
                </div>
                {CORNERS.map(corner => (
                  <button
                    key={corner}
                    type="button"
                    tabIndex={-1}
                    aria-label={t(CORNER_LABEL_KEYS[corner])}
                    className={`avatar-crop-handle avatar-crop-handle--${corner}`}
                    data-crop-handle={corner}
                  />
                ))}
              </div>
            </>
          )}
        </div>
        {!selection && (
          <div className="avatar-crop-hint" aria-hidden="true">
            <Crop size={14} aria-hidden="true" />
            <span>{t('avatarCropDragPrompt')}</span>
          </div>
        )}
      </div>

      <div className="avatar-crop-toolbar" role="toolbar" aria-label={t('avatarCropToolbarAria')}>
        <div className="avatar-crop-status" aria-live="polite">
          {hasValidSelection && selection ? (
            <>
              <span className="avatar-crop-size-badge ui-num">{formatSizePx(selection.size)}</span>
              <span className="avatar-crop-status-hint">{t('avatarCropStatusHint')}</span>
            </>
          ) : (
            <span className="avatar-crop-status-hint">{statusText}</span>
          )}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          scene="crisp"
          disabled={busy || !selection}
          onClick={clearSelection}
          aria-label={t('avatarCropClearSelection')}
        >
          <Trash2 size={14} aria-hidden="true" />{t('avatarCropClearSelection')}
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
          {resolvedCancelLabel}
        </Button>
        <Button
          type="button"
          variant="primary"
          size="sm"
          scene="crisp"
          loading={busy}
          disabled={busy || !hasValidSelection}
          onClick={() => void handleConfirm()}
        >
          {busy ? t('avatarCropBusy') : resolvedConfirmLabel}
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
  const { t } = useWorkspaceMessages();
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
      <DialogContent size="md" scene="crisp" showClose={!exporting} closeLabel={t('avatarCropCloseAria')} className="avatar-crop-dialog">
        {source && (
          <>
            <DialogHeader>
              <DialogTitle>{t('avatarCropTitle')}</DialogTitle>
              <DialogDescription>
                {t('avatarCropDesc')}
              </DialogDescription>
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
