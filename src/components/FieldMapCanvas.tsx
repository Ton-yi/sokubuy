import { memo, useMemo, useState, type CSSProperties, type MouseEvent } from 'react';
import { boothHitPolygon, hitTestBooth, type BoothUnit, type EventMapSnapshot } from '../domain/index.ts';
import type { FieldJoinedBooth } from '../lib/field-joined-booths.ts';
import { fieldMapCanvasSize } from '../lib/field-map-camera.ts';
import {
  defaultFieldRouteArrowStyle,
  fieldRouteCollinearCurveSetting,
  fieldRouteCurrentSegmentSetting,
  fieldRouteSkipCloseDistanceUnits,
  resolveFieldRouteSegmentOpacities,
} from '../lib/field-route-arrow-style.ts';
import {
  fieldRouteActiveSegmentIndex,
  fieldRouteArrowEndpoints,
  fieldRouteArrowMetrics,
  fieldRouteMapGeometry,
  fieldRouteSegmentShapes,
  shouldSkipCloseFieldRouteSegment,
  type FieldMapRoute,
} from '../lib/field-route-map.ts';
import {
  fieldBoothTaskCount,
  isFieldMapLowZoomOutline,
  partitionFieldMapBooths,
  visibleFieldMapBooths,
} from '../lib/field-map-sparse.ts';
import { MIN_READABLE_PRIORITY_LABEL_PX, type LabelViewportBounds } from '../lib/map-label-culling.ts';
import MapBoothLabels from './MapBoothLabels.tsx';
import { useMapSvgSize } from './useMapSvgSize.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';

export interface FieldMapBackground { url?: string; width: number; height: number; opacity: number }

export interface FieldMapHighlightPaint {
  /** Original `#rrggbb` / `#rrggbbaa` fill, kept verbatim so the user opacity is preserved. */
  fill: string;
  /** Opaque `#rrggbb` base color used for the same-hue inner frame. */
  stroke: string;
  /** Fill alpha in 0–1. */
  alpha: number;
  /** Frame alpha: floored so faint fills stay identifiable, capped so dense fills keep a visible edge. */
  strokeOpacity: number;
}

const HIGHLIGHT_HEX = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i;

/** Shared by the live map and the settings preview so both render the same fill + frame language. */
export function fieldMapHighlightPaint(color: string | undefined): FieldMapHighlightPaint | undefined {
  const match = color ? HIGHLIGHT_HEX.exec(color) : null;
  if (!color || !match) return undefined;
  const alpha = match[2] ? parseInt(match[2], 16) / 255 : 1;
  return { fill: color, stroke: `#${match[1]}`, alpha, strokeOpacity: Math.max(0.55, Math.min(0.95, alpha + 0.35)) };
}

interface Props {
  map: EventMapSnapshot;
  zoom: number;
  labelZoom?: number;
  labelScale?: number;
  published: boolean;
  background?: FieldMapBackground;
  tone: (code: string) => string;
  requestCount: (code: string) => number;
  requestLabel?: (code: string, count: number) => string;
  joinedBooths?: ReadonlyMap<string, FieldJoinedBooth>;
  open: (code: string, opener: SVGElement) => void;
  managed?: boolean;
  /** Pointer gestures belong to the camera, independently of whether empty booths are selectable. */
  cameraControlled?: boolean;
  highlight?: (code: string) => string | undefined;
  route?: FieldMapRoute;
  backgroundOpacity?: number;
  showPrefixOverride?: boolean;
  viewportBounds?: LabelViewportBounds;
  activeCodes?: ReadonlySet<string>;
}

type BoothTargetsProps = Pick<Props, 'map' | 'published' | 'tone' | 'requestCount' | 'requestLabel' | 'open' | 'managed' | 'cameraControlled' | 'highlight'> & {
  units: readonly BoothUnit[];
  width: number; height: number; joinedByHalf: ReadonlyMap<string, FieldJoinedBooth>;
  routeCodes?: ReadonlySet<string>;
  currentRouteCode?: string;
  /** A loaded floorplan image is drawn under the booths. */
  hasBackground?: boolean;
  pixelsPerUnit?: number;
};

/** Barely tinted fill for outline LOD so the floorplan's own booth numbers stay legible underneath. */
const OUTLINE_LOD_ACTIVE_FILL = 'rgba(37, 99, 235, 0.12)';

const FieldBoothTargets = memo(function FieldBoothTargets({ map, units, width, height, joinedByHalf, published, tone,
  requestCount, requestLabel, open, managed, cameraControlled, highlight, routeCodes, currentRouteCode,
  hasBackground = false, pixelsPerUnit = 0 }: BoothTargetsProps) {
  const { t } = useFieldDeepMessages();
  const outlineEnabled = Boolean(published && !managed && hasBackground && pixelsPerUnit > 0);

  function clickBooth(event: MouseEvent<SVGGElement>, code: string) {
    if (cameraControlled && event.detail > 0) return;
    const transform = published && event.detail > 0 ? event.currentTarget.ownerSVGElement?.getScreenCTM() : null;
    if (!transform) { open(code, event.currentTarget); return; }
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(transform.inverse());
    // The domain geometry also resolves points on the shared diagonal seam.
    const hit = hitTestBooth(map, { x: point.x / width, y: point.y / height });
    if (!hit) return;
    const joined = joinedByHalf.get(hit.id);
    const hitCode = joined?.code ?? hit.code;
    if (managed || fieldBoothTaskCount(hitCode, requestCount, joined) > 0) open(hitCode, event.currentTarget);
  }

  function shape(unit: BoothUnit, fill: string | undefined, paint: FieldMapHighlightPaint | undefined, outlineLod: boolean) {
    const area = unit.hitArea;
    const polygon = boothHitPolygon(area);
    // The frame color travels as custom properties so stylesheet hover/focus strokes still win.
    const style: CSSProperties | undefined = outlineLod
      ? paint ? {
        fill: `${paint.stroke}24`,
        '--field-highlight-stroke': paint.stroke,
        '--field-highlight-stroke-opacity': '0.96',
      } as CSSProperties : { fill: OUTLINE_LOD_ACTIVE_FILL }
      : paint ? {
        fill: paint.fill,
        '--field-highlight-stroke': paint.stroke,
        '--field-highlight-stroke-opacity': paint.strokeOpacity.toFixed(2),
      } as CSSProperties : fill ? { fill } : undefined;
    const appearance = {
      style, 'data-field-shape': true, 'data-field-highlighted': paint ? 'true' : undefined,
      'data-field-lod': outlineLod ? 'outline' : undefined,
    };
    return polygon ? <polygon key={unit.id} {...appearance} points={polygon.map(point => `${point.x * width},${point.y * height}`).join(' ')} vectorEffect="non-scaling-stroke" />
      : <rect key={unit.id} {...appearance} x={area.x * width} y={area.y * height} width={area.width * width} height={area.height * height}
        rx={published ? undefined : 12} vectorEffect={published || managed ? 'non-scaling-stroke' : undefined} />;
  }

  return <>{units.map(unit => {
        const joined = joinedByHalf.get(unit.id);
        if (joined && unit.id !== joined.halves[0].id) return null;
        const code = joined?.code ?? unit.code;
        const area = joined?.area ?? unit.hitArea;
        const count = fieldBoothTaskCount(code, requestCount, joined);
        const interactive = !published || managed || count > 0;
        const routeStop = routeCodes?.has(code) ? code === currentRouteCode ? 'current' : 'included' : undefined;
        const fill = routeCodes
          ? routeStop ? highlight?.(code) ?? (routeStop === 'current' ? '#d6362c96' : '#d66b4152') : undefined
          : highlight?.(code);
        const paint = fieldMapHighlightPaint(fill);
        // Only active booths reach here at low zoom; empty ones were already left to the floorplan.
        const outlineLod = outlineEnabled && isFieldMapLowZoomOutline(area, { width, height }, pixelsPerUnit);
        return <g key={unit.id} data-field-booth={code} data-field-route-stop={routeStop}
          data-field-lod={outlineLod ? 'outline' : undefined}
          className={`field-booth field-booth-${tone(code)}${joined ? ' field-booth-joined' : ''}`}
          {...(interactive ? {
            role: 'button', tabIndex: 0,
            'aria-label': `${code}${joined ? t('mapCanvasJoinedAria') : ''}，${requestLabel?.(code, count) ?? t('mapCanvasDemandCount', { count })}`,
            onClick: event => clickBooth(event, code),
            onKeyDown: event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(code, event.currentTarget); } },
          } : { pointerEvents: 'none', 'aria-hidden': true })}>
          {joined ? <>
            {joined.halves.map(half => shape(half, fill, paint, outlineLod))}
            <rect className="field-booth-joined-outline" x={area.x * width} y={area.y * height} width={area.width * width}
              height={area.height * height} vectorEffect="non-scaling-stroke" />
          </> : shape(unit, fill, paint, outlineLod)}
        </g>;
      })}</>;
});

export default memo(function FieldMapCanvas({ map, zoom, labelZoom = zoom, labelScale, published, background, tone, requestCount,
  requestLabel, joinedBooths, open, managed = false, cameraControlled = false, highlight, route, backgroundOpacity, showPrefixOverride, viewportBounds, activeCodes }: Props) {
  const { t } = useFieldDeepMessages();
  const [failedUrl, setFailedUrl] = useState<string>();
  const canvas = useMemo(() => fieldMapCanvasSize(background), [background]);
  const { width, height } = canvas;
  const imageUrl = background?.url;
  const effectiveBgOpacity = (background?.opacity ?? 1) * (backgroundOpacity ?? 1);
  const hasBackground = Boolean(imageUrl && failedUrl !== imageUrl && effectiveBgOpacity > 0);
  const [svgRef, svgSize] = useMapSvgSize(!cameraControlled);
  const live = published && !managed;
  const joinedByHalf = useMemo(() => {
    const result = new Map<string, FieldJoinedBooth>();
    for (const joined of joinedBooths?.values() ?? []) {
      for (const half of joined.halves) result.set(half.id, joined);
    }
    return result;
  }, [joinedBooths]);
  const labelUnits = useMemo(() => joinedByHalf.size ? map.units.flatMap(unit => {
    const joined = joinedByHalf.get(unit.id);
    if (!joined) return [unit];
    const [first, second] = joined.halves;
    if (unit.id !== first.id) return [];
    const suffix = first.suffix === 'a' && second.suffix === 'b' ? 'ab' : '·' + String(second.number).padStart(map.numbering.numberWidth, '0');
    return [{ ...unit, code: joined.code, suffix, hitArea: joined.area }];
  }) : map.units, [map.units, map.numbering.numberWidth, joinedByHalf]);
  const routeStops = route?.stops;
  const routeGeometry = useMemo(() => routeStops && fieldRouteMapGeometry(map.units, joinedBooths, routeStops), [map.units, joinedBooths, routeStops]);
  // Route stops are always active booths, so a resolved stop is never culled from `visibleUnits`.
  const currentRouteStop = route?.currentIndex === undefined ? undefined : routeGeometry?.positions[route.currentIndex];
  const currentRouteCode = currentRouteStop?.code;
  const pixelsPerUnit = labelScale ?? svgSize.width / width;
  const arrowStyle = route?.arrowStyle ?? defaultFieldRouteArrowStyle;
  const routeScale = pixelsPerUnit || 1;
  // The beacon rings enclose the booth, but never shrink below 16 screen pixels at overview zoom.
  const beaconRadius = currentRouteStop
    ? Math.max(Math.hypot(currentRouteStop.area.width * width, currentRouteStop.area.height * height) / 2, 16 / routeScale) : 0;
  const arrowMetrics = fieldRouteArrowMetrics(arrowStyle);
  const routeLines = useMemo(() => {
    if (!routeGeometry) return undefined;
    // Styles stored before the collinear fields existed (or cloud copies without them) curve with the defaults.
    const curve = fieldRouteCollinearCurveSetting(arrowStyle);
    const skipCloseUnits = fieldRouteSkipCloseDistanceUnits(arrowStyle);
    const shapeStyle = { ...arrowStyle, collinearCurveDirection: curve.direction, collinearCurveAmount: curve.amount };
    return routeGeometry.segments.flatMap(segment => {
      if (shouldSkipCloseFieldRouteSegment(segment.distanceUnits, skipCloseUnits)) return [];
      const endpoints = fieldRouteArrowEndpoints(segment, canvas, routeScale, arrowStyle, arrowMetrics.minArrowPixels);
      const shapes = fieldRouteSegmentShapes(endpoints, canvas, routeScale, shapeStyle, segment.collinear);
      return shapes ? [{ index: segment.index, ...shapes }] : [];
    });
  }, [routeGeometry, canvas, routeScale, arrowStyle, arrowMetrics.minArrowPixels]);

  const startCapFill = arrowStyle.startCapColor ?? arrowStyle.color;
  const arrowHeadFill = arrowStyle.arrowHeadColor ?? arrowStyle.color;
  // The incoming leg arriving at the current stop (previous → current) is emphasized;
  // stop 0 has no predecessor so all legs remain at the base opacity.
  const activeSegmentIndex = fieldRouteActiveSegmentIndex(route?.currentIndex);
  const hasCurrentSegment = Boolean(routeLines && activeSegmentIndex !== undefined
    && routeLines.some(line => line.index === activeSegmentIndex));
  const segmentOpacities = resolveFieldRouteSegmentOpacities(arrowStyle, hasCurrentSegment);
  const currentSegmentSetting = fieldRouteCurrentSegmentSetting(arrowStyle);
  // Paint the current leg last so it sits on top of the dimmed legs it may cross.
  const orderedRouteLines = routeLines && segmentOpacities.activeHighlight
    ? [...routeLines.filter(line => line.index !== activeSegmentIndex), ...routeLines.filter(line => line.index === activeSegmentIndex)]
    : routeLines;
  const routeCodes = routeGeometry?.codes;
  const partition = useMemo(() => partitionFieldMapBooths({
    units: map.units,
    published: live,
    joinedByHalf,
    isActive: code => Boolean(
      requestCount(code) > 0
      || highlight?.(code)
      || routeCodes?.has(code)
      || activeCodes?.has(code),
    ),
  }), [map.units, live, joinedByHalf, requestCount, highlight, routeCodes, activeCodes]);
  const visibleUnits = useMemo(() => live
    ? visibleFieldMapBooths(map.units, partition, joinedByHalf, canvas, viewportBounds, pixelsPerUnit, { hasBackground })
    : partition.activeUnits, [live, map.units, partition, joinedByHalf, canvas, viewportBounds, pixelsPerUnit, hasBackground]);
  const renderedCodes = useMemo(() => live ? new Set(visibleUnits.map(unit => joinedByHalf.get(unit.id)?.code ?? unit.code)) : undefined,
    [live, visibleUnits, joinedByHalf]);

  return <>
    {imageUrl && failedUrl === imageUrl && <p className="field-background-note" role="status">{t('mapCanvasBgUnavailable')}</p>}
    <svg ref={svgRef} className={`field-map${published ? ' field-map-published' : ''}${cameraControlled ? ' field-map-managed' : ''}`} viewBox={`0 0 ${width} ${height}`}
      style={cameraControlled ? undefined : { width: `${zoom * 100}%`, aspectRatio: `${width} / ${height}` }} aria-label={route ? t('mapCanvasRouteAria') : t('mapCanvasDefaultAria')}>
      {published ? <>
        <rect width={width} height={height} className="field-published-canvas" />
        {imageUrl && failedUrl !== imageUrl && <image href={imageUrl} width={width} height={height} preserveAspectRatio="none"
          opacity={effectiveBgOpacity} onError={() => setFailedUrl(imageUrl)} />}
      </> : <>
        <rect className="field-hall" x="35" y="55" width="930" height="880" rx="24" />
        <text className="field-map-caption" x="80" y="130">{t('mapCanvasEastHall')}</text>
        <path className="field-aisle" d="M80 510H920" /><text className="field-aisle-label" x="500" y="540" textAnchor="middle">{t('mapCanvasAisle')}</text>
      </>}
      <FieldBoothTargets map={map} units={visibleUnits} width={width} height={height} joinedByHalf={joinedByHalf} published={published} tone={tone}
        requestCount={requestCount} requestLabel={requestLabel} open={open} managed={managed} cameraControlled={cameraControlled} highlight={highlight}
        routeCodes={routeCodes} currentRouteCode={currentRouteCode} hasBackground={hasBackground} pixelsPerUnit={pixelsPerUnit} />
      {/* With an active highlight each leg carries its own opacity; a layer opacity would cap the current leg. */}
      {orderedRouteLines && orderedRouteLines.length > 0 && <g aria-hidden="true" pointerEvents="none"
        opacity={segmentOpacities.activeHighlight ? undefined : arrowStyle.opacity / 100}
        data-field-route-layer=""
        data-field-route-highlight-current={currentSegmentSetting.highlight ? 'true' : 'false'}
        data-field-route-current-opacity={currentSegmentSetting.opacity}
        data-field-route-color={arrowStyle.color}
        data-field-route-head={arrowStyle.arrowHead}
        data-field-route-head-color={arrowHeadFill}
        data-field-route-start-cap={arrowStyle.startCap}
        data-field-route-start-cap-size={arrowStyle.startCapSize}
        data-field-route-start-cap-color={startCapFill}
        data-field-route-pattern={arrowStyle.pattern}>
        {orderedRouteLines.map(({ index, x1, y1, x2, y2, strokeWidth, arrowHeadPath, startCap, curvePath }) => {
          const dash = arrowStyle.pattern === 'dashed' ? `${strokeWidth * 3} ${strokeWidth * 2.4}` : undefined;
          const isCurrent = index === activeSegmentIndex;
          return <g key={index} data-field-route-segment={index}
            data-field-route-segment-state={segmentOpacities.activeHighlight ? isCurrent ? 'current' : 'dimmed' : undefined}
            opacity={segmentOpacities.activeHighlight
              ? isCurrent ? segmentOpacities.currentOpacity : segmentOpacities.otherOpacity
              : undefined}>
            {curvePath
              ? <path d={curvePath} fill="none" stroke={arrowStyle.color} strokeWidth={strokeWidth} strokeDasharray={dash}
                vectorEffect="non-scaling-stroke" data-field-route-curve="true" />
              : <line x1={x1} y1={y1} x2={x2} y2={y2}
                stroke={arrowStyle.color} strokeWidth={strokeWidth} strokeDasharray={dash} vectorEffect="non-scaling-stroke" />}
            {startCap?.kind === 'circle' && <circle data-field-route-start-cap="circle"
              cx={startCap.cx} cy={startCap.cy} r={startCap.r} fill={startCapFill} />}
            {startCap?.kind === 'square' && <polygon data-field-route-start-cap="square"
              points={startCap.points} fill={startCapFill} />}
            {arrowHeadPath && <path data-field-route-head-shape={arrowStyle.arrowHead}
              d={arrowHeadPath} fill={arrowHeadFill} />}
          </g>;
        })}
      </g>}
      {/* Keyed per stop: a stop change remounts it and plays the pulse once; pan and zoom only re-render it. */}
      {currentRouteStop && <g key={`${map.id}:${currentRouteStop.code}`} className="field-map-target-beacon" pointerEvents="none" aria-hidden="true"
        fill="none" stroke={arrowStyle.color} strokeWidth={2.5}>
        {[beaconRadius, beaconRadius * 0.7].map((r, ring) => <circle key={ring} r={r}
          cx={currentRouteStop.point.x * width} cy={currentRouteStop.point.y * height} vectorEffect="non-scaling-stroke" />)}
      </g>}
      {visibleUnits.length > 0 && <MapBoothLabels key={map.id} units={labelUnits} canvas={canvas} numbering={map.numbering} labelStyle={map.labelStyle}
        cellLabelStyles={map.cellLabelStyles} showPrefixOverride={showPrefixOverride} zoom={labelZoom}
        pixelsPerUnit={pixelsPerUnit} viewportBounds={viewportBounds} priorityCodes={partition.sparse || (live && hasBackground) ? partition.activeCodes : undefined}
        renderedCodes={renderedCodes} minPriorityReadablePx={live && hasBackground ? MIN_READABLE_PRIORITY_LABEL_PX : 0}
        className="field-map-labels" />}
      {!published && <text className="field-map-exit" x="500" y="895" textAnchor="middle">{t('mapCanvasEntrance')}</text>}
    </svg>
  </>;
});
