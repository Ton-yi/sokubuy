import { useEffect, useState } from 'react';
import { liveQuery } from 'dexie';
import type { EventMapRow } from '../lib/event-maps.ts';
import { loadFixtureRehearsal, readFixtureStatus, type FixtureRehearsal } from '../lib/fixture-rehearsal.ts';
import FieldPage from './FieldPage.tsx';

type Ready = { fixture: FixtureRehearsal; generation: number };

export default function FixtureFieldPage({ onBack }: { onBack: () => void }) {
  const [data, setData] = useState<Ready | null>();
  const [error, setError] = useState(false);
  const [selectedId, setSelectedId] = useState('');

  useEffect(() => {
    const subscription = liveQuery(async () => {
      const status = await readFixtureStatus();
      if (!status) return null;
      return { fixture: await loadFixtureRehearsal(), generation: status.generation };
    }).subscribe({ next: setData, error: () => setError(true) });
    return () => subscription.unsubscribe();
  }, []);

  if (data) {
    const { fixture, generation } = data;
    const hall = fixture.halls.find(row => row.map.id === selectedId) ?? fixture.halls[0];
    const maps: EventMapRow[] = fixture.halls.map(row => ({
      id: row.map.id, name: row.map.name, template: null,
      hall: { id: row.map.hallId, name: row.hallName, venue: { id: row.venueName, name: row.venueName } },
    }));
    return <FieldPage activity={{ ...hall, eventName: '测试清单' }} fixture={{ hall, generation }}
      maps={maps} onMapChange={setSelectedId} onBack={onBack} />;
  }

  return <main className="main-content"><section className="panel event-maps" aria-label="测试清单演练">
    <h1>测试清单演练</h1>
    {error ? <p role="alert">暂时无法打开测试演练，请返回需求导入后重试。</p>
      : data === null ? <p>先在需求导入页加载内置测试清单。</p> : <p role="status">正在打开测试演练…</p>}
    <button type="button" className="secondary" onClick={onBack}>返回需求导入</button>
  </section></main>;
}
