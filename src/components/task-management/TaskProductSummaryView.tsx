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
      label: product.images.length > 1 ? `${product.displayName} · 商品图 ${index + 1}` : `${product.displayName} · 商品图`,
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
      <div className="tm-stream tm-product-stream" aria-label="按商品汇总任务列表">
        {days.flatMap(({ day, halls }) => halls.map(hall => {
          const location = hall.hall;
          const canAddAtHall = onAddHall && location && location.canAdd !== false && !lockedDays?.includes(location.day);
          const hallName = [hall.venueName, hall.name].filter(Boolean).join(' · ') || '未指定展厅';
          return <section key={hall.id} className="tm-hall">
            <header className="tm-hall-header">
              <div>
                <small className="tm-hall-eyebrow">
                  {dayLabel(day)} · {hall.productCount ? `${hall.productCount} 种商品 · ${hall.taskCount} 项` : hall.emptyStatus}
                </small>
                <strong title={hallName}>{hallName}</strong>
                {hall.prefixes && <small className="tm-hall-prefixes ui-mono" title={`摊位前缀 ${hall.prefixes}`}>摊位前缀 {hall.prefixes}</small>}
              </div>
              {canAddAtHall && location.booths.length > 0 && (
                <Button scene="expressive" size="sm" variant="secondary" aria-label={`在${hallName}添加任务`} onClick={() => onAddHall(location)}>
                  <Plus size={14} />任务
                </Button>
              )}
            </header>
            {hall.booths.map(booth => {
              const expanded = !collapsed.has(booth.id);
              const active = activeBoothId === taskBoothGroup(booth.representativeTask.row);
              const containsActive = boothContainsActiveTask(booth, activeTaskId);
              const code = booth.code || '未匹配摊位';
              return <article key={booth.id} className="tm-booth tm-product-booth"
                data-current={active || undefined} data-active-task={containsActive || undefined}>
                <header className="tm-booth-head">
                  <button type="button" className="tm-booth-title" aria-pressed={active} onClick={() => onSelectBooth(booth.representativeTask)}>
                    <span className="tm-booth-label">
                      <strong className="task-management-group-code ui-mono">{code}</strong>
                      {booth.boothName && <span className="tm-booth-name">{booth.boothName}</span>}
                      {booth.joined && <span className="task-management-joined-tag">合摊</span>}
                      {booth.unmatched && booth.code && <span className="task-management-group-warn">未匹配地图</span>}
                      <ProductPriorityBadge priority={booth.highestPriority} mode={priorityMode} className="tm-product-booth-priority" />
                    </span>
                    <small className="tm-booth-stats" data-done={booth.taskCount > 0 && booth.recordedTaskCount >= booth.taskCount || undefined}>
                      {booth.productCount} 种商品 · 共需 {booth.totalRequested} 件{booth.recordedTaskCount > 0 ? ` · 已购 ${booth.totalPurchased}` : ''}
                    </small>
                  </button>
                  {booth.boothInfoUrl && <a href={booth.boothInfoUrl} target="_blank" rel="noopener noreferrer" className="tm-icon"
                    aria-label={`打开 ${code} 摊位资讯链接`} onClick={e => handleBoothLinkClick(e, booth.boothInfoUrl!, true)}>
                    <ExternalLink size={16} />
                  </a>}
                  {canAddAtHall && booth.booth && onQuickAddBooth && <button type="button" className="tm-icon" aria-label={`为 ${code} 添加客户需求`}
                    onClick={e => { e.stopPropagation(); onQuickAddBooth(location, booth.booth!, booth.joined ? booth.code : undefined); }}>
                    <Plus size={17} />
                  </button>}
                  <button type="button" className="tm-icon tm-disclosure" aria-expanded={expanded} aria-label={`${expanded ? '收起' : '展开'}摊位 ${code}`}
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
        <table aria-label="按商品汇总购买任务" className="task-management-table task-product-table">
          <thead>
            <tr>
              <th scope="col">商品与客户分配</th>
              <th scope="col" className="tm-product-col-price">参考单价</th>
              <th scope="col" className="tm-product-col-progress">需求 / 进度</th>
            </tr>
          </thead>
          <tbody>
            {days.map(({ day, halls }) => <Fragment key={day ?? 'undated'}>
              {halls.map(hall => {
                const hallLabel = [hall.venueName, hall.name].filter(Boolean).join(' · ') || '未指定展厅';
                const appliedHall = hall.hall;
                const canAddAtHall = appliedHall && appliedHall.canAdd !== false && !lockedDays?.includes(appliedHall.day);
                return <Fragment key={hall.id}>
                  <tr className="task-management-group task-management-group-hall">
                    <td colSpan={3} className="task-management-group-hall-sticky">
                      <div className="task-management-group-content">
                        <div className="task-management-group-label">
                          <strong>{hallLabel}</strong>
                          <span className="task-management-group-day-pill">{dayLabel(day)}</span>
                          {hall.prefixes && <span className="task-management-group-prefixes ui-mono">摊位前缀 {hall.prefixes}</span>}
                          <span className="task-management-group-meta ui-num">
                            {hall.productCount ? `${hall.productCount} 种商品 · ${hall.taskCount} 项任务` : hall.emptyStatus}
                          </span>
                        </div>
                        {canAddAtHall && appliedHall.booths.length > 0 && onAddHall && (
                          <button type="button" className="task-management-group-add" aria-label={`在${hallLabel}添加任务`} onClick={() => onAddHall(appliedHall)}>
                            <Plus size={13} aria-hidden="true" />添加任务
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                  {hall.booths.map(booth => {
                    const boothExpanded = !collapsed.has(booth.id);
                    const isActiveBooth = Boolean(activeBoothId && taskBoothGroup(booth.representativeTask.row) === activeBoothId);
                    const code = booth.code || '未匹配摊位';
                    return <Fragment key={booth.id}>
                      <tr className="task-management-group task-management-group-booth" data-active-booth={isActiveBooth || undefined}
                        onClick={e => { if (!isInteractiveRowTarget(e.target)) onSelectBooth(booth.representativeTask); }}>
                        <td colSpan={3}>
                          <div className="task-management-booth-row">
                            <button type="button" className="task-management-booth-caret" aria-expanded={boothExpanded}
                              aria-label={`${boothExpanded ? '收起' : '展开'}摊位 ${code}`} onClick={() => toggleBooth(booth.id)}>
                              <ChevronRight size={14} aria-hidden="true" />
                            </button>
                            <button type="button" className="task-management-booth-select" aria-pressed={isActiveBooth}
                              onClick={() => onSelectBooth(booth.representativeTask)}>
                              <span className="task-management-booth-heading">
                                <strong className="task-management-group-code ui-mono">{code}</strong>
                                {booth.boothName && <span className="task-management-circle-name" title={booth.boothName}>{booth.boothName}</span>}
                                {booth.joined && <span className="task-management-joined-tag">合摊</span>}
                                {booth.unmatched && booth.code && <span className="task-management-group-warn">未匹配地图</span>}
                                <ProductPriorityBadge priority={booth.highestPriority} mode={priorityMode} variant="verbose" className="task-management-group-priority" />
                              </span>
                              <span className="task-management-booth-stats ui-num">
                                <span className="task-management-group-meta">
                                  {booth.productCount} 种商品 · {booth.customerCount} 位客户 · 共 {booth.totalRequested} 件
                                </span>
                                {booth.recordedTaskCount > 0 && (
                                  <span className="task-management-group-recorded">已购 {booth.totalPurchased}/{booth.totalRequested}</span>
                                )}
                              </span>
                            </button>
                            {booth.boothInfoUrl && <a href={booth.boothInfoUrl} target="_blank" rel="noopener noreferrer"
                              className="task-management-booth-infolink" aria-label={`打开 ${code} 摊位资讯链接`} title="打开摊位资讯链接"
                              onClick={e => handleBoothLinkClick(e, booth.boothInfoUrl!)}>
                              <ExternalLink size={13} aria-hidden="true" />
                            </a>}
                            {canAddAtHall && booth.booth && onQuickAddBooth && <button type="button" className="task-management-booth-quickadd"
                              aria-label={`为 ${booth.code} 添加客户需求`} title="为此摊位添加客户需求"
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
