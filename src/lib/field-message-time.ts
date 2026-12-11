/** Japan Standard Time (Asia/Tokyo) is fixed at UTC+09:00 without DST. */
export const FIELD_MESSAGE_TIME_ZONE = 'Asia/Tokyo';

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export type FieldMessageTimestamp = string | number | Date | null | undefined;

export type JstDateTimeParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
};

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0');
}

function parseTimestampMs(value: FieldMessageTimestamp): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return Number.isFinite(value) ? value : Number.NaN;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(trimmed);
    if (!iso) return Number.NaN;
    const [, y, m, d, time, zone] = iso;
    const year = Number(y), month = Number(m), day = Number(d);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const monthLength = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
    if (!monthLength || day < 1 || day > monthLength) return Number.NaN;
    // Database timestamps include an offset. Interpret offsetless ISO inputs consistently as UTC.
    return Date.parse(`${y}-${m}-${d}T${time ?? '00:00'}${zone ?? 'Z'}`);
  }
  return Number.NaN;
}

export function getJstDateTimeParts(value: FieldMessageTimestamp): JstDateTimeParts | null {
  const ms = parseTimestampMs(value);
  if (!Number.isFinite(ms)) return null;
  const jst = new Date(ms + JST_OFFSET_MS);
  if (Number.isNaN(jst.getTime())) return null;
  return {
    year: jst.getUTCFullYear(),
    month: jst.getUTCMonth() + 1,
    day: jst.getUTCDate(),
    hour: jst.getUTCHours(),
    minute: jst.getUTCMinutes(),
  };
}

/**
 * Formats a field chat or task comment timestamp strictly in Japan Standard Time (Asia/Tokyo, UTC+9),
 * independent of the host browser or Node timezone:
 * - Same JST calendar day as `now`: `HH:mm`
 * - Different JST calendar day, same JST year: `MM/DD HH:mm`
 * - Different JST year: `YYYY/MM/DD HH:mm`
 * Returns an empty string for invalid or empty timestamps without throwing.
 */
export function formatFieldMessageTime(
  timestamp: FieldMessageTimestamp,
  now: FieldMessageTimestamp = new Date(),
): string {
  const target = getJstDateTimeParts(timestamp);
  if (!target) return '';

  const reference = getJstDateTimeParts(now) ?? getJstDateTimeParts(Date.now());
  const time = `${pad(target.hour)}:${pad(target.minute)}`;
  if (!reference || target.year !== reference.year) {
    return `${pad(target.year, 4)}/${pad(target.month)}/${pad(target.day)} ${time}`;
  }
  if (target.month !== reference.month || target.day !== reference.day) {
    return `${pad(target.month)}/${pad(target.day)} ${time}`;
  }
  return time;
}

/** Returns the JST calendar day key (`YYYY-MM-DD`), or empty string for invalid input. */
export function jstCalendarDayKey(value: FieldMessageTimestamp = new Date()): string {
  const parts = getJstDateTimeParts(value);
  if (!parts) return '';
  return `${pad(parts.year, 4)}-${pad(parts.month)}-${pad(parts.day)}`;
}

/** Milliseconds remaining until the next 00:00:00.000 in Japan Standard Time (Asia/Tokyo). */
export function msUntilNextJstMidnight(now: Date | number = Date.now()): number {
  const ms = now instanceof Date ? now.getTime() : now;
  const safeMs = Number.isFinite(ms) ? ms : Date.now();
  const jstMs = safeMs + JST_OFFSET_MS;
  const msIntoDay = ((jstMs % MS_PER_DAY) + MS_PER_DAY) % MS_PER_DAY;
  return MS_PER_DAY - msIntoDay;
}
