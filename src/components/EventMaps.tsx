import { useEffect, useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { MapPin, RefreshCw, Smartphone } from 'lucide-react';
import { boothHitPolygon } from '../domain/booths.ts';
import type { BoothUnit } from '../domain/types.ts';
import { defaultEventMap, loadEventFieldMap, loadEventMaps, type EventMapLocation, type EventMapRow } from '../lib/event-maps.ts';
import { fieldMapCanvasSize } from '../lib/field-map-camera.ts';
import { SPARSE_BOOTH_THRESHOLD } from '../lib/field-map-sparse.ts';
import { mapEditorFraming, mapFitScale } from '../lib/map-editor-zoom.ts';
import EventMapSelector from './EventMapSelector.tsx';
import MapBoothLabels from './MapBoothLabels.tsx';
import { useMapSvgSize } from './useMapSvgSize.ts';
import './event-maps.css';

interface Props {
  client: SupabaseClient;
  teamId: string;
  eventId: string;
}

type ReadState<T> = { status: 'loading' } | { status: 'error' } | { status: 'ready'; rows: T[] };
type PreviewMap = Awaited<ReturnType<typeof loadEventFieldMap>>;

const BOOTH_LIST_BATCH = 200;

function roundSvgCoord(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

// The Events thumbnail is a single read-only picture without a pan or zoom camera.
function compactPreviewOutline(units: readonly BoothUnit[], width: number, height: number): string {
  if (!units.length) return '';
  const parts = new Array<string>(units.length);
  for (let i = 0; i < units.length; i++) {
    const area = units[i].hitArea;
    const polygon = boothHitPolygon(area);
    if (polygon) {
      parts[i] = `M${roundSvgCoord(polygon[0].x * width)} ${roundSvgCoord(polygon[0].y * height)}`
        + `L${roundSvgCoord(polygon[1].x * width)} ${roundSvgCoord(polygon[1].y * height)}`
        + `L${roundSvgCoord(polygon[2].x * width)} ${roundSvgCoord(polygon[2].y * height)}Z`;
    } else {
      const x = roundSvgCoord(area.x * width);
      const y = roundSvgCoord(area.y * height);
      const w = roundSvgCoord(area.width * width);
      const h = roundSvgCoord(area.height * height);
      const negW = roundSvgCoord(-area.width * width);
      parts[i] = `M${x} ${y}h${w}v${h}h${negW}Z`;
    }
  }
  return parts.join('');
}

function BoothPreview({ client, teamId, eventId, mapId, mapName }: Props & { mapId: string; mapName: string }) {
  const [data, setData] = useState<PreviewMap>();
  const [failed, setFailed] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [visibleCount, setVisibleCount] = useState(BOOTH_LIST_BATCH);
  const [svgRef, svgSize] = useMapSvgSize(Boolean(data));
  const canvas = useMemo(() => fieldMapCanvasSize(data?.background), [data?.background]);
  const { width, height } = canvas;
  const compactPath = useMemo(() => {
    if (!data || data.map.units.length <= SPARSE_BOOTH_THRESHOLD) return '';
    return compactPreviewOutline(data.map.units, width, height);
  }, [data, width, height]);

  useEffect(() => {
    const request = new AbortController();
    setData(undefined);
    setFailed(false);
    setListOpen(false);
    setVisibleCount(BOOTH_LIST_BATCH);
    void loadEventFieldMap(client, { teamId, eventId, mapId }, request.signal, false).then(snapshot => {
      if (!request.signal.aborted) setData(snapshot);
    }).catch(() => {
      if (!request.signal.aborted) setFailed(true);
    });
    return () => request.abort();
  }, [client, teamId, eventId, mapId]);

  if (failed) return <p className="environment-error" role="alert">摊位暂时无法读取，请刷新地图后重试。</p>;
  if (!data) return <p className="environment-loading" role="status">正在读取摊位…</p>;

  const { map } = data;
  const canPreview = map.units.every(({ hitArea }) => !('rotation' in hitArea && hitArea.rotation));
  const useSinglePath = map.units.length > SPARSE_BOOTH_THRESHOLD;
  const shownUnits = listOpen ? map.units.slice(0, visibleCount) : [];
  const remaining = Math.max(0, map.units.length - shownUnits.length);
  return <>
    {canPreview ? <svg ref={svgRef} className="event-map-preview" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${mapName}摊位格子预览`}>
      {useSinglePath ? <path d={compactPath} vectorEffect="non-scaling-stroke" /> : map.units.map(({ id, hitArea: area }) => {
        const polygon = boothHitPolygon(area);
        return polygon ? <polygon key={id} points={polygon.map(point => `${point.x * width},${point.y * height}`).join(' ')} vectorEffect="non-scaling-stroke" />
          : <rect key={id} x={area.x * width} y={area.y * height} width={area.width * width} height={area.height * height} vectorEffect="non-scaling-stroke" />;
      })}
      <MapBoothLabels units={map.units} canvas={canvas} numbering={map.numbering} labelStyle={map.labelStyle}
        cellLabelStyles={map.cellLabelStyles} zoom={mapEditorFraming} pixelsPerUnit={mapFitScale(svgSize, canvas)}
        viewportBounds={{ minX: 0, minY: 0, maxX: width, maxY: height }} />
    </svg> : <p className="event-map-note">这张地图包含旋转的摊位，请查看下方编号。</p>}
    <details className="event-map-booths" open={listOpen} onToggle={event => setListOpen(event.currentTarget.open)}>
      <summary>摊位编号（{map.units.length}）</summary>
      {listOpen && <>
        <ul>{shownUnits.map(({ id, code }) => <li key={id}>{code}</li>)}</ul>
        {remaining > 0 && <button type="button" className="text-button" onClick={() => setVisibleCount(count => count + BOOTH_LIST_BATCH)}>
          继续展开更多（剩余 {remaining} 个）
        </button>}
      </>}
    </details>
  </>;
}

export default function EventMaps({ client, teamId, eventId, appliedMapId, applicationRevision, preferredMapId, day, dayNumber, disabled, canManage = false, onEventField }: Props & {
  appliedMapId?: string; applicationRevision?: number; preferredMapId?: string; day?: string | null; dayNumber?: number;
  disabled: boolean; canManage?: boolean; onEventField: (location: EventMapLocation) => void;
}) {
  const [maps, setMaps] = useState<ReadState<EventMapRow>>({ status: 'loading' });
  const selectionHint = appliedMapId ?? preferredMapId;
  const [selectedId, setSelectedId] = useState(selectionHint ?? '');
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    if (selectionHint) setSelectedId(selectionHint);
  }, [selectionHint, applicationRevision]);

  useEffect(() => {
    const request = new AbortController();
    setMaps({ status: 'loading' });
    void loadEventMaps(client, teamId, eventId, request.signal, false, { includeOrder: true }).then(rows => {
      if (!request.signal.aborted) setMaps({ status: 'ready', rows });
    }).catch(() => {
      if (!request.signal.aborted) setMaps({ status: 'error' });
    });
    return () => request.abort();
  }, [client, teamId, eventId, refresh, appliedMapId, applicationRevision]);

  const visibleMaps = maps.status === 'ready' ? maps.rows.filter(map => day === undefined || (map.event_day ?? null) === day) : [];
  const selected = visibleMaps.find(map => map.id === selectedId) ?? defaultEventMap(visibleMaps);
  const heading = dayNumber ? `第${dayNumber}天地图` : '活动地图';
  return <section className="panel event-maps" aria-label="活动地图">
    <div className="environment-section-title">
      <div><h2><MapPin size={18} />{heading}</h2></div>
      <button type="button" className="text-button" disabled={maps.status === 'loading'} onClick={() => {
        setMaps({ status: 'loading' });
        setRefresh(value => value + 1);
      }}><RefreshCw size={14} />刷新地图</button>
    </div>
    {maps.status === 'loading' && <p className="environment-loading" role="status">正在读取活动地图…</p>}
    {maps.status === 'error' && <p className="environment-error" role="alert">活动地图暂时无法读取，请刷新后重试。</p>}
    {maps.status === 'ready' && (selected ? <>
      <EventMapSelector maps={visibleMaps} selectedMapId={selected.id} showDate={day === undefined} onChange={setSelectedId} />
      <dl className="event-map-meta">
        <div><dt>活动地图</dt><dd>
          <span className="event-map-name">{selected.name}</span>
          <span className="event-map-independent-badge">活动独立地图</span>
        </dd></div>
        <div><dt>现场快照</dt><dd>{selected.template ? `第 ${selected.template.version} 版` : '暂不可读'}</dd></div>
      </dl>
      <div className="map-draft-actions">
        <button type="button" className="primary" disabled={disabled} onClick={() => onEventField({ teamId, eventId, mapId: selected.id })}>
          <Smartphone size={16} />进入活动现场
        </button>
      </div>
      {disabled && <p className="event-map-note" role="status">当前地图编辑或云端操作尚未完成，完成后即可进入现场。</p>}
      <BoothPreview key={selected.id} client={client} teamId={teamId} eventId={eventId} mapId={selected.id} mapName={selected.name} />
    </> : <div className="environment-empty event-maps-empty" role="status">
      <MapPin size={22} /><h3>{dayNumber ? '当天还未套用地图' : '当前还未套用地图'}</h3><p>{canManage ? '在地图工作区从团队模板库复制套用对应日期和展厅的模板，即可进入活动现场。' : '可以联系活动管理者核对地图套用状态。'}</p>
    </div>)}
  </section>;
}
