import { useId, useMemo, useState, useRef, useEffect } from 'react';
import { Search, X, Link2 } from 'lucide-react';
import { type CustomerPortalLinkSummary, type CustomerPortalTypedIntakeLinkSummary, createCustomerPortalLink, CustomerPortalConflictError, loadCustomerPortalLinks, summarizePortalFieldPolicy, summarizePortalChatPermissions } from '../../lib/customer-portal.ts';
import { createCustomerPortalIntakeLink } from '../../lib/customer-portal-intake.ts';
import { operationId } from '../../lib/id.ts';
import { normalizeCustomerName } from '../../lib/customer-selection-memory.ts';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogBody, SegmentedControl, SegmentedControlItem, DialogFooter, Button } from '../../ui/index.ts';
import { type NormalCustomerEntry, errorMessage, validateNoticeInput, readPortalLinkToken, FIELD_TEMPORARY_SOURCE, buildPortalUrlSafe, displayCustomerName, formatTime, copyTextToClipboard } from './model.ts';
import { useDraftNoticeImages } from './NoticeEditor.tsx';
import { type LinkEditorProps, initialRules, useLinkAttempt, rulePayload, ruleExpiry, atomicControls, saveLegacyControls, accessSummary, realtimeSummary } from './rule-model.tsx';
import { LinkRuleEditor } from './LinkRuleEditor.tsx';
import { type IntakeFormRules, initialIntakeFormRules, buildIntakeSubmitPayload } from './intake-rules.ts';
import { IntakeRuleEditor } from './IntakeRuleEditor.tsx';

export function portalNameForMatch(name: string) {
  return normalizeCustomerName(name).replace(/\s+/gu, ' ');
}

export function findMatchingCustomers(entries: readonly NormalCustomerEntry[], name: string) {
  const normalizedName = portalNameForMatch(name);
  return entries.filter(entry =>
    portalNameForMatch(entry.customer.customerName) === normalizedName
    || (entry.customer.customerIdentity?.baseName
      ? portalNameForMatch(entry.customer.customerIdentity.baseName) === normalizedName
      : false),
  );
}

export function GenerateDialog({ context, onClose, entries, preselectCustomerId, onCreated, onCopied, issuedTokens,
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
            <div className="portal-page__target-block" data-source={source}>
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
                            {disabled ? ' · 请在列表中复制或重新生成' : ''}
                          </small>
                        </span>
                        {disabled && <span className="portal-page__radio-tag">已有链接</span>}
                      </label>
                    );
                  })}
                </fieldset>
              </div>
            ) : source === 'new' ? (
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
            ) : null}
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
            ) : (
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
              {matches.length > 1 && <fieldset className="portal-page__radio-list" disabled={busy}>
                <legend className="portal-page__radio-legend">请选择客户记录</legend>
                {matches.map(({ customer, link }) => <label className="portal-page__radio" key={customer.customerId}
                  data-checked={selectedMatchId === customer.customerId || undefined}>
                  <input type="radio" name={id + '-match'} checked={selectedMatchId === customer.customerId}
                    onChange={() => setSelectedMatchId(customer.customerId)} />
                  <span className="portal-page__radio-main">
                    <strong>{customer.customerName}</strong>
                    <small className="ui-num">
                      {customer.taskCount} 项需求 · {link ? (link.status === 'expired' ? '链接已过期' : '链接有效') : '无链接'}
                    </small>
                    <small className="ui-mono">{customer.customerId}</small>
                  </span>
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
