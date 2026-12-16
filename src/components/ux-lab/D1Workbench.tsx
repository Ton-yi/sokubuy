import { useMemo, useState } from 'react';
import { ArrowLeft, House, Layers, Lock, User, Users } from 'lucide-react';
import { assignEventsToFolder, removeEventsFromFolder } from '../../lib/ux-lab-domain.ts';
import type { UxLabEvent, UxLabFolder, UxLabFolderScope, UxLabPersonalNote, UxLabTeam } from '../../lib/ux-lab-types.ts';
import { ViewToggle } from './D1Controls.tsx';
import { D1FolderDialog, type FolderCommitOutcome } from './D1FolderDialog.tsx';
import { D1PersonalHome } from './D1PersonalHome.tsx';
import { D1PersonalNoteSheet } from './D1PersonalNoteSheet.tsx';
import { D1SchemeC } from './D1SchemeC.tsx';
import {
  buildFolderTree,
  D1Context,
  folderName,
  type D1ContextValue,
  type D1FolderRequest,
  type D1NoteDraft,
  type D1NoteMode,
  type D1Perspective,
  type D1ViewMode,
} from './d1-model.ts';
import { roleMessageKey, useUxLabI18n, type UxLabMessageKey } from './i18n.ts';
// Base first so D1 overrides always win at equal specificity.
import './ux-lab-base.css';
import './ux-lab-d1.css';
import './ux-lab-extras.css';

export interface D1WorkbenchProps {
  teams: UxLabTeam[];
  events: UxLabEvent[];
  folders: UxLabFolder[];
  onFoldersChange: (next: UxLabFolder[]) => void;
  notesByEventId: Readonly<Record<string, UxLabPersonalNote>>;
  /** Persists a note draft (empty drafts delete the note); returns `false` when the domain rejects it. */
  onSaveNote: (eventId: string, draft: D1NoteDraft) => boolean;
  /** Open the directory in the year / month timeline (legacy `scheme=b` deep links). */
  initialTimeline?: boolean;
  teamId: string | null;
  onTeamChange: (teamId: string) => void;
  viewMode: D1ViewMode;
  onViewModeChange: (mode: D1ViewMode) => void;
  onToast: (message: string) => void;
}

interface NoteTarget {
  eventId: string;
  initialMode: D1NoteMode;
}

export function D1Workbench({
  teams,
  events,
  folders,
  onFoldersChange,
  notesByEventId,
  onSaveNote,
  initialTimeline = false,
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
  const [noteTarget, setNoteTarget] = useState<NoteTarget | null>(null);
  // Remembered across the Scheme C remount that happens on every team / scope switch.
  const [timeline, setTimeline] = useState(initialTimeline);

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
    notesByEventId,
    openNote: (eventId, initialMode = 'preview') => setNoteTarget({ eventId, initialMode }),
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
        : outcome.kind === 'edit' ? 'd1.toast.updated' : 'd1.toast.deleted';
      onToast(t(key, { folder: outcome.folder.name }));
    }
    setRequest(null);
  };

  /** Edit-first opens (and cleared notes) close on save; preview opens fall back to the refreshed preview. */
  const saveNote = (eventId: string, draft: D1NoteDraft) => {
    if (!onSaveNote(eventId, draft)) return;
    const cleared = !draft.markdown.trim() && draft.images.length === 0;
    if (cleared || noteTarget?.initialMode === 'edit') setNoteTarget(null);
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
        </section>

        <div className="ux-d1-stage" data-scheme={homeVisible ? 'home' : 'c'}>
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
          ) : (
            <D1SchemeC key={stageKey} initialTimeline={timeline} onTimelineChange={setTimeline} />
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
      <D1PersonalNoteSheet
        event={noteTarget ? events.find(event => event.id === noteTarget.eventId) ?? null : null}
        note={noteTarget ? notesByEventId[noteTarget.eventId] ?? null : null}
        initialMode={noteTarget ? noteTarget.initialMode : 'preview'}
        onClose={() => setNoteTarget(null)}
        onSave={saveNote}
      />
    </D1Context.Provider>
  );
}

export default D1Workbench;
