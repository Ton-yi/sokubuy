import type { UxLabStudioId } from '../../../lib/ux-lab-route.ts';

export type NextgenStudioId = UxLabStudioId;
export type RunnerTone = 'emerald' | 'violet' | 'terracotta' | 'sky';
export type PriorityTier = 'S' | 'A' | 'B';
export type CommandViewMode = 'tower' | 'overview';
export type AlertKind = 'deferral' | 'shortage' | 'rescue' | 'handoff';
export type BoothItemState = 'pending' | 'bought' | 'partial' | 'soldout' | 'deferred';
export type DeferralInputMode = 'relative' | 'absolute';
export type TaskViewMode = 'workbench' | 'gallery';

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

export interface NextgenPriorityStyle {
  tier: PriorityTier;
  labelZh: string;
  labelJa: string;
  labelEn: string;
  styleVariant: 'solid-ink' | 'soft-pill' | 'outline-tag';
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
  commanderPassphrase: string;
  days: NextgenEventDayConfig[];
  priorityStyles: NextgenPriorityStyle[];
}

export interface NextgenMapBoothCell {
  id: string;
  hallId: string;
  block: string;
  num: string;
  half: 'a' | 'b' | 'ab';
  circleName: string;
  splitRatio: number;
  tasksCount: number;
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

export interface NextgenTaskCard {
  id: string;
  boothCode: string;
  circleName: string;
  hallId: string;
  dayNumber: number;
  priority: PriorityTier;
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
}

export interface NextgenFieldItemSplit {
  clientId: string;
  requested: number;
  fulfilled: number;
}

export interface NextgenFieldItem {
  id: string;
  name: string;
  variant: string;
  unitPriceJpy: number;
  limitPerPerson: number | null;
  state: BoothItemState;
  splits: NextgenFieldItemSplit[];
}

export interface NextgenFieldBooth {
  id: string;
  boothCode: string;
  circleName: string;
  hallId: string;
  priority: PriorityTier;
  mapX: number;
  mapY: number;
  routeOrder: number;
  queueMinutes: number;
  deferredUntil: string | null;
  items: NextgenFieldItem[];
}

export interface NextgenClientSettlement {
  client: NextgenClientRef;
  requestedQty: number;
  fulfilledQty: number;
  shortageQty: number;
  totalJpy: number;
  verified: boolean;
  lines: Array<{
    boothCode: string;
    circleName: string;
    itemName: string;
    requested: number;
    fulfilled: number;
    unitPriceJpy: number;
  }>;
}
