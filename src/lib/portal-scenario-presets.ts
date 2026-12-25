import type { CustomerPortalAccessMode } from './customer-portal.ts';

export type PortalScenarioPresetId =
  | 'readonly_progress'
  | 'regular_self_service'
  | 'public_intake_review';

export type PortalScenarioPatch = {
  accessMode: CustomerPortalAccessMode;
  allowRealtimeImport: boolean;
  cutoffLocked: boolean;
};

export type PortalScenarioPresetMeta = {
  id: PortalScenarioPresetId;
  titleKey: 'cpeScenarioReadonlyTitle' | 'cpeScenarioSelfServiceTitle' | 'cpeScenarioPublicReviewTitle';
  badgeKey: 'cpeScenarioReadonlyBadge' | 'cpeScenarioSelfServiceBadge' | 'cpeScenarioPublicReviewBadge';
  descKey: 'cpeScenarioReadonlyDesc' | 'cpeScenarioSelfServiceDesc' | 'cpeScenarioPublicReviewDesc';
  patch: PortalScenarioPatch;
};

export const PORTAL_SCENARIO_PRESETS: readonly PortalScenarioPresetMeta[] = [
  {
    id: 'readonly_progress',
    titleKey: 'cpeScenarioReadonlyTitle',
    badgeKey: 'cpeScenarioReadonlyBadge',
    descKey: 'cpeScenarioReadonlyDesc',
    patch: {
      accessMode: 'read_only',
      allowRealtimeImport: false,
      cutoffLocked: false,
    },
  },
  {
    id: 'regular_self_service',
    titleKey: 'cpeScenarioSelfServiceTitle',
    badgeKey: 'cpeScenarioSelfServiceBadge',
    descKey: 'cpeScenarioSelfServiceDesc',
    patch: {
      accessMode: 'editable',
      allowRealtimeImport: true,
      cutoffLocked: false,
    },
  },
  {
    id: 'public_intake_review',
    titleKey: 'cpeScenarioPublicReviewTitle',
    badgeKey: 'cpeScenarioPublicReviewBadge',
    descKey: 'cpeScenarioPublicReviewDesc',
    patch: {
      accessMode: 'editable',
      allowRealtimeImport: false,
      cutoffLocked: false,
    },
  },
];

export function resolvePortalScenarioPatch(id: PortalScenarioPresetId): PortalScenarioPatch {
  const match = PORTAL_SCENARIO_PRESETS.find(item => item.id === id);
  if (!match) {
    return { accessMode: 'read_only', allowRealtimeImport: false, cutoffLocked: false };
  }
  return { ...match.patch };
}

export function detectPortalScenarioPreset(state: {
  accessMode: CustomerPortalAccessMode;
  allowRealtimeImport: boolean;
  cutoffLocked: boolean;
}): PortalScenarioPresetId | null {
  if (state.cutoffLocked) return null;
  if (state.accessMode === 'read_only') return 'readonly_progress';
  return state.allowRealtimeImport ? 'regular_self_service' : 'public_intake_review';
}
