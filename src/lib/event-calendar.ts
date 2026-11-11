import { fieldTokyoTimestamp } from './field-deferrals.ts';

export const maxEventDays = 366;

export function validEventDates(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= maxEventDays && [...value].every((day, index) =>
    typeof day === 'string' && Number.isFinite(fieldTokyoTimestamp(day, '12:00')) && (index === 0 || value[index - 1] < day));
}

export function sameEventDates(left?: readonly string[], right?: readonly string[]): boolean {
  return left?.length === right?.length && (left === undefined || left.every((day, index) => day === right?.[index]));
}
