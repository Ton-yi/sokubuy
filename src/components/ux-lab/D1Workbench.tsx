import { useMemo, useState } from 'react';
import { ArrowLeft, House, Layers, Lock, User, Users } from 'lucide-react';
import { assignEventsToFolder, removeEventsFromFolder } from '../../lib/ux-lab-domain.ts';
import type { D1Scheme } from '../../lib/ux-lab-route.ts';
import type { UxLabEvent, UxLabFolder, UxLabFolderScope, UxLabTeam } from '../../lib/ux-lab-types.ts';
import { ViewToggle } from './D1Controls.tsx';
import { D1FolderDialog, type FolderCommitOutcome } from './D1FolderDialog.tsx';
import { D1PersonalHome } from './D1PersonalHome.tsx';
import { D1SchemeA } from './D1SchemeA.tsx';
import { D1SchemeB } from './D1SchemeB.tsx';
import { D1SchemeC } from './D1SchemeC.tsx';
import {
  buildFolderTree,
  D1Context,
  folderName,
  type D1ContextValue,
  type D1FolderRequest,
  type D1Perspective,
  type D1ViewMode,
} from './d1-model.ts';
import { roleMessageKey, useUxLabI18n, type UxLabMessageKey } from './i18n.ts';
// Base first so D1 overrides always win at equal specificity.
import './ux-lab-base.css';
import './ux-lab-d1.css';

const SCHEMES: readonly { id: D1Scheme; name: UxLabMessageKey; title: UxLabMessageKey; desc: UxLabMessageKey }[] = [
  { id: 'a', name: 'd1.scheme.a.name', title: 'd1.scheme.a.title', desc: 'd1.scheme.a.desc' },
  { id: 'b', name: 'd1.scheme.b.name', title: 'd1.scheme.b.title', desc: 'd1.scheme.b.desc' },
  { id: 'c', name: 'd1.scheme.c.name', title: 'd1.scheme.c.title', desc: 'd1.scheme.c.desc' },
];

export interface D1WorkbenchProps {
  teams: UxLabTeam[];
  events: UxLabEvent[];
  folders: UxLabFolder[];
  onFoldersChange: (next: UxLabFolder[]) => void;
  scheme: D1Scheme;
  onSchemeChange: (scheme: D1Scheme) => void;
  teamId: string | null;
  onTeamChange: (teamId: string) => void;
  viewMode: D1ViewMode;
  onViewModeChange: (mode: D1ViewMode) => void;
  onToast: (message: string) => void;
}

export function D1Workbench({
  teams,
  events,
  folders,
  onFoldersChange,
  scheme,
  onSchemeChange,
  teamId,
  onTeamChange,
  viewMode,
  onViewModeChange,
  onToast,
}: D1WorkbenchProps) {
  const { t } = useUxLabI18n();
  const [perspective, setPerspective] = useState<D1Perspective>('team');
  const [personalView, setPersonalView] = useState<'home' | 'manage'>('home');
  const [request, setRequest] = useState<D1FolderRequest | null>(null);

  const activeTeam = teams.find(team => team.id === teamId) ?? teams[0] ?? null;
  const activeTeamId = activeTeam ? activeTeam.id : null;
  const scope: UxLabFolderScope = perspective === 'team' ? 'team' : 'personal';
  const scopeEvents = useMemo(
    () => (scope === 'team' ? events.filter(event => event.teamId === activeTeamId) : events),
    [scope, events, activeTeamId],
  );
  const scopeFolders = useMemo(
    () => folders.filter(folder => (scope === 'personal'
      ? folder.scope === 'personal'
      : folder.scope === 'team' && folder.teamId === activeTeamId)),
    [scope, folders, activeTeamId],
  );
  const tree = useMemo(() => buildFolderTree(scopeFolders, scopeEvents), [scopeFolders, scopeEvents]);
  const teamsById = useMemo(() => new Map(teams.map(team => [team.id, team])), [teams]);
  const activeScheme = SCHEMES.find(item => item.id === scheme) ?? SCHEMES[0];

  const context: D1ContextValue = {
    perspective,
    scope,
    teamId: activeTeamId,
    events: scopeEvents,
    folders: scopeFolders,
    tree,
    teamsById,
    viewMode,
    setViewMode: onViewModeChange,
    assign: (folderId, eventIds) => {
      if (eventIds.length === 0) return;
      onFoldersChange(assignEventsToFolder(folders, folderId, eventIds));
      onToast(t('d1.batch.doneToast', { count: eventIds.length, folder: folderName(folders, folderId) }));
    },
    unassign: (folderId, eventIds) => {
      if (eventIds.length === 0) return;
      onFoldersChange(removeEventsFromFolder(folders, folderId, eventIds));
      onToast(t('d1.toast.removed', { count: eventIds.length, folder: folderName(folders, folderId) }));
    },
    requestFolder: setRequest,
  };

  const commitFolders = (next: UxLabFolder[], outcome: FolderCommitOutcome) => {
    const pending = outcome.request.mode === 'create' ? outcome.request.assignEventIds ?? [] : [];
    if (outcome.kind === 'create' && pending.length > 0) {
      onFoldersChange(assignEventsToFolder(next, outcome.folder.id, pending));
      onToast(t('d1.batch.doneToast', { count: pending.length, folder: outcome.folder.name }));
    } else {
      onFoldersChange(next);
      const key: UxLabMessageKey = outcome.kind === 'create'
        ? 'd1.toast.created'
        : outcome.kind === 'rename' ? 'd1.toast.renamed' : 'd1.toast.deleted';
      onToast(t(key, { folder: outcome.folder.name }));
    }
    setRequest(null);
  };

  const homeVisible = perspective === 'personal' && personalView === 'home';
  const stageKey = `${scope}-${activeTeamId ?? 'none'}`;

  return (
    <D1Context.Provider value={context}>
      <div className="ux-d1">
        <section className="ux-d1-console" aria-label={t('d1.lab.controls')}>
          <div className="ux-d1-console-row">
            <div className="ux-seg ux-d1-persp" role="group" aria-label={t('d1.lab.controls')}>
              <button type="button" aria-pressed={perspective === 'team'} onClick={() => setPerspective('team')}>
                <Users size={15} aria-hidden="true" />
                <span>{t('d1.perspective.team')}</span>
              </button>
              <button type="button" aria-pressed={perspective === 'personal'} onClick={() => setPerspective('personal')}>
                <User size={15} aria-hidden="true" />
                <span>{t('d1.perspective.personal')}</span>
              </button>
            </div>
            <ViewToggle />
          </div>

          {perspective === 'team' ? (
            <div className="ux-d1-teams" role="group" aria-label={t('d1.teamScope.selectLabel')}>
              {teams.map(team => (
                <button
                  key={team.id}
                  type="button"
                  className="ux-d1-team"
                  data-tone={team.palette}
                  aria-pressed={team.id === activeTeamId}
                  onClick={() => onTeamChange(team.id)}
                >
                  <b className="ux-d1-team-icon">{team.iconInitial}</b>
                  <span className="ux-d1-team-name">{team.name}</span>
                  <span className="ux-d1-team-role">{t(roleMessageKey(team.role))}</span>
                </button>
              ))}
            </div>
          ) : (
            <div className="ux-seg ux-d1-sub" role="group" aria-label={t('d1.perspective.personal')}>
              <button type="button" aria-pressed={personalView === 'home'} onClick={() => setPersonalView('home')}>
                <House size={15} aria-hidden="true" />
                <span>{t('d1.personalSub.home')}</span>
              </button>
              <button type="button" aria-pressed={personalView === 'manage'} onClick={() => setPersonalView('manage')}>
                <Layers size={15} aria-hidden="true" />
                <span>{t('d1.personalSub.manage')}</span>
              </button>
            </div>
          )}

          <div className="ux-d1-schemes" role="group" aria-label={t('d1.scheme.label')}>
            {SCHEMES.map(item => (
              <button
                key={item.id}
                type="button"
                className="ux-d1-scheme"
                aria-pressed={scheme === item.id}
                onClick={() => onSchemeChange(item.id)}
              >
                <span className="ux-d1-scheme-name">{t(item.name)}</span>
                <span className="ux-d1-scheme-title">{t(item.title)}</span>
              </button>
            ))}
          </div>
          <p className="ux-d1-scheme-desc">
            <strong>{t(activeScheme.name)}</strong>
            <span>{t(activeScheme.desc)}</span>
          </p>
        </section>

        <div className="ux-d1-stage" data-scheme={homeVisible ? 'home' : scheme}>
          {homeVisible ? null : (
            <div className="ux-d1-scopebar">
              {perspective === 'team' ? (
                <span className="ux-scope-badge" data-tone={activeTeam ? activeTeam.palette : 'pine'}>
                  <Users size={14} aria-hidden="true" />
                  <span>{t('d1.teamScope.badge')}</span>
                  <b>{activeTeam ? activeTeam.name : ''}</b>
                </span>
              ) : (
                <>
                  <button type="button" className="ux-btn ux-btn--ghost" onClick={() => setPersonalView('home')}>
                    <ArrowLeft size={15} aria-hidden="true" />
                    <span>{t('d1.personalManage.backHome')}</span>
                  </button>
                  <span className="ux-scope-badge" data-personal="true">
                    <Lock size={14} aria-hidden="true" />
                    <span>{t('d1.personalManage.badge')}</span>
                  </span>
                </>
              )}
            </div>
          )}
          {homeVisible ? (
            <D1PersonalHome onViewAll={() => setPersonalView('manage')} />
          ) : scheme === 'b' ? (
            <D1SchemeB key={stageKey} />
          ) : scheme === 'c' ? (
            <D1SchemeC key={stageKey} />
          ) : (
            <D1SchemeA key={stageKey} />
          )}
        </div>
      </div>

      <D1FolderDialog
        request={request}
        scope={scope}
        teamId={activeTeamId}
        allFolders={folders}
        scopeFolders={scopeFolders}
        onClose={() => setRequest(null)}
        onCommit={commitFolders}
      />
    </D1Context.Provider>
  );
}

export default D1Workbench;
