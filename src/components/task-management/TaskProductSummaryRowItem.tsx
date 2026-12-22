import { useState, type MouseEvent } from 'react';
import { ImageOff } from 'lucide-react';
import {
  resolvePriorityDisplayTier,
  type DemandPriority,
  type EventPriorityMode,
} from '../../domain/priority.ts';
import { fieldMediaLocalUrl } from '../../lib/field-image-gallery.ts';
import type { FieldImageResource } from '../../lib/field-image-bytes.ts';
import { usePriorityDisplayStyle } from '../../lib/priority-display-style.ts';
import type { TaskManagementScope } from '../../lib/task-management.ts';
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
import '../live-field-task-card.css';

export function TaskListViewModeToggle({ value, onChange, isMobile, scene }: {
  value: TaskManagementListViewMode;
  onChange: (next: TaskManagementListViewMode) => void;
  isMobile: boolean;
  scene: AppearanceScene;
}) {
  return (
    <div className="task-management-meta-view">
      <SegmentedControl<TaskManagementListViewMode>
        fullWidth={isMobile} aria-label="列表视图切换" value={value} onValueChange={onChange}
        size="sm" scene={scene} className="task-management-view-toggle"
      >
        <SegmentedControlItem value="tasks">按任务明细</SegmentedControlItem>
        <SegmentedControlItem value="products">按商品汇总</SegmentedControlItem>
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
      aria-label={`查看 ${product.displayName} 商品图${extraCount > 0 ? `（共 ${product.images.length} 张）` : ''}`}
      title={image.alt || `查看 ${product.displayName} 商品图`}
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
  onSelectTask,
}: {
  allocations: readonly TaskProductAllocation[];
  unitLabel: string;
  priorityMode: EventPriorityMode;
  activeTaskId?: string;
  onSelectTask: (taskId: string) => void;
}) {
  const priorityDisplay = usePriorityDisplayStyle();

  return (
    <div className="tm-product-allocations" role="group" aria-label="客户分配">
      {allocations.map(allocation => {
        const isCurrent = activeTaskId === allocation.taskId;
        const statusText = allocation.pendingAllocation ? '待分配' : statusLabels[allocation.status];
        const qtyBadge = allocation.status === 'partial' && allocation.purchasedQuantity > 0
          ? `${allocation.purchasedQuantity}/${allocation.quantityRequested}`
          : `×${allocation.quantityRequested}`;
        const tooltipParts = [
          allocation.customerName,
          `需 ${allocation.quantityRequested} ${unitLabel}`,
          allocation.purchasedQuantity > 0 ? `已购 ${allocation.purchasedQuantity}` : statusText,
        ];
        if (priorityMode !== 'off' && allocation.priority !== 'normal') {
          tooltipParts.push(`优先级：${priorityDisplay.resolveLabel(allocation.priority, { mode: priorityMode, variant: 'label' })}`);
        }
        const tooltip = `${tooltipParts.join(' · ')}（点击查看/编辑任务）`;

        return (
          <button
            key={allocation.taskId}
            type="button"
            className="tm-customer-pill"
            data-status={allocation.status}
            data-current={isCurrent || undefined}
            aria-current={isCurrent ? 'true' : undefined}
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
  const priceDisplay = formatProductReferencePriceDisplay(product);
  const progressLabel = formatProductProgressLabel(product);
  const hasActiveTask = Boolean(activeTaskId && product.allocations.some(a => a.taskId === activeTaskId));
  const primaryTaskId = product.allocations[0]?.taskId;

  const titleNode = (
    <div className="tm-product-heading">
      <button
        type="button"
        className="tm-product-name-btn"
        data-productless={product.isProductless || undefined}
        onClick={() => { if (primaryTaskId) onSelectTask(primaryTaskId); }}
      >
        <strong className="tm-product-name">{product.displayName}</strong>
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
    <tr
      className="tm-product-row"
      data-has-active={hasActiveTask || undefined}
      onClick={event => {
        if (isInteractiveRowTarget(event.target)) return;
        if (primaryTaskId) onSelectTask(primaryTaskId);
      }}
    >
      <td className="tm-product-cell-main">
        <div className="tm-product-main-wrap">
          <ProductThumbnail product={product} scope={scope} onPreview={onPreviewImages} />
          <div className="tm-product-main-body">
            {titleNode}
            {pillsNode}
          </div>
        </div>
      </td>
      <td className="tm-product-cell-price">
        <span className="tm-product-price ui-mono" data-tone={priceDisplay.tone} title={priceDisplay.hint}>
          {priceDisplay.label}
        </span>
        {priceDisplay.hint && <small className="tm-product-price-hint">{priceDisplay.hint}</small>}
      </td>
      <td className="tm-product-cell-progress">
        <span className="tm-product-progress ui-num" data-status={product.progressStatus}>
          {progressLabel}
        </span>
      </td>
    </tr>
  );
}
