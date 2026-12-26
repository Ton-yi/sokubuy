export type CopilotNavRoute =
  | 'directory' | 'event_overview' | 'tasks' | 'reconciliation'
  | 'maps' | 'portal' | 'members' | 'settings' | 'field';

export type CopilotNavAction = {
  label: string;
  route: CopilotNavRoute;
  teamId?: string;
  eventId?: string;
};

export type FieldCopilotNavigationTarget =
  | { kind: 'stay_in_field' }
  | { kind: 'directory' }
  | { kind: 'task_management'; teamId: string; eventId: string; tab: 'tasks' | 'reconciliation' }
  | { kind: 'workspace_handoff'; teamId?: string; eventId?: string; action: CopilotNavAction };

export function resolveFieldCopilotNavigation(
  action: CopilotNavAction,
  current: { teamId: string; eventId: string },
): FieldCopilotNavigationTarget {
  const targetEventId = action.eventId || current.eventId;
  const sameEvent = targetEventId === current.eventId;
  const targetTeamId = sameEvent ? current.teamId : action.teamId;
  if (action.route === 'field' && sameEvent) return { kind: 'stay_in_field' };
  if (action.route === 'directory') return { kind: 'directory' };
  if ((action.route === 'tasks' || action.route === 'reconciliation') && targetTeamId && targetEventId) {
    return { kind: 'task_management', teamId: targetTeamId, eventId: targetEventId, tab: action.route };
  }
  return {
    kind: 'workspace_handoff',
    ...(targetTeamId && targetEventId ? { teamId: targetTeamId, eventId: targetEventId } : {}),
    action,
  };
}

/** A shortcut can outlive a role change. Keep its scope, and let the current workspace authorize it. */
export function workspaceCopilotHandoff(
  action: CopilotNavAction,
  target: Extract<FieldCopilotNavigationTarget, { kind: 'task_management' | 'workspace_handoff' }>,
): CopilotNavAction {
  return target.teamId && target.eventId ? { ...action, teamId: target.teamId, eventId: target.eventId } : action;
}

export function pendingCopilotDecision(
  action: CopilotNavAction & { userId: string },
  context: { userId?: string; selectedEventId?: string; mapsStatus?: 'loading' | 'ready' | 'error'; blocked: boolean },
) {
  if (action.userId !== context.userId) return 'discard';
  if (context.blocked) return 'wait';
  if (action.route === 'field' && action.eventId && action.eventId === context.selectedEventId
    && (!context.mapsStatus || context.mapsStatus === 'loading')) return 'wait';
  return 'navigate';
}

type EventScope = { teamId: string; eventId: string };
type TaskDestination = EventScope & { kind: 'task_management'; tab: 'tasks' | 'reconciliation' };
export type WorkspaceCopilotDestination =
  | { kind: 'directory' }
  | { kind: 'unavailable' }
  | TaskDestination
  | (EventScope & { kind: 'field' })
  | (EventScope & { kind: 'section'; section: 'overview' | 'maps' | 'portal' | 'members' | 'schedule' | 'import' });

export function navigateWorkspaceCopilot(
  action: CopilotNavAction,
  context: {
    events: readonly { id: string; teamId: string; canManage: boolean }[];
    selectedEventId?: string;
    taskManagement?: EventScope & { tab?: string };
    leaveGuard?: ((label: string, proceed: () => void) => void) | null;
  },
  navigate: (target: WorkspaceCopilotDestination) => void,
) {
  const go = (target: WorkspaceCopilotDestination) => {
    if (context.leaveGuard) context.leaveGuard(action.label, () => navigate(target));
    else navigate(target);
  };
  if (action.route === 'directory') return go({ kind: 'directory' });
  const event = context.events.find(row => row.id === (action.eventId ?? context.selectedEventId));
  if (!event || (action.teamId && action.teamId !== event.teamId)) {
    if (!action.eventId && !context.selectedEventId) return go({ kind: 'directory' });
    return navigate({ kind: 'unavailable' });
  }
  const scope = { eventId: event.id, teamId: event.teamId };
  if (action.route === 'field') return go({ kind: 'field', ...scope });
  if (action.route === 'tasks' || action.route === 'reconciliation') {
    if (!event.canManage) {
      return go({ kind: 'section', ...scope, section: action.route === 'tasks' ? 'import' : 'overview' });
    }
    const current = context.taskManagement;
    if (current?.eventId === event.id && (current.tab ?? 'tasks') === action.route) return;
    return go({ kind: 'task_management', ...scope, tab: action.route });
  }
  const section = {
    event_overview: 'overview', maps: 'maps', portal: event.canManage ? 'portal' : 'overview',
    members: 'members', settings: 'schedule',
  } as const;
  go({ kind: 'section', ...scope, section: section[action.route] });
}
