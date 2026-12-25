import { useId, useMemo, useState, useRef, useEffect } from 'react';
import { ChevronDown, Search, X, Link2 } from 'lucide-react';
import { useTasksMessages } from '../../i18n/tasks.ts';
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
import { countLinkRuleOverrides, formatEffectiveLinkSummary, formatGlobalDefaultsSummary } from './defaults-summary.ts';
import './portal-quick-create.css';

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
  onDuplicateWithoutToken, initialSource, initialNewName, initialCustomizeOpen, autoSubmitDuplicateCheck, onIntakeCreated }: {
  context: LinkEditorProps; onClose: () => void; entries: readonly NormalCustomerEntry[]; preselectCustomerId?: string;
  onCreated: (token: string | null, link: CustomerPortalLinkSummary, oldId?: string, partial?: string) => void;
  onCopied: (link: CustomerPortalLinkSummary) => void; issuedTokens: Readonly<Record<string, string>>;
  onDuplicateWithoutToken: () => void;
  initialSource?: 'existing' | 'new' | 'intake';
  initialNewName?: string;
  initialCustomizeOpen?: boolean;
  /** Opens the duplicate confirmation for `initialNewName` right away instead of waiting for a submit. */
  autoSubmitDuplicateCheck?: boolean;
  onIntakeCreated?: (intakeLink: CustomerPortalTypedIntakeLinkSummary, token: string) => void;
}) {
  const { locale, t } = useTasksMessages();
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
  const [newName, setNewName] = useState(initialNewName ?? '');
  const [rules, setRules] = useState(() => initialRules(context));
  const [customizeOpen, setCustomizeOpen] = useState(Boolean(initialCustomizeOpen));
  const [editorRound, setEditorRound] = useState(0);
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

  // A duplicate reported by the server only shows up in `entries` after the page refreshes, so the check
  // stays pending until it finds a match, the name changes or the form is submitted.
  const duplicateCheckPending = useRef(Boolean(autoSubmitDuplicateCheck && initialNewName));
  useEffect(() => {
    if (!duplicateCheckPending.current || source !== 'new') return;
    const duplicates = findMatchingCustomers(entries, newName);
    if (!duplicates.length) return;
    duplicateCheckPending.current = false;
    setMatches(duplicates);
  }, [entries, newName, source]);

  const overrideCount = countLinkRuleOverrides(rules, context);
  const defaultsLine = overrideCount > 0
    ? formatEffectiveLinkSummary(rules, context, locale)
    : formatGlobalDefaultsSummary(context, locale);

  function resetToDefaults() {
    linkUploads.retain();
    setRules(initialRules(context));
    // Remounts an open editor, which otherwise keeps showing the preset that was just cleared.
    setEditorRound(round => round + 1);
    setError('');
  }

  function returnToName() {
    setMatches([]);
    setSelectedMatchId('');
    setError('');
    requestAnimationFrame(() => nameInput.current?.focus());
  }

  async function submitIntake() {
    if (busy || submitting.current) return;
    setError('');
    const built = buildIntakeSubmitPayload(intakeRules, context, undefined, locale);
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
      setError(errorMessage(cause, t('cpgIntakeCreateError')));
    } finally {
      if (request.current === controller) request.current = undefined;
      submitting.current = false;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  async function submit(target?: NormalCustomerEntry) {
    if (busy || submitting.current) return;
    duplicateCheckPending.current = false;
    setError('');
    if (source === 'intake') return submitIntake();
    const name = normalizeCustomerName(newName);
    if (!target && source === 'existing' && !hasValidExistingSelection) return setError(t('cpgSelectCustomerError'));
    if (source === 'new' && !name) return setError(t('cpgEnterCustomerNameError'));
    if (source === 'new' && !target) {
      const duplicates = findMatchingCustomers(entries, name);
      if (duplicates.length) {
        setMatches(duplicates);
        setSelectedMatchId('');
        return;
      }
    }
    const payload = rulePayload(rules, context);
    const noticeError = payload.noticeOverride && validateNoticeInput(payload.noticeOverride, locale);
    if (noticeError) { setMatches([]); setCustomizeOpen(true); setError(noticeError); return; }
    const existingId = target?.customer.customerId ?? (source === 'existing' ? customerId : null);
    const rotate = target?.link;
    const key = JSON.stringify([existingId ?? name, rotate?.linkId, rotate?.revision, payload, rules.expiry,
      rules.customExpiry, context.eventSettings.defaultExpiryDays]);
    const controller = new AbortController();
    request.current = controller;
    submitting.current = true;
    setSaving(true);
    try {
      const attempt = getAttempt(key, () => ruleExpiry(rules, context, undefined, locale));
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
          t('cpgCreatedLegacyWarn') + errorMessage(cause, ''));
        return;
      }
      if (controller.signal.aborted) return;
      if (result.duplicate && !token) onDuplicateWithoutToken();
      else onCreated(token, updated, rotate?.linkId);
    } catch (cause) {
      if (controller.signal.aborted) return;
      const message = errorMessage(cause, t('cpgCreateLinkError'));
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
          if (!controller.signal.aborted) setError(errorMessage(refreshError, t('cpgLoadDupError')));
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
      <DialogContent className="portal-page__dialog-content" size="lg" scene="crisp" closeLabel={t('cpgCloseAria')}>
        <form className="portal-page__form" onSubmit={event => { event.preventDefault(); void submit(); }} noValidate>
          <DialogHeader className="portal-page__dialog-header">
            <DialogTitle>{source === 'intake' ? t('cpgTitleIntake') : t('cpgTitleSingle')}</DialogTitle>
            <DialogDescription>
              {source === 'intake'
                ? t('cpgSubtitleIntake')
                : t('cpgSubtitleSingle')}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="portal-page__dialog-body">
            <div className="portal-page__target-block" data-source={source}>
            <div className="portal-page__field">
              <span id={`${id}-source`}>{t('cpgModeLabel')}</span>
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
                <SegmentedControlItem value="existing">{t('cpgModeExisting')}</SegmentedControlItem>
                <SegmentedControlItem value="new">{t('cpgModeNew')}</SegmentedControlItem>
                {context.supportsPublicIntake && (
                  <SegmentedControlItem value="intake">{t('cpgModeIntake')}</SegmentedControlItem>
                )}
              </SegmentedControl>
              <p className="portal-page__hint portal-page__mode-explain" aria-live="polite">
                {source === 'intake' ? t('plainPortalModePublicDesc') : t('plainPortalModeCustomerDesc')}
              </p>
            </div>

            {source === 'existing' ? (
              <div className="portal-page__field">
                {entries.length > 6 && (
                  <div className="portal-page__search">
                    <Search size={14} aria-hidden="true" />
                    <input
                      type="search"
                      value={pickerQuery}
                      placeholder={t('cpgFilterExistingPlaceholder')}
                      aria-label={t('cpgFilterExistingAria')}
                      onChange={event => setPickerQuery(event.currentTarget.value)}
                    />
                    {pickerQuery && (
                      <button
                        type="button"
                        className="portal-page__search-clear"
                        aria-label={t('cpgClearCustomerFilterAria')}
                        onClick={() => setPickerQuery('')}
                      >
                        <X size={13} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                )}
                <fieldset className="portal-page__radio-list">
                  <legend className="portal-page__sr">{t('cpgChooseCustomerLabel')}</legend>
                  {entries.length === 0 && (
                    <p className="portal-page__hint">{t('cpgNoExistingCustomers')}</p>
                  )}
                  {entries.length > 0 && filteredEntries.length === 0 && (
                    <p className="portal-page__hint">{t('cpgNoMatchingCustomers')}</p>
                  )}
                  {filteredEntries.map(({ customer, link }) => {
                    const disabled = Boolean(link);
                    const summaryLabel =
                      customer.taskCount === 0 && !link
                        ? t('cplTeamCustomerNoDemand')
                        : t('cpgCustomerDemandsCount', { count: customer.taskCount });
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
                          <strong>{displayCustomerName(customer.customerName, locale)}</strong>
                          <small className="ui-num">
                            {summaryLabel}
                            {disabled ? t('cpgHasLinkHintSuffix') : ''}
                          </small>
                        </span>
                        {disabled && <span className="portal-page__radio-tag">{t('cpgHasLinkBadge')}</span>}
                      </label>
                    );
                  })}
                </fieldset>
              </div>
            ) : source === 'new' ? (
              <label className="portal-page__field">
                <span>{t('cpgCustomerNameLabel')}</span>
                <input
                  ref={nameInput}
                  value={newName}
                  maxLength={80}
                  placeholder={t('cpgCustomerNamePlaceholder')}
                  onChange={event => {
                    duplicateCheckPending.current = false;
                    setNewName(event.currentTarget.value);
                    setError('');
                  }}
                />
                <small className="portal-page__hint">
                  {t('cpgNewCustomerHint')}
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
                  <p className="portal-page__hint">{t('cpgEventEndedNoIntake')}</p>
                )}
              </>
            ) : (
              <>
                <div className="portal-page__defaults-card" data-customized={overrideCount > 0 || undefined}>
                  <div className="portal-page__defaults-text ui-num">
                    <strong>{overrideCount > 0 ? t('cpgCustomizedSummaryTitle', { count: overrideCount }) : t('cpgDefaultsSummaryTitle')}</strong>
                    <small>{defaultsLine}</small>
                  </div>
                  <div className="portal-page__defaults-actions">
                    {overrideCount > 0 && (
                      <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={resetToDefaults}>
                        {t('cpgResetToDefaultsBtn')}
                      </Button>
                    )}
                    {/* Locked while busy: collapsing unmounts the editor and would abort a running upload. */}
                    <Button variant="secondary" size="sm" scene="crisp" className="portal-page__defaults-toggle"
                      disabled={busy} aria-expanded={customizeOpen} onClick={() => setCustomizeOpen(open => !open)}>
                      {t(customizeOpen ? 'cpgToggleCustomClose' : 'cpgToggleCustomOpen')}
                      <ChevronDown size={14} aria-hidden="true" />
                    </Button>
                  </div>
                </div>
                {customizeOpen && (
                  <LinkRuleEditor key={editorRound} context={context} rules={rules} setRules={setRules} uploads={linkUploads} busy={busy}
                    scopeKind={source === 'existing' ? 'existing_customer' : 'new_customer'}
                    onUploadingChange={setUploading} onPresetBusyChange={setPresetBusy} />
                )}
              </>
            )}

            {error && (
              <p className="portal-page__error" role="alert">
                {error}
              </p>
            )}
          </DialogBody>
          <DialogFooter className="portal-page__dialog-footer">
            <Button variant="ghost" size="md" scene="crisp" disabled={busy} onClick={onClose}>
              {t('commonCancel')}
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
                ? (saving ? t('cpgGeneratingBtn') : t('cpgCreateIntakeBtn'))
                : (busy ? t('cpgGeneratingBtn') : t('cpgCreateSingleBtn'))}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
      {matches.length > 0 && <Dialog open onOpenChange={next => { if (!next && !busy) returnToName(); }}>
        <DialogContent size="md" scene="crisp" className="portal-page__confirm portal-page__dialog-content"
          closeLabel={t('cpgCloseDupConfirmAria')} finalFocus={nameInput}>
          <DialogHeader className="portal-page__dialog-header"><DialogTitle>{t('cpgDupDialogTitle', { name: portalNameForMatch(newName) })}</DialogTitle>
            <DialogDescription>{t('cpgDupDialogDesc')}</DialogDescription>
          </DialogHeader>
          <DialogBody className="portal-page__dialog-body">
            <div className="portal-page__confirm-body">
              {matches.length > 1 && <fieldset className="portal-page__radio-list" disabled={busy}>
                <legend className="portal-page__radio-legend">{t('cpgSelectCustomerRecordLabel')}</legend>
                {matches.map(({ customer, link }) => <label className="portal-page__radio" key={customer.customerId}
                  data-checked={selectedMatchId === customer.customerId || undefined}>
                  <input type="radio" name={id + '-match'} checked={selectedMatchId === customer.customerId}
                    onChange={() => setSelectedMatchId(customer.customerId)} />
                  <span className="portal-page__radio-main">
                    <strong>{customer.customerName}</strong>
                    <small className="ui-num">
                      {t('cpgCustomerDemandsCount', { count: customer.taskCount })} · {link ? (link.status === 'expired' ? t('cpgDupRowStatusExpired') : t('cpgDupRowStatusActive')) : t('cpgDupRowStatusNone')}
                    </small>
                    <small className="ui-mono">{customer.customerId}</small>
                  </span>
                </label>)}
              </fieldset>}
              {matched && <><div className="portal-page__confirm-hero">
                <span className="portal-page__confirm-avatar" aria-hidden="true">{[...matched.customer.customerName][0]}</span>
                <div><strong>{matched.customer.customerName}</strong><small>{t('cpgDupEventDemandsBadge', { count: matched.customer.taskCount })}</small></div>
              </div>
              <div className="portal-page__confirm-state" data-state={matched.link ? 'has-link' : 'no-link'}>
                {matched.link ? <div className="portal-page__confirm-linkcard">
                  <strong>{t('cpgDupTokenHintPrefix')}{matched.link.tokenHint} · {accessSummary(matched.link.accessMode, locale)}</strong>
                  <span>{matched.link.expiresAt ? t('cpgDupValidUntilPrefix') + formatTime(matched.link.expiresAt, locale) : t('cprSummaryNeverExpire')}</span>
                  <span>{realtimeSummary(matched.link.effectiveAllowRealtimeImport, matched.link.effectiveCutoffLocked, locale)}</span>
                  <span>{summarizePortalFieldPolicy(matched.link.effectiveFieldPolicy, context.eventPriorityMode, { showProductQuickPresets: matched.link.effectiveShowProductQuickPresets })} · {matched.link.effectiveNotice ? t('cplNoticeOnBadge') : t('cplNoticeOffBadge')}</span>
                  <span>{t('cplChatPrefix')}{summarizePortalChatPermissions(matched.link.chatPermissions, context.chatRooms)}</span>
                  {!existingUrl && <small>{t('cpgDupLegacyNoCopyHint')}</small>}
                  {matched.link.status === 'expired' && <small>{t('cpgDupExpiredRotateHint')}</small>}
                </div> : <p>{t('cpgDupReuseExistingHint', { name: matched.customer.customerName, count: matched.customer.taskCount })}</p>}
                <div className="portal-page__confirm-actions">
                  {matched.link && <Button type="button" variant="primary" disabled={busy || !existingUrl || matched.link.status !== 'active'}
                    onClick={async () => {
                      if (existingUrl && matched.link && await copyTextToClipboard(existingUrl)) onCopied(matched.link);
                      else setError(t('cpgCopyFailedHint'));
                    }}>{t('cpgCopyExistingLinkBtn')}</Button>}
                  <Button type="button" variant={matched.link ? 'secondary' : 'primary'} disabled={busy} loading={saving}
                    onClick={() => void submit(matched)}>{matched.link ? t('cpgRotateWithCurrentBtn') : t('cpgGenerateWithCurrentBtn')}</Button>
                  <Button type="button" variant="ghost" disabled={busy} onClick={returnToName}>{t('cpgUseOtherNameBtn')}</Button>
                </div>
              </div></>}
              {error && <p className="portal-page__error" role="alert">{error}</p>}
            </div>
          </DialogBody>
          <DialogFooter className="portal-page__dialog-footer"><Button type="button" variant="ghost" disabled={busy} onClick={returnToName}>{t('commonCancel')}</Button></DialogFooter>
        </DialogContent>
      </Dialog>}
    </Dialog>
  );
}
