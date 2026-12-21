import type { EventPriorityMode } from '../../domain/priority.ts';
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

export const TERMINAL_MANAGER_MESSAGES = new Set([
  '已存在同名客户，请从现有客户列表中选择。',
  '该客户已有生效中的分享链接，或此操作编号已使用，请刷新后核对或选择轮换链接。',
  '此操作编号已保存过其他内容，请刷新后核对。',
  '请核对客户信息、权限模式及有效期设置（有效期须晚于当前时间）。',
  '团队、活动或账号编号无效。',
  '操作编号无效，请重试。',
  '请选择有效的分享链接权限模式。',
  '客户编号无效。',
  '请填写 1–200 个字符的客户名称，且不要包含控制字符。',
  '请选择已有客户或输入新客户名称。',
  '请填写有效的链接过期时间。',
  '待轮换的分享链接编号无效，请刷新后重试。',
  '待轮换的分享链接版本号无效，请刷新后重试。',
  '分享链接更新参数无效，请刷新后重试。',
  '分享链接撤销参数无效，请刷新后重试。',
  '现场临时追加记录不支持生成或修改客户分享链接。',
]);

export const eventStatusLabels: Record<string, string> = {
  draft: '准备中',
  prepared: '已准备',
  active: '进行中',
  settling: '核对中',
  closed: '已结束',
  archived: '已归档',
};

export const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export const accessLabels: Record<CustomerPortalAccessMode, string> = {
  read_only: '只读查看',
  editable: '可编辑需求',
};

export const accessDescriptions: Record<CustomerPortalAccessMode, string> = {
  read_only: '客户只能查看需求与现场进度，不能修改。',
  editable: '客户可按字段规则新增、修改或撤回尚未执行的需求；社团名与摊位资料仍由团队维护。',
};

export const expiryLabels: Record<Expiry, string> = {
  '7d': '7 天',
  '30d': '30 天',
  none: '不设期限',
  custom: '自定义',
};

export const expiryDaysLabels: Record<ExpiryDaysChoice, string> = {
  '7d': '7 天',
  '30d': '30 天',
  none: '不设期限',
  custom: '自定义天数',
};

export const fieldModeLabels: Record<CustomerPortalFieldMode, string> = {
  hidden: '关闭',
  optional: '选填',
  required: '必填',
};

export const CONFIGURABLE_FIELDS: readonly {
  key: CustomerPortalConfigurableFieldKey;
  label: string;
  description: string;
}[] = [
  { key: 'referenceUnitPriceMinor', label: '参考单价', description: '客户填写商品预估单价' },
  { key: 'maxUnitPriceMinor', label: '单价上限', description: '客户可接受的最高买入单价' },
  { key: 'priority', label: '优先级', description: '高／普通／低购买优先级' },
  { key: 'note', label: '备注', description: '商品补充说明或规格要求' },
];

export const PRIORITY_FIELD_DESCRIPTIONS: Record<EventPriorityMode, string> = {
  five_tier: '必得／高／普通／低／随缘购买优先级',
  three_tier: '高／普通／低购买优先级',
  off: '当前活动已关闭优先级',
};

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

export function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? timeFormat.format(parsed) : '—';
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

export function resolveExpiry(choice: Expiry, custom: string): string | null {
  if (choice === 'none') return null;
  if (choice === 'custom') {
    const parsed = new Date(custom);
    if (!custom || !Number.isFinite(parsed.getTime())) throw new Error('请选择有效的到期时间。');
    if (parsed.getTime() <= Date.now() + 60_000) throw new Error('到期时间须晚于当前时间。');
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

export function validateNoticeInput(notice: CustomerPortalNoticeInput): string | null {
  if (!notice.enabled) return null;
  const title = notice.title.trim();
  const body = notice.body.trim();
  if (!title) return '开启告知说明时，请填写告知标题。';
  if ([...title].length > 120) return '告知标题最多 120 个字符。';
  if (!body && !notice.images?.length) return '请填写告知正文或添加附图。';
  if ([...body].length > 4000) return '告知正文最多 4000 个字符。';
  return null;
}

export function summarizeNoticeShort(
  notice: CustomerPortalNoticeConfig | CustomerPortalNoticeInput | null | undefined,
): string {
  if (!notice || !notice.enabled) return '未开启告知';
  const title = notice.title.trim();
  return title ? `已开启（${title}）` : '已开启告知';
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
  const trimmed = rawQuery.trim().toLowerCase();
  if (!trimmed) return true;
  const hintQuery = normalizeHintQuery(rawQuery);
  if (FULL_HEX_TOKEN_RE.test(hintQuery)) {
    return row.variant === 'hasToken' && row.token.toLowerCase() === hintQuery;
  }
  const customerName = (row.variant === 'orphan' ? row.link.customerName : row.customer.customerName).toLowerCase();
  if (customerName.includes(trimmed)) return true;
  if (row.link && hintQuery) {
    if (row.link.tokenHint.toLowerCase().includes(hintQuery)) return true;
    if (hintQuery.length >= 4 && row.link.tokenHint.toLowerCase() === hintQuery.slice(-4)) return true;
  }
  if (row.variant === 'hasToken' && hintQuery.length >= 8 && row.token.toLowerCase().includes(hintQuery)) {
    return true;
  }
  return false;
}

export function eventDetailSummary(event: CustomerPortalAuditEvent): string {
  const parts: string[] = [];
  const { taskIds, taskCount, accessMode } = event.details;
  const count = Array.isArray(taskIds)
    ? taskIds.length
    : typeof taskCount === 'number' && Number.isSafeInteger(taskCount) && taskCount >= 0
      ? taskCount
      : null;
  if (count !== null && count >= 0) parts.push(`${count} 项`);
  if (accessMode === 'read_only' || accessMode === 'editable') parts.push(accessLabels[accessMode]);
  const metadataSummary = summarizeBoothMetadataDetails(event.details, event.eventKind);
  if (metadataSummary) parts.push(metadataSummary);
  return parts.join(' · ');
}

export const chatPermissionLabels: Record<CustomerPortalChatPermission, string> = {
  none: '禁止',
  read: '仅查看',
  write: '可发言',
};

export const chatRoomKindLabels: Record<CustomerPortalChatRoomOption['kind'], string> = {
  main: '主聊天室',
  day: '活动日',
  venue: '场馆聊天室',
  custom: '展厅 / 自定义聊天室',
};

export function displayCustomerName(name: string | null | undefined): string {
  return name?.trim() || '未命名客户';
}
