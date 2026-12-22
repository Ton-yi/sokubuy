import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { useTasksMessages } from '../../i18n/tasks.ts';

function shortDayDate(date: string): string {
  const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(date);
  return match ? `${match[1]}/${match[2]}` : date;
}

export type TaskEntryHeaderProps = {
  days: readonly (string | null)[];
  day: string | null;
  lockedDays?: readonly (string | null)[];
  inSheet: boolean;
  busy: boolean;
  canAdd: boolean;
  aiTrigger: ReactNode;
  onSelectDay: (date: string | null) => void;
  onClose: () => void;
};

export function TaskEntryHeader({
  days, day, lockedDays, inSheet, busy, canAdd, aiTrigger, onSelectDay, onClose,
}: TaskEntryHeaderProps) {
  const { t } = useTasksMessages();
  if (inSheet && days.length === 0) return null;
  const singleDay = days.length === 1 ? days[0] : undefined;
  const singleDayLocked = singleDay !== undefined && (lockedDays?.includes(singleDay) ?? false);

  return (
    <header className="task-entry-heading">
      <div className="task-entry-heading-lead">
        {(!inSheet || days.length === 1) && (
          <div className="task-entry-heading-title-row">
            {!inSheet && <h2>{t('tmAddTask')}</h2>}
            {days.length === 0 && <span className="task-entry-day-single">{t('teHdrNoEventDays')}</span>}
            {days.length === 1 && (
              <span className="task-entry-day-single" data-locked={singleDayLocked || undefined} title={singleDayLocked ? t('commonSettled') : undefined}>
                <span className="task-entry-day-chip-index ui-num">{singleDay ? t('commonDayNumberedShort', { index: 1 }) : t('commonUndatedShort')}</span>
                {singleDay && <span className="task-entry-day-chip-date ui-mono">{shortDayDate(singleDay)}</span>}
                {singleDayLocked && <span className="task-entry-day-chip-lock" aria-label={t('commonSettled')}>{t('teHdrSettledSuffix')}</span>}
              </span>
            )}
          </div>
        )}
        {days.length > 1 && (
          <div className="task-entry-day-chips" role="radiogroup" aria-label={t('teHdrEventDaysAria')}>
            {days.map((date, index) => {
              const dayLocked = lockedDays?.includes(date) ?? false;
              const selected = date === day;
              return (
                <button
                  key={date ?? 'undated'}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className="task-entry-day-chip"
                  data-selected={selected || undefined}
                  data-locked={dayLocked || undefined}
                  disabled={busy || !canAdd || (dayLocked && !selected)}
                  title={dayLocked ? t('commonSettled') : undefined}
                  onClick={() => onSelectDay(date)}
                >
                  <span className="task-entry-day-chip-index ui-num">{date ? t('commonDayNumberedShort', { index: index + 1 }) : t('commonUndatedShort')}</span>
                  {date && <span className="task-entry-day-chip-date ui-mono">{shortDayDate(date)}</span>}
                  {dayLocked && <span className="task-entry-day-chip-lock" aria-label={t('commonSettled')}>●</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>
      {!inSheet && (
        <div className="task-entry-heading-actions">
          {aiTrigger}
          <button type="button" className="task-entry-icon" aria-label={t('teHdrCloseAria')} title={t('commonClose')} disabled={busy} onClick={onClose}>
            <X size={17} aria-hidden="true" />
          </button>
        </div>
      )}
    </header>
  );
}
