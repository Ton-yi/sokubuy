import type { EventMapRow } from './event-maps.ts';

type HallGroup = { key: string; name: string; venueName?: string; maps: EventMapRow[] };
type DayGroup = { date: string | null; halls: HallGroup[] };

const order = new Intl.Collator('zh-CN', { numeric: true });

export const fieldMapTitleOrderHint = '现场地图按模板名称排序。可用「1地图」「2地图」决定顺序。已启用的地图需更换为新版本后才会采用新名称。';

export function orderFieldEventMaps(maps: readonly EventMapRow[]): EventMapRow[] {
  return [...maps].sort((left, right) => order.compare(left.name, right.name)
    || left.name.localeCompare(right.name, 'zh-CN')
    || left.id.localeCompare(right.id, 'en'));
}

export function fieldEventDayLabel(day: string | null | undefined, eventDays?: readonly string[]) {
  if (!day) return '未指定日期';
  const index = eventDays?.indexOf(day) ?? -1;
  return index < 0 ? day : `第${index + 1}天 · ${day}`;
}

export function groupFieldEventMaps(maps: readonly EventMapRow[], selectedDay?: string | null, taskDays: readonly string[] = []): DayGroup[] {
  const days = new Map<string | null, Map<string, HallGroup>>(taskDays.map(day => [day, new Map()]));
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
    hall.maps.push(map);
  }
  return [...days].sort(([left], [right]) => {
    if (left === right) return 0;
    if (left === selectedDay) return -1;
    if (right === selectedDay) return 1;
    if (left === null || right === null) return left === null ? 1 : -1;
    return left.localeCompare(right);
  }).map(([date, group]) => ({ date, halls: [...group.values()].sort((left, right) =>
    order.compare(left.venueName ?? '', right.venueName ?? '') || order.compare(left.name, right.name)) }));
}
