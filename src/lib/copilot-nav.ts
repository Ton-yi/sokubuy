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
