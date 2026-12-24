import { useId, useMemo } from 'react';
import { AlertTriangle, Info, Lock, Plus, X } from 'lucide-react';
import { useWorkspaceMessages, workspaceActivityStatusLabel } from '../../i18n/workspace.ts';
import { DEFAULT_SITE_URL } from '../../lib/access-passphrase-ux.ts';
import { MAX_INITIAL_EVENT_MEMBERS } from '../../lib/activity-create-wizard.ts';
import { inspectSlugInput, SLUG_MAX_LENGTH } from '../../lib/clean-routes.ts';
import { maxEventDays, validEventDates } from '../../lib/event-calendar.ts';
import { ActivityCreationPassphraseField } from '../AccessPassphrases.tsx';
import { ClearInputButton, InputShell, useCopyFeedback } from '../access-passphrase-controls.tsx';
import type { ActivityCreatePanelProps } from '../ActivityCreatePanel.tsx';
import ActivityLocationFields from '../ActivityLocationFields.tsx';
import {
  ActivityCreateAdvancedSections, studioDayTime, studioPassphraseIssue, studioSay, studioWording,
  type ActivityCreateStudioProps, type StudioCopy,
} from './ActivityCreateAdvancedSections.tsx';
import { ActivityCreateDayPassphraseStrip } from './ActivityCreateDayPassphraseStrip.tsx';
import { StepIntro, StepIssues, type EditableStep } from './ActivityCreateHelpers.tsx';
import { ActivityNameWithBanner } from './ActivityCreateNameBanner.tsx';
import { RunnerSelectorPreview, SlugLivePreviewBar } from './EventStudioPreviewWidgets.tsx';
import './event-studio-upgrade.css';

const COPY = {
  addDay: ['添加举办日', '開催日を追加', 'Add event day'],
  link: ['活动网址', 'イベントURL', 'Event URL'],
  linkReady: ['活动创建后，这个网址就能打开。', 'イベントを作成すると、このURLで開けます。', 'This URL works once the event is created.'],
  linkNoTeam: [
    '团队还没有短路径，创建后请到活动设置复制完整网址。',
    'チームの短縮パスが未設定です。作成後に、イベント設定から正しいURLをコピーしてください。',
    'Your team has no short path yet. After creation, copy the full URL from event settings.',
  ],
  locked: ['已锁定的创建内容', '固定済みの作成内容', 'Locked event details'],
} as const satisfies Record<string, StudioCopy>;

/** Places the footer can jump to; each one is marked with `data-studio-target`. */
export type StudioTarget = EditableStep | 'hours' | 'slug' | 'daypass' | 'passphrase';

/** Where a wizard issue is actually fixed: two steps are split across sections in this layout. */
export function studioTargetOf(step: EditableStep, panel: ActivityCreatePanelProps): StudioTarget {
  if (step === 'schedule') return validEventDates(panel.dates) ? 'hours' : 'schedule';
  if (step !== 'members') return step;
  if (panel.pendingEvent) return 'passphrase';
  const rosterReady = Boolean(panel.roster?.members) && !panel.roster?.error;
  return rosterReady && panel.memberIds.length <= MAX_INITIAL_EVENT_MEMBERS ? 'passphrase' : 'members';
}

/** Opens a collapsed card, scrolls to the section and focuses the field that needs attention. */
export function revealStudioTarget(root: HTMLElement | null, target: StudioTarget): void {
  const section = root?.querySelector<HTMLElement>(`[data-studio-target="${target}"]`);
  if (!section) return;
  if (section instanceof HTMLDetailsElement) section.open = true;
  const fields = [...section.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input:not(:disabled), select:not(:disabled)')];
  const field = fields.find(item => item.getAttribute('aria-invalid') === 'true' || (item.required && !item.value)) ?? fields[0];
  field?.focus({ preventScroll: true });
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  section.scrollIntoView({ block: 'start', behavior: reduceMotion ? 'auto' : 'smooth' });
}

function EventLinkField({ teamSlug, value, disabled, onChange }: {
  teamSlug: string | null | undefined; value: string; disabled: boolean; onChange: (value: string) => void;
}) {
  const { t, locale } = useWorkspaceMessages();
  const inputId = useId();
  const hintId = useId();
  const { copiedKey, copyError, copy } = useCopyFeedback();
  const { normalized, status } = inspectSlugInput(value);
  const invalid = status !== 'empty' && status !== 'valid';
  // Copying is offered only for a URL that will really open, never for the `team` / `event` placeholders.
  const live = status === 'valid' && Boolean(teamSlug);
  const teamBase = `${DEFAULT_SITE_URL}${teamSlug || 'team'}/`;
  const url = `${teamBase}${normalized || 'event'}`;
  const hint = status === 'reserved' ? t('teamSlugReservedErr', { slug: normalized })
    : invalid ? t('teamSlugFormatErr')
      : status === 'empty' ? t('slugDefaultHint', { exampleUrl: `${teamBase}c109-2026` })
        : studioSay(locale, teamSlug ? COPY.linkReady : COPY.linkNoTeam);
  return (
    <div className="activity-panel-field" data-studio-target="slug">
      <label htmlFor={inputId}>{t('slugEventLabel')}</label>
      <InputShell trailing={<ClearInputButton visible={Boolean(value)} disabled={disabled} onClear={() => onChange('')} label={t('slugClearAria')} />}>
        <input id={inputId} type="text" className="access-mono-input" value={value} disabled={disabled} maxLength={SLUG_MAX_LENGTH}
          autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder={t('slugEventPlaceholder')}
          aria-invalid={invalid || undefined} aria-describedby={hintId}
          onChange={event => onChange(event.currentTarget.value.toLowerCase())} />
      </InputShell>
      <p id={hintId} className="activity-panel-help esu-studio-hint" data-invalid={invalid || undefined}>{hint}</p>
      <div className="esu-studio-link" data-live={live || undefined}>
        <SlugLivePreviewBar fullUrl={url} slug={normalized} label={studioSay(locale, COPY.link)} disabled={!live}
          copied={copiedKey === url} onCopy={() => { void copy(url, url); }} />
      </div>
      {copyError && <p className="activity-panel-alert" role="alert">{copyError}</p>}
    </div>
  );
}

/** Read-only view of an unconfirmed attempt; only its passphrase can be typed again. */
function PendingAttemptSummary({ panel, w }: ActivityCreateStudioProps) {
  const { t, locale } = w;
  const { pendingEvent, passphrase, onPassphraseChange, dates, busy, creating } = panel;
  const { scheduleSummary, locationsSummary, portalSummary, membersSummary } = w;
  const titleId = useId();
  const passphraseIssue = studioPassphraseIssue({ panel, w });
  const colon = locale === 'en' ? ': ' : '：';
  const hallNames = (halls: typeof locationsSummary.sharedHalls) =>
    halls.map(hall => `${hall.venueName} · ${hall.hallName}`).join('、') || t('actReviewDayNoHall');
  const rows: readonly (readonly [term: string, detail: string])[] = [
    [t('actNameLabel'), panel.eventName],
    ...(panel.officialUrl?.trim() ? [[t('actOfficialUrlLabel'), panel.officialUrl.trim()] as const] : []),
    [t('actInitialStatusLabel'), workspaceActivityStatusLabel(panel.initialStatus, locale)],
    [t('actStepScheduleLabel'), scheduleSummary.days.map((day, index) =>
      `D${day.dayNumber}  ${dates[index] || t('actReviewNoDateSelected')}  ${studioDayTime(day, t)}`).join('\n')],
    [t('actStepLocationsLabel'), locationsSummary.allDaysSame ? hallNames(locationsSummary.sharedHalls)
      : locationsSummary.byDay.map(day => `D${day.dayNumber}  ${hallNames(day.halls)}`).join('\n')],
    [t('actStepPortalLabel'), [
      portalSummary.priorityModeLabel, portalSummary.accessModeLabel, portalSummary.expiryLabel,
      `${t('actPortalRealtimeTitle')}${colon}${portalSummary.realtimeImportLabel}`,
      `${t('actPortalCutoffTitle')}${colon}${portalSummary.cutoffLockedLabel}`,
    ].join('\n')],
    [studioWording(locale, t('actEventPassphraseHeading')), studioWording(locale, membersSummary.passphraseLabel)],
  ];
  return (
    <div className="activity-create-step esu-lock">
      <div className="activity-panel-recovery activity-create-recovery" role="status">
        <AlertTriangle size={15} aria-hidden="true" />
        <p>{t('actPendingReviewBanner')}</p>
      </div>
      {pendingEvent?.input.configurePassphrase === true && (
        <div className="activity-create-focus-card" data-studio-target="passphrase">
          <ActivityCreationPassphraseField value={passphrase} pending disabled={busy || creating} onChange={onPassphraseChange} />
          {passphraseIssue && <StepIssues messages={[studioWording(locale, passphraseIssue)]} />}
        </div>
      )}
      <section aria-labelledby={titleId}>
        <h3 id={titleId}><Lock size={14} aria-hidden="true" />{studioSay(locale, COPY.locked)}</h3>
        <dl>{rows.map(([term, detail]) => <div key={term}><dt>{term}</dt><dd className="ui-num">{detail}</dd></div>)}</dl>
      </section>
      <div className="activity-create-locked-card">
        <Lock size={15} aria-hidden="true" />
        <div>
          <strong className="ui-num">{t('actLockedInitialMembers', { count: w.lockedMemberIds?.length ?? 0 })}</strong>
          {membersSummary.selectedNames.length > 0 && <p>{membersSummary.selectedNames.join('、')}</p>}
          <small>{t('actLockedMembersHelp')}</small>
        </div>
      </div>
    </div>
  );
}

/** Day chips over the matching passphrase cells, on the same `.esu-day-grid` columns. */
function ScheduleSection({ panel, w }: ActivityCreateStudioProps) {
  const { t, locale, editLocked } = w;
  const { dates, dayPassphrases = {}, onDayPassphrasesChange, passphrase, onPassphraseChange } = panel;
  const passphraseIssue = studioPassphraseIssue({ panel, w });
  const showDateIssues = w.showIssues('schedule') && !validEventDates(dates);

  // Passphrases are keyed by date, so they follow a re-dated day and prune cleanly on clear/remove.
  const movePassphrase = (index: number, nextDate: string | null) => {
    const from = dates[index];
    if (!from || nextDate === from) return;
    if (dates.some((day, dayIndex) => dayIndex !== index && day === from)) return;
    const code = dayPassphrases[from];
    const next = { ...dayPassphrases };
    if (nextDate === null || nextDate === '') {
      if (!(from in next)) return;
      delete next[from];
      onDayPassphrasesChange?.(next);
      return;
    }
    if (!code) return;
    // Never destroy an existing passphrase on a colliding target date; only transfer when target is empty.
    if (!next[nextDate]?.trim()) {
      delete next[from];
      next[nextDate] = code;
      onDayPassphrasesChange?.(next);
    }
  };
  const changeDate = (index: number, value: string) => {
    movePassphrase(index, value);
    w.updateDate(index, value);
  };

  return (
    <div className="activity-create-step" data-studio-target="schedule">
      <StepIntro step="schedule" aside={<span className="activity-pill ui-num">{t('actScheduleTotalDays', { count: dates.length })}</span>} />
      {showDateIssues && <StepIssues messages={w.localizedStepIssues.schedule} />}
      <ol className="esu-day-grid">
        {dates.map((date, index) => {
          const day = t('shellDayNumbered', { number: index + 1 });
          const missing = (showDateIssues && !date) || undefined;
          return (
            <li key={index} className="esu-daychip" data-invalid={missing}>
              <span className="esu-day-badge" aria-hidden="true">{`D${index + 1}`}</span>
              <input type="date" className="ui-num" required value={date} disabled={editLocked} min={dates[index - 1] || undefined}
                aria-label={t('actScheduleDateAria', { day })} aria-invalid={missing}
                onChange={event => changeDate(index, event.currentTarget.value)} />
              {dates.length > 1 && (
                <button type="button" className="esu-icon-btn" disabled={editLocked}
                  aria-label={t('actScheduleRemoveDayAria', { day })} title={t('actScheduleRemoveDayAria', { day })}
                  onClick={() => { movePassphrase(index, null); w.removeDay(index); }}>
                  <X size={16} aria-hidden="true" />
                </button>
              )}
            </li>
          );
        })}
        <li>
          <button type="button" className="esu-dayadd" disabled={editLocked || dates.length >= maxEventDays} onClick={w.addDay}>
            <Plus size={15} aria-hidden="true" />{studioSay(locale, COPY.addDay)}
          </button>
        </li>
      </ol>
      <div data-studio-target="daypass">
        <ActivityCreateDayPassphraseStrip dates={dates} dayPassphrases={dayPassphrases}
          onDayPassphrasesChange={onDayPassphrasesChange} disabled={editLocked}
          activityWide={(
            <div className="activity-create-block" data-studio-target="passphrase">
              {w.passphraseClearedNotice && (
                <div className="activity-create-inline-note" data-tone="warn" role="status">
                  <Info size={14} aria-hidden="true" /><p>{studioWording(locale, t('actPassphraseClearedWarn'))}</p>
                </div>
              )}
              <ActivityCreationPassphraseField value={passphrase} pending={false} disabled={editLocked} onChange={onPassphraseChange} />
              {passphraseIssue && <StepIssues messages={[studioWording(locale, passphraseIssue)]} />}
            </div>
          )} />
      </div>
    </div>
  );
}

export type ActivityCreatePanoramicBodyProps = ActivityCreateStudioProps & {
  /** Shows the locked summary of an unconfirmed attempt instead of the form. */
  verifying: boolean;
};

/** The whole create form on one screen: brand + optional settings on the left, days / passphrases / halls on the right. */
export function ActivityCreatePanoramicBody({ panel, w, verifying }: ActivityCreatePanoramicBodyProps) {
  const { t, editLocked, locationsSummary } = w;
  const { dates, eventName, officialUrl = '', onOfficialUrlChange, onEventSlugChange } = panel;
  const urlId = useId();
  const runnerPreviewDays = useMemo(() => dates.map((date, index) => ({
    date: date.trim(),
    label: t('shellDayNumbered', { number: index + 1 }),
    halls: (locationsSummary.allDaysSame ? locationsSummary.sharedHalls : locationsSummary.byDay[index]?.halls ?? [])
      .map(hall => hall.hallName),
  })).filter(day => Boolean(day.date)), [dates, locationsSummary, t]);
  const hallCount = locationsSummary.totalUniqueHalls;

  return (
    <>
      {verifying && <PendingAttemptSummary panel={panel} w={w} />}
      {/* Stays mounted while verifying: it loads the hall names for the summary and keeps the banner source. */}
      <div className="esu-studio" hidden={verifying}>
        <section className="activity-create-step esu-studio-brand" data-studio-target="basics">
          <StepIntro step="basics" />
          {w.showIssues('basics') && <StepIssues messages={w.localizedStepIssues.basics} />}
          <ActivityNameWithBanner key={`banner-${w.resetSignal}`} teamId={panel.teamId} value={eventName}
            onChange={panel.onEventNameChange} disabled={editLocked} invalid={w.showIssues('basics') && !eventName.trim()}
            bannerFile={panel.bannerFile ?? null} bannerCrop={panel.bannerCrop ?? null} previewUrl={w.bannerPreviewUrl}
            onBannerFileChange={panel.onBannerFileChange} onBannerCropChange={panel.onBannerCropChange} />
          {onOfficialUrlChange && (
            <div className="activity-panel-field">
              <label htmlFor={urlId}>{t('actOfficialUrlLabel')}</label>
              <input id={urlId} type="url" className="activity-panel-input" maxLength={1000} placeholder="https://example.com/"
                value={officialUrl} disabled={editLocked} aria-invalid={w.officialUrlInvalid || undefined}
                onChange={event => onOfficialUrlChange(event.currentTarget.value)} />
            </div>
          )}
          {onEventSlugChange && (
            <EventLinkField teamSlug={panel.teamSlug} value={panel.eventSlug ?? ''} disabled={editLocked} onChange={onEventSlugChange} />
          )}
        </section>

        <div className="esu-studio-core">
          <ScheduleSection panel={panel} w={w} />
          <div className="activity-create-step" data-studio-target="locations">
            <StepIntro step="locations" aside={(
              <span className="activity-pill ui-num" data-tone={hallCount > 0 ? 'ok' : 'warn'}>
                {hallCount > 0 ? t('actLocationsSelectedCount', { count: hallCount }) : t('actLocationsNeedOne')}
              </span>
            )} />
            {w.showIssues('locations') && <StepIssues messages={w.localizedStepIssues.locations} />}
            <ActivityLocationFields client={panel.client} userId={panel.userId} teamId={panel.teamId} dates={dates}
              value={panel.locations} disabled={editLocked} onChange={panel.onLocationsChange} onCatalogLoaded={w.setCatalog} />
            <RunnerSelectorPreview days={runnerPreviewDays} autoSimplify />
            <p className="activity-create-hint"><Info size={13} aria-hidden="true" />{t('actLocationsMapTip')}</p>
          </div>
        </div>

        <ActivityCreateAdvancedSections panel={panel} w={w} />
      </div>
    </>
  );
}
