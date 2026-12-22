import { useId, useMemo } from 'react';
import { ArrowRight, CalendarDays, FolderTree } from 'lucide-react';
import type { ActivityFolderTreeNode, PersonalActivityFolder } from '../../lib/activity-folder-domain.ts';
import type { DirectoryView } from '../../lib/directory-view-prefs.ts';
import type { PersonalEventNote } from '../../lib/personal-event-note-domain.ts';
import {
  deriveTeamBadgeTone, deriveTeamInitial, PERSONAL_HOME_RECENT_LIMIT, selectPersonalHomeRecentEvents,
} from '../../lib/production-directory.ts';
import type { EventRow, TeamRow } from '../../lib/workspace-selection.ts';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import { Button } from '../../ui/index.ts';
import { DirectoryViewSwitch } from './DirectoryControls.tsx';
import { DirectoryEventCard } from './DirectoryEventCard.tsx';
import type { DirectoryCardItem } from './directory-types.ts';

export interface PersonalHomeRecentEventsProps {
  teams: readonly TeamRow[];
  events: readonly EventRow[];
  viewMode: DirectoryView;
  onViewModeChange: (next: DirectoryView) => void;
  disabled?: boolean;
  bannerUrls?: ReadonlyMap<string, string>;
  folders?: readonly PersonalActivityFolder[];
  notesByEventId?: Readonly<Record<string, PersonalEventNote>>;
  onEvent: (teamId: string, eventId: string) => void;
  onOpenNote?: (event: EventRow, initialMode: 'preview' | 'edit') => void;
  onViewAllEvents?: () => void;
}

const NO_FOLDERS: readonly PersonalActivityFolder[] = [];
const NO_TREE: readonly ActivityFolderTreeNode[] = [];

/**
 * Personal home: strictly the latest 10 joined events (by `joinedAt`), never a full archive.
 * Older events and private folder management stay one tap away in 「全部活动与文件夹」.
 */
export function PersonalHomeRecentEvents({
  teams, events, viewMode, onViewModeChange, disabled = false, bannerUrls, folders = NO_FOLDERS, notesByEventId,
  onEvent, onOpenNote, onViewAllEvents,
}: PersonalHomeRecentEventsProps) {
  const { t } = useWorkspaceMessages();
  const headingId = useId();
  const slice = useMemo(() => selectPersonalHomeRecentEvents(events, PERSONAL_HOME_RECENT_LIMIT), [events]);
  const teamsById = useMemo(() => new Map(teams.map(team => [team.id, team])), [teams]);
  const eventsById = useMemo(() => new Map(slice.visible.map(event => [event.id, event])), [slice.visible]);

  const cards = useMemo(() => slice.visible.map((event): DirectoryCardItem => {
    const teamName = teamsById.get(event.team_id)?.name ?? '';
    return {
      id: event.id,
      teamId: event.team_id,
      name: event.name,
      status: event.status,
      startsAt: event.starts_at,
      effectiveStartsAt: event.effectiveStartsAt ?? null,
      days: event.days ?? [],
      venueNames: event.venueNames ?? [],
      hallCount: event.hallCount,
      taskCount: event.taskCount,
      joinedAt: event.joinedAt,
      bannerUrl: event.bannerPath ? bannerUrls?.get(event.bannerPath) : undefined,
      bannerCrop: event.bannerCrop,
      officialUrl: event.officialUrl,
      teamName: teamName || undefined,
      teamTone: deriveTeamBadgeTone(event.team_id),
      teamInitial: deriveTeamInitial(teamName),
      canMemo: true,
    };
  }), [slice.visible, teamsById, bannerUrls]);

  const viewAllLabel = t('personalHomeViewAll', { count: slice.totalCount });
  const openNote = onOpenNote
    ? (item: DirectoryCardItem, mode: 'preview' | 'edit') => {
      const event = eventsById.get(item.id);
      if (event) onOpenNote(event, mode);
    }
    : undefined;

  return (
    <section className="dir-home" aria-labelledby={headingId}>
      <header className="dir-home-head">
        <div className="dir-home-titles">
          <h2 id={headingId} className="dir-home-title">
            <CalendarDays size={18} aria-hidden="true" />
            <span>{t('personalHomeRecentTitle')}</span>
            <span className="dir-home-badge dir-num">{`${slice.visible.length} / ${slice.totalCount}`}</span>
          </h2>
          <p className="dir-home-caption">{t('personalHomeRecentCaption')}</p>
        </div>
        <div className="dir-home-actions">
          <DirectoryViewSwitch compact value={viewMode} onChange={onViewModeChange} disabled={disabled} />
          {onViewAllEvents ? (
            <Button variant="tonal" size="sm" scene="crisp" className="dir-home-all" disabled={disabled} onClick={onViewAllEvents}>
              <FolderTree size={15} aria-hidden="true" />
              <span>{viewAllLabel}</span>
            </Button>
          ) : null}
        </div>
      </header>

      {cards.length > 0 ? (
        <div className={viewMode === 'list' ? 'dir-list' : 'dir-grid'}>
          {cards.map(item => (
            <DirectoryEventCard
              key={item.id}
              scope="personal"
              item={item}
              viewMode={viewMode}
              folders={folders}
              tree={NO_TREE}
              canWriteFolders={false}
              disabled={disabled}
              note={notesByEventId?.[item.id] ?? null}
              onOpenNote={openNote}
              onOpen={card => onEvent(card.teamId, card.id)}
            />
          ))}
        </div>
      ) : (
        <p className="workspace-directory-empty">{t('personalHomeEmpty')}</p>
      )}

      {onViewAllEvents && slice.totalCount > 0 ? (
        <footer className="dir-home-foot">
          {slice.hasMore ? (
            <p className="dir-home-hint dir-num">{t('personalHomeHiddenHint', { count: slice.hiddenCount })}</p>
          ) : null}
          <Button variant="primary" scene="crisp" className="dir-home-all" disabled={disabled} onClick={onViewAllEvents}>
            <FolderTree size={16} aria-hidden="true" />
            <span>{viewAllLabel}</span>
            <ArrowRight size={16} aria-hidden="true" />
          </Button>
        </footer>
      ) : null}
    </section>
  );
}

export default PersonalHomeRecentEvents;
