import type { DeferralRouteSelection } from '../field/DeferralRoutePanel.tsx';
import type { RefObject } from 'react';
import type { displayBoothCompletions } from '../../lib/field-booth-actions.ts';
import type { FieldSyncWatermarkPoller } from '../../lib/field-sync-watermarks.ts';
import type { useFieldMarks } from '../../lib/field-marks.ts';
import type { useFieldBoothMarks } from '../../lib/field-booth-marks.ts';
import type { FieldDeferralKind, useFieldDeferrals } from '../../lib/field-deferrals.ts';
import type { useFieldCloudRoutes } from '../../lib/field-cloud-routes.ts';
import type { useFieldTaskNotifications } from '../useFieldTaskNotifications.ts';
import type { useBoothPurchaseQueue } from '../useBoothPurchaseQueue.ts';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ClipboardList, ListChecks, Map as MapIcon, MapPin, MessageCircle } from 'lucide-react';
import type { FieldReminderLocation } from '../../lib/field-reminder-location.ts';
import type { LastFieldProgress } from '../../lib/field-last-location.ts';
import { type EventMapRow } from '../../lib/event-maps.ts';
import { type CloudDemandTask } from '../../lib/cloud-demand.ts';
import { type FieldOperationsSnapshot, type FieldTaskState } from '../../lib/field-operations.ts';
import { defaultFieldNavItem, type FieldNavItem, type FieldTab } from '../../lib/field-preferences.ts';
import { type EventDayHours } from '../../lib/event-calendar.ts';
import { fieldBoothProductGroups, type FieldBoothTodo } from '../../lib/field-booth-todos.ts';
import { type FieldChatBooth } from '../../lib/field-chat-booths.ts';
import type { FieldRouteStop } from '../../lib/field-route.ts';
import { type FieldSavedRoute } from '../../lib/field-route-library.ts';
import type { Rect } from '../../domain/types.ts';
import { type FieldActivity } from './FieldSheet.tsx';
import { type PurchaseIntent } from '../FieldPurchaseEditor.tsx';
import { boothRecordingRows, type BoothPurchaseEditorHandle } from '../FieldBoothPurchaseEditor.tsx';
import { useBoothProductEdits } from '../useBoothProductEdits.ts';
import { initialBoothPurchaseInput, stepBoothProductQuantity } from '../../lib/field-booth-purchase-draft.ts';
import { matchBoothReceiptProduct } from '../../lib/field-booth-purchase.ts';
import { fieldTabLabels, useFieldMessages } from '../../i18n/field.ts';
import { useFieldGesture } from '../useFieldGesture.ts';
import { FieldNavIcon } from '../field/FieldNavIcon.tsx';
import { fieldNavColor } from '../field/FieldNavButtonEditor.tsx';

export type LiveFieldPageProps = {
  client: SupabaseClient;
  userId: string;
  location: FieldReminderLocation;
  initialProgress?: LastFieldProgress;
  /** Only actual event pages share access and persist progress. Rehearsals do neither. */
  liveAccessLost?: RefObject<boolean>;
  activity?: FieldActivity;
  mapError?: string;
  backgroundError?: string;
  backgroundLoading?: boolean;
  onRetryBackground?: () => void;
  maps: readonly EventMapRow[];
  mapsLoaded?: boolean;
  eventDays?: readonly string[];
  eventDayHours?: readonly EventDayHours[];
  onMapChange: (id: string) => void;
  onRetryMap: () => void;
  onBack: () => void;
  copilotOpen?: boolean;
  onOpenCopilot?: (canManage: boolean) => void;
};
export type MapDetailSection = 'comments' | 'deferral';
export type BoothSheet = { kind: 'booth'; revealSection?: MapDetailSection; showPurchase?: boolean; intent?: PurchaseIntent; focusComments?: boolean; showDeferral?: boolean; code: string; groupId?: string; chatBooth?: FieldChatBooth; routeVisit?: string; routeTarget?: FieldRouteStop; routePick?: FieldRouteStop };
export type TaskSheet = { kind: 'task'; revealSection?: MapDetailSection; showPurchase?: boolean; showCommentFailure?: boolean; id: string; intent: PurchaseIntent; showDeferral?: boolean; confirmedVersion?: string; focusCommentId?: string; backToBooth?: BoothSheet };
export type PendingDeferralRoute = {
  listId: string;
  selection: DeferralRouteSelection;
  action: 'preview' | 'start';
};
export type RouteVisit = { route: FieldSavedRoute; index: number; mode: 'practice' | 'live'; previousIndex?: number };
export type SettlementSheet = { kind: 'settle'; scope: 'day' | 'event'; mode?: 'single' | 'settlement' | 'allocation'; taskId?: string; unallocatedItemId?: string };
export type Sheet = TaskSheet
  | BoothSheet
  | { kind: 'legacy-purchase'; id: string }
  | { kind: 'booth-tools'; groupId: string; view: 'edit' | 'assign' | 'cancel' | 'product-images'; productKey?: string }
  | { kind: 'mark'; boothId?: string }
  | { kind: 'image'; id: string; image: 'catalog' | 'booth' | 'product' | 'actual'; groupId?: string }
  | SettlementSheet
  | { kind: 'location'; ids: string[]; mode: 'task' | 'booth' | 'day' }
  | { kind: 'settings' | 'add' | 'log' | 'status' | 'purchase-sync' };
export type SheetEntry = { id: string; sheet: Sheet; opener: HTMLElement | SVGElement | null };

export function isDetailSheet(sheet?: Sheet): sheet is BoothSheet | TaskSheet {
  return sheet?.kind === 'booth' || sheet?.kind === 'task';
}

// Each detail retains its editor and header portals when another drawer opens above it.
export function useSheetEditorTargets() {
  const purchaseEditor = useRef<BoothPurchaseEditorHandle>(null);
  const [estimateTarget, setEstimateTarget] = useState<HTMLSpanElement | null>(null);
  const [statusTarget, setStatusTarget] = useState<HTMLSpanElement | null>(null);
  const [routeConfirmTarget, setRouteConfirmTarget] = useState<HTMLSpanElement | null>(null);
  const [tempOrderAiExpanded, setTempOrderAiExpanded] = useState(false);
  const [tempOrderAiHasDraft, setTempOrderAiHasDraft] = useState(false);
  return { purchaseEditor, estimateTarget, setEstimateTarget, statusTarget, setStatusTarget, routeConfirmTarget, setRouteConfirmTarget,
    tempOrderAiExpanded, setTempOrderAiExpanded, tempOrderAiHasDraft, setTempOrderAiHasDraft };
}

export function MountedFieldSheet({ children }: { children: (targets: ReturnType<typeof useSheetEditorTargets>) => ReactNode }) {
  return children(useSheetEditorTargets());
}

export type Data = { rows: CloudDemandTask[]; snapshot: FieldOperationsSnapshot };
export type Notice = { body: string; signingTask?: string };
export type Reminder = { deferralKind?: FieldDeferralKind; id: string; body: string; tab: 'chat' | 'deferred'; roomId?: string; taskId?: string; sender?: string };
export type PendingPhoto = { taskId: string; id: string; file: File };
export const nav = {
  map: { icon: MapIcon, label: '地图' },
  tasks: { icon: ClipboardList, label: '待办' },
  differences: { icon: ListChecks, label: '对照' },
  chat: { icon: MessageCircle, label: '聊天' },
};
export const tokyoDate = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Tokyo', month: 'short', day: 'numeric', weekday: 'short' });
export const tokyoDeferralTime = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
export const emptyTasks: CloudDemandTask[] = [];
export const emptyStates: FieldTaskState[] = [];

export const fieldEditableTarget = 'input, textarea, select, [contenteditable]';

export function chatBoothStatus(group: FieldBoothTodo, states: ReadonlyMap<string, FieldTaskState>): FieldChatBooth['status'] {
  let done = 0;
  let unavailable = 0;
  for (const row of group.rows) {
    const state = states.get(row.taskId);
    const result = state?.boothPurchase?.outcome ?? state?.purchase?.resultStatus ?? state?.provisional ?? state?.resultStatus ?? row.resultStatus;
    if ((state?.executionStatus ?? row.executionStatus) === 'done') done++;
    if (result === 'unavailable' || result === 'cancelled') unavailable++;
  }
  if (done === group.rows.length) return unavailable === done ? 'unavailable' : 'complete';
  return done ? 'partial' : 'pending';
}

export function comparisonReceiptProductKey(row: CloudDemandTask, state?: FieldTaskState) {
  const receipt = state?.boothPurchase;
  if (!receipt || receipt.memberProductKey) return receipt?.memberProductKey;
  const [product] = fieldBoothProductGroups([row]);
  return product && (matchBoothReceiptProduct(receipt, product)?.key ?? product.key);
}

export function comparisonReceiptProduct(row: CloudDemandTask, state?: FieldTaskState) {
  const key = comparisonReceiptProductKey(row, state);
  return key === undefined ? undefined : state?.boothPurchase?.products.find(item => item.key === key);
}

export function landscape() {
  const orientation = screen.orientation?.type;
  if (orientation) return orientation.startsWith('landscape');
  const legacyAngle = window.orientation;
  return typeof legacyAngle === 'number' ? Math.abs(legacyAngle) === 90 : window.matchMedia('(orientation: landscape)').matches;
}

export function NavigationButton({ item, tab, current, deferred, filterActive, holdDescription, onSelect, onHold }: {
  item?: FieldNavItem; tab?: FieldTab; current: boolean; deferred: boolean; filterActive?: boolean; holdDescription?: string;
  onSelect: () => void; onHold?: () => void; onDeferred?: () => void;
}) {
  const { locale, t } = useFieldMessages();
  const resolved = item ?? defaultFieldNavItem(tab ?? 'tasks');
  const [pressing, setPressing] = useState(false);
  useEffect(() => { if (!onHold) setPressing(false); }, [onHold]);
  const defaultLabel = fieldTabLabels(locale)[resolved.tab];
  const displayLabel = resolved.label || (deferred && resolved.tab === 'tasks' ? t('navDeferred') : defaultLabel);
  const gestures = useFieldGesture({
    onSingle: onSelect,
    onHold,
    onPressing: onHold ? setPressing : undefined,
  });
  const indicator = !current && (resolved.tab === 'map' || resolved.tab === 'tasks');
  return <button type="button" data-deferral-color={fieldNavColor(resolved.color)}
    data-long-pressing={pressing || undefined}
    data-filter-active={indicator && filterActive || undefined}
    data-deferred={indicator && deferred || undefined} aria-current={current ? 'page' : undefined}
    aria-description={onHold ? holdDescription : undefined}
    {...gestures}
    onContextMenu={event => {
      gestures.onContextMenu?.(event);
      if (onHold && !event.defaultPrevented) {
        event.preventDefault();
        onHold();
      }
    }}
    onKeyDown={event => {
      if (!onHold) return;
      if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
        event.preventDefault();
        onHold();
      }
    }}>
    <FieldNavIcon tab={resolved.tab} icon={resolved.icon} /><span>{displayLabel}</span>
  </button>;
}

export function BoothThumbnail({ area }: { area?: Rect }) {
  if (!area) return <MapPin size={23} aria-hidden="true" />;
  const { x, y, width, height } = area;
  return <svg className="live-field-mini-map" viewBox="0 0 100 100" aria-hidden="true">
    <rect x="1" y="1" width="98" height="98" rx="10" fill="#eef3e9" stroke="#cfdbca" />
    <rect x={x * 94 + 3} y={y * 94 + 3} width={Math.max(width * 94, 4)} height={Math.max(height * 94, 4)} rx="2" fill="#315c44" />
  </svg>;
}

export function stepInlineBoothQuantity(group: FieldBoothTodo, states: ReadonlyMap<string, FieldTaskState>,
  productEdits: Pick<ReturnType<typeof useBoothProductEdits>, 'forGroup' | 'save'>, key: string, delta: -1 | 1) {
  const rows = boothRecordingRows(group.rows, states);
  const products = fieldBoothProductGroups(rows);
  const versions = Object.fromEntries(group.rows.map(row => [row.taskId, states.get(row.taskId)?.version ?? row.taskVersion ?? '']));
  const baseline = initialBoothPurchaseInput(rows, products, states, versions);
  stepBoothProductQuantity(baseline, products, key, delta, productEdits.forGroup(group, states),
    (value, revision) => productEdits.save(group, versions, key, 'quantity', value, revision));
}

export interface FieldSyncTargets {
  refresh: () => Promise<void>;
  refreshTaskNotifications: () => Promise<void> | undefined;
  refreshFieldMarks: () => Promise<void> | undefined;
  refreshMapMarks?: () => Promise<void>;
  refreshHallPresence?: () => Promise<void>;
  refreshCloudRoutes?: () => Promise<void>;
  refreshDeferrals?: () => void;
}

export interface FieldPagePorts {
  props: LiveFieldPageProps & { backgroundLoading: boolean; mapsLoaded: boolean };
  updates: {
    rows: CloudDemandTask[];
    states: Map<string, FieldTaskState>;
    tasksById: Map<string, CloudDemandTask>;
    boothsById: Map<string, FieldBoothTodo>;
    mapsById: Map<string, EventMapRow>;
    activeMap?: EventMapRow;
    orderedMaps: EventMapRow[];
    chatDay: string | null | undefined;
    selectedDay: string | null;
    canWrite: boolean;
    taskDetailOpen: boolean;
    handleAccessLost: () => void;
    refreshDeferralsRef: RefObject<() => void>;
    readsStopRef: RefObject<() => void>;
    pollerRef: RefObject<FieldSyncWatermarkPoller | null>;
    syncTargetsRef: RefObject<FieldSyncTargets>;
    fieldMarks: ReturnType<typeof useFieldMarks>;
    taskNotifications: ReturnType<typeof useFieldTaskNotifications>;
    boothQueue: ReturnType<typeof useBoothPurchaseQueue>;
    displayedStates: ReturnType<typeof displayBoothCompletions>;
  };
  markUpdates: { mapMarks: ReturnType<typeof useFieldBoothMarks>; mapMarksEnabled: boolean };
  deferralUpdates: { deferrals: ReturnType<typeof useFieldDeferrals> };
  routeUpdates: { cloudRoutes: ReturnType<typeof useFieldCloudRoutes> };
  focus: {
    focusMapBooth: (id: string, code: string, aliases?: readonly string[], restoreZoom?: boolean, readable?: boolean,
      routeFrom?: { code: string; aliases?: readonly string[] }, animateLocate?: boolean) => void;
  };
  detailLocation: {
    locateTask: (row: CloudDemandTask, target: HTMLElement, booth?: BoothSheet) => void;
    locateDetailBooth: (row: CloudDemandTask) => void;
  };
  sheets: { renderSheetAt: (index: number) => ReactNode };
  viewport: { renderMapViewport: () => ReactNode };
}
