import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  ArrowRight, ArrowUpRight, CalendarDays, Check, ListChecks, Map as MapIcon, MapPin, Plus, ReceiptText, Share2, type LucideIcon,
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
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import type { CommandTowerDailyBooth, CommandTowerDailySummary, CommandTowerSnapshot } from '../../lib/command-tower-model.ts';
import { EventReadinessStrip } from '../workspace/EventReadinessStrip.tsx';
import {
  commandTowerHallLabel, formatDayDate, formatHours, formatJpy, useCommandTowerI18n,
  type CommandTowerCopyKey, type CommandTowerTranslate,
} from './command-tower-i18n.ts';

/** Rows shown before "show all". A full day can hold well over a hundred booths. */
const BOOTH_PREVIEW_COUNT = 8;
/** Above this count single ticks get too thin to see, so the bar turns solid. */
const MAX_VISIBLE_TICKS = 48;
/** Stands in for the count, so a translated sentence can be split around it and the figure set large. */
const COUNT_SLOT = '\n';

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
  /** Halls with a map on any day of the event. Falls back to this day's maps. */
  hallsCount?: number;
  /** The team has finished an event before, so the readiness strip starts as one line. */
  hasCompletedHistory?: boolean;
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
  onOpenMembers?: () => void;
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
      <span className="ct-booth-cash ct-mono">{completed ? t('statusDone') : cash}</span>
      <div className="ct-booth-acts">
        {/* The stretched button also covers the row: the field when the booth is on a map, tasks otherwise.
            On phones it stops above the buttons, so a near miss on one never triggers the other. */}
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

function BoothChecklist({ daily, t, separator, canManageEvent, priorityOf, onOpenTasks, onOpenMaps, onOpenPortal, onOpenField }: {
  daily: CommandTowerDailySummary;
  t: CommandTowerTranslate;
  separator: string;
  canManageEvent: boolean;
  priorityOf: (booth: CommandTowerDailyBooth) => { label: string; tone: PriorityDisplayTone } | null;
  onOpenTasks: DailyOverviewPanelProps['onOpenTasks'];
  onOpenMaps?: () => void;
  onOpenPortal?: () => void;
  onOpenField: DailyOverviewPanelProps['onOpenField'];
}) {
  const { t: tWorkspace } = useWorkspaceMessages();
  const [expanded, setExpanded] = useState(false);
  const openAlternative = onOpenPortal ?? onOpenMaps;
  const { booths, totalBooths: total, remainingBooths: left } = daily;
  const mine = daily.scopeMode === 'mine';
  const done = total - left;
  const shown = expanded ? booths : booths.slice(0, BOOTH_PREVIEW_COUNT);
  const [leftLead = '', leftTail = ''] = t('remainingOf', { n: COUNT_SLOT, total }).split(COUNT_SLOT);
  return (
    <Section title={t(mine ? 'mineTitle' : 'dayTitle')} note={total > 0 && left === 0 ? t('remainingOf', { n: left, total }) : undefined}>
      {total === 0 ? (
        <div className="ct-empty">
          <p>{canManageEvent ? tWorkspace('emptyTasksValue') : t('dayEmpty')}</p>
          {canManageEvent ? (
            <div className="ev-ready-ctas">
              <button type="button" className="ct-btn ct-btn--sm ev-ready-cta" onClick={() => onOpenTasks()}>
                <Plus size={15} aria-hidden="true" />{tWorkspace('emptyTasksPrimaryCta')}
              </button>
              {openAlternative ? (
                <button type="button" className="ct-btn ct-btn--sm" onClick={() => openAlternative()}>
                  {onOpenPortal ? tWorkspace('emptyTasksAltPortalCta') : tWorkspace('emptyTasksAltMapsCta')}
                </button>
              ) : null}
            </div>
          ) : (
            <button type="button" className="ct-btn ct-btn--sm" onClick={() => onOpenTasks()}>{t('dayEmptyAction')}<ArrowRight size={15} aria-hidden="true" /></button>
          )}
        </div>
      ) : (
        <>
          {mine ? null : <p className="ct-scope">{t(daily.hasAnyAssignments ? 'scopeNotMine' : 'scopeNobody')}</p>}
          <div className="ct-sum" data-clear={left === 0 ? '' : undefined}>
            {left > 0 ? (
              <>
                <p className="ct-sum-fig">{leftLead.trim() ? <small>{leftLead}</small> : null}<span className="ct-mono"><b>{left}</b>{leftTail}</span></p>
                <p className="ct-sum-fig ct-sum-cash"><small>{t('cashLabel')}</small><b className="ct-mono">{formatJpy(daily.estimatedRemainingCashMinor)}</b></p>
              </>
            ) : <p className="ct-sum-clear"><Check size={16} strokeWidth={3} aria-hidden="true" />{t('dayCleared')}</p>}
            <TickBar total={total} parts={[['done', done]]} label={t('progressLabel', { total, done })} />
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
  mapsCount, hallsCount, hasCompletedHistory, snapshot, dataState = 'ready', canManageEvent, priorityMode = DEFAULT_EVENT_PRIORITY_MODE, priorityDisplayStyle,
  onSelectDay, onOpenTasks, onOpenReconciliation, onOpenMaps, onOpenSchedule, onOpenPortal, onOpenMembers, onOpenField,
}: DailyOverviewPanelProps) {
  const { locale, t } = useCommandTowerI18n();
  const daysRef = useRef<HTMLDivElement>(null);
  // With many days the strip scrolls, so bring the current one into view. Only the strip moves, never the page.
  useEffect(() => {
    const strip = daysRef.current;
    const active = strip?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (strip && active) strip.scrollLeft = active.offsetLeft - (strip.clientWidth - active.offsetWidth) / 2;
  }, [selectedDay, numberedDays.length]);

  const priorityOf = (booth: CommandTowerDailyBooth) => (shouldShowPriority(priorityMode) ? {
    label: resolvePriorityLabel(booth.priority, { mode: priorityMode, style: priorityDisplayStyle, locale }),
    tone: resolvePriorityDisplayTier(booth.priority, priorityMode, priorityDisplayStyle, locale).tone,
  } : null);

  // Until the day has loaded, its tasks are unknown and must not be reported as missing.
  const tasksCount = dataState === 'ready' ? snapshot.daily.totalBooths : 1;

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
            {/* Two pairs: a long team name moves status and hours down together, never one badge alone. */}
            <p>
              <span>
                <span className="ct-daily-team">{teamName}</span>
                {selectedDay && dayNumber > 0 ? <span className="ct-badge ct-mono">{t('dayN', { n: dayNumber })}</span> : null}
              </span>
              <span>
                <span className="ct-badge" data-tone="accent">{eventStatusLabel}</span>
                {openTime && closeTime ? (
                  <span className="ct-badge ct-mono">{t('openHours', { open: formatHours(openTime), close: formatHours(closeTime) })}</span>
                ) : null}
              </span>
            </p>
          </div>
          {numberedDays.length > 1 ? (
            <div ref={daysRef} className="ct-seg ct-days" role="group" aria-label={t('dayGroup')}>
              {numberedDays.map(({ date, number }) => (
                <button key={date} type="button" aria-pressed={date === selectedDay} disabled={dayChangeDisabled} onClick={() => onSelectDay(date)}>
                  {t('dayN', { n: number })}<span className="ct-mono">{formatDayDate(date)}</span>
                </button>
              ))}
            </div>
          ) : null}
        </header>

        {dataState === 'ready' && (mapsCount === 0 || tasksCount === 0) ? (
          <EventReadinessStrip
            hallsCount={hallsCount ?? mapsCount}
            mapsCount={mapsCount}
            tasksCount={tasksCount}
            hasCompletedHistory={hasCompletedHistory}
            canManageEvent={canManageEvent}
            onOpenMaps={onOpenMaps}
            onOpenTasks={() => onOpenTasks()}
            onOpenMembers={onOpenMembers}
          />
        ) : null}
        {/* Without a map the strip above already says so and offers the picker. */}
        {mapsCount > 0 ? (
          <div className="ct-readiness" data-ready="true">
            <MapIcon size={18} aria-hidden="true" />
            <p><strong>{t('mapsReady', { n: mapsCount })}</strong></p>
            <button type="button" className="ct-btn ct-btn--sm" onClick={() => onOpenMaps()}>{t('mapsView')}<ArrowRight size={15} aria-hidden="true" /></button>
          </div>
        ) : null}

        {dataState === 'ready' ? (
          <BoothChecklist
            key={selectedDay ?? 'all'}
            daily={snapshot.daily}
            t={t}
            separator={locale === 'en' ? ', ' : '、'}
            canManageEvent={canManageEvent}
            priorityOf={priorityOf}
            onOpenTasks={onOpenTasks}
            onOpenMaps={canManageEvent ? onOpenMaps : undefined}
            onOpenPortal={onOpenPortal}
            onOpenField={onOpenField}
          />
        ) : dataState === 'loading' ? (
          <div className="ct-skeleton" role="status" aria-label={t('loading')}><i /><i /><i /></div>
        ) : <p className="ct-empty">{t('loadFailed')}</p>}
      </div>

      <nav className="ct-jumps" aria-label={t('jumpNav')}>
        {jumps.map(({ key, icon: Icon, title, hint, open }) => (
          <button key={key} type="button" className="ct-jump" onClick={() => open()}>
            <Icon size={18} aria-hidden="true" />
            <strong>{t(title)}</strong>
            <small>{t(hint)}</small>
            <ArrowRight size={16} aria-hidden="true" />
          </button>
        ))}
      </nav>
    </>
  );
}
