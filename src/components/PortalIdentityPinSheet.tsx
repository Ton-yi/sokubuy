import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  KeyRound,
  Lock,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Tag,
  UserCheck,
  X,
} from 'lucide-react';

import {
  Button,
  Dialog,
  DialogCompactHeader,
  DialogContent,
  DialogDescription,
  DialogScrollBody,
  DialogStickyFooter,
  DialogTitle,
} from '../ui/index.ts';
import { operationId } from '../lib/id.ts';
import {
  dismissIntakeWelcomeBanner,
  readIntakeWelcomeBanner,
  setCustomerPortalRecoveryPin,
  updateCustomerPortalIdentity,
} from '../lib/customer-portal-intake.ts';
import type {
  CustomerPortalCustomerIdentity,
  CustomerPortalRecoveryPinStatus,
} from '../lib/customer-portal-intake.ts';
import { usePortalMessages } from '../i18n/portal.ts';

import './customer-portal-intake.css';

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to legacy path
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function sanitizeDigits(value: string, maxLength: number): string {
  return value.replace(/\D+/gu, '').slice(0, maxLength);
}

// ------------------------- Welcome banner -------------------------

export type PortalIntakeWelcomeBannerProps = {
  linkId: string;
  portalUrl: string;
  recoveryPin: CustomerPortalRecoveryPinStatus | null;
  onOpenPinDialog: () => void;
};

export function PortalIntakeWelcomeBanner({
  linkId,
  portalUrl,
  recoveryPin,
  onOpenPinDialog,
}: PortalIntakeWelcomeBannerProps) {
  const { t } = usePortalMessages();
  const [visible, setVisible] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);

  useEffect(() => {
    try {
      setVisible(readIntakeWelcomeBanner(linkId));
    } catch {
      setVisible(false);
    }
  }, [linkId]);

  const handleDismiss = useCallback(() => {
    try {
      dismissIntakeWelcomeBanner(linkId);
    } catch {
      // ignore
    }
    setVisible(false);
  }, [linkId]);

  const handleCopy = useCallback(async () => {
    if (!portalUrl) return;
    const ok = await copyToClipboard(portalUrl);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  }, [portalUrl]);

  if (!visible) return null;
  if (recoveryPin?.enabled) return null;

  return (
    <section className="cpi-welcome-banner" role="status" aria-label={t('welcomeAria')}>
      <h2 className="cpi-welcome-banner__title">
        <Sparkles size={16} aria-hidden="true" />
        {t('welcomeTitle')}
      </h2>
      <p className="cpi-welcome-banner__body">
        {t('welcomeBody')}
      </p>
      <div className="cpi-welcome-banner__actions">
        <button
          type="button"
          className="cpi-btn cpi-btn--primary cpi-btn--sm"
          onClick={handleCopy}
          disabled={!portalUrl}
        >
          {copied ? (
            <>
              <Check size={14} aria-hidden="true" />
              {t('intakeCopied')}
            </>
          ) : (
            <>
              <Copy size={14} aria-hidden="true" />
              {t('welcomeCopyBtn')}
            </>
          )}
        </button>
        <button
          type="button"
          className="cpi-btn cpi-btn--secondary cpi-btn--sm"
          onClick={onOpenPinDialog}
        >
          <KeyRound size={14} aria-hidden="true" />
          {t('welcomeSetPinBtn')}
        </button>
        <button
          type="button"
          className="cpi-btn cpi-btn--ghost cpi-btn--sm"
          onClick={handleDismiss}
        >
          <X size={14} aria-hidden="true" />
          {t('welcomeDismissBtn')}
        </button>
      </div>
    </section>
  );
}

// ------------------------- Identity + PIN Dialog -------------------------

export type PortalIdentityPinDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  token: string;
  portalUrl: string;
  identity: CustomerPortalCustomerIdentity | null;
  recoveryPin: CustomerPortalRecoveryPinStatus | null;
  initialSection?: 'identity' | 'pin';
  onUpdated: () => void;
};

export function PortalIdentityPinDialog({
  open,
  onOpenChange,
  token,
  portalUrl,
  identity,
  recoveryPin,
  initialSection,
  onUpdated,
}: PortalIdentityPinDialogProps) {
  const { t } = usePortalMessages();
  const canEditIdentity = identity ? identity.canEditIdentity !== false : false;

  const [baseName, setBaseName] = useState<string>('');
  const [nameSuffix, setNameSuffix] = useState<string>('');
  const [identityError, setIdentityError] = useState<string | null>(null);
  const [identitySaved, setIdentitySaved] = useState<boolean>(false);
  const [identitySaving, setIdentitySaving] = useState<boolean>(false);

  const [pinValue, setPinValue] = useState<string>('');
  const [pinConfirm, setPinConfirm] = useState<string>('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinSaved, setPinSaved] = useState<boolean>(false);
  const [pinSaving, setPinSaving] = useState<boolean>(false);
  const [pinClearing, setPinClearing] = useState<boolean>(false);

  const [copied, setCopied] = useState<boolean>(false);
  const wasOpenRef = useRef<boolean>(false);
  const lastTokenRef = useRef<string>(token);
  const identityOpRef = useRef<{ key: string; id: string } | null>(null);
  const pinOpRef = useRef<{ key: string; id: string } | null>(null);
  const activeCtrlRef = useRef<AbortController | null>(null);

  useEffect(() => () => { activeCtrlRef.current?.abort(); }, []);

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    const tokenChangedWhileOpen = open && lastTokenRef.current !== token;
    wasOpenRef.current = open;
    lastTokenRef.current = token;
    if (!justOpened && !tokenChangedWhileOpen) return;
    setIdentityError(null);
    setIdentitySaved(false);
    setPinError(null);
    setPinSaved(false);
    setPinValue('');
    setPinConfirm('');
    setCopied(false);
    setBaseName(identity?.baseName ?? '');
    setNameSuffix(identity?.nameSuffix ?? '');
  }, [open, token, identity]);

  const pinStatusText = useMemo(() => {
    if (!recoveryPin) return t('pinStatusUnset');
    if (recoveryPin.locked) return t('pinStatusLocked');
    return recoveryPin.enabled ? t('pinStatusSet') : t('pinStatusUnset');
  }, [recoveryPin, t]);

  const pinStatusTone: 'ok' | 'warn' | 'muted' = useMemo(() => {
    if (!recoveryPin) return 'muted';
    if (recoveryPin.locked) return 'warn';
    return recoveryPin.enabled ? 'ok' : 'muted';
  }, [recoveryPin]);

  const handleIdentitySave = useCallback(async () => {
    if (!canEditIdentity) return;
    const trimmed = baseName.trim();
    if (!trimmed) {
      setIdentityError(t('identityErrNameLength'));
      return;
    }
    const suffix = nameSuffix.trim() || null;
    const payloadKey = JSON.stringify({ baseName: trimmed, nameSuffix: suffix });
    const opId = identityOpRef.current?.key === payloadKey
      ? identityOpRef.current.id
      : (identityOpRef.current = { key: payloadKey, id: operationId() }).id;
    setIdentityError(null);
    setIdentitySaved(false);
    setIdentitySaving(true);
    activeCtrlRef.current?.abort();
    const ctrl = new AbortController();
    activeCtrlRef.current = ctrl;
    try {
      await updateCustomerPortalIdentity(
        token,
        opId,
        { baseName: trimmed, nameSuffix: suffix },
        ctrl.signal,
      );
      if (ctrl.signal.aborted) return;
      identityOpRef.current = null;
      setIdentitySaved(true);
      onUpdated();
    } catch (err) {
      if (ctrl.signal.aborted) return;
      const message = err instanceof Error ? err.message : t('identityErrUpdateFallback');
      setIdentityError(message);
    } finally {
      if (!ctrl.signal.aborted) setIdentitySaving(false);
    }
  }, [baseName, canEditIdentity, nameSuffix, onUpdated, t, token]);

  const handlePinSave = useCallback(async () => {
    if (!/^[0-9]{6}$/.test(pinValue)) {
      setPinError(t('intakeErrPinFormat'));
      return;
    }
    if (pinValue !== pinConfirm) {
      setPinError(t('pinErrMismatch'));
      return;
    }
    const payloadKey = `set:${pinValue}`;
    const opId = pinOpRef.current?.key === payloadKey
      ? pinOpRef.current.id
      : (pinOpRef.current = { key: payloadKey, id: operationId() }).id;
    setPinError(null);
    setPinSaved(false);
    setPinSaving(true);
    activeCtrlRef.current?.abort();
    const ctrl = new AbortController();
    activeCtrlRef.current = ctrl;
    try {
      await setCustomerPortalRecoveryPin(token, opId, pinValue, ctrl.signal);
      if (ctrl.signal.aborted) return;
      pinOpRef.current = null;
      setPinSaved(true);
      setPinValue('');
      setPinConfirm('');
      onUpdated();
    } catch (err) {
      if (ctrl.signal.aborted) return;
      const message = err instanceof Error ? err.message : t('intakeErrPinSaveFallback');
      setPinError(message);
    } finally {
      if (!ctrl.signal.aborted) setPinSaving(false);
    }
  }, [onUpdated, pinConfirm, pinValue, t, token]);

  const handlePinClear = useCallback(async () => {
    const payloadKey = 'clear';
    const opId = pinOpRef.current?.key === payloadKey
      ? pinOpRef.current.id
      : (pinOpRef.current = { key: payloadKey, id: operationId() }).id;
    setPinError(null);
    setPinSaved(false);
    setPinClearing(true);
    activeCtrlRef.current?.abort();
    const ctrl = new AbortController();
    activeCtrlRef.current = ctrl;
    try {
      await setCustomerPortalRecoveryPin(token, opId, null, ctrl.signal);
      if (ctrl.signal.aborted) return;
      pinOpRef.current = null;
      setPinSaved(true);
      onUpdated();
    } catch (err) {
      if (ctrl.signal.aborted) return;
      const message = err instanceof Error ? err.message : t('pinErrClearFallback');
      setPinError(message);
    } finally {
      if (!ctrl.signal.aborted) setPinClearing(false);
    }
  }, [onUpdated, t, token]);

  const handleCopy = useCallback(async () => {
    if (!portalUrl) return;
    const ok = await copyToClipboard(portalUrl);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  }, [portalUrl]);

  const focusPin = initialSection === 'pin';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent scrollable size="md" className="cpi-sheet-dialog" closeLabel={t('identityDialogCloseAria')}>
        <DialogCompactHeader className="cpi-sheet-dialog__header">
          <DialogTitle>{t('identityDialogTitle')}</DialogTitle>
          <DialogDescription className="cpi-sheet-dialog__description">
            {t('identityDialogDesc')}
          </DialogDescription>
        </DialogCompactHeader>

        <DialogScrollBody className="cpi-sheet-dialog__body">
          <div className="cpi-sheet">
            <section className="cpi-sheet__section" aria-label={t('identitySectionTitle')}>
                <h3 className="cpi-sheet__heading">
                  <UserCheck size={16} aria-hidden="true" />
                  {t('identitySectionTitle')}
                </h3>
                {identity ? (
                  <div className="cpi-sheet__row">
                    <span className="cpi-sheet__note">{t('identityCurrentDisplayName')}</span>
                    <span className="cpi-current-name">{identity.displayName}</span>
                  </div>
                ) : null}

                {identity?.hasCollision && identity.nameSuffix ? (
                  <div className="cpi-alert cpi-alert--info" role="status">
                    <Tag size={16} aria-hidden="true" className="cpi-alert__icon" />
                    <div className="cpi-alert__body">
                      {t('identityCollisionPrefix')}
                      <strong> #{identity.nameSuffix}</strong>
                      {t('identityCollisionSuffix')}
                    </div>
                  </div>
                ) : null}

                {!canEditIdentity ? (
                  <div className="cpi-alert cpi-alert--warn" role="status">
                    <Lock size={16} aria-hidden="true" className="cpi-alert__icon" />
                    <div className="cpi-alert__body">{t('identityEditLockedNote')}</div>
                  </div>
                ) : null}

                <div className="cpi-field">
                  <label htmlFor="cpi-identity-basename" className="cpi-field__label">{t('intakeCustomerNameLabel')}</label>
                  <input
                    id="cpi-identity-basename"
                    className="cpi-input"
                    type="text"
                    value={baseName}
                    onChange={e => setBaseName(e.currentTarget.value)}
                    maxLength={200}
                    disabled={!canEditIdentity || identitySaving}
                    autoComplete="nickname"
                  />
                </div>

                <div className="cpi-field">
                  <label htmlFor="cpi-identity-suffix" className="cpi-field__label">{t('identitySuffixLabel')}</label>
                  <div className="cpi-input-group">
                    <span className="cpi-input-group__prefix" aria-hidden="true">#</span>
                    <input
                      id="cpi-identity-suffix"
                      className="cpi-input cpi-input-group__input cpi-input-group__input--with-prefix"
                      type="text"
                      value={nameSuffix}
                      onChange={e => setNameSuffix(e.currentTarget.value)}
                      maxLength={16}
                      placeholder={t('identitySuffixPlaceholder')}
                      disabled={!canEditIdentity || identitySaving}
                      autoComplete="off"
                    />
                  </div>
                  <span className="cpi-field__hint">
                    {t('identitySuffixHint')}
                  </span>
                </div>

                {identityError ? (
                  <div className="cpi-alert cpi-alert--danger" role="alert">
                    <AlertTriangle size={16} aria-hidden="true" className="cpi-alert__icon" />
                    <div className="cpi-alert__body">{identityError}</div>
                  </div>
                ) : null}

                {identitySaved ? (
                  <div className="cpi-alert cpi-alert--ok" role="status">
                    <Check size={16} aria-hidden="true" className="cpi-alert__icon" />
                    <div className="cpi-alert__body">{t('identitySavedNote')}</div>
                  </div>
                ) : null}

                <div className="cpi-card__actions">
                  <button
                    type="button"
                    className="cpi-btn cpi-btn--primary"
                    onClick={handleIdentitySave}
                    disabled={!canEditIdentity || identitySaving}
                  >
                    {identitySaving ? t('intakeSaving') : t('identitySaveBtn')}
                  </button>
                </div>
              </section>

            <section className="cpi-sheet__section" aria-label={recoveryPin?.fromPublicIntake ? t('pinSectionTitleIntake') : t('pinSectionTitleDirect')}>
              <h3 className="cpi-sheet__heading">
                <KeyRound size={16} aria-hidden="true" />
                {recoveryPin?.fromPublicIntake ? t('pinSectionTitleIntake') : t('pinSectionTitleDirect')}
              </h3>

              {recoveryPin?.fromPublicIntake ? (
                <div className="cpi-sheet__row">
                  <span className="cpi-sheet__note">{t('pinCurrentStatusLabel')}</span>
                  <span
                    className={`cpi-pill ${
                      pinStatusTone === 'ok'
                        ? 'cpi-pill--ok'
                        : pinStatusTone === 'warn'
                        ? 'cpi-pill--warn'
                        : 'cpi-pill--muted'
                    }`}
                    style={{ alignSelf: 'flex-start' }}
                  >
                    <ShieldCheck size={12} aria-hidden="true" />
                    {pinStatusText}
                  </span>
                </div>
              ) : null}

              <div className="cpi-field">
                <label className="cpi-field__label">{t('intakeYourLinkLabel')}</label>
                <div className="cpi-url-box" aria-label={t('intakeLinkUrlAria')}>
                  <span className="cpi-url-box__text">{portalUrl || '—'}</span>
                </div>
                <div className="cpi-card__actions">
                  <button
                    type="button"
                    className="cpi-btn cpi-btn--secondary cpi-btn--sm"
                    onClick={handleCopy}
                    disabled={!portalUrl}
                  >
                    {copied ? (
                      <>
                        <Check size={14} aria-hidden="true" />
                        {t('intakeCopied')}
                      </>
                    ) : (
                      <>
                        <Copy size={14} aria-hidden="true" />
                        {t('intakeCopyLink')}
                      </>
                    )}
                  </button>
                </div>
                {!recoveryPin?.fromPublicIntake ? (
                  <span className="cpi-field__hint">
                    {t('pinDirectLinkHint')}
                  </span>
                ) : null}
              </div>

              {recoveryPin?.fromPublicIntake ? (
                <>
                  <div className="cpi-field">
                    <label htmlFor="cpi-dialog-pin" className="cpi-field__label">{t('pinDialogInputLabel')}</label>
                    <input
                      id="cpi-dialog-pin"
                      className="cpi-input cpi-input--pin"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      pattern="[0-9]{6}"
                      value={pinValue}
                      onChange={e => setPinValue(sanitizeDigits(e.currentTarget.value, 6))}
                      placeholder="••••••"
                      disabled={pinSaving}
                      autoFocus={focusPin}
                    />
                  </div>

                  <div className="cpi-field">
                    <label htmlFor="cpi-dialog-pin-confirm" className="cpi-field__label">{t('pinDialogConfirmLabel')}</label>
                    <input
                      id="cpi-dialog-pin-confirm"
                      className="cpi-input cpi-input--pin"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      pattern="[0-9]{6}"
                      value={pinConfirm}
                      onChange={e => setPinConfirm(sanitizeDigits(e.currentTarget.value, 6))}
                      placeholder="••••••"
                      disabled={pinSaving}
                    />
                    <span className="cpi-field__hint">
                      {t('pinDialogHint')}
                    </span>
                  </div>

                  {pinError ? (
                    <div className="cpi-alert cpi-alert--danger" role="alert">
                      <AlertTriangle size={16} aria-hidden="true" className="cpi-alert__icon" />
                      <div className="cpi-alert__body">{pinError}</div>
                    </div>
                  ) : null}

                  {pinSaved ? (
                    <div className="cpi-alert cpi-alert--ok" role="status">
                      <Check size={16} aria-hidden="true" className="cpi-alert__icon" />
                      <div className="cpi-alert__body">{t('pinDialogSavedNote')}</div>
                    </div>
                  ) : null}

                  <div className="cpi-card__actions">
                    <button
                      type="button"
                      className="cpi-btn cpi-btn--primary"
                      onClick={handlePinSave}
                      disabled={pinSaving || pinValue.length !== 6 || pinConfirm.length !== 6}
                    >
                      {pinSaving ? t('intakeSaving') : recoveryPin?.enabled ? t('pinDialogUpdateBtn') : t('intakeSavePinBtn')}
                    </button>
                    {recoveryPin?.enabled ? (
                      <button
                        type="button"
                        className="cpi-btn cpi-btn--danger"
                        onClick={handlePinClear}
                        disabled={pinClearing}
                      >
                        <RotateCcw size={14} aria-hidden="true" />
                        {pinClearing ? t('pinDialogClearBusy') : t('pinDialogClearBtn')}
                      </button>
                    ) : null}
                  </div>
                </>
              ) : null}
            </section>
          </div>
        </DialogScrollBody>

        <DialogStickyFooter className="cpi-sheet-dialog__footer">
          <Button onClick={() => onOpenChange(false)}>
            {t('pinDialogDoneBtn')}
          </Button>
        </DialogStickyFooter>
      </DialogContent>
    </Dialog>
  );
}

export default PortalIdentityPinDialog;
