import type { UxLabStudioId } from '../../../lib/ux-lab-route.ts';

export type NextgenStudioId = UxLabStudioId;
export type RunnerTone = 'emerald' | 'violet' | 'terracotta' | 'sky';
export type PriorityTier = 'S' | 'A' | 'B';
export type EventPriorityMode = 'three_tier' | 'single' | 'off';
export type CommandViewMode = 'tower' | 'overview';
export type AlertKind = 'deferral' | 'shortage' | 'rescue' | 'handoff';
/** Real field recording outcomes matching production 全 / 少 / 无 + pending / deferred. */
export type BoothItemState = 'pending' | 'bought' | 'partial' | 'soldout' | 'deferred';
export type ThreeStateOutcome = 'bought' | 'partial' | 'soldout';
export type DeferralInputMode = 'relative' | 'absolute';
export type TaskViewMode = 'tasks' | 'products' | 'gallery';
export type SettlementCardLayout = 'receipt' | 'oshinagaki';

export interface NextgenHallHeat {
  id: string;
  code: string;
  nameZh: string;
  nameJa: string;
  nameEn: string;
  totalTasks: number;
  doneTasks: number;
  deferredTasks: number;
  shortageTasks: number;
  runnersOnFloor: number;
  crowdIndex: 'calm' | 'busy' | 'surge';
}

export interface NextgenRunner {
  id: string;
  name: string;
  initial: string;
  tone: RunnerTone;
  hallId: string;
  boothCode: string;
  activeLoad: number;
  maxLoad: number;
  status: 'moving' | 'queuing' | 'purchasing' | 'handoff';
  lastPingSec: number;
  mapX: number;
  mapY: number;
}

export interface NextgenCommandAlert {
  id: string;
  kind: AlertKind;
  hallId: string;
  boothCode: string;
  runnerId: string;
  titleZh: string;
  titleJa: string;
  titleEn: string;
  detailZh: string;
  detailJa: string;
  detailEn: string;
  timeClock: string;
  acknowledged: boolean;
}

export interface NextgenBroadcastEntry {
  id: string;
  targetHallId: string;
  message: string;
  timeClock: string;
  recipients: number;
}

export interface NextgenEventDayConfig {
  id: string;
  dayNumber: number;
  date: string;
  labelZh: string;
  labelJa: string;
  labelEn: string;
  halls: string[];
  runnerPassphrase: string;
  helperPassphrase: string;
  chatRoomName: string;
}

export interface NextgenEventWizardState {
  teamName: string;
  teamCode: string;
  teamPalette: 'pine' | 'sky' | 'terracotta' | 'indigo';
  eventTitle: string;
  customSlug: string;
  venueName: string;
  currency: 'JPY' | 'CNY';
  autoSimplifySingleHall: boolean;
  defaultDeferralMode: DeferralInputMode;
  requireBuyerConfirmation: boolean;
  priorityMode: EventPriorityMode;
  commanderPassphrase: string;
  days: NextgenEventDayConfig[];
}

export interface NextgenMapBoothCell {
  id: string;
  hallId: string;
  block: string;
  num: string;
  half: 'a' | 'b' | 'ab';
  circleName: string;
  tasksCount: number;
  matchedStatus: 'matched' | 'remapped' | 'pending';
  previousCode?: string;
}

export interface NextgenHallDayMatrixRow {
  hallId: string;
  hallLabelZh: string;
  hallLabelJa: string;
  hallLabelEn: string;
  sharedTemplateVersion: string;
  dayOverrides: Record<string, string | null>;
}

export interface NextgenClientRef {
  id: string;
  name: string;
  shortTag: string;
  tone: RunnerTone;
}

export interface NextgenAiCropItem {
  id: string;
  title: string;
  subtitle: string;
  priceJpy: number;
  limitPerPerson: number | null;
  cropBox: { x: number; y: number; w: number; h: number };
  palette: 'pine' | 'sky' | 'terracotta' | 'indigo';
  selected: boolean;
  allocations: Record<string, number>;
}

export interface NextgenTaskProductLine {
  id: string;
  name: string;
  unitPriceJpy: number;
  requestedQty: number;
  clientIds: string[];
}

export interface NextgenTaskCard {
  id: string;
  boothCode: string;
  circleName: string;
  hallId: string;
  dayNumber: number;
  priority: PriorityTier;
  purchaseStatus: 'pending' | 'partial' | 'bought' | 'soldout';
  assigneeName: string | null;
  reviewed: boolean;
  itemCount: number;
  totalQty: number;
  totalJpy: number;
  clientIds: string[];
  palette: 'pine' | 'sky' | 'terracotta' | 'indigo';
  motif: 'poster' | 'book' | 'acrylic' | 'goods';
  noteZh: string;
  noteJa: string;
  noteEn: string;
  hasOshinagaki: boolean;
  tags: string[];
  products: NextgenTaskProductLine[];
}

export interface NextgenFieldItemSplit {
  clientId: string;
  requested: number;
  /** Post-event reconciliation allocation (never edited on the field floor). */
  fulfilled: number;
}

export interface NextgenFieldItem {
  id: string;
  name: string;
  variant: string;
  unitPriceJpy: number;
  /** Original order reference price preserved when actual price is edited on the floor. */
  referencePriceJpy?: number;
  limitPerPerson: number | null;
  /** Aggregated requested copies across all clients for field runners. */
  requestedQty: number;
  /** Actual bought copies recorded on the field floor (independent of client split). */
  boughtQty: number;
  state: BoothItemState;
  /** Underlying client requests used during post-event reconciliation in Studio 6. */
  splits: NextgenFieldItemSplit[];
}

export interface NextgenFieldBooth {
  id: string;
  boothCode: string;
  circleName: string;
  hallId: string;
  priority: PriorityTier;
  palette: 'pine' | 'sky' | 'terracotta' | 'indigo';
  motif: 'poster' | 'book' | 'acrylic' | 'goods';
  mapX: number;
  mapY: number;
  routeOrder: number;
  queueMinutes: number;
  deferredUntil: string | null;
  fieldNote: string;
  /** Confirmed manual cash payment when it differs from the merchandise subtotal. */
  manualPaidJpy?: number | null;
  items: NextgenFieldItem[];
}

export interface NextgenSettlementCustomOptions {
  layout: SettlementCardLayout;
  includeOshinagaki: boolean;
  showBoothInfo: boolean;
  showUnfulfilled: boolean;
  showFxSummary: boolean;
  fxRate: number;
  serviceFeeJpy: number;
  showFooterNote: boolean;
  footerNote: string;
  showVerifiedStamp: boolean;
}

export interface NextgenClientSettlement {
  client: NextgenClientRef;
  requestedQty: number;
  fulfilledQty: number;
  shortageQty: number;
  pendingAllocQty: number;
  totalJpy: number;
  verified: boolean;
  lines: Array<{
    boothId: string;
    boothCode: string;
    circleName: string;
    palette: 'pine' | 'sky' | 'terracotta' | 'indigo';
    motif: 'poster' | 'book' | 'acrylic' | 'goods';
    itemName: string;
    requested: number;
    fulfilled: number;
    pendingAllocation: boolean;
    unitPriceJpy: number;
  }>;
}
