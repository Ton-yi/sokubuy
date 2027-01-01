import { isValidDeferralListId } from './event-preferences.ts';
import { eventFieldHash, eventFieldLocation, type EventMapLocation } from './event-maps.ts';
import type { FieldDeferralKind } from './field-deferrals.ts';

export type FieldReminderLocation = EventMapLocation & { deferralKind?: FieldDeferralKind };

export function parseFieldReminderLocation(hash: string): FieldReminderLocation | null {
  const query = hash.indexOf('?');
  if (query < 0) return eventFieldLocation(hash);
  const params = new URLSearchParams(hash.slice(query + 1));
  if (!params.has('deferralKind')) return eventFieldLocation(hash);
  const slots = params.getAll('deferralKind');
  if (slots.length !== 1 || !isValidDeferralListId(slots[0])) return null;
  params.delete('deferralKind');
  const location = eventFieldLocation(hash.slice(0, query) + '?' + params.toString());
  return location?.view === 'deferred' ? { ...location, deferralKind: slots[0] } : null;
}

export function formatFieldReminderLocation(location: FieldReminderLocation): string {
  const hash = eventFieldHash(location);
  return location.view === 'deferred' && isValidDeferralListId(location.deferralKind) && location.deferralKind !== 'general'
    ? hash + '&deferralKind=' + location.deferralKind : hash;
}
