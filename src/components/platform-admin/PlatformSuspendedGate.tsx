import { useId } from 'react';
import { LogOut, RefreshCw, ShieldAlert } from 'lucide-react';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import { Button } from '../../ui/index.ts';
import './platform-users.css';

export type PlatformSuspendedGateProps = {
  reason?: string;
  busy?: boolean;
  onRefresh: () => void;
  onSignOut: () => void;
};

export function PlatformSuspendedGate({ reason, busy = false, onRefresh, onSignOut }: PlatformSuspendedGateProps) {
  const { t } = useWorkspaceMessages();
  const titleId = useId();
  const reasonText = reason?.trim() ?? '';
  return (
    <section data-ui-root="" data-ui-scene="crisp" className="pau-suspended-gate" aria-labelledby={titleId}>
      <div className="pau-gate-card">
        <span className="pau-gate-icon" aria-hidden="true"><ShieldAlert size={24} /></span>
        <h1 id={titleId}>{t('platformSuspendedTitle')}</h1>
        <p>{t('platformSuspendedDesc')}</p>
        {reasonText ? (
          <div className="pau-gate-reason">
            <strong>{t('platformSuspendedReasonLabel')}</strong>
            <span>{reasonText}</span>
          </div>
        ) : null}
        <div className="pau-gate-actions">
          <Button variant="primary" loading={busy} onClick={onRefresh}>
            {busy ? null : <RefreshCw size={15} aria-hidden="true" />}
            {t('platformSuspendedRefreshBtn')}
          </Button>
          {/* Signing out stays available while the status check is running. */}
          <Button onClick={onSignOut}>
            <LogOut size={15} aria-hidden="true" />
            {t('platformSuspendedSignOutBtn')}
          </Button>
        </div>
      </div>
    </section>
  );
}
