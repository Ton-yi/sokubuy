import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ArrowRight, ArrowUpRight, CloudOff, Link2, LogIn, Map as MapIcon, RefreshCw, ScanText } from 'lucide-react';
import { version as appVersion } from '../../package.json';
import { readGoogleProviderStatus } from '../lib/supabase.ts';
import { AppearanceSwitcher } from '../ui/index.ts';
import InstallApp from './InstallApp.tsx';
import './login-page.css';

type Props = {
  client: SupabaseClient | null;
  loading: boolean;
  restoreError: string;
  notice: string;
  invitation: ReactNode;
  onRetry: () => void;
  onDemo: () => void;
};

const capabilityPoints = [
  { icon: MapIcon, title: '双格地图模板', text: 'a / b 半摊与合摊编号，模板跨活动复用' },
  { icon: ScanText, title: 'AI 品书录单', text: '推文与品书图片识图填单' },
  { icon: Link2, title: '客户免登录门户', text: '专属链接改单、追踪进度' },
  { icon: CloudOff, title: '弱网跑摊与对照结算', text: '离线草稿补发，按日冻结结算' },
];

function MiniFloorplan() {
  return <figure className="login-floor" aria-label="展厅现场示意">
    <figcaption className="login-floor-head"><span>東1ホール</span><span className="login-floor-live"><i aria-hidden="true" />路线 2 / 4</span></figcaption>
    <svg viewBox="0 0 290 112" className="login-floor-map" role="img" aria-label="A-01b 已购，A-02ab 合摊，B-01b 排队中，B-02a 待分配">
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
      <li className="is-ok">已购</li><li className="is-queue">排队中</li><li className="is-merged">合摊</li><li className="is-pending">待分配</li>
    </ul>
    <ul className="login-capabilities">
      {capabilityPoints.map(item => <li key={item.title}>
        <span className="login-capability-icon"><item.icon size={16} /></span>
        <span><strong>{item.title}</strong><small>{item.text}</small></span>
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

export default function LoginPage({ client, loading, restoreError, notice, invitation, onRetry, onDemo }: Props) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState<'email' | 'google' | null>(null);
  const [google, setGoogle] = useState<'checking' | 'ready' | 'disabled' | 'unknown'>('checking');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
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
    setError('');
    setMessage('');
  }

  async function submitEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!client || sending.current || loading) return;
    sending.current = true;
    setBusy('email');
    setError('');
    setMessage('');
    try {
      if (mode === 'login') {
        const result = await client.auth.signInWithPassword({ email: email.trim(), password });
        if (!active.current) return;
        if (result.error) { setError('登录未成功，请核对邮箱、密码和邮箱验证状态。'); return; }
        setMessage('已登录，正在打开你的活动。');
      } else {
        const result = await client.auth.signUp({
          email: email.trim(), password,
          options: { emailRedirectTo: new URL('/', window.location.origin).href },
        });
        if (!active.current) return;
        if (result.error) {
          setError(result.error.code === 'email_address_not_authorized'
            ? '当前邮箱发信配置暂不支持这个地址。你可以改用 Google 登录，或联系站点管理者。'
            : '暂时无法注册，请检查邮箱和密码，或稍后重试。');
          return;
        }
        setMessage(result.data.session ? '账号已建立，正在打开你的活动。'
          : '请在此浏览器打开邮箱确认邮件，再回到本页登录。');
      }
      setPassword('');
    } catch {
      if (active.current) setError('暂时无法连接，请检查网络后重试。');
    } finally {
      sending.current = false;
      if (active.current) setBusy(null);
    }
  }

  async function signInWithGoogle() {
    if (!client || sending.current || loading || google === 'disabled') return;
    sending.current = true;
    setBusy('google');
    setError('');
    setMessage('');
    try {
      if (google !== 'ready' && !await readGoogleProviderStatus()) {
        if (active.current) setGoogle('disabled');
        return;
      }
      if (!active.current) return;
      const result = await client.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: new URL('/', window.location.origin).href,
          queryParams: { prompt: 'select_account' },
          skipBrowserRedirect: true,
        },
      });
      if (!active.current) return;
      if (result.error || !result.data.url) setError('暂时无法打开 Google 登录，请稍后重试。');
      else window.location.assign(result.data.url);
    } catch {
      if (active.current) setError('暂时无法连接 Google 登录，请检查网络后重试。');
    } finally {
      sending.current = false;
      if (active.current) setBusy(null);
    }
  }

  return <main className="login-screen">
    <div className="login-appearance-corner" data-ui-root="" data-ui-scene="crisp">
      <AppearanceSwitcher variant="popover" scene="crisp" side="bottom" align="end" />
    </div>
    <div className="login-layout">
      <header className="login-intro">
        <div className="login-brand">
          <img src="/icon.svg" alt="" width="52" height="52" />
          <div><strong>即売会オーダーメイド</strong><span>ソクバイ · 即売会现场跑摊协作</span></div>
          <span className="login-version">v{appVersion}</span>
        </div>
        <h1>从品书到结算，<br />一张清单走到底。</h1>
        <p>地图模板、多通道录单、客户门户、现场跑摊与对照结算接在同一条记录链上。团队按活动日分工，每件结果都能追溯到原始需求。</p>
      </header>
      <div className="login-column">
        {invitation}
        <section className="panel login-card" aria-labelledby="login-title">
          <div className="login-card-head">
            <h2 id="login-title">{mode === 'register' ? '注册ソクバイ' : '登录ソクバイ'}</h2>
            <p>团队成员使用账号登录。客户请使用收到的专属链接，无需注册。</p>
          </div>
          {loading ? <p className="environment-loading" role="status">正在确认登录状态…</p>
            : !client ? <p className="environment-error" role="alert">账号服务暂时不可用，请稍后重试。</p>
            : <>
              <button type="button" className="secondary google-signin" disabled={Boolean(busy) || google === 'checking' || google === 'disabled'} onClick={() => void signInWithGoogle()}>
                <GoogleMark />{busy === 'google' ? '正在打开 Google…' : '使用 Google 登录'}
              </button>
              {google === 'disabled' && <p className="login-provider-note">Google 登录待启用。已有账号可用邮箱登录。</p>}
              <div className="login-divider"><span>邮箱账号</span></div>
              <div className="environment-auth-tabs" aria-label="账号操作">
                <button type="button" disabled={Boolean(busy)} className={mode === 'login' ? 'selected' : ''} aria-pressed={mode === 'login'} onClick={() => switchMode('login')}>登录</button>
                <button type="button" disabled={Boolean(busy)} className={mode === 'register' ? 'selected' : ''} aria-pressed={mode === 'register'} onClick={() => switchMode('register')}>注册</button>
              </div>
              <form onSubmit={submitEmail} className="environment-auth-form">
                <label>邮箱<input type="email" autoComplete="email" inputMode="email" required maxLength={254} value={email} onChange={event => setEmail(event.target.value)} disabled={Boolean(busy)} /></label>
                <label>密码<input type="password" autoComplete={mode === 'register' ? 'new-password' : 'current-password'} required minLength={mode === 'register' ? 8 : undefined} value={password} onChange={event => setPassword(event.target.value)} disabled={Boolean(busy)} /></label>
                {mode === 'register' && <p>密码至少 8 位。注册后请确认邮箱。</p>}
                <button className="primary" disabled={Boolean(busy)}><LogIn size={16} />{busy === 'email' ? '正在处理…' : mode === 'register' ? '创建账号' : '登录账号'}</button>
              </form>
            </>}
          {(error || restoreError) && <p className="environment-error" role="alert">{error || restoreError}</p>}
          {(message || notice) && <p className="environment-message" role="status">{message || notice}</p>}
          {client && !loading && restoreError && <button type="button" className="text-button" disabled={Boolean(busy)} onClick={onRetry}><RefreshCw size={15} />重新确认登录</button>}
        </section>
        <div className="login-actions"><InstallApp /></div>
        <p className="login-footnote">即売会オーダーメイド · ソクバイ</p>
      </div>
      <section className="login-showcase" aria-label="系统能力">
        <MiniFloorplan />
        <nav className="login-secondary" aria-label="其他入口">
          <a className="login-overview-link" href="#overview">了解系统功能与架构<ArrowUpRight size={16} /></a>
          <button type="button" className="login-demo-trigger" onClick={onDemo}>免登录体验现场演练<ArrowRight size={16} /></button>
        </nav>
      </section>
    </div>
  </main>;
}
