import type { RefObject } from 'react';
import { ChevronDown, FileInput, FlaskConical, Images, Plus } from 'lucide-react';
import type { LegacyWorkspaceAttempt, TeamCreateAttempt, TeamCreateInput } from '../../lib/team-attempt.ts';
import { Button } from '../../ui/index.ts';
import InstallApp from '../InstallApp.tsx';

/** Pre-upgrade "team + activity" creation that still awaits confirmation. Replays reuse the original operation id. */
export function LegacyWorkspaceRecoveryPanel({ attempt, passphrase, onPassphraseChange, error, recovering, busy, onRecover, onDismiss }: {
  attempt: LegacyWorkspaceAttempt;
  passphrase: string;
  onPassphraseChange: (value: string) => void;
  error: string;
  recovering: boolean;
  busy: boolean;
  onRecover: () => void;
  onDismiss: () => void;
}) {
  return (
    <section className="panel environment-setup" aria-label="旧版创建进度恢复">
      <p className="environment-setup-uncertain" role="status">
        检测到升级前待核对的团队与活动创建：「{attempt.input.teamName} / {attempt.input.eventName}」。核对会复用原操作编号，不会重复建队。
      </p>
      {attempt.input.configurePassphrase && (
        <label style={{ display: 'block', marginTop: 8 }}>
          如需重试含合言葉的旧版创建，请补填合言葉（已建成则留空即可核对）
          <input type="text" value={passphrase}
            onChange={ev => onPassphraseChange(ev.currentTarget.value)}
            disabled={busy} placeholder="可选：上次设置的合言葉" />
        </label>
      )}
      {error && <p className="environment-error" role="alert">{error}</p>}
      <div className="environment-form-actions" style={{ marginTop: 8 }}>
        <Button type="button" variant="primary" size="sm" scene="crisp" loading={recovering} disabled={busy}
          onClick={onRecover}>
          核对并恢复旧版创建
        </Button>
        <Button type="button" variant="ghost" size="sm" scene="crisp" disabled={busy}
          onClick={onDismiss}>
          清除此待核对记录
        </Button>
      </div>
    </section>
  );
}

/** Personal profile → "创建新团队" (standalone team without an activity). */
export function TeamCreatePanel({ sectionRef, open, input, pendingAttempt, creating, busy, error, message, onToggle, onEdit, onSubmit, onCancel }: {
  sectionRef: RefObject<HTMLElement | null>;
  open: boolean;
  input: TeamCreateInput;
  pendingAttempt: TeamCreateAttempt | null;
  creating: boolean;
  busy: boolean;
  error: string;
  message: string;
  onToggle: () => void;
  onEdit: (field: 'teamName' | 'displayName', value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  return (
    <section ref={sectionRef} className="panel environment-setup" aria-label="创建团队">
      <button type="button" className="environment-setup-toggle" disabled={busy} aria-expanded={open}
        aria-controls="workspace-team-create-form" onClick={onToggle}><Plus size={17} /><span>创建新团队</span><ChevronDown size={15} /></button>
      {open && <form id="workspace-team-create-form" className="environment-setup-form" onSubmit={event => { event.preventDefault(); onSubmit(); }}>
        <p className="environment-local-note">先创建团队，进入团队主页后再于团队下新建具体活动与地图模板。</p>
        <label>团队名称<input required maxLength={120} value={input.teamName} onChange={event => onEdit('teamName', event.target.value)} disabled={busy || Boolean(pendingAttempt)} placeholder="例如，同一跑摊组" /></label>
        <label>团队内显示名<input required maxLength={80} value={input.displayName} onChange={event => onEdit('displayName', event.target.value)}
          disabled={busy || Boolean(pendingAttempt)} autoComplete="nickname" placeholder="例如，你的昵称" /></label>
        {pendingAttempt && <p className="environment-setup-uncertain">重试会核对上次提交，不会重复建立同名团队。</p>}
        <div className="environment-form-actions">
          <Button type="submit" variant="primary" size="sm" scene="crisp" loading={creating} disabled={busy}>
            {creating ? '正在创建…' : pendingAttempt ? '核对上次创建' : '建立团队'}
          </Button>
          {!pendingAttempt && <Button type="button" variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={onCancel}>
            取消
          </Button>}
        </div>
      </form>}
      {error && <p className="environment-error" role="alert">{error}</p>}
      {message && <p className="environment-message" role="status">{message}</p>}
    </section>
  );
}

/** Personal home → "本机演练" shortcuts (browser-local rehearsal, no cloud writes). */
export function LocalPracticeDetails() {
  return (
    <details className="panel environment-practice environment-practice-home">
      <summary>
        <span className="environment-practice-icon" aria-hidden="true"><FlaskConical size={18} /></span>
        <span className="environment-practice-titles">
          <strong>本机演练</strong>
          <small>在当前设备离线练习订单导入与现场购买</small>
        </span>
        <ChevronDown className="environment-practice-chevron" size={18} aria-hidden="true" />
      </summary>
      <div className="environment-practice-body">
        <div className="environment-home-links">
          <a className="environment-practice-link" href="#fixture"><Images size={15} aria-hidden="true" />订单图片演练</a>
          <a className="environment-practice-link" href="#import"><FileInput size={15} aria-hidden="true" />需求导入演练</a>
          <InstallApp />
        </div>
      </div>
    </details>
  );
}
