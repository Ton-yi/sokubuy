import type { SupabaseClient } from '@supabase/supabase-js';
import type { CopilotProposal } from './ai-copilot.ts';
import { priorityForMode } from './copilot-replies.ts';
import { joinDirectoryActivity, loadTeamActivityDirectory } from './workspace-directory.ts';
import { isEventManager, loadAuthorizedWorkspace } from './workspace-selection.ts';

// Called only by the explicit join-and-save button, never as a side effect of a batch.
export async function joinCopilotTarget(client: SupabaseClient, userId: string, draft: CopilotProposal): Promise<CopilotProposal> {
  const { teamId, previewEventId: eventId } = draft;
  if (draft.eventId || !eventId || !teamId || !draft.canJoinToWrite || draft.targetEventAccess !== 'unjoined_team_event') {
    throw new Error('NO_PERMISSION');
  }
  const signal = AbortSignal.timeout(30_000);
  const directory = await loadTeamActivityDirectory(client, userId, teamId, signal);
  const entry = directory.events.find(item => item.id === eventId);
  if (!entry) throw new Error('NO_PERMISSION');
  if (!entry.canEnter || !entry.canManage) {
    if (!entry.canJoin || !isEventManager(entry.joinRole)) throw new Error('NO_PERMISSION');
    await joinDirectoryActivity(client, userId, teamId, eventId, signal);
  }
  const fresh = await loadAuthorizedWorkspace(client, userId, signal);
  const event = fresh.events.find(row => row.id === eventId && row.team_id === teamId);
  if (!event || !isEventManager(event.role)) throw new Error('NO_PERMISSION');
  return {
    ...draft, eventId, eventName: event.name, previewEventId: null, canJoinToWrite: false,
    targetEventAccess: 'writable', canManageEvent: true, priorityMode: event.priorityMode,
    priority: priorityForMode(draft.priority, event.priorityMode),
  };
}
