import { useCallback, useContext, useSyncExternalStore } from 'react';
import { getFieldSnapshotPriorityDisplay, subscribeFieldSnapshotPriorityDisplay } from '../lib/field-operations.ts';
import { BoothCodeDisplayContext } from './BoothCodeDisplay.ts';

// Field chat and the activity log can mount outside the task workspace.
export function useFieldBoothHyphenation(teamId: string, eventId: string, override?: boolean) {
  const inherited = useContext(BoothCodeDisplayContext);
  const subscribe = useCallback((notify: () => void) =>
    subscribeFieldSnapshotPriorityDisplay(teamId, eventId, notify), [teamId, eventId]);
  const read = () => getFieldSnapshotPriorityDisplay(teamId, eventId)?.mapBoothHyphenated;
  const live = useSyncExternalStore(subscribe, read, read);
  return override ?? inherited ?? live ?? false;
}
