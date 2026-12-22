import { useEffect, useState } from 'react';
import { loadTaskEntryBoothMeta, type CrossDayBoothCandidate, type TaskEntryBoothMeta } from '../lib/task-entry.ts';
import type { TaskManagementScope } from '../lib/task-management.ts';
import { useTasksMessages } from '../i18n/tasks.ts';
import './cross-day-booth.css';

export type CrossDayContext = {
  scope: Partial<TaskManagementScope> | undefined;
  halls?: readonly { id: string; day: string | null; canAdd?: boolean; mapId?: string | null }[];
  lockedDays?: readonly (string | null)[];
  ensureDay?: (day: string | null) => void;
  lockedTarget?: CrossDayTarget;
};
type CrossDayTarget = { day?: string | null; hallId?: string | null; boothId?: string | null; partnerCode?: string; joined?: boolean };

export function useCrossDayBooths(context?: CrossDayContext, target?: CrossDayTarget) {
  const { teamId, eventId, userId, client } = context?.scope ?? {};
  const { day, hallId, boothId, partnerCode, joined } = target ?? {};
  const other = context?.halls?.filter(h => h.id === hallId && h.day && h.day !== day && h.mapId !== null) ?? [];
  const enabled = Boolean(day && boothId && other.length);
  const days = enabled ? other.flatMap(h => h.canAdd !== false && h.day && !context?.lockedDays?.includes(h.day) ? [h.day] : []) : [];
  const [loaded, setLoaded] = useState<{ key: string; point: TaskEntryBoothMeta | null }>();
  const key = JSON.stringify([teamId, eventId, userId, day, hallId, boothId]);
  useEffect(() => {
    if (!enabled || !boothId || !teamId || !eventId || !userId || !client) return;
    const abort = new AbortController();
    void loadTaskEntryBoothMeta({ teamId, eventId, userId, client }, boothId, abort.signal).then(point => {
      if (!abort.signal.aborted) setLoaded({ key, point });
    }).catch(() => { if (!abort.signal.aborted) setLoaded(undefined); });
    return () => abort.abort();
  }, [enabled, key, client, teamId, eventId, userId, boothId, context?.halls]);
  const point = enabled && loaded?.key === key && loaded.point?.day === day ? loaded.point : null;
  // Entry requests the physical left half. Management can request the group ID itself.
  const sources = joined && point?.booth.id === boothId ? point?.crossDayJoinedBooths : point?.crossDayBooths;
  const candidates = (sources ?? []).filter(c => !partnerCode || c.boothCodes?.[1] === partnerCode);
  return { days, candidates, point };
}

// Only Storage note images are reusable. Never turn a signed URL, imported
// external link or product photo into a new upload or a catalog command.
export function reusablePaths(candidate?: CrossDayBoothCandidate) {
  return [...new Set((candidate?.catalogImages ?? []).flatMap(({ path }) =>
    path && (path.split('/')[3] === 'note' || path.startsWith('portal/')) ? [path] : []))];
}

export function CrossDayBoothSyncControls({ days, selected, onChange, candidates, onUse, disabled }: {
  days: string[];
  selected: string[];
  onChange: (days: string[]) => void;
  candidates: CrossDayBoothCandidate[];
  onUse: (candidate: CrossDayBoothCandidate) => void;
  disabled?: boolean;
}) {
  const { t } = useTasksMessages();
  const [source, setSource] = useState('');
  const candidate = candidates.find(c => c.boothId === source) ?? candidates[0];
  if (!candidate && !days.length) return null;
  return <div className="cross-day-booth">
    {candidate && <div className="cross-day-booth__source">
      {candidates.length > 1
        ? <select aria-label={t('xdayRefOtherDaysAria')} value={candidate.boothId} disabled={disabled} onChange={e => setSource(e.currentTarget.value)}>
          {candidates.map(c => <option key={c.boothId} value={c.boothId}>{c.day}</option>)}
        </select>
        : <span>{candidate.day}</span>}
      <span>{candidate.boothName || candidate.code} {t('xdayCatalogDot', { count: candidate.catalogImages?.length ?? 0 })} {t('xdayProductsDot', { count: candidate.existingProducts?.length ?? 0 })}</span>
      <button type="button" disabled={disabled} onClick={() => onUse(candidate)}>{t('xdayOneClickRef')}</button>
    </div>}
    {days.length > 0 && <div className="cross-day-booth__days">
      <span>{t('xdaySyncToOtherDays')}</span>
      {days.map(day => <label key={day}>
        <input type="checkbox" disabled={disabled} checked={selected.includes(day)}
          onChange={e => onChange(e.currentTarget.checked ? [...selected, day] : selected.filter(d => d !== day))} />
        {day.slice(5).replace('-', '/')}
      </label>)}
    </div>}
    {selected.length > 0 && <small>{t('xdaySyncWarning')}</small>}
  </div>;
}
