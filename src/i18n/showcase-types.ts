export type ShowcaseSection = 'overview' | 'model' | 'roadmap';
export type ShowcaseTarget = 'promo' | 'overview' | 'model' | 'roadmap' | 'environment' | 'field' | 'import' | 'lab' | 'maps';

export type ShowcaseIconKey =
  | 'map'
  | 'scan'
  | 'link'
  | 'smartphone'
  | 'receipt'
  | 'pin'
  | 'key'
  | 'git'
  | 'shield'
  | 'languages'
  | 'spreadsheet'
  | 'messages'
  | 'layout'
  | 'wifi-off';

export type ShowcaseCapability = {
  readonly n: string;
  readonly icon: ShowcaseIconKey;
  readonly title: string;
  readonly text: string;
  readonly tags: readonly string[];
  readonly links: readonly { readonly label: string; readonly to: ShowcaseTarget }[];
};

export type ShowcaseDomain = {
  readonly code: string;
  readonly name: string;
  readonly icon: ShowcaseIconKey;
  readonly summary: string;
  readonly entities: readonly string[];
  readonly rule: string;
  readonly detail: string;
};

export type ShowcaseChronicleNote = {
  readonly tag: string;
  readonly text: string;
};

export type ShowcaseMilestone = {
  readonly v: string;
  readonly title: string;
  readonly text: string;
  readonly items: readonly string[];
  readonly notes: readonly ShowcaseChronicleNote[];
};

export type ShowcasePlanTrack = {
  readonly badge: string;
  readonly icon: ShowcaseIconKey;
  readonly title: string;
  readonly text: string;
  readonly tags: readonly string[];
};

export type ShowcaseCopy = {
  readonly topNav: {
    readonly ariaLabel: string;
    readonly promo: string;
    readonly promoBadge: string;
    readonly overview: string;
    readonly model: string;
    readonly roadmap: string;
  };
  readonly floorplan: {
    readonly figureAria: string;
    readonly hallSnapshot: string;
    readonly liveBadge: string;
    readonly mapAria: string;
    readonly legendPurchased: string;
    readonly legendQueue: string;
    readonly legendMerged: string;
    readonly legendPending: string;
    readonly requestedCount: string;
    readonly purchasedCount: string;
    readonly pendingAllocation: string;
    readonly frozenDaily: string;
  };
  readonly overview: {
    readonly heroTitleLine1: string;
    readonly heroTitleLine2: string;
    readonly heroDesc: string;
    readonly ctaWorkspace: string;
    readonly ctaField: string;
    readonly ctaModel: string;
    readonly capabilitiesEyebrow: string;
    readonly capabilitiesHeading: string;
    readonly capabilitiesRoadmapLink: string;
    readonly capabilities: readonly ShowcaseCapability[];
    readonly stackHeading: string;
    readonly stack: readonly (readonly [string, string])[];
    readonly startHeading: string;
    readonly startTeamTitle: string;
    readonly startTeamDesc: string;
    readonly startLocalTitle: string;
    readonly startLocalDesc: string;
    readonly startImportCta: string;
  };
  readonly model: {
    readonly eyebrow: string;
    readonly title: string;
    readonly text: string;
    readonly tablistAria: string;
    readonly domains: readonly ShowcaseDomain[];
    readonly flowHeading: string;
    readonly flowSteps: readonly {
      readonly n: string;
      readonly h: string;
      readonly p: string;
      readonly c: string;
    }[];
    readonly boundaryHeading: string;
    readonly boundaryStaffTitle: string;
    readonly boundaryStaffDesc: string;
    readonly boundaryPortalTitle: string;
    readonly boundaryPortalDesc: string;
    readonly boundaryMediaTitle: string;
    readonly boundaryMediaDesc: string;
  };
  readonly roadmap: {
    readonly eyebrow: string;
    readonly title: string;
    readonly text: string;
    readonly toolbarLead: string;
    readonly expandedPrefix: string;
    readonly collapseAll: string;
    readonly expandAll: string;
    readonly statusDone: string;
    readonly statusCurrent: string;
    readonly chronicleToggleLabel: string;
    readonly chronicleCountSuffix: string;
    readonly milestones: readonly ShowcaseMilestone[];
    readonly current: {
      readonly title: string;
      readonly text: string;
      readonly items: readonly string[];
      readonly notes: readonly ShowcaseChronicleNote[];
    };
    readonly planEyebrow: string;
    readonly planHeading: string;
    readonly planNote: string;
    readonly nearTermTitle: string;
    readonly nearTermBadge: string;
    readonly nearTermDesc: string;
    readonly nearTermPlan: readonly ShowcasePlanTrack[];
    readonly longTermTitle: string;
    readonly longTermBadge: string;
    readonly longTermDesc: string;
    readonly longTermPlan: readonly ShowcasePlanTrack[];
    readonly ctaLead: string;
    readonly ctaWorkspace: string;
    readonly ctaField: string;
  };
};
