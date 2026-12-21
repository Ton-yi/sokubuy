import type { SupabaseClient } from '@supabase/supabase-js';
import { validateCloudMapScope, type CloudMapScope } from './cloud-map-drafts.ts';
import { isConflictCode } from './conflict-code.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import type { Venue } from './venues.ts';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const isId = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);

type ActivityLocationKind = 'venue' | 'hall';
type ActivityLocationCommand =
  | 'list_activity_map_venues'
  | 'attach_activity_map_venue'
  | 'detach_activity_map_location'
  | 'reorder_activity_map_locations';

export type ActivityOrderedVenue = Pick<Venue, 'id' | 'name'> & { sortOrder?: number | null };
export type ActivityVenuesWithOrder = {
  venues: ActivityOrderedVenue[];
  orderRevision: number;
  hallOrders: Record<string, number>;
};
export type ReorderActivityMapLocationsInput = {
  kind: ActivityLocationKind;
  orderedIds: readonly string[];
  venueId?: string | null;
  expectedRevision?: number | null;
  operationId: string;
};
export type ReorderActivityMapLocationsResult = {
  kind: ActivityLocationKind;
  venueId: string | null;
  orderedIds: string[];
  orderRevision: number;
  revision: string;
};

async function requestActivityLocation(client: SupabaseClient, scope: CloudMapScope, command: ActivityLocationCommand,
  parameters: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const { userId, teamId, eventId } = scope;
  validateCloudMapScope(scope);
  if (!eventId) throw new Error('请先选择活动再配置会场。');
  const bearer = await mapRequestBearer(client, userId, signal);
  const request = client.rpc(command, { p_team_id: teamId, p_event_id: eventId, ...parameters }).setHeader('Authorization', bearer);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  await mapRequestBearer(client, userId, signal);
  if (error?.code === '42501') throw new Error('当前账号无权操作此活动的场地资料。');
  if (isConflictCode(error?.code)) throw new Error('活动场地资料已更新，请重新读取后再操作。');
  if (error?.code === '23503') throw new Error('所选会场或展厅已不可用，请重新读取。');
  if (error) throw new Error('云端活动场地的操作结果尚未确认，请重试。');
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
    data.teamId !== teamId.toLowerCase() || data.eventId !== eventId.toLowerCase()) {
    throw new Error('无法核对云端活动场地范围，请重新读取。');
  }
  return data;
}

export async function loadActivityVenuesWithOrder(
  client: SupabaseClient,
  scope: CloudMapScope,
  signal?: AbortSignal,
): Promise<ActivityVenuesWithOrder> {
  const data = await requestActivityLocation(client, scope, 'list_activity_map_venues', {}, signal);
  const { venues, orderRevision, hallOrders } = data;
  if (!Array.isArray(venues) || !venues.every(venue => venue && isId(venue.id) &&
    typeof venue.name === 'string' && venue.name.length > 0 &&
    (venue.sortOrder === undefined || venue.sortOrder === null || (typeof venue.sortOrder === 'number' && Number.isSafeInteger(venue.sortOrder) && venue.sortOrder >= 0))) ||
    new Set(venues.map(venue => venue.id)).size !== venues.length) {
    throw new Error('无法核对云端活动会场，请重新读取。');
  }
  const parsedHallOrders: Record<string, number> = {};
  if (hallOrders && typeof hallOrders === 'object' && !Array.isArray(hallOrders)) {
    for (const [hallId, order] of Object.entries(hallOrders as Record<string, unknown>)) {
      if (isId(hallId) && typeof order === 'number' && Number.isSafeInteger(order) && order >= 0) {
        parsedHallOrders[hallId.toLowerCase()] = order;
      }
    }
  }
  const parsedRevision = typeof orderRevision === 'number' && Number.isSafeInteger(orderRevision) && orderRevision >= 0
    ? orderRevision : 0;
  return {
    venues: venues.map(venue => ({
      id: venue.id,
      name: venue.name,
      ...(typeof venue.sortOrder === 'number' ? { sortOrder: venue.sortOrder } : {}),
    })),
    orderRevision: parsedRevision,
    hallOrders: parsedHallOrders,
  };
}

export async function loadActivityVenues(client: SupabaseClient, scope: CloudMapScope, signal?: AbortSignal): Promise<Pick<Venue, 'id' | 'name'>[]> {
  const { venues } = await loadActivityVenuesWithOrder(client, scope, signal);
  return venues.map(venue => ({ id: venue.id, name: venue.name }));
}

export async function reorderActivityMapLocations(
  client: SupabaseClient,
  scope: CloudMapScope,
  input: ReorderActivityMapLocationsInput,
  signal?: AbortSignal,
): Promise<ReorderActivityMapLocationsResult> {
  const { kind, orderedIds, venueId = null, expectedRevision = null, operationId } = input;
  if ((kind !== 'venue' && kind !== 'hall') || !isId(operationId) || !orderedIds.length || !orderedIds.every(isId)
    || new Set(orderedIds.map(id => id.toLowerCase())).size !== orderedIds.length) {
    throw new Error('排序参数无效，请重新读取后再试。');
  }
  if (venueId !== null && !isId(venueId)) {
    throw new Error('所属会场编号无效，请重新选择。');
  }
  if (expectedRevision !== null && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)) {
    throw new Error('排序版本无效，请重新读取后再试。');
  }
  const result = await requestActivityLocation(client, scope, 'reorder_activity_map_locations', {
    p_kind: kind,
    p_ordered_ids: [...orderedIds],
    p_venue_id: venueId,
    p_expected_revision: expectedRevision,
    p_operation_id: operationId,
  }, signal);
  if (result.kind !== kind || !Array.isArray(result.orderedIds) || typeof result.orderRevision !== 'number'
    || !Number.isSafeInteger(result.orderRevision) || result.orderRevision < 0) {
    throw new Error('无法核对排序保存结果，请重新读取。');
  }
  return {
    kind,
    venueId: typeof result.venueId === 'string' ? result.venueId : null,
    orderedIds: result.orderedIds.map(id => String(id)),
    orderRevision: result.orderRevision,
    revision: typeof result.revision === 'string' ? result.revision : '0',
  };
}

export async function attachActivityVenue(client: SupabaseClient, scope: CloudMapScope, venueId: string,
  operationId: string, signal?: AbortSignal): Promise<string> {
  if (!isId(venueId) || !isId(operationId)) throw new Error('会场编号无效，请重新选择。');
  const result = await requestActivityLocation(client, scope, 'attach_activity_map_venue', {
    p_venue_id: venueId, p_operation_id: operationId,
  }, signal);
  if (result.venueId !== venueId.toLowerCase()) throw new Error('无法核对加入活动的会场，请重新读取。');
  return result.venueId;
}

export type ActivityLocationRemoval = { removed: true } | { removed: false; activeTaskCount: number };

export const LAST_ACTIVITY_VENUE_MESSAGE = '活动至少需保留 1 个关联会场，请先追加其他会场后再移除。';
export const LAST_ACTIVITY_HALL_MESSAGE = '活动至少需保留 1 个关联展厅，请先追加其他展厅后再移除。';

export const VENUE_WITH_ALL_HALLS_MESSAGE = '该会场包含当前活动全部已关联展厅，请先为其他会场关联展厅后再移除。';

export function activityRemovalDirectory(
  catalog: { venues: readonly { id: string }[]; halls: readonly { id: string; venue_id: string }[] },
  explicitVenues: readonly { id: string }[], associatedHallIds: Iterable<string>,
) {
  const catalogVenues = new Set(catalog.venues.map(venue => venue.id));
  const venueIds = new Set(explicitVenues.map(venue => venue.id).filter(id => catalogVenues.has(id)));
  const associated = new Set(associatedHallIds);
  const hallVenues = new Map<string, string>();
  for (const hall of catalog.halls) {
    if (associated.has(hall.id) && catalogVenues.has(hall.venue_id)) {
      hallVenues.set(hall.id, hall.venue_id);
      venueIds.add(hall.venue_id);
    }
  }
  return { venueIds, hallVenues };
}

/** Mirrors the `last_venue` / `last_hall` refusal of `detach_activity_map_location` so the UI can guard removal upfront. */
export function getActivityLocationRemovalGuard(kind: ActivityLocationKind,
  locations: { venueCount: number; hallCount: number; venueHallCount?: number } | ReturnType<typeof activityRemovalDirectory>,
  id?: string): { allowed: boolean; reason?: string } {
  if ('venueIds' in locations && (!id || !(kind === 'venue' ? locations.venueIds : locations.hallVenues).has(id))) {
    return { allowed: true };
  }
  const counts = 'venueIds' in locations ? {
    venueCount: locations.venueIds.size, hallCount: locations.hallVenues.size,
    venueHallCount: Array.from(locations.hallVenues.values()).filter(venue => venue === id).length,
  } : locations;
  if (kind === 'venue') {
    if (counts.venueCount <= 1) return { allowed: false, reason: LAST_ACTIVITY_VENUE_MESSAGE };
    if (counts.hallCount > 0 && counts.venueHallCount !== undefined && counts.hallCount <= counts.venueHallCount) {
      return { allowed: false, reason: VENUE_WITH_ALL_HALLS_MESSAGE };
    }
    return { allowed: true };
  }
  return counts.hallCount <= 1 ? { allowed: false, reason: LAST_ACTIVITY_HALL_MESSAGE } : { allowed: true };
}

/**
 * Evaluates a user click on the activity venue/hall remove button on demand.
 * Preserves the keep-one red line without rendering permanent warning noise on initial load.
 */
export function evaluateActivityLocationRemovalClick(
  kind: ActivityLocationKind,
  locations: { venueCount: number; hallCount: number; venueHallCount?: number } | ReturnType<typeof activityRemovalDirectory>,
  id?: string,
): { action: 'confirm' } | { action: 'block'; reason: string } {
  const guard = getActivityLocationRemovalGuard(kind, locations, id);
  if (!guard.allowed) {
    return {
      action: 'block',
      reason: guard.reason ?? (kind === 'venue' ? LAST_ACTIVITY_VENUE_MESSAGE : LAST_ACTIVITY_HALL_MESSAGE),
    };
  }
  return { action: 'confirm' };
}

export function activityRemovalPrompt(kind: ActivityLocationKind, name: string, taskCount?: number, dayNumber?: number) {
  const label = kind === 'hall' ? '展厅' : '会场';
  if (dayNumber) return taskCount === undefined ? {
    title: `从第${dayNumber}天移出展厅`, label: '确认移除',
    summary: `移除「${name}」第${dayNumber}天的活动地图与草稿，保留其他举办日。`,
  } : {
    title: '确认一并删除当天关联任务', label: `删除 ${taskCount} 项任务并移除展厅`,
    summary: `移除「${name}」第${dayNumber}天的地图、草稿及 ${taskCount} 项关联任务。`,
  };
  return taskCount === undefined ? {
    title: '从本活动移除' + label, label: '确认从活动移除',
    summary: `移除${label}「${name}」在本活动各举办日的地图和草稿。团队目录、共享模板和底图库将保留。`,
  } : {
    title: '确认一并删除关联任务', label: `删除 ${taskCount} 项任务并移除${label}`,
    summary: `删除${label}「${name}」将移除本活动内对应的地图模板（含草稿），并一并删除其下的 ${taskCount} 项关联任务。确定要继续吗？`,
  };
}

export async function detachActivityMapLocation(client: SupabaseClient, scope: CloudMapScope,
  input: { kind: ActivityLocationKind; id: string; operationId: string; confirmedTaskCount?: number; eventDay?: string | null }, signal?: AbortSignal): Promise<ActivityLocationRemoval> {
  const { kind, id, operationId, confirmedTaskCount } = input;
  if (confirmedTaskCount !== undefined && (!Number.isSafeInteger(confirmedTaskCount) || confirmedTaskCount <= 0)) {
    throw new Error('无法核对待删除的任务数量，请重新确认。');
  }
  if ((kind !== 'venue' && kind !== 'hall') || !isId(id) || !isId(operationId)) {
    throw new Error('会场或展厅编号无效，请重新选择。');
  }
  const result = await requestActivityLocation(client, scope, 'detach_activity_map_location', {
    p_kind: kind, p_location_id: id, p_operation_id: operationId, p_confirm_cascade: confirmedTaskCount !== undefined,
    ...(input.eventDay != null ? { p_event_day: input.eventDay, p_expected_task_count: confirmedTaskCount ?? null }
      : confirmedTaskCount === undefined ? {} : { p_expected_task_count: confirmedTaskCount }),
  }, signal);
  if (result.kind !== kind || result.locationId !== id.toLowerCase() || (input.eventDay != null && result.eventDay !== input.eventDay)) {
    throw new Error('无法核对从活动移除的场地，请重新读取。');
  }
  if (result.removed === true) return { removed: true };
  if (result.removed === false) {
    const day = typeof result.eventDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(result.eventDay) ? `（${result.eventDay}）` : '';
    if (result.reason === 'published_map') throw new Error(`此场地已有活动地图${day}，无法从活动移除。`);
    if (result.reason === 'relocated_tasks') throw new Error('其他展厅的任务或采购记录仍引用此场地，无法移除。请先核对跨展厅的任务与采购记录。');
    if (result.reason === 'settled_tasks') throw new Error('此场地的任务或账目受正式结算保护，无法从活动移除。');
    if (result.reason === 'active_tasks' && typeof result.activeTaskCount === 'number' &&
      Number.isSafeInteger(result.activeTaskCount) && result.activeTaskCount > 0) {
      return { removed: false, activeTaskCount: result.activeTaskCount };
    }
    if (result.reason === 'unpublished_draft') throw new Error(`此场地有待套用的地图草稿${day}，请先处理草稿再移除。`);
    if (result.reason === 'venue_chat') throw new Error(`此场地仍支持活动的会场聊天室${day}，无法从活动移除。`);
    if (result.reason === 'last_venue') throw new Error(LAST_ACTIVITY_VENUE_MESSAGE);
    if (result.reason === 'last_hall') throw new Error(kind === 'venue' ? VENUE_WITH_ALL_HALLS_MESSAGE : LAST_ACTIVITY_HALL_MESSAGE);
  }
  throw new Error('无法核对从活动移除场地的结果，请重新读取。');
}
