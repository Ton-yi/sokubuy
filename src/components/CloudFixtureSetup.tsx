import { useEffect, useRef, useState } from 'react';
import { liveQuery } from 'dexie';
import type { SupabaseClient } from '@supabase/supabase-js';
import { FlaskConical } from 'lucide-react';
import {
  cloudFixtureName, prepareCloudFixture, readCloudFixtureSetup, readyCloudFixtureEvent,
  type CloudFixtureAttempt, type CloudFixtureScope,
} from '../lib/cloud-fixture-setup.ts';

type Props = CloudFixtureScope & {
  client: SupabaseClient;
  teamName: string;
  disabled?: boolean;
  onReady: (eventId: string) => void;
  onBusyChange?: (busy: boolean) => void;
};

export default function CloudFixtureSetup({ client, projectRef, userId, teamId, teamName, disabled, onReady, onBusyChange }: Props) {
  const [attempt, setAttempt] = useState<CloudFixtureAttempt | null>();
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const running = useRef<AbortController | undefined>(undefined);
  const ready = readyCloudFixtureEvent(attempt);

  useEffect(() => {
    const subscription = liveQuery(() => readCloudFixtureSetup({ projectRef, userId, teamId })).subscribe({
      next: setAttempt,
      error: () => { setAttempt(null); setError('暂时无法读取保存的准备进度。'); },
    });
    return () => {
      subscription.unsubscribe();
      running.current?.abort();
    };
  }, [projectRef, userId, teamId]);

  async function open() {
    if (disabled || running.current) return;
    if (ready) { onReady(ready); return; }
    const request = new AbortController();
    running.current = request;
    setError('');
    setProgress('正在读取测试地图…');
    onBusyChange?.(true);
    let eventId: string | undefined;
    try {
      eventId = await prepareCloudFixture(client, { projectRef, userId, teamId }, request.signal, setProgress);
    } catch (cause) {
      if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : '准备暂时中断，请重试。');
    } finally {
      running.current = undefined;
      onBusyChange?.(false);
      if (!request.signal.aborted) setProgress('');
    }
    if (eventId && !request.signal.aborted) onReady(eventId);
  }

  return <section className="environment-setup" aria-label="云端测试活动">
    <div className="environment-current-workspace">
      <span className="eyebrow"><FlaskConical size={15} aria-hidden="true" /> 云端验收</span>
      <h3>准备独立测试活动</h3>
      <p>在「{teamName}」下建立「{cloudFixtureName}」，并为東京ビッグサイト的東１２３、東４５６套用测试地图。准备完成后，可选择内置 v2 清单来试导入。</p>
      <button type="button" className="secondary" disabled={disabled || Boolean(progress) || attempt === undefined} onClick={() => void open()}>
        {progress ? '正在准备…' : ready ? '打开云端测试活动' : attempt ? '继续准备云端测试活动' : '准备云端测试活动'}
      </button>
      {progress && <p className="environment-message" role="status">{progress}</p>}
      {error && <p className="environment-error" role="alert">{error}</p>}
    </div>
  </section>;
}
