import { isDemandPriority } from '../../domain/priority.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { normalizeBoothInfoUrl } from '../booth-info-url.ts';
import { withFieldRequestDeadline } from '../field-operations.ts';
import type { CustomerPortalCatalog, CustomerPortalChatMessage, CustomerPortalSnapshot, CustomerPortalSparseHall, CustomerPortalBoothFillResult, CustomerPortalAddDraft, CustomerPortalAddResult, CustomerPortalBoothFillInput, CustomerPortalEditPatch, CustomerPortalEditResult, CustomerPortalBoothPriorityInput, CustomerPortalRemoveResult } from './types.ts';
import { CUSTOMER_PORTAL_MAX_CATALOG_IMAGES } from './constants.ts';
import { mapAnonPortalError } from './errors.ts';
import { asRecord, isUuid, POSITIVE_VERSION_RE, isNonNegativeSafeInt, isTimestamp, normalizeTokenForRpc, REVISION_RE, NOTE_CONTROLS_RE, TEXT_CONTROLS_RE, validateCatalogImageList, validateNote, deriveDeterministicTaskId, validateDemandImageList, validateItemName, isQuantity, isNullableMinor, isCalendarDay } from './codec.ts';
import { chatMessageImages } from './media.ts';
import { decodePortalSnapshot, mergePortalCatalog } from './decode-snapshot.ts';
import { loadPortalBoothDictionaries, PortalDictionaryMismatch, restorePortalBooths } from './portal-booth-dictionary-cache.ts';

export const PORTAL_CHAT_MESSAGE_KEYS = new Set([
  'id',
  'roomId',
  'sequence',
  'authorKind',
  'authorName',
  'isOwn',
  'kind',
  'body',
  'imageCount',
  'createdAt',
]);

export function decodePortalChatMessage(value: unknown, expectedRoomId: string, message: string): CustomerPortalChatMessage {
  const row = asRecord(value, message);
  if (Object.keys(row).some(key => !PORTAL_CHAT_MESSAGE_KEYS.has(key) && !(key === 'images' && row.authorKind === 'customer_portal'))) {
    throw new Error(message);
  }
  if (
    !isUuid(row.id)
    || row.roomId !== expectedRoomId
    || typeof row.sequence !== 'string' || !POSITIVE_VERSION_RE.test(row.sequence)
    || (row.authorKind !== 'member' && row.authorKind !== 'customer_portal')
    || typeof row.authorName !== 'string'
    || typeof row.isOwn !== 'boolean'
    || (row.kind !== 'message' && row.kind !== 'rescue')
    || typeof row.body !== 'string'
    || !isNonNegativeSafeInt(row.imageCount)
    || !isTimestamp(row.createdAt)
  ) {
    throw new Error(message);
  }
  const images = row.images === undefined ? undefined : chatMessageImages(row.images, expectedRoomId, message);
  if (row.authorKind === 'customer_portal' && row.imageCount !== (images?.length ?? 0)) throw new Error(message);
  if (row.authorKind === 'member' && row.isOwn) throw new Error(message);
  return {
    id: row.id,
    roomId: row.roomId,
    sequence: row.sequence,
    authorKind: row.authorKind,
    authorName: row.authorName,
    isOwn: row.isOwn,
    kind: row.kind,
    body: row.body,
    imageCount: row.imageCount,
    ...(images === undefined ? {} : { images }),
    createdAt: row.createdAt,
  };
}

export async function loadCustomerPortalChatMessages(
  client: SupabaseClient,
  token: string,
  roomId: string,
  cursors: { after?: string; before?: string; includeImages?: boolean } = {},
  signal?: AbortSignal,
): Promise<CustomerPortalChatMessage[]> {
  signal?.throwIfAborted();
  const normalizedToken = normalizeTokenForRpc(token);
  if (!isUuid(roomId)) throw new Error('聊天室编号无效。');
  if (cursors.after !== undefined && cursors.before !== undefined) throw new Error('消息游标无效。');
  if (cursors.after !== undefined && !REVISION_RE.test(cursors.after)) throw new Error('消息游标无效。');
  if (cursors.before !== undefined && !POSITIVE_VERSION_RE.test(cursors.before)) throw new Error('消息游标无效。');

  const run = async (deadline?: AbortSignal) => {
    const request = client.rpc('customer_portal_list_chat_messages', {
      p_token: normalizedToken,
      p_room_id: roomId,
      p_after: cursors.after ?? null,
      p_before: cursors.before ?? null,
      ...(cursors.includeImages === true ? { p_include_images: true } : {}),
    });
    const { data, error } = await (deadline ? request.abortSignal(deadline) : request);
    deadline?.throwIfAborted();
    if (error) mapAnonPortalError(error, { operation: 'chat_list' });

    const invalidMessage = '聊天消息资料无法识别，请刷新重试。';
    if (!Array.isArray(data) || data.length > 50) throw new Error(invalidMessage);
    const messages = data.map(entry => decodePortalChatMessage(entry, roomId, invalidMessage));
    for (let i = 1; i < messages.length; i += 1) {
      if (BigInt(messages[i]!.sequence) <= BigInt(messages[i - 1]!.sequence)) {
        throw new Error(invalidMessage);
      }
    }
    return messages;
  };
  return signal ? withFieldRequestDeadline(signal, run) : run();
}

export async function sendCustomerPortalChatMessage(
  client: SupabaseClient,
  token: string,
  input: { roomId: string; operationId: string; body: string; images?: readonly string[] },
  signal?: AbortSignal,
): Promise<CustomerPortalChatMessage> {
  signal?.throwIfAborted();
  const normalizedToken = normalizeTokenForRpc(token);
  if (!isUuid(input.roomId) || !isUuid(input.operationId)) {
    throw new Error('聊天室或操作编号无效，请重试。');
  }
  const trimmedBody = typeof input.body === 'string' ? input.body.trim() : '';
  const images = chatMessageImages(input.images === undefined ? [] : input.images, input.roomId, '请选择当前聊天室的图片，最多 3 张且不可重复。');
  if (typeof input.body !== 'string' || (!trimmedBody && !images.length) || [...trimmedBody].length > 2000 || NOTE_CONTROLS_RE.test(input.body)) {
    throw new Error('请输入 1–2000 个字符的有效消息内容，且不要包含无效控制字符。');
  }

  const run = async (deadline?: AbortSignal) => {
    const request = client.rpc('customer_portal_send_chat_message', {
      p_token: normalizedToken,
      p_operation_id: input.operationId,
      p_room_id: input.roomId,
      p_body: trimmedBody,
      ...(input.images === undefined ? {} : { p_images: images }),
    });
    const { data, error } = await (deadline ? request.abortSignal(deadline) : request);
    deadline?.throwIfAborted();
    if (error) mapAnonPortalError(error, { operation: 'chat_send' });

    const invalidMessage = '消息发送结果无法核对，请刷新聊天记录确认。';
    const message = decodePortalChatMessage(data, input.roomId, invalidMessage);
    if (message.id !== input.operationId || message.authorKind !== 'customer_portal' || !message.isOwn || message.kind !== 'message'
      || (message.images?.length ?? 0) !== images.length || images.some((path, index) => path !== message.images?.[index])) {
      throw new Error(invalidMessage);
    }
    return message;
  };
  return signal ? withFieldRequestDeadline(signal, run) : run();
}

function unsupportedCatalogMode(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  const { code, message } = error as { code?: string; message?: string };
  if (code) return code === 'PGRST202' || code === '42883';
  return typeof message === 'string' && /p_catalog_mode|customer_portal_snapshot/i.test(message)
    && /unknown|unexpected|unrecognized|not found|does not exist|could not find|signature|unsupported|no function matches/i.test(message);
}

export type LoadCustomerPortalSnapshotOptions = {
  /** When true on multi-day events, eagerly loads only the active day's booth dictionaries and defers other days. */
  lazyByDay?: boolean;
  /** Preferred active day to load eagerly when `lazyByDay` is enabled. */
  activeDay?: string | null;
};

const deferredPortalSparseHalls = new WeakMap<CustomerPortalCatalog, Map<string, CustomerPortalSparseHall>>();

function portalSparseHallKey(hall: { day: string | null; id: string; mapId: string | null }): string {
  return JSON.stringify([hall.day ?? null, hall.id, hall.mapId ?? null]);
}

function resolvePortalInitialDay(
  days: readonly (string | null)[],
  frozenDays: readonly (string | null)[],
  halls: readonly (CustomerPortalSparseHall | { day: string | null; canAdd: boolean })[],
  requestedDay?: string | null,
): string | null {
  if (requestedDay !== undefined && halls.some(hall => hall.day === requestedDay)) return requestedDay;
  const frozen = new Set(frozenDays);
  const firstOpenDay = days.find(day => !frozen.has(day) && halls.some(hall => hall.day === day && hall.canAdd));
  if (firstOpenDay !== undefined) return firstOpenDay;
  const firstHallDay = days.find(day => halls.some(hall => hall.day === day));
  return firstHallDay !== undefined ? firstHallDay : (halls[0]?.day ?? days[0] ?? null);
}

export async function loadCustomerPortalSnapshot(
  client: SupabaseClient,
  token: string,
  signal: AbortSignal,
  options?: LoadCustomerPortalSnapshotOptions,
): Promise<CustomerPortalSnapshot> {
  signal.throwIfAborted();
  const normalizedToken = normalizeTokenForRpc(token);
  return withFieldRequestDeadline(signal, async deadline => {
    const args = { p_token: normalizedToken };
    async function requestSnapshot(mode: 'sparse' | 'full') {
      deadline.throwIfAborted();
      try {
        const result = await client.rpc('customer_portal_snapshot', {
          ...args, p_catalog_mode: mode,
        }).abortSignal(deadline);
        if (!unsupportedCatalogMode(result.error)) return result;
      } catch (cause) {
        if (!unsupportedCatalogMode(cause)) throw cause;
      }
      deadline.throwIfAborted();
      return client.rpc('customer_portal_snapshot', args).abortSignal(deadline);
    }
    async function snapshot(mode: 'sparse' | 'full') {
      const { data, error } = await requestSnapshot(mode);
      deadline.throwIfAborted();
      if (error) mapAnonPortalError(error, { operation: 'snapshot' });
      return decodePortalSnapshot(data);
    }
    // A refresh cancels its own snapshot, but another poll may already be
    // waiting for the same public map rows. Bound their shared request separately.
    function fetchMaps(ids: string[]) {
      return withFieldRequestDeadline(new AbortController().signal, async signal => {
        const { data, error } = await client.rpc('customer_portal_map_booth_dictionary', {
          ...args, p_map_ids: ids,
        }).abortSignal(signal);
        signal.throwIfAborted();
        if (error) mapAnonPortalError(error, { operation: 'snapshot' });
        return data;
      });
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const { portal, tasks, catalog } = await snapshot('sparse');
      if (!catalog) return { portal, tasks, catalog: null };
      try {
        const distinctDays = new Set(catalog.halls.map(hall => hall.day));
        const useLazyByDay = Boolean(options?.lazyByDay) && catalog.canAdd && distinctDays.size > 1;
        const activeDay = useLazyByDay
          ? resolvePortalInitialDay(catalog.days, portal.frozenDays, catalog.halls, options?.activeDay)
          : null;
        const eagerHalls = useLazyByDay
          ? catalog.halls.filter(hall => hall.day === activeDay)
          : catalog.halls;
        const deferDays = useLazyByDay
          ? new Set([...distinctDays].filter(day => day !== activeDay))
          : undefined;
        const dictionaries = catalog.canAdd
          ? await loadPortalBoothDictionaries(eagerHalls, fetchMaps)
          : new Map();
        deadline.throwIfAborted();
        const merged = mergePortalCatalog(catalog, dictionaries, deferDays ? { deferMissingDays: deferDays } : undefined);
        if (deferDays?.size) {
          const deferredMap = new Map<string, CustomerPortalSparseHall>();
          for (const hall of catalog.halls) {
            if ('activeBooths' in hall && deferDays.has(hall.day) && hall.mapId && hall.templateVersionId && hall.boothCount > 0) {
              deferredMap.set(portalSparseHallKey(hall), hall);
            }
          }
          if (deferredMap.size) deferredPortalSparseHalls.set(merged, deferredMap);
        }
        return { portal, tasks, catalog: merged };
      } catch (cause) {
        // A map can be republished between the snapshot and the dictionary RPC.
        if (!(cause instanceof PortalDictionaryMismatch)) throw cause;
      }
    }
    // Published counts can stay out of sync. Use only the fresh full response,
    // including its current permissions and tasks, without reading or seeding the dictionary.
    const { portal, tasks, catalog } = await snapshot('full');
    return { portal, tasks, catalog: catalog && mergePortalCatalog(catalog, new Map()) };
  });
}

/**
 * Lazily hydrates booth dictionaries for a single deferred day in a customer portal catalog.
 * Returns the exact same catalog reference with zero RPCs when the day is already loaded.
 */
export async function ensurePortalDayBoothDictionariesLoaded(
  catalog: CustomerPortalCatalog,
  client: SupabaseClient,
  token: string,
  day: string | null,
  signal: AbortSignal,
): Promise<CustomerPortalCatalog> {
  signal.throwIfAborted();
  const pendingHalls = catalog.halls.filter(hall => hall.day === day && hall.boothsLoaded === false);
  if (!pendingHalls.length) return catalog;
  const deferredMap = deferredPortalSparseHalls.get(catalog);
  if (!deferredMap) return catalog;

  const targetSparse: CustomerPortalSparseHall[] = [];
  const matchedKeys = new Set<string>();
  for (const hall of pendingHalls) {
    const key = portalSparseHallKey(hall);
    const sparse = deferredMap.get(key);
    if (!sparse) continue;
    matchedKeys.add(key);
    targetSparse.push(sparse);
  }
  if (!targetSparse.length) return catalog;

  const normalizedToken = normalizeTokenForRpc(token);
  const fetchMaps = (ids: string[]) => withFieldRequestDeadline(new AbortController().signal, async reqSignal => {
    const { data, error } = await client.rpc('customer_portal_map_booth_dictionary', {
      p_token: normalizedToken,
      p_map_ids: ids,
    }).abortSignal(reqSignal);
    reqSignal.throwIfAborted();
    if (error) mapAnonPortalError(error, { operation: 'snapshot' });
    return data;
  });

  const dictionaries = await loadPortalBoothDictionaries(targetSparse, fetchMaps);
  signal.throwIfAborted();

  const nextHalls = catalog.halls.map(hall => {
    const key = portalSparseHallKey(hall);
    if (!matchedKeys.has(key)) return hall;
    const sparse = deferredMap.get(key)!;
    const { activeBooths: _active, templateVersionId: _ver, boothCount: _count, ...base } = sparse;
    return {
      ...base,
      boothsLoaded: true,
      booths: restorePortalBooths(sparse, sparse.mapId ? dictionaries.get(sparse.mapId) : undefined),
    };
  });

  const remaining = new Map(deferredMap);
  for (const key of matchedKeys) remaining.delete(key);
  const nextCatalog: CustomerPortalCatalog = { ...catalog, halls: nextHalls };
  if (remaining.size) deferredPortalSparseHalls.set(nextCatalog, remaining);
  return nextCatalog;
}

export function validateOptionalBoothMetadata(input: {
  boothName?: string | null;
  boothInfoUrl?: string | null;
  catalogImages?: readonly string[];
}): { boothName?: string; boothInfoUrl?: string; catalogImages?: string[] } {
  const result: { boothName?: string; boothInfoUrl?: string; catalogImages?: string[] } = {};
  if (input.boothName !== undefined && input.boothName !== null) {
    if (typeof input.boothName !== 'string' || TEXT_CONTROLS_RE.test(input.boothName)) {
      throw new Error('社团名最多 200 个字符，且不要包含控制字符。');
    }
    const trimmed = input.boothName.trim();
    if ([...trimmed].length > 200) {
      throw new Error('社团名最多 200 个字符，且不要包含控制字符。');
    }
    if (trimmed.length > 0) result.boothName = trimmed;
  }
  if (input.boothInfoUrl !== undefined && input.boothInfoUrl !== null) {
    if (typeof input.boothInfoUrl !== 'string') {
      throw new Error('请填写有效的摊位链接（仅支持 http:// 或 https://）。');
    }
    if (input.boothInfoUrl.trim().length > 0) {
      const normalized = normalizeBoothInfoUrl(input.boothInfoUrl);
      if (!normalized) {
        throw new Error('请填写有效的摊位链接（仅支持 http:// 或 https://）。');
      }
      result.boothInfoUrl = normalized;
    }
  }
  if (input.catalogImages !== undefined) {
    const validated = validateCatalogImageList(input.catalogImages);
    if (validated.length > 0) result.catalogImages = validated;
  }
  return result;
}

export function decodeBoothFillResult(
  value: unknown,
  expected: { boothId: string; joinedBoothId: string | null; revision?: string; strictEnvelope: boolean },
  message: string,
): CustomerPortalBoothFillResult {
  const row = asRecord(value, message);
  const rawBoothId = row.boothId === undefined && !expected.strictEnvelope ? expected.boothId : row.boothId;
  const rawJoinedBoothId = row.joinedBoothId === undefined && !expected.strictEnvelope
    ? expected.joinedBoothId
    : row.joinedBoothId;
  const rawRevision = row.revision === undefined && !expected.strictEnvelope ? expected.revision : row.revision;
  if (
    !isUuid(rawBoothId)
    || rawBoothId.toLowerCase() !== expected.boothId.toLowerCase()
    || (rawJoinedBoothId !== null && !isUuid(rawJoinedBoothId))
    || (expected.joinedBoothId === null
      ? rawJoinedBoothId !== null
      : rawJoinedBoothId === null || rawJoinedBoothId.toLowerCase() !== expected.joinedBoothId.toLowerCase())
    || typeof row.boothNameFilled !== 'boolean'
    || typeof row.boothInfoUrlFilled !== 'boolean'
    || typeof row.catalogImagesFilled !== 'boolean'
    || !isNonNegativeSafeInt(row.catalogImageCount) || row.catalogImageCount > CUSTOMER_PORTAL_MAX_CATALOG_IMAGES
    || typeof rawRevision !== 'string' || !REVISION_RE.test(rawRevision)
  ) {
    throw new Error(message);
  }
  return {
    boothId: rawBoothId,
    joinedBoothId: rawJoinedBoothId,
    boothNameFilled: row.boothNameFilled,
    boothInfoUrlFilled: row.boothInfoUrlFilled,
    catalogImagesFilled: row.catalogImagesFilled,
    catalogImageCount: row.catalogImageCount,
    revision: rawRevision,
  };
}

export async function addCustomerPortalDemand(
  client: SupabaseClient,
  token: string,
  draft: CustomerPortalAddDraft,
  operationId: string,
  signal: AbortSignal,
): Promise<CustomerPortalAddResult> {
  signal.throwIfAborted();
  const normalizedToken = normalizeTokenForRpc(token);
  if (!isUuid(operationId)) throw new Error('操作编号无效，请重试。');
  if (!isUuid(draft.boothId)) throw new Error('请选择有效的摊位。');
  if (draft.joinedBoothId !== undefined && (!isUuid(draft.joinedBoothId) || draft.joinedBoothId.toLowerCase() === draft.boothId.toLowerCase())) {
    throw new Error('请选择有效的合摊编号。');
  }
  if (draft.priority !== undefined && !isDemandPriority(draft.priority)) throw new Error('请选择有效的优先级。');
  if (!Array.isArray(draft.items) || draft.items.length < 1 || draft.items.length > 50) {
    throw new Error('请填写 1 至 50 项商品需求。');
  }

  let validatedNote: string | undefined;
  if (draft.note !== undefined && draft.note !== null) {
    const noteText = validateNote(draft.note);
    if (noteText.length > 0) validatedNote = noteText;
  }
  const boothMetadataInput = validateOptionalBoothMetadata(draft);

  const seenTaskIds = new Set<string>();
  const items = draft.items.map((item, index) => {
    const taskId = item.taskId === undefined ? deriveDeterministicTaskId(operationId, index) : item.taskId;
    if (!isUuid(taskId) || seenTaskIds.has(taskId)) {
      throw new Error('每项商品的任务编号必须唯一且有效。');
    }
    seenTaskIds.add(taskId);
    const images = item.images === undefined ? [] : validateDemandImageList(item.images);
    const name = validateItemName(item.name);
    if (!isQuantity(item.quantity)) {
      throw new Error('购买数量须为 1 至 1,000,000 的整数。');
    }
    if ((item.referenceUnitPriceMinor !== undefined && !isNullableMinor(item.referenceUnitPriceMinor))
      || (item.maxUnitPriceMinor !== undefined && !isNullableMinor(item.maxUnitPriceMinor))) {
      throw new Error('单价须为空或非负整数。');
    }
    return {
      taskId,
      name,
      quantity: item.quantity,
      ...(images.length ? { images } : {}),
      ...(item.referenceUnitPriceMinor === undefined ? {} : { referenceUnitPriceMinor: item.referenceUnitPriceMinor }),
      ...(item.maxUnitPriceMinor === undefined ? {} : { maxUnitPriceMinor: item.maxUnitPriceMinor }),
    };
  });

  const command: Record<string, unknown> = {
    boothId: draft.boothId,
    ...(draft.joinedBoothId !== undefined ? { joinedBoothId: draft.joinedBoothId } : {}),
    ...(draft.priority === undefined ? {} : { priority: draft.priority }),
    ...(validatedNote !== undefined ? { note: validatedNote } : {}),
    ...boothMetadataInput,
    items,
  };
  const joinedBooth = draft.joinedBoothId !== undefined;

  return withFieldRequestDeadline(signal, async deadline => {
    const { data, error } = await client.rpc('customer_portal_add_demand', {
      p_token: normalizedToken,
      p_operation_id: operationId,
      p_command: command,
    }).abortSignal(deadline);
    deadline.throwIfAborted();
    if (error) mapAnonPortalError(error, { operation: 'add', joinedBooth });

    const message = '新增需求结果无法确认，请刷新页面核对。';
    const row = asRecord(data, message);
    if (!Array.isArray(row.taskIds)
      || row.taskIds.length !== items.length
      || !row.taskIds.every(isUuid)
      || new Set(row.taskIds).size !== row.taskIds.length
      || typeof row.revision !== 'string' || !REVISION_RE.test(row.revision)) {
      throw new Error(message);
    }
    const boothMetadata = row.boothMetadata === undefined || row.boothMetadata === null
      ? undefined
      : decodeBoothFillResult(
          row.boothMetadata,
          { boothId: draft.boothId, joinedBoothId: draft.joinedBoothId ?? null, revision: row.revision, strictEnvelope: false },
          message,
        );
    return {
      taskIds: [...row.taskIds],
      revision: row.revision,
      ...(boothMetadata ? { boothMetadata } : {}),
    };
  });
}

export async function fillCustomerPortalBoothMetadata(
  client: SupabaseClient,
  token: string,
  input: CustomerPortalBoothFillInput,
  operationId: string,
  signal: AbortSignal,
): Promise<CustomerPortalBoothFillResult> {
  signal.throwIfAborted();
  const normalizedToken = normalizeTokenForRpc(token);
  if (!isUuid(operationId)) throw new Error('操作编号无效，请重试。');
  if (!isUuid(input.boothId)) throw new Error('请选择有效的摊位。');
  if (input.joinedBoothId !== undefined && (!isUuid(input.joinedBoothId) || input.joinedBoothId.toLowerCase() === input.boothId.toLowerCase())) {
    throw new Error('请选择有效的合摊编号。');
  }
  const metadata = validateOptionalBoothMetadata(input);
  if (metadata.boothName === undefined && metadata.boothInfoUrl === undefined && metadata.catalogImages === undefined) {
    throw new Error('请至少填写社团名、摊位链接或品书图中的一项。');
  }

  const command: Record<string, unknown> = {
    boothId: input.boothId,
    ...(input.joinedBoothId !== undefined ? { joinedBoothId: input.joinedBoothId } : {}),
    ...metadata,
  };
  const joinedBooth = input.joinedBoothId !== undefined;

  return withFieldRequestDeadline(signal, async deadline => {
    const { data, error } = await client.rpc('customer_portal_fill_booth_metadata', {
      p_token: normalizedToken,
      p_operation_id: operationId,
      p_command: command,
    }).abortSignal(deadline);
    deadline.throwIfAborted();
    if (error) mapAnonPortalError(error, { operation: 'fill_booth', joinedBooth });

    return decodeBoothFillResult(
      data,
      { boothId: input.boothId, joinedBoothId: input.joinedBoothId ?? null, strictEnvelope: true },
      '补录摊位资料结果无法确认，请刷新页面核对。',
    );
  });
}

export async function editCustomerPortalTask(
  client: SupabaseClient,
  token: string,
  patch: CustomerPortalEditPatch,
  operationId: string,
  signal: AbortSignal,
): Promise<CustomerPortalEditResult> {
  signal.throwIfAborted();
  const normalizedToken = normalizeTokenForRpc(token);
  if (!isUuid(operationId)) throw new Error('操作编号无效，请重试。');
  if (!isUuid(patch.taskId) || typeof patch.expectedVersion !== 'string' || !POSITIVE_VERSION_RE.test(patch.expectedVersion)) {
    throw new Error('任务编号或版本号无效，请刷新页面后重试。');
  }

  const command: Record<string, unknown> = {
    taskId: patch.taskId,
    expectedVersion: patch.expectedVersion,
  };
  let changedFieldCount = 0;

  if (patch.demandImages !== undefined) {
    command.demandImages = validateDemandImageList(patch.demandImages);
    changedFieldCount += 1;
  }
  if (patch.itemName !== undefined) {
    command.itemName = validateItemName(patch.itemName);
    changedFieldCount += 1;
  }
  if (patch.quantityRequested !== undefined) {
    if (!isQuantity(patch.quantityRequested)) {
      throw new Error('购买数量须为 1 至 1,000,000 的整数。');
    }
    command.quantityRequested = patch.quantityRequested;
    changedFieldCount += 1;
  }
  if (patch.referenceUnitPriceMinor !== undefined) {
    if (!isNullableMinor(patch.referenceUnitPriceMinor)) {
      throw new Error('参考单价须为空或非负整数。');
    }
    command.referenceUnitPriceMinor = patch.referenceUnitPriceMinor;
    changedFieldCount += 1;
  }
  if (patch.maxUnitPriceMinor !== undefined) {
    if (!isNullableMinor(patch.maxUnitPriceMinor)) {
      throw new Error('单价上限须为空或非负整数。');
    }
    command.maxUnitPriceMinor = patch.maxUnitPriceMinor;
    changedFieldCount += 1;
  }
  if (patch.priority !== undefined) {
    if (!isDemandPriority(patch.priority)) {
      throw new Error('请选择有效的优先级。');
    }
    command.priority = patch.priority;
    changedFieldCount += 1;
  }
  if (patch.note !== undefined) {
    command.note = patch.note === null ? null : validateNote(patch.note);
    changedFieldCount += 1;
  }
  if (changedFieldCount === 0) {
    throw new Error('请至少修改一项商品资料后再保存。');
  }

  const expectedTaskId = patch.taskId;
  return withFieldRequestDeadline(signal, async deadline => {
    const { data, error } = await client.rpc('customer_portal_edit_task', {
      p_token: normalizedToken,
      p_operation_id: operationId,
      p_command: command,
    }).abortSignal(deadline);
    deadline.throwIfAborted();
    if (error) mapAnonPortalError(error, { operation: 'edit' });

    const message = '修改结果无法确认，请刷新页面核对。';
    const row = asRecord(data, message);
    if (row.taskId !== expectedTaskId
      || typeof row.taskVersion !== 'string' || !POSITIVE_VERSION_RE.test(row.taskVersion)
      || typeof row.revision !== 'string' || !REVISION_RE.test(row.revision)) {
      throw new Error(message);
    }
    return {
      taskId: row.taskId,
      taskVersion: row.taskVersion,
      revision: row.revision,
    };
  });
}

export function decodeBoothVersions(value: unknown, message: string): Record<string, string> {
  const versions = asRecord(value, message);
  for (const [id, version] of Object.entries(versions)) {
    if (!isUuid(id) || typeof version !== 'string' || !POSITIVE_VERSION_RE.test(version)) throw new Error(message);
  }
  return { ...versions } as Record<string, string>;
}

export async function updateCustomerPortalBoothPriority(client: SupabaseClient, token: string, input: CustomerPortalBoothPriorityInput,
  signal: AbortSignal) {
  signal.throwIfAborted();
  const normalizedToken = normalizeTokenForRpc(token);
  const { operationId, eventBoothId, eventDay = null, priority } = input;
  if (!isUuid(operationId) || !isUuid(eventBoothId) || (eventDay !== null && !isCalendarDay(eventDay)) || !isDemandPriority(priority)) {
    throw new Error('请核对摊位、日期及优先级。');
  }
  const expectedVersions = input.expectedVersions === undefined ? undefined : decodeBoothVersions(input.expectedVersions, '任务版本无效，请刷新后重试。');
  return withFieldRequestDeadline(signal, async deadline => {
    const { data, error } = await client.rpc('customer_portal_update_booth_priority', {
      p_token: normalizedToken, p_operation_id: operationId,
      p_command: { eventBoothId, eventDay, priority, ...(expectedVersions && { expectedVersions }) },
    }).abortSignal(deadline);
    deadline.throwIfAborted();
    if (error) mapAnonPortalError(error, { operation: 'edit' });
    const message = '摊位优先级保存结果无法确认，请刷新核对。';
    const row = asRecord(data, message);
    const updatedTaskVersions = decodeBoothVersions(row.updatedTaskVersions, message);
    const ids = Object.keys(updatedTaskVersions);
    if (row.eventBoothId !== eventBoothId || row.eventDay !== eventDay || row.priority !== priority || !ids.length
      || typeof row.revision !== 'string' || !REVISION_RE.test(row.revision)
      || (expectedVersions && (ids.length !== Object.keys(expectedVersions).length
        || ids.some(id => !Object.hasOwn(expectedVersions, id) || BigInt(updatedTaskVersions[id]) !== BigInt(expectedVersions[id]) + 1n)))) throw new Error(message);
    return { eventBoothId, eventDay, priority, updatedTaskVersions, revision: row.revision };
  });
}

export async function removeCustomerPortalTask(
  client: SupabaseClient,
  token: string,
  input: { taskId: string; expectedVersion: string },
  operationId: string,
  signal: AbortSignal,
): Promise<CustomerPortalRemoveResult> {
  signal.throwIfAborted();
  const normalizedToken = normalizeTokenForRpc(token);
  if (!isUuid(operationId)) throw new Error('操作编号无效，请重试。');
  if (!isUuid(input.taskId) || typeof input.expectedVersion !== 'string' || !POSITIVE_VERSION_RE.test(input.expectedVersion)) {
    throw new Error('任务编号或版本号无效，请刷新页面后重试。');
  }

  const command = {
    taskId: input.taskId,
    expectedVersion: input.expectedVersion,
  };
  const expectedTaskId = input.taskId;

  return withFieldRequestDeadline(signal, async deadline => {
    const { data, error } = await client.rpc('customer_portal_remove_task', {
      p_token: normalizedToken,
      p_operation_id: operationId,
      p_command: command,
    }).abortSignal(deadline);
    deadline.throwIfAborted();
    if (error) mapAnonPortalError(error, { operation: 'remove' });

    const message = '删除结果无法确认，请刷新页面核对。';
    const row = asRecord(data, message);
    if (row.taskId !== expectedTaskId
      || typeof row.revision !== 'string' || !REVISION_RE.test(row.revision)) {
      throw new Error(message);
    }
    return {
      taskId: row.taskId,
      revision: row.revision,
    };
  });
}
