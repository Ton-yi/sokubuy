import { useEffect, useState, type CSSProperties } from 'react';
import { Check, Copy, RefreshCw } from 'lucide-react';
import type { EventPriorityMode, PriorityDisplayTone, ResolvedPriorityDisplayStyle } from '../../domain/priority.ts';
import {
  buildPriorityPreviewSamples,
  splitCleanUrlHighlight,
  summarizeRunnerSelectorBar,
  type RunnerPreviewDayInput,
  type RunnerSelectorPreviewState,
} from '../../lib/event-studio-preview.ts';
import { useEventStudioCopy, type EventStudioCopyKey } from './event-studio-widgets-i18n.ts';
import './event-studio-upgrade.css';

const joinClasses = (...names: readonly (string | undefined)[]) => names.filter(Boolean).join(' ');

/** The day's own label, or `MM/DD` from an ISO date. */
const dayText = (day: RunnerPreviewDayInput) => day.label?.trim() || day.date.slice(5, 10).replace('-', '/');

/* ==================== Runner selector bar ==================== */

export type RunnerSelectorPreviewProps = {
  days: readonly RunnerPreviewDayInput[];
  activeDate?: string | null;
  autoSimplify?: boolean;
  className?: string;
};

function outcomeKey({ outcome, dayCount }: RunnerSelectorPreviewState, autoSimplify: boolean): EventStudioCopyKey {
  if (dayCount === 0) return 'outcomeNoDays';
  if (outcome === 'empty') return 'outcomeNoHalls';
  if (!autoSimplify) return 'outcomeSimplifyOff';
  if (outcome === 'collapsed') return 'outcomeCollapsed';
  if (outcome === 'days_hidden') return 'outcomeDaysHidden';
  return outcome === 'halls_hidden' ? 'outcomeHallsHidden' : 'outcomeBothShown';
}

export function RunnerSelectorPreview({ days, activeDate = null, autoSimplify = true, className }: RunnerSelectorPreviewProps) {
  const { c } = useEventStudioCopy();
  // A local peek lasts until the host moves its own active day, or the peeked day is removed.
  const [peek, setPeek] = useState<{ date: string; from: string | null } | null>(null);
  const peekStillValid = Boolean(peek && peek.from === activeDate && days.some(day => day.date === peek.date));
  useEffect(() => {
    if (peek && !peekStillValid) setPeek(null);
  }, [peek, peekStillValid]);
  const peekDate = peekStillValid && peek ? peek.date : activeDate;
  const state = summarizeRunnerSelectorBar(days, peekDate, autoSimplify);
  const validDays = days.filter(day => Boolean(day.date));
  const activeDay = validDays.find(day => day.date === state.activeDate);

  return (
    <div className={joinClasses('esu-runner', className)} data-outcome={state.outcome}>
      <div className="esu-runner-bar" role="group" aria-label={c('runnerBar')}>
        {state.collapsed && activeDay && (
          <span className="esu-runner-single esu-enter">
            <b>{dayText(activeDay)}</b><span aria-hidden="true">·</span><span lang="ja">{state.activeHalls[0]}</span>
          </span>
        )}
        {state.showDays && (
          <div className="esu-days" role="group" aria-label={c('runnerDays')}>
            {validDays.map((day, index) => (
              <button key={`${day.date}-${index}`} type="button" className="esu-day" aria-pressed={day.date === state.activeDate}
                onClick={() => setPeek({ date: day.date, from: activeDate })}>
                {dayText(day)}
              </button>
            ))}
          </div>
        )}
        {state.showHalls && (
          <ul key={state.activeDate} className="esu-halls esu-enter" lang="ja">
            {state.activeHalls.map((hall, index) => (
              <li key={`${hall}-${index}`} className="esu-hall" data-first={index === 0 || undefined}>{hall}</li>
            ))}
          </ul>
        )}
        {state.outcome === 'empty' && (
          <span className="esu-runner-empty">{c(state.dayCount === 0 ? 'runnerNoDays' : 'runnerNoHalls')}</span>
        )}
      </div>
      <p className="esu-runner-note" role="status">{c(outcomeKey(state, autoSimplify))}</p>
    </div>
  );
}

/* ==================== Live short link ==================== */

export type SlugLivePreviewBarProps = {
  fullUrl: string;
  slug: string;
  onCopy?: () => void;
  copied?: boolean;
  disabled?: boolean;
  label?: string;
  copyLabel?: string;
  copiedLabel?: string;
};

export function SlugLivePreviewBar({
  fullUrl, slug, onCopy, copied = false, disabled = false, label, copyLabel, copiedLabel,
}: SlugLivePreviewBarProps) {
  const { c } = useEventStudioCopy();
  const { prefix, highlight } = splitCleanUrlHighlight(fullUrl, slug);
  const copiedText = copiedLabel ?? c('slugCopied');

  return (
    <div className="esu-slug" role="group" aria-label={label ?? c('slugLabel')}>
      {label && <span className="esu-slug-label" aria-hidden="true">{label}</span>}
      <div className="esu-slug-bar">
        <span className="esu-slug-url">{prefix}{highlight && <b>{highlight}</b>}</span>
        {onCopy && (
          <button type="button" className="esu-slug-copy" data-flash={copied ? '' : undefined} disabled={disabled || !fullUrl.trim()} onClick={onCopy}>
            {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
            {copied ? copiedText : copyLabel ?? c('slugCopy')}
          </button>
        )}
      </div>
      <span className="esu-sr" role="status">{copied ? copiedText : ''}</span>
    </div>
  );
}

/* ==================== Priority mode ==================== */

export type PriorityModeLivePreviewProps = {
  mode: EventPriorityMode;
  style?: ResolvedPriorityDisplayStyle;
  className?: string;
};

/** Fill strength backs up the hue, so tiers stay apart without relying on color alone. */
const TONE_VARIANT: Readonly<Record<PriorityDisplayTone, 'solid' | 'soft' | 'outline'>> = {
  danger: 'solid',
  accent: 'solid',
  warn: 'soft',
  info: 'soft',
  pine: 'soft',
  sky: 'soft',
  terracotta: 'soft',
  indigo: 'soft',
  neutral: 'outline',
  muted: 'outline',
};

export function PriorityModeLivePreview({ mode, style, className }: PriorityModeLivePreviewProps) {
  const { locale, c } = useEventStudioCopy();
  const samples = buildPriorityPreviewSamples(mode, style, locale);

  return (
    <div className={joinClasses('esu-prio', className)} data-mode={mode}>
      <ul key={mode} className="esu-prio-list" aria-label={c('prioSamples')}>
        {samples.map(({ boothCode, label, tone }, index) => (
          <li key={boothCode} className="esu-prio-booth" style={{ '--esu-i': index } as CSSProperties}>
            {tone && <span className="esu-tag" data-tone={tone} data-variant={TONE_VARIANT[tone]}>{label}</span>}
            <span className="esu-prio-code" lang="ja">{boothCode}</span>
          </li>
        ))}
      </ul>
      {mode === 'off' && <p className="esu-prio-note">{c('prioOff')}</p>}
    </div>
  );
}

/* ==================== Passphrase matrix cell ==================== */

export type PassphraseMatrixFlashBadgeProps = {
  code: string;
  flashKey?: number | string;
  roleLabel: string;
  dayLabel?: string;
  copied?: boolean;
  disabled?: boolean;
  onRoll?: () => void;
  onCopy?: () => void;
};

export function PassphraseMatrixFlashBadge({
  code, flashKey, roleLabel, dayLabel, copied = false, disabled = false, onRoll, onCopy,
}: PassphraseMatrixFlashBadgeProps) {
  const { c } = useEventStudioCopy();
  // Flash only for a change after mount, so reopening the step does not light up the whole matrix.
  const [firstKey] = useState(flashKey);
  const flashing = flashKey !== undefined && flashKey !== firstKey;
  const who = [dayLabel, roleLabel].filter(Boolean).join(' · ');

  return (
    <div className="esu-pass" role="group" aria-label={who}>
      <div className="esu-pass-body">
        <span className="esu-pass-label" aria-hidden="true">{who}</span>
        {code
          ? <code key={flashKey} className="esu-pass-code" data-flash={flashing ? '' : undefined}>{code}</code>
          : <span className="esu-pass-empty">{c('passEmpty')}</span>}
      </div>
      {(onRoll || onCopy) && (
        <span className="esu-pass-acts">
          {onRoll && (
            <button type="button" className="esu-icon-btn" data-act="roll" disabled={disabled} aria-label={c('passRoll', { who })} title={c('passRoll', { who })} onClick={onRoll}>
              <RefreshCw size={16} aria-hidden="true" />
            </button>
          )}
          {onCopy && (
            <button type="button" className="esu-icon-btn" data-copied={copied || undefined} disabled={disabled || !code} aria-label={c('passCopy', { who })} title={c('passCopy', { who })} onClick={onCopy}>
              {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
            </button>
          )}
        </span>
      )}
      <span className="esu-sr" role="status">{copied ? c('passCopied', { who }) : ''}</span>
    </div>
  );
}
