import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { RehearsalFieldSandbox } from '../lib/rehearsal-field-client.ts';

function subscribeRehearsalMaps(sandbox: RehearsalFieldSandbox, refresh: () => void) {
  const channel = sandbox.client.channel('rehearsal-map-display')
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'event_maps' }, refresh).subscribe();
  window.addEventListener('storage', refresh);
  return () => {
    void sandbox.client.removeChannel(channel);
    window.removeEventListener('storage', refresh);
  };
}

export function useRehearsalMaps(sandbox: RehearsalFieldSandbox) {
  const subscribe = useCallback((refresh: () => void) => subscribeRehearsalMaps(sandbox, refresh), [sandbox]);
  const readSignature = () => sandbox.maps
    .map(map => `${map.id}:${map.template_version_id ?? ''}:${map.venue_sort_order ?? ''}:${map.hall_sort_order ?? ''}`)
    .join(',');
  const signature = useSyncExternalStore(subscribe, readSignature, readSignature);
  return useMemo(() => [...sandbox.maps], [sandbox, signature]);
}

export function useRehearsalActivity(sandbox: RehearsalFieldSandbox, mapId: string) {
  const subscribe = useCallback((refresh: () => void) => subscribeRehearsalMaps(sandbox, refresh), [sandbox]);
  const readVersion = () => sandbox.maps.find(map => map.id === mapId)?.template_version_id;
  const version = useSyncExternalStore(subscribe, readVersion, readVersion);
  return useMemo(() => sandbox.getActivity(mapId), [sandbox, mapId, version]);
}
