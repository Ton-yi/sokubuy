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
import type { ActivityInitialPortalDefaults } from '../lib/activity-lifecycle.ts';
import { ACTIVITY_CREATE_STEP_METAS } from '../lib/activity-create-wizard.ts';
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
import { isStepId } from './activity-studio/ActivityCreateHelpers.tsx';
import { ActivityCreateFormSteps } from './activity-studio/ActivityCreateFormSteps.tsx';
import { ActivityCreateReviewStep } from './activity-studio/ActivityCreateReviewStep.tsx';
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

export default function ActivityCreatePanel(props: ActivityCreatePanelProps) {
  const {
    open, teamName, client, userId, teamId, busy, creating, pendingEvent,
    eventName, onEventNameChange, officialUrl = '', onOfficialUrlChange,
    bannerFile = null, onBannerFileChange, bannerCrop = null, onBannerCropChange,
    initialStatus, onInitialStatusChange, priorityMode, onPriorityModeChange,
    portalDefaults, onPortalDefaultsChange, passphrase, onPassphraseChange,
    dates, hours, locations, onLocationsChange, memberIds, onMemberIdsChange,
    roster, onReloadRoster, hasDraft = false, error, onSubmit,
  } = props;

  const w = useActivityCreateWizard(props);
  const { t, locale } = w;

  return (
    <Dialog open={open} onOpenChange={w.handleOpenChange} disablePointerDismissal>
      <DialogContent size="xl" scene="crisp" scrollable fixedHeight showClose={!creating}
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
                  {t('actProgressMeta', { completed: w.evaluation.completedEditableSteps })}
                </span>
              </div>
              <DialogTitle className="activity-modal-head-title">
                {pendingEvent ? t('actTitleVerifyLast') : t('dirNewEvent')}
              </DialogTitle>
              <DialogDescription className="activity-modal-head-desc">{w.activeMeta.description}</DialogDescription>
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
        </DialogCompactHeader>

        <Tabs value={w.activeStep} onValueChange={value => { if (isStepId(value)) w.goToStep(value); }}
          className="flex min-h-0 flex-1 flex-col">
          <DialogTabsBar className="activity-modal-tabs activity-create-tabs-bar">
            <div className="activity-modal-tabs-scroll">
              <TabsList variant="underline" className="border-b-0 activity-create-tabs-list" aria-label={t('actStepsTabsAria')}>
                {ACTIVITY_CREATE_STEP_METAS.map(step => {
                  const status = w.badgeStatus(step.id);
                  const stepMeta = workspaceCreateStepMeta(step.id, locale);
                  return (
                    <TabsTrigger key={step.id} value={step.id} disabled={false} className="activity-create-step-tab">
                      <span className="activity-create-step-badge" data-status={status} aria-hidden="true">
                        {status === 'complete'
                          ? <Check size={11} strokeWidth={3} />
                          : <span className="ui-num">{step.index}</span>}
                      </span>
                      <span className="activity-create-step-label">{stepMeta.shortLabel}</span>
                      {status === 'complete' && <span className="activity-create-sr">{t('actStepSrComplete')}</span>}
                      {(status === 'error' || status === 'warn') && <span className="activity-create-sr">{t('actStepSrNeedsFix')}</span>}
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
                officialUrl={officialUrl} officialUrlInvalid={w.officialUrlInvalid} onOfficialUrlChange={onOfficialUrlChange}
                bannerFile={bannerFile} bannerCrop={bannerCrop} bannerPreviewUrl={w.bannerPreviewUrl}
                onBannerFileChange={onBannerFileChange} onBannerCropChange={onBannerCropChange}
                initialStatus={initialStatus} onInitialStatusChange={onInitialStatusChange}
                statusMatchesPlan={w.statusMatchesPlan} effectiveStatusText={w.effectiveStatusText}
                dates={dates} hours={hours} timesEnabled={w.timesEnabled}
                onToggleTimes={w.toggleTimes} onAddDay={w.addDay} onRemoveDay={w.removeDay}
                onUpdateDate={w.updateDate} onUpdateDayHours={w.updateDayHours}
                scheduleSummary={w.scheduleSummary} locations={locations} onLocationsChange={onLocationsChange}
                onCatalogLoaded={w.setCatalog} locationsSummary={w.locationsSummary}
                priorityMode={priorityMode} onPriorityModeChange={onPriorityModeChange}
                portalDefaults={portalDefaults} onPortalDefaultsChange={onPortalDefaultsChange}
                onPortalExpiryInvalidChange={w.setPortalExpiryInvalid}
                configurePassphrase={w.configurePassphrase} passphrase={passphrase} onPassphraseChange={onPassphraseChange}
                passphraseClearedNotice={w.passphraseClearedNotice} members={w.members}
                rosterLoaded={Boolean(roster?.members)} rosterError={roster?.error} onReloadRoster={onReloadRoster}
                memberIds={memberIds} onMemberIdsChange={onMemberIdsChange}
                lockedMemberIds={w.lockedMemberIds} selectedMemberNames={w.membersSummary.selectedNames}
                showIssues={w.showIssues} localizedStepIssues={w.localizedStepIssues}
                memberStepMessages={w.memberStepMessages} onGoToStep={w.goToStep}
              />
              <TabsContent keepMounted value="review" className="mt-0">
                <ActivityCreateReviewStep
                  teamId={teamId} eventName={eventName} officialUrl={officialUrl}
                  bannerPreviewUrl={w.bannerPreviewUrl} bannerCrop={bannerCrop}
                  initialStatus={initialStatus} statusMatchesPlan={w.statusMatchesPlan}
                  effectiveStatusText={w.effectiveStatusText} dates={dates}
                  passphrase={passphrase} onPassphraseChange={onPassphraseChange}
                  passphraseClearedNotice={w.passphraseClearedNotice} pendingEvent={pendingEvent}
                  busy={busy} creating={creating} portalExpiryInvalid={w.portalExpiryInvalid}
                  rosterError={roster?.error} onReloadRoster={onReloadRoster}
                  evaluation={w.evaluation} issueGroups={w.issueGroups}
                  localizedMemberIssues={w.localizedStepIssues.members}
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
            <p>{error}</p>
          </div>
        )}

        <DialogStickyFooter className="activity-create-footer">
          <div className="activity-create-footer-hint">
            {pendingEvent ? (
              <span className="activity-create-footer-lock">
                <Lock size={12} aria-hidden="true" />{t('actFooterLockedOpId')}
              </span>
            ) : (
              <span className="ui-num">{t('actFooterStepCounter', { index: w.activeMeta.index, label: w.activeMeta.label })}</span>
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
                <Button variant="primary" size="sm" scene="crisp" disabled={creating} onClick={w.handleNextStep}>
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
                  loading={creating} disabled={busy || creating || !w.evaluation.canSubmit} onClick={onSubmit}>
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
