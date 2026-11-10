import type { SupabaseClient } from '@supabase/supabase-js';
import type { EventRow, TeamRow } from '../lib/workspace-selection.ts';
import MapDraftWorkbench from './MapDraftWorkbench.tsx';

type Props = {
  client: SupabaseClient;
  userId: string;
  team: TeamRow;
  activity?: EventRow;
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

export default function TeamVenueWorkspace({ client, userId, team, activity, scope, disabled, onBusyChange, onVenueFormOpen, onMapOpen, onMapLock, mapWorkspace, onMapWorkspaceChange, publishedMapId, onPublish }: Props) {
  return <MapDraftWorkbench scope={scope} teamName={team.name}
    client={client} userId={userId} teamId={team.id} eventId={activity?.id} eventName={activity?.name} allowLocalVenue={false}
    workspaceOpen={mapWorkspace} onWorkspaceChange={onMapWorkspaceChange} entryDisabled={disabled}
    publishedMapId={publishedMapId} onOpenChange={onMapOpen} onEditLockChange={onMapLock} onPublish={onPublish}
    onManagementBusyChange={onBusyChange} onManagementDialogChange={onVenueFormOpen} />;
}
