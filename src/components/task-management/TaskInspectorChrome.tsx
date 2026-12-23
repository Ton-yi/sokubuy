import type { KeyboardEvent, MouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import {
  CalendarDays, ClipboardList, PanelRight, PanelRightClose, PanelRightOpen, Plus, RotateCcw, Sparkles, Store,
  type LucideIcon,
} from 'lucide-react';
import type { TaskManagementEditorMode } from '../../lib/task-management-ux.ts';
import { useTasksMessages } from '../../i18n/tasks.ts';

/** Shared by the desktop `<aside>` and the two controls that act on it. */
export const TASK_INSPECTOR_ID = 'tm-task-inspector';

type Translate = ReturnType<typeof useTasksMessages>['t'];

export type InspectorModeMeta = {
  mode: TaskManagementEditorMode | 'empty';
  label: string;
  /** Booth code or selection count. Empty when the mode has nothing to point at. */
  detail: string;
  icon: LucideIcon;
};

/** What the inspector is showing right now, in a form short enough to stay readable at the minimum width. */
export function getInspectorModeMeta(
  editor: TaskManagementEditorMode,
  hasTask: boolean,
  boothCode: string | null | undefined,
  selectedCount: number,
  t: Translate,
): InspectorModeMeta {
  if (editor === 'add') return { mode: 'add', label: t('tmInspModeAdd'), detail: '', icon: Plus };
  if (editor === 'ai') return { mode: 'ai', label: t('tmInspModeAi'), detail: '', icon: Sparkles };
  if (editor === 'batch') {
    return { mode: 'batch', label: t('tmInspModeBatch'), detail: t('tmSelectedCount', { count: selectedCount }), icon: CalendarDays };
  }
  if (editor === 'booth') return { mode: 'booth', label: t('tmInspModeBooth'), detail: boothCode ?? '', icon: Store };
  if (!hasTask) return { mode: 'empty', label: t('tmInspModeEmpty'), detail: '', icon: PanelRight };
  return { mode: 'task', label: t('tmInspModeTask'), detail: boothCode ?? '', icon: ClipboardList };
}

/** Toolbar switch. The name stays put and `aria-expanded` carries the state; the tooltip spells out the action. */
export function TaskInspectorToggleButton({ collapsed, onToggle, className }: {
  collapsed: boolean;
  onToggle: () => void;
  className?: string;
}) {
  const { t } = useTasksMessages();
  const Icon = collapsed ? PanelRightOpen : PanelRightClose;
  return <button type="button" className={['tm-inspector-toggle', className].filter(Boolean).join(' ')}
    aria-expanded={!collapsed} aria-controls={TASK_INSPECTOR_ID}
    title={t(collapsed ? 'tmInspExpand' : 'tmInspCollapse')} onClick={onToggle}>
    <Icon size={14} aria-hidden="true" />
    <span>{t('tmInspPanelName')}</span>
  </button>;
}

export function TaskInspectorResizeHandle({
  widthPx, defaultWidthPx, minWidthPx, maxWidthPx, dragging, snappedToDefault, onPointerDown, onDoubleClick, onKeyDown,
}: {
  widthPx: number;
  defaultWidthPx: number;
  minWidthPx: number;
  maxWidthPx: number;
  dragging: boolean;
  snappedToDefault: boolean;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onDoubleClick: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
}) {
  const { t } = useTasksMessages();
  const defaultWidthText = t('tmInspWidthDefault', { px: defaultWidthPx });
  const widthText = snappedToDefault ? defaultWidthText : `${widthPx}px`;
  return <div className="tm-inspector-resize" role="separator" aria-orientation="vertical" tabIndex={0}
    aria-label={t('tmInspResizeAria')} aria-controls={TASK_INSPECTOR_ID}
    aria-valuemin={minWidthPx} aria-valuemax={maxWidthPx} aria-valuenow={widthPx} aria-valuetext={widthText}
    title={t('tmInspResizeTitle', { px: defaultWidthPx })}
    data-dragging={dragging || undefined} data-snapped={snappedToDefault || undefined}
    data-default-label={defaultWidthText}
    onPointerDown={onPointerDown} onDoubleClick={onDoubleClick} onKeyDown={onKeyDown}>
    <span className="tm-inspector-grip" aria-hidden="true">
      {dragging && <span className="tm-inspector-hud ui-num" aria-hidden="true">{widthText}</span>}
    </span>
  </div>;
}

export function TaskInspectorTopBar({
  editor, hasTask, boothCode, selectedCount, widthPx, isDefaultWidth, onResetWidth, onCollapse,
}: {
  editor: TaskManagementEditorMode;
  hasTask: boolean;
  boothCode: string | null | undefined;
  selectedCount: number;
  widthPx: number;
  isDefaultWidth: boolean;
  onResetWidth: () => void;
  onCollapse: () => void;
}) {
  const { t } = useTasksMessages();
  const { mode, label, detail, icon: Icon } = getInspectorModeMeta(editor, hasTask, boothCode, selectedCount, t);

  // Both buttons disappear once pressed, so keyboard focus moves to a control that is still there.
  function handleCollapse(event: MouseEvent<HTMLButtonElement>) {
    const toggle = event.currentTarget.closest('.task-management')?.querySelector<HTMLElement>('.tm-inspector-toggle');
    onCollapse();
    toggle?.focus({ preventScroll: true });
  }
  function handleReset(event: MouseEvent<HTMLButtonElement>) {
    const next = event.currentTarget.nextElementSibling;
    onResetWidth();
    if (next instanceof HTMLElement) next.focus({ preventScroll: true });
  }

  return <div className="tm-inspector-topbar">
    <p className="tm-inspector-mode" data-mode={mode}>
      <Icon size={14} aria-hidden="true" />
      <span className="tm-inspector-mode-label">{label}</span>
      {detail && <span className="tm-inspector-mode-detail ui-num">{detail}</span>}
    </p>
    <div className="tm-inspector-topbar-actions">
      {!isDefaultWidth && <button type="button" className="tm-inspector-bar-btn" onClick={handleReset}
        aria-label={t('tmInspResetWidth', { px: widthPx })} title={t('tmInspResetWidth', { px: widthPx })}>
        <RotateCcw size={12} aria-hidden="true" />
        <span className="ui-num">{widthPx}px</span>
      </button>}
      <button type="button" className="tm-inspector-bar-btn" data-icon-only="true" onClick={handleCollapse}
        aria-label={t('tmInspCollapse')} title={t('tmInspCollapse')}>
        <PanelRightClose size={15} aria-hidden="true" />
      </button>
    </div>
  </div>;
}
