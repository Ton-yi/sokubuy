import type { SupabaseClient } from '@supabase/supabase-js';
import type { EventRow, TeamRow } from '../lib/workspace-selection.ts';
import type { ActivityDayContext } from './ActivityCalendar.tsx';
import MapDraftWorkbench from './MapDraftWorkbench.tsx';

type Props = {
  client: SupabaseClient;
  userId: string;
  team: TeamRow;
  activity?: EventRow;
  activityDay?: ActivityDayContext;
  activityView?: boolean;
  scope: string;
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
  onVenueFormOpen: (open: boolean) => void;
  onMapOpen: (open: boolean) => void;
  onMapLock: (locked: boolean) => void;
  mapWorkspace: boolean;
  onMapWorkspaceChange: (open: boolean) => void;
  appliedMapId?: string;
  onMapApplied: (eventId: string, mapId: string) => void;
  hasCompletedHistory?: boolean;
  onOpenTasks?: () => void;
  onOpenMembers?: () => void;
};

export default function TeamVenueWorkspace({ client, userId, team, activity, activityDay, activityView, scope, disabled, onBusyChange, onVenueFormOpen, onMapOpen, onMapLock, mapWorkspace, onMapWorkspaceChange, appliedMapId, onMapApplied, hasCompletedHistory, onOpenTasks, onOpenMembers }: Props) {
  const canPublishToMarketplace = (team.role === 'owner' || team.role === 'admin') && team.membershipKind !== 'event_guest';
  return <MapDraftWorkbench scope={scope} teamName={team.name}
    client={client} userId={userId} teamId={team.id} eventId={activity?.id} eventName={activity?.name} activityDayContext={activityDay}
    activityView={activityView} mapBoothHyphenated={activity?.mapBoothHyphenated} allowLocalVenue={false}
    canPublishToMarketplace={canPublishToMarketplace} hasCompletedHistory={hasCompletedHistory}
    onOpenTasks={onOpenTasks} onOpenMembers={onOpenMembers}
    workspaceOpen={mapWorkspace} onWorkspaceChange={onMapWorkspaceChange} entryDisabled={disabled}
    appliedMapId={appliedMapId} onOpenChange={onMapOpen} onEditLockChange={onMapLock} onMapApplied={onMapApplied}
    onManagementBusyChange={onBusyChange} onManagementDialogChange={onVenueFormOpen} />;
}
