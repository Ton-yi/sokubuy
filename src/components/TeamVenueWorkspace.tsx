import { useCallback, useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createVenue, loadVenues, loadVenueHistory, type Venue, type VenueInput } from '../lib/venues.ts';
import type { EventRow, TeamRow } from '../lib/workspace-selection.ts';
import MapDraftWorkbench from './MapDraftWorkbench.tsx';
import VenueManagement from './VenueManagement.tsx';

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
  const [venues, setVenues] = useState<Venue[]>();
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);
  const canCreate = team.role === 'owner' || team.role === 'admin';

  useEffect(() => {
    const request = new AbortController();
    setLoadError('');
    void loadVenues(client, team.id, request.signal).then(rows => {
      if (!request.signal.aborted) setVenues(rows);
    }).catch(() => {
      if (!request.signal.aborted) setLoadError('会场清单暂时无法读取，请重试。');
    });
    return () => request.abort();
  }, [client, team.id, reload]);

  async function addVenue(input: VenueInput) {
    const venue = await createVenue(client, team.id, input);
    setVenues(rows => [venue, ...(rows ?? []).filter(row => row.id !== venue.id)]);
    return venue;
  }

  const history = useCallback((id: string, signal: AbortSignal) => loadVenueHistory(client, team.id, id, signal), [client, team.id]);

  return <>
    <VenueManagement teamName={team.name} canCreate={canCreate} venues={venues} loadError={loadError} disabled={disabled}
      onRetry={() => setReload(value => value + 1)} onCreate={addVenue} loadHistory={history} historyRevision={publishedMapId}
      onBusyChange={onBusyChange} onOpenChange={onVenueFormOpen} />
    {(canCreate || activity?.role === 'lead') && <MapDraftWorkbench key={activity?.id ?? 'templates'} scope={scope}
      client={client} userId={userId} teamId={team.id} eventId={activity?.id} eventName={activity?.name} venues={venues} allowLocalVenue={!canCreate}
      workspaceOpen={mapWorkspace} onWorkspaceChange={onMapWorkspaceChange} entryDisabled={disabled}
      onOpenChange={onMapOpen} onEditLockChange={onMapLock} onPublish={onPublish} />}
  </>;
}
