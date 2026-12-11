import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import {
  FIELD_MESSAGE_TIME_ZONE,
  formatFieldMessageTime,
  jstCalendarDayKey,
  msUntilNextJstMidnight,
} from '../src/lib/field-message-time.ts';

const repoRoot = resolve(import.meta.dirname, '..');

function readSource(relativePath: string): string {
  return readFileSync(resolve(repoRoot, relativePath), 'utf8');
}

test('formatFieldMessageTime formats same JST calendar day as zero-padded 24-hour HH:mm', () => {
  assert.equal(FIELD_MESSAGE_TIME_ZONE, 'Asia/Tokyo');

  const middayJst = new Date('2026-12-10T03:00:00Z'); // 2026-12-10 12:00 JST
  assert.equal(formatFieldMessageTime('2026-12-10T00:05:00Z', middayJst), '09:05');
  assert.equal(formatFieldMessageTime('2026-12-10T14:59:00Z', middayJst), '23:59');

  // UTC dates differ (Dec 10 vs Dec 11 UTC), but both are 2026-12-11 in JST.
  const dec11MorningJst = new Date('2026-12-11T01:00:00Z'); // 2026-12-11 10:00 JST
  assert.equal(formatFieldMessageTime('2026-12-10T15:00:00Z', dec11MorningJst), '00:00');
  assert.equal(formatFieldMessageTime('2026-12-10T15:05:00Z', new Date('2026-12-10T23:59:00Z')), '00:05');

  // Explicit non-UTC offset parses to the same instant in JST.
  assert.equal(formatFieldMessageTime('2026-12-10T05:05:00-05:00', middayJst), '19:05');

  // Supports Date objects and epoch millisecond numbers as well as ISO strings.
  assert.equal(formatFieldMessageTime(new Date('2026-12-10T00:05:00Z'), middayJst), '09:05');
  assert.equal(formatFieldMessageTime(Date.parse('2026-12-10T00:05:00Z'), middayJst.getTime()), '09:05');
});

test('formatFieldMessageTime formats cross-day same JST year as zero-padded MM/DD HH:mm', () => {
  // Critical UTC/JST midnight boundary: both are 2026-12-10 in UTC, but 23:59 Dec 10 vs 00:00 Dec 11 in JST.
  assert.equal(
    formatFieldMessageTime('2026-12-10T14:59:00Z', new Date('2026-12-10T15:00:00Z')),
    '12/10 23:59',
  );

  const dec10Jst = new Date('2026-12-10T03:00:00Z'); // 2026-12-10 12:00 JST
  assert.equal(formatFieldMessageTime('2026-12-09T09:30:00Z', dec10Jst), '12/09 18:30');
  // Single-digit month, day, hour, and minute must all be zero-padded.
  assert.equal(formatFieldMessageTime('2026-01-04T20:07:00Z', dec10Jst), '01/05 05:07');
  // Future day within the same JST year (e.g. slight clock skew).
  assert.equal(formatFieldMessageTime('2026-12-11T00:15:00Z', dec10Jst), '12/11 09:15');
  // UTC is Dec 31 of previous year, but JST is already Jan 1 of the same JST year.
  assert.equal(
    formatFieldMessageTime('2025-12-31T15:00:00Z', new Date('2026-01-02T00:00:00Z')),
    '01/01 00:00',
  );
});

test('formatFieldMessageTime formats cross-year JST timestamps as zero-padded YYYY/MM/DD HH:mm', () => {
  // New Year Eve UTC->JST crossover: both are 2025-12-31 UTC, but 2025-12-31 23:59 vs 2026-01-01 00:00 in JST.
  assert.equal(
    formatFieldMessageTime('2025-12-31T14:59:00Z', new Date('2025-12-31T15:00:00Z')),
    '2025/12/31 23:59',
  );
  assert.equal(
    formatFieldMessageTime('2025-12-31T14:55:00Z', new Date('2026-01-01T01:00:00Z')),
    '2025/12/31 23:55',
  );
  // Both past 15:00Z on Dec 31 UTC => same 2026-01-01 JST calendar day.
  assert.equal(
    formatFieldMessageTime('2025-12-31T15:00:00Z', new Date('2025-12-31T16:30:00Z')),
    '00:00',
  );
  // Future JST year also shows YYYY/MM/DD HH:mm.
  assert.equal(
    formatFieldMessageTime('2027-01-01T00:05:00+09:00', new Date('2026-12-31T23:55:00+09:00')),
    '2027/01/01 00:05',
  );
});

test('formatFieldMessageTime handles invalid and empty inputs safely without throwing', () => {
  const now = new Date('2026-12-10T03:00:00Z');
  for (const invalid of ['', '   ', 'not-a-date', '2026-13-45T99:99:99Z', null, undefined, Number.NaN, Number.POSITIVE_INFINITY, new Date('invalid')]) {
    assert.equal(formatFieldMessageTime(invalid, now), '');
  }

  // Invalid `now` falls back safely without throwing and still formats a valid timestamp.
  const formattedWithInvalidNow = formatFieldMessageTime('2025-12-31T14:55:00Z', new Date('invalid'));
  assert.match(formattedWithInvalidNow, /^(?:\d{4}\/\d{2}\/\d{2} |\d{2}\/\d{2} )?\d{2}:\d{2}$/);
});

test('JST message dates reject impossible calendar days and parse offsetless ISO consistently', t => {
  const now = '2028-03-01T01:00:00Z';
  for (const value of ['2026-02-29T15:00:00Z', '2028-02-30', '2028-04-31T12:30:00+09:00', '0']) {
    assert.equal(formatFieldMessageTime(value, now), '', value);
  }
  const previous = process.env.TZ;
  t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; });
  for (const zone of ['UTC', 'America/New_York', 'Asia/Tokyo']) {
    process.env.TZ = zone;
    assert.equal(formatFieldMessageTime('2028-02-29T15:05:00', now), '00:05');
  }
});

test('jstCalendarDayKey and msUntilNextJstMidnight track JST midnight boundaries accurately', () => {
  assert.equal(jstCalendarDayKey('2026-12-10T14:59:59.999Z'), '2026-12-10');
  assert.equal(jstCalendarDayKey('2026-12-10T15:00:00.000Z'), '2026-12-11');
  assert.equal(jstCalendarDayKey('2025-12-31T14:59:59.999Z'), '2025-12-31');
  assert.equal(jstCalendarDayKey('2025-12-31T15:00:00.000Z'), '2026-01-01');
  assert.equal(jstCalendarDayKey('invalid'), '');

  assert.equal(msUntilNextJstMidnight(Date.parse('2026-12-10T14:59:59.999Z')), 1);
  assert.equal(msUntilNextJstMidnight(Date.parse('2026-12-10T15:00:00.000Z')), 86_400_000);
  assert.equal(msUntilNextJstMidnight(Date.parse('2026-12-10T14:30:00.000Z')), 30 * 60 * 1000);
});

test('field-message-time utility stays timezone-independent (no local Date getters)', () => {
  const utilitySource = readSource('src/lib/field-message-time.ts');
  assert.doesNotMatch(utilitySource, /\.get(?:FullYear|Month|Date|Day|Hours|Minutes|Seconds)\s*\(/);
});

test('FieldChat, FieldTaskComments, and FieldMessageBubble wire timestamps through formatFieldMessageTime', () => {
  const fieldChat = readSource('src/components/FieldChat.tsx');
  assert.match(fieldChat, /from '\.\.\/lib\/field-message-time\.ts'/);
  assert.match(fieldChat, /formatFieldMessageTime\s*\(\s*message\.createdAt\b/);
  assert.match(fieldChat, /formatFieldMessageTime\s*\(\s*previousMessage\.createdAt\b/);
  assert.match(fieldChat, /useFieldMessageJstNow\s*\(/);
  assert.doesNotMatch(fieldChat, /const clock = new Intl\.DateTimeFormat/);

  const fieldTaskComments = readSource('src/components/FieldTaskComments.tsx');
  assert.match(fieldTaskComments, /from '\.\.\/lib\/field-message-time\.ts'/);
  assert.match(fieldTaskComments, /formatFieldMessageTime\s*\(\s*comment\.createdAt\b/);
  assert.match(fieldTaskComments, /formatFieldMessageTime\s*\(\s*comment\.editedAt\b/);
  assert.match(fieldTaskComments, /useFieldMessageJstNow\s*\(/);
  assert.doesNotMatch(fieldTaskComments, /const clock = new Intl\.DateTimeFormat/);

  const fieldMessageBubble = readSource('src/components/FieldMessageBubble.tsx');
  assert.match(fieldMessageBubble, /from '\.\.\/lib\/field-message-time\.ts'/);
  assert.match(fieldMessageBubble, /formatFieldMessageTime\s*\(\s*dateTime\s*\)/);
  assert.match(fieldMessageBubble, /export function useFieldMessageJstNow/);
});

test('FieldSettingsExtraSubpages includes the lag-reminder long-press hint in DeferralSubpage', () => {
  const settingsSubpages = readSource('src/components/FieldSettingsExtraSubpages.tsx');
  const deferralStart = settingsSubpages.indexOf('export function DeferralSubpage');
  assert.ok(deferralStart >= 0, 'DeferralSubpage must exist');
  const nextExport = settingsSubpages.indexOf('export function ', deferralStart + 1);
  const deferralBlock = settingsSubpages.slice(deferralStart, nextExport >= 0 ? nextExport : undefined);

  assert.match(deferralBlock, /title="滞后提醒"/);
  assert.match(
    deferralBlock,
    /<p className="field-settings-hint">[^<]*也可在跑摊界面长按底部「待办」按钮直接查看滞后任务[^<]*<\/p>/,
  );
});
