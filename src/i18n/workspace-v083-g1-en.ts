import type { workspaceV083G1Zh } from './workspace-v083-g1-zh.ts';

export const workspaceV083G1En: Record<keyof typeof workspaceV083G1Zh, string> = {
  actSearchKeywordsToggle: 'Event search aliases / original name (optional, for AI catalog finder)',
  actSearchKeywordsLabel: 'Event search aliases / original name',
  actSearchKeywordsPlaceholder: 'e.g. C109 コミケ109 Comiket 109 Winter Comiket',
  actSearchKeywordsHelp: 'When left blank, AI infers search terms from the event name. Adding official Japanese/English names improves catalog matching.',
  actSearchKeywordsTooLong: 'Search keywords must be 300 characters or fewer without control characters.',
  actCreateWarnKeywordsFailed: ' (Search keywords could not be saved; you can add them in event settings.)',
};
