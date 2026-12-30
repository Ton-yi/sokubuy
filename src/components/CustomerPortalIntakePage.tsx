import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  Copy,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Loader2,
  MapPin,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  UserCheck,
} from 'lucide-react';

import { AppearanceSwitcher } from '../ui/index.ts';
import LanguageSwitcher from './LanguageSwitcher.tsx';
import { PortalNoticeImages } from './PortalNoticeImages.tsx';
import { SafeMarkdown } from './SafeMarkdown.tsx';
import { type SupportedLocale } from '../i18n/index.ts';
import { getPortalTranslator, localizePortalIntakeError, stripPortalLangQuery, usePortalMessages } from '../i18n/portal.ts';
import {
  buildCustomerPortalUrl,
  formatCustomerPortalHash,
  getCustomerPortalAnonClient,
} from '../lib/customer-portal.ts';
import { operationId } from '../lib/id.ts';
import {
  claimCustomerPortalIntakeLink,
  clearRememberedIntakeClaim,
  getOrCreateIntakeVisitorKey,
  loadCustomerPortalIntakeSnapshot,
  markIntakeWelcomeBanner,
  parseCustomerPortalIntakeHash,
  readRememberedIntakeClaim,
  recoverCustomerPortalIntakeLink,
  setCustomerPortalRecoveryPin,
  writeRememberedIntakeClaim,
} from '../lib/customer-portal-intake.ts';
import type {
  CustomerPortalIntakeClaimResult,
  CustomerPortalIntakeRecoverResult,
  CustomerPortalIntakeSnapshot,
  RememberedIntakeClaim,
} from '../lib/customer-portal-intake.ts';

import { PriorityDisplayStyleProvider } from '../lib/priority-display-style.ts';
import './customer-portal-intake.css';

type Tab = 'claim' | 'recover';

type ClaimSuccess = Extract<CustomerPortalIntakeClaimResult, { ok: true }>;

export type CustomerPortalIntakePageProps = {
  hash: string;
  /** Initial-state overrides for server-side render tests. Production passes only `hash`. */
  initialSnapshot?: CustomerPortalIntakeSnapshot | null;
  initialClaimResult?: ClaimSuccess | null;
  initialRemembered?: RememberedIntakeClaim | null;
};

type ClaimPayloadSnapshot = {
  key: string;
  id: string;
};

type CopyState = 'idle' | 'copied';

function describeUnavailable(reason: CustomerPortalIntakeSnapshot['unavailableReason'], locale: SupportedLocale): string {
  const t = getPortalTranslator(locale);
  switch (reason) {
    case 'event_closed':
      return t('intakeUnavailableEventClosed');
    case 'claim_limit_reached':
      return t('intakeUnavailableClaimLimit');
    case 'visit_limit_reached':
      return t('intakeUnavailableVisitLimit');
    default:
      return t('intakeUnavailableDefault');
  }
}

function formatClaimQuota(snapshot: CustomerPortalIntakeSnapshot, locale: SupportedLocale): { text: string; full: boolean } | null {
  if (snapshot.maxClaims <= 0) return null;
  const t = getPortalTranslator(locale);
  const remaining = Math.max(0, snapshot.maxClaims - snapshot.claimCount);
  if (remaining === 0) return { text: t('intakeQuotaFull'), full: true };
  return { text: t('intakeQuotaRemaining', { remaining, max: snapshot.maxClaims }), full: false };
}

/** When new claims are closed, open on recovery: it is the only thing a returning client can still do. */
function defaultTab(snapshot: CustomerPortalIntakeSnapshot): Tab {
  return !snapshot.available && snapshot.canRecoverExisting ? 'recover' : 'claim';
}

/**
 * Calendar date + weekday in Asia/Tokyo. The snapshot carries only the open days, not the full event
 * schedule, so a "Day N" label here could be wrong and must not be shown.
 */
function formatScopeCalendarDay(day: string, locale: SupportedLocale): string {
  const match = /^\d{4}-(\d{2})-(\d{2})$/u.exec(day);
  if (!match) return day;
  const date = new Date(`${day}T00:00:00+09:00`);
  if (Number.isNaN(date.getTime())) return day;
  const intlLocale = locale === 'ja' ? 'ja-JP' : locale === 'en' ? 'en-US' : 'zh-CN';
  const weekday = new Intl.DateTimeFormat(intlLocale, { weekday: 'short', timeZone: 'Asia/Tokyo' }).format(date);
  if (locale === 'en') {
    const monthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'Asia/Tokyo' }).format(date);
    return `${monthDay} (${weekday})`;
  }
  const monthDay = `${match[1]}/${match[2]}`;
  return locale === 'ja' ? `${monthDay}(${weekday})` : `${monthDay}（${weekday}）`;
}

/** One-line summary of the open days and halls, or null when the link accepts everything. */
function describeOpenRange(snapshot: CustomerPortalIntakeSnapshot, locale: SupportedLocale): string | null {
  const t = getPortalTranslator(locale);
  const days = (snapshot.allowedEventDays ?? []).filter(Boolean);
  const hallsRestricted = Array.isArray(snapshot.allowedHalls);
  if (days.length === 0 && !hallsRestricted) return null;

  const listSeparator = locale === 'en' ? ', ' : '、';
  const parts: string[] = [];
  if (days.length > 0) parts.push(days.map(day => formatScopeCalendarDay(day, locale)).join(listSeparator));
  if (hallsRestricted) {
    // Name each venue once, however many of its halls are open.
    const hallsByVenue = new Map<string, string[]>();
    for (const hall of snapshot.allowedHalls ?? []) {
      hallsByVenue.set(hall.venueName, [...(hallsByVenue.get(hall.venueName) ?? []), hall.name]);
    }
    const venues = [...hallsByVenue].map(([venue, halls]) => [venue, halls.join(listSeparator)].filter(Boolean).join(' · '));
    parts.push(venues.length > 0 ? venues.join(' / ') : t('intakeScopeNoAvailableHalls'));
  }
  return `${t('intakeOpenRangePrefix')}${parts.join(' · ')}`;
}

/**
 * On a collision the server's `customerName` already ends in " #suffix". The suffix is shown as its own
 * badge, so take it off the name here to avoid printing it twice.
 */
function splitHandoffName(result: ClaimSuccess): { name: string; suffix: string | null } {
  if (!result.hasCollision || !result.nameSuffix) return { name: result.customerName, suffix: null };
  const tail = `#${result.nameSuffix}`;
  const name = result.customerName.endsWith(tail)
    ? result.customerName.slice(0, -tail.length).trimEnd()
    : result.customerName;
  return { name: name || result.customerName, suffix: result.nameSuffix };
}

async function copyTextWithFallback(text: string): Promise<boolean> {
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

export function CustomerPortalIntakePage({
  hash,
  initialSnapshot,
  initialClaimResult,
  initialRemembered,
}: CustomerPortalIntakePageProps) {
  const { locale, t } = usePortalMessages();
  const token = useMemo(() => parseCustomerPortalIntakeHash(stripPortalLangQuery(hash)), [hash]);
  const hasInitialSnapshot = initialSnapshot !== undefined;
  const [snapshot, setSnapshot] = useState<CustomerPortalIntakeSnapshot | null>(initialSnapshot ?? null);
  const [loading, setLoading] = useState<boolean>(!hasInitialSnapshot);
  const [loadErrorCause, setLoadErrorCause] = useState<unknown>(null);
  const loadError = loadErrorCause === null ? null : localizePortalIntakeError(loadErrorCause, locale, 'intakeLoadErrorFallback');
  const [remembered, setRemembered] = useState<RememberedIntakeClaim | null>(initialRemembered ?? null);
  const [tab, setTab] = useState<Tab>(initialSnapshot ? defaultTab(initialSnapshot) : 'claim');
  const [claimResult, setClaimResult] = useState<ClaimSuccess | null>(initialClaimResult ?? null);

  // Claim form state
  const [claimName, setClaimName] = useState<string>('');
  const [claimVerification, setClaimVerification] = useState<string>('');
  const [claimShowPasscode, setClaimShowPasscode] = useState<boolean>(false);
  const [claimSubmitting, setClaimSubmitting] = useState<boolean>(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const claimPayloadRef = useRef<ClaimPayloadSnapshot | null>(null);

  // Recover form state
  const [recoverName, setRecoverName] = useState<string>('');
  const [recoverPin, setRecoverPin] = useState<string>('');
  const [recoverVerification, setRecoverVerification] = useState<string>('');
  const [recoverShowPasscode, setRecoverShowPasscode] = useState<boolean>(false);
  const [recoverSubmitting, setRecoverSubmitting] = useState<boolean>(false);
  const [recoverError, setRecoverError] = useState<string | null>(null);
  const [recoverRedirecting, setRecoverRedirecting] = useState<boolean>(false);

  // Copy / PIN feedback
  const [resumeCopy, setResumeCopy] = useState<CopyState>('idle');
  const [handoffCopy, setHandoffCopy] = useState<CopyState>('idle');
  const [handoffPin, setHandoffPin] = useState<string>('');
  const [handoffPinSaving, setHandoffPinSaving] = useState<boolean>(false);
  const [handoffPinError, setHandoffPinError] = useState<string | null>(null);
  const [handoffPinSaved, setHandoffPinSaved] = useState<boolean>(false);
  const [pinExpanded, setPinExpanded] = useState<boolean>(false);
  const pinTriggerRef = useRef<HTMLButtonElement | null>(null);
  const actionCtrlRef = useRef<AbortController | null>(null);
  const handoffPinOpRef = useRef<{ key: string; id: string } | null>(null);

  useEffect(() => () => { actionCtrlRef.current?.abort(); }, []);

  useEffect(() => { setPinExpanded(false); }, [claimResult]);

  const [pathname, setPathname] = useState<string>(() => {
    if (typeof window === 'undefined') return '/';
    return window.location.pathname || '/';
  });
  const [origin, setOrigin] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    return window.location.origin;
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    setPathname(window.location.pathname || '/');
    setOrigin(window.location.origin);
  }, [locale]);

  // Load snapshot.
  useEffect(() => {
    if (hasInitialSnapshot) return;
    if (!token) {
      setSnapshot(null);
      setLoading(false);
      setLoadErrorCause(null);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    setLoadErrorCause(null);
    setSnapshot(null);
    const visitorKey = getOrCreateIntakeVisitorKey(token);
    loadCustomerPortalIntakeSnapshot(token, visitorKey, ctrl.signal)
      .then(snap => {
        if (ctrl.signal.aborted) return;
        setSnapshot(snap);
        setTab(defaultTab(snap));
        try {
          const found = readRememberedIntakeClaim(snap.intakeId);
          setRemembered(found);
        } catch {
          setRemembered(null);
        }
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return;
        setLoadErrorCause(err);
      })
      .finally(() => {
        if (ctrl.signal.aborted) return;
        setLoading(false);
      });
    return () => ctrl.abort();
  }, [hasInitialSnapshot, token]);

  // Hero visibility: never surface the event name when the link hides it.
  const shouldShowTeamName = Boolean(snapshot?.showTeamName && snapshot?.teamName);
  const shouldShowEventName = snapshot?.showEventName !== false && Boolean(snapshot?.eventName);
  const heroTitle = shouldShowEventName ? snapshot?.eventName : (snapshot?.label || t('intakeDefaultHeroTitle'));
  const showLabelPill = Boolean(snapshot?.label) && shouldShowEventName;

  const pageTitle = !snapshot
    ? null
    : shouldShowEventName
      ? t('intakePageTitleEvent', { eventName: snapshot.eventName })
      : snapshot.label
        ? t('intakePageTitleLabel', { label: snapshot.label })
        : t('intakePageTitleDefault');

  useEffect(() => {
    if (!pageTitle || typeof document === 'undefined') return;
    const previousTitle = document.title;
    document.title = pageTitle;
    return () => {
      document.title = previousTitle;
    };
  }, [pageTitle]);

  const supabaseClient = useMemo(() => {
    try {
      return getCustomerPortalAnonClient() ?? null;
    } catch {
      return null;
    }
  }, []);

  const currentPathname = typeof window !== 'undefined' ? (window.location.pathname || '/') : pathname;

  const resumePortalUrl = useMemo(() => {
    if (!remembered || !origin) return '';
    try {
      return buildCustomerPortalUrl(origin, currentPathname, remembered.token);
    } catch {
      return '';
    }
  }, [remembered, origin, currentPathname, locale]);

  const claimPortalUrl = useMemo(() => {
    if (!claimResult || !origin) return '';
    try {
      return buildCustomerPortalUrl(origin, currentPathname, claimResult.token);
    } catch {
      return '';
    }
  }, [claimResult, origin, currentPathname, locale]);

  const handleResumeNavigate = useCallback(() => {
    if (!remembered || typeof window === 'undefined') return;
    window.location.hash = formatCustomerPortalHash(remembered.token);
  }, [remembered]);

  const handleResumeCopy = useCallback(async () => {
    if (!resumePortalUrl) return;
    const ok = await copyTextWithFallback(resumePortalUrl);
    if (ok) {
      setResumeCopy('copied');
      window.setTimeout(() => setResumeCopy('idle'), 1800);
    }
  }, [resumePortalUrl]);

  const handleResumeClear = useCallback(() => {
    if (!snapshot) return;
    clearRememberedIntakeClaim(snapshot.intakeId);
    setRemembered(null);
  }, [snapshot]);

  const handleClaimSubmit = useCallback(async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!token || !snapshot) return;
    const trimmedName = claimName.trim();
    if (!trimmedName) {
      setClaimError(t('intakeErrNameRequired'));
      return;
    }
    const verificationInput = snapshot.verificationMode === 'none' ? null : claimVerification.trim();
    if (snapshot.verificationMode === 'passcode' && !verificationInput) {
      setClaimError(t('intakeErrPasscodeRequired'));
      return;
    }
    if (snapshot.verificationMode === 'qa' && !verificationInput) {
      setClaimError(t('intakeErrQaRequired'));
      return;
    }
    const payloadKey = JSON.stringify({ name: trimmedName, verification: verificationInput ?? null });
    let opId: string;
    if (claimPayloadRef.current && claimPayloadRef.current.key === payloadKey) {
      opId = claimPayloadRef.current.id;
    } else {
      opId = operationId();
      claimPayloadRef.current = { key: payloadKey, id: opId };
    }
    setClaimError(null);
    setClaimSubmitting(true);
    const ctrl = new AbortController();
    try {
      const visitorKey = getOrCreateIntakeVisitorKey(token);
      const res = await claimCustomerPortalIntakeLink(
        token,
        opId,
        {
          customerName: trimmedName,
          verificationInput,
          visitorKey,
        },
        ctrl.signal,
      );
      if (res.ok) {
        try {
          writeRememberedIntakeClaim(snapshot.intakeId, {
            token: res.token,
            linkId: res.linkId,
            customerName: res.customerName,
            baseName: res.baseName,
            nameSuffix: res.nameSuffix,
            claimedAt: new Date().toISOString(),
          });
        } catch {
          // ignore storage errors
        }
        try {
          markIntakeWelcomeBanner(res.linkId);
        } catch {
          // ignore
        }
        setClaimResult(res);
        claimPayloadRef.current = null;
      } else if (res.reason === 'verification_failed') {
        setClaimError(t('intakeErrVerifyFailed'));
        claimPayloadRef.current = null;
      } else if (res.reason === 'rate_limited') {
        const wait = res.retryAfterSeconds ?? 60;
        setClaimError(t('intakeErrRateLimited', { seconds: wait }));
      }
    } catch (err) {
      setClaimError(localizePortalIntakeError(err, locale, 'intakeErrClaimFallback'));
    } finally {
      setClaimSubmitting(false);
    }
  }, [claimName, claimVerification, locale, snapshot, t, token]);

  const handleRecoverSubmit = useCallback(async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!token || !snapshot) return;
    const trimmedName = recoverName.trim();
    if (!trimmedName) {
      setRecoverError(t('intakeErrNameRequired'));
      return;
    }
    if (!/^[0-9]{6}$/.test(recoverPin)) {
      setRecoverError(t('intakeErrPinFormat'));
      return;
    }
    const verificationInput = snapshot.verificationMode === 'none' ? null : recoverVerification.trim();
    if (snapshot.verificationMode === 'passcode' && !verificationInput) {
      setRecoverError(t('intakeErrPasscodeRequired'));
      return;
    }
    if (snapshot.verificationMode === 'qa' && !verificationInput) {
      setRecoverError(t('intakeErrQaRequired'));
      return;
    }
    setRecoverError(null);
    setRecoverSubmitting(true);
    actionCtrlRef.current?.abort();
    const ctrl = new AbortController();
    actionCtrlRef.current = ctrl;
    try {
      const visitorKey = getOrCreateIntakeVisitorKey(token);
      const res: CustomerPortalIntakeRecoverResult = await recoverCustomerPortalIntakeLink(
        token,
        {
          customerName: trimmedName,
          pin: recoverPin,
          verificationInput,
          visitorKey,
        },
        ctrl.signal,
      );
      if (ctrl.signal.aborted) return;
      if (res.ok) {
        try {
          writeRememberedIntakeClaim(snapshot.intakeId, {
            token: res.token,
            linkId: res.linkId,
            customerName: res.customerName,
            baseName: res.baseName,
            nameSuffix: res.nameSuffix ?? '',
            claimedAt: new Date().toISOString(),
          });
        } catch {
          // ignore storage errors
        }
        setRecoverRedirecting(true);
        if (typeof window !== 'undefined' && !ctrl.signal.aborted) {
          window.location.hash = formatCustomerPortalHash(res.token);
        }
      } else if (res.reason === 'invalid_credentials') {
        setRecoverError(
          snapshot.verificationMode === 'passcode'
            ? t('intakeErrRecoverPasscode')
            : snapshot.verificationMode === 'qa'
            ? t('intakeErrRecoverQa')
            : t('intakeErrRecoverDefault'),
        );
      } else if (res.reason === 'ambiguous_name') {
        setRecoverError(t('intakeErrAmbiguousName'));
      } else if (res.reason === 'rate_limited') {
        const wait = res.retryAfterSeconds ?? 60;
        setRecoverError(t('intakeErrRateLimited', { seconds: wait }));
      }
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setRecoverError(localizePortalIntakeError(err, locale, 'intakeErrRecoverFallback'));
    } finally {
      if (!ctrl.signal.aborted) setRecoverSubmitting(false);
    }
  }, [locale, recoverName, recoverPin, recoverVerification, snapshot, t, token]);

  const handleHandoffCopy = useCallback(async () => {
    if (!claimPortalUrl) return;
    const ok = await copyTextWithFallback(claimPortalUrl);
    if (ok) {
      setHandoffCopy('copied');
      window.setTimeout(() => setHandoffCopy('idle'), 1800);
    }
  }, [claimPortalUrl]);

  const handleEnterPortal = useCallback(() => {
    if (!claimResult || typeof window === 'undefined') return;
    window.location.hash = formatCustomerPortalHash(claimResult.token);
  }, [claimResult]);

  const handleHandoffPinSave = useCallback(async () => {
    if (!claimResult) return;
    if (!/^[0-9]{6}$/.test(handoffPin)) {
      setHandoffPinError(t('intakeErrPinFormat'));
      return;
    }
    const payloadKey = `${claimResult.linkId}:${handoffPin}`;
    const opId = handoffPinOpRef.current?.key === payloadKey
      ? handoffPinOpRef.current.id
      : (handoffPinOpRef.current = { key: payloadKey, id: operationId() }).id;
    setHandoffPinError(null);
    setHandoffPinSaving(true);
    actionCtrlRef.current?.abort();
    const ctrl = new AbortController();
    actionCtrlRef.current = ctrl;
    try {
      await setCustomerPortalRecoveryPin(claimResult.token, opId, handoffPin, ctrl.signal);
      if (ctrl.signal.aborted) return;
      handoffPinOpRef.current = null;
      setHandoffPinSaved(true);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setHandoffPinError(localizePortalIntakeError(err, locale, 'intakeErrPinSaveFallback'));
    } finally {
      if (!ctrl.signal.aborted) setHandoffPinSaving(false);
    }
  }, [claimResult, handoffPin, locale, t]);

  const handlePinCollapse = useCallback(() => {
    setPinExpanded(false);
    // The close button leaves with the panel, so hand focus back to the trigger.
    pinTriggerRef.current?.focus();
  }, []);

  const topbar = (
    <header className="cpi-topbar">
      <span className="cpi-brand" aria-label={t('brandShort')}>
        <img src="/icon.svg" alt="" aria-hidden="true" width={22} height={22} />
        <span>{t('brandShort')}</span>
      </span>
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flex: 'none' }} data-ui-root="" data-ui-scene="crisp">
        <LanguageSwitcher compact className="language-switcher--desktop-only" />
        <AppearanceSwitcher compact variant="popover" scene="crisp" side="bottom" align="end" />
      </div>
    </header>
  );

  const footer = (
    <footer className="cpi-footer">
      <span>{t('brandFooter')}</span>
    </footer>
  );

  // Invalid hash
  if (!token) {
    return (
      <div className="cpi-root" lang={locale}>
        {topbar}
        <main className="cpi-main">
          <div className="cpi-column">
            <section className="cpi-card cpi-card--invalid" role="alert">
              <h1 className="cpi-card__title">
                <AlertTriangle size={18} aria-hidden="true" style={{ verticalAlign: '-3px', marginRight: 6 }} />
                {t('intakeInvalidTitle')}
              </h1>
              <p className="cpi-card__subtitle">
                {t('intakeInvalidDesc')}
              </p>
            </section>
          </div>
        </main>
        {footer}
      </div>
    );
  }

  // Loading
  if (loading && !snapshot) {
    return (
      <div className="cpi-root" lang={locale}>
        {topbar}
        <main className="cpi-main">
          <div className="cpi-column">
            <section className="cpi-state" aria-busy="true" aria-live="polite">
              <Loader2 className="cpi-state__spinner" size={28} aria-hidden="true" />
              <span>{t('intakeLoading')}</span>
            </section>
          </div>
        </main>
        {footer}
      </div>
    );
  }

  // Load error
  if (loadError && !snapshot) {
    return (
      <div className="cpi-root" lang={locale}>
        {topbar}
        <main className="cpi-main">
          <div className="cpi-column">
            <section className="cpi-card cpi-card--invalid" role="alert">
              <h1 className="cpi-card__title">
                <AlertTriangle size={18} aria-hidden="true" style={{ verticalAlign: '-3px', marginRight: 6 }} />
                {t('intakeLoadFailTitle')}
              </h1>
              <p className="cpi-card__subtitle">{loadError}</p>
            </section>
          </div>
        </main>
        {footer}
      </div>
    );
  }

  if (!snapshot) return null;

  // Handoff screen takes over the page.
  if (claimResult) {
    const handoffName = splitHandoffName(claimResult);
    const linkCopied = handoffCopy === 'copied';
    return (
      <div className="cpi-root" lang={locale}>
        {topbar}
        <main className="cpi-main">
          <div className="cpi-column">
            <section className="cpi-handoff" aria-live="polite">
              <div className="cpi-handoff__header">
                <span className="cpi-handoff__spark" aria-hidden="true">
                  <Sparkles size={18} />
                </span>
                <h1 className="cpi-handoff__title">{t('intakeHandoffTitle')}</h1>
              </div>

              <div className="cpi-handoff__identity">
                <span className="cpi-handoff__identity-label">{t('intakeHandoffNameLabel')}</span>
                <div className="cpi-handoff__identity-row">
                  <span className="cpi-handoff__identity-name" title={claimResult.customerName}>{handoffName.name}</span>
                  {handoffName.suffix ? (
                    <span
                      className="cpi-pill cpi-pill--accent cpi-handoff__suffix"
                      title={t('intakeHandoffSuffixPill', { suffix: handoffName.suffix })}
                    >
                      {`#${handoffName.suffix}`}
                    </span>
                  ) : null}
                </div>
                {handoffName.suffix ? (
                  <span className="cpi-handoff__identity-note">{t('intakeHandoffCollisionInline')}</span>
                ) : null}
              </div>

              <div className="cpi-handoff__focal">
                <button
                  type="button"
                  className="cpi-btn cpi-btn--primary cpi-btn--block cpi-handoff__cta"
                  onClick={handleEnterPortal}
                >
                  {t('intakeEnterPortalBtn')}
                  <ArrowRight size={16} aria-hidden="true" />
                </button>
                <div className="cpi-link-bar">
                  <span
                    className="cpi-link-bar__url"
                    role="group"
                    aria-label={t('intakeLinkUrlAria')}
                    title={claimPortalUrl || undefined}
                  >
                    {claimPortalUrl || t('intakeLinkGenerating')}
                  </span>
                  <button
                    type="button"
                    className="cpi-btn cpi-btn--sm cpi-link-bar__copy"
                    data-copied={linkCopied || undefined}
                    aria-label={linkCopied ? undefined : t('intakeCopyLink')}
                    onClick={handleHandoffCopy}
                    disabled={!claimPortalUrl}
                  >
                    {linkCopied ? (
                      <>
                        <Check size={14} aria-hidden="true" />
                        {t('intakeCopied')}
                      </>
                    ) : (
                      <>
                        <Copy size={14} aria-hidden="true" />
                        {t('intakeCopyShort')}
                      </>
                    )}
                  </button>
                </div>
                <p className="cpi-link-bar__hint">{t('intakeLinkHint')}</p>
              </div>

              <div className="cpi-pin-disclosure" data-open={pinExpanded ? 'true' : 'false'}>
                <button
                  ref={pinTriggerRef}
                  type="button"
                  className="cpi-pin-disclosure__trigger"
                  aria-expanded={pinExpanded}
                  aria-controls="cpi-handoff-pin-panel"
                  onClick={() => setPinExpanded(v => !v)}
                >
                  <KeyRound size={15} aria-hidden="true" />
                  <span className="cpi-pin-disclosure__label">{t('intakePinOptionalHeading')}</span>
                  {handoffPinSaved ? (
                    <span className="cpi-pill cpi-pill--ok">
                      <Check size={12} aria-hidden="true" />
                      {t('pinStatusSet')}
                    </span>
                  ) : null}
                  <ChevronDown size={15} aria-hidden="true" className="cpi-pin-disclosure__chevron" />
                </button>
                {/* Collapsed rather than unmounted, so the height animates both ways. */}
                <div
                  id="cpi-handoff-pin-panel"
                  className="cpi-pin-disclosure__collapse"
                  aria-hidden={!pinExpanded}
                  inert={!pinExpanded}
                >
                  <div className="cpi-pin-disclosure__inner">
                    <div className="cpi-pin-disclosure__panel">
                      {handoffPinSaved ? (
                        <div className="cpi-alert cpi-alert--ok" role="status">
                          <Check size={16} aria-hidden="true" className="cpi-alert__icon" />
                          <div className="cpi-alert__body">{t('intakePinSavedNote')}</div>
                        </div>
                      ) : (
                        <>
                          <p className="cpi-pin-disclosure__desc">{t('intakePinOptionalDesc')}</p>
                          <div className="cpi-field">
                            <label htmlFor="cpi-handoff-pin" className="cpi-field__label">{t('intakePinFieldLabel')}</label>
                            <input
                              /* Addressable only while reachable; the folded-PIN test looks for this id. */
                              id={pinExpanded ? 'cpi-handoff-pin' : undefined}
                              className="cpi-input cpi-input--pin"
                              type="text"
                              inputMode="numeric"
                              autoComplete="one-time-code"
                              maxLength={6}
                              pattern="[0-9]{6}"
                              value={handoffPin}
                              onChange={e => setHandoffPin(sanitizeDigits(e.currentTarget.value, 6))}
                              placeholder="••••••"
                              aria-describedby="cpi-handoff-pin-hint"
                            />
                            <span id="cpi-handoff-pin-hint" className="cpi-field__hint">{t('intakePinHint')}</span>
                          </div>
                          {handoffPinError ? (
                            <div className="cpi-alert cpi-alert--danger" role="alert">
                              <AlertTriangle size={16} aria-hidden="true" className="cpi-alert__icon" />
                              <div className="cpi-alert__body">{handoffPinError}</div>
                            </div>
                          ) : null}
                        </>
                      )}
                      <div className="cpi-pin-disclosure__actions">
                        {handoffPinSaved ? null : (
                          <button
                            type="button"
                            className="cpi-btn cpi-btn--secondary cpi-pin-disclosure__save"
                            disabled={handoffPinSaving || handoffPin.length !== 6}
                            onClick={handleHandoffPinSave}
                          >
                            {handoffPinSaving ? (
                              <>
                                <Loader2 size={16} aria-hidden="true" className="cpi-state__spinner" />
                                {t('intakeSaving')}
                              </>
                            ) : (
                              <>
                                <ShieldCheck size={16} aria-hidden="true" />
                                {t('intakeSavePinBtn')}
                              </>
                            )}
                          </button>
                        )}
                        <button type="button" className="cpi-btn cpi-btn--ghost" onClick={handlePinCollapse}>
                          {t('intakePinCollapseBtn')}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </section>
          </div>
        </main>
        {footer}
      </div>
    );
  }

  const quota = formatClaimQuota(snapshot, locale);
  const scopeCaption = describeOpenRange(snapshot, locale);
  const isReadOnly = snapshot.accessMode === 'read_only';
  const hasMetaPills = showLabelPill || quota !== null || isReadOnly;
  const canSwitchTab = snapshot.available && snapshot.canRecoverExisting;
  const activeTab: Tab = canSwitchTab ? tab : defaultTab(snapshot);
  const unavailableNote = snapshot.available ? null : (
    <div className="cpi-alert cpi-alert--quiet" role="status">
      <Info size={16} aria-hidden="true" className="cpi-alert__icon" />
      <div className="cpi-alert__body">{describeUnavailable(snapshot.unavailableReason, locale)}</div>
    </div>
  );

  return (
    <PriorityDisplayStyleProvider mode={snapshot.eventPriorityMode} style={snapshot.priorityDisplayStyle} locale={locale}>
      <div className="cpi-root" lang={locale}>
      {topbar}
      <main className="cpi-main">
        <div className="cpi-column">
          {remembered ? (
            <section className="cpi-card cpi-card--resume" aria-label={t('intakeResumeAria')}>
              <h2 className="cpi-card__heading">
                <UserCheck size={16} aria-hidden="true" />
                <span>{t('intakeResumeTitle', { name: remembered.customerName })}</span>
              </h2>
              <div className="cpi-card__actions">
                <button
                  type="button"
                  className="cpi-btn cpi-btn--primary"
                  onClick={handleResumeNavigate}
                >
                  {t('intakeResumeEnterBtn')}
                  <ArrowRight size={16} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="cpi-btn cpi-btn--secondary"
                  onClick={handleResumeCopy}
                  disabled={!resumePortalUrl}
                >
                  {resumeCopy === 'copied' ? (
                    <>
                      <Check size={16} aria-hidden="true" />
                      {t('intakeCopied')}
                    </>
                  ) : (
                    <>
                      <Copy size={16} aria-hidden="true" />
                      {t('intakeCopyLink')}
                    </>
                  )}
                </button>
              </div>
              <button
                type="button"
                className="cpi-link-button"
                onClick={handleResumeClear}
              >
                {t('intakeResumeClearBtn')}
              </button>
            </section>
          ) : null}

          <section className="cpi-card cpi-card--unified" aria-labelledby="cpi-event-title">
            <div className="cpi-event">
              {shouldShowTeamName ? (
                <span className="cpi-event__team">{snapshot.teamName}</span>
              ) : null}
              <h1 id="cpi-event-title" className="cpi-card__title">{heroTitle}</h1>
              {hasMetaPills ? (
                <div className="cpi-event__pills">
                  {showLabelPill ? (
                    <span className="cpi-pill" title={t('intakeLabelPillTitle')}>{snapshot.label}</span>
                  ) : null}
                  {quota ? (
                    <span
                      className={quota.full ? 'cpi-pill cpi-pill--warn' : 'cpi-pill'}
                      title={t('intakeQuotaTitle')}
                    >
                      {quota.text}
                    </span>
                  ) : null}
                  {isReadOnly ? (
                    <span className="cpi-pill cpi-pill--muted" title={t('intakeAccessModeTitle')}>
                      <Eye size={12} aria-hidden="true" />
                      {t('intakeAccessReadOnly')}
                    </span>
                  ) : null}
                </div>
              ) : null}
              {scopeCaption ? (
                <p className="cpi-scope-caption">
                  <MapPin size={13} aria-hidden="true" />
                  <span>{scopeCaption}</span>
                </p>
              ) : null}
            </div>

            {snapshot.notice ? (
              <div className="cpi-notice" role="note">
                <span className="cpi-notice__label">
                  <Info size={14} aria-hidden="true" />
                  {t('intakeNoticeLabel')}
                </span>
                {snapshot.notice.title ? (
                  <h2 className="cpi-notice__title">{snapshot.notice.title}</h2>
                ) : null}
                {snapshot.notice.body ? (
                  <SafeMarkdown
                    content={snapshot.notice.body}
                    compact
                    headingOffset={2}
                    className="cpi-notice__markdown"
                  />
                ) : null}
                {snapshot.notice.images.length > 0 ? (
                  <PortalNoticeImages client={supabaseClient} kind="intake" token={token} images={snapshot.notice.images} />
                ) : null}
              </div>
            ) : null}

            {activeTab === 'claim' ? (
              unavailableNote ?? (
                <form key="claim" className="cpi-form" aria-label={t('intakeClaimSectionAria')} onSubmit={handleClaimSubmit} noValidate>
                  <div className="cpi-field">
                    <label htmlFor="cpi-claim-name" className="cpi-field__label">{t('intakeCustomerNameLabel')}</label>
                    <input
                      id="cpi-claim-name"
                      className="cpi-input"
                      type="text"
                      value={claimName}
                      onChange={e => setClaimName(e.currentTarget.value)}
                      placeholder={t('intakeClaimNamePlaceholder')}
                      maxLength={200}
                      autoComplete="nickname"
                      required
                    />
                  </div>

                  {snapshot.verificationMode === 'passcode' ? (
                    <div className="cpi-field">
                      <label htmlFor="cpi-claim-passcode" className="cpi-field__label">{t('intakePasscodeLabel')}</label>
                      <div className="cpi-input-group">
                        <input
                          id="cpi-claim-passcode"
                          className="cpi-input cpi-input-group__input cpi-input-group__input--with-toggle"
                          type={claimShowPasscode ? 'text' : 'password'}
                          value={claimVerification}
                          onChange={e => setClaimVerification(e.currentTarget.value)}
                          placeholder={t('intakePasscodePlaceholder')}
                          autoComplete="off"
                          required
                        />
                        <button
                          type="button"
                          className="cpi-input-group__toggle"
                          onClick={() => setClaimShowPasscode(v => !v)}
                          aria-label={claimShowPasscode ? t('intakeHidePasscodeAria') : t('intakeShowPasscodeAria')}
                        >
                          {claimShowPasscode ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {snapshot.verificationMode === 'qa' ? (
                    <>
                      <div className="cpi-qa" role="note">
                        <span className="cpi-qa__label">{t('intakeQaLabel')}</span>
                        <span>{snapshot.verificationQuestion}</span>
                      </div>
                      <div className="cpi-field">
                        <label htmlFor="cpi-claim-answer" className="cpi-field__label">{t('intakeQaAnswerLabel')}</label>
                        <input
                          id="cpi-claim-answer"
                          className="cpi-input"
                          type="text"
                          value={claimVerification}
                          onChange={e => setClaimVerification(e.currentTarget.value)}
                          placeholder={t('intakeQaAnswerPlaceholder')}
                          autoComplete="off"
                          required
                        />
                      </div>
                    </>
                  ) : null}

                  {claimError ? (
                    <div className="cpi-alert cpi-alert--danger" role="alert">
                      <AlertTriangle size={16} aria-hidden="true" className="cpi-alert__icon" />
                      <div className="cpi-alert__body">{claimError}</div>
                    </div>
                  ) : null}

                  <div className="cpi-submit-row">
                    <button
                      type="submit"
                      className="cpi-btn cpi-btn--primary cpi-btn--block"
                      disabled={claimSubmitting}
                    >
                      {claimSubmitting ? (
                        <>
                          <Loader2 size={16} aria-hidden="true" className="cpi-state__spinner" />
                          {t('intakeClaimSubmitting')}
                        </>
                      ) : (
                        <>
                          <Sparkles size={16} aria-hidden="true" />
                          {t('intakeClaimSubmitBtn')}
                        </>
                      )}
                    </button>
                  </div>
                </form>
              )
            ) : (
              <form key="recover" className="cpi-form" aria-label={t('intakeRecoverSectionAria')} onSubmit={handleRecoverSubmit} noValidate>
                {unavailableNote}
                <h2 className="cpi-card__heading">
                  <RotateCcw size={16} aria-hidden="true" />
                  <span>{t('intakeTabRecover')}</span>
                </h2>
                <div className="cpi-field">
                  <label htmlFor="cpi-recover-name" className="cpi-field__label">{t('intakeCustomerNameLabel')}</label>
                  <input
                    id="cpi-recover-name"
                    className="cpi-input"
                    type="text"
                    value={recoverName}
                    onChange={e => setRecoverName(e.currentTarget.value)}
                    placeholder={t('intakeRecoverNamePlaceholder')}
                    maxLength={220}
                    autoComplete="nickname"
                    required
                    aria-describedby="cpi-recover-name-hint"
                  />
                  <span id="cpi-recover-name-hint" className="cpi-field__hint">
                    {t('intakeRecoverNameHint')}
                  </span>
                </div>

                <div className="cpi-field">
                  <label htmlFor="cpi-recover-pin" className="cpi-field__label">{t('intakePinFieldLabel')}</label>
                  <input
                    id="cpi-recover-pin"
                    className="cpi-input cpi-input--pin"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    pattern="[0-9]{6}"
                    value={recoverPin}
                    onChange={e => setRecoverPin(sanitizeDigits(e.currentTarget.value, 6))}
                    placeholder="••••••"
                    required
                  />
                </div>

                {snapshot.verificationMode === 'passcode' ? (
                  <div className="cpi-field">
                    <label htmlFor="cpi-recover-passcode" className="cpi-field__label">{t('intakePasscodeLabel')}</label>
                    <div className="cpi-input-group">
                      <input
                        id="cpi-recover-passcode"
                        className="cpi-input cpi-input-group__input cpi-input-group__input--with-toggle"
                        type={recoverShowPasscode ? 'text' : 'password'}
                        value={recoverVerification}
                        onChange={e => setRecoverVerification(e.currentTarget.value)}
                        placeholder={t('intakePasscodePlaceholder')}
                        autoComplete="off"
                        required
                      />
                      <button
                        type="button"
                        className="cpi-input-group__toggle"
                        onClick={() => setRecoverShowPasscode(v => !v)}
                        aria-label={recoverShowPasscode ? t('intakeHidePasscodeAria') : t('intakeShowPasscodeAria')}
                      >
                        {recoverShowPasscode ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
                      </button>
                    </div>
                  </div>
                ) : null}

                {snapshot.verificationMode === 'qa' ? (
                  <>
                    <div className="cpi-qa" role="note">
                      <span className="cpi-qa__label">{t('intakeQaLabel')}</span>
                      <span>{snapshot.verificationQuestion}</span>
                    </div>
                    <div className="cpi-field">
                      <label htmlFor="cpi-recover-answer" className="cpi-field__label">{t('intakeQaAnswerLabel')}</label>
                      <input
                        id="cpi-recover-answer"
                        className="cpi-input"
                        type="text"
                        value={recoverVerification}
                        onChange={e => setRecoverVerification(e.currentTarget.value)}
                        placeholder={t('intakeQaAnswerPlaceholder')}
                        autoComplete="off"
                        required
                      />
                    </div>
                  </>
                ) : null}

                {recoverError ? (
                  <div className="cpi-alert cpi-alert--danger" role="alert">
                    <AlertTriangle size={16} aria-hidden="true" className="cpi-alert__icon" />
                    <div className="cpi-alert__body">{recoverError}</div>
                  </div>
                ) : null}

                {recoverRedirecting ? (
                  <div className="cpi-alert cpi-alert--ok" role="status">
                    <Check size={16} aria-hidden="true" className="cpi-alert__icon" />
                    <div className="cpi-alert__body">{t('intakeRecoverRedirecting')}</div>
                  </div>
                ) : null}

                <div className="cpi-submit-row">
                  <button
                    type="submit"
                    className="cpi-btn cpi-btn--primary cpi-btn--block"
                    disabled={recoverSubmitting || recoverRedirecting}
                  >
                    {recoverSubmitting ? (
                      <>
                        <Loader2 size={16} aria-hidden="true" className="cpi-state__spinner" />
                        {t('intakeRecoverSubmitting')}
                      </>
                    ) : (
                      <>
                        <KeyRound size={16} aria-hidden="true" />
                        {t('intakeRecoverSubmitBtn')}
                      </>
                    )}
                  </button>
                </div>
              </form>
            )}

            {canSwitchTab ? (
              <div className="cpi-card__footer">
                {/* One button for both directions, so keyboard focus survives the switch. */}
                <button
                  type="button"
                  className="cpi-link-button cpi-card__switch"
                  onClick={() => setTab(activeTab === 'claim' ? 'recover' : 'claim')}
                >
                  {activeTab === 'claim' ? t('intakeFooterToRecover') : t('intakeFooterToClaim')}
                </button>
              </div>
            ) : null}
          </section>
        </div>
      </main>
      {footer}
      </div>
    </PriorityDisplayStyleProvider>
  );
}

export default CustomerPortalIntakePage;
