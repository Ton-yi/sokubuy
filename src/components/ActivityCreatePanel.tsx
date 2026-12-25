import { useEffect, useRef, type CSSProperties } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  AlertTriangle,
  ArrowRight,
  CalendarPlus,
  Check,
  Lock,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import type { EventPriorityMode } from '../domain/priority.ts';
import { inspectPassphraseInput } from '../lib/access-passphrase-ux.ts';
import type { ActivityInitialPortalDefaults } from '../lib/activity-lifecycle.ts';
import { ACTIVITY_CREATE_STEP_METAS, type ActivityCreateStepId } from '../lib/activity-create-wizard.ts';
import type { ActivityLocationsInput } from '../lib/activity-locations.ts';
import type { DayHours } from '../lib/event-calendar.ts';
import type { EventAttempt, InitialEventStatus } from '../lib/event-attempt.ts';
import type { DualAspectBannerCrop } from '../lib/dual-aspect-crop.ts';
import type { TeamMember } from '../lib/team-members.ts';
import type { TeamRole } from '../lib/workspace-selection.ts';
import { workspaceCreateStepMeta } from '../i18n/workspace.ts';
import { EventBannerArt } from './EventBannerCropDialog.tsx';
import {
  Button,
  Dialog,
  DialogCompactHeader,
  DialogContent,
  DialogDescription,
  DialogScrollBody,
  DialogStickyFooter,
  DialogTabsBar,
  DialogTitle,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '../ui/index.ts';
import { EDITABLE_STEPS, REQUIRED_STEPS, isStepId, type EditableStep } from './activity-studio/ActivityCreateHelpers.tsx';
import { ActivityCreateFormSteps } from './activity-studio/ActivityCreateFormSteps.tsx';
import { ActivityCreateReviewStep } from './activity-studio/ActivityCreateReviewStep.tsx';
import { carryDayPassphrases, extendConsecutiveDates, followFirstDay } from './activity-studio/ActivityCreateSchedulePresets.tsx';
import { cipherTerm, pickCopy, slugIssueText } from './activity-studio/ActivityCreateSlugField.tsx';
import { useActivityCreateWizard } from './activity-studio/useActivityCreateWizard.ts';
import './activity-management.css';
import './activity-create-venue-step.css';
import './activity-studio/event-studio-upgrade.css';

export interface ActivityCreatePanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  teamName?: string;
  teamSlug?: string | null;
  client: SupabaseClient;
  userId: string;
  teamId: string;
  teamRole: TeamRole;
  busy: boolean;
  creating: boolean;
  pendingEvent: EventAttempt | null;
  eventName: string;
  onEventNameChange: (value: string) => void;
  searchKeywords?: string;
  onSearchKeywordsChange?: (value: string) => void;
  /** Optional custom slug for `skby.app/<team>/<event>`; blank keeps the automatic link. */
  eventSlug?: string;
  onEventSlugChange?: (value: string) => void;
  officialUrl?: string;
  onOfficialUrlChange?: (value: string) => void;
  /** Banner master (or legacy 16:9) staged for upload right after the activity is created. */
  bannerFile?: File | null;
  onBannerFileChange?: (file: File | null) => void;
  bannerCrop?: DualAspectBannerCrop | null;
  onBannerCropChange?: (crop: DualAspectBannerCrop | null) => void;
  initialStatus: InitialEventStatus;
  onInitialStatusChange: (value: InitialEventStatus) => void;
  priorityMode: EventPriorityMode;
  onPriorityModeChange: (value: EventPriorityMode) => void;
  portalDefaults: ActivityInitialPortalDefaults;
  onPortalDefaultsChange: (value: ActivityInitialPortalDefaults) => void;
  passphrase: string;
  onPassphraseChange: (value: string) => void;
  /** Optional per-day passphrases keyed by ISO date. */
  dayPassphrases?: Record<string, string>;
  onDayPassphrasesChange?: (next: Record<string, string>) => void;
  dates: string[];
  onDatesChange: (dates: string[]) => void;
  hours: (DayHours | undefined)[];
  onHoursChange: (hours: (DayHours | undefined)[]) => void;
  locations: ActivityLocationsInput;
  onLocationsChange: (value: ActivityLocationsInput) => void;
  memberIds: string[];
  onMemberIdsChange: (ids: string[]) => void;
  roster?: { members?: TeamMember[]; error?: string };
  onReloadRoster: () => void;
  hasDraft?: boolean;
  onResetDraft?: () => void;
  error: string;
  onSubmit: () => void;
  onCancel: () => void;
}

const PANEL_COPY = {
  zh: {
    optional: '可选',
    createNow: '直接创建',
    createNowHint: '其余步骤沿用当前设置，立即创建活动',
    dayIssue: (days: string) => `按日暗号格式有误，请修改：${days}。`,
  },
  ja: {
    optional: '任意',
    createNow: '今すぐ作成',
    createNowHint: '残りのステップは現在の設定のまま、イベントを作成します',
    dayIssue: (days: string) => `日別の合言葉の形式を修正してください：${days}`,
  },
  en: {
    optional: 'Optional',
    createNow: 'Create now',
    createNowHint: 'Create the event with the current settings for the remaining steps',
    dayIssue: (days: string) => `Fix the day passphrase format for ${days}.`,
  },
};

const NO_DAY_PASSPHRASES: Record<string, string> = {};

export default function ActivityCreatePanel(props: ActivityCreatePanelProps) {
  const {
    open, teamName, teamSlug = null, client, userId, teamId, busy, creating, pendingEvent,
    eventName, onEventNameChange, searchKeywords = '', onSearchKeywordsChange, eventSlug = '', onEventSlugChange, officialUrl = '', onOfficialUrlChange,
    bannerFile = null, onBannerFileChange, bannerCrop = null, onBannerCropChange,
    initialStatus, onInitialStatusChange, priorityMode, onPriorityModeChange,
    portalDefaults, onPortalDefaultsChange, passphrase, onPassphraseChange,
    dayPassphrases = NO_DAY_PASSPHRASES, onDayPassphrasesChange,
    dates, onDatesChange, hours, locations, onLocationsChange, memberIds, onMemberIdsChange,
    roster, onReloadRoster, hasDraft = false, error, onSubmit,
  } = props;

  // Every date edit goes through here, so day passphrases always travel with their row.
  const parkedDates = useRef(new Map<number, string>());
  const presetRun = useRef(false);
  const removedIndexRef = useRef<number | undefined>(undefined);
  const commitDates = (next: string[]) => {
    const carried = onDayPassphrasesChange && carryDayPassphrases(
      dayPassphrases,
      dates,
      next,
      parkedDates.current,
      removedIndexRef.current,
    );
    if (carried) onDayPassphrasesChange?.(carried);
    onDatesChange(next);
  };
  const handleDatesChange = (next: string[]) => {
    if (dates.length === 1) presetRun.current = false;
    commitDates(presetRun.current ? followFirstDay(dates, next) : next);
  };
  const extendDays = (count: number) => {
    if (dates.length === 1 || dates.every(day => !day)) presetRun.current = true;
    commitDates(extendConsecutiveDates(dates, count));
  };

  const w = useActivityCreateWizard({ ...props, onDatesChange: handleDatesChange });
  const handleRemoveDay = (index: number) => {
    removedIndexRef.current = index;
    try { w.removeDay(index); } finally { removedIndexRef.current = undefined; }
  };
  useEffect(() => {
    parkedDates.current.clear();
    presetRun.current = false;
  }, [w.resetSignal, teamId, pendingEvent]);
  const { t, locale } = w;
  const copy = pickCopy(locale, PANEL_COPY);
  const term = (text: string) => cipherTerm(text, locale);
  // The passphrase validator only throws Chinese text, so other languages get the catalogue message instead.
  const issueText = (text: string) =>
    (locale !== 'zh-CN' && text.startsWith('合言葉至少需') ? t('actValPassphraseFormat') : term(text));

  // Optional short link and day passphrases: blank is fine, anything typed has to be usable.
  const slugIssue = !pendingEvent && onEventSlugChange ? slugIssueText(eventSlug, locale) : null;
  const badDays = pendingEvent || !onDayPassphrasesChange ? [] : dates.flatMap((date, index) => {
    const { status } = inspectPassphraseInput(dayPassphrases[date] ?? '');
    return !date || status === 'empty' || status === 'valid' ? [] : [`D${index + 1}`];
  });
  const dayIssue = badDays.length > 0 ? copy.dayIssue(badDays.join(locale === 'en' ? ', ' : '、')) : null;
  const extraIssue = (step: ActivityCreateStepId) => (step === 'basics' ? slugIssue : step === 'members' ? dayIssue : null);
  const canSubmitAll = w.evaluation.canSubmit && !slugIssue && !dayIssue;

  const stepIssues = Object.fromEntries(
    EDITABLE_STEPS.map(step => [step, w.localizedStepIssues[step].map(issueText)]),
  ) as Record<EditableStep, string[]>;
  const issueGroups = EDITABLE_STEPS.map(step => {
    const extra = extraIssue(step);
    return { step, messages: extra ? [...stepIssues[step], extra] : stepIssues[step] };
  }).filter(group => group.messages.length > 0);
  const completedSteps = EDITABLE_STEPS
    .filter(step => w.evaluation.stepStatuses[step] === 'complete' && !extraIssue(step)).length;

  // Skipping ahead would also skip the notice that the passphrase was cleared, so it has to be seen first.
  const showCreateNow = !pendingEvent && w.activeStep !== 'review' && canSubmitAll && !w.passphraseClearedNotice;

  function handleNext() {
    const step = w.activeStep;
    if (step === 'review' || !extraIssue(step) || stepIssues[step].length > 0) { w.handleNextStep(); return; }
    // Only the optional field is wrong; its message is already inline, so take the user to it.
    w.panelsRef.current?.querySelector<HTMLInputElement>(
      step === 'basics' ? '.esu-slug-input [aria-invalid="true"]' : '.esu-daypass [aria-invalid="true"]',
    )?.focus();
  }

  return (
    <Dialog open={open} onOpenChange={w.handleOpenChange} disablePointerDismissal>
      <DialogContent size="xl" scene="crisp" scrollable fixedHeight showClose={!creating} className="esu-wizard"
        closeLabel={pendingEvent ? t('actCloseVerifyLater') : t('actCloseSaveDraft')}>
        <DialogCompactHeader className="activity-modal-compact-header activity-create-header"
          data-has-reset={w.canResetDraft ? '' : undefined}>
          <div className="activity-modal-header">
            {w.bannerPreviewUrl
              ? <EventBannerArt eventId={teamId || 'draft'} name={eventName || t('bannerFallbackEventName')} url={w.bannerPreviewUrl} crop={bannerCrop} size="mini" className="activity-modal-banner-thumb" />
              : <div className="activity-modal-icon" aria-hidden="true"><CalendarPlus size={18} /></div>}
            <div className="activity-modal-head-text">
              <div className="activity-modal-head-top">
                {teamName && <span className="activity-create-team">{teamName}</span>}
                {pendingEvent
                  ? <span className="activity-pill" data-tone="warn">{t('actPillPendingVerify')}</span>
                  : hasDraft && <span className="activity-pill" data-tone="info">{t('actPillDraftSaved')}</span>}
                <span className="activity-modal-head-meta ui-num">
                  {t('actProgressMeta', { completed: completedSteps })}
                </span>
              </div>
              <DialogTitle className="activity-modal-head-title">
                {pendingEvent ? t('actTitleVerifyLast') : t('dirNewEvent')}
              </DialogTitle>
              <DialogDescription className="activity-modal-head-desc">{term(w.activeMeta.description)}</DialogDescription>
            </div>
          </div>
          {w.canResetDraft && (
            <div className="activity-create-head-actions" data-confirming={w.confirmReset ? '' : undefined}
              role="group" aria-label={t('actDraftActionsAria')}>
              {w.confirmReset ? (
                <>
                  <Button variant="ghost" size="sm" scene="crisp" className="activity-create-reset-confirm"
                    disabled={creating} onClick={w.confirmResetDraft}>
                    <Trash2 size={12} aria-hidden="true" />{t('actConfirmClearDraft')}
                  </Button>
                  <Button variant="ghost" size="sm" scene="crisp" className="activity-create-reset-cancel"
                    onClick={() => w.setConfirmReset(false)}>
                    {t('actKeepDraft')}
                  </Button>
                </>
              ) : (
                <button type="button" className="activity-create-icon-action" disabled={busy || creating}
                  aria-label={t('actClearDraftLabel')} title={t('actClearDraftLabel')}
                  onClick={() => w.setConfirmReset(true)}>
                  <RotateCcw size={15} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
          <span className="esu-progress" aria-hidden="true"
            style={{ '--esu-done': completedSteps / EDITABLE_STEPS.length } as CSSProperties} />
        </DialogCompactHeader>

        <Tabs value={w.activeStep} onValueChange={value => { if (isStepId(value)) w.goToStep(value); }}
          className="flex min-h-0 flex-1 flex-col">
          <DialogTabsBar className="activity-modal-tabs activity-create-tabs-bar">
            <div className="activity-modal-tabs-scroll">
              <TabsList variant="underline" className="border-b-0 activity-create-tabs-list" aria-label={t('actStepsTabsAria')}>
                {ACTIVITY_CREATE_STEP_METAS.map(step => {
                  const status = extraIssue(step.id) ? 'error' : w.badgeStatus(step.id);
                  const needsFix = status === 'error' || status === 'warn';
                  const stepMeta = workspaceCreateStepMeta(step.id, locale);
                  return (
                    <TabsTrigger key={step.id} value={step.id} disabled={false} className="activity-create-step-tab">
                      <span className="activity-create-step-badge" data-status={status} aria-hidden="true">
                        <span key={status} className="esu-badge-glyph ui-num">
                          {status === 'complete' ? <Check size={12} strokeWidth={3} /> : needsFix ? '!' : step.index}
                        </span>
                      </span>
                      <span className="activity-create-step-label">{term(stepMeta.shortLabel)}</span>
                      {step.id !== 'review' && !REQUIRED_STEPS.has(step.id) && <span className="esu-step-tag">{copy.optional}</span>}
                      {status === 'complete' && <span className="activity-create-sr">{t('actStepSrComplete')}</span>}
                      {needsFix && <span className="activity-create-sr">{t('actStepSrNeedsFix')}</span>}
                    </TabsTrigger>
                  );
                })}
              </TabsList>
            </div>
          </DialogTabsBar>

          <DialogScrollBody hideScrollbar className="activity-modal-scroll activity-create-scroll">
            <div ref={w.panelsRef} className="activity-create-panels">
              <ActivityCreateFormSteps
                client={client} userId={userId} teamId={teamId} busy={busy} creating={creating}
                editLocked={w.editLocked} pendingEvent={pendingEvent} resetSignal={w.resetSignal}
                eventName={eventName} onEventNameChange={onEventNameChange}
                searchKeywords={searchKeywords} onSearchKeywordsChange={onSearchKeywordsChange}
                officialUrl={officialUrl} officialUrlInvalid={w.officialUrlInvalid} onOfficialUrlChange={onOfficialUrlChange}
                teamSlug={teamSlug} eventSlug={eventSlug} onEventSlugChange={onEventSlugChange}
                bannerFile={bannerFile} bannerCrop={bannerCrop} bannerPreviewUrl={w.bannerPreviewUrl}
                onBannerFileChange={onBannerFileChange} onBannerCropChange={onBannerCropChange}
                initialStatus={initialStatus} onInitialStatusChange={onInitialStatusChange}
                statusMatchesPlan={w.statusMatchesPlan} effectiveStatusText={w.effectiveStatusText}
                dates={dates} hours={hours} timesEnabled={w.timesEnabled}
                onToggleTimes={w.toggleTimes} onAddDay={w.addDay} onExtendDays={extendDays} onRemoveDay={handleRemoveDay}
                onUpdateDate={w.updateDate} onUpdateDayHours={w.updateDayHours}
                scheduleSummary={w.scheduleSummary} locations={locations} onLocationsChange={onLocationsChange}
                onCatalogLoaded={w.setCatalog} locationsSummary={w.locationsSummary}
                priorityMode={priorityMode} onPriorityModeChange={onPriorityModeChange}
                portalDefaults={portalDefaults} onPortalDefaultsChange={onPortalDefaultsChange}
                onPortalExpiryInvalidChange={w.setPortalExpiryInvalid}
                configurePassphrase={w.configurePassphrase} passphrase={passphrase} onPassphraseChange={onPassphraseChange}
                passphraseClearedNotice={w.passphraseClearedNotice}
                dayPassphrases={dayPassphrases} onDayPassphrasesChange={onDayPassphrasesChange} members={w.members}
                rosterLoaded={Boolean(roster?.members)} rosterError={roster?.error} onReloadRoster={onReloadRoster}
                memberIds={memberIds} onMemberIdsChange={onMemberIdsChange}
                lockedMemberIds={w.lockedMemberIds} selectedMemberNames={w.membersSummary.selectedNames}
                showIssues={w.showIssues} localizedStepIssues={stepIssues}
                memberStepMessages={w.memberStepMessages.map(issueText)} onGoToStep={w.goToStep}
              />
              <TabsContent keepMounted value="review" className="mt-0">
                <ActivityCreateReviewStep
                  teamId={teamId} teamSlug={teamSlug} eventName={eventName} eventSlug={eventSlug} officialUrl={officialUrl}
                  bannerPreviewUrl={w.bannerPreviewUrl} bannerCrop={bannerCrop}
                  initialStatus={initialStatus} statusMatchesPlan={w.statusMatchesPlan}
                  effectiveStatusText={w.effectiveStatusText} dates={dates}
                  passphrase={passphrase} onPassphraseChange={onPassphraseChange}
                  passphraseClearedNotice={w.passphraseClearedNotice} dayPassphrases={dayPassphrases} pendingEvent={pendingEvent}
                  busy={busy} creating={creating} portalExpiryInvalid={w.portalExpiryInvalid}
                  rosterError={roster?.error} onReloadRoster={onReloadRoster}
                  issueGroups={issueGroups} localizedMemberIssues={stepIssues.members}
                  showMemberIssues={w.showIssues('members')} scheduleSummary={w.scheduleSummary}
                  locationsSummary={w.locationsSummary} portalSummary={w.portalSummary}
                  membersSummary={w.membersSummary} onGoToStep={w.goToStep} onMarkAttempted={w.markAttempted}
                />
              </TabsContent>
            </div>
          </DialogScrollBody>
        </Tabs>

        {error && (
          <div className="activity-create-error-bar" role="alert">
            <AlertTriangle size={14} aria-hidden="true" />
            <p>{term(error)}</p>
          </div>
        )}

        <DialogStickyFooter className="activity-create-footer">
          <div className="activity-create-footer-hint">
            {pendingEvent ? (
              <span className="activity-create-footer-lock">
                <Lock size={12} aria-hidden="true" />{t('actFooterLockedOpId')}
              </span>
            ) : (
              <span className="ui-num">{t('actFooterStepCounter', { index: w.activeMeta.index, label: term(w.activeMeta.label) })}</span>
            )}
          </div>
          <div className="activity-create-footer-actions">
            <Button variant="ghost" size="sm" scene="crisp" disabled={creating} onClick={() => w.handleOpenChange(false)}>
              {pendingEvent ? t('actCloseVerifyLater') : t('actCloseSaveDraftShort')}
            </Button>
            {w.activeStep !== 'review' ? (
              <>
                {w.prevStep && (
                  <Button variant="secondary" size="sm" scene="crisp" disabled={creating} onClick={() => w.goToStep(w.prevStep!)}>
                    {t('actFooterPrevStep')}
                  </Button>
                )}
                {pendingEvent && (
                  <Button variant="tonal" size="sm" scene="crisp" onClick={() => w.goToStep('review')}>{t('actFooterBackToReview')}</Button>
                )}
                {showCreateNow && (
                  <Button variant="tonal" size="sm" scene="crisp" className="esu-enter" title={copy.createNowHint}
                    loading={creating} disabled={busy || creating} onClick={onSubmit}>
                    {!creating && <Check size={13} strokeWidth={2.5} aria-hidden="true" />}{copy.createNow}
                  </Button>
                )}
                <Button variant="primary" size="sm" scene="crisp" disabled={creating} onClick={handleNext}>
                  {t('actFooterNextStep')}<ArrowRight size={13} aria-hidden="true" />
                </Button>
              </>
            ) : (
              <>
                {!pendingEvent && (
                  <Button variant="secondary" size="sm" scene="crisp" disabled={creating} onClick={() => w.goToStep('members')}>
                    {t('actFooterPrevStep')}
                  </Button>
                )}
                <Button className="activity-footer-primary" variant="primary" size="md" scene="crisp"
                  loading={creating} disabled={busy || creating || !canSubmitAll} onClick={onSubmit}>
                  {creating ? t('commonCreating') : pendingEvent ? t('homeVerifyLastCreate') : t('actFooterCreateEvent')}
                </Button>
              </>
            )}
          </div>
        </DialogStickyFooter>
      </DialogContent>
    </Dialog>
  );
}
