import { ClipboardList, MessageCircle, RefreshCw } from 'lucide-react';
import { activityStatusLabel, activityStatusTone } from '../../lib/activity-lifecycle.ts';
import { eventRoleLabels, type EventRow, type TeamRow, type WorkspaceSelection } from '../../lib/workspace-selection.ts';
import { Button } from '../../ui/index.ts';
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
  return <>
    <header className="environment-management-heading">
      <div><span className="eyebrow">MAPS & TEMPLATES</span><h1>地图与模板</h1><p>团队共享会场和模板，活动使用独立地图草稿。</p></div>
      <a href="#environment" className="text-button" aria-disabled={busy || undefined} onClick={event => { if (busy) event.preventDefault(); }}>账号与环境</a>
    </header>
    <section className="environment-management-workspace" aria-label="地图管理工作区">
      {loading ? <p className="environment-loading" role="status">正在读取团队与活动…</p> : <>
        <div className="environment-workspace-picker environment-management-picker">
          <label>团队<select aria-label="选择团队" value={selectedTeamId ?? ''} disabled={busy || Boolean(readError)} onChange={event => onChooseWorkspace(event.target.value ? { teamId: event.target.value, eventId: null } : null)}>
            <option value="">选择团队</option>{teams.map(team => <option key={team.id} value={team.id}>{team.name} · {workspaceTeamLabel(team)}</option>)}
          </select></label>
          <label>活动<select aria-label="选择活动" value={selectedEvent?.id ?? ''} disabled={busy || !selectedTeam || Boolean(readError)} onChange={event => selectedTeam && onChooseWorkspace({ teamId: selectedTeam.id, eventId: event.target.value || null })}>
            <option value="">{selectedTeam ? selectedEvents.length ? '选择活动（可选）' : '这个团队暂无可访问的活动' : '先选择团队'}</option>
            {selectedEvents.map(activity => <option key={activity.id} value={activity.id}>{activity.name} · {activityStatusLabel(activity.status)}</option>)}
          </select></label>
          <button type="button" className="text-button environment-management-refresh" disabled={busy} onClick={onRefresh}><RefreshCw size={14} />刷新团队与活动</button>
        </div>
        {mapDraftLocked && <p className="environment-message" role="status">完成当前地图编辑并保存草稿后，可切换团队、活动或页面。</p>}
        {!selectedTeam && !readError && <p className="environment-local-note" role="status">{teams.length ? '请先选择一个团队。需要建立团队时，请前往账号与环境。' : '当前账号暂无团队，请前往账号与环境创建团队或接受活动邀请。'}</p>}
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
  return (
    <header className="environment-activity-heading panel">
      <div>
        <p>{teamName}</p>
        <h1>{event.name}</h1>
        <div className="ws-activity-badges">
          <span className="workspace-directory-status" data-status={event.status}
            data-tone={activityStatusTone(event.status)}>
            {event.status === 'active' && <i className="workspace-directory-status-dot" aria-hidden="true" />}
            {activityStatusLabel(event.status)}
          </span>
          {event.role && <span className="workspace-directory-role">{eventRoleLabels[event.role]}</span>}
        </div>
      </div>
      {(canManage || onOpenChatRooms) && (
        <div className="flex flex-wrap items-center gap-2">
          {canManage && <Button variant="tonal" size="sm" scene="crisp" disabled={busy}
            onClick={onOpenTasks}>
            <ClipboardList size={15} aria-hidden="true" />任务管理
          </Button>}
          {onOpenChatRooms && <Button variant="secondary" size="sm" scene="crisp" disabled={busy}
            onClick={onOpenChatRooms}>
            <MessageCircle size={15} aria-hidden="true" />聊天室
          </Button>}
        </div>
      )}
    </header>
  );
}
