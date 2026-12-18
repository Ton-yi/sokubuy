import type { CSSProperties, ReactNode } from 'react';
import { FolderInput, FolderPlus, Inbox, Layers, PencilLine, Trash2 } from 'lucide-react';
import type { ActivityFolder, ActivityFolderSelection, ActivityFolderTreeNode } from '../../lib/activity-folder-domain.ts';
import { formatDirectoryDateRange } from '../../lib/production-directory.ts';
import { EventBannerArt } from '../EventBannerCropDialog.tsx';
import type { DirectoryCardItem, DirectoryFolderRequest } from './directory-types.ts';
import { FolderIcon } from './FolderIcon.tsx';

export interface DirectoryFolderTreeProps {
  tree: readonly ActivityFolderTreeNode[];
  selected: ActivityFolderSelection;
  /**
   * Called only from a row's `.dir-tree-main` button; edit / delete / create are sibling buttons that stop
   * propagation, so the phone drawer's second-tap confirm never fires from them.
   */
  onSelect: (selection: ActivityFolderSelection) => void;
  /** `hover`: desktop rail reveals actions on hover / focus. `always`: touch drawers. */
  actions?: 'hover' | 'always' | 'none';
  canWriteFolders: boolean;
  allCount: number;
  unfiledCount: number;
  disabled?: boolean;
  onRequestFolder?: (request: DirectoryFolderRequest) => void;
}

interface TreeRowInput {
  key: string;
  selection: ActivityFolderSelection;
  icon: ReactNode;
  label: string;
  count: number;
  depth: number;
  folder?: ActivityFolder;
}

/** Hierarchical folder navigator shared by the desktop rail and the phone drawer. */
export function DirectoryFolderTree({
  tree, selected, onSelect, actions = 'hover', canWriteFolders, allCount, unfiledCount, disabled = false, onRequestFolder,
}: DirectoryFolderTreeProps) {
  // Read-only viewers never get edit / delete / create affordances, whatever `actions` asks for.
  const effectiveActions = canWriteFolders ? actions : 'none';
  const showRowActions = effectiveActions !== 'none' && Boolean(onRequestFolder);

  const row = ({ key, selection, icon, label, count, depth, folder }: TreeRowInput) => {
    const current = selected === selection;
    return (
      <li key={key} className="dir-tree-row" data-current={current ? 'true' : 'false'} style={{ '--depth': depth } as CSSProperties}>
        <button
          type="button"
          className="dir-tree-main"
          aria-current={current ? 'true' : undefined}
          disabled={disabled}
          onClick={() => onSelect(selection)}
        >
          {depth > 0 ? <span className="dir-tree-guide" aria-hidden="true" /> : null}
          {icon}
          <span className="dir-tree-name">{label}</span>
          <span className="dir-tree-count dir-num">{count}</span>
        </button>
        {folder && showRowActions ? (
          <span className="dir-tree-actions">
            <button
              type="button"
              className="dir-icon-btn"
              aria-label={`编辑文件夹 · ${folder.name}`}
              title="编辑文件夹"
              disabled={disabled}
              onClick={event => { event.stopPropagation(); onRequestFolder?.({ mode: 'edit', folder }); }}
            >
              <PencilLine size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="dir-icon-btn dir-tree-danger"
              aria-label={`删除文件夹 · ${folder.name}`}
              title="删除文件夹"
              disabled={disabled}
              onClick={event => { event.stopPropagation(); onRequestFolder?.({ mode: 'delete', folder }); }}
            >
              <Trash2 size={15} aria-hidden="true" />
            </button>
          </span>
        ) : null}
      </li>
    );
  };

  return (
    <nav className="dir-tree" data-actions={canWriteFolders ? actions : 'none'} aria-label="文件夹导航">
      <ul>
        {row({ key: '__all__', selection: null, icon: <Layers size={16} aria-hidden="true" />, label: '全部活动', count: allCount, depth: 0 })}
        {tree.map(node => row({
          key: node.folder.id,
          selection: node.folder.id,
          icon: <FolderIcon icon={node.folder.icon} tone={node.folder.colorTone} size={16} />,
          label: node.folder.name,
          count: node.count,
          depth: node.depth,
          folder: node.folder,
        }))}
        {row({
          key: '__unfiled__', selection: '__unfiled__', icon: <Inbox size={16} aria-hidden="true" />, label: '未分类',
          count: unfiledCount, depth: 0,
        })}
      </ul>
      {canWriteFolders && effectiveActions !== 'none' && onRequestFolder ? (
        <button
          type="button"
          className="dir-tree-new"
          disabled={disabled}
          onClick={event => { event.stopPropagation(); onRequestFolder({ mode: 'create', parentId: null }); }}
        >
          <FolderPlus size={16} aria-hidden="true" />
          <span>新建文件夹</span>
        </button>
      ) : null}
    </nav>
  );
}

export interface DirectoryOrganizePanelProps {
  /** Folder the unfiled events would be filed into; `null` disables the file buttons. */
  currentFolder: ActivityFolder | null;
  unfiled: readonly DirectoryCardItem[];
  busy?: boolean;
  onAssign: (folderId: string, eventIds: string[]) => Promise<void> | void;
}

/**
 * Phone drawer organize section: lists unfiled events with a one-tap "file here" into the selected folder.
 * Mount only when the viewer can write folders in this scope.
 */
export function DirectoryOrganizePanel({ currentFolder, unfiled, busy = false, onAssign }: DirectoryOrganizePanelProps) {
  return (
    <section className="dir-organize" aria-label="整理区：未分类活动">
      <h3 className="dir-label">整理区：未分类活动</h3>
      <p className="dir-organize-hint">
        {currentFolder
          ? `点「归入」即可把未分类活动一键收进「${currentFolder.name}」`
          : '先在上方选择一个具体文件夹，再从这里一键归入未分类活动'}
      </p>
      {unfiled.length === 0 ? (
        <p className="dir-organize-empty">没有未分类活动，目录已整理完毕</p>
      ) : (
        <ul className="dir-org-list">
          {unfiled.map(event => (
            <li key={event.id} className="dir-org-row">
              <span className="dir-org-thumb">
                <EventBannerArt eventId={event.id} name={event.name} url={event.bannerUrl} crop={event.bannerCrop} ratio="portrait" size="mini" />
              </span>
              <span className="dir-org-text">
                <strong>{event.name}</strong>
                <span className="dir-num">{formatDirectoryDateRange(event.startsAt, event.days)}</span>
              </span>
              <button
                type="button"
                className="dir-btn dir-btn--tonal"
                disabled={!currentFolder || busy}
                aria-label={currentFolder ? `将「${event.name}」归入「${currentFolder.name}」` : undefined}
                onClick={() => { if (currentFolder) void onAssign(currentFolder.id, [event.id]); }}
              >
                <FolderInput size={15} aria-hidden="true" />
                <span>归入</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default DirectoryFolderTree;
