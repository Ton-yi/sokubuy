import { useEffect, useId, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Check, Copy, Link2, Save, Undo2 } from 'lucide-react';
import { updateEventSlug } from '../lib/access-passphrases.ts';
import {
  buildCleanWorkspaceUrl,
  inspectSlugInput,
  normalizeSlugInput,
  resolveRouteKey,
  SLUG_MAX_LENGTH,
} from '../lib/clean-routes.ts';
import { getLocale } from '../i18n/index.ts';
import { getWorkspaceTranslator, useWorkspaceMessages } from '../i18n/workspace.ts';
import { Button } from '../ui/index.ts';
import { ClearInputButton, currentSiteUrl, InputShell, useCopyFeedback } from './access-passphrase-controls.tsx';
import { SlugLivePreviewBar } from './activity-studio/EventStudioPreviewWidgets.tsx';

export interface EventSlugFieldProps {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  eventId: string;
  /** Current saved event slug (null/undefined when unset). */
  slug?: string | null | undefined;
  /** Parent team slug (falls back to teamId in the clean URL preview). */
  teamSlug?: string | null | undefined;
  disabled?: boolean | undefined;
  onSaved?: ((slug: string | null) => void) | undefined;
  onBusyChange?: ((busy: boolean) => void) | undefined;
}

export function EventSlugField({
  client,
  userId,
  teamId,
  eventId,
  slug = null,
  teamSlug = null,
  disabled = false,
  onSaved,
  onBusyChange,
}: EventSlugFieldProps) {
  const { t } = useWorkspaceMessages();
  const baseline = normalizeSlugInput(slug);
  const [value, setValue] = useState(baseline);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const controllerRef = useRef<AbortController | null>(null);
  const callbacks = useRef({ onSaved, onBusyChange });
  callbacks.current = { onSaved, onBusyChange };
  const inputId = useId(), hintId = useId();
  const { copiedKey, copyError, copy } = useCopyFeedback();

  useEffect(() => {
    setValue(baseline);
    setError('');
    setMessage('');
  }, [teamId, eventId, baseline]);

  useEffect(() => () => {
    controllerRef.current?.abort();
    callbacks.current.onBusyChange?.(false);
  }, []);

  const inspected = inspectSlugInput(value);
  const dirty = inspected.normalized !== baseline;
  const invalid = inspected.status !== 'empty' && inspected.status !== 'valid';
  const teamKey = resolveRouteKey(teamSlug, teamId);
  const previewUrl = inspected.status === 'valid'
    ? buildCleanWorkspaceUrl({ teamKey, eventKey: inspected.normalized, siteUrl: currentSiteUrl() })
    : '';
  const locked = disabled || saving;

  async function save() {
    if (locked || !dirty || invalid) return;
    const controller = new AbortController();
    controllerRef.current?.abort();
    controllerRef.current = controller;
    setSaving(true);
    setError('');
    setMessage('');
    callbacks.current.onBusyChange?.(true);
    try {
      const nextSlug = inspected.status === 'empty' ? null : inspected.normalized;
      const result = await updateEventSlug(client, userId, teamId, eventId, nextSlug, controller.signal);
      if (controller.signal.aborted) return;
      setValue(result.slug ?? '');
      const tNow = getWorkspaceTranslator(getLocale());
      setMessage(result.slug ? tNow('slugSaved') : tNow('slugCleared'));
      callbacks.current.onSaved?.(result.slug);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('slugSaveErr'));
      }
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
      if (!controller.signal.aborted) {
        setSaving(false);
        callbacks.current.onBusyChange?.(false);
      }
    }
  }

  let hintText: string;
  let hintTone: 'muted' | 'ok' | 'danger' = 'muted';
  if (inspected.status === 'valid') {
    hintTone = 'ok';
    hintText = t('teamSlugPreview', { url: previewUrl });
  } else if (inspected.status === 'reserved') {
    hintTone = 'danger';
    hintText = t('teamSlugReservedErr', { slug: inspected.normalized });
  } else if (inspected.status === 'too_short' || inspected.status === 'too_long' || inspected.status === 'invalid_format') {
    hintTone = 'danger';
    hintText = t('teamSlugFormatErr');
  } else if (baseline) {
    hintText = t('slugClearHint');
  } else {
    hintText = t('slugDefaultHint', { exampleUrl: buildCleanWorkspaceUrl({ teamKey, eventKey: 'c109-2026', siteUrl: currentSiteUrl() }) });
  }

  return (
    <div className="activity-panel-field" data-event-slug-field="">
      <div className="access-field-head">
        <label htmlFor={inputId}>{t('slugEventLabel')}</label>
        <span className="access-meter-count ui-num">{`${value.length} / ${SLUG_MAX_LENGTH}`}</span>
      </div>
      <InputShell trailing={
        <ClearInputButton visible={Boolean(value)} disabled={locked} onClear={() => { setValue(''); setError(''); setMessage(''); }} label={t('slugClearAria')} />
      }>
        <input
          id={inputId}
          type="text"
          className="access-mono-input"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={SLUG_MAX_LENGTH}
          value={value}
          disabled={locked}
          placeholder={t('slugEventPlaceholder')}
          aria-invalid={invalid || undefined}
          aria-describedby={hintId}
          onChange={event => {
            setValue(event.currentTarget.value.toLowerCase());
            setError('');
            setMessage('');
          }}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              event.preventDefault();
              void save();
            }
          }}
        />
      </InputShell>
      <small id={hintId} className="activity-panel-help" data-tone={hintTone}
        style={hintTone === 'danger' ? { color: 'var(--ui-danger-fg)' } : hintTone === 'ok' ? { color: 'var(--ui-ok-fg)' } : undefined}>
        {hintText}
      </small>
      {previewUrl && (
        <SlugLivePreviewBar
          fullUrl={previewUrl}
          slug={inspected.normalized}
          copied={copiedKey === 'event-slug-bar'}
          onCopy={() => { void copy('event-slug-bar', previewUrl); }}
        />
      )}
      <div className="access-code-actions">
        <Button type="button" variant="secondary" size="sm" scene="crisp" loading={saving} disabled={locked || !dirty || invalid}
          onClick={() => { void save(); }}>
          {!saving && <Save size={13} aria-hidden="true" />}{saving ? t('commonSaving') : t('slugSaveBtn')}
        </Button>
        {dirty && (
          <Button type="button" variant="ghost" size="sm" scene="crisp" disabled={locked}
            onClick={() => { setValue(baseline); setError(''); setMessage(''); }}>
            <Undo2 size={13} aria-hidden="true" />{t('commonRestore')}
          </Button>
        )}
        {previewUrl && !dirty && (
          <Button type="button" variant="ghost" size="sm" scene="crisp" onClick={() => { void copy('event-slug-url', previewUrl); }}>
            {copiedKey === 'event-slug-url' ? <Check size={13} aria-hidden="true" /> : <Link2 size={13} aria-hidden="true" />}
            {copiedKey === 'event-slug-url' ? t('slugCopiedEventUrl') : t('slugCopyEventUrl')}
          </Button>
        )}
        {previewUrl && !dirty && (
          <Button type="button" variant="ghost" size="sm" scene="crisp"
            onClick={() => { void copy('event-field-url', buildCleanWorkspaceUrl({ teamKey, eventKey: inspected.normalized, field: true, siteUrl: currentSiteUrl() })); }}>
            {copiedKey === 'event-field-url' ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
            {copiedKey === 'event-field-url' ? t('slugCopiedFieldUrl') : t('slugCopyFieldUrl')}
          </Button>
        )}
      </div>
      {copyError && <p className="access-inline-error" role="alert">{copyError}</p>}
      {error && <p className="access-error" role="alert">{error}</p>}
      {message && <p className="access-message" role="status">{message}</p>}
    </div>
  );
}

export default EventSlugField;
