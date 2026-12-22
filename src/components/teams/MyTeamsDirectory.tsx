import { useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ArrowRight, Pencil, Plus, Users } from 'lucide-react';
import { resolveTeamUiPermissions } from '../../lib/team-editor-flow.ts';
import { useTeamAssets } from '../../lib/useTeamAssets.ts';
import { groupProfileTeams, type ProfileTeamTab } from '../../lib/workspace-directory.ts';
import type { TeamRow } from '../../lib/workspace-selection.ts';
import { useWorkspaceMessages, type WorkspaceMessageKey } from '../../i18n/workspace.ts';
import { Button } from '../../ui/index.ts';
import {
  TeamArtwork, TeamAvatar, TeamCodeTag, TeamGalleryCountTag, TeamRoleBadge, TeamStatsRow,
} from './TeamBrandVisuals.tsx';

const FILTERS: readonly { id: ProfileTeamTab; labelKey: WorkspaceMessageKey; role?: string }[] = [
  { id: 'all', labelKey: 'teamsFilterAll' },
  { id: 'owned', labelKey: 'teamsFilterOwned', role: 'owner' },
  { id: 'managing', labelKey: 'teamsFilterManaging', role: 'admin' },
  { id: 'participating', labelKey: 'teamsFilterParticipating', role: 'member' },
];

export interface MyTeamsDirectoryProps {
  teams: readonly TeamRow[];
  client?: SupabaseClient | null | undefined;
  userId?: string | null | undefined;
  disabled?: boolean;
  onOpenTeam: (teamId: string) => void;
  onEditTeam?: ((teamId: string) => void) | undefined;
  onCreateTeam?: (() => void) | undefined;
}

/** Personal home → "我的团队": formal teams only, role filter rail and 16:9 brand cards. */
export default function MyTeamsDirectory({
  teams, client, userId, disabled = false, onOpenTeam, onEditTeam, onCreateTeam,
}: MyTeamsDirectoryProps) {
  const { t } = useWorkspaceMessages();
  const [filter, setFilter] = useState<ProfileTeamTab>('all');
  // groupProfileTeams drops event_guest rows: event-only guests never see team branding here.
  const groups = useMemo(() => groupProfileTeams(teams), [teams]);
  const shown = groups[filter];
  const assetPaths = useMemo(() => groups.all.flatMap(team => [team.iconPath, team.bannerPath]), [groups]);
  const urls = useTeamAssets(client, userId, assetPaths);

  const activeFilter = FILTERS.find(item => item.id === filter);
  return (
    <section className="team-directory" aria-label={t('teamsSectionAria')}>
      <div className="team-directory-head">
        <h2 className="team-directory-title">
          <Users size={16} aria-hidden="true" />
          <span>{t('teamsHeading')}</span>
          <span className="team-directory-count ui-num">{t('teamsCount', { count: groups.all.length })}</span>
        </h2>
        {onCreateTeam ? (
          <Button variant="primary" size="sm" scene="crisp" disabled={disabled} onClick={onCreateTeam}>
            <Plus size={14} aria-hidden="true" />{t('teamsCreateBtn')}
          </Button>
        ) : null}
      </div>

      {groups.all.length > 0 ? (
        <div className="team-filter" role="group" aria-label={t('teamsFilterRoleAria')}>
          {FILTERS.map(item => (
            <button key={item.id} type="button" className="team-filter-chip" data-role={item.role}
              aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}>
              <span>{t(item.labelKey)}</span>
              <span className="team-filter-count">{groups[item.id].length}</span>
            </button>
          ))}
        </div>
      ) : null}

      {shown.length ? (
        <ul className="team-grid">
          {shown.map(team => {
            const permissions = resolveTeamUiPermissions(team);
            const canEdit = permissions.canEditProfile && Boolean(onEditTeam);
            const bannerUrl = team.bannerPath ? urls.get(team.bannerPath) : undefined;
            const iconUrl = team.iconPath ? urls.get(team.iconPath) : undefined;
            const palette = team.palette ?? 'pine';
            return (
              <li key={team.id}>
                <article className="team-card" data-team-id={team.id} data-palette={palette}>
                  <button type="button" className="team-card-hit" disabled={disabled}
                    aria-label={t('teamsOpenTeamAria', { name: team.name })} onClick={() => onOpenTeam(team.id)} />
                  <div className="team-card-media">
                    <TeamArtwork palette={palette} motif={team.bannerMotif ?? 'comiket'} code={team.shortCode}
                      crop={team.bannerCrop} imageUrl={team.bannerPath ? bannerUrl : undefined} />
                    <TeamRoleBadge role={team.role} className="team-card-role" />
                  </div>
                  <div className="team-card-body">
                    <TeamAvatar name={team.name} palette={palette} iconInitial={team.iconInitial} imageUrl={iconUrl}
                      size="lg" className="team-card-icon" />
                    <div className="team-card-head">
                      <h3 className="team-card-title">{team.name}</h3>
                      <TeamCodeTag code={team.shortCode} />
                    </div>
                    {team.summary ? <p className="team-card-summary">{team.summary}</p> : null}
                    <TeamStatsRow memberCount={team.memberCount} totalEventCount={team.totalEventCount}
                      activeEventCount={team.activeEventCount} />
                    <div className="team-card-foot">
                      <TeamGalleryCountTag count={team.galleryCount ?? 0} />
                      <span className="team-card-actions">
                        <Button variant="tonal" size="sm" scene="crisp" disabled={disabled}
                          aria-label={t('teamsOpenDirectoryAria', { name: team.name })} onClick={() => onOpenTeam(team.id)}>
                          <ArrowRight size={14} aria-hidden="true" />{t('teamsOpenDirectoryBtn')}
                        </Button>
                        {canEdit ? (
                          <Button variant="secondary" size="sm" scene="crisp" disabled={disabled} data-team-edit={team.id}
                            aria-label={t('teamsEditTeamAria', { name: team.name })} onClick={() => onEditTeam?.(team.id)}>
                            <Pencil size={13} aria-hidden="true" />{t('teamsEditTeamBtn')}
                          </Button>
                        ) : null}
                      </span>
                    </div>
                  </div>
                </article>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="team-empty">{filter === 'all'
          ? t('teamsEmptyAll')
          : t('teamsEmptyFiltered', { filterLabel: activeFilter ? t(activeFilter.labelKey) : '' })}</p>
      )}
    </section>
  );
}
