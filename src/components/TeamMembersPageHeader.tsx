import { BookUser, KeyRound, Route, Users } from 'lucide-react';
import './team-members.css';

const sections = [
  { id: 'team-roster', label: '成员名册', icon: Users, managed: false },
  { id: 'team-route-permissions', label: '路线权限', icon: Route, managed: true },
  { id: 'team-customer-presets', label: '常用客户名', icon: BookUser, managed: false },
  { id: 'team-access-passphrases', label: '团队合言葉', icon: KeyRound, managed: true },
] as const;

/** Page heading for 团队 · 正式成员与合言葉 with in-page shortcuts to each management card. */
export default function TeamMembersPageHeader({ teamLabel, teamName, canManage }: {
  teamLabel: string;
  teamName: string;
  /** Route permissions and team passphrases are only rendered for team managers. */
  canManage: boolean;
}) {
  const shown = sections.filter(section => canManage || !section.managed);
  return <header className="environment-activity-heading panel team-page-heading">
    <div>
      <p>{teamLabel}</p>
      <h1>{teamName} · 正式成员与合言葉</h1>
      <p className="team-page-intro">{canManage
        ? '管理团队正式成员的角色、现场路线权限与加入团队的合言葉。'
        : '查看团队正式成员名册，点击成员可查看名片。'}</p>
      {shown.length > 1 && <nav className="team-page-guide" aria-label="本页区块">
        {shown.map(({ id, label, icon: Icon }) => <button key={id} type="button" className="team-page-guide-link" onClick={() => {
          const target = document.getElementById(id);
          if (!target) return;
          const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
          target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
        }}><Icon size={14} aria-hidden="true" />{label}</button>)}
      </nav>}
    </div>
  </header>;
}
