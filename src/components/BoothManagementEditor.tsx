import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ChevronRight, ImagePlus, Plus, X } from 'lucide-react';
import {
  extractBoothInfoUrlFromPaste, normalizeBoothInfoUrl, resolveBoothInfoUrl,
} from '../lib/booth-info-url.ts';
import { BoothManagementConflictError, type BoothManagementDraft, type BoothManagementItem } from '../lib/booth-management.ts';
import type { DemandPriority, FieldDemandImage } from '../lib/cloud-demand.ts';
import { taskBoothPhoto, taskCatalogImages } from '../lib/field-task-images.ts';
import { imageInputEvents } from '../lib/image-input-events.ts';
import type { ManagedTask, TaskManagementScope } from '../lib/task-management.ts';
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

function changes({ base, values }: Editing, revision: string): BoothManagementDraft | undefined {
  const before = base.values;
  const draft: BoothManagementDraft = { boothId: base.tasks[0].row.eventBoothId, expectedEventRevision: revision };
  if (values.boothName !== before.boothName) {
    if ([...values.boothName].length > 200) throw new Error('社团名最多 200 个字符。');
    draft.boothName = values.boothName.trim() ? values.boothName : null;
  }
  const nextUrl = values.boothInfoUrl.trim();
  const prevUrl = before.boothInfoUrl.trim();
  if (nextUrl !== prevUrl) {
    if (!nextUrl) {
      draft.boothInfoUrl = null;
    } else {
      const normalized = normalizeBoothInfoUrl(nextUrl);
      if (!normalized) throw new Error('请输入有效的 http:// 或 https:// 摊位资讯链接。');
      draft.boothInfoUrl = normalized;
    }
  }
  if (values.boothNote !== before.boothNote) draft.boothNote = { text: values.boothNote };
  if (!sameManagementPictures(values.catalogImages, before.catalogImages)) draft.catalogImages = values.catalogImages;
  const items: BoothManagementItem[] = [];
  for (const { row, state } of base.tasks) {
    const item = values.items[row.taskId];
    const original = before.items[row.taskId];
    const customerKey = groupId({ row, state });
    const customer = values.customers[customerKey];
    const previousCustomer = before.customers[customerKey];
    const patch: BoothManagementItem = { taskId: row.taskId, version: state.version, ...managedProductChanges(row, original, item) };
    if (customer.customerName.trim() !== previousCustomer.customerName.trim()) {
      if (!customer.customerName.trim()) throw new Error('请输入客户名。');
      patch.customerName = customer.customerName.trim();
    }
    if (customer.priority !== previousCustomer.priority) patch.priority = customer.priority;
    if (!sameManagementPictures(item.noteImages, original.noteImages)) patch.noteImages = item.noteImages;
    if (item.note !== original.note) patch.note = item.note.trim() ? item.note : null;
    if (Object.keys(patch).length > 2) items.push(patch);
  }
  if (items.length) draft.items = items;
  if (items.length > 200) throw new Error('一次最多修改 200 项需求，请分次保存。');
  return draft.boothName !== undefined || draft.boothInfoUrl !== undefined || draft.boothNote || draft.catalogImages || draft.items ? draft : undefined;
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

function ItemEditor({ scope, task, item, writable, onChange, onOpenTask, navigationDisabled }: {
  scope: TaskManagementScope;
  task: ManagedTask;
  item: ItemValues;
  writable: boolean;
  onChange: (values: Partial<ItemValues>) => void;
  onOpenTask: (taskId: string) => void;
  navigationDisabled: boolean;
}) {
  const { row, state } = task;
  const locked = managedProductLocked(task);
  return <fieldset className="booth-edit-item" data-task-id={row.taskId}>
    <div className="booth-edit-item-header">
      <strong>{item.itemName || row.itemName}</strong>
      <button type="button" className="text-button" disabled={navigationDisabled} onClick={() => onOpenTask(row.taskId)}>
        任务详情<ChevronRight size={14} />
      </button>
    </div>
    {locked && <p className="booth-edit-hint">{state.settlementFrozen || state.settlementLocationLocked ? '结算保护中' : '已有购买结果'}，需求资料已锁定。</p>}
    <ManagedProductFields scope={scope} row={row} value={item} disabled={!writable || !!state.settlementFrozen} lockDemand={locked} onChange={onChange} />
    <details className="booth-edit-item-extra">
      <summary>需求备注</summary>
      <label>需求备注<textarea rows={2} maxLength={2000} value={item.note} disabled={!writable || state.settlementFrozen}
        onChange={event => onChange({ note: event.target.value })} /></label>
      <BoothPictures scope={scope} label="订单备注图" original={row.orderNoteImages ?? []} value={item.noteImages}
        disabled={!writable || !!state.settlementFrozen} onChange={noteImages => onChange({ noteImages })} />
      {row.boothCustomerNote && <p className="booth-edit-hint">{row.boothCustomerNote}</p>}
    </details>
  </fieldset>;
}

export default function BoothManagementEditor({ scope, tasks, revision, writable, onSave, onClose, onOpenTask, onAddDemand }: Props) {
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
  const request = useRef<AbortController>(undefined);
  const attempted = useRef<BoothManagementDraft>(undefined);
  const urlToastTimer = useRef<number>(undefined);
  useEffect(() => () => {
    request.current?.abort();
    if (urlToastTimer.current !== undefined) window.clearTimeout(urlToastTimer.current);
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
  if (editing) {
    try {
      draft = changes(editing, revision);
    } catch (cause) {
      invalid = cause instanceof Error ? cause.message : '请核对任务资料。';
    }
  }
  const dirty = !!draft || !!invalid;

  function update(change: (values: Values) => Values) {
    if (!canEdit || busy || stale || conflict) return;
    attempted.current = undefined;
    setError('');
    setSaved(false);
    setConfirmClose(false);
    setEditing(previous => ({ base: previous?.base ?? latest, values: change(previous?.values ?? latest.values) }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current || conflict || !canEdit || (stale && !attempted.current)) return;
    if (invalid) { setError(invalid); return; }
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
  const navigationDisabled = busy || dirty;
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
        if (dirty) setConfirmClose(true);
        else onClose();
      }}><X size={17} /></button>
    </header>
    {confirmClose && <div className="task-management-inline-error" role="status">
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
      <section className="booth-edit-booth-photo" aria-label="摊位图">
        <strong>摊位图</strong>
        {boothPhoto ? <FieldDemandGallery {...scope} images={[boothPhoto]} label="摊位图" />
          : <p className="booth-edit-hint">暂无摊位图</p>}
      </section>
    </section>

    <div className="booth-edit-demand-header">
      <h3>客户需求</h3>
      {onAddDemand && <Button variant="ghost" size="sm" scene="crisp" disabled={navigationDisabled} onClick={onAddDemand}>
        <Plus size={14} aria-hidden="true" />添加客户需求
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
        {group.tasks.map(task => <ItemEditor key={task.row.taskId} scope={scope} task={task} item={values.items[task.row.taskId]}
          writable={!inputsDisabled} navigationDisabled={navigationDisabled} onOpenTask={onOpenTask} onChange={next => update(previous => ({
            ...previous, items: { ...previous.items, [task.row.taskId]: { ...previous.items[task.row.taskId], ...next } },
          }))} />)}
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
