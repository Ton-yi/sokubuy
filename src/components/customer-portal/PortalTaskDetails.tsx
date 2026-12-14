import { useEffect, useState, type MutableRefObject, useMemo, useRef } from 'react';
import { ExternalLink, Lock, Undo2, ChevronRight, Trash2, X, Plus, RotateCw } from 'lucide-react';
import {
  portalLockReasonLabel, type CustomerPortalExternalImage, type CustomerPortalLockReason,
  type CustomerPortalTask, type CustomerPortalFieldPolicy, type CustomerPortalInfo,
  CustomerPortalAccessError, CustomerPortalConflictError, CustomerPortalLockedError,
  CustomerPortalPolicyError, CustomerPortalReadOnlyError,
} from '../../lib/customer-portal.ts';
import {
  Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Popover,
  PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger,
} from '../../ui/index.ts';
import type { AppearanceScene } from '../../lib/appearance.ts';
import {
  PRIORITY_LABELS as priorityLabels, PRIORITY_SHORT_LABELS, type DemandPriority,
} from '../../domain/priority.ts';
import type { ManagedTask } from '../../lib/task-management.ts';
import { PortalDemandImages } from '../PortalDemandImages.tsx';
import type { BoothExistingProduct } from '../../lib/booth-product-catalog.ts';
import {
  type EditSession, type PortalActions, EMPTY_QUICK_PRESETS, statusLabels, executionLabels, money,
  dayLabel, formatTime, taskStatus, demandPreviewItems,
} from './portal-model.ts';
import { TaskEditor } from './PortalDemandEditor.tsx';
import { operationId } from '../../lib/id.ts';

export function LockReasonPopover({ scene: portalScene, reason, itemName }: { scene: AppearanceScene; reason: CustomerPortalLockReason | null; itemName: string }) {
  const label = portalLockReasonLabel(reason) || '该需求当前已锁定，暂不可修改';
  return <Popover>
    <PopoverTrigger className="customer-portal__lock-trigger" aria-label={`查看锁定原因：${itemName}`} title="查看锁定原因">
      <Lock size={14} aria-hidden="true" />
    </PopoverTrigger>
    <PopoverContent scene={portalScene} side="top" align="end" className="max-w-[260px]">
      <PopoverTitle>暂不可修改</PopoverTitle>
      <PopoverDescription>{label}</PopoverDescription>
    </PopoverContent>
  </Popover>;
}

export function ImageStrip({ images, label }: { images: readonly CustomerPortalExternalImage[]; label: string }) {
  if (!images.length) return null;
  return <section className="customer-portal-detail__section" aria-label={label}>
    <h3>{label}</h3>
    <div className="customer-portal-detail__images">
      {images.map((image, index) => <a key={image.url} href={image.url} target="_blank" rel="noopener noreferrer"
        referrerPolicy="no-referrer" className="customer-portal-detail__image" aria-label={`在新窗口打开${label} ${index + 1}`}>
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
    <DialogContent size="sm" scene={portalScene} closeLabel="取消撤回">
      <DialogHeader>
        <DialogTitle>撤回这项需求？</DialogTitle>
        <DialogDescription>
          撤回后，主办团队将不再为你购买「{task?.itemName ?? '该商品'}」。此操作无法恢复，如需再次提交，请重新新增需求。
        </DialogDescription>
      </DialogHeader>
      {error && <p className="customer-portal-detail__error" role="alert">{error}</p>}
      <DialogFooter>
        <Button variant="ghost" size="md" scene={portalScene} disabled={busy} onClick={() => onOpenChange(false)}>取消</Button>
        <Button variant="danger" size="md" scene={portalScene} loading={busy} onClick={() => void confirm()}>
          <Undo2 size={14} aria-hidden="true" />撤回需求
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
  const status = taskStatus(managed, task);
  const editable = canEdit && !task.locked;
  const purchase = task.purchase;
  const unit = task.unitLabel ? ` ${task.unitLabel}` : '';
  const requestImages = task.externalImages.filter(image => image.source === 'request');
  const boothImages = task.externalImages.filter(image => image.source === 'booth');
  const boothCode = task.boothCode;

  return <div className="customer-portal-detail" data-ui-scene={portalScene}>
    <header className="customer-portal-detail__head">
      <div className="customer-portal-detail__badges">
        <button type="button" className="customer-portal-detail__booth-pill" onClick={onOpenBooth}
          aria-label={`查看摊位 ${boothCode || '未匹配摊位'} 的全部需求`}>
          <span className="ui-mono">{boothCode || '未匹配摊位'}</span>
          {task.joinedBoothCodes && <span className="customer-portal-detail__tag">合摊</span>}
          <ChevronRight size={13} aria-hidden="true" />
        </button>
        <span className="customer-portal__status" data-status={status}>{statusLabels[status]}</span>
        {portal.priorityMode !== 'off' && task.priority !== 'normal' && <span className="customer-portal__priority" data-priority={task.priority}>{priorityLabels[task.priority]}</span>}
      </div>
      {!compact && <Button variant="ghost" size="icon" scene={portalScene} className="customer-portal-detail__close size-8" aria-label="关闭需求详情" onClick={onClose}>
        <X size={15} aria-hidden="true" />
      </Button>}
    </header>
    <h2 className="customer-portal-detail__title">{task.itemName}</h2>
    {task.boothInfoUrl ? <BoothInfoLink url={task.boothInfoUrl} label={task.boothName || '摊位资讯链接'} />
      : task.boothName && <p className="customer-portal-detail__circle">{task.boothName}</p>}
    <p className="customer-portal-detail__location ui-num">
      {[dayLabel(task.eventDay, portal.days), task.venueName, task.hallName].filter(Boolean).join(' · ')}
    </p>

    <section className="customer-portal-detail__compare" aria-label="需求与现场结果对照">
      <div>
        <span>原需求</span>
        <strong className="ui-mono">{money(task.referenceUnitPriceMinor)} × {task.quantityRequested}{unit}</strong>
        <small className="ui-num">{task.maxUnitPriceMinor != null ? `单价上限 ${money(task.maxUnitPriceMinor)}` : '未设单价上限'}</small>
      </div>
      <ChevronRight size={16} aria-hidden="true" className="customer-portal-detail__compare-arrow" />
      <div>
        <span>现场结果</span>
        {purchase ? <>
          <strong className="ui-mono">{money(purchase.unitPriceMinor)} × {purchase.quantity}{unit}</strong>
          <small className="ui-num">{statusLabels[status]} · 实付 {money(purchase.amountMinor)} · {formatTime(purchase.recordedAt)}</small>
        </> : status === 'pending_allocation' ? <>
          <strong>{statusLabels.pending_allocation}</strong>
          <small>现场已购入此摊位商品，等待工作人员分配各客户件数。</small>
        </> : <>
          <strong>{task.provisional ? statusLabels[task.provisional] : executionLabels[task.executionStatus]}</strong>
          <small>{task.provisional ? '现场已初步标记，待最终记录' : '尚未记录购买结果'}</small>
        </>}
      </div>
    </section>

    {task.locked && <p className="customer-portal-detail__lock" role="status">
      <Lock size={14} aria-hidden="true" /><span>{portalLockReasonLabel(task.lockReason) || '该需求当前已锁定，暂不可修改'}</span>
    </p>}
    {(!editable || fieldPolicy.note === 'hidden') && task.note && <section className="customer-portal-detail__section" aria-label="备注">
      <h3>备注</h3>
      <p className="customer-portal-detail__note">{task.note}</p>
    </section>}
    <ImageStrip images={requestImages} label="商品图" />
    <ImageStrip images={boothImages} label="品书图" />
    {!editable && task.demandImages.length > 0 && <section className="customer-portal-detail__section" aria-label="需求附图">
      <h3>需求附图</h3>
      <PortalDemandImages images={task.demandImages} signedUrls={actions.signedUrls} failedPaths={actions.failedImagePaths}
        onImageError={actions.onImageError} onRetry={actions.onRetryImage}
        onPreview={index => actions.onOpenPreview(task.itemName, demandPreviewItems(task.demandImages), index)} />
    </section>}

    {editable && <TaskEditor scene={portalScene} key={task.taskId} task={task} existingProducts={existingProducts}
      productQuickPresets={portal.showProductQuickPresets ? portal.productQuickPresets : EMPTY_QUICK_PRESETS}
      draft={actions.getEditDraft(task.taskId)} fieldPolicy={fieldPolicy}
      priorityMode={portal.priorityMode} allowedPriorities={portal.allowedPriorities}
      sessions={editSessions} actions={actions} onSaved={onSaved} onDirtyChange={onDirtyChange} />}
    {editable && canRemove && <div className="customer-portal-detail__withdraw">
      <div>
        <strong>不再需要这项商品？</strong>
        <p>尚未开始购买的需求可以撤回。</p>
      </div>
      <Button variant="danger" size="sm" scene={portalScene} onClick={onRequestWithdraw}>
        <Trash2 size={13} aria-hidden="true" />撤回需求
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
      onBoothPriorityUpdated(`已将你在此摊位的优先级调整为「${priorityLabels[tier]}」。`);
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
    ? (portalLockReasonLabel(portal.writeLockReason) || '当前为只读模式')
    : editableTasks.length === 0
      ? '此摊位需求均已锁定，无法修改优先级'
      : '';

  return <section className="customer-portal-detail__section customer-portal-detail__booth-priority" aria-label="我在此摊位的优先级">
    <h3>我在此摊位的优先级</h3>
    <div className="customer-portal-detail__priority-pills" role="group" aria-label="选择此摊位优先级">
      {allowedPriorities.map(tier => {
        const active = currentPriority === tier;
        const loading = busy === tier;
        return <button key={tier} type="button" className="customer-portal-detail__priority-pill" data-tier={tier}
          data-active={active || undefined} data-busy={loading || undefined}
          aria-pressed={active} aria-label={`将此摊位优先级设为${priorityLabels[tier]}`}
          disabled={!interactive || busy !== null}
          onClick={() => void choose(tier)}>
          <span>{PRIORITY_SHORT_LABELS[tier]}</span>
          {loading && <RotateCw size={12} aria-hidden="true" data-spinning="true" />}
        </button>;
      })}
      {mixed && <span className="customer-portal-detail__priority-mixed" aria-label="当前此摊位需求含多个优先级">多档混合</span>}
    </div>
    {interactive ? <p className="customer-portal-detail__hint">
      仅调整你本人在此摊位名下未锁定需求的优先级，不影响摊位本身或其他客户。
      {lockedCount > 0 && ` 已锁定的 ${lockedCount} 项需求保持原样。`}
    </p> : <p className="customer-portal-detail__hint" role="status">
      {readOnlyLabel}
      {lockedCount > 0 && canEdit && ` · 已锁定的 ${lockedCount} 项需求无法修改`}
    </p>}
    {conflict && <p className="customer-portal-detail__warn" role="status">
      优先级或任务已更新，请核对最新状态后再试。
      <Button variant="ghost" size="sm" scene={portalScene} onClick={actions.reload}>
        <RotateCw size={13} aria-hidden="true" />重新载入
      </Button>
    </p>}
    {error && <p className="customer-portal-detail__error" role="alert">{error}</p>}
  </section>;
}

export function BoothDetail({ scene: portalScene, compact, task, boothTasks, portal, canEdit, canAdd, actions, onClose, onOpenTask, onAdd, onBoothPriorityUpdated }: {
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
  onBoothPriorityUpdated: (message: string) => void;
}) {
  const images = [...new Map(boothTasks.flatMap(item => item.externalImages.filter(image => image.source === 'booth'))
    .map(image => [image.url, image] as const)).values()];
  const priorityFieldVisible = portal.supportsBoothPriority && portal.priorityMode !== 'off'
    && portal.fieldPolicy.priority !== 'hidden' && portal.allowedPriorities.length > 0;
  return <div className="customer-portal-detail" data-ui-scene={portalScene}>
    {(!compact || task.joinedBoothCodes?.length) ? <header className="customer-portal-detail__head">
      <div className="customer-portal-detail__badges">
        {!compact && <span className="customer-portal-detail__booth-code ui-mono">{task.boothCode || '未匹配摊位'}</span>}
        {task.joinedBoothCodes && <span className="customer-portal-detail__tag" title={task.joinedBoothCodes.join(' ＋ ')}>合摊</span>}
      </div>
      {!compact && <Button variant="ghost" size="icon" scene={portalScene} className="customer-portal-detail__close size-8" aria-label="关闭摊位详情" onClick={onClose}>
        <X size={15} aria-hidden="true" />
      </Button>}
    </header> : null}
    <h2 className="customer-portal-detail__title">{task.boothName || '未登记社团名'}</h2>
    <BoothInfoLink url={task.boothInfoUrl} label="打开摊位资讯链接" />
    <p className="customer-portal-detail__location">{[task.venueName, task.hallName].filter(Boolean).join(' · ')}</p>
    {task.joinedBoothCodes && <p className="customer-portal-detail__hint ui-mono">合摊范围 {task.joinedBoothCodes.join(' ＋ ')}</p>}
    {priorityFieldVisible && boothTasks.length > 0 && <BoothPrioritySection scene={portalScene} task={task}
      boothTasks={boothTasks} portal={portal} canEdit={canEdit} actions={actions}
      onBoothPriorityUpdated={onBoothPriorityUpdated} />}
    <section className="customer-portal-detail__section" aria-label="此摊位的需求">
      <h3>此摊位的需求 · <span className="ui-num">{boothTasks.length}</span> 项</h3>
      <ul className="customer-portal-detail__items">
        {boothTasks.map(item => <li key={item.taskId}>
          <button type="button" className="customer-portal-detail__item-button" onClick={() => onOpenTask(item.taskId)}>
            <span>{item.itemName}</span>
            <span className="ui-mono">{money(item.referenceUnitPriceMinor)} × {item.quantityRequested}</span>
            {item.locked && <Lock size={12} aria-label="已锁定" />}
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </li>)}
      </ul>
    </section>
    <ImageStrip images={images} label="品书图" />
    <p className="customer-portal-detail__hint">社团名、摊位链接与品书图由主办团队维护，此处仅供核对。</p>
    {canAdd && onAdd && <div className="customer-portal-detail__actions">
      <Button variant="primary" size="md" scene={portalScene} onClick={onAdd}><Plus size={14} aria-hidden="true" />为此摊位新增需求</Button>
    </div>}
  </div>;
}
