import type { ReactNode } from 'react';
import { Check, ChevronDown, FolderInput, Globe, PencilLine, Settings2, Shield, StickyNote, Trash2 } from 'lucide-react';
import {
  summarizeActivityFolderBadge, type ActivityFolder, type ActivityFolderAssignMode, type ActivityFolderTreeNode,
} from '../../lib/activity-folder-domain.ts';
import { activityStatusLabel } from '../../lib/activity-lifecycle.ts';
import type { DirectoryView } from '../../lib/directory-view-prefs.ts';
import { normalizeEventOfficialUrl } from '../../lib/event-official-url.ts';
import { resolvePersonalNoteAction, type PersonalEventNote } from '../../lib/personal-event-note-domain.ts';
import { formatDirectoryDateRange, formatDirectoryJoinedDate } from '../../lib/production-directory.ts';
import { Button } from '../../ui/index.ts';
import { EventBannerArt } from '../EventBannerCropDialog.tsx';
import type { DirectoryCardItem, DirectoryFolderRequest, DirectoryScope } from './directory-types.ts';
import { FolderIcon } from './FolderIcon.tsx';
import { FolderMultiAssignMenu } from './FolderMultiAssignMenu.tsx';

export interface DirectoryEventCardProps {
  scope: DirectoryScope;
  item: DirectoryCardItem;
  viewMode: DirectoryView;
  folders: readonly ActivityFolder[];
  tree: readonly ActivityFolderTreeNode[];
  canWriteFolders: boolean;
  disabled?: boolean;
  batchMode?: boolean;
  selected?: boolean;
  selectable?: boolean;
  note?: PersonalEventNote | null;
  onToggleSelect?: (eventId: string) => void;
  onOpen: (item: DirectoryCardItem) => void;
  onJoin?: (item: DirectoryCardItem) => void;
  onManage?: (item: DirectoryCardItem) => void;
  onDelete?: (item: DirectoryCardItem) => void;
  onOpenNote?: (item: DirectoryCardItem, initialMode: 'preview' | 'edit') => void;
  onAssignFolders?: (folderIds: string[], mode: ActivityFolderAssignMode, eventIds: string[]) => Promise<void> | void;
  onAssignFolder?: (folderId: string, eventIds: string[]) => void;
  onUnassignFolder?: (eventIds: string[]) => void;
  onRequestFolder?: (request: DirectoryFolderRequest) => void;
}

/** Marks cards that batch deletion will skip (protected lifecycle state). */
export function ShieldPill() {
  return <span className="dir-shield-pill"><Shield size={11} aria-hidden="true" />批删保护</span>;
}

interface MediaActionsProps {
  item: DirectoryCardItem;
  note: PersonalEventNote | null;
  disabled: boolean;
  onOpenNote?: DirectoryEventCardProps['onOpenNote'];
}

/**
 * Icon-only corner cluster: official event site (when valid) + personal memo. A memo that is exactly one
 * safe URL opens directly in a new tab (with a small pencil to edit it); otherwise it previews or starts a note.
 */
function MediaActions({ item, note, disabled, onOpenNote }: MediaActionsProps) {
  const safeUrl = item.officialUrl ? normalizeEventOfficialUrl(item.officialUrl) : null;
  const showMemo = Boolean(onOpenNote) && item.canMemo !== false;
  if (!safeUrl && !showMemo) return null;

  let memo: ReactNode = null;
  if (onOpenNote && showMemo) {
    const noteAction = resolvePersonalNoteAction(note);
    memo = noteAction.kind === 'direct_link' ? (
      <>
        <a href={noteAction.href} target="_blank" rel="noopener noreferrer" className="dir-media-icon-btn dir-media-memo"
          data-note-kind="direct_link" aria-label="打开备注链接" title={`打开备注链接 · ${noteAction.href}`}>
          <StickyNote size={14} aria-hidden="true" />
        </a>
        <button type="button" className="dir-media-icon-btn dir-media-memo-edit" aria-label="编辑链接备注" title="编辑链接备注"
          disabled={disabled} onClick={() => onOpenNote(item, 'edit')}>
          <PencilLine size={12} aria-hidden="true" />
        </button>
      </>
    ) : (
      <button type="button" className="dir-media-icon-btn dir-media-memo" data-note-kind={noteAction.hasContent ? 'view' : 'add'}
        aria-label={noteAction.hasContent ? '查看备注' : '添加备注'} title={noteAction.hasContent ? '备注' : '添加备注'}
        disabled={disabled} onClick={() => onOpenNote(item, noteAction.hasContent ? 'preview' : 'edit')}>
        <StickyNote size={14} aria-hidden="true" />
      </button>
    );
  }

  return (
    <div className="dir-media-actions">
      {safeUrl ? (
        <a href={safeUrl} target="_blank" rel="noopener noreferrer" className="dir-media-icon-btn dir-media-official"
          aria-label={`打开「${item.name}」官方网址`} title={`活动官方链接 · ${safeUrl}`}>
          <Globe size={14} aria-hidden="true" />
        </a>
      ) : null}
      {memo}
    </div>
  );
}

function countText(value: number | null | undefined, unit: string): string | null {
  return typeof value === 'number' && Number.isFinite(value) ? `${value} ${unit}` : null;
}

/**
 * Production directory card. The whole surface opens the event through a sibling hit button
 * (`.dir-card-hit`, z-index 1); every other control sits above it, so no interactive element nests another.
 */
export function DirectoryEventCard({
  scope, item, viewMode, folders, tree, canWriteFolders, disabled = false, batchMode = false, selected = false,
  selectable, note = null, onToggleSelect, onOpen, onJoin, onManage, onDelete, onOpenNote,
  onAssignFolders, onAssignFolder, onUnassignFolder, onRequestFolder,
}: DirectoryEventCardProps) {
  const isList = viewMode === 'list';
  const badge = summarizeActivityFolderBadge(folders, item.id);
  const dateText = formatDirectoryDateRange(item.startsAt, item.days);
  const venueText = item.venueNames.join('、');
  const statusText = activityStatusLabel(item.status);
  const joinedText = scope === 'personal' ? formatDirectoryJoinedDate(item.joinedAt) : null;
  const metaParts = [
    countText(item.hallCount, '个展厅'),
    countText(item.taskCount, '项任务'),
    joinedText ? `加入于 ${joinedText}` : null,
  ].filter((part): part is string => Boolean(part));
  const unselectable = batchMode && selectable === false;

  const artwork = (
    <EventBannerArt eventId={item.id} name={item.name} url={item.bannerUrl} crop={item.bannerCrop}
      ratio={isList ? 'portrait' : 'wide'} size={isList ? 'thumb' : 'card'} />
  );
  const statusPill = <span className="dir-status" data-status={item.status}>{statusText}</span>;
  const mediaActions = batchMode ? null : (
    <MediaActions item={item} note={note} disabled={disabled} onOpenNote={onOpenNote} />
  );

  const folderLabel = !badge
    ? '归入文件夹'
    : badge.extraCount > 0
      ? `已归属 ${badge.folders.length} 个文件夹：${badge.tooltip}`
      : `文件夹：${badge.primary.name}`;
  const folderTag = badge ? (
    <span className="dir-folder-tag" data-tone={badge.primary.colorTone} title={folderLabel}>
      <FolderIcon icon={badge.primary.icon} tone={badge.primary.colorTone} size={14} />
      <span>{badge.primary.name}</span>
      {badge.extraCount > 0 ? <b className="dir-folder-extra dir-num">{`+${badge.extraCount}`}</b> : null}
    </span>
  ) : null;
  const handleAssignFolders = onAssignFolders ?? (onAssignFolder
    ? (folderIds: string[], mode: ActivityFolderAssignMode, eventIds: string[]) => {
      if (mode === 'set' && folderIds.length === 0) onUnassignFolder?.(eventIds);
      else if (folderIds[0]) onAssignFolder(folderIds[0], eventIds);
    }
    : undefined);
  const folderControl = !batchMode && canWriteFolders && handleAssignFolders ? (
    <FolderMultiAssignMenu
      folders={folders}
      tree={tree}
      targetEventIds={[item.id]}
      align="end"
      disabled={disabled}
      triggerClassName="dir-btn dir-folder-trigger"
      triggerDataFiled={badge ? 'true' : 'false'}
      triggerAriaLabel={folderLabel}
      triggerTitle={folderLabel}
      onAssignFolders={handleAssignFolders}
      onCreateFolder={onRequestFolder ? () => onRequestFolder({ mode: 'create', assignEventIds: [item.id] }) : undefined}
      triggerChildren={(
        <>
          {badge
            ? <FolderIcon icon={badge.primary.icon} tone={badge.primary.colorTone} size={14} />
            : <FolderInput size={14} aria-hidden="true" />}
          <span className="dir-folder-trigger-name">{badge ? badge.primary.name : '归入文件夹'}</span>
          {badge && badge.extraCount > 0 ? <b className="dir-folder-extra dir-num">{`+${badge.extraCount}`}</b> : null}
          <ChevronDown size={13} aria-hidden="true" />
        </>
      )}
    />
  ) : folderTag;

  const teamBadge = scope === 'personal' && item.teamName ? (
    <span className="dir-team-badge" data-tone={item.teamTone} title={item.teamName}>
      {item.teamInitial ? <b aria-hidden="true">{item.teamInitial}</b> : null}
      <span>{item.teamName}</span>
    </span>
  ) : null;

  const teamOps = scope === 'team' ? (
    <div className="dir-card-ops">
      {item.statusLabel ? <span className="dir-role-pill" data-tone={item.statusTone}>{item.statusLabel}</span> : null}
      {item.priorityLabel ? <span className="dir-priority-pill">{item.priorityLabel}</span> : null}
      {!batchMode && item.joinable && onJoin ? (
        <Button variant="primary" size="sm" scene="crisp" className="dir-card-join" loading={Boolean(item.joining)}
          disabled={disabled} onClick={() => onJoin(item)}>
          {item.joinActionLabel ?? '加入活动'}
        </Button>
      ) : null}
      {!batchMode && item.manageable ? (
        <>
          <button type="button" className="dir-card-tool-btn" aria-label={`管理设置 ${item.name}`} title="管理设置"
            disabled={disabled} onClick={() => onManage?.(item)}>
            <Settings2 size={14} aria-hidden="true" />
          </button>
          <button type="button" className="dir-card-tool-btn" data-tone="danger" aria-label={`删除 ${item.name}`} title="删除"
            disabled={disabled} onClick={() => onDelete?.(item)}>
            <Trash2 size={14} aria-hidden="true" />
          </button>
        </>
      ) : null}
    </div>
  ) : null;

  const shield = batchMode && item.protectedCard ? <ShieldPill /> : null;
  const hint = scope === 'team' && item.hint ? <p className="dir-card-hint">{item.hint}</p> : null;
  const foot = (
    <div className={isList ? 'dir-row-foot' : 'dir-card-foot'} data-scope={scope}>
      {teamBadge}
      {teamOps}
      {shield}
      {folderControl ? <span className="dir-folder-slot">{folderControl}</span> : null}
    </div>
  );

  let hitLayer: ReactNode = null;
  if (batchMode && !unselectable) {
    hitLayer = (
      <>
        <span className="dir-check" aria-hidden="true">{selected ? <Check size={14} strokeWidth={3} /> : null}</span>
        <button type="button" className="dir-select-hit" aria-pressed={selected} aria-label={`选择「${item.name}」`}
          disabled={disabled} onClick={() => onToggleSelect?.(item.id)} />
      </>
    );
  } else if (!batchMode) {
    hitLayer = (
      <button type="button" className="dir-card-hit" disabled={disabled}
        aria-label={`${item.name}：${item.openActionLabel ?? '进入活动'}`} onClick={() => onOpen(item)} />
    );
  }

  const articleProps = {
    'data-selected': selected ? 'true' : 'false',
    'data-batch': batchMode ? 'true' : 'false',
    'data-disabled': unselectable ? 'true' : undefined,
    'aria-disabled': unselectable ? true : undefined,
  } as const;

  if (isList) {
    return (
      <article className="dir-row" {...articleProps}>
        {hitLayer}
        <div className="dir-row-thumb">{artwork}</div>
        <div className="dir-row-body">
          <div className="dir-row-top">
            {statusPill}
            <span className="dir-meta-date dir-num">{dateText}</span>
            {mediaActions}
          </div>
          <h3 className="dir-row-title">{item.name}</h3>
          {venueText || metaParts.length > 0 ? (
            <p className="dir-row-submeta">
              {venueText ? <span>{venueText}</span> : null}
              {metaParts.map(part => <span key={part} className="dir-num">{part}</span>)}
            </p>
          ) : null}
          {hint}
          {foot}
        </div>
      </article>
    );
  }

  return (
    <article className="dir-card" {...articleProps}>
      {hitLayer}
      <div className="dir-card-media">
        {artwork}
        <span className="dir-card-status">{statusPill}</span>
        {mediaActions}
      </div>
      <div className="dir-card-body">
        <h3 className="dir-card-title">{item.name}</h3>
        <p className="dir-meta-date dir-num">{dateText}</p>
        {venueText ? <p className="dir-meta-venue">{venueText}</p> : null}
        {metaParts.length > 0 ? (
          <p className="dir-meta-line">
            {metaParts.map(part => <span key={part} className="dir-num">{part}</span>)}
          </p>
        ) : null}
        {hint}
        {foot}
      </div>
    </article>
  );
}

export default DirectoryEventCard;
