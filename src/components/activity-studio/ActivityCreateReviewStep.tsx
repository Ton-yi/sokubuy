import {
  AlertTriangle,
  CalendarClock,
  Check,
  Globe,
  Info,
  KeyRound,
  MapPin,
  Settings2,
  Sparkles,
  Users,
} from 'lucide-react';
import { activityStatusTone } from '../../lib/activity-lifecycle.ts';
import type {
  ActivityCreateStepId,
  ActivityCreateWizardEvaluation,
  ActivityLocationsSummary,
  ActivityMembersSummary,
  ActivityScheduleSummary,
} from '../../lib/activity-create-wizard.ts';
import type { DualAspectBannerCrop } from '../../lib/dual-aspect-crop.ts';
import type { EventAttempt, InitialEventStatus } from '../../lib/event-attempt.ts';
import {
  useWorkspaceMessages,
  workspaceActivityStatusLabel,
  workspaceCreateStepMeta,
  workspaceFormatTokyoDateTime,
  type workspaceSummarizePortalDefaults,
} from '../../i18n/workspace.ts';
import { Button } from '../../ui/index.ts';
import { ActivityCreationPassphraseField } from '../AccessPassphrases.tsx';
import { EventBannerArt } from '../EventBannerCropDialog.tsx';
import {
  HallTags,
  ReviewCard,
  StepIntro,
  StepIssues,
  type EditableStep,
} from './ActivityCreateHelpers.tsx';

export type ActivityCreateReviewStepProps = {
  teamId: string;
  eventName: string;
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
  pendingEvent: EventAttempt | null;
  busy: boolean;
  creating: boolean;
  portalExpiryInvalid: boolean;
  rosterError?: string;
  onReloadRoster: () => void;
  evaluation: ActivityCreateWizardEvaluation;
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
  teamId, eventName, officialUrl, bannerPreviewUrl, bannerCrop,
  initialStatus, statusMatchesPlan, effectiveStatusText,
  dates, passphrase, onPassphraseChange, passphraseClearedNotice,
  pendingEvent, busy, creating, portalExpiryInvalid, rosterError, onReloadRoster,
  evaluation, issueGroups, localizedMemberIssues, showMemberIssues,
  scheduleSummary, locationsSummary, portalSummary, membersSummary,
  onGoToStep, onMarkAttempted,
}: ActivityCreateReviewStepProps) {
  const { t, locale } = useWorkspaceMessages();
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
          <ActivityCreationPassphraseField value={passphrase} pending
            disabled={busy || creating} onChange={onPassphraseChange} />
          {showMemberIssues && <StepIssues messages={localizedMemberIssues} />}
        </div>
      )}
      {!pendingEvent && issueGroups.length > 0 && (
        <div className="activity-create-checklist" role="group" aria-label={t('actChecklistAria')}>
          <div className="activity-create-checklist-head">
            <AlertTriangle size={14} aria-hidden="true" />
            <strong className="ui-num">{t('actChecklistHeading', { count: evaluation.issues.length })}</strong>
            <small>{t('actChecklistSub')}</small>
          </div>
          <ul>
            {issueGroups.map(group => (
              <li key={group.step} className="activity-create-checklist-row">
                <span className="activity-create-checklist-step">{workspaceCreateStepMeta(group.step, locale).label}</span>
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
          hasIssue={evaluation.stepIssues.basics.length > 0} onEdit={() => onGoToStep('basics')}>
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
          hasIssue={evaluation.stepIssues.schedule.length > 0} onEdit={() => onGoToStep('schedule')}>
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
          hasIssue={evaluation.stepIssues.locations.length > 0} onEdit={() => onGoToStep('locations')}>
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
          hasIssue={evaluation.stepIssues.portal.length > 0} onEdit={() => onGoToStep('portal')}>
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
          hasIssue={evaluation.stepIssues.members.length > 0} onEdit={() => onGoToStep('members')}>
          <div className="activity-review-members">
            <div className="activity-review-members-line">
              <Users size={13} aria-hidden="true" />
              <span>{membersSummary.headline}</span>
            </div>
            <div className="activity-review-members-line">
              <KeyRound size={13} aria-hidden="true" />
              <span className="activity-pill" data-tone={membersSummary.passphraseConfigured ? 'ok' : undefined}>
                {membersSummary.passphraseLabel}
              </span>
            </div>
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
