import { Fragment, useEffect, useMemo, useRef, useState, type Dispatch, type MouseEvent, type ReactNode, type SetStateAction } from 'react';
import { ChevronDown, ChevronRight, ExternalLink, Plus } from 'lucide-react';
import type { EventPriorityMode } from '../../domain/priority.ts';
import { openBoothInfoUrl } from '../../lib/booth-info-url.ts';
import type { FieldImageGalleryEntry } from '../../lib/field-image-gallery.ts';
import type { TaskEntryBooth, TaskEntryHall } from '../../lib/task-entry.ts';
import { taskBoothGroup, type ManagedTask, type TaskManagementScope } from '../../lib/task-management.ts';
import type {
  TaskProductSummaryBoothGroup,
  TaskProductSummaryDayGroup,
  TaskProductSummaryRow,
} from '../../lib/task-management-product-view.ts';
import { isInteractiveRowTarget } from '../../lib/task-management-ux.ts';
import { Button } from '../../ui/index.ts';
import FieldImageViewer from '../FieldImageViewer.tsx';
import { ProductPriorityBadge, TaskProductSummaryRowItem } from './TaskProductSummaryRowItem.tsx';
import { useTasksMessages } from '../../i18n/tasks.ts';

type Props = {
  days: readonly TaskProductSummaryDayGroup[];
  scope: TaskManagementScope;
  priorityMode: EventPriorityMode;
  isMobile: boolean;
  dayLabel: (day: string | null) => string;
  lockedDays?: readonly (string | null)[];
  activeTaskId?: string;
  activeBoothId?: string;
  collapsed: ReadonlySet<string>;
  onCollapsedChange: Dispatch<SetStateAction<Set<string>>>;
  onSelectTask: (taskId: string) => void;
  onSelectBooth: (task: ManagedTask) => void;
  onQuickAddBooth?: (hall: TaskEntryHall, booth: TaskEntryBooth, joinedBoothCode?: string) => void;
  onAddHall?: (hall: TaskEntryHall) => void;
  empty: ReactNode;
};

type ViewerState = { entries: FieldImageGalleryEntry[]; trigger: HTMLButtonElement };

function boothContainsActiveTask(booth: TaskProductSummaryBoothGroup, activeTaskId?: string): boolean {
  return Boolean(activeTaskId && booth.products.some(p => p.allocations.some(a => a.taskId === activeTaskId)));
}

function handleBoothLinkClick(event: MouseEvent<HTMLAnchorElement>, url: string, stopPropagation = false) {
  if (stopPropagation) event.stopPropagation();
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  openBoothInfoUrl(url);
}

export default function TaskProductSummaryView({
  days, scope, priorityMode, isMobile, dayLabel, lockedDays, activeTaskId, activeBoothId,
  collapsed, onCollapsedChange, onSelectTask, onSelectBooth, onQuickAddBooth, onAddHall, empty,
}: Props) {
  const { t } = useTasksMessages();
  const [viewer, setViewer] = useState<ViewerState>();
  const updateCollapsedRef = useRef(onCollapsedChange);
  updateCollapsedRef.current = onCollapsedChange;

  const activeTaskBoothId = useMemo(() => {
    if (!activeTaskId) return undefined;
    for (const dayGroup of days) {
      for (const hall of dayGroup.halls) {
        for (const booth of hall.booths) {
          if (boothContainsActiveTask(booth, activeTaskId)) return booth.id;
        }
      }
    }
    return undefined;
  }, [days, activeTaskId]);

  // 当前任务切换时自动展开其所在摊位；不干扰手动「全部收起」。
  useEffect(() => {
    if (!activeTaskBoothId) return;
    updateCollapsedRef.current(previous => {
      if (!previous.has(activeTaskBoothId)) return previous;
      const next = new Set(previous);
      next.delete(activeTaskBoothId);
      return next;
    });
  }, [activeTaskId, activeTaskBoothId]);

  function toggleBooth(boothId: string) {
    onCollapsedChange(previous => {
      const next = new Set(previous);
      if (!next.delete(boothId)) next.add(boothId);
      return next;
    });
  }

  function handlePreviewImages(product: TaskProductSummaryRow, trigger: HTMLButtonElement) {
    if (!product.images.length) return;
    const entries: FieldImageGalleryEntry[] = product.images.map((image, index) => ({
      id: `${product.id}:${index}`,
      kind: 'product',
      label: product.images.length > 1
        ? t('tmProdImageCaptionIndexed', { name: product.displayName, index: index + 1 })
        : t('tmProdImageCaption', { name: product.displayName }),
      image,
    }));
    setViewer({ entries, trigger });
  }

  if (!days.some(dayGroup => dayGroup.halls.length > 0)) {
    return isMobile ? <>{empty}</> : (
      <div className="task-management-surface task-management-table-wrap">
        <div className="task-management-table-scroll">{empty}</div>
      </div>
    );
  }

  const viewerModal = viewer && (
    <FieldImageViewer
      scope={scope}
      entries={viewer.entries}
      initialImageId={viewer.entries[0]?.id}
      restoreTo={viewer.trigger}
      onClose={() => setViewer(undefined)}
    />
  );

  if (isMobile) {
    return <>
      <div className="tm-stream tm-product-stream" aria-label={t('tmProdMobileListAria')}>
        {days.flatMap(({ day, halls }) => halls.map(hall => {
          const location = hall.hall;
          const canAddAtHall = onAddHall && location && location.canAdd !== false && !lockedDays?.includes(location.day);
          const hallName = [hall.venueName, hall.name].filter(Boolean).join(' · ') || t('commonUnspecifiedHall');
          return <section key={hall.id} className="tm-hall">
            <header className="tm-hall-header">
              <div>
                <small className="tm-hall-eyebrow">
                  {dayLabel(day)} · {hall.productCount ? t('tmProdHallCountShort', { products: hall.productCount, tasks: hall.taskCount }) : hall.emptyStatus}
                </small>
                <strong title={hallName}>{hallName}</strong>
                {hall.prefixes && <small className="tm-hall-prefixes ui-mono" title={t('tmMobBoothPrefixTitle', { prefixes: hall.prefixes })}>{t('tmGroupBoothPrefix')} {hall.prefixes}</small>}
              </div>
              {canAddAtHall && location.booths.length > 0 && (
                <Button scene="expressive" size="sm" variant="secondary" aria-label={t('tmGroupAddTaskInHallAria', { hall: hallName })} onClick={() => onAddHall(location)}>
                  <Plus size={14} />{t('tmMobAddTaskShort')}
                </Button>
              )}
            </header>
            {hall.booths.map(booth => {
              const expanded = !collapsed.has(booth.id);
              const active = activeBoothId === taskBoothGroup(booth.representativeTask.row);
              const containsActive = boothContainsActiveTask(booth, activeTaskId);
              const code = booth.code || t('commonUnmatchedBooth');
              return <article key={booth.id} className="tm-booth tm-product-booth"
                data-current={active || undefined} data-active-task={containsActive || undefined}>
                <header className="tm-booth-head">
                  <button type="button" className="tm-booth-title" aria-pressed={active} onClick={() => onSelectBooth(booth.representativeTask)}>
                    <span className="tm-booth-label">
                      <strong className="task-management-group-code ui-mono">{code}</strong>
                      {booth.boothName && <span className="tm-booth-name">{booth.boothName}</span>}
                      {booth.joined && <span className="task-management-joined-tag">{t('commonJoinedBooth')}</span>}
                      {booth.unmatched && booth.code && <span className="task-management-group-warn">{t('commonUnmapped')}</span>}
                      <ProductPriorityBadge priority={booth.highestPriority} mode={priorityMode} className="tm-product-booth-priority" />
                    </span>
                    <small className="tm-booth-stats" data-done={booth.taskCount > 0 && booth.recordedTaskCount >= booth.taskCount || undefined}>
                      {t('tmProdBoothSummaryMobile', { products: booth.productCount, pieces: booth.totalRequested })}{booth.recordedTaskCount > 0 ? t('tmProdBoothPurchasedSuffix', { purchased: booth.totalPurchased }) : ''}
                    </small>
                  </button>
                  {booth.boothInfoUrl && <a href={booth.boothInfoUrl} target="_blank" rel="noopener noreferrer" className="tm-icon"
                    aria-label={t('tmGroupOpenUrlAria', { code })} onClick={e => handleBoothLinkClick(e, booth.boothInfoUrl!, true)}>
                    <ExternalLink size={16} />
                  </a>}
                  {canAddAtHall && booth.booth && onQuickAddBooth && <button type="button" className="tm-icon" aria-label={t('tmAddCustomerForBooth', { code })}
                    onClick={e => { e.stopPropagation(); onQuickAddBooth(location, booth.booth!, booth.joined ? booth.code : undefined); }}>
                    <Plus size={17} />
                  </button>}
                  <button type="button" className="tm-icon tm-disclosure" aria-expanded={expanded} aria-label={t(expanded ? 'tmGroupToggleBoothCollapse' : 'tmGroupToggleBoothExpand', { code })}
                    onClick={e => { e.stopPropagation(); toggleBooth(booth.id); }}>
                    <ChevronDown size={16} />
                  </button>
                </header>
                {expanded && <div className="tm-product-card-list">
                  {booth.products.map(product => (
                    <TaskProductSummaryRowItem key={product.id} product={product} scope={scope} priorityMode={priorityMode}
                      activeTaskId={activeTaskId} isMobile onSelectTask={onSelectTask} onPreviewImages={handlePreviewImages} />
                  ))}
                </div>}
              </article>;
            })}
          </section>;
        }))}
      </div>
      {viewerModal}
    </>;
  }

  return <>
    <div className="task-management-surface task-management-table-wrap">
      <div className="task-management-table-scroll">
        <table aria-label={t('tmProdDesktopTableAria')} className="task-management-table task-product-table">
          <thead>
            <tr>
              <th scope="col">{t('tmProdColProductAlloc')}</th>
              <th scope="col" className="tm-product-col-price">{t('tmProdColRefPrice')}</th>
              <th scope="col" className="tm-product-col-progress">{t('tmProdColDemandProgress')}</th>
            </tr>
          </thead>
          <tbody>
            {days.map(({ day, halls }) => <Fragment key={day ?? 'undated'}>
              {halls.map(hall => {
                const hallLabel = [hall.venueName, hall.name].filter(Boolean).join(' · ') || t('commonUnspecifiedHall');
                const appliedHall = hall.hall;
                const canAddAtHall = appliedHall && appliedHall.canAdd !== false && !lockedDays?.includes(appliedHall.day);
                return <Fragment key={hall.id}>
                  <tr className="task-management-group task-management-group-hall">
                    <td colSpan={3} className="task-management-group-hall-sticky">
                      <div className="task-management-group-content">
                        <div className="task-management-group-label">
                          <strong>{hallLabel}</strong>
                          <span className="task-management-group-day-pill">{dayLabel(day)}</span>
                          {hall.prefixes && <span className="task-management-group-prefixes ui-mono">{t('tmGroupBoothPrefix')} {hall.prefixes}</span>}
                          <span className="task-management-group-meta ui-num">
                            {hall.productCount ? t('tmProdHallCountLong', { products: hall.productCount, tasks: hall.taskCount }) : hall.emptyStatus}
                          </span>
                        </div>
                        {canAddAtHall && appliedHall.booths.length > 0 && onAddHall && (
                          <button type="button" className="task-management-group-add" aria-label={t('tmGroupAddTaskInHallAria', { hall: hallLabel })} onClick={() => onAddHall(appliedHall)}>
                            <Plus size={13} aria-hidden="true" />{t('tmAddTask')}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                  {hall.booths.map(booth => {
                    const boothExpanded = !collapsed.has(booth.id);
                    const isActiveBooth = Boolean(activeBoothId && taskBoothGroup(booth.representativeTask.row) === activeBoothId);
                    const code = booth.code || t('commonUnmatchedBooth');
                    return <Fragment key={booth.id}>
                      <tr className="task-management-group task-management-group-booth" data-active-booth={isActiveBooth || undefined}
                        onClick={e => { if (!isInteractiveRowTarget(e.target)) onSelectBooth(booth.representativeTask); }}>
                        <td colSpan={3}>
                          <div className="task-management-booth-row">
                            <button type="button" className="task-management-booth-caret" aria-expanded={boothExpanded}
                              aria-label={t(boothExpanded ? 'tmGroupToggleBoothCollapse' : 'tmGroupToggleBoothExpand', { code })} onClick={() => toggleBooth(booth.id)}>
                              <ChevronRight size={14} aria-hidden="true" />
                            </button>
                            <button type="button" className="task-management-booth-select" aria-pressed={isActiveBooth}
                              onClick={() => onSelectBooth(booth.representativeTask)}>
                              <span className="task-management-booth-heading">
                                <strong className="task-management-group-code ui-mono">{code}</strong>
                                {booth.boothName && <span className="task-management-circle-name" title={booth.boothName}>{booth.boothName}</span>}
                                {booth.joined && <span className="task-management-joined-tag">{t('commonJoinedBooth')}</span>}
                                {booth.unmatched && booth.code && <span className="task-management-group-warn">{t('commonUnmapped')}</span>}
                                <ProductPriorityBadge priority={booth.highestPriority} mode={priorityMode} variant="verbose" className="task-management-group-priority" />
                              </span>
                              <span className="task-management-booth-stats ui-num">
                                <span className="task-management-group-meta">
                                  {t('tmProdBoothSummaryDesktop', { products: booth.productCount, customers: booth.customerCount, pieces: booth.totalRequested })}
                                </span>
                                {booth.recordedTaskCount > 0 && (
                                  <span className="task-management-group-recorded">{t('tmProdPurchasedPrefix')} {booth.totalPurchased}/{booth.totalRequested}</span>
                                )}
                              </span>
                            </button>
                            {booth.boothInfoUrl && <a href={booth.boothInfoUrl} target="_blank" rel="noopener noreferrer"
                              className="task-management-booth-infolink" aria-label={t('tmGroupOpenUrlAria', { code })} title={t('tmGroupOpenUrlTitle')}
                              onClick={e => handleBoothLinkClick(e, booth.boothInfoUrl!)}>
                              <ExternalLink size={13} aria-hidden="true" />
                            </a>}
                            {canAddAtHall && booth.booth && onQuickAddBooth && <button type="button" className="task-management-booth-quickadd"
                              aria-label={t('tmAddCustomerForBooth', { code: booth.code })} title={t('tmGroupAddCustomerForBoothTitle')}
                              onClick={() => onQuickAddBooth(appliedHall, booth.booth!, booth.joined ? booth.code : undefined)}>
                              <Plus size={14} aria-hidden="true" />
                            </button>}
                          </div>
                        </td>
                      </tr>
                      {boothExpanded && booth.products.map(product => (
                        <TaskProductSummaryRowItem key={product.id} product={product} scope={scope} priorityMode={priorityMode}
                          activeTaskId={activeTaskId} isMobile={false} onSelectTask={onSelectTask} onPreviewImages={handlePreviewImages} />
                      ))}
                    </Fragment>;
                  })}
                </Fragment>;
              })}
            </Fragment>)}
          </tbody>
        </table>
      </div>
    </div>
    {viewerModal}
  </>;
}
