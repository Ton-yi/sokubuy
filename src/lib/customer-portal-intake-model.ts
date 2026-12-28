import {
  decodeEventPriorityMode,
  decodeResolvedPriorityDisplayStyle,
  type DemandPriority,
  type EventPriorityMode,
  type ResolvedPriorityDisplayStyle,
} from '../domain/priority.ts';

export type CustomerPortalIntakeVerificationMode = 'none' | 'passcode' | 'qa';
export type CustomerPortalIntakeStatus = 'active' | 'full' | 'visit_limit_reached' | 'expired' | 'revoked';
export type CustomerPortalIntakeChildExpiryMode =
  | 'inherit'
  | 'follow_mother'
  | 'until_event_end'
  | 'days'
  | 'never'
  | 'custom';

export function isCustomerPortalIntakeChildExpiryMode(value: unknown): value is CustomerPortalIntakeChildExpiryMode {
  return value === 'inherit'
    || value === 'follow_mother'
    || value === 'until_event_end'
    || value === 'days'
    || value === 'never'
    || value === 'custom';
}

export type CustomerPortalIntakeDefaults = {
  maxClaims: number;
  maxVisits: number;
  verificationMode: CustomerPortalIntakeVerificationMode;
  verificationQuestion: string;
  passcode: string;
  answers: string[];
};

export const DEFAULT_CUSTOMER_PORTAL_INTAKE_DEFAULTS: CustomerPortalIntakeDefaults = Object.freeze({
  maxClaims: 0,
  maxVisits: 0,
  verificationMode: 'none',
  verificationQuestion: '',
  passcode: '',
  answers: [],
});

export type CustomerPortalCustomerIdentity = {
  baseName: string;
  nameSuffix: string | null;
  hasCollision: boolean;
  displayName: string;
  canEditIdentity?: boolean;
};

export type CustomerPortalRecoveryPinStatus = {
  enabled: boolean;
  updatedAt: string | null;
  locked: boolean;
  fromPublicIntake: boolean;
};

export type CustomerPortalIntakeUnavailableReason =
  | 'event_closed'
  | 'claim_limit_reached'
  | 'visit_limit_reached';

export type CustomerPortalIntakeNotice = {
  title: string;
  body: string;
  images: string[];
  version: number;
  contentHash: string;
};

export type CustomerPortalScopeHallInfo = {
  id: string;
  name: string;
  venueName: string;
};

export type CustomerPortalIntakeSnapshot = {
  intakeId: string;
  allowedEventDays?: string[] | null;
  allowedHalls?: CustomerPortalScopeHallInfo[] | null;
  label: string;
  teamName: string | null;
  showTeamName: boolean;
  showEventName: boolean;
  eventName: string;
  eventStatus: 'draft' | 'prepared' | 'active' | 'settling' | 'closed' | 'archived';
  eventPriorityMode: EventPriorityMode;
  priorityDisplayStyle?: ResolvedPriorityDisplayStyle;
  available: boolean;
  unavailableReason: CustomerPortalIntakeUnavailableReason | null;
  canRecoverExisting: boolean;
  claimCount: number;
  maxClaims: number;
  accessMode: 'read_only' | 'editable';
  verificationMode: CustomerPortalIntakeVerificationMode;
  verificationQuestion: string;
  notice: CustomerPortalIntakeNotice | null;
  expiresAt: string | null;
};

export type CustomerPortalIntakeClaimResult =
  | {
      ok: true;
      token: string;
      linkId: string;
      customerName: string;
      baseName: string;
      nameSuffix: string;
      hasCollision: boolean;
      expiresAt: string | null;
    }
  | {
      ok: false;
      reason: 'verification_failed' | 'rate_limited';
      retryAfterSeconds?: number;
    };

export type CustomerPortalIntakeRecoverResult =
  | {
      ok: true;
      token: string;
      linkId: string;
      customerName: string;
      baseName: string;
      nameSuffix: string | null;
      hasCollision: boolean;
    }
  | {
      ok: false;
      reason: 'invalid_credentials' | 'rate_limited' | 'ambiguous_name';
      retryAfterSeconds?: number;
    };

export type CustomerPortalIntakeLinkSummary<
  TFieldPolicy = unknown,
  TNoticeConfig = unknown,
  TActiveNotice = CustomerPortalIntakeNotice,
  TChatGrant = { roomId: string; permission: 'read' | 'write' },
> = {
  intakeId: string;
  allowedEventDays?: string[] | null;
  allowedHallIds?: string[] | null;
  label: string;
  status: CustomerPortalIntakeStatus;
  token: string | null;
  tokenHint: string;
  expiresAt: string | null;
  revokedAt: string | null;
  maxClaims: number;
  claimCount: number;
  maxVisits: number;
  visitCount: number;
  activeSpawnedCount: number;
  spawnedWithRecordedCount: number;
  verificationMode: CustomerPortalIntakeVerificationMode;
  verificationQuestion: string;
  passcode: string;
  answers: string[];
  accessMode: 'read_only' | 'editable';
  childExpiryMode: CustomerPortalIntakeChildExpiryMode;
  childExpiryDays: number | null;
  childExpiryOffsetDays?: number;
  childExpiryExactAt?: string | null;
  showTeamName?: boolean;
  showEventName?: boolean;
  allowRealtimeImportOverride: boolean | null;
  cutoffLocked: boolean;
  showProductQuickPresets: boolean;
  effectiveShowProductQuickPresets: boolean;
  fieldPolicyOverride: TFieldPolicy | null;
  effectiveFieldPolicy: TFieldPolicy;
  noticeOverride: TNoticeConfig | null;
  effectiveNotice: TActiveNotice | null;
  chatPermissionsOverride: boolean;
  chatPermissions: TChatGrant[];
  effectiveChatPermissions: TChatGrant[];
  lastClaimedAt: string | null;
  lastVisitedAt: string | null;
  createdAt: string;
  updatedAt: string;
  revision: number;
};

export type RememberedIntakeClaim = {
  token: string;
  linkId: string;
  customerName: string;
  baseName: string;
  nameSuffix: string;
  claimedAt: string;
};

const ANY_CASE_HEX_TOKEN_RE = /^[0-9a-fA-F]{64}$/;
const LOWER_HEX_TOKEN_RE = /^[0-9a-f]{64}$/;
const INTAKE_HASH_RE = /^#intake=([0-9a-fA-F]{64})$/;
const SIX_DIGIT_PIN_RE = /^[0-9]{6}$/;
const TEXT_CONTROLS_RE = /[\u0000-\u001F\u007F-\u009F\uD800-\uDFFF]/u;
const PATHNAME_INVALID_RE = /[\s?#\\\u0000-\u001F\u007F-\u009F\uD800-\uDFFF]/u;

export const INTAKE_VISITOR_STORAGE_PREFIX = 'sokubuy.intake-visitor.v1:';
export const INTAKE_CLAIMED_STORAGE_PREFIX = 'sokubuy.intake-claimed.v1:';
export const INTAKE_WELCOME_BANNER_PREFIX = 'sokubuy.intake-welcome.v1:';

export const VISIT_LIMIT_PRESETS: readonly { value: number; label: string; recommended?: boolean }[] = [
  { value: 0, label: '不上限' },
  { value: 100, label: '100 次' },
  { value: 300, label: '300 次（推荐）', recommended: true },
  { value: 500, label: '500 次' },
];

export function parseCustomerPortalIntakeHash(hash: string): string | null {
  if (typeof hash !== 'string') return null;
  const match = INTAKE_HASH_RE.exec(hash);
  return match ? match[1].toLowerCase() : null;
}

export function formatCustomerPortalIntakeHash(token: string): string {
  if (typeof token !== 'string' || !ANY_CASE_HEX_TOKEN_RE.test(token)) {
    throw new Error('公开招单链接令牌格式无效。');
  }
  return `#intake=${token.toLowerCase()}`;
}

export function buildCustomerPortalIntakeUrl(origin: string, pathname: string, token: string): string {
  if (typeof origin !== 'string' || !origin || TEXT_CONTROLS_RE.test(origin) || /[\s\\]/u.test(origin)) {
    throw new Error('分享链接域名格式无效。');
  }
  if (typeof pathname !== 'string' || PATHNAME_INVALID_RE.test(pathname) || pathname.startsWith('//')) {
    throw new Error('分享链接路径格式无效。');
  }
  let base: URL;
  try {
    base = new URL(origin);
  } catch {
    throw new Error('分享链接域名格式无效。');
  }
  if ((base.protocol !== 'https:' && base.protocol !== 'http:')
    || !base.hostname || base.origin === 'null'
    || base.username || base.password
    || base.search || base.hash || base.pathname !== '/') {
    throw new Error('分享链接域名格式无效。');
  }
  const hash = formatCustomerPortalIntakeHash(token);
  const url = new URL(base.origin);
  url.pathname = pathname ? (pathname.startsWith('/') ? pathname : `/${pathname}`) : '/';
  url.hash = hash;
  if (url.origin !== base.origin) {
    throw new Error('分享链接域名格式无效。');
  }
  return url.toString();
}

export function isValidSixDigitPin(pin: string): boolean {
  return typeof pin === 'string' && SIX_DIGIT_PIN_RE.test(pin);
}

export function isValidCustomerSuffix(suffix: string): boolean {
  if (typeof suffix !== 'string' || TEXT_CONTROLS_RE.test(suffix) || suffix.includes('#')) return false;
  const trimmed = suffix.trim();
  if (/[\s\u3000]/u.test(trimmed)) return false;
  const len = [...trimmed].length;
  return len >= 1 && len <= 16;
}

export function normalizeIntakeDefaults(
  input: Partial<CustomerPortalIntakeDefaults> | null | undefined,
): CustomerPortalIntakeDefaults {
  const mode: CustomerPortalIntakeVerificationMode =
    input?.verificationMode === 'passcode' || input?.verificationMode === 'qa'
      ? input.verificationMode
      : 'none';
  const maxClaims = Number.isSafeInteger(input?.maxClaims) && (input?.maxClaims ?? 0) >= 0
    ? Math.min(10000, input!.maxClaims!)
    : 0;
  const maxVisits = Number.isSafeInteger(input?.maxVisits) && (input?.maxVisits ?? 0) >= 0
    ? Math.min(1000000, input!.maxVisits!)
    : 0;
  const verificationQuestion = mode === 'qa' ? (input?.verificationQuestion ?? '').trim() : '';
  const passcode = mode === 'passcode' ? (input?.passcode ?? '').trim() : '';
  const answers = mode === 'qa'
    ? (input?.answers ?? []).map(a => a.trim()).filter(Boolean)
    : [];
  return { maxClaims, maxVisits, verificationMode: mode, verificationQuestion, passcode, answers };
}

export function sameCustomerPortalIntakeDefaults(
  a: CustomerPortalIntakeDefaults | null | undefined,
  b: CustomerPortalIntakeDefaults | null | undefined,
): boolean {
  const left = normalizeIntakeDefaults(a);
  const right = normalizeIntakeDefaults(b);
  return left.maxClaims === right.maxClaims
    && left.maxVisits === right.maxVisits
    && left.verificationMode === right.verificationMode
    && left.verificationQuestion === right.verificationQuestion
    && left.passcode === right.passcode
    && left.answers.length === right.answers.length
    && left.answers.every((ans, idx) => ans === right.answers[idx]);
}

export function validateIntakeDefaultsInput(
  input: CustomerPortalIntakeDefaults,
): { ok: true; value: CustomerPortalIntakeDefaults } | { ok: false; error: string } {
  if (!Number.isSafeInteger(input.maxClaims) || input.maxClaims < 0 || input.maxClaims > 10000) {
    return { ok: false, error: '可加入客户人数上限须为 0 至 10,000（0 表示不限）。' };
  }
  if (!Number.isSafeInteger(input.maxVisits) || input.maxVisits < 0 || input.maxVisits > 1000000) {
    return { ok: false, error: '访问人数上限须为 0 至 1,000,000（0 表示不限）。' };
  }
  if (input.verificationMode === 'none') {
    return {
      ok: true,
      value: {
        maxClaims: input.maxClaims,
        maxVisits: input.maxVisits,
        verificationMode: 'none',
        verificationQuestion: '',
        passcode: '',
        answers: [],
      },
    };
  }
  if (input.verificationMode === 'passcode') {
    const passcode = input.passcode.trim();
    if (!passcode || [...passcode].length > 80 || TEXT_CONTROLS_RE.test(passcode)) {
      return { ok: false, error: '口令须为 1 至 80 个字符，且不包含控制字符。' };
    }
    return {
      ok: true,
      value: {
        maxClaims: input.maxClaims,
        maxVisits: input.maxVisits,
        verificationMode: 'passcode',
        verificationQuestion: '',
        passcode,
        answers: [],
      },
    };
  }
  const question = input.verificationQuestion.trim();
  if (!question || [...question].length > 300 || TEXT_CONTROLS_RE.test(question)) {
    return { ok: false, error: '安全问题须为 1 至 300 个字符，且不包含控制字符。' };
  }
  const seen = new Set<string>();
  const answers: string[] = [];
  for (const raw of input.answers) {
    const ans = raw.trim();
    if (!ans) continue;
    if ([...ans].length > 120 || TEXT_CONTROLS_RE.test(ans)) {
      return { ok: false, error: '每个正确答案须为 1 至 120 个字符，且不包含控制字符。' };
    }
    const key = ans.replace(/[\s\u3000]+/gu, ' ').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    answers.push(ans);
  }
  if (answers.length === 0) {
    return { ok: false, error: '请至少填写 1 个安全问题的正确答案。' };
  }
  if (answers.length > 20) {
    return { ok: false, error: '安全问题的正确答案最多设置 20 个。' };
  }
  return {
    ok: true,
    value: {
      maxClaims: input.maxClaims,
      maxVisits: input.maxVisits,
      verificationMode: 'qa',
      verificationQuestion: question,
      passcode: '',
      answers,
    },
  };
}

export function decodeIntakeDefaults(value: unknown, message: string): CustomerPortalIntakeDefaults {
  if (value === undefined || value === null) return { ...DEFAULT_CUSTOMER_PORTAL_INTAKE_DEFAULTS, answers: [] };
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error(message);
  const row = value as Record<string, unknown>;
  const mode = row.verificationMode;
  if (
    typeof row.maxClaims !== 'number' || !Number.isSafeInteger(row.maxClaims) || row.maxClaims < 0 || row.maxClaims > 10000
    || typeof row.maxVisits !== 'number' || !Number.isSafeInteger(row.maxVisits) || row.maxVisits < 0 || row.maxVisits > 1000000
    || (mode !== 'none' && mode !== 'passcode' && mode !== 'qa')
    || typeof row.verificationQuestion !== 'string'
    || typeof row.passcode !== 'string'
    || !Array.isArray(row.answers) || !row.answers.every(a => typeof a === 'string')
  ) {
    throw new Error(message);
  }
  return {
    maxClaims: row.maxClaims,
    maxVisits: row.maxVisits,
    verificationMode: mode,
    verificationQuestion: row.verificationQuestion,
    passcode: row.passcode,
    answers: [...row.answers],
  };
}

export function decodeCustomerIdentity(value: unknown, message: string): CustomerPortalCustomerIdentity | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error(message);
  const row = value as Record<string, unknown>;
  if (
    typeof row.baseName !== 'string'
    || (row.nameSuffix !== null && typeof row.nameSuffix !== 'string')
    || typeof row.hasCollision !== 'boolean'
    || typeof row.displayName !== 'string'
    || (row.canEditIdentity !== undefined && typeof row.canEditIdentity !== 'boolean')
  ) {
    throw new Error(message);
  }
  return {
    baseName: row.baseName,
    nameSuffix: row.nameSuffix,
    hasCollision: row.hasCollision,
    displayName: row.displayName,
    ...(row.canEditIdentity !== undefined ? { canEditIdentity: row.canEditIdentity } : {}),
  };
}

export function decodeRecoveryPinStatus(value: unknown, message: string): CustomerPortalRecoveryPinStatus | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error(message);
  const row = value as Record<string, unknown>;
  if (
    typeof row.enabled !== 'boolean'
    || (row.updatedAt !== null && typeof row.updatedAt !== 'string')
    || typeof row.locked !== 'boolean'
    || typeof row.fromPublicIntake !== 'boolean'
  ) {
    throw new Error(message);
  }
  return {
    enabled: row.enabled,
    updatedAt: row.updatedAt,
    locked: row.locked,
    fromPublicIntake: row.fromPublicIntake,
  };
}

function scopeDay(value: unknown, message: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) throw new Error(message);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new Error(message);
  return value;
}

function scopeHallId(value: unknown, message: string): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) throw new Error(message);
  return value.toLowerCase();
}

// Drafts may repeat selections. RPC responses must already contain unique entries.
function scopeValues(
  value: unknown, parse: (item: unknown, message: string) => string, message: string, limit: number, normalize: boolean,
): string[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error(message);
  const unique = new Set<string>();
  for (const item of value) unique.add(parse(item, message));
  if (unique.size > limit || (!normalize && unique.size !== value.length)) throw new Error(message);
  return normalize ? [...unique].sort() : [...unique];
}

export function normalizeScopeEventDays(value: readonly string[] | null): string[] | null {
  return value === null ? null : scopeValues(value, scopeDay, '请选择 1 至 366 个有效的活动日期。', 366, true);
}

export function normalizeScopeHallIds(value: readonly string[] | null): string[] | null {
  return value === null ? null : scopeValues(value, scopeHallId, '请选择 1 至 200 个有效的展厅。', 200, true);
}

export function decodeScopeEventDays(value: unknown, message: string): string[] | null | undefined {
  return value == null ? value : scopeValues(value, scopeDay, message, 366, false);
}

export function decodeScopeHallIds(value: unknown, message: string): string[] | null | undefined {
  return value == null ? value : scopeValues(value, scopeHallId, message, 200, false);
}

export function decodeScopeHalls(value: unknown, message: string): CustomerPortalScopeHallInfo[] | null | undefined {
  if (value == null) return value;
  if (!Array.isArray(value)) throw new Error(message);
  const seen = new Set<string>();
  return Array.from(value, item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(message);
    const id = scopeHallId(item.id, message);
    if (seen.has(id) || typeof item.name !== 'string' || !item.name.trim() || typeof item.venueName !== 'string') {
      throw new Error(message);
    }
    seen.add(id);
    return { id, name: item.name, venueName: item.venueName };
  });
}

export function decodeIntakeSnapshot(value: unknown): CustomerPortalIntakeSnapshot {
  const message = '公开招单链接资料无法识别，请刷新页面重试。';
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(message);
  const row = value as Record<string, unknown>;
  const status = row.eventStatus;
  const reason = row.unavailableReason;
  const verificationMode = row.verificationMode;
  const showTeamName = row.showTeamName === undefined ? false : row.showTeamName;
  const showEventName = row.showEventName === undefined ? true : row.showEventName;
  const teamName = row.teamName === undefined ? null : row.teamName;
  if (
    typeof row.intakeId !== 'string' || !row.intakeId
    || typeof row.label !== 'string'
    || typeof showTeamName !== 'boolean'
    || typeof showEventName !== 'boolean'
    || (teamName !== null && typeof teamName !== 'string')
    || (!showTeamName && teamName !== null)
    || (showTeamName && (typeof teamName !== 'string' || !teamName.trim()))
    || typeof row.eventName !== 'string'
    || (showEventName && !row.eventName.trim())
    || (status !== 'draft' && status !== 'prepared' && status !== 'active' && status !== 'settling' && status !== 'closed' && status !== 'archived')
    || typeof row.available !== 'boolean'
    || (reason !== null && reason !== 'event_closed' && reason !== 'claim_limit_reached' && reason !== 'visit_limit_reached')
    || typeof row.canRecoverExisting !== 'boolean'
    || typeof row.claimCount !== 'number' || !Number.isSafeInteger(row.claimCount) || row.claimCount < 0
    || typeof row.maxClaims !== 'number' || !Number.isSafeInteger(row.maxClaims) || row.maxClaims < 0
    || (row.accessMode !== 'editable' && row.accessMode !== 'read_only')
    || (verificationMode !== 'none' && verificationMode !== 'passcode' && verificationMode !== 'qa')
    || typeof row.verificationQuestion !== 'string'
    || (row.expiresAt !== null && typeof row.expiresAt !== 'string')
  ) {
    throw new Error(message);
  }
  let notice: CustomerPortalIntakeNotice | null = null;
  if (row.notice !== null && row.notice !== undefined) {
    if (typeof row.notice !== 'object' || Array.isArray(row.notice)) throw new Error(message);
    const n = row.notice as Record<string, unknown>;
    if (
      typeof n.title !== 'string' || typeof n.body !== 'string'
      || !Array.isArray(n.images) || !n.images.every(item => typeof item === 'string')
      || typeof n.version !== 'number' || typeof n.contentHash !== 'string'
    ) {
      throw new Error(message);
    }
    notice = { title: n.title, body: n.body, images: [...n.images], version: n.version, contentHash: n.contentHash };
  }
  return {
    intakeId: row.intakeId,
    ...(row.allowedEventDays === undefined ? {} : { allowedEventDays: decodeScopeEventDays(row.allowedEventDays, message) }),
    ...(row.allowedHalls === undefined ? {} : { allowedHalls: decodeScopeHalls(row.allowedHalls, message) }),
    label: row.label,
    teamName,
    showTeamName,
    showEventName,
    eventName: showEventName ? row.eventName : '',
    eventStatus: status,
    eventPriorityMode: decodeEventPriorityMode(row.eventPriorityMode),
    priorityDisplayStyle: decodeResolvedPriorityDisplayStyle(row.priorityDisplayStyle, message),
    available: row.available,
    unavailableReason: reason as CustomerPortalIntakeUnavailableReason | null,
    canRecoverExisting: row.canRecoverExisting,
    claimCount: row.claimCount,
    maxClaims: row.maxClaims,
    accessMode: row.accessMode,
    verificationMode,
    verificationQuestion: row.verificationQuestion,
    notice,
    expiresAt: row.expiresAt,
  };
}

export function summarizeIntakeVerification(defaults: Pick<CustomerPortalIntakeDefaults, 'verificationMode' | 'answers'>): string {
  if (defaults.verificationMode === 'passcode') return '需口令验证';
  if (defaults.verificationMode === 'qa') {
    const count = defaults.answers.length;
    return count > 0 ? `安全问答（${count} 个答案）` : '安全问答';
  }
  return '免口令直领';
}

export function getIntakeQuotaProgress(claimCount: number, maxClaims: number): {
  unlimited: boolean;
  percent: number;
  tone: 'normal' | 'warn' | 'full';
} {
  if (maxClaims <= 0) {
    return { unlimited: true, percent: 0, tone: 'normal' };
  }
  const ratio = claimCount / maxClaims;
  const percent = Math.min(100, Math.round(ratio * 100));
  const tone = claimCount >= maxClaims ? 'full' : ratio >= 0.8 ? 'warn' : 'normal';
  return { unlimited: false, percent, tone };
}

const ephemeralVisitorKeys = new Map<string, string>();

export function getOrCreateIntakeVisitorKey(token: string): string {
  const suffix = token.slice(0, 12).toLowerCase();
  const key = `${INTAKE_VISITOR_STORAGE_PREFIX}${suffix}`;
  try {
    const existing = window.localStorage.getItem(key);
    if (existing && existing.length >= 16 && existing.length <= 128) return existing;
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const created = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    window.localStorage.setItem(key, created);
    return created;
  } catch {
    const cached = ephemeralVisitorKeys.get(key);
    if (cached) return cached;
    const fallback = `ephemeral-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    ephemeralVisitorKeys.set(key, fallback);
    return fallback;
  }
}

export function readRememberedIntakeClaim(intakeId: string): RememberedIntakeClaim | null {
  try {
    const raw = window.localStorage.getItem(`${INTAKE_CLAIMED_STORAGE_PREFIX}${intakeId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RememberedIntakeClaim>;
    if (
      typeof parsed.token !== 'string' || !LOWER_HEX_TOKEN_RE.test(parsed.token)
      || typeof parsed.linkId !== 'string' || !parsed.linkId
      || typeof parsed.customerName !== 'string' || !parsed.customerName
    ) {
      return null;
    }
    return {
      token: parsed.token,
      linkId: parsed.linkId,
      customerName: parsed.customerName,
      baseName: typeof parsed.baseName === 'string' ? parsed.baseName : parsed.customerName,
      nameSuffix: typeof parsed.nameSuffix === 'string' ? parsed.nameSuffix : '',
      claimedAt: typeof parsed.claimedAt === 'string' ? parsed.claimedAt : '',
    };
  } catch {
    return null;
  }
}

export function writeRememberedIntakeClaim(intakeId: string, claim: RememberedIntakeClaim): void {
  try {
    window.localStorage.setItem(`${INTAKE_CLAIMED_STORAGE_PREFIX}${intakeId}`, JSON.stringify(claim));
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export function clearRememberedIntakeClaim(intakeId: string): void {
  try {
    window.localStorage.removeItem(`${INTAKE_CLAIMED_STORAGE_PREFIX}${intakeId}`);
  } catch {
    // Ignore storage restrictions.
  }
}

export function markIntakeWelcomeBanner(linkId: string): void {
  try {
    window.localStorage.setItem(`${INTAKE_WELCOME_BANNER_PREFIX}${linkId}`, '1');
  } catch {
    // Ignore storage restrictions.
  }
}

export function readIntakeWelcomeBanner(linkId: string): boolean {
  try {
    return window.localStorage.getItem(`${INTAKE_WELCOME_BANNER_PREFIX}${linkId}`) === '1';
  } catch {
    return false;
  }
}

export function dismissIntakeWelcomeBanner(linkId: string): void {
  try {
    window.localStorage.removeItem(`${INTAKE_WELCOME_BANNER_PREFIX}${linkId}`);
  } catch {
    // Ignore storage restrictions.
  }
}

export type _UnusedDemandPriorityExportCheck = DemandPriority;
