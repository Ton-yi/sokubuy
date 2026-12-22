import { ClipboardList, MessageCircle, RefreshCw } from 'lucide-react';
import { activityStatusTone } from '../../lib/activity-lifecycle.ts';
import type { EventRow, TeamRow, WorkspaceSelection } from '../../lib/workspace-selection.ts';
import { Button } from '../../ui/index.ts';
import { useWorkspaceMessages, workspaceActivityStatusLabel, workspaceEventRoleLabel } from '../../i18n/workspace.ts';
import { workspaceTeamLabel } from './environment-helpers.ts';

/** `#maps` management-only entry: heading plus the team / activity picker for the cross-activity map tools. */
export function ManagementWorkspaceHeader({
  busy, loading, teams, selectedTeamId, selectedTeam, selectedEvent, selectedEvents, readError, error, message, selectionMessage,
  mapDraftLocked, onChooseWorkspace, onRefresh,
}: {
  busy: boolean;
  loading: boolean;
  teams: readonly TeamRow[];
  selectedTeamId: string | undefined;
  selectedTeam: TeamRow | undefined;
  selectedEvent: EventRow | undefined;
  selectedEvents: readonly EventRow[];
  readError: string;
  error: string;
  message: string;
  selectionMessage: string;
  mapDraftLocked: boolean;
  onChooseWorkspace: (value: WorkspaceSelection | null) => void;
  onRefresh: () => void;
}) {
  const { locale, t } = useWorkspaceMessages();
  return <>
    <header className="environment-management-heading">
      <div><span className="eyebrow">MAPS & TEMPLATES</span><h1>{t('shellTitleMapTemplates')}</h1><p>{t('headingsMapsSubtitle')}</p></div>
      <a href="#environment" className="text-button" aria-disabled={busy || undefined} onClick={event => { if (busy) event.preventDefault(); }}>{t('headingsAccountAndEnv')}</a>
    </header>
    <section className="environment-management-workspace" aria-label={t('headingsMapWorkspaceAria')}>
      {loading ? <p className="environment-loading" role="status">{t('headingsLoadingTeamsAndEvents')}</p> : <>
        <div className="environment-workspace-picker environment-management-picker">
          <label>{t('shellScopeTeam')}<select aria-label={t('headingsSelectTeamAria')} value={selectedTeamId ?? ''} disabled={busy || Boolean(readError)} onChange={event => onChooseWorkspace(event.target.value ? { teamId: event.target.value, eventId: null } : null)}>
            <option value="">{t('shellTitleSelectTeam')}</option>{teams.map(team => <option key={team.id} value={team.id}>{team.name} · {workspaceTeamLabel(team, locale)}</option>)}
          </select></label>
          <label>{t('shellScopeEvent')}<select aria-label={t('headingsSelectEventAria')} value={selectedEvent?.id ?? ''} disabled={busy || !selectedTeam || Boolean(readError)} onChange={event => selectedTeam && onChooseWorkspace({ teamId: selectedTeam.id, eventId: event.target.value || null })}>
            <option value="">{selectedTeam ? selectedEvents.length ? t('headingsSelectEventOptional') : t('headingsTeamNoAccessibleEvents') : t('headingsSelectTeamFirst')}</option>
            {selectedEvents.map(activity => <option key={activity.id} value={activity.id}>{activity.name} · {workspaceActivityStatusLabel(activity.status, locale)}</option>)}
          </select></label>
          <button type="button" className="text-button environment-management-refresh" disabled={busy} onClick={onRefresh}><RefreshCw size={14} />{t('headingsRefreshTeamsAndEvents')}</button>
        </div>
        {mapDraftLocked && <p className="environment-message" role="status">{t('headingsMapDraftLocked')}</p>}
        {!selectedTeam && !readError && <p className="environment-local-note" role="status">{teams.length ? t('headingsPickTeamHint') : t('headingsNoTeamHint')}</p>}
      </>}
      {readError && <p className="environment-error" role="alert">{readError}</p>}
      {error && <p className="environment-error" role="alert">{error}</p>}
      {message && <p className="environment-message" role="status">{message}</p>}
      {selectionMessage && <p className="environment-message" role="status">{selectionMessage}</p>}
    </section>
  </>;
}

/** Heading card of an opened activity (team name, title, status and role badges, task & chat room shortcuts). */
export function ActivityWorkspaceHeading({ teamName, event, canManage, busy, onOpenTasks, onOpenChatRooms }: {
  teamName: string;
  event: EventRow;
  canManage: boolean;
  busy: boolean;
  onOpenTasks: () => void;
  onOpenChatRooms?: () => void;
}) {
  const { locale, t } = useWorkspaceMessages();
  return (
    <header className="environment-activity-heading panel">
      <div>
        <p>{teamName}</p>
        <h1>{event.name}</h1>
        <div className="ws-activity-badges">
          <span className="workspace-directory-status" data-status={event.status}
            data-tone={activityStatusTone(event.status)}>
            {event.status === 'active' && <i className="workspace-directory-status-dot" aria-hidden="true" />}
            {workspaceActivityStatusLabel(event.status, locale)}
          </span>
          {event.role && <span className="workspace-directory-role">{workspaceEventRoleLabel(event.role, locale)}</span>}
        </div>
      </div>
      {(canManage || onOpenChatRooms) && (
        <div className="flex flex-wrap items-center gap-2">
          {canManage && <Button variant="tonal" size="sm" scene="crisp" disabled={busy}
            onClick={onOpenTasks}>
            <ClipboardList size={15} aria-hidden="true" />{locale === 'zh-CN' ? '任务管理' : t('shellNavTasks')}
          </Button>}
          {onOpenChatRooms && <Button variant="secondary" size="sm" scene="crisp" disabled={busy}
            onClick={onOpenChatRooms}>
            <MessageCircle size={15} aria-hidden="true" />{locale === 'zh-CN' ? '聊天室' : t('shellNavChat')}
          </Button>}
        </div>
      )}
    </header>
  );
}
