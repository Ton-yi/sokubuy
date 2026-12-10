import { isConflictCode } from './conflict-code.ts';
import type { NumberingRule } from '../domain/types.ts';
import type { BoothExistingProductSource } from './booth-product-catalog.ts';
import type { BoothTaskNote, DemandPriority, FieldDemandImage } from './cloud-demand.ts';
import { withFieldRequestDeadline } from './field-operations.ts';
import { createDemandImagePreparer, demandImagePath, mapWithConcurrency, UPLOAD_IMAGE_CONCURRENCY, uploadPreparedDemandImage, type DemandImageProfile } from './field-task-location.ts';
import { operationId } from './id.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import type { TaskManagementScope } from './task-management.ts';

export type TaskEntryJoinedBooth = {
  id: string;
  code: string;
  boothIds: [string, string];
  boothCodes: [string, string];
  hasTasks: boolean;
  boothName?: string | null;
  boothInfoUrl?: string | null;
  boothURL?: string | null;
  note?: BoothTaskNote;
  catalogImages?: FieldDemandImage[];
  existingProducts?: BoothExistingProductSource[];
};

export type TaskEntryBooth = {
  id: string;
  code: string;
  prefix: string;
  number: number;
  suffix: string;
  cellId?: string;
  hasIndependentTasks?: boolean;
  joinedBooth?: TaskEntryJoinedBooth;
  boothName?: string | null;
  boothInfoUrl?: string | null;
  boothURL?: string | null;
  note?: BoothTaskNote;
  catalogImages?: FieldDemandImage[];
  existingProducts?: BoothExistingProductSource[];
};

export type TaskEntryHall = {
  id: string;
  day: string | null;
  name: string;
  venueName: string;
  mapId?: string | null;
  numbering?: NumberingRule;
  canAdd?: boolean;
  booths: TaskEntryBooth[];
};

export type TaskEntryCatalog = {
  days: (string | null)[];
  halls: TaskEntryHall[];
  customers: string[];
  canAdd: boolean;
};

export type TaskEntryDraft = {
  boothId: string;
  joinedBoothId?: string;
  boothName?: string;
  expectedBoothName?: string | null;
  boothInfoUrl?: string | null;
  customerName: string;
  customerId?: string;
  anchorTaskId?: string;
  priority: DemandPriority;
  boothNote?: { text: string; version: string | null };
  catalogImages?: File[];
  catalogImagesHd?: boolean;
  orderNote?: { text: string; images: File[]; hd?: boolean };
  items: {
    name: string;
    referenceUnitPriceMinor: number | null;
    quantity: number;
    maxUnitPriceMinor: number | null;
    productImages: File[];
    productImagesHd?: boolean;
  }[];
};

type Upload = { file: File; path: string };
type TaskEntryItem = Omit<TaskEntryDraft['items'][number], 'productImages'> & { taskId: string; images: string[]; orderNote?: { text: string; images: string[] } };
type TaskEntryNote = NonNullable<TaskEntryDraft['boothNote']> & { images: string[] };

type EntryAttempt = {
  id: string;
  signature: string;
  uploads: Upload[];
  command: Omit<TaskEntryDraft, 'items' | 'boothNote' | 'catalogImages' | 'orderNote'> & { items: TaskEntryItem[]; boothNote?: TaskEntryNote };
};

export class TaskEntryConflictError extends Error {}

export async function loadTaskEntryCatalog(scope: TaskManagementScope, signal: AbortSignal): Promise<TaskEntryCatalog> {
  const { client, teamId, eventId, userId } = scope;
  const bearer = await mapRequestBearer(client, userId, signal);
  const { data, error } = await client.rpc('task_entry_catalog', { p_team_id: teamId, p_event_id: eventId })
    .setHeader('Authorization', bearer).abortSignal(signal);
  await mapRequestBearer(client, userId, signal);
  if (error?.code === '42501') throw new Error('当前账号无法读取录入所需的活动地图和客户。');
  if (error || !Array.isArray(data?.days) || !Array.isArray(data.halls) || !Array.isArray(data.customers)
    || typeof data.canAdd !== 'boolean') throw new Error('暂时无法读取活动摊位和客户。');
  return data as TaskEntryCatalog;
}

export function createTaskEntryWriter(scope: TaskManagementScope) {
  const getPrepared = createDemandImagePreparer();
  const fileIds = new WeakMap<File, string>();
  const uploaded = new Set<string>();
  let attempt: EntryAttempt | undefined;

  function imageId(file: File) {
    const existing = fileIds.get(file);
    if (existing) return existing;
    const id = operationId();
    fileIds.set(file, id);
    return id;
  }

  function prepare(draft: TaskEntryDraft): EntryAttempt {
    const { items: draftItems, boothNote, catalogImages, catalogImagesHd: _catalogImagesHd, orderNote, expectedBoothName, ...entry } = draft;
    // A refreshed catalog may show the new name before the save receipt arrives.
    // Replay that write with its original expected name and operation ID.
    const signature = JSON.stringify({ ...entry, items: draftItems, boothNote, catalogImages, orderNote },
      (_key, value: unknown) => value instanceof File ? imageId(value) : value);
    if (attempt?.signature === signature) return attempt;

    const uploads: Upload[] = [];
    function imagePaths(files: File[], owner: string) {
      return files.map(file => {
        const fileName = demandImagePath(scope, owner, file, imageId(file)).split('/').pop();
        const path = [scope.teamId, scope.eventId, draft.boothId, owner, fileName].join('/');
        uploads.push({ file, path });
        return path;
      });
    }
    const items = draftItems.map(({ productImages, ...item }, index) => {
      const taskId = operationId();
      return { ...item, taskId, images: imagePaths(productImages, taskId),
        ...(index === 0 && orderNote ? { orderNote: { text: orderNote.text, images: imagePaths(orderNote.images, taskId) } } : {}) };
    });
    const command: EntryAttempt['command'] = { ...entry, expectedBoothName, items };
    if (boothNote) command.boothNote = { ...boothNote, images: imagePaths(catalogImages ?? [], 'note') };
    return { id: operationId(), signature, uploads, command };
  }

  return async function save(draft: TaskEntryDraft, signal: AbortSignal): Promise<string[]> {
    async function prepareImages(files: File[], profile: DemandImageProfile = 'default', hd?: boolean) {
      const images: File[] = [];
      for (const file of files) images.push(await getPrepared(file, signal, profile, { hd }));
      return images;
    }
    const preparedDraft: TaskEntryDraft = { ...draft, items: [] };
    if (draft.catalogImages) {
      preparedDraft.catalogImages = await prepareImages(draft.catalogImages, draft.catalogImagesHd === false ? 'default' : 'catalog');
    }
    if (draft.orderNote) preparedDraft.orderNote = { ...draft.orderNote, images: await prepareImages(draft.orderNote.images, 'default', draft.orderNote.hd) };
    for (const { productImagesHd, ...item } of draft.items) {
      preparedDraft.items.push({ ...item, productImages: await prepareImages(item.productImages, 'default', productImagesHd) });
    }
    const current = prepare(preparedDraft);
    attempt = current;
    const seenPaths = new Set<string>();
    const pendingUploads = current.uploads.filter(({ path }) => {
      if (uploaded.has(path) || seenPaths.has(path)) return false;
      seenPaths.add(path);
      return true;
    });
    await mapWithConcurrency(pendingUploads, UPLOAD_IMAGE_CONCURRENCY, async ({ file, path }) => {
      await uploadPreparedDemandImage(scope, path, file, signal);
      uploaded.add(path);
    }, signal);
    const { client, teamId, eventId, userId } = scope;
    const taskIds = await withFieldRequestDeadline(signal, async deadline => {
      const bearer = await mapRequestBearer(client, userId, deadline);
      const { data, error } = await client.rpc('task_entry_add', {
        p_team_id: teamId, p_event_id: eventId, p_operation_id: current.id, p_command: current.command,
      }).setHeader('Authorization', bearer).abortSignal(deadline);
      await mapRequestBearer(client, userId, deadline);
      if (error?.code === '42501') throw new Error('当前账号无法在这个活动日添加任务。');
      if (isConflictCode(error?.code) && error.message === 'The booth circle name changed. Refresh before saving.') {
        if (attempt === current) attempt = undefined;
        throw new TaskEntryConflictError('这个摊位的社团名刚刚有更新，请核对后重试。');
      }
      if (isConflictCode(error?.code) && (error.message === 'The selected customer no longer matches.'
        || error.message === 'The task customer changed. Refresh before saving.')) {
        throw new TaskEntryConflictError('客户资料已更新，请核对该商品所属的客户后重试。');
      }
      if (isConflictCode(error?.code)) throw new TaskEntryConflictError('摊位备注或活动地图刚刚有更新，请核对最新资料后重试。');
      if (error?.code === '23P01') throw new TaskEntryConflictError(draft.joinedBoothId
        ? '两个半摊中已有独立任务，请核对摊位后再录入合摊。' : '这个半摊已有合摊任务，请输入合摊编号。');
      if (error?.code === '23514') throw new Error('活动或该活动日当前无法接收新任务，请检查结算状态。');
      if (error?.code === '23503') {
        for (const { path } of current.uploads) uploaded.delete(path);
        throw new Error('有图片尚未保存成功，请保留当前输入并重试。');
      }
      if (error && ['22023', '22P02', '23505'].includes(error.code)) throw new Error('请核对摊位、客户、商品及图片后再保存。');
      if (error || !Array.isArray(data?.taskIds) || data.taskIds.length !== current.command.items.length
        || !data.taskIds.every((id: unknown) => typeof id === 'string')) {
        throw new Error('暂时无法确认保存结果。可保留当前输入重试。');
      }
      return data.taskIds as string[];
    });
    if (attempt === current) {
      attempt = undefined;
      uploaded.clear();
    }
    return taskIds;
  };
}
