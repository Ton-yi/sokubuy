/** Wave F3 (v0.8.1) English copy: customer share plain-language decisions & task/portal empty states. */
import type { tasksV081F3Zh } from './tasks-v081-f3-zh.ts';

export const tasksV081F3En: Record<keyof typeof tasksV081F3Zh, string> = {
  plainPortalModePublicDesc: 'Public intake link: share openly on social posts so anyone can submit their own request list.',
  plainPortalModeCustomerDesc: 'Specific customer link: share privately with one customer; they only see and edit their own list.',
  emptyPortalValue: 'Send a dedicated link so customers can submit items or follow progress themselves without back-and-forth DMs.',
  emptyPortalPrimaryCustomer: 'Create customer link',
  emptyPortalAltPublic: 'Create public intake link',
  emptyPortalAltTasks: 'Add tasks first',
  emptyTasksValue: 'Add the booths and items you plan to buy; everything groups by hall and totals your budget automatically.',
  emptyTasksPrimaryAdd: 'Add first task',
  emptyTasksAltImport: 'Import from Excel',
  emptyTasksAltPortal: 'Collect via customer link',
};
