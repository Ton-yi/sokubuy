import { useCallback, useState } from 'react';
import type { ActivityCalendarSummary } from '../ActivityCalendar.tsx';

/**
 * Keeps the activity calendar, the task management day filter and the top bar day switcher on
 * the same activity day. All values are keyed by event so switching activities never leaks a day.
 */
export function useEventDaySync(accessEventId: string | undefined) {
  const [daySelectionByEvent, setDaySelectionByEvent] = useState<Record<string, string>>({});
  const [calendarSync, setCalendarSync] = useState<{ eventId: string; summary: ActivityCalendarSummary } | null>(null);
  const [taskManagementDays, setTaskManagementDays] = useState<{ eventId: string; days: readonly string[] } | null>(null);

  const handleCalendarSync = useCallback(
    (summary: ActivityCalendarSummary | null) => {
      if (!accessEventId || !summary) {
        setCalendarSync(null);
        return;
      }
      setCalendarSync({ eventId: accessEventId, summary });
    },
    [accessEventId],
  );

  const setDaySelectionForEvent = useCallback((eventId: string, date: string) => {
    if (!eventId) return;
    setDaySelectionByEvent(previous => (previous[eventId] === date ? previous : { ...previous, [eventId]: date }));
  }, []);

  const handleSelectEventDay = useCallback(
    (date: string) => {
      if (!accessEventId) return;
      setDaySelectionForEvent(accessEventId, date);
    },
    [accessEventId, setDaySelectionForEvent],
  );

  const handleTaskDaysLoaded = useCallback(
    (days: readonly string[]) => {
      if (!accessEventId) return;
      setTaskManagementDays(previous =>
        previous?.eventId === accessEventId && previous.days.join(',') === days.join(',')
          ? previous
          : { eventId: accessEventId, days },
      );
    },
    [accessEventId],
  );

  return { daySelectionByEvent, calendarSync, taskManagementDays, handleCalendarSync, handleSelectEventDay, setDaySelectionForEvent, handleTaskDaysLoaded };
}
