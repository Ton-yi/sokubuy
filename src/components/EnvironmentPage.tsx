import { useEffect, useRef, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import { Check, ChevronDown, Cloud, Database, LogIn, LogOut, Plus, RefreshCw, ShieldCheck, Users } from 'lucide-react';
import { cloudConfig, getSupabaseClient } from '../lib/supabase.ts';
import { operationId } from '../lib/id.ts';
import { clearWorkspaceAttempt, readWorkspaceAttempt, saveWorkspaceAttempt, type WorkspaceInput as SetupInput, type WorkspaceAttempt as SetupAttempt } from '../lib/workspace-attempt.ts';
import './environment-page.css';

interface TeamRow { id: string; name: string }
interface EventRow { id: string; team_id: string; name: string; status: string; starts_at: string | null }
function sameSetupInput(first: SetupInput, second: SetupInput): boolean {
  return first.teamName === second.teamName && first.eventName === second.eventName && first.displayName === second.displayName;
}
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
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupInput, setSetupInput] = useState<SetupInput>({ teamName: '', eventName: '', displayName: '' });
  const [creating, setCreating] = useState(false);
  const [setupError, setSetupError] = useState('');
  const [setupMessage, setSetupMessage] = useState('');
  const [uncertainAttempt, setUncertainAttempt] = useState<SetupAttempt | null>(null);
  const setupAttempt = useRef<SetupAttempt | null>(null);
  const verifiedUserId = useRef<string | null>(null);
  const setupUserId = useRef<string | null>(null);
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
          verifiedUserId.current = null;
          setUser(null);
          return;
        }
        const confirmed = result.data.user;
        if (confirmed && setupUserId.current !== confirmed.id) {
          setupUserId.current = confirmed.id;
          setupAttempt.current = null;
          setUncertainAttempt(null);
          setSetupInput({ teamName: '', eventName: '', displayName: '' });
          setSetupOpen(false);
          setSetupError('');
          setSetupMessage('');
          if (cloudConfig.status === 'configured') {
            try {
              const pending = readWorkspaceAttempt(window.sessionStorage, cloudConfig.projectRef, confirmed.id);
              if (pending) {
                setupAttempt.current = pending;
                setUncertainAttempt(pending);
                setSetupInput(pending.input);
                setSetupOpen(true);
                setSetupError('已恢复上次尚未核对的创建进度。请重试上次内容，核对团队与活动是否已建立。');
              }
            } catch {
              setSetupError('暂时无法恢复浏览器中的创建进度。请先查看已有活动，并允许本站使用会话存储后重试。');
            }
          }
        }
        verifiedUserId.current = confirmed?.id ?? null;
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
    verifiedUserId.current = null;
    setTeams([]);
    setEvents([]);
    const { data: { subscription } } = client.auth.onAuthStateChange(event => {
      if (!active) return;
      generation += 1;
      verifiedUserId.current = null;
      if (event === 'SIGNED_OUT') {
        setupUserId.current = null;
        setupAttempt.current = null;
        setUncertainAttempt(null);
        setSetupInput({ teamName: '', eventName: '', displayName: '' });
        setSetupOpen(false);
        setSetupError('');
        setSetupMessage('');
      }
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
    if (!client || submitting || creating) return;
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

  function editSetup(field: keyof SetupInput, value: string) {
    setupAttempt.current = null;
    setSetupInput(current => ({ ...current, [field]: value }));
    setSetupError('');
    setSetupMessage('');
  }

  async function createWorkspace(retry?: SetupAttempt) {
    if (!client || !user || creating || submitting) return;
    const input = retry?.input ?? {
      teamName: setupInput.teamName.trim(), eventName: setupInput.eventName.trim(), displayName: setupInput.displayName.trim(),
    };
    if (!input.teamName || !input.eventName || !input.displayName) {
      setSetupError('请填写团队名称、活动名称和你的显示名。');
      return;
    }
    const previous = setupAttempt.current;
    const attempt = retry ?? (previous?.userId === user.id && sameSetupInput(previous.input, input) ? previous : { id: operationId(), userId: user.id, input });
    if (attempt.userId !== user.id) return;
    if (cloudConfig.status !== 'configured') return;
    try {
      const persisted = readWorkspaceAttempt(window.sessionStorage, cloudConfig.projectRef, user.id);
      if (persisted && !uncertainAttempt && persisted.id !== attempt.id) {
        setupAttempt.current = persisted;
        setUncertainAttempt(persisted);
        setSetupInput(persisted.input);
        setSetupError('已恢复上次尚未核对的创建进度。请先核对上次内容，再决定是否另建团队。');
        return;
      }
      saveWorkspaceAttempt(window.sessionStorage, cloudConfig.projectRef, attempt);
    } catch {
      setSetupError('浏览器暂时无法保存创建进度。请允许本站使用会话存储后重试，活动仍可正常查看。');
      return;
    }
    setupAttempt.current = attempt;
    setCreating(true);
    setSetupError('');
    setSetupMessage('');
    try {
      const result = await client.rpc('create_team_and_event', {
        p_operation_id: attempt.id,
        p_team_name: attempt.input.teamName,
        p_event_name: attempt.input.eventName,
        p_display_name: attempt.input.displayName,
      });
      if (!mounted.current || verifiedUserId.current !== attempt.userId) return;
      if (result.error) {
        if (['PGRST202', '42883', '42501'].includes(result.error.code)) {
          setSetupError('创建命令尚未在当前环境部署或授权，已有活动仍可查看。');
        } else if (!result.status || result.status >= 500) {
          setUncertainAttempt(attempt);
          setSetupError('尚未收到明确的创建结果。可以重试上次内容，系统会核对同一次创建操作。');
        } else {
          setSetupError('创建未完成，请检查名称和登录状态后重试。');
        }
        return;
      }
      if (!result.data || typeof result.data.teamId !== 'string' || !result.data.teamId ||
        typeof result.data.eventId !== 'string' || !result.data.eventId || typeof result.data.duplicate !== 'boolean') {
        setUncertainAttempt(attempt);
        setSetupError('云端已响应，但创建结果未能确认。请重试上次内容以核对结果。');
        return;
      }
      try {
        clearWorkspaceAttempt(window.sessionStorage, cloudConfig.projectRef, attempt);
        setSetupMessage(result.data.duplicate ? '已找到上次建立的团队与活动。' : '团队与首场活动已建立，你已成为该团队的拥有者及活动领队。');
      } catch {
        setSetupMessage('团队与活动已建立。浏览器暂时无法清除创建进度，下次进入时可再核对同一次操作。');
      }
      setupAttempt.current = null;
      setUncertainAttempt(null);
      setSetupInput({ teamName: '', eventName: '', displayName: '' });
      setSetupOpen(false);
      setReload(value => value + 1);
    } catch {
      if (mounted.current && verifiedUserId.current === attempt.userId) {
        setUncertainAttempt(attempt);
        setSetupError('连接中断，创建结果尚未确认。请重试上次内容以核对结果。');
      }
    } finally {
      if (mounted.current) setCreating(false);
    }
  }

  const pendingAttempt = uncertainAttempt?.userId === user?.id ? uncertainAttempt : null;
  const editedPendingAttempt = pendingAttempt && (setupAttempt.current?.id !== pendingAttempt.id || !sameSetupInput(pendingAttempt.input, {
    teamName: setupInput.teamName.trim(), eventName: setupInput.eventName.trim(), displayName: setupInput.displayName.trim(),
  }));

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
        <p>{cloudConfig.status === 'configured' ? '登录后可以建立团队与首场活动，查看当前账号有权访问的活动。' : '账号入口与独立配置已准备，连接云数据库后即可进行登录和隔离验证。'}</p>
      </div>
    </section>
    <div className="environment-columns">
      <section className="panel environment-account">
        <span className="eyebrow">01 / ACCOUNT</span><h2>StallRun 账号</h2>
        {!client ? <div className="environment-empty"><Database size={28} /><h3>等待独立云环境</h3><p>环境接通后，这里将提供邮箱注册、登录与活动入口。</p></div> : loading ? <p className="environment-loading" role="status">正在确认登录状态…</p> : user ? <>
          <div className="environment-user"><ShieldCheck size={21} /><div><strong>已确认登录</strong><p>{user.email ?? '已登录账号'}</p></div></div>
          <button className="secondary" disabled={submitting || creating} onClick={signOut}><LogOut size={15} />退出云账号</button>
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
          <div className="environment-activity-actions"><span>{teams.length} 个团队 · {events.length} 场活动</span><button className="text-button" disabled={loading || submitting || creating} onClick={() => setReload(value => value + 1)}><RefreshCw size={14} />刷新</button></div>
          {readError ? <p className="environment-error" role="alert">{readError}</p> : events.length === 0 ? <div className="environment-empty"><h3>当前账号暂无活动</h3><p>从下方建立一个团队与首场活动，即可开始准备。成员邀请将在后续接入。</p></div> : <ul className="environment-event-list">{events.map(activity => <li key={activity.id}><div><strong>{activity.name}</strong><small>{teams.find(team => team.id === activity.team_id)?.name ?? '所属团队'}</small></div><span className="pill">{eventLabels[activity.status] ?? activity.status}</span></li>)}</ul>}
          <div className="environment-setup">
            <button className="environment-setup-toggle" disabled={creating} aria-expanded={setupOpen} aria-controls="workspace-setup-form" onClick={() => { setSetupOpen(value => !value); setSetupError(''); }}><Plus size={16} /><span>创建团队与首场活动</span><ChevronDown size={15} /></button>
            {setupOpen && <form id="workspace-setup-form" className="environment-setup-form" onSubmit={event => { event.preventDefault(); void createWorkspace(); }}>
              <p>一次建立一个新团队和它的第一场活动。你会成为团队拥有者与活动领队。</p>
              <label>团队名称<input required maxLength={120} value={setupInput.teamName} onChange={event => editSetup('teamName', event.target.value)} disabled={creating} placeholder="例如，同一跑摊组" /></label>
              <label>首场活动名称<input required maxLength={200} value={setupInput.eventName} onChange={event => editSetup('eventName', event.target.value)} disabled={creating} placeholder="例如，冬季即売会" /></label>
              <label>你的显示名<input required maxLength={80} value={setupInput.displayName} onChange={event => editSetup('displayName', event.target.value)} disabled={creating} placeholder="团队成员将看到这个名字" autoComplete="nickname" /></label>
              {pendingAttempt && <div className="environment-setup-uncertain"><p>上次提交的结果尚未确认。修改内容后提交会作为一次新建请求，原来的团队与活动可能已经建立。可以先刷新活动，或重试上次内容。</p><p>上次内容 · {pendingAttempt.input.teamName} / {pendingAttempt.input.eventName} / {pendingAttempt.input.displayName}</p><button type="button" className="secondary" disabled={creating} onClick={() => createWorkspace(pendingAttempt)}>重试上次内容</button></div>}
              <button className="primary" disabled={creating || submitting}>{creating ? '正在核对并创建…' : editedPendingAttempt ? '按当前内容另建团队' : pendingAttempt ? '重试建立团队与活动' : '建立团队与活动'}</button>
            </form>}
          </div>
          {setupError && <p className="environment-error" role="alert">{setupError}</p>}
          {setupMessage && <p className="environment-message" role="status">{setupMessage}</p>}
        </> : <div className="environment-empty"><Users size={28} /><h3>{client ? '登录后查看活动' : '活动将在云端独立保存'}</h3><p>团队成员关系决定可访问的活动及操作权限。</p></div>}
      </section>
    </div>
    <section className="panel environment-next">
      <span className="eyebrow">NEXT DEVELOPMENT</span><h2>接下来逐步打通现场流程</h2>
      <ol><li><Check size={15} /><div><strong>账号入口已接入</strong><p>邮箱回调配置已核验；真实邮件、会话恢复和退出仍需逐项验收。</p></div></li><li><Check size={15} /><div><strong>团队引导已部署</strong><p>受控创建团队与首场活动，数据库权限和事务检查已通过。</p></div></li><li><span>03</span><div><strong>下一步：团队与活动工作区</strong><p>选择活动、在已有团队新增活动，并接入成员邀请、角色与撤销。</p></div></li><li><span>04</span><div><strong>后续：云端现场流程</strong><p>地图与需求、在线购买、弱网恢复，再完成正式结算与手机试用。</p></div></li></ol>
      <a className="text-button" href="/documents/development-plan.md" download>下载开发执行计划</a>
    </section>
    <p className="environment-local-note">此页建立和读取云端团队与活动。规则演练的清单与购买记录保存在当前浏览器，本机演练数据和待发送队列由各自流程保存。</p>
  </div>;
}
