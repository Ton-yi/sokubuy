import { useCallback, useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Bell } from 'lucide-react';
import { disableFieldPush, enableFieldPush, loadFieldPushState, type FieldPushState } from '../lib/field-notifications.ts';
import { getLocale } from '../i18n/index.ts';
import { getFieldDeepTranslator, useFieldDeepMessages } from '../i18n/field-deep.ts';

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
      if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : getFieldDeepTranslator(getLocale())('pushReadError'));
    });
    return () => request.abort();
  }, [client, userId, attempt]);

  const toggle = useCallback(() => {
    setBusy(true);
    setError('');
    const operation = state?.subscribed ? disableFieldPush(client, userId) : enableFieldPush(client, userId);
    void operation.then(setState).catch(cause => {
      setError(cause instanceof Error ? cause.message : getFieldDeepTranslator(getLocale())('pushUpdateError'));
    }).finally(() => setBusy(false));
  }, [client, userId, state?.subscribed]);

  const retry = useCallback(() => {
    setError('');
    setAttempt(value => value + 1);
  }, []);

  return { state, error, busy, toggle, retry };
}

function FieldPushSettingsView({ controller }: { controller: FieldPushController }) {
  const { t } = useFieldDeepMessages();
  const { state, error, busy, toggle, retry } = controller;
  return <section className="field-push-settings" aria-label={t('pushTitle')}>
    <strong className="field-push-settings-title"><Bell size={18} aria-hidden="true" /> {t('pushTitle')}</strong>
    {state?.supported === false ? <p>{t('pushUnsupportedHint')}</p>
      : state?.permission === 'denied' ? <p>{t('pushDeniedHint')}</p>
        : state?.ready ? <><p>{t('pushReadyHint')}</p>
          <button type="button" className="secondary" disabled={busy} onClick={toggle}>{state.subscribed ? t('pushDisableBtn') : t('pushEnableBtn')}</button></>
          : <button type="button" className="secondary" onClick={retry}>{t('pushCheckReadyBtn')}</button>}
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
