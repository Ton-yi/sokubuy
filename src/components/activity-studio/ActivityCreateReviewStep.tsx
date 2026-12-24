import {
  AlertTriangle,
  CalendarClock,
  Check,
  Globe,
  Info,
  KeyRound,
  Link2,
  MapPin,
  Settings2,
  Sparkles,
  Users,
} from 'lucide-react';
import { activityStatusTone } from '../../lib/activity-lifecycle.ts';
import { inspectPassphraseInput } from '../../lib/access-passphrase-ux.ts';
import { inspectSlugInput } from '../../lib/clean-routes.ts';
import type {
  ActivityCreateStepId,
  ActivityLocationsSummary,
  ActivityMembersSummary,
  ActivityScheduleSummary,
} from '../../lib/activity-create-wizard.ts';
import type { DualAspectBannerCrop } from '../../lib/dual-aspect-crop.ts';
import type { EventAttempt, InitialEventStatus } from '../../lib/event-attempt.ts';
import {
  workspaceActivityStatusLabel,
  workspaceCreateStepMeta,
  workspaceFormatTokyoDateTime,
  type workspaceSummarizePortalDefaults,
} from '../../i18n/workspace.ts';
import { Button } from '../../ui/index.ts';
import { EventBannerArt } from '../EventBannerCropDialog.tsx';
import {
  HallTags,
  ReviewCard,
  StepIntro,
  StepIssues,
  type EditableStep,
} from './ActivityCreateHelpers.tsx';
import { WizardPassphraseField, cipherTerm, pickCopy, useWizardMessages } from './ActivityCreateSlugField.tsx';

const DAY_CODE_COPY = {
  zh: {
    title: '按日暗号',
    lost: (days: string) => `${days} 的暗号没有保留下来，创建后请在活动设置中补设。`,
  },
  ja: {
    title: '日別の合言葉',
    lost: (days: string) => `${days} の合言葉は保持されていません。作成後にイベント設定で設定してください。`,
  },
  en: {
    title: 'Day passphrases',
    lost: (days: string) => `The passphrase for ${days} was not kept. Set it in event settings after creation.`,
  },
};

export type ActivityCreateReviewStepProps = {
  teamId: string;
  teamSlug: string | null;
  eventName: string;
  eventSlug: string;
  officialUrl: string;
  bannerPreviewUrl: string | null;
  bannerCrop: DualAspectBannerCrop | null;
  initialStatus: InitialEventStatus;
  statusMatchesPlan: boolean;
  effectiveStatusText: string;
  dates: string[];
  passphrase: string;
  onPassphraseChange: (value: string) => void;
  passphraseClearedNotice: boolean;
  dayPassphrases: Record<string, string>;
  pendingEvent: EventAttempt | null;
  busy: boolean;
  creating: boolean;
  portalExpiryInvalid: boolean;
  rosterError?: string;
  onReloadRoster: () => void;
  /** Every open issue per step, including the optional short link and day passphrases. */
  issueGroups: readonly { step: EditableStep; messages: readonly string[] }[];
  localizedMemberIssues: readonly string[];
  showMemberIssues: boolean;
  scheduleSummary: ActivityScheduleSummary;
  locationsSummary: ActivityLocationsSummary;
  portalSummary: ReturnType<typeof workspaceSummarizePortalDefaults>;
  membersSummary: ActivityMembersSummary & { headline: string; passphraseLabel: string };
  onGoToStep: (step: ActivityCreateStepId) => void;
  onMarkAttempted: (step: ActivityCreateStepId) => void;
};

export function ActivityCreateReviewStep({
  teamId, teamSlug, eventName, eventSlug, officialUrl, bannerPreviewUrl, bannerCrop,
  initialStatus, statusMatchesPlan, effectiveStatusText,
  dates, passphrase, onPassphraseChange, passphraseClearedNotice, dayPassphrases,
  pendingEvent, busy, creating, portalExpiryInvalid, rosterError, onReloadRoster,
  issueGroups, localizedMemberIssues, showMemberIssues,
  scheduleSummary, locationsSummary, portalSummary, membersSummary,
  onGoToStep, onMarkAttempted,
}: ActivityCreateReviewStepProps) {
  const { t, locale } = useWizardMessages();
  const dayCopy = pickCopy(locale, DAY_CODE_COPY);
  const hasIssue = (step: EditableStep) => issueGroups.some(group => group.step === step);
  const issueCount = issueGroups.reduce((sum, group) => sum + group.messages.length, 0);
  const slug = inspectSlugInput(eventSlug);

  // A pending attempt only remembers which days had a passphrase; the text itself is lost on reload.
  const pendingDays = pendingEvent ? pendingEvent.input.configureDayPassphraseDays ?? [] : null;
  const dayCodes = dates.flatMap((date, index) => {
    const status = inspectPassphraseInput(dayPassphrases[date] ?? '').status;
    if (!date || (pendingDays ? !pendingDays.includes(date) : status === 'empty')) return [];
    return [{ badge: `D${index + 1}`, date, status }];
  });
  const lostDays = dayCodes.filter(day => day.status === 'empty').map(day => day.badge);

  return (
    <div className="activity-create-step">
      <StepIntro step="review" />
      {pendingEvent && (
        <div className="activity-panel-recovery activity-create-recovery" role="status">
          <AlertTriangle size={15} aria-hidden="true" />
          <p>{t('actPendingReviewBanner')}</p>
        </div>
      )}
      {pendingEvent && pendingEvent.input.configurePassphrase === true && (
        <div className="activity-create-focus-card">
          <WizardPassphraseField value={passphrase} pending
            disabled={busy || creating} onChange={onPassphraseChange} />
          {showMemberIssues && <StepIssues messages={localizedMemberIssues} />}
        </div>
      )}
      {!pendingEvent && issueGroups.length > 0 && (
        <div className="activity-create-checklist" role="group" aria-label={t('actChecklistAria')}>
          <div className="activity-create-checklist-head">
            <AlertTriangle size={14} aria-hidden="true" />
            <strong className="ui-num">{t('actChecklistHeading', { count: issueCount })}</strong>
            <small>{t('actChecklistSub')}</small>
          </div>
          <ul>
            {issueGroups.map(group => (
              <li key={group.step} className="activity-create-checklist-row">
                <span className="activity-create-checklist-step">{cipherTerm(workspaceCreateStepMeta(group.step, locale).label, locale)}</span>
                <span className="activity-create-checklist-msgs">
                  {group.messages.map(message => <span key={message}>{message}</span>)}
                </span>
                <Button variant="ghost" size="sm" scene="crisp" className="activity-create-checklist-go"
                  onClick={() => { onMarkAttempted(group.step); onGoToStep(group.step); }}>
                  {t('actChecklistGoFix')}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {!pendingEvent && issueGroups.length === 0 && (
        <div className="activity-create-ready" role="status">
          <Check size={14} strokeWidth={3} aria-hidden="true" />
          <p>{t('actReviewReadyBanner')}</p>
        </div>
      )}

      <div className="activity-review-grid">
        <ReviewCard title={t('actStepBasicsLabel')} icon={Sparkles} editable={!pendingEvent}
          hasIssue={hasIssue('basics')} onEdit={() => onGoToStep('basics')}>
          <div className="activity-review-basics">
            {bannerPreviewUrl && (
              <EventBannerArt eventId={teamId || 'draft'} name={eventName || t('bannerFallbackEventName')} url={bannerPreviewUrl}
                crop={bannerCrop} size="thumb" className="activity-review-thumb" />
            )}
            <div className="activity-review-basics-text">
              <strong className="activity-review-name" data-empty={eventName.trim() ? undefined : ''}>
                {eventName.trim() || t('commonUnfilled')}
              </strong>
              {bannerPreviewUrl && (
                <small>
                  {t('actReviewBannerAttached', { aspect: bannerCrop ? t('actReviewBannerDual') : '16:9' })}
                </small>
              )}
              {officialUrl.trim() && (
                <small className="activity-review-url">
                  <Globe size={11} aria-hidden="true" />
                  <span>{officialUrl.trim()}</span>
                </small>
              )}
              {slug.status === 'valid' && (
                <span className="esu-link-chip">
                  <Link2 size={12} aria-hidden="true" />
                  <span>skby.app/{teamSlug || '…'}/<b>{slug.normalized}</b></span>
                </span>
              )}
              <div className="activity-review-pills">
                <span className="activity-pill">
                  {t('actReviewInitialStatus', { label: workspaceActivityStatusLabel(initialStatus, locale) })}
                </span>
                <span className="activity-pill" data-tone={statusMatchesPlan ? 'ok' : activityStatusTone(scheduleSummary.effectiveStatus)}>
                  {effectiveStatusText}
                </span>
              </div>
            </div>
          </div>
        </ReviewCard>

        <ReviewCard title={t('actStepScheduleLabel')} icon={CalendarClock} editable={!pendingEvent}
          hasIssue={hasIssue('schedule')} onEdit={() => onGoToStep('schedule')}>
          <div className="activity-review-pills">
            <span className="activity-pill ui-num">{t('actScheduleTotalDays', { count: scheduleSummary.dayCount })}</span>
            <span className="activity-pill" data-tone={scheduleSummary.hasCustomTimes ? 'info' : undefined}>
              {scheduleSummary.hasCustomTimes ? t('actReviewTimesCustom') : t('actReviewTimesAllDay')}
            </span>
          </div>
          <ul className="activity-review-days" data-scroll={scheduleSummary.days.length > 6 ? '' : undefined}>
            {scheduleSummary.days.map(day => {
              const displayDate = dates[day.dayNumber - 1]?.trim() || t('actReviewNoDateSelected');
              const displayTime = day.timeLabel === '全天（未指定时段）'
                ? t('actReviewAllDayUnspecified')
                : day.overnight
                  ? day.timeLabel.replace('次日 ', t('actReviewTimeOvernightPrefix'))
                  : day.timeLabel;
              return (
                <li key={day.dayNumber}>
                  <span className="activity-review-day-no ui-num">{t('shellDayNumbered', { number: day.dayNumber })}</span>
                  <span className="ui-num">{displayDate}</span>
                  <span className="activity-review-day-time ui-num">{displayTime}</span>
                </li>
              );
            })}
          </ul>
          <dl className="activity-review-defs">
            <div><dt>{t('actReviewStartJst')}</dt><dd className="ui-num">{workspaceFormatTokyoDateTime(scheduleSummary.bounds.startsAt, locale)}</dd></div>
            <div><dt>{t('actReviewEndJst')}</dt><dd className="ui-num">{workspaceFormatTokyoDateTime(scheduleSummary.bounds.endsAt, locale)}</dd></div>
          </dl>
        </ReviewCard>

        <ReviewCard title={t('actStepLocationsLabel')} icon={MapPin} editable={!pendingEvent}
          hasIssue={hasIssue('locations')} onEdit={() => onGoToStep('locations')}>
          {locationsSummary.totalUniqueHalls === 0 ? (
            <p className="activity-review-muted" data-tone="warn">{t('actReviewNoHallsSelected')}</p>
          ) : locationsSummary.allDaysSame ? (
            <>
              <p className="activity-review-caption ui-num">
                {dates.length > 1
                  ? t('actReviewAllDaysShared', { count: dates.length })
                  : t('actReviewTotalHalls', { count: locationsSummary.totalUniqueHalls })}
              </p>
              <HallTags halls={locationsSummary.sharedHalls} />
            </>
          ) : (
            <ul className="activity-review-byday">
              {locationsSummary.byDay.map(day => (
                <li key={day.dayNumber}>
                  <span className="activity-review-day-no ui-num">{t('shellDayNumbered', { number: day.dayNumber })}</span>
                  {day.halls.length > 0
                    ? <HallTags halls={day.halls} />
                    : <span className="activity-review-muted" data-tone="warn">{t('actReviewDayNoHall')}</span>}
                </li>
              ))}
            </ul>
          )}
          {(locationsSummary.newVenueCount > 0 || locationsSummary.newHallCount > 0) && (
            <p className="activity-review-muted ui-num">
              {t('actReviewNewLocationsNote', {
                venues: locationsSummary.newVenueCount,
                halls: locationsSummary.newHallCount,
              })}
            </p>
          )}
        </ReviewCard>

        <ReviewCard title={t('actStepPortalLabel')} icon={Settings2} editable={!pendingEvent}
          hasIssue={hasIssue('portal')} onEdit={() => onGoToStep('portal')}>
          <dl className="activity-review-defs" data-layout="rows">
            <div><dt>{t('actReviewPriorityModeTerm')}</dt><dd>{portalSummary.priorityModeLabel}</dd></div>
            <div><dt>{t('actPortalDefaultAccess')}</dt><dd>{portalSummary.accessModeLabel}</dd></div>
            <div><dt>{t('actReviewDefaultExpiryTerm')}</dt><dd className="ui-num">{portalExpiryInvalid ? t('actReviewCustomDaysInvalid') : portalSummary.expiryLabel}</dd></div>
            <div><dt>{t('actPortalRealtimeTitle')}</dt><dd>{portalSummary.realtimeImportLabel}</dd></div>
            <div><dt>{t('actPortalCutoffTitle')}</dt><dd>{portalSummary.cutoffLockedLabel}</dd></div>
            <div><dt>{t('actReviewFieldPolicyTerm')}</dt><dd>{portalSummary.fieldPolicySummary}</dd></div>
            <div><dt>{t('actReviewPriorityPolicyTerm')}</dt><dd>{portalSummary.priorityPolicySummary}</dd></div>
          </dl>
        </ReviewCard>

        <ReviewCard title={t('actStepMembersLabel')} icon={Users} editable={!pendingEvent} wide
          hasIssue={hasIssue('members')} onEdit={() => onGoToStep('members')}>
          <div className="activity-review-members">
            <div className="activity-review-members-line">
              <Users size={13} aria-hidden="true" />
              <span>{membersSummary.headline}</span>
            </div>
            <div className="activity-review-members-line">
              <KeyRound size={13} aria-hidden="true" />
              <span className="activity-pill" data-tone={membersSummary.passphraseConfigured ? 'ok' : undefined}>
                {cipherTerm(membersSummary.passphraseLabel, locale)}
              </span>
            </div>
            {dayCodes.length > 0 && (
              <div className="activity-review-members-line esu-day-pills" role="group" aria-label={dayCopy.title}>
                <CalendarClock size={13} aria-hidden="true" />
                <span>{dayCopy.title}</span>
                {dayCodes.map(({ badge, date, status }) => (
                  <span key={badge} className="activity-pill ui-num"
                    data-tone={status === 'valid' ? 'ok' : status === 'empty' ? 'warn' : 'danger'}>
                    {status === 'valid' && <Check size={11} strokeWidth={3} aria-hidden="true" />}
                    <b>{badge}</b> {date.slice(5).replace('-', '/')}
                  </span>
                ))}
              </div>
            )}
            {lostDays.length > 0 && (
              <p className="activity-review-muted" data-tone="warn">{dayCopy.lost(lostDays.join(locale === 'en' ? ', ' : '、'))}</p>
            )}
            {passphraseClearedNotice && !pendingEvent && (
              <div className="activity-create-inline-note" data-tone="warn" role="status">
                <Info size={14} aria-hidden="true" />
                <p>{t('actReviewPassphraseCleared')}</p>
                <Button variant="secondary" size="sm" scene="crisp" onClick={() => onGoToStep('members')}>
                  {t('actReviewGoRefill')}
                </Button>
              </div>
            )}
            {!pendingEvent && rosterError && (
              <div className="activity-review-members-error" role="alert">
                <span>{rosterError}</span>
                <Button variant="ghost" size="sm" scene="crisp" disabled={busy || creating} onClick={onReloadRoster}>
                  {t('commonReload')}
                </Button>
              </div>
            )}
          </div>
        </ReviewCard>
      </div>
    </div>
  );
}
