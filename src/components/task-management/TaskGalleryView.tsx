import { useBoothCodeDisplay } from '../BoothCodeDisplay.ts';
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { ExternalLink, ImageOff, Sparkles, ZoomIn } from 'lucide-react';
import type { EventPriorityMode } from '../../domain/priority.ts';
import { tasksPurchaseStatusLabel, useTasksMessages } from '../../i18n/tasks.ts';
import { openBoothInfoUrl } from '../../lib/booth-info-url.ts';
import { fieldMediaLocalUrl, type FieldImageGalleryEntry } from '../../lib/field-image-gallery.ts';
import { ledgerMoney } from '../../lib/field-reconciliation.ts';
import type { TaskGalleryCard } from '../../lib/task-management-gallery.ts';
import { isTaskManagementConfirmed, type TaskManagementReview } from '../../lib/task-management-review.ts';
import { isInteractiveRowTarget } from '../../lib/task-management-ux.ts';
import type { ManagedTask, TaskManagementScope } from '../../lib/task-management.ts';
import FieldCachedImage from '../FieldCachedImage.tsx';
import FieldImageViewer from '../FieldImageViewer.tsx';
import { statusLabels } from './TaskManagementViews.tsx';
import { ProductPriorityBadge } from './TaskProductSummaryRowItem.tsx';
import './task-gallery-view.css';

const DEMAND_IMAGE_BUCKET = 'stallrun-demand-images';

export type TaskGalleryViewProps = {
  cards: readonly TaskGalleryCard[];
  scope: TaskManagementScope;
  priorityMode: EventPriorityMode;
  isMobile: boolean;
  dayLabel: (day: string | null) => string;
  selected?: ReadonlySet<string>;
  activeBoothId?: string;
  activeTaskId?: string;
  review: TaskManagementReview | null;
  onSelectBooth: (task: ManagedTask) => void;
  onSelectTasks?: (tasks: ManagedTask[], checked: boolean) => void;
  onConfirmTasks?: (tasks: ManagedTask[], checked: boolean) => void;
  onFindBoothCatalog?: (boothId: string) => void;
  empty: ReactNode;
};

type ViewerState = { entries: FieldImageGalleryEntry[]; trigger: HTMLButtonElement };

function GalleryCover({ card, code, scope, onPreview, onFindBoothCatalog }: {
  card: TaskGalleryCard;
  code: string;
  scope: TaskManagementScope;
  onPreview: (card: TaskGalleryCard, trigger: HTMLButtonElement) => void;
  onFindBoothCatalog?: (boothId: string) => void;
}) {
  const { t } = useTasksMessages();
  const [failedKey, setFailedKey] = useState('');
  const image = card.coverImage;
  const imageKey = image ? image.path || image.url : '';
  const targetEventBoothId = !card.unmatched && card.representativeTask.row.boothIsMapped !== false
    ? card.representativeTask.row.eventBoothId
    : '';
  const placeholder = (
    <span className="tm-gallery-cover-placeholder">
      <ImageOff size={22} strokeWidth={1.6} aria-hidden="true" />
      <span>{t('tmGalleryNoImage')}</span>
      {!image && onFindBoothCatalog && targetEventBoothId && (
        <button
          type="button"
          className="tm-gallery-find-catalog-btn"
          data-stop-row
          title={t('cfSingleBtnTitle')}
          onClick={event => { event.stopPropagation(); onFindBoothCatalog(targetEventBoothId); }}
        >
          <Sparkles size={13} aria-hidden="true" />
          <span>{t('cfSingleBtn')}</span>
        </button>
      )}
    </span>
  );
  if (!image) return <div className="tm-gallery-cover">{placeholder}</div>;

  const label = t('tmGalleryPreviewImageAria', { code });
  const extraCount = card.images.length - 1;
  // A failed cover stays a button: the viewer can retry it and still shows the booth's other images.
  return (
    <div className="tm-gallery-cover">
      <button type="button" className="tm-gallery-cover-btn" aria-label={label} title={image.alt || label}
        onClick={event => { event.stopPropagation(); onPreview(card, event.currentTarget); }}>
        {failedKey === imageKey ? placeholder : (
          <FieldCachedImage
            resource={{ scope, bucket: DEMAND_IMAGE_BUCKET, path: image.path }}
            src={image.path ? fieldMediaLocalUrl(DEMAND_IMAGE_BUCKET, image.path) : image.url}
            alt=""
            loading="lazy"
            draggable={false}
            referrerPolicy="no-referrer"
            onError={() => setFailedKey(imageKey)}
          />
        )}
        <span className="tm-gallery-cover-zoom" aria-hidden="true"><ZoomIn size={15} /></span>
        {extraCount > 0 && <span className="tm-gallery-cover-count ui-num" aria-hidden="true">+{extraCount}</span>}
      </button>
    </div>
  );
}

function GalleryReviewCheck({ card, code, review, onConfirmTasks }: {
  card: TaskGalleryCard;
  code: string;
  review: TaskManagementReview;
  onConfirmTasks: TaskGalleryViewProps['onConfirmTasks'];
}) {
  const { t } = useTasksMessages();
  const input = useRef<HTMLInputElement>(null);
  const confirmedCount = card.tasks.filter(({ row, state }) => (
    isTaskManagementConfirmed(review, { taskId: row.taskId, version: state.version })
  )).length;
  const allConfirmed = confirmedCount === card.tasks.length;
  const mixed = confirmedCount > 0 && !allConfirmed;

  useEffect(() => {
    if (input.current) input.current.indeterminate = mixed;
  }, [mixed]);

  return (
    <label className="tm-gallery-review-check" data-review="true" data-confirmed={allConfirmed || undefined}
      data-stop-row onClick={event => event.stopPropagation()}>
      <input ref={input} type="checkbox" checked={allConfirmed} aria-label={t('tmGalleryReviewBoothAria', { code })}
        onChange={event => onConfirmTasks?.([...card.tasks], event.currentTarget.checked)} />
      <span>{t(allConfirmed ? 'tmConfirmed' : 'tmUnconfirmed')}</span>
    </label>
  );
}

function GalleryCard({ card, isActive, isSelected, scope, priorityMode, dayLabel, review, onSelectBooth, onConfirmTasks, onFindBoothCatalog, onPreview }: {
  card: TaskGalleryCard;
  isActive: boolean;
  isSelected: boolean;
  onPreview: (card: TaskGalleryCard, trigger: HTMLButtonElement) => void;
} & Pick<TaskGalleryViewProps, 'scope' | 'priorityMode' | 'dayLabel' | 'review' | 'onSelectBooth' | 'onConfirmTasks' | 'onFindBoothCatalog'>) {
  const { locale, t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const { boothInfoUrl } = card;
  const code = displayCode(card.boothCode) || t('commonUnmatchedBooth');
  const statusText = locale === 'zh-CN'
    ? statusLabels[card.purchaseStatus]
    : tasksPurchaseStatusLabel(card.purchaseStatus, locale);
  const openBooth = () => onSelectBooth(card.representativeTask);

  function handleLinkClick(event: MouseEvent<HTMLAnchorElement>) {
    event.stopPropagation();
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openBoothInfoUrl(boothInfoUrl);
  }

  return (
    <li className="tm-gallery-card" data-active={isActive || undefined} data-status={card.purchaseStatus}
      data-selected={isSelected || undefined} data-has-image={Boolean(card.coverImage) || undefined}
      onClick={event => { if (!isInteractiveRowTarget(event.target)) openBooth(); }}>
      <GalleryCover card={card} code={code} scope={scope} onPreview={onPreview} onFindBoothCatalog={onFindBoothCatalog} />
      <div className="tm-gallery-body">
        <div className="tm-gallery-meta">
          <ProductPriorityBadge priority={card.priority} mode={priorityMode} />
          <strong className="tm-gallery-code ui-mono">{code}</strong>
          <span className="tm-gallery-day">{dayLabel(card.day)}</span>
          {card.hallName && (
            <span className="tm-gallery-hall" title={[card.venueName, card.hallName].filter(Boolean).join(' · ')}>{card.hallName}</span>
          )}
          <span className="task-management-status" data-status={card.purchaseStatus}>{statusText}</span>
        </div>

        <div className="tm-gallery-heading">
          <h4>
            <button type="button" className="tm-gallery-title" aria-pressed={isActive}
              aria-label={t('tmGalleryOpenBoothAria', { code: card.boothName ? `${code} ${card.boothName}` : code })}
              onClick={openBooth}>
              {card.boothName ?? code}
            </button>
          </h4>
          {card.joined && <span className="task-management-joined-tag">{t('commonJoinedBooth')}</span>}
          {card.unmatched && card.boothCode && <span className="task-management-group-warn">{t('commonUnmapped')}</span>}
          {boothInfoUrl && (
            <a href={boothInfoUrl} target="_blank" rel="noopener noreferrer" className="tm-gallery-link"
              aria-label={t('tmGroupOpenUrlAria', { code })} title={t('tmGroupOpenUrlTitle')} onClick={handleLinkClick}>
              <ExternalLink size={14} aria-hidden="true" />
            </a>
          )}
        </div>

        {card.noteSnippet && <p className="tm-gallery-note">{card.noteSnippet}</p>}

        <div className="tm-gallery-summary">
          <strong className="tm-gallery-budget ui-mono" data-pending={card.plannedMinor === null || undefined}>
            {card.plannedMinor !== null ? ledgerMoney(card.plannedMinor) : t('tmGalleryBudgetPending')}
          </strong>
          {/* Some items have no reference price yet, so the sum above is only a lower bound. */}
          {card.plannedMinor !== null && card.plannedUnknownCount > 0 && (
            <span className="tm-gallery-budget-rest">+ {t('tmGalleryBudgetPending')}</span>
          )}
          <span className="tm-gallery-qty ui-num">
            {t('tmGalleryItemQtyMeta', { items: card.itemCount, qty: card.totalRequested })}
          </span>
        </div>

        {card.customers.length > 0 && (
          <ul className="tm-gallery-customers" aria-label={t('tmGalleryCustomersAria')}>
            {card.customers.map(name => (
              <li key={name} title={name}>
                <span className="tm-gallery-customer-initial" aria-hidden="true">{[...name][0]}</span>
                <span className="tm-gallery-customer-name">{name}</span>
              </li>
            ))}
          </ul>
        )}

        {review && (
          <div className="tm-gallery-footer">
            <GalleryReviewCheck card={card} code={code} review={review} onConfirmTasks={onConfirmTasks} />
          </div>
        )}
      </div>
    </li>
  );
}

export default function TaskGalleryView({
  cards, scope, priorityMode, isMobile, dayLabel, selected, activeBoothId, activeTaskId,
  review, onSelectBooth, onConfirmTasks, onFindBoothCatalog, empty,
}: TaskGalleryViewProps) {
  const { t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const [viewer, setViewer] = useState<ViewerState>();

  if (cards.length === 0) {
    return isMobile ? <>{empty}</> : <div className="task-management-surface tm-gallery-empty-surface">{empty}</div>;
  }

  function handlePreview(card: TaskGalleryCard, trigger: HTMLButtonElement) {
    const code = displayCode(card.boothCode) || t('commonUnmatchedBooth');
    const entries = card.images.map(({ image, kind }, index): FieldImageGalleryEntry => ({
      id: `${card.boothId}:${index}`,
      kind,
      label: card.images.length > 1
        ? t('tmGalleryImageCaption', { code, index: index + 1 })
        : t('tmGalleryImageCaptionSingle', { code }),
      image,
    }));
    if (entries.length) setViewer({ entries, trigger });
  }

  return <>
    <div className="tm-gallery-wrap">
      <div className="tm-gallery-scroll">
        <ul className="tm-gallery-grid" aria-label={t('tmGalleryAria')}>
          {cards.map(card => (
            <GalleryCard
              key={card.boothId}
              card={card}
              isActive={card.boothId === activeBoothId || card.tasks.some(({ row }) => row.taskId === activeTaskId)}
              isSelected={Boolean(selected?.size) && card.tasks.every(({ row }) => selected?.has(row.taskId))}
              scope={scope}
              priorityMode={priorityMode}
              dayLabel={dayLabel}
              review={review}
              onSelectBooth={onSelectBooth}
              onConfirmTasks={onConfirmTasks}
              onFindBoothCatalog={onFindBoothCatalog}
              onPreview={handlePreview}
            />
          ))}
        </ul>
      </div>
    </div>
    {viewer && (
      <FieldImageViewer
        scope={scope}
        entries={viewer.entries}
        initialImageId={viewer.entries[0]?.id}
        restoreTo={viewer.trigger}
        onClose={() => setViewer(undefined)}
      />
    )}
  </>;
}
