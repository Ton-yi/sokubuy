import {
  FIVE_TIER_PRIORITIES,
  THREE_TIER_PRIORITIES,
  PRIORITY_SHORT_LABELS,
  allowedPrioritiesForEventMode,
  normalizeAllowedPriorities,
  resolveEffectivePortalPriorities,
  type DemandPriority,
  type EventPriorityMode,
} from '../domain/priority.ts';
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type Dispatch, type FormEvent, type SetStateAction } from 'react';
import {
  AlertTriangle,
  Bell,
  ImagePlus,
  Check,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Link2,
  ListTodo,
  Lock,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Plus,
  ReceiptText,
  RotateCw,
  Save,
  Search,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import {
  buildCustomerPortalUrl,
  cloneCustomerPortalFieldPolicy,
  createCustomerPortalLink,
  CustomerPortalAccessError,
  CustomerPortalConflictError,
  CustomerPortalLockedError,
  DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
  CUSTOMER_PORTAL_MAX_NOTICE_IMAGES,
  uploadCustomerPortalNoticeImage,
  createCustomerPortalNoticeImageDraft,
  deleteCustomerPortalNoticeImages,
  loadCustomerPortalLinks,
  executeEventCustomerRenameMerge,
  previewEventCustomerRenameMerge,
  type EventCustomerRenamePreview,
  type EventCustomerRenameResult,
  portalEventKindLabel,
  revokeCustomerPortalLink,
  sameCustomerPortalFieldPolicy,
  sameCustomerPortalNotice,
  setCustomerPortalChatPermissions,
  setCustomerPortalLinkControls,
  summarizePortalFieldPolicy,
  updateCustomerPortalEventSettings,
  updateCustomerPortalLink,
  type CustomerPortalAccessMode,
  type CustomerPortalAuditEvent,
  type CustomerPortalChatPermission,
  type CustomerPortalChatRoomOption,
  type CustomerPortalConfigurableFieldKey,
  type CustomerPortalCustomerRow,
  type CustomerPortalEventSettings,
  type CustomerPortalFieldMode,
  type CustomerPortalFieldPolicy,
  type CustomerPortalLinkSummary,
  type CustomerPortalLinksResponse,
  type CustomerPortalNoticeConfig,
  type CustomerPortalNoticeInput,
  type CustomerPortalChatPermissionGrant,
  sameCustomerPortalChatPermissions,
  summarizePortalChatPermissions,
  type CustomerPortalProfile,
  type CustomerPortalProfileExpiryMode,
  type CustomerPortalProfileScopeKind,
  type CustomerPortalTypedIntakeLinkSummary,
} from '../lib/customer-portal.ts';
import {
  buildCustomerPortalIntakeUrl,
  createCustomerPortalIntakeLink,
  updateCustomerPortalIntakeLink,
  type CustomerPortalIntakeLinkPayloadInput,
} from '../lib/customer-portal-intake.ts';
import {
  applyProfileExpiryToLinkEditor,
  defaultExpiryDaysToLinkExpiryState,
  eventSettingsExpiryConfirmationError,
  expiryDaysToState,
  profileExpiryMatchesEventSettings,
  resolveEventSettingsProfileExpiry,
  resolveExpiryDays,
  resolveLinkEditorPresetExpiry,
  resolveProfileExactDateTimeForEvent,
  sanitizeCrossEventNoticeImages,
  tryResolveExpiryDays,
  type EventSettingsPendingExpiryConfirmation,
  type EventSettingsPreservedPresetExpiry,
  type ExpiryDaysChoice,
  type PreservedLinkPresetExpiry,
} from '../lib/customer-portal-settings.ts';
import { PortalPolicyPresetBar, type ProfileChange } from './PortalPolicyPresetBar.tsx';
import { ChildLinkExpiryTabs, FrostedDateTimePicker } from './FrostedDateTimePicker.tsx';
import { MarkdownModeToggle, SafeMarkdown, type MarkdownEditorMode } from './SafeMarkdown.tsx';
import {
  DEFAULT_CHILD_LINK_EXPIRY,
  fromChildExpiryDbFields,
  isValidIsoDateTime,
  toChildExpiryDbFields,
  type ChildLinkExpiryValue,
} from '../lib/frosted-datetime-model.ts';
import {
  CustomerPortalIntakeManager,
  IntakeDefaultsEditor,
  IntakeQuotaField,
  IntakeVerificationField,
} from './CustomerPortalIntakeManager.tsx';
import {
  normalizeIntakeDefaults,
  sameCustomerPortalIntakeDefaults,
  validateIntakeDefaultsInput,
  type CustomerPortalIntakeDefaults,
} from '../lib/customer-portal-intake-model.ts';
import {
  derivePortalAiEditorState,
  selectAllPortalAiModels,
  setPortalAiAutofillEnabled,
  setPortalAiVisionAllowed,
  setPortalCatalogImageUploadAllowed,
  summarizeBoothMetadataDetails,
  summarizePortalAiPolicyTags,
  togglePortalAiModel,
} from '../lib/portal-ai-policy-editor.ts';
import { TWEET_AI_MODEL_LABELS, TWEET_AI_MODELS } from '../lib/tweet-ai-autofill.ts';
import { PortalNoticeImages } from './PortalNoticeImages.tsx';
import { imageInputEvents } from '../lib/image-input-events.ts';
import { operationId } from '../lib/id.ts';
import { normalizeCustomerName, syncRenamedCustomerSelectionMemory } from '../lib/customer-selection-memory.ts';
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
  eventPriorityMode?: EventPriorityMode;
  scope: TaskManagementScope;
  eventName: string;
  eventStatus?: string;
  onOpenTasks?: () => void;
  onOpenReconciliation?: () => void;
};

type PageTab = 'list' | 'intake' | 'history' | 'settings';
type StatusFilter = 'all' | 'active' | 'none' | 'expired' | 'legacy' | 'orphan';
type Expiry = '7d' | '30d' | 'none' | 'custom';
type EditExpiry = 'keep' | Expiry;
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
  copyUrl?: string;
  copyKey?: string;
  copyLabel?: string;
};

type NormalCustomerEntry = {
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

const FIELD_TEMPORARY_SOURCE = 'stallrun.field.temporary';
const DAY_MS = 24 * 60 * 60 * 1000;
const EXPIRING_SOON_WINDOW_MS = 7 * DAY_MS;

const DEFAULT_NOTICE_CONFIG: CustomerPortalNoticeConfig = {
  enabled: false,
  title: '',
  body: '',
  images: [],
  version: 0,
};

const DEFAULT_EVENT_SETTINGS: CustomerPortalEventSettings = {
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

const PRIORITY_FIELD_DESCRIPTIONS: Record<EventPriorityMode, string> = {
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
  return cloneCustomerPortalFieldPolicy(policy);
}

function toNoticeInput(
  notice: CustomerPortalNoticeConfig | CustomerPortalNoticeInput | null | undefined,
): CustomerPortalNoticeInput {
  return {
    enabled: Boolean(notice?.enabled),
    title: notice?.title ?? '',
    body: notice?.body ?? '',
    images: [...(notice?.images ?? [])],
  };
}

function normalizeNoticeInput(notice: CustomerPortalNoticeInput): CustomerPortalNoticeInput {
  return {
    enabled: notice.enabled,
    title: notice.title.trim(),
    body: notice.body.trim(),
    images: [...(notice.images ?? [])],
  };
}

function validateNoticeInput(notice: CustomerPortalNoticeInput): string | null {
  if (!notice.enabled) return null;
  const title = notice.title.trim();
  const body = notice.body.trim();
  if (!title) return '开启告知说明时，请填写告知标题。';
  if ([...title].length > 120) return '告知标题最多 120 个字符。';
  if (!body && !notice.images?.length) return '请填写告知正文或添加附图。';
  if ([...body].length > 4000) return '告知正文最多 4000 个字符。';
  return null;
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

const chatPermissionLabels: Record<CustomerPortalChatPermission, string> = {
  none: '禁止',
  read: '仅查看',
  write: '可发言',
};

const chatRoomKindLabels: Record<CustomerPortalChatRoomOption['kind'], string> = {
  main: '主聊天室',
  day: '活动日',
  venue: '场馆聊天室',
};

function displayCustomerName(name: string | null | undefined): string {
  return name?.trim() || '未命名客户';
}

export function LinkOverrideBadges({
  link,
  chatRooms,
  supportsStage8fControls,
  eventPriorityMode,
}: {
  link: CustomerPortalLinkSummary;
  chatRooms: readonly CustomerPortalChatRoomOption[];
  supportsStage8fControls: boolean;
  eventPriorityMode: EventPriorityMode;
}) {
  const hasFieldOverride = link.fieldPolicyOverride != null;
  const hideQuickPresets = link.effectiveShowProductQuickPresets === false;
  const fieldOverrideSummary = hasFieldOverride
    ? summarizePortalFieldPolicy(link.fieldPolicyOverride!, eventPriorityMode, {
        showProductQuickPresets: link.effectiveShowProductQuickPresets,
      })
    : '';
  const aiOverrideTags = hasFieldOverride
    ? summarizePortalAiPolicyTags(link.fieldPolicyOverride!, { onlyRestrictions: true })
    : [];
  const noticeOverride = link.noticeOverride ?? null;
  const chatPerms = link.chatPermissions ?? [];
  const showCutoff = supportsStage8fControls && Boolean(link.effectiveCutoffLocked);
  const showRealtimeBlocked = supportsStage8fControls && link.effectiveAllowRealtimeImport === false;
  const showChatCount = chatRooms.length > 0 || chatPerms.length > 0;
  const fromIntake = Boolean(link.sourceIntakeId);
  const hasCollision = Boolean(link.customerIdentity?.hasCollision);
  const hasPin = Boolean(link.hasRecoveryPin);
  const pinLocked = Boolean(link.recoveryPinLocked);
  if (!hasFieldOverride && !hideQuickPresets && !noticeOverride && !showCutoff && !showRealtimeBlocked && !showChatCount
    && !fromIntake && !hasCollision && !hasPin && !pinLocked) return null;

  const roomLabelById = new Map(chatRooms.map(room => [room.id, room.label] as const));
  const chatTitle = chatPerms
    .map(grant => `${roomLabelById.get(grant.roomId) ?? '聊天室'}（${chatPermissionLabels[grant.permission]}）`)
    .join('、');

  return (
    <>
      {fromIntake && (
        <span
          className="portal-page__badge"
          data-tone="info"
          title={link.sourceIntakeLabel ? `来自公开招单：${link.sourceIntakeLabel}` : '来自公开招单母链接'}
        >
          公开招单{link.sourceIntakeLabel ? ` · ${link.sourceIntakeLabel}` : ''}
        </span>
      )}
      {hasCollision && (
        <span
          className="portal-page__badge"
          data-tone="warn"
          title={`本活动存在同名客户，已自动附加尾码 #${link.customerIdentity?.nameSuffix ?? ''}，可随时改名或合并`}
        >
          同名尾码 #{link.customerIdentity?.nameSuffix ?? ''}
        </span>
      )}
      {pinLocked ? (
        <span className="portal-page__badge" data-tone="warn" title="该链接的 6 位找回码因多次试错已锁定，客户在专属页重设或管理员轮换后恢复">
          找回码已锁定
        </span>
      ) : hasPin ? (
        <span className="portal-page__badge" data-tone="neutral" title="客户已启用 6 位跨装置找回码">
          已设找回码
        </span>
      ) : null}
      {showCutoff && (
        <span className="portal-page__badge" data-tone="warn" title={link.cutoffLocked ? '此链接已开启截单锁定' : '活动整场截单锁定生效中'}>
          <Lock size={10} aria-hidden="true" />
          已截单
        </span>
      )}
      {showRealtimeBlocked && (
        <span className="portal-page__badge" data-tone="neutral" title="活动进行中禁止修改需求">
          活动期禁改
        </span>
      )}
      {showChatCount && (
        <span className="portal-page__badge ui-num" data-tone="info" title={chatTitle}>
          <MessageSquare size={10} aria-hidden="true" />
          {(link.chatPermissionsOverride ?? chatPerms.length > 0) ? '自定义' : '跟随活动默认'} · {summarizePortalChatPermissions(chatPerms, chatRooms)}
        </span>
      )}
      {hasFieldOverride && (
        <span className="portal-page__badge" data-tone="override" title={fieldOverrideSummary}>
          自定义字段
        </span>
      )}
      {hideQuickPresets && (
        <span className="portal-page__badge" data-tone="neutral" title="已对客户隐藏商品名快捷输入按钮">
          隐藏商品名快捷按钮
        </span>
      )}
      {aiOverrideTags.map(tag => (
        <span key={tag} className="portal-page__badge" data-tone="neutral" title={fieldOverrideSummary}>
          {tag}
        </span>
      ))}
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
  includeKeep, disabled = false,
  keepLabel,
  keepHint,
  idPrefix,
  defaultAnchorIso,
  eventStartDate,
  eventEndDate,
}: {
  value: EditExpiry;
  onChange: (value: EditExpiry) => void;
  custom: string;
  onCustomChange: (value: string) => void;
  includeKeep?: boolean;
  disabled?: boolean;
  keepLabel?: string;
  keepHint?: string;
  idPrefix: string;
  defaultAnchorIso?: string | null;
  eventStartDate?: string | null;
  eventEndDate?: string | null;
}) {
  // `custom` may hold a full ISO string or a legacy local `YYYY-MM-DDTHH:mm`; hand the picker a real ISO instant.
  const customIso = isValidIsoDateTime(custom) ? new Date(custom).toISOString() : null;
  return (
    <div className="portal-page__field">
      <div className="portal-page__inline-row">
        <span id={`${idPrefix}-expiry`}>有效期</span>
        <div className="portal-page__segmented-scroll">
          <SegmentedControl<EditExpiry>
            disabled={disabled}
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
      </div>
      {value === 'custom' && (
        <div className="portal-page__field">
          <span id={`${idPrefix}-expiry-custom-label`}>到期时间</span>
          <FrostedDateTimePicker
            id={`${idPrefix}-expiry-custom`}
            value={customIso}
            onChange={nextIso => onCustomChange(nextIso ?? '')}
            defaultAnchorIso={defaultAnchorIso}
            eventStartDate={eventStartDate}
            eventEndDate={eventEndDate}
            placeholder="选择截止日期时间"
            ariaLabel="到期时间"
            disabled={disabled}
          />
        </div>
      )}
      {value === 'keep' && keepHint && (
        <small className="portal-page__hint">{keepHint}</small>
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
  const invalidDays = tryResolveExpiryDays(value, customDays) === 'invalid';
  return (
    <div className="portal-page__field">
      <div className="portal-page__inline-row">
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
            aria-invalid={invalidDays || undefined}
            aria-describedby={invalidDays ? `${idPrefix}-days-error` : undefined}
            onChange={event => onCustomDaysChange(event.currentTarget.value)}
          />
          <span className="portal-page__days-suffix">天（1–365）</span>
        </div>
      )}
      {invalidDays && <small id={`${idPrefix}-days-error`} className="portal-page__error">请填写 1 至 365 之间的整数天数。</small>}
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

export function policyForSubmit(
  policy: CustomerPortalFieldPolicy,
  supportsPriorityControls: boolean,
): CustomerPortalFieldPolicy {
  const cloned = cloneCustomerPortalFieldPolicy(policy);
  if (supportsPriorityControls) return cloned;
  const { allowedPriorities: _unused, ...legacy } = cloned;
  return legacy;
}

export function FieldPolicyEditor({
  value,
  onChange,
  showProductQuickPresets = true,
  onShowProductQuickPresetsChange,
  showProductQuickPresetsDisabled = false,
  accessMode,
  idPrefix,
  compact = false,
  disabled = false,
  eventPriorityMode,
  supportsPriorityControls = true,
}: {
  value: CustomerPortalFieldPolicy;
  onChange: (next: CustomerPortalFieldPolicy) => void;
  showProductQuickPresets?: boolean;
  onShowProductQuickPresetsChange?: (next: boolean) => void;
  showProductQuickPresetsDisabled?: boolean;
  accessMode?: CustomerPortalAccessMode;
  idPrefix: string;
  compact?: boolean;
  disabled?: boolean;
  eventPriorityMode: EventPriorityMode;
  supportsPriorityControls?: boolean;
}) {
  const readOnly = accessMode === 'read_only';
  const priorityOff = eventPriorityMode === 'off';
  const aiState = derivePortalAiEditorState(value);
  const tierSet: readonly DemandPriority[] =
    eventPriorityMode === 'five_tier' ? FIVE_TIER_PRIORITIES : THREE_TIER_PRIORITIES;
  const effectiveAllowed = resolveEffectivePortalPriorities(eventPriorityMode, value.allowedPriorities);
  const effectiveSet = new Set<DemandPriority>(effectiveAllowed);
  const fullDefault = allowedPrioritiesForEventMode(eventPriorityMode);
  const matchesFullDefault =
    effectiveAllowed.length === fullDefault.length &&
    fullDefault.every(tier => effectiveSet.has(tier));
  const matchesThreeTier =
    eventPriorityMode === 'five_tier' &&
    effectiveAllowed.length === THREE_TIER_PRIORITIES.length &&
    THREE_TIER_PRIORITIES.every(tier => effectiveSet.has(tier));

  const applyAllowed = (next: readonly DemandPriority[]) => {
    onChange({ ...value, allowedPriorities: normalizeAllowedPriorities(next) });
  };

  const toggleTier = (tier: DemandPriority) => {
    if (effectiveSet.has(tier)) {
      if (effectiveSet.size <= 1) return;
      applyAllowed(effectiveAllowed.filter(active => active !== tier));
      return;
    }
    applyAllowed([...effectiveAllowed, tier]);
  };

  const handlePriorityModeChange = (nextMode: CustomerPortalFieldMode) => {
    const nextValue: CustomerPortalFieldPolicy = { ...value, priority: nextMode };
    if (supportsPriorityControls && nextMode !== 'hidden' && !priorityOff) {
      const currentEffective = resolveEffectivePortalPriorities(eventPriorityMode, value.allowedPriorities);
      if (currentEffective.length === 0) {
        nextValue.allowedPriorities = [...allowedPrioritiesForEventMode(eventPriorityMode)];
      }
    }
    onChange(nextValue);
  };

  return (
    <div className="portal-page__policy-editor" data-compact={compact || undefined} data-readonly={readOnly || undefined}>
      <div className="portal-page__subblock-head">
        <div>
          <strong>字段与操作规则</strong>
          <p className="portal-page__hint">控制客户在可编辑模式下可执行的操作与表单可见／必填字段。</p>
        </div>
        <span className="portal-page__fixed-pill">商品名称、需求数量维持必填</span>
      </div>

      {readOnly && (
        <p className="portal-page__readonly-note" role="note">
          当前权限为「只读查看」，以下规则会在切换为「可编辑需求」时生效，仍可预先配置。
        </p>
      )}

      <div className="portal-page__policy-rows">
        <label className="portal-page__policy-row portal-page__policy-row--switch"
          data-checked={value.allowAdd || undefined}>
          <span className="portal-page__policy-row-text">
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

        <label className="portal-page__policy-row portal-page__policy-row--switch"
          data-checked={value.allowRemove || undefined}>
          <span className="portal-page__policy-row-text">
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

        {onShowProductQuickPresetsChange && (
          <label
            className="portal-page__policy-row portal-page__policy-row--switch"
            htmlFor={`${idPrefix}-show-product-quick-presets`}
            data-checked={showProductQuickPresets || undefined}
            data-disabled-soft={showProductQuickPresetsDisabled || undefined}
          >
            <span className="portal-page__policy-row-text">
              <strong>向客户显示商品名快捷输入按钮</strong>
              <small>
                {showProductQuickPresetsDisabled
                  ? '当前数据库尚未升级此开关，待迁移生效后可保存调整（默认开启）。'
                  : '开启后客户填单时可使用本团队配置的商品名快捷输入按钮（不包含管理设置入口）；关闭后仅显示普通输入框。'}
              </small>
            </span>
            <span className="portal-page__toggle">
              <input
                id={`${idPrefix}-show-product-quick-presets`}
                type="checkbox"
                disabled={disabled || showProductQuickPresetsDisabled}
                checked={showProductQuickPresets}
                onChange={event => onShowProductQuickPresetsChange(event.currentTarget.checked)}
              />
              <span className="portal-page__toggle-track" aria-hidden="true" />
            </span>
          </label>
        )}

        {CONFIGURABLE_FIELDS.map(field => {
          if (field.key === 'priority' && priorityOff) return null;
          const mode = value[field.key];
          const labelId = `${idPrefix}-field-${field.key}`;
          const description =
            field.key === 'priority' ? PRIORITY_FIELD_DESCRIPTIONS[eventPriorityMode] : field.description;
          const onModeChange = (nextMode: CustomerPortalFieldMode) => {
            if (field.key === 'priority') {
              handlePriorityModeChange(nextMode);
              return;
            }
            onChange({ ...value, [field.key]: nextMode });
          };
          const showPriorityTiers = supportsPriorityControls && field.key === 'priority' && !priorityOff && mode !== 'hidden';
          const lastActive = effectiveSet.size <= 1;
          return (
            <Fragment key={field.key}>
              <div className="portal-page__policy-row" data-mode={mode}>
                <div className="portal-page__policy-row-text">
                  <strong id={labelId}>{field.label}</strong>
                  <small>{description}</small>
                </div>
                <SegmentedControl<CustomerPortalFieldMode>
                  aria-labelledby={labelId}
                  size="sm"
                  scene="crisp"
                  disabled={disabled}
                  value={mode}
                  onValueChange={onModeChange}
                >
                  {(['hidden', 'optional', 'required'] as CustomerPortalFieldMode[]).map(option => (
                    <SegmentedControlItem key={option} value={option}>
                      {fieldModeLabels[option]}
                    </SegmentedControlItem>
                  ))}
                </SegmentedControl>
              </div>
              {showPriorityTiers && (
                <div className="portal-page__policy-row portal-page__policy-row--tiers" data-mode={mode}>
                  <div className="portal-page__priority-tiers-head">
                    <span className="portal-page__priority-tiers-label">可用优先级档位</span>
                    {eventPriorityMode === 'five_tier' && (
                      <div className="portal-page__priority-quick">
                        <button
                          type="button"
                          className="portal-page__priority-quick-pill"
                          data-active={matchesThreeTier || undefined}
                          aria-pressed={matchesThreeTier}
                          disabled={disabled}
                          onClick={() => applyAllowed(THREE_TIER_PRIORITIES)}
                        >
                          3 档
                        </button>
                        <button
                          type="button"
                          className="portal-page__priority-quick-pill"
                          data-active={matchesFullDefault || undefined}
                          aria-pressed={matchesFullDefault}
                          disabled={disabled}
                          onClick={() => applyAllowed(FIVE_TIER_PRIORITIES)}
                        >
                          5 档
                        </button>
                      </div>
                    )}
                    {eventPriorityMode === 'three_tier' && !matchesFullDefault && (
                      <div className="portal-page__priority-quick">
                        <button
                          type="button"
                          className="portal-page__priority-quick-pill"
                          data-active={matchesFullDefault || undefined}
                          aria-pressed={matchesFullDefault}
                          disabled={disabled}
                          onClick={() => applyAllowed(THREE_TIER_PRIORITIES)}
                        >
                          3 档全开
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="portal-page__priority-tiers" role="group" aria-label="可用优先级档位">
                    {tierSet.map(tier => {
                      const active = effectiveSet.has(tier);
                      const lockedActive = active && lastActive;
                      return (
                        <button
                          key={tier}
                          type="button"
                          className="portal-page__priority-tier"
                          data-tier={tier}
                          aria-pressed={active}
                          aria-disabled={lockedActive || undefined}
                          disabled={disabled}
                          title={lockedActive ? '至少保留 1 个可用档位' : undefined}
                          onClick={() => toggleTier(tier)}
                        >
                          {PRIORITY_SHORT_LABELS[tier]}
                        </button>
                      );
                    })}
                  </div>
                  {lastActive && (
                    <small className="portal-page__priority-tiers-hint">至少保留 1 个可用档位</small>
                  )}
                </div>
              )}
            </Fragment>
          );
        })}
      </div>

      <small className="portal-page__hint">
        设为「关闭」时客户表单隐藏该字段且服务端拒绝写入；设为「必填」时客户新增或编辑需求必须填写。
      </small>

      <div className="portal-page__ai-section" data-add-disabled={aiState.inactiveBecauseAllowAddOff || undefined}>
        <div className="portal-page__subblock-head">
          <div>
            <strong className="portal-page__ai-section-title">
              <Sparkles size={14} aria-hidden="true" />
              <span>AI 识别填单与品书图补录</span>
            </strong>
            <p className="portal-page__hint">
              控制客户是否可通过 X 推文或品书图自动识别填单，以及是否允许为无图摊位补录品书原图。
            </p>
          </div>
          <span
            className="portal-page__ai-status-pill"
            data-state={aiState.aiAutofillEnabled ? 'on' : 'off'}
          >
            {aiState.aiAutofillEnabled
              ? (aiState.allModelsSelected ? 'AI 已开启 · 全部模型' : `AI 已开启 · ${aiState.selectedModels.length} 个模型`)
              : 'AI 已关闭'}
          </span>
        </div>

        {aiState.inactiveBecauseAllowAddOff && (
          <p className="portal-page__readonly-note portal-page__ai-add-note" role="note">
            当前已关闭「允许客户新增需求」，以下 AI 与品书图规则仅在开放新增后生效，仍可预先配置。
          </p>
        )}

        <div className="portal-page__policy-rows">
          <label
            className="portal-page__policy-row portal-page__policy-row--switch"
            htmlFor={`${idPrefix}-ai-autofill-enabled`}
            data-checked={aiState.aiAutofillEnabled || undefined}
          >
            <span className="portal-page__policy-row-text">
              <strong>允许客户使用 AI 识别填单</strong>
              <small>
                开启后客户可粘贴 X 推文链接或品书图自动识别填单（受团队 AI 月度额度与实际配置密钥约束；若关闭「允许客户新增需求」或取消全部模型则自动停用）。
              </small>
            </span>
            <span className="portal-page__toggle">
              <input
                id={`${idPrefix}-ai-autofill-enabled`}
                type="checkbox"
                disabled={disabled}
                checked={aiState.aiAutofillEnabled}
                onChange={event => onChange(setPortalAiAutofillEnabled(value, event.currentTarget.checked))}
              />
              <span className="portal-page__toggle-track" aria-hidden="true" />
            </span>
          </label>

          <div
            className="portal-page__policy-row portal-page__policy-row--tiers portal-page__policy-row--ai-models"
            data-ai-off={!aiState.aiAutofillEnabled || undefined}
          >
            <div className="portal-page__priority-tiers-head">
              <span className="portal-page__priority-tiers-label" id={`${idPrefix}-ai-models-label`}>
                开放给客户的 AI 模型
              </span>
              {!aiState.allModelsSelected && (
                <div className="portal-page__priority-quick">
                  <button
                    type="button"
                    className="portal-page__priority-quick-pill"
                    disabled={disabled}
                    onClick={() => onChange(selectAllPortalAiModels(value))}
                  >
                    全选
                  </button>
                </div>
              )}
            </div>

            <div
              className="portal-page__priority-tiers portal-page__ai-models"
              role="group"
              aria-labelledby={`${idPrefix}-ai-models-label`}
            >
              {TWEET_AI_MODELS.map(modelId => {
                const active = aiState.selectedModelSet.has(modelId);
                return (
                  <button
                    key={modelId}
                    type="button"
                    className="portal-page__priority-tier portal-page__ai-model-chip"
                    data-model={modelId}
                    aria-pressed={active}
                    disabled={disabled}
                    onClick={() => onChange(togglePortalAiModel(value, modelId))}
                  >
                    {active && <Check size={12} className="portal-page__ai-model-check" aria-hidden="true" />}
                    <span>{TWEET_AI_MODEL_LABELS[modelId]}</span>
                  </button>
                );
              })}
            </div>

            {aiState.noModelsSelected && (
              <p className="portal-page__ai-empty-warn" role="status">
                未选择任何模型，等同关闭此链接的 AI 填单
              </p>
            )}
            <small className="portal-page__priority-tiers-hint">
              实际向客户展示时仅显示团队已授权且已配置密钥的模型；仅 1 个可用时自动锁定免选。
            </small>
          </div>

          <label
            className="portal-page__policy-row portal-page__policy-row--switch portal-page__policy-row--ai-vision"
            htmlFor={`${idPrefix}-ai-vision`}
            data-checked={(aiState.aiAutofillEnabled && aiState.allowAiVision) || undefined}
            data-disabled-soft={aiState.visionControlDisabled || undefined}
          >
            <span className="portal-page__policy-row-text">
              <strong>允许连同品书图视觉识别</strong>
              <small>关闭后仅解析推文文字，不向 AI 传输品书图片。</small>
            </span>
            <span className="portal-page__toggle">
              <input
                id={`${idPrefix}-ai-vision`}
                type="checkbox"
                disabled={disabled || aiState.visionControlDisabled}
                checked={aiState.allowAiVision}
                onChange={event => onChange(setPortalAiVisionAllowed(value, event.currentTarget.checked))}
              />
              <span className="portal-page__toggle-track" aria-hidden="true" />
            </span>
          </label>

          <label
            className="portal-page__policy-row portal-page__policy-row--switch portal-page__policy-row--catalog-upload"
            htmlFor={`${idPrefix}-catalog-upload`}
            data-checked={aiState.allowCatalogImageUpload || undefined}
          >
            <span className="portal-page__policy-row-text">
              <strong>允许客户补空品书图</strong>
              <small>
                开启后，当目标摊位尚无品书图（0 张）时，允许客户补传品书原图；已有品书图时自动跳过，绝不覆盖或重复追加。
              </small>
            </span>
            <span className="portal-page__toggle">
              <input
                id={`${idPrefix}-catalog-upload`}
                type="checkbox"
                disabled={disabled}
                checked={aiState.allowCatalogImageUpload}
                onChange={event => onChange(setPortalCatalogImageUploadAllowed(value, event.currentTarget.checked))}
              />
              <span className="portal-page__toggle-track" aria-hidden="true" />
            </span>
          </label>
        </div>
      </div>
    </div>
  );
}

// Applying an existing preset never transfers its images into the draft's cleanup set.
function useDraftNoticeImages(scope: TaskManagementScope) {
  const uploads = useMemo(() => createCustomerPortalNoticeImageDraft(paths => {
    void deleteCustomerPortalNoticeImages(scope, paths);
  }), [scope]);
  useEffect(() => () => uploads.retain(), [uploads]);
  return uploads;
}

function NoticeEditor({
  scope,
  uploads,
  onUploadingChange,
  value,
  onChange,
  version,
  idPrefix,
  compact = false,
  disabled = false,
}: {
  scope: TaskManagementScope;
  uploads: ReturnType<typeof useDraftNoticeImages>;
  onUploadingChange: (busy: boolean) => void;
  value: CustomerPortalNoticeInput;
  onChange: Dispatch<SetStateAction<CustomerPortalNoticeInput>>;
  version?: number;
  idPrefix: string;
  compact?: boolean;
  disabled?: boolean;
}) {
  const images = value.images ?? [];
  const picker = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  const [uploadName, setUploadName] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [bodyMode, setBodyMode] = useState<MarkdownEditorMode>('edit');
  useEffect(() => () => { request.current?.abort(); onUploadingChange(false); }, [onUploadingChange]);
  const hasPreview = Boolean(value.title.trim() || value.body.trim() || images.length);
  async function handleFiles(files: File[]) {
    if (!files.length || disabled || request.current) return;
    const remaining = CUSTOMER_PORTAL_MAX_NOTICE_IMAGES - images.length;
    if (files.length > remaining) {
      setUploadError(`最多可附 ${CUSTOMER_PORTAL_MAX_NOTICE_IMAGES} 张图片，本次还可添加 ${remaining} 张。`);
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    onUploadingChange(true);
    setUploadError('');
    const errors: string[] = [];
    try {
      for (const file of files) {
        setUploadName(file.name || '告知附图');
        try {
          const path = await uploadCustomerPortalNoticeImage(scope, file, controller.signal);
          if (controller.signal.aborted) {
            void deleteCustomerPortalNoticeImages(scope, [path]);
            return;
          }
          uploads.add(path);
          onChange(previous => ({ ...previous, images: [...(previous.images ?? []), path] }));
        } catch (cause) {
          if (controller.signal.aborted) return;
          errors.push(`${file.name}：${errorMessage(cause, '上传失败。')}`);
        }
      }
      setUploadError(errors.join(' ｜ '));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) {
        setUploadName('');
        onUploadingChange(false);
      }
    }
  }
  const versionTag = typeof version === 'number' && version > 0 ? `第 v${version} 版` : null;

  return (
    <div className="portal-page__notice-editor" data-compact={compact || undefined}>
      <label className="portal-page__switch-inline" htmlFor={`${idPrefix}-notice-enabled`}
        data-checked={value.enabled || undefined}>
        <span className="portal-page__switch-text">
          <strong>客户打开链接时弹出告知说明</strong>
          <small>适合说明截单时间、结算规则、限购或联络方式，客户确认阅读后可随时在顶栏重看。</small>
        </span>
        <span className="portal-page__switch-inline-end">
          {versionTag && (
            <span className="portal-page__badge ui-num" data-tone="info">
              {versionTag}
            </span>
          )}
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
        </span>
      </label>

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
            <div className="portal-page__field-label-row portal-page__notice-body-head">
              <label htmlFor={`${idPrefix}-notice-body`}>告知正文</label>
              <MarkdownModeToggle mode={bodyMode} onModeChange={setBodyMode} disabled={disabled} hint />
              <span className="portal-page__char-count ui-num">{[...value.body].length} / 4000</span>
            </div>
            {bodyMode === 'edit' ? (
              <div className="portal-page__notice-textarea-wrap" {...imageInputEvents(handleFiles, disabled || Boolean(uploadName))}>
                <textarea id={`${idPrefix}-notice-body`} value={value.body} disabled={disabled}
                  placeholder="可填写截单时间、结算规则、限购或联络方式；粘贴或拖入的图片会加入告知附图"
                  onChange={event => onChange({ ...value, body: event.currentTarget.value })} />
                <button type="button" className="portal-page__notice-upload" aria-label="上传告知附图"
                  title="上传告知附图（支持点击选择、粘贴或拖入）"
                  disabled={disabled || images.length >= CUSTOMER_PORTAL_MAX_NOTICE_IMAGES}
                  onClick={() => picker.current?.click()}><ImagePlus size={15} /></button>
                <input ref={picker} type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif"
                  multiple hidden onChange={e => {
                    const files = Array.from(e.currentTarget.files ?? []);
                    e.currentTarget.value = '';
                    void handleFiles(files);
                  }} />
              </div>
            ) : (
              <div className="portal-page__notice-md-preview" tabIndex={0}
                aria-label="告知正文 Markdown 预览">
                <SafeMarkdown content={value.body} compact headingOffset={2}
                  emptyFallback={<span className="safe-markdown__empty">暂无告知正文内容</span>} />
              </div>
            )}
            <small className="portal-page__hint">已附 {images.length} / {CUSTOMER_PORTAL_MAX_NOTICE_IMAGES} 张</small>
            <PortalNoticeImages client={scope.client} images={images} disabled={disabled}
              onRemove={path => {
                const remaining = images.filter(image => image !== path);
                uploads.retain(remaining);
                onChange({ ...value, images: remaining });
              }} />
            {uploadName && <span className="portal-page__upload-chip" role="status">正在上传 {uploadName}…</span>}
            {uploadError && <small className="portal-page__error" role="alert">{uploadError}</small>}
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
              {value.body.trim() && (
                <SafeMarkdown content={value.body.trim()} compact headingOffset={2} className="portal-page__notice-preview-body" />
              )}
              <PortalNoticeImages client={scope.client} images={images} />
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
type GroupId = 'access' | 'realtime' | 'fields' | 'notice' | 'chat';
type Grant = CustomerPortalChatPermissionGrant;
type RuleContext = {
  eventSettings: CustomerPortalEventSettings;
  chatRooms: readonly CustomerPortalChatRoomOption[];
  supportsStage8fControls: boolean;
  supportsStage8mControls: boolean;
  supportsPriorityControls: boolean;
  supportsProductQuickPresets: boolean;
  supportsPublicIntake: boolean;
  teamProfiles: readonly CustomerPortalProfile[];
  eventStartsAt: string | null;
  eventEndsAt: string | null;
  eventDays: readonly string[];
  eventStartDate: string | null;
  eventEndDate: string | null;
  supportsPortalV050Controls: boolean;
  supportsIntakeUntilEventEnd: boolean;
  eventClosed: boolean;
  eventPriorityMode: EventPriorityMode;
};

const groupTitles: Record<GroupId, string> = {
  access: '存取模式与有效期', realtime: '即时直通与截单保护', fields: '表单字段规则',
  notice: '首次打开告知弹窗', chat: '现场聊天室授权',
};

function ModeControl({ label, value, onChange, customLabel, disabled }: {
  label: string; value: OverrideChoice; onChange: (value: OverrideChoice) => void;
  customLabel: string; disabled: boolean;
}) {
  return <SegmentedControl<OverrideChoice> aria-label={label} value={value} onValueChange={onChange}
    size="sm" scene="crisp" disabled={disabled}>
    <SegmentedControlItem value="inherit">跟随活动默认</SegmentedControlItem>
    <SegmentedControlItem value="custom">{customLabel}</SegmentedControlItem>
  </SegmentedControl>;
}

function activeGrants(grants: readonly Grant[] | undefined, rooms: RuleContext['chatRooms']) {
  const ids = new Set(rooms.map(room => room.id));
  return (grants ?? []).filter(grant => ids.has(grant.roomId));
}

function ChatRoomEditor({ chatRooms, grants, onChange, disabled }: {
  chatRooms: RuleContext['chatRooms']; grants: readonly Grant[]; onChange: (grants: Grant[]) => void; disabled: boolean;
}) {
  if (!chatRooms.length) return <p className="portal-page__hint">本活动尚无现场聊天室。</p>;
  return <div className="portal-page__chat-groups">{(['main', 'day', 'venue'] as const).map(kind => {
    const rooms = chatRooms.filter(room => room.kind === kind);
    if (!rooms.length) return null;
    return <section key={kind} className="portal-page__chat-group">
      <h3 className="portal-page__chat-group-title">{chatRoomKindLabels[kind]}</h3>
      <div className="portal-page__policy-rows">{rooms.map(room => {
        const value = grants.find(grant => grant.roomId === room.id)?.permission ?? 'none';
        return <div key={room.id} className="portal-page__policy-row" data-perm={value}>
          <div className="portal-page__policy-row-text"><strong>{room.label}</strong><small>{room.eventDay}</small></div>
          <SegmentedControl<CustomerPortalChatPermission> aria-label={room.label + '授权'} size="sm" scene="crisp"
            className="portal-page__chat-perm-seg" disabled={disabled} value={value} onValueChange={permission => {
              const next = grants.filter(grant => grant.roomId !== room.id);
              if (permission !== 'none') next.push({ roomId: room.id, permission });
              onChange(next);
            }}>
            <SegmentedControlItem value="none" data-perm="none">禁止</SegmentedControlItem>
            <SegmentedControlItem value="read" data-perm="read">仅查看</SegmentedControlItem>
            <SegmentedControlItem value="write" data-perm="write">可发言</SegmentedControlItem>
          </SegmentedControl>
        </div>;
      })}</div>
    </section>;
  })}</div>;
}

function accessSummary(mode: CustomerPortalAccessMode) {
  return mode === 'editable' ? '可自主修改' : '仅只读';
}
function daysSummary(days: number | null) { return days === null ? '永不过期' : days + ' 天'; }
function realtimeSummary(allow: boolean, locked: boolean) {
  return (allow ? '允许即时直通' : '暂停即时直通') + (locked ? ' · 已截单' : ' · 未截单');
}

function initialRules({ eventSettings: defaults, chatRooms }: RuleContext, link?: CustomerPortalLinkSummary) {
  const mapped = defaultExpiryDaysToLinkExpiryState(defaults.defaultExpiryDays);
  const chatCustom = link?.chatPermissionsOverride ?? Boolean(link?.chatPermissions.length);
  return {
    accessMode: link?.accessMode ?? defaults.defaultAccessMode,
    expiry: (link ? 'keep' : mapped.expiry) as EditExpiry,
    customExpiry: mapped.custom,
    preservedPresetExpiry: (link ? null : mapped.preservedPresetExpiry) as PreservedLinkPresetExpiry | null,
    realtime: link?.allowRealtimeImportOverride ?? null,
    cutoff: link?.cutoffLocked ?? false,
    policyMode: (link?.fieldPolicyOverride ? 'custom' : 'inherit') as OverrideChoice,
    policy: cloneFieldPolicy(link?.fieldPolicyOverride ?? defaults.fieldPolicy),
    showProductQuickPresets: link?.fieldPolicyOverride
      ? link.showProductQuickPresets
      : defaults.showProductQuickPresets,
    noticeMode: (link?.noticeOverride ? 'custom' : 'inherit') as OverrideChoice,
    notice: toNoticeInput(link?.noticeOverride ?? defaults.notice),
    chatMode: (chatCustom ? 'custom' : 'inherit') as OverrideChoice,
    grants: activeGrants(chatCustom ? link?.chatPermissions : defaults.defaultChatPermissions, chatRooms),
  };
}
type Rules = ReturnType<typeof initialRules>;

function rulePayload(rules: Rules, context: RuleContext) {
  const policyMode = rules.policyMode;
  const noticeMode = rules.noticeMode;
  const chatPermissionsMode = rules.chatMode;
  const realtime = rules.realtime;
  const realtimeMode: OverrideChoice = realtime === null ? 'inherit' : 'custom';
  return {
    accessMode: rules.accessMode,
    policyMode,
    fieldPolicyOverride: policyMode === 'custom' ? policyForSubmit(rules.policy, context.supportsPriorityControls) : null,
    showProductQuickPresets: context.supportsProductQuickPresets
      ? (policyMode === 'custom' ? rules.showProductQuickPresets : null)
      : undefined,
    noticeMode, noticeOverride: noticeMode === 'custom' ? normalizeNoticeInput(rules.notice) : null,
    realtimeMode, allowRealtimeImportOverride: realtime, cutoffLocked: rules.cutoff,
    chatPermissionsMode,
    chatPermissions: chatPermissionsMode === 'custom' ? activeGrants(rules.grants, context.chatRooms) : undefined,
  };
}

function atomicControls(payload: ReturnType<typeof rulePayload>, context: RuleContext, keepChat = false) {
  if (!context.supportsStage8mControls) return {};
  const { realtimeMode, allowRealtimeImportOverride, cutoffLocked, chatPermissionsMode, chatPermissions } = payload;
  return { ...(context.supportsStage8fControls && { realtimeMode, allowRealtimeImportOverride, cutoffLocked }),
    chatPermissionsMode: keepChat ? 'keep' as const : chatPermissionsMode, ...(!keepChat && chatPermissions && { chatPermissions }) };
}

type LinkAttempt = {
  key: string; id: string; expiresAt: string | null; controlsId: string; rotationPolicyId: string;
};
function useLinkAttempt() {
  const attempt = useRef<LinkAttempt>(undefined);
  return (key: string, resolve: () => string | null) => {
    if (attempt.current?.key !== key) attempt.current = {
      key, id: operationId(), expiresAt: resolve(), controlsId: operationId(), rotationPolicyId: operationId(),
    };
    return attempt.current;
  };
}

function ruleExpiry(rules: Rules, _context: RuleContext, link?: CustomerPortalLinkSummary) {
  return rules.expiry === 'keep' ? link?.expiresAt ?? null : resolveExpiry(rules.expiry, rules.customExpiry);
}

async function saveLegacyControls(scope: TaskManagementScope, link: CustomerPortalLinkSummary,
  payload: ReturnType<typeof rulePayload>, context: RuleContext, attempt: LinkAttempt,
  signal: AbortSignal, rotated = false) {
  if (context.supportsStage8mControls) return link;
  // Earlier create RPCs copy the old overrides on rotation when a new override is null.
  if (rotated && ((!payload.fieldPolicyOverride && link.fieldPolicyOverride) || (!payload.noticeOverride && link.noticeOverride))) {
    link = await updateCustomerPortalLink(scope, {
      linkId: link.linkId, expectedRevision: link.revision, accessMode: payload.accessMode, expiresAt: attempt.expiresAt,
      policyMode: payload.policyMode, fieldPolicyOverride: payload.fieldPolicyOverride,
      noticeMode: payload.noticeMode, noticeOverride: payload.noticeOverride,
    }, attempt.rotationPolicyId, signal);
  }
  if (!context.supportsStage8fControls) return link;
  const { realtimeMode, allowRealtimeImportOverride, cutoffLocked } = payload;
  if (allowRealtimeImportOverride !== link.allowRealtimeImportOverride || cutoffLocked !== link.cutoffLocked) {
    link = await setCustomerPortalLinkControls(scope, { linkId: link.linkId, expectedRevision: link.revision,
      realtimeMode, allowRealtimeImportOverride, cutoffLocked }, attempt.controlsId, signal);
  }
  const grants = payload.chatPermissions ?? [];
  const permissions = context.chatRooms.map(room => ({
    roomId: room.id, permission: grants.find(grant => grant.roomId === room.id)?.permission ?? 'none' as const,
  })).filter(next => next.permission !== (link.chatPermissions.find(g => g.roomId === next.roomId)?.permission ?? 'none'));
  // The legacy endpoint takes at most 50 changed rooms and returns the revision for the next batch.
  for (let offset = 0; offset < permissions.length; offset += 50) {
    link = await setCustomerPortalChatPermissions(scope, {
      linkId: link.linkId, expectedRevision: link.revision, permissions: permissions.slice(offset, offset + 50),
    }, operationId(), signal);
  }
  return link;
}

type LinkEditorProps = RuleContext & {
  scope: TaskManagementScope; profiles: readonly CustomerPortalProfile[]; onProfileChange: ProfileChange; onRefresh: () => void;
};
function LinkRuleEditor({ context, rules, setRules, link, busy, uploads, onPresetBusyChange, onUploadingChange,
  scopeKind = 'existing_customer' }: {
  context: LinkEditorProps; rules: Rules; setRules: Dispatch<SetStateAction<Rules>>; link?: CustomerPortalLinkSummary;
  busy: boolean; uploads: ReturnType<typeof useDraftNoticeImages>;
  onPresetBusyChange: (busy: boolean) => void; onUploadingChange: (busy: boolean) => void;
  scopeKind?: Extract<CustomerPortalProfileScopeKind, 'existing_customer' | 'new_customer'>;
}) {
  const id = useId();
  const { scope, eventSettings: defaults, chatRooms, supportsStage8fControls, supportsStage8mControls } = context;
  const [preset, setPreset] = useState<CustomerPortalProfile | null>(null);
  const [adaptedExpiryNote, setAdaptedExpiryNote] = useState('');
  // Presets are scoped per tab: never let an existing-customer preset bleed into the new-customer tab (or vice versa).
  const [presetScopeKind, setPresetScopeKind] = useState(scopeKind);
  if (presetScopeKind !== scopeKind) {
    setPresetScopeKind(scopeKind);
    setPreset(null);
    setAdaptedExpiryNote('');
  }
  const patch = (changes: Partial<Rules>) => setRules(previous => ({ ...previous, ...changes }));
  const value = rulePayload(rules, context);
  const policy = value.fieldPolicyOverride ?? defaults.fieldPolicy;
  const notice = value.noticeOverride ?? defaults.notice;
  const grants = value.chatPermissions ?? activeGrants(defaults.defaultChatPermissions, chatRooms);
  const customExpiryIso = isValidIsoDateTime(rules.customExpiry)
    ? new Date(rules.customExpiry).toISOString()
    : null;
  const keepExactAt = rules.expiry === 'keep' && link?.expiresAt && isValidIsoDateTime(link.expiresAt)
    ? link.expiresAt
    : null;
  const presetExpiry = resolveLinkEditorPresetExpiry({
    expiry: rules.expiry,
    customExpiryIso,
    keepExactAt,
    preservedPresetExpiry: rules.preservedPresetExpiry,
  });
  const applyProfile = (profile: CustomerPortalProfile) => {
    const resolvedExpiry = applyProfileExpiryToLinkEditor(profile, {
      currentEventId: scope.eventId,
      currentEventEndsAt: context.eventEndsAt,
      fallbackCustomExpiry: rules.customExpiry,
    });
    setAdaptedExpiryNote(resolvedExpiry.adaptedExpiryNote);
    const safeImages = sanitizeCrossEventNoticeImages(profile.notice.images, profile.sourceEventId, scope.eventId);
    uploads.retain(safeImages);
    patch({ accessMode: profile.accessMode, expiry: resolvedExpiry.expiry, customExpiry: resolvedExpiry.customExpiry,
      preservedPresetExpiry: resolvedExpiry.preservedPresetExpiry,
      realtime: profile.allowRealtimeImport, cutoff: profile.cutoffLocked, policyMode: 'custom',
      policy: cloneFieldPolicy(profile.fieldPolicy), showProductQuickPresets: profile.showProductQuickPresets,
      noticeMode: 'custom', notice: { ...toNoticeInput(profile.notice), images: safeImages },
      chatMode: 'custom', grants: activeGrants(profile.defaultChatPermissions, chatRooms) });
  };
  const resetToInherit = () => {
    uploads.retain();
    setAdaptedExpiryNote('');
    const next = initialRules(context);
    if (link) {
      next.expiry = 'keep';
      next.preservedPresetExpiry = null;
    }
    setRules(next);
  };
  const select = (profile: CustomerPortalProfile | null, inherit: boolean) => {
    setPreset(profile);
    if (!profile) {
      if (inherit) resetToInherit();
      return;
    }
    applyProfile(profile);
  };
  const days = rules.preservedPresetExpiry?.mode === 'days'
    ? rules.preservedPresetExpiry.days
    : rules.preservedPresetExpiry?.mode === 'until_event_end'
      ? undefined
      : rules.expiry === 'none' ? null : rules.expiry === '7d' ? 7 : rules.expiry === '30d' ? 30
        : rules.expiry === 'custom' ? Math.ceil((Date.parse(rules.customExpiry) - Date.now()) / DAY_MS) : undefined;
  const isPureInherit = rules.policyMode === 'inherit' && rules.noticeMode === 'inherit' && rules.chatMode === 'inherit'
    && rules.realtime === null && !rules.cutoff
    && rules.accessMode === defaults.defaultAccessMode
    && (days === defaults.defaultExpiryDays || (link && rules.expiry === 'keep'));
  return <div className="portal-page__override-section">
    <PortalPolicyPresetBar key={scopeKind} scope={scope} profiles={context.teamProfiles} scopeKind={scopeKind}
      selectedId={preset?.profileId ?? null} loadedPreset={preset}
      mode={isPureInherit ? 'inherit' : 'custom'} accessMode={value.accessMode}
      expiryMode={presetExpiry.expiryMode} expiryExactAt={presetExpiry.expiryExactAt}
      defaultExpiryDays={context.supportsPortalV050Controls ? presetExpiry.defaultExpiryDays : days}
      supportsPortalV050Controls={context.supportsPortalV050Controls}
      policy={policyForSubmit(policy, context.supportsPriorityControls)} notice={notice} allowRealtimeImport={value.allowRealtimeImportOverride ?? defaults.allowRealtimeImport}
      cutoffLocked={rules.cutoff} defaultChatPermissions={grants}
      showProductQuickPresets={rules.policyMode === 'custom' ? rules.showProductQuickPresets : defaults.showProductQuickPresets}
      supportsProductQuickPresets={context.supportsProductQuickPresets}
      supportsStage8fControls={supportsStage8fControls} supportsStage8mControls={supportsStage8mControls}
      onSelect={select} onTrack={profile => {
        uploads.commit(profile?.notice.images);
        if (profile && isPureInherit) applyProfile(profile);
        setPreset(profile);
      }}
      onChange={context.onProfileChange} onRefresh={context.onRefresh} onBusyChange={onPresetBusyChange} disabled={busy} />
    {adaptedExpiryNote && <small className="portal-page__preset-note" role="status">{adaptedExpiryNote}</small>}
    <div className="portal-page__flat-sections">
      <section className="portal-page__flat-section">
        <div className="portal-page__flat-section-head"><h3>{groupTitles.access}</h3></div>
        <AccessControl value={rules.accessMode} onChange={accessMode => patch({ accessMode })} idPrefix={id} disabled={busy} />
        <ExpiryControl disabled={busy} value={rules.expiry}
          onChange={expiry => { if (expiry !== rules.expiry) patch({ expiry, preservedPresetExpiry: null }); }}
          custom={rules.customExpiry}
          onCustomChange={customExpiry => patch({ customExpiry, preservedPresetExpiry: null })} includeKeep={Boolean(link)} idPrefix={id}
          defaultAnchorIso={context.eventEndsAt} eventStartDate={context.eventStartDate} eventEndDate={context.eventEndDate}
          keepLabel={link?.expiresAt && !isFuture(link.expiresAt) ? '保持当前（已过期）' : '保持当前到期时间'}
          keepHint={link?.expiresAt && !isFuture(link.expiresAt)
            ? `原到期时间：${formatTime(link.expiresAt)}（已过期，不调整则维持过期）` : undefined} />
        {rules.preservedPresetExpiry && (
          <small className="portal-page__hint" role="status">
            {rules.preservedPresetExpiry.mode === 'days'
              ? `当前沿用「${rules.preservedPresetExpiry.days} 天」相对有效期（未改到期时间时更新设定档将保留该相对天数）。`
              : '当前沿用设定档「直到活动结束」（未改到期时间时更新设定档将保留该模式）。'}
          </small>
        )}
      </section>
      {supportsStage8fControls && <section className="portal-page__flat-section">
        <div className="portal-page__flat-section-head"><h3>{groupTitles.realtime}</h3></div>
        <div className="portal-page__realtime-row">
          <SegmentedControl<'inherit' | 'allow' | 'block'> aria-label="即时直通策略" size="sm" scene="crisp" disabled={busy}
            value={rules.realtime === null ? 'inherit' : rules.realtime ? 'allow' : 'block'}
            onValueChange={next => patch({ realtime: next === 'inherit' ? null : next === 'allow' })}>
            <SegmentedControlItem value="inherit">跟随活动默认</SegmentedControlItem>
            <SegmentedControlItem value="allow">允许即时直通</SegmentedControlItem>
            <SegmentedControlItem value="block">暂停即时直通</SegmentedControlItem>
          </SegmentedControl>
          <label className="portal-page__switch-inline">单条链接截单锁定<span className="portal-page__toggle">
            <input type="checkbox" checked={rules.cutoff} disabled={busy} onChange={e => patch({ cutoff: e.target.checked })} />
            <span className="portal-page__toggle-track" aria-hidden="true" /></span></label>
        </div>
        {defaults.cutoffLocked && <small>活动已开启整场截单锁定，适用于全部链接。</small>}
      </section>}
      <section className="portal-page__flat-section">
        <div className="portal-page__flat-section-head">
          <h3>{groupTitles.fields}</h3>
          <ModeControl label="字段规则来源" value={rules.policyMode} onChange={policyMode => patch({ policyMode })}
            customLabel="自定义" disabled={busy} />
        </div>
        {rules.policyMode === 'inherit'
          ? <p className="portal-page__flat-summary">{summarizePortalFieldPolicy(defaults.fieldPolicy, context.eventPriorityMode, {
              showProductQuickPresets: defaults.showProductQuickPresets,
            })}</p>
          : <FieldPolicyEditor value={rules.policy} onChange={policy => patch({ policy })}
              showProductQuickPresets={rules.showProductQuickPresets}
              onShowProductQuickPresetsChange={next => patch({ showProductQuickPresets: next })}
              showProductQuickPresetsDisabled={!context.supportsProductQuickPresets}
              accessMode={rules.accessMode} idPrefix={id} disabled={busy} compact
              eventPriorityMode={context.eventPriorityMode}
              supportsPriorityControls={context.supportsPriorityControls} />}
      </section>
      <section className="portal-page__flat-section">
        <div className="portal-page__flat-section-head">
          <h3>{groupTitles.notice}</h3>
          <ModeControl label="首次告知来源" value={rules.noticeMode} onChange={noticeMode => patch({ noticeMode })}
            customLabel="自定义" disabled={busy} />
        </div>
        {rules.noticeMode === 'inherit'
          ? <label className="portal-page__switch-inline" htmlFor={`${id}-notice-inherit-enabled`}
              data-checked={defaults.notice.enabled || undefined}>
              <span className="portal-page__switch-text">
                <strong>首次打开时弹出告知</strong>
                <small>{summarizeNoticeShort(defaults.notice)}（跟随活动默认，点击开关即改为自定义覆写）</small>
              </span>
              <span className="portal-page__toggle">
                <input id={`${id}-notice-inherit-enabled`} type="checkbox" disabled={busy}
                  checked={defaults.notice.enabled}
                  onChange={event => {
                    const checked = event.currentTarget.checked;
                    setRules(prev => ({ ...prev, noticeMode: 'custom',
                      notice: { ...toNoticeInput(defaults.notice), enabled: checked } }));
                  }} />
                <span className="portal-page__toggle-track" aria-hidden="true" />
              </span>
            </label>
          : <NoticeEditor scope={scope} uploads={uploads} value={rules.notice}
              onChange={next => setRules(prev => ({ ...prev, notice: typeof next === 'function' ? next(prev.notice) : next }))}
              onUploadingChange={onUploadingChange} idPrefix={id} disabled={busy} compact />}
      </section>
      <section className="portal-page__flat-section">
        <div className="portal-page__flat-section-head">
          <h3>{groupTitles.chat}</h3>
          <ModeControl label="聊天室授权来源" value={rules.chatMode} onChange={chatMode => patch({ chatMode })}
            customLabel="自定义" disabled={busy || !supportsStage8fControls} />
        </div>
        {rules.chatMode === 'inherit'
          ? <p className="portal-page__flat-summary">{summarizePortalChatPermissions(defaults.defaultChatPermissions, chatRooms)}</p>
          : <ChatRoomEditor chatRooms={chatRooms} grants={rules.grants}
              onChange={grants => patch({ grants })} disabled={busy || !supportsStage8fControls} />}
      </section>
    </div>
  </div>;
}

/* --------------------------------------------------------------------------
   Shared Intake Form helpers (pure, for reuse by GenerateDialog & EditIntakeDialog)
   -------------------------------------------------------------------------- */

export type IntakeFormRules = {
  label: string;
  expiresAtIso: string | null;
  intakeDefaults: CustomerPortalIntakeDefaults;
  accessMode: CustomerPortalAccessMode;
  childExpiry: ChildLinkExpiryValue;
  /**
   * Legacy `until_event_end` child expiry carried over from the edited link or an applied profile.
   * While set it wins over `childExpiry` on submit; any interaction with the child-expiry tabs clears it.
   */
  preservedChildExpiryMode: 'until_event_end' | null;
  showTeamName: boolean;
  showEventName: boolean;
  realtime: boolean | null;
  cutoff: boolean;
  policyMode: OverrideChoice;
  policy: CustomerPortalFieldPolicy;
  showProductQuickPresets: boolean;
  noticeMode: OverrideChoice;
  notice: CustomerPortalNoticeInput;
  chatMode: OverrideChoice;
  grants: Grant[];
};

export function parseIntakeChildExpiryDays(raw: string): number | 'invalid' {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return 'invalid';
  const n = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(n) || n < 1 || n > 365) return 'invalid';
  return n;
}

export function initialIntakeFormRules(
  context: Pick<RuleContext, 'eventSettings' | 'chatRooms'> & { eventEndsAt?: string | null },
  editing?: CustomerPortalTypedIntakeLinkSummary,
  nowMs: number = Date.now(),
): IntakeFormRules {
  const { eventSettings, chatRooms } = context;
  if (editing) {
    return {
      label: editing.label,
      expiresAtIso: isValidIsoDateTime(editing.expiresAt) ? editing.expiresAt : null,
      intakeDefaults: normalizeIntakeDefaults({
        maxClaims: editing.maxClaims,
        maxVisits: editing.maxVisits,
        verificationMode: editing.verificationMode,
        verificationQuestion: editing.verificationQuestion,
        passcode: editing.passcode,
        answers: editing.answers.length > 0 ? [...editing.answers] : [],
      }),
      accessMode: editing.accessMode,
      childExpiry: fromChildExpiryDbFields({
        childExpiryMode: editing.childExpiryMode,
        childExpiryOffsetDays: editing.childExpiryOffsetDays,
        childExpiryDays: editing.childExpiryDays,
        childExpiryExactAt: editing.childExpiryExactAt,
      }),
      preservedChildExpiryMode: editing.childExpiryMode === 'until_event_end' ? 'until_event_end' : null,
      showTeamName: editing.showTeamName ?? false,
      showEventName: editing.showEventName ?? true,
      realtime: editing.allowRealtimeImportOverride,
      cutoff: editing.cutoffLocked,
      policyMode: editing.fieldPolicyOverride ? 'custom' : 'inherit',
      policy: cloneFieldPolicy(editing.fieldPolicyOverride ?? editing.effectiveFieldPolicy),
      showProductQuickPresets: editing.fieldPolicyOverride
        ? editing.showProductQuickPresets
        : eventSettings.showProductQuickPresets,
      noticeMode: editing.noticeOverride ? 'custom' : 'inherit',
      notice: toNoticeInput(editing.noticeOverride ?? eventSettings.notice),
      chatMode: editing.chatPermissionsOverride ? 'custom' : 'inherit',
      grants: activeGrants(
        editing.chatPermissionsOverride ? editing.chatPermissions : editing.effectiveChatPermissions,
        chatRooms,
      ),
    };
  }
  const eventEndsAt = context.eventEndsAt;
  const defaultExpiresAtIso = isValidIsoDateTime(eventEndsAt) && Date.parse(eventEndsAt) > nowMs ? eventEndsAt : null;
  return {
    label: '',
    expiresAtIso: defaultExpiresAtIso,
    intakeDefaults: normalizeIntakeDefaults(eventSettings.intakeDefaults),
    accessMode: eventSettings.configured ? eventSettings.defaultAccessMode : 'editable',
    childExpiry: { ...DEFAULT_CHILD_LINK_EXPIRY },
    preservedChildExpiryMode: null,
    showTeamName: false,
    showEventName: true,
    realtime: null,
    cutoff: false,
    policyMode: 'inherit',
    policy: cloneFieldPolicy(eventSettings.fieldPolicy),
    showProductQuickPresets: eventSettings.showProductQuickPresets,
    noticeMode: 'inherit',
    notice: toNoticeInput(eventSettings.notice),
    chatMode: 'inherit',
    grants: activeGrants(eventSettings.defaultChatPermissions, chatRooms),
  };
}

export function applyProfileToIntakeFormRules(
  current: IntakeFormRules,
  profile: CustomerPortalProfile,
  chatRooms: readonly CustomerPortalChatRoomOption[],
  options?: {
    currentEventId?: string;
    eventEndsAt?: string | null;
    nowMs?: number;
    /** Called with `true` when an expired cross-event exact datetime was snapped to this event's end. */
    onAdapted?: (adapted: boolean) => void;
  },
): IntakeFormRules {
  const currentEventId = options?.currentEventId ?? '';
  const eventEndsAt = options?.eventEndsAt ?? null;
  const resolveExact = (exactAt: string | null | undefined) => {
    const res = resolveProfileExactDateTimeForEvent({
      exactAt,
      profileEventId: profile.sourceEventId,
      currentEventId,
      currentEventEndsAt: eventEndsAt,
      nowMs: options?.nowMs,
    });
    if (res.adaptedToEventEnd) options?.onAdapted?.(true);
    return res.resolvedAt;
  };

  let expiresAtIso = current.expiresAtIso;
  if (profile.expiryMode === 'never') {
    expiresAtIso = null;
  } else if (profile.expiryMode === 'until_event_end') {
    expiresAtIso = isValidIsoDateTime(eventEndsAt) ? eventEndsAt : null;
  } else if (profile.expiryMode === 'exact_datetime') {
    expiresAtIso = resolveExact(profile.expiryExactAt);
  }

  let childExpiry: ChildLinkExpiryValue;
  if (profile.intakeChildExpiryMode !== undefined) {
    if (profile.intakeChildExpiryMode === 'custom' && isValidIsoDateTime(profile.intakeChildExpiryExactAt)) {
      childExpiry = { mode: 'custom', days: 0, exactAt: resolveExact(profile.intakeChildExpiryExactAt) };
    } else {
      childExpiry = fromChildExpiryDbFields({
        childExpiryMode: profile.intakeChildExpiryMode,
        childExpiryOffsetDays: profile.intakeChildExpiryOffsetDays,
        childExpiryDays: profile.intakeChildExpiryDays,
        childExpiryExactAt: profile.intakeChildExpiryExactAt,
      });
    }
  } else {
    childExpiry = profile.defaultExpiryDays == null
      ? { mode: 'custom', days: 0, exactAt: null }
      : { mode: 'custom', days: profile.defaultExpiryDays, exactAt: null };
  }

  const safeImages = sanitizeCrossEventNoticeImages(profile.notice.images, profile.sourceEventId, currentEventId);
  return {
    ...current,
    expiresAtIso,
    intakeDefaults: normalizeIntakeDefaults(profile.intakeDefaults),
    accessMode: profile.accessMode,
    childExpiry,
    preservedChildExpiryMode: profile.intakeChildExpiryMode === 'until_event_end' ? 'until_event_end' : null,
    showTeamName: profile.intakeShowTeamName ?? false,
    showEventName: profile.intakeShowEventName ?? true,
    realtime: profile.allowRealtimeImport,
    cutoff: profile.cutoffLocked,
    policyMode: 'custom',
    policy: cloneFieldPolicy(profile.fieldPolicy),
    showProductQuickPresets: profile.showProductQuickPresets,
    noticeMode: 'custom',
    notice: { ...toNoticeInput(profile.notice), images: safeImages },
    chatMode: 'custom',
    grants: activeGrants(profile.defaultChatPermissions, chatRooms),
  };
}

export function isIntakeFormPureInherit(
  rules: IntakeFormRules,
  defaults: CustomerPortalEventSettings,
): boolean {
  return (
    rules.policyMode === 'inherit'
    && rules.noticeMode === 'inherit'
    && rules.chatMode === 'inherit'
    && rules.realtime === null
    && !rules.cutoff
    && rules.childExpiry.mode === 'follow_mother'
    && rules.childExpiry.offsetDays === 0
    && rules.preservedChildExpiryMode === null
    && !rules.showTeamName
    && rules.showEventName
    && rules.accessMode === (defaults.configured ? defaults.defaultAccessMode : 'editable')
    && sameCustomerPortalIntakeDefaults(rules.intakeDefaults, defaults.intakeDefaults)
  );
}

export function buildIntakeSubmitPayload(
  rules: IntakeFormRules,
  context: Pick<RuleContext, 'chatRooms' | 'supportsStage8fControls' | 'supportsPriorityControls'> & {
    supportsProductQuickPresets?: boolean;
    supportsPortalV050Controls?: boolean;
  },
  nowMs: number = Date.now(),
): { ok: true; payload: CustomerPortalIntakeLinkPayloadInput } | { ok: false; error: string } {
  const label = rules.label.trim();
  if ([...label].length > 120) return { ok: false, error: '母链接备注名称最多 120 个字符。' };

  const checked = validateIntakeDefaultsInput(rules.intakeDefaults);
  if (!checked.ok) return { ok: false, error: checked.error };

  let expiresAt: string | null = null;
  if (rules.expiresAtIso !== null) {
    if (!isValidIsoDateTime(rules.expiresAtIso) || Date.parse(rules.expiresAtIso) <= nowMs) {
      return { ok: false, error: '母链接停止领取时间须晚于当前时间。' };
    }
    expiresAt = new Date(rules.expiresAtIso).toISOString();
  }

  const supportsV050 = context.supportsPortalV050Controls !== false;
  const preservesUntilEventEnd = rules.preservedChildExpiryMode === 'until_event_end';
  const childDb = toChildExpiryDbFields(rules.childExpiry);
  if (!preservesUntilEventEnd) {
    if (childDb.childExpiryExactAt !== null && Date.parse(childDb.childExpiryExactAt) <= nowMs) {
      return { ok: false, error: '子链接自定义截止时间须晚于当前时间。' };
    }
    if (childDb.childExpiryMode === 'follow_mother' && expiresAt !== null
      && Date.parse(expiresAt) + childDb.childExpiryOffsetDays * DAY_MS <= nowMs) {
      return { ok: false, error: '派生子链接偏移后的到期时间已早于当前时间，请调小提前天数或延后母链接停止领取时间。' };
    }
  }
  if (!supportsV050) {
    // Pre-v0.5.0 databases cannot store these options; reject instead of silently downgrading them.
    if (!preservesUntilEventEnd && childDb.childExpiryMode === 'follow_mother' && childDb.childExpiryOffsetDays !== 0) {
      return { ok: false, error: '当前数据库尚未升级至 v0.5.0，暂不支持子链接前后天数偏移，请将偏移调回 0 天。' };
    }
    if (!preservesUntilEventEnd && childDb.childExpiryMode === 'custom' && childDb.childExpiryExactAt !== null) {
      return { ok: false, error: '当前数据库尚未升级至 v0.5.0，暂不支持为派生子链接指定具体日期时间，请改用天数或长期有效。' };
    }
    if (rules.showTeamName || !rules.showEventName) {
      return { ok: false, error: '当前数据库尚未升级至 v0.5.0，暂不支持修改公开招单页名称显隐开关，请保持默认设置。' };
    }
  }
  type ChildExpiryFields = Pick<CustomerPortalIntakeLinkPayloadInput,
    'childExpiryMode' | 'childExpiryDays' | 'childExpiryOffsetDays' | 'childExpiryExactAt' | 'showTeamName' | 'showEventName'>;
  let childExpiryFields: ChildExpiryFields;
  if (supportsV050) {
    const displayFields = { showTeamName: rules.showTeamName, showEventName: rules.showEventName };
    childExpiryFields = preservesUntilEventEnd
      ? {
          childExpiryMode: 'until_event_end',
          childExpiryOffsetDays: 0,
          childExpiryDays: null,
          childExpiryExactAt: null,
          ...displayFields,
        }
      : {
          childExpiryMode: childDb.childExpiryMode,
          childExpiryOffsetDays: childDb.childExpiryOffsetDays,
          childExpiryDays: childDb.childExpiryDays,
          childExpiryExactAt: childDb.childExpiryExactAt,
          ...displayFields,
        };
  } else if (preservesUntilEventEnd) {
    childExpiryFields = { childExpiryMode: 'until_event_end', childExpiryDays: null };
  } else if (childDb.childExpiryMode === 'follow_mother') {
    childExpiryFields = { childExpiryMode: 'inherit', childExpiryDays: null };
  } else if (childDb.childExpiryDays !== null) {
    childExpiryFields = { childExpiryMode: 'days', childExpiryDays: childDb.childExpiryDays };
  } else {
    childExpiryFields = { childExpiryMode: 'never', childExpiryDays: null };
  }

  const normalizedNotice = rules.noticeMode === 'custom' ? normalizeNoticeInput(rules.notice) : rules.notice;
  if (rules.noticeMode === 'custom') {
    const noticeErr = validateNoticeInput(normalizedNotice);
    if (noticeErr) return { ok: false, error: noticeErr };
  }

  const payload: CustomerPortalIntakeLinkPayloadInput = {
    label,
    expiresAt,
    maxClaims: checked.value.maxClaims,
    maxVisits: checked.value.maxVisits,
    verificationMode: checked.value.verificationMode,
    verificationQuestion: checked.value.verificationQuestion,
    passcode: checked.value.passcode,
    answers: checked.value.answers,
    accessMode: rules.accessMode,
    ...childExpiryFields,
    allowRealtimeImportOverride: context.supportsStage8fControls ? rules.realtime : null,
    cutoffLocked: context.supportsStage8fControls ? rules.cutoff : false,
    fieldPolicyOverride:
      rules.policyMode === 'custom'
        ? policyForSubmit(rules.policy, context.supportsPriorityControls)
        : null,
    ...(context.supportsProductQuickPresets
      ? { showProductQuickPresets: rules.policyMode === 'custom' ? rules.showProductQuickPresets : null }
      : {}),
    noticeOverride: rules.noticeMode === 'custom' ? normalizedNotice : null,
    chatPermissionsOverride: context.supportsStage8fControls && rules.chatMode === 'custom',
    chatPermissions:
      context.supportsStage8fControls && rules.chatMode === 'custom'
        ? activeGrants(rules.grants, context.chatRooms)
        : [],
  };
  return { ok: true, payload };
}

function IntakeRuleEditor({
  context,
  rules,
  setRules,
  busy,
  uploads,
  onPresetBusyChange,
  onUploadingChange,
}: {
  context: LinkEditorProps;
  rules: IntakeFormRules;
  setRules: Dispatch<SetStateAction<IntakeFormRules>>;
  busy: boolean;
  uploads: ReturnType<typeof useDraftNoticeImages>;
  onPresetBusyChange: (busy: boolean) => void;
  onUploadingChange: (busy: boolean) => void;
}) {
  const id = useId();
  const { scope, eventSettings: defaults, chatRooms, supportsStage8fControls } = context;
  const [preset, setPreset] = useState<CustomerPortalProfile | null>(null);
  const patch = (changes: Partial<IntakeFormRules>) => setRules(previous => ({ ...previous, ...changes }));

  const [adaptedExpiryNote, setAdaptedExpiryNote] = useState('');
  const policy = rules.policyMode === 'custom' ? rules.policy : defaults.fieldPolicy;
  const notice = rules.noticeMode === 'custom' ? normalizeNoticeInput(rules.notice) : toNoticeInput(defaults.notice);
  const grants = rules.chatMode === 'custom' ? rules.grants : activeGrants(defaults.defaultChatPermissions, chatRooms);
  const childDb = toChildExpiryDbFields(rules.childExpiry);
  const isPureInherit = isIntakeFormPureInherit(rules, defaults);

  const applyProfile = (profile: CustomerPortalProfile) => {
    let adapted = false;
    const nowMs = Date.now();
    const next = applyProfileToIntakeFormRules(rules, profile, chatRooms, {
      currentEventId: scope.eventId,
      eventEndsAt: context.eventEndsAt,
      nowMs,
      onAdapted: value => { adapted = adapted || value; },
    });
    uploads.retain(next.notice.images);
    setAdaptedExpiryNote(adapted
      ? (context.eventEndsAt
        ? '原跨活动设定档的具体截止时间已过，已自动适配为本活动结束时间。'
        : '原跨活动设定档的具体截止时间已过，且本活动未设结束时间，暂调整为不设期限。')
      : '');
    setRules(prev => applyProfileToIntakeFormRules(prev, profile, chatRooms, {
      currentEventId: scope.eventId,
      eventEndsAt: context.eventEndsAt,
      nowMs,
    }));
  };
  const resetToInherit = () => {
    uploads.retain();
    setAdaptedExpiryNote('');
    setRules(prev => ({
      ...initialIntakeFormRules(context),
      label: prev.label,
      expiresAtIso: prev.expiresAtIso,
    }));
  };
  const select = (profile: CustomerPortalProfile | null, inherit: boolean) => {
    setPreset(profile);
    if (!profile) {
      if (inherit) resetToInherit();
      return;
    }
    applyProfile(profile);
  };

  return (
    <div className="portal-intake-fields portal-intake-fields--compact">
      <div className="portal-intake-top-row">
        <div className="portal-intake-field">
          <label className="portal-intake-label" htmlFor={`${id}-intake-label`}>母链接备注名称（选填）</label>
          <input
            id={`${id}-intake-label`}
            type="text"
            maxLength={120}
            disabled={busy}
            placeholder="例如：Twitter 公开招单 / 亲友群专用"
            className="portal-intake-input"
            value={rules.label}
            onChange={e => patch({ label: e.target.value })}
          />
        </div>
        <IntakeQuotaField
          value={rules.intakeDefaults}
          onChange={intakeDefaults => patch({ intakeDefaults })}
          disabled={busy}
          idPrefix={`${id}-intake-quota`}
        />
      </div>

      <PortalPolicyPresetBar
        scope={scope}
        profiles={context.teamProfiles}
        scopeKind="public_intake"
        selectedId={preset?.profileId ?? null}
        loadedPreset={preset}
        mode={isPureInherit ? 'inherit' : 'custom'}
        accessMode={rules.accessMode}
        expiryMode={rules.expiresAtIso ? 'exact_datetime' : 'never'}
        expiryExactAt={rules.expiresAtIso}
        defaultExpiryDays={context.supportsPortalV050Controls ? null : childDb.childExpiryDays}
        intakeChildExpiryMode={rules.preservedChildExpiryMode ?? childDb.childExpiryMode}
        intakeChildExpiryOffsetDays={childDb.childExpiryOffsetDays}
        intakeChildExpiryDays={childDb.childExpiryDays}
        intakeChildExpiryExactAt={childDb.childExpiryExactAt}
        intakeShowTeamName={rules.showTeamName}
        intakeShowEventName={rules.showEventName}
        supportsPortalV050Controls={context.supportsPortalV050Controls}
        policy={policyForSubmit(policy, context.supportsPriorityControls)}
        notice={notice}
        allowRealtimeImport={rules.realtime ?? defaults.allowRealtimeImport}
        cutoffLocked={rules.cutoff}
        showProductQuickPresets={rules.policyMode === 'custom' ? rules.showProductQuickPresets : defaults.showProductQuickPresets}
        supportsProductQuickPresets={context.supportsProductQuickPresets}
        defaultChatPermissions={grants}
        supportsStage8fControls={supportsStage8fControls}
        supportsStage8mControls={context.supportsStage8mControls}
        intakeDefaults={rules.intakeDefaults}
        supportsPublicIntake={true}
        onSelect={select}
        onTrack={profile => {
          uploads.commit(profile?.notice.images);
          setPreset(profile);
        }}
        onChange={context.onProfileChange}
        onRefresh={context.onRefresh}
        onBusyChange={onPresetBusyChange}
        disabled={busy}
      />
      {adaptedExpiryNote && <small className="portal-page__preset-note" role="status">{adaptedExpiryNote}</small>}

      <IntakeVerificationField
        value={rules.intakeDefaults}
        onChange={intakeDefaults => patch({ intakeDefaults })}
        disabled={busy}
        idPrefix={`${id}-intake-verify`}
      />

      <div className="portal-page__flat-sections">
          <section className="portal-page__flat-section">
            <div className="portal-page__flat-section-head"><h3>{groupTitles.access}</h3></div>
            <AccessControl
              value={rules.accessMode}
              onChange={accessMode => patch({ accessMode })}
              idPrefix={id}
              label="派生子链接权限"
              disabled={busy}
            />
            <div className="portal-intake-expiry-row">
            <div className="portal-page__field">
              <span>母链接停止领取时间（选填）</span>
              <FrostedDateTimePicker
                id={`${id}-intake-expires`}
                value={rules.expiresAtIso}
                onChange={expiresAtIso => patch({ expiresAtIso })}
                defaultAnchorIso={context.eventEndsAt}
                eventStartDate={context.eventStartDate}
                eventEndDate={context.eventEndDate}
                placeholder="长期开放（未设停止时间）"
                clearable
                clearLabel="设为长期开放"
                ariaLabel="母链接停止领取时间"
                disabled={busy}
              />
              <small className="portal-page__hint">留空即母链接长期开放领取，直到手动停用或达到人数上限。</small>
            </div>
            <div className="portal-page__field">
              <span id={`${id}-child-expiry`}>派生子链接有效期</span>
              <ChildLinkExpiryTabs
                value={rules.childExpiry}
                onChange={childExpiry => patch({ childExpiry, preservedChildExpiryMode: null })}
                motherExpiresAt={rules.expiresAtIso}
                eventStartDate={context.eventStartDate}
                eventEndDate={context.eventEndDate}
                defaultAnchorIso={context.eventEndsAt}
                disabled={busy}
                idPrefix={`${id}-child-expiry`}
              />
              {rules.preservedChildExpiryMode === 'until_event_end' && (
                <small className="portal-page__hint" role="status">
                  当前沿用旧版「直到活动结束」；点选上方标签可切换为新有效期规则。
                </small>
              )}
            </div>
            </div>
          </section>

          {supportsStage8fControls && (
            <section className="portal-page__flat-section">
              <div className="portal-page__flat-section-head"><h3>{groupTitles.realtime}</h3></div>
              <div className="portal-page__realtime-row">
                <SegmentedControl<'inherit' | 'allow' | 'block'>
                  aria-label="即时直通策略"
                  size="sm"
                  scene="crisp"
                  disabled={busy}
                  value={rules.realtime === null ? 'inherit' : rules.realtime ? 'allow' : 'block'}
                  onValueChange={next => patch({ realtime: next === 'inherit' ? null : next === 'allow' })}
                >
                  <SegmentedControlItem value="inherit">跟随活动默认</SegmentedControlItem>
                  <SegmentedControlItem value="allow">允许即时直通</SegmentedControlItem>
                  <SegmentedControlItem value="block">暂停即时直通</SegmentedControlItem>
                </SegmentedControl>
                <label
                  className="portal-page__switch-inline"
                  data-checked={rules.cutoff || undefined}
                >
                  <span className="portal-page__switch-text">
                    <strong>派生子链接默认截单锁定</strong>
                  </span>
                  <span className="portal-page__toggle">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={rules.cutoff}
                      onChange={e => patch({ cutoff: e.currentTarget.checked })}
                    />
                    <span className="portal-page__toggle-track" aria-hidden="true" />
                  </span>
                </label>
              </div>
              {defaults.cutoffLocked && (
                <small className="portal-page__hint">活动已开启整场截单锁定，适用于全部链接。</small>
              )}
            </section>
          )}

          <section className="portal-page__flat-section">
            <div className="portal-page__flat-section-head">
              <h3>{groupTitles.fields}</h3>
              <ModeControl
                label="字段规则来源"
                value={rules.policyMode}
                onChange={policyMode => patch({ policyMode })}
                customLabel="自定义"
                disabled={busy}
              />
            </div>
            {rules.policyMode === 'inherit' ? (
              <p className="portal-page__flat-summary">
                {summarizePortalFieldPolicy(defaults.fieldPolicy, context.eventPriorityMode, {
                  showProductQuickPresets: defaults.showProductQuickPresets,
                })}
              </p>
            ) : (
              <FieldPolicyEditor
                value={rules.policy}
                onChange={next => patch({ policy: next })}
                showProductQuickPresets={rules.showProductQuickPresets}
                onShowProductQuickPresetsChange={next => patch({ showProductQuickPresets: next })}
                showProductQuickPresetsDisabled={!context.supportsProductQuickPresets}
                accessMode={rules.accessMode}
                idPrefix={id}
                disabled={busy}
                compact
                eventPriorityMode={context.eventPriorityMode}
                supportsPriorityControls={context.supportsPriorityControls}
              />
            )}
          </section>

          <section className="portal-page__flat-section">
            <div className="portal-page__flat-section-head">
              <h3>{groupTitles.notice}</h3>
              <ModeControl
                label="首次告知来源"
                value={rules.noticeMode}
                onChange={noticeMode => patch({ noticeMode })}
                customLabel="自定义"
                disabled={busy}
              />
            </div>
            {rules.noticeMode === 'inherit' ? (
              <label
                className="portal-page__switch-inline"
                htmlFor={`${id}-intake-notice-inherit`}
                data-checked={defaults.notice.enabled || undefined}
              >
                <span className="portal-page__switch-text">
                  <strong>首次打开时弹出告知</strong>
                  <small>{summarizeNoticeShort(defaults.notice)}（跟随活动默认，点击开关即改为自定义覆写）</small>
                </span>
                <span className="portal-page__toggle">
                  <input
                    id={`${id}-intake-notice-inherit`}
                    type="checkbox"
                    disabled={busy}
                    checked={defaults.notice.enabled}
                    onChange={event => {
                      const checked = event.currentTarget.checked;
                      setRules(prev => ({
                        ...prev,
                        noticeMode: 'custom',
                        notice: { ...toNoticeInput(defaults.notice), enabled: checked },
                      }));
                    }}
                  />
                  <span className="portal-page__toggle-track" aria-hidden="true" />
                </span>
              </label>
            ) : (
              <NoticeEditor
                scope={scope}
                uploads={uploads}
                value={rules.notice}
                onChange={next =>
                  setRules(prev => ({
                    ...prev,
                    notice: typeof next === 'function' ? next(prev.notice) : next,
                  }))
                }
                onUploadingChange={onUploadingChange}
                idPrefix={id}
                disabled={busy}
                compact
              />
            )}
          </section>

          <section className="portal-page__flat-section portal-intake-display-section">
            <div className="portal-page__flat-section-head"><h3>公开招单页显示信息</h3></div>
            <div className="portal-intake-display-toggles">
              <label
                className="portal-page__switch-inline"
                htmlFor={`${id}-intake-show-team`}
                data-checked={rules.showTeamName || undefined}
              >
                <span className="portal-page__switch-text">
                  <strong>是否显示团队名称</strong>
                  <small>开启后将在公开招单页标题上方展示团队名称</small>
                </span>
                <span className="portal-page__toggle">
                  <input
                    id={`${id}-intake-show-team`}
                    type="checkbox"
                    disabled={busy}
                    checked={rules.showTeamName}
                    onChange={e => patch({ showTeamName: e.currentTarget.checked })}
                  />
                  <span className="portal-page__toggle-track" aria-hidden="true" />
                </span>
              </label>
              <label
                className="portal-page__switch-inline"
                htmlFor={`${id}-intake-show-event`}
                data-checked={rules.showEventName || undefined}
              >
                <span className="portal-page__switch-text">
                  <strong>是否显示活动名称</strong>
                  <small>关闭后公开招单页将隐藏活动名称，仅展示母链接备注或默认标题</small>
                </span>
                <span className="portal-page__toggle">
                  <input
                    id={`${id}-intake-show-event`}
                    type="checkbox"
                    disabled={busy}
                    checked={rules.showEventName}
                    onChange={e => patch({ showEventName: e.currentTarget.checked })}
                  />
                  <span className="portal-page__toggle-track" aria-hidden="true" />
                </span>
              </label>
            </div>
          </section>

          <section className="portal-page__flat-section">
            <div className="portal-page__flat-section-head">
              <h3>{groupTitles.chat}</h3>
              <ModeControl
                label="聊天室授权来源"
                value={rules.chatMode}
                onChange={chatMode => patch({ chatMode })}
                customLabel="自定义"
                disabled={busy || !supportsStage8fControls}
              />
            </div>
            {rules.chatMode === 'inherit' ? (
              <p className="portal-page__flat-summary">
                {summarizePortalChatPermissions(defaults.defaultChatPermissions, chatRooms)}
              </p>
            ) : (
              <ChatRoomEditor
                chatRooms={chatRooms}
                grants={rules.grants}
                onChange={grants => patch({ grants })}
                disabled={busy || !supportsStage8fControls}
              />
            )}
          </section>
        </div>
    </div>
  );
}

function portalNameForMatch(name: string) {
  return normalizeCustomerName(name).replace(/\s+/gu, ' ');
}

function findMatchingCustomers(entries: readonly NormalCustomerEntry[], name: string) {
  const normalizedName = portalNameForMatch(name);
  return entries.filter(entry =>
    portalNameForMatch(entry.customer.customerName) === normalizedName
    || (entry.customer.customerIdentity?.baseName
      ? portalNameForMatch(entry.customer.customerIdentity.baseName) === normalizedName
      : false),
  );
}

function GenerateDialog({ context, onClose, entries, preselectCustomerId, onCreated, onCopied, issuedTokens,
  onDuplicateWithoutToken, initialSource, onIntakeCreated }: {
  context: LinkEditorProps; onClose: () => void; entries: readonly NormalCustomerEntry[]; preselectCustomerId?: string;
  onCreated: (token: string | null, link: CustomerPortalLinkSummary, oldId?: string, partial?: string) => void;
  onCopied: (link: CustomerPortalLinkSummary) => void; issuedTokens: Readonly<Record<string, string>>;
  onDuplicateWithoutToken: () => void;
  initialSource?: 'existing' | 'new' | 'intake';
  onIntakeCreated?: (intakeLink: CustomerPortalTypedIntakeLinkSummary, token: string) => void;
}) {
  const { scope, onRefresh } = context;
  const id = useId();
  const eligible = useMemo(() => entries.filter(entry => !entry.link), [entries]);
  const [source, setSource] = useState<'existing' | 'new' | 'intake'>(() =>
    initialSource === 'intake' && context.supportsPublicIntake
      ? 'intake'
      : initialSource === 'existing' || initialSource === 'new'
        ? initialSource
        : (eligible.length ? 'existing' : 'new'),
  );
  const [customerId, setCustomerId] = useState(() =>
    preselectCustomerId && eligible.some(entry => entry.customer.customerId === preselectCustomerId)
      ? preselectCustomerId
      : (eligible[0]?.customer.customerId ?? ''),
  );
  const [pickerQuery, setPickerQuery] = useState('');
  const [newName, setNewName] = useState('');
  const [rules, setRules] = useState(() => initialRules(context));
  const [intakeRules, setIntakeRules] = useState<IntakeFormRules>(() => initialIntakeFormRules(context));
  const intakeAttemptRef = useRef<{ key: string; id: string } | null>(null);
  const [matches, setMatches] = useState<NormalCustomerEntry[]>([]);
  const [selectedMatchId, setSelectedMatchId] = useState('');
  const matched = matches.length === 1 ? matches[0] : matches.find(entry => entry.customer.customerId === selectedMatchId);
  const nameInput = useRef<HTMLInputElement>(null);
  const getAttempt = useLinkAttempt();
  const [saving, setSaving] = useState(false);
  const linkUploads = useDraftNoticeImages(scope);
  const intakeUploads = useDraftNoticeImages(scope);
  const [uploading, setUploading] = useState(false);
  const [presetBusy, setPresetBusy] = useState(false);
  const busy = saving || uploading || presetBusy;
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const request = useRef<AbortController>(undefined);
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
    if (source !== 'existing') return;
    if (selectableFilteredEntries.some(entry => entry.customer.customerId === customerId)) return;
    const nextId = selectableFilteredEntries[0]?.customer.customerId ?? '';
    if (customerId !== nextId) setCustomerId(nextId);
  }, [source, selectableFilteredEntries, customerId]);

  function returnToName() {
    setMatches([]);
    setSelectedMatchId('');
    setError('');
    requestAnimationFrame(() => nameInput.current?.focus());
  }

  async function submitIntake() {
    if (busy || submitting.current) return;
    setError('');
    const built = buildIntakeSubmitPayload(intakeRules, context);
    if (!built.ok) { setError(built.error); return; }
    const payload = built.payload;
    const key = JSON.stringify(['intake:create', payload]);
    if (intakeAttemptRef.current?.key !== key) {
      intakeAttemptRef.current = { key, id: operationId() };
    }
    const controller = new AbortController();
    request.current = controller;
    submitting.current = true;
    setSaving(true);
    try {
      const result = await createCustomerPortalIntakeLink(
        scope,
        payload,
        intakeAttemptRef.current.id,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      intakeAttemptRef.current = null;
      intakeUploads.commit(result.intakeLink.noticeOverride?.images);
      onIntakeCreated?.(result.intakeLink, result.token);
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(errorMessage(cause, '暂时无法生成公开招单母链接，请稍后重试。'));
    } finally {
      if (request.current === controller) request.current = undefined;
      submitting.current = false;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  async function submit(target?: NormalCustomerEntry) {
    if (busy || submitting.current) return;
    setError('');
    if (source === 'intake') return submitIntake();
    const name = normalizeCustomerName(newName);
    if (!target && source === 'existing' && !hasValidExistingSelection) return setError('请选择一位客户。');
    if (source === 'new' && !name) return setError('请填写客户名称。');
    if (source === 'new' && !target) {
      const duplicates = findMatchingCustomers(entries, name);
      if (duplicates.length) {
        setMatches(duplicates);
        setSelectedMatchId('');
        return;
      }
    }
    const payload = rulePayload(rules, context);
    const noticeError = payload.noticeOverride && validateNoticeInput(payload.noticeOverride);
    if (noticeError) { setMatches([]); setError(noticeError); return; }
    const existingId = target?.customer.customerId ?? (source === 'existing' ? customerId : null);
    const rotate = target?.link;
    const key = JSON.stringify([existingId ?? name, rotate?.linkId, rotate?.revision, payload, rules.expiry,
      rules.customExpiry, context.eventSettings.defaultExpiryDays]);
    const controller = new AbortController();
    request.current = controller;
    submitting.current = true;
    setSaving(true);
    try {
      const attempt = getAttempt(key, () => ruleExpiry(rules, context));
      const result = await createCustomerPortalLink(scope, {
        ...(existingId ? { customerId: existingId } : { customerName: name }),
        ...(rotate && { rotate: true, expectedLinkId: rotate.linkId, expectedRevision: rotate.revision,
          ...(context.supportsStage8mControls && { policyMode: payload.policyMode, noticeMode: payload.noticeMode }) }),
        accessMode: payload.accessMode, expiresAt: attempt.expiresAt,
        fieldPolicyOverride: payload.fieldPolicyOverride, noticeOverride: payload.noticeOverride,
        ...(payload.showProductQuickPresets !== undefined ? { showProductQuickPresets: payload.showProductQuickPresets } : {}),
        ...atomicControls(payload, context),
      }, attempt.id, controller.signal);
      if (controller.signal.aborted) return;
      const token = result.token ?? readPortalLinkToken(result.link);
      linkUploads.commit(result.link.noticeOverride?.images);
      let updated: CustomerPortalLinkSummary;
      try {
        updated = await saveLegacyControls(scope, result.link, payload, context, attempt, controller.signal, Boolean(rotate));
      } catch (cause) {
        if (!controller.signal.aborted) onCreated(token, result.link, rotate?.linkId,
          '链接已生成，部分旧版权限未能确认。请打开调整设置核对后再分享。' + errorMessage(cause, ''));
        return;
      }
      if (controller.signal.aborted) return;
      if (result.duplicate && !token) onDuplicateWithoutToken();
      else onCreated(token, updated, rotate?.linkId);
    } catch (cause) {
      if (controller.signal.aborted) return;
      const message = errorMessage(cause, '暂时无法生成分享链接，请稍后重试。');
      if (source === 'new' && (/已(?:有|存在)同名客户|already exists/i.test(message) || (target && cause instanceof CustomerPortalConflictError))) {
        try {
          const latest = await loadCustomerPortalLinks(scope, controller.signal);
          if (controller.signal.aborted) return;
          const duplicates = findMatchingCustomers(latest.customers.filter(row => row.sourceSystem !== FIELD_TEMPORARY_SOURCE)
            .map(customer => ({ customer, link: customer.activeLink?.status === 'revoked' ? null : customer.activeLink })), name);
          setMatches(duplicates);
          setSelectedMatchId('');
          onRefresh();
          if (duplicates.length) return;
        } catch (refreshError) {
          if (!controller.signal.aborted) setError(errorMessage(refreshError, '读取同名客户失败，请重试。'));
          return;
        }
      }
      if (cause instanceof CustomerPortalConflictError) onRefresh();
      setError(message);
    } finally {
      if (request.current === controller) request.current = undefined;
      submitting.current = false;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  const existingToken = matched?.link && (readPortalLinkToken(matched.link) ?? issuedTokens[matched.link.linkId]);
  const existingUrl = existingToken ? buildPortalUrlSafe(existingToken) : null;
  return (
    <Dialog
      open
      onOpenChange={next => {
        if (!next && !busy) onClose();
      }}
    >
      <DialogContent className="portal-page__dialog-content" size="lg" scene="crisp" closeLabel="关闭新增分享链接">
        <form className="portal-page__form" onSubmit={event => { event.preventDefault(); void submit(); }} noValidate>
          <DialogHeader className="portal-page__dialog-header">
            <DialogTitle>{source === 'intake' ? '新建公开招单母链接' : '新增客户分享链接'}</DialogTitle>
            <DialogDescription>
              {source === 'intake'
                ? '发到群里或公开帖即可招单；外部客户自填昵称后原子派生独立专属子链接。'
                : '已自动带入本活动默认权限与有效期；生成后可在列表中随时查看完整网址、一键复制或调整设置。'}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="portal-page__dialog-body">
            <div className="portal-page__field">
              <span id={`${id}-source`}>选择方式</span>
              <SegmentedControl<'existing' | 'new' | 'intake'>
                aria-labelledby={`${id}-source`}
                className="portal-page__source-seg"
                size="sm"
                scene="crisp"
                fullWidth
                disabled={busy}
                value={source}
                onValueChange={value => {
                  setSource(value);
                  setError('');
                }}
              >
                <SegmentedControlItem value="existing">已有客户</SegmentedControlItem>
                <SegmentedControlItem value="new">输入新客户名</SegmentedControlItem>
                {context.supportsPublicIntake && (
                  <SegmentedControlItem value="intake">公开母链接</SegmentedControlItem>
                )}
              </SegmentedControl>
            </div>

            {source === 'intake' ? (
              <>
                <IntakeRuleEditor
                  context={context}
                  rules={intakeRules}
                  setRules={setIntakeRules}
                  busy={busy}
                  uploads={intakeUploads}
                  onUploadingChange={setUploading}
                  onPresetBusyChange={setPresetBusy}
                />
                {context.eventClosed && (
                  <p className="portal-page__hint">活动已结束或归档，暂无法新建公开招单母链接。</p>
                )}
              </>
            ) : source === 'existing' ? (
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
                        : `${customer.taskCount} 项需求`;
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
                          <strong>{displayCustomerName(customer.customerName)}</strong>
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
                  ref={nameInput}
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

            {source !== 'intake' && (
              <LinkRuleEditor context={context} rules={rules} setRules={setRules} uploads={linkUploads} busy={busy}
                scopeKind={source === 'existing' ? 'existing_customer' : 'new_customer'}
                onUploadingChange={setUploading} onPresetBusyChange={setPresetBusy} />
            )}

            {error && (
              <p className="portal-page__error" role="alert">
                {error}
              </p>
            )}
          </DialogBody>
          <DialogFooter className="portal-page__dialog-footer">
            <Button variant="ghost" size="md" scene="crisp" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="md"
              scene="crisp"
              loading={saving}
              disabled={
                busy
                || (source === 'existing' && !hasValidExistingSelection)
                || (source === 'intake' && context.eventClosed)
              }
            >
              <Link2 size={14} aria-hidden="true" />
              {source === 'intake'
                ? (saving ? '正在生成…' : '生成公开母链接')
                : (busy ? '正在生成…' : '生成分享链接')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
      {matches.length > 0 && <Dialog open onOpenChange={next => { if (!next && !busy) returnToName(); }}>
        <DialogContent size="md" scene="crisp" className="portal-page__confirm portal-page__dialog-content"
          closeLabel="关闭同名客户确认" finalFocus={nameInput}>
          <DialogHeader className="portal-page__dialog-header"><DialogTitle>已有同名客户「{portalNameForMatch(newName)}」</DialogTitle>
            <DialogDescription>我们在本活动找到了同名客户，请选择继续方式。</DialogDescription>
          </DialogHeader>
          <DialogBody className="portal-page__dialog-body">
            <div className="portal-page__confirm-body">
              {matches.length > 1 && <fieldset disabled={busy}>
                <legend>请选择客户记录</legend>
                {matches.map(({ customer, link }) => <label className="portal-page__field" key={customer.customerId}>
                  <span><input type="radio" name={id + '-match'} checked={selectedMatchId === customer.customerId}
                    onChange={() => setSelectedMatchId(customer.customerId)} /> {customer.customerName}
                    {' · '}{customer.taskCount} 项需求 · {link ? (link.status === 'expired' ? '链接已过期' : '链接有效') : '无链接'}</span>
                  <small>{customer.customerId}</small>
                </label>)}
              </fieldset>}
              {matched && <><div className="portal-page__confirm-hero">
                <span className="portal-page__confirm-avatar" aria-hidden="true">{[...matched.customer.customerName][0]}</span>
                <div><strong>{matched.customer.customerName}</strong><small>本活动 {matched.customer.taskCount} 项需求</small></div>
              </div>
              <div className="portal-page__confirm-state" data-state={matched.link ? 'has-link' : 'no-link'}>
                {matched.link ? <div className="portal-page__confirm-linkcard">
                  <strong>末 4 位：{matched.link.tokenHint} · {accessSummary(matched.link.accessMode)}</strong>
                  <span>{matched.link.expiresAt ? '有效至 ' + formatTime(matched.link.expiresAt) : '永不过期'}</span>
                  <span>{realtimeSummary(matched.link.effectiveAllowRealtimeImport, matched.link.effectiveCutoffLocked)}</span>
                  <span>{summarizePortalFieldPolicy(matched.link.effectiveFieldPolicy, context.eventPriorityMode, { showProductQuickPresets: matched.link.effectiveShowProductQuickPresets })} · {matched.link.effectiveNotice ? '首次告知已开启' : '无告知'}</span>
                  <span>聊天：{summarizePortalChatPermissions(matched.link.chatPermissions, context.chatRooms)}</span>
                  {!existingUrl && <small>此旧版链接未保存明文密钥，无法直接复制，请选择「以当前设置重新轮换」。</small>}
                  {matched.link.status === 'expired' && <small>原链接已过期，请重新轮换。</small>}
                </div> : <p>已存在同名客户「{matched.customer.customerName}」（本活动 {matched.customer.taskCount} 项需求），将沿用你当前填写的全部设置为该既有客户生成分享链接。</p>}
                <div className="portal-page__confirm-actions">
                  {matched.link && <Button type="button" variant="primary" disabled={busy || !existingUrl || matched.link.status !== 'active'}
                    onClick={async () => {
                      if (existingUrl && matched.link && await copyTextToClipboard(existingUrl)) onCopied(matched.link);
                      else setError('浏览器未能复制，请重试或在链接列表展开网址手动复制。');
                    }}>复制现有链接</Button>}
                  <Button type="button" variant={matched.link ? 'secondary' : 'primary'} disabled={busy} loading={saving}
                    onClick={() => void submit(matched)}>{matched.link ? '以当前设置重新轮换' : '使用当前设置生成'}</Button>
                  <Button type="button" variant="ghost" disabled={busy} onClick={returnToName}>改输其他名称</Button>
                </div>
              </div></>}
              {error && <p className="portal-page__error" role="alert">{error}</p>}
            </div>
          </DialogBody>
          <DialogFooter className="portal-page__dialog-footer"><Button type="button" variant="ghost" disabled={busy} onClick={returnToName}>取消</Button></DialogFooter>
        </DialogContent>
      </Dialog>}
    </Dialog>
  );
}

function RenameCustomerDialog({ scope, customer, candidates, onClose, onSaved }: {
  scope: TaskManagementScope;
  customer: CustomerPortalCustomerRow;
  candidates: string[];
  onClose: () => void;
  onSaved: (result: EventCustomerRenameResult) => void;
}) {
  const listId = useId();
  const [name, setName] = useState('');
  const [preview, setPreview] = useState<EventCustomerRenamePreview | null>(null);
  const [error, setError] = useState('');
  const [previewError, setPreviewError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const save = useRef<AbortController | null>(null);
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const sourceCustomerId = customer.customerId;
  useEffect(() => () => save.current?.abort(), []);
  useEffect(() => {
    if (!name.trim()) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const next = await previewEventCustomerRenameMerge(scope, { sourceCustomerId, targetName: name }, controller.signal);
        if (!controller.signal.aborted) setPreview(next);
      } catch (cause) {
        if (!controller.signal.aborted) setPreviewError(errorMessage(cause, '无法读取改名预览。'));
      }
    }, 220);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [scope, sourceCustomerId, name, refreshKey]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!preview || preview.mode === 'noop' || save.current) return;
    const controller = new AbortController();
    save.current = controller;
    setBusy(true);
    setError('');
    try {
      if (attempt.current?.key !== preview.previewKey) attempt.current = { key: preview.previewKey, id: operationId() };
      const result = await executeEventCustomerRenameMerge(scope, { sourceCustomerId, targetName: name,
        allowMerge: preview.mode === 'merge', previewKey: preview.previewKey }, attempt.current.id, controller.signal);
      if (!controller.signal.aborted) {
        syncRenamedCustomerSelectionMemory(scope, customer.customerName, result.targetName);
        onSaved(result);
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(errorMessage(cause, '无法确认操作结果，请重试。'));
      if (cause instanceof CustomerPortalConflictError) {
        setPreview(null);
        setRefreshKey(value => value + 1);
      }
    } finally {
      save.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !save.current) onClose(); }}>
    <DialogContent className="portal-page__dialog-content" size="sm" scene="crisp" closeLabel="关闭客户名修改">
      <form className="portal-page__form" onSubmit={submit}>
        <DialogHeader className="portal-page__dialog-header">
          <DialogTitle>修改／合并客户名</DialogTitle>
          <DialogDescription>修改「{displayCustomerName(customer.customerName)}」在本活动中的名称。</DialogDescription>
        </DialogHeader>
        <DialogBody className="portal-page__dialog-body">
          <label className="portal-page__field"><span>目标客户名</span>
            <input autoFocus list={listId} value={name} disabled={busy} placeholder="输入新名，或选择本活动客户"
              onChange={event => { setName(event.target.value); setPreview(null); setPreviewError(''); setError(''); }} />
          </label>
          <datalist id={listId}>{candidates.map(candidate => <option key={candidate} value={candidate} />)}</datalist>
          <div className="portal-page__rename-preview" role="status" aria-live="polite">
            {preview ? <>
              {preview.mode === 'noop' ? '客户名称相同，无需修改。' : preview.mode === 'merge'
                ? <>将 {preview.sourceTaskCount} 项任务并入「{preview.targetName}」（已有 {preview.targetTaskCount} 项）。同摊备注重复时保留目标客户的备注。</>
                : <>将本活动的 {preview.sourceTaskCount} 项任务改挂到「{preview.targetName}」。</>}
              {preview.linkAction === 'transfer' && <p>原分享网址继续有效。</p>}
              {preview.linkAction === 'replace_expired' && <p>目标客户的过期网址将撤销，原客户的分享网址继续有效。</p>}
              {preview.linkAction === 'keep' && <p>目标客户的分享网址继续有效。</p>}
              {preview.linkAction === 'unavailable' && <p>修改后客户没有可用的分享网址，需要重新生成。</p>}
              {preview.linkAction === 'revoke' && <p>原分享网址将失效。保留目标客户的网址，并补入尚未授权的聊天室。</p>}
            </> : name.trim() && !previewError ? '正在读取预览…' : null}
          </div>
          {(previewError || error) && <p className="portal-page__error" role="alert">{previewError || error}</p>}
          {previewError && <Button type="button" variant="ghost" onClick={() => {
            setPreviewError(''); setRefreshKey(value => value + 1);
          }}>重新预览</Button>}
        </DialogBody>
        <DialogFooter className="portal-page__dialog-footer">
          <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" variant={preview?.mode === 'merge' ? 'danger' : 'primary'} loading={busy}
            disabled={!preview || preview.mode === 'noop' || busy}>{preview?.mode === 'merge' ? '确认合并' : '确认改名'}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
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
      <DialogContent className="portal-page__dialog-content" size="sm" scene="crisp" closeLabel="取消">
        <form onSubmit={submit} className="portal-page__confirm portal-page__form" noValidate>
          <DialogHeader className="portal-page__dialog-header">
            <DialogTitle>{rotate ? '重新生成分享链接？' : '删除／撤销分享链接？'}</DialogTitle>
            <DialogDescription>
              {rotate
                ? `将为「${displayCustomerName(link?.customerName)}」生成一条新的专属分享链接。`
                : `撤销后，「${displayCustomerName(link?.customerName)}」当前的分享链接将立即失效。`}
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="portal-page__dialog-body">
          {link && (
            <div className="portal-page__confirm-target" data-kind={confirm?.kind}>
              <AlertTriangle size={16} aria-hidden="true" />
              <div>
                <strong>{displayCustomerName(link.customerName)}</strong>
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

          </DialogBody>
          <DialogFooter className="portal-page__dialog-footer">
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
function SettingsDialog({ context, link, latest, onClose, onReload, onSaved }: {
  context: LinkEditorProps; link: CustomerPortalLinkSummary; latest?: CustomerPortalLinkSummary;
  onClose: () => void; onReload: (link: CustomerPortalLinkSummary) => void;
  onSaved: (link: CustomerPortalLinkSummary, partial?: string) => void;
}) {
  const [rules, setRules] = useState(() => initialRules(context, link));
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [presetBusy, setPresetBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const busy = saving || uploading || presetBusy;
  const uploads = useDraftNoticeImages(context.scope);
  const request = useRef<AbortController | null>(null);
  const getAttempt = useLinkAttempt();
  const stale = conflict || !latest || latest.status === 'revoked' || latest.revision !== link.revision;
  useEffect(() => () => request.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || stale || request.current) return;
    const payload = rulePayload(rules, context);
    const noticeError = payload.noticeOverride && validateNoticeInput(payload.noticeOverride);
    if (noticeError) return setError(noticeError);
    const controller = new AbortController();
    request.current = controller;
    setSaving(true);
    setError('');
    try {
      const attempt = getAttempt(JSON.stringify([link.linkId, link.revision, payload, rules.expiry, rules.customExpiry,
        context.eventSettings.defaultExpiryDays]), () => ruleExpiry(rules, context, link));
      const { policyMode, fieldPolicyOverride, noticeMode, noticeOverride } = payload;
      const quickPresetChanged = Boolean(
        context.supportsProductQuickPresets
        && (policyMode === 'custom'
          ? rules.showProductQuickPresets !== link.showProductQuickPresets
          : link.fieldPolicyOverride != null),
      );
      const baseChanged = payload.accessMode !== link.accessMode || attempt.expiresAt !== link.expiresAt
        || Boolean(fieldPolicyOverride) !== Boolean(link.fieldPolicyOverride)
        || (fieldPolicyOverride && !sameCustomerPortalFieldPolicy(fieldPolicyOverride, link.fieldPolicyOverride))
        || quickPresetChanged
        || Boolean(noticeOverride) !== Boolean(link.noticeOverride)
        || (noticeOverride && !sameCustomerPortalNotice(noticeOverride, link.noticeOverride));
      let updated = link;
      const controlsChanged = context.supportsStage8fControls && (payload.allowRealtimeImportOverride !== link.allowRealtimeImportOverride
        || payload.cutoffLocked !== link.cutoffLocked);
      const customChat = link.chatPermissionsOverride ?? Boolean(link.chatPermissions.length);
      const chatChanged = (context.supportsStage8mControls && (payload.chatPermissionsMode === 'custom') !== customChat)
        || ((payload.chatPermissions || !context.supportsStage8mControls)
          && !sameCustomerPortalChatPermissions(payload.chatPermissions, activeGrants(link.chatPermissions, context.chatRooms)));
      if (!baseChanged && !controlsChanged && !chatChanged) { setError('设置没有变化。'); return; }
      if (baseChanged || context.supportsStage8mControls) {
        updated = await updateCustomerPortalLink(context.scope, {
          linkId: link.linkId, expectedRevision: link.revision, accessMode: payload.accessMode,
          expiresAt: attempt.expiresAt, policyMode, fieldPolicyOverride, noticeMode, noticeOverride,
          ...(payload.showProductQuickPresets !== undefined ? { showProductQuickPresets: payload.showProductQuickPresets } : {}),
          ...atomicControls(payload, context, !chatChanged),
        }, attempt.id, controller.signal);
        uploads.commit(updated.noticeOverride?.images);
      }
      if (controller.signal.aborted) return;
      try {
        updated = await saveLegacyControls(context.scope, updated, payload, context, attempt, controller.signal);
      } catch (cause) {
        if (!controller.signal.aborted) onSaved(updated, '部分旧版权限未能确认，请重新打开设置核对。' + errorMessage(cause, ''));
        return;
      }
      if (!controller.signal.aborted) onSaved(updated);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof CustomerPortalConflictError || cause instanceof CustomerPortalLockedError) {
        setConflict(true);
        context.onRefresh();
      }
      setError(errorMessage(cause, '暂时无法更新链接设置，请稍后重试。'));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }
  return <Dialog open onOpenChange={next => { if (!next && !busy) onClose(); }}>
    <DialogContent className="portal-page__dialog-content" size="lg" scene="crisp" closeLabel="关闭链接设置">
      <form className="portal-page__form" onSubmit={submit} noValidate>
        <DialogHeader className="portal-page__dialog-header"><DialogTitle>调整链接设置</DialogTitle>
          <DialogDescription>{displayCustomerName(link.customerName)} · 链接末 4 位 {link.tokenHint}</DialogDescription>
        </DialogHeader>
        <DialogBody className="portal-page__dialog-body">
          {stale && <div className="portal-page__error" role="alert">链接状态已变化，请核对最新设置。
            {latest && latest.status !== 'revoked' && <Button type="button" variant="ghost" disabled={busy}
              onClick={() => latest.revision !== link.revision ? onReload(latest) : context.onRefresh()}>载入最新设置</Button>}
          </div>}
          <LinkRuleEditor context={context} rules={rules} setRules={setRules} link={link} scopeKind="existing_customer"
            busy={busy || stale} uploads={uploads} onUploadingChange={setUploading} onPresetBusyChange={setPresetBusy} />
          {error && <p className="portal-page__error" role="alert">{error}</p>}
        </DialogBody>
        <DialogFooter className="portal-page__dialog-footer">
          <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" variant="primary" loading={saving} disabled={busy || stale}>保存设置</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

function EditIntakeDialog({
  context, link, latest, onClose, onReload, onSaved,
}: {
  context: LinkEditorProps;
  link: CustomerPortalTypedIntakeLinkSummary;
  latest?: CustomerPortalTypedIntakeLinkSummary;
  onClose: () => void;
  onReload: (next: CustomerPortalTypedIntakeLinkSummary) => void;
  onSaved: (updated: CustomerPortalTypedIntakeLinkSummary) => void;
}) {
  const [rules, setRules] = useState<IntakeFormRules>(() => initialIntakeFormRules(context, link));
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [presetBusy, setPresetBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const busy = saving || uploading || presetBusy;
  const uploads = useDraftNoticeImages(context.scope);
  const request = useRef<AbortController | null>(null);
  const attemptRef = useRef<{ key: string; id: string } | null>(null);
  const stale = conflict || !latest || latest.status === 'revoked' || latest.revision !== link.revision;
  useEffect(() => () => request.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || stale || request.current) return;
    setError('');
    const built = buildIntakeSubmitPayload(rules, context);
    if (!built.ok) { setError(built.error); return; }
    const payload = built.payload;
    const key = JSON.stringify(['intake:update', link.intakeId, link.revision, payload]);
    if (attemptRef.current?.key !== key) {
      attemptRef.current = { key, id: operationId() };
    }
    const controller = new AbortController();
    request.current = controller;
    setSaving(true);
    try {
      const updated = await updateCustomerPortalIntakeLink(
        context.scope,
        { intakeId: link.intakeId, expectedRevision: link.revision, payload },
        attemptRef.current.id,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      attemptRef.current = null;
      uploads.commit(updated.noticeOverride?.images);
      onSaved(updated);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof CustomerPortalConflictError || cause instanceof CustomerPortalLockedError) {
        setConflict(true);
        context.onRefresh();
      }
      setError(errorMessage(cause, '暂时无法更新公开招单母链接，请稍后重试。'));
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={next => { if (!next && !busy) onClose(); }}>
      <DialogContent className="portal-page__dialog-content" size="lg" scene="crisp" closeLabel="关闭公开招单母链接编辑">
        <form className="portal-page__form" onSubmit={submit} noValidate>
          <DialogHeader className="portal-page__dialog-header">
            <DialogTitle>编辑公开招单母链接</DialogTitle>
            <DialogDescription>
              {link.label || `公开招单入口 #${link.tokenHint}`} · 当前已领取 {link.claimCount} 位
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="portal-page__dialog-body">
            {stale && (
              <div className="portal-page__error" role="alert">
                公开招单母链接状态已变化，请核对最新设置。
                {latest && latest.status !== 'revoked' && (
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => (latest.revision !== link.revision ? onReload(latest) : context.onRefresh())}
                  >
                    载入最新设置
                  </Button>
                )}
              </div>
            )}
            <IntakeRuleEditor
              context={context}
              rules={rules}
              setRules={setRules}
              busy={busy || stale}
              uploads={uploads}
              onUploadingChange={setUploading}
              onPresetBusyChange={setPresetBusy}
            />
            {error && <p className="portal-page__error" role="alert">{error}</p>}
          </DialogBody>
          <DialogFooter className="portal-page__dialog-footer">
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>取消</Button>
            <Button type="submit" variant="primary" loading={saving} disabled={busy || stale}>保存修改</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EventSettingsPanel({
  scope,
  eventSettings,
  profiles,
  supportsPortalV050Controls = false,
  supportsStage8fControls,
  supportsStage8mControls,
  supportsPriorityControls,
  supportsProductQuickPresets,
  supportsPublicIntake,
  chatRooms,
  eventPriorityMode,
  eventEndsAt = null,
  onProfileChange,
  onDirtyChange,
  onSaved,
  onRefresh,
}: {
  scope: TaskManagementScope;
  eventSettings: CustomerPortalEventSettings;
  profiles: readonly CustomerPortalProfile[];
  supportsPortalV050Controls?: boolean;
  supportsStage8fControls: boolean;
  supportsStage8mControls: boolean;
  supportsPriorityControls: boolean;
  supportsProductQuickPresets: boolean;
  supportsPublicIntake: boolean;
  chatRooms: RuleContext['chatRooms'];
  eventPriorityMode: EventPriorityMode;
  eventEndsAt?: string | null;
  onProfileChange: ProfileChange;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: (settings: CustomerPortalEventSettings) => void;
  onRefresh: () => void;
}) {
  const id = useId();
  const [baseSettings, setBaseSettings] = useState<CustomerPortalEventSettings>(eventSettings);
  const initialExpiry = expiryDaysToState(eventSettings.defaultExpiryDays);
  const [accessMode, setAccessMode] = useState<CustomerPortalAccessMode>(eventSettings.defaultAccessMode);
  const [expiryChoice, setExpiryChoice] = useState<ExpiryDaysChoice>(initialExpiry.choice);
  const [customDays, setCustomDays] = useState<string>(initialExpiry.customDays);
  const [preservedPresetExpiry, setPreservedPresetExpiry] = useState<EventSettingsPreservedPresetExpiry | null>(null);
  const [pendingExpiryConfirmation, setPendingExpiryConfirmation] = useState<EventSettingsPendingExpiryConfirmation | null>(null);
  const [allowRealtimeImport, setAllowRealtimeImport] = useState<boolean>(eventSettings.allowRealtimeImport);
  const [cutoffLocked, setCutoffLocked] = useState<boolean>(eventSettings.cutoffLocked);
  const [showProductQuickPresets, setShowProductQuickPresets] = useState<boolean>(eventSettings.showProductQuickPresets);
  const [chatGrants, setChatGrants] = useState(() => activeGrants(eventSettings.defaultChatPermissions, chatRooms));
  const defaultChatGrantList = useMemo(() => activeGrants(chatGrants, chatRooms), [chatGrants, chatRooms]);
  const [intakeDefaults, setIntakeDefaults] = useState<CustomerPortalIntakeDefaults>(() =>
    normalizeIntakeDefaults(eventSettings.intakeDefaults),
  );
  const [fieldPolicy, setFieldPolicy] = useState<CustomerPortalFieldPolicy>(() =>
    cloneFieldPolicy(eventSettings.fieldPolicy),
  );
  const [notice, setNotice] = useState<CustomerPortalNoticeInput>(() => toNoticeInput(eventSettings.notice));
  const [sourceProfileId, setSourceProfileId] = useState<string | null>(
    eventSettings.sourceProfileId,
  );
  const [loadedPreset, setLoadedPreset] = useState<CustomerPortalProfile | null>(() =>
    profiles.find(p => p.profileId === eventSettings.sourceProfileId
      && p.accessMode === eventSettings.defaultAccessMode
      && profileExpiryMatchesEventSettings(p, eventSettings.defaultExpiryDays)
      && (!supportsStage8mControls || sameCustomerPortalChatPermissions(p.defaultChatPermissions, eventSettings.defaultChatPermissions))
      && (!supportsPublicIntake || sameCustomerPortalIntakeDefaults(p.intakeDefaults, eventSettings.intakeDefaults))
      && sameCustomerPortalFieldPolicy(p.fieldPolicy, eventSettings.fieldPolicy)
      && sameCustomerPortalNotice(p.notice, eventSettings.notice)
      && (!supportsStage8fControls || (p.allowRealtimeImport === eventSettings.allowRealtimeImport && p.cutoffLocked === eventSettings.cutoffLocked))
      && (!supportsProductQuickPresets || p.showProductQuickPresets === eventSettings.showProductQuickPresets)) ?? null);
  const [sourceProfileName, setSourceProfileName] = useState<string | null>(
    eventSettings.sourceProfileName,
  );
  const [saving, setSaving] = useState(false);
  const uploads = useDraftNoticeImages(scope);
  const [uploading, setUploading] = useState(false);
  const [presetBusy, setPresetBusy] = useState(false);
  const busy = saving || uploading || presetBusy;
  const [error, setError] = useState('');

  const submitting = useRef(false);
  const request = useRef<AbortController>(undefined);
  const attempt = useRef<{ key: string; id: string }>(undefined);
  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;

  const resolvedDays = tryResolveExpiryDays(expiryChoice, customDays);
  const normalizedNotice = useMemo(() => normalizeNoticeInput(notice), [notice]);

  const baseSourceProfileId = baseSettings.sourceProfileId;
  const isDirty = useMemo(() => {
    if (accessMode !== baseSettings.defaultAccessMode) return true;
    if (resolvedDays === 'invalid' || resolvedDays !== baseSettings.defaultExpiryDays) return true;
    if (supportsStage8fControls && allowRealtimeImport !== baseSettings.allowRealtimeImport) return true;
    if (supportsStage8fControls && cutoffLocked !== baseSettings.cutoffLocked) return true;
    if (supportsProductQuickPresets && showProductQuickPresets !== baseSettings.showProductQuickPresets) return true;
    if (!sameCustomerPortalFieldPolicy(fieldPolicy, baseSettings.fieldPolicy)) return true;
    if (!sameCustomerPortalNotice(normalizedNotice, baseSettings.notice)) return true;
    if (supportsStage8mControls && !sameCustomerPortalChatPermissions(defaultChatGrantList, activeGrants(baseSettings.defaultChatPermissions, chatRooms))) return true;
    if (supportsPublicIntake && !sameCustomerPortalIntakeDefaults(intakeDefaults, baseSettings.intakeDefaults)) return true;
    if (sourceProfileId !== baseSourceProfileId) return true;
    return false;
  }, [
    accessMode,
    resolvedDays,
    supportsStage8fControls,
    allowRealtimeImport,
    cutoffLocked,
    supportsProductQuickPresets,
    showProductQuickPresets,
    fieldPolicy,
    normalizedNotice,
    sourceProfileId,
    baseSourceProfileId, defaultChatGrantList, chatRooms, supportsStage8mControls,
    supportsPublicIntake, intakeDefaults,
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
      uploads.retain(settings.notice.images);
      setLoadedPreset(previous =>
        previous && previous.profileId === settings.sourceProfileId
        && profileExpiryMatchesEventSettings(previous, settings.defaultExpiryDays)
          ? previous : null);
      setBaseSettings(settings);
      setChatGrants(activeGrants(settings.defaultChatPermissions, chatRooms));
      setIntakeDefaults(normalizeIntakeDefaults(settings.intakeDefaults));
      setAccessMode(settings.defaultAccessMode);
      setExpiryChoice(expiryState.choice);
      setCustomDays(expiryState.customDays);
      setPreservedPresetExpiry(null);
      setPendingExpiryConfirmation(null);
      setAllowRealtimeImport(settings.allowRealtimeImport);
      setCutoffLocked(settings.cutoffLocked);
      setShowProductQuickPresets(settings.showProductQuickPresets);
      setFieldPolicy(cloneFieldPolicy(settings.fieldPolicy));
      setNotice(toNoticeInput(settings.notice));
      setSourceProfileId(settings.sourceProfileId);
      setSourceProfileName(settings.sourceProfileName);
      setError('');
      attempt.current = undefined;
    },
    [uploads, chatRooms],
  );

  useEffect(() => {
    if (!serverDrifted) return;
    if (!isDirtyRef.current) {
      syncFromSettings(eventSettings);
    }
  }, [serverDrifted, eventSettings, syncFromSettings]);

  const applyProfileToForm = (profile: CustomerPortalProfile) => {
    const safeImages = sanitizeCrossEventNoticeImages(profile.notice.images, profile.sourceEventId, scope.eventId);
    uploads.retain(safeImages);
    setLoadedPreset(profile);
    setAccessMode(profile.accessMode);
    const expiryResolution = resolveEventSettingsProfileExpiry(profile, {
      currentEventId: scope.eventId,
      currentEventEndsAt: eventEndsAt,
    });
    if (expiryResolution.kind === 'direct') {
      setExpiryChoice(expiryResolution.choice);
      setCustomDays(expiryResolution.customDays);
      setPreservedPresetExpiry(null);
      setPendingExpiryConfirmation(null);
    } else {
      setPreservedPresetExpiry(expiryResolution.preservedPresetExpiry);
      setPendingExpiryConfirmation(expiryResolution.confirmation);
    }
    setChatGrants(activeGrants(profile.defaultChatPermissions, chatRooms));
    setIntakeDefaults(normalizeIntakeDefaults(profile.intakeDefaults));
    setAllowRealtimeImport(profile.allowRealtimeImport);
    setCutoffLocked(profile.cutoffLocked);
    setShowProductQuickPresets(profile.showProductQuickPresets);
    setFieldPolicy(cloneFieldPolicy(profile.fieldPolicy));
    setNotice({ ...toNoticeInput(profile.notice), images: safeImages });
    // Event settings may only reference this event's profiles; a cross-event profile is copied by value
    // and must not be submitted as `sourceProfileId` (the save RPC rejects it with 42501).
    const isRemoteEvent = Boolean(profile.sourceEventId
      && profile.sourceEventId.toLowerCase() !== scope.eventId.toLowerCase());
    setSourceProfileId(isRemoteEvent ? null : profile.profileId);
    setSourceProfileName(isRemoteEvent ? null : profile.name);
    setError('');
    attempt.current = undefined;
  };

  useEffect(
    () => () => {
      request.current?.abort();
      onDirtyChangeRef.current(false);
    },
    [],
  );

  const sourceProfileArchived =
    Boolean(sourceProfileId) &&
    !profiles.some(profile => profile.profileId === sourceProfileId);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || submitting.current || serverDrifted) return;
    setError('');

    if (pendingExpiryConfirmation) {
      setError(eventSettingsExpiryConfirmationError(pendingExpiryConfirmation));
      return;
    }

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

    let validatedIntake: CustomerPortalIntakeDefaults | undefined;
    if (supportsPublicIntake) {
      const checked = validateIntakeDefaultsInput(intakeDefaults);
      if (!checked.ok) {
        setError(checked.error);
        return;
      }
      validatedIntake = checked.value;
    }

    const key = JSON.stringify([
      baseSettings.revision,
      defaultChatGrantList,
      accessMode,
      defaultExpiryDays,
      supportsStage8fControls ? allowRealtimeImport : null,
      supportsStage8fControls ? cutoffLocked : null,
      supportsProductQuickPresets ? showProductQuickPresets : null,
      supportsPublicIntake ? validatedIntake : null,
      fieldPolicy,
      normalizedNotice,
      sourceProfileId,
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
    setSaving(true);
    try {
      const saved = await updateCustomerPortalEventSettings(
        scope,
        {
          expectedRevision: baseSettings.revision,
          ...(supportsStage8mControls && { defaultChatPermissions: defaultChatGrantList }),
          defaultAccessMode: accessMode,
          defaultExpiryDays,
          ...(supportsStage8fControls ? { allowRealtimeImport, cutoffLocked } : {}),
          ...(supportsProductQuickPresets ? { showProductQuickPresets } : {}),
          ...(supportsPublicIntake && validatedIntake ? { intakeDefaults: validatedIntake } : {}),
          fieldPolicy: policyForSubmit(fieldPolicy, supportsPriorityControls),
          notice: normalizedNotice,
          sourceProfileId,
        },
        opId,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      attempt.current = undefined;
      uploads.commit(saved.notice.images);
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
      if (!controller.signal.aborted) setSaving(false);
    }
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
            {sourceProfileName && (
              <span className="portal-page__badge" data-tone={sourceProfileArchived ? 'neutral' : 'info'}>
                来源设定档：{sourceProfileName}
                {sourceProfileArchived ? '（已归档）' : ''}
              </span>
            )}
            {sourceProfileId && (
              <Button
                variant="ghost"
                size="sm"
                scene="crisp"
                disabled={busy}
                onClick={() => {
                  setLoadedPreset(null);
                  setPreservedPresetExpiry(null);
                  setPendingExpiryConfirmation(null);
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
            新链接将使用这里的存取模式与有效期。跟随活动默认的字段、告知、即时直通和聊天室授权会随活动规则更新。
            {baseSettings.updatedAt ? ` 最近保存于 ${formatTime(baseSettings.updatedAt)}。` : ''}
          </p>
        </div>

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

      <div className="portal-page__settings-body">
        <PortalPolicyPresetBar scope={scope} profiles={profiles} mode="event" scopeKind="existing_customer"
          selectedId={loadedPreset?.profileId ?? sourceProfileId} loadedPreset={loadedPreset}
          accessMode={accessMode}
          defaultExpiryDays={preservedPresetExpiry ? null : (resolvedDays === 'invalid' ? undefined : resolvedDays)}
          expiryMode={preservedPresetExpiry ? preservedPresetExpiry.mode : (resolvedDays === 'invalid' ? undefined : resolvedDays === null ? 'never' : 'days')}
          expiryExactAt={preservedPresetExpiry ? preservedPresetExpiry.exactAt : null}
          supportsPortalV050Controls={supportsPortalV050Controls}
          defaultChatPermissions={defaultChatGrantList} supportsStage8mControls={supportsStage8mControls}
          policy={policyForSubmit(fieldPolicy, supportsPriorityControls)} notice={normalizedNotice}
          allowRealtimeImport={allowRealtimeImport} cutoffLocked={cutoffLocked}
          supportsStage8fControls={supportsStage8fControls}
          showProductQuickPresets={showProductQuickPresets}
          supportsProductQuickPresets={supportsProductQuickPresets}
          intakeDefaults={intakeDefaults} supportsPublicIntake={supportsPublicIntake}
          disabled={busy || (!preservedPresetExpiry && resolvedDays === 'invalid')} onChange={onProfileChange}
          onRefresh={onRefresh} onBusyChange={setPresetBusy}
          onSelect={profile => {
            if (profile) applyProfileToForm(profile);
            else {
              setLoadedPreset(null);
              setPreservedPresetExpiry(null);
              setPendingExpiryConfirmation(null);
              setSourceProfileId(null);
              setSourceProfileName(null);
            }
          }}
          onTrack={profile => {
            uploads.commit(profile?.notice.images);
            setLoadedPreset(profile);
            if (!profile) {
              setPreservedPresetExpiry(null);
              setPendingExpiryConfirmation(null);
            }
            setSourceProfileId(profile?.profileId ?? null);
            setSourceProfileName(profile?.name ?? null);
          }} />
        <div className="portal-page__settings-groups">
          <section className="portal-page__flat-section">
            <div className="portal-page__flat-section-head"><h3>{groupTitles.access}</h3></div>
            <div className="portal-page__access-fields">
              <AccessControl
                value={accessMode}
                onChange={setAccessMode}
                idPrefix={`${id}-event`}
                label="默认客户权限"
                disabled={busy}
              />
              <DefaultExpiryDaysControl
                value={expiryChoice}
                onChange={next => {
                  setExpiryChoice(next);
                  setPendingExpiryConfirmation(null);
                  setPreservedPresetExpiry(null);
                  setError('');
                }}
                customDays={customDays}
                onCustomDaysChange={next => {
                  setCustomDays(next);
                  setPendingExpiryConfirmation(null);
                  setPreservedPresetExpiry(null);
                  setError('');
                }}
                idPrefix={`${id}-event`}
                disabled={busy}
              />
            </div>
            {pendingExpiryConfirmation && (
              <div className="portal-page__error portal-page__error-row" role="alert">
                <span>
                  所选设定档「{pendingExpiryConfirmation.profileName}」的有效期为
                  {pendingExpiryConfirmation.mode === 'exact_datetime'
                    ? (pendingExpiryConfirmation.targetAt
                      ? `「指定具体日期时间（${formatTime(pendingExpiryConfirmation.targetAt)}${pendingExpiryConfirmation.adaptedToEventEnd ? '，已适配为本活动结束时间' : ''}）」`
                      : '「指定具体日期时间」')
                    : (pendingExpiryConfirmation.targetAt
                      ? `「直到活动结束（${formatTime(pendingExpiryConfirmation.targetAt)}）」`
                      : '「直到活动结束」')}
                  ，但活动默认规则仅支持按相对天数或不设期限保存。为避免新链接失去截止时间，未改为「不设期限」；请确认或调整上方「默认有效期」后再保存。
                </span>
                <div className="portal-page__banner-actions">
                  {pendingExpiryConfirmation.suggestedDays !== null && (
                    <Button
                      variant="secondary"
                      size="sm"
                      scene="crisp"
                      disabled={busy}
                      onClick={() => {
                        const next = expiryDaysToState(pendingExpiryConfirmation.suggestedDays);
                        setExpiryChoice(next.choice);
                        setCustomDays(next.customDays);
                        setPendingExpiryConfirmation(null);
                        setPreservedPresetExpiry(null);
                        setError('');
                      }}
                    >
                      按约 {pendingExpiryConfirmation.suggestedDays} 天填入
                    </Button>
                  )}
                  {resolvedDays !== 'invalid' && (
                    <Button
                      variant="ghost"
                      size="sm"
                      scene="crisp"
                      disabled={busy}
                      onClick={() => {
                        setPendingExpiryConfirmation(null);
                        setError('');
                      }}
                    >
                      维持当前默认（{daysSummary(resolvedDays)}）
                    </Button>
                  )}
                </div>
              </div>
            )}
          </section>
          <section className="portal-page__flat-section">
            <div className="portal-page__flat-section-head"><h3>{groupTitles.realtime}</h3></div>
            {supportsStage8fControls ? (
              <div className="portal-page__inline-switches" role="group" aria-label="即时直通与截单控制">
                <label
                  className="portal-page__policy-row portal-page__policy-row--switch"
                  htmlFor={`${id}-allow-realtime-import`}
                  data-checked={allowRealtimeImport || undefined}
                >
                  <span className="portal-page__policy-row-text">
                    <strong>活动进行中允许即时直通</strong>
                    <small>开启后，活动进行中客户修改未购买／未结算需求将即时同步至跑摊现场；关闭后进入活动期自动锁单防呆。</small>
                  </span>
                  <span className="portal-page__toggle">
                    <input
                      id={`${id}-allow-realtime-import`}
                      type="checkbox"
                      disabled={busy}
                      checked={allowRealtimeImport}
                      onChange={event => setAllowRealtimeImport(event.currentTarget.checked)}
                    />
                    <span className="portal-page__toggle-track" aria-hidden="true" />
                  </span>
                </label>

                <label
                  className="portal-page__policy-row portal-page__policy-row--switch"
                  htmlFor={`${id}-cutoff-locked`}
                  data-checked={cutoffLocked || undefined}
                >
                  <span className="portal-page__policy-row-text">
                    <strong>整场截单锁定</strong>
                    <small>开启后，本活动全部客户分享链接将暂时锁定禁止修改需求（不影响只读查看与聊天授权）。</small>
                  </span>
                  <span className="portal-page__toggle">
                    <input
                      id={`${id}-cutoff-locked`}
                      type="checkbox"
                      disabled={busy}
                      checked={cutoffLocked}
                      onChange={event => setCutoffLocked(event.currentTarget.checked)}
                    />
                    <span className="portal-page__toggle-track" aria-hidden="true" />
                  </span>
                </label>
              </div>
            ) : <small>当前服务版本尚未开放即时直通与截单设置。</small>}
          </section>
          <section className="portal-page__flat-section">
            <div className="portal-page__flat-section-head"><h3>{groupTitles.fields}</h3></div>
            <FieldPolicyEditor
              value={fieldPolicy}
              onChange={setFieldPolicy}
              showProductQuickPresets={showProductQuickPresets}
              onShowProductQuickPresetsChange={setShowProductQuickPresets}
              showProductQuickPresetsDisabled={!supportsProductQuickPresets}
              accessMode={accessMode}
              idPrefix={`${id}-event-policy`}
              disabled={busy}
              eventPriorityMode={eventPriorityMode}
              supportsPriorityControls={supportsPriorityControls}
            />
          </section>
          <div className="portal-page__settings-secondary">
            <section className="portal-page__flat-section">
              <div className="portal-page__flat-section-head"><h3>{groupTitles.notice}</h3></div>
              <NoticeEditor scope={scope} uploads={uploads} onUploadingChange={setUploading}
                value={notice}
                onChange={setNotice}
                version={baseSettings.notice.version}
                idPrefix={`${id}-event-notice`}
                disabled={busy}
              />
            </section>
            <section className="portal-page__flat-section">
              <div className="portal-page__flat-section-head"><h3>{groupTitles.chat}</h3></div>
              {!supportsStage8mControls && <small>当前版本仅支持在单条链接中调整聊天室授权。</small>}
              <ChatRoomEditor chatRooms={chatRooms} grants={defaultChatGrantList} onChange={setChatGrants}
                disabled={busy || !supportsStage8mControls} />
            </section>
          </div>
          {supportsPublicIntake && (
            <section className="portal-page__flat-section">
              <div className="portal-page__flat-section-head"><h3>公开招单默认配置（人数上限与 Passcode）</h3></div>
              <IntakeDefaultsEditor
                value={intakeDefaults}
                onChange={setIntakeDefaults}
                disabled={busy}
                compact
              />
            </section>
          )}
        </div>
      </div>

      {error && (
        <p className="portal-page__error" role="alert">
          {error}
        </p>
      )}

      <div className="portal-page__settings-footer">
        <div className="portal-page__settings-status" role="status">
          {isDirty ? (
            <span className="portal-page__dirty-dot">有尚未保存的更改</span>
          ) : (
            <span className="portal-page__hint">
              {baseSettings.configured ? '已与服务端配置同步' : '当前为系统默认配置，可保存为本活动规则'}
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
          <Button
            type="submit"
            variant="primary"
            size="sm"
            scene="crisp"
            loading={saving}
            disabled={busy || serverDrifted || resolvedDays === 'invalid' || Boolean(pendingExpiryConfirmation) || (!isDirty && baseSettings.configured)}
          >
            <Save size={14} aria-hidden="true" />
            保存活动默认规则
          </Button>
        </div>
      </div>
    </form>
  );
}

export default function CustomerPortalLinksPage({
  scope,
  eventName,
  eventStatus,
  eventPriorityMode = 'three_tier',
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
  const [generateInitialSource, setGenerateInitialSource] = useState<'existing' | 'new' | 'intake' | undefined>();
  const [preselectCustomerId, setPreselectCustomerId] = useState<string>();
  const [renaming, setRenaming] = useState<CustomerPortalCustomerRow | null>(null);
  const [confirm, setConfirm] = useState<ConfirmTarget | null>(null);
  const [editing, setEditing] = useState<CustomerPortalLinkSummary | null>(null);
  const [editingIntake, setEditingIntake] = useState<CustomerPortalTypedIntakeLinkSummary | null>(null);
  const [banner, setBanner] = useState<FeedbackBanner | null>(null);
  const [conflictNotice, setConflictNotice] = useState('');

  // Stage 8E-3 settings & profiles UI state
  const [settingsDirty, setSettingsDirty] = useState(false);
  const listRequest = useRef<AbortController>(undefined);
  const mutation = useRef<AbortController>(undefined);
  const copyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const codeRefs = useRef<Map<string, HTMLElement>>(new Map());
  const bannerCodeRef = useRef<HTMLElement>(null);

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
      if (copyTimer.current) clearTimeout(copyTimer.current);
    };
  }, [refresh]);

  useEffect(() => {
    const onFocus = () => {
      if (
        document.visibilityState === 'visible' &&
        !generateOpen &&
        !renaming &&
        !confirm &&
        !editing &&
        !editingIntake &&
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
  }, [refresh, generateOpen, renaming, confirm, editing, editingIntake, settingsDirty]);

  const eventSettings = data?.eventSettings ?? DEFAULT_EVENT_SETTINGS;
  const profiles = data?.profiles ?? [];
  const supportsStage8fControls = Boolean(data?.supportsStage8fControls);
  const supportsStage8mControls = Boolean(data?.supportsStage8mControls);
  const supportsPriorityControls = Boolean(data?.supportsPriorityControls);
  const effectiveEventPriorityMode: EventPriorityMode = data?.eventPriorityMode ?? eventPriorityMode;

  const onProfileChange: ProfileChange = (id, saved) => {
    listRequest.current?.abort();
    setLoading(false);
    setData(previous => {
      if (!previous) return previous;
      const order = (a: CustomerPortalProfile, b: CustomerPortalProfile) => Number(b.isDefault) - Number(a.isDefault)
        || b.updatedAt.localeCompare(a.updatedAt) || a.profileId.localeCompare(b.profileId);
      const savedWithSource = saved ? { ...saved, sourceEventId: saved.sourceEventId ?? scope.eventId } : null;
      const next = previous.profiles.filter(profile => profile.profileId !== id);
      if (savedWithSource) next.push(savedWithSource);
      next.sort(order);
      if (!previous.teamProfiles) return { ...previous, profiles: next };
      const nextTeam = previous.teamProfiles.filter(profile => profile.profileId !== id);
      if (savedWithSource) nextTeam.push(savedWithSource);
      nextTeam.sort(order);
      return { ...previous, profiles: next, teamProfiles: nextTeam };
    });
  };

  // Defensively exclude field temporary additions from normal customer rows & GenerateDialog
  const eligibleCustomers = useMemo<CustomerPortalCustomerRow[]>(
    () => (data?.customers ?? []).filter(customer => customer.sourceSystem !== FIELD_TEMPORARY_SOURCE),
    [data],
  );

  const eventCustomerIds = useMemo(() => new Set([
    ...eligibleCustomers.filter(customer => customer.taskCount > 0).map(customer => customer.customerId),
    ...(data?.links ?? []).map(link => link.customerId),
  ]), [data, eligibleCustomers]);
  const renameCandidates = useMemo(() => [...new Set(eligibleCustomers
    .filter(customer => customer.customerId !== renaming?.customerId && eventCustomerIds.has(customer.customerId))
    .map(customer => normalizeCustomerName(customer.customerName)).filter(Boolean))], [eligibleCustomers, eventCustomerIds, renaming]);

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

  async function handleCopyUrl(copyId: string, linkId: string | null, url: string | null) {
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
    if (!linkId) {
      window.requestAnimationFrame(() => {
        const codeEl = bannerCodeRef.current;
        if (!codeEl) return;
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(codeEl);
        selection?.removeAllRanges();
        selection?.addRange(range);
      });
      return;
    }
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

  function openGenerateDialog(customerId?: string, initialSource?: 'existing' | 'new' | 'intake') {
    setConflictNotice('');
    setPreselectCustomerId(customerId);
    setGenerateInitialSource(initialSource);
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
        ? `已为「${displayCustomerName(link.customerName)}」重新生成分享链接，旧链接已立即失效。`
        : `已为「${displayCustomerName(link.customerName)}」生成分享链接，可随时在下方查看或一键复制。`,
      linkId: link.linkId,
      customerName: displayCustomerName(link.customerName),
    });
    void refresh();
  }

  const eventStartsAt: string | null = data?.eventStartsAt ?? null;
  const eventEndsAt: string | null = data?.eventEndsAt ?? null;
  const eventDays: readonly string[] = data?.eventDays ?? [];
  const eventStartDate: string | null = eventDays.length > 0 ? eventDays[0] : eventStartsAt;
  const eventEndDate: string | null = eventDays.length > 0 ? eventDays[eventDays.length - 1] : eventEndsAt;
  const supportsPortalV050Controls = Boolean(data?.supportsPortalV050Controls);
  const teamProfiles: readonly CustomerPortalProfile[] = data?.teamProfiles?.length ? data.teamProfiles : profiles;
  const supportsIntakeUntilEventEnd = Boolean(data?.supportsIntakeUntilEventEnd);
  const supportsPublicIntake = Boolean(data?.supportsPublicIntake);
  const supportsProductQuickPresets = Boolean(data?.supportsProductQuickPresets);
  const eventClosedForIntake = resolvedEventStatus === 'closed' || resolvedEventStatus === 'archived';

  const editorContext: LinkEditorProps = { scope: stableScope, eventSettings, profiles, teamProfiles, chatRooms: data?.chatRooms ?? [],
    supportsStage8fControls, supportsStage8mControls, supportsPriorityControls, supportsProductQuickPresets, eventPriorityMode: effectiveEventPriorityMode,
    supportsPublicIntake, eventStartsAt, eventEndsAt, eventDays, eventStartDate, eventEndDate, supportsPortalV050Controls,
    supportsIntakeUntilEventEnd, eventClosed: eventClosedForIntake,
    onProfileChange, onRefresh: () => void refresh() };

  function openSettings(link: CustomerPortalLinkSummary) {
    setConflictNotice('');
    setEditing(link);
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
            message: `「${displayCustomerName(target.link.customerName)}」的重新生成操作此前已完成，已刷新最新列表。`,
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
        message: `已撤销「${displayCustomerName(target.link.customerName)}」的分享链接。`,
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
            为客户生成免登录专属链接，管理需求编辑、首次告知和现场聊天室授权。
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
            onClick={() => openGenerateDialog(undefined, tab === 'intake' && supportsPublicIntake ? 'intake' : undefined)}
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
          <div className="portal-page__banner-main">
            <span className="portal-page__banner-text">{banner.message}</span>
            {banner.copyUrl && banner.copyKey && copyFailedKey === banner.copyKey && (
              <div className="portal-page__banner-fallback">
                <code ref={bannerCodeRef} className="portal-page__url-code ui-mono" tabIndex={0}>
                  {banner.copyUrl}
                </code>
                <small className="portal-page__hint">
                  当前浏览器限制自动复制，已为你选中完整链接，请按复制快捷键手动复制。
                </small>
              </div>
            )}
          </div>
          <div className="portal-page__banner-actions">
            {banner.copyUrl && banner.copyKey ? (
              <Button
                variant="secondary"
                size="sm"
                scene="crisp"
                className={copiedKey === banner.copyKey ? 'portal-page__copy-btn--ok' : undefined}
                onClick={() => void handleCopyUrl(banner.copyKey!, banner.linkId ?? null, banner.copyUrl!)}
              >
                {copiedKey === banner.copyKey ? (
                  <Check size={14} aria-hidden="true" />
                ) : (
                  <Copy size={14} aria-hidden="true" />
                )}
                {copiedKey === banner.copyKey ? '已复制' : (banner.copyLabel ?? '复制链接')}
              </Button>
            ) : banner.linkId && bannerFullUrl && (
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
            {data?.supportsPublicIntake && (
              <TabsTrigger value="intake">
                公开招单母链接
                <span className="portal-page__tab-badge ui-num">
                  {(data.intakeLinks ?? []).filter(l => l.status !== 'revoked').length}
                </span>
                {(data.intakeLinks ?? []).some(l => l.status === 'full' || l.status === 'visit_limit_reached') && (
                  <span className="portal-page__tab-dot" aria-label="有母链接达到上限" />
                )}
              </TabsTrigger>
            )}
            <TabsTrigger value="history">
              访问与变更记录
              {Boolean(data?.recentEvents.length) && (
                <span className="portal-page__tab-badge ui-num">{data!.recentEvents.length}</span>
              )}
            </TabsTrigger>
            <TabsTrigger value="settings">
              本活动默认规则
              {settingsDirty && <span className="portal-page__tab-dot" aria-label="有未保存更改" />}
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="list" className="portal-page__tab-panel">
          {data && <div className="portal-page__event-preset-ribbon" data-tone={eventSettings.configured && !settingsDirty ? 'synced' : 'dirty'}>
            <strong className="portal-page__event-preset-ribbon-title">本活动默认</strong>
            <span className="portal-page__event-preset-ribbon-summary">{[
              accessSummary(eventSettings.defaultAccessMode), daysSummary(eventSettings.defaultExpiryDays),
              supportsStage8fControls && realtimeSummary(eventSettings.allowRealtimeImport, eventSettings.cutoffLocked),
              summarizePortalFieldPolicy(eventSettings.fieldPolicy, effectiveEventPriorityMode, { showProductQuickPresets: eventSettings.showProductQuickPresets }), eventSettings.notice.enabled ? '首次告知已开启' : '无告知',
            ].filter(Boolean).join(' · ')}</span>
            {data.chatRooms.length > 0 && <span className="portal-page__event-preset-ribbon-chat">聊天：{summarizePortalChatPermissions(eventSettings.defaultChatPermissions, data.chatRooms)}</span>}
            <button type="button" className="portal-page__event-preset-ribbon-jump" onClick={() => setTab('settings')}>编辑默认规则 →</button>
          </div>}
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
                                <strong>{displayCustomerName(link.customerName)}</strong>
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
                                <strong>{displayCustomerName(customer.customerName)}</strong>
                                <span className="portal-page__badge" data-tone="neutral">
                                  未生成
                                </span>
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
                              {eventCustomerIds.has(customer.customerId) && <Menu>
                                <MenuTrigger className="portal-page__menu-trigger" aria-label="更多客户操作"><MoreHorizontal size={16} /></MenuTrigger>
                                <MenuContent scene="crisp" align="end"><MenuItem onClick={() => setRenaming(customer)}>改名 / 合并客户</MenuItem></MenuContent>
                              </Menu>}
                            </div>
                          </div>
                        </li>
                      );
                    }

                    const { customer, link } = row;
                    const isHighlighted = highlightedLinkId === link.linkId;
                    const isExpired = link.status === 'expired';
                    const expiringSoon = link.status === 'active' && isExpiringWithinDays(link.expiresAt);

                    const rowCopyKey = `row:${link.linkId}`;
                    const isCopied = copiedKey === rowCopyKey;
                    const rowActions = <div className="portal-page__item-actions">
                      <Button variant="secondary" size="sm" onClick={() => openSettings(link)}>
                        <SlidersHorizontal size={14} />调整设置
                      </Button>
                      {row.variant === 'legacy'
                        ? <Button variant="tonal" size="sm" onClick={() => setConfirm({ kind: 'rotate', link })}><RotateCw size={14} />重新生成</Button>
                        : <Button variant="tonal" size="sm" disabled={!row.fullUrl}
                            onClick={() => void handleCopyUrl(rowCopyKey, link.linkId, row.fullUrl)}>
                            {isCopied ? <Check size={14} /> : <Copy size={14} />}{isCopied ? '已复制' : '复制链接'}
                          </Button>}
                      <Menu>
                        <MenuTrigger className="portal-page__menu-trigger" aria-label={'更多操作：' + customer.customerName}><MoreHorizontal size={16} /></MenuTrigger>
                        <MenuContent scene="crisp" align="end">
                          {row.variant === 'hasToken' && row.fullUrl && <MenuItem onClick={() => window.open(row.fullUrl!, '_blank', 'noopener,noreferrer')}>
                            <ExternalLink size={14} />打开客户视角预览</MenuItem>}
                          <MenuItem onClick={() => setRenaming(customer)}><Tag size={14} />改名 / 合并客户</MenuItem>
                          <MenuSeparator />
                          <MenuItem onClick={() => setConfirm({ kind: 'rotate', link })}>重新生成链接</MenuItem>
                          <MenuItem tone="danger" onClick={() => setConfirm({ kind: 'revoke', link })}>撤销链接</MenuItem>
                        </MenuContent>
                      </Menu>
                    </div>;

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
                                <strong>{displayCustomerName(customer.customerName)}</strong>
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
                                <LinkOverrideBadges link={link} chatRooms={data.chatRooms} supportsStage8fControls={supportsStage8fControls} eventPriorityMode={effectiveEventPriorityMode} />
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

                            {rowActions}
                          </div>

                          <div className="portal-page__legacy-strip">
                            <div className="portal-page__legacy-text">
                              <code className="portal-page__tail-pill ui-mono">#portal=····{link.tokenHint}</code>
                              <span>旧版链接未保存密文，重新生成一次后即可随时查看与复制完整网址。</span>
                            </div>

                          </div>
                        </li>
                      );
                    }

                    // Variant 1: `hasToken` — Anytime View & 1-Click Copy!
                    const isExpanded = expandedLinkIds.has(link.linkId);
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
                              <strong>{displayCustomerName(customer.customerName)}</strong>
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
                              <LinkOverrideBadges link={link} chatRooms={data.chatRooms} supportsStage8fControls={supportsStage8fControls} eventPriorityMode={effectiveEventPriorityMode} />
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

                          {rowActions}
                        </div>

                        <div className="portal-page__url-bar" data-expanded={isExpanded || undefined}>
                          <code
                            ref={el => {
                              if (el) codeRefs.current.set(link.linkId, el);
                              else codeRefs.current.delete(link.linkId);
                            }}
                            className="portal-page__url-code ui-mono"
                            tabIndex={isExpanded ? 0 : undefined}
                            aria-label={`${displayCustomerName(customer.customerName)} 的分享链接`}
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
                      <strong>{displayCustomerName(link.customerName)}</strong>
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

        {data?.supportsPublicIntake && (
          <TabsContent value="intake" className="portal-page__tab-panel">
            <CustomerPortalIntakeManager
              scope={stableScope}
              eventPriorityMode={effectiveEventPriorityMode}
              eventStatus={data.eventStatus}
              eventEndsAt={eventEndsAt}
              chatRooms={data.chatRooms}
              intakeLinks={data.intakeLinks ?? []}
              onCreateIntake={() => openGenerateDialog(undefined, 'intake')}
              onEditIntake={link => { setConflictNotice(''); setEditingIntake(link); }}
              onChanged={noticeBanner => {
                if (noticeBanner) {
                  setBanner({
                    tone: noticeBanner.tone === 'warn' ? 'info' : 'ok',
                    message: noticeBanner.text,
                  });
                }
                void refresh();
              }}
            />
          </TabsContent>
        )}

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
                      <span className="portal-page__history-customer">{displayCustomerName(event.customerName)}</span>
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
            <div className="portal-page__settings-stack">
              <EventSettingsPanel
                scope={stableScope}
                eventSettings={eventSettings}
                profiles={teamProfiles}
                supportsPortalV050Controls={supportsPortalV050Controls}
                supportsStage8fControls={supportsStage8fControls} supportsStage8mControls={supportsStage8mControls}
                supportsPriorityControls={supportsPriorityControls}
                supportsProductQuickPresets={supportsProductQuickPresets}
                supportsPublicIntake={Boolean(data.supportsPublicIntake)}
                chatRooms={data.chatRooms}
                eventPriorityMode={effectiveEventPriorityMode}
                eventEndsAt={data.eventEndsAt ?? null}
                onProfileChange={onProfileChange}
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
              />
            </div>
          )}
        </TabsContent>
      </Tabs>

      {/* Dialogs */}
      {renaming && <RenameCustomerDialog key={`${teamId}/${eventId}/${renaming.customerId}`} scope={stableScope}
        customer={renaming} candidates={renameCandidates} onClose={() => setRenaming(null)} onSaved={result => {
          setRenaming(null);
          setConflictNotice('');
          setBanner({ tone: 'ok', message: result.mode === 'merge'
            ? `已合并到「${result.targetName}」，更新了 ${result.changedTaskCount} 项任务。`
            : `已改名为「${result.targetName}」，更新了 ${result.changedTaskCount} 项任务。` });
          void refresh();
        }} />}
      {generateOpen && data && <GenerateDialog context={editorContext} entries={normalEntries} issuedTokens={issuedTokensByLinkId}
        preselectCustomerId={preselectCustomerId}
        initialSource={generateInitialSource}
        onClose={() => { setGenerateOpen(false); setGenerateInitialSource(undefined); }}
        onCopied={link => {
          setGenerateOpen(false);
          setGenerateInitialSource(undefined);
          setBanner({ tone: 'ok', linkId: link.linkId, message: '已复制「' + link.customerName + '」的现有链接。' });
          void refresh();
        }}
        onCreated={(token, link, oldId, partial) => {
          setGenerateOpen(false);
          setGenerateInitialSource(undefined);
          recordIssuedLink(token, link, Boolean(oldId), oldId);
          if (partial) setBanner({ tone: 'info', linkId: link.linkId, message: partial });
        }}
        onDuplicateWithoutToken={() => {
          setGenerateOpen(false);
          setGenerateInitialSource(undefined);
          setPreselectCustomerId(undefined);
          setBanner({
            tone: 'info',
            message: '此生成操作此前已完成，已为你刷新最新链接列表。',
          });
          void refresh();
        }}
        onIntakeCreated={(intakeLink, token) => {
          setGenerateOpen(false);
          setGenerateInitialSource(undefined);
          setPreselectCustomerId(undefined);
          setTab('intake');
          let copyUrl: string | undefined;
          try {
            copyUrl = buildCustomerPortalIntakeUrl(window.location.origin, window.location.pathname, token);
          } catch {
            copyUrl = undefined;
          }
          setBanner({
            tone: 'ok',
            message: `已生成公开招单母链接「${intakeLink.label || '公开招单入口 #' + intakeLink.tokenHint}」，可直接群发招单。`,
            copyUrl,
            copyKey: 'banner:intake:' + intakeLink.intakeId,
            copyLabel: '复制母链接',
          });
          void refresh();
        }}
      />}

      <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} onConfirm={runConfirm} />

      {editing && data && <SettingsDialog key={editing.linkId + '/' + editing.revision} context={editorContext}
        link={editing} latest={data.links.find(item => item.linkId === editing.linkId)}
        onClose={() => setEditing(null)} onReload={setEditing}
        onSaved={(updated, partial) => {
          const maybeToken = readPortalLinkToken(updated);
          if (maybeToken) {
            setIssuedTokensByLinkId(previous => ({ ...previous, [updated.linkId]: maybeToken }));
          }
          setEditing(null);
          setConflictNotice('');
          setBanner({
            tone: 'ok',
            message: partial ?? `已更新「${displayCustomerName(updated.customerName)}」的分享链接设置。`,
            linkId: updated.linkId,
            customerName: displayCustomerName(updated.customerName),
          });
          void refresh();
        }}
      />}

      {editingIntake && data && (
        <EditIntakeDialog
          key={editingIntake.intakeId + '/' + editingIntake.revision}
          context={editorContext}
          link={editingIntake}
          latest={(data.intakeLinks ?? []).find(item => item.intakeId === editingIntake.intakeId)}
          onClose={() => setEditingIntake(null)}
          onReload={setEditingIntake}
          onSaved={updated => {
            setEditingIntake(null);
            setConflictNotice('');
            setBanner({
              tone: 'ok',
              message: `已更新公开招单母链接「${updated.label || '公开招单入口 #' + updated.tokenHint}」的设置。`,
            });
            void refresh();
          }}
        />
      )}

    </section>
  );
}
