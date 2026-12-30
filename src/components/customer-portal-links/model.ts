import type { EventPriorityMode } from '../../domain/priority.ts';
import type { SupportedLocale } from '../../i18n/index.ts';
import { stripPortalLangQuery } from '../../i18n/portal.ts';
import { parseCustomerPortalHash } from '../../lib/customer-portal/format.ts';
import { getTasksTranslator, type TasksMessageKey } from '../../i18n/tasks.ts';
import { type CustomerPortalLinkSummary, type CustomerPortalCustomerRow, type CustomerPortalNoticeConfig, type CustomerPortalEventSettings, DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, type CustomerPortalAccessMode, type CustomerPortalFieldMode, type CustomerPortalConfigurableFieldKey, type CustomerPortalLinksResponse, buildCustomerPortalUrl, CustomerPortalAccessError, CustomerPortalConflictError, CustomerPortalLockedError, type CustomerPortalFieldPolicy, cloneCustomerPortalFieldPolicy, type CustomerPortalNoticeInput, type CustomerPortalAuditEvent, type CustomerPortalChatPermission, type CustomerPortalChatRoomOption } from '../../lib/customer-portal.ts';
import type { ExpiryDaysChoice } from '../../lib/customer-portal-settings.ts';
import { summarizeBoothMetadataDetails } from '../../lib/portal-ai-policy-editor.ts';

export type PageTab = 'list' | 'intake' | 'history' | 'settings';
export type StatusFilter = 'all' | 'active' | 'none' | 'expired' | 'legacy' | 'orphan';
export type Expiry = '7d' | '30d' | 'none' | 'custom';
export type EditExpiry = 'keep' | Expiry;
export type OverrideChoice = 'inherit' | 'custom';

export type ConfirmTarget = {
  kind: 'rotate' | 'revoke';
  link: CustomerPortalLinkSummary;
  isOrphan?: boolean;
};
export type ConfirmOutcome = { ok: true } | { ok: false; message: string; terminal: boolean };
export type FeedbackBanner = {
  tone: 'ok' | 'info';
  message: string;
  linkId?: string;
  customerName?: string;
  copyUrl?: string;
  copyKey?: string;
  copyLabel?: string;
};

export type NormalCustomerEntry = {
  customer: CustomerPortalCustomerRow;
  link: CustomerPortalLinkSummary | null;
};

export type PortalListRow =
  | {
      key: string;
      variant: 'hasToken';
      customer: CustomerPortalCustomerRow;
      link: CustomerPortalLinkSummary;
      token: string;
      fullUrl: string | null;
    }
  | {
      key: string;
      variant: 'legacy';
      customer: CustomerPortalCustomerRow;
      link: CustomerPortalLinkSummary;
    }
  | {
      key: string;
      variant: 'none';
      customer: CustomerPortalCustomerRow;
      link: null;
    }
  | {
      key: string;
      variant: 'orphan';
      link: CustomerPortalLinkSummary;
    };

export const FIELD_TEMPORARY_SOURCE = 'stallrun.field.temporary';
export const DAY_MS = 24 * 60 * 60 * 1000;
export const EXPIRING_SOON_WINDOW_MS = 7 * DAY_MS;

export const DEFAULT_NOTICE_CONFIG: CustomerPortalNoticeConfig = {
  enabled: false,
  title: '',
  body: '',
  images: [],
  version: 0,
};

export const DEFAULT_EVENT_SETTINGS: CustomerPortalEventSettings = {
  configured: false,
  revision: 0,
  defaultAccessMode: 'read_only',
  defaultExpiryDays: 30,
  allowRealtimeImport: true,
  cutoffLocked: false,
  showProductQuickPresets: true,
  fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
  notice: DEFAULT_NOTICE_CONFIG,
  sourceProfileId: null,
  sourceProfileName: null,
  updatedAt: null,
};

const TERMINAL_MANAGER_MESSAGE_KEYS: readonly TasksMessageKey[] = [
  'cpmErrDuplicateCustomer',
  'cpmErrLinkConflict',
  'cpmErrOpIdUsed',
  'cpmErrCheckInput',
  'cpmErrInvalidIds',
  'cpmErrInvalidOpId',
  'cpmErrInvalidAccessMode',
  'cpmErrInvalidCustomerId',
  'cpmErrInvalidCustomerName',
  'cpmErrNeedCustomerChoice',
  'cpmErrInvalidExpiry',
  'cpmErrInvalidRotateId',
  'cpmErrInvalidRotateVer',
  'cpmErrInvalidUpdateParams',
  'cpmErrInvalidRevokeParams',
  'cpmErrWalkinUnsupported',
];

export const TERMINAL_MANAGER_MESSAGES = new Set([
  ...TERMINAL_MANAGER_MESSAGE_KEYS.map(key => getTasksTranslator('zh-CN')(key)),
  ...TERMINAL_MANAGER_MESSAGE_KEYS.map(key => getTasksTranslator('ja')(key)),
]);

export function getEventStatusLabels(locale: SupportedLocale = 'zh-CN'): Record<string, string> {
  const t = getTasksTranslator(locale);
  return {
    draft: t('cpmEventStatusDraft'),
    prepared: t('cpmEventStatusPrepared'),
    active: t('cpmEventStatusActive'),
    settling: t('cpmEventStatusSettling'),
    closed: t('cpmEventStatusClosed'),
    archived: t('cpmEventStatusArchived'),
  };
}

export const eventStatusLabels: Record<string, string> = getEventStatusLabels('zh-CN');

export const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const timeFormatJa = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const timeFormatEn = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function getAccessLabels(locale: SupportedLocale = 'zh-CN'): Record<CustomerPortalAccessMode, string> {
  const t = getTasksTranslator(locale);
  return {
    read_only: t('cpmAccessReadonly'),
    editable: t('cpmAccessEditable'),
  };
}

export const accessLabels: Record<CustomerPortalAccessMode, string> = getAccessLabels('zh-CN');

export function getAccessDescriptions(locale: SupportedLocale = 'zh-CN'): Record<CustomerPortalAccessMode, string> {
  const t = getTasksTranslator(locale);
  return {
    read_only: t('cpmAccessReadonlyHint'),
    editable: t('cpmAccessEditableHint'),
  };
}

export const accessDescriptions: Record<CustomerPortalAccessMode, string> = getAccessDescriptions('zh-CN');

export function getExpiryLabels(locale: SupportedLocale = 'zh-CN'): Record<Expiry, string> {
  const t = getTasksTranslator(locale);
  return {
    '7d': t('cpmExpiry7d'),
    '30d': t('cpmExpiry30d'),
    none: t('cpmExpiryNone'),
    custom: t('cpmExpiryCustom'),
  };
}

export const expiryLabels: Record<Expiry, string> = getExpiryLabels('zh-CN');

export function getExpiryDaysLabels(locale: SupportedLocale = 'zh-CN'): Record<ExpiryDaysChoice, string> {
  const t = getTasksTranslator(locale);
  return {
    '7d': t('cpmExpiry7d'),
    '30d': t('cpmExpiry30d'),
    none: t('cpmExpiryNone'),
    custom: t('cpmExpiryCustomDays'),
  };
}

export const expiryDaysLabels: Record<ExpiryDaysChoice, string> = getExpiryDaysLabels('zh-CN');

export function getFieldModeLabels(locale: SupportedLocale = 'zh-CN'): Record<CustomerPortalFieldMode, string> {
  const t = getTasksTranslator(locale);
  return {
    hidden: t('cpmFieldModeOff'),
    optional: t('cpmFieldModeOptional'),
    required: t('cpmFieldModeRequired'),
  };
}

export const fieldModeLabels: Record<CustomerPortalFieldMode, string> = getFieldModeLabels('zh-CN');

export function getConfigurableFields(locale: SupportedLocale = 'zh-CN'): readonly {
  key: CustomerPortalConfigurableFieldKey;
  label: string;
  description: string;
}[] {
  const t = getTasksTranslator(locale);
  return [
    { key: 'referenceUnitPriceMinor', label: t('commonReferenceUnitPrice'), description: t('cpmFieldRefPriceHint') },
    { key: 'maxUnitPriceMinor', label: t('commonMaxUnitPrice'), description: t('cpmFieldMaxPriceHint') },
    { key: 'priority', label: t('tmFiltPriorityLabel'), description: t('cpmFieldPriority3Hint') },
    { key: 'note', label: t('cpmFieldNoteLabel'), description: t('cpmFieldNoteHint') },
  ];
}

export const CONFIGURABLE_FIELDS = getConfigurableFields('zh-CN');

export function getPriorityFieldDescriptions(locale: SupportedLocale = 'zh-CN'): Record<EventPriorityMode, string> {
  const t = getTasksTranslator(locale);
  return {
    five_tier: t('cpmFieldPriority5Hint'),
    three_tier: t('cpmFieldPriority3Hint'),
    off: t('cpmFieldPriorityOffHint'),
  };
}

export const PRIORITY_FIELD_DESCRIPTIONS: Record<EventPriorityMode, string> = getPriorityFieldDescriptions('zh-CN');

export function readPortalLinkToken(link: CustomerPortalLinkSummary): string | null {
  const candidate = (link as CustomerPortalLinkSummary & { token?: string | null }).token;
  return typeof candidate === 'string' && candidate.length > 0 ? candidate : null;
}

export function buildPortalListRows(
  data: Pick<CustomerPortalLinksResponse, 'customers' | 'links'> | undefined,
  issuedTokensByLinkId: Readonly<Record<string, string>> = {},
  portalOrigin?: { origin: string; pathname: string },
): PortalListRow[] {
  if (!data) return [];
  const eligibleCustomers = data.customers.filter(
    customer => customer.sourceSystem !== FIELD_TEMPORARY_SOURCE,
  );
  const knownCustomerIds = new Set(eligibleCustomers.map(customer => customer.customerId));
  const linkById = new Map(data.links.map(link => [link.linkId, link]));

  const resolveUrl = (token: string): string | null => {
    if (portalOrigin) {
      try {
        return buildCustomerPortalUrl(portalOrigin.origin, portalOrigin.pathname, token);
      } catch {
        return null;
      }
    }
    return buildPortalUrlSafe(token);
  };

  const customerRows: PortalListRow[] = eligibleCustomers.map(customer => {
    const activeSummary =
      customer.activeLink && customer.activeLink.status !== 'revoked' ? customer.activeLink : null;
    const latestLink = activeSummary ? (linkById.get(activeSummary.linkId) ?? activeSummary) : null;
    const link = latestLink && latestLink.status !== 'revoked' ? latestLink : null;
    if (!link) {
      return {
        key: `customer:${customer.customerId}`,
        variant: 'none',
        customer,
        link: null,
      };
    }
    const effectiveToken = readPortalLinkToken(link) ?? issuedTokensByLinkId[link.linkId] ?? null;
    if (effectiveToken) {
      return {
        key: `customer:${customer.customerId}`,
        variant: 'hasToken',
        customer,
        link,
        token: effectiveToken,
        fullUrl: resolveUrl(effectiveToken),
      };
    }
    return {
      key: `customer:${customer.customerId}`,
      variant: 'legacy',
      customer,
      link,
    };
  });

  const orphanRows: PortalListRow[] = data.links
    .filter(link => link.status !== 'revoked' && !knownCustomerIds.has(link.customerId))
    .map(link => ({
      key: `orphan:${link.linkId}`,
      variant: 'orphan',
      link,
    }));

  return [...customerRows, ...orphanRows];
}

export function isTerminalManagerRejection(cause: unknown): boolean {
  if (
    cause instanceof CustomerPortalAccessError ||
    cause instanceof CustomerPortalConflictError ||
    cause instanceof CustomerPortalLockedError
  ) {
    return true;
  }
  return cause instanceof Error && TERMINAL_MANAGER_MESSAGES.has(cause.message);
}

export function formatTime(value: string | null | undefined, locale: SupportedLocale = 'zh-CN'): string {
  if (!value) return '—';
  const parsed = new Date(value);
  const formatter = locale === 'ja' ? timeFormatJa : locale === 'en' ? timeFormatEn : timeFormat;
  return Number.isFinite(parsed.getTime()) ? formatter.format(parsed) : '—';
}

export function isFuture(value: string | null | undefined): boolean {
  return Boolean(value) && new Date(value!).getTime() > Date.now() + 60_000;
}

export function isExpiringWithinDays(value: string | null | undefined, windowMs = EXPIRING_SOON_WINDOW_MS): boolean {
  if (!value) return false;
  const target = new Date(value).getTime();
  const now = Date.now();
  return Number.isFinite(target) && target > now && target <= now + windowMs;
}

export function resolveExpiry(choice: Expiry, custom: string, locale: SupportedLocale = 'zh-CN'): string | null {
  if (choice === 'none') return null;
  if (choice === 'custom') {
    const t = getTasksTranslator(locale);
    const parsed = new Date(custom);
    if (!custom || !Number.isFinite(parsed.getTime())) throw new Error(t('cpmChooseValidExpiryError'));
    if (parsed.getTime() <= Date.now() + 60_000) throw new Error(t('cpmExpiryFutureError'));
    return parsed.toISOString();
  }
  return new Date(Date.now() + (choice === '7d' ? 7 : 30) * DAY_MS).toISOString();
}

export function cloneFieldPolicy(policy: CustomerPortalFieldPolicy | null | undefined): CustomerPortalFieldPolicy {
  return cloneCustomerPortalFieldPolicy(policy);
}

export function toNoticeInput(
  notice: CustomerPortalNoticeConfig | CustomerPortalNoticeInput | null | undefined,
): CustomerPortalNoticeInput {
  return {
    enabled: Boolean(notice?.enabled),
    title: notice?.title ?? '',
    body: notice?.body ?? '',
    images: [...(notice?.images ?? [])],
  };
}

export function normalizeNoticeInput(notice: CustomerPortalNoticeInput): CustomerPortalNoticeInput {
  return {
    enabled: notice.enabled,
    title: notice.title.trim(),
    body: notice.body.trim(),
    images: [...(notice.images ?? [])],
  };
}

export function validateNoticeInput(notice: CustomerPortalNoticeInput, locale: SupportedLocale = 'zh-CN'): string | null {
  if (!notice.enabled) return null;
  const t = getTasksTranslator(locale);
  const title = notice.title.trim();
  const body = notice.body.trim();
  if (!title) return t('cpmNoticeTitleRequired');
  if ([...title].length > 120) return t('cpmNoticeTitleMaxLen');
  if (!body && !notice.images?.length) return t('cpmNoticeBodyRequired');
  if ([...body].length > 4000) return t('cpmNoticeBodyMaxLen');
  return null;
}

export function summarizeNoticeShort(
  notice: CustomerPortalNoticeConfig | CustomerPortalNoticeInput | null | undefined,
  locale: SupportedLocale = 'zh-CN',
): string {
  const t = getTasksTranslator(locale);
  if (!notice || !notice.enabled) return t('cpmNoticeOffSummary');
  const title = notice.title.trim();
  return title ? t('cpmNoticeOnWithTitle', { title }) : t('cpmNoticeOnGeneric');
}

export function errorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof DOMException && cause.name === 'AbortError') return '';
  return cause instanceof Error ? cause.message : fallback;
}

export function buildPortalUrlSafe(token: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return buildCustomerPortalUrl(window.location.origin, window.location.pathname, token);
  } catch {
    return null;
  }
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea selection copy.
    }
  }
  if (typeof document === 'undefined') return false;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '-1000px';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(area);
  area.value = '';
  return ok;
}

export const FULL_HEX_TOKEN_RE = /^[0-9a-f]{64}$/i;

export function normalizeHintQuery(rawQuery: string): string {
  const trimmed = rawQuery.trim().toLowerCase();
  if (!trimmed) return '';
  const portalIndex = trimmed.indexOf('#portal=');
  const afterHash = portalIndex >= 0 ? trimmed.slice(portalIndex + '#portal='.length) : trimmed;
  return afterHash.replace(/^[·.…\s]+/u, '');
}

export function matchesPortalRow(row: PortalListRow, rawQuery: string): boolean {
  const trimmed = rawQuery.trim();
  if (!trimmed) return true;
  // Handle short links before case folding. Invalid fragments must never fall through to suffix matching.
  const hashIndex = trimmed.indexOf('#');
  const hash = hashIndex >= 0 ? stripPortalLangQuery(trimmed.slice(hashIndex)) : '';
  const masked = /^#p\/····([0-9a-fA-F]{4})$/.exec(hash);
  if (masked) return row.link?.tokenHint.toLowerCase() === masked[1].toLowerCase();
  if (/^#p\//i.test(hash) || /^[A-Za-z0-9_-]{43}$/.test(trimmed)) {
    const token = parseCustomerPortalHash(hash || `#p/${trimmed}`);
    return token !== null && row.variant === 'hasToken' && row.token.toLowerCase() === token;
  }
  const hintQuery = normalizeHintQuery(hash || trimmed);
  if (FULL_HEX_TOKEN_RE.test(hintQuery)) {
    return row.variant === 'hasToken' && row.token.toLowerCase() === hintQuery;
  }
  const customerName = (row.variant === 'orphan' ? row.link.customerName : row.customer.customerName).toLowerCase();
  if (customerName.includes(trimmed.toLowerCase())) return true;
  if (row.link && hintQuery) {
    if (row.link.tokenHint.toLowerCase().includes(hintQuery)) return true;
    if (hintQuery.length >= 4 && row.link.tokenHint.toLowerCase() === hintQuery.slice(-4)) return true;
  }
  if (row.variant === 'hasToken' && hintQuery.length >= 8 && row.token.toLowerCase().includes(hintQuery)) {
    return true;
  }
  return false;
}

export function eventDetailSummary(event: CustomerPortalAuditEvent, locale: SupportedLocale = 'zh-CN'): string {
  const t = getTasksTranslator(locale);
  const localizedAccessLabels = getAccessLabels(locale);
  const parts: string[] = [];
  const { taskIds, taskCount, accessMode } = event.details;
  const count = Array.isArray(taskIds)
    ? taskIds.length
    : typeof taskCount === 'number' && Number.isSafeInteger(taskCount) && taskCount >= 0
      ? taskCount
      : null;
  if (count !== null && count >= 0) parts.push(`${count} ${t('commonItemsUnit')}`);
  if (accessMode === 'read_only' || accessMode === 'editable') parts.push(localizedAccessLabels[accessMode]);
  const metadataSummary = summarizeBoothMetadataDetails(event.details, event.eventKind);
  if (metadataSummary) parts.push(metadataSummary);
  return parts.join(' · ');
}

export function getChatPermissionLabels(locale: SupportedLocale = 'zh-CN'): Record<CustomerPortalChatPermission, string> {
  const t = getTasksTranslator(locale);
  return {
    none: t('cprPermNone'),
    read: t('cprPermRead'),
    write: t('cprPermWrite'),
  };
}

export const chatPermissionLabels: Record<CustomerPortalChatPermission, string> = getChatPermissionLabels('zh-CN');

export function getChatRoomKindLabels(locale: SupportedLocale = 'zh-CN'): Record<CustomerPortalChatRoomOption['kind'], string> {
  const t = getTasksTranslator(locale);
  return {
    main: t('cpmRoomMain'),
    day: t('cpmRoomDay'),
    venue: t('cpmRoomVenue'),
    custom: t('cpmRoomCustom'),
  };
}

export const chatRoomKindLabels: Record<CustomerPortalChatRoomOption['kind'], string> = getChatRoomKindLabels('zh-CN');

export function displayCustomerName(name: string | null | undefined, locale: SupportedLocale = 'zh-CN'): string {
  return name?.trim() || getTasksTranslator(locale)('cpmUnnamedCustomer');
}
