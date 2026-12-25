import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ArrowRight, CalendarClock, CalendarDays, ExternalLink, Globe } from 'lucide-react';
import {
  Button,
  Dialog,
  DialogCompactHeader,
  DialogContent,
  DialogDescription,
  DialogScrollBody,
  DialogTabsBar,
  DialogTitle,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '../ui/index.ts';
import { activityStatusTone, isActivityStatus } from '../lib/activity-lifecycle.ts';
import { readEventPreferences } from '../lib/event-preferences.ts';
import { normalizeEventOfficialUrl } from '../lib/event-official-url.ts';
import type { TeamActivityEntry } from '../lib/workspace-directory.ts';
import type { SupportedLocale } from '../i18n/index.ts';
import {
  getWorkspaceTranslator,
  useWorkspaceMessages,
  workspaceActivityStatusLabel,
  workspaceFormatRecordCountsSummary,
  workspacePriorityModeLabel,
} from '../i18n/workspace.ts';
import { EventBannerArt } from './EventBannerCropDialog.tsx';
import {
  ActivitySwitch,
  ActivitySwitchRow,
  LifecycleBar,
  type ActivityBatchActionDialogProps,
  type ActivityDeleteDialogProps,
  type ActivityManagementModalProps,
  type ActivitySettingsPanelProps,
  type ActivitySwitchProps,
  type ActivitySwitchRowProps,
} from './activity-studio/ActivityMgmtTypes.tsx';
import { ActivityBannerSection } from './activity-studio/ActivityBannerSection.tsx';
import { ActivityBasicStatusSection } from './activity-studio/ActivityBasicStatusSection.tsx';
import { ActivityScheduleSection } from './activity-studio/ActivityScheduleSection.tsx';
import { ActivityPortalDefaultsSection } from './activity-studio/ActivityPortalDefaultsSection.tsx';
import {
  ActivityBatchActionDialog,
  ActivityDangerSection,
  ActivityDeleteDialog,
} from './activity-studio/ActivityDangerAndDialogs.tsx';
import './activity-management.css';

export {
  ActivityBatchActionDialog,
  ActivityDeleteDialog,
  ActivitySwitch,
  ActivitySwitchRow,
};
export type {
  ActivityBatchActionDialogProps,
  ActivityDeleteDialogProps,
  ActivityManagementModalProps,
  ActivitySettingsPanelProps,
  ActivitySwitchProps,
  ActivitySwitchRowProps,
};

export function ActivitySettingsPanel({
  client, userId, teamId, event, disabled = false, showScheduleEditor = false,
  onUpdated, onDeleted, onOpenPortalLinks, onBusyChange,
}: ActivitySettingsPanelProps) {
  const { t } = useWorkspaceMessages();
  const notifyBusy = (busy: boolean) => { onBusyChange?.(busy); };

  return (
    <div className="activity-panel" aria-label={t('mgmtManageEventAria', { name: event.name })}>
      <ActivityBasicStatusSection client={client} userId={userId} teamId={teamId}
        event={event} disabled={disabled} onUpdated={onUpdated} onBusy={notifyBusy} />
      {showScheduleEditor && event.canManage && (
        <ActivityScheduleSection client={client} userId={userId} teamId={teamId}
          event={event} disabled={disabled} onUpdated={onUpdated} onBusy={notifyBusy} />
      )}
      {event.canManage && (
        <ActivityPortalDefaultsSection client={client} userId={userId} teamId={teamId}
          event={event} disabled={disabled} onOpenPortalLinks={onOpenPortalLinks} onBusy={notifyBusy} />
      )}
      <ActivityDangerSection client={client} userId={userId} teamId={teamId}
        event={event} disabled={disabled} onUpdated={onUpdated} onDeleted={onDeleted} onBusy={notifyBusy} />
    </div>
  );
}

type ActivityModalTab = 'overview' | 'basics' | 'schedule' | 'sharing' | 'danger';

function formatOverviewDate(value: string | null | undefined, locale: SupportedLocale): string {
  const t = getWorkspaceTranslator(locale);
  if (!value) return t('commonNotSetDate');
  if (/^\d{4}-\d{2}-\d{2}$/u.test(value)) return value.replaceAll('-', '/');
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return t('commonNotSetDate');
  return new Intl.DateTimeFormat(locale === 'ja' ? 'ja-JP' : locale === 'en' ? 'en-US' : 'zh-CN', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric',
  }).format(date);
}

function OverviewTab({ event, onOpenEvent }: { event: TeamActivityEntry; onOpenEvent?: (eventId: string) => void }) {
  const { t, locale } = useWorkspaceMessages();
  const effectiveStatus = isActivityStatus(event.status) ? event.status : (event.storedStatus ?? 'draft');
  const storedStatus = event.storedStatus ?? effectiveStatus;
  const divergent = storedStatus !== effectiveStatus;
  const priorityMode = event.priorityMode ?? 'three_tier';
  const priorityShort = priorityMode === 'five_tier'
    ? t('actPriorityFiveTier')
    : priorityMode === 'three_tier'
      ? t('actPriorityThreeTier')
      : t('mgmtPriorityOffShort');
  const dayCount = event.days?.length ?? 0;
  const firstDay = dayCount > 0 ? formatOverviewDate(event.days[0], locale) : formatOverviewDate(event.startsAt, locale);
  const lastDay = dayCount > 1 ? formatOverviewDate(event.days[dayCount - 1], locale) : null;
  const scheduleHead = dayCount === 0 ? t('commonNotSetDate') : lastDay ? `${firstDay} → ${lastDay}` : firstDay;
  const scheduleSub = dayCount > 0 ? t('actScheduleTotalDays', { count: dayCount }) : undefined;
  const rc = event.recordCounts;
  const recordsHead = !rc
    ? t('mgmtRecordsUnread')
    : !rc.hasRecords
      ? t('mgmtRecordsEmpty')
      : t('mgmtRecordsInline', { tasks: rc.tasks, purchases: rc.purchases, settlements: rc.settlements });

  return (
    <div className="activity-modal-overview">
      <div className="activity-modal-kpi-grid">
        <div className="activity-modal-kpi" data-tone="info">
          <span className="activity-modal-kpi-label">{t('mgmtKpiStatus')}</span>
          <strong>{workspaceActivityStatusLabel(effectiveStatus, locale)}</strong>
          {divergent && <small>{t('mgmtKpiStoredStatus', { status: workspaceActivityStatusLabel(storedStatus, locale) })}</small>}
        </div>
        <div className="activity-modal-kpi" data-tone="ok">
          <span className="activity-modal-kpi-label">{t('mgmtKpiSchedule')}</span>
          <strong className="ui-num">{scheduleHead}</strong>
          {scheduleSub && <small>{scheduleSub}</small>}
        </div>
        <div className="activity-modal-kpi" data-tone="accent">
          <span className="activity-modal-kpi-label">{t('mgmtKpiPriority')}</span>
          <strong>{priorityShort}</strong>
          <small>{workspacePriorityModeLabel(priorityMode, locale)}</small>
        </div>
        <div className="activity-modal-kpi" data-tone="warn">
          <span className="activity-modal-kpi-label">{t('mgmtKpiRecords')}</span>
          <strong>{recordsHead}</strong>
        </div>
      </div>

      <LifecycleBar
        title={<><CalendarClock size={14} aria-hidden="true" />{t('mgmtAutoTransitionTitle')}</>}
        startLabel={t('actScheduleStartShort')} endLabel={t('actScheduleEndShort')}
        startsAt={event.effectiveStartsAt} endsAt={event.effectiveEndsAt}
        startCaption={t('mgmtAutoActiveShort')} endCaption={t('mgmtAutoClosedShort')}
        note={t('mgmtAutoTransitionNote')} />

      {event.officialUrl && normalizeEventOfficialUrl(event.officialUrl) && (
        <a className="activity-modal-overview-link" href={normalizeEventOfficialUrl(event.officialUrl)!}
          target="_blank" rel="noopener noreferrer">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
            <Globe size={14} aria-hidden="true" style={{ flex: 'none' }} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{event.officialUrl}</span>
          </span>
          <ExternalLink size={14} aria-hidden="true" style={{ flex: 'none' }} />
        </a>
      )}

      {onOpenEvent && (
        <button type="button" className="activity-modal-overview-link" onClick={() => onOpenEvent(event.id)}>
          <span>{t('mgmtPortalFullPageBtn')}</span>
          <ExternalLink size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

type ActivityManagementTabsProps = {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  teamSlug?: string | null | undefined;
  event: TeamActivityEntry;
  bannerUrl?: string | null | undefined;
  disabled?: boolean;
  onUpdated: () => void;
  onBannerChanged?: (() => void) | undefined;
  onDeleted: (eventId: string) => void;
  onEnterEvent?: (() => void) | undefined;
  onOpenPortalLinks?: (() => void) | undefined;
  onBusyChange?: ((busy: boolean) => void) | undefined;
  className?: string;
};

function toSectionEvent(event: TeamActivityEntry, teamSlug?: string | null): ActivitySettingsPanelProps['event'] {
  return {
    id: event.id,
    name: event.name,
    ...(event.slug !== undefined ? { slug: event.slug } : {}),
    ...(teamSlug !== undefined ? { teamSlug } : {}),
    status: event.status,
    ...(event.storedStatus !== undefined ? { storedStatus: event.storedStatus } : {}),
    startsAt: event.startsAt,
    ...(event.effectiveStartsAt !== undefined ? { effectiveStartsAt: event.effectiveStartsAt } : {}),
    ...(event.effectiveEndsAt !== undefined ? { effectiveEndsAt: event.effectiveEndsAt } : {}),
    ...readEventPreferences(event),
    ...(event.priorityMode !== undefined ? { priorityMode: event.priorityMode } : {}),
    ...(event.priorityDisplayStyle !== undefined ? { priorityDisplayStyle: event.priorityDisplayStyle } : {}),
    canManage: event.canManage,
    ...(event.canManageLifecycle !== undefined ? { canManageLifecycle: event.canManageLifecycle } : {}),
    ...(event.recordCounts !== undefined ? { recordCounts: event.recordCounts } : {}),
    ...(event.bannerPath !== undefined ? { bannerPath: event.bannerPath } : {}),
    ...(event.bannerCrop !== undefined ? { bannerCrop: event.bannerCrop } : {}),
    ...(event.officialUrl !== undefined ? { officialUrl: event.officialUrl } : {}),
    ...(event.searchKeywords !== undefined ? { searchKeywords: event.searchKeywords } : {}),
  };
}

export function ActivityManagementTabs({
  client, userId, teamId, teamSlug, event, bannerUrl, disabled = false,
  onUpdated, onBannerChanged, onDeleted, onEnterEvent, onOpenPortalLinks, onBusyChange, className,
}: ActivityManagementTabsProps) {
  const { t } = useWorkspaceMessages();
  const [tab, setTab] = useState<ActivityModalTab>('overview');
  useEffect(() => { setTab('overview'); }, [event.id]);
  const notifyBusy = (busy: boolean) => { onBusyChange?.(busy); };
  const canManage = event.canManage;
  const canManageLifecycle = event.canManageLifecycle ?? event.canManage;
  const sectionEvent = toSectionEvent(event, teamSlug);

  return (
    <Tabs value={tab} onValueChange={next => setTab(next as ActivityModalTab)}
      className={`flex min-h-0 flex-1 flex-col${className ? ` ${className}` : ''}`}>
      <DialogTabsBar className="activity-modal-tabs">
        <div className="activity-modal-tabs-scroll">
          <TabsList variant="underline" className="border-b-0" aria-label={t('mgmtTabsAria')}>
            <TabsTrigger value="overview">{t('mgmtTabOverview')}</TabsTrigger>
            <TabsTrigger value="basics">{t('mgmtTabBasics')}</TabsTrigger>
            {canManage && <TabsTrigger value="schedule">{t('mgmtTabSchedule')}</TabsTrigger>}
            {canManage && <TabsTrigger value="sharing">{t('mgmtTabSharing')}</TabsTrigger>}
            {canManageLifecycle && <TabsTrigger value="danger">{t('mgmtTabDanger')}</TabsTrigger>}
          </TabsList>
        </div>
        {onEnterEvent && (
          <Button variant="secondary" size="sm" scene="crisp" className="activity-modal-enter-btn" onClick={onEnterEvent}>
            <ArrowRight size={13} aria-hidden="true" />{t('dirOpenEvent')}
          </Button>
        )}
      </DialogTabsBar>
      <DialogScrollBody hideScrollbar className="activity-modal-scroll">
        <TabsContent keepMounted value="overview" className="mt-0">
          <OverviewTab event={event} {...(onOpenPortalLinks ? { onOpenEvent: () => onOpenPortalLinks() } : {})} />
        </TabsContent>
        <TabsContent keepMounted value="basics" className="mt-0">
          {canManageLifecycle && (
            <ActivityBannerSection client={client} userId={userId} teamId={teamId} event={sectionEvent} bannerUrl={bannerUrl}
              disabled={disabled} onChanged={onBannerChanged ?? onUpdated} onBusy={notifyBusy} />
          )}
          <ActivityBasicStatusSection client={client} userId={userId} teamId={teamId}
            event={sectionEvent} disabled={disabled} onUpdated={onUpdated} onPartialUpdated={onBannerChanged} onBusy={notifyBusy} />
        </TabsContent>
        {canManage && (
          <TabsContent keepMounted value="schedule" className="mt-0">
            <ActivityScheduleSection client={client} userId={userId} teamId={teamId}
              event={sectionEvent} disabled={disabled} onUpdated={onUpdated} onBusy={notifyBusy} />
          </TabsContent>
        )}
        {canManage && (
          <TabsContent keepMounted value="sharing" className="mt-0">
            <ActivityPortalDefaultsSection client={client} userId={userId} teamId={teamId}
              event={sectionEvent} disabled={disabled} onBusy={notifyBusy}
              {...(onOpenPortalLinks ? { onOpenPortalLinks } : {})} />
          </TabsContent>
        )}
        {canManageLifecycle && (
          <TabsContent keepMounted value="danger" className="mt-0">
            <ActivityDangerSection client={client} userId={userId} teamId={teamId}
              event={sectionEvent} disabled={disabled}
              onUpdated={onUpdated} onDeleted={onDeleted} onBusy={notifyBusy} />
          </TabsContent>
        )}
      </DialogScrollBody>
    </Tabs>
  );
}

function ActivityHeadSummary({ event }: { event: TeamActivityEntry }) {
  const { t, locale } = useWorkspaceMessages();
  return (
    <div className="activity-modal-head-top">
      <span className="activity-pill" data-tone={activityStatusTone(event.status)}>
        {workspaceActivityStatusLabel(event.status, locale)}
      </span>
      <span className="activity-modal-head-meta">
        {event.days?.length ? t('mgmtDaysBadge', { count: event.days.length }) : t('commonUndated')}
        {event.priorityMode && ` · ${workspacePriorityModeLabel(event.priorityMode, locale)}`}
      </span>
    </div>
  );
}

export interface ActivityManagementPaneProps extends Omit<ActivityManagementTabsProps, 'onEnterEvent' | 'className'> {
  onEnterEvent?: (() => void) | undefined;
  enterLabel?: string;
}

export function ActivityManagementPane({ onEnterEvent, enterLabel, ...props }: ActivityManagementPaneProps) {
  const { t, locale } = useWorkspaceMessages();
  const { event, bannerUrl } = props;
  const resolvedEnterLabel = enterLabel ?? t('dirOpenEvent');
  return (
    <section className="activity-pane" aria-label={t('mgmtManageEventAria', { name: event.name })}>
      <header className="activity-pane-header">
        <EventBannerArt eventId={event.id} name={event.name} url={bannerUrl} crop={event.bannerCrop} size="hero" ratio="strip" className="activity-pane-banner" />
        <div className="activity-pane-head">
          <div className="activity-modal-head-text">
            <ActivityHeadSummary event={event} />
            <h2 className="activity-pane-title">{event.name}</h2>
            <p className="activity-modal-head-desc">{workspaceFormatRecordCountsSummary(event.recordCounts, locale)}</p>
          </div>
          {onEnterEvent && (
            <Button variant="primary" size="sm" scene="crisp" className="activity-pane-enter" onClick={onEnterEvent}>
              {resolvedEnterLabel}<ArrowRight size={13} aria-hidden="true" />
            </Button>
          )}
        </div>
      </header>
      <ActivityManagementTabs {...props} className="activity-pane-tabs" />
    </section>
  );
}

export function ActivityManagementModal({
  open, onOpenChange, client, userId, teamId, teamSlug, event, bannerUrl, disabled = false,
  onUpdated, onBannerChanged, onDeleted, onOpenEvent, onBusyChange,
}: ActivityManagementModalProps) {
  const { t, locale } = useWorkspaceMessages();
  const openEvent = event && onOpenEvent ? () => onOpenEvent(event.id) : undefined;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl" scene="crisp" scrollable fixedHeight showClose>
        {!event ? (
          <>
            <DialogCompactHeader>
              <DialogTitle>{t('mgmtSettingsDialogTitle')}</DialogTitle>
            </DialogCompactHeader>
            <DialogScrollBody hideScrollbar className="activity-modal-scroll">
              <p className="activity-panel-help">{t('mgmtSelectEventFirst')}</p>
            </DialogScrollBody>
          </>
        ) : (
          <>
            <DialogCompactHeader className="activity-modal-compact-header activity-manage-header">
              <div className="activity-modal-header">
                {bannerUrl
                  ? <EventBannerArt eventId={event.id} name={event.name} url={bannerUrl} crop={event.bannerCrop} size="mini" className="activity-modal-banner-thumb" />
                  : <div className="activity-modal-icon" aria-hidden="true"><CalendarDays size={18} /></div>}
                <div className="activity-modal-head-text">
                  <ActivityHeadSummary event={event} />
                  <DialogTitle className="activity-modal-head-title">{event.name}</DialogTitle>
                  <DialogDescription className="activity-modal-head-desc">
                    {workspaceFormatRecordCountsSummary(event.recordCounts, locale)}
                  </DialogDescription>
                </div>
              </div>
            </DialogCompactHeader>
            <ActivityManagementTabs key={event.id} client={client} userId={userId} teamId={teamId} teamSlug={teamSlug} event={event}
              bannerUrl={bannerUrl} disabled={disabled}
              onUpdated={onUpdated} onBannerChanged={onBannerChanged} onDeleted={onDeleted}
              onEnterEvent={openEvent} onOpenPortalLinks={openEvent} onBusyChange={onBusyChange} />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
