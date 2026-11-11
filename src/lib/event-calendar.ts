import { fieldTokyoTimestamp } from './field-deferrals.ts';

export const maxEventDays = 366;
export type DayHours = { openTime: string; closeTime: string };
export type EventDayHours = { date: string; openTime: string | null; closeTime: string | null; revision: string };
export const blankDayHours: DayHours = { openTime: '', closeTime: '' };
const clock = /^([01]\d|2[0-3]):[0-5]\d$/;

export function validEventDates(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= maxEventDays && [...value].every((day, index) =>
    typeof day === 'string' && Number.isFinite(fieldTokyoTimestamp(day, '12:00')) && (index === 0 || value[index - 1] < day));
}

export function sameEventDates(left?: readonly string[], right?: readonly string[]): boolean {
  return left?.length === right?.length && (left === undefined || left.every((day, index) => day === right?.[index]));
}

export function isDayHours(value: unknown): value is DayHours {
  if (!value || typeof value !== 'object') return false;
  const { openTime, closeTime } = value as Partial<DayHours>;
  return typeof openTime === 'string' && typeof closeTime === 'string' &&
    clock.test(openTime) && clock.test(closeTime) && openTime !== closeTime;
}

export function validEventHours(value: unknown, dates?: readonly string[]): value is (DayHours | null)[] {
  return Boolean(dates) && Array.isArray(value) && value.length === dates?.length &&
    [...value].every(hours => hours === null || isDayHours(hours));
}

export function sameEventHours(left?: readonly (DayHours | null)[], right?: readonly (DayHours | null)[]): boolean {
  return left?.length === right?.length && (left === undefined || left.every((hours, index) =>
    hours?.openTime === right?.[index]?.openTime && hours?.closeTime === right?.[index]?.closeTime));
}

export function draftDayHours(draft: readonly (DayHours | undefined)[], index: number): DayHours {
  return draft[index] ?? draft[0] ?? blankDayHours;
}

export function validateDayHours(hours: DayHours): DayHours | null {
  if (!hours.openTime && !hours.closeTime) return null;
  if (!isDayHours(hours)) throw new Error('请填写不同的开始和结束时间，或将两个时间都留空。');
  return hours;
}

export function resolveEventHours(draft: readonly (DayHours | undefined)[], count: number): (DayHours | null)[] {
  return Array.from({ length: count }, (_, index) => validateDayHours(draftDayHours(draft, index)));
}

export function displayDayHours(hours?: EventDayHours): string | undefined {
  if (!hours?.openTime || !hours.closeTime) return undefined;
  return `${hours.openTime}–${hours.closeTime < hours.openTime ? '次日 ' : ''}${hours.closeTime}`;
}

export function eventDayTimes(hours?: EventDayHours): { startsAt: string | null; endsAt: string | null } | undefined {
  if (!hours || hours.revision === '0') return undefined;
  if (!hours.openTime || !hours.closeTime) return { startsAt: null, endsAt: null };
  const endDateOffset = hours.closeTime < hours.openTime ? 86_400_000 : 0;
  return {
    startsAt: new Date(fieldTokyoTimestamp(hours.date, hours.openTime)).toISOString(),
    endsAt: new Date(fieldTokyoTimestamp(hours.date, hours.closeTime) + endDateOffset).toISOString(),
  };
}
