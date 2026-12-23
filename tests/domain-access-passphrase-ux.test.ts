import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeAccessPassphrase } from '../src/lib/access-passphrases.ts';
import {
  buildPassphraseInviteText,
  DEFAULT_SITE_URL,
  generateReadablePassphrase,
  inspectEventDayCodeInput,
  inspectPassphraseInput,
  isJoinDraftDirty,
  READABLE_PASSPHRASE_WORDS,
  resolveDefaultJoinDisplayName,
  resolveInviteSiteUrl,
} from '../src/lib/access-passphrase-ux.ts';

test('resolveDefaultJoinDisplayName normalizes, sanitizes controls, ignores loading placeholder and caps at 80 code points', () => {
  assert.equal(resolveDefaultJoinDisplayName('  ｱｵｲ  '), 'アオイ');
  assert.equal(resolveDefaultJoinDisplayName('正在确认…'), '');
  assert.equal(resolveDefaultJoinDisplayName('   '), '');
  assert.equal(resolveDefaultJoinDisplayName(null), '');
  assert.equal(resolveDefaultJoinDisplayName(undefined), '');
  assert.equal(resolveDefaultJoinDisplayName('Alice\n\u0007Bob'), 'AliceBob');

  const eightyFiveEmoji = '🌟'.repeat(85);
  const capped = resolveDefaultJoinDisplayName(eightyFiveEmoji);
  assert.equal([...capped].length, 80);
  assert.equal(capped, '🌟'.repeat(80));
});

test('inspectPassphraseInput mirrors normalizeAccessPassphrase across edge cases', () => {
  assert.deepEqual(inspectPassphraseInput('   '), { normalized: '', chars: 0, bytes: 0, status: 'empty' });
  assert.equal(inspectPassphraseInput('abcde').status, 'too_short');
  assert.equal(inspectPassphraseInput('東a').status, 'too_short');
  assert.equal(inspectPassphraseInput('東京').status, 'valid');
  assert.equal(inspectPassphraseInput('東京').bytes, 6);
  assert.equal(inspectPassphraseInput('  Ｔｏｋｙｏ－２０２６  ').normalized, 'Tokyo-2026');
  assert.equal(inspectPassphraseInput('  Ｔｏｋｙｏ－２０２６  ').status, 'valid');
  assert.equal(inspectPassphraseInput('x'.repeat(65)).status, 'too_long_chars');
  assert.equal(inspectPassphraseInput('😀'.repeat(33)).status, 'too_long_bytes');
  assert.equal(inspectPassphraseInput('abcdef\nghijkl').status, 'invalid_control');

  const samples = [
    'abcdef',
    '東京',
    '😀ab',
    'ＡＢＣＤＥＦ',
    'abcde',
    '東a',
    'x'.repeat(65),
    '😀'.repeat(33),
    'abc\u0080defg',
    '   ',
  ];
  for (const sample of samples) {
    const inspected = inspectPassphraseInput(sample);
    let normalizedOk = true;
    try {
      normalizeAccessPassphrase(sample);
    } catch {
      normalizedOk = false;
    }
    assert.equal(inspected.status === 'valid', normalizedOk, `Parity mismatch for ${JSON.stringify(sample)}`);
  }
});

test('inspectEventDayCodeInput validates 32-char hex day passphrases with trim and lowercase normalization', () => {
  const validHex = '0123456789abcdef0123456789ABCDEF';
  assert.equal(inspectEventDayCodeInput('   ').status, 'empty');
  assert.equal(inspectEventDayCodeInput('0123abcd').status, 'incomplete');
  assert.equal(inspectEventDayCodeInput('0123abcd').length, 8);
  assert.equal(inspectEventDayCodeInput('not-a-hex-code').status, 'invalid_chars');
  assert.equal(inspectEventDayCodeInput(`${validHex}0`).status, 'too_long');

  const valid = inspectEventDayCodeInput(`  ${validHex}  `);
  assert.equal(valid.status, 'valid');
  assert.equal(valid.length, 32);
  assert.equal(valid.normalized, validHex.toLowerCase());
});

test('generateReadablePassphrase always produces distinct-word, NFKC-stable, server-valid passphrases', () => {
  // Deterministic check: even when RNG always picks 0, the second word shifts to avoid duplicates
  const deterministic = generateReadablePassphrase(() => 0);
  assert.equal(deterministic, `${READABLE_PASSPHRASE_WORDS[0]}-${READABLE_PASSPHRASE_WORDS[1]}-1000`);
  assert.equal(normalizeAccessPassphrase(deterministic), deterministic);

  const generated = new Set<string>();
  for (let i = 0; i < 200; i += 1) {
    const phrase = generateReadablePassphrase();
    const parts = phrase.split('-');
    assert.equal(parts.length, 3);
    assert.notEqual(parts[0], parts[1], 'Generated passphrase words should be distinct');
    assert.match(parts[2] ?? '', /^[1-9][0-9]{3}$/);
    assert.equal(normalizeAccessPassphrase(phrase), phrase);
    const inspection = inspectPassphraseInput(phrase);
    assert.equal(inspection.status, 'valid');
    assert.ok(inspection.bytes >= 6 && inspection.bytes <= 128);
    generated.add(phrase);
  }
  assert.ok(generated.size > 180, 'Random passphrases should have high diversity');
});

test('resolveInviteSiteUrl normalizes origins and falls back safely for invalid URLs', () => {
  assert.equal(DEFAULT_SITE_URL, 'https://skby.app/');
  assert.equal(resolveInviteSiteUrl(undefined), DEFAULT_SITE_URL);
  assert.equal(resolveInviteSiteUrl(''), DEFAULT_SITE_URL);
  assert.equal(resolveInviteSiteUrl('javascript:alert(1)'), DEFAULT_SITE_URL);
  assert.equal(resolveInviteSiteUrl('not a url'), DEFAULT_SITE_URL);
  assert.equal(resolveInviteSiteUrl('https://skby.app'), 'https://skby.app/');
  assert.equal(resolveInviteSiteUrl('https://s.bbeday.cc'), 'https://s.bbeday.cc/');
  assert.equal(resolveInviteSiteUrl('https://preview.example.workers.dev/?foo=1#team'), 'https://preview.example.workers.dev/');
  assert.equal(resolveInviteSiteUrl('http://localhost:5173/app#home'), 'http://localhost:5173/app');
});

test('buildPassphraseInviteText assembles complete, single-line-sanitized invitations for team, event, and day scopes', () => {
  const teamInvite = buildPassphraseInviteText({
    scope: 'team',
    passphrase: 'maple-harbor-4829',
    targetName: 'C108 跑摊组\n第一队',
    joinRoleLabel: '成员',
    siteUrl: 'https://s.bbeday.cc/#home',
  });
  assert.match(teamInvite, /【ソクバイ · 即売会オーダーメイド】团队加入邀请/);
  assert.match(teamInvite, /团队：C108 跑摊组 第一队/);
  assert.match(teamInvite, /加入角色：成员/);
  assert.match(teamInvite, /入口网址：https:\/\/s\.bbeday\.cc\//);
  assert.match(teamInvite, /选择「团队」/);
  assert.match(teamInvite, /合言葉：maple-harbor-4829/);

  const multiSpaceInvite = buildPassphraseInviteText({
    scope: 'team',
    passphrase: '  maple  harbor  4829  ',
    targetName: '空格测试团队',
  });
  assert.match(multiSpaceInvite, /合言葉：maple {2}harbor {2}4829$/m);

  const eventInvite = buildPassphraseInviteText({
    scope: 'event',
    passphrase: 'sora-kaze-7312',
    targetName: 'M3 秋 2026',
    joinRoleLabel: '管理者',
    dayLabel: '第 1 天 · 2026-10-25',
    siteUrl: 'https://preview.sokubuy.workers.dev',
  });
  assert.match(eventInvite, /整场活动加入邀请/);
  assert.match(eventInvite, /活动：M3 秋 2026/);
  assert.match(eventInvite, /加入角色：管理者/);
  assert.doesNotMatch(eventInvite, /日期：/);
  assert.match(eventInvite, /选择「活动」/);

  const dayInvite = buildPassphraseInviteText({
    scope: 'day',
    passphrase: '0123456789abcdef0123456789abcdef',
    targetName: 'M3 秋 2026',
    dayLabel: '第 1 天 · 2026-10-25',
    joinRoleLabel: '成员',
    siteUrl: null,
  });
  assert.match(dayInvite, /活动单日加入邀请/);
  assert.match(dayInvite, /活动：M3 秋 2026/);
  assert.match(dayInvite, /日期：第 1 天 · 2026-10-25/);
  assert.doesNotMatch(dayInvite, /加入角色：/);
  assert.match(dayInvite, /入口网址：https:\/\/skby\.app\//);
  assert.match(dayInvite, /选择「活动 → 活动单日」/);
  assert.match(dayInvite, /合言葉：0123456789abcdef0123456789abcdef/);
});

test('isJoinDraftDirty never marks auto-prefilled display names dirty while accurately tracking real user edits', () => {
  // Auto-prefilled on mount: must NOT trigger dirty / navigation lock
  assert.equal(
    isJoinDraftDirty({ passphrase: '', displayName: 'アオイ', defaultDisplayName: ' ｱｵｲ ', displayNameEdited: false }),
    false,
  );
  assert.equal(
    isJoinDraftDirty({ passphrase: '   ', displayName: 'アオイ', defaultDisplayName: 'アオイ', displayNameEdited: false }),
    false,
  );
  // Typing a passphrase marks dirty
  assert.equal(
    isJoinDraftDirty({ passphrase: 'maple', displayName: 'アオイ', defaultDisplayName: 'アオイ', displayNameEdited: false }),
    true,
  );
  // Editing display name to a different value marks dirty
  assert.equal(
    isJoinDraftDirty({ passphrase: '', displayName: '现场昵称', defaultDisplayName: 'アオイ', displayNameEdited: true }),
    true,
  );
  // Editing display name back to the resolved default clears dirty
  assert.equal(
    isJoinDraftDirty({ passphrase: '', displayName: ' アオイ ', defaultDisplayName: 'ｱｵｲ', displayNameEdited: true }),
    false,
  );
  // Clearing display name when default exists marks dirty until restored
  assert.equal(
    isJoinDraftDirty({ passphrase: '', displayName: '', defaultDisplayName: 'アオイ', displayNameEdited: true }),
    true,
  );
  // Loading placeholder treated as empty default
  assert.equal(
    isJoinDraftDirty({ passphrase: '', displayName: '', defaultDisplayName: '正在确认…', displayNameEdited: true }),
    false,
  );
});

test('background suspension expires the join lock immediately on visibilitychange', async () => {
  const { watchJoinDeadline } = await import('../src/lib/access-passphrase-ux.ts');
  const page = new EventTarget(), windowEvents = new EventTarget();
  let now = 1000, remaining = -1;
  const stop = watchJoinDeadline(61000, seconds => { remaining = seconds; }, page, windowEvents, () => now);
  try {
    assert.equal(remaining, 60);
    now = 65000;
    page.dispatchEvent(new Event('visibilitychange'));
    assert.equal(remaining, 0);
  } finally { stop(); }
});

test('day join accepts 41 non-BMP characters and rejects 81 code points before networking', async () => {
  const { joinEventDay } = await import('../src/lib/event-day-access.ts');
  const code = 'a'.repeat(32);
  const displayName = '🌟'.repeat(41);
  const joined = { teamId: 'team', eventId: 'event', day: '2026-12-08' };
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'user' }, access_token: 'test' } } }) },
    rpc(name: string, args: unknown) {
      assert.equal(name, 'join_event_day');
      assert.deepEqual(args, { p_code: code, p_display_name: displayName });
      return { setHeader: () => Promise.resolve({ data: joined }) };
    },
  } as never;
  assert.deepEqual(await joinEventDay(client, 'user', code, displayName), joined);
  assert.throws(() => joinEventDay(client, 'user', code, '🌟'.repeat(81)), /80/);
});
