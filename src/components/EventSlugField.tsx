import { useEffect, useId, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Check, Copy, Link2, Save, Undo2 } from 'lucide-react';
import { updateEventSlug } from '../lib/access-passphrases.ts';
import {
  buildCleanWorkspaceUrl,
  inspectSlugInput,
  normalizeSlugInput,
  SLUG_MAX_LENGTH,
} from '../lib/clean-routes.ts';
import { Button } from '../ui/index.ts';
import { ClearInputButton, currentSiteUrl, InputShell, useCopyFeedback } from './access-passphrase-controls.tsx';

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
  const teamKey = teamSlug || teamId;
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
      setMessage(result.slug ? '活动短路径已保存。' : '已清除活动短路径。');
      callbacks.current.onSaved?.(result.slug);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : '活动短路径保存失败，请重试。');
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
    hintText = `简洁网址预览：${previewUrl}`;
  } else if (inspected.status === 'reserved') {
    hintTone = 'danger';
    hintText = `「${inspected.normalized}」为系统保留路径，请更换其他名称。`;
  } else if (inspected.status === 'too_short' || inspected.status === 'too_long' || inspected.status === 'invalid_format') {
    hintTone = 'danger';
    hintText = '需为 3–32 位小写字母、数字或连字符，且首尾不能为连字符。';
  } else if (baseline) {
    hintText = '留空并保存后将清除当前短路径，改回使用默认活动编号访问。';
  } else {
    hintText = `设置后可通过简洁网址直达本场活动，例如 ${buildCleanWorkspaceUrl({ teamKey, eventKey: 'c109-2026', siteUrl: currentSiteUrl() })}`;
  }

  return (
    <div className="activity-panel-field" data-event-slug-field="">
      <div className="access-field-head">
        <label htmlFor={inputId}>活动短路径（选填）</label>
        <span className="access-meter-count ui-num">{`${value.length} / ${SLUG_MAX_LENGTH}`}</span>
      </div>
      <InputShell trailing={
        <ClearInputButton visible={Boolean(value)} disabled={locked} onClear={() => { setValue(''); setError(''); setMessage(''); }} label="清空活动短路径" />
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
          placeholder="例如：c109-2026"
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
      <div className="access-code-actions">
        <Button type="button" variant="secondary" size="sm" scene="crisp" loading={saving} disabled={locked || !dirty || invalid}
          onClick={() => { void save(); }}>
          {!saving && <Save size={13} aria-hidden="true" />}{saving ? '正在保存…' : '保存短路径'}
        </Button>
        {dirty && (
          <Button type="button" variant="ghost" size="sm" scene="crisp" disabled={locked}
            onClick={() => { setValue(baseline); setError(''); setMessage(''); }}>
            <Undo2 size={13} aria-hidden="true" />还原
          </Button>
        )}
        {previewUrl && !dirty && (
          <Button type="button" variant="ghost" size="sm" scene="crisp" onClick={() => { void copy('event-slug-url', previewUrl); }}>
            {copiedKey === 'event-slug-url' ? <Check size={13} aria-hidden="true" /> : <Link2 size={13} aria-hidden="true" />}
            {copiedKey === 'event-slug-url' ? '已复制网址' : '复制活动网址'}
          </Button>
        )}
        {previewUrl && !dirty && (
          <Button type="button" variant="ghost" size="sm" scene="crisp"
            onClick={() => { void copy('event-field-url', buildCleanWorkspaceUrl({ teamKey, eventKey: inspected.normalized, field: true, siteUrl: currentSiteUrl() })); }}>
            {copiedKey === 'event-field-url' ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
            {copiedKey === 'event-field-url' ? '已复制现场网址' : '复制现场直达'}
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
