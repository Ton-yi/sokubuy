import { useBoothCodeDisplay } from '../BoothCodeDisplay.ts';
import { useState, type MouseEvent } from 'react';
import { GalleryVertical, ImageOff, Rows3, Tag } from 'lucide-react';
import {
  resolvePriorityDisplayTier,
  type DemandPriority,
  type EventPriorityMode,
} from '../../domain/priority.ts';
import { fieldMediaLocalUrl } from '../../lib/field-image-gallery.ts';
import type { FieldImageResource } from '../../lib/field-image-bytes.ts';
import { usePriorityDisplayStyle } from '../../lib/priority-display-style.ts';
import type { TaskManagementScope } from '../../lib/task-management.ts';
import { customerAvatarTone } from '../../lib/task-management-booth-summary.ts';
import {
  formatProductProgressLabel,
  formatProductReferencePriceDisplay,
  type TaskManagementListViewMode,
  type TaskProductAllocation,
  type TaskProductSummaryRow,
} from '../../lib/task-management-product-view.ts';
import { isInteractiveRowTarget } from '../../lib/task-management-ux.ts';
import type { AppearanceScene } from '../../lib/appearance.ts';
import { SegmentedControl, SegmentedControlItem } from '../../ui/index.ts';
import FieldCachedImage from '../FieldCachedImage.tsx';
import { statusLabels } from './TaskManagementViews.tsx';
import { tasksPurchaseStatusLabel, useTasksMessages } from '../../i18n/tasks.ts';
import '../live-field-task-card.css';

export function TaskListViewModeToggle({ value, onChange, isMobile, scene }: {
  value: TaskManagementListViewMode;
  onChange: (next: TaskManagementListViewMode) => void;
  isMobile: boolean;
  scene: AppearanceScene;
}) {
  const { t } = useTasksMessages();
  return (
    <div className="task-management-meta-view">
      <SegmentedControl<TaskManagementListViewMode>
        fullWidth={isMobile} aria-label={t('tmProdViewSwitchAria')} value={value} onValueChange={onChange}
        size="sm" scene={scene} className="task-management-view-toggle"
      >
        <SegmentedControlItem value="tasks"><Rows3 size={14} aria-hidden="true" /><span>{t('tmProdViewByTask')}</span></SegmentedControlItem>
        <SegmentedControlItem value="products"><Tag size={14} aria-hidden="true" /><span>{t('tmProdViewByProduct')}</span></SegmentedControlItem>
        <SegmentedControlItem value="gallery"><GalleryVertical size={14} aria-hidden="true" /><span>{t('tmProdViewGallery')}</span></SegmentedControlItem>
      </SegmentedControl>
    </div>
  );
}

export function ProductPriorityBadge({
  priority,
  mode,
  variant = 'short',
  className,
}: {
  priority?: DemandPriority;
  mode: EventPriorityMode;
  variant?: 'short' | 'verbose';
  className?: string;
}) {
  const ctx = usePriorityDisplayStyle();
  if (mode === 'off' || !priority || priority === 'normal') return null;
  const tier = resolvePriorityDisplayTier(priority, mode, ctx.style, ctx.locale);
  const label = ctx.resolveLabel(priority, { mode, variant });
  return (
    <span
      className={className ? `field-priority-pill ${className}` : 'field-priority-pill'}
      data-priority={priority}
      data-tone={tier.tone}
    >
      {label}
    </span>
  );
}

function ProductThumbnail({
  product,
  scope,
  onPreview,
}: {
  product: TaskProductSummaryRow;
  scope: TaskManagementScope;
  onPreview: (product: TaskProductSummaryRow, trigger: HTMLButtonElement) => void;
}) {
  const { t } = useTasksMessages();
  const image = product.thumbnailImage;
  const imageKey = image ? (image.path || image.url || '') : '';
  const [failedKey, setFailedKey] = useState<string>('');
  if (!image || !imageKey) return null;

  const failed = failedKey === imageKey;
  const resource: FieldImageResource = {
    scope,
    bucket: 'stallrun-demand-images',
    path: image.path,
  };
  const src = image.path ? fieldMediaLocalUrl('stallrun-demand-images', image.path) : image.url;
  const extraCount = product.images.length - 1;

  return (
    <button
      type="button"
      className="tm-product-thumb"
      aria-label={extraCount > 0 ? t('tmProdViewImageAria', { name: product.displayName, count: product.images.length }) : t('tmProdViewImageSingleAria', { name: product.displayName })}
      title={image.alt || t('tmProdViewImageSingleAria', { name: product.displayName })}
      onClick={event => {
        event.stopPropagation();
        onPreview(product, event.currentTarget);
      }}
    >
      {failed ? (
        <span className="tm-product-thumb-fallback" aria-hidden="true">
          <ImageOff size={14} />
        </span>
      ) : (
        <FieldCachedImage
          resource={resource}
          src={src}
          alt=""
          loading="lazy"
          draggable={false}
          referrerPolicy="no-referrer"
          onError={() => setFailedKey(imageKey)}
        />
      )}
      {extraCount > 0 && <span className="tm-product-thumb-count ui-num">+{extraCount}</span>}
    </button>
  );
}

function CustomerAllocationPills({
  allocations,
  unitLabel,
  priorityMode,
  activeTaskId,
  colored,
  onSelectTask,
}: {
  allocations: readonly TaskProductAllocation[];
  unitLabel: string;
  priorityMode: EventPriorityMode;
  activeTaskId?: string;
  /** Desktop cards give each client the same colour as the avatars in the task list. */
  colored: boolean;
  onSelectTask: (taskId: string) => void;
}) {
  const { locale, t } = useTasksMessages();
  const priorityDisplay = usePriorityDisplayStyle();

  return (
    <div className="tm-product-allocations" role="group" aria-label={t('tmProdCustomerAllocAria')}>
      {allocations.map(allocation => {
        const isCurrent = activeTaskId === allocation.taskId;
        const statusText = allocation.pendingAllocation
          ? t('commonPendingAllocation')
          : (locale === 'zh-CN' ? statusLabels[allocation.status] : tasksPurchaseStatusLabel(allocation.status, locale));
        const qtyBadge = allocation.status === 'partial' && allocation.purchasedQuantity > 0
          ? `${allocation.purchasedQuantity}/${allocation.quantityRequested}`
          : `×${allocation.quantityRequested}`;
        const tooltipParts = [
          allocation.customerName,
          t('tmProdAllocRequested', { qty: allocation.quantityRequested, unit: unitLabel }),
          allocation.purchasedQuantity > 0 ? t('tmProdAllocPurchased', { qty: allocation.purchasedQuantity }) : statusText,
        ];
        if (priorityMode !== 'off' && allocation.priority !== 'normal') {
          tooltipParts.push(t('tmProdAllocPriority', { label: priorityDisplay.resolveLabel(allocation.priority, { mode: priorityMode, variant: 'label' }) }));
        }
        const tooltip = t('tmProdAllocTooltip', { parts: tooltipParts.join(' · ') });

        return (
          <button
            key={allocation.taskId}
            type="button"
            className="tm-customer-pill"
            data-status={allocation.status}
            data-current={isCurrent || undefined}
            aria-current={isCurrent ? 'true' : undefined}
            data-runner-tone={colored ? customerAvatarTone(allocation.customerName) : undefined}
            title={tooltip}
            onClick={(event: MouseEvent<HTMLButtonElement>) => {
              event.stopPropagation();
              onSelectTask(allocation.taskId);
            }}
          >
            <span className="tm-customer-pill-dot" aria-hidden="true" />
            <span className="tm-customer-pill-name">{allocation.customerName}</span>
            <span className="tm-customer-pill-qty ui-mono">{qtyBadge}</span>
          </button>
        );
      })}
    </div>
  );
}

type RowProps = {
  product: TaskProductSummaryRow;
  scope: TaskManagementScope;
  priorityMode: EventPriorityMode;
  activeTaskId?: string;
  isMobile: boolean;
  onSelectTask: (taskId: string) => void;
  onPreviewImages: (product: TaskProductSummaryRow, trigger: HTMLButtonElement) => void;
};

export function TaskProductSummaryRowItem({
  product,
  scope,
  priorityMode,
  activeTaskId,
  isMobile,
  onSelectTask,
  onPreviewImages,
}: RowProps) {
  const { locale, t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const rawPriceDisplay = formatProductReferencePriceDisplay(product);
  const priceDisplay = locale === 'zh-CN'
    ? rawPriceDisplay
    : (() => {
        const unpricedHint = product.unpricedCount > 0
          ? t('teMcFooterUnknown', { count: product.unpricedCount })
          : undefined;
        if (product.priceConflict && product.referencePrices.length > 1) {
          return {
            ...rawPriceDisplay,
            hint: unpricedHint ? `${t('tmProdPriceConflict')} · ${unpricedHint}` : t('tmProdPriceConflict'),
          };
        }
        return {
          ...rawPriceDisplay,
          label: rawPriceDisplay.label === '¥0 無料'
            ? t('tmProdFreePrice')
            : rawPriceDisplay.label === '待补价'
              ? t('tmProdPendingPriceLabel')
              : rawPriceDisplay.label,
          ...(unpricedHint ? { hint: unpricedHint } : {}),
        };
      })();
  const unit = product.unitLabel || t('commonUnitPieces');
  const progressLabel = locale === 'zh-CN'
    ? formatProductProgressLabel(product)
    : product.progressStatus === 'unavailable'
      ? t('tmProdProgressSoldOut', { qty: product.totalRequested, unit })
      : (product.hasPendingAllocation || product.unallocatedPurchased > 0)
        ? t('tmProdProgressPendingAlloc', { qty: product.totalRequested, unit, boothQty: product.unallocatedPurchased })
        : product.totalPurchased > 0
          ? t('tmProdProgressPurchased', { purchased: product.totalPurchased, qty: product.totalRequested, unit })
          : t('tmProdProgressRequestedOnly', { qty: product.totalRequested, unit });
  const displayName = locale === 'zh-CN' ? product.displayName : (product.isProductless ? t('commonPureBoothTask') : product.displayName);
  const hasActiveTask = Boolean(activeTaskId && product.allocations.some(a => a.taskId === activeTaskId));
  const primaryTaskId = product.allocations[0]?.taskId;

  const titleNode = (
    <div className="tm-product-heading">
      <button
        type="button"
        className="tm-product-name-btn"
        aria-label={[displayCode(product.allocations[0]?.task.row.boothCode), displayName].filter(Boolean).join(' · ')}
        data-productless={product.isProductless || undefined}
        onClick={() => { if (primaryTaskId) onSelectTask(primaryTaskId); }}
      >
        <strong className="tm-product-name">{displayName}</strong>
      </button>
      <ProductPriorityBadge priority={product.highestPriority} mode={priorityMode} />
    </div>
  );

  const pillsNode = (
    <CustomerAllocationPills
      allocations={product.allocations}
      unitLabel={product.unitLabel}
      priorityMode={priorityMode}
      activeTaskId={activeTaskId}
      colored={!isMobile}
      onSelectTask={onSelectTask}
    />
  );

  if (isMobile) {
    return (
      <div className="tm-product-card" data-has-active={hasActiveTask || undefined}>
        <div className="tm-product-card-top">
          <ProductThumbnail product={product} scope={scope} onPreview={onPreviewImages} />
          <div className="tm-product-card-main">
            {titleNode}
            <div className="tm-product-card-metrics">
              <span className="tm-product-price ui-mono" data-tone={priceDisplay.tone} title={priceDisplay.hint}>
                {priceDisplay.label}
              </span>
              <span className="tm-product-progress ui-num" data-status={product.progressStatus}>
                {progressLabel}
              </span>
            </div>
            {priceDisplay.hint && <small className="tm-product-price-hint">{priceDisplay.hint}</small>}
          </div>
        </div>
        {pillsNode}
      </div>
    );
  }

  return (
    <li
      className="tm-product-row"
      data-has-active={hasActiveTask || undefined}
      onClick={event => {
        if (isInteractiveRowTarget(event.target)) return;
        if (primaryTaskId) onSelectTask(primaryTaskId);
      }}
    >
      <div className="tm-product-main-wrap">
        <ProductThumbnail product={product} scope={scope} onPreview={onPreviewImages} />
        <div className="tm-product-main-body">
          {titleNode}
          {pillsNode}
        </div>
      </div>
      <div className="tm-product-cell-price">
        <span className="task-management-sr">{t('tmProdColRefPrice')}</span>
        <span className="tm-product-price ui-mono" data-tone={priceDisplay.tone} title={priceDisplay.hint}>
          {priceDisplay.label}
        </span>
        {priceDisplay.hint && <small className="tm-product-price-hint">{priceDisplay.hint}</small>}
      </div>
      <div className="tm-product-cell-progress">
        <span className="task-management-sr">{t('tmProdColDemandProgress')}</span>
        <span className="tm-product-progress ui-num" data-status={product.progressStatus}>
          {progressLabel}
        </span>
      </div>
    </li>
  );
}
