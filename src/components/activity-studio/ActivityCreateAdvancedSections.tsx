import { useId, type ReactNode } from 'react';
import { CalendarClock, Check, ChevronDown, Settings2, Users, X, type LucideIcon } from 'lucide-react';
import type { EventPriorityMode } from '../../domain/priority.ts';
import type { SupportedLocale } from '../../i18n/index.ts';
import {
  workspaceActivityStatusDesc, workspaceActivityStatusLabel, workspaceEventRoleLabel,
  workspaceFormatTokyoDateTime, workspacePriorityModeDesc, type WorkspaceTranslator,
} from '../../i18n/workspace.ts';
import { inspectPassphraseInput } from '../../lib/access-passphrase-ux.ts';
import { MAX_INITIAL_EVENT_MEMBERS, type ScheduleSummaryDay } from '../../lib/activity-create-wizard.ts';
import { draftDayHours, isDayHours, validEventDates } from '../../lib/event-calendar.ts';
import { initialEventRole } from '../../lib/workspace-selection.ts';
import { Button, SegmentedControl, SegmentedControlItem } from '../../ui/index.ts';
import type { ActivityCreatePanelProps } from '../ActivityCreatePanel.tsx';
import { STATUS_OPTION_SPECS, StepIssues } from './ActivityCreateHelpers.tsx';
import { PortalDefaultsEditor } from './ActivityCreatePortalEditor.tsx';
import { ActivitySwitch } from './ActivityMgmtTypes.tsx';
import { PriorityModeLivePreview } from './EventStudioPreviewWidgets.tsx';
import type { useActivityCreateWizard } from './useActivityCreateWizard.ts';

export type ActivityCreateStudioProps = {
  panel: ActivityCreatePanelProps;
  w: ReturnType<typeof useActivityCreateWizard>;
};

export type StudioCopy = readonly [zh: string, ja: string, en: string];
export const studioSay = (locale: SupportedLocale, copy: StudioCopy): string =>
  (locale === 'ja' ? copy[1] : locale === 'en' ? copy[2] : copy[0]);

/** Shared zh-CN strings still say「合言葉」; the create workbench says「暗号」. */
export const studioWording = (locale: SupportedLocale, text: string): string =>
  (locale === 'zh-CN' ? text.replaceAll('合言葉', '暗号') : text);

/** The activity-wide passphrase problem; the wizard files it under `members`, always last. */
export function studioPassphraseIssue({ panel, w }: ActivityCreateStudioProps): string | undefined {
  const { status } = inspectPassphraseInput(panel.passphrase);
  if (status === 'empty' || status === 'valid') return undefined;
  const messages = w.localizedStepIssues.members;
  return messages[messages.length - 1];
}

/** `ScheduleSummaryDay.timeLabel` is built in Chinese; this is the localized form. */
export function studioDayTime(day: ScheduleSummaryDay, t: WorkspaceTranslator): string {
  if (day.timeLabel.startsWith('全天')) return t('actReviewTimesAllDay');
  return day.overnight ? day.timeLabel.replace('次日 ', t('actReviewTimeOvernightPrefix')) : day.timeLabel;
}

const COPY = {
  heading: ['更多设置', 'その他の設定', 'More settings'],
  headingHint: ['都有默认值，不改也能创建。', '初期値のままでも作成できます。', 'You can create the event with the defaults.'],
  hours: ['开闭场时间与自动起止', '開場・閉場時刻と自動切り替え', 'Opening hours & automatic status'],
  hoursAuto: ['全天，到日期自动开始和结束', '終日。日付に合わせて自動で開始・終了', 'All day; starts and ends automatically by date'],
  hoursVaried: ['每天的时间不同', '日によって時刻が異なります', 'Hours differ by day'],
  people: ['初始状态与团队成员', '初期ステータスと参加メンバー', 'Initial status & members'],
} as const satisfies Record<string, StudioCopy>;

function AdvancedCard({ icon: Icon, title, summary, issue, target, children }: {
  icon: LucideIcon; title: string; summary: string; issue?: string | false; target: string; children: ReactNode;
}) {
  return (
    <details className="esu-adv" data-studio-target={target}>
      <summary className="esu-adv-head">
        <Icon size={16} aria-hidden="true" />
        <span className="esu-adv-text"><strong>{title}</strong><small>{summary}</small></span>
        {issue && <span className="activity-pill" data-tone="danger">{issue}</span>}
        <ChevronDown className="esu-adv-chevron" size={16} aria-hidden="true" />
      </summary>
      <div className="esu-adv-body">{children}</div>
    </details>
  );
}

function HoursSettings({ panel: { dates, hours }, w }: ActivityCreateStudioProps) {
  const { t, locale } = w;
  const noteId = useId();
  const { bounds } = w.scheduleSummary;
  return (
    <>
      {validEventDates(dates) && w.showIssues('schedule') && <StepIssues messages={w.localizedStepIssues.schedule} />}
      <label className="activity-switch-inline">
        <span>{t('actScheduleToggleTimes')}</span>
        <ActivitySwitch checked={w.timesEnabled} onCheckedChange={w.toggleTimes} disabled={w.editLocked}
          aria-describedby={w.timesEnabled ? noteId : undefined} />
      </label>
      {w.timesEnabled && (
        <>
          <ul className="esu-hours">
            {dates.map((date, index) => {
              const value = draftDayHours(hours, index);
              const valid = isDayHours(value);
              const invalid = (Boolean(value.openTime || value.closeTime) && !valid) || undefined;
              const day = t('shellDayNumbered', { number: index + 1 });
              const setOpen = (openTime: string) => w.updateDayHours(index, { openTime });
              const setClose = (closeTime: string) => w.updateDayHours(index, { closeTime });
              return (
                <li key={index} className="esu-hours-row">
                  <span className="esu-hours-day">
                    <span className="esu-day-badge">{`D${index + 1}`}</span>
                    <span className="ui-num">{date ? date.slice(5).replace('-', '/') : t('actReviewNoDateSelected')}</span>
                  </span>
                  <span className="esu-hours-range">
                    <input type="time" className="activity-schedule-input ui-num" value={value.openTime} disabled={w.editLocked}
                      aria-label={t('actScheduleStartAria', { day })} aria-invalid={invalid}
                      onInput={event => setOpen(event.currentTarget.value)} onChange={event => setOpen(event.currentTarget.value)} />
                    <span aria-hidden="true">–</span>
                    <input type="time" className="activity-schedule-input ui-num" value={value.closeTime} disabled={w.editLocked}
                      aria-label={t('actScheduleEndAria', { day })} aria-invalid={invalid}
                      onInput={event => setClose(event.currentTarget.value)} onChange={event => setClose(event.currentTarget.value)} />
                  </span>
                  {valid && value.closeTime < value.openTime && <span className="activity-schedule-overnight">{t('actScheduleOvernight')}</span>}
                </li>
              );
            })}
          </ul>
          <p className="activity-panel-help" id={noteId}>{t('actScheduleTimesHelp')}</p>
        </>
      )}
      <div className="activity-lifecycle-bar activity-create-lifecycle" role="group" aria-label={t('actLifecyclePreviewAria')}>
        <div className="activity-create-lifecycle-head">
          <h4 className="activity-lifecycle-bar-title"><CalendarClock size={14} aria-hidden="true" />{t('actLifecyclePreviewAria')}</h4>
          <span className="activity-pill" data-tone={w.statusMatchesPlan ? 'ok' : 'warn'}>{w.effectiveStatusText}</span>
        </div>
        <div className="activity-lifecycle-cells">
          <div className="activity-lifecycle-cell">
            <span>{t('actLifecycleStartJst')}</span>
            <strong className="ui-num">{workspaceFormatTokyoDateTime(bounds.startsAt, locale)}</strong>
            <small>{t('actLifecycleAutoActive')}</small>
          </div>
          <div className="activity-lifecycle-cell">
            <span>{t('actLifecycleEndJst')}</span>
            <strong className="ui-num">{workspaceFormatTokyoDateTime(bounds.endsAt, locale)}</strong>
            <small>{t('actLifecycleAutoClosed')}</small>
          </div>
        </div>
        <p className="activity-lifecycle-note">{t('actLifecycleAutoNote')}</p>
      </div>
    </>
  );
}

function PeopleSettings({ panel, w, issues }: ActivityCreateStudioProps & { issues: readonly string[] }) {
  const { t, locale, members } = w;
  const { initialStatus, onInitialStatusChange, memberIds, onMemberIdsChange, roster, onReloadRoster } = panel;
  const labelId = useId();
  const overCap = members.length > MAX_INITIAL_EVENT_MEMBERS;
  const allChecked = members.length > 0 && (overCap
    ? memberIds.length >= MAX_INITIAL_EVENT_MEMBERS
    : members.every(member => memberIds.includes(member.userId)));
  const toggle = (id: string, checked: boolean) => {
    const rest = memberIds.filter(value => value !== id);
    onMemberIdsChange(checked ? [...rest, id] : rest);
  };
  return (
    <>
      {issues.length > 0 && <StepIssues messages={issues} />}
      <div className="activity-panel-field">
        <span className="activity-panel-label" id={labelId}>{t('actInitialStatusLabel')}</span>
        <div className="activity-create-status-cards" role="group" aria-labelledby={labelId}>
          {STATUS_OPTION_SPECS.map(option => {
            const selected = initialStatus === option.value;
            return (
              <button type="button" key={option.value} className="activity-create-status-card"
                aria-pressed={selected} disabled={w.editLocked} onClick={() => onInitialStatusChange(option.value)}>
                <span className="activity-create-status-card-head">
                  <span className="activity-create-status-radio" aria-hidden="true">{selected && <Check size={11} strokeWidth={3} />}</span>
                  <strong>{t(option.titleKey)}</strong>
                  <span className="activity-pill" data-tone={option.tone}>{t(option.badgeKey)}</span>
                </span>
                <small>{workspaceActivityStatusDesc(option.value, locale)}</small>
              </button>
            );
          })}
        </div>
      </div>
      <section className="activity-create-block" aria-label={t('actParticipantsAria')}>
        <div className="activity-member-toolbar">
          <span className="activity-panel-label">{t('actTeamMembersCount', { count: members.length })}</span>
          {members.length > 1 && (
            <>
              <Button variant="ghost" size="sm" scene="crisp" disabled={w.editLocked || allChecked}
                onClick={() => onMemberIdsChange(members.slice(0, MAX_INITIAL_EVENT_MEMBERS).map(member => member.userId))}>
                <Check size={13} aria-hidden="true" />
                {overCap ? t('actSelectFirstMembers', { max: MAX_INITIAL_EVENT_MEMBERS }) : t('actSelectAllMembers')}
              </Button>
              <Button variant="ghost" size="sm" scene="crisp" disabled={w.editLocked || memberIds.length === 0}
                onClick={() => onMemberIdsChange([])}>
                <X size={13} aria-hidden="true" />{t('commonClear')}
              </Button>
            </>
          )}
          <Button variant="ghost" size="sm" scene="crisp" disabled={w.editLocked} onClick={onReloadRoster}>{t('actRefreshRoster')}</Button>
        </div>
        {roster?.error && <p className="activity-panel-alert" role="alert">{roster.error}</p>}
        {members.length === 0 ? (
          <p className="activity-panel-help">{studioWording(locale, t(roster?.members ? 'actNoOtherTeamMembers' : 'actLoadingTeamRoster'))}</p>
        ) : (
          <ul className="activity-member-list">
            {members.map(member => (
              <li key={member.userId}>
                <label className="activity-member-item">
                  <input type="checkbox" checked={memberIds.includes(member.userId)} disabled={w.editLocked}
                    onChange={event => toggle(member.userId, event.currentTarget.checked)} />
                  <strong>{member.displayName}</strong>
                  <small>{t('roleEventPrefix', { role: workspaceEventRoleLabel(initialEventRole(member.role), locale) })}</small>
                </label>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

/** Optional settings, one in-place `<details>` card each; the collapsed summary shows the current values. */
export function ActivityCreateAdvancedSections({ panel, w }: ActivityCreateStudioProps) {
  const { t, locale } = w;
  const { priorityMode, onPriorityModeChange, portalDefaults, onPortalDefaultsChange, initialStatus } = panel;
  const headingId = useId();
  const priorityId = useId();
  const times = [...new Set(w.scheduleSummary.days.map(day => studioDayTime(day, t)))];
  const hoursSummary = !w.scheduleSummary.hasCustomTimes ? studioSay(locale, COPY.hoursAuto)
    : times.length === 1 ? times[0]! : studioSay(locale, COPY.hoursVaried);
  const passphraseIssue = studioPassphraseIssue({ panel, w });
  const memberIssues = w.memberStepMessages.filter(message => message !== passphraseIssue);
  const pending = t('actReviewPendingBadge');
  const { priorityModeLabel, accessModeLabel, expiryLabel } = w.portalSummary;
  return (
    <section className="esu-studio-more" aria-labelledby={headingId}>
      <header><h3 id={headingId}>{studioSay(locale, COPY.heading)}</h3><p>{studioSay(locale, COPY.headingHint)}</p></header>
      <AdvancedCard icon={CalendarClock} target="hours" title={studioSay(locale, COPY.hours)} summary={hoursSummary}
        issue={validEventDates(panel.dates) && w.showIssues('schedule') && pending}>
        <HoursSettings panel={panel} w={w} />
      </AdvancedCard>
      <AdvancedCard icon={Users} target="members" title={studioSay(locale, COPY.people)}
        summary={`${workspaceActivityStatusLabel(initialStatus, locale)} · ${w.membersSummary.headline}`}
        issue={w.showIssues('members') && (Boolean(panel.roster?.error) || memberIssues.length > 0) && pending}>
        <PeopleSettings panel={panel} w={w} issues={w.showIssues('members') ? memberIssues : []} />
      </AdvancedCard>
      <AdvancedCard icon={Settings2} target="portal" title={t('actStepPortalLabel')}
        summary={[priorityModeLabel, accessModeLabel, expiryLabel].join(' · ')} issue={w.showIssues('portal') && pending}>
        {w.showIssues('portal') && <StepIssues messages={w.localizedStepIssues.portal} />}
        <div className="activity-panel-field">
          <span className="activity-panel-label" id={priorityId}>{t('actPriorityModeLabel')}</span>
          <SegmentedControl<EventPriorityMode> scene="crisp" size="sm" value={priorityMode} aria-labelledby={priorityId}
            onValueChange={onPriorityModeChange} disabled={w.editLocked}>
            <SegmentedControlItem value="five_tier">{t('actPriorityFiveTier')}</SegmentedControlItem>
            <SegmentedControlItem value="three_tier">{t('actPriorityThreeTier')}</SegmentedControlItem>
            <SegmentedControlItem value="off">{t('actPriorityOff')}</SegmentedControlItem>
          </SegmentedControl>
          <p className="activity-panel-help">{workspacePriorityModeDesc(priorityMode, locale)}</p>
          <PriorityModeLivePreview mode={priorityMode} />
        </div>
        <PortalDefaultsEditor key={`portal-${w.resetSignal}`} priorityMode={priorityMode} value={portalDefaults}
          onChange={onPortalDefaultsChange} disabled={w.editLocked} onExpiryInvalidChange={w.setPortalExpiryInvalid} />
      </AdvancedCard>
    </section>
  );
}
