import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Lock, Plus } from 'lucide-react';
import {
  DEFAULT_EVENT_DEFERRAL_REMINDER_TEMPLATE, EVENT_DEFERRAL_LEAD_MINUTES, EVENT_DEFERRAL_REMINDER_TEMPLATE_MAX_LENGTH,
  EVENT_DEFERRAL_TIME_STEPS, countDeferralNameChars, validateEventDeferralDefaults, type EventDeferralDefaults,
} from '../../lib/event-preferences.ts';
import { alignFieldClock } from '../../lib/field-preferences.ts';
import { useFieldV090Wave2Messages } from '../../i18n/field-v090-wave2.ts';
import { SegmentedControl, SegmentedControlItem } from '../../ui/SegmentedControl.tsx';
import { FieldTimeWheel, Wheel } from '../FieldPreferences.tsx';
import type { DeferralSyncStatus } from './DeferralListPanel.tsx';
import './deferral-editor.css';

export type DeferralDefaultsSectionProps = {
  scene: 'crisp' | 'expressive';
  defaults: EventDeferralDefaults;
  canManage: boolean;
  /** Shared with the list panel above, which also shows errors and the retry button. */
  syncStatus?: DeferralSyncStatus;
  /** Always receives all four values. Return false or reject when nothing was saved. */
  onSave: (defaults: EventDeferralDefaults) => void | boolean | Promise<void | boolean>;
};

const SAVE_DELAY = 500;
const variables = [['{booth}', 'deferralVarBooth'], ['{time}', 'deferralVarTime'], ['{lead}', 'deferralVarLead']] as const;

/**
 * Keeps unsaved edits on top of the shared values. Requests run one at a time: an edit made while the host is
 * saving waits for it, and a failed save falls back to the shared values.
 */
function useDefaultsDraft({ defaults, canManage, syncStatus, onSave }: DeferralDefaultsSectionProps) {
  const [edits, setEdits] = useState<Partial<EventDeferralDefaults>>({});
  const current = useRef(edits);
  const unsent = useRef(false);
  const running = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const blocked = !canManage || syncStatus === 'saving' || syncStatus === 'offline';
  const host = useRef({ defaults, blocked, onSave });
  host.current = { defaults, blocked, onSave };

  const put = useCallback((next: Partial<EventDeferralDefaults>) => {
    current.current = next;
    setEdits(next);
  }, []);

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    if (!unsent.current || running.current || host.current.blocked) return;
    const { defaults: shared, onSave: save } = host.current;
    const merged = { ...shared, ...current.current };
    const result = validateEventDeferralDefaults({
      defaultTime: alignFieldClock(merged.defaultTime, merged.timeStep),
      timeStep: merged.timeStep, leadMinutes: merged.leadMinutes, reminderTemplate: merged.reminderTemplate,
    });
    unsent.current = false;
    if (!result.ok || JSON.stringify(result.defaults) === JSON.stringify({
      defaultTime: shared.defaultTime, timeStep: shared.timeStep, leadMinutes: shared.leadMinutes, reminderTemplate: shared.reminderTemplate,
    })) {
      put({});
      return;
    }
    put(result.defaults);
    running.current = true;
    let saved = false;
    try { saved = await save(result.defaults) !== false; } catch { /* The host reports it in the sync line. */ }
    running.current = false;
    if (unsent.current) void flush();
    else if (!saved) put({});
  }, [put]);

  const edit = useCallback((patch: Partial<EventDeferralDefaults>, when: 'now' | 'idle' | 'blur') => {
    unsent.current = true;
    put({ ...current.current, ...patch });
    clearTimeout(timer.current);
    if (when === 'now') void flush();
    else if (when === 'idle') timer.current = setTimeout(() => void flush(), SAVE_DELAY);
  }, [flush, put]);

  // A saved or remote change replaces everything that is not waiting to be sent.
  const shared = JSON.stringify(defaults);
  useEffect(() => { if (!unsent.current) put({}); }, [shared, put]);
  useEffect(() => { if (!blocked) void flush(); }, [blocked, flush]);
  // Closing the settings within the delay must not lose the last turn of a wheel.
  useEffect(() => () => void flush(), [flush]);

  return { value: { ...defaults, ...edits }, edit, flush };
}

function previewText(value: EventDeferralDefaults) {
  return (value.reminderTemplate.trim() || DEFAULT_EVENT_DEFERRAL_REMINDER_TEMPLATE)
    .replaceAll('{booth}', 'A12a').replaceAll('{time}', value.defaultTime).replaceAll('{lead}', String(value.leadMinutes));
}

/** Event-wide starting values for new deferrals. Members who cannot change them get a plain summary. */
export function DeferralDefaultsSection(props: DeferralDefaultsSectionProps) {
  const { scene, canManage, syncStatus } = props;
  const { t } = useFieldV090Wave2Messages();
  const { value, edit, flush } = useDefaultsDraft(props);
  const id = useId();
  const template = useRef<HTMLTextAreaElement>(null);
  const caret = useRef<[number, number] | null>(null);
  const crisp = scene === 'crisp';
  const disabled = syncStatus === 'saving' || syncStatus === 'offline';
  const minutes = (count: number) => t('deferralMinutes', { count });
  const lead = (count: number) => count === 0 ? t('deferralLeadOnTime') : minutes(count);
  const length = countDeferralNameChars(value.reminderTemplate);
  const preview = t('deferralTemplatePreview', { text: previewText(value) });

  function insert(variable: string) {
    const field = template.current;
    const text = value.reminderTemplate;
    const [start, end] = caret.current ?? [text.length, text.length];
    const next = text.slice(0, start) + variable + text.slice(end);
    if (next.length > EVENT_DEFERRAL_REMINDER_TEMPLATE_MAX_LENGTH) return;
    const position = start + variable.length;
    const focused = document.activeElement === field;
    caret.current = [position, position];
    edit({ reminderTemplate: next }, focused ? 'blur' : 'idle');
    // Only an open keyboard keeps the focus; tapping a variable does not open one.
    if (focused) requestAnimationFrame(() => field?.setSelectionRange(position, position));
  }

  return (
    <section className="dl-editor dl-defaults" data-ui-root="" data-ui-scene={scene} aria-labelledby={id + '-title'}>
      <header className="dl-heading">
        <h3 id={id + '-title'}>{t('deferralDefaultsTitle')}</h3>
        {!canManage && <span className="dl-lock"><Lock size={12} aria-hidden />{t('deferralManagerOnly')}</span>}
      </header>
      {!canManage ? (
        <dl className="dl-summary">
          <div><dt>{t('deferralTimeStep')}</dt><dd>{minutes(value.timeStep)}</dd></div>
          <div><dt>{t('deferralDefaultTime')}</dt><dd>{value.defaultTime}</dd></div>
          <div><dt>{t('deferralLead')}</dt><dd>{lead(value.leadMinutes)}</dd></div>
          <div data-wide=""><dt>{t('deferralTemplate')}</dt><dd>{value.reminderTemplate}</dd></div>
        </dl>
      ) : <>
        <div className="dl-field" data-inline="">
          <span className="dl-label" aria-hidden="true">{t('deferralTimeStep')}</span>
          <SegmentedControl<string> aria-label={t('deferralTimeStep')} className="dl-steps" scene={scene} disabled={disabled}
            value={String(value.timeStep)} onValueChange={next => {
              const timeStep = EVENT_DEFERRAL_TIME_STEPS.find(step => String(step) === next);
              if (timeStep) edit({ timeStep, defaultTime: alignFieldClock(value.defaultTime, timeStep) }, 'now');
            }}>
            {EVENT_DEFERRAL_TIME_STEPS.map(step => (
              <SegmentedControlItem key={step} value={String(step)}>{minutes(step)}</SegmentedControlItem>
            ))}
          </SegmentedControl>
        </div>
        {crisp ? <>
          <label className="dl-field" data-inline="">
            <span className="dl-label">{t('deferralDefaultTime')}</span>
            <input type="time" className="dl-input" step={value.timeStep * 60} value={value.defaultTime} disabled={disabled}
              onBlur={() => void flush()}
              onChange={event => {
                const defaultTime = event.currentTarget.value.slice(0, 5);
                if (!defaultTime) return;
                // A half-typed minute is off the scale. It waits for blur, so it is not rounded while typing.
                edit({ defaultTime }, alignFieldClock(defaultTime, value.timeStep) === defaultTime ? 'idle' : 'blur');
              }} />
          </label>
          <label className="dl-field" data-inline="">
            <span className="dl-label">{t('deferralLead')}</span>
            <select className="dl-input" value={value.leadMinutes} disabled={disabled} onChange={event => {
              const leadMinutes = EVENT_DEFERRAL_LEAD_MINUTES.find(minute => minute === Number(event.currentTarget.value));
              if (leadMinutes !== undefined) edit({ leadMinutes }, 'idle');
            }}>
              {EVENT_DEFERRAL_LEAD_MINUTES.map(minute => <option key={minute} value={minute}>{lead(minute)}</option>)}
            </select>
          </label>
        </> : (
          <div className="dl-wheels">
            <div>
              <div className="dl-wheel-head"><span className="dl-label">{t('deferralDefaultTime')}</span><b>{value.defaultTime}</b></div>
              <FieldTimeWheel value={value.defaultTime} step={value.timeStep} disabled={disabled}
                onChange={defaultTime => edit({ defaultTime }, 'idle')} />
            </div>
            <div data-single-wheel="">
              <div className="dl-wheel-head"><span className="dl-label" aria-hidden="true">{t('deferralLead')}</span><b>{lead(value.leadMinutes)}</b></div>
              <Wheel label={t('deferralLead')} items={EVENT_DEFERRAL_LEAD_MINUTES.map(lead)} disabled={disabled}
                index={EVENT_DEFERRAL_LEAD_MINUTES.indexOf(value.leadMinutes)}
                onChange={index => edit({ leadMinutes: EVENT_DEFERRAL_LEAD_MINUTES[index] }, 'idle')} />
            </div>
          </div>
        )}
        <div className="dl-field">
          <label className="dl-name" htmlFor={id + '-template'}>
            {t('deferralTemplate')}
            <span className="ui-num" aria-label={t('deferralTemplateCountAria', { count: length })}>
              {length}/{EVENT_DEFERRAL_REMINDER_TEMPLATE_MAX_LENGTH}
            </span>
          </label>
          <textarea ref={template} id={id + '-template'} className="dl-input dl-textarea" rows={2} disabled={disabled}
            maxLength={EVENT_DEFERRAL_REMINDER_TEMPLATE_MAX_LENGTH} placeholder={DEFAULT_EVENT_DEFERRAL_REMINDER_TEMPLATE}
            aria-describedby={id + '-preview'} value={value.reminderTemplate}
            onSelect={event => { caret.current = [event.currentTarget.selectionStart, event.currentTarget.selectionEnd]; }}
            // The reminder is one line: a line break would fail validation.
            onChange={event => edit({ reminderTemplate: event.currentTarget.value.replace(/[\u0000-\u001f\u007f]+/g, ' ') }, 'blur')}
            onBlur={() => void flush()} />
          <div className="dl-variables" role="group" aria-label={t('deferralTemplateInsertAria')}>
            {variables.map(([variable, label]) => (
              <button key={variable} type="button" title={variable}
                disabled={disabled || value.reminderTemplate.length + variable.length > EVENT_DEFERRAL_REMINDER_TEMPLATE_MAX_LENGTH}
                onMouseDown={event => event.preventDefault()} onClick={() => insert(variable)}>
                <Plus size={13} strokeWidth={2.5} aria-hidden />{t(label)}
              </button>
            ))}
          </div>
          <p id={id + '-preview'} className="dl-template-preview">{preview}</p>
        </div>
      </>}
    </section>
  );
}
