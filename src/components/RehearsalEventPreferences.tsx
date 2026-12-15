import { useEffect, useState } from 'react';
import { type EventPreferences, readEventPreferences } from '../lib/event-preferences.ts';
import { saveEventPreference } from '../lib/event-preference-write.ts';
import { loadFieldOperations } from '../lib/field-operations.ts';
import type { RehearsalFieldSandbox } from '../lib/rehearsal-field-client.ts';
import { EventPreferenceSwitches } from './EventPreferenceSwitches.tsx';

export function RehearsalEventPreferences({ sandbox }: { sandbox: RehearsalFieldSandbox }) {
  const [open, setOpen] = useState(false);
  return <details className="rehearsal-dock__preferences" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>活动首选项</summary>
    {open && <PreferenceEditor sandbox={sandbox} />}
  </details>;
}

function PreferenceEditor({ sandbox }: { sandbox: RehearsalFieldSandbox }) {
  const { client, userId, location: { teamId, eventId } } = sandbox;
  const [preferences, setPreferences] = useState<EventPreferences>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void loadFieldOperations(client, teamId, eventId, controller.signal, userId)
      .then(snapshot => setPreferences(readEventPreferences(snapshot)))
      .catch(() => { if (!controller.signal.aborted) setError('无法读取活动首选项。请重新展开面板。'); });
    return () => controller.abort();
  }, [client, teamId, eventId, userId]);

  async function toggle(key: keyof EventPreferences) {
    if (saving || !preferences) return;
    setSaving(true);
    setError('');
    try {
      setPreferences(await saveEventPreference(client, userId, teamId, eventId, key, !preferences[key]));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '活动首选项未能保存。');
    } finally {
      setSaving(false);
    }
  }
  return <>
    {preferences && <EventPreferenceSwitches preferences={preferences} disabled={saving} onToggle={toggle} />}
    {!preferences && !error && <p role="status">正在读取活动首选项…</p>}
    {error && <p role="alert">{error}</p>}
  </>;
}
