import { useId, useState, type CSSProperties, type ReactNode } from 'react';
import {
  ArrowRight, ArrowUpRight, CalendarDays, Check, ListChecks, Map as MapIcon, MapPin, ReceiptText, Share2, type LucideIcon,
} from 'lucide-react';
import {
  DEFAULT_EVENT_PRIORITY_MODE,
  resolvePriorityDisplayTier,
  resolvePriorityLabel,
  shouldShowPriority,
  type EventPriorityMode,
  type PriorityDisplayTone,
  type ResolvedPriorityDisplayStyle,
} from '../../domain/priority.ts';
import type { CommandTowerDailyBooth, CommandTowerDailySummary, CommandTowerSnapshot } from '../../lib/command-tower-model.ts';
import {
  commandTowerHallLabel, formatDayDate, formatHours, formatJpy, useCommandTowerI18n,
  type CommandTowerCopyKey, type CommandTowerTranslate,
} from './command-tower-i18n.ts';

/** Rows shown before "show all". A full day can hold well over a hundred booths. */
const BOOTH_PREVIEW_COUNT = 8;
/** Above this count single ticks get too thin to see, so the bar turns solid. */
const MAX_VISIBLE_TICKS = 48;

export interface DailyOverviewPanelProps {
  eventName: string;
  teamName: string;
  eventStatusLabel: string;
  selectedDay: string | null;
  dayNumber: number;
  numberedDays: readonly { date: string; number: number }[];
  openTime?: string | null;
  closeTime?: string | null;
  dayChangeDisabled?: boolean;
  mapsCount: number;
  snapshot: CommandTowerSnapshot;
  /** While not `ready`, the booth list is replaced by a placeholder; day switching and quick jumps keep working. */
  dataState?: 'ready' | 'loading' | 'unavailable';
  canManageEvent: boolean;
  priorityMode?: EventPriorityMode;
  priorityDisplayStyle?: ResolvedPriorityDisplayStyle;
  onSelectDay: (date: string) => void;
  onOpenTasks: (opts?: { boothCode?: string }) => void;
  onOpenReconciliation?: () => void;
  onOpenMaps: () => void;
  onOpenSchedule: () => void;
  onOpenPortal?: () => void;
  onOpenField: (opts?: { mapId?: string | null; taskId?: string | null }) => void;
}

/* ---------- Primitives shared with the War Room ---------- */

export function Section({ title, note, className = 'ct-section', children }: { title: string; note?: ReactNode; className?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className={className} aria-labelledby={id}>
      <div className="ct-head">
        <h3 className="ct-title" id={id}>{title}</h3>
        {note ? <span className="ct-note">{note}</span> : null}
      </div>
      {children}
    </section>
  );
}

/** One tick per booth, so a finished booth shows as one more filled tick. */
export function TickBar({ total, parts, label, solid = false }: { total: number; parts: ReadonlyArray<readonly [part: string, value: number]>; label: string; solid?: boolean }) {
  const count = Math.max(1, total);
  return (
    <span className="ct-ticks" data-solid={solid || count > MAX_VISIBLE_TICKS ? '' : undefined} role="img" aria-label={label} style={{ '--ct-n': count } as CSSProperties}>
      {parts.map(([part, value]) => <i key={part} data-part={part} style={{ '--ct-v': value } as CSSProperties} />)}
    </span>
  );
}

/** Lights up briefly when a refresh brings a different figure. The first render stays still. */
export function FlashValue({ value }: { value: number | string }) {
  const [seen, setSeen] = useState({ value, changes: 0 });
  if (seen.value !== value) setSeen({ value, changes: seen.changes + 1 });
  return <b key={seen.changes} data-flash={seen.changes > 0 ? '' : undefined}>{value}</b>;
}

/* ---------- Booth list ---------- */

function BoothRow({ booth, t, listSeparator, priority, onOpenTasks, onOpenField }: {
  booth: CommandTowerDailyBooth;
  t: CommandTowerTranslate;
  listSeparator: string;
  priority: { label: string; tone: PriorityDisplayTone } | null;
  onOpenTasks: DailyOverviewPanelProps['onOpenTasks'];
  onOpenField: DailyOverviewPanelProps['onOpenField'];
}) {
  const { boothCode, eventMapId: mapId, completed } = booth;
  const hall = commandTowerHallLabel(booth.hallName, t);
  const cash = booth.pricedRemainingItems > 0 ? `${formatJpy(booth.estimatedCashMinor)}${booth.unpricedRemainingItems > 0 ? '+' : ''}` : t('noPrice');
  const openTasks = () => onOpenTasks({ boothCode });
  return (
    <li className="ct-booth" data-done={completed}>
      <span className="ct-check" aria-hidden="true"><Check size={14} strokeWidth={3} /></span>
      <div className="ct-booth-main">
        <p className="ct-booth-name">
          {priority ? <span className="ct-prio" data-tone={priority.tone}>{priority.label}</span> : null}
          <b className="ct-mono" lang="ja">{boothCode}</b>
          {booth.boothName ? <span lang="ja">{booth.boothName}</span> : null}
        </p>
        {booth.sampleItemNames.length > 0 ? <p className="ct-booth-items" lang="ja">{booth.sampleItemNames.join(listSeparator)}</p> : null}
        <p className="ct-booth-meta ct-mono">
          <span>{hall}</span>
          <span>{t('itemProgress', { done: booth.doneItemCount, total: booth.itemCount })}</span>
          {booth.hasShortage ? <span className="ct-badge" data-tone="danger">{t('statusShortage')}</span> : null}
          {booth.hasDeferral ? <span className="ct-badge" data-tone="warn">{t('statusDeferral')}</span> : null}
        </p>
      </div>
      <div className="ct-booth-side">
        <span className="ct-booth-cash ct-mono">{completed ? t('statusDone') : cash}</span>
        {/* The stretched button covers the whole row: the field when the booth is on a map, tasks otherwise. */}
        <button type="button" className={mapId ? 'ct-btn ct-btn--sm ct-btn--ghost ct-above' : 'ct-btn ct-btn--sm ct-stretch'} aria-label={t('openTasksFor', { booth: boothCode })} onClick={openTasks}>
          <ListChecks size={15} aria-hidden="true" />{t('openTasks')}
        </button>
        {mapId ? (
          <button type="button" className="ct-btn ct-btn--sm ct-stretch" aria-label={t('openFieldFor', { booth: boothCode })} onClick={() => onOpenField({ mapId, taskId: booth.firstTaskId })}>
            <ArrowUpRight size={15} aria-hidden="true" />{t('openField')}
          </button>
        ) : null}
      </div>
    </li>
  );
}

function BoothChecklist({ daily, t, separator, priorityOf, onOpenTasks, onOpenField }: {
  daily: CommandTowerDailySummary;
  t: CommandTowerTranslate;
  separator: string;
  priorityOf: (booth: CommandTowerDailyBooth) => { label: string; tone: PriorityDisplayTone } | null;
  onOpenTasks: DailyOverviewPanelProps['onOpenTasks'];
  onOpenField: DailyOverviewPanelProps['onOpenField'];
}) {
  const [expanded, setExpanded] = useState(false);
  const { booths, totalBooths: total, remainingBooths: left } = daily;
  const mine = daily.scopeMode === 'mine';
  const done = total - left;
  const shown = expanded ? booths : booths.slice(0, BOOTH_PREVIEW_COUNT);
  return (
    <Section title={t(mine ? 'mineTitle' : 'dayTitle')} note={total > 0 ? t('remainingOf', { n: left, total }) : undefined}>
      {total === 0 ? (
        <div className="ct-empty">
          <p>{t('dayEmpty')}</p>
          <button type="button" className="ct-btn ct-btn--sm" onClick={() => onOpenTasks()}>{t('dayEmptyAction')}<ArrowRight size={15} aria-hidden="true" /></button>
        </div>
      ) : (
        <>
          {mine ? null : <p className="ct-scope">{t(daily.hasAnyAssignments ? 'scopeNotMine' : 'scopeNobody')}</p>}
          <div className="ct-sum">
            <TickBar total={total} parts={[['done', done]]} label={t('progressLabel', { total, done })} />
            {left > 0 ? (
              <p className="ct-sum-cash"><span>{t('cashLabel')}</span><b className="ct-mono">{formatJpy(daily.estimatedRemainingCashMinor)}</b></p>
            ) : <p className="ct-sum-cash" data-clear="">{t('dayCleared')}</p>}
            {left > 0 && daily.unpricedRemainingItems > 0 ? <p className="ct-sum-note">{t('cashUnpriced', { n: daily.unpricedRemainingItems })}</p> : null}
          </div>
          <ul className="ct-booths">
            {shown.map(booth => (
              <BoothRow key={booth.key} booth={booth} t={t} listSeparator={separator} priority={priorityOf(booth)} onOpenTasks={onOpenTasks} onOpenField={onOpenField} />
            ))}
          </ul>
          {booths.length > BOOTH_PREVIEW_COUNT ? (
            <button type="button" className="ct-more" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
              {expanded ? t('showLess') : t('showAll', { n: booths.length })}
            </button>
          ) : null}
        </>
      )}
    </Section>
  );
}

/* ---------- Panel ---------- */

interface Jump { key: string; icon: LucideIcon; title: CommandTowerCopyKey; hint: CommandTowerCopyKey; open: () => void }

export function DailyOverviewPanel({
  eventName, teamName, eventStatusLabel, selectedDay, dayNumber, numberedDays, openTime, closeTime, dayChangeDisabled = false,
  mapsCount, snapshot, dataState = 'ready', canManageEvent, priorityMode = DEFAULT_EVENT_PRIORITY_MODE, priorityDisplayStyle,
  onSelectDay, onOpenTasks, onOpenReconciliation, onOpenMaps, onOpenSchedule, onOpenPortal, onOpenField,
}: DailyOverviewPanelProps) {
  const { locale, t } = useCommandTowerI18n();
  const priorityOf = (booth: CommandTowerDailyBooth) => (shouldShowPriority(priorityMode) ? {
    label: resolvePriorityLabel(booth.priority, { mode: priorityMode, style: priorityDisplayStyle, locale }),
    tone: resolvePriorityDisplayTier(booth.priority, priorityMode, priorityDisplayStyle, locale).tone,
  } : null);

  const jumps: Jump[] = [
    { key: 'tasks', icon: ListChecks, title: 'jumpTasks', hint: 'jumpTasksHint', open: () => onOpenTasks() },
    { key: 'field', icon: MapPin, title: 'jumpField', hint: 'jumpFieldHint', open: () => onOpenField() },
    { key: 'maps', icon: MapIcon, title: 'jumpMaps', hint: 'jumpMapsHint', open: onOpenMaps },
  ];
  if (onOpenReconciliation) jumps.push({ key: 'settlement', icon: ReceiptText, title: 'jumpSettlement', hint: 'jumpSettlementHint', open: onOpenReconciliation });
  jumps.push({ key: 'schedule', icon: CalendarDays, title: 'jumpSchedule', hint: 'jumpScheduleHint', open: onOpenSchedule });
  if (onOpenPortal) jumps.push({ key: 'portal', icon: Share2, title: 'jumpPortal', hint: 'jumpPortalHint', open: onOpenPortal });

  return (
    <>
      <div className="ct-panel ct-daily">
        <header className="ct-daily-head">
          <div className="ct-daily-event">
            <h2>{eventName}</h2>
            <p>
              <span>{teamName}</span>
              {selectedDay && dayNumber > 0 ? <span className="ct-mono">{t('dayN', { n: dayNumber })}</span> : null}
              <span className="ct-badge" data-tone="accent">{eventStatusLabel}</span>
              {openTime && closeTime ? (
                <span className="ct-badge ct-mono">{t('openHours', { open: formatHours(openTime), close: formatHours(closeTime) })}</span>
              ) : null}
            </p>
          </div>
          {numberedDays.length > 0 ? (
            <div className="ct-seg ct-days" role="group" aria-label={t('dayGroup')}>
              {numberedDays.map(({ date, number }) => (
                <button key={date} type="button" aria-pressed={date === selectedDay} disabled={dayChangeDisabled} onClick={() => onSelectDay(date)}>
                  {t('dayN', { n: number })}<span className="ct-mono">{formatDayDate(date)}</span>
                </button>
              ))}
            </div>
          ) : null}
        </header>

        <div className="ct-readiness" data-ready={mapsCount > 0}>
          <MapIcon size={18} aria-hidden="true" />
          <p>
            <strong>{mapsCount > 0 ? t('mapsReady', { n: mapsCount }) : t('mapsMissing')}</strong>
            {mapsCount > 0 ? null : <span>{t(canManageEvent ? 'mapsMissingHint' : 'mapsWaitHint')}</span>}
          </p>
          {mapsCount > 0 || canManageEvent ? (
            <button type="button" className="ct-btn ct-btn--sm" onClick={() => onOpenMaps()}>{t(mapsCount > 0 ? 'mapsView' : 'mapsApply')}<ArrowRight size={15} aria-hidden="true" /></button>
          ) : null}
        </div>

        {dataState === 'ready' ? (
          <BoothChecklist key={selectedDay ?? 'all'} daily={snapshot.daily} t={t} separator={locale === 'en' ? ', ' : '、'} priorityOf={priorityOf} onOpenTasks={onOpenTasks} onOpenField={onOpenField} />
        ) : dataState === 'loading' ? (
          <div className="ct-skeleton" role="status" aria-label={t('loading')}><i /><i /><i /></div>
        ) : <p className="ct-empty">{t('loadFailed')}</p>}
      </div>

      <nav className="ct-jumps" aria-label={t('jumpNav')}>
        {jumps.map(({ key, icon: Icon, title, hint, open }) => (
          <button key={key} type="button" className="ct-jump" onClick={() => open()}>
            <Icon size={18} aria-hidden="true" />
            <span>{t(title)}<small>{t(hint)}</small></span>
            <ArrowRight size={16} aria-hidden="true" />
          </button>
        ))}
      </nav>
    </>
  );
}
