export interface EventPreferences {
  assignmentEnabled: boolean;
  aiBoothNoteEnabled: boolean;
  dualDeferralEnabled: boolean;
  requireTaskProducts: boolean;
  mapBoothHyphenated: boolean;
}

export const defaultEventPreferences: EventPreferences = {
  assignmentEnabled: true,
  aiBoothNoteEnabled: false,
  dualDeferralEnabled: false,
  requireTaskProducts: true,
  mapBoothHyphenated: false,
};

export function readEventPreferences(value: object): EventPreferences {
  const flag = (key: keyof EventPreferences) => {
    const stored = Reflect.get(value, key);
    return typeof stored === 'boolean' ? stored : defaultEventPreferences[key];
  };
  return {
    assignmentEnabled: flag('assignmentEnabled'),
    aiBoothNoteEnabled: flag('aiBoothNoteEnabled'),
    dualDeferralEnabled: flag('dualDeferralEnabled'),
    requireTaskProducts: flag('requireTaskProducts'),
    mapBoothHyphenated: flag('mapBoothHyphenated'),
  };
}
