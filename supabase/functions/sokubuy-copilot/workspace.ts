/** Only rows in the caller-scoped summary can supply event identity or permissions. */
export type EventMeta = {
  id: string;
  teamId: string;
  name: string;
  searchKeywords: string;
  status: string;
  priorityMode?: 'three_tier' | 'five_tier' | 'off';
  canManage: boolean;
  preview: boolean;
  canJoinToWrite: boolean;
};

const isOpen = (event: EventMeta) => ['active', 'prepared', 'draft'].includes(event.status);
const normalizedName = (name: string) => name.normalize('NFKC').trim().toLowerCase();

export function readWorkspaceEvents(summary: Record<string, unknown>) {
  const events = new Map<string, EventMeta>();
  function addRows(rows: unknown, preview: boolean) {
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (!row || typeof row.id !== 'string' || typeof row.teamId !== 'string' || events.has(row.id)) continue;
      const mode = row.priorityMode;
      events.set(row.id, {
        id: row.id, teamId: row.teamId, preview,
        name: typeof row.name === 'string' ? row.name : '',
        searchKeywords: typeof row.searchKeywords === 'string' ? row.searchKeywords : '',
        status: typeof row.status === 'string' ? row.status : '',
        priorityMode: mode === 'three_tier' || mode === 'five_tier' || mode === 'off' ? mode : undefined,
        canManage: !preview && row.canManage === true,
        canJoinToWrite: preview && row.canJoin === true && (row.joinRole === 'lead' || row.joinRole === 'owner'),
      });
    }
  }
  addRows(summary.events, false);
  addRows(summary.previewEvents, true);
  return events;
}

export function resolveBillingEvent(
  events: ReadonlyMap<string, EventMeta>, teamId: string | null, activeId: string | null, previewId: string | null,
) {
  const selected = events.get(activeId ?? previewId ?? '');
  if ((activeId && previewId) || ((activeId || previewId) && !selected)
    || (selected && (selected.preview !== Boolean(previewId) || (teamId && selected.teamId !== teamId)))) {
    return { error: 'forbidden', message: 'The selected event is unavailable. Refresh the event directory.' } as const;
  }
  // A preview may only borrow the quota of another joined event in this exact team.
  const selectedTeam = teamId ?? selected?.teamId;
  const joined = [...events.values()].filter(ev => !ev.preview && (!selectedTeam || ev.teamId === selectedTeam));
  if (!selectedTeam && new Set(joined.map(ev => ev.teamId)).size > 1) {
    return { error: 'team_required', message: 'Select a team or event before using Copilot.' } as const;
  }
  const billing = selected && !selected.preview ? selected : joined.find(isOpen);
  if (!billing) {
    return {
      error: 'policy_disabled',
      message: 'Join an open event in this team before using Copilot.',
      ...(selected?.preview ? describeTarget(selected) : {}),
    } as const;
  }
  return { eventId: billing.id, teamId: billing.teamId, selected } as const;
}

function describeTarget(event: EventMeta | undefined) {
  return {
    teamId: event?.teamId ?? null,
    eventId: event && !event.preview ? event.id : null,
    previewEventId: event?.preview ? event.id : null,
    eventName: event?.name ?? null,
    canManageEvent: event?.canManage ?? false,
    targetEventAccess: !event ? 'unknown' : event.preview ? 'unjoined_team_event'
      : event.canManage ? 'writable' : 'readonly_member',
    ...(event?.canJoinToWrite ? { canJoinToWrite: true } : {}),
    ...(event?.priorityMode ? { priorityMode: event.priorityMode } : {}),
  };
}

export function resolveProposalTarget(
  proposal: Record<string, unknown>, events: ReadonlyMap<string, EventMeta>, selected: EventMeta | undefined,
) {
  const eventId = typeof proposal.eventId === 'string' ? proposal.eventId.trim() : '';
  const previewId = typeof proposal.previewEventId === 'string' ? proposal.previewEventId.trim() : '';
  const teamId = typeof proposal.teamId === 'string' ? proposal.teamId.trim() : '';
  const name = typeof proposal.eventName === 'string' ? normalizedName(proposal.eventName) : '';
  let event = events.get(eventId || previewId);
  if (!eventId && !previewId) {
    if (name) {
      const matches = [...events.values()].filter(ev => (!teamId || teamId === ev.teamId)
        && (normalizedName(ev.name) === name || normalizedName(ev.searchKeywords).split(/[\s,;、，；]+/u).includes(name)));
      if (matches.length === 1) event = matches[0];
    } else {
      event = selected;
    }
  }
  if ((teamId && event?.teamId !== teamId) || (previewId && (!event?.preview || previewId !== event.id))) {
    event = undefined;
  }
  return describeTarget(event);
}
