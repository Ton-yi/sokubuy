import type { FieldDemandImage, CloudDemandTask } from '../cloud-demand.ts';
import type { FieldTaskState } from '../field-operations.ts';
import type { TaskEntryCatalog, TaskEntryHall, TaskEntryBooth, TaskEntryJoinedBooth } from '../task-entry.ts';
import type { ManagedTask } from '../task-management.ts';
import type { CustomerPortalLockReason, CustomerPortalAuditEvent, CustomerPortalTask, CustomerPortalCatalog, CustomerPortalAuthorizedChatRoom, CustomerPortalTaskSummary, CustomerPortalChatPermissionGrant, CustomerPortalChatRoomOption, CustomerPortalActiveNotice } from './types.ts';
import { CUSTOMER_PORTAL_NOTICE_ACK_PREFIX } from './constants.ts';
import { normalizeLocale, withPathLocalePrefix, type SupportedLocale } from '../../i18n/index.ts';
import { PORTAL_HASH_RE, decodePortalTokenBase64url, encodePortalTokenBase64url, stripPortalLinkSuffix, TEXT_CONTROLS_RE, PATHNAME_INVALID_RE, isCalendarDay, isUuid, isNoticeAck } from './codec.ts';

export const LOCK_REASON_LABELS: Record<CustomerPortalLockReason, string> = {
  event_closed: '活动已结束或归档，暂不可修改',
  event_finalized: '活动已完成最终结算，暂不可修改',
  cutoff_locked: '主办团队已开启截单锁定，暂不可修改',
  realtime_import_disabled: '活动进行中已暂停即时直通改单，暂不可修改',
  day_frozen: '该活动日已冻结账目，暂不可修改',
  task_done: '该需求已标记完成，暂不可修改',
  purchase_recorded: '已有现场购买记录，暂不可修改',
  provisional_marked: '现场已标记少货或无货，暂不可修改',
  pending_allocation: '摊位整单购买待分配，暂不可修改',
  settlement_transfer_locked: '该需求存在待确认的跨日移账，暂不可修改',
  out_of_portal_scope: '不在当前公开招单开放范围内，暂不可修改',
};

export const EVENT_KIND_LABELS: Record<CustomerPortalAuditEvent['eventKind'], string> = {
  link_created: '生成分享链接',
  link_rotated: '轮换分享链接',
  link_updated: '更新链接设置',
  link_revoked: '撤销分享链接',
  portal_accessed: '客户访问清单',
  demand_added: '客户新增需求',
  demand_edited: '客户修改需求',
  demand_removed: '客户删除需求',
  chat_permissions_updated: '更新聊天室授权',
  chat_message_sent: '客户发送聊天消息',
  intake_claimed: '公开招单领取专属链接',
  intake_pin_set: '客户设置 6 位找回码',
  intake_pin_cleared: '客户关闭 6 位找回码',
  intake_pin_recovered: '客户通过找回码恢复链接',
  customer_identity_updated: '更新客户名称或尾码',
  booth_metadata_filled: '客户补全摊位资料',
};

/** Both link generations resolve to the same lowercase hex token for the RPC. */
export function parseCustomerPortalHash(hash: string): string | null {
  hash = stripPortalLinkSuffix(hash);
  if (hash.startsWith('#p/')) return decodePortalTokenBase64url(hash.slice(3));
  const match = PORTAL_HASH_RE.exec(hash);
  return match ? match[1].toLowerCase() : null;
}

export function formatCustomerPortalHash(token: string): string {
  return `#p/${encodePortalTokenBase64url(token)}`;
}

export type PortalUrlOptions = { locale?: SupportedLocale | null };

export function buildCustomerPortalUrl(origin: string, pathname: string, token: string, options?: PortalUrlOptions): string {
  return buildPortalShareUrl(origin, pathname, formatCustomerPortalHash(token), options);
}

/** Portal and intake links keep the token in the fragment and validate the same origin and path. */
export function buildPortalShareUrl(origin: string, pathname: string, hash: string, options?: PortalUrlOptions): string {
  if (typeof origin !== 'string' || !origin || TEXT_CONTROLS_RE.test(origin) || /[\s\\]/u.test(origin)) {
    throw new Error('分享链接域名格式无效。');
  }
  if (typeof pathname !== 'string' || PATHNAME_INVALID_RE.test(pathname) || pathname.startsWith('//')) {
    throw new Error('分享链接路径格式无效。');
  }
  let base: URL;
  try {
    base = new URL(origin);
  } catch {
    throw new Error('分享链接域名格式无效。');
  }
  if ((base.protocol !== 'https:' && base.protocol !== 'http:')
    || !base.hostname || base.origin === 'null'
    || base.username || base.password
    || base.search || base.hash || base.pathname !== '/') {
    throw new Error('分享链接域名格式无效。');
  }
  const url = new URL(base.origin);
  url.pathname = pathname || '/';
  if (options?.locale != null) {
    const resolvedLocale = normalizeLocale(options.locale);
    if (!resolvedLocale) throw new Error('分享链接语言参数无效。');
    url.pathname = withPathLocalePrefix(url.pathname, resolvedLocale);
  }
  url.hash = hash;
  if (url.origin !== base.origin) {
    throw new Error('分享链接域名格式无效。');
  }
  return url.toString();
}

/** Adapts a customer portal task into a ManagedTask compatible with TaskManagementGroups (hideCustomerRows=true). */
export function portalTaskToManagedTask(task: CustomerPortalTask, customerName: string): ManagedTask {
  const productImages: FieldDemandImage[] = [];
  const catalogImages: FieldDemandImage[] = [];
  for (const image of task.externalImages) {
    if (image.source === 'request') productImages.push({ url: image.url, alt: '' });
    else catalogImages.push({ url: image.url, alt: '' });
  }

  const row: CloudDemandTask = {
    taskId: task.taskId,
    taskVersion: task.taskVersion,
    requestId: task.requestId,
    ...(task.sourceType !== undefined ? { sourceType: task.sourceType } : {}),
    ...(task.externalOrderId !== undefined ? { externalOrderId: task.externalOrderId } : {}),
    ...(task.externalItemId !== undefined ? { externalItemId: task.externalItemId } : {}),
    eventBoothId: task.eventBoothId,
    ...(task.joinedBoothIds ? { joinedBoothBId: task.joinedBoothIds[1] } : {}),
    eventMapId: task.eventMapId,
    boothIsMapped: task.boothIsMapped,
    eventDay: task.eventDay,
    venueName: task.venueName,
    hallName: task.hallName,
    boothCode: task.boothCode,
    ...(task.joinedBoothIds ? { joinedBoothIds: [task.joinedBoothIds[0], task.joinedBoothIds[1]] as [string, string] } : {}),
    ...(task.joinedBoothCodes ? { joinedBoothCodes: [task.joinedBoothCodes[0], task.joinedBoothCodes[1]] as [string, string] } : {}),
    boothName: task.boothName,
    boothInfoUrl: task.boothInfoUrl,
    boothURL: null,
    customerRef: 'customer-portal',
    customerName,
    itemName: task.itemName,
    quantityRequested: task.quantityRequested,
    unitLabel: task.unitLabel,
    referenceUnitPriceMinor: task.referenceUnitPriceMinor,
    maxUnitPriceMinor: task.maxUnitPriceMinor,
    priority: task.priority,
    note: task.note,
    boothCustomerNote: null,
    productImages,
    catalogImages,
    executionStatus: task.executionStatus,
    resultStatus: task.resultStatus,
  };

  const state: FieldTaskState = {
    taskId: task.taskId,
    version: task.taskVersion,
    settlementFrozen: task.settlementFrozen,
    settlementLocationLocked: task.settlementLocationLocked,
    executionStatus: task.executionStatus,
    resultStatus: task.resultStatus,
    provisional: task.provisional,
    purchase: task.purchase
      ? {
          id: `portal:${task.taskId}`,
          quantity: task.purchase.quantity,
          unitPriceMinor: task.purchase.unitPriceMinor,
          amountMinor: task.purchase.amountMinor,
          note: '',
          resultStatus: task.purchase.resultStatus,
          recordedBy: '',
          recordedAt: task.purchase.recordedAt ?? '',
        }
      : null,
  };

  return { row, state };
}

/** Adapts an editable portal catalog into a TaskEntryCatalog without exposing team customer lists. */
export function portalCatalogToTaskEntryCatalog(catalog: CustomerPortalCatalog | null): TaskEntryCatalog | undefined {
  if (!catalog) return undefined;
  return {
    days: [...catalog.days],
    canAdd: catalog.canAdd,
    customers: [],
    halls: catalog.halls.map((hall): TaskEntryHall => ({
      id: hall.id,
      day: hall.day,
      name: hall.name,
      venueName: hall.venueName,
      mapId: hall.mapId,
      ...(hall.numbering ? { numbering: { ...hall.numbering } } : {}),
      canAdd: hall.canAdd,
      booths: hall.booths.map((booth): TaskEntryBooth => ({
        id: booth.id,
        code: booth.code,
        prefix: booth.prefix,
        number: booth.number,
        suffix: booth.suffix,
        ...(booth.cellId !== undefined ? { cellId: booth.cellId } : {}),
        ...(booth.hasIndependentTasks !== undefined ? { hasIndependentTasks: booth.hasIndependentTasks } : {}),
        ...(booth.boothName !== undefined ? { boothName: booth.boothName } : {}),
        ...(booth.boothInfoUrl !== undefined ? { boothInfoUrl: booth.boothInfoUrl } : {}),
        ...(booth.existingProducts !== undefined ? { existingProducts: booth.existingProducts.map(item => ({ ...item })) } : {}),
        ...(booth.joinedBooth
          ? {
              joinedBooth: {
                id: booth.joinedBooth.id,
                code: booth.joinedBooth.code,
                boothIds: [booth.joinedBooth.boothIds[0], booth.joinedBooth.boothIds[1]],
                boothCodes: [booth.joinedBooth.boothCodes[0], booth.joinedBooth.boothCodes[1]],
                hasTasks: booth.joinedBooth.hasTasks,
                ...(booth.joinedBooth.boothName !== undefined ? { boothName: booth.joinedBooth.boothName } : {}),
                ...(booth.joinedBooth.boothInfoUrl !== undefined ? { boothInfoUrl: booth.joinedBooth.boothInfoUrl } : {}),
                ...(booth.joinedBooth.existingProducts !== undefined ? { existingProducts: booth.joinedBooth.existingProducts.map(item => ({ ...item })) } : {}),
              } satisfies TaskEntryJoinedBooth,
            }
          : {}),
      })),
    })),
  };
}

export function portalLockReasonLabel(reason: CustomerPortalLockReason | null): string {
  return reason ? LOCK_REASON_LABELS[reason] : '';
}

export function portalEventKindLabel(kind: CustomerPortalAuditEvent['eventKind']): string {
  return EVENT_KIND_LABELS[kind];
}

export function formatPortalChatRoomDateLabel(eventDay: string | null, days: readonly string[]): string {
  if (!eventDay || !isCalendarDay(eventDay)) return '';
  const mmdd = `${eventDay.slice(5, 7)}/${eventDay.slice(8, 10)}`;
  const index = days.indexOf(eventDay);
  return index >= 0 ? `第 ${index + 1} 天 · ${mmdd}` : mmdd;
}

export function formatPortalChatRoomDisplay(
  room: Pick<CustomerPortalAuthorizedChatRoom, 'kind' | 'eventDay' | 'label' | 'permission'>,
  days: readonly string[],
): { dateLabel: string; heading: string; ariaLabel: string } {
  const dateLabel = formatPortalChatRoomDateLabel(room.eventDay, days);
  const heading = dateLabel && !room.label.includes(dateLabel)
    ? `${room.label}（${dateLabel}）`
    : room.label;
  const permLabel = room.permission === 'write' ? '可发言' : '仅查看';
  const ariaLabel = [room.label, dateLabel, permLabel].filter(Boolean).join(' · ');
  return { dateLabel, heading, ariaLabel };
}

type PortalSummaryTask = Pick<CustomerPortalTask, 'quantityRequested' | 'referenceUnitPriceMinor' | 'resultStatus'>
  & Partial<CustomerPortalTask>;

export function summarizePortalTasks(tasks: readonly PortalSummaryTask[]): CustomerPortalTaskSummary {
  let purchased = 0;
  let partial = 0;
  let unavailable = 0;
  let cancelled = 0;
  let pendingAllocation = 0;
  let pending = 0;
  let lockedCount = 0;
  let planned = 0n;
  let plannedUnknown = 0;
  let actual = 0n;
  let actualKnown = 0;
  let actualUnknown = 0;
  const booths = new Set<string>();
  const halls = new Set<string>();

  for (const task of tasks) {
    const status = task.purchase?.resultStatus ?? task.provisional ?? task.resultStatus;
    if (status === 'purchased') purchased += 1;
    else if (status === 'partial') partial += 1;
    else if (status === 'unavailable') unavailable += 1;
    else if (status === 'cancelled') cancelled += 1;
    else if (task.pendingAllocation) pendingAllocation += 1;
    else pending += 1;

    if (task.locked) lockedCount += 1;
    booths.add(JSON.stringify([task.eventDay ?? null, task.eventBoothId || task.taskId]));
    if (task.venueName || task.hallName) halls.add(JSON.stringify([task.venueName, task.hallName]));

    if (task.referenceUnitPriceMinor == null) {
      plannedUnknown += 1;
    } else {
      planned += BigInt(task.referenceUnitPriceMinor) * BigInt(task.quantityRequested);
    }

    if (task.purchase) {
      if (task.purchase.amountMinor == null) {
        actualUnknown += 1;
      } else {
        actual += BigInt(task.purchase.amountMinor);
        actualKnown += 1;
      }
    }
  }

  const total = tasks.length;
  return {
    total,
    recorded: purchased + partial + unavailable + cancelled,
    purchased,
    partial,
    unavailable,
    cancelled,
    pendingAllocation,
    pending,
    boothCount: booths.size,
    hallCount: halls.size,
    lockedCount,
    editableCount: total - lockedCount,
    plannedMinor: plannedUnknown > 0 && plannedUnknown === total ? null : planned,
    plannedUnknown,
    actualMinor: actualUnknown > 0 && actualKnown === 0 ? null : actual,
    actualUnknown,
  };
}

export function sameCustomerPortalChatPermissions(
  a: readonly CustomerPortalChatPermissionGrant[] | null | undefined,
  b: readonly CustomerPortalChatPermissionGrant[] | null | undefined,
): boolean {
  const left = [...(a ?? [])].sort((x, y) => x.roomId.localeCompare(y.roomId));
  const right = [...(b ?? [])].sort((x, y) => x.roomId.localeCompare(y.roomId));
  return left.length === right.length
    && left.every((item, i) => item.roomId === right[i]?.roomId && item.permission === right[i]?.permission);
}

export function summarizePortalChatPermissions(
  grants: readonly CustomerPortalChatPermissionGrant[] | null | undefined,
  chatRooms: readonly CustomerPortalChatRoomOption[] = [],
): string {
  const activeIds = chatRooms.length ? new Set(chatRooms.map(room => room.id)) : null;
  const effective = (grants ?? []).filter(g => !activeIds || activeIds.has(g.roomId));
  if (!effective.length) return '未开放聊天室';
  const writeCount = effective.filter(g => g.permission === 'write').length;
  const readCount = effective.filter(g => g.permission === 'read').length;
  const parts: string[] = [];
  if (writeCount > 0) parts.push(`${writeCount} 个可发言`);
  if (readCount > 0) parts.push(`${readCount} 个仅查看`);
  return parts.join(' · ');
}

export type NoticeAck = Pick<CustomerPortalActiveNotice, 'version' | 'contentHash'>;

export function readPortalNoticeAck(linkId: string, storage?: Pick<Storage, 'getItem'> | null): NoticeAck | null {
  if (!isUuid(linkId)) return null;
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    const value = target?.getItem(CUSTOMER_PORTAL_NOTICE_ACK_PREFIX + linkId.toLowerCase());
    const ack: unknown = value ? JSON.parse(value) : null;
    return isNoticeAck(ack) ? { version: ack.version, contentHash: ack.contentHash } : null;
  } catch {
    return null;
  }
}

export function writePortalNoticeAck(linkId: string, notice: NoticeAck, storage?: Pick<Storage, 'setItem'> | null): void {
  if (!isUuid(linkId) || !isNoticeAck(notice)) return;
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    target?.setItem(CUSTOMER_PORTAL_NOTICE_ACK_PREFIX + linkId.toLowerCase(),
      JSON.stringify({ version: notice.version, contentHash: notice.contentHash }));
  } catch {
    // Some browsers deny or limit local storage.
  }
}

export function shouldShowPortalNotice(linkId: string, notice: CustomerPortalActiveNotice | null,
  storage?: Pick<Storage, 'getItem'> | null): boolean {
  if (!notice) return false;
  const ack = readPortalNoticeAck(linkId, storage);
  return !ack || ack.version !== notice.version || ack.contentHash !== notice.contentHash;
}
