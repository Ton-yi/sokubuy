import { selectablePrioritiesForEventMode, type EventPriorityMode } from '../domain/priority.ts';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { BoothManagementConflictError, createBoothManagementWriter, type BoothManagementItem } from '../lib/booth-management.ts';
import { mergeBoothExistingProducts, resolveBoothCatalogProducts } from '../lib/booth-product-catalog.ts';
import { inlineAddSubmitButtonLabel, taskEntryAmount } from '../lib/task-management-stage-8l.ts';
import { FieldDemandGallery } from './FieldTaskLocationEditor.tsx';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import {
  demandImagePath, ManagedTaskEditConflictError, MissingTaskImageError, prepareDemandImage, saveTaskLocation, uploadPreparedDemandImage, type ManagedTaskEditCommand,
} from '../lib/field-task-location.ts';
import { operationId } from '../lib/id.ts';
import { createTaskEntryWriter, TaskEntryConflictError, type TaskEntryCatalog, type TaskEntryDraft, type TaskEntryHall } from '../lib/task-entry.ts';
import { loadManagedTasks, type ManagedTask, type TaskManagementScope } from '../lib/task-management.ts';
import { Button } from '../ui/index.ts';
import ManagedProductFields, { CustomerOrderNoteField, managedProductChanges, managedProductLocked, managedProductValues, managementImageValue, sameManagementPictures, type ManagedProductValues, type ManagementPicture } from './ManagedProductFields.tsx';
import { TaskBoothInput, useTaskBoothInput } from './TaskBoothInput.tsx';
import TaskPriorityPicker from './TaskPriorityPicker.tsx';

type Props = {
  priorityMode?: EventPriorityMode;
  scope: TaskManagementScope;
  task: ManagedTask;
  catalog?: TaskEntryCatalog;
  days: readonly string[];
  lockedDays?: readonly (string | null)[];
  disabled: boolean;
  soleBoothTask: boolean;
  boothTasks: readonly ManagedTask[];
  revision: string;
  onDelete: () => void;
  dayLabel: (day: string | null) => string;
  onSaved: (taskId: string, signal: AbortSignal) => Promise<void>;
  onRefresh: () => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
};

type AppendedProduct = ManagedProductValues & { id: number };
type SaveStep = { label: string; run: (signal: AbortSignal) => Promise<void> };
type Attempt = { steps: SaveStep[]; completed: string[] };

const noBooths = [] as const;
const hallLabel = (hall: TaskEntryHall) => [hall.venueName, hall.name].filter(Boolean).join(' · ');

export default function ManagedTaskEditor({ priorityMode = 'three_tier', scope, task, catalog, days, lockedDays, disabled, soleBoothTask, boothTasks, revision, onDelete, dayLabel, onSaved, onRefresh, onDirtyChange }: Props) {
  const [base, setBase] = useState(task);
  const { row, state } = base;
  const sourceDay = row.eventDay ?? null;
  const sourceHall = catalog?.halls.find(hall => hall.day === sourceDay && (row.eventMapId
    ? hall.mapId === row.eventMapId : hall.name === row.hallName && hall.venueName === row.venueName));
  const [selectedDay, setSelectedDay] = useState<string | null>();
  const [selectedHall, setSelectedHall] = useState<string>();
  const [boothEdited, setBoothEdited] = useState(false);
  const day = selectedDay === undefined ? sourceDay : selectedDay;
  const halls = catalog?.halls.filter(hall => hall.day === day) ?? [];
  const hall = halls.find(item => item.id === (selectedHall ?? sourceHall?.id))
    ?? halls.find(item => item.name === row.hallName && item.venueName === row.venueName)
    ?? (day !== sourceDay && halls.length === 1 ? halls[0] : undefined);
  const booth = useTaskBoothInput(hall?.booths ?? noBooths, {
    code: row.boothCode,
    boothId: row.boothIsMapped === false ? undefined : row.joinedBoothIds?.[0] ?? row.eventBoothId,
    partnerId: row.joinedBoothIds?.[1],
  }, {
    ignoreIndependentBoothId: soleBoothTask && !row.joinedBoothIds ? row.eventBoothId : undefined,
    ignoreJoinedBoothId: soleBoothTask && row.joinedBoothIds ? row.eventBoothId : undefined,
  }, hall?.numbering);
  const [values, setValues] = useState(() => managedProductValues(row));
  const [priority, setPriority] = useState(row.priority);
  const [note, setNote] = useState(row.note ?? '');
  const [noteImagesHd, setNoteImagesHd] = useState(false);
  const [noteImages, setNoteImages] = useState<ManagementPicture[]>(() => (row.orderNoteImages ?? []).map(managementImageValue));
  const [appended, setAppended] = useState<AppendedProduct[]>([]);
  const nextProduct = useRef(1);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const inFlight = useRef<AbortController>(undefined);
  const attempt = useRef<Attempt>(undefined);
  const locked = !!(task.state.settlementFrozen || lockedDays?.includes(task.row.eventDay ?? null));
  const locationLocked = locked || !!task.state.settlementLocationLocked;
  const stale = conflict || task.state.version !== state.version || task.row.eventBoothId !== row.eventBoothId;
  const codeChanged = booth.value !== row.boothCode && booth.code !== row.boothCode;
  const hallChanged = !!hall && (sourceHall ? hall.id !== sourceHall.id : hall.name !== row.hallName || hall.venueName !== row.venueName);
  const locationChanged = day !== sourceDay || hallChanged || codeChanged || (boothEdited && row.boothIsMapped === false && !!booth.booth);
  const nameChanged = booth.boothName !== undefined && booth.boothName !== booth.existingBoothName;
  const unmatchedDateOnly = day !== sourceDay && !hallChanged && !codeChanged && !row.joinedBoothIds && !booth.joined && !nameChanged;
  const needsMatch = (locationChanged || nameChanged) && !booth.booth && !unmatchedDateOnly;
  const locationError = locationChanged || nameChanged ? booth.error || (needsMatch ? '请选择目标展厅地图上的摊位。' : '') : '';
  const targetLocked = locationChanged && !!lockedDays?.includes(day);
  const originalValues = managedProductValues(row);
  let patch: ReturnType<typeof managedProductChanges> = {};
  let invalid = '';
  try { patch = managedProductChanges(row, originalValues, values); }
  catch (cause) { invalid = cause instanceof Error ? cause.message : '请核对商品资料。'; }
  const imagesChanged = !sameManagementPictures(noteImages, (row.orderNoteImages ?? []).map(managementImageValue));
  const prioritySiblings = boothTasks.filter(sibling => row.customerDemandId && sibling.row.customerDemandId === row.customerDemandId
    && sibling.row.orderNoteCustomerId === row.orderNoteCustomerId && sibling.row.taskId !== row.taskId);
  const priorityLocked = managedProductLocked(task) || prioritySiblings.some(managedProductLocked);
  const priorityChanged = priorityMode !== 'off' && !priorityLocked && priority !== row.priority;
  const orderChanged = priorityChanged || note !== (row.note ?? '') || imagesChanged;
  const productChanged = !!invalid || Object.keys(patch).length > 0 || locationChanged || nameChanged;

  const hasEdits = productChanged || orderChanged;
  const changed = hasEdits || appended.length > 0;
  const canAppend = !!catalog?.canAdd && !!booth.booth && hall?.canAdd !== false && !targetLocked && !booth.error
    && (row.boothIsMapped !== false || locationChanged);
  const boothExistingProducts = useMemo(() => {
    const targetCatalogItems = booth.booth && !booth.locationError
      ? (booth.selected?.existingProducts ?? resolveBoothCatalogProducts(catalog, {
        boothId: booth.booth.id,
        joinedBoothId: booth.joined?.left.joinedBooth?.id ?? booth.joined?.right.id,
      }))
      : resolveBoothCatalogProducts(catalog, { eventBoothId: row.eventBoothId });
    const siblingRows = locationChanged ? [] : boothTasks.map(item => item.row);
    return mergeBoothExistingProducts({
      catalogProducts: targetCatalogItems,
      rows: siblingRows,
    });
  }, [booth.booth, booth.locationError, booth.selected, booth.joined, catalog, row.eventBoothId, locationChanged, boothTasks]);
  function addProduct() {
    clearAttempt();
    const id = nextProduct.current++;
    setAppended(items => [...items, { id, itemName: '', referencePrice: '', maxPrice: '', quantity: '1', productImages: [] }]);
  }

  const onDirtyChangeRef = useRef(onDirtyChange);
  useEffect(() => { onDirtyChangeRef.current = onDirtyChange; });
  useEffect(() => { onDirtyChangeRef.current?.(changed); }, [changed]);
  useEffect(() => () => {
    inFlight.current?.abort();
    onDirtyChangeRef.current?.(false);
  }, []);

  function rebase() {
    attempt.current = undefined;
    setBase(task);
    setPriority(task.row.priority);
    setNote(task.row.note ?? '');
    setNoteImagesHd(false);
    setNoteImages((task.row.orderNoteImages ?? []).map(managementImageValue));
    setValues(managedProductValues(task.row));
    setSelectedDay(undefined);
    setSelectedHall(undefined);
    setBoothEdited(false);
    booth.reset(task.row.boothCode);
    setConflict(false);
    setError('');
  }

  function clearAttempt() {
    attempt.current = undefined;
    setError('');
  }

  function planSave(): Attempt {
    if (invalid || locationError) throw new Error(invalid || locationError);
    if (booth.nameChangeUnconfirmed) throw new Error('请先确认更新社团名。');
    if (targetLocked || (locationLocked && (locationChanged || nameChanged))) throw new Error('此任务的位置受结算保护。');
    const steps: SaveStep[] = [];
    const uploads = new Map<File, { path: string; prepared: File; uploaded: boolean }>();
    async function uploadPictures(images: ManagementPicture[], signal: AbortSignal) {
      const paths: string[] = [];
      for (const image of images) {
        if (typeof image === 'string') { paths.push(image); continue; }
        let upload = uploads.get(image);
        if (!upload) {
          const prepared = await prepareDemandImage(image, signal, { hd: productImagesHd });
          const path = demandImagePath(scope, row.taskId, prepared, operationId());
          upload = { path, prepared, uploaded: false };
          uploads.set(image, upload);
        }
        if (!upload.uploaded) {
          await uploadPreparedDemandImage(scope, upload.path, upload.prepared, signal);
          upload.uploaded = true;
        }
        paths.push(upload.path);
      }
      return paths;
    }

    const { productImages, productImagesHd, ...product } = patch;
    const move = locationChanged || nameChanged;
    let version = state.version;
    if (orderChanged) {
      const writeBooth = createBoothManagementWriter(scope);
      const item: BoothManagementItem = { taskId: row.taskId, version };
      const items = [item];
      item.noteImages = (row.orderNoteImages ?? []).map(managementImageValue);
      if (note !== (row.note ?? '')) item.note = note.trim() || null;
      if (priorityChanged) {
        item.priority = priority;
        // A demand batch must keep the same priority across its active items at this booth.
        for (const sibling of prioritySiblings) {
          items.push({ taskId: sibling.row.taskId, version: sibling.state.version, priority });
        }
      }
      Object.assign(item, product);
      steps.push({ label: '订单资料', run: async signal => {
        if (productImages) { item.productImages = productImages; item.productImagesHd = productImagesHd; }
        if (imagesChanged) { item.noteImages = noteImages; item.noteImagesHd = noteImagesHd; }
        await writeBooth({ boothId: row.eventBoothId, expectedEventRevision: revision, items }, row.joinedBoothIds?.[0] ?? row.eventBoothId, signal);
      } });
      if (move) steps.push({ label: '核对摊位', run: async signal => {
        const latest = await withFieldRequestDeadline(signal, deadline => loadManagedTasks(scope, deadline));
        const updated = latest.tasks.find(task => task.row.taskId === row.taskId);
        if (!updated || updated.row.eventBoothId !== row.eventBoothId || updated.row.eventDay !== row.eventDay) {
          throw new ManagedTaskEditConflictError('任务位置刚刚有更新，请核对后再保存。');
        }
        version = updated.state.version;
      } });
    }
    if (move || (productChanged && !orderChanged)) {
      const id = operationId();
      const command: ManagedTaskEditCommand = { type: 'edit', items: [{ taskId: row.taskId, version }] };
      if (!orderChanged && Object.keys(product).length) command.product = product;
      if (move) {
        command.targetDay = day;
        if (booth.booth) {
          command.targetBoothId = booth.booth.id;
          if (booth.joined) {
            command.targetJoinedBoothId = booth.joined.right.id;
            command.boothCode = booth.code;
          }
        }
      }
      if (nameChanged) {
        command.boothName = booth.boothName;
        command.expectedBoothName = booth.existingBoothName;
      }
      steps.push({ label: '商品与位置', run: async signal => {
        command.items[0].version = version;
        if (!orderChanged && productImages) command.productImages = await uploadPictures(productImages, signal);
        try {
          await withFieldRequestDeadline(signal, deadline => saveTaskLocation(scope, command, id, deadline));
        } catch (cause) {
          if (cause instanceof MissingTaskImageError) {
            for (const upload of uploads.values()) upload.uploaded = false;
          }
          throw cause;
        }
      } });
    }
    if (appended.length) {
      if (!canAppend || !booth.booth) throw new Error('请选择可添加任务的地图摊位。');
      const writeEntry = createTaskEntryWriter(scope);
      const appendPriority = priorityLocked ? row.priority : priority;
      const draft: TaskEntryDraft = { boothId: booth.booth.id, joinedBoothId: booth.joined?.right.id,
        anchorTaskId: row.taskId, customerId: row.orderNoteCustomerId, customerName: row.customerName,
        priority: selectablePrioritiesForEventMode(priorityMode).includes(appendPriority) ? appendPriority : 'normal', items: appended.map((item, index) => {
          const name = item.itemName.trim();
          if (!name) throw new Error(`请输入追加商品 ${index + 1} 的名称。`);
          return { name, quantity: taskEntryAmount(item.quantity, '需求数量', 1, 1_000_000)!,
            referenceUnitPriceMinor: taskEntryAmount(item.referencePrice, '参考单价', 0),
            maxUnitPriceMinor: taskEntryAmount(item.maxPrice, '单价上限', 0),
            productImagesHd: item.productImagesHd, productImages: item.productImages.filter((image): image is File => typeof image !== 'string') };
        }) };
      steps.push({ label: '追加商品', run: async signal => { await writeEntry(draft, signal); } });
    }
    return { steps, completed: [] };
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || locked || inFlight.current || (!attempt.current && (stale || !changed))) return;
    const request = new AbortController();
    inFlight.current = request;
    setBusy(true);
    setError('');
    try {
      const current = attempt.current ??= planSave();
      while (current.steps.length) {
        const step = current.steps[0];
        await step.run(request.signal);
        current.completed.push(step.label);
        current.steps.shift();
        request.signal.throwIfAborted();
      }
      await onSaved(row.taskId, request.signal);
    } catch (cause) {
      if (request.signal.aborted) return;
      const completed = attempt.current?.completed.join('、');
      if (cause instanceof ManagedTaskEditConflictError || cause instanceof BoothManagementConflictError || cause instanceof TaskEntryConflictError) {
        attempt.current = undefined;
        setConflict(true);
      }
      if (completed || !attempt.current) await onRefresh();
      setError((completed ? `已完成：${completed}。` : '') + (cause instanceof Error ? cause.message : '商品资料暂时无法保存。'));
    } finally {
      inFlight.current = undefined;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  const inputsDisabled = disabled || locked || busy || stale || !!attempt.current?.completed.length;
  const showDays = days.some(date => date !== sourceDay);
  const showHalls = halls.length > 1 || (halls.length > 0 && hallChanged);
  return <form className="booth-edit task-management-item-editor" aria-label="编辑商品" onSubmit={submit}>
    <div className="task-entry">
      {showDays && <label>活动日<select value={day ?? ''} disabled={inputsDisabled || locationLocked} onChange={event => {
        clearAttempt();
        setSelectedDay(event.target.value || null);
        setSelectedHall(undefined);
        booth.reset(booth.value);
      }}>
        {(sourceDay === null || !day) && <option value="">未指定日期</option>}
        {days.map(date => <option key={date} value={date} disabled={date !== sourceDay && lockedDays?.includes(date)}>{dayLabel(date)}</option>)}
      </select></label>}
      {showHalls && <label>展厅<select value={hall?.id ?? ''} disabled={inputsDisabled || locationLocked} onChange={event => {
        clearAttempt();
        setSelectedHall(event.target.value);
        booth.reset(booth.value);
      }}>
        {!hall && <option value="">选择展厅</option>}
        {halls.map(item => <option key={item.id} value={item.id}>{hallLabel(item)}</option>)}
      </select></label>}
      <TaskBoothInput field={booth} label="摊位号" required={false} disabled={inputsDisabled || locationLocked || !hall?.booths.length}
        onChange={() => { setBoothEdited(true); clearAttempt(); }} message={locationError || undefined} />
      {locationLocked && !locked && <p className="booth-edit-hint">此任务的摊位和日期受结算保护。</p>}
    </div>
    <TaskPriorityPicker mode={priorityMode} value={priority} originalValue={row.priority}
      disabled={inputsDisabled || priorityLocked || row.boothIsMapped === false}
      onChange={next => {
        clearAttempt();
        setPriority(next);
      }} />
    <CustomerOrderNoteField scope={scope} original={row.orderNoteImages ?? []} note={note} noteImages={noteImages} noteImagesHd={noteImagesHd}
      disabled={inputsDisabled || row.boothIsMapped === false} onChange={change => {
        clearAttempt();
        if (change.note !== undefined) setNote(change.note);
        if (change.noteImagesHd !== undefined) setNoteImagesHd(change.noteImagesHd);
        if (change.noteImages) setNoteImages(change.noteImages);
      }} />
    {!!row.importedOrderNote?.images.length && <FieldDemandGallery {...scope} images={row.importedOrderNote.images} label="导入的订单备注图" />}
    <ManagedProductFields onAddProduct={!appended.length && canAppend ? addProduct : undefined} scope={scope} row={row} value={values} disabled={inputsDisabled} lockDemand={managedProductLocked(task)}
      existingProducts={boothExistingProducts}
      onChange={change => { clearAttempt(); setValues(previous => ({ ...previous, ...change })); }} />
    {appended.map((product, index) => <fieldset key={product.id} className="booth-edit-item">
      <legend>追加商品 {index + 1}</legend>
      <button type="button" className="task-entry-icon" disabled={inputsDisabled} aria-label={`移除追加商品 ${index + 1}`}
        onClick={() => { clearAttempt(); setAppended(items => items.filter(item => item.id !== product.id)); }}>×</button>
      <ManagedProductFields scope={scope} row={row} value={product} autoFocus disabled={inputsDisabled} lockDemand={false}
        existingProducts={boothExistingProducts}
        onAddProduct={canAppend && index === appended.length - 1 && appended.length < 50 ? addProduct : undefined}
        onChange={change => { clearAttempt(); setAppended(items => items.map(item => item.id === product.id ? { ...item, ...change } : item)); }} />
    </fieldset>)}
    {(stale || (!busy && !!attempt.current?.completed.length)) && <div className="task-management-inline-error" role="status">
      <p>任务资料有更新。当前输入已保留。</p>
      <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={rebase}>载入最新资料</Button>
    </div>}
    {error && <p className="task-management-inline-error" role="alert">{error}</p>}
    <footer className="booth-edit-actions">
      <Button variant="danger" size="sm" disabled={busy || stale} onClick={onDelete}>删除此任务…</Button>
      <Button type="submit" variant="primary" size="sm" scene="crisp" loading={busy}
        disabled={disabled || locked || busy || (!attempt.current && (stale || !changed || !!locationError || !!booth.nameChangeUnconfirmed || targetLocked))}>
        {busy ? '正在保存…' : inlineAddSubmitButtonLabel(hasEdits, appended.length)}
      </Button>
    </footer>
  </form>;
}
