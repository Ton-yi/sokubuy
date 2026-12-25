import { BookUser, KeyRound, Route, Users } from 'lucide-react';
import { useWorkspaceMessages, type WorkspaceMessageKey } from '../i18n/workspace.ts';
import './team-members.css';

const sections: readonly { id: string; labelKey: WorkspaceMessageKey; icon: typeof Users; managed: boolean }[] = [
  { id: 'team-roster', labelKey: 'tmHeaderTabRoster', icon: Users, managed: false },
  { id: 'team-route-permissions', labelKey: 'tmHeaderTabRoutes', icon: Route, managed: true },
  { id: 'team-customer-presets', labelKey: 'tmHeaderTabPresets', icon: BookUser, managed: true },
  { id: 'team-access-passphrases', labelKey: 'tmHeaderTabPassphrases', icon: KeyRound, managed: true },
];

/** Page heading for 团队 · 正式成员与合言葉 with in-page shortcuts to each management card. */
export default function TeamMembersPageHeader({ teamLabel, teamName, canManage, hideGuide = false }: {
  teamLabel: string;
  teamName: string;
  /** Route permissions and team passphrases are only rendered for team managers. */
  canManage: boolean;
  /** Drops the jump links when the page renders its own segmented sub-tabs instead. */
  hideGuide?: boolean;
}) {
  const { t } = useWorkspaceMessages();
  const shown = sections.filter(section => canManage || !section.managed);
  return <header className="environment-activity-heading panel team-page-heading">
    <div>
      <p>{teamLabel}</p>
      <h1>{t('tmHeaderTitle', { teamName })}</h1>
      <p className="team-page-intro">{canManage ? t('tmHeaderSubtitleManager') : t('tmHeaderSubtitleMember')}</p>
      {!hideGuide && shown.length > 1 && <nav className="team-page-guide" aria-label={t('tmHeaderNavAria')}>
        {shown.map(({ id, labelKey, icon: Icon }) => <button key={id} type="button" className="team-page-guide-link" onClick={() => {
          const target = document.getElementById(id);
          if (!target) return;
          const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
          target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
        }}><Icon size={14} aria-hidden="true" />{t(labelKey)}</button>)}
      </nav>}
    </div>
  </header>;
}
