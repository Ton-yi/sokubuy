import { validEventDates } from './event-calendar.ts';

export type ActivityLocationsInput = {
  dayHalls: { day: string; hallIds: string[] }[];
  newVenues: { id: string; name: string }[];
  newHalls: { id: string; venueId: string; name: string }[];
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function emptyActivityLocations(): ActivityLocationsInput {
  return { dayHalls: [], newVenues: [], newHalls: [] };
}

export function carryActivityHallSelections(value: ActivityLocationsInput, previousDates: readonly string[], nextDates: readonly string[]): ActivityLocationsInput {
  const known = new Map(value.dayHalls.map(row => [row.day, row.hallIds]));
  const before = previousDates.filter(day => validEventDates([day]));
  const priorDays = before.length ? before : [...known.keys()];
  const common = priorDays.length ? (known.get(priorDays[0]) ?? []).filter(id => priorDays.every(day => known.get(day)?.includes(id)))
    : value.newHalls.map(row => row.id);
  for (const day of nextDates) {
    if (validEventDates([day]) && !known.has(day)) known.set(day, [...common]);
  }
  return { ...value, dayHalls: [...known].map(([day, hallIds]) => ({ day, hallIds })) };
}

function id(value: unknown): string {
  if (typeof value !== 'string' || !uuid.test(value)) throw new Error('会场或展厅编号无效，请重新选择。');
  return value.toLowerCase();
}

function name(value: unknown, kind: '会场' | '展厅'): string {
  const limit = kind === '会场' ? 200 : 120;
  if (typeof value !== 'string' || !value.trim() || [...value.trim()].length > limit || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error(`${kind}名称须为 1–${limit} 个字符。`);
  }
  return value.trim().normalize('NFC');
}

export function normalizeActivityLocations(value: ActivityLocationsInput, dates: readonly string[], newTeam = false): ActivityLocationsInput {
  if (!validEventDates(dates) || !value || !Array.isArray(value.dayHalls) || !Array.isArray(value.newVenues) || !Array.isArray(value.newHalls)) {
    throw new Error('会场与展厅选择无法核对。');
  }
  const byDay = new Map<string, string[]>();
  for (const row of value.dayHalls) {
    if (!row || !validEventDates([row.day]) || byDay.has(row.day) || !Array.isArray(row.hallIds)) throw new Error('举办日的展厅选择无法核对。');
    const hallIds = row.hallIds.map(id).sort();
    if (new Set(hallIds).size !== hallIds.length) throw new Error('同一天不能重复选择同一个展厅。');
    byDay.set(row.day, hallIds);
  }
  const dayHalls = dates.map(day => ({ day, hallIds: byDay.get(day) ?? [] }));
  const selected = new Set(dayHalls.flatMap(row => row.hallIds));
  if (!selected.size) throw new Error('请选择至少一个举办展厅。');

  const halls = value.newHalls.map(row => ({ id: id(row?.id), venueId: id(row?.venueId), name: row?.name }));
  const venues = value.newVenues.map(row => ({ id: id(row?.id), name: row?.name }));
  if (new Set([...halls, ...venues].map(row => row.id)).size !== halls.length + venues.length) throw new Error('新增会场和展厅的编号重复，请重新选择。');
  const newHalls = halls.filter(row => selected.has(row.id)).map(row => ({ ...row, name: name(row.name, '展厅') })).sort((a, b) => a.id.localeCompare(b.id));
  const usedVenues = new Set(newHalls.map(row => row.venueId));
  const newVenues = venues.filter(row => usedVenues.has(row.id)).map(row => ({ ...row, name: name(row.name, '会场') })).sort((a, b) => a.id.localeCompare(b.id));
  if (newTeam && (newHalls.length !== selected.size || newVenues.length !== usedVenues.size)) throw new Error('请为新团队创建会场和展厅。');
  return { dayHalls, newVenues, newHalls };
}

export function activityLocationArguments(value: ActivityLocationsInput) {
  return { p_day_halls: value.dayHalls, p_new_venues: value.newVenues, p_new_halls: value.newHalls };
}
