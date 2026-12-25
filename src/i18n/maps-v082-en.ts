import type { mapsV082Zh } from './maps-v082-zh.ts';

export const mapsV082En: Record<keyof typeof mapsV082Zh, string> = {
  mgmtTabTeamLibrary: 'Team library',
  mktSharePickVenueHeading: '1. Venue',
  mktSharePickHallHeading: '2. Hall',
  mktSharePickTemplateHeading: '3. Map template',
  mktSharePickUnassigned: 'Unassigned',
  mktSharePickNoHalls: 'No shareable templates in this venue',
  mktSharePickNoTemplates: 'No saved shareable templates in this hall',
  mktShareAction: 'Share map',
  mktShareUpdateAction: 'Update share',
  mktBackToWorkspace: 'Back to maps',
};
