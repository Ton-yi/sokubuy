import {
  deferralDueTime,
  fieldTokyoDateTime,
  fieldTokyoTimestamp,
  type DeferralTimeStep,
} from './field-deferrals.ts';
import type { SupportedLocale } from '../i18n/index.ts';

const MINUTE_MS = 60_000;

/** Quick relative deferral offset chips (in minutes). */
export const DEFERRAL_RELATIVE_PRESETS = [10, 15, 20, 30, 45, 60, 90, 120] as const;
export type DeferralRelativePreset = typeof DEFERRAL_RELATIVE_PRESETS[number];

/** The four chips that fit the compact swipe rail without scrolling. */
export const DEFERRAL_COMPACT_RELATIVE_PRESETS = [15, 30, 60, 120] as const;
export type DeferralCompactRelativePreset = typeof DEFERRAL_COMPACT_RELATIVE_PRESETS[number];

export const DEFAULT_RELATIVE_OFFSET_MINUTES = 20;

export type DeferralTimeRange = { min: number; max: number } | null;

function alignedWindowBounds(
  day: string,
  range: DeferralTimeRange,
  step: DeferralTimeStep,
  useActivityDayWindow = false,
): { earliest: number; latest: number; tick: number; dayStart: number; dayEnd: number } {
  const tick = step * MINUTE_MS;
  const dayStart = fieldTokyoTimestamp(day, '00:00');
  const dayEnd = fieldTokyoTimestamp(day, '23:59');
  const minBound = useActivityDayWindow && range ? range.min : Math.max(dayStart, range?.min ?? dayStart);
  const maxBound = useActivityDayWindow && range ? range.max : Math.min(dayEnd, range?.max ?? dayEnd);
  const earliest = Math.ceil(minBound / tick) * tick;
  const latest = Math.floor(maxBound / tick) * tick;
  return { earliest, latest, tick, dayStart, dayEnd };
}

/**
 * Smart base timestamp for relative deferral calculations:
 * - When an event time window `range` exists: `max(nowMs, range.min)`.
 * - When `range` is absent and `nowMs` falls on `day`: `nowMs`.
 * - When `range` is absent and `nowMs` is on another day (e.g. rehearsal/preview):
 *   maps `nowMs`'s Tokyo wall-clock HH:MM onto `day`.
 */
export function resolveRelativeBaseTimestamp(
  day: string,
  nowMs: number,
  range: DeferralTimeRange,
  _useActivityDayWindow = false,
): number {
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  if (range) {
    return Math.max(safeNow, range.min);
  }
  const dayStart = fieldTokyoTimestamp(day, '00:00');
  if (!Number.isFinite(dayStart)) return safeNow;
  const nextMidnight = dayStart + 24 * 60 * MINUTE_MS;
  if (safeNow >= dayStart && safeNow < nextMidnight) return safeNow;
  const { time } = fieldTokyoDateTime(safeNow);
  const mapped = time ? fieldTokyoTimestamp(day, time) : NaN;
  return Number.isFinite(mapped) ? mapped : dayStart;
}

/**
 * Resolves a relative deferral offset (`+offsetMinutes` from smart base) into a
 * valid, step-aligned Tokyo clock time clamped to the event's allowed window.
 */
export function resolveRelativeDeferralTime(options: {
  day: string;
  nowMs: number;
  offsetMinutes: number;
  range: DeferralTimeRange;
  step: DeferralTimeStep;
  useActivityDayWindow?: boolean;
}): {
  time: string;
  dueMs: number;
  baseMs: number;
  effectiveOffsetMinutes: number;
  clamped: boolean;
} {
  const { day, nowMs, offsetMinutes, range, step, useActivityDayWindow = false } = options;
  const { earliest, latest, tick } = alignedWindowBounds(day, range, step, useActivityDayWindow);
  const baseMs = resolveRelativeBaseTimestamp(day, nowMs, range, useActivityDayWindow);
  const rawTarget = baseMs + Math.max(0, offsetMinutes) * MINUTE_MS;
  const aligned = Math.ceil(rawTarget / tick) * tick;
  const clampedTarget = earliest <= latest ? Math.min(latest, Math.max(earliest, aligned)) : aligned;
  const clamped = clampedTarget !== aligned;
  const time = fieldTokyoDateTime(clampedTarget).time || '12:00';
  const effectiveOffsetMinutes = Math.max(0, Math.round((clampedTarget - baseMs) / MINUTE_MS));
  return {
    time,
    dueMs: clampedTarget,
    baseMs,
    effectiveOffsetMinutes,
    clamped,
  };
}

/**
 * Adjusts an existing Tokyo HH:MM clock string by `deltaSteps * step` minutes,
 * clamped within the valid aligned window bounds.
 */
export function stepDeferralClock(options: {
  day: string;
  currentTime: string;
  deltaSteps: number;
  range: DeferralTimeRange;
  step: DeferralTimeStep;
  useActivityDayWindow?: boolean;
}): string {
  const { day, currentTime, deltaSteps, range, step, useActivityDayWindow = false } = options;
  const { earliest, latest, tick } = alignedWindowBounds(day, range, step, useActivityDayWindow);
  const currentDue = deferralDueTime(day, currentTime, range, useActivityDayWindow);
  if (!Number.isFinite(currentDue)) return currentTime;
  const shifted = Math.round(currentDue / tick) * tick + deltaSteps * tick;
  const clamped = earliest <= latest ? Math.min(latest, Math.max(earliest, shifted)) : shifted;
  return fieldTokyoDateTime(clamped).time || currentTime;
}

/** Short chip label matching promo-video style (`+10m`, `+1h`, `+1.5h`, `+2h`). */
export function formatRelativePresetChip(minutes: number): string {
  if (minutes >= 60) {
    const hours = minutes / 60;
    return Number.isInteger(hours) ? `+${hours}h` : `+${hours.toFixed(1)}h`;
  }
  return `+${minutes}m`;
}

/** Human-readable localized relative duration phrase for accessibility & expanded display. */
export function formatRelativeDurationText(minutes: number, locale: SupportedLocale): string {
  const safe = Math.max(0, Math.round(minutes));
  const hours = Math.floor(safe / 60);
  const mins = safe % 60;
  if (locale === 'ja') {
    if (hours === 0) return `${safe}分後`;
    if (mins === 0) return `${hours}時間後`;
    return `${hours}時間${mins}分後`;
  }
  if (locale === 'en') {
    if (hours === 0) return `in ${safe}m`;
    if (mins === 0) return `in ${hours}h`;
    return `in ${hours}h ${mins}m`;
  }
  if (hours === 0) return `${safe} 分钟后`;
  if (mins === 0) return `${hours} 小时后`;
  return `${hours} 小时 ${mins} 分钟后`;
}
