import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ArrowDown, ArrowUp, LifeBuoy, MapPin, Route, X } from 'lucide-react';
import type { CloudDemandTask } from '../lib/cloud-demand.ts';
import type { EventMapRow } from '../lib/event-maps.ts';
import { loadFieldPresence, saveFieldPresence, type FieldPresenceScope, type FieldVenueMark } from '../lib/field-presence.ts';
import './field-team-tools.css';

type Props = FieldPresenceScope & {
  client: SupabaseClient;
  maps: readonly EventMapRow[];
  tasks: readonly CloudDemandTask[];
  mapId: string;
  onNavigate: (mapId: string, boothCode?: string) => void;
  onRescueDraft: (body: string) => void;
};

type Stop = { mapId: string; boothId: string; boothCode: string; visited: boolean };
type AvailableStop = { stop: Stop; boothName?: string | null };
const time = new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tokyo' });
const stopKey = (stop: Stop) => `${stop.mapId}/${stop.boothId}`;
const mapName = (map: EventMapRow) => [map.hall?.venue?.name, map.hall?.name || map.name].filter(Boolean).join(' · ');

function readRoute(storageKey: string): Stop[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const route: Stop[] = [];
    for (const item of raw.slice(0, 200)) {
      if (!item || typeof item.mapId !== 'string' || typeof item.boothId !== 'string' || typeof item.boothCode !== 'string') continue;
      if (seen.has(stopKey(item))) continue;
      seen.add(stopKey(item));
      route.push({ mapId: item.mapId, boothId: item.boothId, boothCode: item.boothCode, visited: item.visited === true });
    }
    return route;
  } catch {
    return [];
  }
}

function RoutePlan({ storageKey, legacyKey, maps, tasks, onNavigate }: Pick<Props, 'maps' | 'tasks' | 'onNavigate'> & { storageKey: string; legacyKey?: string }) {
  const [route, setRoute] = useState(() => {
    try {
      if (legacyKey && localStorage.getItem(storageKey) === null) {
        const mapIds = new Set(maps.map(map => map.id));
        return readRoute(legacyKey).filter(stop => mapIds.has(stop.mapId));
      }
    } catch { /* Local route preferences can be unavailable. */ }
    return readRoute(storageKey);
  });
  const [candidate, setCandidate] = useState('');
  const [storageFailed, setStorageFailed] = useState(false);
  const available = useMemo(() => {
    const stops = new Map<string, AvailableStop>();
    const mapIds = new Set(maps.map(map => map.id));
    for (const row of tasks) {
      if (!mapIds.has(row.eventMapId)) continue;
      const stop = { mapId: row.eventMapId, boothId: row.eventBoothId, boothCode: row.boothCode, visited: false };
      stops.set(stopKey(stop), { stop, boothName: row.boothName });
    }
    return stops;
  }, [maps, tasks]);
  const added = new Set(route.map(stopKey));
  const remaining = [...available.values()].filter(({ stop }) => !added.has(stopKey(stop)));
  const next = route.find(stop => !stop.visited && available.has(stopKey(stop)));
  const nextStop = next && available.get(stopKey(next));

  function update(nextRoute: Stop[]) {
    setRoute(nextRoute);
    try {
      localStorage.setItem(storageKey, JSON.stringify(nextRoute));
      setStorageFailed(false);
    } catch {
      setStorageFailed(true);
    }
  }

  function move(index: number, offset: -1 | 1) {
    const adjacent = index + offset;
    if (adjacent < 0 || adjacent >= route.length) return;
    const copy = route.slice();
    [copy[index], copy[adjacent]] = [copy[adjacent], copy[index]];
    update(copy);
  }

  function navigate(stop: Stop) {
    const current = available.get(stopKey(stop));
    if (current) onNavigate(current.stop.mapId, current.stop.boothCode);
  }

  return <section className="field-team-panel" aria-label="个人路线">
    <div className="field-team-heading"><h2>个人路线</h2>{nextStop && <button className="secondary" onClick={() => navigate(nextStop.stop)}>
      <span>下一站 · {nextStop.stop.boothCode}{nextStop.boothName && <span className="live-field-circle-name"> · {nextStop.boothName}</span>}</span>
    </button>}</div>
    <form className="field-team-inline" onSubmit={event => {
      event.preventDefault();
      const stop = available.get(candidate)?.stop;
      if (stop && !added.has(candidate) && route.length < 200) { update([...route, stop]); setCandidate(''); }
    }}>
      <label>追加路线站点<select value={candidate} onChange={event => setCandidate(event.target.value)}>
        <option value="">选择有需求的摊位</option>
        {maps.map(map => {
          const stops = remaining.filter(({ stop }) => stop.mapId === map.id)
            .sort((a, b) => a.stop.boothCode.localeCompare(b.stop.boothCode, 'ja', { numeric: true }));
          return stops.length > 0 && <optgroup key={map.id} label={mapName(map)}>{stops.map(({ stop, boothName }) =>
            <option key={stopKey(stop)} value={stopKey(stop)}>{[stop.boothCode, boothName].filter(Boolean).join(' · ')}</option>)}</optgroup>;
        })}
      </select></label>
      <button type="submit" className="secondary" disabled={!available.has(candidate) || added.has(candidate) || route.length >= 200}>追加</button>
    </form>
    {route.length ? <ol className="field-team-route">{route.map((stop, index) => {
      const key = stopKey(stop);
      const map = maps.find(entry => entry.id === stop.mapId);
      const current = available.get(key);
      const code = current?.stop.boothCode ?? stop.boothCode;
      return <li key={key} className={stop.visited ? 'is-visited' : undefined}>
        <button className="field-team-stop" disabled={!available.has(key)} onClick={() => navigate(stop)}>
          <strong>{code}{current?.boothName && <span className="live-field-circle-name"> · {current.boothName}</span>}</strong>
          <small>{map ? mapName(map) : '地图暂不可用'}</small>
        </button>
        <label className="field-team-visited"><input type="checkbox" checked={stop.visited}
          onChange={event => update(route.map((value, position) => position === index ? { ...value, visited: event.target.checked } : value))} />到过</label>
        <div className="field-team-order">
          <button className="field-icon-button" aria-label={`上移 ${code}`} disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={16} /></button>
          <button className="field-icon-button" aria-label={`下移 ${code}`} disabled={index === route.length - 1} onClick={() => move(index, 1)}><ArrowDown size={16} /></button>
          <button className="field-icon-button" aria-label={`移除 ${code}`} onClick={() => update(route.filter(value => stopKey(value) !== key))}><X size={16} /></button>
        </div>
      </li>;
    })}</ol> : <p className="field-team-muted">从摊位列表选择站点，再按现场安排调整顺序。</p>}
    {storageFailed && <p className="field-error" role="alert">此设备暂时无法保存路线。当前页面仍可查看已选站点。</p>}
  </section>;
}

function TeamPresence({ client, teamId, eventId, userId, eventDay, maps, mapId }: Omit<Props, 'tasks' | 'onNavigate' | 'onRescueDraft'>) {
  const [marks, setMarks] = useState<FieldVenueMark[]>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [choice, setChoice] = useState<{ mapId: string; hallId: string }>();
  const mutation = useRef<AbortController | undefined>(undefined);
  const refresh = useRef<AbortController | undefined>(undefined);
  const ownMark = marks?.find(mark => mark.userId === userId);
  const halls = new Map<string, string>();
  let currentHall = '';
  for (const map of maps) {
    if (!map.hall || (map.event_day ?? null) !== (eventDay ?? null)) continue;
    halls.set(map.hall.id, mapName(map));
    if (map.id === mapId) currentHall = map.hall.id;
  }
  const selectedHall = choice?.mapId === mapId && halls.has(choice.hallId) ? choice.hallId : currentHall;

  useEffect(() => () => mutation.current?.abort(), []);
  useEffect(() => {
    const scope = { teamId, eventId, userId, eventDay };
    async function read() {
      if (mutation.current || refresh.current || document.visibilityState === 'hidden') return;
      const request = new AbortController();
      refresh.current = request;
      try {
        const result = await loadFieldPresence(client, scope, request.signal);
        if (!request.signal.aborted) { setMarks(result); setError(''); }
      } catch (cause) {
        if (!request.signal.aborted) {
          setMarks(undefined);
          setError(cause instanceof Error ? cause.message : '暂时无法读取展厅标记。');
        }
      } finally {
        if (refresh.current === request) refresh.current = undefined;
      }
    }
    void read();
    const timer = window.setInterval(read, 8000);
    window.addEventListener('online', read);
    document.addEventListener('visibilitychange', read);
    return () => {
      refresh.current?.abort();
      refresh.current = undefined;
      window.clearInterval(timer);
      window.removeEventListener('online', read);
      document.removeEventListener('visibilitychange', read);
    };
  }, [client, teamId, eventId, userId, eventDay, retry]);

  async function save(hallId: string | null) {
    if (mutation.current) return;
    refresh.current?.abort();
    refresh.current = undefined;
    const request = new AbortController();
    mutation.current = request;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await saveFieldPresence(client, { teamId, eventId, userId, eventDay }, hallId, request.signal);
      if (!request.signal.aborted) {
        setMarks(result);
        setNotice(hallId === null ? '已清除你的标记。' : '已更新展厅标记。');
      }
    } catch (cause) {
      if (!request.signal.aborted) {
        setMarks(undefined);
        setError(cause instanceof Error ? cause.message : '展厅标记暂时无法保存。');
      }
    } finally {
      if (mutation.current === request) mutation.current = undefined;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (halls.has(selectedHall)) void save(selectedHall);
  }

  return <section className="field-team-panel" aria-label="队友展厅标记">
    <div className="field-team-heading"><h2>队友展厅标记</h2><button className="secondary" disabled={busy} onClick={() => setRetry(value => value + 1)}>刷新</button></div>
    {error ? <p className="field-error" role="alert">{error}</p> : !marks ? <p role="status" className="field-team-muted">正在读取展厅标记…</p>
      : !marks.length ? <p className="field-team-muted">暂时没有成员标记展厅。</p>
        : <ul className="field-team-presence">{marks.map(mark => <li key={mark.userId}>
          <div className="field-team-mark">
            <strong>{mark.displayName}{mark.userId === userId ? '（你）' : ''}</strong>
            <span>{mark.venueName} · {mark.hallId && mark.hallName ? mark.hallName : '未标记展厅'}</span>
          </div>
          <time dateTime={mark.markedAt}>{time.format(new Date(mark.markedAt))}</time>
        </li>)}</ul>}
    <form className="field-team-report" onSubmit={submit}>
      {ownMark && !ownMark.hallId && <p className="field-team-muted">请选择并标记展厅，以便接收对应展厅的提及。</p>}
      <div className="field-team-inline">
        <label>选择展厅<select required disabled={busy} value={selectedHall} onChange={event => setChoice({ mapId, hallId: event.target.value })}>
          <option value="" disabled>请选择展厅</option>{[...halls].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select></label>
        <button type="submit" className="primary" disabled={busy || !halls.has(selectedHall)}>{busy ? '保存中…' : '标记展厅'}</button>
      </div>
      {ownMark && <button type="button" className="secondary" disabled={busy} onClick={() => void save(null)}>清除我的标记</button>}
      {notice && <p className="field-team-muted" role="status">{notice}</p>}
    </form>
  </section>;
}

export default function FieldTeamTools({ client, teamId, eventId, userId, maps, tasks, mapId, eventDay, onNavigate, onRescueDraft }: Props) {
  const [panel, setPanel] = useState<'route' | 'team' | null>(null);
  const legacyKey = `stallrun-field-route:${teamId}:${eventId}:${userId}`;
  const storageKey = eventDay ? `${legacyKey}:${eventDay}` : legacyKey;
  return <section className="field-team-tools" aria-label="现场协作工具" data-no-swipe>
    <div className="field-team-buttons">
      <button aria-expanded={panel === 'route'} onClick={() => setPanel(value => value === 'route' ? null : 'route')}><Route size={17} />路线</button>
      <button aria-expanded={panel === 'team'} onClick={() => setPanel(value => value === 'team' ? null : 'team')}><MapPin size={17} />展厅标记</button>
      <button onClick={() => onRescueDraft('需要现场支援：')}><LifeBuoy size={17} />呼叫救援</button>
    </div>
    {panel === 'route' && <RoutePlan key={storageKey} storageKey={storageKey} legacyKey={eventDay ? legacyKey : undefined} maps={maps} tasks={tasks} onNavigate={onNavigate} />}
    {panel === 'team' && <TeamPresence key={storageKey} client={client} teamId={teamId} eventId={eventId} userId={userId} eventDay={eventDay} maps={maps} mapId={mapId} />}
  </section>;
}
