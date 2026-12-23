import { highestPriority, isDemandPriority, type DemandPriority, type EventPriorityMode } from '../domain/priority.ts';
import { resolveBoothInfoUrl } from './booth-info-url.ts';
import type { FieldDemandImage } from './cloud-demand.ts';
import { normalizeCustomerName } from './customer-selection-memory.ts';
import { taskBoothPhoto, taskCatalogImages, taskProductImages } from './field-task-images.ts';
import { managedTaskStatus, sortManagedTasks, taskBoothGroup, type ManagedTask } from './task-management.ts';

export type TaskGalleryPurchaseStatus = 'pending' | 'partial' | 'purchased' | 'unavailable' | 'cancelled';
export type TaskGalleryImage = { image: FieldDemandImage; kind: 'catalog' | 'booth' | 'product' };

export type TaskGalleryCard = {
  boothId: string;
  boothCode: string;
  boothName: string | null;
  boothInfoUrl: string | null;
  day: string | null;
  hallName: string;
  venueName: string;
  joined: boolean;
  unmatched: boolean;
  /** Omitted when the event has priorities switched off. */
  priority: DemandPriority | undefined;
  purchaseStatus: TaskGalleryPurchaseStatus;
  itemCount: number;
  totalRequested: number;
  recordedCount: number;
  /** Sum of the known reference prices; null when no item in the booth has one. */
  plannedMinor: bigint | null;
  plannedUnknownCount: number;
  customers: readonly string[];
  coverImage: FieldDemandImage | null;
  /** Every booth image once, in catalog → booth → product order. */
  images: readonly TaskGalleryImage[];
  noteSnippet: string | null;
  representativeTask: ManagedTask;
  tasks: readonly ManagedTask[];
};

const NOTE_SNIPPET_LIMIT = 140;
const textOrder = new Intl.Collator('zh-Hans', { numeric: true, sensitivity: 'base' });
const asciiCompare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const safeQty = (value: number | null | undefined) => (
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0
);

export function hasUnresolvedBoothPurchase(tasks: readonly ManagedTask[]): boolean {
  return tasks.some(({ state }) => {
    const bp = state.boothPurchase;
    if (!bp) return false;
    if (bp.memberPendingAllocation || bp.pendingAllocation) return true;
    return state.purchase == null && bp.products.some(line => safeQty(line.quantity) > 0);
  });
}

export function resolveBoothAggregateStatus(
  statuses: readonly TaskGalleryPurchaseStatus[],
  hasUnresolvedReceipt: boolean,
): TaskGalleryPurchaseStatus {
  if (hasUnresolvedReceipt) return 'partial';
  if (statuses.length === 0) return 'pending';
  const [first] = statuses;
  if (statuses.every(status => status === first)) return first;
  if (statuses.every(status => status === 'unavailable' || status === 'cancelled')) return 'unavailable';
  return 'partial';
}

function collectImages(tasks: readonly ManagedTask[]): TaskGalleryImage[] {
  const seen = new Set<string>();
  const images: TaskGalleryImage[] = [];

  function push(kind: TaskGalleryImage['kind'], candidates: readonly FieldDemandImage[]) {
    for (const image of candidates) {
      const path = image.path?.trim();
      const url = image.url?.trim();
      const keys = [path && `path:${path}`, url && `url:${url}`].filter((key): key is string => Boolean(key));
      if (!keys.length || keys.some(key => seen.has(key))) continue;
      for (const key of keys) seen.add(key);
      images.push({ image, kind });
    }
  }

  // One pass per kind: a later task's catalog image still outranks an earlier task's booth photo.
  for (const { row } of tasks) push('catalog', taskCatalogImages(row));
  for (const { row } of tasks) {
    const photo = taskBoothPhoto(row);
    if (photo) push('booth', [photo]);
  }
  for (const { row } of tasks) push('product', taskProductImages(row));
  return images;
}

function sumPlanned(tasks: readonly ManagedTask[]): Pick<TaskGalleryCard, 'plannedMinor' | 'plannedUnknownCount'> {
  let planned = 0n;
  let plannedUnknownCount = 0;
  for (const { row } of tasks) {
    const price = row.referenceUnitPriceMinor;
    if (price != null && Number.isSafeInteger(price) && price >= 0) planned += BigInt(price) * BigInt(safeQty(row.quantityRequested));
    else plannedUnknownCount += 1;
  }
  return { plannedMinor: plannedUnknownCount === tasks.length ? null : planned, plannedUnknownCount };
}

function resolveNoteSnippet(tasks: readonly ManagedTask[]): string | null {
  const sources: readonly ((task: ManagedTask) => string | null | undefined)[] = [
    ({ row }) => row.boothTaskNote?.text,
    ({ row }) => row.boothCustomerNote,
    ({ row }) => row.note,
  ];
  for (const read of sources) {
    for (const task of tasks) {
      const text = read(task)?.replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const chars = [...text];
      return chars.length > NOTE_SNIPPET_LIMIT ? `${chars.slice(0, NOTE_SNIPPET_LIMIT).join('').trimEnd()}…` : text;
    }
  }
  return null;
}

function firstText(tasks: readonly ManagedTask[], read: (task: ManagedTask) => string | null | undefined): string | null {
  for (const task of tasks) {
    const text = read(task)?.trim();
    if (text) return text;
  }
  return null;
}

function buildCard(boothId: string, tasks: readonly ManagedTask[], priorityMode?: EventPriorityMode): TaskGalleryCard {
  const [representativeTask] = tasks;
  const { row } = representativeTask;
  const statuses = tasks.map(managedTaskStatus);
  const images = collectImages(tasks);
  const customers = new Set(tasks.map(task => normalizeCustomerName(task.row.customerName)).filter(Boolean));
  return {
    boothId,
    boothCode: row.boothCode,
    boothName: firstText(tasks, task => task.row.boothName),
    boothInfoUrl: firstText(tasks, task => resolveBoothInfoUrl(task.row)),
    day: row.eventDay ?? null,
    hallName: row.hallName,
    venueName: row.venueName,
    joined: tasks.some(task => Boolean(task.row.joinedBoothIds)),
    unmatched: tasks.some(task => task.row.boothIsMapped === false),
    priority: priorityMode === 'off' ? undefined
      : highestPriority(tasks.map(task => (isDemandPriority(task.row.priority) ? task.row.priority : 'normal'))),
    purchaseStatus: resolveBoothAggregateStatus(statuses, hasUnresolvedBoothPurchase(tasks)),
    itemCount: tasks.length,
    totalRequested: tasks.reduce((sum, task) => sum + safeQty(task.row.quantityRequested), 0),
    recordedCount: statuses.filter(status => status !== 'pending').length,
    ...sumPlanned(tasks),
    customers: [...customers].sort((a, b) => textOrder.compare(a, b) || asciiCompare(a, b)),
    coverImage: images[0]?.image ?? null,
    images,
    noteSnippet: resolveNoteSnippet(tasks),
    representativeTask,
    tasks,
  };
}

function compareCards(a: TaskGalleryCard, b: TaskGalleryCard): number {
  return Number(a.day === null) - Number(b.day === null)
    || textOrder.compare(a.day ?? '', b.day ?? '')
    || textOrder.compare(a.venueName, b.venueName)
    || textOrder.compare(a.hallName, b.hallName)
    || textOrder.compare(a.boothCode, b.boothCode)
    || asciiCompare(a.boothId, b.boothId);
}

/** One card per booth and day, for the gallery view of the task list. */
export function buildTaskGalleryCards(
  tasks: readonly ManagedTask[],
  options?: { priorityMode?: EventPriorityMode },
): TaskGalleryCard[] {
  const booths = new Map<string, ManagedTask[]>();
  for (const task of [...tasks].sort(sortManagedTasks)) {
    const boothId = taskBoothGroup(task.row);
    const group = booths.get(boothId);
    if (group) group.push(task);
    else booths.set(boothId, [task]);
  }
  return [...booths].map(([boothId, group]) => buildCard(boothId, group, options?.priorityMode)).sort(compareCards);
}
