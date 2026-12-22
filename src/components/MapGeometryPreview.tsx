import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { boothHitPolygon, generateBoothUnits } from '../domain/booths.ts';
import type { MapTemplateFile } from '../domain/map-template-file.ts';
import { draftBoothCount, draftCellCount, type CloudMapDraft } from '../lib/cloud-map-drafts.ts';
import { fieldMapCanvasSize } from '../lib/field-map-camera.ts';
import { mapEditorFraming, mapFitScale } from '../lib/map-editor-zoom.ts';
import MapBoothLabels from './MapBoothLabels.tsx';
import { useMapSvgSize } from './useMapSvgSize.ts';
import { useMapsMessages } from '../i18n/maps.ts';

const countBooths = (file: MapTemplateFile) => file.cells.reduce((count, cell) => count + (cell.split === 'double' ? 2 : 1), 0);
const COMPACT_PATH_THRESHOLD = 200;

function roundCoord(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

// Shared concurrency limiter so visible cards fetch geometry smoothly without spiking DB load.
const MAX_CONCURRENT_PREVIEW_FETCHES = 2;
let activePreviewFetches = 0;
const previewFetchQueue: Array<() => void> = [];

function pumpPreviewQueue() {
  while (activePreviewFetches < MAX_CONCURRENT_PREVIEW_FETCHES && previewFetchQueue.length > 0) {
    const next = previewFetchQueue.shift();
    if (next) next();
  }
}

function schedulePreviewFetch<T>(run: () => Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
    };
    const start = () => {
      if (settled) return;
      if (signal.aborted) {
        finish();
        reject(signal.reason);
        pumpPreviewQueue();
        return;
      }
      activePreviewFetches++;
      run().then(value => {
        finish();
        resolve(value);
      }, error => {
        finish();
        reject(error);
      }).finally(() => {
        activePreviewFetches--;
        pumpPreviewQueue();
      });
    };
    const onAbort = () => {
      const idx = previewFetchQueue.indexOf(start);
      if (idx >= 0) previewFetchQueue.splice(idx, 1);
      finish();
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (activePreviewFetches < MAX_CONCURRENT_PREVIEW_FETCHES) {
      start();
    } else {
      previewFetchQueue.push(start);
    }
  });
}

/** Renders the saved geometry, including actual a/b split directions. No preview data is synthesized. */
export const MapGeometryPreview = memo(function MapGeometryPreview({ file, large = false }: { file: MapTemplateFile; large?: boolean }) {
  const { t } = useMapsMessages();
  const shapes = useMemo(() => file.cells.flatMap((cell, index) => {
    try { return generateBoothUnits([cell], file.numbering).map(unit => ({ unit, key: `${index}:${unit.id}` })); }
    catch { return [{ unit: { id: cell.id, cellId: cell.id, prefix: cell.prefix, number: cell.number, suffix: '', code: '', hitArea: cell.geometry }, key: `${index}:raw` }]; }
  }), [file]);
  const [svgRef, svgSize] = useMapSvgSize(large);
  const canvas = useMemo(() => fieldMapCanvasSize(file.background), [file.background]);
  const { width, height } = canvas;
  const useSinglePath = shapes.length > COMPACT_PATH_THRESHOLD;
  const compactPath = useMemo(() => {
    if (!useSinglePath) return '';
    const parts: string[] = [];
    for (const { unit } of shapes) {
      const area = unit.hitArea;
      const polygon = boothHitPolygon(area);
      if (polygon) {
        parts.push(
          `M${roundCoord(polygon[0].x * width)} ${roundCoord(polygon[0].y * height)}`
          + `L${roundCoord(polygon[1].x * width)} ${roundCoord(polygon[1].y * height)}`
          + `L${roundCoord(polygon[2].x * width)} ${roundCoord(polygon[2].y * height)}Z`,
        );
      } else {
        parts.push(
          `M${roundCoord(area.x * width)} ${roundCoord(area.y * height)}`
          + `h${roundCoord(area.width * width)}v${roundCoord(area.height * height)}h${roundCoord(-area.width * width)}Z`,
        );
      }
    }
    return parts.join('');
  }, [shapes, useSinglePath, width, height]);
  const units = useMemo(() => large ? shapes.map(({ unit }) => unit).filter(unit => unit.code) : [], [large, shapes]);
  const cellLabelStyles = useMemo(() => large ? Object.fromEntries(file.cells.flatMap(cell =>
    cell.labelStyle ? [[cell.id, cell.labelStyle] as const] : [])) : undefined, [large, file.cells]);

  return <div className={`map-management-geometry${large ? ' is-large' : ''}`}>
    <svg ref={svgRef} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid meet" aria-label={t('geoSvgAria', { name: file.name, booths: countBooths(file) })} role="img">
      <rect className="map-management-canvas" width={width} height={height} />
      {useSinglePath ? <path className="map-management-booth" d={compactPath} /> : shapes.map(({ unit, key }) => {
        const area = unit.hitArea;
        const polygon = boothHitPolygon(area);
        return polygon ? <polygon key={key} className="map-management-booth" points={polygon.map(point => `${point.x * width},${point.y * height}`).join(' ')} />
          : <rect key={key} className="map-management-booth" x={area.x * width} y={area.y * height} width={area.width * width} height={area.height * height} />;
      })}
      {large && <MapBoothLabels units={units} canvas={canvas} numbering={file.numbering} labelStyle={file.labelStyle}
        cellLabelStyles={cellLabelStyles} zoom={mapEditorFraming} pixelsPerUnit={mapFitScale(svgSize, canvas)}
        viewportBounds={{ minX: 0, minY: 0, maxX: width, maxY: height }} />}
    </svg>
    {!file.cells.length && <span>{t('geoBlankEmpty')}</span>}
  </div>;
});

/**
 * Renders geometry immediately when cells are already present, or lazily loads
 * a single summary draft's geometry when scrolled into view (or immediately for large modal previews).
 */
export const LazyMapGeometryPreview = memo(function LazyMapGeometryPreview({
  draft,
  large = false,
  onLoadDraftFile,
}: {
  draft: CloudMapDraft;
  large?: boolean;
  onLoadDraftFile?: (draft: CloudMapDraft, signal: AbortSignal) => Promise<CloudMapDraft>;
}) {
  const { t } = useMapsMessages();
  const hostRef = useRef<HTMLDivElement>(null);
  const needsLoad = Boolean(draft.fileSummaryOnly && draftCellCount(draft) > 0 && onLoadDraftFile);
  const [visible, setVisible] = useState(large);
  const [loaded, setLoaded] = useState<{ key: string; file: MapTemplateFile }>();
  const [failed, setFailed] = useState<string>();
  const draftKey = `${draft.eventId ?? 'template'}:${draft.id}:${draft.revision}`;

  useEffect(() => {
    if (large || !needsLoad || visible) return;
    const node = hostRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: '120px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [large, needsLoad, visible]);

  useEffect(() => {
    if (!needsLoad || !visible || !onLoadDraftFile || loaded?.key === draftKey) return;
    const controller = new AbortController();
    const run = () => onLoadDraftFile(draft, controller.signal);
    const task = large ? run() : schedulePreviewFetch(run, controller.signal);
    void task.then(full => {
      if (!controller.signal.aborted) {
        setLoaded({ key: draftKey, file: full.file });
        setFailed(undefined);
      }
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(draftKey);
    });
    return () => controller.abort();
  }, [needsLoad, visible, onLoadDraftFile, draft, draftKey, large, loaded?.key]);

  if (!draft.fileSummaryOnly || draftCellCount(draft) === 0) {
    return <MapGeometryPreview file={draft.file} large={large} />;
  }
  if (loaded?.key === draftKey) {
    return <MapGeometryPreview file={loaded.file} large={large} />;
  }

  const canvas = fieldMapCanvasSize(draft.file.background);
  const booths = draftBoothCount(draft);
  return <div ref={hostRef} className={`map-management-geometry${large ? ' is-large' : ''}`}>
    <svg viewBox={`0 0 ${canvas.width} ${canvas.height}`} preserveAspectRatio="xMidYMid meet" aria-label={t('geoSvgAria', { name: draft.file.name, booths })} role="img">
      <rect className="map-management-canvas" width={canvas.width} height={canvas.height} />
    </svg>
    <span>{failed === draftKey ? t('geoPreviewUnavailable', { booths }) : large ? t('geoLoadingLarge', { booths }) : t('mgmtBoothCount', { count: booths })}</span>
  </div>;
});
