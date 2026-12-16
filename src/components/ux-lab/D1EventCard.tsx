import { Check, ChevronDown, ExternalLink, FolderInput, FolderMinus, FolderPlus, NotebookText, PencilLine } from 'lucide-react';
import { resolvePersonalNoteAction } from '../../lib/ux-lab-notes.ts';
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
 * Personal note entry. A note that is exactly one safe URL opens directly in a new tab, with a
 * small pencil beside it for editing; anything else (or nothing yet) opens the note sheet.
 */
function NoteControl({ eventId }: { eventId: string }) {
  const { notesByEventId, openNote } = useD1();
  const { t } = useUxLabI18n();
  if (!openNote) return null;
  const note = notesByEventId?.[eventId] ?? null;
  const noteAction = resolvePersonalNoteAction(note);
  if (noteAction.kind === 'direct_link') {
    return (
      <span className="ux-note-direct">
        <a className="ux-btn ux-note-link" href={noteAction.href} target="_blank" rel="noopener noreferrer" title={noteAction.href}>
          <ExternalLink size={14} aria-hidden="true" />
          <span>{t('d1.note.directLink')}</span>
        </a>
        <button type="button" className="ux-btn ux-btn--ghost ux-btn--icon ux-note-link-edit" aria-label={t('d1.note.editDirectLink')}
          title={t('d1.note.editDirectLink')} onClick={() => openNote(eventId, 'edit')}>
          <PencilLine size={13} aria-hidden="true" />
        </button>
      </span>
    );
  }
  return (
    <button type="button" className="ux-btn ux-note-btn" data-has-note={noteAction.hasContent ? 'true' : 'false'}
      onClick={() => openNote(eventId, noteAction.hasContent ? 'preview' : 'edit')}>
      <NotebookText size={14} aria-hidden="true" />
      <span>{t(noteAction.hasContent ? 'd1.note.button' : 'd1.note.add')}</span>
      {note && note.images.length > 0 ? <span className="ux-note-badge ux-num">{note.images.length}</span> : null}
    </button>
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

  // Batch mode shows a read-only folder tag; otherwise the note entry and folder menu share one wrapping group.
  const actions = (groupClass: string) => (batchMode
    ? (folder ? (
      <span className="ux-folder-tag" data-tone={folder.colorTone}>
        <D1FolderIcon icon={folder.icon} tone={folder.colorTone} size={14} />
        <span>{folder.name}</span>
      </span>
    ) : null)
    : (
      <div className={groupClass}>
        <NoteControl eventId={event.id} />
        <FolderQuickMenu event={event} />
      </div>
    ));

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
            {actions('ux-row-actions')}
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
          {actions('ux-card-actions')}
        </div>
      </div>
      {selectLayer}
    </article>
  );
}

export default D1EventCard;
