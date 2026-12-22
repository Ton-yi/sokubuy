import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
} from 'react';
import { Check, Crop, RotateCcw, Trash2 } from 'lucide-react';
import { useTasksMessages, type TasksMessageKey } from '../i18n/tasks.ts';
import type { AppearanceScene } from '../lib/appearance.ts';
import { clampTweetAiCropBox, type TweetAiCropBox } from '../lib/tweet-ai-autofill.ts';
import {
  applyCropBoxDrag,
  cropBoxFromPointerRect,
  type CropDragHandle,
} from '../lib/tweet-ai-cropper.ts';
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/index.ts';
import './tweet-ai-autofill.css';

export type TweetAiSourceImage = {
  index: number;
  file: File;
  previewUrl: string;
  label?: string;
};

export type TweetAiCropModalProps = {
  open: boolean;
  productName: string;
  sourceImages: readonly TweetAiSourceImage[];
  initialCropBox: TweetAiCropBox | null;
  originalAiCropBox?: TweetAiCropBox | null;
  scene?: AppearanceScene;
  onConfirm: (nextBox: TweetAiCropBox | null) => void;
  onClose: () => void;
};

type ActiveGesture =
  | {
      kind: 'drag';
      pointerId: number;
      handle: CropDragHandle;
      startBox: TweetAiCropBox;
      startClientX: number;
      startClientY: number;
      rect: DOMRect;
    }
  | {
      kind: 'draw';
      pointerId: number;
      imageIndex: number;
      startXNorm: number;
      startYNorm: number;
      rect: DOMRect;
    };

const RESIZE_HANDLES: readonly { handle: Exclude<CropDragHandle, 'move'>; labelKey: TasksMessageKey }[] = [
  { handle: 'nw', labelKey: 'aiCropHandleNw' },
  { handle: 'n', labelKey: 'aiCropHandleN' },
  { handle: 'ne', labelKey: 'aiCropHandleNe' },
  { handle: 'e', labelKey: 'aiCropHandleE' },
  { handle: 'se', labelKey: 'aiCropHandleSe' },
  { handle: 's', labelKey: 'aiCropHandleS' },
  { handle: 'sw', labelKey: 'aiCropHandleSw' },
  { handle: 'w', labelKey: 'aiCropHandleW' },
];

function clampNorm(value: number): number {
  return Math.min(1000, Math.max(0, value));
}

function findMatchingBox(
  box: TweetAiCropBox | null | undefined,
  sourceImages: readonly TweetAiSourceImage[],
): TweetAiCropBox | null {
  if (!box) return null;
  const clamped = clampTweetAiCropBox(box);
  if (!clamped) return null;
  return sourceImages.some(img => img.index === clamped.imageIndex) ? clamped : null;
}

export function TweetAiCropModal({
  open,
  productName,
  sourceImages,
  initialCropBox,
  originalAiCropBox = null,
  scene,
  onConfirm,
  onClose,
}: TweetAiCropModalProps): ReactElement | null {
  const { t } = useTasksMessages();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const gestureRef = useRef<ActiveGesture | null>(null);
  const wasOpenRef = useRef(false);

  const validInitial = useMemo(
    () => findMatchingBox(initialCropBox, sourceImages),
    [initialCropBox, sourceImages],
  );
  const validOriginal = useMemo(
    () => findMatchingBox(originalAiCropBox, sourceImages),
    [originalAiCropBox, sourceImages],
  );

  const [activeImageIndex, setActiveImageIndex] = useState<number>(
    () => validInitial?.imageIndex ?? validOriginal?.imageIndex ?? sourceImages[0]?.index ?? 0,
  );
  const [draftBox, setDraftBox] = useState<TweetAiCropBox | null>(() => validInitial);
  const [isInteracting, setIsInteracting] = useState(false);

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (!open) {
      gestureRef.current = null;
      setIsInteracting(false);
      return;
    }
    if (!wasOpen) {
      const nextBox = findMatchingBox(initialCropBox, sourceImages);
      const fallbackOriginal = findMatchingBox(originalAiCropBox, sourceImages);
      setDraftBox(nextBox);
      setActiveImageIndex(nextBox?.imageIndex ?? fallbackOriginal?.imageIndex ?? sourceImages[0]?.index ?? 0);
      gestureRef.current = null;
      setIsInteracting(false);
    }
  }, [open, initialCropBox, originalAiCropBox, sourceImages]);

  const activeImage = useMemo(
    () => sourceImages.find(img => img.index === activeImageIndex) ?? sourceImages[0] ?? null,
    [sourceImages, activeImageIndex],
  );

  const visibleBox = draftBox && activeImage && draftBox.imageIndex === activeImage.index
    ? draftBox
    : null;

  const boxBelongsToAnotherImage = Boolean(
    draftBox && activeImage && draftBox.imageIndex !== activeImage.index,
  );
  const boxOwnerImage = useMemo(
    () => (draftBox ? sourceImages.find(img => img.index === draftBox.imageIndex) ?? null : null),
    [draftBox, sourceImages],
  );

  const getStageRect = (): DOMRect | null => {
    const rect = imageRef.current?.getBoundingClientRect() ?? stageRef.current?.getBoundingClientRect() ?? null;
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return rect;
  };

  const startHandleDrag = (
    handle: CropDragHandle,
    event: ReactPointerEvent<HTMLElement>,
  ) => {
    if (!visibleBox || event.button > 0) return;
    const rect = getStageRect();
    if (!rect) return;
    event.preventDefault();
    event.stopPropagation();

    try {
      stageRef.current?.setPointerCapture(event.pointerId);
    } catch {
      // Ignore environments where synthetic pointers cannot be captured.
    }

    gestureRef.current = {
      kind: 'drag',
      pointerId: event.pointerId,
      handle,
      startBox: visibleBox,
      startClientX: event.clientX,
      startClientY: event.clientY,
      rect,
    };
    setIsInteracting(true);
  };

  const handleStagePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!activeImage || event.button > 0) return;
    const rect = getStageRect();
    if (!rect) return;
    event.preventDefault();

    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Ignore environments where synthetic pointers cannot be captured.
    }

    const startXNorm = clampNorm(((event.clientX - rect.left) / rect.width) * 1000);
    const startYNorm = clampNorm(((event.clientY - rect.top) / rect.height) * 1000);
    gestureRef.current = {
      kind: 'draw',
      pointerId: event.pointerId,
      imageIndex: activeImage.index,
      startXNorm,
      startYNorm,
      rect,
    };
    setIsInteracting(true);
  };

  const handleStagePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    event.preventDefault();

    if (gesture.kind === 'drag') {
      const dxNorm = ((event.clientX - gesture.startClientX) / gesture.rect.width) * 1000;
      const dyNorm = ((event.clientY - gesture.startClientY) / gesture.rect.height) * 1000;
      setDraftBox(applyCropBoxDrag(gesture.startBox, gesture.handle, dxNorm, dyNorm));
      return;
    }

    const endXNorm = clampNorm(((event.clientX - gesture.rect.left) / gesture.rect.width) * 1000);
    const endYNorm = clampNorm(((event.clientY - gesture.rect.top) / gesture.rect.height) * 1000);
    const nextBox = cropBoxFromPointerRect(
      gesture.imageIndex,
      gesture.startXNorm,
      gesture.startYNorm,
      endXNorm,
      endYNorm,
    );
    if (nextBox) {
      setDraftBox(nextBox);
    }
  };

  const finishGesture = (event: ReactPointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    gestureRef.current = null;
    setIsInteracting(false);
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore release errors on synthetic pointers.
    }
  };

  const handleBoxKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!visibleBox) return;
    const step = event.shiftKey ? 25 : 10;
    let dx = 0;
    let dy = 0;
    if (event.key === 'ArrowLeft') dx = -step;
    else if (event.key === 'ArrowRight') dx = step;
    else if (event.key === 'ArrowUp') dy = -step;
    else if (event.key === 'ArrowDown') dy = step;
    else return;
    event.preventDefault();
    setDraftBox(applyCropBoxDrag(visibleBox, 'move', dx, dy));
  };

  const handleRestoreOriginal = () => {
    if (!validOriginal) return;
    setActiveImageIndex(validOriginal.imageIndex);
    setDraftBox(validOriginal);
  };

  const ratioLabel = useMemo(() => {
    if (!draftBox) return t('aiCropNoSelection');
    const widthPct = Math.max(1, Math.round((draftBox.xmax - draftBox.xmin) / 10));
    const heightPct = Math.max(1, Math.round((draftBox.ymax - draftBox.ymin) / 10));
    return t('aiCropSelectionPct', { w: widthPct, h: heightPct });
  }, [draftBox, t]);

  const canRestoreOriginal = Boolean(
    validOriginal && (
      !draftBox
      || draftBox.imageIndex !== validOriginal.imageIndex
      || draftBox.xmin !== validOriginal.xmin
      || draftBox.ymin !== validOriginal.ymin
      || draftBox.xmax !== validOriginal.xmax
      || draftBox.ymax !== validOriginal.ymax
    ),
  );

  return (
    <Dialog open={open} onOpenChange={nextOpen => { if (!nextOpen) onClose(); }}>
      <DialogContent
        size="lg"
        scene={scene}
        closeLabel={t('aiCropCloseAria')}
        className="tweet-ai-crop-dialog"
      >
        <DialogHeader>
          <DialogTitle className="tweet-ai-crop-title">
            <Crop size={16} aria-hidden="true" />
            <span>{t('aiCropTitle')}</span>
          </DialogTitle>
          <DialogDescription>
            {productName.trim()
              ? t('aiCropDescForProduct', { name: productName.trim() })
              : t('aiCropDescGeneric')}
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="tweet-ai-crop-body">
          {sourceImages.length > 1 && (
            <div className="tweet-ai-crop-thumbs" role="tablist" aria-label={t('aiCropSwitchImageAria')}>
              {sourceImages.map((img, pos) => {
                const isActive = activeImage?.index === img.index;
                const ownsBox = draftBox?.imageIndex === img.index;
                const label = img.label || t('aiCropImageShort', { index: pos + 1 });
                return (
                  <button
                    key={img.index}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    className="tweet-ai-crop-thumb"
                    data-active={isActive ? '' : undefined}
                    data-has-box={ownsBox ? '' : undefined}
                    onClick={() => setActiveImageIndex(img.index)}
                  >
                    <img src={img.previewUrl} alt={label} draggable={false} />
                    <span className="tweet-ai-crop-thumb-label">{label}</span>
                    {ownsBox && <span className="tweet-ai-crop-thumb-dot" title={t('aiCropOwnerImageTitle')} />}
                  </button>
                );
              })}
            </div>
          )}

          <div className="tweet-ai-crop-status-bar">
            <span className="tweet-ai-crop-ratio ui-num">{ratioLabel}</span>
            {boxBelongsToAnotherImage && boxOwnerImage && (
              <button
                type="button"
                className="tweet-ai-crop-jump"
                onClick={() => setActiveImageIndex(boxOwnerImage.index)}
              >
                {t('aiCropBoxInOtherImage', { label: boxOwnerImage.label || t('aiCropImageShort', { index: boxOwnerImage.index + 1 }) })}
              </button>
            )}
            {!draftBox && (
              <span className="tweet-ai-crop-tip">{t('aiCropDragHint')}</span>
            )}
          </div>

          {activeImage ? (
            <div className="tweet-ai-crop-stage-wrap">
              <div
                ref={stageRef}
                className="tweet-ai-crop-stage"
                data-interacting={isInteracting ? '' : undefined}
                onPointerDown={handleStagePointerDown}
                onPointerMove={handleStagePointerMove}
                onPointerUp={finishGesture}
                onPointerCancel={finishGesture}
              >
                <img
                  ref={imageRef}
                  src={activeImage.previewUrl}
                  alt={activeImage.label || t('aiCropOriginalAlt')}
                  className="tweet-ai-crop-image"
                  draggable={false}
                />
                <div className="tweet-ai-crop-scrim" aria-hidden="true">
                  {visibleBox && (
                    <div
                      className="tweet-ai-crop-scrim-cutout"
                      style={{
                        left: `${visibleBox.xmin / 10}%`,
                        top: `${visibleBox.ymin / 10}%`,
                        width: `${(visibleBox.xmax - visibleBox.xmin) / 10}%`,
                        height: `${(visibleBox.ymax - visibleBox.ymin) / 10}%`,
                      }}
                    />
                  )}
                </div>
                <div className="tweet-ai-crop-overlay">
                  {visibleBox && (
                    <div
                      role="application"
                      tabIndex={0}
                      aria-label={t('aiCropBoxAria')}
                      className="tweet-ai-crop-box"
                      style={{
                        left: `${visibleBox.xmin / 10}%`,
                        top: `${visibleBox.ymin / 10}%`,
                        width: `${(visibleBox.xmax - visibleBox.xmin) / 10}%`,
                        height: `${(visibleBox.ymax - visibleBox.ymin) / 10}%`,
                      }}
                      onPointerDown={event => startHandleDrag('move', event)}
                      onKeyDown={handleBoxKeyDown}
                    >
                      <div className="tweet-ai-crop-grid" aria-hidden="true" />
                      {RESIZE_HANDLES.map(({ handle, labelKey }) => (
                        <button
                          key={handle}
                          type="button"
                          tabIndex={-1}
                          aria-label={t(labelKey)}
                          className={`tweet-ai-crop-handle tweet-ai-crop-handle--${handle}`}
                          onPointerDown={event => startHandleDrag(handle, event)}
                        />
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <p className="tweet-ai-crop-empty">{t('aiCropNoImages')}</p>
          )}
        </DialogBody>

        <DialogFooter className="tweet-ai-crop-footer">
          <div className="tweet-ai-crop-footer-left">
            {validOriginal && (
              <Button
                variant="ghost"
                size="sm"
                scene={scene}
                disabled={!canRestoreOriginal}
                onClick={handleRestoreOriginal}
              >
                <RotateCcw size={14} aria-hidden="true" />
                <span>{t('aiCropResetAiBox')}</span>
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              scene={scene}
              className="tweet-ai-crop-remove-btn"
              onClick={() => onConfirm(null)}
            >
              <Trash2 size={14} aria-hidden="true" />
              <span>{t('aiCropRemoveThumb')}</span>
            </Button>
          </div>
          <div className="tweet-ai-crop-footer-right">
            <Button variant="secondary" size="sm" scene={scene} onClick={onClose}>
              {t('commonCancel')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              scene={scene}
              disabled={!draftBox}
              onClick={() => onConfirm(draftBox)}
            >
              <Check size={14} aria-hidden="true" />
              <span>{t('aiCropConfirmBtn')}</span>
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default TweetAiCropModal;
