import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadEventFieldMap, loadEventMaps, type EventMapLocation, type EventMapRow } from '../lib/event-maps.ts';
import { cloudConfig, getSupabaseClient } from '../lib/supabase.ts';
import EventMapSelector from './EventMapSelector.tsx';
import FieldPage, { type FieldActivity } from './FieldPage.tsx';
import CloudDemandImport from './CloudDemandImport.tsx';
import { loadCloudDemandTasks, type CloudDemandTask } from '../lib/cloud-demand.ts';
import { sharedDemandsForMap } from '../lib/field-shared-demands.ts';
import { createFieldAccountGuard } from '../lib/field-account-guard.ts';
import type { FieldSharedRequests } from './FieldPage.tsx';

type Account = { userId: string } | { error: string };
type Directory = { userId: string } & ({ maps: EventMapRow[] } | { error: true });
type MapLoad = { userId: string; mapId: string } & ({ activity: FieldActivity } | { error: string });
type SharedLoad = { userId: string; teamId: string; eventId: string } & ({ rows: CloudDemandTask[] } | { error: string });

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
  const [mapLoad, setMapLoad] = useState<MapLoad>();
  const [authRetry, setAuthRetry] = useState(0);
  const [directoryRetry, setDirectoryRetry] = useState(0);
  const [mapRetry, setMapRetry] = useState(0);
  const [sharedListOpen, setSharedListOpen] = useState(false);
  const [sharedLoad, setSharedLoad] = useState<SharedLoad>();
  const [sharedRetry, setSharedRetry] = useState(0);
  const userId = account && 'userId' in account ? account.userId : undefined;

  useEffect(() => {
    if (!client) return;
    let active = true;
    const identity = createFieldAccountGuard();
    function accountChanged() {
      active = false;
      setAccount({ error: '账号已变更，请回到活动工作区重新进入。' });
      setDirectory(undefined);
      setMapLoad(undefined);
      setSharedLoad(undefined);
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
    return () => request.abort();
  }, [client, userId, teamId, eventId, directoryRetry]);

  useEffect(() => {
    if (!client || !userId) return;
    const request = new AbortController();
    setSharedLoad(undefined);
    void loadCloudDemandTasks(client, teamId, eventId, request.signal).then(rows => {
      if (!request.signal.aborted) setSharedLoad({ userId, teamId, eventId, rows });
    }).catch(cause => {
      if (!request.signal.aborted) setSharedLoad({ userId, teamId, eventId, error: cause instanceof Error ? cause.message : '共享需求暂时无法读取。' });
    });
    return () => request.abort();
  }, [client, userId, teamId, eventId, sharedRetry]);

  useEffect(() => {
    if (!client || !userId || cloudConfig.status !== 'configured') return;
    const { projectRef } = cloudConfig;
    const request = new AbortController();
    let imageUrl: string | undefined;
    void loadEventFieldMap(client, { teamId, eventId, mapId }, request.signal).then(({ image, background, ...details }) => {
      if (request.signal.aborted) return;
      imageUrl = image && URL.createObjectURL(image);
      setMapLoad({ userId, mapId, activity: { ...details, background: background && { ...background, url: imageUrl },
        scope: `${projectRef}:${userId}:${teamId}:${eventId}:${mapId}` } });
    }).catch(cause => {
      if (!request.signal.aborted) setMapLoad({ userId, mapId,
        error: cause instanceof Error ? cause.message : '活动地图暂时无法打开。' });
    });
    return () => {
      request.abort();
      if (imageUrl) URL.revokeObjectURL(imageUrl);
    };
  }, [client, userId, teamId, eventId, mapId, mapRetry]);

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
  if (current && 'activity' in current) {
    const retryShared = () => setSharedRetry(value => value + 1);
    let sharedRequests: FieldSharedRequests = { status: 'loading', onRefresh: retryShared };
    if (sharedLoad && sharedLoad.userId === userId && sharedLoad.teamId === teamId && sharedLoad.eventId === eventId) {
      if ('error' in sharedLoad) sharedRequests = { status: 'error', error: sharedLoad.error, onRefresh: retryShared };
      else {
        try { sharedRequests = { status: 'ready', rows: sharedDemandsForMap(current.activity.map, sharedLoad.rows), onRefresh: retryShared }; }
        catch (cause) { sharedRequests = { status: 'error', error: cause instanceof Error ? cause.message : '共享需求暂时无法核对。', onRefresh: retryShared }; }
      }
    }
    if (sharedListOpen && client) return <main className="main-content">
      <header className="page-heading"><h1>活动共享清单</h1><p>{current.activity.eventName} · 来自云端的协作资料，所有有权参与此活动的成员查看同一份清单。</p></header>
      <div className="map-draft-actions"><button type="button" className="secondary" onClick={() => { setSharedListOpen(false); retryShared(); }}>返回现场地图</button><button type="button" className="text-button" onClick={onBack}>返回活动工作区</button></div>
      <CloudDemandImport client={client} teamId={teamId} eventId={eventId} eventName={current.activity.eventName} canManage={false} />
      <p className="environment-local-note">此处只读共享需求与分工。在线领取和购买同步尚未开放；现场演练记录仅保存在当前设备。</p>
    </main>;
    return <FieldPage activity={current.activity} onBack={onBack} maps={maps} onMapChange={switchMap} sharedRequests={sharedRequests} mapListNotice={<>
      {mapListNotice}
      <div className="field-map-list-notice"><p>活动地图和购买清单来自云端；当前购买演练记录仅保存在此设备。</p>
        <button type="button" className="secondary" onClick={() => setSharedListOpen(true)}>查看活动共享清单</button>
      </div>
    </>} />;
  }

  const authError = account && 'error' in account ? account.error : '';
  const mapError = current && 'error' in current ? current.error : '';
  const error = !client ? '活动服务暂时不可用。' : authError || mapError;
  return <main className="main-content">
    <section className="panel event-maps" aria-label="现场演练">
      <h1>现场演练</h1>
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
