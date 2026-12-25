/** Wave F3 (v0.8.1) English copy: map decision plain-copy, empty states, and cross-step prompt. */
import type { mapsV081F3Zh } from './maps-v081-f3-zh.ts';

export const mapsV081F3En: Record<keyof typeof mapsV081F3Zh, string> = {
  plainScopeEventDesc: "This event's map: edits here only affect this event and never overwrite the team map library.",
  plainScopeLibraryDesc: 'Team map library: reusable across future events. Applying a template creates an independent copy for this event.',
  plainSaveModeOverwriteDesc: 'Updates the original team template so future events pick up your latest edits automatically.',
  plainSaveModeCreateDesc: 'Keeps the original team template untouched and saves a brand-new template to the library.',
  plainBoothFormatHeading: 'Booth code style',
  plainBoothFormatAutoMatchNote: 'Task imports match both styles automatically; this only controls how codes appear on the map.',
  emptyHallTemplateValue: 'Add a hall floorplan or template first so runners can tap booths and navigate on the field map.',
  emptyActivityMapValue: 'Apply a hall map to this event so runners can check off booths directly on the mobile map.',
  emptyActivityMapPrimaryMarket: 'Pick from template market',
  emptyActivityMapAltMarket: 'Browse template market',
  emptyActivityMapAltCreate: 'Upload image or draw blank',
  crossStepApplyPrompt: 'Added to {target}. Apply it to this event right now?',
  crossStepApplyBtn: 'Apply now',
  crossStepLaterBtn: 'Later',
};
