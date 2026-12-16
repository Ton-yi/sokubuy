import { Check, ChevronDown, Folder, FolderInput, FolderMinus, FolderPlus } from 'lucide-react';
import type { UxLabEvent } from '../../lib/ux-lab-types.ts';
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from '../../ui/index.ts';
import { EventArtwork } from './EventArtwork.tsx';
import { findEventFolder, useD1, type D1ViewMode } from './d1-model.ts';
import { formatLocalizedDateRange, statusMessageKey, useUxLabI18n } from './i18n.ts';

export interface D1EventCardProps {
  event: UxLabEvent;
  viewMode: D1ViewMode;
  batchMode?: boolean;
  selected?: boolean;
  onToggleSelect?: (eventId: string) => void;
}

/**
 * Folder targets for the current namespace (indented by depth) + "new folder".
 * Shared by the single-card quick menu and the batch action bar.
 */
export function FolderMenuItems({
  currentId,
  onPick,
  onCreate,
}: {
  currentId?: string | null;
  onPick: (folderId: string) => void;
  onCreate: () => void;
}) {
  const { tree } = useD1();
  const { t } = useUxLabI18n();
  return (
    <>
      {tree.length > 0 ? (
        <MenuGroup>
          <MenuGroupLabel>{t('d1.folder.moveTo')}</MenuGroupLabel>
          {tree.map(node => {
            const isCurrent = node.folder.id === currentId;
            return (
              <MenuItem
                key={node.folder.id}
                className="ux-menu-item"
                disabled={isCurrent}
                style={{ paddingInlineStart: 10 + node.depth * 16 }}
                onClick={() => onPick(node.folder.id)}
              >
                <Folder size={14} className="ux-tone-icon" data-tone={node.folder.colorTone} aria-hidden="true" />
                <span className="ux-menu-label">{node.folder.name}</span>
                {isCurrent
                  ? <Check size={14} aria-hidden="true" />
                  : <span className="ux-menu-count ux-num">{node.count}</span>}
              </MenuItem>
            );
          })}
        </MenuGroup>
      ) : null}
      {tree.length > 0 ? <MenuSeparator /> : null}
      <MenuItem className="ux-menu-item" onClick={onCreate}>
        <FolderPlus size={14} aria-hidden="true" />
        <span className="ux-menu-label">{t('d1.folder.new')}</span>
      </MenuItem>
    </>
  );
}

function FolderQuickMenu({ event }: { event: UxLabEvent }) {
  const { folders, assign, unassign, requestFolder } = useD1();
  const { t } = useUxLabI18n();
  const current = findEventFolder(folders, event.id);
  const label = current ? current.name : t('d1.folder.moveTo');
  return (
    <Menu>
      <MenuTrigger
        className="ux-btn ux-folder-trigger"
        data-filed={current ? 'true' : 'false'}
        title={current ? `${t('d1.folder.moveTo')} / ${t('d1.folder.removeFrom')}` : t('d1.folder.moveTo')}
      >
        {current
          ? <Folder size={14} className="ux-tone-icon" data-tone={current.colorTone} aria-hidden="true" />
          : <FolderInput size={14} aria-hidden="true" />}
        <span>{label}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </MenuTrigger>
      <MenuContent align="end" className="ux-menu">
        <FolderMenuItems
          currentId={current?.id ?? null}
          onPick={folderId => assign(folderId, [event.id])}
          onCreate={() => requestFolder({ mode: 'create', assignEventIds: [event.id] })}
        />
        {current ? (
          <MenuItem tone="danger" className="ux-menu-item" onClick={() => unassign(current.id, [event.id])}>
            <FolderMinus size={14} aria-hidden="true" />
            <span className="ux-menu-label">{t('d1.folder.removeFrom')}</span>
          </MenuItem>
        ) : null}
      </MenuContent>
    </Menu>
  );
}

export function D1EventCard({ event, viewMode, batchMode = false, selected = false, onToggleSelect }: D1EventCardProps) {
  const { perspective, teamsById, folders } = useD1();
  const { t, locale } = useUxLabI18n();
  const team = perspective === 'personal' ? teamsById.get(event.teamId) ?? null : null;
  const folder = findEventFolder(folders, event.id);
  const dateText = formatLocalizedDateRange(event.startDate, event.endDate, event.days, locale);
  const statusText = t(statusMessageKey(event.status));

  const teamBadge = team ? (
    <span className="ux-team-badge" data-tone={team.palette} title={team.name}>
      <b>{team.iconInitial}</b>
      <span>{team.name}</span>
    </span>
  ) : null;

  const meta = (
    <span className="ux-meta-line">
      <span>{t('d1.meta.halls', { count: event.hallCount })}</span>
      <span>{t('d1.meta.tasks', { count: event.taskCount })}</span>
      {perspective === 'personal' ? <span>{t('d1.meta.joined', { date: event.joinedAt.replaceAll('-', '/') })}</span> : null}
    </span>
  );

  const action = batchMode
    ? (folder ? (
      <span className="ux-folder-tag" data-tone={folder.colorTone}>
        <Folder size={13} aria-hidden="true" />
        <span>{folder.name}</span>
      </span>
    ) : null)
    : <FolderQuickMenu event={event} />;

  const selectLayer = batchMode ? (
    <>
      <span className="ux-check" aria-hidden="true">{selected ? <Check size={15} strokeWidth={3} /> : null}</span>
      <button
        type="button"
        className="ux-select-hit"
        aria-pressed={selected}
        aria-label={t('d1.card.select', { name: event.name })}
        onClick={() => onToggleSelect?.(event.id)}
      />
    </>
  ) : null;

  const artwork = (aspect: 'landscape' | 'portrait') => (
    <EventArtwork
      motif={event.motif}
      palette={event.palette}
      code={event.bannerCode}
      crop={event.bannerCrop}
      aspect={aspect}
    />
  );

  if (viewMode === 'list') {
    return (
      <article className="ux-row" data-selected={selected ? 'true' : 'false'} data-batch={batchMode ? 'true' : 'false'}>
        <div className="ux-row-thumb">{artwork('portrait')}</div>
        <div className="ux-row-body">
          <div className="ux-row-top">
            <span className="ux-status" data-status={event.status}>{statusText}</span>
            {teamBadge}
          </div>
          <h3 className="ux-row-title">{event.name}</h3>
          <p className="ux-meta-date">{dateText}</p>
          <p className="ux-meta-venue">{event.venue}</p>
          <div className="ux-row-foot">
            {meta}
            {action}
          </div>
        </div>
        {selectLayer}
      </article>
    );
  }

  return (
    <article className="ux-card" data-selected={selected ? 'true' : 'false'} data-batch={batchMode ? 'true' : 'false'}>
      <div className="ux-card-media">
        {artwork('landscape')}
        <span className="ux-status ux-card-status" data-status={event.status}>{statusText}</span>
      </div>
      <div className="ux-card-body">
        <h3 className="ux-card-title">{event.name}</h3>
        <p className="ux-meta-date">{dateText}</p>
        <p className="ux-meta-venue">{event.venue}</p>
        {meta}
        <div className="ux-card-foot">
          {teamBadge}
          {action}
        </div>
      </div>
      {selectLayer}
    </article>
  );
}

export default D1EventCard;
