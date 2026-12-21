import type { EventMapRow } from './event-maps.ts';

type HallGroup = { key: string; name: string; venueName?: string; maps: EventMapRow[] };
type DayGroup = { date: string | null; halls: HallGroup[] };

const order = new Intl.Collator('zh-CN', { numeric: true });

export const fieldMapTitleOrderHint = '现场地图默认按活动地图管理中的「会场 → 展厅」自订顺序排列；未自订排序时按名称顺序排列。';

function finiteOrder(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : Number.POSITIVE_INFINITY;
}

export function mapVenueSortOrder(map: EventMapRow): number | null {
  const value = map.venue_sort_order ?? map.hall?.venue?.sort_order;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function mapHallSortOrder(map: EventMapRow): number | null {
  const value = map.hall_sort_order ?? map.hall?.sort_order;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function orderFieldEventMaps(maps: readonly EventMapRow[]): EventMapRow[] {
  const hasCustomOrder = maps.some(map => mapVenueSortOrder(map) !== null || mapHallSortOrder(map) !== null);
  return [...maps].sort((left, right) => {
    if (hasCustomOrder) {
      const lvo = finiteOrder(mapVenueSortOrder(left));
      const rvo = finiteOrder(mapVenueSortOrder(right));
      if (lvo !== rvo) return lvo - rvo;
      const lvName = left.hall?.venue?.name ?? '';
      const rvName = right.hall?.venue?.name ?? '';
      const venueCmp = order.compare(lvName, rvName) || (left.hall?.venue?.id ?? '').localeCompare(right.hall?.venue?.id ?? '', 'en');
      if (venueCmp) return venueCmp;
      const lho = finiteOrder(mapHallSortOrder(left));
      const rho = finiteOrder(mapHallSortOrder(right));
      if (lho !== rho) return lho - rho;
      const lhName = left.hall?.name ?? '';
      const rhName = right.hall?.name ?? '';
      const hallCmp = order.compare(lhName, rhName) || (left.hall?.id ?? '').localeCompare(right.hall?.id ?? '', 'en');
      if (hallCmp) return hallCmp;
    }
    return order.compare(left.name, right.name)
      || left.name.localeCompare(right.name, 'zh-CN')
      || left.id.localeCompare(right.id, 'en');
  });
}

export function fieldEventDayLabel(day: string | null | undefined, eventDays?: readonly string[]) {
  if (!day) return '未指定日期';
  const index = eventDays?.indexOf(day) ?? -1;
  return index < 0 ? day : `第${index + 1}天 · ${day}`;
}

export function groupFieldEventMaps(maps: readonly EventMapRow[], selectedDay?: string | null, taskDays: readonly string[] = []): DayGroup[] {
  const days = new Map<string | null, Map<string, HallGroup>>(taskDays.map(day => [day, new Map()]));
  const hallOrders = new Map<string, { venueOrder: number; hallOrder: number }>();
  for (const map of orderFieldEventMaps(maps)) {
    const day = map.event_day ?? null;
    let halls = days.get(day);
    if (!halls) {
      halls = new Map();
      days.set(day, halls);
    }
    const key = map.hall?.id ?? '';
    let hall = halls.get(key);
    if (!hall) {
      hall = { key, name: map.hall?.name ?? '未指定展厅', venueName: map.hall?.venue?.name, maps: [] };
      halls.set(key, hall);
    }
    const existingOrder = hallOrders.get(key);
    const vo = finiteOrder(mapVenueSortOrder(map));
    const ho = finiteOrder(mapHallSortOrder(map));
    if (!existingOrder) {
      hallOrders.set(key, { venueOrder: vo, hallOrder: ho });
    } else {
      existingOrder.venueOrder = Math.min(existingOrder.venueOrder, vo);
      existingOrder.hallOrder = Math.min(existingOrder.hallOrder, ho);
    }
    hall.maps.push(map);
  }
  return [...days].sort(([left], [right]) => {
    if (left === right) return 0;
    if (left === selectedDay) return -1;
    if (right === selectedDay) return 1;
    if (left === null || right === null) return left === null ? 1 : -1;
    return left.localeCompare(right);
  }).map(([date, group]) => ({
    date,
    halls: [...group.values()].sort((left, right) => {
      const lo = hallOrders.get(left.key);
      const ro = hallOrders.get(right.key);
      const lvo = lo?.venueOrder ?? Number.POSITIVE_INFINITY;
      const rvo = ro?.venueOrder ?? Number.POSITIVE_INFINITY;
      if (lvo !== rvo) return lvo - rvo;
      const venueCmp = order.compare(left.venueName ?? '', right.venueName ?? '');
      if (venueCmp) return venueCmp;
      const lho = lo?.hallOrder ?? Number.POSITIVE_INFINITY;
      const rho = ro?.hallOrder ?? Number.POSITIVE_INFINITY;
      if (lho !== rho) return lho - rho;
      return order.compare(left.name, right.name);
    }),
  }));
}
