import { useCallback, useMemo, useState } from 'react';
import type { EventPriorityMode } from '../../domain/priority.ts';
import { defaultActivityInitialPortalDefaults, type ActivityInitialPortalDefaults } from '../../lib/activity-lifecycle.ts';
import { emptyActivityLocations } from '../../lib/activity-locations.ts';
import { hasActivityCreateDraft } from '../../lib/activity-create-wizard.ts';
import type { DayHours } from '../../lib/event-calendar.ts';
import type { DualAspectBannerCrop } from '../../lib/dual-aspect-crop.ts';
import type { InitialEventStatus } from '../../lib/event-attempt.ts';

/** Unsubmitted fields of the "新建活动" wizard owned by the team workspace. */
export function useActivityCreateDraft() {
  const [newEventInitialStatus, setNewEventInitialStatus] = useState<InitialEventStatus>('draft');
  const [newEventPriorityMode, setNewEventPriorityMode] = useState<EventPriorityMode>('three_tier');
  const [newEventPortalDefaults, setNewEventPortalDefaults] = useState<ActivityInitialPortalDefaults>(defaultActivityInitialPortalDefaults);
  const [newEventBannerFile, setNewEventBannerFile] = useState<File | null>(null);
  const [newEventBannerCrop, setNewEventBannerCrop] = useState<DualAspectBannerCrop | null>(null);
  const [eventName, setEventName] = useState('');
  const [eventSearchKeywords, setEventSearchKeywords] = useState('');
  const [eventSlug, setEventSlug] = useState('');
  const [eventOfficialUrl, setEventOfficialUrl] = useState('');
  const [eventPassphrase, setEventPassphrase] = useState('');
  const [eventDayPassphrases, setEventDayPassphrases] = useState<Record<string, string>>({});
  const [eventDates, setEventDates] = useState<string[]>(['']);
  const [eventHours, setEventHours] = useState<(DayHours | undefined)[]>([]);
  const [eventLocations, setEventLocations] = useState(emptyActivityLocations);
  const [eventMemberIds, setEventMemberIds] = useState<string[]>([]);

  const hasCreateDraft = useMemo(() => (
    Boolean(eventSlug.trim())
    || eventDates.some(day => Boolean(day && eventDayPassphrases[day]?.trim()))
    || hasActivityCreateDraft({
      eventName,
      searchKeywords: eventSearchKeywords,
      officialUrl: eventOfficialUrl,
      bannerFile: newEventBannerFile,
      initialStatus: newEventInitialStatus,
      dates: eventDates,
      hours: eventHours,
      locations: eventLocations,
      priorityMode: newEventPriorityMode,
      portalDefaults: newEventPortalDefaults,
      passphrase: eventPassphrase,
      memberIds: eventMemberIds,
    })
  ), [
    eventName, eventSearchKeywords, eventSlug, eventOfficialUrl, newEventBannerFile, newEventInitialStatus, eventDates, eventHours,
    eventLocations, newEventPriorityMode, newEventPortalDefaults, eventPassphrase, eventDayPassphrases, eventMemberIds,
  ]);

  /** Restores every draft field except the selected members (callers clear those explicitly where needed). */
  const clearDraftFields = useCallback(() => {
    setEventName('');
    setEventSearchKeywords('');
    setEventSlug('');
    setEventOfficialUrl('');
    setEventPassphrase('');
    setEventDayPassphrases({});
    setNewEventInitialStatus('draft');
    setNewEventPriorityMode('three_tier');
    setNewEventPortalDefaults(defaultActivityInitialPortalDefaults());
    setNewEventBannerFile(null);
    setNewEventBannerCrop(null);
    setEventDates(['']);
    setEventHours([]);
    setEventLocations(emptyActivityLocations());
  }, []);

  return {
    newEventInitialStatus, setNewEventInitialStatus, newEventPriorityMode, setNewEventPriorityMode,
    newEventPortalDefaults, setNewEventPortalDefaults, newEventBannerFile, setNewEventBannerFile,
    newEventBannerCrop, setNewEventBannerCrop,
    eventName, setEventName, eventSearchKeywords, setEventSearchKeywords, eventSlug, setEventSlug, eventOfficialUrl, setEventOfficialUrl,
    eventPassphrase, setEventPassphrase, eventDayPassphrases, setEventDayPassphrases, eventDates, setEventDates,
    eventHours, setEventHours, eventLocations, setEventLocations, eventMemberIds, setEventMemberIds,
    hasCreateDraft, clearDraftFields,
  };
}
