import { CalendarDays, Trash2, X } from 'lucide-react';
import { useTasksMessages } from '../../i18n/tasks.ts';
import type { AppearanceScene } from '../../lib/appearance.ts';

export type TaskBatchBarProps = {
  selectedCount: number;
  canMove: boolean;
  canDelete: boolean;
  deleting: boolean;
  scene: AppearanceScene;
  moveDisabledTitle?: string;
  onMoveDay: () => void;
  onDelete: () => void;
  onClear: () => void;
};

/**
 * Desktop batch actions, floating over the end of the task list while rows are selected.
 * Native buttons: the dock is a dark surface in both themes, where the shared light-surface Button variants lose contrast.
 */
export default function TaskBatchBar({
  selectedCount, canMove, canDelete, deleting, scene, moveDisabledTitle, onMoveDay, onDelete, onClear,
}: TaskBatchBarProps) {
  const { t } = useTasksMessages();
  if (selectedCount <= 0) return null;

  return (
    <div className="task-management-batch-dock" role="group" aria-label={t('tmBatchDockAria')} data-ui-scene={scene}>
      <strong className="task-management-batch-dock-count ui-num" role="status">{t('tmSelectedCount', { count: selectedCount })}</strong>
      <div className="task-management-batch-dock-actions">
        <button type="button" className="task-management-batch-dock-btn" data-variant="move"
          disabled={!canMove} title={moveDisabledTitle} onClick={onMoveDay}>
          <CalendarDays size={14} aria-hidden="true" />
          <span>{t('tmBatchMoveDay')}</span>
        </button>
        <button type="button" className="task-management-batch-dock-btn" data-variant="danger"
          disabled={!canDelete || deleting} onClick={onDelete}>
          <Trash2 size={14} aria-hidden="true" />
          <span>{t('tmBatchDelete')}</span>
        </button>
        <button type="button" className="task-management-batch-dock-btn" data-variant="clear" onClick={onClear}>
          <X size={14} aria-hidden="true" />
          <span>{t('tmClearSelection')}</span>
        </button>
      </div>
    </div>
  );
}
