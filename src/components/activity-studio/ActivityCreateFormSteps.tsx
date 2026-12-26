import { useId, useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { CalendarClock, Check, Info, KeyRound, Lock, Pencil, Search, Users, X } from 'lucide-react';
import type { EventPriorityMode } from '../../domain/priority.ts';
import type { ActivityInitialPortalDefaults } from '../../lib/activity-lifecycle.ts';
import {
  MAX_INITIAL_EVENT_MEMBERS, type ActivityCreateStepId, type ActivityLocationsSummary, type ActivityScheduleSummary,
} from '../../lib/activity-create-wizard.ts';
import type { ActivityLocationsInput } from '../../lib/activity-locations.ts';
import { validEventDates, type DayHours } from '../../lib/event-calendar.ts';
import type { EventAttempt, InitialEventStatus } from '../../lib/event-attempt.ts';
import { isValidEventSearchKeywordsInput } from '../../lib/event-search-keywords.ts';
import type { DualAspectBannerCrop } from '../../lib/dual-aspect-crop.ts';
import type { MapCatalog } from '../../lib/map-management.ts';
import type { TeamMember } from '../../lib/team-members.ts';
import { initialEventRole } from '../../lib/workspace-selection.ts';
import {
  workspaceActivityStatusDesc, workspaceEventRoleLabel, workspaceFormatTokyoDateTime, workspacePriorityModeDesc,
} from '../../i18n/workspace.ts';
import { Button, SegmentedControl, SegmentedControlItem, TabsContent } from '../../ui/index.ts';
import ActivityLocationFields from '../ActivityLocationFields.tsx';
import { ActivityCreateDayPassphraseStrip } from './ActivityCreateDayPassphraseStrip.tsx';
import { STATUS_OPTION_SPECS, StepIntro, StepIssues, type EditableStep } from './ActivityCreateHelpers.tsx';
import { ActivityNameWithBanner } from './ActivityCreateNameBanner.tsx';
import { PortalDefaultsEditor } from './ActivityCreatePortalEditor.tsx';
import { ActivityCreateScheduleEditor } from './ActivityCreateSchedulePresets.tsx';
import { ActivityCreateSlugField, WizardPassphraseField, pickCopy, useWizardMessages } from './ActivityCreateSlugField.tsx';
import { ActivitySearchKeywordsField } from './ActivitySearchKeywordsField.tsx';
import { PriorityModeLivePreview, RunnerSelectorPreview } from './EventStudioPreviewWidgets.tsx';

const MEMBER_FILTER_MIN = 6;
const MEMBER_FILTER_COPY = {
  zh: { label: '按名称筛选成员', empty: '没有符合条件的成员。', selectShown: '勾选筛选结果' },
  ja: { label: '名前でメンバーを絞り込む', empty: '該当するメンバーはいません。', selectShown: '表示中を選択' },
  en: { label: 'Filter members by name', empty: 'No members match.', selectShown: 'Select shown' },
};
const searchKey = (value: string) => value.normalize('NFKC').trim().toLowerCase();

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
  searchKeywords?: string;
  onSearchKeywordsChange?: (value: string) => void;
  officialUrl: string;
  officialUrlInvalid: boolean;
  onOfficialUrlChange?: (value: string) => void;
  teamSlug: string | null;
  eventSlug: string;
  onEventSlugChange?: (value: string) => void;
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
  onExtendDays: (count: number) => void;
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
  dayPassphrases: Record<string, string>;
  onDayPassphrasesChange?: (next: Record<string, string>) => void;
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
  const { t, locale } = useWizardMessages();
  const priorityLabelId = useId();
  const [memberQuery, setMemberQuery] = useState('');
  const {
    client, userId, teamId, busy, creating, editLocked, pendingEvent, resetSignal,
    eventName, onEventNameChange, searchKeywords = '', onSearchKeywordsChange,
    officialUrl, officialUrlInvalid, onOfficialUrlChange,
    teamSlug, eventSlug, onEventSlugChange,
    bannerFile, bannerCrop, bannerPreviewUrl, onBannerFileChange, onBannerCropChange,
    initialStatus, onInitialStatusChange, statusMatchesPlan, effectiveStatusText,
    dates, hours, timesEnabled, onToggleTimes, onAddDay, onExtendDays, onRemoveDay, onUpdateDate, onUpdateDayHours,
    scheduleSummary, locations, onLocationsChange, onCatalogLoaded, locationsSummary,
    priorityMode, onPriorityModeChange, portalDefaults, onPortalDefaultsChange, onPortalExpiryInvalidChange,
    configurePassphrase, passphrase, onPassphraseChange, passphraseClearedNotice, dayPassphrases, onDayPassphrasesChange,
    members, rosterLoaded, rosterError, onReloadRoster, memberIds, onMemberIdsChange,
    lockedMemberIds, selectedMemberNames, showIssues, localizedStepIssues, memberStepMessages, onGoToStep,
  } = props;

  const filterCopy = pickCopy(locale, MEMBER_FILTER_COPY);
  const memberNeedle = members.length >= MEMBER_FILTER_MIN ? searchKey(memberQuery) : '';
  const shownMembers = memberNeedle ? members.filter(member => searchKey(member.displayName).includes(memberNeedle)) : members;
  const allShownChecked = memberIds.length >= MAX_INITIAL_EVENT_MEMBERS
    || shownMembers.every(member => memberIds.includes(member.userId));
  // With a filter on, only the visible matches are added; hidden selections stay as they are.
  const selectShown = () => onMemberIdsChange(
    [...new Set([...(memberNeedle ? memberIds : []), ...shownMembers.map(member => member.userId)])].slice(0, MAX_INITIAL_EVENT_MEMBERS),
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

  const eventPassphraseField = configurePassphrase
    ? <WizardPassphraseField value={passphrase} pending={Boolean(pendingEvent)} disabled={busy || creating} onChange={onPassphraseChange} />
    : <p className="activity-panel-help">{t('actPassphraseRetryUnset')}</p>;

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
          {onSearchKeywordsChange && (
            <ActivitySearchKeywordsField id="activity-create-search-keywords"
              value={searchKeywords} onChange={onSearchKeywordsChange} disabled={editLocked}
              invalid={Boolean(searchKeywords) && !isValidEventSearchKeywordsInput(searchKeywords)} />
          )}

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

          {onEventSlugChange && (
            <ActivityCreateSlugField teamId={teamId} teamSlug={teamSlug} value={eventSlug} onChange={onEventSlugChange} disabled={editLocked} />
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
          <ActivityCreateScheduleEditor
            dates={dates} hours={hours} timesEnabled={timesEnabled} disabled={editLocked} showMissing={showIssues('schedule')}
            onToggleTimes={onToggleTimes} onAddDay={onAddDay} onExtendDays={onExtendDays}
            onRemoveDay={onRemoveDay} onUpdateDate={onUpdateDate} onUpdateDayHours={onUpdateDayHours} />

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
          {/* Same markup as StepIntro, which reads the shared catalogue and cannot take the wizard's「暗号」wording. */}
          <div className="activity-create-step-intro">
            <span className="activity-create-step-intro-icon" aria-hidden="true"><Users size={15} /></span>
            <div className="activity-create-step-intro-text">
              <div className="activity-create-step-intro-head"><h3>{t('actStepMembersLabel')}</h3></div>
              <p>{t('actStepMembersHint')}</p>
            </div>
          </div>
          {showIssues('members') && memberStepMessages.length > 0 && <StepIssues messages={memberStepMessages} />}
          <section className="activity-create-block" aria-label={t('actEventPassphraseHeading')}>
            {passphraseClearedNotice && !pendingEvent && (
              <div className="activity-create-inline-note" data-tone="warn" role="status">
                <Info size={14} aria-hidden="true" />
                <p>{t('actPassphraseClearedWarn')}</p>
              </div>
            )}
            {!pendingEvent && onDayPassphrasesChange && dates.length > 0 ? (
              <ActivityCreateDayPassphraseStrip dates={dates} dayPassphrases={dayPassphrases}
                onDayPassphrasesChange={onDayPassphrasesChange} disabled={busy || creating} activityWide={eventPassphraseField} />
            ) : (
              <>
                <h4 className="activity-create-block-title"><KeyRound size={14} aria-hidden="true" />{t('actEventPassphraseHeading')}</h4>
                {eventPassphraseField}
              </>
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
                  {memberIds.length > 0 && (
                    <span className="activity-pill ui-num" data-tone="ok">{t('actSumMembersSelectedCount', { count: memberIds.length })}</span>
                  )}
                  {members.length > 1 && (
                    <>
                      <Button variant="ghost" size="sm" scene="crisp" disabled={busy || creating || allShownChecked} onClick={selectShown}>
                        <Check size={13} aria-hidden="true" />
                        {memberNeedle ? filterCopy.selectShown : members.length > MAX_INITIAL_EVENT_MEMBERS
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
                {members.length >= MEMBER_FILTER_MIN && (
                  <div className="esu-member-search">
                    <Search size={14} aria-hidden="true" />
                    <input type="text" value={memberQuery} placeholder={filterCopy.label} aria-label={filterCopy.label}
                      autoComplete="off" spellCheck={false} onChange={event => setMemberQuery(event.currentTarget.value)} />
                    {memberQuery && (
                      <button type="button" aria-label={t('commonClear')} title={t('commonClear')} onClick={() => setMemberQuery('')}>
                        <X size={14} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                )}
                {memberNeedle && shownMembers.length === 0 && <p className="activity-panel-help" role="status">{filterCopy.empty}</p>}
                {members.length === 0 ? (
                  <p className="activity-panel-help">
                    {rosterLoaded ? t('actNoOtherTeamMembers') : t('actLoadingTeamRoster')}
                  </p>
                ) : (
                  <ul className="activity-member-list">
                    {shownMembers.map(member => (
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
