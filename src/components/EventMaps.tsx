import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { MapPin, RefreshCw, Smartphone } from 'lucide-react';
import { boothHitPolygon, boothLabelPoint } from '../domain/booths.ts';
import { loadEventBooths, loadEventMaps, type EventBoothRow, type EventMapLocation, type EventMapRow } from '../lib/event-maps.ts';
import './event-maps.css';

interface Props {
  client: SupabaseClient;
  teamId: string;
  eventId: string;
}

type ReadState<T> = { status: 'loading' } | { status: 'error' } | { status: 'ready'; rows: T[] };

function BoothPreview({ client, teamId, eventId, mapId, mapName }: Props & { mapId: string; mapName: string }) {
  const [booths, setBooths] = useState<ReadState<EventBoothRow>>({ status: 'loading' });

  useEffect(() => {
    const request = new AbortController();
    setBooths({ status: 'loading' });
    void loadEventBooths(client, teamId, eventId, mapId, request.signal).then(rows => {
      if (!request.signal.aborted) setBooths({ status: 'ready', rows });
    }).catch(() => {
      if (!request.signal.aborted) setBooths({ status: 'error' });
    });
    return () => request.abort();
  }, [client, teamId, eventId, mapId]);

  if (booths.status === 'loading') return <p className="environment-loading" role="status">正在读取摊位…</p>;
  if (booths.status === 'error') return <p className="environment-error" role="alert">摊位暂时无法读取，请刷新地图后重试。</p>;
  if (booths.rows.length === 0) return <p className="event-map-note">这张地图暂无可查看的摊位。</p>;

  const canPreview = booths.rows.every(({ geometry }) => !geometry.rotation);
  return <>
    {canPreview ? <svg className="event-map-preview" viewBox="0 0 1 1" role="img" aria-label={`${mapName}摊位格子预览`}>
      {booths.rows.map(({ id, code, geometry }) => {
        const { x, y, width, height } = geometry;
        const polygon = boothHitPolygon(geometry);
        const label = boothLabelPoint(geometry);
        return <g key={id}>
          {polygon ? <polygon points={polygon.map(point => `${point.x},${point.y}`).join(' ')} vectorEffect="non-scaling-stroke" />
            : <rect x={x} y={y} width={width} height={height} vectorEffect="non-scaling-stroke" />}
          <text x={label.x} y={label.y} fontSize={Math.min(.024, width / (code.length + 1), height * .45)}
            textAnchor="middle" dominantBaseline="central">{code}</text>
        </g>;
      })}
    </svg> : <p className="event-map-note">这张地图包含旋转的摊位，请查看下方编号。</p>}
    <details className="event-map-booths">
      <summary>摊位编号（{booths.rows.length}）</summary>
      <ul>{booths.rows.map(({ id, code }) => <li key={id}>{code}</li>)}</ul>
    </details>
  </>;
}

export default function EventMaps({ client, teamId, eventId, publishedMapId, disabled, onEventField }: Props & {
  publishedMapId?: string; disabled: boolean; onEventField: (location: EventMapLocation) => void;
}) {
  const [maps, setMaps] = useState<ReadState<EventMapRow>>({ status: 'loading' });
  const [selectedId, setSelectedId] = useState('');
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const request = new AbortController();
    setMaps({ status: 'loading' });
    if (publishedMapId) setSelectedId(publishedMapId);
    void loadEventMaps(client, teamId, eventId, request.signal).then(rows => {
      if (!request.signal.aborted) setMaps({ status: 'ready', rows });
    }).catch(() => {
      if (!request.signal.aborted) setMaps({ status: 'error' });
    });
    return () => request.abort();
  }, [client, teamId, eventId, refresh, publishedMapId]);

  const selected = maps.status === 'ready' ? maps.rows.find(map => map.id === selectedId) ?? maps.rows[0] : undefined;
  return <section className="panel event-maps" aria-label="活动地图">
    <div className="environment-section-title">
      <div><span className="eyebrow">03 / MAPS</span><h2><MapPin size={18} />活动地图</h2></div>
      <button type="button" className="text-button" disabled={maps.status === 'loading'} onClick={() => {
        setMaps({ status: 'loading' });
        setRefresh(value => value + 1);
      }}><RefreshCw size={14} />刷新地图</button>
    </div>
    {maps.status === 'loading' && <p className="environment-loading" role="status">正在读取活动地图…</p>}
    {maps.status === 'error' && <p className="environment-error" role="alert">活动地图暂时无法读取，请刷新后重试。</p>}
    {maps.status === 'ready' && (selected ? <>
      <div className="environment-workspace-picker">
        <label>展厅地图<select value={selected.id} onChange={event => setSelectedId(event.currentTarget.value)}>
          {maps.rows.map(map => <option key={map.id} value={map.id}>{map.hall ? `${map.hall.name} · ${map.name}` : map.name}</option>)}
        </select></label>
      </div>
      <dl className="event-map-meta">
        <div><dt>会场</dt><dd>{selected.hall?.venue?.name ?? '暂不可读'}</dd></div>
        <div><dt>展厅</dt><dd>{selected.hall?.name ?? '暂不可读'}</dd></div>
        <div><dt>来源模板版本</dt><dd>{selected.template ? `v${selected.template.version}` : '暂不可读'}</dd></div>
      </dl>
      <div className="map-draft-actions">
        <button type="button" className="primary" disabled={disabled} onClick={() => onEventField({ teamId, eventId, mapId: selected.id })}>
          <Smartphone size={16} />进入现场演练
        </button>
      </div>
      <BoothPreview key={selected.id} client={client} teamId={teamId} eventId={eventId} mapId={selected.id} mapName={selected.name} />
    </> : <div className="environment-empty event-maps-empty" role="status">
      <MapPin size={22} /><h3>这场活动暂无已发布地图</h3><p>在「地图模板与活动草稿」中发布本场活动草稿后，可以在这里按展厅查看并进入现场演练。</p>
    </div>)}
  </section>;
}
