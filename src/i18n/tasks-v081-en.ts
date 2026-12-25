import type { tasksV081Zh } from './tasks-v081-zh.ts';

export const tasksV081En: Record<keyof typeof tasksV081Zh, string> = {
  cplHeaderMoreAria: 'More customer sharing actions',
  cplRowGroupSettings: 'Settings',
  recToolbarMoreAria: 'More reconciliation actions',
  recMenuShareLongImage: 'Generate summary image',
  recMenuOpenAllocation: 'Resolve pending allocations ({count})',
  recMenuResetFilters: 'Reset filters',
  recMenuShareDisabledReason: 'No visible records to export with current filters',
};
