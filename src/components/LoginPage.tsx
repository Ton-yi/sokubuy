import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ArrowRight, ArrowUpRight, CloudOff, Film, Link2, LogIn, Map as MapIcon, RefreshCw, ScanText } from 'lucide-react';
import { version as appVersion } from '../../package.json';
import { useLoginMessages, type LoginMessageKey } from '../i18n/login.ts';
import { oauthRootRedirectUrl } from '../lib/clean-routes.ts';
import { readGoogleProviderStatus } from '../lib/supabase.ts';
import { AppearanceSwitcher } from '../ui/index.ts';
import InstallApp from './InstallApp.tsx';
import LanguageSwitcher from './LanguageSwitcher.tsx';
import './login-page.css';

type Props = {
  client: SupabaseClient | null;
  loading: boolean;
  restoreError: string;
  notice: string;
  invitation: ReactNode;
  onRetry: () => void;
  onDemo: () => void;
  onOpenOfflineField?: () => void;
  onBeforeAuthRedirect?: () => void;
};

type LoginTranslator = (key: LoginMessageKey) => string;

const capabilityPointDefs: readonly { icon: typeof MapIcon; titleKey: LoginMessageKey; textKey: LoginMessageKey }[] = [
  { icon: MapIcon, titleKey: 'capMapTitle', textKey: 'capMapText' },
  { icon: ScanText, titleKey: 'capAiTitle', textKey: 'capAiText' },
  { icon: Link2, titleKey: 'capPortalTitle', textKey: 'capPortalText' },
  { icon: CloudOff, titleKey: 'capSyncTitle', textKey: 'capSyncText' },
];

function MiniFloorplan({ t }: { t: LoginTranslator }) {
  return <figure className="login-floor" aria-label={t('floorAriaLabel')}>
    <figcaption className="login-floor-head">
      <span>{t('floorHall')}</span>
      <span className="login-floor-live"><i aria-hidden="true" />{t('floorRouteProgress')}</span>
    </figcaption>
    <svg viewBox="0 0 290 112" className="login-floor-map" role="img" aria-label={t('floorMapAriaLabel')}>
      <defs>
        <marker id="login-route-arrow" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M0 0 L10 5 L0 10 z" className="login-route-head" />
        </marker>
      </defs>
      {[
        { x: 10, y: 8, w: 54, id: 'A-01a', s: '' }, { x: 64, y: 8, w: 54, id: 'A-01b', s: 'is-ok' },
        { x: 118, y: 8, w: 108, id: 'A-02ab', s: 'is-merged' }, { x: 226, y: 8, w: 54, id: 'A-03a', s: '' },
        { x: 10, y: 74, w: 54, id: 'B-01a', s: '' }, { x: 64, y: 74, w: 54, id: 'B-01b', s: 'is-queue' },
        { x: 118, y: 74, w: 54, id: 'B-02a', s: 'is-pending' }, { x: 172, y: 74, w: 54, id: 'B-02b', s: '' },
        { x: 226, y: 74, w: 54, id: 'B-03a', s: '' },
      ].map(b => <g key={b.id}>
        <rect x={b.x} y={b.y} width={b.w} height="30" className={`login-booth ${b.s}`} />
        <text x={b.x + b.w / 2} y={b.y + 19} className="login-booth-id">{b.id}</text>
      </g>)}
      <polyline points="4,56 78,56 91,45 104,56 158,56 172,45 186,56 266,56" className="login-route" markerEnd="url(#login-route-arrow)" />
      <circle cx="91" cy="45" r="5" className="login-stop is-done" />
      <circle cx="172" cy="45" r="5" className="login-stop is-current" />
    </svg>
    <ul className="login-floor-legend">
      <li className="is-ok">{t('legendPurchased')}</li>
      <li className="is-queue">{t('legendQueue')}</li>
      <li className="is-merged">{t('legendMerged')}</li>
      <li className="is-pending">{t('legendPending')}</li>
    </ul>
    <ul className="login-capabilities">
      {capabilityPointDefs.map(item => <li key={item.titleKey}>
        <span className="login-capability-icon"><item.icon size={16} /></span>
        <span><strong>{t(item.titleKey)}</strong><small>{t(item.textKey)}</small></span>
      </li>)}
    </ul>
  </figure>;
}

function GoogleMark() {
  return <svg aria-hidden="true" viewBox="0 0 48 48" width="19" height="19">
    <path fill="#4285F4" d="M43.6 24.5c0-1.4-.1-2.7-.4-4H24v7.7h11c-.5 2.5-1.9 4.5-4.1 5.9v4.9h6.6c3.9-3.6 6.1-8.6 6.1-14.5Z"/>
    <path fill="#34A853" d="M24 44c5.5 0 10.1-1.8 13.5-5l-6.6-4.9c-1.8 1.2-4.1 1.9-6.9 1.9-5.3 0-9.7-3.6-11.3-8.4H5.9v5.1C9.2 39.4 16 44 24 44Z"/>
    <path fill="#FBBC05" d="M12.7 27.6a12 12 0 0 1 0-7.2v-5.1H5.9a20 20 0 0 0 0 17.4l6.8-5.1Z"/>
    <path fill="#EA4335" d="M24 12c3 0 5.6 1 7.7 3l5.8-5.8A19.2 19.2 0 0 0 24 4C16 4 9.2 8.6 5.9 15.3l6.8 5.1C14.3 15.6 18.7 12 24 12Z"/>
  </svg>;
}

export default function LoginPage({ client, loading, restoreError, notice, invitation, onRetry, onDemo, onOpenOfflineField, onBeforeAuthRedirect }: Props) {
  const { locale, t } = useLoginMessages();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState<'email' | 'google' | null>(null);
  const [google, setGoogle] = useState<'checking' | 'ready' | 'disabled' | 'unknown'>('checking');
  const [errorKey, setErrorKey] = useState<LoginMessageKey | null>(null);
  const [messageKey, setMessageKey] = useState<LoginMessageKey | null>(null);
  const active = useRef(true);
  const sending = useRef(false);

  useEffect(() => {
    active.current = true;
    const controller = new AbortController();
    if (client) void readGoogleProviderStatus(controller.signal).then(enabled => {
      if (!controller.signal.aborted) setGoogle(enabled ? 'ready' : 'disabled');
    }).catch(() => {
      if (!controller.signal.aborted) setGoogle('unknown');
    });
    return () => { active.current = false; controller.abort(); };
  }, [client]);

  function switchMode(next: typeof mode) {
    setMode(next);
    setPassword('');
    setErrorKey(null);
    setMessageKey(null);
  }

  async function submitEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!client || sending.current || loading) return;
    sending.current = true;
    setBusy('email');
    setErrorKey(null);
    setMessageKey(null);
    try {
      if (mode === 'login') {
        const result = await client.auth.signInWithPassword({ email: email.trim(), password });
        if (!active.current) return;
        if (result.error) { setErrorKey('errorLoginFailed'); return; }
        setMessageKey('msgLoggedIn');
      } else {
        onBeforeAuthRedirect?.();
        const result = await client.auth.signUp({
          email: email.trim(), password,
          options: { emailRedirectTo: oauthRootRedirectUrl(window.location.origin) },
        });
        if (!active.current) return;
        if (result.error) {
          setErrorKey(result.error.code === 'email_address_not_authorized'
            ? 'errorEmailNotAuthorized'
            : 'errorRegisterFailed');
          return;
        }
        setMessageKey(result.data.session ? 'msgAccountCreated' : 'msgConfirmEmail');
      }
      setPassword('');
    } catch {
      if (active.current) setErrorKey('errorNetwork');
    } finally {
      sending.current = false;
      if (active.current) setBusy(null);
    }
  }

  async function signInWithGoogle() {
    if (!client || sending.current || loading || google === 'disabled') return;
    sending.current = true;
    setBusy('google');
    setErrorKey(null);
    setMessageKey(null);
    try {
      if (google !== 'ready' && !await readGoogleProviderStatus()) {
        if (active.current) setGoogle('disabled');
        return;
      }
      if (!active.current) return;
      onBeforeAuthRedirect?.();
      const result = await client.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: oauthRootRedirectUrl(window.location.origin),
          queryParams: { prompt: 'select_account' },
          skipBrowserRedirect: true,
        },
      });
      if (!active.current) return;
      if (result.error || !result.data.url) setErrorKey('errorGoogleOpen');
      else window.location.assign(result.data.url);
    } catch {
      if (active.current) setErrorKey('errorGoogleNetwork');
    } finally {
      sending.current = false;
      if (active.current) setBusy(null);
    }
  }

  const errorText = errorKey ? t(errorKey) : restoreError;
  const messageText = messageKey ? t(messageKey) : notice;

  return <main className="login-screen" lang={locale}>
    <div className="login-appearance-corner" data-ui-root="" data-ui-scene="crisp">
      <LanguageSwitcher compact className="language-switcher--desktop-only" />
      <AppearanceSwitcher variant="popover" scene="crisp" side="bottom" align="end" />
    </div>
    <div className="login-layout">
      <header className="login-intro">
        <div className="login-brand">
          <img src="/icon.svg" alt="" width="52" height="52" />
          <div><strong>{t('brandTitle')}</strong><span>{t('brandTagline')}</span></div>
          <span className="login-version">v{appVersion}</span>
        </div>
        <h1>{t('heroTitleLine1')}<br />{t('heroTitleLine2')}</h1>
        <p>{t('heroDescription')}</p>
      </header>
      <div className="login-column">
        {invitation}
        <section className="panel login-card" aria-labelledby="login-title">
          <div className="login-card-head">
            <h2 id="login-title">{mode === 'register' ? t('cardTitleRegister') : t('cardTitleLogin')}</h2>
            <p>{t('cardSubtitle')}</p>
          </div>
          {loading ? <p className="environment-loading" role="status">{t('statusCheckingSession')}</p>
            : !client ? <p className="environment-error" role="alert">{t('errorAuthUnavailable')}</p>
            : <>
              <button type="button" className="secondary google-signin" disabled={Boolean(busy) || google === 'checking' || google === 'disabled'} onClick={() => void signInWithGoogle()}>
                <GoogleMark />{busy === 'google' ? t('googleOpening') : t('googleSignIn')}
              </button>
              {google === 'disabled' && <p className="login-provider-note">{t('googleDisabledNote')}</p>}
              <div className="login-divider"><span>{t('dividerEmail')}</span></div>
              <div className="environment-auth-tabs" aria-label={t('authTabsAria')}>
                <button type="button" disabled={Boolean(busy)} className={mode === 'login' ? 'selected' : ''} aria-pressed={mode === 'login'} onClick={() => switchMode('login')}>{t('tabLogin')}</button>
                <button type="button" disabled={Boolean(busy)} className={mode === 'register' ? 'selected' : ''} aria-pressed={mode === 'register'} onClick={() => switchMode('register')}>{t('tabRegister')}</button>
              </div>
              <form onSubmit={submitEmail} className="environment-auth-form">
                <label>{t('labelEmail')}<input type="email" autoComplete="email" inputMode="email" required maxLength={254} value={email} onChange={event => setEmail(event.target.value)} disabled={Boolean(busy)} /></label>
                <label>{t('labelPassword')}<input type="password" autoComplete={mode === 'register' ? 'new-password' : 'current-password'} required minLength={mode === 'register' ? 8 : undefined} value={password} onChange={event => setPassword(event.target.value)} disabled={Boolean(busy)} /></label>
                {mode === 'register' && <p>{t('registerPasswordHint')}</p>}
                <button className="primary" disabled={Boolean(busy)}><LogIn size={16} />{busy === 'email' ? t('submitBusy') : mode === 'register' ? t('submitRegister') : t('submitLogin')}</button>
              </form>
            </>}
          {errorText && <p className="environment-error" role="alert">{errorText}</p>}
          {messageText && <p className="environment-message" role="status">{messageText}</p>}
          {client && !loading && restoreError && onOpenOfflineField && (
            <button type="button" className="primary" disabled={Boolean(busy)} onClick={onOpenOfflineField}>
              <CloudOff size={16} aria-hidden="true" />{t('openOfflineLastField')}
            </button>
          )}
          {client && !loading && restoreError && <button type="button" className="text-button" disabled={Boolean(busy)} onClick={onRetry}><RefreshCw size={15} />{t('retrySession')}</button>}
        </section>
        <div className="login-actions"><InstallApp /></div>
        <p className="login-footnote">{t('footnote')}</p>
      </div>
      <section className="login-showcase" aria-label={t('showcaseAria')}>
        <MiniFloorplan t={t} />
        <a className="login-promo-banner" href="#promo">
          <span className="login-promo-icon" aria-hidden="true"><Film size={18} /></span>
          <span className="login-promo-copy">
            <strong>{t('promoLinkTitle')}</strong>
            <small>{t('promoLinkSub')}</small>
          </span>
          <ArrowUpRight size={17} className="login-promo-arrow" aria-hidden="true" />
        </a>
        <nav className="login-secondary" aria-label={t('secondaryNavAria')}>
          <a className="login-overview-link" href="#overview">{t('overviewLink')}<ArrowUpRight size={16} /></a>
          <button type="button" className="login-demo-trigger" onClick={onDemo}>{t('demoTrigger')}<ArrowRight size={16} /></button>
        </nav>
      </section>
    </div>
  </main>;
}
