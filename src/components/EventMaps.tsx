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
import { useMapsMessages } from '../i18n/maps.ts';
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
  const { t } = useMapsMessages();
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

  if (failed) return <p className="environment-error" role="alert">{t('eventMapsBoothReadError')}</p>;
  if (!data) return <p className="environment-loading" role="status">{t('eventMapsBoothLoading')}</p>;

  const { map } = data;
  const canPreview = map.units.every(({ hitArea }) => !('rotation' in hitArea && hitArea.rotation));
  const useSinglePath = map.units.length > SPARSE_BOOTH_THRESHOLD;
  const shownUnits = listOpen ? map.units.slice(0, visibleCount) : [];
  const remaining = Math.max(0, map.units.length - shownUnits.length);
  return <>
    {canPreview ? <svg ref={svgRef} className="event-map-preview" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={t('eventMapsPreviewAria', { mapName })}>
      {useSinglePath ? <path d={compactPath} vectorEffect="non-scaling-stroke" /> : map.units.map(({ id, hitArea: area }) => {
        const polygon = boothHitPolygon(area);
        return polygon ? <polygon key={id} points={polygon.map(point => `${point.x * width},${point.y * height}`).join(' ')} vectorEffect="non-scaling-stroke" />
          : <rect key={id} x={area.x * width} y={area.y * height} width={area.width * width} height={area.height * height} vectorEffect="non-scaling-stroke" />;
      })}
      <MapBoothLabels units={map.units} canvas={canvas} numbering={map.numbering} labelStyle={map.labelStyle}
        cellLabelStyles={map.cellLabelStyles} zoom={mapEditorFraming} pixelsPerUnit={mapFitScale(svgSize, canvas)}
        viewportBounds={{ minX: 0, minY: 0, maxX: width, maxY: height }} />
    </svg> : <p className="event-map-note">{t('eventMapsRotatedNote')}</p>}
    <details className="event-map-booths" open={listOpen} onToggle={event => setListOpen(event.currentTarget.open)}>
      <summary>{t('eventMapsBoothCodesSummary', { count: map.units.length })}</summary>
      {listOpen && <>
        <ul>{shownUnits.map(({ id, code }) => <li key={id}>{code}</li>)}</ul>
        {remaining > 0 && <button type="button" className="text-button" onClick={() => setVisibleCount(count => count + BOOTH_LIST_BATCH)}>
          {t('eventMapsShowMoreBooths', { remaining })}
        </button>}
      </>}
    </details>
  </>;
}

export default function EventMaps({ client, teamId, eventId, appliedMapId, applicationRevision, preferredMapId, day, dayNumber, disabled, canManage = false, onEventField }: Props & {
  appliedMapId?: string; applicationRevision?: number; preferredMapId?: string; day?: string | null; dayNumber?: number;
  disabled: boolean; canManage?: boolean; onEventField: (location: EventMapLocation) => void;
}) {
  const { t } = useMapsMessages();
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
  const heading = dayNumber ? t('eventMapsDayHeading', { dayNumber }) : t('eventMapsHeading');
  return <section className="panel event-maps" aria-label={t('eventMapsHeading')}>
    <div className="environment-section-title">
      <div><h2><MapPin size={18} />{heading}</h2></div>
      <button type="button" className="text-button" disabled={maps.status === 'loading'} onClick={() => {
        setMaps({ status: 'loading' });
        setRefresh(value => value + 1);
      }}><RefreshCw size={14} />{t('eventMapsRefresh')}</button>
    </div>
    {maps.status === 'loading' && <p className="environment-loading" role="status">{t('eventMapsLoading')}</p>}
    {maps.status === 'error' && <p className="environment-error" role="alert">{t('eventMapsLoadError')}</p>}
    {maps.status === 'ready' && (selected ? <>
      <EventMapSelector maps={visibleMaps} selectedMapId={selected.id} showDate={day === undefined} onChange={setSelectedId} />
      <dl className="event-map-meta">
        <div><dt>{t('eventMapsHeading')}</dt><dd>
          <span className="event-map-name">{selected.name}</span>
          <span className="event-map-independent-badge">{t('eventMapsIndependentBadge')}</span>
        </dd></div>
        <div><dt>{t('eventMapsLiveSnapshot')}</dt><dd>{selected.template ? t('eventMapsVersionNumber', { version: selected.template.version }) : t('eventMapsUnreadable')}</dd></div>
      </dl>
      <div className="map-draft-actions">
        <button type="button" className="primary" disabled={disabled} onClick={() => onEventField({ teamId, eventId, mapId: selected.id })}>
          <Smartphone size={16} />{t('eventMapsEnterField')}
        </button>
      </div>
      {disabled && <p className="event-map-note" role="status">{t('eventMapsBusyNote')}</p>}
      <BoothPreview key={selected.id} client={client} teamId={teamId} eventId={eventId} mapId={selected.id} mapName={selected.name} />
    </> : <div className="environment-empty event-maps-empty" role="status">
      <MapPin size={22} /><h3>{dayNumber ? t('eventMapsEmptyDayTitle') : t('eventMapsEmptyTitle')}</h3><p>{canManage ? t('eventMapsEmptyManageHint') : t('eventMapsEmptyMemberHint')}</p>
    </div>)}
  </section>;
}
