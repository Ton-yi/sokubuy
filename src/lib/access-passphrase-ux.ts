/**
 * Pure, DOM-free helpers for the passphrase join / management UX.
 * Every rule here mirrors the server-facing validators in `access-passphrases.ts`
 * (`normalizeAccessPassphrase`, `normalizeAccessDisplayName`) and `event-day-access.ts`
 * (`joinEventDay`) so the UI can give live feedback without diverging from them.
 */

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/u;
const CONTROL_CHARS_GLOBAL = /[\u0000-\u001f\u007f-\u009f]/gu;
const LOADING_PLACEHOLDER = '正在确认…'.normalize('NFKC');
const DISPLAY_NAME_MAX_CHARS = 80;

export const PASSPHRASE_MIN_BYTES = 6;
export const PASSPHRASE_MAX_CHARS = 64;
export const PASSPHRASE_MAX_BYTES = 128;
export const EVENT_DAY_CODE_LENGTH = 32;
export const DEFAULT_SITE_URL = 'https://s.bbeday.cc/';

const utf8 = new TextEncoder();
const byteLength = (value: string) => utf8.encode(value).length;
const charCount = (value: string) => [...value].length;

/** Account display name → safe join display name ('' when unavailable or still loading). */
export function resolveDefaultJoinDisplayName(raw?: string | null): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.normalize('NFKC').replace(CONTROL_CHARS_GLOBAL, '').trim();
  if (!cleaned || cleaned === LOADING_PLACEHOLDER) return '';
  return [...cleaned].slice(0, DISPLAY_NAME_MAX_CHARS).join('').trim();
}

export type PassphraseInputStatus = 'empty' | 'too_short' | 'too_long_chars' | 'too_long_bytes' | 'invalid_control' | 'valid';
export type PassphraseInspection = { normalized: string; chars: number; bytes: number; status: PassphraseInputStatus };

/** Live view of `normalizeAccessPassphrase`; `status === 'valid'` ⇔ that function would not throw. */
export function inspectPassphraseInput(raw: string): PassphraseInspection {
  const normalized = (raw ?? '').normalize('NFKC').trim();
  const chars = charCount(normalized), bytes = byteLength(normalized);
  let status: PassphraseInputStatus;
  if (!normalized) status = 'empty';
  else if (CONTROL_CHARS.test(normalized)) status = 'invalid_control';
  else if (chars > PASSPHRASE_MAX_CHARS) status = 'too_long_chars';
  else if (bytes > PASSPHRASE_MAX_BYTES) status = 'too_long_bytes';
  else if (bytes < PASSPHRASE_MIN_BYTES) status = 'too_short';
  else status = 'valid';
  return { normalized, chars, bytes, status };
}

export type EventDayCodeStatus = 'empty' | 'incomplete' | 'invalid_chars' | 'too_long' | 'valid';
export type EventDayCodeInspection = { normalized: string; length: number; status: EventDayCodeStatus };

/** Live view of the `joinEventDay` code rule (`/^[a-f0-9]{32}$/` after trim + lowercase). */
export function inspectEventDayCodeInput(raw: string): EventDayCodeInspection {
  const normalized = (raw ?? '').trim().toLowerCase();
  const length = normalized.length;
  let status: EventDayCodeStatus;
  if (!normalized) status = 'empty';
  else if (/[^a-f0-9]/u.test(normalized)) status = 'invalid_chars';
  else if (length > EVENT_DAY_CODE_LENGTH) status = 'too_long';
  else if (length < EVENT_DAY_CODE_LENGTH) status = 'incomplete';
  else status = 'valid';
  return { normalized, length, status };
}

/** Plain lowercase ASCII words: NFKC-invariant, 1 byte per char, easy on mobile keyboards. */
export const READABLE_PASSPHRASE_WORDS: readonly string[] = [
  'pine', 'amber', 'cloud', 'maple', 'harbor', 'comet', 'cedar', 'linen', 'frost', 'coral',
  'meadow', 'spark', 'lantern', 'breeze', 'ribbon', 'clover', 'pebble', 'ticket', 'stamp', 'sketch',
  'canvas', 'folio', 'badge', 'prism', 'velvet', 'bamboo', 'indigo', 'citrus', 'quartz', 'aurora',
  'summit', 'haru', 'aki', 'sora', 'mori', 'kaze', 'tulip', 'willow', 'garnet', 'harvest',
];

function cryptoRandomInt(maxExclusive: number): number {
  if (!Number.isSafeInteger(maxExclusive) || maxExclusive <= 0) throw new RangeError('maxExclusive must be a positive integer.');
  const source = globalThis.crypto;
  if (source && typeof source.getRandomValues === 'function' && maxExclusive <= 0x1_0000_0000) {
    // Rejection sampling keeps the distribution unbiased.
    const range = 0x1_0000_0000, limit = range - (range % maxExclusive), buffer = new Uint32Array(1);
    for (;;) {
      source.getRandomValues(buffer);
      const sample = buffer[0] ?? 0;
      if (sample < limit) return sample % maxExclusive;
    }
  }
  return Math.floor(Math.random() * maxExclusive);
}

function boundedPick(randomInt: (maxExclusive: number) => number, maxExclusive: number): number {
  const value = Math.trunc(Number(randomInt(maxExclusive)));
  if (!Number.isFinite(value)) return 0;
  return ((value % maxExclusive) + maxExclusive) % maxExclusive;
}

/** e.g. `maple-harbor-4829` — always satisfies `normalizeAccessPassphrase`. */
export function generateReadablePassphrase(randomInt: (maxExclusive: number) => number = cryptoRandomInt): string {
  const words = READABLE_PASSPHRASE_WORDS;
  const first = boundedPick(randomInt, words.length);
  let second = boundedPick(randomInt, words.length - 1);
  if (second >= first) second += 1; // distinct words without retry loops
  const suffix = 1000 + boundedPick(randomInt, 9000);
  return `${words[first]}-${words[second]}-${suffix}`;
}

export type PassphraseInviteScope = 'team' | 'event' | 'day';
export type PassphraseJoinRole = 'member' | 'admin' | 'guest';

export const passphraseJoinRoleLabels: Record<PassphraseJoinRole, string> = {
  member: '一般者',
  admin: '管理者',
  guest: '访客',
};

export function passphraseRoleDescription(scope: PassphraseInviteScope, role: PassphraseJoinRole): string {
  if (scope === 'team') {
    if (role === 'admin') return '加入成为团队管理者，可管理团队资料、成员并创建活动。';
    if (role === 'guest') return '加入成为团队访客成员，按授权查看并参与团队活动。';
    return '加入成为正式团队一般成员，可浏览团队活动并在预览页自主加入。';
  }
  if (scope === 'event') {
    if (role === 'admin') return '加入整场活动（管理者），可管理活动日程、地图、任务与成员。';
    if (role === 'guest') return '加入整场活动（访客），可记录现场购买、参与聊天与协作（不含活动管理权限，不自动加入所属团队）。';
    return '加入整场活动（一般者），可执行现场跑摊、记录与结算协作。';
  }
  return role === 'guest'
    ? '仅加入该活动日（访客），可操作当天共享任务、记录购买并参与当天聊天（不含跨日或管理权限）。'
    : '仅加入该活动日（一般者），可操作当天现场任务、记录购买与展厅地图（不含跨日权限）。';
}

export type PassphraseInviteOptions = {
  scope: PassphraseInviteScope;
  passphrase: string;
  targetName?: string | null;
  dayLabel?: string | null;
  joinRoleLabel?: string | null;
  siteUrl?: string | null;
  directJoinUrl?: string | null;
};

/** Origin-only URLs gain a trailing `/`; query/hash are dropped; anything unusable falls back to the public entry. */
export function resolveInviteSiteUrl(siteUrl?: string | null): string {
  const raw = typeof siteUrl === 'string' ? siteUrl.trim() : '';
  if (!raw) return DEFAULT_SITE_URL;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return DEFAULT_SITE_URL;
    const path = url.pathname && url.pathname !== '/' ? url.pathname : '/';
    return `${url.origin}${path}`;
  } catch {
    return DEFAULT_SITE_URL;
  }
}

const inviteScopeTitles: Record<PassphraseInviteScope, string> = { team: '团队加入邀请', event: '整场活动加入邀请', day: '活动单日加入邀请' };
const inviteScopeTargets: Record<PassphraseInviteScope, string> = { team: '团队', event: '活动', day: '活动' };
const inviteScopeChoices: Record<PassphraseInviteScope, string> = { team: '团队', event: '活动', day: '活动 → 活动单日' };
const singleLine = (value?: string | null) => (typeof value === 'string' ? value.replace(CONTROL_CHARS_GLOBAL, ' ').replace(/\s+/gu, ' ').trim() : '');

/** Ready-to-paste invitation for LINE / WeChat / Discord / X DM. */
export function buildPassphraseInviteText(options: PassphraseInviteOptions): string {
  const { scope } = options;
  const target = singleLine(options.targetName), day = singleLine(options.dayLabel), role = singleLine(options.joinRoleLabel);
  const directUrl = singleLine(options.directJoinUrl);
  const sanitizedPassphrase = (options.passphrase ?? '').replace(CONTROL_CHARS_GLOBAL, '').trim();
  const lines = [`【ソクバイ · 即売会オーダーメイド】${inviteScopeTitles[scope]}`];
  if (target) lines.push(`${inviteScopeTargets[scope]}：${target}`);
  if (scope === 'day' && day) lines.push(`日期：${day}`);
  if (role && (scope !== 'day' || Boolean(directUrl))) lines.push(`加入角色：${role}`);
  if (directUrl) {
    lines.push(`直达链接：${directUrl}`);
    lines.push(`合言葉：${sanitizedPassphrase}`);
    lines.push(`加入方式：点击上方直达链接，或登录后在「个人主页 → 凭合言葉加入」选择「${inviteScopeChoices[scope]}」输入合言葉`);
  } else {
    lines.push(`入口网址：${resolveInviteSiteUrl(options.siteUrl)}`);
    lines.push(`加入方式：登录后在「个人主页 → 凭合言葉加入」选择「${inviteScopeChoices[scope]}」`);
    lines.push(`合言葉：${sanitizedPassphrase}`);
  }
  return lines.join('\n');
}

export type JoinDraftParams = { passphrase: string; displayName: string; defaultDisplayName: string; displayNameEdited: boolean };

/**
 * Only real user input counts as a draft. Auto-prefilled display names must never mark the page dirty,
 * because a dirty access draft locks workspace navigation and refresh in `EnvironmentPage`.
 */
export function isJoinDraftDirty({ passphrase, displayName, defaultDisplayName, displayNameEdited }: JoinDraftParams): boolean {
  if ((passphrase ?? '').trim().length > 0) return true;
  return displayNameEdited && (displayName ?? '').normalize('NFKC').trim() !== resolveDefaultJoinDisplayName(defaultDisplayName);
}

/** Browser timers can be suspended while locked. Always derive remaining time from the server deadline. */
export function watchJoinDeadline(until: number, report: (seconds: number) => void,
  page: EventTarget = document, viewport: EventTarget = window, now: () => number = Date.now) {
  const refresh = () => report(Math.max(0, Math.ceil((until - now()) / 1000)));
  const timer = setInterval(refresh, 1000);
  page.addEventListener('visibilitychange', refresh);
  viewport.addEventListener('focus', refresh);
  refresh();
  return () => {
    clearInterval(timer);
    page.removeEventListener('visibilitychange', refresh);
    viewport.removeEventListener('focus', refresh);
  };
}
