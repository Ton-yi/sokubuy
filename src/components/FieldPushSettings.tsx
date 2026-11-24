import { useCallback, useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Bell } from 'lucide-react';
import { disableFieldPush, enableFieldPush, loadFieldPushState, type FieldPushState } from '../lib/field-notifications.ts';

export type FieldPushController = {
  state?: FieldPushState;
  error: string;
  busy: boolean;
  toggle: () => void;
  retry: () => void;
};

export function useFieldPushSettings(client: SupabaseClient, userId: string): FieldPushController {
  const [state, setState] = useState<FieldPushState>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    void loadFieldPushState(client, userId, request.signal).then(result => {
      if (!request.signal.aborted) setState(result);
    }).catch(cause => {
      if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : '无法读取通知状态。');
    });
    return () => request.abort();
  }, [client, userId, attempt]);

  const toggle = useCallback(() => {
    setBusy(true);
    setError('');
    const operation = state?.subscribed ? disableFieldPush(client, userId) : enableFieldPush(client, userId);
    void operation.then(setState).catch(cause => {
      setError(cause instanceof Error ? cause.message : '暂时无法更新通知。');
    }).finally(() => setBusy(false));
  }, [client, userId, state?.subscribed]);

  const retry = useCallback(() => {
    setError('');
    setAttempt(value => value + 1);
  }, []);

  return { state, error, busy, toggle, retry };
}

function FieldPushSettingsView({ controller }: { controller: FieldPushController }) {
  const { state, error, busy, toggle, retry } = controller;
  return <section className="field-push-settings" aria-label="设备通知">
    <strong className="field-push-settings-title"><Bell size={18} aria-hidden="true" /> 设备通知</strong>
    {state?.supported === false ? <p>此浏览器可显示站内提醒。iPhone 可把ソクバイ添加到主屏幕后再启用系统通知。</p>
      : state?.permission === 'denied' ? <p>请在系统或浏览器设置中允许ソクバイ通知。</p>
        : state?.ready ? <><p>本设备可以接收滞后提醒和聊天提及。</p>
          <button type="button" className="secondary" disabled={busy} onClick={toggle}>{state.subscribed ? '关闭系统通知' : '启用系统通知'}</button></>
          : <button type="button" className="secondary" onClick={retry}>检查推送是否就绪</button>}
    {error && <p className="field-error" role="alert">{error}</p>}
  </section>;
}

function StandaloneFieldPushSettings({ client, userId }: { client: SupabaseClient; userId: string }) {
  const controller = useFieldPushSettings(client, userId);
  return <FieldPushSettingsView controller={controller} />;
}

export default function FieldPushSettings(props: { client: SupabaseClient; userId: string; controller?: FieldPushController }) {
  if (props.controller) return <FieldPushSettingsView controller={props.controller} />;
  return <StandaloneFieldPushSettings client={props.client} userId={props.userId} />;
}
