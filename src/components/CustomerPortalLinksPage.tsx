import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Bell,
  Bookmark,
  Check,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Layers,
  Link2,
  ListTodo,
  MoreHorizontal,
  Pencil,
  Plus,
  ReceiptText,
  RotateCw,
  Save,
  Search,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  buildCustomerPortalUrl,
  createCustomerPortalLink,
  CustomerPortalAccessError,
  CustomerPortalConflictError,
  CustomerPortalLockedError,
  DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
  deleteCustomerPortalProfile,
  loadCustomerPortalLinks,
  portalEventKindLabel,
  revokeCustomerPortalLink,
  sameCustomerPortalFieldPolicy,
  sameCustomerPortalNotice,
  saveCustomerPortalProfile,
  summarizePortalFieldPolicy,
  updateCustomerPortalEventSettings,
  updateCustomerPortalLink,
  type CustomerPortalAccessMode,
  type CustomerPortalAuditEvent,
  type CustomerPortalConfigurableFieldKey,
  type CustomerPortalCustomerRow,
  type CustomerPortalEventSettings,
  type CustomerPortalFieldMode,
  type CustomerPortalFieldPolicy,
  type CustomerPortalLinkSummary,
  type CustomerPortalLinksResponse,
  type CustomerPortalNoticeConfig,
  type CustomerPortalNoticeInput,
  type CustomerPortalOverrideMode,
  type CustomerPortalProfile,
} from '../lib/customer-portal.ts';
import { operationId } from '../lib/id.ts';
import type { TaskManagementScope } from '../lib/task-management.ts';
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  SegmentedControl,
  SegmentedControlItem,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '../ui/index.ts';
import './customer-portal-links.css';

export type CustomerPortalLinksPageProps = {
  scope: TaskManagementScope;
  eventName: string;
  eventStatus?: string;
  onOpenTasks?: () => void;
  onOpenReconciliation?: () => void;
};

type PageTab = 'list' | 'history' | 'settings';
type StatusFilter = 'all' | 'active' | 'none' | 'expired' | 'legacy' | 'orphan';
type Expiry = '7d' | '30d' | 'none' | 'custom';
type EditExpiry = 'keep' | Expiry;
type ExpiryDaysChoice = '7d' | '30d' | 'none' | 'custom';
type OverrideChoice = 'inherit' | 'custom';

type ConfirmTarget = {
  kind: 'rotate' | 'revoke';
  link: CustomerPortalLinkSummary;
  isOrphan?: boolean;
};
type ConfirmOutcome = { ok: true } | { ok: false; message: string; terminal: boolean };
type FeedbackBanner = {
  tone: 'ok' | 'info';
  message: string;
  linkId?: string;
  customerName?: string;
};

type NormalCustomerEntry = {
  customer: CustomerPortalCustomerRow;
  link: CustomerPortalLinkSummary | null;
};

type ProfileDraftSeed = {
  name?: string;
  description?: string;
  isDefault?: boolean;
  accessMode: CustomerPortalAccessMode;
  defaultExpiryDays: number | null;
  fieldPolicy: CustomerPortalFieldPolicy;
  notice: CustomerPortalNoticeInput;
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

const FIELD_TEMPORARY_SOURCE = 'stallrun.field.temporary';
const DAY_MS = 24 * 60 * 60 * 1000;
const EXPIRING_SOON_WINDOW_MS = 7 * DAY_MS;

const DEFAULT_NOTICE_CONFIG: CustomerPortalNoticeConfig = {
  enabled: false,
  title: '',
  body: '',
  version: 0,
};

const DEFAULT_EVENT_SETTINGS: CustomerPortalEventSettings = {
  configured: false,
  revision: 0,
  defaultAccessMode: 'read_only',
  defaultExpiryDays: 30,
  fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
  notice: DEFAULT_NOTICE_CONFIG,
  sourceProfileId: null,
  sourceProfileName: null,
  updatedAt: null,
};

const TERMINAL_MANAGER_MESSAGES = new Set([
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

const eventStatusLabels: Record<string, string> = {
  draft: '准备中',
  prepared: '已准备',
  active: '进行中',
  settling: '核对中',
  closed: '已结束',
  archived: '已归档',
};

const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const accessLabels: Record<CustomerPortalAccessMode, string> = {
  read_only: '只读查看',
  editable: '可编辑需求',
};

const accessDescriptions: Record<CustomerPortalAccessMode, string> = {
  read_only: '客户只能查看需求与现场进度，不能修改。',
  editable: '客户可按字段规则新增、修改或撤回尚未执行的需求；社团名与摊位资料仍由团队维护。',
};

const expiryLabels: Record<Expiry, string> = {
  '7d': '7 天',
  '30d': '30 天',
  none: '不设期限',
  custom: '自定义',
};

const expiryDaysLabels: Record<ExpiryDaysChoice, string> = {
  '7d': '7 天',
  '30d': '30 天',
  none: '不设期限',
  custom: '自定义天数',
};

const fieldModeLabels: Record<CustomerPortalFieldMode, string> = {
  hidden: '关闭',
  optional: '选填',
  required: '必填',
};

const CONFIGURABLE_FIELDS: readonly {
  key: CustomerPortalConfigurableFieldKey;
  label: string;
  description: string;
}[] = [
  { key: 'referenceUnitPriceMinor', label: '参考单价', description: '客户填写商品预估单价' },
  { key: 'maxUnitPriceMinor', label: '单价上限', description: '客户可接受的最高买入单价' },
  { key: 'priority', label: '优先级', description: '高／普通／低购买优先级' },
  { key: 'note', label: '备注', description: '商品补充说明或规格要求' },
];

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

function isTerminalManagerRejection(cause: unknown): boolean {
  if (
    cause instanceof CustomerPortalAccessError ||
    cause instanceof CustomerPortalConflictError ||
    cause instanceof CustomerPortalLockedError
  ) {
    return true;
  }
  return cause instanceof Error && TERMINAL_MANAGER_MESSAGES.has(cause.message);
}

function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? timeFormat.format(parsed) : '—';
}

function isFuture(value: string | null | undefined): boolean {
  return Boolean(value) && new Date(value!).getTime() > Date.now() + 60_000;
}

function isExpiringWithinDays(value: string | null | undefined, windowMs = EXPIRING_SOON_WINDOW_MS): boolean {
  if (!value) return false;
  const target = new Date(value).getTime();
  const now = Date.now();
  return Number.isFinite(target) && target > now && target <= now + windowMs;
}

function localInputValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function resolveExpiry(choice: Expiry, custom: string): string | null {
  if (choice === 'none') return null;
  if (choice === 'custom') {
    const parsed = new Date(custom);
    if (!custom || !Number.isFinite(parsed.getTime())) throw new Error('请选择有效的到期时间。');
    if (parsed.getTime() <= Date.now() + 60_000) throw new Error('到期时间须晚于当前时间。');
    return parsed.toISOString();
  }
  return new Date(Date.now() + (choice === '7d' ? 7 : 30) * DAY_MS).toISOString();
}

function cloneFieldPolicy(policy: CustomerPortalFieldPolicy | null | undefined): CustomerPortalFieldPolicy {
  const source = policy ?? DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY;
  return {
    allowAdd: source.allowAdd,
    allowRemove: source.allowRemove,
    referenceUnitPriceMinor: source.referenceUnitPriceMinor,
    maxUnitPriceMinor: source.maxUnitPriceMinor,
    priority: source.priority,
    note: source.note,
  };
}

function toNoticeInput(
  notice: CustomerPortalNoticeConfig | CustomerPortalNoticeInput | null | undefined,
): CustomerPortalNoticeInput {
  return {
    enabled: Boolean(notice?.enabled),
    title: notice?.title ?? '',
    body: notice?.body ?? '',
  };
}

function normalizeNoticeInput(notice: CustomerPortalNoticeInput): CustomerPortalNoticeInput {
  return {
    enabled: notice.enabled,
    title: notice.title.trim(),
    body: notice.body.trim(),
  };
}

function validateNoticeInput(notice: CustomerPortalNoticeInput): string | null {
  if (!notice.enabled) return null;
  const title = notice.title.trim();
  const body = notice.body.trim();
  if (!title) return '开启告知说明时，请填写告知标题。';
  if ([...title].length > 120) return '告知标题最多 120 个字符。';
  if (!body) return '开启告知说明时，请填写告知正文内容。';
  if ([...body].length > 4000) return '告知正文最多 4000 个字符。';
  return null;
}

function expiryDaysToState(days: number | null): { choice: ExpiryDaysChoice; customDays: string } {
  if (days === null) return { choice: 'none', customDays: '14' };
  if (days === 7) return { choice: '7d', customDays: '14' };
  if (days === 30) return { choice: '30d', customDays: '14' };
  return { choice: 'custom', customDays: String(days) };
}

function resolveExpiryDays(choice: ExpiryDaysChoice, customDays: string): number | null {
  if (choice === 'none') return null;
  if (choice === '7d') return 7;
  if (choice === '30d') return 30;
  const trimmed = customDays.trim();
  if (!/^\d+$/.test(trimmed)) throw new Error('请填写 1 至 365 之间的整数天数。');
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 365) {
    throw new Error('自定义默认有效期须为 1 至 365 天。');
  }
  return parsed;
}

function tryResolveExpiryDays(choice: ExpiryDaysChoice, customDays: string): number | null | 'invalid' {
  try {
    return resolveExpiryDays(choice, customDays);
  } catch {
    return 'invalid';
  }
}

function formatExpiryDaysLabel(days: number | null): string {
  return days === null ? '不设期限' : `${days} 天`;
}

function defaultExpiryDaysToLinkExpiry(days: number | null): { expiry: Expiry; custom: string } {
  if (days === null) {
    return { expiry: 'none', custom: localInputValue(new Date(Date.now() + 14 * DAY_MS)) };
  }
  if (days === 7) {
    return { expiry: '7d', custom: localInputValue(new Date(Date.now() + 14 * DAY_MS)) };
  }
  if (days === 30) {
    return { expiry: '30d', custom: localInputValue(new Date(Date.now() + 14 * DAY_MS)) };
  }
  return { expiry: 'custom', custom: localInputValue(new Date(Date.now() + days * DAY_MS)) };
}

function summarizeNoticeShort(
  notice: CustomerPortalNoticeConfig | CustomerPortalNoticeInput | null | undefined,
): string {
  if (!notice || !notice.enabled) return '未开启告知';
  const title = notice.title.trim();
  return title ? `已开启（${title}）` : '已开启告知';
}

function errorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof DOMException && cause.name === 'AbortError') return '';
  return cause instanceof Error ? cause.message : fallback;
}

function buildPortalUrlSafe(token: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return buildCustomerPortalUrl(window.location.origin, window.location.pathname, token);
  } catch {
    return null;
  }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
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

const FULL_HEX_TOKEN_RE = /^[0-9a-f]{64}$/i;

function normalizeHintQuery(rawQuery: string): string {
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

function eventDetailSummary(event: CustomerPortalAuditEvent): string {
  const parts: string[] = [];
  const { taskIds, taskCount, accessMode } = event.details;
  const count = Array.isArray(taskIds)
    ? taskIds.length
    : typeof taskCount === 'number' && Number.isSafeInteger(taskCount) && taskCount >= 0
      ? taskCount
      : null;
  if (count !== null && count >= 0) parts.push(`${count} 项`);
  if (accessMode === 'read_only' || accessMode === 'editable') parts.push(accessLabels[accessMode]);
  return parts.join(' · ');
}

function LinkOverrideBadges({ link }: { link: CustomerPortalLinkSummary }) {
  const hasFieldOverride = link.fieldPolicyOverride != null;
  const noticeOverride = link.noticeOverride ?? null;
  if (!hasFieldOverride && !noticeOverride) return null;
  return (
    <>
      {hasFieldOverride && (
        <span className="portal-page__badge" data-tone="override" title={summarizePortalFieldPolicy(link.fieldPolicyOverride!)}>
          自定义字段
        </span>
      )}
      {noticeOverride && (
        <span
          className="portal-page__badge"
          data-tone={noticeOverride.enabled ? 'override' : 'neutral'}
          title={noticeOverride.enabled ? noticeOverride.title : '此链接已关闭告知弹窗'}
        >
          {noticeOverride.enabled ? '自定义告知' : '已关闭告知'}
        </span>
      )}
    </>
  );
}

/* --------------------------------------------------------------------------
   Shared Form Controls: Expiry, DefaultExpiryDays, Access, FieldPolicy, Notice
   -------------------------------------------------------------------------- */
function ExpiryControl({
  value,
  onChange,
  custom,
  onCustomChange,
  includeKeep,
  keepLabel,
  idPrefix,
}: {
  value: EditExpiry;
  onChange: (value: EditExpiry) => void;
  custom: string;
  onCustomChange: (value: string) => void;
  includeKeep?: boolean;
  keepLabel?: string;
  idPrefix: string;
}) {
  return (
    <div className="portal-page__field">
      <span id={`${idPrefix}-expiry`}>有效期</span>
      <div className="portal-page__segmented-scroll">
        <SegmentedControl<EditExpiry>
          aria-labelledby={`${idPrefix}-expiry`}
          size="sm"
          scene="crisp"
          value={value}
          onValueChange={onChange}
        >
          {includeKeep && <SegmentedControlItem value="keep">{keepLabel ?? '保持不变'}</SegmentedControlItem>}
          {(Object.keys(expiryLabels) as Expiry[]).map(key => (
            <SegmentedControlItem key={key} value={key}>
              {expiryLabels[key]}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>
      {value === 'custom' && (
        <label className="portal-page__field">
          <span>到期时间（本机时区）</span>
          <input
            type="datetime-local"
            value={custom}
            min={localInputValue(new Date(Date.now() + 5 * 60_000))}
            onChange={event => onCustomChange(event.currentTarget.value)}
          />
        </label>
      )}
      {value === 'none' && (
        <small className="portal-page__hint">活动结束或完成结算后，客户仍只能查看，不能再修改。</small>
      )}
    </div>
  );
}

function DefaultExpiryDaysControl({
  value,
  onChange,
  customDays,
  onCustomDaysChange,
  idPrefix,
  label = '默认有效期',
  disabled = false,
}: {
  value: ExpiryDaysChoice;
  onChange: (value: ExpiryDaysChoice) => void;
  customDays: string;
  onCustomDaysChange: (value: string) => void;
  idPrefix: string;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <div className="portal-page__field">
      <span id={`${idPrefix}-default-expiry`}>{label}</span>
      <div className="portal-page__segmented-scroll">
        <SegmentedControl<ExpiryDaysChoice>
          aria-labelledby={`${idPrefix}-default-expiry`}
          size="sm"
          scene="crisp"
          disabled={disabled}
          value={value}
          onValueChange={onChange}
        >
          {(Object.keys(expiryDaysLabels) as ExpiryDaysChoice[]).map(key => (
            <SegmentedControlItem key={key} value={key}>
              {expiryDaysLabels[key]}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>
      {value === 'custom' && (
        <div className="portal-page__days-input-row">
          <input
            id={`${idPrefix}-custom-days`}
            type="number"
            inputMode="numeric"
            min={1}
            max={365}
            step={1}
            disabled={disabled}
            value={customDays}
            aria-label="自定义默认有效天数"
            onChange={event => onCustomDaysChange(event.currentTarget.value)}
          />
          <span className="portal-page__days-suffix">天（1–365）</span>
        </div>
      )}
      {value === 'none' && (
        <small className="portal-page__hint">活动结束或完成结算后，客户仍只能查看，不能再修改。</small>
      )}
    </div>
  );
}

function AccessControl({
  value,
  onChange,
  idPrefix,
  label = '客户权限',
  disabled = false,
}: {
  value: CustomerPortalAccessMode;
  onChange: (value: CustomerPortalAccessMode) => void;
  idPrefix: string;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <div className="portal-page__field">
      <span id={`${idPrefix}-access`}>{label}</span>
      <SegmentedControl<CustomerPortalAccessMode>
        aria-labelledby={`${idPrefix}-access`}
        size="sm"
        scene="crisp"
        fullWidth
        disabled={disabled}
        value={value}
        onValueChange={onChange}
      >
        <SegmentedControlItem value="read_only">{accessLabels.read_only}</SegmentedControlItem>
        <SegmentedControlItem value="editable">{accessLabels.editable}</SegmentedControlItem>
      </SegmentedControl>
      <small className="portal-page__hint">{accessDescriptions[value]}</small>
    </div>
  );
}

function FieldPolicyEditor({
  value,
  onChange,
  accessMode,
  idPrefix,
  compact = false,
  disabled = false,
}: {
  value: CustomerPortalFieldPolicy;
  onChange: (next: CustomerPortalFieldPolicy) => void;
  accessMode?: CustomerPortalAccessMode;
  idPrefix: string;
  compact?: boolean;
  disabled?: boolean;
}) {
  return (
    <div className="portal-page__policy-editor" data-compact={compact || undefined}>
      <div className="portal-page__subblock-head">
        <div>
          <strong>字段与操作规则</strong>
          <p className="portal-page__hint">控制客户在可编辑模式下可执行的操作与表单可见／必填字段。</p>
        </div>
        <span className="portal-page__fixed-pill">商品名称、需求数量维持必填</span>
      </div>

      {accessMode === 'read_only' && (
        <div className="portal-page__soft-callout" role="note">
          当前权限为「只读查看」，以下字段与操作规则会在切换为「可编辑需求」时生效，仍可预先配置。
        </div>
      )}

      <div className="portal-page__switch-grid">
        <label className="portal-page__switch-card" data-checked={value.allowAdd || undefined}>
          <span className="portal-page__switch-text">
            <strong>允许客户新增需求</strong>
            <small>关闭后客户页面将隐藏新增入口，仅可查看或修改既有需求。</small>
          </span>
          <span className="portal-page__toggle">
            <input
              type="checkbox"
              disabled={disabled}
              checked={value.allowAdd}
              onChange={event => onChange({ ...value, allowAdd: event.currentTarget.checked })}
            />
            <span className="portal-page__toggle-track" aria-hidden="true" />
          </span>
        </label>

        <label className="portal-page__switch-card" data-checked={value.allowRemove || undefined}>
          <span className="portal-page__switch-text">
            <strong>允许客户撤回需求</strong>
            <small>关闭后客户不能自行撤回需求，仍可修改尚未锁定的需求。</small>
          </span>
          <span className="portal-page__toggle">
            <input
              type="checkbox"
              disabled={disabled}
              checked={value.allowRemove}
              onChange={event => onChange({ ...value, allowRemove: event.currentTarget.checked })}
            />
            <span className="portal-page__toggle-track" aria-hidden="true" />
          </span>
        </label>
      </div>

      <div className="portal-page__policy-rows">
        {CONFIGURABLE_FIELDS.map(field => {
          const mode = value[field.key];
          const labelId = `${idPrefix}-field-${field.key}`;
          return (
            <div key={field.key} className="portal-page__policy-row" data-mode={mode}>
              <div className="portal-page__policy-row-text">
                <strong id={labelId}>{field.label}</strong>
                <small>{field.description}</small>
              </div>
              <SegmentedControl<CustomerPortalFieldMode>
                aria-labelledby={labelId}
                size="sm"
                scene="crisp"
                disabled={disabled}
                value={mode}
                onValueChange={nextMode => onChange({ ...value, [field.key]: nextMode })}
              >
                {(['hidden', 'optional', 'required'] as CustomerPortalFieldMode[]).map(option => (
                  <SegmentedControlItem key={option} value={option}>
                    {fieldModeLabels[option]}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            </div>
          );
        })}
      </div>

      <small className="portal-page__hint">
        设为「关闭」后，客户表单将隐藏该字段且服务端拒绝写入；设为「必填」后，客户新增或编辑需求时必须填写。
      </small>
    </div>
  );
}

function NoticeEditor({
  value,
  onChange,
  version,
  idPrefix,
  compact = false,
  disableHint,
  disabled = false,
}: {
  value: CustomerPortalNoticeInput;
  onChange: (next: CustomerPortalNoticeInput) => void;
  version?: number;
  idPrefix: string;
  compact?: boolean;
  disableHint?: string;
  disabled?: boolean;
}) {
  const hasPreview = Boolean(value.title.trim() || value.body.trim());
  const versionTag = typeof version === 'number' && version > 0 ? `第 v${version} 版` : null;

  return (
    <div className="portal-page__notice-editor" data-compact={compact || undefined}>
      <div className="portal-page__notice-toggle-row">
        <label className="portal-page__switch-inline" htmlFor={`${idPrefix}-notice-enabled`}>
          <span className="portal-page__toggle">
            <input
              id={`${idPrefix}-notice-enabled`}
              type="checkbox"
              disabled={disabled}
              checked={value.enabled}
              onChange={event => onChange({ ...value, enabled: event.currentTarget.checked })}
            />
            <span className="portal-page__toggle-track" aria-hidden="true" />
          </span>
          <span className="portal-page__switch-text">
            <strong>客户打开链接时弹出告知说明</strong>
            <small>适合说明截单时间、结算规则、限购或联络方式，客户确认阅读后可随时在顶栏重看。</small>
          </span>
        </label>
        {versionTag && (
          <span className="portal-page__badge ui-num" data-tone="info">
            {versionTag}
          </span>
        )}
      </div>

      {!value.enabled && disableHint && <p className="portal-page__hint">{disableHint}</p>}

      {value.enabled && (
        <div className="portal-page__notice-fields">
          <div className="portal-page__field">
            <div className="portal-page__field-label-row">
              <label htmlFor={`${idPrefix}-notice-title`}>告知标题</label>
              <span className="portal-page__char-count ui-num">{[...value.title].length} / 120</span>
            </div>
            <input
              id={`${idPrefix}-notice-title`}
              value={value.title}
              disabled={disabled}
              placeholder="例如：填写前请先确认以下事项"
              onChange={event => onChange({ ...value, title: event.currentTarget.value })}
            />
          </div>

          <div className="portal-page__field">
            <div className="portal-page__field-label-row">
              <label htmlFor={`${idPrefix}-notice-body`}>告知正文</label>
              <span className="portal-page__char-count ui-num">{[...value.body].length} / 4000</span>
            </div>
            <textarea
              id={`${idPrefix}-notice-body`}
              value={value.body}
              disabled={disabled}
              rows={compact ? 4 : 5}
              placeholder="可填写截单时间、汇率与结算方式、限购规则、修改截止说明等，支持换行…"
              onChange={event => onChange({ ...value, body: event.currentTarget.value })}
            />
          </div>

          <small className="portal-page__hint">
            修改告知内容并保存后，已阅读过的客户再次打开链接时会重新看到新版说明。
          </small>

          {hasPreview && (
            <div className="portal-page__notice-preview" aria-label="客户弹窗实时预览">
              <div className="portal-page__notice-preview-head">
                <span>
                  <Bell size={13} aria-hidden="true" />
                  客户弹窗预览
                </span>
                {versionTag && <span className="ui-num">{versionTag}</span>}
              </div>
              <strong className="portal-page__notice-preview-title">
                {value.title.trim() || '（未填写标题）'}
              </strong>
              <div className="portal-page__notice-preview-body">
                {value.body.trim() || '（未填写正文内容）'}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* --------------------------------------------------------------------------
   Generate Share Link Dialog (Crisp Modal)
   -------------------------------------------------------------------------- */
function GenerateDialog({
  open,
  onClose,
  scope,
  entries,
  preselectCustomerId,
  eventSettings,
  isTeamMember,
  teamProfiles,
  onCreated,
  onDuplicateWithoutToken,
  onRefresh,
}: {
  open: boolean;
  onClose: () => void;
  scope: TaskManagementScope;
  entries: readonly NormalCustomerEntry[];
  preselectCustomerId?: string;
  eventSettings: CustomerPortalEventSettings;
  isTeamMember: boolean;
  teamProfiles: readonly CustomerPortalProfile[];
  onCreated: (token: string | null, link: CustomerPortalLinkSummary) => void;
  onDuplicateWithoutToken: () => void;
  onRefresh: () => void;
}) {
  const id = useId();
  const eligible = useMemo(() => entries.filter(entry => !entry.link), [entries]);
  const [source, setSource] = useState<'existing' | 'new'>(() => (eligible.length ? 'existing' : 'new'));
  const [customerId, setCustomerId] = useState(() =>
    preselectCustomerId && eligible.some(entry => entry.customer.customerId === preselectCustomerId)
      ? preselectCustomerId
      : (eligible[0]?.customer.customerId ?? ''),
  );
  const [pickerQuery, setPickerQuery] = useState('');
  const [newName, setNewName] = useState('');
  const [accessMode, setAccessMode] = useState<CustomerPortalAccessMode>(eventSettings.defaultAccessMode);
  const [expiry, setExpiry] = useState<Expiry>(() => defaultExpiryDaysToLinkExpiry(eventSettings.defaultExpiryDays).expiry);
  const [custom, setCustom] = useState(() => defaultExpiryDaysToLinkExpiry(eventSettings.defaultExpiryDays).custom);
  const [overrideMode, setOverrideMode] = useState<OverrideChoice>('inherit');
  const [customPolicy, setCustomPolicy] = useState<CustomerPortalFieldPolicy>(() =>
    cloneFieldPolicy(eventSettings.fieldPolicy),
  );
  const [customNotice, setCustomNotice] = useState<CustomerPortalNoticeInput>(() =>
    toNoticeInput(eventSettings.notice),
  );
  const [selectedProfileId, setSelectedProfileId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const request = useRef<AbortController>(undefined);
  const attempt = useRef<{ key: string; id: string; expiresAt: string | null }>(undefined);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const eventSettingsRef = useRef(eventSettings);
  eventSettingsRef.current = eventSettings;
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    attempt.current = undefined;
    const defaults = eventSettingsRef.current;
    const mappedExpiry = defaultExpiryDaysToLinkExpiry(defaults.defaultExpiryDays);
    setError('');
    setPickerQuery('');
    setNewName('');
    setAccessMode(defaults.defaultAccessMode);
    setExpiry(mappedExpiry.expiry);
    setCustom(mappedExpiry.custom);
    setOverrideMode('inherit');
    setCustomPolicy(cloneFieldPolicy(defaults.fieldPolicy));
    setCustomNotice(toNoticeInput(defaults.notice));
    setSelectedProfileId('');
    const unlinked = entriesRef.current.filter(entry => !entry.link);
    if (preselectCustomerId && unlinked.some(entry => entry.customer.customerId === preselectCustomerId)) {
      setSource('existing');
      setCustomerId(preselectCustomerId);
    } else if (unlinked.length > 0) {
      setSource('existing');
      setCustomerId(unlinked[0]!.customer.customerId);
    } else {
      setSource('new');
      setCustomerId('');
    }
  }, [open, preselectCustomerId]);

  useEffect(() => () => request.current?.abort(), []);

  const filteredEntries = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(entry => entry.customer.customerName.toLowerCase().includes(q));
  }, [entries, pickerQuery]);

  const selectableFilteredEntries = useMemo(
    () => filteredEntries.filter(entry => !entry.link),
    [filteredEntries],
  );

  const hasValidExistingSelection =
    source === 'existing' &&
    Boolean(customerId) &&
    selectableFilteredEntries.some(entry => entry.customer.customerId === customerId);

  useEffect(() => {
    if (!open || source !== 'existing') return;
    if (selectableFilteredEntries.some(entry => entry.customer.customerId === customerId)) return;
    const nextId = selectableFilteredEntries[0]?.customer.customerId ?? '';
    if (customerId !== nextId) setCustomerId(nextId);
  }, [open, source, selectableFilteredEntries, customerId]);

  function applyTeamProfile(profileId: string) {
    const profile = teamProfiles.find(item => item.profileId === profileId);
    if (!profile) return;
    const mappedExpiry = defaultExpiryDaysToLinkExpiry(profile.defaultExpiryDays);
    setAccessMode(profile.accessMode);
    setExpiry(mappedExpiry.expiry);
    setCustom(mappedExpiry.custom);
    setCustomPolicy(cloneFieldPolicy(profile.fieldPolicy));
    setCustomNotice(toNoticeInput(profile.notice));
    setError('');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || submitting.current) return;
    setError('');
    const name = newName.trim();
    if (source === 'existing' && !hasValidExistingSelection) {
      setError('请选择一位客户。');
      return;
    }
    if (source === 'new' && !name) {
      setError('请填写客户名称。');
      return;
    }
    const normalizedNotice = overrideMode === 'custom' ? normalizeNoticeInput(customNotice) : null;
    if (normalizedNotice) {
      const noticeErr = validateNoticeInput(normalizedNotice);
      if (noticeErr) {
        setError(noticeErr);
        return;
      }
    }
    const key = JSON.stringify([
      source,
      source === 'existing' ? customerId : name,
      accessMode,
      expiry,
      expiry === 'custom' ? custom : '',
      overrideMode,
      overrideMode === 'custom' ? customPolicy : null,
      normalizedNotice,
    ]);
    let expiresAt: string | null;
    let opId: string;
    if (attempt.current?.key === key) {
      ({ id: opId, expiresAt } = attempt.current);
    } else {
      try {
        expiresAt = resolveExpiry(expiry, custom);
      } catch (cause) {
        setError(errorMessage(cause, '请核对有效期。'));
        return;
      }
      opId = operationId();
      attempt.current = { key, id: opId, expiresAt };
    }
    const controller = new AbortController();
    request.current = controller;
    submitting.current = true;
    setBusy(true);
    try {
      const result = await createCustomerPortalLink(
        scope,
        {
          ...(source === 'existing' ? { customerId } : { customerName: name }),
          accessMode,
          expiresAt,
          ...(overrideMode === 'custom'
            ? {
                fieldPolicyOverride: customPolicy,
                noticeOverride: normalizedNotice,
              }
            : {}),
        },
        opId,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      attempt.current = undefined;
      const resolvedToken = result.token ?? readPortalLinkToken(result.link);
      if (result.duplicate && !resolvedToken) {
        onDuplicateWithoutToken();
      } else {
        onCreated(resolvedToken, result.link);
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (isTerminalManagerRejection(cause)) attempt.current = undefined;
      if (cause instanceof CustomerPortalConflictError) onRefresh();
      setError(errorMessage(cause, '暂时无法生成分享链接，请稍后重试。'));
    } finally {
      if (request.current === controller) request.current = undefined;
      submitting.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (!next && !busy) onClose();
      }}
    >
      <DialogContent size={overrideMode === 'custom' ? 'lg' : 'md'} scene="crisp" closeLabel="关闭新增分享链接">
        <form className="portal-page__form" onSubmit={submit} noValidate>
          <DialogHeader>
            <DialogTitle>新增客户分享链接</DialogTitle>
            <DialogDescription>
              已自动带入本活动默认权限与有效期；生成后可在列表中随时查看完整网址、一键复制或调整设置。
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="portal-page__dialog-body">
            <div className="portal-page__field">
              <span id={`${id}-source`}>选择方式</span>
              <SegmentedControl<'existing' | 'new'>
                aria-labelledby={`${id}-source`}
                size="sm"
                scene="crisp"
                fullWidth
                value={source}
                onValueChange={value => {
                  setSource(value);
                  setError('');
                }}
              >
                <SegmentedControlItem value="existing">已有客户</SegmentedControlItem>
                <SegmentedControlItem value="new">输入新客户名</SegmentedControlItem>
              </SegmentedControl>
            </div>

            {source === 'existing' ? (
              <div className="portal-page__field">
                {entries.length > 6 && (
                  <div className="portal-page__search">
                    <Search size={14} aria-hidden="true" />
                    <input
                      type="search"
                      value={pickerQuery}
                      placeholder="筛选已有客户名称…"
                      aria-label="筛选已有客户名称"
                      onChange={event => setPickerQuery(event.currentTarget.value)}
                    />
                    {pickerQuery && (
                      <button
                        type="button"
                        className="portal-page__search-clear"
                        aria-label="清除客户筛选"
                        onClick={() => setPickerQuery('')}
                      >
                        <X size={13} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                )}
                <fieldset className="portal-page__radio-list">
                  <legend className="portal-page__sr">选择客户</legend>
                  {entries.length === 0 && (
                    <p className="portal-page__hint">暂无可选的已有客户，可切换为「输入新客户名」。</p>
                  )}
                  {entries.length > 0 && filteredEntries.length === 0 && (
                    <p className="portal-page__hint">没有匹配的客户名称。</p>
                  )}
                  {filteredEntries.map(({ customer, link }) => {
                    const disabled = Boolean(link);
                    const summaryLabel =
                      customer.taskCount === 0 && !link
                        ? '团队已有客户 · 本活动暂无需求'
                        : [customer.sourceSystem, `${customer.taskCount} 项需求`].filter(Boolean).join(' · ');
                    return (
                      <label
                        key={customer.customerId}
                        className="portal-page__radio"
                        data-disabled={disabled || undefined}
                        data-checked={(!disabled && customerId === customer.customerId) || undefined}
                      >
                        <input
                          type="radio"
                          name={`${id}-customer`}
                          value={customer.customerId}
                          disabled={disabled}
                          checked={!disabled && customerId === customer.customerId}
                          onChange={() => {
                            setCustomerId(customer.customerId);
                            setError('');
                          }}
                        />
                        <span className="portal-page__radio-main">
                          <strong>{customer.customerName}</strong>
                          <small className="ui-num">
                            {summaryLabel}
                            {disabled ? ' · 已有链接，请在列表中复制或重新生成' : ''}
                          </small>
                        </span>
                      </label>
                    );
                  })}
                </fieldset>
              </div>
            ) : (
              <label className="portal-page__field">
                <span>客户名称</span>
                <input
                  value={newName}
                  maxLength={80}
                  placeholder="例如 山田さん"
                  onChange={event => {
                    setNewName(event.currentTarget.value);
                    setError('');
                  }}
                />
                <small className="portal-page__hint">
                  新客户会加入本活动的客户名单，之后可在任务管理中继续使用。
                </small>
              </label>
            )}

            <AccessControl value={accessMode} onChange={setAccessMode} idPrefix={id} />
            <ExpiryControl
              value={expiry}
              onChange={value => setExpiry(value as Expiry)}
              custom={custom}
              onCustomChange={setCustom}
              idPrefix={id}
            />

            <div className="portal-page__override-section">
              <div className="portal-page__field">
                <span id={`${id}-override-mode`}>字段规则与告知说明</span>
                <SegmentedControl<OverrideChoice>
                  aria-labelledby={`${id}-override-mode`}
                  size="sm"
                  scene="crisp"
                  fullWidth
                  value={overrideMode}
                  onValueChange={next => {
                    setOverrideMode(next);
                    setError('');
                  }}
                >
                  <SegmentedControlItem value="inherit">沿用本活动默认规则</SegmentedControlItem>
                  <SegmentedControlItem value="custom">为此链接单独设置</SegmentedControlItem>
                </SegmentedControl>
              </div>

              {overrideMode === 'inherit' ? (
                <div className="portal-page__inherit-summary">
                  <div>
                    <strong>字段规则：</strong>
                    <span>{summarizePortalFieldPolicy(eventSettings.fieldPolicy)}</span>
                  </div>
                  <div>
                    <strong>客户告知：</strong>
                    <span>{summarizeNoticeShort(eventSettings.notice)}</span>
                  </div>
                </div>
              ) : (
                <div className="portal-page__override-panel">
                  {isTeamMember && teamProfiles.length > 0 && (
                    <div className="portal-page__profile-apply-bar">
                      <label htmlFor={`${id}-quick-profile`}>从团队设定档带入</label>
                      <div className="portal-page__profile-apply-controls">
                        <select
                          id={`${id}-quick-profile`}
                          value={selectedProfileId}
                          onChange={event => setSelectedProfileId(event.currentTarget.value)}
                        >
                          <option value="">选择团队设定档…</option>
                          {teamProfiles.map(profile => (
                            <option key={profile.profileId} value={profile.profileId}>
                              {profile.name}
                              {profile.isDefault ? '（团队默认）' : ''}
                            </option>
                          ))}
                        </select>
                        <Button
                          variant="secondary"
                          size="sm"
                          scene="crisp"
                          disabled={!selectedProfileId}
                          onClick={() => applyTeamProfile(selectedProfileId)}
                        >
                          带入
                        </Button>
                      </div>
                    </div>
                  )}

                  <FieldPolicyEditor
                    value={customPolicy}
                    onChange={setCustomPolicy}
                    accessMode={accessMode}
                    idPrefix={`${id}-gen-policy`}
                    compact
                  />
                  <div className="portal-page__divider" />
                  <NoticeEditor
                    value={customNotice}
                    onChange={setCustomNotice}
                    idPrefix={`${id}-gen-notice`}
                    compact
                    disableHint="关闭后将覆盖本活动默认告知，此客户打开链接时不会看到弹窗。"
                  />
                </div>
              )}
            </div>

            {error && (
              <p className="portal-page__error" role="alert">
                {error}
              </p>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" size="md" scene="crisp" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="md"
              scene="crisp"
              loading={busy}
              disabled={busy || (source === 'existing' && !hasValidExistingSelection)}
            >
              <Link2 size={14} aria-hidden="true" />
              {busy ? '正在生成…' : '生成分享链接'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* --------------------------------------------------------------------------
   Barrier-Free Rotate & Revoke Confirmation Dialog (No 4-Char Typing Puzzle)
   -------------------------------------------------------------------------- */
function ConfirmDialog({
  confirm,
  onClose,
  onConfirm,
}: {
  confirm: ConfirmTarget | null;
  onClose: () => void;
  onConfirm: (confirm: ConfirmTarget, opId: string, expiresAt: string | null) => Promise<ConfirmOutcome>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const attempt = useRef<{ key: string; id: string; expiresAt: string | null }>(undefined);
  const link = confirm?.link;
  const rotate = confirm?.kind === 'rotate';
  const extendsExpiry = Boolean(rotate && link?.expiresAt && !isFuture(link.expiresAt));

  useEffect(() => {
    attempt.current = undefined;
    setError('');
  }, [confirm]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!confirm || busy || submitting.current) return;
    const key = `${confirm.kind}:${confirm.link.linkId}:${confirm.link.revision}`;
    let opId: string;
    let expiresAt: string | null;
    if (attempt.current?.key === key) {
      ({ id: opId, expiresAt } = attempt.current);
    } else {
      opId = operationId();
      expiresAt =
        confirm.kind === 'rotate'
          ? !confirm.link.expiresAt
            ? null
            : isFuture(confirm.link.expiresAt)
              ? confirm.link.expiresAt
              : new Date(Date.now() + 30 * DAY_MS).toISOString()
          : null;
      attempt.current = { key, id: opId, expiresAt };
    }
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      const outcome = await onConfirm(confirm, opId, expiresAt);
      if (outcome.ok) {
        attempt.current = undefined;
        onClose();
      } else {
        if (outcome.terminal) attempt.current = undefined;
        if (outcome.message) setError(outcome.message);
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={Boolean(confirm)}
      onOpenChange={next => {
        if (!next && !busy) onClose();
      }}
    >
      <DialogContent size="sm" scene="crisp" closeLabel="取消">
        <form onSubmit={submit} className="portal-page__confirm" noValidate>
          <DialogHeader>
            <DialogTitle>{rotate ? '重新生成分享链接？' : '删除／撤销分享链接？'}</DialogTitle>
            <DialogDescription>
              {rotate
                ? `将为「${link?.customerName ?? ''}」生成一条新的专属分享链接。`
                : `撤销后，「${link?.customerName ?? ''}」当前的分享链接将立即失效。`}
            </DialogDescription>
          </DialogHeader>

          {link && (
            <div className="portal-page__confirm-target" data-kind={confirm?.kind}>
              <AlertTriangle size={16} aria-hidden="true" />
              <div>
                <strong>{link.customerName}</strong>
                <span>
                  链接末 4 位 <code className="ui-mono">{link.tokenHint}</code>
                </span>
              </div>
            </div>
          )}

          <ul className="portal-page__confirm-points">
            {rotate ? (
              <>
                <li>旧链接将立即停止生效，此前持有旧链接的人无法再打开清单。</li>
                <li>新链接生成后可随时在列表中查看完整网址与一键复制。</li>
                <li>该客户名下的既有需求与购买记录不会受影响。</li>
                {extendsExpiry && <li>原有效期已过，新链接的有效期将顺延为 30 天。</li>}
              </>
            ) : (
              <>
                <li>此链接将立即失效，客户无法再通过原网址访问清单。</li>
                <li>该客户名下的既有任务与现场购买记录不会被删除。</li>
                {!confirm?.isOrphan && <li>需要时可随时重新为该客户生成新链接。</li>}
              </>
            )}
          </ul>

          {error && (
            <p className="portal-page__error" role="alert">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button variant="ghost" size="md" scene="crisp" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button
              type="submit"
              variant={rotate ? 'primary' : 'danger'}
              size="md"
              scene="crisp"
              loading={busy}
              disabled={busy}
            >
              {rotate ? '重新生成链接' : '撤销链接'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* --------------------------------------------------------------------------
   Adjust Access Mode, Expiry, Field Policy & Notice Dialog
   -------------------------------------------------------------------------- */
function SettingsDialog({
  link,
  scope,
  eventSettings,
  isTeamMember,
  teamProfiles,
  onClose,
  onSaved,
  onRefresh,
}: {
  link: CustomerPortalLinkSummary | null;
  scope: TaskManagementScope;
  eventSettings: CustomerPortalEventSettings;
  isTeamMember: boolean;
  teamProfiles: readonly CustomerPortalProfile[];
  onClose: () => void;
  onSaved: (link: CustomerPortalLinkSummary) => void;
  onRefresh: () => void;
}) {
  const id = useId();
  const keepable = !link?.expiresAt || isFuture(link.expiresAt);
  const [accessMode, setAccessMode] = useState<CustomerPortalAccessMode>(link?.accessMode ?? 'read_only');
  const [expiry, setExpiry] = useState<EditExpiry>(keepable ? 'keep' : '30d');
  const [custom, setCustom] = useState(() => localInputValue(new Date(Date.now() + 14 * DAY_MS)));
  const [policyChoice, setPolicyChoice] = useState<OverrideChoice>('inherit');
  const [customPolicy, setCustomPolicy] = useState<CustomerPortalFieldPolicy>(() =>
    cloneFieldPolicy(eventSettings.fieldPolicy),
  );
  const [noticeChoice, setNoticeChoice] = useState<OverrideChoice>('inherit');
  const [customNotice, setCustomNotice] = useState<CustomerPortalNoticeInput>(() =>
    toNoticeInput(eventSettings.notice),
  );
  const [selectedProfileId, setSelectedProfileId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const request = useRef<AbortController>(undefined);
  const attempt = useRef<{ key: string; id: string; expiresAt: string | null }>(undefined);
  const eventSettingsRef = useRef(eventSettings);
  eventSettingsRef.current = eventSettings;

  useEffect(() => {
    attempt.current = undefined;
    setError('');
    setSelectedProfileId('');
    if (!link) return;
    const defaults = eventSettingsRef.current;
    setAccessMode(link.accessMode);
    setExpiry(!link.expiresAt || isFuture(link.expiresAt) ? 'keep' : '30d');
    setCustom(localInputValue(new Date(Date.now() + 14 * DAY_MS)));
    const hasPolicyOverride = link.fieldPolicyOverride != null;
    setPolicyChoice(hasPolicyOverride ? 'custom' : 'inherit');
    setCustomPolicy(cloneFieldPolicy(link.fieldPolicyOverride ?? defaults.fieldPolicy));
    const hasNoticeOverride = link.noticeOverride != null;
    setNoticeChoice(hasNoticeOverride ? 'custom' : 'inherit');
    setCustomNotice(toNoticeInput(link.noticeOverride ?? defaults.notice));
  }, [link]);

  useEffect(() => () => request.current?.abort(), []);

  function applyTeamProfile(profileId: string) {
    const profile = teamProfiles.find(item => item.profileId === profileId);
    if (!profile) return;
    setAccessMode(profile.accessMode);
    setPolicyChoice('custom');
    setCustomPolicy(cloneFieldPolicy(profile.fieldPolicy));
    setNoticeChoice('custom');
    setCustomNotice(toNoticeInput(profile.notice));
    setError('');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!link || busy || submitting.current) return;
    setError('');

    const hadPolicyOverride = link.fieldPolicyOverride != null;
    const policyMode: CustomerPortalOverrideMode =
      policyChoice === 'inherit'
        ? hadPolicyOverride
          ? 'inherit'
          : 'keep'
        : hadPolicyOverride && sameCustomerPortalFieldPolicy(customPolicy, link.fieldPolicyOverride!)
          ? 'keep'
          : 'custom';

    const trimmedNotice = normalizeNoticeInput(customNotice);
    if (noticeChoice === 'custom') {
      const noticeErr = validateNoticeInput(trimmedNotice);
      if (noticeErr) {
        setError(noticeErr);
        return;
      }
    }

    const hadNoticeOverride = link.noticeOverride != null;
    const noticeMode: CustomerPortalOverrideMode =
      noticeChoice === 'inherit'
        ? hadNoticeOverride
          ? 'inherit'
          : 'keep'
        : hadNoticeOverride && sameCustomerPortalNotice(trimmedNotice, link.noticeOverride!)
          ? 'keep'
          : 'custom';

    const key = JSON.stringify([
      link.linkId,
      link.revision,
      accessMode,
      expiry,
      expiry === 'custom' ? custom : '',
      policyMode,
      policyMode === 'custom' ? customPolicy : null,
      noticeMode,
      noticeMode === 'custom' ? trimmedNotice : null,
    ]);

    let expiresAt: string | null;
    let opId: string;
    if (attempt.current?.key === key) {
      ({ id: opId, expiresAt } = attempt.current);
    } else {
      try {
        expiresAt = expiry === 'keep' ? link.expiresAt : resolveExpiry(expiry, custom);
      } catch (cause) {
        setError(errorMessage(cause, '请核对有效期。'));
        return;
      }
      if (
        accessMode === link.accessMode &&
        expiresAt === link.expiresAt &&
        policyMode === 'keep' &&
        noticeMode === 'keep'
      ) {
        setError('设置没有变化。');
        return;
      }
      opId = operationId();
      attempt.current = { key, id: opId, expiresAt };
    }

    const controller = new AbortController();
    request.current = controller;
    submitting.current = true;
    setBusy(true);
    try {
      const updated = await updateCustomerPortalLink(
        scope,
        {
          linkId: link.linkId,
          expectedRevision: link.revision,
          accessMode,
          expiresAt,
          policyMode,
          ...(policyMode === 'custom' ? { fieldPolicyOverride: customPolicy } : {}),
          noticeMode,
          ...(noticeMode === 'custom' ? { noticeOverride: trimmedNotice } : {}),
        },
        opId,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      attempt.current = undefined;
      onSaved(updated);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (isTerminalManagerRejection(cause)) attempt.current = undefined;
      if (cause instanceof CustomerPortalConflictError || cause instanceof CustomerPortalLockedError) onRefresh();
      setError(errorMessage(cause, '暂时无法更新链接设置，请稍后重试。'));
    } finally {
      if (request.current === controller) request.current = undefined;
      submitting.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <Dialog
      open={Boolean(link)}
      onOpenChange={next => {
        if (!next && !busy) onClose();
      }}
    >
      <DialogContent size="lg" scene="crisp" closeLabel="关闭链接设置">
        <form onSubmit={submit} className="portal-page__form" noValidate>
          <DialogHeader>
            <DialogTitle>调整链接设置</DialogTitle>
            <DialogDescription>
              {link ? (
                <>
                  {link.customerName} · 链接末 4 位 <span className="ui-mono">{link.tokenHint}</span>
                  。调整权限、到期时间、字段规则或告知说明不会改变链接网址本身。
                </>
              ) : null}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="portal-page__dialog-body">
            {isTeamMember && teamProfiles.length > 0 && (
              <div className="portal-page__profile-apply-bar">
                <label htmlFor={`${id}-settings-profile`}>从团队设定档带入规则</label>
                <div className="portal-page__profile-apply-controls">
                  <select
                    id={`${id}-settings-profile`}
                    value={selectedProfileId}
                    onChange={event => setSelectedProfileId(event.currentTarget.value)}
                  >
                    <option value="">选择团队设定档…</option>
                    {teamProfiles.map(profile => (
                      <option key={profile.profileId} value={profile.profileId}>
                        {profile.name}
                        {profile.isDefault ? '（团队默认）' : ''}
                      </option>
                    ))}
                  </select>
                  <Button
                    variant="secondary"
                    size="sm"
                    scene="crisp"
                    disabled={!selectedProfileId}
                    onClick={() => applyTeamProfile(selectedProfileId)}
                  >
                    带入
                  </Button>
                </div>
              </div>
            )}

            <AccessControl value={accessMode} onChange={setAccessMode} idPrefix={id} />
            <ExpiryControl
              value={expiry}
              onChange={setExpiry}
              custom={custom}
              onCustomChange={setCustom}
              idPrefix={id}
              includeKeep={keepable}
              keepLabel={link?.expiresAt ? `保持（至 ${formatTime(link.expiresAt)}）` : '保持不设期限'}
            />

            <div className="portal-page__override-section">
              <div className="portal-page__field">
                <span id={`${id}-link-policy-mode`}>字段规则</span>
                <SegmentedControl<OverrideChoice>
                  aria-labelledby={`${id}-link-policy-mode`}
                  size="sm"
                  scene="crisp"
                  fullWidth
                  value={policyChoice}
                  onValueChange={next => {
                    setPolicyChoice(next);
                    setError('');
                  }}
                >
                  <SegmentedControlItem value="inherit">沿用活动默认</SegmentedControlItem>
                  <SegmentedControlItem value="custom">单独自定义</SegmentedControlItem>
                </SegmentedControl>
              </div>
              {policyChoice === 'inherit' ? (
                <div className="portal-page__inherit-summary">
                  <div>
                    <strong>当前活动默认：</strong>
                    <span>{summarizePortalFieldPolicy(eventSettings.fieldPolicy)}</span>
                  </div>
                </div>
              ) : (
                <div className="portal-page__override-panel">
                  <FieldPolicyEditor
                    value={customPolicy}
                    onChange={setCustomPolicy}
                    accessMode={accessMode}
                    idPrefix={`${id}-edit-policy`}
                    compact
                  />
                </div>
              )}
            </div>

            <div className="portal-page__override-section">
              <div className="portal-page__field">
                <span id={`${id}-link-notice-mode`}>客户告知说明</span>
                <SegmentedControl<OverrideChoice>
                  aria-labelledby={`${id}-link-notice-mode`}
                  size="sm"
                  scene="crisp"
                  fullWidth
                  value={noticeChoice}
                  onValueChange={next => {
                    setNoticeChoice(next);
                    setError('');
                  }}
                >
                  <SegmentedControlItem value="inherit">沿用活动默认</SegmentedControlItem>
                  <SegmentedControlItem value="custom">单独自定义</SegmentedControlItem>
                </SegmentedControl>
              </div>
              {noticeChoice === 'inherit' ? (
                <div className="portal-page__inherit-summary">
                  <div>
                    <strong>当前活动默认：</strong>
                    <span>{summarizeNoticeShort(eventSettings.notice)}</span>
                  </div>
                </div>
              ) : (
                <div className="portal-page__override-panel">
                  <NoticeEditor
                    value={customNotice}
                    onChange={setCustomNotice}
                    version={link?.noticeOverride?.version}
                    idPrefix={`${id}-edit-notice`}
                    compact
                    disableHint="关闭后将覆盖本活动默认告知，此客户打开链接时不会看到告知弹窗。"
                  />
                </div>
              )}
            </div>

            {error && (
              <p className="portal-page__error" role="alert">
                {error}
              </p>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" size="md" scene="crisp" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button type="submit" variant="primary" size="md" scene="crisp" loading={busy} disabled={busy}>
              保存设置
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* --------------------------------------------------------------------------
   Team Profile Create / Edit Dialog
   -------------------------------------------------------------------------- */
function ProfileEditorDialog({
  open,
  editingProfile,
  latestProfile,
  seedDraft,
  scope,
  onClose,
  onSaved,
  onRefresh,
}: {
  open: boolean;
  editingProfile: CustomerPortalProfile | null;
  latestProfile: CustomerPortalProfile | null;
  seedDraft: ProfileDraftSeed | null;
  scope: TaskManagementScope;
  onClose: () => void;
  onSaved: (profile: CustomerPortalProfile, isNew: boolean) => void;
  onRefresh: () => void;
}) {
  const id = useId();
  const [baseProfile, setBaseProfile] = useState<CustomerPortalProfile | null>(editingProfile);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  const [accessMode, setAccessMode] = useState<CustomerPortalAccessMode>('read_only');
  const [expiryChoice, setExpiryChoice] = useState<ExpiryDaysChoice>('30d');
  const [customDays, setCustomDays] = useState('14');
  const [fieldPolicy, setFieldPolicy] = useState<CustomerPortalFieldPolicy>(() =>
    cloneFieldPolicy(DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY),
  );
  const [notice, setNotice] = useState<CustomerPortalNoticeInput>(() => toNoticeInput(DEFAULT_NOTICE_CONFIG));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [hadConflict, setHadConflict] = useState(false);
  const submitting = useRef(false);
  const request = useRef<AbortController>(undefined);
  const attempt = useRef<{ key: string; id: string }>(undefined);
  const wasOpenRef = useRef(false);

  const loadFromProfile = useCallback((profile: CustomerPortalProfile) => {
    const expiryState = expiryDaysToState(profile.defaultExpiryDays);
    setBaseProfile(profile);
    setName(profile.name);
    setDescription(profile.description);
    setIsDefault(profile.isDefault);
    setAccessMode(profile.accessMode);
    setExpiryChoice(expiryState.choice);
    setCustomDays(expiryState.customDays);
    setFieldPolicy(cloneFieldPolicy(profile.fieldPolicy));
    setNotice(toNoticeInput(profile.notice));
    setHadConflict(false);
    setError('');
    attempt.current = undefined;
  }, []);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    attempt.current = undefined;
    setHadConflict(false);
    setError('');
    if (editingProfile) {
      loadFromProfile(editingProfile);
    } else if (seedDraft) {
      const expiryState = expiryDaysToState(seedDraft.defaultExpiryDays);
      setBaseProfile(null);
      setName(seedDraft.name ?? '');
      setDescription(seedDraft.description ?? '');
      setIsDefault(Boolean(seedDraft.isDefault));
      setAccessMode(seedDraft.accessMode);
      setExpiryChoice(expiryState.choice);
      setCustomDays(expiryState.customDays);
      setFieldPolicy(cloneFieldPolicy(seedDraft.fieldPolicy));
      setNotice(toNoticeInput(seedDraft.notice));
    } else {
      setBaseProfile(null);
      setName('');
      setDescription('');
      setIsDefault(false);
      setAccessMode('read_only');
      setExpiryChoice('30d');
      setCustomDays('14');
      setFieldPolicy(cloneFieldPolicy(DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY));
      setNotice(toNoticeInput(DEFAULT_NOTICE_CONFIG));
    }
  }, [open, editingProfile, seedDraft, loadFromProfile]);

  useEffect(() => () => request.current?.abort(), []);

  const archivedExternally = Boolean(baseProfile && !latestProfile);
  const versionChanged = Boolean(baseProfile && latestProfile && latestProfile.revision !== baseProfile.revision);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || submitting.current || archivedExternally) return;
    setError('');

    const trimmedName = name.trim();
    const trimmedDescription = description.trim();
    if (!trimmedName) {
      setError('请填写设定档名称。');
      return;
    }
    if ([...trimmedName].length > 80) {
      setError('设定档名称最多 80 个字符。');
      return;
    }
    if ([...trimmedDescription].length > 300) {
      setError('设定档说明最多 300 个字符。');
      return;
    }

    let defaultExpiryDays: number | null;
    try {
      defaultExpiryDays = resolveExpiryDays(expiryChoice, customDays);
    } catch (cause) {
      setError(errorMessage(cause, '请核对默认有效期天数。'));
      return;
    }

    const normalizedNotice = normalizeNoticeInput(notice);
    const noticeErr = validateNoticeInput(normalizedNotice);
    if (noticeErr) {
      setError(noticeErr);
      return;
    }

    const key = JSON.stringify([
      baseProfile?.profileId ?? null,
      baseProfile?.revision ?? null,
      trimmedName,
      trimmedDescription,
      isDefault,
      accessMode,
      defaultExpiryDays,
      fieldPolicy,
      normalizedNotice,
    ]);

    let opId: string;
    if (attempt.current?.key === key) {
      opId = attempt.current.id;
    } else {
      opId = operationId();
      attempt.current = { key, id: opId };
    }

    const controller = new AbortController();
    request.current = controller;
    submitting.current = true;
    setBusy(true);
    try {
      const saved = await saveCustomerPortalProfile(
        scope,
        {
          ...(baseProfile
            ? { profileId: baseProfile.profileId, expectedRevision: baseProfile.revision }
            : {}),
          name: trimmedName,
          description: trimmedDescription,
          isDefault,
          accessMode,
          defaultExpiryDays,
          fieldPolicy,
          notice: normalizedNotice,
        },
        opId,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      attempt.current = undefined;
      onSaved(saved, !baseProfile);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (isTerminalManagerRejection(cause)) attempt.current = undefined;
      if (cause instanceof CustomerPortalConflictError) {
        setHadConflict(true);
        onRefresh();
      }
      setError(errorMessage(cause, '暂时无法保存团队设定档，请稍后重试。'));
    } finally {
      if (request.current === controller) request.current = undefined;
      submitting.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (!next && !busy) onClose();
      }}
    >
      <DialogContent size="lg" scene="crisp" closeLabel="关闭设定档编辑">
        <form className="portal-page__form" onSubmit={submit} noValidate>
          <DialogHeader>
            <DialogTitle>
              {baseProfile ? '编辑团队设定档' : seedDraft ? '另存为团队设定档' : '新建团队设定档'}
            </DialogTitle>
            <DialogDescription>
              团队设定档可在任意活动中一键套用，修改设定档不会自动覆盖已保存的活动默认规则或既有链接。
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="portal-page__dialog-body">
            {archivedExternally && (
              <div className="portal-page__error portal-page__error-row" role="alert">
                <span>该设定档已被其他成员归档，无法继续覆盖保存。可关闭此弹窗后重新新建设定档。</span>
              </div>
            )}

            {!archivedExternally && (hadConflict || versionChanged) && (
              <div className="portal-page__error portal-page__error-row" role="alert">
                <span>
                  {versionChanged && latestProfile
                    ? `该设定档已更新至 v${latestProfile.revision}，你的未保存输入仍保留在下方。`
                    : '该设定档刚刚被其他成员更新，正在刷新最新版本…'}
                </span>
                {versionChanged && latestProfile && (
                  <div className="portal-page__banner-actions">
                    <Button
                      variant="secondary"
                      size="sm"
                      scene="crisp"
                      disabled={busy}
                      onClick={() => loadFromProfile(latestProfile)}
                    >
                      载入最新版
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      scene="crisp"
                      disabled={busy}
                      onClick={() => {
                        setBaseProfile(latestProfile);
                        setHadConflict(false);
                        setError('');
                        attempt.current = undefined;
                      }}
                    >
                      保留草稿覆盖 v{latestProfile.revision}
                    </Button>
                  </div>
                )}
              </div>
            )}

            <div className="portal-page__form-grid-2">
              <div className="portal-page__field">
                <div className="portal-page__field-label-row">
                  <label htmlFor={`${id}-profile-name`}>设定档名称</label>
                  <span className="portal-page__char-count ui-num">{[...name].length} / 80</span>
                </div>
                <input
                  id={`${id}-profile-name`}
                  value={name}
                  disabled={busy || archivedExternally}
                  placeholder="例如：标准预售可自助补单模板"
                  onChange={event => {
                    setName(event.currentTarget.value);
                    setError('');
                  }}
                />
              </div>

              <div className="portal-page__field">
                <div className="portal-page__field-label-row">
                  <label htmlFor={`${id}-profile-desc`}>简短说明（选填）</label>
                  <span className="portal-page__char-count ui-num">{[...description].length} / 300</span>
                </div>
                <input
                  id={`${id}-profile-desc`}
                  value={description}
                  disabled={busy || archivedExternally}
                  placeholder="例如：适用于大型即卖会前期收集需求"
                  onChange={event => {
                    setDescription(event.currentTarget.value);
                    setError('');
                  }}
                />
              </div>
            </div>

            <label className="portal-page__switch-card" data-checked={isDefault || undefined}>
              <span className="portal-page__switch-text">
                <strong>设为团队默认设定档</strong>
                <small>新活动尚未单独保存默认规则时，会在设置页顶部提示一键套用此设定档。</small>
              </span>
              <span className="portal-page__toggle">
                <input
                  type="checkbox"
                  disabled={busy || archivedExternally}
                  checked={isDefault}
                  onChange={event => setIsDefault(event.currentTarget.checked)}
                />
                <span className="portal-page__toggle-track" aria-hidden="true" />
              </span>
            </label>

            <div className="portal-page__form-grid-2">
              <AccessControl
                value={accessMode}
                onChange={setAccessMode}
                idPrefix={`${id}-prof`}
                label="默认客户权限"
                disabled={busy || archivedExternally}
              />
              <DefaultExpiryDaysControl
                value={expiryChoice}
                onChange={setExpiryChoice}
                customDays={customDays}
                onCustomDaysChange={setCustomDays}
                idPrefix={`${id}-prof`}
                disabled={busy || archivedExternally}
              />
            </div>

            <div className="portal-page__divider" />

            <FieldPolicyEditor
              value={fieldPolicy}
              onChange={setFieldPolicy}
              accessMode={accessMode}
              idPrefix={`${id}-prof-policy`}
              compact
              disabled={busy || archivedExternally}
            />

            <div className="portal-page__divider" />

            <NoticeEditor
              value={notice}
              onChange={setNotice}
              version={baseProfile?.notice.version}
              idPrefix={`${id}-prof-notice`}
              compact
              disabled={busy || archivedExternally}
            />

            {error && (
              <p className="portal-page__error" role="alert">
                {error}
              </p>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" size="md" scene="crisp" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="md"
              scene="crisp"
              loading={busy}
              disabled={busy || archivedExternally || versionChanged}
            >
              <Save size={14} aria-hidden="true" />
              {baseProfile ? '保存设定档' : '创建设定档'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* --------------------------------------------------------------------------
   Delete (Archive) Team Profile Confirmation Dialog
   -------------------------------------------------------------------------- */
function DeleteProfileConfirmDialog({
  profile,
  latestProfile,
  scope,
  onClose,
  onDeleted,
  onRefresh,
}: {
  profile: CustomerPortalProfile | null;
  latestProfile: CustomerPortalProfile | null;
  scope: TaskManagementScope;
  onClose: () => void;
  onDeleted: (profile: CustomerPortalProfile) => void;
  onRefresh: () => void;
}) {
  const [baseProfile, setBaseProfile] = useState<CustomerPortalProfile | null>(profile);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [hadConflict, setHadConflict] = useState(false);
  const submitting = useRef(false);
  const request = useRef<AbortController>(undefined);
  const attempt = useRef<{ key: string; id: string }>(undefined);

  useEffect(() => {
    setBaseProfile(profile);
    attempt.current = undefined;
    setHadConflict(false);
    setError('');
  }, [profile]);

  useEffect(() => () => request.current?.abort(), []);

  const archivedExternally = Boolean(baseProfile && !latestProfile);
  const versionChanged = Boolean(baseProfile && latestProfile && latestProfile.revision !== baseProfile.revision);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!baseProfile || busy || submitting.current || archivedExternally || versionChanged) return;
    setError('');
    const key = `${baseProfile.profileId}:${baseProfile.revision}`;
    let opId: string;
    if (attempt.current?.key === key) {
      opId = attempt.current.id;
    } else {
      opId = operationId();
      attempt.current = { key, id: opId };
    }
    const controller = new AbortController();
    request.current = controller;
    submitting.current = true;
    setBusy(true);
    try {
      await deleteCustomerPortalProfile(
        scope,
        { profileId: baseProfile.profileId, expectedRevision: baseProfile.revision },
        opId,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      attempt.current = undefined;
      onDeleted(baseProfile);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (isTerminalManagerRejection(cause)) attempt.current = undefined;
      if (cause instanceof CustomerPortalConflictError) {
        setHadConflict(true);
        onRefresh();
      }
      setError(errorMessage(cause, '暂时无法删除该设定档，请刷新后重试。'));
    } finally {
      if (request.current === controller) request.current = undefined;
      submitting.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <Dialog
      open={Boolean(profile)}
      onOpenChange={next => {
        if (!next && !busy) onClose();
      }}
    >
      <DialogContent size="sm" scene="crisp" closeLabel="取消删除设定档">
        <form onSubmit={submit} className="portal-page__confirm" noValidate>
          <DialogHeader>
            <DialogTitle>删除（归档）团队设定档？</DialogTitle>
            <DialogDescription>
              确定要归档设定档「{baseProfile?.name ?? ''}」吗？
            </DialogDescription>
          </DialogHeader>

          {baseProfile && (
            <div className="portal-page__confirm-target" data-kind="revoke">
              <AlertTriangle size={16} aria-hidden="true" />
              <div>
                <strong>{baseProfile.name}</strong>
                <span>{baseProfile.isDefault ? '当前团队默认设定档' : accessLabels[baseProfile.accessMode]}</span>
              </div>
            </div>
          )}

          {archivedExternally && (
            <p className="portal-page__error" role="status">
              该设定档已被其他成员归档，无需重复操作。
            </p>
          )}

          {!archivedExternally && (hadConflict || versionChanged) && latestProfile && (
            <div className="portal-page__error portal-page__error-row" role="alert">
              <span>该设定档已更新至 v{latestProfile.revision}，请确认最新状态后再归档。</span>
              <Button
                variant="secondary"
                size="sm"
                scene="crisp"
                disabled={busy}
                onClick={() => {
                  setBaseProfile(latestProfile);
                  setHadConflict(false);
                  setError('');
                  attempt.current = undefined;
                }}
              >
                同步最新版
              </Button>
            </div>
          )}

          <ul className="portal-page__confirm-points">
            <li>归档后该设定档将从团队复用列表中移除。</li>
            <li>已套用过该设定档的活动默认规则与既有客户分享链接不会受影响。</li>
          </ul>

          {error && (
            <p className="portal-page__error" role="alert">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button variant="ghost" size="md" scene="crisp" disabled={busy} onClick={onClose}>
              {archivedExternally ? '关闭' : '取消'}
            </Button>
            {!archivedExternally && (
              <Button
                type="submit"
                variant="danger"
                size="md"
                scene="crisp"
                loading={busy}
                disabled={busy || versionChanged}
              >
                确认归档
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* --------------------------------------------------------------------------
   Event Default Settings Panel (Tab Section A)
   -------------------------------------------------------------------------- */
function EventSettingsPanel({
  scope,
  eventSettings,
  isTeamMember,
  canManageTeamProfiles,
  teamProfiles,
  pendingApplyProfile,
  onConsumePendingProfile,
  onDirtyChange,
  onSaved,
  onSaveAsProfile,
  onRefresh,
}: {
  scope: TaskManagementScope;
  eventSettings: CustomerPortalEventSettings;
  isTeamMember: boolean;
  canManageTeamProfiles: boolean;
  teamProfiles: readonly CustomerPortalProfile[];
  pendingApplyProfile: { profile: CustomerPortalProfile; nonce: number } | null;
  onConsumePendingProfile: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: (settings: CustomerPortalEventSettings) => void;
  onSaveAsProfile: (seed: ProfileDraftSeed) => void;
  onRefresh: () => void;
}) {
  const id = useId();
  const [baseSettings, setBaseSettings] = useState<CustomerPortalEventSettings>(eventSettings);
  const initialExpiry = expiryDaysToState(eventSettings.defaultExpiryDays);
  const [accessMode, setAccessMode] = useState<CustomerPortalAccessMode>(eventSettings.defaultAccessMode);
  const [expiryChoice, setExpiryChoice] = useState<ExpiryDaysChoice>(initialExpiry.choice);
  const [customDays, setCustomDays] = useState<string>(initialExpiry.customDays);
  const [fieldPolicy, setFieldPolicy] = useState<CustomerPortalFieldPolicy>(() =>
    cloneFieldPolicy(eventSettings.fieldPolicy),
  );
  const [notice, setNotice] = useState<CustomerPortalNoticeInput>(() => toNoticeInput(eventSettings.notice));
  const [sourceProfileId, setSourceProfileId] = useState<string | null>(
    isTeamMember ? eventSettings.sourceProfileId : null,
  );
  const [sourceProfileName, setSourceProfileName] = useState<string | null>(
    isTeamMember ? eventSettings.sourceProfileName : null,
  );
  const [pickerProfileId, setPickerProfileId] = useState('');
  const [appliedHint, setAppliedHint] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submitting = useRef(false);
  const request = useRef<AbortController>(undefined);
  const attempt = useRef<{ key: string; id: string }>(undefined);
  const lastAppliedNonceRef = useRef<number>(0);
  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;

  const resolvedDays = tryResolveExpiryDays(expiryChoice, customDays);
  const normalizedNotice = useMemo(() => normalizeNoticeInput(notice), [notice]);

  const baseSourceProfileId = isTeamMember ? baseSettings.sourceProfileId : null;
  const isDirty = useMemo(() => {
    if (accessMode !== baseSettings.defaultAccessMode) return true;
    if (resolvedDays === 'invalid' || resolvedDays !== baseSettings.defaultExpiryDays) return true;
    if (!sameCustomerPortalFieldPolicy(fieldPolicy, baseSettings.fieldPolicy)) return true;
    if (!sameCustomerPortalNotice(normalizedNotice, baseSettings.notice)) return true;
    if (isTeamMember && sourceProfileId !== baseSourceProfileId) return true;
    return false;
  }, [
    accessMode,
    resolvedDays,
    fieldPolicy,
    normalizedNotice,
    isTeamMember,
    sourceProfileId,
    baseSourceProfileId,
    baseSettings,
  ]);

  const serverDrifted =
    eventSettings.configured !== baseSettings.configured ||
    eventSettings.revision !== baseSettings.revision;

  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;

  useEffect(() => {
    onDirtyChange(isDirty);
  }, [isDirty, onDirtyChange]);

  const syncFromSettings = useCallback(
    (settings: CustomerPortalEventSettings) => {
      const expiryState = expiryDaysToState(settings.defaultExpiryDays);
      setBaseSettings(settings);
      setAccessMode(settings.defaultAccessMode);
      setExpiryChoice(expiryState.choice);
      setCustomDays(expiryState.customDays);
      setFieldPolicy(cloneFieldPolicy(settings.fieldPolicy));
      setNotice(toNoticeInput(settings.notice));
      setSourceProfileId(isTeamMember ? settings.sourceProfileId : null);
      setSourceProfileName(isTeamMember ? settings.sourceProfileName : null);
      setAppliedHint('');
      setError('');
      attempt.current = undefined;
    },
    [isTeamMember],
  );

  useEffect(() => {
    if (!serverDrifted) return;
    if (!isDirtyRef.current) {
      syncFromSettings(eventSettings);
    }
  }, [serverDrifted, eventSettings, syncFromSettings]);

  const applyProfileToForm = useCallback((profile: CustomerPortalProfile) => {
    const expiryState = expiryDaysToState(profile.defaultExpiryDays);
    setAccessMode(profile.accessMode);
    setExpiryChoice(expiryState.choice);
    setCustomDays(expiryState.customDays);
    setFieldPolicy(cloneFieldPolicy(profile.fieldPolicy));
    setNotice(toNoticeInput(profile.notice));
    setSourceProfileId(profile.profileId);
    setSourceProfileName(profile.name);
    setAppliedHint(`已载入设定档「${profile.name}」至表单，请确认后点击「保存活动默认规则」。`);
    setError('');
    attempt.current = undefined;
  }, []);

  useEffect(() => {
    if (!pendingApplyProfile || pendingApplyProfile.nonce === lastAppliedNonceRef.current) return;
    lastAppliedNonceRef.current = pendingApplyProfile.nonce;
    applyProfileToForm(pendingApplyProfile.profile);
    onConsumePendingProfile();
  }, [pendingApplyProfile, applyProfileToForm, onConsumePendingProfile]);

  useEffect(
    () => () => {
      request.current?.abort();
      onDirtyChangeRef.current(false);
    },
    [],
  );

  const defaultTeamProfile = useMemo(
    () => (isTeamMember ? teamProfiles.find(profile => profile.isDefault) ?? null : null),
    [isTeamMember, teamProfiles],
  );

  const sourceProfileArchived =
    isTeamMember &&
    Boolean(sourceProfileId) &&
    !teamProfiles.some(profile => profile.profileId === sourceProfileId);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || submitting.current || serverDrifted) return;
    setError('');

    let defaultExpiryDays: number | null;
    try {
      defaultExpiryDays = resolveExpiryDays(expiryChoice, customDays);
    } catch (cause) {
      setError(errorMessage(cause, '请核对默认有效期天数。'));
      return;
    }

    const noticeErr = validateNoticeInput(normalizedNotice);
    if (noticeErr) {
      setError(noticeErr);
      return;
    }

    const submittedSourceProfileId = isTeamMember ? sourceProfileId : undefined;
    const key = JSON.stringify([
      baseSettings.revision,
      accessMode,
      defaultExpiryDays,
      fieldPolicy,
      normalizedNotice,
      submittedSourceProfileId ?? '__omit__',
    ]);

    let opId: string;
    if (attempt.current?.key === key) {
      opId = attempt.current.id;
    } else {
      opId = operationId();
      attempt.current = { key, id: opId };
    }

    const controller = new AbortController();
    request.current = controller;
    submitting.current = true;
    setBusy(true);
    try {
      const saved = await updateCustomerPortalEventSettings(
        scope,
        {
          expectedRevision: baseSettings.revision,
          defaultAccessMode: accessMode,
          defaultExpiryDays,
          fieldPolicy,
          notice: normalizedNotice,
          ...(isTeamMember ? { sourceProfileId } : {}),
        },
        opId,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      attempt.current = undefined;
      syncFromSettings(saved);
      onSaved(saved);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (isTerminalManagerRejection(cause)) attempt.current = undefined;
      if (cause instanceof CustomerPortalConflictError) {
        onRefresh();
        setError('活动默认规则刚刚已被其他成员更新，已为你刷新最新配置，请核对后重新保存。');
      } else {
        setError(errorMessage(cause, '暂时无法保存活动默认规则，请稍后重试。'));
      }
    } finally {
      if (request.current === controller) request.current = undefined;
      submitting.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function handleSaveAsProfile() {
    setError('');
    let defaultExpiryDays: number | null;
    try {
      defaultExpiryDays = resolveExpiryDays(expiryChoice, customDays);
    } catch (cause) {
      setError(errorMessage(cause, '请先修正默认有效期天数。'));
      return;
    }
    const noticeErr = validateNoticeInput(normalizedNotice);
    if (noticeErr) {
      setError(noticeErr);
      return;
    }
    onSaveAsProfile({
      accessMode,
      defaultExpiryDays,
      fieldPolicy: cloneFieldPolicy(fieldPolicy),
      notice: normalizedNotice,
    });
  }

  return (
    <form className="portal-page__settings-card portal-page__form" onSubmit={submit} noValidate>
      <div className="portal-page__settings-head">
        <div className="portal-page__settings-head-lead">
          <div className="portal-page__settings-title-row">
            <h2>本活动默认分享规则</h2>
            <span className="portal-page__badge" data-tone={baseSettings.configured ? 'accent' : 'neutral'}>
              {baseSettings.configured ? '已配置' : '使用系统默认'}
            </span>
            {isTeamMember && sourceProfileName && (
              <span className="portal-page__badge" data-tone={sourceProfileArchived ? 'neutral' : 'info'}>
                来源设定档：{sourceProfileName}
                {sourceProfileArchived ? '（已归档）' : ''}
              </span>
            )}
            {isTeamMember && sourceProfileId && (
              <Button
                variant="ghost"
                size="sm"
                scene="crisp"
                disabled={busy}
                onClick={() => {
                  setSourceProfileId(null);
                  setSourceProfileName(null);
                  setError('');
                  attempt.current = undefined;
                }}
              >
                解除来源关联
              </Button>
            )}
          </div>
          <p className="portal-page__hint">
            新建客户分享链接时将自动带入以下默认权限与有效期；未单独覆写的分享链接会实时沿用此处的字段规则与告知说明。
            {baseSettings.updatedAt ? ` 最近保存于 ${formatTime(baseSettings.updatedAt)}。` : ''}
          </p>
        </div>

        {isTeamMember && teamProfiles.length > 0 && (
          <div className="portal-page__settings-head-apply">
            <label htmlFor={`${id}-apply-profile`} className="portal-page__sr">
              从团队设定档套用
            </label>
            <select
              id={`${id}-apply-profile`}
              value={pickerProfileId}
              disabled={busy}
              onChange={event => setPickerProfileId(event.currentTarget.value)}
            >
              <option value="">从团队设定档套用…</option>
              {teamProfiles.map(profile => (
                <option key={profile.profileId} value={profile.profileId}>
                  {profile.name}
                  {profile.isDefault ? '（团队默认）' : ''}
                </option>
              ))}
            </select>
            <Button
              variant="secondary"
              size="sm"
              scene="crisp"
              disabled={!pickerProfileId || busy}
              onClick={() => {
                const chosen = teamProfiles.find(item => item.profileId === pickerProfileId);
                if (chosen) applyProfileToForm(chosen);
              }}
            >
              套用到表单
            </Button>
          </div>
        )}
      </div>

      {serverDrifted && isDirty && (
        <div className="portal-page__error portal-page__error-row" role="alert">
          <span>
            本活动默认规则刚刚在其他页面更新至 v{eventSettings.revision}，你的未保存修改仍保留在下方。
          </span>
          <div className="portal-page__banner-actions">
            <Button
              variant="secondary"
              size="sm"
              scene="crisp"
              disabled={busy}
              onClick={() => syncFromSettings(eventSettings)}
            >
              载入最新规则
            </Button>
            <Button
              variant="ghost"
              size="sm"
              scene="crisp"
              disabled={busy}
              onClick={() => {
                setBaseSettings(eventSettings);
                setError('');
                attempt.current = undefined;
              }}
            >
              保留我的修改并覆盖保存
            </Button>
          </div>
        </div>
      )}

      {!baseSettings.configured && defaultTeamProfile && (
        <div className="portal-page__guide-bar" role="region" aria-label="团队默认设定档建议">
          <div className="portal-page__guide-bar-text">
            <Sparkles size={15} aria-hidden="true" />
            <span>
              本活动尚未保存专属默认规则，可一键套用团队默认设定档「<strong>{defaultTeamProfile.name}</strong>」并确认保存。
            </span>
          </div>
          <Button
            variant="tonal"
            size="sm"
            scene="crisp"
            disabled={busy}
            onClick={() => applyProfileToForm(defaultTeamProfile)}
          >
            套用团队默认设定档
          </Button>
        </div>
      )}

      {appliedHint && (
        <div className="portal-page__soft-callout" role="status">
          {appliedHint}
        </div>
      )}

      <div className="portal-page__settings-body">
        <div className="portal-page__form-grid-2">
          <AccessControl
            value={accessMode}
            onChange={setAccessMode}
            idPrefix={`${id}-event`}
            label="默认客户权限"
            disabled={busy}
          />
          <DefaultExpiryDaysControl
            value={expiryChoice}
            onChange={setExpiryChoice}
            customDays={customDays}
            onCustomDaysChange={setCustomDays}
            idPrefix={`${id}-event`}
            disabled={busy}
          />
        </div>

        <div className="portal-page__divider" />

        <FieldPolicyEditor
          value={fieldPolicy}
          onChange={setFieldPolicy}
          accessMode={accessMode}
          idPrefix={`${id}-event-policy`}
          disabled={busy}
        />

        <div className="portal-page__divider" />

        <NoticeEditor
          value={notice}
          onChange={setNotice}
          version={baseSettings.notice.version}
          idPrefix={`${id}-event-notice`}
          disabled={busy}
        />
      </div>

      {error && (
        <p className="portal-page__error" role="alert">
          {error}
        </p>
      )}

      <div className="portal-page__settings-footer">
        <div className="portal-page__settings-status">
          {isDirty ? (
            <span className="portal-page__dirty-dot">有尚未保存的更改</span>
          ) : (
            <span className="portal-page__hint">
              {baseSettings.configured ? '已与服务端配置同步' : '当前为系统默认配置，点击右侧按钮可保存为本活动规则'}
            </span>
          )}
        </div>
        <div className="portal-page__settings-actions">
          {isDirty && (
            <Button
              variant="ghost"
              size="sm"
              scene="crisp"
              disabled={busy}
              onClick={() => syncFromSettings(eventSettings)}
            >
              放弃更改
            </Button>
          )}
          {canManageTeamProfiles && (
            <Button
              variant="secondary"
              size="sm"
              scene="crisp"
              disabled={busy}
              onClick={handleSaveAsProfile}
            >
              <Bookmark size={14} aria-hidden="true" />
              另存为团队设定档
            </Button>
          )}
          <Button
            type="submit"
            variant="primary"
            size="sm"
            scene="crisp"
            loading={busy}
            disabled={busy || serverDrifted || (!isDirty && baseSettings.configured)}
          >
            <Save size={14} aria-hidden="true" />
            保存活动默认规则
          </Button>
        </div>
      </div>
    </form>
  );
}

/* --------------------------------------------------------------------------
   Team Reusable Profiles Section (Tab Section B — Team Members Only)
   -------------------------------------------------------------------------- */
function TeamProfilesSection({
  profiles,
  canManage,
  settingDefaultId,
  onApplyToEvent,
  onCreate,
  onEdit,
  onSetDefault,
  onDelete,
}: {
  profiles: readonly CustomerPortalProfile[];
  canManage: boolean;
  settingDefaultId: string | null;
  onApplyToEvent: (profile: CustomerPortalProfile) => void;
  onCreate: () => void;
  onEdit: (profile: CustomerPortalProfile) => void;
  onSetDefault: (profile: CustomerPortalProfile) => void;
  onDelete: (profile: CustomerPortalProfile) => void;
}) {
  const orderedProfiles = useMemo(() => {
    return [...profiles].sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  }, [profiles]);

  return (
    <section className="portal-page__settings-card" aria-label="团队可复用设定档">
      <div className="portal-page__settings-head">
        <div className="portal-page__settings-head-lead">
          <div className="portal-page__settings-title-row">
            <h2>团队可复用设定档</h2>
            <span className="portal-page__tab-badge ui-num">{profiles.length}</span>
          </div>
          <p className="portal-page__hint">
            将常用分享权限、字段必填策略与客户告知文案保存为团队模板，在每场活动中一键复用。
          </p>
        </div>

        {canManage && (
          <Button variant="secondary" size="sm" scene="crisp" onClick={onCreate}>
            <Plus size={14} aria-hidden="true" />
            新建设定档
          </Button>
        )}
      </div>

      {orderedProfiles.length === 0 ? (
        <div className="portal-page__empty portal-page__empty--compact">
          <Layers size={20} aria-hidden="true" />
          <p>团队尚未创建可复用设定档。</p>
          {canManage && (
            <Button variant="tonal" size="sm" scene="crisp" onClick={onCreate}>
              <Plus size={14} aria-hidden="true" />
              新建第一个团队设定档
            </Button>
          )}
        </div>
      ) : (
        <ul className="portal-page__profile-grid" role="list">
          {orderedProfiles.map(profile => {
            const isSettingDefault = settingDefaultId === profile.profileId;
            return (
              <li
                key={profile.profileId}
                className="portal-page__profile-card"
                data-default={profile.isDefault || undefined}
              >
                <div className="portal-page__profile-head">
                  <div className="portal-page__profile-title-row">
                    <strong>{profile.name}</strong>
                    {profile.isDefault && (
                      <span className="portal-page__badge" data-tone="accent">
                        <Star size={11} aria-hidden="true" />
                        团队默认
                      </span>
                    )}
                  </div>
                  {profile.description && (
                    <p className="portal-page__profile-desc">{profile.description}</p>
                  )}
                </div>

                <div className="portal-page__profile-tags ui-num">
                  <span
                    className="portal-page__badge"
                    data-tone={profile.accessMode === 'editable' ? 'accent' : 'info'}
                  >
                    {accessLabels[profile.accessMode]}
                  </span>
                  <span className="portal-page__badge" data-tone="neutral">
                    有效期 {formatExpiryDaysLabel(profile.defaultExpiryDays)}
                  </span>
                  <span
                    className="portal-page__badge"
                    data-tone={profile.notice.enabled ? 'override' : 'neutral'}
                  >
                    <FileText size={11} aria-hidden="true" />
                    {profile.notice.enabled
                      ? profile.notice.version > 0
                        ? `含告知 v${profile.notice.version}`
                        : '含告知说明'
                      : '未开启告知'}
                  </span>
                </div>

                <p className="portal-page__profile-summary">
                  {summarizePortalFieldPolicy(profile.fieldPolicy)}
                </p>

                <div className="portal-page__profile-footer">
                  <span className="portal-page__profile-updated ui-num">
                    更新于 {formatTime(profile.updatedAt)}
                  </span>
                  <div className="portal-page__profile-actions">
                    <Button
                      variant="tonal"
                      size="sm"
                      scene="crisp"
                      onClick={() => onApplyToEvent(profile)}
                    >
                      套用到本活动
                    </Button>
                    {canManage && (
                      <>
                        <Button
                          variant="ghost"
                          size="sm"
                          scene="crisp"
                          onClick={() => onEdit(profile)}
                        >
                          <Pencil size={13} aria-hidden="true" />
                          编辑
                        </Button>
                        {!profile.isDefault && (
                          <Button
                            variant="ghost"
                            size="sm"
                            scene="crisp"
                            loading={isSettingDefault}
                            disabled={Boolean(settingDefaultId)}
                            onClick={() => onSetDefault(profile)}
                          >
                            设为默认
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          scene="crisp"
                          className="portal-page__danger-ghost"
                          disabled={Boolean(settingDefaultId)}
                          onClick={() => onDelete(profile)}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                          删除
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/* --------------------------------------------------------------------------
   Standalone Crisp Desktop Customer Portal Links Workspace Page
   -------------------------------------------------------------------------- */
export default function CustomerPortalLinksPage({
  scope,
  eventName,
  eventStatus,
  onOpenTasks,
  onOpenReconciliation,
}: CustomerPortalLinksPageProps) {
  const { client, teamId, eventId, userId } = scope;
  const stableScope = useMemo<TaskManagementScope>(
    () => ({ client, teamId, eventId, userId }),
    [client, teamId, eventId, userId],
  );

  const [data, setData] = useState<CustomerPortalLinksResponse>();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [tab, setTab] = useState<PageTab>('list');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const [issuedTokensByLinkId, setIssuedTokensByLinkId] = useState<Record<string, string>>({});
  const [expandedLinkIds, setExpandedLinkIds] = useState<Set<string>>(() => new Set());
  const [highlightedLinkId, setHighlightedLinkId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyFailedKey, setCopyFailedKey] = useState<string | null>(null);

  const [generateOpen, setGenerateOpen] = useState(false);
  const [preselectCustomerId, setPreselectCustomerId] = useState<string>();
  const [confirm, setConfirm] = useState<ConfirmTarget | null>(null);
  const [editing, setEditing] = useState<CustomerPortalLinkSummary | null>(null);
  const [banner, setBanner] = useState<FeedbackBanner | null>(null);
  const [conflictNotice, setConflictNotice] = useState('');

  // Stage 8E-3 settings & profiles UI state
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [pendingApplyProfile, setPendingApplyProfile] = useState<{
    profile: CustomerPortalProfile;
    nonce: number;
  } | null>(null);
  const [profileDialogOpen, setProfileDialogOpen] = useState(false);
  const [editingProfile, setEditingProfile] = useState<CustomerPortalProfile | null>(null);
  const [profileSeedDraft, setProfileSeedDraft] = useState<ProfileDraftSeed | null>(null);
  const [deleteProfileTarget, setDeleteProfileTarget] = useState<CustomerPortalProfile | null>(null);
  const [settingDefaultProfileId, setSettingDefaultProfileId] = useState<string | null>(null);

  const listRequest = useRef<AbortController>(undefined);
  const mutation = useRef<AbortController>(undefined);
  const defaultProfileRequest = useRef<AbortController>(undefined);
  const defaultProfileAttempt = useRef<{ key: string; id: string }>(undefined);
  const copyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const codeRefs = useRef<Map<string, HTMLElement>>(new Map());
  const settingsTopRef = useRef<HTMLDivElement>(null);

  const refresh = useCallback(async () => {
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    setLoading(true);
    try {
      const next = await loadCustomerPortalLinks(stableScope, controller.signal);
      if (controller.signal.aborted) return;
      const unrevokedIds = new Set(
        next.links.filter(link => link.status !== 'revoked').map(link => link.linkId),
      );
      setIssuedTokensByLinkId(previous => {
        const keys = Object.keys(previous);
        if (keys.every(id => unrevokedIds.has(id))) return previous;
        const pruned: Record<string, string> = {};
        for (const id of keys) {
          if (unrevokedIds.has(id)) pruned[id] = previous[id]!;
        }
        return pruned;
      });
      setData(next);
      setLoadError('');
    } catch (cause) {
      if (!controller.signal.aborted) {
        if (cause instanceof CustomerPortalAccessError) {
          setData(undefined);
          setIssuedTokensByLinkId({});
          setExpandedLinkIds(new Set());
          setHighlightedLinkId(null);
          setBanner(null);
        }
        setLoadError(errorMessage(cause, '暂时无法读取客户分享链接，请刷新重试。'));
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [stableScope]);

  useEffect(() => {
    void refresh();
    return () => {
      listRequest.current?.abort();
      mutation.current?.abort();
      defaultProfileRequest.current?.abort();
      if (copyTimer.current) clearTimeout(copyTimer.current);
    };
  }, [refresh]);

  useEffect(() => {
    const onFocus = () => {
      if (
        document.visibilityState === 'visible' &&
        !generateOpen &&
        !confirm &&
        !editing &&
        !profileDialogOpen &&
        !deleteProfileTarget &&
        !settingsDirty
      ) {
        void refresh();
      }
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onFocus);
    };
  }, [refresh, generateOpen, confirm, editing, profileDialogOpen, deleteProfileTarget, settingsDirty]);

  const eventSettings = data?.eventSettings ?? DEFAULT_EVENT_SETTINGS;
  const isTeamMember = Boolean(data?.isTeamMember);
  const canManageTeamProfiles = Boolean(data?.canManageTeamProfiles);
  const teamProfiles = data?.teamProfiles ?? [];

  // Defensively exclude field temporary additions from normal customer rows & GenerateDialog
  const eligibleCustomers = useMemo<CustomerPortalCustomerRow[]>(
    () => (data?.customers ?? []).filter(customer => customer.sourceSystem !== FIELD_TEMPORARY_SOURCE),
    [data],
  );

  const normalEntries = useMemo<NormalCustomerEntry[]>(
    () =>
      eligibleCustomers.map(customer => ({
        customer,
        link: customer.activeLink && customer.activeLink.status !== 'revoked' ? customer.activeLink : null,
      })),
    [eligibleCustomers],
  );

  const allRows = useMemo<PortalListRow[]>(
    () => buildPortalListRows(data, issuedTokensByLinkId),
    [data, issuedTokensByLinkId],
  );

  const counts = useMemo(() => {
    let activeCount = 0;
    let editableActiveCount = 0;
    let readOnlyActiveCount = 0;
    let expiredCount = 0;
    let expiringSoonCount = 0;
    let unlinkedCount = 0;
    let linkedCustomerCount = 0;
    let legacyCount = 0;
    let orphanCount = 0;

    for (const row of allRows) {
      if (row.variant === 'orphan') {
        orphanCount += 1;
        continue;
      }
      if (row.variant === 'none') {
        unlinkedCount += 1;
        continue;
      }
      linkedCustomerCount += 1;
      if (row.variant === 'legacy') legacyCount += 1;
      if (row.link.status === 'active') {
        activeCount += 1;
        if (row.link.accessMode === 'editable') editableActiveCount += 1;
        else readOnlyActiveCount += 1;
        if (isExpiringWithinDays(row.link.expiresAt)) expiringSoonCount += 1;
      } else if (row.link.status === 'expired') {
        expiredCount += 1;
      }
    }

    const totalCustomerCount = eligibleCustomers.length;
    const coveragePercent = totalCustomerCount > 0 ? Math.round((linkedCustomerCount / totalCustomerCount) * 100) : 0;
    const totalTaskCount = eligibleCustomers.reduce((sum, customer) => sum + customer.taskCount, 0);
    const recordedTaskCount = eligibleCustomers.reduce((sum, customer) => sum + customer.recordedCount, 0);
    const taskPercent = totalTaskCount > 0 ? Math.round((recordedTaskCount / totalTaskCount) * 100) : 0;

    const sevenDaysAgo = Date.now() - 7 * DAY_MS;
    const recentCustomerEvents = (data?.recentEvents ?? []).filter(
      event => event.actorKind === 'customer_portal' && Date.parse(event.occurredAt) >= sevenDaysAgo,
    );
    const recentUniqueCustomers = new Set(recentCustomerEvents.map(event => event.customerId)).size;

    return {
      activeCount,
      editableActiveCount,
      readOnlyActiveCount,
      expiredCount,
      expiringSoonCount,
      unlinkedCount,
      linkedCustomerCount,
      totalCustomerCount,
      coveragePercent,
      legacyCount,
      orphanCount,
      totalTaskCount,
      recordedTaskCount,
      taskPercent,
      recentCustomerEventsCount: recentCustomerEvents.length,
      recentUniqueCustomers,
    };
  }, [allRows, eligibleCustomers, data]);

  // Reset dynamic filter tab if its rows disappear (e.g., after revoking the last orphan link or rotating the last legacy link)
  useEffect(() => {
    if (statusFilter === 'legacy' && counts.legacyCount === 0) setStatusFilter('all');
    if (statusFilter === 'orphan' && counts.orphanCount === 0) setStatusFilter('all');
  }, [statusFilter, counts.legacyCount, counts.orphanCount]);

  const displayedRows = useMemo(() => {
    return allRows.filter(row => {
      if (statusFilter === 'active' && (row.variant === 'none' || row.variant === 'orphan' || row.link.status !== 'active')) {
        return false;
      }
      if (statusFilter === 'none' && row.variant !== 'none') return false;
      if (statusFilter === 'expired' && (row.variant === 'none' || row.variant === 'orphan' || row.link.status !== 'expired')) {
        return false;
      }
      if (statusFilter === 'legacy' && row.variant !== 'legacy') return false;
      if (statusFilter === 'orphan' && row.variant !== 'orphan') return false;
      return matchesPortalRow(row, searchQuery);
    });
  }, [allRows, statusFilter, searchQuery]);

  const revokedLinks = useMemo(
    () =>
      (data?.links ?? [])
        .filter(link => link.status === 'revoked')
        .sort((a, b) => (b.revokedAt ?? '').localeCompare(a.revokedAt ?? '')),
    [data],
  );

  const bannerFullUrl = useMemo(() => {
    if (!banner?.linkId) return null;
    const matchingRow = allRows.find(
      row => row.variant === 'hasToken' && row.link.linkId === banner.linkId,
    );
    if (matchingRow && matchingRow.variant === 'hasToken') return matchingRow.fullUrl;
    if (!data) {
      const cachedToken = issuedTokensByLinkId[banner.linkId];
      return cachedToken ? buildPortalUrlSafe(cachedToken) : null;
    }
    return null;
  }, [banner, allRows, data, issuedTokensByLinkId]);

  const hasActiveFilters = Boolean(searchQuery.trim() || statusFilter !== 'all');
  const resolvedEventStatus = eventStatus ?? data?.eventStatus;

  function toggleExpanded(linkId: string) {
    setExpandedLinkIds(previous => {
      const next = new Set(previous);
      if (next.has(linkId)) next.delete(linkId);
      else next.add(linkId);
      return next;
    });
  }

  async function handleCopyUrl(copyId: string, linkId: string, url: string | null) {
    if (!url) return;
    const ok = await copyTextToClipboard(url);
    if (copyTimer.current) clearTimeout(copyTimer.current);
    if (ok) {
      setCopyFailedKey(null);
      setCopiedKey(copyId);
      copyTimer.current = setTimeout(() => {
        setCopiedKey(current => (current === copyId ? null : current));
      }, 2200);
      return;
    }
    setCopiedKey(null);
    setCopyFailedKey(copyId);
    setExpandedLinkIds(previous => new Set(previous).add(linkId));
    window.requestAnimationFrame(() => {
      const codeEl = codeRefs.current.get(linkId);
      if (!codeEl) return;
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(codeEl);
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
  }

  function openGenerateDialog(customerId?: string) {
    setConflictNotice('');
    setPreselectCustomerId(customerId);
    setGenerateOpen(true);
  }

  function recordIssuedLink(
    token: string | null,
    link: CustomerPortalLinkSummary,
    rotated: boolean,
    revokedOldLinkId?: string,
  ) {
    const resolved = token ?? readPortalLinkToken(link);
    setIssuedTokensByLinkId(previous => {
      const next = { ...previous };
      if (revokedOldLinkId) delete next[revokedOldLinkId];
      if (resolved) next[link.linkId] = resolved;
      return next;
    });
    setData(previous => {
      if (!previous) return previous;
      const hasCustomer = previous.customers.some(c => c.customerId === link.customerId);
      const customers = hasCustomer
        ? previous.customers.map(c =>
            c.customerId === link.customerId ? { ...c, activeLink: link } : c,
          )
        : [
            ...previous.customers,
            {
              customerId: link.customerId,
              customerName: link.customerName,
              sourceSystem: 'stallrun.task-entry',
              taskCount: 0,
              recordedCount: 0,
              activeLink: link,
            },
          ];
      const filteredLinks = previous.links.filter(item => item.linkId !== link.linkId);
      const links = [
        link,
        ...filteredLinks.map(item =>
          revokedOldLinkId && item.linkId === revokedOldLinkId
            ? { ...item, status: 'revoked' as const, revokedAt: item.revokedAt ?? new Date().toISOString() }
            : item,
        ),
      ];
      return { ...previous, customers, links };
    });
    setExpandedLinkIds(previous => {
      const next = new Set(previous);
      if (revokedOldLinkId) next.delete(revokedOldLinkId);
      next.add(link.linkId);
      return next;
    });
    setHighlightedLinkId(link.linkId);
    setConflictNotice('');
    setTab('list');
    setSearchQuery('');
    setStatusFilter('all');
    setBanner({
      tone: 'ok',
      message: rotated
        ? `已为「${link.customerName}」重新生成分享链接，旧链接已立即失效。`
        : `已为「${link.customerName}」生成分享链接，可随时在下方查看或一键复制。`,
      linkId: link.linkId,
      customerName: link.customerName,
    });
    void refresh();
  }

  async function runConfirm(
    target: ConfirmTarget,
    opId: string,
    expiresAt: string | null,
  ): Promise<ConfirmOutcome> {
    mutation.current?.abort();
    const controller = new AbortController();
    mutation.current = controller;
    try {
      if (target.kind === 'rotate') {
        const result = await createCustomerPortalLink(
          stableScope,
          {
            customerId: target.link.customerId,
            accessMode: target.link.accessMode,
            expiresAt,
            rotate: true,
            expectedLinkId: target.link.linkId,
            expectedRevision: target.link.revision,
          },
          opId,
          controller.signal,
        );
        if (controller.signal.aborted) return { ok: false, message: '', terminal: false };
        const resolvedToken = result.token ?? readPortalLinkToken(result.link);
        if (result.duplicate && !resolvedToken) {
          setBanner({
            tone: 'info',
            message: `「${target.link.customerName}」的重新生成操作此前已完成，已刷新最新列表。`,
          });
          void refresh();
          return { ok: true };
        }
        recordIssuedLink(resolvedToken, result.link, true, target.link.linkId);
        return { ok: true };
      }

      await revokeCustomerPortalLink(
        stableScope,
        { linkId: target.link.linkId, expectedRevision: target.link.revision },
        opId,
        controller.signal,
      );
      if (controller.signal.aborted) return { ok: false, message: '', terminal: false };
      setIssuedTokensByLinkId(previous => {
        if (!(target.link.linkId in previous)) return previous;
        const next = { ...previous };
        delete next[target.link.linkId];
        return next;
      });
      setExpandedLinkIds(previous => {
        if (!previous.has(target.link.linkId)) return previous;
        const next = new Set(previous);
        next.delete(target.link.linkId);
        return next;
      });
      if (highlightedLinkId === target.link.linkId) setHighlightedLinkId(null);
      setConflictNotice('');
      setBanner({
        tone: 'info',
        message: `已撤销「${target.link.customerName}」的分享链接。`,
      });
      void refresh();
      return { ok: true };
    } catch (cause) {
      if (controller.signal.aborted) return { ok: false, message: '', terminal: false };
      if (cause instanceof CustomerPortalConflictError || cause instanceof CustomerPortalLockedError) {
        setBanner(null);
        setConflictNotice(errorMessage(cause, '分享链接状态已变更，请核对最新列表后重新操作。'));
        setConfirm(null);
        void refresh();
        return { ok: false, message: '', terminal: true };
      }
      return {
        ok: false,
        message: errorMessage(cause, '暂时无法完成操作，请稍后重试。'),
        terminal: isTerminalManagerRejection(cause),
      };
    } finally {
      if (mutation.current === controller) mutation.current = undefined;
    }
  }

  async function handleSetDefaultProfile(profile: CustomerPortalProfile) {
    if (settingDefaultProfileId) return;
    defaultProfileRequest.current?.abort();
    const controller = new AbortController();
    defaultProfileRequest.current = controller;
    const key = `default:${profile.profileId}:${profile.revision}`;
    let opId: string;
    if (defaultProfileAttempt.current?.key === key) {
      opId = defaultProfileAttempt.current.id;
    } else {
      opId = operationId();
      defaultProfileAttempt.current = { key, id: opId };
    }
    setSettingDefaultProfileId(profile.profileId);
    setConflictNotice('');
    try {
      const saved = await saveCustomerPortalProfile(
        stableScope,
        {
          profileId: profile.profileId,
          expectedRevision: profile.revision,
          name: profile.name,
          description: profile.description,
          isDefault: true,
          accessMode: profile.accessMode,
          defaultExpiryDays: profile.defaultExpiryDays,
          fieldPolicy: cloneFieldPolicy(profile.fieldPolicy),
          notice: normalizeNoticeInput(toNoticeInput(profile.notice)),
        },
        opId,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      defaultProfileAttempt.current = undefined;
      setData(previous => {
        if (!previous) return previous;
        return {
          ...previous,
          teamProfiles: previous.teamProfiles.map(item =>
            item.profileId === saved.profileId ? saved : { ...item, isDefault: false },
          ),
        };
      });
      setBanner({
        tone: 'ok',
        message: `已将「${saved.name}」设为团队默认设定档。`,
      });
      void refresh();
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (isTerminalManagerRejection(cause)) defaultProfileAttempt.current = undefined;
      if (cause instanceof CustomerPortalConflictError) {
        setConflictNotice(errorMessage(cause, '团队设定档刚刚有变更，已为你刷新最新列表。'));
        void refresh();
      } else {
        setConflictNotice(errorMessage(cause, '暂时无法更新团队默认设定档，请稍后重试。'));
      }
    } finally {
      if (defaultProfileRequest.current === controller) defaultProfileRequest.current = undefined;
      if (!controller.signal.aborted) setSettingDefaultProfileId(null);
    }
  }

  return (
    <section
      data-ui-root=""
      data-ui-scene="crisp"
      className="portal-page"
      aria-label="客户分享工作区"
    >
      {/* A. Unified Workspace Page Header */}
      <header className="portal-page__header">
        <div className="portal-page__header-lead">
          <div className="portal-page__eyebrow-row">
            <p className="portal-page__eyebrow">{eventName}</p>
            {resolvedEventStatus && (
              <span className="portal-page__event-pill" data-status={resolvedEventStatus}>
                {eventStatusLabels[resolvedEventStatus] ?? resolvedEventStatus}
              </span>
            )}
          </div>
          <h1>客户分享</h1>
          <p className="portal-page__subtitle">
            为每位客户生成免登录专属链接，随时查看完整网址、一键复制，并统一管理活动字段规则与告知说明。
          </p>
        </div>

        <div className="portal-page__header-actions">
          {onOpenTasks && (
            <Button variant="ghost" size="sm" scene="crisp" onClick={onOpenTasks}>
              <ListTodo size={14} aria-hidden="true" />
              任务管理
            </Button>
          )}
          {onOpenReconciliation && (
            <Button variant="ghost" size="sm" scene="crisp" onClick={onOpenReconciliation}>
              <ReceiptText size={14} aria-hidden="true" />
              对照结算
            </Button>
          )}
          <Button variant="secondary" size="sm" scene="crisp" loading={loading} onClick={() => void refresh()}>
            <RotateCw size={14} aria-hidden="true" />
            刷新
          </Button>
          <Button
            variant="primary"
            size="sm"
            scene="crisp"
            disabled={!data}
            onClick={() => openGenerateDialog()}
          >
            <Plus size={15} aria-hidden="true" />
            新增分享链接
          </Button>
        </div>
      </header>

      {/* Alerts & Feedback Banners */}
      {loadError && (
        <div className="portal-page__error portal-page__error-row" role="alert">
          <span>{loadError}</span>
          <Button variant="ghost" size="sm" scene="crisp" onClick={() => void refresh()}>
            重试
          </Button>
        </div>
      )}

      {conflictNotice && (
        <div className="portal-page__error portal-page__error-row" role="alert">
          <span>{conflictNotice}</span>
          <Button variant="ghost" size="sm" scene="crisp" onClick={() => setConflictNotice('')}>
            知道了
          </Button>
        </div>
      )}

      {banner && (
        <div className="portal-page__banner" data-tone={banner.tone} role="status">
          <span className="portal-page__banner-text">{banner.message}</span>
          <div className="portal-page__banner-actions">
            {banner.linkId && bannerFullUrl && (
              <Button
                variant="secondary"
                size="sm"
                scene="crisp"
                className={copiedKey === `banner:${banner.linkId}` ? 'portal-page__copy-btn--ok' : undefined}
                onClick={() => void handleCopyUrl(`banner:${banner.linkId!}`, banner.linkId!, bannerFullUrl)}
              >
                {copiedKey === `banner:${banner.linkId}` ? (
                  <Check size={14} aria-hidden="true" />
                ) : (
                  <Copy size={14} aria-hidden="true" />
                )}
                {copiedKey === `banner:${banner.linkId}` ? '已复制' : '复制链接'}
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              scene="crisp"
              className="size-7"
              aria-label="关闭提示"
              onClick={() => setBanner(null)}
            >
              <X size={14} aria-hidden="true" />
            </Button>
          </div>
        </div>
      )}

      {/* B. 4-Card KPI Summary Strip */}
      {data && (
        <dl className="portal-page__kpi-grid" aria-label="客户分享概览">
          <div className="portal-page__kpi-card">
            <dt>
              <span>生效中链接</span>
              <span className="portal-page__kpi-tag" data-warn={counts.expiringSoonCount > 0 || undefined}>
                <i className="portal-page__kpi-dot" aria-hidden="true" />
                {counts.expiringSoonCount > 0 ? `${counts.expiringSoonCount} 条 7 天内到期` : '跨日通用'}
              </span>
            </dt>
            <dd className="ui-num">
              <strong>{counts.activeCount}</strong>
              <span>条有效</span>
            </dd>
            <small className="ui-num">
              可编辑 {counts.editableActiveCount} · 只读 {counts.readOnlyActiveCount}
              {counts.expiredCount > 0 ? ` · 已过期 ${counts.expiredCount}` : ''}
            </small>
          </div>

          <div className="portal-page__kpi-card">
            <dt>
              <span>客户覆盖</span>
              <span className="ui-num">{counts.coveragePercent}%</span>
            </dt>
            <dd className="ui-num">
              <strong>{counts.linkedCustomerCount}</strong>
              <span>/ {counts.totalCustomerCount} 位客户</span>
            </dd>
            <div className="portal-page__kpi-bar" aria-hidden="true">
              <span style={{ width: `${counts.coveragePercent}%` }} />
            </div>
            <small className="ui-num">
              待生成 {counts.unlinkedCount} 位
              {counts.legacyCount > 0 ? ` · 旧版待重生成 ${counts.legacyCount} 条` : ''}
            </small>
          </div>

          <div className="portal-page__kpi-card">
            <dt>
              <span>关联需求</span>
              <span className="ui-num">{counts.taskPercent}% 已记录</span>
            </dt>
            <dd className="ui-num">
              <strong>{counts.totalTaskCount}</strong>
              <span>项需求</span>
            </dd>
            <div className="portal-page__kpi-bar" aria-hidden="true">
              <span style={{ width: `${counts.taskPercent}%` }} />
            </div>
            <small className="ui-num">
              已记录购买 {counts.recordedTaskCount} 项 · 待处理 {Math.max(0, counts.totalTaskCount - counts.recordedTaskCount)} 项
            </small>
          </div>

          <div className="portal-page__kpi-card">
            <dt>
              <span>最近访问与变更</span>
              <span>近 7 日客户动态</span>
            </dt>
            <dd className="ui-num">
              <strong>{counts.recentCustomerEventsCount}</strong>
              <span>次访问或修改</span>
            </dd>
            <small className="ui-num">
              活跃客户 {counts.recentUniqueCustomers} 位 · 审计记录共 {data.recentEvents.length} 条
            </small>
          </div>
        </dl>
      )}

      {/* C. Sub-Navigation Tabs + Toolbar + Lists + Default Settings */}
      <Tabs value={tab} onValueChange={value => setTab(value as PageTab)} scene="crisp" className="portal-page__tabs">
        <div className="portal-page__subnav-row">
          <TabsList variant="underline" aria-label="客户分享视图切换">
            <TabsTrigger value="list">
              链接管理
              {data && <span className="portal-page__tab-badge ui-num">{allRows.length}</span>}
            </TabsTrigger>
            <TabsTrigger value="history">
              访问与变更记录
              {Boolean(data?.recentEvents.length) && (
                <span className="portal-page__tab-badge ui-num">{data!.recentEvents.length}</span>
              )}
            </TabsTrigger>
            <TabsTrigger value="settings">
              默认规则与设定档
              {settingsDirty && <span className="portal-page__tab-dot" aria-label="有未保存更改" />}
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="list" className="portal-page__tab-panel">
          {!data && loading ? (
            <div className="portal-page__surface portal-page__empty" role="status">
              正在读取客户分享链接…
            </div>
          ) : !data ? null : allRows.length === 0 ? (
            <div className="portal-page__surface portal-page__empty">
              <p>本活动还没有客户或分享链接。</p>
              <Button variant="primary" size="sm" scene="crisp" onClick={() => openGenerateDialog()}>
                <Plus size={14} aria-hidden="true" />
                新增分享链接
              </Button>
            </div>
          ) : (
            <>
              <div className="portal-page__toolbar-card">
                <div className="portal-page__search">
                  <Search size={15} aria-hidden="true" />
                  <input
                    type="search"
                    value={searchQuery}
                    placeholder="搜索客户名称、链接末 4 位或粘贴分享链接…"
                    aria-label="搜索客户名称或链接末 4 位"
                    onChange={event => setSearchQuery(event.currentTarget.value)}
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      className="portal-page__search-clear"
                      aria-label="清除搜索关键词"
                      onClick={() => setSearchQuery('')}
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  )}
                </div>

                <div className="portal-page__filter-controls">
                  <div className="portal-page__segmented-scroll">
                    <SegmentedControl<StatusFilter>
                      aria-label="链接状态筛选"
                      size="sm"
                      scene="crisp"
                      value={statusFilter}
                      onValueChange={setStatusFilter}
                    >
                      <SegmentedControlItem value="all">全部 ({allRows.length})</SegmentedControlItem>
                      <SegmentedControlItem value="active">已启用 ({counts.activeCount})</SegmentedControlItem>
                      <SegmentedControlItem value="none">未生成 ({counts.unlinkedCount})</SegmentedControlItem>
                      <SegmentedControlItem value="expired">已过期 ({counts.expiredCount})</SegmentedControlItem>
                      {counts.legacyCount > 0 && (
                        <SegmentedControlItem value="legacy">旧版待更新 ({counts.legacyCount})</SegmentedControlItem>
                      )}
                      {counts.orphanCount > 0 && (
                        <SegmentedControlItem value="orphan">历史链接 ({counts.orphanCount})</SegmentedControlItem>
                      )}
                    </SegmentedControl>
                  </div>
                </div>
              </div>

              {displayedRows.length === 0 ? (
                <div className="portal-page__surface portal-page__empty">
                  <p>没有匹配的客户或分享链接。</p>
                  {hasActiveFilters && (
                    <Button
                      variant="tonal"
                      size="sm"
                      scene="crisp"
                      onClick={() => {
                        setSearchQuery('');
                        setStatusFilter('all');
                      }}
                    >
                      清除筛选条件
                    </Button>
                  )}
                </div>
              ) : (
                <ul className="portal-page__list" role="list">
                  {displayedRows.map(row => {
                    if (row.variant === 'orphan') {
                      const { link } = row;
                      return (
                        <li key={row.key} className="portal-page__item" data-variant="orphan">
                          <div className="portal-page__item-head">
                            <div className="portal-page__item-main">
                              <div className="portal-page__item-title">
                                <strong>{link.customerName}</strong>
                                <span className="portal-page__badge" data-tone="warn">
                                  历史链接（现场临时追加）
                                </span>
                                {link.status === 'expired' && (
                                  <span className="portal-page__badge" data-tone="neutral">
                                    已过期
                                  </span>
                                )}
                              </div>
                              <div className="portal-page__item-meta ui-num">
                                <span className="ui-mono">#portal=····{link.tokenHint}</span>
                                <span>{link.expiresAt ? `有效至 ${formatTime(link.expiresAt)}` : '不设期限'}</span>
                                <span>{link.lastAccessedAt ? `最近访问 ${formatTime(link.lastAccessedAt)}` : '尚未访问'}</span>
                              </div>
                              <p className="portal-page__orphan-note">
                                现场临时追加记录不支持客户分享链接，仅保留撤销入口以便清理历史链接。
                              </p>
                            </div>
                            <div className="portal-page__item-actions">
                              <Button
                                variant="danger"
                                size="sm"
                                scene="crisp"
                                onClick={() => {
                                  setConflictNotice('');
                                  setConfirm({ kind: 'revoke', link, isOrphan: true });
                                }}
                              >
                                <Trash2 size={14} aria-hidden="true" />
                                撤销链接
                              </Button>
                            </div>
                          </div>
                        </li>
                      );
                    }

                    if (row.variant === 'none') {
                      const { customer } = row;
                      return (
                        <li key={row.key} className="portal-page__item" data-variant="none">
                          <div className="portal-page__item-head">
                            <div className="portal-page__item-main">
                              <div className="portal-page__item-title">
                                <strong>{customer.customerName}</strong>
                                <span className="portal-page__badge" data-tone="neutral">
                                  未生成
                                </span>
                                {customer.sourceSystem && (
                                  <span className="portal-page__source">{customer.sourceSystem}</span>
                                )}
                              </div>
                              <div className="portal-page__item-meta ui-num">
                                <span>
                                  {customer.taskCount === 0
                                    ? '团队已有客户 · 本活动暂无需求'
                                    : `${customer.taskCount} 项需求 · 已记录 ${customer.recordedCount}`}
                                </span>
                              </div>
                            </div>
                            <div className="portal-page__item-actions">
                              <Button
                                variant="secondary"
                                size="sm"
                                scene="crisp"
                                onClick={() => openGenerateDialog(customer.customerId)}
                              >
                                <Plus size={14} aria-hidden="true" />
                                生成链接
                              </Button>
                            </div>
                          </div>
                        </li>
                      );
                    }

                    const { customer, link } = row;
                    const isHighlighted = highlightedLinkId === link.linkId;
                    const isExpired = link.status === 'expired';
                    const expiringSoon = link.status === 'active' && isExpiringWithinDays(link.expiresAt);

                    if (row.variant === 'legacy') {
                      return (
                        <li
                          key={row.key}
                          className="portal-page__item"
                          data-variant="legacy"
                          data-state={link.status}
                          data-highlighted={isHighlighted || undefined}
                        >
                          <div className="portal-page__item-head">
                            <div className="portal-page__item-main">
                              <div className="portal-page__item-title">
                                <strong>{customer.customerName}</strong>
                                <span
                                  className="portal-page__badge"
                                  data-tone={
                                    isExpired ? 'warn' : link.accessMode === 'editable' ? 'accent' : 'info'
                                  }
                                >
                                  {isExpired ? '已过期' : accessLabels[link.accessMode]}
                                </span>
                                {isExpired && (
                                  <span className="portal-page__badge" data-tone="neutral">
                                    {accessLabels[link.accessMode]}
                                  </span>
                                )}
                                <LinkOverrideBadges link={link} />
                                {customer.sourceSystem && (
                                  <span className="portal-page__source">{customer.sourceSystem}</span>
                                )}
                              </div>
                              <div className="portal-page__item-meta ui-num">
                                <span>
                                  {customer.taskCount === 0
                                    ? '本活动暂无需求'
                                    : `${customer.taskCount} 项需求 · 已记录 ${customer.recordedCount}`}
                                </span>
                                <span data-warn={expiringSoon || isExpired || undefined}>
                                  {link.expiresAt ? `有效至 ${formatTime(link.expiresAt)}` : '不设期限'}
                                </span>
                                <span>{link.lastAccessedAt ? `最近访问 ${formatTime(link.lastAccessedAt)}` : '尚未访问'}</span>
                                {link.lastEditedAt && <span>最近修改 {formatTime(link.lastEditedAt)}</span>}
                              </div>
                            </div>

                            <div className="portal-page__item-actions">
                              <Button
                                variant="secondary"
                                size="sm"
                                scene="crisp"
                                onClick={() => {
                                  setConflictNotice('');
                                  setEditing(link);
                                }}
                              >
                                <SlidersHorizontal size={14} aria-hidden="true" />
                                调整设置
                              </Button>
                              <Menu>
                                <MenuTrigger
                                  className="portal-page__menu-trigger"
                                  aria-label={`更多操作：${customer.customerName}`}
                                >
                                  <MoreHorizontal size={16} aria-hidden="true" />
                                </MenuTrigger>
                                <MenuContent scene="crisp" align="end">
                                  <MenuItem
                                    onClick={() => {
                                      setConflictNotice('');
                                      setEditing(link);
                                    }}
                                  >
                                    调整权限与规则
                                  </MenuItem>
                                  <MenuSeparator />
                                  <MenuItem
                                    onClick={() => {
                                      setConflictNotice('');
                                      setConfirm({ kind: 'rotate', link });
                                    }}
                                  >
                                    重新生成链接
                                  </MenuItem>
                                  <MenuItem
                                    tone="danger"
                                    onClick={() => {
                                      setConflictNotice('');
                                      setConfirm({ kind: 'revoke', link });
                                    }}
                                  >
                                    撤销链接
                                  </MenuItem>
                                </MenuContent>
                              </Menu>
                            </div>
                          </div>

                          <div className="portal-page__legacy-strip">
                            <div className="portal-page__legacy-text">
                              <code className="portal-page__tail-pill ui-mono">#portal=····{link.tokenHint}</code>
                              <span>旧版链接未保存密文，重新生成一次后即可随时查看与复制完整网址。</span>
                            </div>
                            <Button
                              variant="secondary"
                              size="sm"
                              scene="crisp"
                              onClick={() => {
                                setConflictNotice('');
                                setConfirm({ kind: 'rotate', link });
                              }}
                            >
                              <RotateCw size={13} aria-hidden="true" />
                              重新生成
                            </Button>
                          </div>
                        </li>
                      );
                    }

                    // Variant 1: `hasToken` — Anytime View & 1-Click Copy!
                    const isExpanded = expandedLinkIds.has(link.linkId);
                    const rowCopyKey = `row:${link.linkId}`;
                    const isCopied = copiedKey === rowCopyKey;
                    const isCopyFailed = copyFailedKey === rowCopyKey;

                    return (
                      <li
                        key={row.key}
                        className="portal-page__item"
                        data-variant="hasToken"
                        data-state={link.status}
                        data-highlighted={isHighlighted || undefined}
                      >
                        <div className="portal-page__item-head">
                          <div className="portal-page__item-main">
                            <div className="portal-page__item-title">
                              <strong>{customer.customerName}</strong>
                              <span
                                className="portal-page__badge"
                                data-tone={
                                  isExpired ? 'warn' : link.accessMode === 'editable' ? 'accent' : 'info'
                                }
                              >
                                {isExpired ? '已过期' : accessLabels[link.accessMode]}
                              </span>
                              {isExpired && (
                                <span className="portal-page__badge" data-tone="neutral">
                                  {accessLabels[link.accessMode]}
                                </span>
                              )}
                              <LinkOverrideBadges link={link} />
                              {customer.sourceSystem && (
                                <span className="portal-page__source">{customer.sourceSystem}</span>
                              )}
                            </div>

                            <div className="portal-page__item-meta ui-num">
                              <span>
                                {customer.taskCount === 0
                                  ? '本活动暂无需求'
                                  : `${customer.taskCount} 项需求 · 已记录 ${customer.recordedCount}`}
                              </span>
                              <span data-warn={expiringSoon || isExpired || undefined}>
                                {link.expiresAt ? `有效至 ${formatTime(link.expiresAt)}` : '不设期限'}
                              </span>
                              <span>{link.lastAccessedAt ? `最近访问 ${formatTime(link.lastAccessedAt)}` : '尚未访问'}</span>
                              {link.lastEditedAt && <span>最近修改 {formatTime(link.lastEditedAt)}</span>}
                            </div>
                          </div>

                          <div className="portal-page__item-actions">
                            <Button
                              variant="secondary"
                              size="sm"
                              scene="crisp"
                              onClick={() => {
                                setConflictNotice('');
                                setEditing(link);
                              }}
                            >
                              <SlidersHorizontal size={14} aria-hidden="true" />
                              调整设置
                            </Button>
                            <Menu>
                              <MenuTrigger
                                className="portal-page__menu-trigger"
                                aria-label={`更多操作：${customer.customerName}`}
                              >
                                <MoreHorizontal size={16} aria-hidden="true" />
                              </MenuTrigger>
                              <MenuContent scene="crisp" align="end">
                                <MenuItem
                                  onClick={() => {
                                    setConflictNotice('');
                                    setEditing(link);
                                  }}
                                >
                                  调整权限与规则
                                </MenuItem>
                                {row.fullUrl && (
                                  <MenuItem
                                    onClick={() => {
                                      window.open(row.fullUrl!, '_blank', 'noopener,noreferrer');
                                    }}
                                  >
                                    打开客户视角预览
                                  </MenuItem>
                                )}
                                <MenuSeparator />
                                <MenuItem
                                  onClick={() => {
                                    setConflictNotice('');
                                    setConfirm({ kind: 'rotate', link });
                                  }}
                                >
                                  重新生成链接
                                </MenuItem>
                                <MenuItem
                                  tone="danger"
                                  onClick={() => {
                                    setConflictNotice('');
                                    setConfirm({ kind: 'revoke', link });
                                  }}
                                >
                                  撤销链接
                                </MenuItem>
                              </MenuContent>
                            </Menu>
                          </div>
                        </div>

                        <div className="portal-page__url-bar" data-expanded={isExpanded || undefined}>
                          <code
                            ref={el => {
                              if (el) codeRefs.current.set(link.linkId, el);
                              else codeRefs.current.delete(link.linkId);
                            }}
                            className="portal-page__url-code ui-mono"
                            tabIndex={isExpanded ? 0 : undefined}
                            aria-label={`${customer.customerName} 的分享链接`}
                          >
                            {isExpanded
                              ? (row.fullUrl ?? `#portal=${row.token}`)
                              : `#portal=····${link.tokenHint}`}
                          </code>

                          <div className="portal-page__url-actions">
                            <Button
                              variant="ghost"
                              size="sm"
                              scene="crisp"
                              aria-expanded={isExpanded}
                              onClick={() => toggleExpanded(link.linkId)}
                            >
                              {isExpanded ? (
                                <EyeOff size={14} aria-hidden="true" />
                              ) : (
                                <Eye size={14} aria-hidden="true" />
                              )}
                              {isExpanded ? '收起完整链接' : '查看完整链接'}
                            </Button>

                            {row.fullUrl && (
                              <a
                                href={row.fullUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="portal-page__preview-link"
                                aria-label={`在新标签页打开 ${customer.customerName} 的分享清单`}
                                title="在新标签页打开客户视角预览"
                              >
                                <ExternalLink size={13} aria-hidden="true" />
                                <span>预览</span>
                              </a>
                            )}

                            <Button
                              variant={isCopied ? 'secondary' : 'tonal'}
                              size="sm"
                              scene="crisp"
                              disabled={!row.fullUrl}
                              className={isCopied ? 'portal-page__copy-btn--ok' : undefined}
                              onClick={() => void handleCopyUrl(rowCopyKey, link.linkId, row.fullUrl)}
                            >
                              {isCopied ? (
                                <Check size={14} aria-hidden="true" />
                              ) : (
                                <Copy size={14} aria-hidden="true" />
                              )}
                              {isCopied ? '已复制' : '复制链接'}
                            </Button>
                          </div>
                        </div>

                        {isCopyFailed && (
                          <p className="portal-page__copy-hint" role="status">
                            当前浏览器限制自动复制，已为你展开并选中完整链接，请按复制快捷键手动复制。
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}

          {data && revokedLinks.length > 0 && (
            <details className="portal-page__revoked">
              <summary>
                已撤销的历史链接（<span className="ui-num">{revokedLinks.length}</span>）
              </summary>
              <ul className="portal-page__revoked-list" role="list">
                {revokedLinks.map(link => (
                  <li key={link.linkId} className="portal-page__revoked-item">
                    <div className="portal-page__revoked-main">
                      <strong>{link.customerName}</strong>
                      <span className="portal-page__item-meta ui-num">
                        <code className="ui-mono">#portal=····{link.tokenHint}</code>
                        <span>撤销于 {formatTime(link.revokedAt)}</span>
                      </span>
                    </div>
                    <span className="portal-page__badge" data-tone="danger">
                      已撤销
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </TabsContent>

        <TabsContent value="history" className="portal-page__tab-panel">
          {!data?.recentEvents.length ? (
            <div className="portal-page__surface portal-page__empty">
              <p>{loading && !data ? '正在读取访问与变更记录…' : '暂无访问与变更记录。'}</p>
            </div>
          ) : (
            <ol className="portal-page__history">
              {data.recentEvents.map(event => {
                const summary = eventDetailSummary(event);
                return (
                  <li key={event.id}>
                    <div className="portal-page__history-line">
                      <strong>{portalEventKindLabel(event.eventKind)}</strong>
                      <span className="portal-page__actor" data-actor={event.actorKind}>
                        {event.actorKind === 'manager' ? '主办团队' : '客户访问'}
                      </span>
                      <span className="portal-page__history-customer">{event.customerName}</span>
                    </div>
                    <div className="portal-page__history-meta ui-num">
                      <span>{formatTime(event.occurredAt)}</span>
                      {event.actorName && <span>{event.actorName}</span>}
                      {summary && <span>{summary}</span>}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </TabsContent>

        <TabsContent value="settings" keepMounted className="portal-page__tab-panel">
          {!data && loading ? (
            <div className="portal-page__surface portal-page__empty" role="status">
              正在读取默认规则与设定档…
            </div>
          ) : !data ? null : (
            <div className="portal-page__settings-stack" ref={settingsTopRef}>
              <EventSettingsPanel
                scope={stableScope}
                eventSettings={eventSettings}
                isTeamMember={isTeamMember}
                canManageTeamProfiles={canManageTeamProfiles}
                teamProfiles={teamProfiles}
                pendingApplyProfile={pendingApplyProfile}
                onConsumePendingProfile={() => setPendingApplyProfile(null)}
                onDirtyChange={setSettingsDirty}
                onRefresh={() => void refresh()}
                onSaved={saved => {
                  setData(previous => (previous ? { ...previous, eventSettings: saved } : previous));
                  setConflictNotice('');
                  setBanner({
                    tone: 'ok',
                    message: '已保存本活动默认分享规则，未单独覆写的客户链接将实时生效。',
                  });
                  void refresh();
                }}
                onSaveAsProfile={seed => {
                  setEditingProfile(null);
                  setProfileSeedDraft(seed);
                  setProfileDialogOpen(true);
                }}
              />

              {isTeamMember && (
                <TeamProfilesSection
                  profiles={teamProfiles}
                  canManage={canManageTeamProfiles}
                  settingDefaultId={settingDefaultProfileId}
                  onApplyToEvent={profile => {
                    setPendingApplyProfile({ profile, nonce: Date.now() });
                    setBanner({
                      tone: 'info',
                      message: `已将设定档「${profile.name}」载入本活动表单，请确认后点击「保存活动默认规则」。`,
                    });
                    settingsTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }}
                  onCreate={() => {
                    setEditingProfile(null);
                    setProfileSeedDraft(null);
                    setProfileDialogOpen(true);
                  }}
                  onEdit={profile => {
                    setEditingProfile(profile);
                    setProfileSeedDraft(null);
                    setProfileDialogOpen(true);
                  }}
                  onSetDefault={profile => void handleSetDefaultProfile(profile)}
                  onDelete={profile => {
                    setConflictNotice('');
                    setDeleteProfileTarget(profile);
                  }}
                />
              )}
            </div>
          )}
        </TabsContent>
      </Tabs>

      {/* Dialogs */}
      <GenerateDialog
        open={generateOpen}
        onClose={() => {
          setGenerateOpen(false);
          setPreselectCustomerId(undefined);
        }}
        scope={stableScope}
        entries={normalEntries}
        preselectCustomerId={preselectCustomerId}
        eventSettings={eventSettings}
        isTeamMember={isTeamMember}
        teamProfiles={teamProfiles}
        onCreated={(token, link) => {
          setGenerateOpen(false);
          setPreselectCustomerId(undefined);
          recordIssuedLink(token, link, false);
        }}
        onDuplicateWithoutToken={() => {
          setGenerateOpen(false);
          setPreselectCustomerId(undefined);
          setBanner({
            tone: 'info',
            message: '此生成操作此前已完成，已为你刷新最新链接列表。',
          });
          void refresh();
        }}
        onRefresh={() => void refresh()}
      />

      <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} onConfirm={runConfirm} />

      <SettingsDialog
        link={editing}
        scope={stableScope}
        eventSettings={eventSettings}
        isTeamMember={isTeamMember}
        teamProfiles={teamProfiles}
        onClose={() => setEditing(null)}
        onRefresh={() => void refresh()}
        onSaved={updated => {
          const maybeToken = readPortalLinkToken(updated);
          if (maybeToken) {
            setIssuedTokensByLinkId(previous => ({ ...previous, [updated.linkId]: maybeToken }));
          }
          setEditing(null);
          setConflictNotice('');
          setBanner({
            tone: 'ok',
            message: `已更新「${updated.customerName}」的分享链接设置。`,
            linkId: updated.linkId,
            customerName: updated.customerName,
          });
          void refresh();
        }}
      />

      <ProfileEditorDialog
        open={profileDialogOpen}
        editingProfile={editingProfile}
        latestProfile={
          editingProfile
            ? (teamProfiles.find(item => item.profileId === editingProfile.profileId) ?? null)
            : null
        }
        seedDraft={profileSeedDraft}
        scope={stableScope}
        onClose={() => {
          setProfileDialogOpen(false);
          setEditingProfile(null);
          setProfileSeedDraft(null);
        }}
        onRefresh={() => void refresh()}
        onSaved={(saved, isNew) => {
          setProfileDialogOpen(false);
          setEditingProfile(null);
          setProfileSeedDraft(null);
          setConflictNotice('');
          setData(previous => {
            if (!previous) return previous;
            const others = previous.teamProfiles
              .filter(item => item.profileId !== saved.profileId)
              .map(item => (saved.isDefault ? { ...item, isDefault: false } : item));
            return {
              ...previous,
              teamProfiles: [saved, ...others],
            };
          });
          setBanner({
            tone: 'ok',
            message: isNew
              ? `已创建团队设定档「${saved.name}」。`
              : `已更新团队设定档「${saved.name}」。`,
          });
          void refresh();
        }}
      />

      <DeleteProfileConfirmDialog
        profile={deleteProfileTarget}
        latestProfile={
          deleteProfileTarget
            ? (teamProfiles.find(item => item.profileId === deleteProfileTarget.profileId) ?? null)
            : null
        }
        scope={stableScope}
        onClose={() => setDeleteProfileTarget(null)}
        onRefresh={() => void refresh()}
        onDeleted={deleted => {
          setDeleteProfileTarget(null);
          setConflictNotice('');
          setData(previous => {
            if (!previous) return previous;
            return {
              ...previous,
              teamProfiles: previous.teamProfiles.filter(item => item.profileId !== deleted.profileId),
            };
          });
          setBanner({
            tone: 'info',
            message: `已归档团队设定档「${deleted.name}」。`,
          });
          void refresh();
        }}
      />
    </section>
  );
}
