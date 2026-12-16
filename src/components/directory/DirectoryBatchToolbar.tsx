import { Archive, CheckCheck, ChevronDown, FolderInput, FolderMinus, Square, Trash2, X } from 'lucide-react';
import type { ActivityFolder, ActivityFolderTreeNode } from '../../lib/activity-folder-domain.ts';
import { Button, Menu, MenuContent, MenuTrigger } from '../../ui/index.ts';
import { DirectoryFolderMenuItems } from './DirectoryControls.tsx';

export interface DirectoryBatchToolbarProps {
  allSelected: boolean;
  selectableCount: number;
  selectedCount: number;
  canBatchFolders: boolean;
  canBatchLifecycle: boolean;
  hasFiledSelection: boolean;
  manageableSelectedCount: number;
  folders: readonly ActivityFolder[];
  tree: readonly ActivityFolderTreeNode[];
  busy?: boolean;
  onToggleSelectAll: () => void;
  onBatchAssign: (folderId: string) => void;
  onBatchCreateFolder: () => void;
  onBatchUnassign: () => void;
  onBatchArchive?: () => void;
  onBatchDelete?: () => void;
  onExit: () => void;
}

/**
 * Batch management strip shown above the directory results. Folder actions appear only when the viewer
 * may write folders in this scope; archive / delete only when lifecycle management is permitted.
 */
export function DirectoryBatchToolbar({
  allSelected, selectableCount, selectedCount, canBatchFolders, canBatchLifecycle, hasFiledSelection,
  manageableSelectedCount, tree, busy = false, onToggleSelectAll, onBatchAssign, onBatchCreateFolder,
  onBatchUnassign, onBatchArchive, onBatchDelete, onExit,
}: DirectoryBatchToolbarProps) {
  const noSelection = selectedCount === 0;
  const lifecycleDisabled = busy || manageableSelectedCount === 0;

  return (
    <div className="workspace-directory-batch-toolbar dir-batch-toolbar" role="toolbar" aria-label="批量管理工具栏"
      data-busy={busy ? 'true' : 'false'}>
      <div className="dir-batch-group">
        <Button variant="ghost" size="sm" scene="crisp" disabled={busy || selectableCount === 0}
          aria-pressed={allSelected} onClick={onToggleSelectAll}>
          {allSelected ? <Square size={14} aria-hidden="true" /> : <CheckCheck size={14} aria-hidden="true" />}
          <span>{allSelected ? '取消全选' : `全选（${selectableCount}）`}</span>
        </Button>
        <span className="workspace-directory-count dir-num" aria-live="polite">{`已选 ${selectedCount} 场`}</span>
      </div>

      <div className="dir-batch-group dir-batch-actions">
        {canBatchFolders ? (
          <>
            <Menu>
              <MenuTrigger className="dir-btn dir-batch-folder-trigger" disabled={busy || noSelection}>
                <FolderInput size={14} aria-hidden="true" />
                <span>归入文件夹</span>
                <ChevronDown size={13} aria-hidden="true" />
              </MenuTrigger>
              <MenuContent align="start" scene="crisp" className="dir-menu">
                <DirectoryFolderMenuItems tree={tree} onPick={onBatchAssign} onCreate={onBatchCreateFolder} disabled={busy} />
              </MenuContent>
            </Menu>
            <Button variant="ghost" size="sm" scene="crisp" disabled={busy || !hasFiledSelection} onClick={onBatchUnassign}>
              <FolderMinus size={14} aria-hidden="true" />
              <span>移出文件夹</span>
            </Button>
          </>
        ) : null}

        {canBatchLifecycle ? (
          <>
            <Button variant="secondary" size="sm" scene="crisp" disabled={lifecycleDisabled || !onBatchArchive}
              onClick={() => onBatchArchive?.()}>
              <Archive size={14} aria-hidden="true" />
              <span>批量归档</span>
            </Button>
            <Button variant="danger" size="sm" scene="crisp" disabled={lifecycleDisabled || !onBatchDelete}
              onClick={() => onBatchDelete?.()}>
              <Trash2 size={14} aria-hidden="true" />
              <span>批量删除</span>
            </Button>
          </>
        ) : null}

        <Button variant="ghost" size="sm" scene="crisp" className="dir-batch-exit" onClick={onExit}>
          <X size={14} aria-hidden="true" />
          <span>取消</span>
        </Button>
      </div>
    </div>
  );
}

export default DirectoryBatchToolbar;
