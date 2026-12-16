import { useEffect, useId, useRef, useState, type ChangeEvent, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { Monitor, Move, RotateCcw, Smartphone } from 'lucide-react';
import {
  createDefaultDualBannerCrop,
  createDefaultNormCrop,
  LANDSCAPE_ASPECT,
  moveNormCrop,
  PORTRAIT_ASPECT,
  scaleNormCropCentered,
  type DualAspectBannerCrop,
  type ImageAspectSize,
  type NormCropRect,
} from '../../lib/ux-lab-crop.ts';
import { FIXTURE_SOURCE_IMAGE_SIZE } from '../../lib/ux-lab-fixtures.ts';
import type { UxLabArtworkMotif, UxLabPalette } from '../../lib/ux-lab-types.ts';
import { CROP_MODES, CROP_RATIO_LABEL, CropLivePreviews, CropSourcePicker, type CropMode } from './D2CropPanels.tsx';
import { EventArtwork } from './EventArtwork.tsx';
import { createMediaUrl, measureImage, revokeMediaUrl } from './d2-media.ts';
import { useUxLabI18n } from './i18n.ts';

export type { CropMode };

const ASPECTS: Record<CropMode, number> = { landscape: LANDSCAPE_ASPECT, portrait: PORTRAIT_ASPECT };
const DEFAULT_SOURCE: ImageAspectSize = { width: FIXTURE_SOURCE_IMAGE_SIZE.width, height: FIXTURE_SOURCE_IMAGE_SIZE.height };
const KEY_STEP = 0.01;
const KEY_STEP_FAST = 0.05;
const KEY_ZOOM = 1.05;

export interface D2DualCropPreviewProps {
  value: DualAspectBannerCrop;
  onChange: (next: DualAspectBannerCrop) => void;
  palette: UxLabPalette;
  motif: UxLabArtworkMotif;
  bannerCode: string;
  /** Uploaded master image. URLs emitted through `onCustomUrlChange` are owned (and revoked) by the parent. */
  customUrl?: string;
  onCustomUrlChange?: (url?: string) => void;
  /** Natural pixel size of `customUrl`; the SVG samples always use the 4:3 fixture master. */
  sourceSize?: ImageAspectSize;
  onSourceSizeChange?: (size: ImageAspectSize) => void;
  onMotifChange?: (motif: UxLabArtworkMotif) => void;
  /** Blob URL factory so an editor session can track what it creates (defaults to the D2 registry). */
  createUrl?: (file: Blob) => string | undefined;
  previewTitle?: string;
  previewMeta?: string;
}

interface DragState { pointerId: number; x: number; y: number; width: number; height: number; start: NormCropRect; mode: CropMode }

const pct = (value: number) => `${(value * 100).toFixed(3)}%`;
const rectStyle = (rect: NormCropRect): CSSProperties =>
  ({ left: pct(rect.x), top: pct(rect.y), width: pct(rect.width), height: pct(rect.height) });

/**
 * One master image, two stored compositions. The active frame is dragged with pointer capture
 * (rAF-coalesced), nudged with arrow keys and resized around its center; the other ratio stays
 * visible as a dashed ghost so both crops can be balanced against the same source.
 */
export function D2DualCropPreview(props: D2DualCropPreviewProps) {
  const { value, onChange, palette, motif, bannerCode, customUrl, onCustomUrlChange, onSourceSizeChange } = props;
  const { t } = useUxLabI18n();
  const hintId = useId();
  const [mode, setMode] = useState<CropMode>('landscape');
  const [measured, setMeasured] = useState<ImageAspectSize | null>(null);
  const [dragging, setDragging] = useState(false);

  const size: ImageAspectSize = customUrl ? props.sourceSize ?? measured ?? DEFAULT_SOURCE : DEFAULT_SOURCE;
  const aspect = ASPECTS[mode];
  const rect = value[mode];
  const fullWidth = Math.max(createDefaultNormCrop(size, aspect, 1).width, 1e-6);
  const scalePct = Math.round(Math.min(1, rect.width / fullWidth) * 100);

  const latest = useRef({ value, onChange, size });
  latest.current = { value, onChange, size };
  const dragRef = useRef<DragState | null>(null);
  const pendingRef = useRef<{ x: number; y: number } | null>(null);
  const frameRef = useRef(0);

  useEffect(() => () => {
    if (frameRef.current && typeof window !== 'undefined') window.cancelAnimationFrame(frameRef.current);
  }, []);

  const commitRect = (target: CropMode, next: NormCropRect) => {
    const current = latest.current;
    current.onChange({ ...current.value, [target]: next });
  };

  const flush = () => {
    frameRef.current = 0;
    const drag = dragRef.current;
    const point = pendingRef.current;
    if (!drag || !point) return;
    const dx = (point.x - drag.x) / drag.width;
    const dy = (point.y - drag.y) / drag.height;
    commitRect(drag.mode, moveNormCrop(latest.current.size, drag.start, dx, dy, ASPECTS[drag.mode]));
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (dragRef.current) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, width: box.width, height: box.height, start: rect, mode };
    pendingRef.current = null;
    setDragging(true);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (event.pointerType === 'mouse' && (event.buttons & 1) === 0) {
      endDrag(event);
      return;
    }
    pendingRef.current = { x: event.clientX, y: event.clientY };
    if (!frameRef.current) frameRef.current = window.requestAnimationFrame(flush);
  };

  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (frameRef.current) window.cancelAnimationFrame(frameRef.current);
    flush();
    dragRef.current = null;
    pendingRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setDragging(false);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? KEY_STEP_FAST : KEY_STEP;
    const moves: Partial<Record<string, [number, number]>> = {
      ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step],
    };
    const delta = moves[event.key];
    if (delta) {
      event.preventDefault();
      commitRect(mode, moveNormCrop(size, rect, delta[0], delta[1], aspect));
    } else if (['+', '=', '-', '_'].includes(event.key)) {
      event.preventDefault();
      const factor = event.key === '-' || event.key === '_' ? 1 / KEY_ZOOM : KEY_ZOOM;
      commitRect(mode, scaleNormCropCentered(size, rect, factor, aspect));
    }
  };

  const onZoom = (event: ChangeEvent<HTMLInputElement>) => {
    const target = Number(event.target.value) / 100;
    const currentScale = rect.width / fullWidth;
    if (!Number.isFinite(target) || currentScale <= 0) return;
    commitRect(mode, scaleNormCropCentered(size, rect, target / currentScale, aspect));
  };

  /** Upload: read the real naturalWidth × naturalHeight, then reset both frames for that source. */
  const onFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !onCustomUrlChange) return;
    const url = (props.createUrl ?? createMediaUrl)(file);
    if (!url) return;
    try {
      const natural = await measureImage(url);
      setMeasured(natural);
      onSourceSizeChange?.(natural);
      onChange(createDefaultDualBannerCrop(natural));
      onCustomUrlChange(url);
    } catch {
      revokeMediaUrl(url);
    }
  };

  const dropCustom = () => {
    if (!customUrl) return;
    onCustomUrlChange?.(undefined);
    setMeasured(null);
    onSourceSizeChange?.(DEFAULT_SOURCE);
    onChange(createDefaultDualBannerCrop(DEFAULT_SOURCE));
  };

  /** Re-measure a previously saved upload so drag math always uses the true source ratio. */
  const onSourceLoad = (image: HTMLImageElement) => {
    const { naturalWidth: width, naturalHeight: height } = image;
    if (width > 0 && height > 0 && (width !== size.width || height !== size.height)) {
      setMeasured({ width, height });
      onSourceSizeChange?.({ width, height });
    }
  };

  return (
    <div className="ux-crop">
      <header className="ux-crop-head">
        <h3 className="ux-d2-block-title">{t('d2.crop.title')}</h3>
        <p className="ux-d2-hint">{t('d2.crop.subtitle')}</p>
      </header>
      <div className="ux-crop-layout">
        <div className="ux-crop-main">
          <div className="ux-seg ux-crop-modes" role="group" aria-label={t('d2.crop.stageLabel')}>
            {CROP_MODES.map(item => (
              <button key={item} type="button" aria-pressed={mode === item} onClick={() => setMode(item)}>
                {item === 'landscape' ? <Monitor size={15} aria-hidden="true" /> : <Smartphone size={15} aria-hidden="true" />}
                <span>{t(item === 'landscape' ? 'd2.crop.modeLandscape' : 'd2.crop.modePortrait')}</span>
              </button>
            ))}
          </div>
          <div className="ux-crop-stagewrap">
            <div
              className="ux-crop-stage"
              style={{ '--ux-crop-ratio': (size.width / size.height).toFixed(4) } as CSSProperties}
              role="group"
              tabIndex={0}
              aria-label={`${t('d2.crop.stageLabel')} · ${CROP_RATIO_LABEL[mode]}`}
              aria-describedby={hintId}
              data-dragging={dragging ? 'true' : 'false'}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onLostPointerCapture={endDrag}
              onKeyDown={onKeyDown}
            >
              {customUrl
                ? <img className="ux-crop-src" src={customUrl} alt="" draggable={false} onLoad={event => onSourceLoad(event.currentTarget)} />
                : <EventArtwork motif={motif} palette={palette} code={bannerCode} aspect="source" />}
              {CROP_MODES.map(item => (
                <div key={item} className="ux-crop-frame" data-active={item === mode ? 'true' : 'false'}
                  style={rectStyle(value[item])} aria-hidden="true">
                  {item === mode ? <><i data-c="tl" /><i data-c="tr" /><i data-c="bl" /><i data-c="br" /></> : null}
                  <span className="ux-crop-tag">{CROP_RATIO_LABEL[item]}</span>
                </div>
              ))}
            </div>
          </div>
          <p className="ux-d2-hint ux-crop-hint" id={hintId}>
            <Move size={13} aria-hidden="true" />
            <span>{t('d2.crop.dragHint')} · {t('d2.crop.keyboardHint')} · {t('d2.crop.ghostLegend')}</span>
          </p>
          <div className="ux-crop-tools">
            <label className="ux-crop-zoom">
              <span className="ux-label">{t('d2.crop.zoomLabel')} · {CROP_RATIO_LABEL[mode]} <b className="ux-num">{scalePct}%</b></span>
              <input type="range" min={20} max={100} step={1} value={scalePct} onChange={onZoom} />
            </label>
            <button type="button" className="ux-btn" onClick={() => onChange(createDefaultDualBannerCrop(size))}>
              <RotateCcw size={15} aria-hidden="true" />
              <span>{t('d2.crop.reset')}</span>
            </button>
          </div>
          <CropSourcePicker
            palette={palette}
            motif={motif}
            code={bannerCode}
            customUrl={customUrl}
            size={size}
            canUpload={Boolean(onCustomUrlChange)}
            onPickSample={next => { props.onMotifChange?.(next); dropCustom(); }}
            onFile={onFile}
            onRemoveCustom={dropCustom}
          />
        </div>
        <CropLivePreviews
          mode={mode}
          crop={value}
          palette={palette}
          motif={motif}
          code={bannerCode}
          customUrl={customUrl}
          title={props.previewTitle?.trim() || bannerCode.trim() || 'ソクバイ'}
          meta={props.previewMeta}
        />
      </div>
    </div>
  );
}

export default D2DualCropPreview;
