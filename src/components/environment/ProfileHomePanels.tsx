import type { RefObject } from 'react';
import { ChevronDown, FileInput, FlaskConical, Images, Plus } from 'lucide-react';
import type { LegacyWorkspaceAttempt, TeamCreateAttempt, TeamCreateInput } from '../../lib/team-attempt.ts';
import { Button } from '../../ui/index.ts';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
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
  const { t } = useWorkspaceMessages();
  return (
    <section className="panel environment-setup" aria-label={t('homeLegacyAria')}>
      <p className="environment-setup-uncertain" role="status">
        {t('homeLegacyDesc', { teamName: attempt.input.teamName, eventName: attempt.input.eventName })}
      </p>
      {attempt.input.configurePassphrase && (
        <label style={{ display: 'block', marginTop: 8 }}>
          {t('homeLegacyPassphraseLabel')}
          <input type="text" value={passphrase}
            onChange={ev => onPassphraseChange(ev.currentTarget.value)}
            disabled={busy} placeholder={t('homeLegacyPassphrasePlaceholder')} />
        </label>
      )}
      {error && <p className="environment-error" role="alert">{error}</p>}
      <div className="environment-form-actions" style={{ marginTop: 8 }}>
        <Button type="button" variant="primary" size="sm" scene="crisp" loading={recovering} disabled={busy}
          onClick={onRecover}>
          {t('homeLegacyVerifyBtn')}
        </Button>
        <Button type="button" variant="ghost" size="sm" scene="crisp" disabled={busy}
          onClick={onDismiss}>
          {t('homeLegacyClearBtn')}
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
  const { t } = useWorkspaceMessages();
  return (
    <section ref={sectionRef} className="panel environment-setup" aria-label={t('homeCreateTeamAria')}>
      <button type="button" className="environment-setup-toggle" disabled={busy} aria-expanded={open}
        aria-controls="workspace-team-create-form" onClick={onToggle}><Plus size={17} /><span>{t('homeCreateTeamHeading')}</span><ChevronDown size={15} /></button>
      {open && <form id="workspace-team-create-form" className="environment-setup-form" onSubmit={event => { event.preventDefault(); onSubmit(); }}>
        <p className="environment-local-note">{t('homeCreateTeamNote')}</p>
        <label>{t('homeTeamNameLabel')}<input required maxLength={120} value={input.teamName} onChange={event => onEdit('teamName', event.target.value)} disabled={busy || Boolean(pendingAttempt)} placeholder={t('homeTeamNamePlaceholder')} /></label>
        <label>{t('homeDisplayNameLabel')}<input required maxLength={80} value={input.displayName} onChange={event => onEdit('displayName', event.target.value)}
          disabled={busy || Boolean(pendingAttempt)} autoComplete="nickname" placeholder={t('homeDisplayNamePlaceholder')} /></label>
        {pendingAttempt && <p className="environment-setup-uncertain">{t('homePendingTeamHint')}</p>}
        <div className="environment-form-actions">
          <Button type="submit" variant="primary" size="sm" scene="crisp" loading={creating} disabled={busy}>
            {creating ? t('commonCreating') : pendingAttempt ? t('homeVerifyLastCreate') : t('homeSubmitCreateTeam')}
          </Button>
          {!pendingAttempt && <Button type="button" variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={onCancel}>
            {t('commonCancel')}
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
  const { t } = useWorkspaceMessages();
  return (
    <details className="panel environment-practice environment-practice-home">
      <summary>
        <span className="environment-practice-icon" aria-hidden="true"><FlaskConical size={18} /></span>
        <span className="environment-practice-titles">
          <strong>{t('homeLocalPracticeTitle')}</strong>
          <small>{t('homeLocalPracticeDesc')}</small>
        </span>
        <ChevronDown className="environment-practice-chevron" size={18} aria-hidden="true" />
      </summary>
      <div className="environment-practice-body">
        <div className="environment-home-links">
          <a className="environment-practice-link" href="#fixture"><Images size={15} aria-hidden="true" />{t('appearanceFixtureLink')}</a>
          <a className="environment-practice-link" href="#import"><FileInput size={15} aria-hidden="true" />{t('appearanceImportLink')}</a>
          <InstallApp />
        </div>
      </div>
    </details>
  );
}
