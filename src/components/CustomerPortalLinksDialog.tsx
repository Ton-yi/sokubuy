import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, Check, Copy, KeyRound, Link2, MoreHorizontal, Plus, RotateCw } from 'lucide-react';
import {
  buildCustomerPortalUrl, createCustomerPortalLink, CustomerPortalAccessError, CustomerPortalConflictError,
  CustomerPortalLockedError, loadCustomerPortalLinks, portalEventKindLabel, revokeCustomerPortalLink,
  updateCustomerPortalLink,
  type CustomerPortalAccessMode, type CustomerPortalAuditEvent, type CustomerPortalCustomerRow,
  type CustomerPortalLinkSummary, type CustomerPortalLinksResponse,
} from '../lib/customer-portal.ts';
import { operationId } from '../lib/id.ts';
import type { TaskManagementScope } from '../lib/task-management.ts';
import {
  Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger, SegmentedControl, SegmentedControlItem,
  Tabs, TabsContent, TabsList, TabsTrigger,
} from '../ui/index.ts';
import './customer-portal-links.css';

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scope: TaskManagementScope;
  eventName: string;
};
type Tab = 'list' | 'generate' | 'history';
type Expiry = '7d' | '30d' | 'none' | 'custom';
type EditExpiry = 'keep' | Expiry;
type Reveal = { token: string; link: CustomerPortalLinkSummary; rotated: boolean };
type Confirm = { kind: 'rotate' | 'revoke'; link: CustomerPortalLinkSummary };
type ConfirmOutcome = { ok: true } | { ok: false; message: string; terminal: boolean };
type Row = { customer: CustomerPortalCustomerRow; link: CustomerPortalLinkSummary | null };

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
]);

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

const DAY_MS = 24 * 60 * 60 * 1000;
const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const accessLabels: Record<CustomerPortalAccessMode, string> = { read_only: '只读查看', editable: '可编辑需求' };
const accessDescriptions: Record<CustomerPortalAccessMode, string> = {
  read_only: '客户只能查看需求与现场进度，不能修改。',
  editable: '客户可新增需求，并修改或撤回尚未执行的需求；社团名与摊位资料仍由团队维护。',
};
const expiryLabels: Record<Expiry, string> = { '7d': '7 天', '30d': '30 天', none: '不设期限', custom: '自定义' };

function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? timeFormat.format(parsed) : '—';
}

function isFuture(value: string | null | undefined): boolean {
  return Boolean(value) && new Date(value!).getTime() > Date.now() + 60_000;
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

function linkStateLabel(link: CustomerPortalLinkSummary | null): string {
  if (!link) return '未生成';
  if (link.status === 'revoked') return '已撤销';
  if (link.status === 'expired') return '已过期';
  return accessLabels[link.accessMode];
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

function ExpiryControl({ value, onChange, custom, onCustomChange, includeKeep, keepLabel, idPrefix }: {
  value: EditExpiry;
  onChange: (value: EditExpiry) => void;
  custom: string;
  onCustomChange: (value: string) => void;
  includeKeep?: boolean;
  keepLabel?: string;
  idPrefix: string;
}) {
  return <div className="portal-links__field">
    <span id={`${idPrefix}-expiry`}>有效期</span>
    <div className="portal-links__segmented">
      <SegmentedControl<EditExpiry> aria-labelledby={`${idPrefix}-expiry`} size="sm" scene="crisp" value={value} onValueChange={onChange}>
        {includeKeep && <SegmentedControlItem value="keep">{keepLabel ?? '保持不变'}</SegmentedControlItem>}
        {(Object.keys(expiryLabels) as Expiry[]).map(key => <SegmentedControlItem key={key} value={key}>{expiryLabels[key]}</SegmentedControlItem>)}
      </SegmentedControl>
    </div>
    {value === 'custom' && <label className="portal-links__field">
      <span>到期时间（本机时区）</span>
      <input type="datetime-local" value={custom} min={localInputValue(new Date(Date.now() + 5 * 60_000))}
        onChange={event => onCustomChange(event.currentTarget.value)} />
    </label>}
    {value === 'none' && <small className="portal-links__hint">活动结束或完成结算后，客户仍只能查看，不能再修改。</small>}
  </div>;
}

function AccessControl({ value, onChange, idPrefix }: {
  value: CustomerPortalAccessMode;
  onChange: (value: CustomerPortalAccessMode) => void;
  idPrefix: string;
}) {
  return <div className="portal-links__field">
    <span id={`${idPrefix}-access`}>客户权限</span>
    <SegmentedControl<CustomerPortalAccessMode> aria-labelledby={`${idPrefix}-access`} size="sm" scene="crisp" fullWidth
      value={value} onValueChange={onChange}>
      <SegmentedControlItem value="read_only">{accessLabels.read_only}</SegmentedControlItem>
      <SegmentedControlItem value="editable">{accessLabels.editable}</SegmentedControlItem>
    </SegmentedControl>
    <small className="portal-links__hint">{accessDescriptions[value]}</small>
  </div>;
}

/* --------------------------------------------------------------------------
   One-time plaintext reveal. The token only lives in this component's props
   (owned by LinksManager state) and disappears as soon as the view closes.
   -------------------------------------------------------------------------- */
function RevealPanel({ reveal, onDone }: { reveal: Reveal; onDone: () => void }) {
  const [copied, setCopied] = useState<'idle' | 'ok' | 'fail'>('idle');
  const codeRef = useRef<HTMLElement>(null);
  const url = useMemo(() => {
    try {
      return buildCustomerPortalUrl(window.location.origin, window.location.pathname, reveal.token);
    } catch {
      return null;
    }
  }, [reveal.token]);

  async function copy() {
    if (!url) return;
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(url);
        setCopied('ok');
        return;
      } catch {
        // fall through to the legacy selection path
      }
    }
    const area = document.createElement('textarea');
    area.value = url;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    document.body.removeChild(area);
    area.value = '';
    setCopied(ok ? 'ok' : 'fail');
    if (!ok && codeRef.current) {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(codeRef.current);
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
  }

  return <section className="portal-links__reveal" aria-labelledby="portal-links-reveal-title">
    <div className="portal-links__reveal-head">
      <KeyRound size={18} aria-hidden="true" />
      <div>
        <strong id="portal-links-reveal-title">{reveal.rotated ? '新链接已生成，旧链接已立即失效' : '分享链接已生成'}</strong>
        <p>此链接明文仅显示这一次。关闭后清单只保留末 4 位「<span className="ui-mono">{reveal.link.tokenHint}</span>」，无法再次查看。</p>
      </div>
    </div>
    <dl className="portal-links__reveal-meta">
      <div><dt>客户</dt><dd>{reveal.link.customerName}</dd></div>
      <div><dt>权限</dt><dd>{accessLabels[reveal.link.accessMode]}</dd></div>
      <div><dt>有效期</dt><dd className="ui-num">{reveal.link.expiresAt ? `至 ${formatTime(reveal.link.expiresAt)}` : '不设期限'}</dd></div>
    </dl>
    {url ? <code ref={codeRef} className="portal-links__reveal-code ui-mono" tabIndex={0} aria-label="客户分享链接">{url}</code>
      : <p className="portal-links__error" role="alert">当前页面地址无法组成分享链接，请在正式网址下重新生成。</p>}
    <div className="portal-links__reveal-actions">
      <Button variant="primary" size="md" scene="crisp" disabled={!url} onClick={() => void copy()}>
        {copied === 'ok' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
        {copied === 'ok' ? '已复制' : '复制链接'}
      </Button>
      <Button variant="secondary" size="md" scene="crisp" onClick={onDone}>我已复制，关闭</Button>
    </div>
    <p className="portal-links__hint" role="status" aria-live="polite">
      {copied === 'ok' ? '链接已复制，请通过私信发送给客户。'
        : copied === 'fail' ? '无法自动复制，已选取上方链接，请长按或使用复制快捷键手动复制。'
          : '请只发送给对应客户本人；任何持有此链接的人都可以打开这份清单。'}
    </p>
  </section>;
}

/* --------------------------------------------------------------------------
   Generate tab
   -------------------------------------------------------------------------- */
function GenerateForm({ scope, rows, preselect, onCreated, onDuplicate, onRefresh }: {
  scope: TaskManagementScope;
  rows: readonly Row[];
  preselect?: string;
  onCreated: (token: string, link: CustomerPortalLinkSummary) => void;
  onDuplicate: () => void;
  onRefresh: () => void;
}) {
  const id = useId();
  const eligible = rows.filter(row => !row.link);
  const [source, setSource] = useState<'existing' | 'new'>(() => eligible.length ? 'existing' : 'new');
  const [customerId, setCustomerId] = useState(() => preselect && eligible.some(row => row.customer.customerId === preselect)
    ? preselect : eligible[0]?.customer.customerId ?? '');
  const [newName, setNewName] = useState('');
  const [accessMode, setAccessMode] = useState<CustomerPortalAccessMode>('read_only');
  const [expiry, setExpiry] = useState<Expiry>('30d');
  const [custom, setCustom] = useState(() => localInputValue(new Date(Date.now() + 14 * DAY_MS)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const request = useRef<AbortController>(undefined);
  const attempt = useRef<{ key: string; id: string; expiresAt: string | null }>(undefined);

  useEffect(() => () => request.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || submitting.current) return;
    setError('');
    const name = newName.trim();
    if (source === 'existing' && !customerId) { setError('请选择一位客户。'); return; }
    if (source === 'new' && !name) { setError('请填写客户名称。'); return; }
    const key = JSON.stringify([source, source === 'existing' ? customerId : name, accessMode, expiry, expiry === 'custom' ? custom : '']);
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
      const result = await createCustomerPortalLink(scope, {
        ...(source === 'existing' ? { customerId } : { customerName: name }),
        accessMode,
        expiresAt,
      }, opId, controller.signal);
      if (controller.signal.aborted) return;
      attempt.current = undefined;
      if (result.duplicate || !result.token) onDuplicate();
      else onCreated(result.token, result.link);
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

  return <form className="portal-links__form" onSubmit={submit} noValidate>
    <div className="portal-links__field">
      <span id={`${id}-source`}>客户</span>
      <SegmentedControl<'existing' | 'new'> aria-labelledby={`${id}-source`} size="sm" scene="crisp" fullWidth value={source}
        onValueChange={value => { setSource(value); setError(''); }}>
        <SegmentedControlItem value="existing">已有客户</SegmentedControlItem>
        <SegmentedControlItem value="new">输入新客户名</SegmentedControlItem>
      </SegmentedControl>
    </div>
    {source === 'existing' ? <fieldset className="portal-links__radio-list">
      <legend className="portal-links__sr">选择客户</legend>
      {rows.length === 0 && <p className="portal-links__hint">暂无可选的已有客户，可改为输入新客户名。</p>}
      {rows.map(({ customer, link }) => {
        const disabled = Boolean(link);
        const summaryLabel = customer.taskCount === 0 && !link
          ? '团队已有客户 · 本活动暂无需求'
          : [customer.sourceSystem, `${customer.taskCount} 项需求`].filter(Boolean).join(' · ');
        return <label key={customer.customerId} className="portal-links__radio" data-disabled={disabled || undefined}
          data-checked={customerId === customer.customerId || undefined}>
          <input type="radio" name={`${id}-customer`} value={customer.customerId} disabled={disabled}
            checked={customerId === customer.customerId} onChange={() => { setCustomerId(customer.customerId); setError(''); }} />
          <span className="portal-links__radio-main">
            <strong>{customer.customerName}</strong>
            <small className="ui-num">
              {summaryLabel}
              {disabled ? ' · 已有链接，请在清单中重新生成' : ''}
            </small>
          </span>
        </label>;
      })}
    </fieldset> : <label className="portal-links__field">
      <span>客户名称</span>
      <input value={newName} maxLength={80} placeholder="例如 山田さん" onChange={event => { setNewName(event.currentTarget.value); setError(''); }} />
      <small className="portal-links__hint">新客户会加入本活动的客户名单，之后可在任务中继续使用。</small>
    </label>}
    <AccessControl value={accessMode} onChange={setAccessMode} idPrefix={id} />
    <ExpiryControl value={expiry} onChange={value => setExpiry(value as Expiry)} custom={custom} onCustomChange={setCustom} idPrefix={id} />
    {error && <p className="portal-links__error" role="alert">{error}</p>}
    <div className="portal-links__form-actions">
      <Button type="submit" variant="primary" size="md" scene="crisp" loading={busy}
        disabled={busy || (source === 'existing' && !customerId)}>
        <Link2 size={14} aria-hidden="true" />{busy ? '正在生成…' : '生成链接'}
      </Button>
    </div>
  </form>;
}

/* --------------------------------------------------------------------------
   Rotate / revoke confirmation (requires typing the 4-char token hint)
   -------------------------------------------------------------------------- */
function ConfirmDialog({ confirm, onClose, onConfirm }: {
  confirm: Confirm | null;
  onClose: () => void;
  onConfirm: (confirm: Confirm, opId: string, expiresAt: string | null) => Promise<ConfirmOutcome>;
}) {
  const id = useId();
  const [hint, setHint] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const attempt = useRef<{ key: string; id: string; expiresAt: string | null }>(undefined);
  const link = confirm?.link;
  const rotate = confirm?.kind === 'rotate';
  const matches = Boolean(link) && hint.trim().toLowerCase() === link!.tokenHint;
  const extendsExpiry = rotate && link?.expiresAt && !isFuture(link.expiresAt);

  useEffect(() => {
    attempt.current = undefined;
    setHint('');
    setError('');
  }, [confirm]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!confirm || !matches || busy || submitting.current) return;
    const key = `${confirm.kind}:${confirm.link.linkId}:${confirm.link.revision}`;
    let opId: string;
    let expiresAt: string | null;
    if (attempt.current?.key === key) {
      ({ id: opId, expiresAt } = attempt.current);
    } else {
      opId = operationId();
      expiresAt = confirm.kind === 'rotate'
        ? (!confirm.link.expiresAt
          ? null
          : isFuture(confirm.link.expiresAt)
            ? confirm.link.expiresAt
            : new Date(Date.now() + 30 * DAY_MS).toISOString())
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

  return <Dialog open={Boolean(confirm)} onOpenChange={next => { if (!next && !busy) onClose(); }}>
    <DialogContent size="sm" scene="crisp" closeLabel="取消">
      <form onSubmit={submit} className="portal-links__confirm" noValidate>
        <DialogHeader>
          <DialogTitle>{rotate ? '重新生成分享链接？' : '立即撤销分享链接？'}</DialogTitle>
          <DialogDescription>
            {rotate ? '旧链接将立即失效，所有持有旧链接的人都无法再打开清单。新链接只会显示一次。'
              : '撤销后此链接立即失效，客户将无法再打开清单。之后仍可为该客户重新生成链接。'}
          </DialogDescription>
        </DialogHeader>
        {link && <div className="portal-links__confirm-target">
          <AlertTriangle size={15} aria-hidden="true" />
          <span><strong>{link.customerName}</strong> · 链接末 4 位 <span className="ui-mono">{link.tokenHint}</span></span>
        </div>}
        {extendsExpiry && <p className="portal-links__hint">原有效期已过，新链接的有效期将设为 30 天。</p>}
        <label className="portal-links__field">
          <span id={`${id}-label`}>请输入链接末 4 位以确认</span>
          <input value={hint} maxLength={4} pattern="[0-9a-fA-F]{4}" autoComplete="off" spellCheck={false} inputMode="text"
            className="ui-mono" aria-labelledby={`${id}-label`} onChange={event => { setHint(event.currentTarget.value); setError(''); }} />
        </label>
        {error && <p className="portal-links__error" role="alert">{error}</p>}
        <DialogFooter>
          <Button variant="ghost" size="md" scene="crisp" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" variant="danger" size="md" scene="crisp" loading={busy} disabled={!matches || busy}>
            {rotate ? '重新生成' : '撤销链接'}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

/* --------------------------------------------------------------------------
   Adjust access mode / expiry
   -------------------------------------------------------------------------- */
function SettingsDialog({ link, scope, onClose, onSaved, onRefresh }: {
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
      if (accessMode === link.accessMode && expiresAt === link.expiresAt) { setError('设置没有变化。'); return; }
      opId = operationId();
      attempt.current = { key, id: opId, expiresAt };
    }
    const controller = new AbortController();
    request.current = controller;
    submitting.current = true;
    setBusy(true);
    try {
      const updated = await updateCustomerPortalLink(scope, {
        linkId: link.linkId, expectedRevision: link.revision, accessMode, expiresAt,
      }, opId, controller.signal);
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

  return <Dialog open={Boolean(link)} onOpenChange={next => { if (!next && !busy) onClose(); }}>
    <DialogContent size="md" scene="crisp" closeLabel="关闭链接设置">
      <form onSubmit={submit} className="portal-links__form" noValidate>
        <DialogHeader>
          <DialogTitle>调整链接设置</DialogTitle>
          <DialogDescription>
            {link ? <>{link.customerName} · 链接末 4 位 <span className="ui-mono">{link.tokenHint}</span>。调整设置不会改变链接本身。</> : null}
          </DialogDescription>
        </DialogHeader>
        <AccessControl value={accessMode} onChange={setAccessMode} idPrefix={id} />
        <ExpiryControl value={expiry} onChange={setExpiry} custom={custom} onCustomChange={setCustom} idPrefix={id}
          includeKeep={keepable} keepLabel={link?.expiresAt ? `保持（至 ${formatTime(link.expiresAt)}）` : '保持不设期限'} />
        {error && <p className="portal-links__error" role="alert">{error}</p>}
        <DialogFooter>
          <Button variant="ghost" size="md" scene="crisp" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="submit" variant="primary" size="md" scene="crisp" loading={busy} disabled={busy}>保存设置</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

/* --------------------------------------------------------------------------
   Manager body
   -------------------------------------------------------------------------- */
function LinksManager({ scope, onRevealChange }: { scope: TaskManagementScope; onRevealChange: (active: boolean) => void }) {
  const [data, setData] = useState<CustomerPortalLinksResponse>();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [tab, setTab] = useState<Tab>('list');
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [editing, setEditing] = useState<CustomerPortalLinkSummary | null>(null);
  const [notice, setNotice] = useState('');
  const [conflictNotice, setConflictNotice] = useState('');
  const [preselect, setPreselect] = useState<string>();
  const [generateKey, setGenerateKey] = useState(0);
  const listRequest = useRef<AbortController>(undefined);
  const mutation = useRef<AbortController>(undefined);
  const revealReporter = useRef(onRevealChange);
  revealReporter.current = onRevealChange;

  const refresh = useCallback(async () => {
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    setLoading(true);
    try {
      const next = await loadCustomerPortalLinks(scope, controller.signal);
      if (controller.signal.aborted) return;
      setData(next);
      setLoadError('');
    } catch (cause) {
      if (!controller.signal.aborted) setLoadError(errorMessage(cause, '暂时无法读取客户分享链接，请刷新重试。'));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [scope]);

  useEffect(() => {
    void refresh();
    return () => {
      listRequest.current?.abort();
      mutation.current?.abort();
    };
  }, [refresh]);

  useEffect(() => {
    revealReporter.current(Boolean(reveal));
  }, [reveal]);
  useEffect(() => () => revealReporter.current(false), []);

  const rows = useMemo<Row[]>(() => {
    if (!data) return [];
    const known = new Set(data.customers.map(customer => customer.customerId));
    const orphanLinks = data.links.filter(link => link.status !== 'revoked' && !known.has(link.customerId));
    // 保持服务端顺序（本活动已有任务或链接的客户在前，团队其他已有客户在后），避免字母重排把无本活动需求的客户排到首位。
    return [
      ...data.customers.map(customer => ({ customer, link: customer.activeLink })),
      ...orphanLinks.map(link => ({
        customer: { customerId: link.customerId, customerName: link.customerName, sourceSystem: '', taskCount: 0, recordedCount: 0, activeLink: link },
        link,
      })),
    ];
  }, [data]);
  const revoked = useMemo(() => (data?.links ?? []).filter(link => link.status === 'revoked')
    .sort((a, b) => (b.revokedAt ?? '').localeCompare(a.revokedAt ?? '')), [data]);
  const activeCount = rows.filter(row => row.link?.status === 'active').length;

  function showReveal(token: string, link: CustomerPortalLinkSummary, rotated: boolean) {
    setNotice('');
    setConflictNotice('');
    setReveal({ token, link, rotated });
  }

  function finishReveal() {
    setReveal(null);
    setTab('list');
    setPreselect(undefined);
    setGenerateKey(value => value + 1);
    void refresh();
  }

  async function runConfirm(target: Confirm, opId: string, expiresAt: string | null): Promise<ConfirmOutcome> {
    mutation.current?.abort();
    const controller = new AbortController();
    mutation.current = controller;
    try {
      if (target.kind === 'rotate') {
        const result = await createCustomerPortalLink(scope, {
          customerId: target.link.customerId,
          accessMode: target.link.accessMode,
          expiresAt,
          rotate: true,
          expectedLinkId: target.link.linkId,
          expectedRevision: target.link.revision,
        }, opId, controller.signal);
        if (controller.signal.aborted) return { ok: false, message: '', terminal: false };
        if (result.duplicate || !result.token) {
          setNotice('此操作此前已完成。为保护安全，链接明文只在首次生成时显示；如未保存，请再次重新生成。');
          void refresh();
          return { ok: true };
        }
        showReveal(result.token, result.link, true);
        return { ok: true };
      }
      await revokeCustomerPortalLink(scope, { linkId: target.link.linkId, expectedRevision: target.link.revision }, opId, controller.signal);
      if (controller.signal.aborted) return { ok: false, message: '', terminal: false };
      setConflictNotice('');
      setNotice(`已撤销「${target.link.customerName}」的分享链接。`);
      void refresh();
      return { ok: true };
    } catch (cause) {
      if (controller.signal.aborted) return { ok: false, message: '', terminal: false };
      if (cause instanceof CustomerPortalConflictError || cause instanceof CustomerPortalLockedError) {
        setNotice('');
        setConflictNotice(errorMessage(cause, '分享链接状态已变更，请核对最新列表后重新确认。'));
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

  if (reveal) return <RevealPanel reveal={reveal} onDone={finishReveal} />;

  return <div className="portal-links">
    {notice && <p className="portal-links__notice" role="status">{notice}</p>}
    {conflictNotice && <p className="portal-links__error" role="alert">{conflictNotice}</p>}
    {loadError && <div className="portal-links__error portal-links__error-row" role="alert">
      <span>{loadError}</span>
      <Button variant="ghost" size="sm" scene="crisp" onClick={() => void refresh()}>重试</Button>
    </div>}
    <Tabs value={tab} onValueChange={value => setTab(value as Tab)} scene="crisp">
      <TabsList variant="segmented" fullWidth aria-label="客户分享链接">
        <TabsTrigger value="list" fullWidth>链接清单{activeCount > 0 && <span className="portal-links__count ui-num">{activeCount}</span>}</TabsTrigger>
        <TabsTrigger value="generate" fullWidth>新增链接</TabsTrigger>
        <TabsTrigger value="history" fullWidth>访问记录</TabsTrigger>
      </TabsList>

      <TabsContent value="list">
        <div className="portal-links__toolbar">
          <span className="portal-links__hint">链接明文只在生成时显示一次，清单仅保留末 4 位。</span>
          <Button variant="ghost" size="sm" scene="crisp" loading={loading} onClick={() => void refresh()}>
            <RotateCw size={13} aria-hidden="true" />刷新
          </Button>
        </div>
        {!data && loading ? <p className="portal-links__empty" role="status">正在读取客户分享链接…</p>
          : rows.length === 0 ? <div className="portal-links__empty">
            <p>本活动还没有客户。</p>
            <Button variant="primary" size="sm" scene="crisp" onClick={() => setTab('generate')}>
              <Plus size={13} aria-hidden="true" />新增链接
            </Button>
          </div>
            : <ul className="portal-links__list" role="list">
              {rows.map(({ customer, link }) => {
                const state = link ? link.status : 'none';
                return <li key={customer.customerId} className="portal-links__item" data-state={state}>
                  <div className="portal-links__main">
                    <div className="portal-links__title">
                      <strong>{customer.customerName}</strong>
                      {customer.sourceSystem && <span className="portal-links__source">{customer.sourceSystem}</span>}
                    </div>
                    <div className="portal-links__meta ui-num">
                      <span>
                        {customer.taskCount === 0 && !link
                          ? '团队已有客户 · 本活动暂无需求'
                          : `${customer.taskCount} 项需求 · 已记录 ${customer.recordedCount}`}
                      </span>
                      {link && <span className="portal-links__tail ui-mono" title="链接末 4 位">#portal=····{link.tokenHint}</span>}
                    </div>
                    {link && <div className="portal-links__meta ui-num">
                      <span>{link.expiresAt ? `有效至 ${formatTime(link.expiresAt)}` : '不设期限'}</span>
                      <span>{link.lastAccessedAt ? `最近访问 ${formatTime(link.lastAccessedAt)}` : '尚未访问'}</span>
                      {link.lastEditedAt && <span>最近修改 {formatTime(link.lastEditedAt)}</span>}
                    </div>}
                  </div>
                  <span className="portal-links__status" data-state={state} data-mode={link?.accessMode}>{linkStateLabel(link)}</span>
                  {link ? <Menu>
                    <MenuTrigger className="portal-links__menu-trigger" aria-label={`管理「${customer.customerName}」的分享链接`}>
                      <MoreHorizontal size={16} aria-hidden="true" />
                    </MenuTrigger>
                    <MenuContent scene="crisp" align="end">
                      <MenuItem onClick={() => { setConflictNotice(''); setEditing(link); }}>调整权限与有效期</MenuItem>
                      <MenuSeparator />
                      <MenuItem tone="danger" onClick={() => { setConflictNotice(''); setConfirm({ kind: 'rotate', link }); }}>重新生成链接</MenuItem>
                      <MenuItem tone="danger" onClick={() => { setConflictNotice(''); setConfirm({ kind: 'revoke', link }); }}>立即撤销</MenuItem>
                    </MenuContent>
                  </Menu> : <Button variant="secondary" size="sm" scene="crisp" onClick={() => {
                    setConflictNotice('');
                    setPreselect(customer.customerId);
                    setGenerateKey(value => value + 1);
                    setTab('generate');
                  }}>生成链接</Button>}
                </li>;
              })}
            </ul>}
        {revoked.length > 0 && <details className="portal-links__revoked">
          <summary>已撤销的链接（<span className="ui-num">{revoked.length}</span>）</summary>
          <ul className="portal-links__list" role="list">
            {revoked.map(link => <li key={link.linkId} className="portal-links__item" data-state="revoked">
              <div className="portal-links__main">
                <div className="portal-links__title"><strong>{link.customerName}</strong></div>
                <div className="portal-links__meta ui-num">
                  <span className="portal-links__tail ui-mono">#portal=····{link.tokenHint}</span>
                  <span>撤销于 {formatTime(link.revokedAt)}</span>
                </div>
              </div>
              <span className="portal-links__status" data-state="revoked">已撤销</span>
            </li>)}
          </ul>
        </details>}
      </TabsContent>

      <TabsContent value="generate">
        {data ? <GenerateForm key={generateKey} scope={scope} rows={rows} preselect={preselect}
          onCreated={(token, link) => showReveal(token, link, false)}
          onDuplicate={() => {
            setNotice('此操作此前已完成。为保护安全，链接明文只在首次生成时显示；如未保存，请在清单中重新生成。');
            setTab('list');
            void refresh();
          }}
          onRefresh={() => void refresh()} />
          : <p className="portal-links__empty" role="status">{loading ? '正在读取客户名单…' : '客户名单暂时无法读取。'}</p>}
      </TabsContent>

      <TabsContent value="history">
        {!data?.recentEvents.length ? <p className="portal-links__empty">{loading && !data ? '正在读取访问记录…' : '暂无访问记录。'}</p>
          : <ol className="portal-links__history">
            {data.recentEvents.map(event => {
              const summary = eventDetailSummary(event);
              return <li key={event.id}>
                <div className="portal-links__history-line">
                  <strong>{portalEventKindLabel(event.eventKind)}</strong>
                  <span className="portal-links__actor" data-actor={event.actorKind}>{event.actorKind === 'manager' ? '主办团队' : '客户'}</span>
                  <span className="portal-links__history-customer">{event.customerName}</span>
                </div>
                <div className="portal-links__history-meta ui-num">
                  <span>{formatTime(event.occurredAt)}</span>
                  {event.actorName && <span>{event.actorName}</span>}
                  {summary && <span>{summary}</span>}
                </div>
              </li>;
            })}
          </ol>}
      </TabsContent>
    </Tabs>

    <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} onConfirm={runConfirm} />
    <SettingsDialog link={editing} scope={scope} onClose={() => setEditing(null)}
      onRefresh={() => void refresh()}
      onSaved={updated => {
        setEditing(null);
        setConflictNotice('');
        setNotice(`已更新「${updated.customerName}」的链接设置。`);
        void refresh();
      }} />
  </div>;
}

export default function CustomerPortalLinksDialog({ open, onOpenChange, scope, eventName }: Props) {
  const { client, teamId, eventId, userId } = scope;
  const stableScope = useMemo<TaskManagementScope>(() => ({ client, teamId, eventId, userId }), [client, teamId, eventId, userId]);
  const [revealActive, setRevealActive] = useState(false);

  useEffect(() => { if (!open) setRevealActive(false); }, [open]);

  return <Dialog open={open} onOpenChange={next => {
    // 明文链接显示期间不因 Esc 或点击遮罩意外关闭，须先点「我已复制，关闭」确认。
    if (!next && revealActive) return;
    onOpenChange(next);
  }}>
    <DialogContent size="lg" scene="crisp" closeLabel="关闭客户分享链接" showClose={!revealActive} className="portal-links-dialog">
      <DialogHeader>
        <DialogTitle>客户分享链接 · {eventName}</DialogTitle>
        <DialogDescription>为客户生成免登录链接，可只读查看进度，或允许客户自主维护需求。</DialogDescription>
      </DialogHeader>
      <DialogBody>
        {open && <LinksManager scope={stableScope} onRevealChange={setRevealActive} />}
      </DialogBody>
    </DialogContent>
  </Dialog>;
}
