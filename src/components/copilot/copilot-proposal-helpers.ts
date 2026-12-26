import type { CopilotProposal } from '../../lib/ai-copilot.ts';
import type { CopilotGuidanceTarget, CopilotPreviewEventInfo } from './CopilotJoinGuidance.tsx';
import type { CopilotEventOption } from './CopilotProposalCard.tsx';

export type GroupedProposalEvents = {
  all: CopilotEventOption[];
  manageable: CopilotEventOption[];
  runner: CopilotEventOption[];
  unjoined: CopilotEventOption[];
};

/** Combine authorized events, active preview event, and proposal fallback into 3 explicit access tiers. */
export function buildProposalEventGroups(
  proposal: CopilotProposal,
  events: readonly CopilotEventOption[],
  previewEvent: CopilotPreviewEventInfo | null,
): GroupedProposalEvents {
  const all: CopilotEventOption[] = [...events];
  if (previewEvent && !all.some(item => item.id === previewEvent.eventId)) {
    all.push({
      id: previewEvent.eventId,
      teamId: previewEvent.teamId,
      name: previewEvent.name,
      canManage: false,
      joined: false,
      canJoinDirectly: previewEvent.canJoinDirectly,
      teamSlug: previewEvent.teamSlug,
      eventSlug: previewEvent.eventSlug,
    });
  }
  const proposalTargetId = proposal.eventId ?? proposal.previewEventId ?? null;
  if (proposalTargetId && proposal.teamId && !all.some(item => item.id === proposalTargetId)) {
    const isUnjoined = Boolean(proposal.previewEventId && !proposal.eventId)
      || proposal.targetEventAccess === 'unjoined_team_event'
      || proposal.eventAccessStatus === 'unjoined_joinable'
      || proposal.eventAccessStatus === 'unjoined_passphrase';
    all.unshift({
      id: proposalTargetId,
      teamId: proposal.teamId,
      name: proposal.eventName ?? proposalTargetId,
      canManage: proposal.targetEventAccess === 'readonly_member' ? false : proposal.canManageEvent,
      priorityMode: proposal.priorityMode,
      joined: !isUnjoined,
      canJoinDirectly: proposal.canJoinToWrite ?? proposal.canJoinDirectly ?? proposal.eventAccessStatus === 'unjoined_joinable',
    });
  }
  return {
    all,
    manageable: all.filter(item => item.joined !== false && item.canManage !== false),
    runner: all.filter(item => item.joined !== false && item.canManage === false),
    unjoined: all.filter(item => item.joined === false),
  };
}

/** Decide whether a contextual join or role-restriction guidance card should appear above the form. */
export function resolveProposalGuidanceTarget(
  draft: CopilotProposal,
  selectedOption: CopilotEventOption | undefined,
  previewEvent: CopilotPreviewEventInfo | null,
  events: readonly CopilotEventOption[],
  justJoinedName: string | null,
): CopilotGuidanceTarget | null {
  if (justJoinedName && selectedOption && selectedOption.joined !== false && selectedOption.canManage !== false) {
    return { kind: 'joined_ready', name: justJoinedName };
  }
  if (selectedOption && selectedOption.joined !== false && selectedOption.canManage === false) {
    return { kind: 'runner_only', teamId: selectedOption.teamId, eventId: selectedOption.id, name: selectedOption.name };
  }
  if (!selectedOption && (draft.eventAccessStatus === 'runner_only' || draft.targetEventAccess === 'readonly_member') && draft.teamId && draft.eventId) {
    return { kind: 'runner_only', teamId: draft.teamId, eventId: draft.eventId, name: draft.eventName ?? draft.eventId };
  }
  if (selectedOption && selectedOption.joined === false) {
    const direct = selectedOption.canJoinDirectly
      ?? (draft.canJoinToWrite === true || draft.eventAccessStatus === 'unjoined_joinable' || draft.canJoinDirectly === true);
    return {
      kind: direct ? 'join_direct' : 'join_passphrase',
      teamId: selectedOption.teamId,
      eventId: selectedOption.id,
      name: selectedOption.name,
      teamSlug: selectedOption.teamSlug,
      eventSlug: selectedOption.eventSlug,
    };
  }
  if (!draft.eventId && draft.previewEventId && draft.teamId) {
    const direct = draft.canJoinToWrite === true || draft.canJoinDirectly === true || previewEvent?.canJoinDirectly === true;
    return {
      kind: direct ? 'join_direct' : 'join_passphrase',
      teamId: draft.teamId,
      eventId: draft.previewEventId,
      name: draft.eventName ?? previewEvent?.name ?? draft.previewEventId,
      teamSlug: previewEvent?.teamSlug,
      eventSlug: previewEvent?.eventSlug,
    };
  }
  if (!draft.eventId && previewEvent && !events.some(item => item.id === previewEvent.eventId)) {
    return {
      kind: previewEvent.canJoinDirectly ? 'join_direct' : 'join_passphrase',
      teamId: previewEvent.teamId,
      eventId: previewEvent.eventId,
      name: previewEvent.name,
      teamSlug: previewEvent.teamSlug,
      eventSlug: previewEvent.eventSlug,
    };
  }
  return null;
}
