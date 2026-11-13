import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ChevronRight, ImagePlus, Plus, Trash2, X } from 'lucide-react';
import { BoothManagementConflictError, type BoothManagementDraft, type BoothManagementItem } from '../lib/booth-management.ts';
import type { DemandPriority, FieldDemandImage } from '../lib/cloud-demand.ts';
import { taskBoothPhoto, taskCatalogImages, taskProductImages } from '../lib/field-task-images.ts';
import { demandImagePath } from '../lib/field-task-location.ts';
import type { ManagedTask, TaskManagementScope } from '../lib/task-management.ts';
import { fieldInteger } from './FieldPurchaseEditor.tsx';
import { FieldDemandGallery } from './FieldTaskLocationEditor.tsx';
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

type Picture = string | File;
type ItemValues = {
  itemName: string;
  quantity: string;
  referencePrice: string;
  maxPrice: string;
  note: string;
  productImages: Picture[];
};
type CustomerValues = { customerName: string; priority: DemandPriority };
type Values = {
  boothName: string;
  boothNote: string;
  catalogImages: Picture[];
  customers: Record<string, CustomerValues>;
  items: Record<string, ItemValues>;
};
type CustomerGroup = { id: string; tasks: ManagedTask[]; locked: boolean };
type Snapshot = { signature: string; tasks: readonly ManagedTask[]; groups: CustomerGroup[]; values: Values };
type Editing = { base: Snapshot; values: Values };

const imageTypes = 'image/jpeg,image/png,image/webp,image/heic,image/heif';
const imageValue = (image: FieldDemandImage) => image.path || image.url;
const samePictures = (a: readonly Picture[], b: readonly Picture[]) => a.length === b.length && a.every((image, index) => image === b[index]);
const groupId = ({ row }: ManagedTask) => row.customerDemandId || row.taskId;
const demandLocked = ({ state }: ManagedTask) => !!(state.purchase || state.executionStatus === 'done' || state.settlementFrozen || state.settlementLocationLocked);

function snapshot(tasks: readonly ManagedTask[]): Snapshot {
  const first = tasks[0]?.row;
  const catalogImages = first ? taskCatalogImages(first).map(imageValue) : [];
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
    group.locked ||= demandLocked(task);
    items[row.taskId] = {
      itemName: row.itemName,
      quantity: String(row.quantityRequested),
      referencePrice: row.referenceUnitPriceMinor?.toString() ?? '',
      maxPrice: row.maxUnitPriceMinor?.toString() ?? '',
      note: row.note ?? '',
      productImages: taskProductImages(row).map(imageValue),
    };
  }
  return {
    signature: JSON.stringify([first?.eventBoothId, first?.boothName, first?.boothTaskNote?.version, catalogImages,
      tasks.map(({ row, state }) => [row.taskId, state.version, demandLocked({ row, state }), state.settlementFrozen]).sort()]),
    tasks,
    groups: [...groups.values()],
    values: {
      boothName: first?.boothName ?? '',
      boothNote: first?.boothTaskNote?.text ?? '',
      catalogImages,
      customers,
      items,
    },
  };
}

function price(value: string, label: string) {
  if (!value.trim()) return null;
  const parsed = fieldInteger(value);
  if (parsed === null) throw new Error(`请输入有效的${label}。`);
  return parsed;
}

function changes({ base, values }: Editing, revision: string): BoothManagementDraft | undefined {
  const before = base.values;
  const draft: BoothManagementDraft = { boothId: base.tasks[0].row.eventBoothId, expectedEventRevision: revision };
  if (values.boothName !== before.boothName) {
    if ([...values.boothName].length > 200) throw new Error('社团名最多 200 个字符。');
    draft.boothName = values.boothName.trim() ? values.boothName : null;
  }
  if (values.boothNote !== before.boothNote) draft.boothNote = { text: values.boothNote };
  if (!samePictures(values.catalogImages, before.catalogImages)) draft.catalogImages = values.catalogImages;
  const items: BoothManagementItem[] = [];
  for (const { row, state } of base.tasks) {
    const item = values.items[row.taskId];
    const original = before.items[row.taskId];
    const customerKey = groupId({ row, state });
    const customer = values.customers[customerKey];
    const previousCustomer = before.customers[customerKey];
    const patch: BoothManagementItem = { taskId: row.taskId, version: state.version };
    if (customer.customerName.trim() !== previousCustomer.customerName.trim()) {
      if (!customer.customerName.trim()) throw new Error('请输入客户名。');
      patch.customerName = customer.customerName.trim();
    }
    if (customer.priority !== previousCustomer.priority) patch.priority = customer.priority;
    if (item.itemName.trim() !== original.itemName.trim()) {
      if (!item.itemName.trim()) throw new Error('请输入商品名称。');
      patch.itemName = item.itemName.trim();
    }
    if (item.quantity !== original.quantity) {
      const quantity = fieldInteger(item.quantity, 1_000_000);
      if (quantity === null || quantity < 1) throw new Error('需求数量须为 1 到 100 万之间的整数。');
      if (quantity !== row.quantityRequested) patch.quantityRequested = quantity;
    }
    if (item.referencePrice !== original.referencePrice) {
      const value = price(item.referencePrice, '参考单价');
      if (value !== row.referenceUnitPriceMinor) patch.referenceUnitPriceMinor = value;
    }
    if (item.maxPrice !== original.maxPrice) {
      const value = price(item.maxPrice, '单价上限');
      if (value !== row.maxUnitPriceMinor) patch.maxUnitPriceMinor = value;
    }
    if (item.note !== original.note) patch.note = item.note.trim() ? item.note : null;
    if (!samePictures(item.productImages, original.productImages)) patch.productImages = item.productImages;
    if (Object.keys(patch).length > 2) items.push(patch);
  }
  if (items.length) draft.items = items;
  if (items.length > 200) throw new Error('一次最多修改 200 项需求，请分次保存。');
  return draft.boothName !== undefined || draft.boothNote || draft.catalogImages || draft.items ? draft : undefined;
}

function PendingImage({ file }: { file: File }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const path = URL.createObjectURL(file);
    setUrl(path);
    return () => URL.revokeObjectURL(path);
  }, [file]);
  return url ? <img src={url} alt="" /> : null;
}

function BoothPictures({ scope, original, value, label, disabled, countUploaded, onChange, children }: {
  scope: TaskManagementScope;
  original: readonly FieldDemandImage[];
  value: Picture[];
  label: string;
  disabled: boolean;
  countUploaded?: (value: Picture) => boolean;
  onChange: (value: Picture[]) => void;
  children?: ReactNode;
}) {
  const [error, setError] = useState('');
  const retained = original.filter(image => value.includes(imageValue(image)));
  function add(files: readonly File[]) {
    if (disabled || !files.length) return;
    try {
      const count = countUploaded ? value.filter(countUploaded).length : value.length;
      if (count + files.length > 10) throw new Error(`${label}最多上传 10 张。`);
      files.forEach(file => demandImagePath(scope, 'validation', file, 'validation'));
      onChange([...value, ...files]);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法添加图片。');
    }
  }

  return <div className="booth-edit-pictures" onPaste={event => {
    if (disabled) return;
    const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'));
    if (!files.length) return;
    event.preventDefault();
    add(files);
  }} onDragOver={event => {
    if (!disabled && event.dataTransfer.types.includes('Files')) event.preventDefault();
  }} onDrop={event => {
    if (disabled || !event.dataTransfer.files.length) return;
    event.preventDefault();
    add(Array.from(event.dataTransfer.files));
  }}>
    {children}
    {retained.length > 0 && <FieldDemandGallery {...scope} images={retained} label={label} />}
    {value.length > 0 && !disabled && <ul>{value.map((image, index) => {
      const name = typeof image === 'string' ? `${label} ${index + 1}` : image.name || `${label} ${index + 1}`;
      return <li key={`${name}-${index}`}>
        {typeof image !== 'string' && <PendingImage file={image} />}
        <span>{name}</span>
        <button type="button" className="task-entry-icon" aria-label={`移除 ${name}`} onClick={() => {
          onChange(value.filter((_, position) => position !== index));
          setError('');
        }}><Trash2 size={14} /></button>
      </li>;
    })}</ul>}
    {!disabled && <label className="secondary field-task-location-file"><ImagePlus size={15} />上传{label}
      <input type="file" accept={imageTypes} multiple onChange={event => {
        add(Array.from(event.target.files ?? []));
        event.target.value = '';
      }} />
    </label>}
    {error && <p className="field-error" role="alert">{error}</p>}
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
  const locked = demandLocked(task);
  return <fieldset className="booth-edit-item" data-task-id={row.taskId}>
    <div className="booth-edit-item-header">
      <strong>{item.itemName || row.itemName}</strong>
      <button type="button" className="text-button" disabled={navigationDisabled} onClick={() => onOpenTask(row.taskId)}>
        任务详情<ChevronRight size={14} />
      </button>
    </div>
    {locked && <p className="booth-edit-hint">{state.settlementFrozen || state.settlementLocationLocked ? '结算保护中' : '已有购买结果'}，需求资料已锁定。</p>}
    <label>商品名称<input value={item.itemName} maxLength={300} disabled={!writable || locked}
      onChange={event => onChange({ itemName: event.target.value })} /></label>
    <div className="booth-edit-item-fields">
      <label>需求数量<input inputMode="numeric" value={item.quantity} disabled={!writable || locked}
        onChange={event => onChange({ quantity: event.target.value })} /></label>
      <label>参考单价（日元）<input inputMode="numeric" value={item.referencePrice} disabled={!writable || locked}
        onChange={event => onChange({ referencePrice: event.target.value })} /></label>
      <label>单价上限（日元）<input inputMode="numeric" value={item.maxPrice} disabled={!writable || locked}
        onChange={event => onChange({ maxPrice: event.target.value })} /></label>
    </div>
    <details className="booth-edit-item-extra">
      <summary>需求备注与商品图</summary>
      <label>需求备注<textarea rows={2} maxLength={2000} value={item.note} disabled={!writable || state.settlementFrozen}
        onChange={event => onChange({ note: event.target.value })} /></label>
      <BoothPictures scope={scope} original={taskProductImages(row)} value={item.productImages} label="商品图"
        disabled={!writable || !!state.settlementFrozen} onChange={productImages => onChange({ productImages })} />
      {row.boothCustomerNote && <p className="booth-edit-hint">{row.boothCustomerNote}</p>}
    </details>
  </fieldset>;
}

export default function BoothManagementEditor({ scope, tasks, revision, writable, onSave, onClose, onOpenTask, onAddDemand }: Props) {
  const latest = useMemo(() => snapshot(tasks), [tasks]);
  const [editing, setEditing] = useState<Editing>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const request = useRef<AbortController>(undefined);
  const attempted = useRef<BoothManagementDraft>(undefined);
  useEffect(() => () => request.current?.abort(), []);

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
      <button type="button" className="secondary" disabled={busy} onClick={onClose}>放弃修改并关闭</button>
      <button type="button" className="text-button" onClick={() => setConfirmClose(false)}>继续编辑</button>
    </div>}

    <section className="booth-edit-info" aria-label="摊位资料">
      <label>社团名<input value={values.boothName} disabled={inputsDisabled} maxLength={400}
        onChange={event => update(previous => ({ ...previous, boothName: event.target.value }))} /></label>
      <BoothPictures scope={scope} original={taskCatalogImages(first)} value={values.catalogImages} label="品书图"
        countUploaded={image => typeof image !== 'string' || (image.startsWith(`${scope.teamId}/${scope.eventId}/`) && image.split('/')[3] === 'note')}
        disabled={inputsDisabled} onChange={catalogImages => update(previous => ({ ...previous, catalogImages }))}>
        <label>摊位备注<textarea rows={3} maxLength={2000} value={values.boothNote} disabled={inputsDisabled}
          placeholder="粘贴或拖入的图片会加入品书图"
          onChange={event => update(previous => ({ ...previous, boothNote: event.target.value }))} /></label>
        <strong>品书图</strong>
      </BoothPictures>
      {first.boothURL && <a href={first.boothURL} target="_blank" rel="noreferrer">打开摊位链接</a>}
      <section className="booth-edit-booth-photo" aria-label="摊位图">
        <strong>摊位图</strong>
        {boothPhoto ? <FieldDemandGallery {...scope} images={[boothPhoto]} label="摊位图" />
          : <p className="booth-edit-hint">暂无摊位图</p>}
      </section>
    </section>

    <div className="booth-edit-demand-header">
      <h3>客户需求</h3>
      {onAddDemand && <button type="button" className="text-button" disabled={navigationDisabled} onClick={onAddDemand}>
        <Plus size={15} />添加客户需求
      </button>}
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
      {!stale && <button type="button" className="secondary" disabled={busy} onClick={() => {
        setConflict(false);
        setError('');
      }}>按最新活动修订继续编辑</button>}
      <button type="button" className="secondary" disabled={busy} onClick={() => {
        setEditing(undefined);
        attempted.current = undefined;
        setConflict(false);
        setError('');
      }}>放弃当前修改并载入最新资料</button>
    </div>}
    {error && <p className="task-management-inline-error" role="alert">{error}</p>}
    {saved && <p className="booth-edit-hint" role="status">已保存摊位修改。</p>}
    <footer className="booth-edit-actions">
      <button type="submit" className="primary" disabled={!canEdit || busy || conflict || (!dirty && !attempted.current) || (stale && !attempted.current)}>
        {busy ? '正在保存…' : '保存摊位修改'}
      </button>
    </footer>
  </form>;
}
