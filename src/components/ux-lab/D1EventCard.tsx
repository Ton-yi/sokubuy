import type { ReactNode } from 'react';
import { Check, ChevronDown, FolderInput, FolderMinus, FolderPlus, Globe, PencilLine, StickyNote } from 'lucide-react';
import { resolveEventOfficialUrl, resolvePersonalNoteAction } from '../../lib/ux-lab-notes.ts';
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
import { D1FolderIcon } from './D1FolderIcon.tsx';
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
                <D1FolderIcon icon={node.folder.icon} tone={node.folder.colorTone} size={14} />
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
          ? <D1FolderIcon icon={current.icon} tone={current.colorTone} size={14} />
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

/**
 * Icon-only corner cluster over the poster: official event site (when known) + personal memo.
 * The memo is one `StickyNote` glyph in all three states: a note that is exactly one safe URL opens
 * directly in a new tab (with a small pencil to edit it); otherwise it previews or starts a note.
 */
function MediaActions({ event }: { event: UxLabEvent }) {
  const { notesByEventId, openNote } = useD1();
  const { t } = useUxLabI18n();
  const officialUrl = resolveEventOfficialUrl(event);
  const noteAction = openNote ? resolvePersonalNoteAction(notesByEventId?.[event.id] ?? null) : null;
  if (!officialUrl && !noteAction) return null;
  let memo: ReactNode = null;
  if (openNote && noteAction?.kind === 'direct_link') {
    memo = (
      <>
        <a href={noteAction.href} target="_blank" rel="noopener noreferrer" className="ux-media-icon-btn ux-media-memo" data-note-kind="direct_link"
          aria-label={t('d1.note.directLink')} title={`${t('d1.note.directLink')} · ${noteAction.href}`}>
          <StickyNote size={14} aria-hidden="true" />
        </a>
        <button type="button" className="ux-media-icon-btn ux-media-memo-edit" aria-label={t('d1.note.editDirectLink')}
          title={t('d1.note.editDirectLink')} onClick={() => openNote(event.id, 'edit')}>
          <PencilLine size={12} aria-hidden="true" />
        </button>
      </>
    );
  } else if (openNote && noteAction) {
    const label = t(noteAction.hasContent ? 'd1.note.button' : 'd1.note.add');
    memo = (
      <button type="button" className="ux-media-icon-btn ux-media-memo" data-note-kind={noteAction.hasContent ? 'view' : 'add'}
        aria-label={label} title={label} onClick={() => openNote(event.id, noteAction.hasContent ? 'preview' : 'edit')}>
        <StickyNote size={14} aria-hidden="true" />
      </button>
    );
  }
  return (
    <div className="ux-media-actions">
      {officialUrl ? (
        <a href={officialUrl} target="_blank" rel="noopener noreferrer" className="ux-media-icon-btn ux-media-official"
          aria-label={t('d1.event.officialUrl')} title={`${t('d1.event.officialUrl')} · ${officialUrl}`}>
          <Globe size={14} aria-hidden="true" />
        </a>
      ) : null}
      {memo}
    </div>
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

  // Batch mode shows a read-only folder tag; otherwise the folder menu. Either shares one row with the team badge.
  const folderControl = batchMode
    ? (folder ? (
      <span className="ux-folder-tag" data-tone={folder.colorTone}>
        <D1FolderIcon icon={folder.icon} tone={folder.colorTone} size={14} />
        <span>{folder.name}</span>
      </span>
    ) : null)
    : <FolderQuickMenu event={event} />;
  const mediaActions = batchMode ? null : <MediaActions event={event} />;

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
        <div className="ux-row-thumb">
          {artwork('portrait')}
        </div>
        <div className="ux-row-body">
          <div className="ux-row-top">
            <span className="ux-status" data-status={event.status}>{statusText}</span>
            <span className="ux-meta-date">{dateText}</span>
            {mediaActions}
          </div>
          <h3 className="ux-row-title">{event.name}</h3>
          <p className="ux-row-submeta">
            <span>{event.venue}</span>
            <span className="ux-num">{t('d1.meta.halls', { count: event.hallCount })}</span>
            <span className="ux-num">{t('d1.meta.tasks', { count: event.taskCount })}</span>
          </p>
          <div className="ux-row-foot">
            {teamBadge}
            {folderControl}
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
        {mediaActions}
      </div>
      <div className="ux-card-body">
        <h3 className="ux-card-title">{event.name}</h3>
        <p className="ux-meta-date">{dateText}</p>
        <p className="ux-meta-venue">{event.venue}</p>
        {meta}
        <div className="ux-card-foot">
          {teamBadge}
          {folderControl}
        </div>
      </div>
      {selectLayer}
    </article>
  );
}

export default D1EventCard;
