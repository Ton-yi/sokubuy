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
  publishedMapId?: string;
  onPublish: (eventId: string, mapId: string) => void;
};

export default function TeamVenueWorkspace({ client, userId, team, activity, activityDay, activityView, scope, disabled, onBusyChange, onVenueFormOpen, onMapOpen, onMapLock, mapWorkspace, onMapWorkspaceChange, publishedMapId, onPublish }: Props) {
  return <MapDraftWorkbench scope={scope} teamName={team.name}
    client={client} userId={userId} teamId={team.id} eventId={activity?.id} eventName={activity?.name} activityDayContext={activityDay}
    activityView={activityView} allowLocalVenue={false}
    workspaceOpen={mapWorkspace} onWorkspaceChange={onMapWorkspaceChange} entryDisabled={disabled}
    publishedMapId={publishedMapId} onOpenChange={onMapOpen} onEditLockChange={onMapLock} onPublish={onPublish}
    onManagementBusyChange={onBusyChange} onManagementDialogChange={onVenueFormOpen} />;
}
