/** Wave F3 (v0.8.1) English copy: EventReadinessStrip & beginner-friendly overview empty states. */
import type { workspaceV081F3Zh } from './workspace-v081-f3-zh.ts';

export const workspaceV081F3En: Record<keyof typeof workspaceV081F3Zh, string> = {
  readyTitle: 'Event setup {done}/{total}',
  readyRegionAria: 'Event setup checklist',
  readyStepCreate: 'Create event',
  readyStepHalls: 'Choose hall',
  readyStepMaps: 'Apply map',
  readyStepTasks: 'Add tasks',
  readyActionPickMap: 'Pick map',
  readyActionAddTask: 'Add',
  readyOptionalMembers: 'Invite members (optional)',
  readyCompactNextLabel: 'Next: {step}',
  readyExpandAria: 'Expand event setup checklist',
  readyCollapseAria: 'Collapse event setup checklist',
  emptyTasksValue: 'Add the booths and items you plan to buy; everything groups by hall and totals your budget automatically.',
  emptyTasksPrimaryCta: 'Add first task',
  emptyTasksAltPortalCta: 'Collect via customer link',
  emptyTasksAltMapsCta: 'Set up maps first',
};
