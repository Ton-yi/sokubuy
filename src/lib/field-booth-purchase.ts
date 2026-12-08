import { isConflictCode } from './conflict-code.ts';
import { signFieldMediaPaths } from './field-media-cache.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { CloudDemandTask } from './cloud-demand.ts';
import { normalizeProductName } from '../domain/product-names.ts';
import { fieldBoothProductGroups, type FieldBoothProductGroup } from './field-booth-todos.ts';
import { FieldWriteRejectedError, withFieldRequestDeadline, type FieldTaskState } from './field-operations.ts';
import { prepareUploadImage } from './upload-image.ts';
import { uploadStorageBinary } from './storage-upload.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import type { FieldPhoto } from './field-photos.ts';

export type BoothPurchaseOutcome = 'purchased' | 'partial' | 'unavailable';
export type BoothPaidSource = 'manual' | 'products';
export type BoothProductEdit = {
  key: string;
  actualUnitPriceMinor?: number | null;
  quantity?: number;
  priceRevision?: string;
  quantityRevision?: string;
};
export type BoothPurchaseDraft = {
  productEditRevisions?: Record<string, Pick<BoothProductEdit, 'priceRevision' | 'quantityRevision'>>;
  outcome: BoothPurchaseOutcome;
  amountMinor: number | null;
  note: string;
  amountSource?: BoothPaidSource;
  products: readonly { key: string; quantity: number; actualUnitPriceMinor?: number | null }[];
  hdImages?: boolean;
  images: readonly { id: string; file: File }[];
};
export type BoothPurchaseSummary = {
  id: string;
  outcome: BoothPurchaseOutcome;
  amountMinor: number | null;
  note: string;
  amountSource?: BoothPaidSource | null;
  boothExpenseMinor?: number | null;
  products: { key: string; quantity: number; requestedQuantity?: number; amountMinor?: number | null;
    actualUnitPriceMinor?: number | null; referenceUnitPriceMinor?: number | null }[];
  pendingAllocation: boolean;
  memberPendingAllocation?: boolean;
  memberProductKey?: string;
  unallocatedAmountMinor?: number | null;
  unpricedProductCount?: number;
};
export type BoothPurchasePreparedPayload = {
  anchorTaskId: string;
  record: Pick<BoothPurchaseDraft, 'outcome' | 'note' | 'amountMinor' | 'amountSource' | 'productEditRevisions'> & {
    products: { key: string; quantity: number; actualUnitPriceMinor?: number | null; amountMinor: number | null }[];
    lines: { taskId: string; version: string; key: string }[];
    imagePaths: string[];
  };
};
export type BoothPurchaseAllocation = {
  id: string;
  revision: string;
  eventDay: string | null;
  boothCode: string;
  note: string;
  amountMinor: number | null;
  amountSource?: BoothPaidSource | null;
  products: {
    referenceUnitPriceMinor?: number | null;
    actualUnitPriceMinor?: number | null;
    key: string;
    name: string;
    unitLabel: string;
    quantity: number;
    amountMinor: number | null;
    requests: { taskId: string; customerName: string; requested: number }[];
  }[];
};

function receiptProductNormalizedName(key: string) {
  try {
    const tuple: unknown = JSON.parse(key);
    if (Array.isArray(tuple) && typeof tuple[0] === 'string') return normalizeProductName(tuple[0]);
  } catch {
    // Opaque historical keys can still match the member key exactly.
  }
}

export function matchBoothReceiptProduct(receipt: BoothPurchaseSummary, product: Pick<FieldBoothProductGroup, 'key' | 'normalizedName'>) {
  const memberKey = receipt.memberProductKey;
  return (memberKey ? receipt.products.find(line => line.key === memberKey) : undefined)
    ?? receipt.products.find(line => line.key === product.key)
    ?? receipt.products.find(line => receiptProductNormalizedName(line.key) === product.normalizedName);
}

export function matchBoothReceiptProducts<T extends { key: string }>(receipt: { products: readonly T[] },
  product: Pick<FieldBoothProductGroup, 'key' | 'normalizedName'>, memberKeys?: ReadonlySet<string>): T[] {
  return receipt.products.filter(line => line.key === product.key || memberKeys?.has(line.key)
    || receiptProductNormalizedName(line.key) === product.normalizedName);
}
type Scope = { teamId: string; eventId: string; userId: string };
const bucket = 'stallrun-booth-notes';
const photoTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);
const validMoney = (v: number | null) => v === null || Number.isSafeInteger(v) && v >= 0;

function rpcError(error: { code: string; message?: string } | null, fallback: string) {
  if (!error) return;
  if (error.code === '42501') throw new FieldWriteRejectedError('当前账号无权操作这一天的摊位。');
  if (isConflictCode(error.code)) throw new FieldWriteRejectedError('摊位需求或分配状态已更新，请核对最新记录。');
  if (error.code === '23514') throw new FieldWriteRejectedError('当前账目已锁定，或该商品还需要在对照中分配。');
  if (error.code === '22023' && error.message === 'Invalid quantity.') {
    throw new FieldWriteRejectedError('服务器未接受这项实购数量，请核对数量限制。');
  }
  if (['22023', '22P02', '22003', '23505', '23503'].includes(error.code)) {
    throw new FieldWriteRejectedError('请核对本摊位的商品数量、金额和已上传图片。');
  }
  throw new Error(fallback);
}

async function request(client: SupabaseClient, scope: Scope, name: string, args: Record<string, unknown>, signal: AbortSignal) {
  const bearer = await mapRequestBearer(client, scope.userId, signal);
  const { data, error } = await client.rpc(name, {
    p_team_id: scope.teamId, p_event_id: scope.eventId, p_expected_user_id: scope.userId, ...args,
  }).setHeader('Authorization', bearer).abortSignal(signal);
  await mapRequestBearer(client, scope.userId, signal);
  rpcError(error, '暂时无法确认摊位记录，请重试。');
  return data;
}

export async function saveBoothProductEdit(client: SupabaseClient, scope: Scope, edit: {
  operationId: string; anchorTaskId: string; versions: Record<string, string>; key: string;
  field: 'price' | 'quantity'; value: number | null; expectedRevision: string | null;
}, signal: AbortSignal): Promise<BoothProductEdit> {
  const data = await request(client, scope, 'save_field_booth_product_edit', {
    p_operation_id: edit.operationId, p_anchor_task_id: edit.anchorTaskId, p_versions: edit.versions,
    p_key: edit.key, p_field: edit.field, p_value: edit.value, p_expected_revision: edit.expectedRevision,
  }, signal);
  if (data?.key !== edit.key || data[edit.field === 'price' ? 'priceRevision' : 'quantityRevision'] !== edit.operationId) {
    throw new Error('未取得这项商品修改的保存回执，请重试。');
  }
  return data as BoothProductEdit;
}

/** Allocate whole yen to product totals. Individual customer quantities are determined during reconciliation. */
export function boothPurchaseProductAmounts(products: readonly { quantity: number; unitPriceMinor: number | null }[], total: number | null) {
  const counts = products.map(row => BigInt(row.quantity));
  const estimates = products.map((row, index) => row.unitPriceMinor == null ? null : counts[index] * BigInt(row.unitPriceMinor));
  if (total === null) return estimates.map((v, i) => counts[i] === 0n ? 0 : v === null ? null : Number(v));
  const weighted = estimates.every((v, i) => counts[i] === 0n || v !== null) ? estimates.map(v => v ?? 0n) : counts;
  const weights = weighted.some(v => v > 0n) ? weighted : counts;
  const denominator = weights.reduce((sum, v) => sum + v, 0n);
  let weight = 0n;
  let last = 0n;
  return weights.map(value => {
    weight += value;
    const next = denominator ? BigInt(total) * weight / denominator : 0n;
    const amount = Number(next - last);
    last = next;
    return amount;
  });
}

export function pricedBoothPayment(products: readonly { key: string; quantity: number; actualUnitPriceMinor: number | null }[],
  amountSource: BoothPaidSource, manualAmount: number | null) {
  const prices = products.map(row => ({ quantity: row.quantity, unitPriceMinor: row.actualUnitPriceMinor }));
  if (!products.every(row => validMoney(row.actualUnitPriceMinor)) || !validMoney(manualAmount)) {
    throw new FieldWriteRejectedError('请核对商品单价与整摊实付。');
  }
  const amounts = amountSource === 'manual' && manualAmount === null ? products.map(row => row.quantity ? null : 0)
    : boothPurchaseProductAmounts(prices, amountSource === 'manual' ? manualAmount : null);
  const amountMinor = amountSource === 'manual' ? manualAmount : amounts.every((value): value is number => value !== null)
    ? amounts.reduce((sum, value) => sum + value, 0) : null;
  if (!amounts.every(validMoney) || !validMoney(amountMinor)) throw new FieldWriteRejectedError('摊位金额超出可记录范围。');
  return { amountMinor, products: products.map((row, index) => ({ ...row, amountMinor: amounts[index] })) };
}

export function boothRecordingRows(rows: readonly CloudDemandTask[], states: ReadonlyMap<string, FieldTaskState>) {
  const outstanding = rows.filter(row => (states.get(row.taskId)?.executionStatus ?? row.executionStatus) !== 'done');
  return outstanding.length ? outstanding : rows;
}

export function validateBoothPurchasePhoto(file: File) {
  if (!photoTypes.has(file.type) || !file.size || file.size > 10 * 1024 * 1024) {
    throw new FieldWriteRejectedError('请选择 10 MB 以内的 JPEG、PNG、WebP 或 HEIC 照片。');
  }
}

export function prepareBoothPurchasePayload(scope: Scope, rows: readonly CloudDemandTask[], states: ReadonlyMap<string, FieldTaskState>,
  draft: BoothPurchaseDraft): BoothPurchasePreparedPayload {
  const working = boothRecordingRows(rows, states).slice().sort((a, b) => a.taskId.localeCompare(b.taskId));
  const anchor = working[0];
  if (!anchor || !validMoney(draft.amountMinor)) throw new FieldWriteRejectedError('请核对摊位和实际使用金额。');
  const entries = new Map(draft.products.map(item => [item.key, item]));
  const grouping = fieldBoothProductGroups(working);
  // Older whole-booth purchases can omit product overrides entirely.
  if (draft.products.length && (draft.products.length !== grouping.length || grouping.some(group => !entries.has(group.key)))) {
    throw new FieldWriteRejectedError('摊位商品分组已更新，请重新核对这条待同步的购买记录后再保存。');
  }
  const products = grouping.map(group => {
    const entryQty = entries.get(group.key)?.quantity;
    const quantity = draft.outcome === 'unavailable' ? 0
      : draft.outcome === 'purchased' && (entryQty === undefined || entryQty < group.quantity) ? group.quantity : entryQty;
    if (quantity === undefined || !Number.isSafeInteger(quantity) || quantity < 0 || quantity > 1_000_000) {
      throw new FieldWriteRejectedError('请按商品核对实际购买数。');
    }
    const actual = entries.get(group.key)?.actualUnitPriceMinor;
    return { key: group.key, quantity, unitPriceMinor: group.unitPriceMinor, actualUnitPriceMinor: actual === undefined ? group.unitPriceMinor : actual };
  });
  // Replays of v0.1.93 operations must retain the original JSON and operation hash.
  const priced = draft.amountSource && pricedBoothPayment(products.map(({ key, quantity, actualUnitPriceMinor }) => ({
    key, quantity, actualUnitPriceMinor,
  })), draft.amountSource, draft.amountMinor);
  const amounts = priced ? priced.products.map(item => item.amountMinor) : boothPurchaseProductAmounts(products, draft.amountMinor);
  if (!amounts.every(validMoney)) throw new FieldWriteRejectedError('摊位金额超出可记录范围。');
  const knownTotal = amounts.every((n): n is number => n !== null) ? amounts.reduce((sum, amount) => sum + amount, 0) : null;
  if (!validMoney(knownTotal)) throw new FieldWriteRejectedError('摊位金额超出可记录范围。');
  const lines = grouping.flatMap(group => group.rows.map(row => {
    const version = states.get(row.taskId)?.version ?? row.taskVersion;
    if (!version) throw new FieldWriteRejectedError('请刷新摊位后再保存。');
    return { taskId: row.taskId, version, key: group.key };
  }));
  return { anchorTaskId: anchor.taskId, record: {
    outcome: draft.outcome,
    ...(draft.productEditRevisions && { productEditRevisions: structuredClone(draft.productEditRevisions) }),
    amountMinor: priced ? priced.amountMinor : draft.amountMinor ?? knownTotal,
    ...(priced && { amountSource: draft.amountSource }),
    note: draft.note,
    products: priced?.products ?? products.map((row, index) => ({ key: row.key, quantity: row.quantity, amountMinor: amounts[index] })),
    lines,
    imagePaths: draft.images.map(({ id }) => [scope.teamId, scope.eventId, anchor.taskId, scope.userId + '-' + id].join('/')),
  } };
}

export async function saveBoothPurchase(client: SupabaseClient, scope: Scope, operationId: string,
  rows: readonly CloudDemandTask[], states: ReadonlyMap<string, FieldTaskState>, draft: BoothPurchaseDraft, signal: AbortSignal,
  preparedPayload?: BoothPurchasePreparedPayload) {
  const { anchorTaskId, record } = preparedPayload ?? prepareBoothPurchasePayload(scope, rows, states, draft);
  if (draft.images.length !== record.imagePaths.length) throw new FieldWriteRejectedError('待同步的购买照片与已保存的记录不一致，请重新核对。');
  const uploads: { path: string; prepared: File }[] = [];
  for (const [index, { file }] of draft.images.entries()) {
    let prepared: File;
    try {
      prepared = await prepareUploadImage(file, { profile: 'ephemeral', maxBytes: 10 * 1024 * 1024, allowHeic: true, hd: draft.hdImages }, signal);
      validateBoothPurchasePhoto(prepared);
    } catch (cause) {
      signal.throwIfAborted();
      if (cause instanceof FieldWriteRejectedError) throw cause;
      throw new FieldWriteRejectedError(cause instanceof Error ? cause.message : '无法处理这张购买备注图片。', { cause });
    }
    uploads.push({ path: record.imagePaths[index], prepared });
  }
  for (const { path, prepared } of uploads) {
    const bearer = await withFieldRequestDeadline(signal, active => mapRequestBearer(client, scope.userId, active));
    try {
      await uploadStorageBinary(client, bucket, path, prepared, signal, { headers: { Authorization: bearer } });
    } catch (cause) {
      signal.throwIfAborted();
      if (cause && typeof cause === 'object' && (('status' in cause && cause.status === 403) || ('statusCode' in cause && cause.statusCode === '403'))) {
        throw new FieldWriteRejectedError('当前账号无权添加这张摊位备注图片。');
      }
      throw new Error('备注图片上传未确认，请重试。', { cause });
    }
    await withFieldRequestDeadline(signal, active => mapRequestBearer(client, scope.userId, active));
  }
  const data = await withFieldRequestDeadline(signal, deadline => request(client, scope, 'record_field_booth_purchase', {
    p_operation_id: operationId,
    p_anchor_task_id: anchorTaskId,
    p_record: record,
  }, deadline), 30_000);
  if (typeof data?.revision !== 'string' || !Array.isArray(data.purchaseIds)) throw new Error('未取得购买回执，请重试。');
  return data as { revision: string; purchaseIds: string[] };
}

export async function listBoothPurchaseNotePaths(client: SupabaseClient, scope: Scope, taskIds: readonly string[], signal: AbortSignal): Promise<string[]> {
  if (!taskIds.length) return [];
  const paths = await request(client, scope, 'list_field_booth_purchase_images', { p_task_ids: taskIds }, signal);
  if (!Array.isArray(paths) || !paths.every(path => typeof path === 'string')) throw new Error('暂时无法读取备注图片。');
  return paths;
}

export async function loadBoothPurchaseNotePhotos(client: SupabaseClient, scope: Scope, taskIds: readonly string[], signal: AbortSignal): Promise<FieldPhoto[]> {
  const paths = await listBoothPurchaseNotePaths(client, scope, taskIds, signal);
  if (!paths.length) return [];
  const owner = { client, ...scope };
  const urls = await signFieldMediaPaths(owner, bucket, paths, signal);
  return paths.map(path => {
    const url = urls.get(path);
    if (!url) throw new Error('暂时无法打开备注图片。');
    return { id: path, url, resource: { scope: owner, bucket, path } };
  });
}

export async function loadBoothPurchaseAllocations(client: SupabaseClient, scope: Scope, day: string | null | undefined, signal: AbortSignal) {
  const data = await request(client, scope, 'list_field_booth_purchase_allocations', {
    p_event_day: day ?? null, p_all_days: day === undefined,
  }, signal);
  function validAllocation(item: BoothPurchaseAllocation | null) {
    return item && typeof item.id === 'string' && typeof item.revision === 'string' && /^[1-9]\d*$/.test(item.revision)
      && typeof item.boothCode === 'string' && typeof item.note === 'string' && validMoney(item.amountMinor)
      && (item.eventDay === null || typeof item.eventDay === 'string') && Array.isArray(item.products)
      && item.products.every(product => product && typeof product.key === 'string' && typeof product.name === 'string'
        && typeof product.unitLabel === 'string' && Number.isSafeInteger(product.quantity) && product.quantity > 0 && product.quantity <= 1_000_000
        && (product.actualUnitPriceMinor === undefined || validMoney(product.actualUnitPriceMinor))
        && (product.referenceUnitPriceMinor === undefined || validMoney(product.referenceUnitPriceMinor))
        && validMoney(product.amountMinor) && Array.isArray(product.requests)
        && product.requests.every(row => row && typeof row.taskId === 'string' && typeof row.customerName === 'string'
          && Number.isSafeInteger(row.requested) && row.requested > 0));
  }
  if (!Array.isArray(data) || !data.every(validAllocation)) {
    throw new Error('暂时无法读取待分配商品。');
  }
  return data as BoothPurchaseAllocation[];
}

export async function allocateBoothPurchase(client: SupabaseClient, scope: Scope, operationId: string, allocation: BoothPurchaseAllocation,
  quantities: Readonly<Record<string, number>>, signal: AbortSignal, unallocated?: Readonly<Record<string, number>>) {
  const data = await request(client, scope, 'allocate_field_booth_purchase', {
    p_operation_id: operationId, p_receipt_id: allocation.id,
    p_expected_revision: allocation.revision, p_quantities: quantities,
    ...(unallocated && Object.values(unallocated).some(quantity => quantity > 0) && { p_unallocated: unallocated }),
  }, signal);
  if (typeof data?.revision !== 'string') throw new Error('未取得分配回执，请重试。');
  return data as { revision: string };
}
