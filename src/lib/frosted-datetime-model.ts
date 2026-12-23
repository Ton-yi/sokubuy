/**
 * Pure domain model for the frosted-glass datetime picker and the dual-tab
 * child-link expiry selector.
 *
 * Zero React / DOM / CSS dependencies: runnable directly in Node via
 * `node --experimental-strip-types`. All calendar math is done in the
 * runtime's local timezone; ISO strings are always emitted as UTC
 * (`Date#toISOString`).
 */

const DAY_MS = 86_400_000;
const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// ---------------------------------------------------------------------------
// Primitive helpers
// ---------------------------------------------------------------------------

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function pad4(value: number): string {
  return String(value).padStart(4, '0');
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  const truncated = Math.trunc(value);
  // `|| 0` normalizes -0 to 0 so results compare cleanly with Object.is.
  return Math.min(max, Math.max(min, truncated)) || 0;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  const probe = new Date(year, month - 1, day, 12, 0, 0, 0);
  return probe.getFullYear() === year && probe.getMonth() === month - 1 && probe.getDate() === day;
}

function dateToParts(date: Date): LocalDateTimeParts {
  return {
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
    hour: date.getHours(),
    minute: date.getMinutes(),
  };
}

function partsToDateKey(parts: Pick<LocalDateTimeParts, 'year' | 'month' | 'day'>): string {
  return `${pad4(parts.year)}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

/** Parses a strict `YYYY-MM-DD` key into its numeric parts, or `null` when it is not a real date. */
export function parseDateKey(dateKey: string | null | undefined): { year: number; month: number; day: number } | null {
  if (typeof dateKey !== 'string') return null;
  const trimmed = dateKey.trim();
  if (!DATE_KEY_PATTERN.test(trimmed)) return null;
  const year = Number(trimmed.slice(0, 4));
  const month = Number(trimmed.slice(5, 7));
  const day = Number(trimmed.slice(8, 10));
  return isValidCalendarDate(year, month, day) ? { year, month, day } : null;
}

/** `true` when `iso` is a non-empty string that `Date.parse` understands. */
export function isValidIsoDateTime(iso: string | null | undefined): iso is string {
  return typeof iso === 'string' && iso.trim() !== '' && Number.isFinite(Date.parse(iso));
}

// ---------------------------------------------------------------------------
// 30-minute slots
// ---------------------------------------------------------------------------

export type ThirtyMinTimeSlot = { readonly hour: number; readonly minute: 0 | 30; readonly label: string };

export const THIRTY_MIN_TIME_SLOTS: readonly ThirtyMinTimeSlot[] = Object.freeze(
  Array.from({ length: 48 }, (_, index): ThirtyMinTimeSlot => {
    const hour = Math.floor(index / 2);
    const minute: 0 | 30 = index % 2 === 0 ? 0 : 30;
    return Object.freeze({ hour, minute, label: `${pad2(hour)}:${pad2(minute)}` });
  }),
);

export function formatTimeSlotLabel(hour: number, minute: number): string {
  return `${pad2(hour)}:${pad2(minute)}`;
}

/**
 * Rounds to the nearest 30-minute slot **within the same day**.
 *
 * `14:14 -> 14:00`, `14:15 -> 14:30`, `14:45 -> 15:00`, and the last
 * quarter hour clamps (`23:45`/`23:59 -> 23:30`) so the snapped slot never
 * silently jumps back to `00:00` of the same calendar date. Out-of-range or
 * non-finite inputs are clamped into `0..23` / `0..59` first.
 */
export function snapToThirtyMinSlot(hour: number, minute: number): { hour: number; minute: 0 | 30 } {
  const safeHour = clampInt(hour, 0, 23);
  const safeMinute = clampInt(minute, 0, 59);
  const rounded = Math.round((safeHour * 60 + safeMinute) / 30) * 30;
  const totalMinutes = Math.min(23 * 60 + 30, Math.max(0, rounded));
  return {
    hour: Math.floor(totalMinutes / 60),
    minute: totalMinutes % 60 === 30 ? 30 : 0,
  };
}

/**
 * Rounds `date` up to the next 30-minute boundary in local time
 * (`14:01 -> 14:30`, `14:30:00.000 -> 14:30`, `14:31 -> 15:00`,
 * `23:45 -> next day 00:00`). An invalid date falls back to the current time.
 */
export function roundUpToNextThirtyMinSlot(date: Date): LocalDateTimeParts {
  const source = Number.isFinite(date.getTime()) ? date : new Date();
  const result = new Date(source.getTime());
  const hasRemainder = result.getSeconds() !== 0 || result.getMilliseconds() !== 0 || result.getMinutes() % 30 !== 0;
  result.setSeconds(0, 0);
  if (hasRemainder) {
    const minutes = result.getMinutes();
    result.setMinutes(minutes - (minutes % 30) + 30);
  }
  return dateToParts(result);
}

// ---------------------------------------------------------------------------
// Local date / ISO conversions
// ---------------------------------------------------------------------------

export type LocalDateTimeParts = { year: number; month: number; day: number; hour: number; minute: number };

/**
 * Normalizes to a local calendar key `YYYY-MM-DD`.
 * A plain `YYYY-MM-DD` string is returned as-is (no timezone shift) when it is
 * a real calendar date; other strings/Dates are interpreted as instants and
 * converted to the local calendar date.
 */
export function toLocalDateKey(input: Date | string | null | undefined): string | null {
  if (input === null || input === undefined) return null;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (trimmed === '') return null;
    if (DATE_KEY_PATTERN.test(trimmed)) return parseDateKey(trimmed) ? trimmed : null;
    const ms = Date.parse(trimmed);
    if (!Number.isFinite(ms)) return null;
    return partsToDateKey(dateToParts(new Date(ms)));
  }
  if (!(input instanceof Date) || !Number.isFinite(input.getTime())) return null;
  return partsToDateKey(dateToParts(input));
}

/**
 * Parses an ISO datetime into local parts. A bare `YYYY-MM-DD` is treated as
 * local midnight of that date (rather than UTC midnight) for consistency with
 * {@link toLocalDateKey}.
 */
export function parseIsoToLocalParts(iso: string | null | undefined): LocalDateTimeParts | null {
  if (typeof iso !== 'string') return null;
  const trimmed = iso.trim();
  if (trimmed === '') return null;
  if (DATE_KEY_PATTERN.test(trimmed)) {
    const key = parseDateKey(trimmed);
    return key ? { ...key, hour: 0, minute: 0 } : null;
  }
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  return dateToParts(new Date(ms));
}

export function localPartsToIso(parts: LocalDateTimeParts): string {
  return new Date(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, 0, 0).toISOString();
}

/** `'YYYY/MM/DD HH:mm'` in local time, or `emptyLabel ?? '未设置'`. */
export function formatFrostedDateTimeLabel(iso: string | null | undefined, emptyLabel?: string): string {
  const parts = parseIsoToLocalParts(iso);
  if (!parts) return emptyLabel ?? '未设置';
  return `${pad4(parts.year)}/${pad2(parts.month)}/${pad2(parts.day)} ${pad2(parts.hour)}:${pad2(parts.minute)}`;
}

/** `'2026年12月'` month heading. */
export function formatCalendarMonthLabel(year: number, month: number): string {
  return `${year}年${month}月`;
}

/** Moves a `{ year, month }` (1-based month) by `delta` months across year boundaries. */
export function shiftCalendarMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const zeroBased = year * 12 + (month - 1) + Math.trunc(Number.isFinite(delta) ? delta : 0);
  return { year: Math.floor(zeroBased / 12), month: (((zeroBased % 12) + 12) % 12) + 1 };
}

/**
 * Seed parts used when the picker has no value yet:
 * the current value if valid, otherwise the fallback anchor, otherwise `now`
 * rounded up to the next 30-minute slot.
 */
export function resolveSeedParts(
  currentIso: string | null | undefined,
  fallbackAnchorIso?: string | null,
  now?: Date,
): LocalDateTimeParts {
  return parseIsoToLocalParts(currentIso)
    ?? parseIsoToLocalParts(fallbackAnchorIso)
    ?? roundUpToNextThirtyMinSlot(now ?? new Date());
}

/**
 * Shifts the calendar date by `deltaDays` while preserving local `HH:mm`
 * across DST, month and year boundaries. An empty/invalid `currentIso` is
 * seeded from `fallbackAnchorIso` (as-is) or `now` rounded up to the next
 * 30-minute slot, then shifted.
 */
export function shiftIsoByDays(
  currentIso: string | null | undefined,
  deltaDays: number,
  fallbackAnchorIso?: string | null,
  now?: Date,
): string {
  const parts = resolveSeedParts(currentIso, fallbackAnchorIso, now);
  const delta = Number.isFinite(deltaDays) ? Math.trunc(deltaDays) : 0;
  return new Date(parts.year, parts.month - 1, parts.day + delta, parts.hour, parts.minute, 0, 0).toISOString();
}

/**
 * Selects `dateKey` while keeping the current local time. Without a current
 * value the time comes from the anchor (snapped to a 30-minute slot) or from
 * `now` rounded up to the next slot. Returns `null` for an invalid key.
 */
export function selectDateKeyPreservingTime(
  currentIso: string | null | undefined,
  dateKey: string,
  fallbackAnchorIso?: string | null,
  now?: Date,
): string | null {
  const key = parseDateKey(dateKey);
  if (!key) return null;
  const current = parseIsoToLocalParts(currentIso);
  let time: { hour: number; minute: number };
  if (current) {
    time = current;
  } else {
    const anchor = parseIsoToLocalParts(fallbackAnchorIso);
    time = anchor ? snapToThirtyMinSlot(anchor.hour, anchor.minute) : roundUpToNextThirtyMinSlot(now ?? new Date());
  }
  return localPartsToIso({ ...key, hour: time.hour, minute: time.minute });
}

/**
 * Applies a time slot to the current date. Without a current value the date
 * comes from the anchor, or the local date of `now`.
 */
export function selectTimeSlotPreservingDate(
  currentIso: string | null | undefined,
  hour: number,
  minute: number,
  fallbackAnchorIso?: string | null,
  now?: Date,
): string {
  const date = parseIsoToLocalParts(currentIso)
    ?? parseIsoToLocalParts(fallbackAnchorIso)
    ?? dateToParts(now && Number.isFinite(now.getTime()) ? now : new Date());
  return localPartsToIso({
    year: date.year,
    month: date.month,
    day: date.day,
    hour: clampInt(hour, 0, 23),
    minute: clampInt(minute, 0, 59),
  });
}

// ---------------------------------------------------------------------------
// Event day highlighting
// ---------------------------------------------------------------------------

export type EventDayHighlight = 'none' | 'single' | 'start' | 'end' | 'in_range';

export type EventDayBounds =
  | { readonly kind: 'none' }
  | { readonly kind: 'single'; readonly dateKey: string }
  | { readonly kind: 'range'; readonly startKey: string; readonly endKey: string };

/**
 * Normalizes event bounds: only one bound or `start === end` collapses to a
 * single day; inverted bounds are swapped defensively.
 */
export function resolveEventDayBounds(
  eventStartDate: string | null | undefined,
  eventEndDate: string | null | undefined,
): EventDayBounds {
  const startKey = toLocalDateKey(eventStartDate);
  const endKey = toLocalDateKey(eventEndDate);
  if (!startKey && !endKey) return { kind: 'none' };
  if (!startKey || !endKey) return { kind: 'single', dateKey: (startKey ?? endKey) as string };
  if (startKey === endKey) return { kind: 'single', dateKey: startKey };
  return startKey < endKey
    ? { kind: 'range', startKey, endKey }
    : { kind: 'range', startKey: endKey, endKey: startKey };
}

export function getEventDayHighlight(
  dateKey: string,
  eventStartDate: string | null | undefined,
  eventEndDate: string | null | undefined,
): EventDayHighlight {
  const key = toLocalDateKey(dateKey);
  if (!key) return 'none';
  const bounds = resolveEventDayBounds(eventStartDate, eventEndDate);
  if (bounds.kind === 'none') return 'none';
  if (bounds.kind === 'single') return key === bounds.dateKey ? 'single' : 'none';
  if (key === bounds.startKey) return 'start';
  if (key === bounds.endKey) return 'end';
  if (key > bounds.startKey && key < bounds.endKey) return 'in_range';
  return 'none';
}

// ---------------------------------------------------------------------------
// Calendar month grid
// ---------------------------------------------------------------------------

export type CalendarDayCell = {
  readonly dateKey: string;
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly inCurrentMonth: boolean;
  readonly isToday: boolean;
};

/** Monday-first weekday headings. */
export const CALENDAR_WEEKDAY_LABELS: readonly string[] = Object.freeze(['一', '二', '三', '四', '五', '六', '日']);
export const CALENDAR_WEEKDAY_LABELS_JA: readonly string[] = Object.freeze(['月', '火', '水', '木', '金', '土', '日']);
export const CALENDAR_WEEKDAY_LABELS_EN: readonly string[] = Object.freeze(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);

export function getCalendarWeekdayLabels(locale: 'zh-CN' | 'ja' | 'en' = 'zh-CN'): readonly string[] {
  if (locale === 'ja') return CALENDAR_WEEKDAY_LABELS_JA;
  if (locale === 'en') return CALENDAR_WEEKDAY_LABELS_EN;
  return CALENDAR_WEEKDAY_LABELS;
}

/**
 * 42 cells (6 rows × 7 columns), Monday-first. `month` is 1-based; values
 * outside `1..12` are normalized across years.
 */
export function buildCalendarMonthGrid(year: number, month: number, today?: Date): CalendarDayCell[] {
  const normalized = shiftCalendarMonth(year, month, 0);
  const first = new Date(normalized.year, normalized.month - 1, 1, 12, 0, 0, 0);
  const leading = (first.getDay() + 6) % 7;
  const todayKey = toLocalDateKey(today ?? new Date());
  const cells: CalendarDayCell[] = [];
  for (let index = 0; index < 42; index += 1) {
    const date = new Date(normalized.year, normalized.month - 1, 1 - leading + index, 12, 0, 0, 0);
    const cellYear = date.getFullYear();
    const cellMonth = date.getMonth() + 1;
    const cellDay = date.getDate();
    const dateKey = partsToDateKey({ year: cellYear, month: cellMonth, day: cellDay });
    cells.push({
      dateKey,
      year: cellYear,
      month: cellMonth,
      day: cellDay,
      inCurrentMonth: cellYear === normalized.year && cellMonth === normalized.month,
      isToday: dateKey === todayKey,
    });
  }
  return cells;
}

/**
 * Month the calendar should open on: the value, then the anchor, then the
 * event start/end, then today.
 */
export function resolveInitialViewMonth(
  value: string | null | undefined,
  defaultAnchorIso?: string | null,
  eventStartDate?: string | null,
  eventEndDate?: string | null,
  today?: Date,
): { year: number; month: number } {
  const parts = parseIsoToLocalParts(value)
    ?? parseIsoToLocalParts(defaultAnchorIso)
    ?? parseIsoToLocalParts(eventStartDate)
    ?? parseIsoToLocalParts(eventEndDate)
    ?? dateToParts(today ?? new Date());
  return { year: parts.year, month: parts.month };
}

// ---------------------------------------------------------------------------
// Child link expiry (dual tab) state machine
// ---------------------------------------------------------------------------

export type ChildLinkExpiryValue =
  | { mode: 'follow_mother'; offsetDays: number }
  | { mode: 'custom'; days: number; exactAt: string | null };

export const DEFAULT_CHILD_LINK_EXPIRY: ChildLinkExpiryValue = Object.freeze({ mode: 'follow_mother', offsetDays: 0 });

export const FOLLOW_MOTHER_OFFSET_MIN = -365;
export const FOLLOW_MOTHER_OFFSET_MAX = 365;
export const CUSTOM_EXPIRY_DAYS_MIN = 0;
export const CUSTOM_EXPIRY_DAYS_MAX = 365;

/** Finite integer in `-365..365`; `0` for `NaN` / non-finite. */
export function clampFollowMotherOffset(days: number): number {
  return clampInt(days, FOLLOW_MOTHER_OFFSET_MIN, FOLLOW_MOTHER_OFFSET_MAX);
}

/** Finite integer in `0..365` (`0` = 长期有效); `0` for `NaN` / non-finite / negative. */
export function clampCustomExpiryDays(days: number): number {
  return clampInt(days, CUSTOM_EXPIRY_DAYS_MIN, CUSTOM_EXPIRY_DAYS_MAX);
}

export function activateFollowMotherTab(current: ChildLinkExpiryValue, rememberedOffset?: number): ChildLinkExpiryValue {
  return {
    mode: 'follow_mother',
    offsetDays: current.mode === 'follow_mother'
      ? clampFollowMotherOffset(current.offsetDays)
      : clampFollowMotherOffset(rememberedOffset ?? 0),
  };
}

export function setFollowMotherOffset(_current: ChildLinkExpiryValue, offsetDays: number): ChildLinkExpiryValue {
  return { mode: 'follow_mother', offsetDays: clampFollowMotherOffset(offsetDays) };
}

/**
 * Tab 2 click:
 * - from `follow_mother`: switch to custom days (remembered, default 0), no exact datetime;
 * - custom with an exact datetime: drop it and restore the days input (`resetToDays: true`);
 * - custom days only: unchanged (the UI toggles the popover).
 */
export function clickCustomExpiryTab(
  current: ChildLinkExpiryValue,
  rememberedDays?: number,
): { next: ChildLinkExpiryValue; resetToDays: boolean } {
  if (current.mode !== 'custom') {
    return { next: { mode: 'custom', days: clampCustomExpiryDays(rememberedDays ?? 0), exactAt: null }, resetToDays: false };
  }
  if (current.exactAt !== null) {
    return { next: { mode: 'custom', days: clampCustomExpiryDays(current.days), exactAt: null }, resetToDays: true };
  }
  return { next: current, resetToDays: false };
}

/** Ignored (returns `current`) while an exact datetime is selected. */
export function setCustomExpiryDays(current: ChildLinkExpiryValue, days: number): ChildLinkExpiryValue {
  if (current.mode === 'custom' && current.exactAt !== null) return current;
  return { mode: 'custom', days: clampCustomExpiryDays(days), exactAt: null };
}

export function selectCustomExactDateTime(current: ChildLinkExpiryValue, exactAtIso: string): ChildLinkExpiryValue {
  return {
    mode: 'custom',
    days: current.mode === 'custom' ? clampCustomExpiryDays(current.days) : 0,
    exactAt: exactAtIso,
  };
}

export function getFollowMotherTabLabel(value: ChildLinkExpiryValue, locale: 'zh-CN' | 'ja' | 'en' = 'zh-CN'): string {
  if (value.mode === 'follow_mother') {
    const offset = clampFollowMotherOffset(value.offsetDays);
    if (locale === 'ja') {
      if (offset < 0) return `親リンクの ${Math.abs(offset)}日前`;
      if (offset > 0) return `親リンクの ${offset}日後`;
      return '親リンクに連動';
    }
    if (locale === 'en') {
      if (offset < 0) return `${Math.abs(offset)}d before parent`;
      if (offset > 0) return `${offset}d after parent`;
      return 'Follow parent link';
    }
    if (offset < 0) return `母链接前 ${Math.abs(offset)} 天`;
    if (offset > 0) return `母链接后 ${offset} 天`;
  }
  return locale === 'ja' ? '親リンクに連動' : locale === 'en' ? 'Follow parent link' : '跟随母链接';
}

export function getCustomExpiryTabLabel(value: ChildLinkExpiryValue, locale: 'zh-CN' | 'ja' | 'en' = 'zh-CN'): string {
  if (value.mode !== 'custom') return locale === 'ja' ? '日時を指定' : locale === 'en' ? 'Custom date/time' : '自定日期时间';
  if (value.exactAt) return formatFrostedDateTimeLabel(value.exactAt);
  const days = clampCustomExpiryDays(value.days);
  if (locale === 'ja') return days > 0 ? `発行後 ${days}日間` : '指定（無期限）';
  if (locale === 'en') return days > 0 ? `${days}d after claim` : 'Custom (no expiry)';
  return days > 0 ? `领取后 ${days} 天` : '自定（长期有效）';
}

/** Direction hint for the follow-mother stepper. */
export function describeFollowMotherOffset(offsetDays: number, locale: 'zh-CN' | 'ja' | 'en' = 'zh-CN'): string {
  const offset = clampFollowMotherOffset(offsetDays);
  if (locale === 'ja') {
    if (offset < 0) return `${Math.abs(offset)}日前`;
    if (offset > 0) return `${offset}日後`;
    return '親リンクと同時';
  }
  if (locale === 'en') {
    if (offset < 0) return `${Math.abs(offset)}d earlier`;
    if (offset > 0) return `${offset}d later`;
    return 'Same as parent';
  }
  if (offset < 0) return `提前 ${Math.abs(offset)} 天`;
  if (offset > 0) return `延后 ${offset} 天`;
  return '与母链接同步';
}

export type EffectiveChildExpiryResolution = {
  expiresAt: string | null;
  isLongTerm: boolean;
  degradedBecauseMotherLongTerm: boolean;
};

export function resolveEffectiveChildExpiry(
  value: ChildLinkExpiryValue,
  motherExpiresAt: string | null | undefined,
  nowMs?: number,
): EffectiveChildExpiryResolution {
  if (value.mode === 'follow_mother') {
    const offset = clampFollowMotherOffset(value.offsetDays);
    const motherMs = isValidIsoDateTime(motherExpiresAt) ? Date.parse(motherExpiresAt) : Number.NaN;
    if (!Number.isFinite(motherMs)) {
      return { expiresAt: null, isLongTerm: true, degradedBecauseMotherLongTerm: offset !== 0 };
    }
    return { expiresAt: new Date(motherMs + offset * DAY_MS).toISOString(), isLongTerm: false, degradedBecauseMotherLongTerm: false };
  }
  if (value.exactAt) {
    return { expiresAt: value.exactAt, isLongTerm: false, degradedBecauseMotherLongTerm: false };
  }
  const days = clampCustomExpiryDays(value.days);
  if (days > 0) {
    const base = nowMs !== undefined && Number.isFinite(nowMs) ? nowMs : Date.now();
    return { expiresAt: new Date(base + days * DAY_MS).toISOString(), isLongTerm: false, degradedBecauseMotherLongTerm: false };
  }
  return { expiresAt: null, isLongTerm: true, degradedBecauseMotherLongTerm: false };
}

// ---------------------------------------------------------------------------
// DB field mapping
// ---------------------------------------------------------------------------

export type ChildExpiryDbMode = 'follow_mother' | 'inherit' | 'until_event_end' | 'days' | 'never' | 'custom';

export type ChildExpiryDbFields = {
  childExpiryMode: 'follow_mother' | 'custom';
  childExpiryOffsetDays: number;
  childExpiryDays: number | null;
  childExpiryExactAt: string | null;
};

export type ChildExpiryDbInput = {
  childExpiryMode?: string | null;
  childExpiryOffsetDays?: number | null;
  childExpiryDays?: number | null;
  childExpiryExactAt?: string | null;
};

/**
 * Guarantees: `childExpiryDays` and `childExpiryExactAt` are never both
 * non-null; `childExpiryDays` is `1..365` or `null`; `childExpiryOffsetDays`
 * is `0` in custom mode.
 */
export function toChildExpiryDbFields(value: ChildLinkExpiryValue): ChildExpiryDbFields {
  if (value.mode === 'follow_mother') {
    return {
      childExpiryMode: 'follow_mother',
      childExpiryOffsetDays: clampFollowMotherOffset(value.offsetDays),
      childExpiryDays: null,
      childExpiryExactAt: null,
    };
  }
  if (value.exactAt) {
    return { childExpiryMode: 'custom', childExpiryOffsetDays: 0, childExpiryDays: null, childExpiryExactAt: value.exactAt };
  }
  const days = clampCustomExpiryDays(value.days);
  return { childExpiryMode: 'custom', childExpiryOffsetDays: 0, childExpiryDays: days > 0 ? days : null, childExpiryExactAt: null };
}

export function fromChildExpiryDbFields(input: ChildExpiryDbInput | null | undefined): ChildLinkExpiryValue {
  if (!input) return { ...DEFAULT_CHILD_LINK_EXPIRY };
  const mode = typeof input.childExpiryMode === 'string' ? input.childExpiryMode.trim() : '';
  const exactAt = isValidIsoDateTime(input.childExpiryExactAt) ? input.childExpiryExactAt : null;
  switch (mode as ChildExpiryDbMode) {
    case 'follow_mother':
    case 'inherit':
      return { mode: 'follow_mother', offsetDays: clampFollowMotherOffset(input.childExpiryOffsetDays ?? 0) };
    case 'until_event_end':
      return exactAt ? { mode: 'custom', days: 0, exactAt } : { mode: 'follow_mother', offsetDays: 0 };
    case 'days':
      return { mode: 'custom', days: clampCustomExpiryDays(input.childExpiryDays ?? 0), exactAt: null };
    case 'never':
      return { mode: 'custom', days: 0, exactAt: null };
    case 'custom':
      return exactAt
        ? { mode: 'custom', days: 0, exactAt }
        : { mode: 'custom', days: clampCustomExpiryDays(input.childExpiryDays ?? 0), exactAt: null };
    default:
      return { ...DEFAULT_CHILD_LINK_EXPIRY };
  }
}
