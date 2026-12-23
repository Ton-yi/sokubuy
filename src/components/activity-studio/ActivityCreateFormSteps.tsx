import { useId, useMemo } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  ArrowRight, CalendarClock, Check, Info, KeyRound, Lock, Pencil, Plus, Trash2, Users, X,
} from 'lucide-react';
import type { EventPriorityMode } from '../../domain/priority.ts';
import type { ActivityInitialPortalDefaults } from '../../lib/activity-lifecycle.ts';
import {
  MAX_INITIAL_EVENT_MEMBERS, type ActivityCreateStepId, type ActivityLocationsSummary, type ActivityScheduleSummary,
} from '../../lib/activity-create-wizard.ts';
import type { ActivityLocationsInput } from '../../lib/activity-locations.ts';
import { draftDayHours, isDayHours, maxEventDays, validEventDates, type DayHours } from '../../lib/event-calendar.ts';
import type { EventAttempt, InitialEventStatus } from '../../lib/event-attempt.ts';
import type { DualAspectBannerCrop } from '../../lib/dual-aspect-crop.ts';
import type { MapCatalog } from '../../lib/map-management.ts';
import type { TeamMember } from '../../lib/team-members.ts';
import { initialEventRole } from '../../lib/workspace-selection.ts';
import {
  useWorkspaceMessages, workspaceActivityStatusDesc, workspaceEventRoleLabel,
  workspaceFormatTokyoDateTime, workspacePriorityModeDesc,
} from '../../i18n/workspace.ts';
import { Button, SegmentedControl, SegmentedControlItem, TabsContent } from '../../ui/index.ts';
import ActivityLocationFields from '../ActivityLocationFields.tsx';
import { ActivityCreationPassphraseField } from '../AccessPassphrases.tsx';
import { ActivitySwitch } from './ActivityMgmtTypes.tsx';
import { STATUS_OPTION_SPECS, StepIntro, StepIssues, type EditableStep } from './ActivityCreateHelpers.tsx';
import { ActivityNameWithBanner } from './ActivityCreateNameBanner.tsx';
import { PortalDefaultsEditor } from './ActivityCreatePortalEditor.tsx';
import { PriorityModeLivePreview, RunnerSelectorPreview } from './EventStudioPreviewWidgets.tsx';

export type ActivityCreateFormStepsProps = {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  busy: boolean;
  creating: boolean;
  editLocked: boolean;
  pendingEvent: EventAttempt | null;
  resetSignal: number;
  eventName: string;
  onEventNameChange: (value: string) => void;
  officialUrl: string;
  officialUrlInvalid: boolean;
  onOfficialUrlChange?: (value: string) => void;
  bannerFile: File | null;
  bannerCrop: DualAspectBannerCrop | null;
  bannerPreviewUrl: string | null;
  onBannerFileChange?: (file: File | null) => void;
  onBannerCropChange?: (crop: DualAspectBannerCrop | null) => void;
  initialStatus: InitialEventStatus;
  onInitialStatusChange: (value: InitialEventStatus) => void;
  statusMatchesPlan: boolean;
  effectiveStatusText: string;
  dates: string[];
  hours: (DayHours | undefined)[];
  timesEnabled: boolean;
  onToggleTimes: (next: boolean) => void;
  onAddDay: () => void;
  onRemoveDay: (index: number) => void;
  onUpdateDate: (index: number, value: string) => void;
  onUpdateDayHours: (index: number, patch: Partial<DayHours>) => void;
  scheduleSummary: ActivityScheduleSummary;
  locations: ActivityLocationsInput;
  onLocationsChange: (value: ActivityLocationsInput) => void;
  onCatalogLoaded: (catalog: MapCatalog) => void;
  locationsSummary: ActivityLocationsSummary;
  priorityMode: EventPriorityMode;
  onPriorityModeChange: (value: EventPriorityMode) => void;
  portalDefaults: ActivityInitialPortalDefaults;
  onPortalDefaultsChange: (value: ActivityInitialPortalDefaults) => void;
  onPortalExpiryInvalidChange: (invalid: boolean) => void;
  configurePassphrase: boolean;
  passphrase: string;
  onPassphraseChange: (value: string) => void;
  passphraseClearedNotice: boolean;
  members: readonly TeamMember[];
  rosterLoaded: boolean;
  rosterError?: string;
  onReloadRoster: () => void;
  memberIds: string[];
  onMemberIdsChange: (ids: string[]) => void;
  lockedMemberIds?: readonly string[];
  selectedMemberNames: readonly string[];
  showIssues: (step: EditableStep) => boolean;
  localizedStepIssues: Record<EditableStep, readonly string[]>;
  memberStepMessages: readonly string[];
  onGoToStep: (step: ActivityCreateStepId) => void;
};

export function ActivityCreateFormSteps(props: ActivityCreateFormStepsProps) {
  const { t, locale } = useWorkspaceMessages();
  const timesNoteId = useId();
  const priorityLabelId = useId();
  const {
    client, userId, teamId, busy, creating, editLocked, pendingEvent, resetSignal,
    eventName, onEventNameChange, officialUrl, officialUrlInvalid, onOfficialUrlChange,
    bannerFile, bannerCrop, bannerPreviewUrl, onBannerFileChange, onBannerCropChange,
    initialStatus, onInitialStatusChange, statusMatchesPlan, effectiveStatusText,
    dates, hours, timesEnabled, onToggleTimes, onAddDay, onRemoveDay, onUpdateDate, onUpdateDayHours,
    scheduleSummary, locations, onLocationsChange, onCatalogLoaded, locationsSummary,
    priorityMode, onPriorityModeChange, portalDefaults, onPortalDefaultsChange, onPortalExpiryInvalidChange,
    configurePassphrase, passphrase, onPassphraseChange, passphraseClearedNotice,
    members, rosterLoaded, rosterError, onReloadRoster, memberIds, onMemberIdsChange,
    lockedMemberIds, selectedMemberNames, showIssues, localizedStepIssues, memberStepMessages, onGoToStep,
  } = props;

  const selectableCap = Math.min(members.length, MAX_INITIAL_EVENT_MEMBERS);
  const allMembersChecked = members.length > 0 && (
    members.length <= MAX_INITIAL_EVENT_MEMBERS
      ? members.every(member => memberIds.includes(member.userId))
      : memberIds.length >= MAX_INITIAL_EVENT_MEMBERS
  );
  const toggleMember = (id: string, checked: boolean) => {
    if (checked) {
      if (!memberIds.includes(id)) onMemberIdsChange([...memberIds, id]);
    } else {
      onMemberIdsChange(memberIds.filter(value => value !== id));
    }
  };

  const runnerPreviewDays = useMemo(() => (
    dates.map((date, index) => {
      const halls = locationsSummary.allDaysSame
        ? locationsSummary.sharedHalls.map(h => h.hallName)
        : (locationsSummary.byDay[index]?.halls.map(h => h.hallName) ?? []);
      return {
        date: date.trim(),
        label: t('shellDayNumbered', { number: index + 1 }),
        halls,
      };
    }).filter(day => Boolean(day.date))
  ), [dates, locationsSummary, t]);

  return (
    <>
      <TabsContent keepMounted value="basics" className="mt-0">
        <div className="activity-create-step">
          <StepIntro step="basics" />
          {showIssues('basics') && <StepIssues messages={localizedStepIssues.basics} />}
          <ActivityNameWithBanner key={`banner-${resetSignal}`}
            teamId={teamId} value={eventName} onChange={onEventNameChange} disabled={editLocked}
            invalid={showIssues('basics') && !eventName.trim()}
            bannerFile={bannerFile} bannerCrop={bannerCrop} previewUrl={bannerPreviewUrl}
            onBannerFileChange={onBannerFileChange} onBannerCropChange={onBannerCropChange} />

          {onOfficialUrlChange && (
            <div className="activity-panel-field">
              <label htmlFor="activity-create-official-url">{t('actOfficialUrlLabel')}</label>
              <input id="activity-create-official-url" type="url" maxLength={1000}
                placeholder="https://example.com/" value={officialUrl} disabled={editLocked}
                aria-invalid={officialUrlInvalid || undefined}
                onChange={event => onOfficialUrlChange(event.currentTarget.value)} />
              <p className="activity-panel-help">{t('actOfficialUrlCreateHelp')}</p>
            </div>
          )}

          <div className="activity-panel-field">
            <span className="activity-panel-label" id={`${priorityLabelId}-status`}>{t('actInitialStatusLabel')}</span>
            <div className="activity-create-status-cards" role="group" aria-labelledby={`${priorityLabelId}-status`}>
              {STATUS_OPTION_SPECS.map(option => {
                const selected = initialStatus === option.value;
                return (
                  <button type="button" key={option.value} className="activity-create-status-card"
                    aria-pressed={selected} disabled={editLocked}
                    onClick={() => onInitialStatusChange(option.value)}>
                    <span className="activity-create-status-card-head">
                      <span className="activity-create-status-radio" aria-hidden="true">
                        {selected && <Check size={11} strokeWidth={3} />}
                      </span>
                      <strong>{t(option.titleKey)}</strong>
                      <span className="activity-pill" data-tone={option.tone}>{t(option.badgeKey)}</span>
                    </span>
                    <small>{workspaceActivityStatusDesc(option.value, locale)}</small>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </TabsContent>

      <TabsContent keepMounted value="schedule" className="mt-0">
        <div className="activity-create-step">
          <StepIntro step="schedule" />
          {showIssues('schedule') && <StepIssues messages={localizedStepIssues.schedule} />}
          <div className="activity-create-toolbar">
            <div className="activity-title-row-main">
              <h4 className="activity-create-block-title">{t('actScheduleBlockTitle')}</h4>
              <span className="activity-pill ui-num">{t('actScheduleTotalDays', { count: dates.length })}</span>
            </div>
            <div className="activity-title-row-actions">
              <label className="activity-switch-inline">
                <span>{t('actScheduleToggleTimes')}</span>
                <ActivitySwitch checked={timesEnabled} onCheckedChange={onToggleTimes} disabled={editLocked}
                  aria-describedby={timesEnabled ? timesNoteId : undefined} />
              </label>
              <Button variant="secondary" size="sm" scene="crisp"
                disabled={editLocked || dates.length >= maxEventDays} onClick={onAddDay}>
                <Plus size={13} aria-hidden="true" />{t('actScheduleAddDay')}
              </Button>
            </div>
          </div>

          <p className="activity-create-flow-note">
            <ArrowRight size={12} aria-hidden="true" />{t('actScheduleTip')}
          </p>

          <div className="activity-schedule-list" data-times={timesEnabled ? 'on' : 'off'}>
            {timesEnabled && (
              <div className="activity-schedule-head" aria-hidden="true">
                <span>{t('actScheduleColDay')}</span>
                <span>{t('actScheduleColDateJst')}</span>
                <span>{t('actScheduleColStart')}</span>
                <span>{t('actScheduleColEnd')}</span>
                <span />
              </div>
            )}
            {dates.map((date, index) => {
              const dayHours = draftDayHours(hours, index);
              const overnight = isDayHours(dayHours) && dayHours.closeTime < dayHours.openTime;
              const dayLabel = t('shellDayNumbered', { number: index + 1 });
              return (
                <div className="activity-schedule-row" key={index} role="group" aria-label={dayLabel}>
                  <span className="activity-schedule-day ui-num">{dayLabel}</span>
                  <input type="date" className="activity-schedule-input activity-schedule-date ui-num" required
                    aria-label={t('actScheduleDateAria', { day: dayLabel })}
                    aria-invalid={(showIssues('schedule') && !date) || undefined}
                    min={dates[index - 1] || undefined} value={date} disabled={editLocked}
                    onInput={event => onUpdateDate(index, event.currentTarget.value)}
                    onChange={event => onUpdateDate(index, event.currentTarget.value)} />
                  {timesEnabled && (
                    <>
                      <div className="activity-schedule-cell activity-schedule-cell--open">
                        <span className="activity-schedule-cell-label" aria-hidden="true">{t('actScheduleStartShort')}</span>
                        <input type="time" className="activity-schedule-input ui-num"
                          aria-label={t('actScheduleStartAria', { day: dayLabel })}
                          value={dayHours.openTime} disabled={editLocked}
                          onInput={event => onUpdateDayHours(index, { openTime: event.currentTarget.value })}
                          onChange={event => onUpdateDayHours(index, { openTime: event.currentTarget.value })} />
                      </div>
                      <div className="activity-schedule-cell activity-schedule-cell--close">
                        <span className="activity-schedule-cell-label" aria-hidden="true">{t('actScheduleEndShort')}</span>
                        <input type="time" className="activity-schedule-input ui-num"
                          aria-label={t('actScheduleEndAria', { day: dayLabel })}
                          value={dayHours.closeTime} disabled={editLocked}
                          onInput={event => onUpdateDayHours(index, { closeTime: event.currentTarget.value })}
                          onChange={event => onUpdateDayHours(index, { closeTime: event.currentTarget.value })} />
                        {overnight && <span className="activity-schedule-overnight">{t('actScheduleOvernight')}</span>}
                      </div>
                    </>
                  )}
                  <button type="button" className="activity-icon-button"
                    aria-label={t('actScheduleRemoveDayAria', { day: dayLabel })}
                    title={t('actScheduleRemoveDayAria', { day: dayLabel })}
                    disabled={editLocked || dates.length <= 1} onClick={() => onRemoveDay(index)}>
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
          {timesEnabled && <p className="activity-panel-help" id={timesNoteId}>{t('actScheduleTimesHelp')}</p>}

          <div className="activity-lifecycle-bar activity-create-lifecycle" role="group" aria-label={t('actLifecyclePreviewAria')}>
            <div className="activity-create-lifecycle-head">
              <h4 className="activity-lifecycle-bar-title"><CalendarClock size={14} aria-hidden="true" />{t('actLifecyclePreviewAria')}</h4>
              <span className="activity-pill" data-tone={statusMatchesPlan ? 'ok' : 'warn'}>{effectiveStatusText}</span>
            </div>
            <div className="activity-lifecycle-cells">
              <div className="activity-lifecycle-cell">
                <span>{t('actLifecycleStartJst')}</span>
                <strong className="ui-num">{workspaceFormatTokyoDateTime(scheduleSummary.bounds.startsAt, locale)}</strong>
                <small>{t('actLifecycleAutoActive')}</small>
              </div>
              <div className="activity-lifecycle-cell">
                <span>{t('actLifecycleEndJst')}</span>
                <strong className="ui-num">{workspaceFormatTokyoDateTime(scheduleSummary.bounds.endsAt, locale)}</strong>
                <small>{t('actLifecycleAutoClosed')}</small>
              </div>
            </div>
            <p className="activity-lifecycle-note">{t('actLifecycleAutoNote')}</p>
          </div>
        </div>
      </TabsContent>

      <TabsContent keepMounted value="locations" className="mt-0">
        <div className="activity-create-step">
          <StepIntro step="locations" aside={(
            <span className="activity-pill ui-num" data-tone={locationsSummary.totalUniqueHalls > 0 ? 'ok' : 'warn'}>
              {locationsSummary.totalUniqueHalls > 0
                ? t('actLocationsSelectedCount', { count: locationsSummary.totalUniqueHalls })
                : t('actLocationsNeedOne')}
            </span>
          )} />
          {showIssues('locations') && <StepIssues messages={localizedStepIssues.locations} />}
          {validEventDates(dates) ? (
            <div className="activity-create-context" role="group" aria-label={t('actLocationsContextAria')}>
              <div className="activity-create-context-head">
                <span className="activity-create-context-icon" aria-hidden="true"><CalendarClock size={14} /></span>
                <strong className="ui-num">{locale === 'zh-CN' ? `举办日程 · 共 ${scheduleSummary.dayCount} 天` : t('actLocationsScheduleSummary', { count: scheduleSummary.dayCount })}</strong>
                <Button variant="ghost" size="sm" scene="crisp" className="activity-create-context-edit"
                  onClick={() => onGoToStep('schedule')}>
                  <Pencil size={12} aria-hidden="true" />{t('actLocationsEditSchedule')}
                </Button>
              </div>
              <ul className="activity-create-context-days">
                {scheduleSummary.days.map(day => (
                  <li key={day.dayNumber} className="ui-num">
                    {t('actLocationsDayItem', {
                      number: day.dayNumber,
                      date: dates[day.dayNumber - 1]?.trim() || t('actReviewNoDateSelected'),
                    })}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="activity-create-inline-note" data-tone="warn">
              <Info size={14} aria-hidden="true" />
              <p>{t('actLocationsNeedDatesPrompt')}</p>
              <Button variant="secondary" size="sm" scene="crisp" onClick={() => onGoToStep('schedule')}>
                {t('actLocationsGoFillDates')}
              </Button>
            </div>
          )}
          <ActivityLocationFields client={client} userId={userId} teamId={teamId}
            dates={dates} value={locations} disabled={editLocked}
            onChange={onLocationsChange} onCatalogLoaded={onCatalogLoaded} />
          <RunnerSelectorPreview days={runnerPreviewDays} autoSimplify />
          <p className="activity-create-hint">
            <Info size={13} aria-hidden="true" />{t('actLocationsMapTip')}
          </p>
        </div>
      </TabsContent>

      <TabsContent keepMounted value="portal" className="mt-0">
        <div className="activity-create-step">
          <StepIntro step="portal" />
          {showIssues('portal') && <StepIssues messages={localizedStepIssues.portal} />}
          <div className="activity-panel-field">
            <span className="activity-panel-label" id={`${priorityLabelId}-priority`}>{t('actPriorityModeLabel')}</span>
            <SegmentedControl<EventPriorityMode> scene="crisp" size="sm" value={priorityMode}
              aria-labelledby={`${priorityLabelId}-priority`}
              onValueChange={onPriorityModeChange} disabled={editLocked}>
              <SegmentedControlItem value="five_tier">{t('actPriorityFiveTier')}</SegmentedControlItem>
              <SegmentedControlItem value="three_tier">{t('actPriorityThreeTier')}</SegmentedControlItem>
              <SegmentedControlItem value="off">{t('actPriorityOff')}</SegmentedControlItem>
            </SegmentedControl>
            <p className="activity-panel-help">{workspacePriorityModeDesc(priorityMode, locale)}</p>
            <PriorityModeLivePreview mode={priorityMode} />
          </div>
          <div className="activity-create-divider" role="separator" />
          <PortalDefaultsEditor key={`portal-${resetSignal}`} priorityMode={priorityMode} value={portalDefaults}
            onChange={onPortalDefaultsChange} disabled={editLocked}
            onExpiryInvalidChange={onPortalExpiryInvalidChange} />
        </div>
      </TabsContent>

      <TabsContent keepMounted value="members" className="mt-0">
        <div className="activity-create-step">
          <StepIntro step="members" />
          {showIssues('members') && memberStepMessages.length > 0 && <StepIssues messages={memberStepMessages} />}
          <section className="activity-create-block" aria-label={t('actEventPassphraseHeading')}>
            <h4 className="activity-create-block-title"><KeyRound size={14} aria-hidden="true" />{t('actEventPassphraseHeading')}</h4>
            {passphraseClearedNotice && !pendingEvent && (
              <div className="activity-create-inline-note" data-tone="warn" role="status">
                <Info size={14} aria-hidden="true" />
                <p>{t('actPassphraseClearedWarn')}</p>
              </div>
            )}
            {configurePassphrase ? (
              <ActivityCreationPassphraseField value={passphrase} pending={Boolean(pendingEvent)}
                disabled={busy || creating} onChange={onPassphraseChange} />
            ) : (
              <p className="activity-panel-help">{t('actPassphraseRetryUnset')}</p>
            )}
          </section>
          <div className="activity-create-divider" role="separator" />
          <section className="activity-create-block" aria-label={t('actParticipantsAria')}>
            {!pendingEvent ? (
              <>
                <div className="activity-member-toolbar">
                  <Users size={14} aria-hidden="true" />
                  <span className="activity-panel-label" style={{ margin: 0 }}>
                    {t('actTeamMembersCount', { count: members.length })}
                  </span>
                  {members.length > 1 && (
                    <>
                      <Button variant="ghost" size="sm" scene="crisp" disabled={busy || creating || allMembersChecked}
                        onClick={() => onMemberIdsChange(members.slice(0, selectableCap).map(m => m.userId))}>
                        <Check size={13} aria-hidden="true" />
                        {members.length > MAX_INITIAL_EVENT_MEMBERS
                          ? t('actSelectFirstMembers', { max: MAX_INITIAL_EVENT_MEMBERS })
                          : t('actSelectAllMembers')}
                      </Button>
                      <Button variant="ghost" size="sm" scene="crisp" disabled={busy || creating || memberIds.length === 0}
                        onClick={() => onMemberIdsChange([])}>
                        <X size={13} aria-hidden="true" />{t('commonClear')}
                      </Button>
                    </>
                  )}
                  <Button variant="ghost" size="sm" scene="crisp" disabled={busy || creating}
                    onClick={onReloadRoster}>{t('actRefreshRoster')}</Button>
                </div>
                {rosterError && <p className="activity-panel-alert" role="alert">{rosterError}</p>}
                {members.length === 0 ? (
                  <p className="activity-panel-help">
                    {rosterLoaded ? t('actNoOtherTeamMembers') : t('actLoadingTeamRoster')}
                  </p>
                ) : (
                  <ul className="activity-member-list">
                    {members.map(member => (
                      <li key={member.userId}>
                        <label className="activity-member-item">
                          <input type="checkbox" checked={memberIds.includes(member.userId)}
                            disabled={busy || creating}
                            onChange={event => toggleMember(member.userId, event.currentTarget.checked)} />
                          <strong>{member.displayName}</strong>
                          <small>{t('roleEventPrefix', { role: workspaceEventRoleLabel(initialEventRole(member.role), locale) })}</small>
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            ) : (
              <div className="activity-create-locked-card">
                <Lock size={15} aria-hidden="true" />
                <div>
                  <strong className="ui-num">{t('actLockedInitialMembers', { count: lockedMemberIds?.length ?? 0 })}</strong>
                  {selectedMemberNames.length > 0 && <p>{selectedMemberNames.join('、')}</p>}
                  <small>{t('actLockedMembersHelp')}</small>
                </div>
              </div>
            )}
          </section>
        </div>
      </TabsContent>
    </>
  );
}
