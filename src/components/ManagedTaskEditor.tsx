import { useEffect, useRef, useState, type FormEvent } from 'react';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import {
  demandImagePath, ManagedTaskEditConflictError, saveTaskLocation, uploadDemandImage, type ManagedTaskEditCommand,
} from '../lib/field-task-location.ts';
import { operationId } from '../lib/id.ts';
import type { TaskEntryCatalog, TaskEntryHall } from '../lib/task-entry.ts';
import type { ManagedTask, TaskManagementScope } from '../lib/task-management.ts';
import { Button } from '../ui/index.ts';
import ManagedProductFields, { managedProductChanges, managedProductLocked, managedProductValues } from './ManagedProductFields.tsx';
import { TaskBoothInput, useTaskBoothInput } from './TaskBoothInput.tsx';

type Props = {
  scope: TaskManagementScope;
  task: ManagedTask;
  catalog?: TaskEntryCatalog;
  days: readonly string[];
  lockedDays?: readonly (string | null)[];
  disabled: boolean;
  soleBoothTask: boolean;
  dayLabel: (day: string | null) => string;
  onSaved: (taskId: string, signal: AbortSignal) => Promise<void>;
  onRefresh: () => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
};

type Attempt = {
  id: string;
  command: ManagedTaskEditCommand;
  uploads: { path: string; file: File }[];
};

const noBooths = [] as const;
const hallLabel = (hall: TaskEntryHall) => [hall.venueName, hall.name].filter(Boolean).join(' · ');

export default function ManagedTaskEditor({ scope, task, catalog, days, lockedDays, disabled, soleBoothTask, dayLabel, onSaved, onRefresh, onDirtyChange }: Props) {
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
  const changed = !!invalid || Object.keys(patch).length > 0 || locationChanged || nameChanged;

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

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || locked || inFlight.current || (stale && !attempt.current) || (!changed && !attempt.current)) return;
    if (!attempt.current) {
      if (invalid || locationError || booth.nameChangeUnconfirmed || targetLocked || (locationLocked && (locationChanged || nameChanged))) {
        setError(invalid || locationError || (booth.nameChangeUnconfirmed ? '请先确认更新社团名。' : '此任务的位置受结算保护。'));
        return;
      }
      const { productImages, itemName, quantityRequested, referenceUnitPriceMinor, maxUnitPriceMinor } = patch;
      const product = { itemName, quantityRequested, referenceUnitPriceMinor, maxUnitPriceMinor };
      const command: ManagedTaskEditCommand = { type: 'edit', items: [{ taskId: row.taskId, version: state.version }] };
      if (Object.values(product).some(value => value !== undefined)) command.product = product;
      if (locationChanged || nameChanged) {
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
      const uploads: Attempt['uploads'] = [];
      if (productImages) command.productImages = productImages.map(image => {
        if (typeof image === 'string') return image;
        const path = demandImagePath(scope, row.taskId, image, operationId());
        uploads.push({ path, file: image });
        return path;
      });
      attempt.current = { id: operationId(), command, uploads };
    }
    const current = attempt.current;
    const request = new AbortController();
    inFlight.current = request;
    setBusy(true);
    setError('');
    try {
      for (const { path, file } of current.uploads) {
        await withFieldRequestDeadline(request.signal, signal => uploadDemandImage(scope, path, file, signal));
      }
      await withFieldRequestDeadline(request.signal, signal => saveTaskLocation(scope, current.command, current.id, signal));
      if (request.signal.aborted) return;
      await onSaved(row.taskId, request.signal);
    } catch (cause) {
      if (request.signal.aborted) return;
      if (cause instanceof ManagedTaskEditConflictError) {
        attempt.current = undefined;
        setConflict(true);
        await onRefresh();
      }
      setError(cause instanceof Error ? cause.message : '商品资料暂时无法保存。');
    } finally {
      inFlight.current = undefined;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  const inputsDisabled = disabled || locked || busy || stale;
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
    <ManagedProductFields scope={scope} row={row} value={values} disabled={inputsDisabled} lockDemand={managedProductLocked(task)}
      onChange={change => { clearAttempt(); setValues(previous => ({ ...previous, ...change })); }} />
    {stale && <div className="task-management-inline-error" role="status">
      <p>任务资料有更新。当前输入已保留。</p>
      <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={rebase}>载入最新资料</Button>
    </div>}
    {error && <p className="task-management-inline-error" role="alert">{error}</p>}
    <footer className="booth-edit-actions">
      <Button type="submit" variant="primary" size="sm" scene="crisp" loading={busy}
        disabled={disabled || locked || busy || (!attempt.current && (stale || !changed || !!locationError || !!booth.nameChangeUnconfirmed || targetLocked))}>
        {busy ? '正在保存…' : '保存商品修改'}
      </Button>
    </footer>
  </form>;
}
