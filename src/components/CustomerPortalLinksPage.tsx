import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FilterX,
  Link2,
  ListTodo,
  MoreHorizontal,
  Plus,
  ReceiptText,
  RotateCw,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import {
  buildCustomerPortalUrl,
  createCustomerPortalLink,
  CustomerPortalAccessError,
  CustomerPortalConflictError,
  CustomerPortalLockedError,
  loadCustomerPortalLinks,
  portalEventKindLabel,
  revokeCustomerPortalLink,
  updateCustomerPortalLink,
  type CustomerPortalAccessMode,
  type CustomerPortalAuditEvent,
  type CustomerPortalCustomerRow,
  type CustomerPortalLinkSummary,
  type CustomerPortalLinksResponse,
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

type PageTab = 'list' | 'history';
type StatusFilter = 'all' | 'active' | 'none' | 'expired' | 'legacy' | 'orphan';
type Expiry = '7d' | '30d' | 'none' | 'custom';
type EditExpiry = 'keep' | Expiry;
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
  editable: '客户可新增需求，并修改或撤回尚未执行的需求；社团名与摊位资料仍由团队维护。',
};

const expiryLabels: Record<Expiry, string> = {
  '7d': '7 天',
  '30d': '30 天',
  none: '不设期限',
  custom: '自定义',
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

function AccessControl({
  value,
  onChange,
  idPrefix,
}: {
  value: CustomerPortalAccessMode;
  onChange: (value: CustomerPortalAccessMode) => void;
  idPrefix: string;
}) {
  return (
    <div className="portal-page__field">
      <span id={`${idPrefix}-access`}>客户权限</span>
      <SegmentedControl<CustomerPortalAccessMode>
        aria-labelledby={`${idPrefix}-access`}
        size="sm"
        scene="crisp"
        fullWidth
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

/* --------------------------------------------------------------------------
   Generate Share Link Dialog (Crisp Modal)
   -------------------------------------------------------------------------- */
function GenerateDialog({
  open,
  onClose,
  scope,
  entries,
  preselectCustomerId,
  onCreated,
  onDuplicateWithoutToken,
  onRefresh,
}: {
  open: boolean;
  onClose: () => void;
  scope: TaskManagementScope;
  entries: readonly NormalCustomerEntry[];
  preselectCustomerId?: string;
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
  const [accessMode, setAccessMode] = useState<CustomerPortalAccessMode>('read_only');
  const [expiry, setExpiry] = useState<Expiry>('30d');
  const [custom, setCustom] = useState(() => localInputValue(new Date(Date.now() + 14 * DAY_MS)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const request = useRef<AbortController>(undefined);
  const attempt = useRef<{ key: string; id: string; expiresAt: string | null }>(undefined);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    attempt.current = undefined;
    setError('');
    setPickerQuery('');
    setNewName('');
    setAccessMode('read_only');
    setExpiry('30d');
    setCustom(localInputValue(new Date(Date.now() + 14 * DAY_MS)));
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
    const key = JSON.stringify([
      source,
      source === 'existing' ? customerId : name,
      accessMode,
      expiry,
      expiry === 'custom' ? custom : '',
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
      <DialogContent size="md" scene="crisp" closeLabel="关闭新增分享链接">
        <form className="portal-page__form" onSubmit={submit} noValidate>
          <DialogHeader>
            <DialogTitle>新增客户分享链接</DialogTitle>
            <DialogDescription>
              生成后可在列表中随时查看完整网址、一键复制或调整编辑权限。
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
   Adjust Access Mode & Expiry Dialog
   -------------------------------------------------------------------------- */
function SettingsDialog({
  link,
  scope,
  onClose,
  onSaved,
  onRefresh,
}: {
  link: CustomerPortalLinkSummary | null;
  scope: TaskManagementScope;
  onClose: () => void;
  onSaved: (link: CustomerPortalLinkSummary) => void;
  onRefresh: () => void;
}) {
  const id = useId();
  const keepable = !link?.expiresAt || isFuture(link.expiresAt);
  const [accessMode, setAccessMode] = useState<CustomerPortalAccessMode>(link?.accessMode ?? 'read_only');
  const [expiry, setExpiry] = useState<EditExpiry>(keepable ? 'keep' : '30d');
  const [custom, setCustom] = useState(() => localInputValue(new Date(Date.now() + 14 * DAY_MS)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const request = useRef<AbortController>(undefined);
  const attempt = useRef<{ key: string; id: string; expiresAt: string | null }>(undefined);

  useEffect(() => {
    attempt.current = undefined;
    setAccessMode(link?.accessMode ?? 'read_only');
    setExpiry(!link?.expiresAt || isFuture(link.expiresAt) ? 'keep' : '30d');
    setError('');
  }, [link]);

  useEffect(() => () => request.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!link || busy || submitting.current) return;
    setError('');
    const key = JSON.stringify([link.linkId, link.revision, accessMode, expiry, expiry === 'custom' ? custom : '']);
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
      if (accessMode === link.accessMode && expiresAt === link.expiresAt) {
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
      <DialogContent size="md" scene="crisp" closeLabel="关闭链接设置">
        <form onSubmit={submit} className="portal-page__form" noValidate>
          <DialogHeader>
            <DialogTitle>调整权限与有效期</DialogTitle>
            <DialogDescription>
              {link ? (
                <>
                  {link.customerName} · 链接末 4 位 <span className="ui-mono">{link.tokenHint}</span>。调整权限与到期时间不会改变链接网址本身。
                </>
              ) : null}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="portal-page__dialog-body">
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

  const listRequest = useRef<AbortController>(undefined);
  const mutation = useRef<AbortController>(undefined);
  const copyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const codeRefs = useRef<Map<string, HTMLElement>>(new Map());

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
      if (document.visibilityState === 'visible' && !generateOpen && !confirm && !editing) {
        void refresh();
      }
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onFocus);
    };
  }, [refresh, generateOpen, confirm, editing]);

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
            为每位客户生成免登录专属链接，随时查看完整网址、一键复制或调整编辑权限。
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
            disabled={!data && loading}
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

      {/* C. Sub-Navigation Tabs + Toolbar + Lists */}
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

                  {hasActiveFilters && (
                    <Button
                      variant="ghost"
                      size="sm"
                      scene="crisp"
                      onClick={() => {
                        setSearchQuery('');
                        setStatusFilter('all');
                      }}
                    >
                      <FilterX size={13} aria-hidden="true" />
                      重置筛选
                    </Button>
                  )}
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
                                    调整权限与有效期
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
                                  调整权限与有效期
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
            message: `已更新「${updated.customerName}」的权限与有效期设置。`,
            linkId: updated.linkId,
            customerName: updated.customerName,
          });
          void refresh();
        }}
      />
    </section>
  );
}
