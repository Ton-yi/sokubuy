import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowUpRight, ChevronRight, ImagePlus, Lock, Plus, X } from 'lucide-react';
import {
  extractBoothInfoUrlFromPaste, normalizeBoothInfoUrl, resolveBoothInfoUrl,
} from '../lib/booth-info-url.ts';
import { BoothManagementConflictError, type BoothManagementDraft, type BoothManagementItem } from '../lib/booth-management.ts';
import type { DemandPriority, FieldDemandImage } from '../lib/cloud-demand.ts';
import { taskBoothPhoto, taskCatalogImages } from '../lib/field-task-images.ts';
import { purchaseFilters, type PurchaseFilter } from '../lib/field-task-search.ts';
import { imageInputEvents } from '../lib/image-input-events.ts';
import { managedTaskStatus, type ManagedTask, type TaskManagementScope } from '../lib/task-management.ts';
import { Button } from '../ui/index.ts';
import BoothInfoUrlPopover from './BoothInfoUrlPopover.tsx';
import { FieldDemandGallery } from './FieldTaskLocationEditor.tsx';
import ManagedProductFields, { managedProductChanges, managedProductLocked, managedProductValues, managementImageTypes,
  managementImageValue, ManagementPicturePreviews, sameManagementPictures, useManagementPictures,
  type ManagedProductValues, type ManagementPicture } from './ManagedProductFields.tsx';
import './booth-management-editor.css';

type Props = {
  scope: TaskManagementScope;
  tasks: readonly ManagedTask[];
  revision: string;
  writable: boolean;
  onSave: (draft: BoothManagementDraft, signal: AbortSignal) => Promise<void>;
  onClose: () => void;
  onOpenTask: (taskId: string) => void;
  onAddDemand?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
};

type ItemValues = ManagedProductValues & { note: string; noteImages: ManagementPicture[] };
type CustomerValues = { customerName: string; priority: DemandPriority };
type Values = {
  boothName: string;
  boothInfoUrl: string;
  boothNote: string;
  catalogImages: ManagementPicture[];
  customers: Record<string, CustomerValues>;
  items: Record<string, ItemValues>;
};
type CustomerGroup = { id: string; tasks: ManagedTask[]; locked: boolean };
type Snapshot = { signature: string; tasks: readonly ManagedTask[]; groups: CustomerGroup[]; values: Values };
type Editing = { base: Snapshot; values: Values };
type ChangesResult = { draft?: BoothManagementDraft; invalid?: string; invalidTaskId?: string; invalidCustomerGroupId?: string };

const statusLabels = Object.fromEntries(purchaseFilters) as Record<PurchaseFilter, string>;
const yenFormatter = new Intl.NumberFormat('ja-JP');
const groupId = ({ row }: ManagedTask) => row.customerDemandId || row.taskId;

function snapshot(tasks: readonly ManagedTask[]): Snapshot {
  const first = tasks[0]?.row;
  const boothInfoUrl = resolveBoothInfoUrl(first) ?? '';
  const catalogImages = first ? taskCatalogImages(first).map(managementImageValue) : [];
  const groups = new Map<string, CustomerGroup>();
  const customers: Values['customers'] = {};
  const items: Values['items'] = {};
  for (const task of tasks) {
    const { row } = task;
    const id = groupId(task);
    let group = groups.get(id);
    if (!group) {
      group = { id, tasks: [], locked: false };
      groups.set(id, group);
      customers[id] = { customerName: row.customerName, priority: row.priority };
    }
    group.tasks.push(task);
    group.locked ||= managedProductLocked(task);
    items[row.taskId] = { ...managedProductValues(row), note: row.note ?? '', noteImages: (row.orderNoteImages ?? []).map(managementImageValue) };
  }
  return {
    signature: JSON.stringify([first?.eventBoothId, first?.boothName, boothInfoUrl, first?.boothTaskNote?.version, catalogImages,
      tasks.map(({ row, state }) => [row.taskId, state.version, managedProductLocked({ row, state }), state.settlementFrozen]).sort()]),
    tasks,
    groups: [...groups.values()],
    values: {
      boothName: first?.boothName ?? '',
      boothInfoUrl,
      boothNote: first?.boothTaskNote?.text ?? '',
      catalogImages,
      customers,
      items,
    },
  };
}

function evaluateChanges({ base, values }: Editing, revision: string): ChangesResult {
  const before = base.values;
  const draft: BoothManagementDraft = { boothId: base.tasks[0].row.eventBoothId, expectedEventRevision: revision };
  try {
    if (values.boothName !== before.boothName) {
      if ([...values.boothName].length > 200) throw new Error('社团名最多 200 个字符。');
      draft.boothName = values.boothName.trim() ? values.boothName : null;
    }
    const nextUrl = values.boothInfoUrl.trim();
    const prevUrl = before.boothInfoUrl.trim();
    if (nextUrl !== prevUrl) {
      if (!nextUrl) draft.boothInfoUrl = null;
      else {
        const normalized = normalizeBoothInfoUrl(nextUrl);
        if (!normalized) throw new Error('请输入有效的 http:// 或 https:// 摊位资讯链接。');
        draft.boothInfoUrl = normalized;
      }
    }
    if (values.boothNote !== before.boothNote) draft.boothNote = { text: values.boothNote };
    if (!sameManagementPictures(values.catalogImages, before.catalogImages)) draft.catalogImages = values.catalogImages;
  } catch (cause) {
    return { invalid: cause instanceof Error ? cause.message : '请核对摊位资料。' };
  }
  const items: BoothManagementItem[] = [];
  for (const { row, state } of base.tasks) {
    const item = values.items[row.taskId];
    const original = before.items[row.taskId];
    const customerKey = groupId({ row, state });
    const customer = values.customers[customerKey];
    const previousCustomer = before.customers[customerKey];
    let patch: BoothManagementItem;
    try {
      patch = { taskId: row.taskId, version: state.version, ...managedProductChanges(row, original, item) };
    } catch (cause) {
      return { invalid: cause instanceof Error ? cause.message : '请核对任务资料。', invalidTaskId: row.taskId };
    }
    if (customer.customerName.trim() !== previousCustomer.customerName.trim()) {
      if (!customer.customerName.trim()) {
        return { invalid: '请输入客户名。', invalidCustomerGroupId: customerKey };
      }
      patch.customerName = customer.customerName.trim();
    }
    if (customer.priority !== previousCustomer.priority) patch.priority = customer.priority;
    if (!sameManagementPictures(item.noteImages, original.noteImages)) patch.noteImages = item.noteImages;
    if (item.note !== original.note) patch.note = item.note.trim() ? item.note : null;
    if (Object.keys(patch).length > 2) items.push(patch);
  }
  if (items.length > 200) return { invalid: '一次最多修改 200 项需求，请分次保存。' };
  if (items.length) draft.items = items;
  const hasBoothChange = draft.boothName !== undefined || draft.boothInfoUrl !== undefined || draft.boothNote || draft.catalogImages || draft.items;
  return { draft: hasBoothChange ? draft : undefined };
}

function itemIsDirty(current: ItemValues, original: ItemValues): boolean {
  return current.itemName.trim() !== original.itemName.trim()
    || current.quantity !== original.quantity
    || current.referencePrice !== original.referencePrice
    || current.maxPrice !== original.maxPrice
    || !sameManagementPictures(current.productImages, original.productImages)
    || current.note !== original.note
    || !sameManagementPictures(current.noteImages, original.noteImages);
}

function formatPriceLine(item: ItemValues): string {
  const qtyRaw = item.quantity.normalize('NFKC').trim();
  const qtyDisplay = qtyRaw.length ? qtyRaw : '0';
  const priceRaw = item.referencePrice.normalize('NFKC').trim();
  if (!priceRaw) return `× ${qtyDisplay}`;
  if (/^\d+$/.test(priceRaw)) {
    const value = Number(priceRaw);
    if (Number.isSafeInteger(value)) return `¥${yenFormatter.format(value)} × ${qtyDisplay}`;
  }
  return `${priceRaw} × ${qtyDisplay}`;
}

function BoothPictures({ scope, original, value, label, disabled, countUploaded, onChange, children }: {
  scope: TaskManagementScope;
  original: readonly FieldDemandImage[];
  value: ManagementPicture[];
  label: string;
  disabled: boolean;
  countUploaded?: (value: ManagementPicture) => boolean;
  onChange: (value: ManagementPicture[]) => void;
  children?: ReactNode;
}) {
  const pictures = useManagementPictures({ scope, value, label, disabled, countUploaded, onChange });
  return <div className="booth-edit-pictures" {...imageInputEvents(pictures.add, disabled)}>
    {children}
    <ManagementPicturePreviews scope={scope} original={original} value={value} label={label} disabled={disabled} onRemove={pictures.remove} />
    {!disabled && <label className="secondary field-task-location-file"><ImagePlus size={15} />上传{label}
      <input type="file" accept={managementImageTypes} multiple onChange={event => {
        pictures.add(Array.from(event.target.files ?? []));
        event.target.value = '';
      }} />
    </label>}
    {pictures.error && <p className="field-error" role="alert">{pictures.error}</p>}
  </div>;
}

function ItemNoteField({ scope, original, note, noteImages, disabled, onChange }: {
  scope: TaskManagementScope;
  original: readonly FieldDemandImage[];
  note: string;
  noteImages: ManagementPicture[];
  disabled: boolean;
  onChange: (values: Partial<Pick<ItemValues, 'note' | 'noteImages'>>) => void;
}) {
  const noteId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const pictures = useManagementPictures({
    scope,
    value: noteImages,
    label: '订单备注图',
    disabled,
    onChange: nextImages => onChange({ noteImages: nextImages }),
  });
  return <div className="booth-edit-note" {...imageInputEvents(pictures.add, disabled)}>
    <label htmlFor={noteId}>需求备注</label>
    <div className="booth-edit-note-input">
      <textarea
        id={noteId}
        rows={2}
        maxLength={2000}
        value={note}
        disabled={disabled}
        placeholder={disabled ? undefined : '粘贴或拖入的图片会加入订单备注图'}
        onChange={event => onChange({ note: event.currentTarget.value })}
      />
      {!disabled && <>
        <button
          type="button"
          className="booth-edit-note-upload"
          aria-label="上传订单备注图"
          title="上传订单备注图"
          onClick={() => fileInput.current?.click()}
        >
          <ImagePlus size={15} aria-hidden="true" />
        </button>
        <input
          ref={fileInput}
          type="file"
          accept={managementImageTypes}
          multiple
          hidden
          disabled={disabled}
          onChange={event => {
            pictures.add(Array.from(event.currentTarget.files ?? []));
            event.currentTarget.value = '';
          }}
        />
      </>}
    </div>
    <ManagementPicturePreviews scope={scope} original={original} value={noteImages} label="订单备注图"
      disabled={disabled} onRemove={pictures.remove} />
    {pictures.error && <p className="field-error" role="alert">{pictures.error}</p>}
  </div>;
}

function ItemEditor({ scope, task, item, writable, dirty, expanded, onToggle, onChange, onOpenTask, navigationDisabled }: {
  scope: TaskManagementScope;
  task: ManagedTask;
  item: ItemValues;
  writable: boolean;
  dirty: boolean;
  expanded: boolean;
  onToggle: () => void;
  onChange: (values: Partial<ItemValues>) => void;
  onOpenTask: (taskId: string) => void;
  navigationDisabled: boolean;
}) {
  const { row, state } = task;
  const locked = managedProductLocked(task);
  const noteDisabled = !writable || !!state.settlementFrozen;
  const taskStatus = managedTaskStatus(task);
  const bodyId = `booth-edit-item-body-${row.taskId}`;
  const displayName = item.itemName || row.itemName;
  return <fieldset className="booth-edit-item" data-task-id={row.taskId}>
    <div className="booth-edit-item-bar">
      <button type="button" className="booth-edit-item-summary" aria-expanded={expanded} aria-controls={bodyId} onClick={onToggle}>
        <ChevronRight size={14} className="booth-edit-item-chevron" aria-hidden="true" />
        <strong className="booth-edit-item-name">{displayName}</strong>
        <span className="booth-edit-item-price ui-mono">{formatPriceLine(item)}</span>
        <span className="task-management-status booth-edit-item-status" data-status={taskStatus}>{statusLabels[taskStatus]}</span>
        {dirty && <span className="booth-edit-item-dirty" title="有未保存修改" aria-label="有未保存修改" />}
        {locked && <span className="booth-edit-item-lock" title="需求资料已锁定"><Lock size={13} aria-hidden="true" /></span>}
      </button>
      <button type="button" className="booth-edit-item-jump" disabled={navigationDisabled}
        aria-label={`打开 ${displayName} 任务详情`} title="任务详情" onClick={() => onOpenTask(row.taskId)}>
        <ArrowUpRight size={14} aria-hidden="true" />
        <span className="booth-edit-item-jump-label">详情</span>
      </button>
    </div>
    {expanded && <div className="booth-edit-item-body" id={bodyId}>
      {locked && <p className="booth-edit-hint">{state.settlementFrozen || state.settlementLocationLocked ? '结算保护中' : '已有购买结果'}，需求资料已锁定。</p>}
      <ManagedProductFields scope={scope} row={row} value={item} disabled={noteDisabled} lockDemand={locked} onChange={onChange} />
      <ItemNoteField scope={scope} original={row.orderNoteImages ?? []} note={item.note} noteImages={item.noteImages}
        disabled={noteDisabled} onChange={onChange} />
      {row.boothCustomerNote && <p className="booth-edit-hint">{row.boothCustomerNote}</p>}
    </div>}
  </fieldset>;
}

export default function BoothManagementEditor({ scope, tasks, revision, writable, onSave, onClose, onOpenTask, onAddDemand, onDirtyChange }: Props) {
  const circleInputId = useId();
  const latest = useMemo(() => snapshot(tasks), [tasks]);
  const [editing, setEditing] = useState<Editing>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [urlPulseKey, setUrlPulseKey] = useState(0);
  const [urlAnnouncement, setUrlAnnouncement] = useState('');
  const [expandedTaskIds, setExpandedTaskIds] = useState<Set<string>>(() => new Set());
  const request = useRef<AbortController>(undefined);
  const attempted = useRef<BoothManagementDraft>(undefined);
  const urlToastTimer = useRef<number>(undefined);
  const onDirtyChangeRef = useRef(onDirtyChange);
  useEffect(() => { onDirtyChangeRef.current = onDirtyChange; });
  useEffect(() => () => {
    request.current?.abort();
    if (urlToastTimer.current !== undefined) window.clearTimeout(urlToastTimer.current);
    onDirtyChangeRef.current?.(false);
  }, []);

  function triggerUrlFeedback() {
    setUrlPulseKey(previous => previous + 1);
    setUrlAnnouncement('已自动识别并收纳摊位链接');
    if (urlToastTimer.current !== undefined) window.clearTimeout(urlToastTimer.current);
    urlToastTimer.current = window.setTimeout(() => {
      setUrlAnnouncement('');
      urlToastTimer.current = undefined;
    }, 3200);
  }

  const base = editing?.base ?? latest;
  const values = editing?.values ?? latest.values;
  const first = base.tasks[0]?.row;
  const stale = !!editing && editing.base.signature !== latest.signature;
  const canEdit = writable && !base.tasks.some(({ state }) => state.settlementFrozen);
  let draft: BoothManagementDraft | undefined;
  let invalid = '';
  let invalidTaskId: string | undefined;
  let invalidCustomerGroupId: string | undefined;
  if (editing) {
    const result = evaluateChanges(editing, revision);
    draft = result.draft;
    invalid = result.invalid ?? '';
    invalidTaskId = result.invalidTaskId;
    invalidCustomerGroupId = result.invalidCustomerGroupId;
  }
  const dirty = !!draft || !!invalid;

  useEffect(() => { onDirtyChangeRef.current?.(dirty); }, [dirty]);

  function update(change: (values: Values) => Values) {
    if (!canEdit || busy || stale || conflict) return;
    attempted.current = undefined;
    setError('');
    setSaved(false);
    setConfirmClose(false);
    setEditing(previous => ({ base: previous?.base ?? latest, values: change(previous?.values ?? latest.values) }));
  }

  function toggleExpanded(taskId: string) {
    setExpandedTaskIds(previous => {
      const next = new Set(previous);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current || conflict || !canEdit || (stale && !attempted.current)) return;
    if (invalid) {
      setError(invalid);
      if (invalidTaskId) {
        const target = invalidTaskId;
        setExpandedTaskIds(previous => {
          if (previous.has(target)) return previous;
          const next = new Set(previous);
          next.add(target);
          return next;
        });
        requestAnimationFrame(() => {
          const selector = `[data-task-id="${CSS.escape(target)}"]`;
          const container = document.querySelector<HTMLElement>(selector);
          const focusable = container?.querySelector<HTMLElement>('[data-product-name], input, textarea');
          focusable?.scrollIntoView({ block: 'nearest' });
          focusable?.focus();
        });
      } else if (invalidCustomerGroupId) {
        const targetGroup = invalidCustomerGroupId;
        requestAnimationFrame(() => {
          const selector = `[data-customer-group="${CSS.escape(targetGroup)}"]`;
          const container = document.querySelector<HTMLElement>(selector);
          const focusable = container?.querySelector<HTMLElement>('input');
          focusable?.scrollIntoView({ block: 'nearest' });
          focusable?.focus();
        });
      }
      return;
    }
    const command = attempted.current ?? draft;
    if (!command) return;
    const lifetime = new AbortController();
    request.current = lifetime;
    attempted.current = command;
    setBusy(true);
    setError('');
    try {
      await onSave(command, lifetime.signal);
      if (lifetime.signal.aborted) return;
      attempted.current = undefined;
      setEditing(undefined);
      setSaved(true);
      setConfirmClose(false);
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      if (cause instanceof BoothManagementConflictError) {
        attempted.current = undefined;
        setConflict(true);
      }
      setError(cause instanceof Error ? cause.message : '暂时无法保存摊位。');
    } finally {
      request.current = undefined;
      if (!lifetime.signal.aborted) setBusy(false);
    }
  }

  if (!first) return <p className="task-management-empty">此摊位已没有任务。</p>;
  const boothPhoto = taskBoothPhoto(first);
  const inputsDisabled = !canEdit || busy || stale || conflict;
  const supportsBoothInfoUrl = Object.hasOwn(first, 'boothInfoUrl');
  const urlEditable = !inputsDisabled && supportsBoothInfoUrl;
  const navigationDisabled = busy;
  return <form className="booth-edit" aria-label="编辑摊位" onSubmit={submit}>
    <header className="booth-edit-header">
      <div>
        <h2>编辑摊位</h2>
        <p className="booth-edit-location-title"><strong>{first.boothCode || '未匹配摊位'}</strong>
          {values.boothName && <span className="task-management-circle-name">{values.boothName}</span>}
          {first.joinedBoothIds && <span className="task-entry-joined-tag">合摊</span>}
        </p>
        <p className="booth-edit-hint">{[first.eventDay, first.venueName, first.hallName].filter(Boolean).join(' · ')}</p>
      </div>
      <button type="button" className="task-entry-icon" disabled={busy} aria-label="关闭摊位编辑" onClick={() => {
        if (onDirtyChange) onClose();
        else if (dirty) setConfirmClose(true);
        else onClose();
      }}><X size={17} /></button>
    </header>
    {confirmClose && !onDirtyChange && <div className="task-management-inline-error" role="status">
      <p>摊位修改尚未保存。</p>
      <Button variant="secondary" size="sm" scene="crisp" disabled={busy} onClick={onClose}>放弃修改并关闭</Button>
      <Button variant="ghost" size="sm" scene="crisp" onClick={() => setConfirmClose(false)}>继续编辑</Button>
    </div>}

    <section className="booth-edit-info" aria-label="摊位资料">
      <div className="booth-edit-circle-field">
        <div className="booth-edit-circle-heading">
          <label htmlFor={circleInputId}>社团名</label>
          <BoothInfoUrlPopover
            value={values.boothInfoUrl || null}
            disabled={!urlEditable}
            readOnly={!urlEditable && Boolean(values.boothInfoUrl)}
            pulseKey={urlPulseKey}
            announcement={urlAnnouncement}
            onChange={next => {
              if (!urlEditable) return;
              update(previous => ({ ...previous, boothInfoUrl: next ?? '' }));
            }}
          />
        </div>
        <input
          id={circleInputId}
          value={values.boothName}
          disabled={inputsDisabled}
          maxLength={400}
          placeholder={urlEditable
            ? '输入社团名，可直接粘贴摊位链接'
            : !inputsDisabled && !supportsBoothInfoUrl
              ? '输入社团名（迁移后可直接粘贴链接）'
              : '输入社团名'}
          onChange={event => update(previous => ({ ...previous, boothName: event.target.value }))}
          onPaste={event => {
            if (!urlEditable) return;
            const pasted = event.clipboardData.getData('text');
            const extracted = extractBoothInfoUrlFromPaste(pasted);
            if (!extracted) return;
            event.preventDefault();
            const target = event.currentTarget;
            const start = target.selectionStart ?? values.boothName.length;
            const end = target.selectionEnd ?? values.boothName.length;
            update(previous => ({
              ...previous,
              boothInfoUrl: extracted.url,
              ...(extracted.remainingText
                ? { boothName: previous.boothName.slice(0, start) + extracted.remainingText + previous.boothName.slice(end) }
                : {}),
            }));
            triggerUrlFeedback();
          }}
        />
      </div>
      <BoothPictures scope={scope} original={taskCatalogImages(first)} value={values.catalogImages} label="品书图"
        countUploaded={image => typeof image !== 'string' || (image.startsWith(`${scope.teamId}/${scope.eventId}/`) && image.split('/')[3] === 'note')}
        disabled={inputsDisabled} onChange={catalogImages => update(previous => ({ ...previous, catalogImages }))}>
        <label>摊位备注<textarea rows={3} maxLength={2000} value={values.boothNote} disabled={inputsDisabled}
          placeholder="粘贴或拖入的图片会加入品书图"
          onChange={event => update(previous => ({ ...previous, boothNote: event.target.value }))} /></label>
        <strong>品书图</strong>
      </BoothPictures>
      <section className={`booth-edit-booth-photo${!boothPhoto ? ' booth-edit-booth-photo-empty' : ''}`} aria-label="摊位图">
        <strong>摊位图</strong>
        {boothPhoto ? <FieldDemandGallery {...scope} images={[boothPhoto]} label="摊位图" />
          : <span className="booth-edit-hint">暂无摊位图</span>}
      </section>
    </section>

    <div className="booth-edit-demand-header">
      <h3>客户需求</h3>
      {onAddDemand && <Button variant="tonal" size="sm" scene="crisp" disabled={navigationDisabled} onClick={onAddDemand}>
        <Plus size={14} aria-hidden="true" />为此摊位添加客户需求
      </Button>}
    </div>
    {base.groups.map(group => {
      const customer = values.customers[group.id];
      const changeCustomer = (next: Partial<CustomerValues>) => update(previous => ({ ...previous,
        customers: { ...previous.customers, [group.id]: { ...previous.customers[group.id], ...next } },
      }));
      return <fieldset key={group.id} className="booth-edit-customer" data-customer-group={group.id}>
        <div className="booth-edit-customer-fields">
          <label>客户名<input value={customer.customerName} maxLength={200} disabled={inputsDisabled || group.locked}
            onChange={event => changeCustomer({ customerName: event.target.value })} /></label>
          <label>优先级<select value={customer.priority} disabled={inputsDisabled || group.locked}
            onChange={event => changeCustomer({ priority: event.target.value as DemandPriority })}>
            <option value="normal">普通</option><option value="high">高</option><option value="low">低</option>
          </select></label>
        </div>
        {group.tasks.map(task => {
          const item = values.items[task.row.taskId];
          const original = base.values.items[task.row.taskId];
          const dirtyItem = itemIsDirty(item, original) || invalidTaskId === task.row.taskId;
          return <ItemEditor key={task.row.taskId} scope={scope} task={task} item={item}
            writable={!inputsDisabled} dirty={dirtyItem}
            expanded={expandedTaskIds.has(task.row.taskId)}
            onToggle={() => toggleExpanded(task.row.taskId)}
            navigationDisabled={navigationDisabled} onOpenTask={onOpenTask} onChange={next => update(previous => ({
              ...previous, items: { ...previous.items, [task.row.taskId]: { ...previous.items[task.row.taskId], ...next } },
            }))} />;
        })}
      </fieldset>;
    })}

    {!canEdit && <p className="booth-edit-hint" role="status">此摊位当前无法修改。</p>}
    {(stale || conflict) && <div className="task-management-inline-error" role="status">
      <p>{stale && attempted.current ? '摊位已更新。可重试上次保存以确认结果。' : '摊位或任务已有更新，当前输入已保留。'}</p>
      {!stale && <Button variant="secondary" size="sm" scene="crisp" disabled={busy} onClick={() => {
        setConflict(false);
        setError('');
      }}>按最新活动修订继续编辑</Button>}
      <Button variant="secondary" size="sm" scene="crisp" disabled={busy} onClick={() => {
        setEditing(undefined);
        attempted.current = undefined;
        setConflict(false);
        setError('');
      }}>放弃当前修改并载入最新资料</Button>
    </div>}
    {error && <p className="task-management-inline-error" role="alert">{error}</p>}
    {saved && <p className="task-management-success" role="status">已保存摊位修改。</p>}
    <footer className="booth-edit-actions">
      <Button type="submit" variant="primary" size="sm" scene="crisp" loading={busy}
        disabled={!canEdit || busy || conflict || (!dirty && !attempted.current) || (stale && !attempted.current)}>
        {busy ? '正在保存…' : '保存摊位修改'}
      </Button>
    </footer>
  </form>;
}
