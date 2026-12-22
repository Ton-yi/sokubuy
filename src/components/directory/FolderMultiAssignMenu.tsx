import { useMemo, useState, type ReactNode } from 'react';
import { Check, FolderMinus, FolderPlus, Minus } from 'lucide-react';
import {
  computeFolderAssignStates,
  MAX_FOLDERS_PER_EVENT,
  type ActivityFolder,
  type ActivityFolderAssignMode,
  type ActivityFolderTreeNode,
} from '../../lib/activity-folder-domain.ts';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import { Popover, PopoverContent, PopoverTrigger } from '../../ui/index.ts';
import { FolderIcon } from './FolderIcon.tsx';
import './folder-multi-assign.css';

export interface FolderMultiAssignMenuProps {
  folders: readonly ActivityFolder[];
  tree: readonly ActivityFolderTreeNode[];
  targetEventIds: readonly string[];
  maxFoldersPerEvent?: number;
  align?: 'start' | 'center' | 'end';
  disabled?: boolean;
  triggerClassName?: string;
  triggerAriaLabel: string;
  triggerTitle?: string;
  triggerDataFiled?: 'true' | 'false';
  triggerChildren: ReactNode;
  onAssignFolders: (folderIds: string[], mode: ActivityFolderAssignMode, eventIds: string[]) => Promise<void> | void;
  onCreateFolder?: () => void;
}

/**
 * Shared D1-Plus "Folder x Tag" multi-assignment popover used by both Team and Personal directories
 * (per-card folder control and batch toolbar):
 * - Checkbox toggles Tag-style membership (`add` / `remove`, keeping the popover open, guarding max 5).
 * - Folder name performs quick one-click exclusive assignment (`set` with `[folderId]`) and closes.
 * - Includes clear-all (`set` with `[]`) to return activities to 未分类 and optional folder creation.
 */
export function FolderMultiAssignMenu({
  folders,
  tree,
  targetEventIds,
  maxFoldersPerEvent = MAX_FOLDERS_PER_EVENT,
  align = 'end',
  disabled = false,
  triggerClassName,
  triggerAriaLabel,
  triggerTitle,
  triggerDataFiled,
  triggerChildren,
  onAssignFolders,
  onCreateFolder,
}: FolderMultiAssignMenuProps) {
  const { t, locale } = useWorkspaceMessages();
  const [open, setOpen] = useState(false);
  const isBatch = targetEventIds.length > 1;
  const targets = useMemo(() => [...targetEventIds], [targetEventIds]);
  const summary = useMemo(
    () => computeFolderAssignStates(folders, targets, maxFoldersPerEvent),
    [folders, targets, maxFoldersPerEvent],
  );

  const counterLabel = !isBatch
    ? t('folderMultiCountSingle', { count: summary.maxAssignedFolders, max: maxFoldersPerEvent })
    : summary.minAssignedFolders === summary.maxAssignedFolders
      ? t('folderMultiCountSingle', { count: summary.maxAssignedFolders, max: maxFoldersPerEvent })
      : t('folderMultiCountRange', { min: summary.minAssignedFolders, maxAssigned: summary.maxAssignedFolders, max: maxFoldersPerEvent });
  const atCap = summary.maxAssignedFolders >= maxFoldersPerEvent;
  const noTargets = targets.length === 0;

  const handleToggleCheckbox = (folderId: string, checkState: 'checked' | 'unchecked' | 'indeterminate') => {
    if (disabled || noTargets) return;
    const mode: ActivityFolderAssignMode = checkState === 'checked' ? 'remove' : 'add';
    void onAssignFolders([folderId], mode, targets);
  };

  const handleQuickSingleAssign = (folderId: string) => {
    if (disabled || noTargets) return;
    setOpen(false);
    void onAssignFolders([folderId], 'set', targets);
  };

  const handleClearAll = () => {
    if (disabled || noTargets) return;
    setOpen(false);
    void onAssignFolders([], 'set', targets);
  };

  const handleCreate = () => {
    if (disabled || !onCreateFolder) return;
    setOpen(false);
    onCreateFolder();
  };

  const triggerDisabled = !open && (disabled || noTargets);

  return (
    <Popover open={open} onOpenChange={next => { if (!disabled || !next) setOpen(next); }}>
      <PopoverTrigger
        className={triggerClassName}
        disabled={triggerDisabled}
        aria-label={triggerAriaLabel}
        title={triggerTitle ?? triggerAriaLabel}
        data-filed={triggerDataFiled}
      >
        {triggerChildren}
      </PopoverTrigger>
      <PopoverContent align={align} sideOffset={6} scene="crisp" className="dir-multi-pop">
        <div className="dir-multi-head">
          <div className="dir-multi-head-top">
            <span className="dir-multi-title">{isBatch ? t('folderMultiBatchTitle', { count: targets.length }) : t('dirAssignFolder')}</span>
            <span className="dir-multi-counter dir-num" data-at-cap={atCap ? 'true' : 'false'}>{counterLabel}</span>
          </div>
          <p className="dir-multi-hint">{t('folderMultiHint', { max: maxFoldersPerEvent })}</p>
        </div>

        <div className="dir-multi-list" role="group" aria-label={t('folderMultiListAria')}>
          {tree.length === 0 ? <p className="dir-multi-empty">{t('dirNoFoldersYet')}</p> : null}
          {tree.map(node => {
            const state = summary.statesByFolderId[node.folder.id] ?? {
              folderId: node.folder.id,
              checkState: 'unchecked' as const,
              assignedCount: 0,
              totalCount: targets.length,
              blockedByCap: false,
            };
            const ariaChecked = state.checkState === 'checked'
              ? true
              : state.checkState === 'indeterminate' ? 'mixed' : false;
            const checkDisabled = disabled || noTargets || state.blockedByCap;
            const checkLabel = state.checkState === 'checked'
              ? t('folderMultiUncheckAria', { name: node.folder.name })
              : state.blockedByCap
                ? t('folderMultiCapReachedAria', { max: maxFoldersPerEvent, name: node.folder.name })
                : t('folderMultiCheckAria', { name: node.folder.name });

            return (
              <div
                key={node.folder.id}
                className="dir-multi-row"
                data-state={state.checkState}
                data-capped={state.blockedByCap ? 'true' : undefined}
              >
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={ariaChecked}
                  aria-label={checkLabel}
                  title={checkLabel}
                  className="dir-multi-check"
                  disabled={checkDisabled}
                  onClick={() => handleToggleCheckbox(node.folder.id, state.checkState)}
                >
                  <span className="dir-multi-box" aria-hidden="true">
                    {state.checkState === 'checked' ? <Check size={12} strokeWidth={3} /> : null}
                    {state.checkState === 'indeterminate' ? <Minus size={12} strokeWidth={3} /> : null}
                  </span>
                </button>
                <button
                  type="button"
                  className="dir-multi-pick"
                  style={{ paddingInlineStart: `${4 + Math.min(node.depth * 14, 70)}px` }}
                  disabled={disabled || noTargets}
                  title={t('folderMultiReplaceTitle', { name: node.folder.name })}
                  onClick={() => handleQuickSingleAssign(node.folder.id)}
                >
                  <FolderIcon icon={node.folder.icon} tone={node.folder.colorTone} size={15} />
                  <span className="dir-multi-name">{node.folder.name}</span>
                  {state.blockedByCap ? (
                    <span className="dir-multi-cap">
                      {locale !== 'zh-CN' ? t('folderMultiCapTag', { max: maxFoldersPerEvent }) : `已达 ${maxFoldersPerEvent} 个上限`}
                    </span>
                  ) : state.checkState === 'indeterminate' ? (
                    <span className="dir-multi-partial dir-num">{`${state.assignedCount}/${state.totalCount}`}</span>
                  ) : null}
                </button>
              </div>
            );
          })}
        </div>

        {(summary.hasAnyMembership || onCreateFolder) ? (
          <div className="dir-multi-foot">
            {summary.hasAnyMembership ? (
              <button
                type="button"
                className="dir-multi-action"
                data-tone="warn"
                disabled={disabled || noTargets}
                onClick={handleClearAll}
              >
                <FolderMinus size={15} aria-hidden="true" />
                <span>{locale !== 'zh-CN' ? t('folderMultiUnassignAll') : '移出所有文件夹（退回未分类）'}</span>
              </button>
            ) : null}
            {onCreateFolder ? (
              <button
                type="button"
                className="dir-multi-action"
                disabled={disabled}
                onClick={handleCreate}
              >
                <FolderPlus size={15} aria-hidden="true" />
                <span>{t('dirCreateFolder')}</span>
              </button>
            ) : null}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

export default FolderMultiAssignMenu;
