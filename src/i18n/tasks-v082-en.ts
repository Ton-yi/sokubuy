import type { tasksV082Zh } from './tasks-v082-zh.ts';

export const tasksV082En: Record<keyof typeof tasksV082Zh, string> = {
  cplQuickCreateLabel: 'Quick create customer link',
  cplQuickCreatePlaceholder: 'Enter customer name to create & copy with global defaults…',
  cplQuickCreateBtn: 'Create & copy',
  cplQuickCreateCreating: 'Creating…',
  cplQuickCreateDefaultsHint: 'Applies this event’s global defaults automatically',
  cplQuickCreateAdvancedBtn: 'Custom rules',
  cplQuickCreateDuplicateHint: 'A customer with this name already exists — confirm reuse or rotation in the dialog.',
  cplQuickCreateCopiedToast: 'Created and copied link for “{name}”.',
  cplQuickCreateCreatedToast: 'Created link for “{name}”. Use the copy button to share it.',
  cpgDefaultsSummaryTitle: 'Using event global defaults',
  cpgCustomizedSummaryTitle: '{count} custom rule override(s)',
  cpgToggleCustomOpen: 'Customize rules',
  cpgToggleCustomClose: 'Hide custom rules',
  cpgResetToDefaultsBtn: 'Reset to defaults',
  cpgSummaryNoticeOn: 'Notice popup on',
  cpgSummaryNoticeOff: 'No notice popup',
  cpgSummaryRealtimeOn: 'Live sync on',
  cpgSummaryRealtimeOff: 'Live sync paused',
  cpgSummaryCutoffLocked: 'Cutoff locked',
};
