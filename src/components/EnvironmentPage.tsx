import { useEffect, useRef, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import { Check, Cloud, Database, LogIn, LogOut, RefreshCw, ShieldCheck, Users } from 'lucide-react';
import { cloudConfig, getSupabaseClient } from '../lib/supabase.ts';
import './environment-page.css';

interface TeamRow { id: string; name: string }
interface EventRow { id: string; team_id: string; name: string; status: string; starts_at: string | null }
const eventLabels: Record<string, string> = {
  draft: '准备中', prepared: '已准备', active: '进行中', settling: '核对中', closed: '已结束', archived: '已归档',
};

export default function EnvironmentPage() {
  const [client] = useState(getSupabaseClient);
  const [user, setUser] = useState<User | null>(null);
  const [teams, setTeams] = useState<TeamRow[]>([]);
  const [events, setEvents] = useState<EventRow[]>([]);
  const [loading, setLoading] = useState(Boolean(client));
  const [submitting, setSubmitting] = useState(false);
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const [reload, setReload] = useState(0);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    if (!client) return () => { mounted.current = false; };
    let active = true;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function restore(ticket: number) {
      const current = () => active && generation === ticket;
      try {
        const result = await client!.auth.getUser();
        if (!current()) return;
        if (result.error) {
          if (result.error.name !== 'AuthSessionMissingError') setError('暂时无法确认登录状态，请重试。');
          setUser(null);
          return;
        }
        const confirmed = result.data.user;
        setUser(confirmed);
        if (!confirmed) return;
        const [teamResult, eventResult] = await Promise.all([
          client!.from('teams').select('id,name').order('created_at', { ascending: false }).limit(50),
          client!.from('events').select('id,team_id,name,status,starts_at').order('created_at', { ascending: false }).limit(50),
        ]);
        if (!current()) return;
        if (teamResult.error || eventResult.error) {
          setReadError('活动暂时无法读取。请稍后重试，或等待该环境的数据初始化完成。');
          return;
        }
        setTeams(teamResult.data as TeamRow[]);
        setEvents(eventResult.data as EventRow[]);
      } catch {
        if (current()) setError('暂时无法连接云端，请检查网络后重试。');
      } finally {
        if (current()) setLoading(false);
      }
    }

    setLoading(true);
    setError('');
    setReadError('');
    setUser(null);
    setTeams([]);
    setEvents([]);
    const { data: { subscription } } = client.auth.onAuthStateChange(() => {
      if (!active) return;
      generation += 1;
      setLoading(true);
      setUser(null);
      setTeams([]);
      setEvents([]);
      setReadError('');
      if (timer) clearTimeout(timer);
      const ticket = generation;
      // Leave the auth callback before requesting the verified user or application rows.
      timer = setTimeout(() => { void restore(ticket); }, 0);
    });
    void restore(generation);
    return () => {
      active = false;
      mounted.current = false;
      generation += 1;
      if (timer) clearTimeout(timer);
      subscription.unsubscribe();
    };
  }, [client, reload]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!client || submitting) return;
    setSubmitting(true);
    setError('');
    setMessage('');
    try {
      if (mode === 'login') {
        const result = await client.auth.signInWithPassword({ email: email.trim(), password });
        if (!mounted.current) return;
        if (result.error) {
          setError('登录未成功，请确认邮箱、密码及邮箱验证状态。');
          return;
        }
        setPassword('');
        setMessage('已登录，正在读取账号的活动。');
      } else {
        const result = await client.auth.signUp({
          email: email.trim(), password,
          options: { emailRedirectTo: window.location.origin + window.location.pathname },
        });
        if (!mounted.current) return;
        if (result.error) {
          setError('暂时无法注册，请检查邮箱和密码，或稍后重试。');
          return;
        }
        setPassword('');
        setMessage(result.data.session ? '账号已建立，正在读取活动。' : '若该邮箱可以注册，将收到确认邮件。请在此浏览器完成邮箱确认后登录。');
      }
    } catch {
      if (mounted.current) setError('暂时无法连接云端，请检查网络后重试。');
    } finally {
      if (mounted.current) setSubmitting(false);
    }
  }

  async function signOut() {
    if (!client || submitting) return;
    setSubmitting(true);
    setError('');
    setMessage('');
    try {
      const { error: signOutError } = await client.auth.signOut({ scope: 'local' });
      if (!mounted.current) return;
      if (signOutError) setError('暂时无法退出，请稍后重试。');
      else setMessage('已退出这个浏览器的云账号。');
    } catch {
      if (mounted.current) setError('暂时无法退出，请稍后重试。');
    } finally {
      if (mounted.current) setSubmitting(false);
    }
  }

  return <div className="environment-page">
    <div className="page-heading">
      <span className="eyebrow">ACCOUNT & ENVIRONMENT</span>
      <h1>账号与环境</h1>
      <p>在独立环境中准备账号、团队与活动，再接入真实现场协作。</p>
    </div>
    <section className="environment-state panel">
      <div className="environment-icon"><Cloud size={23} /></div>
      <div><span className="eyebrow">{cloudConfig.environment === 'production' ? 'PRODUCTION · 正式环境' : 'STAGING · 测试环境'}</span>
        <h2>{cloudConfig.status === 'configured' ? '云环境配置就绪' : cloudConfig.status === 'invalid' ? '环境配置待检查' : '云数据库待接通'}</h2>
        <p>{cloudConfig.status === 'configured' ? '可以使用邮箱账号登录，查看当前账号有权访问的团队和活动。' : '账号入口与独立配置已准备，连接云数据库后即可进行登录和隔离验证。'}</p>
      </div>
    </section>
    <div className="environment-columns">
      <section className="panel environment-account">
        <span className="eyebrow">01 / ACCOUNT</span><h2>StallRun 账号</h2>
        {!client ? <div className="environment-empty"><Database size={28} /><h3>等待独立云环境</h3><p>环境接通后，这里将提供邮箱注册、登录与活动入口。</p></div> : loading ? <p className="environment-loading" role="status">正在确认登录状态…</p> : user ? <>
          <div className="environment-user"><ShieldCheck size={21} /><div><strong>已确认登录</strong><p>{user.email ?? '已登录账号'}</p></div></div>
          <button className="secondary" disabled={submitting} onClick={signOut}><LogOut size={15} />退出云账号</button>
        </> : <>
          <div className="environment-auth-tabs" aria-label="账号操作">
            <button disabled={submitting} className={mode === 'login' ? 'selected' : ''} aria-pressed={mode === 'login'} onClick={() => { setMode('login'); setPassword(''); setError(''); setMessage(''); }}>登录</button>
            <button disabled={submitting} className={mode === 'register' ? 'selected' : ''} aria-pressed={mode === 'register'} onClick={() => { setMode('register'); setPassword(''); setError(''); setMessage(''); }}>注册</button>
          </div>
          <form onSubmit={submit} className="environment-auth-form">
            <label>邮箱<input type="email" autoComplete="email" required maxLength={254} value={email} onChange={event => setEmail(event.target.value)} disabled={submitting} /></label>
            <label>密码<input type="password" autoComplete={mode === 'register' ? 'new-password' : 'current-password'} required minLength={mode === 'register' ? 8 : undefined} value={password} onChange={event => setPassword(event.target.value)} disabled={submitting} /></label>
            {mode === 'register' && <p>密码至少 8 位。注册后请查看邮箱中的确认邮件。</p>}
            <button className="primary" disabled={submitting}><LogIn size={16} />{submitting ? '正在处理…' : mode === 'register' ? '创建账号' : '登录账号'}</button>
          </form>
        </>}
        {error && <p className="environment-error" role="alert">{error}</p>}
        {message && <p className="environment-message" role="status">{message}</p>}
        {client && !loading && !user && error && <button className="text-button" onClick={() => setReload(value => value + 1)}><RefreshCw size={14} />重新确认登录状态</button>}
      </section>
      <section className="panel environment-activities">
        <div className="environment-section-title"><div><span className="eyebrow">02 / WORKSPACE</span><h2>云端团队与活动</h2></div><Users size={22} /></div>
        {loading ? <p className="environment-loading" role="status">正在读取账号的活动…</p> : user ? <>
          <div className="environment-activity-actions"><span>{teams.length} 个团队 · {events.length} 场活动</span><button className="text-button" disabled={loading || submitting} onClick={() => setReload(value => value + 1)}><RefreshCw size={14} />刷新</button></div>
          {readError ? <p className="environment-error" role="alert">{readError}</p> : events.length === 0 ? <div className="environment-empty"><h3>当前账号暂无活动</h3><p>团队建立、成员邀请与活动创建是下一项开发。完成引导后，云端活动会显示在这里。</p></div> : <ul className="environment-event-list">{events.map(activity => <li key={activity.id}><div><strong>{activity.name}</strong><small>{teams.find(team => team.id === activity.team_id)?.name ?? '所属团队'}</small></div><span className="pill">{eventLabels[activity.status] ?? activity.status}</span></li>)}</ul>}
        </> : <div className="environment-empty"><Users size={28} /><h3>{client ? '登录后查看活动' : '活动将在云端独立保存'}</h3><p>团队成员关系决定可访问的活动及操作权限。</p></div>}
      </section>
    </div>
    <section className="panel environment-next">
      <span className="eyebrow">NEXT DEVELOPMENT</span><h2>接下来逐步打通现场流程</h2>
      <ol><li><Check size={15} /><div><strong>账号与环境入口</strong><p>独立配置、邮箱登录注册、会话恢复与活动读取。</p></div></li><li><span>02</span><div><strong>团队、成员与首场活动</strong><p>建立团队、邀请成员，为领队和跑摊人设置活动权限。</p></div></li><li><span>03</span><div><strong>地图与需求进入云端</strong><p>保存活动地图，预览并导入需求，保留原始清单。</p></div></li><li><span>04</span><div><strong>两台设备完成一次购买</strong><p>领取、现场记录、差异核对与结算，验证重试和断网恢复。</p></div></li></ol>
    </section>
    <p className="environment-local-note">规则演练的数据保存在当前浏览器中。此页的云账号只读取云端团队与活动，本机演练清单和待发送队列由各自流程保存。</p>
  </div>;
}
