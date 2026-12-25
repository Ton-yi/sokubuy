import type { mapsV080Zh } from './maps-v080-zh.ts';

export const mapsV080En: Record<keyof typeof mapsV080Zh, string> = {
  mgmtVenueSearchPlaceholder: 'Search venues, halls or templates…',
  mgmtVenueSearchAria: 'Filter team venues and templates',
  mgmtVenueSearchClear: 'Clear search',
  mgmtVenueGroupPinned: 'Pinned venues',
  mgmtVenueGroupAll: 'All venues',
  mgmtVenueGroupOther: 'Other venues',
  mgmtVenuePinAria: 'Pin {name} as favorite venue',
  mgmtVenueUnpinAria: 'Unpin venue {name}',
  mgmtVenueSearchEmpty: 'No venues or templates match "{query}"',
  mgmtToolbarMoreActions: 'More',
};
