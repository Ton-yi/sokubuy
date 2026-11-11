import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadEventFieldMap, loadEventMaps, loadEventMapVersionId, type EventMapLocation, type EventMapRow } from '../lib/event-maps.ts';
import { cloudConfig, getSupabaseClient } from '../lib/supabase.ts';
import EventMapSelector from './EventMapSelector.tsx';
import type { FieldActivity } from './FieldPage.tsx';
import LiveFieldPage from './LiveFieldPage.tsx';
import { createFieldAccountGuard } from '../lib/field-account-guard.ts';
import { loadEventDays, type EventDays } from '../lib/map-management.ts';

type Account = { userId: string } | { error: string };
type Directory = { userId: string } & ({ maps: EventMapRow[] } | { error: true });
type MapLoad = { userId: string; mapId: string } & ({ activity: FieldActivity } | { error: string });

export default function EventFieldPage({ client: providedClient, location, onMapChange, onBack }: {
  client?: SupabaseClient;
  location: EventMapLocation;
  onMapChange: (mapId: string) => void;
  onBack: () => void;
}) {
  const { teamId, eventId, mapId } = location;
  const client = providedClient ?? getSupabaseClient();
  const [account, setAccount] = useState<Account>();
  const [directory, setDirectory] = useState<Directory>();
  const [calendar, setCalendar] = useState<{ userId: string; eventId: string; value: EventDays }>();
  const [mapLoad, setMapLoad] = useState<MapLoad>();
  const [authRetry, setAuthRetry] = useState(0);
  const [directoryRetry, setDirectoryRetry] = useState(0);
  const [mapRetry, setMapRetry] = useState(0);
  const mapRequest = useRef<AbortController | undefined>(undefined);
  const userId = account && 'userId' in account ? account.userId : undefined;

  useEffect(() => {
    if (!client) return;
    let active = true;
    const identity = createFieldAccountGuard();
    function accountChanged() {
      active = false;
      setAccount({ error: '账号已变更，请回到活动工作区重新进入。' });
      setDirectory(undefined);
      setCalendar(undefined);
      setMapLoad(undefined);
    }
    const { data: { subscription } } = client.auth.onAuthStateChange((event, session) => {
      if (active && !identity.observe(event === 'SIGNED_OUT' ? null : session?.user.id ?? null)) accountChanged();
    });

    void client.auth.getUser().then(result => {
      if (!active) return;
      if (result.error || !result.data.user) {
        setAccount({ error: '请先登录，再从活动工作区打开已发布地图。' });
        return;
      }
      if (!identity.verify(result.data.user.id)) { accountChanged(); return; }
      setAccount({ userId: result.data.user.id });
    }).catch(() => {
      if (active) setAccount({ error: '暂时无法确认登录状态，请重试。' });
    });
    return () => { active = false; subscription.unsubscribe(); };
  }, [client, authRetry]);

  useEffect(() => {
    if (!client || !userId) return;
    const request = new AbortController();
    void loadEventMaps(client, teamId, eventId, request.signal).then(maps => {
      if (!request.signal.aborted) setDirectory({ userId, maps });
    }).catch(() => {
      if (!request.signal.aborted) setDirectory({ userId, error: true });
    });
    let calendarPending = false;
    async function readCalendar() {
      if (calendarPending || request.signal.aborted) return;
      calendarPending = true;
      try {
        const value = await loadEventDays(client!, { teamId, eventId, userId: userId!, localScope: `field:${userId}:${eventId}` }, request.signal);
        if (!request.signal.aborted) setCalendar({ userId: userId!, eventId, value });
      } catch { /* Retain the last calendar from this scope while a refresh is unavailable. */ }
      finally { calendarPending = false; }
    }
    void readCalendar();
    const refreshCalendar = () => { if (document.visibilityState === 'visible') void readCalendar(); };
    const refreshTimer = window.setInterval(refreshCalendar, 15_000);
    document.addEventListener('visibilitychange', refreshCalendar);
    return () => {
      request.abort();
      window.clearInterval(refreshTimer);
      document.removeEventListener('visibilitychange', refreshCalendar);
    };
  }, [client, userId, teamId, eventId, directoryRetry]);

  useEffect(() => {
    if (!client || !userId || cloudConfig.status !== 'configured') return;
    const { projectRef } = cloudConfig;
    const request = new AbortController();
    mapRequest.current = request;
    void loadEventFieldMap(client, { teamId, eventId, mapId }, request.signal).then(({ image, background, ...details }) => {
      if (request.signal.aborted) return;
      const imageUrl = image && URL.createObjectURL(image);
      setMapLoad({ userId, mapId, activity: { ...details, background: background && { ...background, url: imageUrl },
        scope: `${projectRef}:${userId}:${teamId}:${eventId}:${mapId}` } });
    }).catch(cause => {
      if (!request.signal.aborted) setMapLoad(previous => previous?.userId === userId && previous.mapId === mapId && 'activity' in previous
        ? previous : { userId, mapId, error: cause instanceof Error ? cause.message : '活动地图暂时无法打开。' });
    });
    return () => {
      request.abort();
      if (mapRequest.current === request) mapRequest.current = undefined;
    };
  }, [client, userId, teamId, eventId, mapId, mapRetry]);

  const imageUrl = mapLoad && 'activity' in mapLoad ? mapLoad.activity.background?.url : undefined;
  useEffect(() => () => { if (imageUrl) URL.revokeObjectURL(imageUrl); }, [imageUrl]);

  const checkMapVersion = useEffectEvent(async (signal: AbortSignal) => {
    const currentVersion = mapLoad?.userId === userId && mapLoad?.mapId === mapId && 'activity' in mapLoad
      ? mapLoad.activity.map.templateVersionId : undefined;
    if (!client || !userId || !currentVersion) return;
    const versionId = await loadEventMapVersionId(client, { teamId, eventId, mapId }, signal);
    if (signal.aborted) return;
    if (!versionId) {
      mapRequest.current?.abort();
      setMapLoad({ userId, mapId, error: '当前账号已无法查看这张地图。请返回活动工作区或选择可用地图。' });
      setDirectory(undefined);
      setCalendar(undefined);
      setDirectoryRetry(value => value + 1);
    } else if (versionId !== currentVersion) setMapRetry(value => value + 1);
  });
  useEffect(() => {
    if (!client || !userId) return;
    const request = new AbortController();
    let pending: ReturnType<typeof setTimeout> | undefined;
    let checking = false;
    async function check() {
      if (checking) return;
      checking = true;
      try { await checkMapVersion(request.signal); }
      finally { checking = false; }
    }
    function probe() {
      clearTimeout(pending);
      if (!document.hidden && navigator.onLine) pending = setTimeout(() => void check().catch(() => {}), 120);
    }
    const channel = client.channel(`field-map-revision:${mapId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'event_changes', filter: `event_id=eq.${eventId}` },
        ({ new: change }) => { if (change.command_type === 'replace_event_map') probe(); })
      .subscribe(status => { if (status === 'SUBSCRIBED') probe(); });
    const poll = window.setInterval(probe, 8000);
    window.addEventListener('online', probe);
    document.addEventListener('visibilitychange', probe);
    return () => {
      request.abort();
      clearTimeout(pending);
      window.clearInterval(poll);
      void client.removeChannel(channel);
      window.removeEventListener('online', probe);
      document.removeEventListener('visibilitychange', probe);
    };
  }, [client, userId, teamId, eventId, mapId]);

  const current = userId && mapLoad?.userId === userId && mapLoad.mapId === mapId ? mapLoad : undefined;
  const mapList = userId && directory?.userId === userId ? directory : undefined;
  const maps = mapList && 'maps' in mapList ? mapList.maps : undefined;
  const mapListNotice = mapList && 'error' in mapList && <div className="field-map-list-notice">
    <p role="status">地图列表暂时无法读取。</p>
    <button type="button" className="text-button" onClick={() => {
      setDirectory(undefined);
      setDirectoryRetry(value => value + 1);
    }}>重试地图列表</button>
  </div>;
  function switchMap(id: string) {
    if (id === mapId || !maps?.some(map => map.id === id)) return;
    setMapLoad(undefined);
    onMapChange(id);
  }
  const currentCalendar = calendar && calendar.userId === userId && calendar.eventId === eventId ? calendar.value : undefined;
  if (client && userId) return <LiveFieldPage key={userId} client={client} userId={userId} location={location}
    activity={current && 'activity' in current ? current.activity : undefined}
    mapError={current && 'error' in current ? current.error : mapList && 'error' in mapList ? '地图列表暂时无法读取。' : undefined}
    maps={maps ?? []} eventDays={currentCalendar?.days} eventDayHours={currentCalendar?.schedules} onMapChange={switchMap} onRetryMap={() => {
      setMapLoad(undefined);
      setMapRetry(value => value + 1);
      setDirectoryRetry(value => value + 1);
    }} onBack={onBack} />;

  const authError = account && 'error' in account ? account.error : '';
  const mapError = current && 'error' in current ? current.error : '';
  const error = !client ? '活动服务暂时不可用。' : authError || mapError;
  return <main className="main-content">
    <section className="panel event-maps" aria-label="活动现场">
      <h1>活动现场</h1>
      {maps && maps.some(map => map.id !== mapId) && <div className="field-map-picker">
        <EventMapSelector maps={maps} selectedMapId={mapId} onChange={switchMap} />
      </div>}
      {mapListNotice}
      {error ? <p role="alert">{error}</p> : <p role="status">正在打开已发布地图…</p>}
      <div className="map-draft-actions">
        <button type="button" className="secondary" onClick={onBack}>返回活动工作区</button>
        {(authError || mapError) && <button type="button" className="primary" onClick={() => {
          if (authError) {
            setAccount(undefined);
            setAuthRetry(value => value + 1);
          } else {
            setMapLoad(undefined);
            setMapRetry(value => value + 1);
          }
        }}>重新读取</button>}
      </div>
    </section>
  </main>;
}
