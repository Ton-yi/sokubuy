import { memo, useState, type MouseEvent } from 'react';
import { boothHitPolygon, boothLabelPoint, hitTestBooth, type EventMapSnapshot } from '../domain/index.ts';

export interface FieldMapBackground { url?: string; width: number; height: number; opacity: number }

interface Props {
  map: EventMapSnapshot;
  zoom: number;
  published: boolean;
  background?: FieldMapBackground;
  tone: (code: string) => string;
  requestCount: (code: string) => number;
  requestLabel?: (code: string) => string;
  open: (code: string, opener: SVGElement) => void;
}

export default memo(function FieldMapCanvas({ map, zoom, published, background, tone, requestCount, requestLabel, open }: Props) {
  const [failedUrl, setFailedUrl] = useState<string>();
  const width = 1000;
  const height = background ? width * background.height / background.width : width;
  const imageUrl = background?.url;

  function clickBooth(event: MouseEvent<SVGGElement>, code: string) {
    const transform = published && event.detail > 0 ? event.currentTarget.ownerSVGElement?.getScreenCTM() : null;
    if (!transform) { open(code, event.currentTarget); return; }
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(transform.inverse());
    // The domain geometry also resolves points on the shared diagonal seam.
    const hit = hitTestBooth(map, { x: point.x / width, y: point.y / height });
    if (hit) open(hit.code, event.currentTarget);
  }

  return <>
    {imageUrl && failedUrl === imageUrl && <p className="field-background-note" role="status">底图暂时无法显示，仍可使用摊位编辑层。</p>}
    <svg className={`field-map${published ? ' field-map-published' : ''}`} viewBox={`0 0 ${width} ${height}`}
      style={{ width: `${zoom * 100}%`, aspectRatio: `${width} / ${height}` }} aria-label="点击摊位查看需求">
      {published ? <>
        <rect width={width} height={height} className="field-published-canvas" />
        {imageUrl && failedUrl !== imageUrl && <image href={imageUrl} width={width} height={height} preserveAspectRatio="none"
          opacity={background?.opacity} onError={() => setFailedUrl(imageUrl)} />}
      </> : <>
        <rect className="field-hall" x="35" y="55" width="930" height="880" rx="24" />
        <text className="field-map-caption" x="80" y="130">东展厅 / EAST HALL</text>
        <path className="field-aisle" d="M80 510H920" /><text className="field-aisle-label" x="500" y="540" textAnchor="middle">通道</text>
      </>}
      {map.units.map(unit => {
        const area = unit.hitArea;
        const polygon = boothHitPolygon(area);
        const label = boothLabelPoint(area);
        const fontSize = published ? Math.min(31, area.width * width / (unit.code.length + 1), area.height * height * .38) : undefined;
        return <g key={unit.id} data-field-booth={unit.code} className={`field-booth field-booth-${tone(unit.code)}`} role="button" tabIndex={0}
          aria-label={`${unit.code}，${requestLabel?.(unit.code) ?? `${requestCount(unit.code)} 项需求`}`} onClick={event => clickBooth(event, unit.code)}
          onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(unit.code, event.currentTarget); } }}>
          {polygon ? <polygon points={polygon.map(point => `${point.x * width},${point.y * height}`).join(' ')} vectorEffect="non-scaling-stroke" />
            : <rect x={area.x * width} y={area.y * height} width={area.width * width} height={area.height * height}
              rx={published ? undefined : 12} vectorEffect={published ? 'non-scaling-stroke' : undefined} />}
          <text x={label.x * width} y={label.y * height} style={{ fontSize }} textAnchor="middle" dominantBaseline="central">{unit.code}</text>
        </g>;
      })}
      {!published && <text className="field-map-exit" x="500" y="895" textAnchor="middle">入口</text>}
    </svg>
  </>;
});
