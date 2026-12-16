import { useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ArrowRight, Pencil, Plus, Users } from 'lucide-react';
import { resolveTeamUiPermissions } from '../../lib/team-editor-flow.ts';
import { useTeamAssets } from '../../lib/useTeamAssets.ts';
import { groupProfileTeams, type ProfileTeamTab } from '../../lib/workspace-directory.ts';
import type { TeamRow } from '../../lib/workspace-selection.ts';
import { Button } from '../../ui/index.ts';
import {
  TeamArtwork, TeamAvatar, TeamCodeTag, TeamGalleryCountTag, TeamRoleBadge, TeamStatsRow,
} from './TeamBrandVisuals.tsx';

const FILTERS: readonly { id: ProfileTeamTab; label: string; role?: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'owned', label: '拥有', role: 'owner' },
  { id: 'managing', label: '管理', role: 'admin' },
  { id: 'participating', label: '参与', role: 'member' },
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
  const [filter, setFilter] = useState<ProfileTeamTab>('all');
  // groupProfileTeams drops event_guest rows: event-only guests never see team branding here.
  const groups = useMemo(() => groupProfileTeams(teams), [teams]);
  const shown = groups[filter];
  const assetPaths = useMemo(() => groups.all.flatMap(team => [team.iconPath, team.bannerPath]), [groups]);
  const urls = useTeamAssets(client, userId, assetPaths);

  return (
    <section className="team-directory" aria-label="我的团队">
      <div className="team-directory-head">
        <h2 className="team-directory-title">
          <Users size={16} aria-hidden="true" />
          <span>我的团队</span>
          <span className="team-directory-count ui-num">{groups.all.length} 个团队</span>
        </h2>
        {onCreateTeam ? (
          <Button variant="primary" size="sm" scene="crisp" disabled={disabled} onClick={onCreateTeam}>
            <Plus size={14} aria-hidden="true" />创建团队
          </Button>
        ) : null}
      </div>

      {groups.all.length > 0 ? (
        <div className="team-filter" role="group" aria-label="按团队身份筛选">
          {FILTERS.map(item => (
            <button key={item.id} type="button" className="team-filter-chip" data-role={item.role}
              aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}>
              <span>{item.label}</span>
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
                    aria-label={`打开团队「${team.name}」`} onClick={() => onOpenTeam(team.id)} />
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
                          aria-label={`进入「${team.name}」的活动目录`} onClick={() => onOpenTeam(team.id)}>
                          <ArrowRight size={14} aria-hidden="true" />进入活动目录
                        </Button>
                        {canEdit ? (
                          <Button variant="secondary" size="sm" scene="crisp" disabled={disabled} data-team-edit={team.id}
                            aria-label={`编辑团队「${team.name}」`} onClick={() => onEditTeam?.(team.id)}>
                            <Pencil size={13} aria-hidden="true" />编辑团队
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
          ? '你尚未加入任何正式团队。先创建一个团队，再在团队下新建活动。'
          : `暂无你${FILTERS.find(item => item.id === filter)?.label ?? ''}的团队。`}</p>
      )}
    </section>
  );
}
