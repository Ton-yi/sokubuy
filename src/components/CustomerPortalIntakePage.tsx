import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Copy,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Loader2,
  Lock,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  UserCheck,
} from 'lucide-react';

import { AppearanceSwitcher, SegmentedControl, SegmentedControlItem } from '../ui/index.ts';
import { PortalNoticeImages } from './PortalNoticeImages.tsx';
import { SafeMarkdown } from './SafeMarkdown.tsx';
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

import './customer-portal-intake.css';

export type CustomerPortalIntakePageProps = {
  hash: string;
};

type Tab = 'claim' | 'recover';

type ClaimSuccess = Extract<CustomerPortalIntakeClaimResult, { ok: true }>;

type ClaimPayloadSnapshot = {
  key: string;
  id: string;
};

type CopyState = 'idle' | 'copied';

function describeUnavailable(reason: CustomerPortalIntakeSnapshot['unavailableReason']): string {
  switch (reason) {
    case 'event_closed':
      return '活动已结束或已进入最终结算阶段，当前暂不开放新客户领取专属链接。';
    case 'claim_limit_reached':
      return '本招单入口名额已满，暂不开放新客户领取专属链接。';
    case 'visit_limit_reached':
      return '本招单入口访问人数已达上限，暂不开放新客户领取专属链接。';
    default:
      return '当前暂不开放新客户领取专属链接。';
  }
}

function formatClaimQuota(snapshot: CustomerPortalIntakeSnapshot): string | null {
  if (snapshot.maxClaims <= 0) return null;
  const remaining = Math.max(0, snapshot.maxClaims - snapshot.claimCount);
  if (remaining === 0) return '名额已满';
  return `剩余名额 ${remaining} / ${snapshot.maxClaims}`;
}

function describeVerificationMode(mode: CustomerPortalIntakeSnapshot['verificationMode']): string {
  if (mode === 'passcode') return '需口令验证';
  if (mode === 'qa') return '安全问答';
  return '免验证直领';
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

export function CustomerPortalIntakePage({ hash }: CustomerPortalIntakePageProps) {
  const token = useMemo(() => parseCustomerPortalIntakeHash(hash), [hash]);
  const [snapshot, setSnapshot] = useState<CustomerPortalIntakeSnapshot | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [remembered, setRemembered] = useState<RememberedIntakeClaim | null>(null);
  const [tab, setTab] = useState<Tab>('claim');
  const [claimResult, setClaimResult] = useState<ClaimSuccess | null>(null);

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
  const actionCtrlRef = useRef<AbortController | null>(null);
  const handoffPinOpRef = useRef<{ key: string; id: string } | null>(null);

  useEffect(() => () => { actionCtrlRef.current?.abort(); }, []);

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
  }, []);

  // Load snapshot.
  useEffect(() => {
    if (!token) {
      setSnapshot(null);
      setLoading(false);
      setLoadError(null);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    setLoadError(null);
    setSnapshot(null);
    const visitorKey = getOrCreateIntakeVisitorKey(token);
    loadCustomerPortalIntakeSnapshot(token, visitorKey, ctrl.signal)
      .then(snap => {
        if (ctrl.signal.aborted) return;
        setSnapshot(snap);
        if (!snap.available && snap.canRecoverExisting) {
          setTab('recover');
        } else {
          setTab('claim');
        }
        try {
          const found = readRememberedIntakeClaim(snap.intakeId);
          setRemembered(found);
        } catch {
          setRemembered(null);
        }
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return;
        const message = err instanceof Error ? err.message : '加载公开招单链接失败，请稍后重试。';
        setLoadError(message);
      })
      .finally(() => {
        if (ctrl.signal.aborted) return;
        setLoading(false);
      });
    return () => ctrl.abort();
  }, [token]);

  // Hero visibility: never surface the event name when the link hides it.
  const shouldShowTeamName = Boolean(snapshot?.showTeamName && snapshot?.teamName);
  const shouldShowEventName = snapshot?.showEventName !== false && Boolean(snapshot?.eventName);
  const heroTitle = shouldShowEventName ? snapshot?.eventName : (snapshot?.label || '活动需求登记');
  const showLabelPill = Boolean(snapshot?.label) && shouldShowEventName;

  const pageTitle = !snapshot
    ? null
    : shouldShowEventName
      ? `${snapshot.eventName} · 公开招单 · 即売会オーダーメイド`
      : snapshot.label
        ? `${snapshot.label} · 公开招单 · 即売会オーダーメイド`
        : '公开招单 · 即売会オーダーメイド';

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

  const resumePortalUrl = useMemo(() => {
    if (!remembered || !origin) return '';
    try {
      return buildCustomerPortalUrl(origin, pathname, remembered.token);
    } catch {
      return '';
    }
  }, [remembered, origin, pathname]);

  const claimPortalUrl = useMemo(() => {
    if (!claimResult || !origin) return '';
    try {
      return buildCustomerPortalUrl(origin, pathname, claimResult.token);
    } catch {
      return '';
    }
  }, [claimResult, origin, pathname]);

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
      setClaimError('请输入您的客户名称。');
      return;
    }
    const verificationInput = snapshot.verificationMode === 'none' ? null : claimVerification.trim();
    if (snapshot.verificationMode === 'passcode' && !verificationInput) {
      setClaimError('请输入主办方提供的领取口令。');
      return;
    }
    if (snapshot.verificationMode === 'qa' && !verificationInput) {
      setClaimError('请输入安全问题的正确答案。');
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
        setClaimError('验证信息不正确，请核对后重试。');
        claimPayloadRef.current = null;
      } else if (res.reason === 'rate_limited') {
        const wait = res.retryAfterSeconds ?? 60;
        setClaimError(`尝试过于频繁，请在 ${wait} 秒后再试。`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : '领取专属链接失败，请稍后重试。';
      setClaimError(message);
    } finally {
      setClaimSubmitting(false);
    }
  }, [claimName, claimVerification, snapshot, token]);

  const handleRecoverSubmit = useCallback(async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!token || !snapshot) return;
    const trimmedName = recoverName.trim();
    if (!trimmedName) {
      setRecoverError('请输入您的客户名称。');
      return;
    }
    if (!/^[0-9]{6}$/.test(recoverPin)) {
      setRecoverError('请输入 6 位数字找回码。');
      return;
    }
    const verificationInput = snapshot.verificationMode === 'none' ? null : recoverVerification.trim();
    if (snapshot.verificationMode === 'passcode' && !verificationInput) {
      setRecoverError('请输入主办方提供的领取口令。');
      return;
    }
    if (snapshot.verificationMode === 'qa' && !verificationInput) {
      setRecoverError('请输入安全问题的正确答案。');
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
            ? '客户名称、领取口令或 6 位找回码不正确，请核对后重试。'
            : snapshot.verificationMode === 'qa'
            ? '客户名称、安全问题答案或 6 位找回码不正确，请核对后重试。'
            : '客户名称或 6 位找回码不正确，请核对后重试。',
        );
      } else if (res.reason === 'ambiguous_name') {
        setRecoverError('该活动中存在多位同名客户，请在客户名后附加「#尾码」区分，例如：小明#A3F7。');
      } else if (res.reason === 'rate_limited') {
        const wait = res.retryAfterSeconds ?? 60;
        setRecoverError(`尝试过于频繁，请在 ${wait} 秒后再试。`);
      }
    } catch (err) {
      if (ctrl.signal.aborted) return;
      const message = err instanceof Error ? err.message : '找回专属链接失败，请稍后重试。';
      setRecoverError(message);
    } finally {
      if (!ctrl.signal.aborted) setRecoverSubmitting(false);
    }
  }, [recoverName, recoverPin, recoverVerification, snapshot, token]);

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
      setHandoffPinError('请输入 6 位数字找回码。');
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
      const message = err instanceof Error ? err.message : '保存 6 位找回码失败，请重试。';
      setHandoffPinError(message);
    } finally {
      if (!ctrl.signal.aborted) setHandoffPinSaving(false);
    }
  }, [claimResult, handoffPin]);

  const topbar = (
    <header className="cpi-topbar">
      <span className="cpi-brand" aria-label="ソクバイ">
        <img src="/icon.svg" alt="" aria-hidden="true" width={22} height={22} />
        <span>ソクバイ</span>
      </span>
      <AppearanceSwitcher scene="crisp" />
    </header>
  );

  const footer = (
    <footer className="cpi-footer">
      <span>即売会オーダーメイド · ソクバイ</span>
    </footer>
  );

  // Invalid hash
  if (!token) {
    return (
      <div className="cpi-root">
        {topbar}
        <main className="cpi-main">
          <div className="cpi-column">
            <section className="cpi-card cpi-card--invalid" role="alert">
              <h1 className="cpi-card__title">
                <AlertTriangle size={18} aria-hidden="true" style={{ verticalAlign: '-3px', marginRight: 6 }} />
                链接无法识别
              </h1>
              <p className="cpi-card__subtitle">
                此公开招单链接格式不正确，无法打开。请向主办团队再次获取完整的分享链接。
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
      <div className="cpi-root">
        {topbar}
        <main className="cpi-main">
          <div className="cpi-column">
            <section className="cpi-state" aria-busy="true" aria-live="polite">
              <Loader2 className="cpi-state__spinner" size={28} aria-hidden="true" />
              <span>正在加载公开招单链接…</span>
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
      <div className="cpi-root">
        {topbar}
        <main className="cpi-main">
          <div className="cpi-column">
            <section className="cpi-card cpi-card--invalid" role="alert">
              <h1 className="cpi-card__title">
                <AlertTriangle size={18} aria-hidden="true" style={{ verticalAlign: '-3px', marginRight: 6 }} />
                链接暂时无法打开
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
    return (
      <div className="cpi-root">
        {topbar}
        <main className="cpi-main">
          <div className="cpi-column">
            <section className="cpi-handoff" aria-live="polite">
              <div className="cpi-handoff__header">
                <span className="cpi-handoff__spark" aria-hidden="true">
                  <Sparkles size={18} />
                </span>
                <h1 className="cpi-handoff__title">专属链接已生成</h1>
              </div>

              <div className="cpi-handoff__identity">
                <span className="cpi-handoff__identity-label">您的客户名称</span>
                <span className="cpi-handoff__identity-name">{claimResult.customerName}</span>
                {claimResult.hasCollision ? (
                  <span className="cpi-pill cpi-pill--accent" style={{ alignSelf: 'flex-start' }}>
                    <Info size={12} aria-hidden="true" />
                    已自动分配尾码 #{claimResult.nameSuffix}
                  </span>
                ) : null}
              </div>

              {claimResult.hasCollision ? (
                <div className="cpi-alert cpi-alert--info" role="status">
                  <Info size={16} aria-hidden="true" className="cpi-alert__icon" />
                  <div className="cpi-alert__body">
                    检测到本活动存在同名客户，已为您自动分配专属尾码
                    <strong> #{claimResult.nameSuffix}</strong>
                    （进入后可随时修改名称或尾码）。
                  </div>
                </div>
              ) : null}

              <div className="cpi-field">
                <label className="cpi-field__label">您的专属链接</label>
                <div className="cpi-url-box" aria-label="专属链接 URL">
                  <span className="cpi-url-box__text">{claimPortalUrl || '链接生成中…'}</span>
                </div>
                <div className="cpi-card__actions">
                  <button
                    type="button"
                    className="cpi-btn cpi-btn--secondary"
                    onClick={handleHandoffCopy}
                    disabled={!claimPortalUrl}
                  >
                    {handoffCopy === 'copied' ? (
                      <>
                        <Check size={16} aria-hidden="true" />
                        已复制
                      </>
                    ) : (
                      <>
                        <Copy size={16} aria-hidden="true" />
                        复制专属链接
                      </>
                    )}
                  </button>
                </div>
                <span className="cpi-field__hint">
                  此链接即您的专属凭证，请收藏书签或保存到备忘录，避免更换设备后无法找回。
                </span>
              </div>

              <div className="cpi-pin-inline">
                <span className="cpi-pin-inline__heading">
                  <KeyRound size={16} aria-hidden="true" />
                  可选：设置 6 位找回码
                </span>
                <p className="cpi-pin-inline__copy">
                  换手机或清除缓存时，可在公开招单页凭「客户名 + 6 位找回码」找回本链接（也可暂不设置直接进入）。
                </p>
                {handoffPinSaved ? (
                  <div className="cpi-alert cpi-alert--ok" role="status">
                    <Check size={16} aria-hidden="true" className="cpi-alert__icon" />
                    <div className="cpi-alert__body">
                      6 位找回码已保存。进入需求清单后可随时在身份与找回码面板修改或关闭。
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="cpi-field">
                      <label htmlFor="cpi-handoff-pin" className="cpi-field__label">6 位数字找回码</label>
                      <input
                        id="cpi-handoff-pin"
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
                      <span id="cpi-handoff-pin-hint" className="cpi-field__hint">
                        仅由 0-9 组成的 6 位数字。请勿使用生日等易猜组合。
                      </span>
                    </div>
                    {handoffPinError ? (
                      <div className="cpi-alert cpi-alert--danger" role="alert">
                        <AlertTriangle size={16} aria-hidden="true" className="cpi-alert__icon" />
                        <div className="cpi-alert__body">{handoffPinError}</div>
                      </div>
                    ) : null}
                    <button
                      type="button"
                      className="cpi-btn cpi-btn--secondary"
                      disabled={handoffPinSaving || handoffPin.length !== 6}
                      onClick={handleHandoffPinSave}
                    >
                      {handoffPinSaving ? (
                        <>
                          <Loader2 size={16} aria-hidden="true" className="cpi-state__spinner" />
                          保存中…
                        </>
                      ) : (
                        <>
                          <ShieldCheck size={16} aria-hidden="true" />
                          保存 6 位找回码
                        </>
                      )}
                    </button>
                  </>
                )}
              </div>

              <button
                type="button"
                className="cpi-btn cpi-btn--primary cpi-btn--block"
                onClick={handleEnterPortal}
              >
                进入我的需求清单
                <ArrowRight size={16} aria-hidden="true" />
              </button>
            </section>
          </div>
        </main>
        {footer}
      </div>
    );
  }

  const quotaText = formatClaimQuota(snapshot);
  const showTabs = snapshot.canRecoverExisting;
  const activeTab: Tab = showTabs ? tab : 'claim';

  return (
    <div className="cpi-root">
      {topbar}
      <main className="cpi-main">
        <div className="cpi-column">
          {remembered ? (
            <section className="cpi-card cpi-card--resume" aria-label="设备记忆">
              <h2 className="cpi-card__title">
                <UserCheck size={18} aria-hidden="true" style={{ verticalAlign: '-3px', marginRight: 6 }} />
                检测到此设备已领取专属链接：{remembered.customerName}
              </h2>
              <p className="cpi-card__subtitle">
                您可直接返回自己的需求清单，或将专属链接复制保存。专属链接即您的个人凭证，请妥善保管。
              </p>
              <div className="cpi-card__actions">
                <button
                  type="button"
                  className="cpi-btn cpi-btn--primary"
                  onClick={handleResumeNavigate}
                >
                  直接返回我的需求清单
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
                      已复制
                    </>
                  ) : (
                    <>
                      <Copy size={16} aria-hidden="true" />
                      复制专属链接
                    </>
                  )}
                </button>
              </div>
              <button
                type="button"
                className="cpi-link-button"
                onClick={handleResumeClear}
              >
                不是本人？清除本机记录
              </button>
            </section>
          ) : null}

          <section className="cpi-card" aria-label="活动信息">
            <div className="cpi-event">
              {shouldShowTeamName ? (
                <span className="cpi-event__team">{snapshot.teamName}</span>
              ) : null}
              <h1 className="cpi-card__title">{heroTitle}</h1>
              <div className="cpi-event__pills">
                {showLabelPill ? (
                  <span className="cpi-pill" title="母链接名称">
                    <Info size={12} aria-hidden="true" />
                    {snapshot.label}
                  </span>
                ) : null}
                <span className="cpi-pill cpi-pill--accent" title="访问模式">
                  {snapshot.accessMode === 'editable' ? '可自助编辑需求' : '只读核对'}
                </span>
                <span className="cpi-pill cpi-pill--muted" title="验证方式">
                  <Lock size={12} aria-hidden="true" />
                  {describeVerificationMode(snapshot.verificationMode)}
                </span>
                {quotaText ? (
                  <span
                    className={`cpi-pill ${quotaText === '名额已满' ? 'cpi-pill--warn' : ''}`}
                    title="剩余名额"
                  >
                    {quotaText}
                  </span>
                ) : null}
              </div>
            </div>

            {snapshot.notice ? (
              <div className="cpi-notice" role="note">
                <span className="cpi-notice__label">
                  <Info size={14} aria-hidden="true" />
                  主办方填写说明
                </span>
                {snapshot.notice.title ? (
                  <h3 className="cpi-notice__title">{snapshot.notice.title}</h3>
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
          </section>

          {showTabs ? (
            <SegmentedControl
              value={activeTab}
              onValueChange={(v: string) => {
                if (v === 'claim' || v === 'recover') setTab(v);
              }}
              aria-label="选择操作"
            >
              <SegmentedControlItem value="claim">
                领取我的专属链接
              </SegmentedControlItem>
              <SegmentedControlItem value="recover">
                找回已有链接
              </SegmentedControlItem>
            </SegmentedControl>
          ) : null}

          {activeTab === 'claim' ? (
            <section className="cpi-card" aria-label="领取专属链接">
              {!snapshot.available ? (
                <div className="cpi-alert cpi-alert--warn" role="status">
                  <AlertTriangle size={16} aria-hidden="true" className="cpi-alert__icon" />
                  <div className="cpi-alert__body">
                    <strong>暂不开放新客户领取：</strong>
                    {describeUnavailable(snapshot.unavailableReason)}
                    {snapshot.canRecoverExisting ? (
                      <>
                        {' '}已领取过的客户仍可切换到 <strong>找回已有链接</strong> 继续使用。
                      </>
                    ) : null}
                  </div>
                </div>
              ) : (
                <form className="cpi-form" onSubmit={handleClaimSubmit} noValidate>
                  <div className="cpi-field">
                    <label htmlFor="cpi-claim-name" className="cpi-field__label">客户名称</label>
                    <input
                      id="cpi-claim-name"
                      className="cpi-input"
                      type="text"
                      value={claimName}
                      onChange={e => setClaimName(e.currentTarget.value)}
                      placeholder="请输入您的昵称 / 称呼（如：小明）"
                      maxLength={200}
                      autoComplete="nickname"
                      required
                      aria-describedby="cpi-claim-name-hint"
                    />
                    <span id="cpi-claim-name-hint" className="cpi-field__hint">
                      提交后将为您生成独立的专属链接，与其他客户完全隔离。
                    </span>
                  </div>

                  {snapshot.verificationMode === 'passcode' ? (
                    <div className="cpi-field">
                      <label htmlFor="cpi-claim-passcode" className="cpi-field__label">口令验证</label>
                      <div className="cpi-input-group">
                        <input
                          id="cpi-claim-passcode"
                          className="cpi-input cpi-input-group__input cpi-input-group__input--with-toggle"
                          type={claimShowPasscode ? 'text' : 'password'}
                          value={claimVerification}
                          onChange={e => setClaimVerification(e.currentTarget.value)}
                          placeholder="请输入主办方提供的领取口令"
                          autoComplete="off"
                          required
                        />
                        <button
                          type="button"
                          className="cpi-input-group__toggle"
                          onClick={() => setClaimShowPasscode(v => !v)}
                          aria-label={claimShowPasscode ? '隐藏口令' : '显示口令'}
                        >
                          {claimShowPasscode ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {snapshot.verificationMode === 'qa' ? (
                    <>
                      <div className="cpi-qa" role="note">
                        <span className="cpi-qa__label">安全验证问题：</span>
                        <span>{snapshot.verificationQuestion}</span>
                      </div>
                      <div className="cpi-field">
                        <label htmlFor="cpi-claim-answer" className="cpi-field__label">您的答案</label>
                        <input
                          id="cpi-claim-answer"
                          className="cpi-input"
                          type="text"
                          value={claimVerification}
                          onChange={e => setClaimVerification(e.currentTarget.value)}
                          placeholder="请输入正确答案"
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
                          正在领取…
                        </>
                      ) : (
                        <>
                          <Sparkles size={16} aria-hidden="true" />
                          领取我的专属链接
                        </>
                      )}
                    </button>
                  </div>
                </form>
              )}
            </section>
          ) : null}

          {activeTab === 'recover' && snapshot.canRecoverExisting ? (
            <section className="cpi-card" aria-label="找回已有专属链接">
              <div className="cpi-field">
                <h2 className="cpi-card__title" style={{ fontSize: 16 }}>
                  <RotateCcw size={16} aria-hidden="true" style={{ verticalAlign: '-3px', marginRight: 6 }} />
                  已有链接？用客户名 + 6 位找回码找回
                </h2>
                <p className="cpi-card__subtitle">
                  曾经领取过链接但更换设备或清除缓存，可凭「客户名 + 6 位找回码」重新进入您的需求清单。
                </p>
              </div>
              <form className="cpi-form" onSubmit={handleRecoverSubmit} noValidate>
                <div className="cpi-field">
                  <label htmlFor="cpi-recover-name" className="cpi-field__label">客户名称</label>
                  <input
                    id="cpi-recover-name"
                    className="cpi-input"
                    type="text"
                    value={recoverName}
                    onChange={e => setRecoverName(e.currentTarget.value)}
                    placeholder="如：小明"
                    maxLength={220}
                    autoComplete="nickname"
                    required
                    aria-describedby="cpi-recover-name-hint"
                  />
                  <span id="cpi-recover-name-hint" className="cpi-field__hint">
                    如存在同名尾码，可输入「客户名 #尾码」。例如：小明#2
                  </span>
                </div>

                <div className="cpi-field">
                  <label htmlFor="cpi-recover-pin" className="cpi-field__label">6 位数字找回码</label>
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
                    <label htmlFor="cpi-recover-passcode" className="cpi-field__label">口令验证</label>
                    <div className="cpi-input-group">
                      <input
                        id="cpi-recover-passcode"
                        className="cpi-input cpi-input-group__input cpi-input-group__input--with-toggle"
                        type={recoverShowPasscode ? 'text' : 'password'}
                        value={recoverVerification}
                        onChange={e => setRecoverVerification(e.currentTarget.value)}
                        placeholder="请输入主办方提供的领取口令"
                        autoComplete="off"
                        required
                      />
                      <button
                        type="button"
                        className="cpi-input-group__toggle"
                        onClick={() => setRecoverShowPasscode(v => !v)}
                        aria-label={recoverShowPasscode ? '隐藏口令' : '显示口令'}
                      >
                        {recoverShowPasscode ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
                      </button>
                    </div>
                  </div>
                ) : null}

                {snapshot.verificationMode === 'qa' ? (
                  <>
                    <div className="cpi-qa" role="note">
                      <span className="cpi-qa__label">安全验证问题：</span>
                      <span>{snapshot.verificationQuestion}</span>
                    </div>
                    <div className="cpi-field">
                      <label htmlFor="cpi-recover-answer" className="cpi-field__label">您的答案</label>
                      <input
                        id="cpi-recover-answer"
                        className="cpi-input"
                        type="text"
                        value={recoverVerification}
                        onChange={e => setRecoverVerification(e.currentTarget.value)}
                        placeholder="请输入正确答案"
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
                    <div className="cpi-alert__body">已找回，正在跳转…</div>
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
                        正在找回…
                      </>
                    ) : (
                      <>
                        <KeyRound size={16} aria-hidden="true" />
                        找回我的专属链接
                      </>
                    )}
                  </button>
                </div>
              </form>
            </section>
          ) : null}
        </div>
      </main>
      {footer}
    </div>
  );
}

export default CustomerPortalIntakePage;
