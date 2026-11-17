import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { LifeBuoy, MapPin } from 'lucide-react';
import type { EventMapRow } from '../lib/event-maps.ts';
import { loadFieldPresence, saveFieldPresence, type FieldPresenceScope, type FieldVenueMark } from '../lib/field-presence.ts';
import './field-team-tools.css';

type Props = FieldPresenceScope & {
  client: SupabaseClient;
  maps: readonly EventMapRow[];
  mapId: string;
  onRescueDraft: (body: string) => void;
};

const time = new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tokyo' });
const mapName = (map: EventMapRow) => [map.hall?.venue?.name, map.hall?.name || map.name].filter(Boolean).join(' · ');

function TeamPresence({ client, teamId, eventId, userId, eventDay, maps, mapId }: Omit<Props, 'onRescueDraft'>) {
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

export default function FieldTeamTools({ client, teamId, eventId, userId, maps, mapId, eventDay, onRescueDraft }: Props) {
  const [panelOpen, setPanelOpen] = useState(false);
  return <section className="field-team-tools" aria-label="现场协作工具" data-no-swipe>
    <div className="field-team-buttons">
      <button type="button" aria-expanded={panelOpen} onClick={() => setPanelOpen(value => !value)}><MapPin size={17} />展厅标记</button>
      <button type="button" onClick={() => onRescueDraft('需要现场支援：')}><LifeBuoy size={17} />呼叫救援</button>
    </div>
    {panelOpen && <TeamPresence key={`${teamId}:${eventId}:${userId}:${eventDay ?? ''}`} client={client} teamId={teamId} eventId={eventId}
      userId={userId} eventDay={eventDay} maps={maps} mapId={mapId} />}
  </section>;
}
