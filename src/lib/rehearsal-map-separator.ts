import { buildBoothCode } from '../domain/booths.ts';
import type { BoothUnit } from '../domain/types.ts';
import { formatJoinedBoothCode } from './task-entry-booth.ts';
import type { RehearsalHallDefinition, RehearsalPersistedState } from './rehearsal-field-dataset.ts';

export function rehearsalHallWithFormat(source: RehearsalHallDefinition, hyphenated: boolean, templateVersionId: string) {
  const format = hyphenated ? 'hyphenated' : 'compact';
  if (source.numbering.format === format && source.templateVersionId === templateVersionId) return source;
  const numbering = { ...source.numbering, format } as const;
  const units = source.map.units.map(unit => ({ ...unit, code: buildBoothCode(unit, numbering) }));
  const map = { ...source.map, templateVersionId, numbering, units };
  return { ...source, map, numbering, templateVersionId, activity: { ...source.activity, map },
    row: { ...source.row, template_version_id: templateVersionId } };
}

type RetainedLabel = { id: string; code: string; boothIds?: [string, string]; boothCodes?: [string, string] };

export function updateRehearsalBoothLabels(state: RehearsalPersistedState & { retainedBooths?: Record<string, RetainedLabel> },
  units: ReadonlyMap<string, { unit: BoothUnit }>) {
  function label(id: string, halves?: readonly string[]) {
    const left = halves && units.get(halves[0])?.unit;
    const right = halves && units.get(halves[1])?.unit;
    return left && right ? { code: formatJoinedBoothCode(left, right), halves: [left.code, right.code] as [string, string] }
      : { code: units.get(id)?.unit.code };
  }
  const taskLabels = new Map<string, string>();
  const boothLabels = new Map<string, string>();
  for (const task of state.tasks) {
    if (task.boothIsMapped === false) continue;
    const next = label(task.eventBoothId, task.joinedBoothIds);
    if (!next.code) continue;
    task.boothCode = next.code;
    if (next.halves) task.joinedBoothCodes = next.halves;
    taskLabels.set(task.taskId, next.code);
    boothLabels.set(task.eventBoothId, next.code);
  }
  for (const entry of Object.values(state.retainedBooths ?? {})) {
    const next = label(entry.id, entry.boothIds);
    if (next.code) entry.code = next.code;
    if (next.halves) entry.boothCodes = next.halves;
    boothLabels.set(entry.id, entry.code);
  }
  const boothLabel = (id: string) => boothLabels.get(id) ?? units.get(id)?.unit.code;
  for (const route of state.routes) for (const stop of route.stops) {
    stop.boothCode = boothLabel(stop.boothId) ?? stop.boothCode;
  }
  for (const mark of state.locationMarks) {
    if (mark.boothId) mark.boothNumber = boothLabel(mark.boothId) ?? mark.boothNumber;
  }
  for (const reminder of state.deferrals) {
    reminder.boothCode = taskLabels.get(reminder.taskId) ?? (reminder.boothId && boothLabel(reminder.boothId)) ?? reminder.boothCode;
  }
  const receiptLabels = new Map<string, string>();
  for (const task of state.taskStates) {
    const code = taskLabels.get(task.taskId);
    if (task.boothPurchase && code) receiptLabels.set(task.boothPurchase.id, code);
  }
  for (const allocation of state.allocations) {
    allocation.boothCode = receiptLabels.get(allocation.id) ?? allocation.boothCode;
  }
  for (const item of state.unallocatedItems) item.boothCode = receiptLabels.get(item.receiptId) ?? item.boothCode;
  for (const expense of state.boothExpenses ?? []) expense.boothCode = receiptLabels.get(expense.receiptId) ?? expense.boothCode;
}
