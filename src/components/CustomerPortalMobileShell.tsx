import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { ChevronDown, ExternalLink, Plus, SlidersHorizontal, Sparkles } from 'lucide-react';
import type { AppearanceScene } from '../lib/appearance.ts';
import { openBoothInfoUrl } from '../lib/booth-info-url.ts';
import { groupPortalMobileTasks, type MobileBooth } from '../lib/customer-portal-mobile.ts';
import {
  highestPriority, type DemandPriority, type EventPriorityMode,
} from '../domain/priority.ts';
import type { CustomerPortalTaskSummary } from '../lib/customer-portal.ts';
import type { TaskEntryBooth, TaskEntryHall } from '../lib/task-entry.ts';
import type { ManagedTask } from '../lib/task-management.ts';
import { Button } from '../ui/index.ts';
import { MobileBottomSheet } from './MobileBottomSheet.tsx';
import LanguageSwitcher from './LanguageSwitcher.tsx';
import { portalCompactSummary, portalPriorityShortLabel, usePortalMessages } from '../i18n/portal.ts';
import { usePriorityDisplayStyle } from '../lib/priority-display-style.ts';
import './live-field-task-card.css';

function representativeBoothPriority(tasks: readonly ManagedTask[]): { priority: DemandPriority; mixed: boolean } | null {
  const priorities = new Set<DemandPriority>();
  for (const task of tasks) priorities.add(task.row.priority);
  if (!priorities.size) return null;
  const top = highestPriority(priorities);
  if (!top || top === 'normal') return null;
  return { priority: top, mixed: priorities.size > 1 };
}

export function MobilePortalSummary({ customer, badges, summary }: {
  customer: string; badges: ReactNode; summary: CustomerPortalTaskSummary;
}) {
  const { locale, t } = usePortalMessages();
  const [expanded, setExpanded] = useState(false);
  const metrics = portalCompactSummary(summary, locale);
  return <section className="portal-mobile-summary" aria-label={t('summaryAria')}>
    <div className="portal-mobile-summary__head">
      <div className="portal-mobile-summary__identity">
        <strong title={customer}>{customer}</strong>{badges}
      </div>
      <button type="button" aria-label={t('summaryDetailsAria')} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <ChevronDown size={16} />
      </button>
    </div>
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
      <div className="portal-mobile-summary__metrics ui-mono" style={{ flex: '1 1 180px' }}>
        <span>{metrics.count}</span><span>{t('mobileSummaryProgress', { percent: metrics.progress })}</span>
        <span>{metrics.planned}</span><span>{metrics.actual}</span>
      </div>
      <LanguageSwitcher compact />
    </div>
    <div className="customer-portal__kpi-bar" aria-hidden="true"><span style={{ width: `${metrics.progress}%` }} /></div>
    {expanded && <div className="portal-mobile-summary__details">
      <div className="customer-portal__kpi-chips">
        <span>{t('kpiChipPending', { count: summary.pending })}</span><span data-tone="ok">{t('kpiChipPurchased', { count: summary.purchased })}</span>
        {summary.pendingAllocation > 0 && <span data-tone="info">{t('kpiChipPendingAllocation', { count: summary.pendingAllocation })}</span>}
        <span data-tone="warn">{t('kpiChipPartial', { count: summary.partial })}</span><span data-tone="danger">{t('kpiChipUnavailable', { count: summary.unavailable })}</span>
        <span>{t('kpiChipCancelled', { count: summary.cancelled })}</span>
      </div>
      {summary.plannedUnknown > 0 && <small>{t('kpiPlannedUnknown', { count: summary.plannedUnknown })}</small>}
      {summary.actualUnknown > 0 && <small>{t('kpiActualUnknown', { count: summary.actualUnknown })}</small>}
    </div>}
  </section>;
}

export function MobilePortalFilters({ count, fields, reset, scene }: {
  count: number; fields: ReactNode; reset: () => void; scene: AppearanceScene;
}) {
  const { t } = usePortalMessages();
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="portal-mobile-filter-trigger"
      aria-label={t('mobileFilterTriggerAria', { count })} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <SlidersHorizontal size={16} />{t('filterTrigger')}{count > 0 && <b>{count}</b>}
    </button>
    <MobileBottomSheet open={open} title={t('filterPopoverTitle')} scene={scene} onClose={() => setOpen(false)}
      className="portal-mobile-filter-sheet">
      <div className="portal-mobile-filter-sheet__fields">{fields}</div>
      <div className="customer-portal-detail__actions">
        <Button scene={scene} variant="secondary" onClick={reset}>{t('resetFilters')}</Button>
        <Button scene={scene} variant="primary" onClick={() => setOpen(false)}>{t('doneBtn')}</Button>
      </div>
    </MobileBottomSheet>
  </>;
}

type StreamProps = {
  tasks: readonly ManagedTask[];
  halls?: readonly TaskEntryHall[];
  frozenDays: readonly (string | null)[];
  dayLabel: (day: string | null) => string;
  priorityMode?: EventPriorityMode;
  activeTaskId?: string;
  onOpenBooth: (representative: ManagedTask) => void;
  onQuickAdd?: (hall: TaskEntryHall, booth: TaskEntryBooth, joinedCode?: string) => void;
  renderProduct: (task: ManagedTask) => ReactNode;
};

function MobileBoothCard({ booth, priorityMode, activeTaskId, onOpenBooth, onAdd, renderProduct }: {
  booth: MobileBooth; onAdd?: () => void;
} & Pick<StreamProps, 'priorityMode' | 'activeTaskId' | 'onOpenBooth' | 'renderProduct'>) {
  const { locale, t } = usePortalMessages();
  const priorityDisplay = usePriorityDisplayStyle();
  const [collapsed, setCollapsed] = useState(false);
  const expanded = !collapsed || booth.tasks.some(task => task.row.taskId === activeTaskId);
  const label = booth.code || t('unmatchedBooth');
  const infoUrl = booth.infoUrl;
  const pill = priorityMode && priorityMode !== 'off' ? representativeBoothPriority(booth.tasks) : null;
  const pillTier = pill ? priorityDisplay.resolveTier(pill.priority, { mode: priorityMode, locale }) : null;
  const pillLabel = pill
    ? (priorityDisplay.style.preset === 'standard' ? portalPriorityShortLabel(pill.priority, locale) : pillTier!.label)
    : '';
  return <article className="portal-mobile-booth">
    <header className="portal-mobile-booth__head">
      <button type="button" className="portal-mobile-booth__title" onClick={() => onOpenBooth(booth.tasks[0]!)}>
        <span><strong className="ui-mono">{label}</strong>{booth.name && <b>{booth.name}</b>}
          {booth.joined && <small title={booth.joinedBoothCodes?.join(' ＋ ')}>{t('joinedBoothTag')}</small>}
          {pill && <span className="customer-portal__priority" data-priority={pill.priority} data-tone={pillTier?.tone}
            aria-label={pill.mixed ? t('mobileBoothPriorityMixedAria', { label: pillLabel }) : t('mobileBoothPriorityAria', { label: pillLabel })}>
            {pillLabel}{pill.mixed && <small>{t('mobileBoothPriorityMixed')}</small>}
          </span>}</span>
        <small>{t('mobileBoothStats', { total: booth.tasks.length, recorded: booth.recorded })}</small>
      </button>
      <div className="portal-mobile-booth__actions" onClick={event => event.stopPropagation()}>
        {infoUrl && <a href={infoUrl} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
          onClick={event => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            openBoothInfoUrl(infoUrl);
          }}
          aria-label={t('mobileBoothInfoAria', { code: label })}><ExternalLink size={16} /></a>}
        {onAdd && <button type="button" aria-label={t('mobileBoothAddAria', { code: label })} onClick={onAdd}><Plus size={18} /></button>}
        <button type="button" aria-expanded={expanded} aria-label={expanded ? t('mobileBoothCollapseAria', { code: label }) : t('mobileBoothExpandAria', { code: label })}
          onClick={() => setCollapsed(expanded)}><ChevronDown size={17} /></button>
      </div>
    </header>
    {expanded && booth.tasks.map(task => <Fragment key={task.row.taskId}>{renderProduct(task)}</Fragment>)}
  </article>;
}

export function MobilePortalStream({ tasks, halls, dayLabel, frozenDays, onQuickAdd, ...props }: StreamProps) {
  const { t } = usePortalMessages();
  const days = useMemo(() => groupPortalMobileTasks(tasks, halls), [tasks, halls]);
  return <div className="portal-mobile-stream">
    {days.flatMap(({ day, halls: sections }) => sections.map(section => {
      const hall = section.hall;
      return <section key={section.id} className="portal-mobile-stream__section">
        <h2><span>{dayLabel(day)}</span><strong>{[section.venue, section.name].filter(Boolean).join(' · ') || t('unnamedHall')}</strong>
          <small>{t('mobileHallCount', { count: section.count })}</small></h2>
        {section.booths.map(booth => {
          const location = booth.booth;
          const add = onQuickAdd && hall && hall.canAdd !== false && !frozenDays.includes(hall.day) && location
            ? () => onQuickAdd(hall, location, booth.joined ? booth.code : undefined) : undefined;
          return <MobileBoothCard key={booth.id} booth={booth} {...props} onAdd={add} />;
        })}
      </section>;
    }))}
  </div>;
}

export function MobilePortalThumbBar({ tabs, count, recorded, onAdd, onAiAdd, scene }: {
  tabs?: ReactNode; count: number; recorded: number; onAdd?: () => void; onAiAdd?: () => void; scene: AppearanceScene;
}) {
  const { t } = usePortalMessages();
  if (!tabs && !onAdd && !onAiAdd) return null;
  return <div className="portal-mobile-thumb">
    {tabs || <span className="ui-num">{t('mobileThumbSummary', { count, recorded })}</span>}
    {(onAiAdd || onAdd) && <div className="portal-mobile-thumb__actions">
      {onAiAdd && <Button scene={scene} variant="tonal" className="portal-mobile-thumb__ai" onClick={onAiAdd}>
        <Sparkles size={15} aria-hidden="true" />{t('aiFillBtn')}
      </Button>}
      {onAdd && <Button scene={scene} variant="primary" onClick={onAdd}><Plus size={17} />{t('addDemandBtn')}</Button>}
    </div>}
  </div>;
}
