import { useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadFieldPresence, saveFieldPresence, type FieldPresenceScope, type FieldVenueMark } from '../lib/field-presence.ts';
import './field-team-tools.css';

type Props = FieldPresenceScope & {
  client: SupabaseClient;
};

const time = new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tokyo' });

function TeamPresence({ client, teamId, eventId, userId, eventDay }: Props) {
  const [marks, setMarks] = useState<FieldVenueMark[]>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const mutation = useRef<AbortController | undefined>(undefined);
  const refresh = useRef<AbortController | undefined>(undefined);
  const ownMark = marks?.find(mark => mark.userId === userId && mark.hallId);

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

  async function clear() {
    if (mutation.current) return;
    refresh.current?.abort();
    refresh.current = undefined;
    const request = new AbortController();
    mutation.current = request;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await saveFieldPresence(client, { teamId, eventId, userId, eventDay }, null, request.signal);
      if (!request.signal.aborted) {
        setMarks(result);
        setNotice('已清除你的展厅标记。');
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

  return <section className="field-team-panel" aria-label="队友展厅标记">
    <button className="text-button" disabled={busy} onClick={() => setRetry(value => value + 1)}>刷新</button>
    {error ? <p className="field-error" role="alert">{error}</p> : !marks ? <p role="status" className="field-team-muted">正在读取展厅标记…</p>
      : !marks.length ? <p className="field-team-muted">暂时没有成员标记展厅。</p>
        : <ul className="field-team-presence">{marks.map(mark => <li key={mark.userId}>
          <div className="field-team-mark">
            <strong>{mark.displayName}{mark.userId === userId ? '（你）' : ''}</strong>
            <span>{mark.venueName} · {mark.hallId && mark.hallName ? mark.hallName : '未标记展厅'}</span>
          </div>
          <time dateTime={mark.markedAt}>{time.format(new Date(mark.markedAt))}</time>
        </li>)}</ul>}
    {ownMark && <button type="button" className="text-button" disabled={busy} onClick={() => void clear()}>清除我的展厅标记</button>}
    {notice && <p className="field-team-muted" role="status">{notice}</p>}
  </section>;
}

export default function FieldTeamTools(props: Props) {
  const [panelOpen, setPanelOpen] = useState(false);
  return <details className="field-team-tools" data-no-swipe onToggle={event => setPanelOpen(event.currentTarget.open)}>
    <summary>队友展厅标记</summary>
    {panelOpen && <TeamPresence {...props} />}
  </details>;
}
