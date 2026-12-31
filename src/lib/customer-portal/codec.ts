import { isDemandPriority, normalizeAllowedPriorities } from '../../domain/priority.ts';
import type { DemandPriority } from '../cloud-demand.ts';
import type { TaskManagementScope } from '../task-management.ts';
import { type TweetAiModelId, TWEET_AI_MODELS, isTweetAiModelId, normalizeAllowedAiModels } from '../tweet-ai-autofill.ts';
import { decodeIntakeDefaults, sameCustomerPortalIntakeDefaults, DEFAULT_CUSTOMER_PORTAL_INTAKE_DEFAULTS } from '../customer-portal-intake-model.ts';
import type { CustomerPortalEventStatus, CustomerPortalAccessMode, CustomerPortalLinkStatus, CustomerPortalAuditEvent, CustomerPortalSourceType, CustomerPortalChatPermission, CustomerPortalChatRoomKind, CustomerPortalTask, CustomerPortalPurchase, CustomerPortalLockReason, CustomerPortalFieldMode, CustomerPortalFieldPolicy, CustomerPortalNoticeInput, CustomerPortalNoticeConfig, CustomerPortalActiveNotice, CustomerPortalEventSettings, CustomerPortalChatPermissionGrant, CustomerPortalSetChatPermissionsInput } from './types.ts';
import { CUSTOMER_PORTAL_MAX_DEMAND_IMAGES, CUSTOMER_PORTAL_MAX_CATALOG_IMAGES, CUSTOMER_PORTAL_MAX_NOTICE_IMAGES } from './constants.ts';
import { DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, sameCustomerPortalFieldPolicy } from './field-policy.ts';
import { CustomerPortalAccessError, INVALID_PORTAL_ACCESS_MESSAGE } from './errors.ts';

export const SENSITIVE_IMAGE_QUERY_PARAM_RE = /token|signature|credential|expires|secret|apikey|auth|^sig$|^x-amz-|^x-goog-|^key$/i;
export const PUBLIC_STORAGE_PATH_RE = /^\/storage\/v1\/(?:object|render\/image)\/public\/[^/]+\/.+/i;
export const HTTPS_AUTHORITY_RE = /^https:\/\/([^/?#]+)(?:[/?#]|$)/i;

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
export const LOWER_HEX_TOKEN_RE = /^[0-9a-f]{64}$/;
export const ANY_CASE_HEX_TOKEN_RE = /^[0-9a-fA-F]{64}$/;
export const PORTAL_HASH_RE = /^#portal=([0-9a-fA-F]{64})$/;
/** Only strip known sharing decorations from a complete token, never a nested fragment. */
export function stripPortalLinkSuffix(hash: string): string {
  if (typeof hash !== 'string') return '';
  const match = /^(#(?:[pi]\/[A-Za-z0-9_-]{43}|(?:portal|intake)=[a-fA-F0-9]{64}))\/?(?:[?&]([^?#]+))?$/.exec(hash);
  if (!match) return hash;
  if (match[2]) {
    const keys = new Set<string>();
    for (const part of match[2].split('&')) {
      if (!/^(?:lang=[a-zA-Z0-9_-]{2,16}|(?:from|s|t|isappinstalled|utm_source|utm_medium|utm_campaign|utm_term|utm_content)=[a-zA-Z0-9._~%+-]+)$/.test(part)) return hash;
      const key = part.slice(0, part.indexOf('='));
      if (keys.has(key)) return hash;
      keys.add(key);
    }
  }
  return match[1];
}

const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** Encode the 32 token bytes without padding. The final four bits occupy the high bits of sextet 43. */
export function encodePortalTokenBase64url(hexToken: string): string {
  if (typeof hexToken !== 'string' || !ANY_CASE_HEX_TOKEN_RE.test(hexToken)) {
    throw new Error('分享链接令牌格式无效。');
  }
  let result = '';
  let bits = 0;
  let pending = 0;
  for (let i = 0; i < hexToken.length; i += 2) {
    pending = (pending << 8) | Number.parseInt(hexToken.slice(i, i + 2), 16);
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      result += BASE64URL[(pending >>> bits) & 63];
    }
  }
  return result + BASE64URL[(pending & 15) << 2];
}

export function decodePortalTokenBase64url(shortToken: string): string | null {
  if (typeof shortToken !== 'string' || shortToken.length !== 43) return null;
  const bytes = new Uint8Array(32);
  let offset = 0;
  let bits = 0;
  let pending = 0;
  for (let i = 0; i < shortToken.length; i++) {
    const value = BASE64URL.indexOf(shortToken[i]);
    if (value < 0 || (i === 42 && (value & 0x03) !== 0)) return null;
    pending = (pending << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[offset++] = (pending >>> bits) & 255;
    }
  }
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export const TOKEN_HINT_RE = /^[0-9a-f]{4}$/;
export const REVISION_RE = /^(0|[1-9]\d*)$/;
export const POSITIVE_VERSION_RE = /^[1-9][0-9]{0,18}$/;
export const CALENDAR_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TEXT_CONTROLS_RE = /[\u0000-\u001F\u007F-\u009F\uD800-\uDFFF]/u;
export const NOTE_CONTROLS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uD800-\uDFFF]/u;
export const PATHNAME_INVALID_RE = /[\s?#\\\u0000-\u001F\u007F-\u009F\uD800-\uDFFF]/u;

export const EVENT_STATUSES = new Set<CustomerPortalEventStatus>([
  'draft',
  'prepared',
  'active',
  'settling',
  'closed',
  'archived',
]);
export const ACCESS_MODES = new Set<CustomerPortalAccessMode>(['read_only', 'editable']);
export const LINK_STATUSES = new Set<CustomerPortalLinkStatus>(['active', 'expired', 'revoked']);
export const AUDIT_EVENT_KINDS = new Set<CustomerPortalAuditEvent['eventKind']>([
  'link_created',
  'link_rotated',
  'link_updated',
  'link_revoked',
  'portal_accessed',
  'demand_added',
  'demand_edited',
  'demand_removed',
  'chat_permissions_updated',
  'chat_message_sent',
  'intake_claimed',
  'intake_pin_set',
  'intake_pin_cleared',
  'intake_pin_recovered',
  'customer_identity_updated',
  'booth_metadata_filled',
]);
export const SOURCE_TYPES = new Set<CustomerPortalSourceType>(['manual', 'portal', 'external_hub']);
export const CHAT_PERMISSIONS = new Set<CustomerPortalChatPermission>(['none', 'read', 'write']);
export const CHAT_ROOM_KINDS = new Set<CustomerPortalChatRoomKind>(['main', 'day', 'venue', 'custom']);
export const ACTOR_KINDS = new Set<CustomerPortalAuditEvent['actorKind']>(['manager', 'customer_portal']);
export const EXECUTION_STATUSES = new Set<CustomerPortalTask['executionStatus']>([
  'assigned',
  'en_route',
  'queuing',
  'buying',
  'done',
]);
export const RESULT_STATUSES = new Set<CustomerPortalTask['resultStatus']>([
  'not_recorded',
  'purchased',
  'partial',
  'unavailable',
  'cancelled',
]);
export const PURCHASE_RESULTS = new Set<CustomerPortalPurchase['resultStatus']>([
  'purchased',
  'partial',
  'unavailable',
  'cancelled',
]);
export const PROVISIONAL_RESULTS = new Set<NonNullable<CustomerPortalTask['provisional']>>([
  'partial',
  'unavailable',
]);
export const LOCK_REASONS = new Set<CustomerPortalLockReason>([
  'event_closed',
  'event_finalized',
  'cutoff_locked',
  'realtime_import_disabled',
  'day_frozen',
  'task_done',
  'purchase_recorded',
  'provisional_marked',
  'pending_allocation',
  'settlement_transfer_locked',
  'out_of_portal_scope',
]);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asRecord(value: unknown, message: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(message);
  return value;
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

export function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && Number.isFinite(Date.parse(value));
}

export function isCalendarDay(value: unknown): value is string {
  if (typeof value !== 'string' || !CALENDAR_DAY_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value && !value.startsWith('0000');
}

export function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isNullableMinor(value: unknown): value is number | null {
  return value === null || isNonNegativeSafeInt(value);
}

export function isQuantity(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 1_000_000;
}

export function isSnapshotQuantity(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000;
}

export function isPurchaseQuantity(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000;
}

export function isSafeHttpsImageUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 2048 || TEXT_CONTROLS_RE.test(value) || /[\s\\]/u.test(value)) {
    return false;
  }
  const authorityMatch = HTTPS_AUTHORITY_RE.exec(value);
  if (!authorityMatch || authorityMatch[1].includes('@')) return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname || parsed.href.length > 2048) {
    return false;
  }
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(parsed.pathname);
  } catch {
    return false;
  }
  for (const pathCandidate of [parsed.pathname, decodedPath]) {
    if (/\/object\/sign(?:\/|$)/i.test(pathCandidate)) return false;
    if (/\/storage\/v1(?:\/|$)/i.test(pathCandidate)) {
      if (!PUBLIC_STORAGE_PATH_RE.test(pathCandidate) || /(?:^|\/)\.\.(?:\/|$)/.test(pathCandidate)) {
        return false;
      }
    }
  }
  for (const key of parsed.searchParams.keys()) {
    if (SENSITIVE_IMAGE_QUERY_PARAM_RE.test(key)) return false;
  }
  return true;
}

export function fieldMode(value: unknown, message: string): CustomerPortalFieldMode {
  if (value !== 'hidden' && value !== 'optional' && value !== 'required') throw new Error(message);
  return value;
}

export function decodePriorityList(value: unknown, message: string): DemandPriority[] {
  if (!Array.isArray(value) || !value.every(isDemandPriority) || new Set(value).size !== value.length) throw new Error(message);
  return normalizeAllowedPriorities(value);
}

export const FIELD_POLICY_KEYS = new Set([
  'allowAdd',
  'allowRemove',
  'referenceUnitPriceMinor',
  'maxUnitPriceMinor',
  'priority',
  'allowedPriorities',
  'note',
  'aiAutofillEnabled',
  'allowedAiModels',
  'allowAiVision',
  'allowCatalogImageUpload',
]);

export function decodeAiModelList(value: unknown, message: string): TweetAiModelId[] {
  if (
    !Array.isArray(value)
    || value.length > TWEET_AI_MODELS.length
    || !value.every(isTweetAiModelId)
    || new Set(value).size !== value.length
  ) {
    throw new Error(message);
  }
  return normalizeAllowedAiModels(value);
}

export function decodeFieldPolicy(value: unknown, message: string): CustomerPortalFieldPolicy {
  const row = asRecord(value, message);
  if (Object.keys(row).some(key => !FIELD_POLICY_KEYS.has(key))) {
    throw new Error(message);
  }
  const allowed = Object.hasOwn(row, 'allowedPriorities') ? decodePriorityList(row.allowedPriorities, message) : undefined;
  if (allowed?.length === 0 && row.priority !== 'hidden') throw new Error(message);
  if (typeof row.allowAdd !== 'boolean' || typeof row.allowRemove !== 'boolean') {
    throw new Error(message);
  }
  const hasAiEnabled = Object.hasOwn(row, 'aiAutofillEnabled');
  if (hasAiEnabled && typeof row.aiAutofillEnabled !== 'boolean') throw new Error(message);
  const hasAiVision = Object.hasOwn(row, 'allowAiVision');
  if (hasAiVision && typeof row.allowAiVision !== 'boolean') throw new Error(message);
  const hasCatalogUpload = Object.hasOwn(row, 'allowCatalogImageUpload');
  if (hasCatalogUpload && typeof row.allowCatalogImageUpload !== 'boolean') throw new Error(message);
  const allowedAiModels = Object.hasOwn(row, 'allowedAiModels') ? decodeAiModelList(row.allowedAiModels, message) : undefined;
  return {
    ...(allowed ? { allowedPriorities: allowed } : {}),
    allowAdd: row.allowAdd, allowRemove: row.allowRemove,
    referenceUnitPriceMinor: fieldMode(row.referenceUnitPriceMinor, message),
    maxUnitPriceMinor: fieldMode(row.maxUnitPriceMinor, message),
    priority: fieldMode(row.priority, message), note: fieldMode(row.note, message),
    ...(hasAiEnabled ? { aiAutofillEnabled: row.aiAutofillEnabled as boolean } : {}),
    ...(allowedAiModels !== undefined ? { allowedAiModels } : {}),
    ...(hasAiVision ? { allowAiVision: row.allowAiVision as boolean } : {}),
    ...(hasCatalogUpload ? { allowCatalogImageUpload: row.allowCatalogImageUpload as boolean } : {}),
  };
}

export function portalText(value: unknown, max: number, multiline: boolean, trim: boolean, message: string): string {
  if (typeof value !== 'string' || (multiline ? NOTE_CONTROLS_RE : TEXT_CONTROLS_RE).test(value)) throw new Error(message);
  const text = trim ? value.trim() : value;
  if ([...text].length > max) throw new Error(message);
  return text;
}

export const imageUuidSegment = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const noticeImagePath = new RegExp(`^(?:${imageUuidSegment}/){3}${imageUuidSegment}\\.(?:jpg|jpeg|png|webp|gif)$`);

export const demandImagePath = new RegExp(`^portal/(?:${imageUuidSegment}/){3}${imageUuidSegment}\\.(?:jpg|png|webp|gif)$`);
export const demandImageExtensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' } as const;
export const invalidImageResponse = '附图服务返回的数据无效，请刷新后重试。';

export function isCustomerPortalDemandImagePath(value: unknown): value is string {
  return typeof value === 'string' && demandImagePath.test(value);
}

export function validateDemandImageList(value: unknown, message = '每项需求最多可附 6 张有效且不重复的图片。'): string[] {
  if (!Array.isArray(value) || value.length > CUSTOMER_PORTAL_MAX_DEMAND_IMAGES
    || !Array.from(value).every(isCustomerPortalDemandImagePath) || new Set(value).size !== value.length) throw new Error(message);
  return [...value];
}

export function validateCatalogImageList(value: unknown, message = '每个摊位最多可补录 4 张有效且不重复的品书图。'): string[] {
  if (!Array.isArray(value) || value.length > CUSTOMER_PORTAL_MAX_CATALOG_IMAGES
    || !Array.from(value).every(isCustomerPortalDemandImagePath) || new Set(value).size !== value.length) throw new Error(message);
  return [...value];
}

export function noticeText(row: Record<string, unknown>, enabled: boolean, trim: boolean, message: string) {
  const title = portalText(row.title, 120, false, trim, message);
  const body = portalText(row.body, 4000, true, trim, message);
  const images = row.images === undefined ? [] : row.images;
  if (!Array.isArray(images) || images.length > CUSTOMER_PORTAL_MAX_NOTICE_IMAGES
    || images.some(path => typeof path !== 'string' || !noticeImagePath.test(path))
    || new Set(images).size !== images.length) throw new Error(message);
  if (enabled && (!title.trim() || (!body.trim() && !images.length))) throw new Error(message);
  return { title, body, images: [...images] as string[] };
}

export function noticeInput(value: unknown, message: string): CustomerPortalNoticeInput {
  const row = asRecord(value, message);
  if (typeof row.enabled !== 'boolean' || Object.keys(row).some(key => !['enabled', 'title', 'body', 'version', 'images'].includes(key))) {
    throw new Error(message);
  }
  return { enabled: row.enabled, ...noticeText(row, row.enabled, true, message) };
}

export function decodeNotice(value: unknown, message: string): CustomerPortalNoticeConfig {
  const row = asRecord(value, message);
  if (Object.keys(row).some(key => !['enabled', 'title', 'body', 'version', 'images'].includes(key)) || typeof row.enabled !== 'boolean' || !isPortalCounter(row.version)
    || (row.enabled && row.version === 0)) throw new Error(message);
  return { enabled: row.enabled, ...noticeText(row, row.enabled, false, message), version: row.version };
}

export function isPortalCounter(value: unknown): value is number {
  return isNonNegativeSafeInt(value) && value <= 2_147_483_647;
}

export function isNoticeAck(value: unknown): value is Pick<CustomerPortalActiveNotice, 'version' | 'contentHash'> {
  return isRecord(value) && isPortalCounter(value.version) && value.version > 0
    && typeof value.contentHash === 'string' && LOWER_HEX_TOKEN_RE.test(value.contentHash);
}

export function decodeActiveNotice(value: unknown, message: string): CustomerPortalActiveNotice | null {
  if (value == null) return null;
  const row = asRecord(value, message);
  const content = noticeText(row, true, false, message);
  if (!isNoticeAck(row) || Object.keys(row).some(key => !['title', 'body', 'version', 'contentHash', 'images'].includes(key))) throw new Error(message);
  return { ...content, version: row.version, contentHash: row.contentHash };
}

export function expiryDays(value: unknown, message: string): number | null {
  if (value === null || (isNonNegativeSafeInt(value) && value >= 1 && value <= 365)) return value;
  throw new Error(message);
}

export function profileName(value: unknown, message: string, trim = false): string {
  const name = portalText(value, 80, false, trim, message);
  if (!name.trim()) throw new Error(message);
  return name;
}

export function defaultEventSettings(): CustomerPortalEventSettings {
  return {
    configured: false, revision: 0, defaultAccessMode: 'read_only', defaultExpiryDays: 30,
    allowRealtimeImport: true, cutoffLocked: false, showProductQuickPresets: true,
    fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, notice: { enabled: false, title: '', body: '', images: [], version: 0 },
    sourceProfileId: null, sourceProfileName: null, updatedAt: null,
  };
}

export function decodeEventSettings(value: unknown, message: string): CustomerPortalEventSettings {
  const row = asRecord(value, message);
  const allowRealtimeImport = row.allowRealtimeImport === undefined ? true : row.allowRealtimeImport;
  const cutoffLocked = row.cutoffLocked === undefined ? false : row.cutoffLocked;
  const showProductQuickPresets = row.showProductQuickPresets === undefined ? true : row.showProductQuickPresets;
  if (typeof row.configured !== 'boolean' || !isPortalCounter(row.revision) || row.configured !== (row.revision > 0)
    || !ACCESS_MODES.has(row.defaultAccessMode as CustomerPortalAccessMode)
    || typeof allowRealtimeImport !== 'boolean' || typeof cutoffLocked !== 'boolean'
    || typeof showProductQuickPresets !== 'boolean'
    || (row.configured ? !isTimestamp(row.updatedAt) : row.updatedAt !== null)
    || (row.sourceProfileId !== null && !isUuid(row.sourceProfileId))
    || (row.sourceProfileId === null) !== (row.sourceProfileName === null)) throw new Error(message);
  const result: CustomerPortalEventSettings = {
    configured: row.configured, revision: row.revision, defaultAccessMode: row.defaultAccessMode as CustomerPortalAccessMode,
    defaultExpiryDays: expiryDays(row.defaultExpiryDays, message), allowRealtimeImport, cutoffLocked, showProductQuickPresets,
    ...(row.defaultChatPermissions === undefined ? {} : { defaultChatPermissions: decodeChatPermissionGrants(row.defaultChatPermissions, message, 200) }),
    ...(row.intakeDefaults === undefined ? {} : { intakeDefaults: decodeIntakeDefaults(row.intakeDefaults, message) }),
    fieldPolicy: decodeFieldPolicy(row.fieldPolicy, message),
    notice: decodeNotice(row.notice, message), updatedAt: row.updatedAt as string | null, sourceProfileId: row.sourceProfileId,
    sourceProfileName: row.sourceProfileName === null ? null : profileName(row.sourceProfileName, message),
  };
  if (!result.configured && (result.defaultAccessMode !== 'read_only' || result.defaultExpiryDays !== 30 || result.sourceProfileId !== null
    || result.defaultChatPermissions?.length || !result.allowRealtimeImport || result.cutoffLocked || !result.showProductQuickPresets
    || (result.intakeDefaults && !sameCustomerPortalIntakeDefaults(result.intakeDefaults, DEFAULT_CUSTOMER_PORTAL_INTAKE_DEFAULTS))
    || !sameCustomerPortalFieldPolicy(result.fieldPolicy, DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY)
    || result.notice.version !== 0 || result.notice.enabled || result.notice.title || result.notice.body || result.notice.images.length)) throw new Error(message);
  return result;
}

export function isOffsetDays(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= -365 && value <= 365;
}

export function decodeChatPermissionGrants(value: unknown, message: string, max = Infinity): CustomerPortalChatPermissionGrant[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max) throw new Error(message);
  const seen = new Set<string>();
  return value.map(entry => {
    const item = asRecord(entry, message);
    if (Object.keys(item).length !== 2 || !isUuid(item.roomId) || seen.has(item.roomId.toLowerCase()) || (item.permission !== 'read' && item.permission !== 'write')) {
      throw new Error(message);
    }
    seen.add(item.roomId.toLowerCase());
    return { roomId: item.roomId, permission: item.permission };
  });
}

export function normalizeTokenForRpc(token: string): string {
  if (typeof token !== 'string' || !ANY_CASE_HEX_TOKEN_RE.test(token)) {
    throw new CustomerPortalAccessError(INVALID_PORTAL_ACCESS_MESSAGE);
  }
  return token.toLowerCase();
}

export function deriveDeterministicTaskId(operationId: string, index: number): string {
  const input = `sokubuy.customer-portal.task.v1:${operationId.toLowerCase()}:${index}`;
  const seeds = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35];
  const bytes = new Uint8Array(16);
  for (let lane = 0; lane < 4; lane++) {
    let hash = (seeds[lane] ^ ((index + 1) * 0x45d9f3b)) >>> 0;
    for (let i = 0; i < input.length; i++) {
      hash ^= input.charCodeAt(i) + ((lane + 1) * 31);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    hash ^= hash >>> 16;
    hash = Math.imul(hash, 0x7feb352d) >>> 0;
    hash ^= hash >>> 15;
    hash = Math.imul(hash, 0x846ca68b) >>> 0;
    hash ^= hash >>> 16;
    const offset = lane * 4;
    bytes[offset] = (hash >>> 24) & 0xff;
    bytes[offset + 1] = (hash >>> 16) & 0xff;
    bytes[offset + 2] = (hash >>> 8) & 0xff;
    bytes[offset + 3] = hash & 0xff;
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function validateItemName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || [...value].length > 300 || TEXT_CONTROLS_RE.test(value)) {
    throw new Error('请填写 1–300 个字符的商品名称，且不要包含控制字符。');
  }
  return value;
}

export function validateNote(value: unknown): string {
  if (typeof value !== 'string' || [...value].length > 2000 || NOTE_CONTROLS_RE.test(value)) {
    throw new Error('备注最多 2000 个字符，且不能包含无效控制字符。');
  }
  return value;
}

/** Validates canonical 64-character lowercase hexadecimal customer portal tokens. */
export function isValidCustomerPortalToken(value: string): boolean {
  return typeof value === 'string' && LOWER_HEX_TOKEN_RE.test(value);
}

export function validateManagerScope(scope: TaskManagementScope): void {
  if (!isUuid(scope.teamId) || !isUuid(scope.eventId) || !isUuid(scope.userId)) {
    throw new Error('团队、活动或账号编号无效。');
  }
}

export function chatPermissionInput(grants: CustomerPortalSetChatPermissionsInput['permissions']) {
  if (!Array.isArray(grants) || grants.length > 200) throw new Error('聊天室授权参数无效，请刷新后重试。');
  const seen = new Set<string>();
  return Array.from(grants, entry => {
    if (!entry || Object.keys(entry).length !== 2 || !isUuid(entry.roomId)
      || seen.has(entry.roomId.toLowerCase()) || !CHAT_PERMISSIONS.has(entry.permission)) {
      throw new Error('聊天室授权参数无效，请刷新后重试。');
    }
    seen.add(entry.roomId.toLowerCase());
    return { roomId: entry.roomId, permission: entry.permission };
  });
}

export function sameCustomerPortalNotice(a: CustomerPortalNoticeInput | CustomerPortalNoticeConfig | null | undefined,
  b: CustomerPortalNoticeInput | CustomerPortalNoticeConfig | null | undefined): boolean {
  if (a == null || b == null) return a == null && b == null;
  return a.enabled === b.enabled && a.title === b.title && a.body === b.body
    && (a.images?.length ?? 0) === (b.images?.length ?? 0)
    && (a.images ?? []).every((path, i) => path === b.images?.[i]);
}

export const chatImagePath = new RegExp(`^portal/(?:${imageUuidSegment}/){3}${imageUuidSegment}-[0-9a-f]{64}\\.(?:jpg|png|webp|gif)$`);

export function isCustomerPortalChatImagePath(value: unknown): value is string {
  return typeof value === 'string' && chatImagePath.test(value);
}
