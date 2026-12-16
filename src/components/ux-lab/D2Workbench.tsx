// Base first, then D1 (tone ramps, shared cards), then D2 so equal-specificity overrides stay predictable.
import './ux-lab-base.css';
import './ux-lab-d1.css';
import './ux-lab-d2.css';
import { useEffect, useMemo, useState } from 'react';
import { Plus, Users } from 'lucide-react';
import { groupTeamsByRole, TEAM_ROLE_ORDER } from '../../lib/ux-lab-domain.ts';
import type { UxLabEvent, UxLabTeam, UxLabTeamRole } from '../../lib/ux-lab-types.ts';
import { D2TeamCard } from './D2TeamParts.tsx';
import { D2TeamDetail } from './D2TeamDetail.tsx';
import { D2TeamEditorDrawer, type D2EditorMode } from './D2TeamEditorDrawer.tsx';
import { canEditTeam, collectTeamMediaUrls, revokeMediaUrl, sweepMediaUrls } from './d2-media.ts';
import { roleMessageKey, useUxLabI18n } from './i18n.ts';

export interface D2WorkbenchProps {
  teams: UxLabTeam[];
  events: UxLabEvent[];
  onTeamsChange: (next: UxLabTeam[]) => void;
  onOpenTeamInD1: (teamId: string) => void;
  onToast: (message: string) => void;
}

type RoleFilter = 'all' | UxLabTeamRole;
const FILTERS: readonly RoleFilter[] = ['all', ...TEAM_ROLE_ORDER];

interface EditorState {
  mode: D2EditorMode;
  teamId: string | null;
  seq: number;
}

function scrollToTop() {
  if (typeof window !== 'undefined') window.scrollTo({ top: 0 });
}

/**
 * D2 · multi-team entry. The list page groups teams by role; a card opens the team view, and
 * owner / manager teams open the wizard drawer. Saves write straight back into the lab `teams`.
 */
export function D2Workbench({ teams, events, onTeamsChange, onOpenTeamInD1, onToast }: D2WorkbenchProps) {
  const { t } = useUxLabI18n();
  const [filter, setFilter] = useState<RoleFilter>('all');
  const [detailId, setDetailId] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [createdIds, setCreatedIds] = useState<readonly string[]>([]);

  const grouped = useMemo(() => groupTeamsByRole(teams), [teams]);
  const visible = grouped[filter];
  const detailTeam = detailId ? teams.find(team => team.id === detailId) ?? null : null;
  const editingTeam = editor?.teamId ? teams.find(team => team.id === editor.teamId) ?? null : null;

  // A lab reset remounts this workbench with fresh fixtures: revoke blob URLs nobody references anymore.
  // Mount-only on purpose; saves revoke their own replaced URLs in `handleSubmit`.
  useEffect(() => {
    sweepMediaUrls(teams.flatMap(team => collectTeamMediaUrls(team)));
  }, []);

  useEffect(() => {
    if (!highlightId || detailId || typeof document === 'undefined') return;
    const card = document.querySelector<HTMLElement>(`[data-team-id="${highlightId}"]`);
    card?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [highlightId, detailId]);

  const openEditor = (mode: D2EditorMode, teamId: string | null = null) => {
    setEditor(previous => ({ mode, teamId, seq: (previous?.seq ?? 0) + 1 }));
  };

  const openDetail = (teamId: string) => {
    setDetailId(teamId);
    setHighlightId(null);
    scrollToTop();
  };

  const backToList = () => {
    const from = detailId;
    setDetailId(null);
    setHighlightId(from);
  };

  const handleSubmit = (saved: UxLabTeam) => {
    if (editor?.mode === 'create') {
      onTeamsChange([...teams, saved]);
      setFilter('all');
      setDetailId(null);
      setHighlightId(saved.id);
      setCreatedIds(previous => [...previous, saved.id]);
      onToast(t('d2.createdToast', { name: saved.name }));
    } else {
      const previous = teams.find(team => team.id === saved.id);
      const kept = new Set(collectTeamMediaUrls(saved));
      for (const url of collectTeamMediaUrls(previous)) {
        if (!kept.has(url)) revokeMediaUrl(url);
      }
      onTeamsChange(teams.map(team => (team.id === saved.id ? saved : team)));
      onToast(t('d2.editor.savedToast'));
    }
    setEditor(null);
  };

  const editorNode = editor && (editor.mode === 'create' || editingTeam) ? (
    <D2TeamEditorDrawer
      key={`${editor.mode}-${editor.teamId ?? 'new'}-${editor.seq}`}
      mode={editor.mode}
      team={editor.mode === 'edit' ? editingTeam : null}
      onClose={() => setEditor(null)}
      onSubmit={handleSubmit}
    />
  ) : null;

  if (detailTeam) {
    return (
      <div className="ux-d2">
        <D2TeamDetail
          team={detailTeam}
          events={events}
          onBack={backToList}
          onEdit={canEditTeam(detailTeam.role) ? () => openEditor('edit', detailTeam.id) : undefined}
          onOpenInD1={() => onOpenTeamInD1(detailTeam.id)}
        />
        {editorNode}
      </div>
    );
  }

  return (
    <div className="ux-d2">
      <header className="ux-d2-head">
        <div className="ux-d2-head-text">
          <h2 className="ux-section-title">
            <Users size={18} aria-hidden="true" />
            {t('d2.heading')}
            <span className="ux-d2-count ux-num">{teams.length}</span>
          </h2>
          <p className="ux-section-sub">{t('d2.subheading')}</p>
        </div>
        <button type="button" className="ux-btn ux-btn--primary ux-d2-create" onClick={() => openEditor('create')}>
          <Plus size={16} aria-hidden="true" />
          <span>{t('d2.createTeam')}</span>
        </button>
      </header>

      <div className="ux-d2-filter" role="group" aria-label={t('d2.filterLabel')}>
        {FILTERS.map(role => (
          <button
            key={role}
            type="button"
            className="ux-chip ux-d2-filter-chip"
            data-role={role}
            aria-pressed={filter === role}
            onClick={() => setFilter(role)}
          >
            {role === 'all' ? null : <i className="ux-d2-role-dot" aria-hidden="true" />}
            <span>{role === 'all' ? t('role.all') : t(roleMessageKey(role))}</span>
            <span className="ux-d2-filter-count ux-num">{grouped[role].length}</span>
          </button>
        ))}
      </div>

      {visible.length > 0 ? (
        <div className="ux-d2-grid">
          {visible.map(team => (
            <D2TeamCard
              key={team.id}
              team={team}
              highlighted={team.id === highlightId}
              isNew={createdIds.includes(team.id)}
              onOpen={() => openDetail(team.id)}
              onOpenInD1={() => onOpenTeamInD1(team.id)}
              onEdit={canEditTeam(team.role) ? () => openEditor('edit', team.id) : undefined}
            />
          ))}
        </div>
      ) : (
        <div className="ux-empty" role="note">
          <Users size={22} aria-hidden="true" />
          <strong>{t('d2.emptyRole')}</strong>
        </div>
      )}

      {editorNode}
    </div>
  );
}

export default D2Workbench;
