import { useEffect, useId, useRef, useState } from 'react';
import { Link2, SlidersHorizontal } from 'lucide-react';
import { useTasksMessages } from '../../i18n/tasks.ts';
import { type CustomerPortalLinkSummary, createCustomerPortalLink, CustomerPortalConflictError } from '../../lib/customer-portal.ts';
import { normalizeCustomerName } from '../../lib/customer-selection-memory.ts';
import { Button } from '../../ui/index.ts';
import { type NormalCustomerEntry, buildPortalUrlSafe, copyTextToClipboard, errorMessage, readPortalLinkToken } from './model.ts';
import { type LinkEditorProps, atomicControls, initialRules, ruleExpiry, rulePayload, saveLegacyControls, useLinkAttempt } from './rule-model.tsx';
import { formatGlobalDefaultsSummary } from './defaults-summary.ts';
import { findMatchingCustomers } from './GenerateDialog.tsx';
import './portal-quick-create.css';

export type PortalQuickCreateBarProps = {
  context: LinkEditorProps;
  entries: readonly NormalCustomerEntry[];
  onOpenCustomDialog: (name: string) => void;
  onDuplicateName: (name: string) => void;
  onCreated: (token: string | null, link: CustomerPortalLinkSummary, copied: boolean, partial?: string) => void;
};

/** Name in, link out: creates a new customer's link with the event defaults and copies it. */
export function PortalQuickCreateBar({ context, entries, onOpenCustomDialog, onDuplicateName, onCreated }: PortalQuickCreateBarProps) {
  const { locale, t } = useTasksMessages();
  const { scope } = context;
  const id = useId();
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const nameInput = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const request = useRef<AbortController>(undefined);
  const createdCount = useRef(0);
  const getAttempt = useLinkAttempt();
  useEffect(() => () => request.current?.abort(), []);

  const typedName = normalizeCustomerName(name);
  const isDuplicate = Boolean(typedName) && findMatchingCustomers(entries, typedName).length > 0;

  // The dialog takes the name over, so nothing stale is left here once it closes.
  function handOff(open: (name: string) => void, customerName: string) {
    setName('');
    setError('');
    open(customerName);
  }

  async function submit() {
    if (submitting.current) return;
    setError('');
    if (!typedName) {
      nameInput.current?.focus();
      return;
    }
    if (isDuplicate) {
      handOff(onDuplicateName, typedName);
      return;
    }
    const rules = initialRules(context);
    const payload = rulePayload(rules, context);
    // A retry after a lost response must reuse its operation id, so the key leaves out the clock-based expiry.
    // The counter keeps a later customer with the same name from replaying an earlier creation.
    const key = JSON.stringify([createdCount.current, typedName, payload, context.eventSettings.defaultExpiryDays]);
    const controller = new AbortController();
    request.current = controller;
    submitting.current = true;
    setSaving(true);
    try {
      const attempt = getAttempt(key, () => ruleExpiry(rules, context, undefined, locale));
      const result = await createCustomerPortalLink(scope, {
        customerName: typedName,
        accessMode: payload.accessMode, expiresAt: attempt.expiresAt,
        fieldPolicyOverride: payload.fieldPolicyOverride, noticeOverride: payload.noticeOverride,
        ...(payload.showProductQuickPresets !== undefined ? { showProductQuickPresets: payload.showProductQuickPresets } : {}),
        ...atomicControls(payload, context),
      }, attempt.id, controller.signal);
      if (controller.signal.aborted) return;
      const token = result.token ?? readPortalLinkToken(result.link);
      let link = result.link;
      let partial: string | undefined;
      try {
        link = await saveLegacyControls(scope, result.link, payload, context, attempt, controller.signal);
      } catch (cause) {
        partial = t('cpgCreatedLegacyWarn') + errorMessage(cause, '');
      }
      if (controller.signal.aborted) return;
      // The partial warning asks for a check before sharing, so that link is not copied automatically.
      const url = token && !partial ? buildPortalUrlSafe(token) : null;
      const copied = url ? await copyTextToClipboard(url) : false;
      if (controller.signal.aborted) return;
      createdCount.current += 1;
      setName('');
      onCreated(token, link, copied, partial);
    } catch (cause) {
      if (controller.signal.aborted) return;
      const message = errorMessage(cause, '') || t('cpgCreateLinkError');
      if (/已(?:有|存在)同名客户|already exists/i.test(message)) {
        handOff(onDuplicateName, typedName);
        context.onRefresh();
        return;
      }
      if (cause instanceof CustomerPortalConflictError) context.onRefresh();
      setError(message);
    } finally {
      if (request.current === controller) request.current = undefined;
      submitting.current = false;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return (
    <form className="portal-quick-create" noValidate onSubmit={event => { event.preventDefault(); void submit(); }}>
      <div className="portal-quick-create__row">
        {/* readOnly instead of disabled while saving: focus stays put for the next name. */}
        <input
          ref={nameInput}
          className="portal-quick-create__input"
          type="text"
          autoComplete="off"
          enterKeyHint="done"
          maxLength={80}
          value={name}
          readOnly={saving}
          placeholder={t('cplQuickCreatePlaceholder')}
          aria-label={t('cplQuickCreateLabel')}
          aria-describedby={error ? `${id}-error` : `${id}-caption`}
          aria-invalid={error ? true : undefined}
          onChange={event => {
            setName(event.currentTarget.value);
            setError('');
          }}
        />
        <Button type="submit" variant="primary" size="sm" scene="crisp" className="portal-quick-create__submit" loading={saving}>
          {!saving && <Link2 size={14} aria-hidden="true" />}
          {saving ? t('cplQuickCreateCreating') : t('cplQuickCreateBtn')}
        </Button>
        <Button type="button" variant="ghost" size="sm" scene="crisp" disabled={saving} aria-haspopup="dialog"
          onClick={() => handOff(onOpenCustomDialog, name.trim())}>
          <SlidersHorizontal size={14} aria-hidden="true" />
          {t('cplQuickCreateAdvancedBtn')}
        </Button>
      </div>
      <p className="portal-quick-create__caption ui-num" id={`${id}-caption`}>
        {isDuplicate ? t('cplQuickCreateDuplicateHint') : (
          <>
            <span>{t('cplQuickCreateDefaultsHint')}</span>
            <span className="portal-quick-create__defaults">{formatGlobalDefaultsSummary(context, locale)}</span>
          </>
        )}
      </p>
      {error && <p className="portal-quick-create__error" id={`${id}-error`} role="alert">{error}</p>}
    </form>
  );
}
