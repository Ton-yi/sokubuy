import { useBoothCodeDisplay } from '../BoothCodeDisplay.ts';
import { useEffect, useState, type MutableRefObject, useMemo, useRef } from 'react';
import { ExternalLink, Lock, Undo2, ChevronRight, Trash2, X, Plus, RotateCw, Sparkles } from 'lucide-react';
import {
  type CustomerPortalExternalImage, type CustomerPortalLockReason,
  type CustomerPortalTask, type CustomerPortalFieldPolicy, type CustomerPortalInfo,
  CustomerPortalAccessError, CustomerPortalConflictError, CustomerPortalLockedError,
  CustomerPortalPolicyError, CustomerPortalReadOnlyError,
} from '../../lib/customer-portal.ts';
import {
  Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Popover,
  PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger,
} from '../../ui/index.ts';
import type { AppearanceScene } from '../../lib/appearance.ts';
import type { DemandPriority } from '../../domain/priority.ts';
import type { ManagedTask } from '../../lib/task-management.ts';
import { PortalDemandImages } from '../PortalDemandImages.tsx';
import type { BoothExistingProduct } from '../../lib/booth-product-catalog.ts';
import {
  type EditSession, type PortalActions, EMPTY_QUICK_PRESETS, money,
  dayLabel, formatTime, taskStatus, demandPreviewItems,
} from './portal-model.ts';
import {
  portalExecutionLabels, portalLockReasonText, portalPriorityLabel, portalPriorityShortLabel,
  portalStatusLabels, usePortalMessages,
} from '../../i18n/portal.ts';
import { TaskEditor } from './PortalDemandEditor.tsx';
import { operationId } from '../../lib/id.ts';
import { usePriorityDisplayStyle } from '../../lib/priority-display-style.ts';
import '../live-field-task-card.css';
import '../task-priority-picker.css';

export function LockReasonPopover({ scene: portalScene, reason, itemName }: { scene: AppearanceScene; reason: CustomerPortalLockReason | null; itemName: string }) {
  const { locale, t } = usePortalMessages();
  const label = portalLockReasonText(reason, locale) || t('lockDefault');
  return <Popover>
    <PopoverTrigger className="customer-portal__lock-trigger" aria-label={t('lockTriggerAria', { item: itemName })} title={t('lockTriggerTitle')}>
      <Lock size={14} aria-hidden="true" />
    </PopoverTrigger>
    <PopoverContent scene={portalScene} side="top" align="end" className="max-w-[260px]">
      <PopoverTitle>{t('lockPopoverTitle')}</PopoverTitle>
      <PopoverDescription>{label}</PopoverDescription>
    </PopoverContent>
  </Popover>;
}

export function ImageStrip({ images, label }: { images: readonly CustomerPortalExternalImage[]; label: string }) {
  const { t } = usePortalMessages();
  if (!images.length) return null;
  return <section className="customer-portal-detail__section" aria-label={label}>
    <h3>{label}</h3>
    <div className="customer-portal-detail__images">
      {images.map((image, index) => <a key={image.url} href={image.url} target="_blank" rel="noopener noreferrer"
        referrerPolicy="no-referrer" className="customer-portal-detail__image" aria-label={t('imageOpenNewWindowAria', { label, index: index + 1 })}>
        <img src={image.url} alt={`${label} ${index + 1}`} loading="lazy" decoding="async" referrerPolicy="no-referrer" />
      </a>)}
    </div>
  </section>;
}

export function BoothInfoLink({ url, label }: { url: string | null | undefined; label: string }) {
  if (!url) return null;
  return <a href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" className="customer-portal-detail__circle-link">
    <span>{label}</span><ExternalLink size={12} aria-hidden="true" />
  </a>;
}

export function WithdrawDialog({ scene: portalScene, task, open, onOpenChange, onConfirm }: {
  scene: AppearanceScene;
  task?: CustomerPortalTask;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (task: CustomerPortalTask) => Promise<string | null>;
}) {
  const { t } = usePortalMessages();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (open) setError(''); }, [open]);

  async function confirm() {
    if (!task || busy) return;
    setBusy(true);
    setError('');
    const message = await onConfirm(task);
    setBusy(false);
    if (message === null) onOpenChange(false);
    else setError(message);
  }

  return <Dialog open={open} onOpenChange={next => { if (!busy) onOpenChange(next); }}>
    <DialogContent size="sm" scene={portalScene} closeLabel={t('withdrawCloseAria')}>
      <DialogHeader>
        <DialogTitle>{t('withdrawDialogTitle')}</DialogTitle>
        <DialogDescription>
          {t('withdrawDialogDesc', { item: task?.itemName ?? t('withdrawFallbackItem') })}
        </DialogDescription>
      </DialogHeader>
      {error && <p className="customer-portal-detail__error" role="alert">{error}</p>}
      <DialogFooter>
        <Button variant="ghost" size="md" scene={portalScene} disabled={busy} onClick={() => onOpenChange(false)}>{t('cancelBtn')}</Button>
        <Button variant="danger" size="md" scene={portalScene} loading={busy} onClick={() => void confirm()}>
          <Undo2 size={14} aria-hidden="true" />{t('withdrawConfirmBtn')}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

export function TaskDetail({ scene: portalScene, compact, task, existingProducts, managed, portal, canEdit, canRemove, fieldPolicy, editSessions, actions, onClose, onOpenBooth, onSaved, onRequestWithdraw, onDirtyChange }: {
  scene: AppearanceScene;
  compact: boolean;
  task: CustomerPortalTask;
  existingProducts: readonly BoothExistingProduct[];
  managed: ManagedTask;
  portal: CustomerPortalInfo;
  canEdit: boolean;
  canRemove: boolean;
  fieldPolicy: CustomerPortalFieldPolicy;
  editSessions: MutableRefObject<Map<string, EditSession>>;
  actions: PortalActions;
  onClose: () => void;
  onOpenBooth: () => void;
  onSaved: (taskId: string, message: string) => void;
  onRequestWithdraw: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const { locale, t } = usePortalMessages();
  const displayCode = useBoothCodeDisplay();
  const priorityDisplay = usePriorityDisplayStyle();
  const statusLabels = portalStatusLabels(locale);
  const executionLabels = portalExecutionLabels(locale);
  const status = taskStatus(managed, task);
  const editable = canEdit && !task.locked;
  const purchase = task.purchase;
  const unit = task.unitLabel ? ` ${task.unitLabel}` : '';
  const requestImages = task.externalImages.filter(image => image.source === 'request');
  const boothImages = task.externalImages.filter(image => image.source === 'booth');
  const boothCode = displayCode(task.boothCode);
  const taskPriorityTier = priorityDisplay.resolveTier(task.priority, { mode: portal.priorityMode, style: portal.priorityDisplayStyle, locale });
  const taskPriorityText = priorityDisplay.style.preset === 'standard'
    ? portalPriorityLabel(task.priority, locale)
    : taskPriorityTier.label;

  return <div className="customer-portal-detail" data-ui-scene={portalScene}>
    <header className="customer-portal-detail__head">
      <div className="customer-portal-detail__badges">
        <button type="button" className="customer-portal-detail__booth-pill" onClick={onOpenBooth}
          aria-label={t('viewBoothAllAria', { code: boothCode || t('unmatchedBooth') })}>
          <span className="ui-mono">{boothCode || t('unmatchedBooth')}</span>
          {task.joinedBoothCodes && <span className="customer-portal-detail__tag">{t('joinedBoothTag')}</span>}
          <ChevronRight size={13} aria-hidden="true" />
        </button>
        <span className="customer-portal__status" data-status={status}>{statusLabels[status]}</span>
        {portal.priorityMode !== 'off' && task.priority !== 'normal' && (
          <span className="customer-portal__priority" data-priority={task.priority} data-tone={taskPriorityTier.tone}>{taskPriorityText}</span>
        )}
      </div>
      {!compact && <Button variant="ghost" size="icon" scene={portalScene} className="customer-portal-detail__close size-8" aria-label={t('closeDetailAria')} onClick={onClose}>
        <X size={15} aria-hidden="true" />
      </Button>}
    </header>
    <div className="customer-portal-detail__identity">
      <h2 className="customer-portal-detail__title">{task.itemName}</h2>
      {task.boothInfoUrl ? <BoothInfoLink url={task.boothInfoUrl} label={task.boothName || t('addBoothInfoLinkFallback')} />
        : task.boothName && <p className="customer-portal-detail__circle">{task.boothName}</p>}
      <p className="customer-portal-detail__location ui-num">
        {[dayLabel(task.eventDay, portal.days, locale), task.venueName, task.hallName].filter(Boolean).join(' · ')}
      </p>
    </div>

    {/* The price and the quantity are separate spans, so a long amount wraps between them and never inside one. */}
    <section className="customer-portal-detail__compare" aria-label={t('compareAria')}>
      <div>
        <span className="customer-portal-detail__compare-label">{t('compareOriginalLabel')}</span>
        <strong className="ui-mono"><span>{money(task.referenceUnitPriceMinor)}</span> <span>× {task.quantityRequested}{unit}</span></strong>
        <small className="ui-num">{task.maxUnitPriceMinor != null ? t('compareMaxPrice', { amount: money(task.maxUnitPriceMinor) }) : t('compareNoMaxPrice')}</small>
      </div>
      <div data-status={status}>
        <span className="customer-portal-detail__compare-label">{t('compareResultLabel')}</span>
        {purchase ? <>
          <strong className="ui-mono"><span>{money(purchase.unitPriceMinor)}</span> <span>× {purchase.quantity}{unit}</span></strong>
          <small className="ui-num">{t('comparePurchaseMeta', { status: statusLabels[status], amount: money(purchase.amountMinor), time: formatTime(purchase.recordedAt, locale) })}</small>
        </> : status === 'pending_allocation' ? <>
          <strong>{statusLabels.pending_allocation}</strong>
          <small data-kind="hint">{t('comparePendingAllocHint')}</small>
        </> : <>
          <strong>{task.provisional ? statusLabels[task.provisional] : executionLabels[task.executionStatus]}</strong>
          <small data-kind="hint">{task.provisional ? t('compareProvisionalHint') : t('compareNotRecordedHint')}</small>
        </>}
      </div>
    </section>

    {task.locked && <p className="customer-portal-detail__lock" role="status">
      <Lock size={14} aria-hidden="true" /><span>{portalLockReasonText(task.lockReason, locale) || t('lockDefault')}</span>
    </p>}
    {(!editable || fieldPolicy.note === 'hidden') && task.note && <section className="customer-portal-detail__section" aria-label={t('sectionNote')}>
      <h3>{t('sectionNote')}</h3>
      <p className="customer-portal-detail__note">{task.note}</p>
    </section>}
    <ImageStrip images={requestImages} label={t('sectionProductImages')} />
    <ImageStrip images={boothImages} label={t('sectionCatalogImages')} />
    {!editable && task.demandImages.length > 0 && <section className="customer-portal-detail__section" aria-label={t('sectionDemandImages')}>
      <h3>{t('sectionDemandImages')}</h3>
      <PortalDemandImages images={task.demandImages} signedUrls={actions.signedUrls} failedPaths={actions.failedImagePaths}
        onImageError={actions.onImageError} onRetry={actions.onRetryImage}
        onPreview={index => actions.onOpenPreview(task.itemName, demandPreviewItems(task.demandImages, locale), index)} />
    </section>}

    {editable && <TaskEditor scene={portalScene} key={task.taskId} task={task} existingProducts={existingProducts}
      productQuickPresets={portal.showProductQuickPresets ? portal.productQuickPresets : EMPTY_QUICK_PRESETS}
      draft={actions.getEditDraft(task.taskId)} fieldPolicy={fieldPolicy}
      priorityMode={portal.priorityMode} allowedPriorities={portal.allowedPriorities}
      sessions={editSessions} actions={actions} onSaved={onSaved} onDirtyChange={onDirtyChange} />}
    {editable && canRemove && <div className="customer-portal-detail__withdraw">
      <div>
        <strong>{t('withdrawPromptTitle')}</strong>
        <p>{t('withdrawPromptDesc')}</p>
      </div>
      <Button variant="danger" size="sm" scene={portalScene} onClick={onRequestWithdraw}>
        <Trash2 size={13} aria-hidden="true" />{t('withdrawConfirmBtn')}
      </Button>
    </div>}
  </div>;
}

function BoothPrioritySection({ scene: portalScene, task, boothTasks, portal, canEdit, actions, onBoothPriorityUpdated }: {
  scene: AppearanceScene;
  task: CustomerPortalTask;
  boothTasks: readonly CustomerPortalTask[];
  portal: CustomerPortalInfo;
  canEdit: boolean;
  actions: PortalActions;
  onBoothPriorityUpdated: (message: string) => void;
}) {
  const { locale, t } = usePortalMessages();
  const priorityDisplay = usePriorityDisplayStyle();
  const formatPriorityFull = (tier: DemandPriority) => priorityDisplay.style.preset === 'standard'
    ? portalPriorityLabel(tier, locale)
    : priorityDisplay.resolveTier(tier, { mode: portal.priorityMode, style: portal.priorityDisplayStyle, locale }).label;
  const formatPriorityShort = (tier: DemandPriority) => priorityDisplay.style.preset === 'standard'
    ? portalPriorityShortLabel(tier, locale)
    : priorityDisplay.resolveTier(tier, { mode: portal.priorityMode, style: portal.priorityDisplayStyle, locale }).label;
  const allowedPriorities = portal.allowedPriorities;
  const editableTasks = useMemo(() => boothTasks.filter(item => !item.priorityLocked), [boothTasks]);
  const lockedCount = boothTasks.length - editableTasks.length;
  const [busy, setBusy] = useState<DemandPriority | null>(null);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const request = useRef<AbortController>(undefined);
  const pendingOpRef = useRef<{ key: string; id: string } | null>(null);
  useEffect(() => () => { request.current?.abort(); }, []);
  useEffect(() => { setError(''); setConflict(false); pendingOpRef.current = null; }, [task.eventBoothId, task.eventDay]);

  const priorityCounts = new Map<DemandPriority, number>();
  for (const item of boothTasks) priorityCounts.set(item.priority, (priorityCounts.get(item.priority) ?? 0) + 1);
  const uniquePriorities = [...priorityCounts.keys()];
  const currentPriority: DemandPriority | null = uniquePriorities.length === 1 ? uniquePriorities[0] : null;
  const mixed = uniquePriorities.length > 1;

  const interactive = canEdit && editableTasks.length > 0;

  async function choose(tier: DemandPriority) {
    if (!interactive || busy) return;
    setError('');
    setConflict(false);
    const expectedVersions = Object.fromEntries(editableTasks.map(item => [item.taskId, item.taskVersion]));
    const payloadKey = JSON.stringify([task.eventBoothId, task.eventDay ?? null, tier, expectedVersions]);
    const opId = pendingOpRef.current?.key === payloadKey ? pendingOpRef.current.id : operationId();
    pendingOpRef.current = { key: payloadKey, id: opId };
    const controller = new AbortController();
    request.current?.abort();
    request.current = controller;
    setBusy(tier);
    try {
      await actions.updateBoothPriority({
        operationId: opId,
        eventBoothId: task.eventBoothId,
        eventDay: task.eventDay ?? null,
        priority: tier,
        expectedVersions,
      }, controller.signal);
      if (controller.signal.aborted) return;
      pendingOpRef.current = null;
      onBoothPriorityUpdated(t('boothPriorityUpdated', { label: formatPriorityFull(tier) }));
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof CustomerPortalConflictError) {
        pendingOpRef.current = null;
        setConflict(true);
        actions.reload();
        return;
      }
      if (cause instanceof CustomerPortalLockedError || cause instanceof CustomerPortalAccessError
        || cause instanceof CustomerPortalPolicyError || cause instanceof CustomerPortalReadOnlyError) {
        pendingOpRef.current = null;
      }
      setError(actions.reportError(cause));
    } finally {
      if (request.current === controller) request.current = undefined;
      if (!controller.signal.aborted) setBusy(null);
    }
  }

  const readOnlyLabel = !canEdit
    ? (portalLockReasonText(portal.writeLockReason, locale) || t('boothPriorityReadOnlyFallback'))
    : editableTasks.length === 0
      ? t('boothPriorityAllLocked')
      : '';

  return <section className="customer-portal-detail__section customer-portal-detail__booth-priority" aria-label={t('boothPriorityTitle')}>
    <div className="customer-portal-detail__priority-head">
      <h3>{t('boothPriorityTitle')}</h3>
      {mixed && <span className="customer-portal-detail__priority-mixed" aria-label={t('boothPriorityMixedAria')}>{t('boothPriorityMixed')}</span>}
    </div>
    <div className="customer-portal-detail__priority-pills" data-count={allowedPriorities.length} role="group" aria-label={t('boothPriorityGroupAria')}>
      {allowedPriorities.map(tier => {
        const active = currentPriority === tier;
        const loading = busy === tier;
        const resolved = priorityDisplay.resolveTier(tier, { mode: portal.priorityMode, style: portal.priorityDisplayStyle, locale });
        return <button key={tier} type="button" className="customer-portal-detail__priority-pill" data-tier={tier}
          data-tone={resolved.tone} title={formatPriorityFull(tier)}
          data-active={active || undefined} data-busy={loading || undefined}
          aria-pressed={active} aria-label={t('boothPrioritySetAria', { label: formatPriorityFull(tier) })}
          disabled={!interactive || busy !== null}
          onClick={() => void choose(tier)}>
          <span>{formatPriorityShort(tier)}</span>
          {loading && <RotateCw size={12} aria-hidden="true" data-spinning="true" />}
        </button>;
      })}
    </div>
    {interactive ? <p className="customer-portal-detail__hint">
      {t('boothPriorityHint')}
      {lockedCount > 0 && t('boothPriorityLockedSuffix', { count: lockedCount })}
    </p> : <p className="customer-portal-detail__hint" role="status">
      {readOnlyLabel}
      {lockedCount > 0 && canEdit && t('boothPriorityLockedReadOnlySuffix', { count: lockedCount })}
    </p>}
    {conflict && <p className="customer-portal-detail__warn" role="status">
      {t('boothPriorityConflict')}
      <Button variant="ghost" size="sm" scene={portalScene} onClick={actions.reload}>
        <RotateCw size={13} aria-hidden="true" />{t('reloadBtn')}
      </Button>
    </p>}
    {error && <p className="customer-portal-detail__error" role="alert">{error}</p>}
  </section>;
}

export function BoothDetail({ scene: portalScene, compact, task, boothTasks, portal, canEdit, canAdd, actions, onClose, onOpenTask, onAdd, onAiAdd, onBoothPriorityUpdated }: {
  scene: AppearanceScene;
  compact: boolean;
  task: CustomerPortalTask;
  boothTasks: readonly CustomerPortalTask[];
  portal: CustomerPortalInfo;
  canEdit: boolean;
  canAdd: boolean;
  actions: PortalActions;
  onClose: () => void;
  onOpenTask: (taskId: string) => void;
  onAdd?: () => void;
  onAiAdd?: () => void;
  onBoothPriorityUpdated: (message: string) => void;
}) {
  const { t } = usePortalMessages();
  const displayCode = useBoothCodeDisplay();
  // Depend on the stable loader: `actions` is rebuilt on every page render, which would abort and restart the load.
  useEffect(() => { void actions.ensureDayLoaded?.(task.eventDay ?? null); }, [actions.ensureDayLoaded, task.eventDay]);
  const images = [...new Map(boothTasks.flatMap(item => item.externalImages.filter(image => image.source === 'booth'))
    .map(image => [image.url, image] as const)).values()];
  const priorityFieldVisible = portal.supportsBoothPriority && portal.priorityMode !== 'off'
    && portal.fieldPolicy.priority !== 'hidden' && portal.allowedPriorities.length > 0;
  return <div className="customer-portal-detail" data-ui-scene={portalScene}>
    {(!compact || task.joinedBoothCodes?.length) ? <header className="customer-portal-detail__head">
      <div className="customer-portal-detail__badges">
        {!compact && <span className="customer-portal-detail__booth-code ui-mono">{displayCode(task.boothCode) || t('unmatchedBooth')}</span>}
        {task.joinedBoothCodes && <span className="customer-portal-detail__tag" title={task.joinedBoothCodes.map(displayCode).join(' ＋ ')}>{t('joinedBoothTag')}</span>}
      </div>
      {!compact && <Button variant="ghost" size="icon" scene={portalScene} className="customer-portal-detail__close size-8" aria-label={t('closeBoothDetailAria')} onClick={onClose}>
        <X size={15} aria-hidden="true" />
      </Button>}
    </header> : null}
    <div className="customer-portal-detail__identity">
      <h2 className="customer-portal-detail__title" data-empty={!task.boothName || undefined}>{task.boothName || t('addCircleUnregistered')}</h2>
      <BoothInfoLink url={task.boothInfoUrl} label={t('boothOpenInfoLink')} />
      <p className="customer-portal-detail__location">{[task.venueName, task.hallName].filter(Boolean).join(' · ')}</p>
      {task.joinedBoothCodes && <p className="customer-portal-detail__hint ui-mono">{t('boothJoinedRange', { codes: task.joinedBoothCodes.map(displayCode).join(' ＋ ') })}</p>}
    </div>
    {priorityFieldVisible && boothTasks.length > 0 && <BoothPrioritySection scene={portalScene} task={task}
      boothTasks={boothTasks} portal={portal} canEdit={canEdit} actions={actions}
      onBoothPriorityUpdated={onBoothPriorityUpdated} />}
    <section className="customer-portal-detail__section" aria-label={t('boothTasksSectionAria')}>
      <h3>{t('boothTasksHeadingPrefix')}<span className="ui-num">{boothTasks.length}</span>{t('boothTasksHeadingSuffix')}</h3>
      <ul className="customer-portal-detail__items">
        {boothTasks.map(item => <li key={item.taskId}>
          <button type="button" className="customer-portal-detail__item-button" onClick={() => onOpenTask(item.taskId)}>
            {/* The lock sits next to the name, so locked and unlocked rows keep their amounts on one right edge. */}
            <span className="customer-portal-detail__item-name">
              <span>{item.itemName}</span>
              {item.locked && <Lock size={12} aria-label={t('boothLockedAria')} />}
            </span>
            <span className="customer-portal-detail__item-amount ui-mono">{money(item.referenceUnitPriceMinor)} × {item.quantityRequested}</span>
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </li>)}
      </ul>
    </section>
    <ImageStrip images={images} label={t('sectionCatalogImages')} />
    <p className="customer-portal-detail__hint">{t('boothMaintainedHint')}</p>
    {canAdd && (onAdd || onAiAdd) && <div className="customer-portal-detail__actions customer-portal-detail__booth-actions">
      {onAiAdd && (
        <Button variant="tonal" size="md" scene={portalScene} onClick={onAiAdd}>
          <Sparkles size={14} aria-hidden="true" />{t('boothAiAddDemandBtn')}
        </Button>
      )}
      {onAdd && (
        <Button variant="primary" size="md" scene={portalScene} onClick={onAdd}>
          <Plus size={14} aria-hidden="true" />{t('boothAddDemandBtn')}
        </Button>
      )}
    </div>}
  </div>;
}
