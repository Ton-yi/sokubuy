import type { KeyboardEvent } from 'react';
import { CalendarCog, CalendarDays, ChevronRight, Undo2, Zap } from 'lucide-react';
import { useMapsMessages, type MapsTranslator } from '../../i18n/maps.ts';
import type { ActivityCrossDayMatrix, MapMatrixCell, MapMatrixRow } from '../../lib/map-matrix-view.ts';
import { formatShortEventDay, type NumberedEventDay } from '../../lib/map-multiday.ts';
import { useEventStudioCopy } from '../activity-studio/event-studio-widgets-i18n.ts';
import './map-matrix-upgrade.css';

type QuickAction = (day: string, hallId: string) => void;
type QuickActions = {
  onQuickApplyCell?: QuickAction;
  onRevertCellToShared?: QuickAction;
  onSetCellOverride?: QuickAction;
};

type Props = QuickActions & {
  matrix: ActivityCrossDayMatrix;
  days: readonly NumberedEventDay[];
  activeHallId?: string;
  activeDay?: string | null;
  defaultOpen?: boolean;
  disabled?: boolean;
  onSelectCell?: (day: string, hallId: string) => void;
};

export function renderMapDaySwitch({ days, activeDay, disabled, onChange, t }: Pick<Props, 'days' | 'activeDay' | 'disabled'> & {
  onChange: (date: string) => void;
  t: MapsTranslator;
}) {
  function moveDay(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const count = days.length;
    let next: number;
    switch (event.key) {
      case 'ArrowLeft': next = (index - 1 + count) % count; break;
      case 'ArrowRight': next = (index + 1) % count; break;
      case 'Home': next = 0; break;
      case 'End': next = count - 1; break;
      default: return;
    }
    event.preventDefault();
    onChange(days[next].date);
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }

  return <div className="map-management-day-switch">
    <span className="map-management-day-switch-label"><CalendarDays size={15} aria-hidden="true" />{t('mgmtMapDate')}</span>
    <div className="map-management-day-pills" role="tablist" aria-label={t('mgmtActivityDaysAria')}>
      {days.map(({ date, number }, index) => {
        const active = date === (activeDay ?? days[0].date);
        return <button key={date} type="button" role="tab" className="map-management-day-pill" aria-selected={active}
          data-active={active || undefined} tabIndex={active ? 0 : -1} title={t('mgmtDayTitle', { dayNumber: number, date })} disabled={disabled}
          onKeyDown={event => moveDay(event, index)} onClick={() => onChange(date)}>
          <span className="map-management-day-pill-number">{t('mgmtDayShort', { dayNumber: number })}</span>
          <span className="map-management-day-pill-sep" aria-hidden="true">·</span>
          <span className="map-management-day-pill-date">{formatShortEventDay(date)}</span>
        </button>;
      })}
    </div>
  </div>;
}

/** Status of the selected slot, plus the actions that make sense for its scope. */
function MatrixQuickBar({ row, cell, status, mapName, disabled, onQuickApplyCell, onRevertCellToShared, onSetCellOverride }: QuickActions & {
  row: MapMatrixRow;
  cell: MapMatrixCell;
  status: string;
  mapName?: string;
  disabled?: boolean;
}) {
  const { t } = useMapsMessages();
  const { c } = useEventStudioCopy();
  const { scope } = cell;
  const canRevert = scope === 'override' && Boolean(onRevertCellToShared);
  // When every day differs there is no shared map, so reverting would have no target.
  const hasShared = row.cells.some(item => item.scope === 'universal');
  const run = (action: QuickAction) => () => action(cell.day, row.hallId);

  return <div className="map-matrix-quickbar" role="group" aria-label={c('quickBar')}>
    <div className="map-matrix-quickbar-slot">
      <strong>{row.hallName} · {t('mgmtDayShort', { dayNumber: cell.dayNumber })}</strong>
      <span className="map-matrix-count" data-warn={scope === 'override' || undefined}>{status}</span>
      {mapName && <small>{mapName}</small>}
      {canRevert && !hasShared && <small>{c('quickNoShared')}</small>}
    </div>
    <div className="map-matrix-quickbar-acts">
      {canRevert && onRevertCellToShared && <button type="button" className="map-matrix-quickbtn"
        disabled={disabled || !hasShared} onClick={run(onRevertCellToShared)}>
        <Undo2 size={15} aria-hidden="true" />{c('quickRevert')}
      </button>}
      {scope === 'universal' && onSetCellOverride && <button type="button" className="map-matrix-quickbtn"
        disabled={disabled} onClick={run(onSetCellOverride)}>
        <CalendarCog size={15} aria-hidden="true" />{c('quickOverride')}
      </button>}
      {scope !== 'closed' && onQuickApplyCell && <button type="button" className="map-matrix-quickbtn" data-primary=""
        disabled={disabled} onClick={run(onQuickApplyCell)}>
        <Zap size={15} aria-hidden="true" />{c('quickApply')}
      </button>}
    </div>
  </div>;
}

export default function MapCrossDayMatrix({
  matrix, days, activeHallId, activeDay, defaultOpen, disabled, onSelectCell,
  onQuickApplyCell, onRevertCellToShared, onSetCellOverride,
}: Props) {
  const { t } = useMapsMessages();
  const activeRow = matrix.rows.find(row => row.hallId === activeHallId);
  const activeCell = activeRow?.cells.find(cell => cell.day === activeDay);
  const hasQuickActions = Boolean(onQuickApplyCell || onRevertCellToShared || onSetCellOverride);
  const versionName = (cell: MapMatrixCell) => cell.mapName && typeof cell.version === 'number'
    ? t('matrixVersion', { name: cell.mapName, version: cell.version }) : cell.mapName;
  const labels = {
    universal: t('matrixUniversal'),
    override: t('matrixOverride'),
    draft: t('matrixDraft'),
    empty: t('matrixEmpty'),
    closed: t('matrixClosed'),
  };
  const dayLabel = (dayNumber: number, date: string) =>
    t('selectorDayNumbered', { dayNumber, day: formatShortEventDay(date) });

  return <details className="map-matrix-panel" open={defaultOpen || undefined}>
    <summary className="map-matrix-summary">
      <ChevronRight size={16} aria-hidden="true" />
      <strong>{t('matrixTitle')}</strong>
      <span className="map-matrix-count">{t('matrixOpenSlots', { count: matrix.openSlots })}</span>
      <span className="map-matrix-count" data-warn={matrix.overrideCount > 0 || undefined}>
        {t('matrixOverrides', { count: matrix.overrideCount })}
      </span>
    </summary>
    <div className="map-matrix-scroll">
      <table className="map-matrix-table" aria-label={t('matrixTitle')}>
        <thead>
          <tr>
            <th scope="col">{t('selectorHall')}</th>
            <th scope="col">{t('matrixShared')}</th>
            {days.map(day => <th key={day.date} scope="col" data-current={day.date === activeDay || undefined}>
              {dayLabel(day.number, day.date)}
            </th>)}
          </tr>
        </thead>
        <tbody>
          {matrix.rows.map(row => <tr key={row.hallId}>
            <th scope="row">{row.hallName}</th>
            <td data-label={t('matrixShared')}>{row.sharedSummary || t('matrixNoShared')}</td>
            {row.cells.map(cell => {
              const active = cell.day === activeDay && row.hallId === activeHallId;
              const date = dayLabel(cell.dayNumber, cell.day);
              const name = versionName(cell);
              const label = labels[cell.scope];
              return <td key={cell.day} data-label={date}>
                {cell.scope === 'closed'
                  ? <span className="map-matrix-cell" data-scope="closed" data-active={active || undefined}>{label}</span>
                  : <button type="button" className="map-matrix-cell" data-scope={cell.scope}
                      data-active={active || undefined} aria-current={active || undefined}
                      aria-label={[row.hallName, date, label, name].filter(Boolean).join(' · ')}
                      disabled={disabled || !onSelectCell} onClick={() => onSelectCell?.(cell.day, row.hallId)}>
                      <span>{label}</span>
                      {name && <small>{name}</small>}
                    </button>}
              </td>;
            })}
          </tr>)}
        </tbody>
      </table>
    </div>
    <span className="esu-sr" role="status">
      {activeRow && activeCell ? `${activeRow.hallName} · ${t('mgmtDayShort', { dayNumber: activeCell.dayNumber })} · ${labels[activeCell.scope]}` : ''}
    </span>
    {hasQuickActions && activeRow && activeCell && <MatrixQuickBar row={activeRow} cell={activeCell}
      status={labels[activeCell.scope]} mapName={versionName(activeCell)} disabled={disabled}
      onQuickApplyCell={onQuickApplyCell} onRevertCellToShared={onRevertCellToShared} onSetCellOverride={onSetCellOverride} />}
  </details>;
}
