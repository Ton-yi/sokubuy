import { memo, useState, type MouseEvent } from 'react';
import { boothHitPolygon, boothLabelPoint, hitTestBooth, type BoothUnit, type EventMapSnapshot } from '../domain/index.ts';
import type { FieldJoinedBooth } from '../lib/field-joined-booths.ts';
import { fieldMapCanvasSize } from '../lib/field-map-camera.ts';

export interface FieldMapBackground { url?: string; width: number; height: number; opacity: number }

interface Props {
  map: EventMapSnapshot;
  zoom: number;
  published: boolean;
  background?: FieldMapBackground;
  tone: (code: string) => string;
  requestCount: (code: string) => number;
  requestLabel?: (code: string) => string;
  joinedBooths?: ReadonlyMap<string, FieldJoinedBooth>;
  open: (code: string, opener: SVGElement) => void;
  managed?: boolean;
  highlight?: (code: string) => string | undefined;
  backgroundOpacity?: number;
}

export default memo(function FieldMapCanvas({ map, zoom, published, background, tone, requestCount, requestLabel, joinedBooths, open,
  managed = false, highlight, backgroundOpacity }: Props) {
  const [failedUrl, setFailedUrl] = useState<string>();
  const { width, height } = fieldMapCanvasSize(background);
  const imageUrl = background?.url;
  const joinedByHalf = new Map<string, FieldJoinedBooth>();
  for (const joined of joinedBooths?.values() ?? []) {
    for (const half of joined.halves) joinedByHalf.set(half.id, joined);
  }

  function clickBooth(event: MouseEvent<SVGGElement>, code: string) {
    if (managed && event.detail > 0) return;
    const transform = published && event.detail > 0 ? event.currentTarget.ownerSVGElement?.getScreenCTM() : null;
    if (!transform) { open(code, event.currentTarget); return; }
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(transform.inverse());
    // The domain geometry also resolves points on the shared diagonal seam.
    const hit = hitTestBooth(map, { x: point.x / width, y: point.y / height });
    if (hit) open(joinedByHalf.get(hit.id)?.code ?? hit.code, event.currentTarget);
  }

  function shape(unit: BoothUnit, fill: string | undefined) {
    const area = unit.hitArea;
    const polygon = boothHitPolygon(area);
    const appearance = { style: managed ? { fill: fill ?? 'transparent' } : undefined, 'data-field-shape': true };
    return polygon ? <polygon key={unit.id} {...appearance} points={polygon.map(point => `${point.x * width},${point.y * height}`).join(' ')} vectorEffect="non-scaling-stroke" />
      : <rect key={unit.id} {...appearance} x={area.x * width} y={area.y * height} width={area.width * width} height={area.height * height}
        rx={published ? undefined : 12} vectorEffect={published || managed ? 'non-scaling-stroke' : undefined} />;
  }

  return <>
    {imageUrl && failedUrl === imageUrl && <p className="field-background-note" role="status">底图暂时无法显示，仍可使用摊位编辑层。</p>}
    <svg className={`field-map${published ? ' field-map-published' : ''}${managed ? ' field-map-managed' : ''}`} viewBox={`0 0 ${width} ${height}`}
      style={managed ? undefined : { width: `${zoom * 100}%`, aspectRatio: `${width} / ${height}` }} aria-label="点击摊位查看需求">
      {published ? <>
        <rect width={width} height={height} className="field-published-canvas" />
        {imageUrl && failedUrl !== imageUrl && <image href={imageUrl} width={width} height={height} preserveAspectRatio="none"
          opacity={(background?.opacity ?? 1) * (backgroundOpacity ?? 1)} onError={() => setFailedUrl(imageUrl)} />}
      </> : <>
        <rect className="field-hall" x="35" y="55" width="930" height="880" rx="24" />
        <text className="field-map-caption" x="80" y="130">东展厅 / EAST HALL</text>
        <path className="field-aisle" d="M80 510H920" /><text className="field-aisle-label" x="500" y="540" textAnchor="middle">通道</text>
      </>}
      {map.units.map(unit => {
        const joined = joinedByHalf.get(unit.id);
        if (joined && unit.id !== joined.halves[0].id) return null;
        const code = joined?.code ?? unit.code;
        const area = joined?.area ?? unit.hitArea;
        const label = joined ? { x: area.x + area.width / 2, y: area.y + area.height / 2 } : boothLabelPoint(unit.hitArea);
        const fontSize = published ? Math.min(31, area.width * width / (code.length + 1), area.height * height * .38) : undefined;
        const fill = highlight?.(code);
        return <g key={unit.id} data-field-booth={code} className={`field-booth field-booth-${tone(code)}${joined ? ' field-booth-joined' : ''}`} role="button" tabIndex={0}
          aria-label={`${code}${joined ? '，合摊' : ''}，${requestLabel?.(code) ?? `${requestCount(code)} 项需求`}`} onClick={event => clickBooth(event, code)}
          onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(code, event.currentTarget); } }}>
          {joined ? <>
            {joined.halves.map(half => shape(half, fill))}
            <rect className="field-booth-joined-outline" x={area.x * width} y={area.y * height} width={area.width * width}
              height={area.height * height} vectorEffect="non-scaling-stroke" />
          </> : shape(unit, fill)}
          <text x={label.x * width} y={label.y * height} style={{ fontSize }} textAnchor="middle" dominantBaseline="central">{code}</text>
        </g>;
      })}
      {!published && <text className="field-map-exit" x="500" y="895" textAnchor="middle">入口</text>}
    </svg>
  </>;
});
