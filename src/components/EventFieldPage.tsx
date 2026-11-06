import { useEffect, useState } from 'react';
import { loadEventFieldMap, type EventMapLocation } from '../lib/event-maps.ts';
import { cloudConfig, getSupabaseClient } from '../lib/supabase.ts';
import FieldPage, { type FieldActivity } from './FieldPage.tsx';

export default function EventFieldPage({ location, onBack }: { location: EventMapLocation; onBack: () => void }) {
  const [activity, setActivity] = useState<FieldActivity>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const client = getSupabaseClient();
    if (!client || cloudConfig.status !== 'configured') {
      setError('活动服务暂时不可用。');
      return;
    }
    const { projectRef } = cloudConfig;
    const request = new AbortController();
    let userId: string | undefined;
    let imageUrl: string | undefined;
    const releaseImage = () => { if (imageUrl) URL.revokeObjectURL(imageUrl); };
    const { data: { subscription } } = client.auth.onAuthStateChange((event, session) => {
      if (request.signal.aborted || (event !== 'SIGNED_OUT' && (!userId || userId === session?.user.id))) return;
      request.abort();
      releaseImage();
      setActivity(undefined);
      setError('账号已变更，请回到活动工作区重新进入。');
    });

    async function load() {
      try {
        const result = await client!.auth.getUser();
        if (request.signal.aborted) return;
        if (result.error || !result.data.user) throw new Error('请先登录，再从活动工作区打开已发布地图。');
        userId = result.data.user.id;
        const { image, background, ...details } = await loadEventFieldMap(client!, location, request.signal);
        if (request.signal.aborted) return;
        imageUrl = image && URL.createObjectURL(image);
        setActivity({ ...details, background: background && { ...background, url: imageUrl },
          scope: `${projectRef}:${userId}:${location.teamId}:${location.eventId}:${location.mapId}` });
      } catch (cause) {
        if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : '活动地图暂时无法打开。');
      }
    }
    void load();
    return () => { request.abort(); subscription.unsubscribe(); releaseImage(); };
  }, [location, retry]);

  if (activity) return <FieldPage activity={activity} onBack={onBack} />;
  return <main className="main-content">
    <section className="panel event-maps" aria-label="现场演练">
      <h1>现场演练</h1>
      {error ? <p role="alert">{error}</p> : <p role="status">正在打开已发布地图…</p>}
      <div className="map-draft-actions">
        <button type="button" className="secondary" onClick={onBack}>返回活动工作区</button>
        {error && <button type="button" className="primary" onClick={() => { setError(''); setRetry(value => value + 1); }}>重新读取</button>}
      </div>
    </section>
  </main>;
}
