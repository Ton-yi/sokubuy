import { useEffect, useRef, useState } from 'react';
import { liveQuery } from 'dexie';
import type { EventMapRow } from '../lib/event-maps.ts';
import { importFixture, loadFixtureRehearsal, readFixtureStatus, type FixtureRehearsal } from '../lib/fixture-rehearsal.ts';
import { seedActivityRehearsals } from '../lib/demo-store.ts';
import { readPrivateRehearsal, type PrivateRehearsal } from '../lib/private-rehearsal.ts';
import FieldPage from './FieldPage.tsx';

type Ready = { fixture: FixtureRehearsal; generation: number };

export default function FixtureFieldPage({ onBack }: { onBack: () => void }) {
  const [data, setData] = useState<Ready | null>();
  const [error, setError] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [mode, setMode] = useState<'choose' | 'builtin' | 'private'>('choose');
  const [privateData, setPrivateData] = useState<(PrivateRehearsal & { generation: number })>();
  const [busy, setBusy] = useState(false);
  const [importError, setImportError] = useState('');
  const privateRef = useRef<PrivateRehearsal | undefined>(undefined);
  const attempt = useRef(0);

  useEffect(() => {
    const subscription = liveQuery(async () => {
      const status = await readFixtureStatus();
      if (!status) return null;
      return { fixture: await loadFixtureRehearsal(), generation: status.generation };
    }).subscribe({ next: setData, error: () => setError(true) });
    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => () => { attempt.current++; privateRef.current?.release(); }, []);

  async function openPrivate(file: File) {
    const current = ++attempt.current;
    setBusy(true);
    setImportError('');
    let next: PrivateRehearsal | undefined;
    try {
      next = await readPrivateRehearsal(file);
      if (current !== attempt.current) { next.release(); return; }
      const { halls, ...counts } = next.fixture;
      const status = await seedActivityRehearsals(next.scope, halls, counts, false);
      if (current !== attempt.current) { next.release(); return; }
      privateRef.current?.release();
      privateRef.current = next;
      setPrivateData({ ...next, generation: status.generation });
      setSelectedId('');
      setMode('private');
    } catch (cause) {
      next?.release();
      if (current === attempt.current) setImportError(cause instanceof Error ? cause.message : '暂时无法读取本机演练包。');
    } finally { if (current === attempt.current) setBusy(false); }
  }

  async function openBuiltin() {
    const current = ++attempt.current;
    setBusy(true);
    setImportError('');
    try {
      await importFixture();
      if (current !== attempt.current) return;
      setSelectedId('');
      setMode('builtin');
    } catch (cause) {
      if (current === attempt.current) setImportError(cause instanceof Error ? cause.message : '暂时无法打开内置演练。');
    } finally { if (current === attempt.current) setBusy(false); }
  }

  const ready = mode === 'private' ? privateData : mode === 'builtin' ? data : null;
  if (ready) {
    const { fixture, generation } = ready;
    const hall = fixture.halls.find(row => row.map.id === selectedId) ?? fixture.halls[0];
    const maps: EventMapRow[] = fixture.halls.map(row => ({
      id: row.map.id, name: row.map.name, template: null,
      hall: { id: row.map.hallId, name: row.hallName, venue: { id: row.venueName, name: row.venueName } },
    }));
    return <FieldPage activity={{ ...hall, eventName: mode === 'private' ? privateData!.title : '测试清单' }} fixture={{ hall, generation }}
      maps={maps} onMapChange={setSelectedId} onBack={() => setMode('choose')} />;
  }

  return <main className="main-content"><section className="panel event-maps" aria-label="测试清单演练">
    <h1>本机演练</h1>
    <p>练习核对品书图、购买记录与结算。这里的操作只保存在当前浏览器，不会加入团队活动。</p>
    <h2>带图片的演练包</h2>
    <p>选择收到的本机演练 JSON 文件，图片会直接在当前页面显示，不会上传。重新打开同一份文件，可继续这台设备上的购买进度。</p>
    <label className="environment-field">选择本机演练包（JSON，最大32 MB）
      <input type="file" accept=".json,application/json" disabled={busy} onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) void openPrivate(file);
      }} />
    </label>
    <p>这是独立的本机格式，请勿在活动的「当日购买清单」中导入。</p>
    {privateData && <button type="button" className="secondary" disabled={busy} onClick={() => setMode('private')}>
      继续 {privateData.title} · {privateData.fixture.requestCount} 项需求
    </button>}
    {busy && <p role="status">正在准备演练…</p>}
    {importError && <p role="alert" className="environment-error">{importError}</p>}
    <h2>内置样例</h2>
    <p>原有18条测试需求仍可独立使用，不影响上面的图片演练。</p>
    {error && <p role="alert">暂时无法读取内置演练的进度，可以重试打开。</p>}
    <div className="environment-actions">
      <button type="button" className="primary" disabled={busy} onClick={() => void openBuiltin()}>{data ? '继续内置样例' : '打开内置样例'}</button>
      <button type="button" className="secondary" disabled={busy} onClick={onBack}>返回个人档案</button>
    </div>
  </section></main>;
}
