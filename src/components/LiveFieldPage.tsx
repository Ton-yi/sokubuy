import { highestPriority } from '../domain/priority.ts';
import { useNoticeTimeout } from './useNoticeTimeout.ts';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Users, Camera, Clock3, ChevronLeft, ChevronRight, ClipboardList, ExternalLink, ImageOff, ListChecks, Map as MapIcon, MapPin, MessageCircle, Pencil, Plus, RotateCw, Settings, Share2, Trash2 } from 'lucide-react';
import { openBoothInfoUrl, resolveBoothInfoUrl } from '../lib/booth-info-url.ts';
import { mergeBoothExistingProducts, type BoothExistingProduct } from '../lib/booth-product-catalog.ts';
import { customerNameKey, normalizeCustomerName } from '../lib/customer-selection-memory.ts';
import { buildFieldBoothExistingMetaIndex } from '../lib/tweet-ai-entry-adapters.ts';
import { DEFAULT_COMPARISON_FILTERS, classifyComparison, comparisonCustomerKey, comparisonFilterOptions, comparisonFromFieldRow, comparisonScopeLabels,
  isComparisonFiltersClean, matchesComparisonFilters, type ComparisonFilters, type ComparisonKind } from '../lib/comparison-filters.ts';
import { summaryRowFromFieldComparison, type SummaryImageRow } from '../lib/reconciliation-summary-image.ts';
import { useAppearance } from '../lib/use-appearance.ts';
import { eventFieldHash, type EventMapLocation, type EventMapRow } from '../lib/event-maps.ts';
import { orderFieldEventMaps } from '../lib/field-event-menu.ts';
import { loadCloudDemandTasks, type CloudDemandTask } from '../lib/cloud-demand.ts';
import { executeFieldOperation, FieldReadAccessError, loadFieldOperations, subscribeFieldOperations, withFieldRequestDeadline, type FieldOperation, type FieldOperationsSnapshot, type FieldTaskState } from '../lib/field-operations.ts';
import { FieldPurchaseStorageError, type PurchaseDraft, type PurchaseRecordCommand } from '../lib/field-purchase-recovery.ts';
import { createFieldRefresh } from '../lib/field-refresh.ts';
import {
  createFieldSyncWatermarkPoller,
  isAccessLostError,
  type FieldSyncWatermarkPoller,
} from '../lib/field-sync-watermarks.ts';
import { moveFieldChromeScroll, type FieldChromeScroll } from '../lib/field-chrome.ts';
import { DEFAULT_FIELD_REMINDER, resolveVisibleFieldTab, useFieldPreferences, type FieldAction, type FieldGesture, type FieldSide, type FieldTab } from '../lib/field-preferences.ts';
import { boothDeferralActions, useFieldDeferrals, fieldBoothDeferralIndex, resolvedReminderTaskIds, type FieldDeferralReminder } from '../lib/field-deferrals.ts';
import { checkBoothPurchaseDraft } from '../lib/field-booth-outbox.ts';
import { displayDayHours, eventDayTimes, type EventDayHours } from '../lib/event-calendar.ts';
import { saveFieldPhoto, triggerCameraInput } from '../lib/field-photos.ts';
import { loadEventDayRoster } from '../lib/event-day-access.ts';
import { fieldJoinedBooths } from '../lib/field-joined-booths.ts';
import { fieldBoothProductGroups, fieldBoothTodoKey, groupFieldBoothTodos, type FieldBoothTodo } from '../lib/field-booth-todos.ts';
import { createFieldChatBoothIndex, fieldChatBoothKey, normalizeFieldChatBoothCode, splitFieldChatBoothText, type FieldChatBooth } from '../lib/field-chat-booths.ts';
import type { FieldChatMessage } from '../lib/field-chat.ts';
import { resolveFieldMapHighlight, type FieldMapBoothAction, type FieldMapHighlightRule } from '../lib/field-map-preferences.ts';
import { useFieldBoothMarks } from '../lib/field-booth-marks.ts';
import { fieldMarkLabel, useFieldMarks, type FieldLocationMark, type FieldMarkTarget } from '../lib/field-marks.ts';
import { expandFieldMarkCommand, type FieldMarkCommand } from '../lib/field-mark-commands.ts';
import type { FieldRouteStop } from '../lib/field-route.ts';
import {
  firstLiveRouteIndex,
  formatRouteProgress,
  isLiveRouteStopSkipped,
  liveRouteNavigableIndices,
  nextHighlightRouteStopIndex,
  projectFieldMapRoute,
  resolveFieldRouteNavPlacement,
  stepLiveRouteIndex,
  type FieldRouteLiveOptions,
} from '../lib/field-route-live.ts';
import {
  resolveEffectiveTodoSortRoute,
  sortFieldTodoBooths,
  type FieldTodoRouteSortState,
  type FieldTodoSortRouteOption,
} from '../lib/field-todo-sort.ts';
import {
  isFieldRouteArrowStyleEqual,
  parseFieldRouteArrowStyle,
  resolveEffectiveFieldRouteStyle,
  useFieldRouteArrowStyle,
  type FieldRouteArrowStyle,
} from '../lib/field-route-arrow-style.ts';
import {
  duplicateFieldRouteDraft,
  resolveFieldRouteIntrinsicStyle,
  useFieldRouteLibrary,
  type FieldRouteDraft,
  type FieldSavedRoute,
} from '../lib/field-route-library.ts';
import { useFieldCloudRoutes } from '../lib/field-cloud-routes.ts';
import { isAccountId } from '../lib/team-members.ts';
import { searchFieldChatBooths, type FieldChatBoothCatalogEntry } from '../lib/field-chat-booth-catalog.ts';
import { taskCatalogImages, taskProductImages } from '../lib/field-task-images.ts';
import { clearFieldMediaCache, releaseFieldMediaCache } from '../lib/field-media-cache.ts';
import { buildFieldImageGallery } from '../lib/field-image-gallery.ts';
import { toggleFieldSelection } from '../lib/field-selection.ts';
import { useSelectionExitGuard } from './useSelectionExitGuard.ts';
import {
  cyclePurchaseStatusFilter, fieldTodoCandidates, isPurchaseStatusFilterEmpty, matchesBoothPurchaseFilter,
  matchesFieldTask, matchesTaskSearch, matchesUnallocatedPurchaseFilter, purchaseStatusFilterSummary,
  taskSearchTerms, type PurchaseStatusFilter,
} from '../lib/field-task-search.ts';
import { operationId } from '../lib/id.ts';
import { cloudConfig } from '../lib/supabase.ts';
import type { Rect } from '../domain/types.ts';
import type { MapSheetLevel } from '../lib/field-map-sheet-motion.ts';
import FieldMapViewport from './FieldMapViewport.tsx';
import { FieldMapSearchBar, FieldMapSearchResults } from './FieldMapSearch.tsx';
import type { FieldMapSearchFilterContext } from '../lib/field-map-search.ts';
import FieldEventMenu from './FieldEventMenu.tsx';
import FieldTodoRows from './FieldTodoRows.tsx';
import { FieldSheet, type FieldActivity } from './FieldPage.tsx';
import { useFieldImagePreload } from './FieldImagePreload.tsx';
import FieldSettingsPanel, { type SettingsExitGuard, type SettingsExitKind } from './FieldSettingsPanel.tsx';
import { FIELD_SETTINGS_SUBPAGE_TITLES, type FieldSettingsSubpage } from '../lib/field-settings-presets.ts';
import { useFieldMarkCommands } from './useFieldMarkCommands.ts';
import FieldPurchaseEditor, { FieldTaskAssignment, fieldMoney, suggestedPurchasePrice,
  type PurchaseEditorRecovery, type PurchaseIntent } from './FieldPurchaseEditor.tsx';
import FieldTemporaryOrder from './FieldTemporaryOrder.tsx';
import { guardSheetHeaderControls } from './MobileBottomSheet.tsx';
import { TweetAiHeaderTrigger } from './TweetAiAutofillPanel.tsx';
import { FieldSettingsAppearanceTrigger } from './FieldSettingsAppearance.tsx';
import FieldProductImageEditor from './FieldProductImageEditor.tsx';
import FieldBoothPurchaseEditor, { boothRecordingRows, type BoothPurchaseEditorHandle } from './FieldBoothPurchaseEditor.tsx';
import { FieldBoothProducts, FieldBoothDetailMedia, FieldBoothNotes, FieldBoothImages } from './FieldBoothDetailSections.tsx';
import FieldDetailSections from './FieldDetailSections.tsx';
import type { FieldDetailHeaderOptions } from './FieldDetailHeader.tsx';
import { useBoothProductEdits } from './useBoothProductEdits.ts';
import { useBoothPurchaseQueue } from './useBoothPurchaseQueue.ts';
import { boothPurchaseSubmission, initialBoothPurchaseInput, readBoothPurchaseDraft, stepBoothProductQuantity, withBoothProductEdits } from '../lib/field-booth-purchase-draft.ts';
import { matchBoothReceiptProduct, type BoothPurchaseDraft } from '../lib/field-booth-purchase.ts';
import { displayBoothCompletions, executeFieldBoothAction, inspectFieldBoothQuickRemove, type FieldBoothAction } from '../lib/field-booth-actions.ts';
import FieldSettlementReview, { FieldAllocationDrawer, FieldSingleReconciliationDrawer, MobileReconciliationPanel } from './FieldSettlementReview.tsx';
import ReconciliationShareSheet from './ReconciliationShareSheet.tsx';
import FieldPurchaseFilterMenu from './FieldPurchaseFilterMenu.tsx';
import FieldMapNavMenu from './FieldMapNavMenu.tsx';
import { FieldNavDialogs } from './FieldNavDialog.tsx';
import { FieldSearchBox } from './FieldTaskSearch.tsx';
import LiveFieldTaskCard from './LiveFieldTaskCard.tsx';
import FieldDeferral, { FieldEventSchedule } from './FieldDeferral.tsx';
import FieldDeferralDisclosure from './FieldDeferralDisclosure.tsx';
import FieldChat, { type FieldChatImageFailure, type FieldChatSharedDraft } from './FieldChat.tsx';
import FieldMentionToast from './FieldMentionToast.tsx';
import FieldTaskComments from './FieldTaskComments.tsx';
import { subscribeFieldTaskCommentSaves } from '../lib/field-task-comments.ts';
import FieldTaskActivityLog from './FieldTaskActivityLog.tsx';
import FieldTaskLocationEditor, { FieldDemandGallery } from './FieldTaskLocationEditor.tsx';
import FieldPhotoGallery from './FieldPhotoGallery.tsx';
import FieldImageViewer from './FieldImageViewer.tsx';
import { useFieldCommentImages } from './useFieldCommentImages.ts';
import { useFieldTaskNotifications } from './useFieldTaskNotifications.ts';
import FieldTeamTools from './FieldTeamTools.tsx';
import FieldMarkPanel, { type FieldMarkSelection } from './FieldMarkPanel.tsx';
import FieldRouteEditor from './FieldRouteEditor.tsx';
import FieldRouteArrowSettings from './FieldRouteArrowSettings.tsx';
import FieldRouteNoteBar from './FieldRouteNoteBar.tsx';
import { useFieldListPull } from './useFieldListPull.ts';
import { useFieldGesture } from './useFieldGesture.ts';
import { useFieldPurchaseQueue } from './useFieldPurchaseQueue.ts';
import { useFieldTaskCommentSearch } from './useFieldTaskCommentSearch.ts';
import { useFieldViewport } from './useFieldViewport.ts';
import './live-field-page.css';

type Props = {
  client: SupabaseClient;
  userId: string;
  location: EventMapLocation;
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
};
type MapDetailSection = 'comments' | 'deferral';
type BoothSheet = { kind: 'booth'; revealSection?: MapDetailSection; showPurchase?: boolean; intent?: PurchaseIntent; focusComments?: boolean; showDeferral?: boolean; code: string; groupId?: string; chatBooth?: FieldChatBooth; routeVisit?: string; routeTarget?: FieldRouteStop; routePick?: FieldRouteStop };
type TaskSheet = { kind: 'task'; revealSection?: MapDetailSection; showPurchase?: boolean; showCommentFailure?: boolean; id: string; intent: PurchaseIntent; showDeferral?: boolean; confirmedVersion?: string; focusCommentId?: string; backToBooth?: BoothSheet };
type RouteVisit = { route: FieldSavedRoute; index: number; mode: 'practice' | 'live' };
type SettlementSheet = { kind: 'settle'; scope: 'day' | 'event'; mode?: 'single' | 'settlement' | 'allocation'; taskId?: string; unallocatedItemId?: string };
type Sheet = TaskSheet
  | BoothSheet
  | { kind: 'legacy-purchase'; id: string }
  | { kind: 'booth-tools'; groupId: string; view: 'edit' | 'assign' | 'cancel' | 'product-images'; productKey?: string }
  | { kind: 'mark'; boothId?: string }
  | { kind: 'image'; id: string; image: 'catalog' | 'booth' | 'product' | 'actual'; groupId?: string }
  | SettlementSheet
  | { kind: 'location'; ids: string[]; mode: 'task' | 'booth' | 'day' }
  | { kind: 'settings' | 'add' | 'log' | 'status' | 'purchase-sync' };
type SheetEntry = { id: string; sheet: Sheet; opener: HTMLElement | SVGElement | null };

function isDetailSheet(sheet?: Sheet): sheet is BoothSheet | TaskSheet {
  return sheet?.kind === 'booth' || sheet?.kind === 'task';
}

// Each detail retains its editor and header portals when another drawer opens above it.
function useSheetEditorTargets() {
  const purchaseEditor = useRef<BoothPurchaseEditorHandle>(null);
  const [estimateTarget, setEstimateTarget] = useState<HTMLSpanElement | null>(null);
  const [statusTarget, setStatusTarget] = useState<HTMLSpanElement | null>(null);
  const [routeConfirmTarget, setRouteConfirmTarget] = useState<HTMLSpanElement | null>(null);
  const [tempOrderAiExpanded, setTempOrderAiExpanded] = useState(false);
  const [tempOrderAiHasDraft, setTempOrderAiHasDraft] = useState(false);
  return { purchaseEditor, estimateTarget, setEstimateTarget, statusTarget, setStatusTarget, routeConfirmTarget, setRouteConfirmTarget,
    tempOrderAiExpanded, setTempOrderAiExpanded, tempOrderAiHasDraft, setTempOrderAiHasDraft };
}

function MountedFieldSheet({ children }: { children: (targets: ReturnType<typeof useSheetEditorTargets>) => ReactNode }) {
  return children(useSheetEditorTargets());
}

type Data = { rows: CloudDemandTask[]; snapshot: FieldOperationsSnapshot };
type Notice = { body: string; signingTask?: string };
type Reminder = { id: string; body: string; tab: 'chat' | 'deferred'; roomId?: string; taskId?: string; sender?: string };
type PendingPhoto = { taskId: string; id: string; file: File };
const nav = {
  map: { icon: MapIcon, label: '地图' },
  tasks: { icon: ClipboardList, label: '待办' },
  differences: { icon: ListChecks, label: '对照' },
  chat: { icon: MessageCircle, label: '聊天' },
};
const tokyoDate = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Tokyo', month: 'short', day: 'numeric', weekday: 'short' });
const tokyoDeferralTime = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const emptyTasks: CloudDemandTask[] = [];
const emptyStates: FieldTaskState[] = [];

const fieldEditableTarget = 'input, textarea, select, [contenteditable]';

function chatBoothStatus(group: FieldBoothTodo, states: ReadonlyMap<string, FieldTaskState>): FieldChatBooth['status'] {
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

function comparisonReceiptProductKey(row: CloudDemandTask, state?: FieldTaskState) {
  const receipt = state?.boothPurchase;
  if (!receipt || receipt.memberProductKey) return receipt?.memberProductKey;
  const [product] = fieldBoothProductGroups([row]);
  return product && (matchBoothReceiptProduct(receipt, product)?.key ?? product.key);
}

function comparisonReceiptProduct(row: CloudDemandTask, state?: FieldTaskState) {
  const key = comparisonReceiptProductKey(row, state);
  return key === undefined ? undefined : state?.boothPurchase?.products.find(item => item.key === key);
}

function landscape() {
  const orientation = screen.orientation?.type;
  if (orientation) return orientation.startsWith('landscape');
  const legacyAngle = window.orientation;
  return typeof legacyAngle === 'number' ? Math.abs(legacyAngle) === 90 : window.matchMedia('(orientation: landscape)').matches;
}

function NavigationButton({ tab, current, trigger, deferred, onSelect, onDeferred, onNextMap }: {
  tab: FieldTab; current: boolean; trigger?: 'double' | 'hold'; deferred: boolean;
  onSelect: () => void; onDeferred: () => void; onNextMap?: () => void;
}) {
  const { icon: Icon, label } = nav[tab];
  const gestures = useFieldGesture({
    onSingle: onSelect,
    onDouble: onNextMap ?? (trigger === 'double' ? onDeferred : undefined),
    onHold: trigger === 'hold' ? onDeferred : undefined,
  });
  return <button type="button" aria-current={current ? 'page' : undefined} title={onNextMap ? '双击切换地图模板' : undefined} {...gestures}>
    <Icon size={21} /><span>{deferred && tab === 'tasks' ? '滞后' : label}</span>
  </button>;
}

function BoothThumbnail({ area }: { area?: Rect }) {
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

export default function LiveFieldPage({ client, userId, location, activity, mapError, backgroundError, backgroundLoading = false, onRetryBackground, maps, mapsLoaded = true, eventDays, eventDayHours, onMapChange, onRetryMap, onBack }: Props) {
  const { teamId, eventId, mapId } = location;
  const [preferences, setPreferences] = useFieldPreferences('stallrun:' + userId);
  const [data, setData] = useState<Data>();
  const [readError, setReadError] = useState('');
  const [accessLost, setAccessLost] = useState(false);
  const [writeError, setWriteError] = useState('');
  const [photoRevision, setPhotoRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [settleBusy, setSettleBusy] = useState(false);
  const [preparingMark, setPreparingMark] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const [tab, setTab] = useState<FieldTab>(() => location.view === 'chat' ? 'chat'
    : location.view === 'deferred' ? 'tasks' : resolveVisibleFieldTab(preferences.nav, preferences.rotate && landscape() ? 'map' : 'tasks'));
  const fieldNavPreference = useRef(preferences.nav);
  fieldNavPreference.current = preferences.nav;
  const [dayWithoutMap, setDayWithoutMap] = useState<string>();
  const [deferred, setDeferred] = useState(location.view === 'deferred');
  const [sheetStack, setSheetStack] = useState<SheetEntry[]>([]);
  const topEntry = sheetStack.at(-1);
  const sheet = topEntry?.sheet;
  const baseEntry = sheetStack[0];
  const hasStackedOverlay = sheetStack.length > 1;
  const settingsOpen = sheetStack.some(entry => entry.sheet.kind === 'settings');
  const markOpen = sheetStack.some(entry => entry.sheet.kind === 'mark');
  const visibleSheet = useRef(sheet);
  visibleSheet.current = sheet;
  const navigation = useRef<HTMLElement>(null);
  const [navDialogs, setNavDialogs] = useState<string[]>([]);
  const navigationRevision = useRef(0);
  const originNavigationRevision = navigationRevision.current;
  const markCommands = useFieldMarkCommands(client, { teamId, eventId, userId }, !accessLost, settingsOpen || markOpen);
  const [settingsSubpage, setSettingsSubpage] = useState<FieldSettingsSubpage | null>(null);
  const settingsExitGuardRef = useRef<SettingsExitGuard | null>(null);
  useEffect(() => {
    if (!settingsOpen) setSettingsSubpage(null);
  }, [settingsOpen]);
  const guardSettingsExit = useCallback((continueExit: () => void, kind: SettingsExitKind): boolean => {
    const guard = settingsExitGuardRef.current;
    if (guard && !guard(continueExit, kind)) return false;
    continueExit();
    return true;
  }, []);
  const [query, setQuery] = useState('');
  const [purchaseFilter, setPurchaseFilter] = useState<PurchaseStatusFilter | undefined>();
  const [comparisonFilters, setComparisonFilters] = useState<ComparisonFilters>(DEFAULT_COMPARISON_FILTERS);
  const [comparisonShareTarget, setComparisonShareTarget] = useState<null | { customerKey?: string; customerLabel?: string }>(null);
  const { theme: appearanceTheme } = useAppearance();
  const [assignedToMe, setAssignedToMe] = useState(false);
  const [todoIncompleteFirst, setTodoIncompleteFirst] = useState(false);
  const [todoRouteSort, setTodoRouteSort] = useState<FieldTodoRouteSortState>({ mode: 'auto' });
  const [selected, setSelected] = useState<Set<string> | null>(null);
  // Document-capture guard. When a toggle auto-exits multi-select (previous
  // !== null → null), the toolbar disappears and every row shifts up; a
  // trailing tap from a double-click can land on a different card's check /
  // thumbnail / body, a floating "+" button, or an empty map-search booth.
  // The hook mounts a single document-level pointer/click listener that
  // blocks anything within the guard radius, so no per-control wrapping is
  // needed.
  const { armSelectionExit } = useSelectionExitGuard();
  const [openTaskSwipe, setOpenTaskSwipe] = useState<{ groupId: string; direction: FieldSide; list: string }>();
  const [showCombinedDemand, setShowCombinedDemand] = useState(false);
  const [mapSearch, setMapSearch] = useState(false);
  const [mapQuery, setMapQuery] = useState('');
  const [routeDraftState, setRouteDraft] = useState<FieldRouteDraft>();
  const [routeVisitState, setRouteVisit] = useState<RouteVisit>();
  const [loadingRoute, setLoadingRoute] = useState<FieldSavedRoute>();
  const [routeSearchTarget, setRouteSearchTarget] = useState<HTMLDivElement | null>(null);
  const [routeFooterTarget, setRouteFooterTarget] = useState<HTMLDivElement | null>(null);
  const [routeArrowStyle, setRouteArrowStyle, applyRemoteRouteArrowStyle] = useFieldRouteArrowStyle(userId, client);
  const [routeStyleOpen, setRouteStyleOpen] = useState(false);
  const [routeStyleNotice, setRouteStyleNotice] = useState<string>();
  const [editingOriginalVisibility, setEditingOriginalVisibility] = useState<'shared' | 'private'>('shared');
  const [routeError, setRouteError] = useState('');
  const editingRoute = Boolean(routeDraftState);
  const [mapFocus, setMapFocus] = useState<{ revision: number; readableRevision: number; readableMapId: string }>({
    revision: 0,
    readableRevision: 0,
    readableMapId: '',
  });
  const [mapResetRevision, setMapResetRevision] = useState(0);
  const [mapChromeHidden, setMapChromeHidden] = useState(false);
  const [eventMenuOpen, setEventMenuOpen] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [reminderRoom, setReminderRoom] = useState<string>();
  const [requestedMessage, setRequestedMessage] = useState<{ roomId: string; id: string; sequence: string }>();
  const [chatRoomControlsTarget, setChatRoomControlsTarget] = useState<HTMLDivElement | null>(null);
  const [chatRoomMembersTarget, setChatRoomMembersTarget] = useState<HTMLDivElement | null>(null);
  const [reminderTask, setReminderTask] = useState<{ id: string }>();
  const [sharedTask, setSharedTask] = useState<{ id: string; label: string; referenceKind?: 'booth'; eventDay?: string | null }>();
  const [sharedDraft, setSharedDraft] = useState<FieldChatSharedDraft>();
  const [failedPhotos, setFailedPhotos] = useState<{ photo: PendingPhoto; reason: string }[]>([]);
  const photoRequests = useRef(new Map<string, AbortController>());
  const [activeBooth, setActiveBooth] = useState<{ mapId: string; code: string; aliases?: readonly string[] }>();
  const [lastTaskMark, setLastTaskMark] = useState<{ eventId: string; mapId: string; code: string; at: number }>();
  const [focusedTodoBooth, setFocusedTodoBooth] = useState<FieldChatBooth>();
  const [focusedComparisonBooth, setFocusedComparisonBooth] = useState<FieldChatBooth>();
  const [boothMentions, setBoothMentions] = useState<Map<string, { eventId: string; taskId: string | null; body: string; eventDay?: string | null }>>(() => new Map());
  const [discoveredChatBooths, setDiscoveredChatBooths] = useState<{ key: string; entries: readonly FieldChatBoothCatalogEntry[] }>();
  const chatBoothSearchCache = useRef(new Map<string, readonly FieldChatBoothCatalogEntry[]>());
  const root = useRef<HTMLDivElement>(null);
  const imagePreload = useFieldImagePreload({ client, teamId, eventId, userId }, !accessLost);
  const viewportBounds = useFieldViewport(!accessLost, root);
  const commentImages = useFieldCommentImages(client, { teamId, eventId, userId }, !accessLost);
  const commentImageFailure = commentImages.find(item => item.failure);
  const [chatImageFailure, setChatImageFailure] = useState<FieldChatImageFailure | null>(null);
  const [dismissedImageFailure, setDismissedImageFailure] = useState<string>();
  const imageFailureId = commentImageFailure?.id ?? chatImageFailure?.operationId ?? failedPhotos[0]?.photo.id;
  useEffect(() => { if (!imageFailureId) setDismissedImageFailure(undefined); }, [imageFailureId]);
  // The visual viewport can stay shortened for a frame after leaving a purchase input.
  const keyboardField = viewportBounds?.keyboardVisible ? document.activeElement : null;
  const chatKeyboardVisible = tab === 'chat' && !sheet && Boolean(keyboardField?.closest('.live-field-chat-panel'));
  const mapKeyboardVisible = tab === 'map' && !sheet && mapSearch && Boolean(keyboardField?.hasAttribute('data-field-map-query'));
  const baseMapDetailOpen = tab === 'map' && isDetailSheet(baseEntry?.sheet);
  const [mapSheetLevel, setMapSheetLevel] = useState<MapSheetLevel>('middle');
  const [mapSubpanelOpen, setMapSubpanelOpen] = useState(false);
  const mapSheetControl = useRef<((level: MapSheetLevel, onSettled?: () => void) => void) | null>(null);
  const isFreeMapSheet = preferences.map.sheetDragMode === 'free';
  // Host-owned free parking height so a remounted drawer reopens where it was released,
  // paired with the clamped active cover height reported for map camera anchoring.
  const mapSheetParkedHeight = useRef<number | undefined>(undefined);
  const mapSheetCoverHeight = useRef<number | undefined>(undefined);
  // Free mode has no low stop; a stale 'low' (e.g. switched mid-session) reads as 'middle'.
  const effectiveMapSheetLevel: MapSheetLevel = isFreeMapSheet && mapSheetLevel === 'low' ? 'middle' : mapSheetLevel;
  const compactMapDetail = baseMapDetailOpen && !isFreeMapSheet && mapSheetLevel === 'low';
  const mapAvailable = baseMapDetailOpen && !hasStackedOverlay && effectiveMapSheetLevel !== 'high' && !mapSubpanelOpen;
  const mapControlsHidden = tab === 'map' && mapChromeHidden && (!sheet || baseMapDetailOpen);
  const expandMapSheet = (onSettled?: () => void) => mapSheetControl.current?.('high', onSettled);
  useLayoutEffect(() => {
    if (baseMapDetailOpen) return;
    setMapSheetLevel('middle');
    mapSheetParkedHeight.current = undefined;
    mapSheetCoverHeight.current = undefined;
  }, [baseMapDetailOpen]);
  useLayoutEffect(() => {
    if (isFreeMapSheet) setMapSheetLevel(level => level === 'low' ? 'middle' : level);
    else {
      mapSheetParkedHeight.current = undefined;
      mapSheetCoverHeight.current = undefined;
    }
  }, [isFreeMapSheet]);
  const [chromeHidden, setChromeHidden] = useState(false);
  const chromeScroll = useRef<FieldChromeScroll>({ top: 0, distance: 0 });
  const previousSheetKind = useRef<string | undefined>(undefined);
  useEffect(() => {
    const scope = { client, teamId, eventId, userId };
    if (accessLost) void clearFieldMediaCache(scope);
    return () => releaseFieldMediaCache(scope);
  }, [client, teamId, eventId, userId, accessLost]);
  const mainViewport = useRef<HTMLElement>(null);
  useFieldListPull(mainViewport, !sheet && !accessLost && (tab === 'tasks' || tab === 'differences') ? tab : undefined);
  const todoFocusTarget = useRef<HTMLDivElement>(null);
  const comparisonFocusTarget = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const main = mainViewport.current;
    if (tab === 'chat' && main) main.scrollTop = 0;
    chromeScroll.current = { top: main?.scrollTop ?? 0, distance: 0 };
    setChromeHidden(false);
  }, [tab, deferred, editingRoute]);
  useLayoutEffect(() => {
    const previous = previousSheetKind.current;
    previousSheetKind.current = sheet?.kind;
    // Closing a task-tab sheet must leave the topbar and bottom nav awake so
    // the next tap lands on a visible target instead of the hidden pre-open state.
    if (previous && !sheet && tab === 'tasks') {
      chromeScroll.current = { top: mainViewport.current?.scrollTop ?? 0, distance: 0 };
      setChromeHidden(false);
    }
  }, [sheet?.kind, tab]);
  const settlementOpen = sheetStack.some(entry => entry.sheet.kind === 'settle');
  useEffect(() => { if (!settlementOpen) setSettleBusy(false); }, [settlementOpen]);
  useLayoutEffect(() => {
    setMapChromeHidden(false);
    setEventMenuOpen(false);
  }, [tab, mapId]);
  const camera = useRef<HTMLInputElement>(null);
  const photoTask = useRef<string>(undefined);
  const write = useRef<AbortController>(undefined);
  const batchWriting = useRef(false);
  const retry = useRef<{ key: string; id: string }>(undefined);
  const mounted = useRef(true);
  const openedLink = useRef<string>(undefined);
  const scrolledReminder = useRef<string>(undefined);
  const rows = data?.rows ?? emptyTasks;
  const tasksById = useMemo(() => new Map(rows.map(row => [row.taskId, row])), [rows]);
  const boothsById = useMemo(() => new Map(groupFieldBoothTodos(rows).map(group => [group.id, group])), [rows]);
  const states = useMemo(() => new Map((data?.snapshot.tasks ?? emptyStates).map(state => [state.taskId, state])), [data?.snapshot]);
  const refreshDeferralsRef = useRef<() => void>(() => {});
  const pollerRef = useRef<FieldSyncWatermarkPoller | null>(null);
  const readsStopRef = useRef<() => void>(() => {});
  const syncTargetsRef = useRef<{
    refresh: () => Promise<void>;
    refreshTaskNotifications: () => Promise<void> | undefined;
    refreshFieldMarks: () => Promise<void> | undefined;
    refreshMapMarks?: () => Promise<void>;
    refreshCloudRoutes?: () => Promise<void>;
    refreshDeferrals?: () => void;
  }>({
    refresh: () => Promise.resolve(),
    refreshTaskNotifications: () => undefined,
    refreshFieldMarks: () => undefined,
  });
  const handleAccessLost = useCallback(() => {
    pollerRef.current?.stop();
    readsStopRef.current();
    write.current?.abort();
    setData(undefined);
    setSheetStack([]);
    setWriteError('');
    setEventMenuOpen(false);
    setMapSearch(false);
    setMapQuery('');
    setSelected(null);
    setLoadingRoute(undefined);
    setRouteVisit(undefined);
    setRouteDraft(undefined);
    setRouteStyleOpen(false);
    setRouteStyleNotice(undefined);
    setAccessLost(true);
  }, []);
  const boothQueue = useBoothPurchaseQueue(client, {
    projectRef: cloudConfig.status === 'configured' ? cloudConfig.projectRef : 'local', teamId, eventId, userId,
  }, Boolean(data) && !accessLost, preferences.purchaseSyncSeconds, () => {
    pollerRef.current?.recordLocalMutation();
    refreshDeferralsRef.current();
    return refresh();
  }, states, data?.snapshot.revision);
  const displayedStates = useMemo(() => displayBoothCompletions(states, boothsById, boothQueue.completions),
    [states, boothsById, boothQueue.completions]);
  const canWrite = Boolean(data?.snapshot.canWrite && !data.snapshot.finalized && online && !readError);
  const taskNotifications = useFieldTaskNotifications(client, teamId, eventId, userId, Boolean(data) && !accessLost, {
    polling: false,
    onAccessLost: handleAccessLost,
  });
  const taskDetailOpen = sheetStack.some(entry => isDetailSheet(entry.sheet) || entry.sheet.kind === 'booth-tools');
  const mapsById = useMemo(() => new Map(maps.map(map => [map.id, map])), [maps]);
  const orderedMaps = useMemo(() => orderFieldEventMaps(maps), [maps]);
  const activeMap = mapsById.get(mapId);
  const selectedDay = dayWithoutMap ?? activeMap?.event_day ?? activity?.eventDay ?? null;
  const chatDay = activeMap || activity?.eventDay !== undefined ? selectedDay : undefined;
  const fieldMarks = useFieldMarks(client, { teamId, eventId, userId, eventDay: selectedDay }, !accessLost && chatDay !== undefined, {
    polling: false,
    onAccessLost: handleAccessLost,
  });
  const markNotice = fieldMarks.queue[0];
  const markHalls = useMemo(() => orderFieldEventMaps(maps).flatMap(map => map.hall
    ? [{ id: map.hall.id, mapId: map.id, name: map.hall.name, venueName: map.hall.venue?.name, eventDay: map.event_day ?? null }] : []), [maps]);
  const rowsByBooth = useMemo(() => {
    const groups = new Map<string, CloudDemandTask[]>();
    for (const row of rows) {
      if (row.eventMapId !== mapId || row.boothIsMapped === false) continue;
      const group = groups.get(row.boothCode);
      if (group) group.push(row);
      else groups.set(row.boothCode, [row]);
    }
    return groups;
  }, [rows, mapId]);
  const boothUnits = useMemo(() => new Map(activity?.map.units.map(unit => [unit.id, unit])), [activity?.map]);
  const boothUnitsByCode = useMemo(() => new Map(activity?.map.units.map(unit => [unit.code, unit])), [activity?.map]);
  const joinedBooths = useMemo(() => fieldJoinedBooths(activity?.map, rows), [activity?.map, rows]);
  const chatCatalogScope = `${userId}:${teamId}:${eventId}`;
  const mapsVersionKey = useMemo(
    () => maps.map(map => `${map.id}:${map.template_version_id ?? ''}`).join(','),
    [maps],
  );
  const chatSearchGenerationKey = `${chatCatalogScope}:${mapsVersionKey}`;
  useEffect(() => {
    chatBoothSearchCache.current.clear();
    setDiscoveredChatBooths(undefined);
  }, [chatSearchGenerationKey]);
  const chatBooths = useMemo(() => {
    const byKey = new Map<string, FieldChatBooth>();
    const byGroup = new Map<string, FieldChatBooth>();
    const add = (booth: FieldChatBooth) => byKey.set(fieldChatBoothKey(booth), booth);
    for (const entry of discoveredChatBooths?.key === chatSearchGenerationKey ? discoveredChatBooths.entries : []) {
      const map = mapsById.get(entry.mapId);
      if (!map) continue;
      add({
        code: entry.code, mapId: entry.mapId, boothId: entry.boothId, eventDay: entry.eventDay, hallName: entry.hallName,
        venueName: map.hall?.venue?.name, boothName: entry.name, aliases: entry.aliases, status: 'empty',
      });
    }
    if (activity) {
      const location = { mapId: activity.map.id, eventDay: activity.eventDay ?? null, hallName: activity.hallName,
        venueName: activity.venueName, status: 'empty' as const };
      const joinedHalves = new Set([...joinedBooths.values()].flatMap(joined => joined.halves.map(half => half.id)));
      for (const unit of activity.map.units) {
        if (!joinedHalves.has(unit.id)) add({ ...location, code: unit.code, boothId: unit.id });
      }
      for (const joined of joinedBooths.values()) add({ ...location, code: joined.code, boothId: joined.id, aliases: joined.halves.map(half => half.code) });
    }
    for (const group of boothsById.values()) {
      const { task: row } = group;
      const map = mapsById.get(row.eventMapId);
      const booth: FieldChatBooth = {
        code: row.boothCode, mapId: row.boothIsMapped === false || !row.eventMapId ? null : row.eventMapId,
        boothId: row.boothIsMapped === false || !row.eventMapId ? undefined : row.eventBoothId,
        eventDay: row.eventDay ?? map?.event_day ?? null, hallName: row.hallName, venueName: row.venueName,
        boothName: row.boothName ?? undefined, groupId: group.id, aliases: row.joinedBoothCodes,
        status: chatBoothStatus(group, displayedStates),
      };
      const existing = byKey.get(fieldChatBoothKey(booth));
      if (existing?.aliases?.length && !booth.aliases?.length) booth.aliases = existing.aliases;
      if (existing?.boothName && !booth.boothName) booth.boothName = existing.boothName;
      if (booth.mapId) for (const alias of booth.aliases ?? []) {
        const key = fieldChatBoothKey({ ...booth, code: alias });
        if (byKey.get(key)?.status === 'empty') byKey.delete(key);
      }
      add(booth);
      byGroup.set(group.id, booth);
    }
    return { entries: [...byKey.values()], byKey, byGroup };
  }, [discoveredChatBooths, chatSearchGenerationKey, mapsById, activity, joinedBooths, boothsById, displayedStates]);

  const searchRemoteChatBooths = useCallback(async (rawQuery: string, signal: AbortSignal): Promise<readonly FieldChatBooth[]> => {
    const normalized = normalizeFieldChatBoothCode(rawQuery).trim();
    if (!normalized || !online || accessLost || !maps.length) return [];
    // If this event only has the currently loaded map, local units already cover every booth.
    if (activity && maps.length === 1 && maps[0].id === activity.map.id) return [];
    const cacheKey = `${chatSearchGenerationKey}:${normalized.toLowerCase()}`;
    let entries = chatBoothSearchCache.current.get(cacheKey);
    if (!entries) {
      entries = await withFieldRequestDeadline(signal, active =>
        searchFieldChatBooths(client, { teamId, eventId, userId }, normalized, active, 40));
      if (signal.aborted) return [];
      if (chatBoothSearchCache.current.size >= 64) {
        const oldest = chatBoothSearchCache.current.keys().next().value;
        if (oldest !== undefined) chatBoothSearchCache.current.delete(oldest);
      }
      chatBoothSearchCache.current.set(cacheKey, entries);
      if (entries.length) {
        const incoming = entries;
        setDiscoveredChatBooths(previous => {
          const merged = new Map<string, FieldChatBoothCatalogEntry>();
          for (const item of previous?.key === chatSearchGenerationKey ? previous.entries : []) {
            merged.set(`${item.mapId}:${item.code}`, item);
          }
          for (const item of incoming) merged.set(`${item.mapId}:${item.code}`, item);
          // Bound retained cross-hall discoveries to avoid unbounded growth.
          const bounded = merged.size > 400 ? [...merged.values()].slice(-400) : [...merged.values()];
          return { key: chatSearchGenerationKey, entries: bounded };
        });
      }
    }
    return entries.flatMap(entry => {
      const map = mapsById.get(entry.mapId);
      if (!map) return [];
      return [{
        code: entry.code,
        mapId: entry.mapId,
        boothId: entry.boothId,
        eventDay: entry.eventDay,
        hallName: entry.hallName,
        venueName: map.hall?.venue?.name,
        boothName: entry.name,
        aliases: entry.aliases,
        status: 'empty' as const,
      }];
    });
  }, [accessLost, activity, chatSearchGenerationKey, client, eventId, maps, mapsById, online, teamId, userId]);
  const temporaryBoothMetaIndex = useMemo(
    () => buildFieldBoothExistingMetaIndex(rows, chatBooths.entries, mapId),
    [rows, chatBooths.entries, mapId],
  );
  const temporaryTaskBackedBoothIds = useMemo(() => {
    const ids = new Set<string>();
    for (const row of rows) {
      if (row.eventMapId === mapId && row.boothIsMapped !== false && row.eventBoothId) {
        ids.add(row.eventBoothId);
      }
    }
    return ids;
  }, [rows, mapId]);
  const temporaryCustomerStats = useMemo(() => {
    const counts = new Map<string, number>();
    const names: string[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const clean = normalizeCustomerName(row.customerName);
      const key = customerNameKey(clean);
      if (!key) continue;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (!seen.has(key)) {
        seen.add(key);
        names.push(clean);
      }
    }
    return { names, counts };
  }, [rows]);
  const getTemporaryBoothProducts = useCallback((targetBoothId: string): readonly BoothExistingProduct[] => {
    if (!targetBoothId) return [];
    const joined = Array.from(joinedBooths.values()).find(entry => entry.id === targetBoothId);
    const matched = rows.filter(row => {
      if (joined) {
        return row.eventBoothId === joined.id
          || (row.joinedBoothIds != null && joined.halves.every(half => row.joinedBoothIds!.includes(half.id)));
      }
      return !row.joinedBoothIds && row.eventBoothId === targetBoothId;
    });
    return mergeBoothExistingProducts({ rows: matched });
  }, [rows, joinedBooths]);

  const mapMarksEnabled = tab === 'map' && Boolean(activity) && !dayWithoutMap && !accessLost;
  const mapMarks = useFieldBoothMarks(client, { teamId, eventId, userId, mapId }, mapMarksEnabled, {
    polling: false,
    onAccessLost: handleAccessLost,
  });
  useEffect(() => {
    if (mapMarksEnabled && fieldMarks.queue.some(mark => mark.mapId === mapId && mark.boothId)) void mapMarks.refresh();
  }, [fieldMarks.queue, mapId, mapMarks.refresh, mapMarksEnabled]);
  const mapActiveBoothCodes = useMemo(() => {
    const codes = new Set<string>();
    for (const mark of mapMarks.marks) {
      if (!mark.boothId) continue;
      const unit = boothUnits.get(mark.boothId);
      if (unit) codes.add(unit.code);
    }
    if (lastTaskMark?.eventId === eventId && lastTaskMark.mapId === mapId) {
      codes.add(lastTaskMark.code);
    }
    return codes;
  }, [mapMarks.marks, boothUnits, lastTaskMark, eventId, mapId]);
  const mapScope = useRef(tab);
  mapScope.current = tab;
  const mentionedBooths = useMemo(() => {
    const index = createFieldChatBoothIndex(chatBooths.entries);
    const keys = new Set<string>();
    for (const mention of boothMentions.values()) {
      if (mention.eventId !== eventId) continue;
      const group = mention.taskId && tasksById.get(mention.taskId);
      const attached = group && chatBooths.byGroup.get(fieldBoothTodoKey(group));
      if (attached) keys.add(fieldChatBoothKey(attached));
      for (const part of splitFieldChatBoothText(mention.body, index, { eventDay: mention.eventDay })) {
        if (part.kind === 'booth') keys.add(fieldChatBoothKey(part.booth));
      }
    }
    return keys;
  }, [boothMentions, chatBooths, eventId, tasksById]);
  const baseDetailSheet = isDetailSheet(baseEntry?.sheet) ? baseEntry.sheet : undefined;
  const requestedMapSection = baseDetailSheet?.showDeferral ? 'deferral'
    : baseDetailSheet?.kind === 'task' ? baseDetailSheet.focusCommentId ?? (baseDetailSheet.showCommentFailure ? 'comment-failure' : undefined)
    : baseDetailSheet?.focusComments ? 'comments' : undefined;
  useLayoutEffect(() => {
    if (baseMapDetailOpen && requestedMapSection) mapSheetControl.current?.('high');
  }, [baseMapDetailOpen, baseEntry?.id, requestedMapSection]);
  const venues = useMemo(() => [...new Map(maps.flatMap(map => map.hall?.venue ? [[map.hall.venue.id, map.hall.venue] as const] : [])).values()], [maps]);
  const [members, setMembers] = useState<{ id: string; name: string }[]>([]);
  const [assignmentMembers, setAssignmentMembers] = useState<{ id: string; name: string }[]>([]);
  const assignment = sheetStack.find(entry => entry.sheet.kind === 'booth-tools' && entry.sheet.view === 'assign')?.sheet;
  const assignmentGroup = assignment?.kind === 'booth-tools' ? boothsById.get(assignment.groupId) : undefined;
  const assignmentDay = assignmentGroup ? assignmentGroup.task.eventDay ?? null : undefined;
  const enqueueReminder = useCallback((value: Reminder) => setReminders(queue => queue.some(item => item.id === value.id) ? queue : [...queue, value]), []);
  const reminder = useCallback((message: FieldDeferralReminder) => enqueueReminder({ id: message.taskId + ':' + message.dueAt,
    body: message.body, tab: 'deferred', taskId: message.taskId }), [enqueueReminder]);
  const deferrals = useFieldDeferrals(client, { teamId, eventId, userId }, {
    enabled: !accessLost,
    remindersEnabled: !accessLost && preferences.deferral.enabled,
    polling: false,
    onReminder: reminder,
    onAccessLost: handleAccessLost,
  });
  refreshDeferralsRef.current = deferrals.refresh;
  const personalDeferrals = useMemo(() => (deferrals.snapshot?.rows ?? []).filter(row => row.recipientId === userId || row.notifyMe), [deferrals.snapshot, userId]);
  const deferralRows = useMemo(() => fieldBoothDeferralIndex(personalDeferrals, rows), [personalDeferrals, rows]);
  const allDeferrals = useMemo(() => fieldBoothDeferralIndex(deferrals.snapshot?.rows ?? [], rows), [deferrals.snapshot, rows]);
  const deferralOutcomes = useMemo(() => fieldBoothDeferralIndex(deferrals.snapshot?.outcomes ?? [], rows), [deferrals.snapshot, rows]);
  const inDeferred = deferred && preferences.deferral.enabled && tab === 'tasks';
  const reminderOnly = useMemo(() => {
    if (!data || !inDeferred) return [];
    const taskIds = new Set(rows.map(row => row.taskId));
    const visibleReminders = new Set(rows.map(item => deferralRows.get(item.taskId)?.taskId));
    return personalDeferrals.filter(row => !taskIds.has(row.taskId) && !visibleReminders.has(row.taskId));
  }, [data, inDeferred, rows, personalDeferrals, deferralRows]);
  const deferredSummary = useMemo(() => {
    if (!preferences.deferral.enabled) return { count: 0, dueCount: 0 };
    const boothDue = new Map<string, boolean>();
    for (const row of rows) {
      const late = deferralRows.get(row.taskId);
      if (!late) continue;
      const key = fieldBoothTodoKey(row);
      const due = Date.parse(late.dueAt) <= deferrals.now;
      boothDue.set(key, Boolean(boothDue.get(key)) || due);
    }
    const taskIds = new Set(rows.map(row => row.taskId));
    const visibleReminders = new Set(rows.map(item => deferralRows.get(item.taskId)?.taskId));
    for (const item of personalDeferrals) {
      if (taskIds.has(item.taskId) || visibleReminders.has(item.taskId)) continue;
      const due = Date.parse(item.dueAt) <= deferrals.now;
      boothDue.set(`reminder:${item.taskId}`, due);
    }
    let dueCount = 0;
    for (const due of boothDue.values()) if (due) dueCount++;
    return { count: boothDue.size, dueCount };
  }, [preferences.deferral.enabled, rows, deferralRows, personalDeferrals, deferrals.now]);
  const focusedReminder = reminderTask?.id ?? (location.view === 'deferred' ? location.taskId : undefined);
  const taskPreferences = inDeferred ? preferences.deferred : preferences.normal;

  const reads = useMemo(() => createFieldRefresh(async signal => {
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const [demandResult, fieldResult] = await withFieldRequestDeadline(signal, deadline => Promise.allSettled([
          loadCloudDemandTasks(client, teamId, eventId, deadline),
          loadFieldOperations(client, teamId, eventId, deadline, userId),
        ]));
        if (signal.aborted) return;
        if (fieldResult.status === 'rejected') throw fieldResult.reason;
        if (demandResult.status === 'rejected') throw demandResult.reason;
        const currentRows = demandResult.value;
        const snapshot = fieldResult.value;
        const currentStates = new Map(snapshot.tasks.map(state => [state.taskId, state]));
        // Import and purchase can commit between these reads. Only present a pair
        // after the demand rows and the snapshot agree on the visible task state.
        if (currentRows.length !== currentStates.size || !currentRows.every(row => {
          const state = currentStates.get(row.taskId);
          return state && (!row.taskVersion || row.taskVersion === state.version)
            && row.executionStatus === state.executionStatus && row.resultStatus === state.resultStatus;
        })) continue;
        setData(previous => previous && BigInt(previous.snapshot.revision) > BigInt(snapshot.revision) ? previous : { rows: currentRows, snapshot });
        setReadError('');
        setAccessLost(false);
        return;
      }
      pollerRef.current?.invalidate();
      setReadError('共享待办正在更新，请稍候或重试。');
    } catch (cause) {
      if (signal.aborted) return;
      if (cause instanceof FieldReadAccessError || isAccessLostError(cause)) {
        handleAccessLost();
      } else {
        pollerRef.current?.invalidate();
      }
      setReadError(cause instanceof Error ? cause.message : '共享任务暂时无法读取。');
    }
  }), [client, teamId, eventId, userId, handleAccessLost]);
  const { refresh } = reads;
  readsStopRef.current = reads.stop;
  const refreshAfterMutation = useCallback(() => {
    pollerRef.current?.recordLocalMutation();
    return refresh();
  }, [refresh]);
  const handleTemporaryBusyChange = useCallback((active: boolean) => {
    batchWriting.current = active;
    setBatchBusy(active);
  }, []);

  const saveTemporaryOrderItem = useCallback(async (
    command: Extract<FieldOperation, { type: 'add' }>,
    opId: string,
    signal: AbortSignal,
  ): Promise<{ revision: string }> => {
    if (!navigator.onLine) throw new Error('当前处于离线状态，无法添加到共享待办。');
    const receipt = await withFieldRequestDeadline(signal, deadline =>
      executeFieldOperation(client, teamId, eventId, opId, command, { expectedUserId: userId, signal: deadline }));
    return { revision: receipt.revision };
  }, [client, teamId, eventId, userId]);

  const finishTemporaryOrderBatch = useCallback(({ count, metadataWarning }: { count: number; metadataWarning?: string }) => {
    if (visibleSheet.current?.kind === 'add') popSheet(visibleSheet.current);
    setWriteError('');
    setNotice({
      body: metadataWarning ?? (count > 1 ? `已批量加入 ${count} 项到共享待办` : '已加入共享待办'),
    });
    void refreshAfterMutation();
  }, [refreshAfterMutation]);

  const productEdits = useBoothProductEdits(client, {
    projectRef: cloudConfig.status === 'configured' ? cloudConfig.projectRef : 'local', teamId, eventId, userId,
  }, !accessLost, refreshAfterMutation);
  const [syncedPurchases, setSyncedPurchases] = useState(() => new Map<string, { receiptId: string; version: string }>());
  const purchaseQueue = useFieldPurchaseQueue(client, {
    projectRef: cloudConfig.status === 'configured' ? cloudConfig.projectRef : 'local', teamId, eventId, userId,
  }, !accessLost, preferences.purchaseSyncSeconds, {
    onConfirmed(attempt, receipt) {
      pollerRef.current?.recordLocalMutation();
      refreshDeferralsRef.current();
      const { taskId, quantity } = attempt.command;
      const version = receipt.taskVersion;
      if (version) setSyncedPurchases(previous => new Map(previous).set(taskId, { receiptId: attempt.id, version }));
      setNotice({ body: '购买记录已同步', signingTask: quantity > 0 && preferences.deferral.enabled ? taskId : undefined });
      void refresh();
    },
    onRejected() { void refreshAfterMutation(); },
  });
  const canSavePurchase = (state?: FieldTaskState) => Boolean(data?.snapshot.canWrite && !data.snapshot.finalized && state && !state.settlementFrozen);

  useEffect(() => {
    mounted.current = true;
    setAccessLost(false);
    return () => {
      mounted.current = false;
      write.current?.abort();
    };
  }, [client, teamId, eventId, userId]);

  useEffect(() => {
    const updateOnline = () => setOnline(navigator.onLine);
    window.addEventListener('online', updateOnline);
    window.addEventListener('offline', updateOnline);
    return () => {
      window.removeEventListener('online', updateOnline);
      window.removeEventListener('offline', updateOnline);
    };
  }, []);

  useEffect(() => {
    if (accessLost) {
      pollerRef.current?.stop();
      pollerRef.current = null;
      reads.stop();
      return;
    }
    void refresh();
    let debounce: ReturnType<typeof setTimeout> | undefined;
    const poller = createFieldSyncWatermarkPoller({
      client,
      teamId,
      eventId,
      expectedUserId: userId,
      enabled: true,
      baseIntervalMs: 7_000,
      canPoll: () => !document.hidden && navigator.onLine && !write.current && !batchWriting.current,
      onSync: async diff => {
        const targets = syncTargetsRef.current;
        const tasks: Promise<unknown>[] = [];
        if (diff.fieldDataChanged) {
          tasks.push(Promise.resolve(targets.refresh()));
          tasks.push(Promise.resolve(targets.refreshTaskNotifications()));
        }
        if (diff.marksChanged) {
          tasks.push(Promise.resolve(targets.refreshFieldMarks()));
          if (targets.refreshMapMarks) tasks.push(Promise.resolve(targets.refreshMapMarks()));
        }
        if (diff.routesChanged && targets.refreshCloudRoutes) {
          tasks.push(Promise.resolve(targets.refreshCloudRoutes()));
        }
        if (diff.deferralsChanged && targets.refreshDeferrals) {
          tasks.push(Promise.resolve(targets.refreshDeferrals()));
        }
        await Promise.allSettled(tasks);
      },
      onAccessLost: handleAccessLost,
    });
    pollerRef.current = poller;
    poller.start();
    const refreshSoon = () => {
      poller.invalidate();
      clearTimeout(debounce);
      debounce = setTimeout(() => void refresh(), 120);
    };
    const unsubscribe = subscribeFieldOperations(client, eventId, refreshSoon);
    const unsubscribeComments = subscribeFieldTaskCommentSaves({ teamId, eventId, userId }, comment => {
      if (comment.mentionUserIds.length) refreshSoon();
    });
    function wake() {
      if (navigator.onLine && !document.hidden) {
        poller.invalidate();
        void refresh();
      }
    }
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      poller.stop();
      if (pollerRef.current === poller) pollerRef.current = null;
      reads.stop();
      clearTimeout(debounce);
      unsubscribe();
      unsubscribeComments();
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [accessLost, client, teamId, eventId, userId, reads, refresh, handleAccessLost]);

  useEffect(() => {
    setMembers([]);
    if (accessLost || chatDay === undefined) return;
    const request = new AbortController();
    void loadEventDayRoster(client, userId, teamId, eventId, chatDay, request.signal).then(roster => {
      if (!request.signal.aborted) setMembers(roster.map(member => ({ id: member.userId, name: member.displayName })));
    }).catch(() => { if (!request.signal.aborted) setMembers([]); });
    return () => request.abort();
  }, [accessLost, client, userId, teamId, eventId, chatDay, taskDetailOpen]);

  useEffect(() => {
    setAssignmentMembers([]);
    if (accessLost || assignmentDay === undefined) return;
    const request = new AbortController();
    void loadEventDayRoster(client, userId, teamId, eventId, assignmentDay, request.signal).then(roster => {
      if (!request.signal.aborted) setAssignmentMembers(roster.map(member => ({ id: member.userId, name: member.displayName })));
    }).catch(() => { if (!request.signal.aborted) setAssignmentMembers([]); });
    return () => request.abort();
  }, [accessLost, client, userId, teamId, eventId, assignmentDay]);

  useEffect(() => {
    if (!preferences.rotate) return;
    let previous = landscape();
    const orientation = screen.orientation;
    const media = window.matchMedia('(orientation: landscape)');
    function rotated() {
      const next = landscape();
      if (previous === next) return;
      previous = next;
      if (routeVisitState || loadingRoute || document.querySelector('dialog.field-image-viewer[open], [data-field-sheet-subpanel]')) return;
      const target: FieldTab = next ? 'map' : 'tasks';
      // Rotation never opens a tab the member hid from the bottom navigation.
      if (!fieldNavPreference.current.some(row => row.tab === target && row.visible)) return;
      setChromeHidden(false);
      setDeferred(false);
      setTab(target);
    }
    orientation?.addEventListener('change', rotated);
    window.addEventListener('orientationchange', rotated);
    media.addEventListener('change', rotated);
    return () => {
      orientation?.removeEventListener('change', rotated);
      window.removeEventListener('orientationchange', rotated);
      media.removeEventListener('change', rotated);
    };
  }, [preferences.rotate, routeVisitState, loadingRoute]);

  useEffect(() => {
    setDayWithoutMap(undefined);
    setReminderRoom(undefined);
    setReminderTask(undefined);
    setChromeHidden(false);
    if (location.view === 'chat') { setTab('chat'); setDeferred(false); }
    if (location.view === 'deferred') { setTab('tasks'); setDeferred(true); }
  }, [mapId, location.view, location.taskId, location.chatRoomId]);

  // When the member hides the tab now on screen, move to the first tab still shown.
  // Links and reminders may still open a hidden tab; only a settings change triggers this.
  const visibleNavKey = preferences.nav.filter(row => row.visible).map(row => row.tab).join(',');
  const previousVisibleNavKey = useRef(visibleNavKey);
  useEffect(() => {
    if (previousVisibleNavKey.current === visibleNavKey) return;
    previousVisibleNavKey.current = visibleNavKey;
    const shown = fieldNavPreference.current;
    if (shown.some(row => row.tab === tab && row.visible)) return;
    const next = resolveVisibleFieldTab(shown, tab);
    if (next === tab) return;
    setChromeHidden(false);
    setMapChromeHidden(false);
    setEventMenuOpen(false);
    if (next !== 'tasks') setDeferred(false);
    setTab(next);
  }, [visibleNavKey, tab]);

  useEffect(() => {
    if (!inDeferred || !focusedReminder) { scrolledReminder.current = undefined; return; }
    if (scrolledReminder.current === focusedReminder) return;
    const member = tasksById.get(focusedReminder);
    if (member && deferralRows.has(member.taskId)) {
      scrolledReminder.current = focusedReminder;
      openSheet({ kind: 'booth', groupId: fieldBoothTodoKey(member), code: member.boothCode, showDeferral: true });
      return;
    }
    if (!reminderOnly.some(row => row.taskId === focusedReminder)) return;
    const target = mainViewport.current?.querySelector(`[data-field-reminder="${CSS.escape(focusedReminder)}"]`);
    if (!target) return;
    target.scrollIntoView({ block: 'nearest' });
    // Subsequent reminder refreshes must not pull the reader back while scrolling.
    scrolledReminder.current = focusedReminder;
  }, [inDeferred, focusedReminder, reminderOnly, deferralRows, tasksById]);

  useEffect(() => {
    const id = location.taskId;
    const link = id && id + ':' + (location.taskReferenceKind ?? 'task');
    const row = id && tasksById.get(id);
    if (!id || !link || !row || location.view === 'deferred' || openedLink.current === link) return;
    openedLink.current = link;
    openSheet(location.taskReferenceKind === 'booth'
      ? { kind: 'booth', code: row.boothCode, groupId: fieldBoothTodoKey(row) } : { kind: 'task', id, intent: 'detail' });
  }, [location.taskId, location.taskReferenceKind, location.view, tasksById]);

  function closeMapSearch() {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused.hasAttribute('data-field-map-query')) focused.blur();
    setMapSearch(false);
    setMapQuery('');
    setOpenTaskSwipe(undefined);
    endSelection();
  }

  function toggleMapChrome() {
    if (mapSearch) closeMapSearch();
    setEventMenuOpen(false);
    setMapChromeHidden(previous => !previous);
  }

  function focusMapBooth(id: string, code: string, aliases?: readonly string[], restoreZoom = false, readable = false) {
    setActiveBooth({ mapId: id, code, aliases });
    setMapFocus(previous => {
      const nextRevision = previous.revision + 1;
      return {
        revision: nextRevision,
        readableRevision: readable ? nextRevision : 0,
        readableMapId: readable ? id : '',
      };
    });
    if (restoreZoom) setMapResetRevision(previous => previous + 1);
  }

  function chooseTab(next: FieldTab) {
    if (next === 'tasks' && routeVisitState?.mode === 'practice') {
      setRouteVisit(undefined);
      setActiveBooth(undefined);
    }
    setChromeHidden(false);
    setMapChromeHidden(false);
    setEventMenuOpen(false);
    setTab(next);
    setDeferred(false);
    setSelected(null);
    setFocusedTodoBooth(undefined);
    setFocusedComparisonBooth(undefined);
    closeMapSearch();
    mainViewport.current?.scrollTo({ top: 0 });
  }

  function selectFieldMap(id: string) {
    if (write.current || batchWriting.current || !mapsById.has(id)) return;
    setLoadingRoute(undefined);
    if (routeVisitState?.route.mapId !== id) setRouteVisit(undefined);
    if (routeDraftState && routeDraftState.mapId !== id) setRouteDraft(undefined);
    setDayWithoutMap(undefined);
    setActiveBooth(undefined);
    setFocusedTodoBooth(undefined);
    setFocusedComparisonBooth(undefined);
    closeMapSearch();
    if (id !== mapId) onMapChange(id);
  }

  function selectNextFieldMap() {
    if (write.current || batchWriting.current || !orderedMaps.length) return;
    const currentIndex = dayWithoutMap ? -1 : orderedMaps.findIndex(map => map.id === mapId);
    const next = orderedMaps[(currentIndex + 1) % orderedMaps.length];
    chooseTab('map');
    selectFieldMap(next.id);
  }

  function showDeferred(toggle = false) {
    if (!preferences.deferral.enabled || routeDraftState) return;
    scrolledReminder.current = undefined;
    setChromeHidden(false);
    setTab('tasks');
    setDeferred(value => toggle && tab === 'tasks' ? !value : true);
    setSelected(null);
    setFocusedTodoBooth(undefined);
    closeMapSearch();
    setNotice(undefined);
    mainViewport.current?.scrollTo({ top: 0 });
  }

  function openSheet(value: Sheet, target?: HTMLElement | SVGElement) {
    if (write.current || batchWriting.current) return;
    if (tab === 'map' && mapSearch && isDetailSheet(value)) closeMapSearch();
    const focused = document.activeElement;
    const opener = target ?? (focused instanceof HTMLElement || focused instanceof SVGElement ? focused : null);
    const entry: SheetEntry = { id: operationId(), sheet: value, opener };
    setWriteError('');
    setSheetStack(stack => {
      const top = stack.at(-1);
      if (!top) return [entry];
      if (tab === 'map' && stack.length === 1 && isDetailSheet(top.sheet) && isDetailSheet(value)) {
        // Navigation buttons unmount with the old stop. Keep its external opener for the new one.
        const keepMounted = !routeOwnsDetail(top.sheet) && !routeOwnsDetail(value);
        return [{ ...(keepMounted ? top : entry), sheet: value, opener: opener?.closest('.field-sheet') ? top.opener : opener }];
      }
      const openingProductImages = top.sheet.kind === 'booth-tools' && top.sheet.view === 'edit'
        && value.kind === 'booth-tools' && value.view === 'product-images';
      if (top.sheet.kind === value.kind && !openingProductImages) {
        return [...stack.slice(0, -1), { ...top, sheet: value }];
      }
      return [...stack, entry];
    });
  }

  function updateTopSheet(previous: Sheet, value: Sheet) {
    setSheetStack(stack => {
      const top = stack.at(-1);
      return top?.sheet === previous ? [...stack.slice(0, -1), { ...top, sheet: value }] : stack;
    });
  }

  function popSheet(expected = sheet) {
    setSheetStack(stack => stack.at(-1)?.sheet === expected ? stack.slice(0, -1) : stack);
  }

  function closeSheet(expected = sheet) {
    if (write.current || batchWriting.current || visibleSheet.current !== expected) return false;
    popSheet(expected);
    setWriteError('');
    return true;
  }

  function clearSheets() {
    setSheetStack([]);
    setWriteError('');
  }

  // Successful edits skip intermediate tool drawers. Removal also dismisses the deleted detail.
  function finishBoothEdit(expected: Sheet, removed = false) {
    setSheetStack(stack => {
      if (stack.at(-1)?.sheet !== expected) return stack;
      let end = stack.length;
      while (end && ['location', 'booth-tools'].includes(stack[end - 1].sheet.kind)) end--;
      if (removed && end && isDetailSheet(stack[end - 1].sheet)) end--;
      return stack.slice(0, end);
    });
  }

  function trackTaskMark(taskId: string) {
    const row = tasksById.get(taskId);
    if (row && row.eventMapId && row.boothIsMapped !== false) {
      setLastTaskMark({ eventId, mapId: row.eventMapId, code: row.boothCode, at: Date.now() });
    }
  }

  async function save(command: FieldOperation, close = false, preparingEditor = false, draft?: PurchaseDraft) {
    if (write.current) return false;
    if ('taskId' in command && purchaseQueue.tasks.get(command.taskId)?.pending) {
      setWriteError('这项任务已有一笔购买记录正在同步，请先查看原记录。');
      return false;
    }
    const synced = 'taskId' in command ? syncedPurchases.get(command.taskId) : undefined;
    if ('taskId' in command && synced && BigInt(command.version) < BigInt(synced.version)) {
      setWriteError('购买记录已同步，正在读取最新结果。');
      void refresh();
      return false;
    }
    const key = JSON.stringify(command);
    const id = retry.current?.key === key ? retry.current.id : operationId();
    if (command.type === 'record' && canSavePurchase(states.get(command.taskId))) {
      if (purchaseQueue.tasks.get(command.taskId)?.rejected) {
        setWriteError('请先核对这项任务上次未同步的购买记录。');
        return false;
      }
      try {
        purchaseQueue.journal.queue(command, draft, id);
        pollerRef.current?.recordLocalMutation();
        trackTaskMark(command.taskId);
        retry.current = undefined;
        if (close) popSheet(sheet);
        setWriteError('');
        setNotice(undefined);
        return true;
      } catch (cause) {
        if (!(cause instanceof FieldPurchaseStorageError) || !navigator.onLine) {
          setWriteError(cause instanceof Error ? cause.message : '本机购买记录暂时无法保存。');
          return false;
        }
        // Keep the existing online path available if local storage is blocked.
      }
    }
    if (!navigator.onLine) return false;
    retry.current = { key, id };
    const request = new AbortController();
    write.current = request;
    setBusy(true);
    if (preparingEditor) setPreparingMark(true);
    setWriteError('');
    try {
      const receipt = await withFieldRequestDeadline(request.signal, signal =>
        executeFieldOperation(client, teamId, eventId, id, command, { expectedUserId: userId, signal }));
      if (request.signal.aborted || !mounted.current) return false;
      retry.current = undefined;
      const version = receipt.taskVersion;
      if (command.type === 'mark' || command.type === 'record') trackTaskMark(command.taskId);
      if (command.type === 'record' && version) {
        setSyncedPurchases(previous => new Map(previous).set(command.taskId, { receiptId: id, version }));
      }
      if (draft) {
        try { purchaseQueue.journal.discardDraft(draft); }
        catch { /* The cloud write was confirmed even if local storage is unavailable. */ }
      }
      if (close) popSheet(sheet);
      if (preparingEditor && command.type === 'mark') {
        if (sheet?.kind === 'task' && sheet.id === command.taskId) updateTopSheet(sheet, { ...sheet, confirmedVersion: receipt.taskVersion });
      }
      setNotice({ body: command.type === 'assign' ? '指派已保存' : command.type === 'add' ? '已加入共享待办'
        : command.type === 'finalize' ? '结算已确认' : command.type === 'mark' ? '任务标记已同步'
          : '购买记录已同步',
        signingTask: command.type === 'record' && command.quantity > 0 && preferences.deferral.enabled ? command.taskId : undefined });
      await refreshAfterMutation();
      return true;
    } catch (cause) {
      if (!request.signal.aborted && mounted.current) {
        setWriteError(cause instanceof Error ? cause.message : '暂时无法保存，请重试。');
        void refresh();
      }
      return false;
    } finally {
      if (write.current === request) write.current = undefined;
      if (mounted.current) {
        setBusy(false);
        if (preparingEditor) setPreparingMark(false);
      }
    }
  }

  function beginPhoto(id: string, options?: { directSwipe?: boolean }): boolean {
    if (!canWrite) { setWriteError('当前账号或网络状态无法上传照片。'); return true; }
    photoTask.current = id;
    const triggered = triggerCameraInput(camera.current, {
      directSwipe: options?.directSwipe,
      userActivation: typeof navigator !== 'undefined'
        ? (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation
        : undefined,
    });
    if (!triggered) photoTask.current = undefined;
    return triggered;
  }

  useEffect(() => {
    const requests = photoRequests.current;
    if (accessLost) {
      for (const request of requests.values()) request.abort();
      requests.clear();
    }
    return () => {
      for (const request of requests.values()) request.abort();
      requests.clear();
    };
  }, [client, teamId, eventId, userId, accessLost]);

  async function uploadPhoto(photo: PendingPhoto) {
    if (photoRequests.current.has(photo.id)) return;
    const request = new AbortController();
    photoRequests.current.set(photo.id, request);
    setFailedPhotos(previous => previous.filter(item => item.photo.id !== photo.id));
    try {
      await saveFieldPhoto(client, { teamId, eventId, userId, taskId: photo.taskId }, photo.file, photo.id, request.signal);
      if (request.signal.aborted || !mounted.current) return;
      pollerRef.current?.recordLocalMutation();
      setPhotoRevision(previous => previous + 1);
    } catch (cause) {
      if (!request.signal.aborted && mounted.current) {
        const reason = cause instanceof Error ? cause.message : '照片暂时无法上传。';
        setFailedPhotos(previous => [...previous, { photo, reason }]);
      }
    } finally { photoRequests.current.delete(photo.id); }
  }

  function choosePhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    const id = photoTask.current;
    event.target.value = '';
    photoTask.current = undefined;
    if (id && file) void uploadPhoto({ file, taskId: id, id: operationId() });
  }

  function changeSelection(ids: readonly string[]) {
    setShowCombinedDemand(false);
    setSelected(previous => {
      const next = toggleFieldSelection(previous, ids);
      // Dropping the last selected row auto-exits multi-select; the toolbar
      // vanishes and the list jumps up. Arm the guard so the trailing tap of
      // the double-click that just landed can't fire on the newly-positioned
      // row's single-tap action.
      if (previous !== null && next === null) armSelectionExit();
      return next;
    });
  }

  function endSelection() {
    setShowCombinedDemand(false);
    setSelected(null);
  }

  function deferralPanel(row: CloudDemandTask, detail = false) {
    if (!preferences.deferral.enabled || !deferrals.snapshot) return undefined;
    const groupId = fieldBoothTodoKey(row);
    const group = boothsById.get(groupId);
    const membersOfBooth = group?.rows ?? [row];
    const actions = boothDeferralActions(groupId, group?.rows ?? [], states, boothQueue, purchaseQueue.tasks);
    const settings = preferences.deferral;
    const existing = allDeferrals.get(row.taskId);
    const eventDay = row.eventDay ?? maps.find(map => map.id === row.eventMapId)?.event_day;
    const dailyHours = eventDayHours?.find(hours => hours.date === eventDay);
    const times = eventDayTimes(dailyHours);
    const { startsAt, endsAt } = times ?? deferrals.snapshot;
    const draftScope = JSON.stringify([teamId, eventId, userId, fieldBoothTodoKey(row)]);
    return <FieldDeferral key={`${draftScope}:${eventDay ?? ''}`} draftScope={draftScope} eventDay={eventDay} compact={!detail}
      startsAt={startsAt} endsAt={endsAt} useActivityDayWindow={Boolean(times)}
      defaultTime={settings.defaultTime} step={settings.timeStep} leadMinutes={settings.leadMinutes}
      messageTemplate={settings.reminderTemplate.trim() || DEFAULT_FIELD_REMINDER} existing={existing}
      outcome={detail ? deferralOutcomes.get(row.taskId) : undefined}
      alreadyCompleted={actions.alreadyCompleted}
      members={members} venues={venues} showNote={detail}
      disabled={!deferrals.snapshot.canWrite || Boolean(existing && !existing.canEdit) || !online}
      onSave={async input => {
        actions.checkSave();
        const saved = await deferrals.saveBooth(row, input);
        pollerRef.current?.recordLocalMutation();
        return saved;
      }}
      onResolve={detail && existing?.canEdit ? async (resolution, revision) => {
        const taskVersions = resolution === 'signed' ? await actions.completionVersions(() => readLocalBoothDraft(group)) : undefined;
        if (resolution === 'signed' && group) await productEdits.flush(group);
        await deferrals.resolveBooth(row, resolution, revision, taskVersions);
        pollerRef.current?.recordLocalMutation();
        if (resolution === 'signed') await refresh();
        const taskIds = resolvedReminderTaskIds(resolution, membersOfBooth, existing.taskId ?? row.taskId);
        setReminders(queue => queue.filter(item => item.tab !== 'deferred' || !item.taskId || !taskIds.has(item.taskId)));
        setNotice({ body: resolution === 'signed' ? '已完成摊位并结案滞后' : '已取消返摊提醒，任务留在待办' });
      } : undefined} />;
  }

  function openMapBooth(booth: FieldChatBooth, target: HTMLElement | SVGElement) {
    if (write.current || batchWriting.current) return;
    if (booth.mapId) {
      setDayWithoutMap(undefined);
      focusMapBooth(booth.mapId, booth.code, booth.aliases);
      if (booth.mapId !== mapId) onMapChange(booth.mapId);
    }
    openSheet({ kind: 'booth', code: booth.code, chatBooth: booth }, target);
  }

  function mapBoothEntry(code: string) {
    return chatBooths.byKey.get(fieldChatBoothKey({ code, mapId, eventDay: selectedDay,
      hallName: activity?.hallName ?? '', status: 'empty' }));
  }

  function openMapCell(code: string, target: SVGElement) {
    if (routeVisit) {
      const liveOpts = routeLiveOptions(routeVisit.mode);
      const index = routeVisit.route.stops.findIndex((stop, stopIndex) =>
        routeBoothCode(stop) === code
          && (routeVisit.mode !== 'live' || !isLiveRouteStopSkipped(stop, stopIndex, liveOpts)));
      if (index >= 0) showRouteStop({ ...routeVisit, index }, target);
      return;
    }
    if (routeDraft) {
      if (cloudRoutes.saving) return;
      const stop = resolveRouteBooth(code);
      if (stop) {
        focusMapBooth(stop.mapId, stop.boothCode);
        openSheet({ ...routeBoothSheet(stop), routePick: stop }, target);
      }
      return;
    }
    const booth = mapBoothEntry(code);
    if (booth) openMapBooth(booth, target);
  }

  function resolveBoothReference(id: string) {
    const row = tasksById.get(id);
    return row ? chatBooths.byGroup.get(fieldBoothTodoKey(row)) : undefined;
  }

  function rememberBoothMentions(messages: readonly FieldChatMessage[], eventDay?: string | null) {
    const incoming = messages.filter(message => message.authorId !== userId &&
      (message.body || (message.referenceKind === 'booth' && message.taskId)));
    if (!incoming.length) return;
    setBoothMentions(previous => {
      const next = new Map([...previous].filter(([, mention]) => mention.eventId === eventId));
      for (const message of incoming) next.set(message.id, { eventId, eventDay, body: message.body,
        taskId: message.referenceKind === 'booth' ? message.taskId : null });
      return new Map([...next].slice(-250));
    });
  }

  function openChatBooth(booth: FieldChatBooth, gesture: FieldGesture, target?: HTMLElement) {
    if (write.current || batchWriting.current) return;
    const entry = chatBooths.byKey.get(fieldChatBoothKey(booth))
      ?? (booth.mapId && mapsById.has(booth.mapId) ? booth : undefined);
    if (!entry) return;
    if (gesture === 'hold') {
      openSheet({ kind: 'booth', code: entry.code, chatBooth: entry }, target);
      return;
    }
    const mapped = entry.mapId && (mapsById.has(entry.mapId) || entry.mapId === activity?.map.id) ? entry.mapId : undefined;
    if (gesture === 'double') {
      if (!mapped) { setNotice({ body: `摊位 ${entry.code} 暂无可用的地图位置。` }); return; }
      clearSheets();
      chooseTab('map');
      setNotice(undefined);
      setDayWithoutMap(undefined);
      focusMapBooth(mapped, entry.code, entry.aliases, tab !== 'map');
      if (mapped !== mapId) onMapChange(mapped);
      return;
    }
    clearSheets();
    chooseTab('tasks');
    setNotice(undefined);
    const targetMapId = mapped ?? maps.find(map => (map.event_day ?? null) === entry.eventDay)?.id;
    setDayWithoutMap(targetMapId ? undefined : entry.eventDay ?? undefined);
    if (targetMapId && targetMapId !== mapId) onMapChange(targetMapId);
    setFocusedTodoBooth(entry);
  }

  function openTask(id: string, focusCommentId?: string, referenceKind?: 'booth') {
    if (write.current) return;
    const row = tasksById.get(id);
    if (!row) { setNotice({ body: '暂时找不到这项任务，请刷新共享清单。' }); return; }
    const targetMap = maps.find(map => map.id === row.eventMapId) ?? maps.find(map => map.event_day === row.eventDay);
    if (targetMap) {
      setDayWithoutMap(undefined);
      if (targetMap.id !== mapId) onMapChange(targetMap.id);
    } else if (row.eventDay) setDayWithoutMap(row.eventDay);
    openSheet(referenceKind === 'booth' ? { kind: 'booth', code: row.boothCode, groupId: fieldBoothTodoKey(row) }
      : { kind: 'task', id, intent: 'detail', focusCommentId });
  }

  function share(row: CloudDemandTask, referenceKind?: 'booth') {
    if (write.current || batchWriting.current) return;
    clearSheets();
    if (referenceKind) {
      const booth = resolveBoothReference(row.taskId);
      const mark = booth?.mapId && booth.boothId ? mapMarkTarget(booth.mapId, booth.boothId, booth.code) : undefined;
      if (mark) { startMarkDraft(mark); return; }
      const targetMap = maps.find(map => map.id === row.eventMapId) ?? maps.find(map => map.event_day === row.eventDay);
      if (targetMap) {
        setDayWithoutMap(undefined);
        if (targetMap.id !== mapId) onMapChange(targetMap.id);
      } else if (row.eventDay) setDayWithoutMap(row.eventDay);
      setSharedTask({ id: row.taskId, label: [row.boothCode, row.boothName].filter(Boolean).join(' · '),
        referenceKind, eventDay: row.eventDay ?? targetMap?.event_day ?? chatDay });
    } else {
      setSharedTask({ id: row.taskId, label: row.boothCode + ' · ' + row.itemName });
    }
    chooseTab('chat');
  }

  const dayIndex = selectedDay ? eventDays?.indexOf(selectedDay) ?? -1 : -1;
  const dayName = dayIndex >= 0 ? `第${dayIndex + 1}天` : undefined;
  const dayHoursLabel = displayDayHours(eventDayHours?.find(hours => hours.date === selectedDay));
  const dayMaps = useMemo(() => selectedDay ? maps.filter(map => map.event_day === selectedDay) : maps, [selectedDay, maps]);
  const dayMarkHalls = useMemo(() => markHalls.filter(hall => hall.eventDay === selectedDay), [markHalls, selectedDay]);
  const markHallOptions = useMemo(() => [...new Map(dayMarkHalls.map(hall => [hall.id, hall])).values()], [dayMarkHalls]);
  const markBoothOptions = useMemo(() => {
    if (!markOpen) return [];
    const hallByMap = new Map(dayMarkHalls.map(hall => [hall.mapId, hall]));
    return chatBooths.entries.flatMap(booth => {
      const hall = booth.mapId && hallByMap.get(booth.mapId);
      return hall && booth.boothId ? [{ id: booth.boothId, code: booth.code, hallId: hall.id, mapId: hall.mapId,
        hasTasks: Boolean(booth.groupId), name: booth.boothName, aliases: booth.aliases }] : [];
    });
  }, [chatBooths.entries, dayMarkHalls, markOpen]);
  const selectableDays = eventDays?.filter(day => maps.some(map => map.event_day === day)
    || rows.some(row => row.eventDay === day)) ?? [];
  const dayMapIds = useMemo(() => new Set(dayMaps.map(map => map.id)), [dayMaps]);
  const dayRows = useMemo(() => rows.filter(row => {
    if (selectedDay) return row.eventDay === selectedDay || (row.eventDay == null && (dayMapIds.has(row.eventMapId) || row.eventMapId === mapId));
    if (activeMap || activity?.eventDay === null) return row.eventDay == null;
    return row.eventMapId === mapId;
  }), [rows, selectedDay, dayMapIds, mapId, activeMap, activity?.eventDay]);
  const projectRef = cloudConfig.status === 'configured' ? cloudConfig.projectRef : 'local';
  const cloudRoutesEnabled = !accessLost && isAccountId(userId) && mapsLoaded;
  const localRouteLibrary = useFieldRouteLibrary({ teamId, eventId, userId, eventDay: selectedDay }, dayMaps);
  const activeCloudRouteId = routeVisitState?.mode === 'live'
    ? routeVisitState.route.id
    : loadingRoute?.id ?? (!routeDraftState?.isNew ? routeDraftState?.id : undefined);
  const handleCloudRouteVanished = useCallback((vanishedId: string) => {
    const liveVanished = (routeVisitState?.mode === 'live' && routeVisitState.route.id === vanishedId)
      || loadingRoute?.id === vanishedId;
    if (liveVanished) {
      setSheetStack(stack => stack.map(entry => {
        if (entry.sheet.kind === 'booth' && entry.sheet.routeVisit === vanishedId) {
          return { ...entry, sheet: { ...entry.sheet, routeVisit: undefined } };
        }
        if (entry.sheet.kind === 'task' && entry.sheet.backToBooth?.routeVisit === vanishedId) {
          return { ...entry, sheet: { ...entry.sheet, backToBooth: { ...entry.sheet.backToBooth, routeVisit: undefined } } };
        }
        return entry;
      }));
      setLoadingRoute(current => current?.id === vanishedId ? undefined : current);
      setRouteVisit(current => current?.mode === 'live' && current.route.id === vanishedId ? undefined : current);
      setRouteStyleOpen(false);
      setRouteStyleNotice(undefined);
      setNotice({ body: '当前路线已被其他成员删除或设为仅自己可见，已退出路线模式。' });
    }
    if (routeDraftState?.id === vanishedId && !routeDraftState.isNew) {
      const detachedId = operationId();
      setRouteDraft(current => current && current.id === vanishedId && !current.isNew
        ? { ...current, id: detachedId, isNew: true, version: undefined, ownerUserId: userId }
        : current);
      setRouteVisit(current => current?.mode === 'practice' && current.route.id === vanishedId
        ? { ...current, route: { ...current.route, id: detachedId, version: undefined } }
        : current);
      setEditingOriginalVisibility('shared');
      setRouteError('原路线已被其他成员删除或设为仅自己可见；当前草稿已保留，点击「保存路线」可另存为新路线。');
      if (!liveVanished) {
        setNotice({ body: '原路线已被其他成员删除或设为仅自己可见，当前编辑内容可另存为新路线。' });
      }
    }
  }, [loadingRoute?.id, routeDraftState?.id, routeDraftState?.isNew, routeVisitState, userId]);
  const handleCloudRouteAccessDenied = useCallback(() => {
    setSheetStack(stack => stack.map(entry => {
      if (entry.sheet.kind === 'booth' && entry.sheet.routeVisit) {
        return { ...entry, sheet: { ...entry.sheet, routeVisit: undefined } };
      }
      if (entry.sheet.kind === 'task' && entry.sheet.backToBooth?.routeVisit) {
        return { ...entry, sheet: { ...entry.sheet, backToBooth: { ...entry.sheet.backToBooth, routeVisit: undefined } } };
      }
      return entry;
    }));
    const hadActiveRoute = Boolean(routeVisitState || loadingRoute || routeDraftState);
    setLoadingRoute(undefined);
    setRouteVisit(undefined);
    setRouteDraft(undefined);
    setRouteStyleOpen(false);
    setRouteStyleNotice(undefined);
    setRouteError('');
    if (hadActiveRoute) {
      setNotice({ body: '当前活动日的路线访问权限已变更，已退出路线模式。' });
    }
  }, [loadingRoute, routeDraftState, routeVisitState]);
  const cloudRoutes = useFieldCloudRoutes(client, {
    teamId,
    eventId,
    userId,
    eventDay: selectedDay,
    projectRef,
    mapIds: mapsLoaded ? dayMapIds : undefined,
    personalDefaultStyle: routeArrowStyle,
    activeRouteId: activeCloudRouteId,
    onRouteVanished: handleCloudRouteVanished,
    onAccessDenied: handleCloudRouteAccessDenied,
    onAccessLost: handleAccessLost,
    onPersonalDefaultStyle: applyRemoteRouteArrowStyle,
    enabled: cloudRoutesEnabled,
    polling: false,
  });
  syncTargetsRef.current = {
    refresh,
    refreshTaskNotifications: taskNotifications.refresh,
    refreshFieldMarks: fieldMarks.refresh,
    refreshMapMarks: mapMarksEnabled ? mapMarks.refresh : undefined,
    refreshCloudRoutes: cloudRoutesEnabled ? cloudRoutes.refresh : undefined,
    refreshDeferrals: !accessLost ? deferrals.refresh : undefined,
  };
  const useCloudRoutes = cloudRoutesEnabled && !cloudRoutes.unavailable;
  const availableRoutes = useMemo(
    () => useCloudRoutes
      ? cloudRoutes.routes.filter(item => dayMapIds.has(item.mapId))
      : localRouteLibrary.routes,
    [useCloudRoutes, cloudRoutes.routes, dayMapIds, localRouteLibrary.routes],
  );
  const canManageRouteVisibility = useCloudRoutes ? cloudRoutes.canManageRouteVisibility : true;
  const canDeleteRoutes = useCloudRoutes ? cloudRoutes.canDeleteRoutes : true;
  const routeDraft = routeDraftState && dayMapIds.has(routeDraftState.mapId) ? routeDraftState : undefined;
  const liveSavedVisitRoute = routeVisitState?.mode === 'live'
    ? availableRoutes.find(item => item.id === routeVisitState.route.id)
    : undefined;
  const effectiveVisitState = useMemo((): RouteVisit | undefined => {
    if (!routeVisitState) return undefined;
    if (routeVisitState.mode === 'practice' && routeDraft && routeDraft.id === routeVisitState.route.id) {
      return { ...routeVisitState, route: routeDraft, index: Math.min(routeVisitState.index, routeDraft.stops.length) };
    }
    if (liveSavedVisitRoute) {
      const currentStop = routeVisitState.route.stops[routeVisitState.index];
      let nextIndex = Math.min(routeVisitState.index, liveSavedVisitRoute.stops.length);
      if (currentStop) {
        const matchedIndex = liveSavedVisitRoute.stops.findIndex(stop => stop.boothId === currentStop.boothId);
        if (matchedIndex >= 0) nextIndex = matchedIndex;
      }
      return { ...routeVisitState, route: liveSavedVisitRoute, index: nextIndex };
    }
    return routeVisitState;
  }, [routeVisitState, routeDraft, liveSavedVisitRoute]);
  const routeVisit = effectiveVisitState && effectiveVisitState.route.mapId === mapId && !dayWithoutMap ? effectiveVisitState : undefined;
  const activeVisit = useRef(routeVisit);
  activeVisit.current = routeVisit;
  const routeDisplayed = routeVisit?.route ?? loadingRoute ?? (routeDraft?.mapId === mapId ? routeDraft : undefined);
  const routeStop = routeVisit?.route.stops[routeVisit.index];
  const visitSheet = sheet?.kind === 'booth' ? sheet : sheet?.kind === 'task' ? sheet.backToBooth : undefined;
  function routeOwnsDetail(value?: Sheet) {
    const booth = value?.kind === 'booth' ? value : value?.kind === 'task' ? value.backToBooth : undefined;
    return Boolean(
      routeVisit
        && booth?.routeVisit === routeVisit.route.id
        && routeStop
        && booth?.routeTarget?.boothId === routeStop.boothId,
    );
  }
  const routeOwnsSheet = routeOwnsDetail(sheet);
  useEffect(() => {
    if (!routeVisit || routeVisit.mode !== 'live') return;
    const stopBoothIds = new Set(routeVisit.route.stops.map(stop => stop.boothId));
    const hasDetachedSheet = sheetStack.some(entry => {
      const booth = entry.sheet.kind === 'booth' ? entry.sheet : entry.sheet.kind === 'task' ? entry.sheet.backToBooth : undefined;
      return booth?.routeVisit === routeVisit.route.id && Boolean(booth.routeTarget && !stopBoothIds.has(booth.routeTarget.boothId));
    });
    if (!hasDetachedSheet) return;
    setSheetStack(stack => stack.map(entry => {
      if (entry.sheet.kind === 'booth' && entry.sheet.routeVisit === routeVisit.route.id
        && entry.sheet.routeTarget && !stopBoothIds.has(entry.sheet.routeTarget.boothId)) {
        return { ...entry, sheet: { ...entry.sheet, routeVisit: undefined } };
      }
      if (entry.sheet.kind === 'task' && entry.sheet.backToBooth?.routeVisit === routeVisit.route.id
        && entry.sheet.backToBooth.routeTarget && !stopBoothIds.has(entry.sheet.backToBooth.routeTarget.boothId)) {
        return { ...entry, sheet: { ...entry.sheet, backToBooth: { ...entry.sheet.backToBooth, routeVisit: undefined } } };
      }
      return entry;
    }));
    setNotice({ body: '当前摊位已从共享路线移除，当前摊位详情已保留。' });
  }, [routeVisit, sheetStack]);
  const routeGroups = useMemo(() => {
    const byMap = new Map<string, FieldBoothTodo[]>();
    const byStop = new Map<string, FieldBoothTodo>();
    for (const group of boothsById.values()) {
      const row = group.task;
      if (!row.eventMapId || row.boothIsMapped === false) continue;
      const groups = byMap.get(row.eventMapId) ?? [];
      groups.push(group);
      byMap.set(row.eventMapId, groups);
      byStop.set(`${row.eventMapId}/${row.eventBoothId}`, group);
    }
    return { byMap, byStop };
  }, [boothsById]);
  const routeUnitsById = useMemo(() => new Map([...boothUnits.values(), ...joinedBooths.values()].map(unit => [unit.id, unit])),
    [boothUnits, joinedBooths]);

  function routeGroup(stop: FieldRouteStop) {
    return routeGroups.byStop.get(`${stop.mapId}/${stop.boothId}`);
  }

  function routeBoothCode(stop: FieldRouteStop) {
    if (activity?.map.id === stop.mapId) return routeUnitsById.get(stop.boothId)?.code;
    return routeGroup(stop)?.task.boothCode ?? stop.boothCode;
  }

  function completeRouteTask(row: CloudDemandTask) {
    const state = displayedStates.get(row.taskId);
    const synced = syncedPurchases.get(row.taskId);
    const waitingForReceipt = synced && state && BigInt(state.version) < BigInt(synced.version);
    return (state?.executionStatus ?? row.executionStatus) === 'done' ||
      Boolean(purchaseQueue.tasks.get(row.taskId)?.pending || waitingForReceipt || (boothQueue.entries.has(fieldBoothTodoKey(row)) && !boothQueue.entries.get(fieldBoothTodoKey(row))?.rejected));
  }

  function routeSeed(id: string): FieldRouteStop[] {
    return (routeGroups.byMap.get(id) ?? []).filter(group => group.rows.some(row => !completeRouteTask(row) && !deferralRows.has(row.taskId)))
      .sort((a, b) => a.task.boothCode.localeCompare(b.task.boothCode, 'ja', { numeric: true }))
      .slice(0, 500)
      .map(({ task: row }) => ({ mapId: id, boothId: row.eventBoothId, boothCode: row.boothCode, visited: false }));
  }

  function resolveRouteBooth(value: string, id = routeDraft?.mapId): FieldRouteStop | undefined {
    const code = normalizeFieldChatBoothCode(value);
    if (!id || !code) return;
    const group = (routeGroups.byMap.get(id) ?? []).find(({ task: row }) =>
      [row.boothCode, ...(row.joinedBoothCodes ?? [])].some(item => normalizeFieldChatBoothCode(item) === code));
    if (group) return { mapId: id, boothId: group.task.eventBoothId, boothCode: group.task.boothCode, visited: false };
    if (activity?.map.id !== id) return;
    const unit = [...boothUnitsByCode.values()].find(item => normalizeFieldChatBoothCode(item.code) === code);
    return unit && { mapId: id, boothId: unit.id, boothCode: unit.code, visited: false };
  }

  function editRoute(existing?: FieldSavedRoute) {
    const id = existing?.mapId ?? (dayMapIds.has(mapId) ? mapId : dayMaps[0]?.id);
    if (!id || write.current || batchWriting.current || cloudRoutes.saving) return;
    setLoadingRoute(undefined);
    setRouteVisit(undefined);
    setRouteStyleOpen(false);
    setRouteStyleNotice(undefined);
    setRouteError('');
    clearSheets();
    chooseTab('tasks');
    selectFieldMap(id);
    if (existing) {
      const latest = availableRoutes.find(item => item.id === existing.id) ?? existing;
      const visibility = latest.visibility ?? 'shared';
      setEditingOriginalVisibility(visibility);
      setRouteDraft({
        ...latest,
        isNew: false,
        visibility,
        usePersonalStyle: Boolean(latest.usePersonalStyle),
        style: resolveFieldRouteIntrinsicStyle(latest, routeArrowStyle),
        stops: latest.stops.map(stop => ({ ...stop })),
      });
    } else {
      setEditingOriginalVisibility('shared');
      const created = useCloudRoutes
        ? cloudRoutes.createDraft(id, routeSeed(id))
        : {
            ...localRouteLibrary.createDraft(id, routeSeed(id)),
            isNew: true,
            visibility: 'shared' as const,
            usePersonalStyle: false,
            style: parseFieldRouteArrowStyle(routeArrowStyle),
          };
      setRouteDraft(created);
    }
  }

  function duplicateRoute(source: FieldSavedRoute) {
    const id = source.mapId;
    if (!dayMapIds.has(id) || write.current || batchWriting.current || cloudRoutes.saving) return;
    const desiredVisibility: 'shared' | 'private' = canManageRouteVisibility
      ? (source.visibility ?? 'shared')
      : 'shared';
    const duplicated = useCloudRoutes
      ? cloudRoutes.duplicateDraft(source, desiredVisibility)
      : duplicateFieldRouteDraft(
          source,
          availableRoutes.map(item => item.name),
          routeArrowStyle,
          desiredVisibility,
        );
    setLoadingRoute(undefined);
    setRouteVisit(undefined);
    setRouteStyleOpen(false);
    setRouteStyleNotice(undefined);
    setRouteError('');
    clearSheets();
    chooseTab('tasks');
    selectFieldMap(id);
    setEditingOriginalVisibility(duplicated.visibility ?? 'shared');
    setRouteDraft(duplicated);
    setNotice({ body: `已生成副本草稿「${duplicated.name}」，点击保存即可创建新路线。` });
  }

  function changeRouteHall(id: string) {
    if (!routeDraft || id === routeDraft.mapId || !dayMapIds.has(id) || cloudRoutes.saving) return;
    setRouteError('');
    setRouteVisit(undefined);
    selectFieldMap(id);
    setRouteDraft({ ...routeDraft, mapId: id, stops: routeSeed(id) });
  }

  function updateRouteDraft(update: (current: FieldRouteDraft) => FieldRouteDraft) {
    if (cloudRoutes.saving) return;
    setRouteError('');
    setRouteDraft(current => current ? update(current) : current);
  }

  function addRouteStop(stop: FieldRouteStop) {
    if (routeDraft && routeDraft.stops.length >= 500) {
      setRouteError('单条路线最多支持 500 个摊位。');
      return;
    }
    updateRouteDraft(current => current.mapId !== stop.mapId || current.stops.some(item => item.boothId === stop.boothId) || current.stops.length >= 500
      ? current : { ...current, stops: [...current.stops, stop] });
  }

  async function saveRouteDraft() {
    if (!routeDraft || cloudRoutes.saving) return;
    if (!routeDraft.name.trim()) { setRouteError('请输入路线名。'); return; }
    if (!routeDraft.stops.length) { setRouteError('至少追加一个摊位再保存。'); return; }
    if (routeDraft.stops.length > 500) {
      setRouteError(`单条路线最多支持 500 个摊位，请先移除 ${routeDraft.stops.length - 500} 个摊位后再保存。`);
      return;
    }
    const desiredVisibility: 'shared' | 'private' = routeDraft.visibility ?? 'shared';
    if (routeDraft.isNew && !canManageRouteVisibility && desiredVisibility !== 'shared') {
      setRouteDraft(current => current ? { ...current, visibility: 'shared' } : current);
      setRouteError('团队管理员已关闭私人路线权限，已切回「他人可见（共编）」；确认公开后请再次点击保存。');
      return;
    }
    if (!routeDraft.isNew && !canManageRouteVisibility && desiredVisibility !== editingOriginalVisibility) {
      setRouteDraft(current => current ? { ...current, visibility: editingOriginalVisibility } : current);
      setRouteError('团队管理员已锁定路线可见性，已恢复原可见范围；请确认后重新保存。');
      return;
    }
    const normalizedDraft: FieldRouteDraft = {
      ...routeDraft,
      name: routeDraft.name.trim(),
      visibility: desiredVisibility,
      usePersonalStyle: Boolean(routeDraft.usePersonalStyle),
      style: resolveFieldRouteIntrinsicStyle(routeDraft, routeArrowStyle),
    };
    if (useCloudRoutes) {
      const result = await cloudRoutes.saveRoute(normalizedDraft);
      if (!mounted.current) return;
      if (!result.ok) {
        setRouteError(result.message);
        return;
      }
      pollerRef.current?.recordLocalMutation();
      setRouteDraft(undefined);
      setRouteVisit(undefined);
      setRouteError('');
      setNotice({ body: normalizedDraft.isNew ? '路线已创建并同步' : '路线修改已保存' });
      return;
    }
    if (!localRouteLibrary.save(normalizedDraft)) {
      setRouteError('这条路线暂时无法保存在此设备。');
      return;
    }
    setRouteDraft(undefined);
    setRouteVisit(undefined);
    setRouteError('');
  }

  async function deleteEditingRoute() {
    if (!routeDraft || routeDraft.isNew || !canDeleteRoutes || cloudRoutes.saving) return;
    const deletedName = routeDraft.name.trim() || '未命名路线';
    if (useCloudRoutes) {
      const result = await cloudRoutes.deleteRoute(routeDraft.id, routeDraft.version);
      if (!mounted.current) return;
      if (!result.ok) {
        setRouteError(result.message);
        return;
      }
      pollerRef.current?.recordLocalMutation();
      setRouteDraft(undefined);
      setRouteVisit(undefined);
      setRouteError('');
      setNotice({ body: `已删除路线「${deletedName}」` });
      return;
    }
    if (!localRouteLibrary.remove(routeDraft.id)) {
      setRouteError('这条路线暂时无法在此设备删除。');
      return;
    }
    setRouteDraft(undefined);
    setRouteVisit(undefined);
    setRouteError('');
    setNotice({ body: `已删除路线「${deletedName}」` });
  }

  function routeBoothSheet(stop: FieldRouteStop): BoothSheet {
    const group = routeGroup(stop);
    return { kind: 'booth', code: routeBoothCode(stop) ?? stop.boothCode, groupId: group?.id, routeTarget: stop,
      ...(group ? { chatBooth: chatBooths.byGroup.get(group.id) } : {}) };
  }

  function routeLiveOptions(mode: RouteVisit['mode'], recordedTask?: string): FieldRouteLiveOptions {
    return {
      mode,
      resolveBoothCode: routeBoothCode,
      isStopCompleted: stop => {
        const group = routeGroup(stop);
        return Boolean(
          group
            && group.rows.length > 0
            && group.rows.every(row => row.taskId === recordedTask || completeRouteTask(row)),
        );
      },
    };
  }

  function nextRouteStop(visit: RouteVisit, first: number, recordedTask?: string) {
    return firstLiveRouteIndex(visit.route.stops, first, routeLiveOptions(visit.mode, recordedTask));
  }

  function showRouteStop(visit: RouteVisit, target?: HTMLElement | SVGElement) {
    if (write.current || batchWriting.current) return;
    const stop = visit.route.stops[visit.index];
    setRouteVisit(visit);
    if (!stop) {
      clearSheets();
      return;
    }
    const booth = { ...routeBoothSheet(stop), routeVisit: visit.route.id };
    const code = routeBoothCode(stop);
    if (code) focusMapBooth(stop.mapId, code, booth.chatBooth?.aliases);
    openSheet(booth, target);
  }

  function startRoute(route: FieldSavedRoute, mode: RouteVisit['mode']) {
    if (!dayMapIds.has(route.mapId) || !route.stops.length || write.current || batchWriting.current) return;
    chooseTab('map');
    if (mode === 'live') {
      setTodoRouteSort({ mode: 'auto' });
      setRouteDraft(undefined);
      selectFieldMap(route.mapId);
      if (activity?.map.id !== route.mapId || !data) {
        setRouteVisit(undefined);
        setLoadingRoute(route);
        return;
      }
    }
    const visit = { route, mode, index: 0 };
    showRouteStop({ ...visit, index: nextRouteStop(visit, 0) });
  }

  useEffect(() => {
    if (tab !== 'map' || !loadingRoute || activity?.map.id !== loadingRoute.mapId || !data || busy || batchBusy) return;
    setLoadingRoute(undefined);
    const visit = { route: loadingRoute, mode: 'live' as const, index: 0 };
    showRouteStop({ ...visit, index: nextRouteStop(visit, 0) });
  }, [tab, loadingRoute, activity, data, busy, batchBusy]);

  function stepRoute(direction: -1 | 1) {
    if (!routeVisit || write.current || batchWriting.current) return;
    const index = stepLiveRouteIndex(
      routeVisit.route.stops,
      routeVisit.index,
      direction,
      routeLiveOptions(routeVisit.mode),
    );
    if (index === null) return;
    showRouteStop({ ...routeVisit, index });
  }

  function advanceRecordedVisit(visit: RouteVisit, recordedTask?: string) {
    const base = activeVisit.current;
    if (!base || base.route.id !== visit.route.id || base.mode !== visit.mode) return;
    const expectedStop = visit.route.stops[visit.index];
    const activeStop = base.route.stops[base.index];
    if (expectedStop && (!activeStop || activeStop.mapId !== expectedStop.mapId || activeStop.boothId !== expectedStop.boothId)) return;
    const next = { ...base, index: nextRouteStop(base, base.index + 1, recordedTask) };
    // A late receipt advances the active route without reopening a drawer the user left.
    if (mapScope.current === 'map' && visibleSheet.current === sheet && navigationRevision.current === originNavigationRevision) {
      showRouteStop(next);
    } else setRouteVisit(next);
  }

  async function completeCurrentRouteStop() {
    if (accessLost || !routeVisit || !routeStop || (sheet && !routeOwnsDetail(sheet)) || write.current || batchWriting.current) return;
    if (activity?.map.id !== routeStop.mapId) return;
    if (routeVisit.mode === 'live' && routeBoothCode(routeStop)) {
      const group = routeGroup(routeStop);
      if (group && group.rows.some(row => !completeRouteTask(row))) {
        if (root.current?.querySelector('[data-purchase-input-unsaved]') ||
          group.rows.some(row => purchaseQueue.tasks.has(row.taskId) || states.get(row.taskId)?.provisional)) {
          setWriteError('当前摊位有购买草稿或暂记，请先在详情里核对。');
          return;
        }
        if (!await quickBoothPurchase(group, 'purchased')) return;
      }
    }
    advanceRecordedVisit(routeVisit);
  }

  function stopRoute() {
    if (write.current || batchWriting.current) return;
    clearSheets();
    setLoadingRoute(undefined);
    setRouteVisit(undefined);
    setActiveBooth(undefined);
  }

  async function savePurchaseForRoute(command: PurchaseRecordCommand, draft?: PurchaseDraft) {
    const current = routeVisit && routeVisit.mode === 'live' && routeOwnsSheet && routeStop;
    const group = current ? routeGroup(current) : undefined;
    const belongs = Boolean(group?.rows.some(row => row.taskId === command.taskId));
    if (!await save(command, !belongs, false, draft) || !belongs || !routeVisit || !group) return;
    const remaining = group.rows.some(row => row.taskId !== command.taskId && !completeRouteTask(row));
    if (remaining && visitSheet) {
      if (sheet && visibleSheet.current === sheet) updateTopSheet(sheet, visitSheet);
      return;
    }
    advanceRecordedVisit(routeVisit, command.taskId);
  }

  const routeKeys = useRef({ step: stepRoute, complete: completeCurrentRouteStop });
  routeKeys.current = { step: stepRoute, complete: completeCurrentRouteStop };
  useEffect(() => {
    if (accessLost || !routeVisit || tab !== 'map' || eventMenuOpen || routeStyleOpen || (sheet && !routeOwnsSheet)) return;
    function keyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        document.visibilityState === 'hidden' || document.querySelector('dialog[open], [data-field-sheet-subpanel], [data-field-sheet-stacked]')) return;
      const key = [event.key, event.code];
      if (key.some(value => value === 'AudioVolumeDown' || value === 'VolumeDown')) {
        event.preventDefault();
        void routeKeys.current.complete();
        return;
      }
      if (event.target instanceof Element && event.target.closest(fieldEditableTarget)) return;
      const backward = key.some(value => ['ArrowLeft', 'AudioVolumeUp', 'VolumeUp'].includes(value));
      const forward = key.includes('ArrowRight');
      if (!backward && !forward) return;
      event.preventDefault();
      routeKeys.current.step(backward ? -1 : 1);
    }
    window.addEventListener('keydown', keyDown);
    return () => window.removeEventListener('keydown', keyDown);
  }, [accessLost, routeVisit, tab, eventMenuOpen, routeStyleOpen, sheet, routeOwnsSheet]);

  const canEditRouteStyle = Boolean(tab === 'map' && routeDisplayed && (routeVisit || (routeDraft && routeDraft.mapId === mapId)));
  const isDraftPreviewMode = Boolean(!routeVisit && !loadingRoute && routeDraft && routeDraft.mapId === mapId && routeDisplayed?.id === routeDraft.id);
  const capsuleMode: 'run' | 'draft' = isDraftPreviewMode ? 'draft' : 'run';
  const savedDisplayedRoute = routeDisplayed ? availableRoutes.find(item => item.id === routeDisplayed.id) : undefined;
  const displayedRouteRecord = routeDisplayed && routeDraft?.id === routeDisplayed.id
    ? routeDraft
    : (savedDisplayedRoute ?? routeDisplayed);
  const displayedIntrinsicStyle = useMemo(
    () => displayedRouteRecord ? resolveFieldRouteIntrinsicStyle(displayedRouteRecord, routeArrowStyle) : routeArrowStyle,
    [displayedRouteRecord, routeArrowStyle],
  );
  const displayedUsePersonalStyle = Boolean(displayedRouteRecord?.usePersonalStyle);
  const effectiveRouteArrowStyle = useMemo(
    () => resolveEffectiveFieldRouteStyle(displayedIntrinsicStyle, routeArrowStyle, displayedUsePersonalStyle),
    [displayedIntrinsicStyle, routeArrowStyle, displayedUsePersonalStyle],
  );
  const matchesPersonalDefaultStyle = isFieldRouteArrowStyleEqual(displayedIntrinsicStyle, routeArrowStyle);

  useEffect(() => {
    if (!canEditRouteStyle || eventMenuOpen || mapSearch || mapControlsHidden || (sheet && !baseMapDetailOpen)) {
      setRouteStyleOpen(false);
    }
  }, [canEditRouteStyle, eventMenuOpen, mapSearch, mapControlsHidden, sheet, baseMapDetailOpen]);

  useEffect(() => {
    setRouteStyleOpen(false);
    setRouteStyleNotice(undefined);
  }, [routeDisplayed?.id]);

  function handleRouteStyleOpenChange(nextOpen: boolean) {
    if (nextOpen) {
      setEventMenuOpen(false);
      setChromeHidden(false);
      setMapChromeHidden(false);
    }
    setRouteStyleOpen(nextOpen);
  }

  function patchDraftRouteStyle(patch: Partial<FieldRouteArrowStyle>) {
    updateRouteDraft(current => {
      const baseStyle = resolveFieldRouteIntrinsicStyle(current, routeArrowStyle);
      const nextStyle: FieldRouteArrowStyle = { ...baseStyle };
      for (const [key, val] of Object.entries(patch) as [keyof FieldRouteArrowStyle, FieldRouteArrowStyle[keyof FieldRouteArrowStyle]][]) {
        if ((key === 'startCapColor' || key === 'arrowHeadColor') && val === undefined) {
          delete nextStyle[key];
        } else if (val !== undefined) {
          (nextStyle as Record<string, unknown>)[key] = val;
        }
      }
      return {
        ...current,
        style: parseFieldRouteArrowStyle(nextStyle),
        stylePatch: undefined,
        styleOverride: undefined,
        styleReset: true,
      };
    });
  }

  function loadDraftPersonalDefaultStyle() {
    updateRouteDraft(current => ({
      ...current,
      style: parseFieldRouteArrowStyle(routeArrowStyle),
      stylePatch: undefined,
      styleOverride: undefined,
      styleReset: true,
    }));
  }

  async function toggleActiveRoutePersonalStyle(usePersonalStyle: boolean) {
    if (!routeDisplayed) return;
    if (routeDraft && routeDisplayed.id === routeDraft.id) {
      updateRouteDraft(current => ({ ...current, usePersonalStyle }));
      return;
    }
    setRouteStyleNotice(undefined);
    if (useCloudRoutes) {
      const ok = await cloudRoutes.togglePersonalStyle(routeDisplayed.id, usePersonalStyle);
      if (ok) pollerRef.current?.recordLocalMutation();
      if (mounted.current && !ok) {
        setRouteStyleNotice('个人路线样式开关未能同步，请重试。');
      }
      return;
    }
    if (!localRouteLibrary.setUsePersonalStyle(routeDisplayed.id, usePersonalStyle)) {
      setRouteStyleNotice('此设备暂时无法保存个人路线样式开关。');
    }
  }

  function editActiveDisplayedRoute() {
    if (!routeDisplayed) return;
    if (routeDraft && routeDisplayed.id === routeDraft.id) {
      setRouteVisit(undefined);
      clearSheets();
      setRouteError('');
      chooseTab('tasks');
      return;
    }
    editRoute(savedDisplayedRoute ?? routeDisplayed);
  }

  function openPersonalRouteSettings() {
    setSettingsSubpage('route-style');
    openSheet({ kind: 'settings' });
  }

  const activeRouteLiveOptions = routeVisit ? routeLiveOptions(routeVisit.mode) : undefined;
  const routeLiveIsComplete = Boolean(
    routeVisit?.mode === 'live'
      && activeRouteLiveOptions
      && liveRouteNavigableIndices(routeVisit.route.stops, activeRouteLiveOptions).length === 0,
  );
  useEffect(() => {
    if (!sheet && routeVisit?.mode === 'live' && routeLiveIsComplete && routeVisit.index < routeVisit.route.stops.length) {
      const finishedRoute = routeVisit.route;
      const endIndex = finishedRoute.stops.length;
      setRouteVisit(current => {
        if (!current || current.mode !== 'live' || current.route.id !== finishedRoute.id) return current;
        if (current.route === finishedRoute && current.index === endIndex) return current;
        return { ...current, route: finishedRoute, index: endIndex };
      });
    }
  }, [sheet, routeVisit, routeLiveIsComplete]);

  const routeViewport = routeDisplayed?.mapId === mapId ? (() => {
    const mode: RouteVisit['mode'] = routeVisit?.mode === 'live' ? 'live' : 'practice';
    const projected = projectFieldMapRoute(
      routeDisplayed.stops,
      routeVisit?.index,
      routeLiveOptions(mode),
    );
    return {
      stops: projected.stops,
      currentIndex: projected.currentIndex,
      arrowStyle: effectiveRouteArrowStyle,
    };
  })() : undefined;

  const routeProgress = routeVisit
    ? formatRouteProgress(routeVisit.route.stops, routeVisit.index, routeVisit.mode, activeRouteLiveOptions)
    : undefined;
  const canStepRoutePrev = Boolean(
    routeVisit
      && activeRouteLiveOptions
      && stepLiveRouteIndex(routeVisit.route.stops, routeVisit.index, -1, activeRouteLiveOptions) !== null,
  );
  const canStepRouteNext = Boolean(
    routeVisit
      && activeRouteLiveOptions
      && stepLiveRouteIndex(routeVisit.route.stops, routeVisit.index, 1, activeRouteLiveOptions) !== null,
  );
  const routeNextIndex = routeVisit && activeRouteLiveOptions
    ? nextHighlightRouteStopIndex(routeVisit.route.stops, routeVisit.index, activeRouteLiveOptions)
    : undefined;
  const routeNextStop = routeNextIndex !== undefined ? routeVisit?.route.stops[routeNextIndex] : undefined;
  const routeNavPlacement = resolveFieldRouteNavPlacement({
    hasRouteVisit: Boolean(routeVisit),
    baseMapDetailOpen,
    mapSheetLevel: effectiveMapSheetLevel,
    routeNavLowCorner: preferences.map.routeNavLowCorner,
    routeNavMiddlePlacement: preferences.map.routeNavMiddlePlacement,
  });
  const locateRouteIndex = routeVisit
    ? routeVisit.mode === 'live' && activeRouteLiveOptions
      ? (() => {
          const next = firstLiveRouteIndex(routeVisit.route.stops, routeVisit.index, activeRouteLiveOptions);
          if (next < routeVisit.route.stops.length) return next;
          const first = firstLiveRouteIndex(routeVisit.route.stops, 0, activeRouteLiveOptions);
          return first < routeVisit.route.stops.length ? first : undefined;
        })()
      : routeStop ? routeVisit.index : undefined
    : undefined;
  const locateRouteStop = routeVisit && locateRouteIndex !== undefined ? routeVisit.route.stops[locateRouteIndex] : undefined;
  const locateRouteCode = locateRouteStop ? routeBoothCode(locateRouteStop) : undefined;
  const routeStopAlreadyOpen = Boolean(
    locateRouteStop
      && baseMapDetailOpen
      && baseEntry?.sheet.kind === 'booth'
      && baseEntry.sheet.routeVisit === routeVisit?.route.id
      && baseEntry.sheet.routeTarget?.boothId === locateRouteStop.boothId
      && activeBooth?.mapId === mapId
      && (!locateRouteCode || activeBooth.code === locateRouteCode),
  );
  const routeNavigation = routeVisit && <div className="live-field-route-navigation" role="group" aria-label="切换路线摊位" data-no-swipe>
    <button type="button" className="secondary" disabled={busy || batchBusy || !canStepRoutePrev}
      onClick={() => stepRoute(-1)}><ChevronLeft size={16} aria-hidden="true" />上一摊</button>
    <button type="button" className="secondary" disabled={busy || batchBusy || !canStepRouteNext}
      onClick={() => stepRoute(1)}>下一摊<ChevronRight size={16} aria-hidden="true" /></button>
  </div>;
  const mapGroups = mapSearch ? groupFieldBoothTodos(dayRows.filter(row => row.boothIsMapped !== false && row.eventMapId &&
    (row.eventMapId === mapId || dayMapIds.has(row.eventMapId)))) : [];
  const mapEmptyBooths = mapSearch ? chatBooths.entries.filter(booth => !booth.groupId && booth.mapId &&
    (booth.mapId === mapId || dayMapIds.has(booth.mapId))) : [];
  const previousMapMark = useMemo(() => {
    let result = lastTaskMark?.eventId === eventId ? lastTaskMark : undefined;
    for (const row of rows) {
      const purchase = states.get(row.taskId)?.purchase;
      if (!purchase || purchase.recordedBy !== userId || !row.eventMapId || row.boothIsMapped === false) continue;
      const at = Date.parse(purchase.recordedAt);
      if (Number.isFinite(at) && (!result || at > result.at)) result = { eventId, mapId: row.eventMapId, code: row.boothCode, at };
    }
    const mark = mapMarks.marks.find(entry => entry.userId === userId);
    const unit = mark && boothUnits.get(mark.boothId);
    const at = mark && Date.parse(mark.markedAt);
    if (unit && at && (!result || at > result.at)) result = { eventId, mapId, code: unit.code, at };
    return result;
  }, [lastTaskMark, eventId, rows, states, userId, mapMarks.marks, boothUnits, mapId]);
  const markedByTeammates = useMemo(() => new Set(mapMarks.marks.filter(mark => mark.userId !== userId).map(mark => mark.boothId)), [mapMarks.marks, userId]);
  const searchTerms = useMemo(() => taskSearchTerms(query), [query]);
  const commentSearch = useFieldTaskCommentSearch(client, { teamId, eventId, userId, day: inDeferred ? null : selectedDay },
    searchTerms.join(' '), !accessLost && (tab === 'tasks' || tab === 'differences'));
  const purchaseFilterEmpty = isPurchaseStatusFilterEmpty(purchaseFilter);
  const todoFocus = focusedTodoBooth && (chatBooths.byKey.get(fieldChatBoothKey(focusedTodoBooth)) ?? focusedTodoBooth);
  const todoFocusGroup = todoFocus?.groupId ? boothsById.get(todoFocus.groupId) : undefined;
  const matchingBoothIds = useMemo(() => new Set([...boothsById.values()]
    .filter(group => matchesBoothPurchaseFilter(group, displayedStates, purchaseFilter)).map(group => group.id)),
    [boothsById, displayedStates, purchaseFilter]);
  const shown = fieldTodoCandidates(rows, dayRows, { mapId, dayWithoutMap, inDeferred, searchTerms, assignedToMe, purchaseFilter }).filter(row => {
    const state = states.get(row.taskId);
    if (inDeferred !== deferralRows.has(row.taskId)) return false;
    if (!inDeferred && assignedToMe && !state?.assigneeIds?.includes(userId)) return false;
    return matchingBoothIds.has(fieldBoothTodoKey(row)) &&
      matchesFieldTask(row, state, searchTerms, 'all', commentSearch.matches.get(row.taskId));
  });
  if (!inDeferred && todoFocusGroup) {
    const visibleIds = new Set(shown.map(row => row.taskId));
    for (const row of todoFocusGroup.rows) if (!visibleIds.has(row.taskId)) shown.push(row);
  }
  const todoFocusId = todoFocusGroup?.id;
  useLayoutEffect(() => {
    if (tab !== 'tasks' || !focusedTodoBooth || !todoFocusTarget.current) return;
    const element = todoFocusTarget.current;
    element.focus({ preventScroll: true });
    element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    chromeScroll.current = { top: mainViewport.current?.scrollTop ?? 0, distance: 0 };
  }, [tab, focusedTodoBooth, todoFocusId]);
  const shownReminders = reminderOnly.filter(row => row.taskId === focusedReminder || purchaseFilterEmpty
    && matchesTaskSearch(searchTerms, [row.boothCode, row.itemName, row.signingNote]));
  const comparisonFocus = focusedComparisonBooth && (chatBooths.byKey.get(fieldChatBoothKey(focusedComparisonBooth)) ?? focusedComparisonBooth);
  const comparisonFocusGroup = comparisonFocus?.groupId ? boothsById.get(comparisonFocus.groupId) : undefined;
  const comparisonFocusId = comparisonFocusGroup?.id;
  const comparisonUnallocatedAll = (data?.snapshot.unallocatedItems ?? []).filter(item => item.eventDay === selectedDay);
  const comparisonUnallocatedSearched = comparisonUnallocatedAll.filter(item =>
    matchesUnallocatedPurchaseFilter(item.quantity, purchaseFilter)
    && matchesTaskSearch(searchTerms, [item.boothCode, item.boothName, item.hallName, item.itemName, '未分配']));
  // Classified only while the comparison tab is open.
  const comparisonKinds = useMemo(() => {
    const kinds = new Map<string, ComparisonKind>();
    if (tab !== 'differences') return kinds;
    for (const row of dayRows) {
      const state = displayedStates.get(row.taskId);
      kinds.set(row.taskId, classifyComparison(comparisonFromFieldRow(row, suggestedPurchasePrice(row), state, comparisonReceiptProduct(row, state))).kind);
    }
    return kinds;
  }, [tab, dayRows, displayedStates]);
  // Unallocated purchases carry no venue; borrow it when exactly one venue uses that hall name.
  const comparisonVenueByHall = useMemo(() => {
    const venues = new Map<string, string | null>();
    for (const row of dayRows) {
      const venue = row.venueName ?? '';
      const known = venues.get(row.hallName);
      venues.set(row.hallName, known === undefined || known === venue ? venue : null);
    }
    return venues;
  }, [dayRows]);
  const comparisonItemVenue = (hallName: string) => comparisonVenueByHall.get(hallName) ?? '';
  const comparisonOptions = useMemo(() => comparisonFilterOptions([
    ...dayRows.map(row => ({ customerName: row.customerName, venueName: row.venueName ?? '', hallName: row.hallName })),
    ...comparisonUnallocatedAll.map(item => ({ customerName: null, venueName: comparisonItemVenue(item.hallName), hallName: item.hallName })),
  ], comparisonFilters), [dayRows, data?.snapshot.unallocatedItems, selectedDay, comparisonFilters, comparisonVenueByHall]);
  // Exports, KPIs and the inline editor use only rows that match every filter. The chat-focused booth may
  // stay visible in the list, but it never leaks into the totals.
  const comparisonStrictRows = dayRows.filter(row =>
    matchesFieldTask(row, displayedStates.get(row.taskId), searchTerms, purchaseFilter, commentSearch.matches.get(row.taskId))
    && matchesComparisonFilters({ customerName: row.customerName, venueName: row.venueName ?? '', hallName: row.hallName,
      kind: comparisonKinds.get(row.taskId) ?? 'pending' }, comparisonFilters));
  const comparisonStrictIds = new Set(comparisonStrictRows.map(row => row.taskId));
  const comparisonRows = comparisonFocusId
    ? dayRows.filter(row => comparisonStrictIds.has(row.taskId) || fieldBoothTodoKey(row) === comparisonFocusId) : comparisonStrictRows;
  const comparisonUnallocatedItems = comparisonUnallocatedSearched.filter(item =>
    matchesComparisonFilters({ customerName: null, venueName: comparisonItemVenue(item.hallName), hallName: item.hallName, kind: 'diff' }, comparisonFilters));
  const comparisonScoped = !isComparisonFiltersClean(comparisonFilters) || searchTerms.length > 0 || !purchaseFilterEmpty;
  const isMemberPendingAllocation = (state: FieldTaskState | undefined) =>
    Boolean(state?.boothPurchase?.pendingAllocation && (state.boothPurchase.memberPendingAllocation ?? !state.purchase));
  const comparisonScope = tab === 'differences' ? (() => {
    const receiptCandidates = new Map<string, Set<string>>();
    for (const row of dayRows) {
      const state = displayedStates.get(row.taskId);
      const receipt = state?.boothPurchase;
      if (!receipt || !isMemberPendingAllocation(state)) continue;
      const ids = receiptCandidates.get(receipt.id) ?? new Set<string>();
      ids.add(row.taskId);
      receiptCandidates.set(receipt.id, ids);
    }
    const seen = new Set<string>();
    const scope = { known: 0, remaining: 0, pendingPrice: 0, diff: 0, total: comparisonStrictRows.length + comparisonUnallocatedItems.length };
    for (const row of comparisonStrictRows) {
      const state = displayedStates.get(row.taskId);
      const receipt = state?.boothPurchase;
      const memberPending = isMemberPendingAllocation(state);
      if (receipt && memberPending && !seen.has(receipt.id)) {
        seen.add(receipt.id);
        const candidates = receiptCandidates.get(receipt.id);
        // A shared pending receipt belongs to nobody until every pending candidate is in scope.
        if (candidates && [...candidates].every(id => comparisonStrictIds.has(id))) {
          scope.known += receipt.unallocatedAmountMinor ?? 0;
          scope.pendingPrice += receipt.unpricedProductCount ?? 0;
        } else scope.pendingPrice++;
      }
      if (state?.purchase) {
        if (state.purchase.amountMinor === null) scope.pendingPrice++;
        else scope.known += state.purchase.amountMinor;
      } else if (!memberPending) scope.remaining++;
      if (comparisonKinds.get(row.taskId) === 'diff') scope.diff++;
    }
    for (const item of comparisonUnallocatedItems) {
      if (item.amountMinor === null) scope.pendingPrice++;
      else scope.known += item.amountMinor;
      scope.diff++;
    }
    return scope;
  })() : undefined;
  const comparisonBoothKey = (row: { venueName?: string | null; hallName: string | null; boothCode: string }) =>
    JSON.stringify([selectedDay, row.venueName ?? '', row.hallName, row.boothCode]);
  function comparisonExpenseRows(): SummaryImageRow[] {
    const expenses = new Map<string, number | null>();
    for (const expense of progress?.boothExpenses ?? []) if (expense.eventDay === selectedDay) expenses.set(expense.receiptId, expense.amountMinor);
    const owners = new Map<string, CloudDemandTask>();
    for (const row of dayRows) {
      const receipt = displayedStates.get(row.taskId)?.boothPurchase;
      if (!receipt) continue;
      if (!owners.has(receipt.id)) owners.set(receipt.id, row);
      if (!progress?.boothExpenses && receipt.boothExpenseMinor !== undefined && !expenses.has(receipt.id)) expenses.set(receipt.id, receipt.boothExpenseMinor);
    }
    return [...expenses].map(([receiptId, amount]): SummaryImageRow => {
      const owner = owners.get(receiptId);
      return {
        key: 'expense:' + receiptId, kind: 'expense', hallName: owner?.hallName ?? null, venueName: owner?.venueName ?? null,
        boothCode: owner?.boothCode ?? '摊位费', boothName: owner?.boothName ?? null, boothInfoUrl: owner ? resolveBoothInfoUrl(owner) : null,
        boothKey: owner ? comparisonBoothKey(owner) : 'expense:' + receiptId, itemName: '摊位费', unitLabel: null, customerName: null,
        plannedQty: null, plannedUnitMinor: null, actualQty: null, actualUnitMinor: null, actualMinor: amount, result: null,
      };
    });
  }
  // With a customer key the image covers that customer only: no unallocated items and no booth fees.
  function comparisonShareRows(customerKey?: string): SummaryImageRow[] {
    const shareRows = customerKey === undefined ? comparisonStrictRows
      : comparisonStrictRows.filter(row => comparisonCustomerKey(row.customerName) === customerKey);
    const shareUnallocated = customerKey === undefined || comparisonCustomerKey(null) === customerKey ? comparisonUnallocatedItems : [];
    return [
      ...shareRows.map(row => {
        const state = displayedStates.get(row.taskId);
        const receipt = state?.boothPurchase;
        const memberPending = isMemberPendingAllocation(state);
        const productKey = receipt && comparisonReceiptProductKey(row, state);
        const product = comparisonReceiptProduct(row, state);
        const pendingRows = receipt && memberPending
          ? dayRows.filter(other => {
            const otherState = displayedStates.get(other.taskId);
            return otherState?.boothPurchase?.id === receipt.id && isMemberPendingAllocation(otherState)
              && comparisonReceiptProductKey(other, otherState) === productKey;
          }).length : 0;
        return summaryRowFromFieldComparison({
          taskId: row.taskId, boothCode: row.boothCode, boothName: row.boothName, hallName: row.hallName, venueName: row.venueName ?? null,
          boothKey: comparisonBoothKey(row),
          boothInfoUrl: resolveBoothInfoUrl(row), itemName: row.itemName, unitLabel: row.unitLabel, customerName: row.customerName,
          quantityRequested: row.quantityRequested, referenceUnitPriceMinor: suggestedPurchasePrice(row),
          purchase: state?.purchase ?? null,
          receiptProduct: product ? { referenceUnitPriceMinor: product.referenceUnitPriceMinor, actualUnitPriceMinor: product.actualUnitPriceMinor } : null,
          comparisonKind: comparisonKinds.get(row.taskId),
          pendingAllocation: receipt && memberPending ? {
            groupKey: JSON.stringify([receipt.id, productKey ?? null]), candidateCount: Math.max(1, pendingRows),
            productQty: product?.quantity ?? null, productAmountMinor: product?.amountMinor ?? null,
            productUnitMinor: product?.actualUnitPriceMinor ?? null,
          } : null,
        });
      }),
      ...shareUnallocated.map((item): SummaryImageRow => ({
        key: 'unallocated:' + item.id, kind: 'item', hallName: item.hallName, venueName: comparisonItemVenue(item.hallName) || null,
        boothCode: item.boothCode, boothName: item.boothName,
        boothKey: comparisonBoothKey({ venueName: comparisonItemVenue(item.hallName), hallName: item.hallName, boothCode: item.boothCode }),
        itemName: item.itemName, unitLabel: item.unitLabel, customerName: null, plannedQty: null, plannedUnitMinor: null,
        actualQty: item.quantity, actualUnitMinor: item.unitPriceMinor, actualMinor: item.amountMinor,
        result: item.quantity ? 'purchased' : 'unavailable', comparisonKind: 'diff',
      })),
      ...(comparisonScoped || customerKey !== undefined ? [] : comparisonExpenseRows()),
    ];
  }
  function changeComparisonFilters(next: ComparisonFilters) {
    setFocusedComparisonBooth(undefined);
    setComparisonFilters(next);
  }
  useEffect(() => { if (focusedComparisonBooth) setComparisonFilters(DEFAULT_COMPARISON_FILTERS); }, [focusedComparisonBooth]);
  useLayoutEffect(() => {
    if (tab !== 'differences' || !focusedComparisonBooth || !comparisonFocusTarget.current) return;
    const element = comparisonFocusTarget.current;
    element.focus({ preventScroll: true });
    element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    chromeScroll.current = { top: mainViewport.current?.scrollTop ?? 0, distance: 0 };
  }, [tab, focusedComparisonBooth, comparisonFocusId]);
  const appliedLiveRoute = routeVisit?.mode === 'live' ? routeVisit.route : loadingRoute;
  const effectiveTodoSortRoute = useMemo(
    () => resolveEffectiveTodoSortRoute(availableRoutes, appliedLiveRoute, todoRouteSort),
    [availableRoutes, appliedLiveRoute, todoRouteSort],
  );
  const todoSortRouteOptions = useMemo<FieldTodoSortRouteOption[]>(
    () => availableRoutes.map(route => ({ id: route.id, name: route.name, stopCount: route.stops.length })),
    [availableRoutes],
  );
  const visibleBooths = useMemo(
    () => sortFieldTodoBooths(
      groupFieldBoothTodos(shown).map(group => boothsById.get(group.id) ?? group),
      displayedStates,
      {
        inDeferred,
        deferralRows,
        incompleteFirst: todoIncompleteFirst,
        route: !inDeferred ? effectiveTodoSortRoute : undefined,
      },
    ),
    [shown, boothsById, displayedStates, inDeferred, deferralRows, todoIncompleteFirst, effectiveTodoSortRoute],
  );
  const swipeList = JSON.stringify([teamId, eventId, mapId, selectedDay, tab, inDeferred, tab === 'map' ? mapQuery : null]);
  const swipeGroups = tab === 'tasks' ? visibleBooths : tab === 'map' && mapSearch ? mapGroups : [];
  const activeTaskSwipe = !selected && openTaskSwipe?.list === swipeList &&
    swipeGroups.some(group => group.id === openTaskSwipe.groupId) ? openTaskSwipe : undefined;
  useEffect(() => {
    if (openTaskSwipe && !activeTaskSwipe) {
      setOpenTaskSwipe(current => current === openTaskSwipe ? undefined : current);
    }
  }, [openTaskSwipe, activeTaskSwipe]);
  const progress = data?.snapshot;
  const priorityMode = progress?.priorityMode ?? 'three_tier';
  const selectedDayFrozen = progress?.frozenDays?.includes(selectedDay);
  const dayProgress = useMemo(() => {
    const total = { knownTotalMinor: 0, remainingCount: 0, pendingPriceCount: 0 };
    const seen = new Set<string>();
    const expenses = new Set<string>();
    function addExpense(id: string, amount: number | null) {
      if (expenses.has(id)) return;
      expenses.add(id);
      if (amount === null) total.pendingPriceCount++;
      else total.knownTotalMinor += amount;
    }
    for (const expense of progress?.boothExpenses ?? []) {
      if (expense.eventDay === selectedDay) addExpense(expense.receiptId, expense.amountMinor);
    }
    for (const item of progress?.unallocatedItems ?? []) {
      if (item.eventDay !== selectedDay) continue;
      if (item.amountMinor === null) total.pendingPriceCount++;
      else total.knownTotalMinor += item.amountMinor;
    }
    for (const row of dayRows) {
      const state = states.get(row.taskId);
      const receipt = state?.boothPurchase;
      if (!progress?.boothExpenses && receipt && receipt.boothExpenseMinor !== undefined) {
        addExpense(receipt.id, receipt.boothExpenseMinor);
      }
      if (receipt?.pendingAllocation && !seen.has(receipt.id)) {
        total.knownTotalMinor += receipt.unallocatedAmountMinor ?? 0;
        total.pendingPriceCount += receipt.unpricedProductCount ?? 0;
        seen.add(receipt.id);
      }
      if (state?.purchase) {
        if (state.purchase.amountMinor === null) total.pendingPriceCount++;
        else total.knownTotalMinor += state.purchase.amountMinor;
      } else if (!receipt?.pendingAllocation) total.remainingCount++;
    }
    return progress ? total : undefined;
  }, [dayRows, states, progress, selectedDay]);
  const displayedProgress = dayProgress;
  const canManageEvent = progress?.canManageEvent || progress?.canFinalize;
  const activeNav = preferences.nav.filter(item => item.visible);
  const boothEntries = [...boothQueue.entries.values()];
  const completionEntries = [...boothQueue.completions.values()];
  const allBoothEntries = [...boothEntries, ...completionEntries];
  const syncLabel = completionEntries.length ? '现场同步' : '购买同步';
  const recoveryRows = [...purchaseQueue.tasks.entries()];
  const pendingCount = recoveryRows.filter(([, item]) => item.pending).length + allBoothEntries.filter(item => !item.rejected).length;
  const failedCount = recoveryRows.filter(([, item]) => item.pending && (!online || item.pending.error)).length + allBoothEntries.filter(item => !item.rejected && (!online || item.error)).length;
  const reviewCount = recoveryRows.filter(([, item]) => item.rejected && !item.pending).length + allBoothEntries.filter(item => item.rejected).length;
  const draftCount = recoveryRows.filter(([, item]) => !item.pending && !item.rejected).length;
  const mentions = reminders.filter(item => item.tab === 'chat');
  const mention = mentions[0];
  const taskNotification = taskNotifications.queue[0];
  const deferredReminder = reminders.find(item => item.tab === 'deferred');
  function dismissReminder(id: string) { setReminders(queue => queue.filter(item => item.id !== id)); }
  useNoticeTimeout(sheet ? undefined : deferredReminder?.id ?? notice, () => {
    if (deferredReminder) dismissReminder(deferredReminder.id);
    else setNotice(undefined);
  });
  const activeDate = selectedDay ? `${selectedDay}T12:00:00+09:00` : deferrals.snapshot?.startsAt ?? progress?.startsAt;
  const errors = writeError && <p role="alert" className="field-error">{writeError}</p>;
  const capture = failedPhotos.map(({ photo, reason }) => <div className="field-error" key={photo.id} role="alert">
    {reason} <button type="button" className="text-button" disabled={!canWrite} onClick={() => void uploadPhoto(photo)}>重试上传这张照片</button>
  </div>);
  const commentSearchError = commentSearch.error && <p className="field-error" role="status">评论搜索暂不可用。 <button type="button"
    className="text-button" onClick={commentSearch.retry}>重试</button></p>;
  const selectedItems = selected?.size ? rows.filter(row => selected.has(row.taskId)) : [];
  const selectedBoothCount = new Set(selectedItems.map(fieldBoothTodoKey)).size;
  const sameProductSelection = selectedItems.length > 1 && selectedItems.length === selected?.size
    && selectedBoothCount === 1 && selectedItems.every(row =>
      row.itemName === selectedItems[0].itemName && row.unitLabel === selectedItems[0].unitLabel);

  function combinedDemand() {
    if (!sameProductSelection) return null;
    if (!showCombinedDemand) return <button type="button" className="text-button" onClick={() => setShowCombinedDemand(true)}>
      按同一商品合计
    </button>;
    const total = selectedItems.reduce((sum, row) => sum + row.quantityRequested, 0);
    return <section className="live-field-combined-demand" aria-label="同一商品需求合计" aria-live="polite">
      <h3>同一商品 · 合计需求 {total}</h3>
      <p>{selectedItems[0].itemName} × {total}{selectedItems[0].unitLabel}</p>
    </section>;
  }

  function locateTask(row: CloudDemandTask, target: HTMLElement, booth?: BoothSheet) {
    if (row.boothIsMapped === false || !row.eventMapId) {
      openSheet(booth ?? { kind: 'task', id: row.taskId, intent: 'detail' }, target);
      return;
    }
    clearSheets();
    chooseTab('map');
    setDayWithoutMap(undefined);
    focusMapBooth(row.eventMapId, row.boothCode, row.joinedBoothCodes, tab !== 'map');
    if (row.eventMapId !== mapId) onMapChange(row.eventMapId);
  }

  function locateDetailBooth(row: CloudDemandTask) {
    if (row.boothIsMapped === false || !row.eventMapId) return;
    const targetMapId = row.eventMapId;
    const alreadyMapDetail = tab === 'map' && baseMapDetailOpen && sheetStack.length === 1;
    // Promote the currently viewed detail sheet to be the sole base sheet (so opening from a stacked
    // parent such as the purchase-sync drawer never leaves that parent covering the map) and strip
    // one-shot section-focus flags so switching to map does not auto-expand back to the high stop.
    setSheetStack(stack => {
      const activeDetail = [...stack].reverse().find(entry => isDetailSheet(entry.sheet));
      if (!activeDetail || !isDetailSheet(activeDetail.sheet)) return [];
      const sanitized: Sheet = activeDetail.sheet.kind === 'task'
        ? { ...activeDetail.sheet, showDeferral: undefined, focusCommentId: undefined, showCommentFailure: undefined }
        : { ...activeDetail.sheet, showDeferral: undefined, focusComments: undefined };
      return [{ ...activeDetail, sheet: sanitized }];
    });
    if (!alreadyMapDetail) {
      setMapSheetLevel('middle');
      if (tab === 'map') {
        setMapChromeHidden(false);
        setEventMenuOpen(false);
        if (mapSearch) closeMapSearch();
        mapSheetControl.current?.('middle');
      } else {
        chooseTab('map');
      }
    } else {
      setMapChromeHidden(false);
      setEventMenuOpen(false);
      if (mapSearch) closeMapSearch();
      if (effectiveMapSheetLevel === 'high') {
        if (mapSheetControl.current) mapSheetControl.current('middle');
        else setMapSheetLevel('middle');
      }
    }
    setDayWithoutMap(undefined);
    focusMapBooth(targetMapId, row.boothCode, row.joinedBoothCodes, false, true);
    if (targetMapId !== mapId) {
      if (routeVisitState?.route.mapId !== targetMapId) setRouteVisit(undefined);
      onMapChange(targetMapId);
    }
  }

  function mapBoothIds(code: string) {
    const joined = joinedBooths.get(code);
    if (joined) return joined.halves.map(unit => unit.id);
    const unit = boothUnitsByCode.get(code);
    return unit ? [unit.id] : [];
  }

  function mapHighlight(code: string) {
    const active = new Set<FieldMapHighlightRule>();
    const booth = mapBoothEntry(code);
    const ids = mapBoothIds(code);
    const aliases = booth?.aliases ?? [];
    const matches = (value?: { mapId: string; code: string; aliases?: readonly string[] }) => value?.mapId === mapId &&
      (value.code === code || aliases.includes(value.code) || value.aliases?.includes(code));
    const matchesRouteStop = (stop?: FieldRouteStop) => {
      if (!stop || stop.mapId !== mapId) return false;
      const stopCode = routeBoothCode(stop);
      if (stopCode && (stopCode === code || aliases.includes(stopCode))) return true;
      return ids.includes(stop.boothId);
    };
    if ((booth && mentionedBooths.has(fieldChatBoothKey(booth))) || ids.some(id => markedByTeammates.has(id))) active.add('teammate');
    if (matches(activeBooth)) active.add('focused');
    if (routeVisit && routeStop && activeRouteLiveOptions
      && !(routeVisit.mode === 'live' && isLiveRouteStopSkipped(routeStop, routeVisit.index, activeRouteLiveOptions))
      && matchesRouteStop(routeStop)) {
      active.add('route-current');
    }
    if (matches(previousMapMark)) active.add('previous');
    if (routeVisit && routeNextStop && matchesRouteStop(routeNextStop)) active.add('route-next');
    const demands = rowsByBooth.get(code);
    if (demands?.length) {
      const pending = demands.filter(row => (displayedStates.get(row.taskId)?.executionStatus ?? row.executionStatus) !== 'done');
      if (demands.some(row => allDeferrals.has(row.taskId))) active.add('deferred');
      if (pending.length) {
        active.add('incomplete');
        if (priorityMode !== 'off') for (const { priority } of pending) {
          active.add(priority === 'must' ? 'high' : priority === 'casual' ? 'low' : priority);
        }
      } else active.add('completed');
    }
    const highlight = resolveFieldMapHighlight(preferences.map, active);
    return highlight ? highlight.color + Math.round(highlight.opacity * 255).toString(16).padStart(2, '0') : undefined;
  }

  const boothForMapSearchGroup = useCallback(
    (group: FieldBoothTodo) => chatBooths.byGroup.get(group.id),
    [chatBooths.byGroup],
  );
  const mapSearchHasRoute = Boolean(routeDisplayed && routeDisplayed.stops.length > 0);
  const mapSearchFilterContext = useMemo<FieldMapSearchFilterContext>(() => {
    const markedBoothIds = new Set(mapMarks.marks.map(mark => mark.boothId));
    const routeStopIds = new Set<string>();
    const routeStopCodes = new Set<string>();
    if (routeDisplayed) {
      for (const stop of routeDisplayed.stops) {
        if (stop.boothId) routeStopIds.add(`${stop.mapId}:${stop.boothId}`);
        const stopCode = stop.mapId === mapId ? routeBoothCode(stop) : stop.boothCode;
        if (stopCode) routeStopCodes.add(`${stop.mapId}:${stopCode}`);
      }
    }
    const matchesMarkedBooth = (booth?: FieldChatBooth) => {
      if (!booth) return false;
      if (mentionedBooths.has(fieldChatBoothKey(booth))) return true;
      if (booth.mapId === mapId) {
        const joined = joinedBooths.get(booth.code);
        const ids = joined ? joined.halves.map(unit => unit.id)
          : boothUnitsByCode.get(booth.code) ? [boothUnitsByCode.get(booth.code)!.id] : [];
        if (ids.some(id => markedBoothIds.has(id))) return true;
      } else if (booth.boothId && markedBoothIds.has(booth.boothId)) {
        return true;
      }
      if (previousMapMark && previousMapMark.mapId === booth.mapId) {
        if (previousMapMark.code === booth.code
          || booth.aliases?.includes(previousMapMark.code)) return true;
      }
      return false;
    };
    const matchesRouteBooth = (booth?: FieldChatBooth, fallbackMapId?: string | null, fallbackCode?: string, fallbackBoothIds?: readonly (string | null | undefined)[]) => {
      const targetMapId = booth?.mapId ?? fallbackMapId ?? undefined;
      if (!targetMapId) return false;
      if (booth?.boothId && routeStopIds.has(`${targetMapId}:${booth.boothId}`)) return true;
      if (fallbackBoothIds?.some(id => id && routeStopIds.has(`${targetMapId}:${id}`))) return true;
      const code = booth?.code ?? fallbackCode;
      if (code && routeStopCodes.has(`${targetMapId}:${code}`)) return true;
      if (booth?.aliases?.some(alias => routeStopCodes.has(`${targetMapId}:${alias}`))) return true;
      if (targetMapId === mapId && code) {
        const joined = joinedBooths.get(code);
        if (joined?.halves.some(half => routeStopIds.has(`${targetMapId}:${half.id}`) || routeStopCodes.has(`${targetMapId}:${half.code}`))) return true;
      }
      return false;
    };
    return {
      isPendingGroup: group => group.rows.some(row => (displayedStates.get(row.taskId)?.executionStatus ?? row.executionStatus) !== 'done'),
      isHighPriorityGroup: group => priorityMode !== 'off' && group.rows.some(row => row.priority === 'must' || row.priority === 'high'),
      isMarkedGroup: group => {
        const booth = chatBooths.byGroup.get(group.id);
        if (matchesMarkedBooth(booth)) return true;
        return group.rows.some(row => row.eventBoothId && markedBoothIds.has(row.eventBoothId));
      },
      isMarkedEmpty: booth => matchesMarkedBooth(booth),
      isRouteGroup: group => matchesRouteBooth(
        chatBooths.byGroup.get(group.id),
        group.task.eventMapId,
        group.task.boothCode,
        group.rows.map(row => row.eventBoothId),
      ),
      isRouteEmpty: booth => matchesRouteBooth(booth),
    };
  }, [mapMarks.marks, routeDisplayed, mapId, routeBoothCode, mentionedBooths, joinedBooths, boothUnitsByCode, previousMapMark, displayedStates, priorityMode, chatBooths.byGroup]);

  function mapMarkTarget(id: string, boothId: string | null = null, boothNumber: string | null = null): FieldMarkTarget | undefined {
    const hall = mapsById.get(id)?.hall;
    if (hall) return { mapId: id, hallId: hall.id, hallName: hall.name, boothId, boothNumber };
  }

  function startMarkDraft(target: FieldMarkTarget, command?: FieldMarkCommand) {
    if (write.current || batchWriting.current || fieldMarks.busy) return;
    const map = mapsById.get(target.mapId);
    if (!map) return;
    clearSheets();
    setSharedTask(undefined);
    setReminderRoom(undefined);
    setRequestedMessage(undefined);
    if (command) {
      const { text, caret } = expandFieldMarkCommand(command.template);
      const booth = target.boothId ? chatBooths.entries.find(item =>
        item.mapId === target.mapId && item.boothId === target.boothId && item.code === target.boothNumber) : undefined;
      const hallVenue = map.hall?.venue?.name;
      const qualifyHall = hallVenue && markHallOptions.some(hall => hall.id !== target.hallId && hall.name === target.hallName);
      const hallLabel = qualifyHall ? `${target.hallName}（${hallVenue}）` : target.hallName;
      const mention = target.boothId ? undefined : { kind: 'hall' as const, id: target.hallId, label: hallLabel };
      const token = mention ? `@${mention.label}` : `@@${target.boothNumber ?? ''}`;
      const prefix = token + ' ';
      setSharedDraft({ body: prefix + text, caret: prefix.length + caret, mark: target, mention,
        boothPick: booth ? { booth, start: 0, end: token.length } : undefined });
    } else setSharedDraft({ body: '', mark: target });
    if ((map.event_day ?? null) !== selectedDay) {
      setDayWithoutMap(undefined);
      if (map.id !== mapId) onMapChange(map.id);
    }
    chooseTab('chat');
  }

  async function saveLocationMark(target: FieldMarkTarget, expected = sheet) {
    const result = await fieldMarks.mark(target.mapId, target.boothId);
    if (!result || !mounted.current) return;
    pollerRef.current?.recordLocalMutation();
    if (result.boothNumber && result.mapId === mapId) {
      setLastTaskMark({ eventId, mapId, code: result.boothNumber, at: Date.parse(result.createdAt) });
      void mapMarks.refresh();
    }
    closeSheet(expected);
  }

  function submitMark(selection: FieldMarkSelection, mode: 'direct' | 'chat', command?: FieldMarkCommand) {
    const preferred = dayMarkHalls.find(hall => hall.id === selection.hallId && hall.mapId === mapId);
    const chosen = preferred ?? markHallOptions.find(hall => hall.id === selection.hallId);
    const target = selection.kind === 'booth' ? mapMarkTarget(selection.mapId, selection.boothId, selection.boothCode)
      : chosen && mapMarkTarget(chosen.mapId);
    if (!target) return;
    if (mode === 'chat') startMarkDraft(target, command);
    else void saveLocationMark(target);
  }

  function locateMapMark(target: FieldMarkTarget) {
    const map = mapsById.get(target.mapId) ?? markHalls.find(hall => hall.id === target.hallId && hall.eventDay === selectedDay &&
      (!target.boothNumber || chatBooths.entries.some(booth => booth.mapId === hall.mapId && booth.code === target.boothNumber)));
    if (!map) { setNotice({ body: '该标记的地图暂时不可用。' }); return; }
    const id = 'mapId' in map ? map.mapId : map.id;
    clearSheets();
    chooseTab('map');
    setDayWithoutMap(undefined);
    if (id !== mapId) onMapChange(id);
    if (target.boothNumber) {
      const booth = chatBooths.entries.find(entry => entry.mapId === id && entry.code === target.boothNumber);
      focusMapBooth(id, target.boothNumber, booth?.aliases, tab !== 'map');
    } else {
      setActiveBooth(undefined);
      setMapResetRevision(previous => previous + 1);
    }
  }

  function openMarkNotice(mark: FieldLocationMark) {
    if (write.current || batchWriting.current || fieldMarks.busy) return;
    if (mark.roomId && mark.messageId && mark.messageSequence) {
      clearSheets();
      setSharedDraft(undefined);
      setReminderRoom(undefined);
      setRequestedMessage({ roomId: mark.roomId, id: mark.messageId, sequence: mark.messageSequence });
      chooseTab('chat');
    } else locateMapMark(mark);
    fieldMarks.dismiss(mark);
  }

  function performMapBooth(code: string, action: FieldMapBoothAction, target: SVGElement) {
    if (write.current || batchWriting.current) return;
    const booth = mapBoothEntry(code);
    if (!booth) return;
    const group = booth.groupId ? boothsById.get(booth.groupId) : undefined;
    if (action === 'focus-todo') { openChatBooth(booth, 'single'); return; }
    if (action === 'focus-comparison') {
      clearSheets();
      chooseTab('differences');
      setFocusedComparisonBooth(booth);
      return;
    }
    if (action === 'catalog-images' || action === 'booth-photo') {
      if (group) openBoothImage(group, action === 'catalog-images' ? 'catalog' : 'booth', target);
      else setNotice({ body: `摊位 ${code} 暂无${action === 'catalog-images' ? '品书图' : '摊位图'}。` });
      return;
    }
    const mark = booth.boothId && mapMarkTarget(mapId, booth.boothId, booth.code);
    if (!mark) return;
    if (action === 'mark-chat') startMarkDraft(mark);
    else {
      const markSheet: Sheet = { kind: 'mark', boothId: booth.boothId };
      openSheet(markSheet, target);
      if (action === 'mark') void saveLocationMark(mark, markSheet);
    }
  }

  function openBoothImage(group: FieldBoothTodo, image: 'catalog' | 'booth', target?: HTMLElement | SVGElement) {
    openSheet({ kind: 'image', id: group.task.taskId, image, groupId: group.id }, target);
  }

  const purchaseScope = { client, teamId, eventId, userId };
  const groupDraftKey = (group: FieldBoothTodo) => JSON.stringify([cloudConfig.status === 'configured' ? cloudConfig.projectRef : 'local', teamId, eventId, userId, group.id]);
  async function readLocalBoothDraft(group?: FieldBoothTodo) {
    if (purchaseQueue.error) throw new Error(purchaseQueue.error);
    if (group) return readBoothPurchaseDraft(groupDraftKey(group));
  }

  function stepInlineQuantity(group: FieldBoothTodo, key: string, delta: -1 | 1) {
    try {
      stepInlineBoothQuantity(group, states, productEdits, key, delta);
    } catch (cause) {
      setWriteError(cause instanceof Error ? cause.message : '商品数量修改未能保存。');
    }
  }

  async function storeBoothPurchase(group: FieldBoothTodo, draft: BoothPurchaseDraft, id: string, versions: Readonly<Record<string,string>>) {
    if (boothQueue.completions.has(group.id)) throw new Error('请先同步或核对这个摊位的完成状态，再确认购买记录。');
    if (group.rows.some(row => !canSavePurchase(states.get(row.taskId)) || purchaseQueue.tasks.has(row.taskId))) {
      throw new Error('请先核对该摊位已有的购买记录和结算状态。');
    }
    await boothQueue.submit(group, states, draft, id, versions, boothQueue.entries.get(group.id)?.rejected ? boothQueue.entries.get(group.id)?.id : undefined);
    trackTaskMark(group.task.taskId);
  }

  async function quickBoothPurchase(group: FieldBoothTodo, outcome: 'purchased' | 'unavailable') {
    if (batchWriting.current) return false;
    batchWriting.current = true;
    setBatchBusy(true);
    try {
      if (boothQueue.entries.has(group.id) || group.rows.every(row => states.get(row.taskId)?.executionStatus === 'done')) {
        throw new Error('请先在摊位详情核对已有购买记录。');
      }
      await checkBoothPurchaseDraft(group.rows, purchaseQueue.tasks, () => readLocalBoothDraft(group));
      await productEdits.flush(group);
      const working = boothRecordingRows(group.rows, states);
      const products = fieldBoothProductGroups(working);
      const versions = Object.fromEntries(group.rows.map(row => [row.taskId, states.get(row.taskId)?.version ?? '']));
      const edits = productEdits.forGroup(group, states);
      const initial = initialBoothPurchaseInput(working, products, states, versions);
      // The route's next stop records the quantities actually observed at this booth.
      // The separate no-stock command explicitly sets all purchased quantities to zero.
      const input = withBoothProductEdits(edits.size ? initial : { ...initial, outcome }, products, edits);
      const draft = boothPurchaseSubmission(outcome === 'unavailable'
        ? { ...input, outcome, amountSource: 'products' } : input, products);
      await storeBoothPurchase(group, draft, operationId(), versions);
      return true;
    } catch (cause) {
      setWriteError(cause instanceof Error ? cause.message : '暂时无法记录购买结果。');
      return false;
    } finally { batchWriting.current = false; setBatchBusy(false); }
  }

  async function setBoothCompletion(group: FieldBoothTodo, completed: boolean, replacing?: string) {
    if (batchWriting.current || write.current) return;
    if (accessLost || group.rows.some(row => !canSavePurchase(states.get(row.taskId)))) {
      setWriteError('当前摊位无法更改完成状态，请核对权限和结算状态。');
      return;
    }
    if (boothQueue.entries.has(group.id) || (!completed && group.rows.some(row => purchaseQueue.tasks.get(row.taskId)?.pending))) {
      setWriteError('请等待这个摊位的购买记录同步后，再更改完成状态。');
      return;
    }
    batchWriting.current = true;
    setBatchBusy(true);
    setWriteError('');
    try {
      if (completed) {
        await checkBoothPurchaseDraft(group.rows, purchaseQueue.tasks, () => readLocalBoothDraft(group));
        await productEdits.flush(group);
      }
      await boothQueue.submitCompletion(group, states, completed, undefined, replacing);
    } catch (cause) {
      if (mounted.current) setWriteError(cause instanceof Error ? cause.message : '暂时无法更改摊位完成状态。');
    } finally {
      batchWriting.current = false;
      if (mounted.current) setBatchBusy(false);
    }
  }

  async function groupAction(group: FieldBoothTodo, action: Exclude<FieldBoothAction,{ type: 'completion' | 'complete_purchase' }>) {
    if (!canWrite || write.current || batchWriting.current) return;
    if (boothQueue.completions.has(group.id)) {
      setWriteError('请先同步或核对这个摊位的完成状态。');
      return;
    }
    if (boothQueue.entries.has(group.id) || group.rows.some(row => purchaseQueue.tasks.get(row.taskId)?.pending)) {
      setWriteError('该摊位的购买记录正在同步或等待核对。');
      return;
    }
    const request = new AbortController();
    write.current = request;
    setBusy(true);
    setWriteError('');
    const versions = group.rows.map(row => [row.taskId, states.get(row.taskId)?.version] as const).sort(([a], [b]) => a.localeCompare(b));
    const key = JSON.stringify([group.id, versions, action]);
    const id = retry.current?.key === key ? retry.current.id : operationId();
    retry.current = { key, id };
    try {
      await withFieldRequestDeadline(request.signal, signal =>
        executeFieldBoothAction(client, { teamId,eventId,userId }, id, group.rows, states, action, signal));
      if (request.signal.aborted) return;
      retry.current = undefined;
      pollerRef.current?.recordLocalMutation();
      if (action.type === 'remove' || action.type === 'cancel') deferrals.refresh();
      await refresh();
      setNotice({ body: action.type === 'remove' ? '已删除摊位任务' : action.type === 'assign' ? '摊位指派已保存' : action.type === 'cancel' ? '摊位任务已取消' : '已暂记' + (action.mark === 'partial' ? '少货' : '无货') });
      if (action.type === 'assign') popSheet(sheet);
      else if (sheet && (action.type === 'remove' || action.type === 'cancel')) finishBoothEdit(sheet, true);
    } catch (cause) {
      if (!request.signal.aborted) {
        setWriteError(cause instanceof Error ? cause.message : '暂时无法更新摊位，请重试。');
        if (action.type === 'remove' || action.type === 'assign') void refresh();
      }
    } finally { if (write.current === request) write.current = undefined; if (mounted.current) setBusy(false); }
  }

  function performBooth(filtered: FieldBoothTodo, action: FieldAction | 'defer', target: HTMLElement, options?: { directSwipe?: boolean }): boolean {
    if (batchWriting.current || action === 'none') return true;
    const group = boothsById.get(filtered.id) ?? filtered;
    const booth: BoothSheet = { kind: 'booth', code: group.task.boothCode, groupId: group.id };
    if (action === 'select') { changeSelection(group.rows.map(row => row.taskId)); return true; }
    if (action === 'locate') { locateTask(group.task, target, booth); return true; }
    if (action === 'share') { share(group.task, 'booth'); return true; }
    if (action === 'camera') return beginPhoto(group.task.taskId, options);
    if (action === 'catalog-images' || action === 'booth-photo') { openBoothImage(group, action === 'catalog-images' ? 'catalog' : 'booth', target); return true; }
    if (action === 'open-booth-url') {
      const url = group.rows.map(row => resolveBoothInfoUrl(row)).find(Boolean) ?? null;
      if (!url || !openBoothInfoUrl(url)) setNotice({ body: '此摊位暂无资讯链接' });
      return true;
    }
    if (action === 'mark-partial' || action === 'mark-unavailable') {
      void groupAction(group, { type: 'mark', mark: action === 'mark-partial' ? 'partial' : 'unavailable' }); return true;
    }
    if (action === 'complete-cancelled') {
      flushSync(() => openSheet(booth, target));
      openSheet({ kind: 'booth-tools', groupId: group.id, view: 'cancel' }, target);
      return true;
    }
    if (action === 'complete-full') {
      if (boothQueue.completions.get(group.id)?.rejected) {
        openSheet({ kind: 'purchase-sync' }, target);
        return true;
      }
      const completed = group.rows.some(row => (displayedStates.get(row.taskId)?.executionStatus ?? row.executionStatus) !== 'done');
      void setBoothCompletion(group, completed);
      return true;
    }
    if (action === 'complete-unavailable') {
      if (group.rows.every(row => states.get(row.taskId)?.executionStatus === 'done')) openSheet(booth, target);
      else void quickBoothPurchase(group, 'unavailable');
      return true;
    }
    const intent: PurchaseIntent = action === 'focus-price' ? 'price' : action === 'focus-note' ? 'detail' :
      action === 'complete-partial' || action === 'edit-partial' ? 'partial' : action === 'edit-unavailable' ? 'unavailable' : 'detail';
    openSheet({ ...booth, intent, focusComments: action === 'focus-note', showDeferral: action === 'defer' }, target);
    return true;
  }

  function card(group: FieldBoothTodo, fromMap = false) {
    const fullGroup = boothsById.get(group.id) ?? group;
    const { task: row, rows: visibleRows, summary } = fullGroup;
    const completed = visibleRows.filter(item => (displayedStates.get(item.taskId)?.executionStatus ?? item.executionStatus) === 'done').length;
    const status = completed === visibleRows.length ? 'recorded' : completed ? 'partial' : 'pending';
    const late = visibleRows.map(item => deferralRows.get(item.taskId)).find(Boolean);
    const local = visibleRows.map(item => purchaseQueue.tasks.get(item.taskId));
    const due = late && Date.parse(late.dueAt) <= deferrals.now;
    const deferredLabel = late ? tokyoDeferralTime.format(new Date(late.dueAt)) + (due ? ' · 已到时间' : '') : undefined;
    const groupAttempt = boothQueue.entries.get(group.id);
    const completionAttempt = boothQueue.completions.get(group.id);
    const purchaseSyncLabel = completionAttempt ? completionAttempt.rejected ? '完成状态需核对' : online && !completionAttempt.error ? '同步中' : '待同步'
      : groupAttempt ? groupAttempt.rejected ? '购买记录需核对' : online && !groupAttempt.error ? '同步中' : '待同步' : local.some(item => item?.rejected) ? '购买记录需核对'
      : local.some(item => item?.pending && (!online || item.pending.error)) ? '待同步'
      : local.some(item => item?.pending) ? '同步中' : undefined;
    const provisionalLabel = visibleRows.some(item => states.get(item.taskId)?.provisional === 'partial') ? '暂记少货'
      : visibleRows.some(item => states.get(item.taskId)?.provisional === 'unavailable') ? '暂记无货' : undefined;
    const priority = priorityMode === 'off' ? undefined : highestPriority(visibleRows.map(row => row.priority));
    const taskIds = visibleRows.map(item => item.taskId);
    return <LiveFieldTaskCard key={group.id} task={fullGroup.task} tasks={fullGroup.rows} states={states} summary={summary} status={status}
      priority={priority} provisionalLabel={provisionalLabel}
      gestureVersion={taskIds.map(id => id + ':' + (states.get(id)?.version ?? '')).join('/')}
      preferences={taskPreferences} scope={{ client, teamId, eventId, userId }}
      swipeDirection={activeTaskSwipe?.groupId === group.id ? activeTaskSwipe.direction : null}
      onSwipeStart={() => setOpenTaskSwipe(current => current?.groupId === group.id ? current : undefined)}
      onSwipeDirectionChange={direction => setOpenTaskSwipe(current => direction
        ? { groupId: group.id, direction, list: swipeList }
        : current?.groupId === group.id ? undefined : current)}
      selected={taskIds.every(id => selected?.has(id))} selecting={selected !== null} onSelect={() => changeSelection(taskIds)}
      onStartSelect={() => changeSelection(taskIds)} onAction={(action, target, options) => {
        const booth = fromMap && action === 'detail' && chatBooths.byGroup.get(group.id);
        if (booth) { openMapBooth(booth, target); return true; }
        return performBooth(group, action, target, options);
      }}
      mapPreview={<BoothThumbnail area={row.eventMapId === activity?.map.id
        ? joinedBooths.get(row.boothCode)?.area ?? boothUnits.get(row.eventBoothId)?.hitArea : undefined} />}
      onImage={(image, target) => {
        if (image === 'map') performBooth(group, 'locate', target);
        else openBoothImage(group, image, target);
      }}
      deferPanel={deferralPanel(fullGroup.task)}
      deferredLabel={deferredLabel} purchaseSyncLabel={purchaseSyncLabel} busy={busy || batchBusy} />;
  }

  if (accessLost) return <main className="main-content">
    <section className="panel event-maps" aria-label="活动现场">
      <h1>活动现场</h1>
      <p role="alert">当前账号无法进入这场活动。</p>
      <div className="map-draft-actions">
        <button type="button" className="secondary" onClick={onBack}>返回活动工作区</button>
        <button type="button" className="text-button" onClick={() => void refresh()}>重新读取权限</button>
      </div>
    </section>
  </main>;

  function openFailedChat(failure: FieldChatImageFailure) {
    if (write.current || batchWriting.current) return;
    clearSheets();
    if (failure.eventDay !== undefined && failure.eventDay !== chatDay) {
      const map = maps.find(candidate => (candidate.event_day ?? null) === failure.eventDay);
      if (map) selectFieldMap(map.id);
      else if (failure.eventDay !== null) setDayWithoutMap(failure.eventDay);
    }
    setRequestedMessage(undefined);
    setReminderRoom(failure.roomId);
    chooseTab('chat');
  }

  function openFailedComment(target?: HTMLButtonElement) {
    if (!commentImageFailure) return;
    openSheet({ kind: 'task', id: commentImageFailure.target.taskId, intent: 'detail', showCommentFailure: true }, target);
  }

  const pageFeedback = <>
    {!online && <p className="field-notice" role="status">网络已断开。已读取的任务仍可勾选完成、取消完成或记录购买结果，联网后会同步。</p>}
    {purchaseQueue.error && <p className="field-error" role="status">此设备暂时无法使用本机购买草稿，可联网提交。</p>}
    {chatImageFailure && <div className="field-error" role="alert">{chatImageFailure.count} 条聊天图片消息发送失败。 <button type="button" className="text-button"
      onClick={() => openFailedChat(chatImageFailure)}>查看待发送消息</button></div>}
    {commentImageFailure && <div className="field-error" role="alert">有评论图片发送失败。 <button type="button" className="text-button"
      onClick={event => openFailedComment(event.currentTarget)}>查看评论</button></div>}
    {readError && <div className="field-error" role="alert">{readError} <button className="text-button" onClick={() => void refresh()}>重试</button></div>}
  </>;
  const queueHasAttention = failedCount > 0 || reviewCount > 0;
  const sendingCount = pendingCount - failedCount;
  const queueTitle = [failedCount && `${failedCount} 项待同步`, sendingCount && `${sendingCount} 项同步中`,
    reviewCount && `${reviewCount} 项需核对`, draftCount && `${draftCount} 项草稿`].filter(Boolean).join(' · ');
  const purchaseSyncButton = <button type="button" className="live-field-sync-button secondary"
    onClick={event => openSheet({ kind: 'purchase-sync' }, event.currentTarget)}>
    <RotateCw size={16} aria-hidden="true" />
    <span><strong>{syncLabel}</strong><small>{failedCount ? '记录已保存在此设备' : queueTitle}</small></span>
    {failedCount > 0 && <span>{queueTitle}</span>}
  </button>;
  const pageStatus = readError || writeError || (commentImageFailure ? '评论图片发送失败' : '') || (chatImageFailure ? '聊天图片发送失败' : '') || (!online ? '网络已断开' : purchaseQueue.error ? '本机购买草稿暂不可用' : failedPhotos.length ? '照片等待重新上传' : '');
  const routeEditingTasks = tab === 'tasks' && Boolean(routeDraft);
  const coveredNavigation = Boolean(viewportBounds?.navigationCovered);
  const imageViewerOpen = sheet?.kind === 'image' && (sheet.image === 'booth' || sheet.image === 'catalog');
  const hideNavigation = chatKeyboardVisible || mapKeyboardVisible || coveredNavigation || routeEditingTasks || imageViewerOpen;
  function selectFromNavigation(item: FieldTab) {
    const commit = () => {
      navigationRevision.current++;
      if (!sheet) { chooseTab(item); return; }
      // Selecting even the current tab returns to its panel. Do not return focus to the old drawer opener.
      flushSync(() => {
        clearSheets();
        if (item !== tab) chooseTab(item);
        else { setChromeHidden(false); setMapChromeHidden(false); }
      });
      navigation.current?.querySelector<HTMLButtonElement>('button[aria-current="page"]')?.focus({ preventScroll: true });
    };
    if (settingsOpen) {
      guardSettingsExit(commit, 'navigate');
      return;
    }
    commit();
  }
  const listPanel = tab === 'tasks' || tab === 'differences';
  function clearListFocus() {
    if (tab === 'differences') setFocusedComparisonBooth(undefined);
    else setFocusedTodoBooth(undefined);
  }
  const eventHeading = <span className="live-field-event-heading" title={activity?.eventName}>
    <strong>{activity?.eventName ?? '活动现场'}</strong>
    {activeDate && <span>{dayName && `${dayName} · `}{tokyoDate.format(new Date(activeDate))}</span>}
  </span>;
  function changeMapFromMenu(id: string) {
    if (id === mapId) setRouteVisit(undefined);
    selectFieldMap(id);
  }
  function showDayWithoutMap(date: string) {
    setLoadingRoute(undefined);
    setRouteVisit(undefined);
    setRouteDraft(undefined);
    setDayWithoutMap(date);
    setActiveBooth(undefined);
    chooseTab('tasks');
  }
  const mapMenuDisabled = busy || batchBusy || cloudRoutes.saving || Boolean(routeDraft);
  const routeMenuProps = {
    routes: availableRoutes,
    currentRouteId: routeVisit?.mode === 'live' ? routeVisit.route.id : loadingRoute?.id,
    onRouteSelect: (route: FieldSavedRoute) => startRoute(route, 'live'),
    onRouteEdit: editRoute,
    onRouteDuplicate: duplicateRoute,
    onRouteAdd: dayMaps.length && data && (!useCloudRoutes || cloudRoutes.ready) ? () => editRoute() : undefined,
    routeError: useCloudRoutes ? cloudRoutes.error : undefined,
    onRouteRetry: useCloudRoutes && cloudRoutes.error ? () => void cloudRoutes.refresh() : undefined,
  };
  const eventMenu = <FieldEventMenu triggerHeading={listPanel ? eventHeading : undefined} open={eventMenuOpen} onOpenChange={open => {
    if (open) {
      if (baseMapDetailOpen) clearSheets();
      if (mapSearch) closeMapSearch();
      setChromeHidden(false);
    }
    setEventMenuOpen(open);
  }} onBack={onBack} onLog={trigger => openSheet({ kind: 'log' }, trigger)}
    maps={maps} selectedMapId={dayWithoutMap ? undefined : mapId} selectedDay={selectedDay}
    {...(tab !== 'differences' && routeMenuProps)}
    eventDays={eventDays} selectableDays={selectableDays} eventName={activity?.eventName}
    venueName={dayWithoutMap ? undefined : activity?.venueName ?? activeMap?.hall?.venue?.name}
    hallName={dayWithoutMap ? undefined : activity?.hallName ?? activeMap?.hall?.name}
    dayHoursLabel={dayHoursLabel} disabled={mapMenuDisabled}
    onMapChange={changeMapFromMenu} onDayWithoutMap={showDayWithoutMap}>
    {(!selectedDay || !eventDayHours) && deferrals.snapshot && <FieldEventSchedule startsAt={deferrals.snapshot.startsAt} endsAt={deferrals.snapshot.endsAt}
      scheduleRevision={deferrals.snapshot.scheduleRevision} canManage={deferrals.snapshot.canManage} onSave={async (startsAt, endsAt, expectedRevision) => {
        await deferrals.saveSchedule(startsAt, endsAt, expectedRevision);
        pollerRef.current?.recordLocalMutation();
      }} />}
    {tab !== 'differences' && routeVisit && <button type="button" className="field-event-menu__log" disabled={busy || batchBusy} onClick={() => {
      setEventMenuOpen(false);
      stopRoute();
    }}>{routeVisit.mode === 'practice' ? '结束演练' : '结束路线'}</button>}
    {tab === 'chat' && <div className="field-event-menu__chat-slot" ref={setChatRoomMembersTarget} />}
  </FieldEventMenu>;
  const topbar = <header className={`field-topbar${listPanel ? ' live-field-search-topbar' : ' live-field-chat-topbar'}`}
    onFocusCapture={() => setChromeHidden(false)}>
    {eventMenu}
    {!listPanel && eventHeading}
    {tab === 'chat' && <div className="live-field-chat-room-slot" ref={setChatRoomControlsTarget} />}
    {listPanel && <div className="live-field-task-search-slot" ref={tab === 'tasks' ? setRouteSearchTarget : undefined}>
      {!routeEditingTasks && <FieldSearchBox query={query} onQuery={value => { clearListFocus(); setQuery(value); }} compact />}
    </div>}
    <button type="button" className="field-icon-button" aria-label="现场设置" onClick={event => openSheet({ kind: 'settings' }, event.currentTarget)}><Settings size={21} /></button>
  </header>;

  function singleSettleCatalogImages(taskId: string | undefined, unallocatedItemId: string | undefined) {
    let sources: readonly (typeof rows)[number][] = [];
    if (taskId) {
      const singleTask = tasksById.get(taskId);
      const singleGroup = singleTask ? boothsById.get(fieldBoothTodoKey(singleTask)) : undefined;
      sources = [...(singleTask ? [singleTask] : []), ...(singleGroup?.rows.filter(row => row.taskId !== singleTask?.taskId) ?? [])];
    } else if (unallocatedItemId) {
      const unallocated = data?.snapshot.unallocatedItems?.find(item => item.id === unallocatedItemId);
      if (unallocated) {
        const byReceipt = dayRows.filter(row => states.get(row.taskId)?.boothPurchase?.id === unallocated.receiptId);
        sources = byReceipt.length ? byReceipt : dayRows.filter(row => row.boothCode === unallocated.boothCode
          && (!unallocated.hallName || row.hallName === unallocated.hallName));
      }
    }
    const bySource = new Map<string, ReturnType<typeof taskCatalogImages>[number]>();
    for (const image of sources.flatMap(row => taskCatalogImages(row))) {
      const source = image.path ? `path:${image.path}` : image.url ? `url:${image.url}` : '';
      if (source && !bySource.has(source)) bySource.set(source, image);
    }
    return [...bySource.values()];
  }

  function renderSheetAt(index: number): ReactNode {
    const entry = sheetStack[index];
    if (!entry) return null;
    return <MountedFieldSheet key={entry.id}>{targets => renderSheet(entry, index, targets)}</MountedFieldSheet>;
  }

  function renderSheet(entry: SheetEntry, index: number, {
    purchaseEditor, statusTarget, setStatusTarget, estimateTarget, setEstimateTarget, routeConfirmTarget, setRouteConfirmTarget,
    tempOrderAiExpanded, setTempOrderAiExpanded, tempOrderAiHasDraft, setTempOrderAiHasDraft,
  }: ReturnType<typeof useSheetEditorTargets>): ReactNode {
    const { sheet } = entry;
    const closeEntry = () => closeSheet(sheet);
    const entryMapDetail = baseMapDetailOpen && index === 0;
    const compactMapDetail = entryMapDetail && !isFreeMapSheet && mapSheetLevel === 'low';
    const routeOwnsEntrySheet = entryMapDetail && routeOwnsDetail(sheet);
    const showRouteSheetActions = routeOwnsEntrySheet && !compactMapDetail
      && (effectiveMapSheetLevel !== 'middle' || preferences.map.routeNavMiddlePlacement === 'sheet');
    const task = sheet && (sheet.kind === 'task' || sheet.kind === 'legacy-purchase' || sheet.kind === 'image') ? tasksById.get(sheet.id) : undefined;
    const imageViewerCategory = sheet?.kind === 'image' && (sheet.image === 'booth' || sheet.image === 'catalog') ? sheet.image : undefined;
    const taskState = task && states.get(task.taskId);
    if (imageViewerCategory && sheet.kind === 'image') {
      const groupId = sheet.groupId ?? (task && fieldBoothTodoKey(task));
      const group = groupId ? boothsById.get(groupId) : undefined;
      return <FieldImageViewer key={groupId ?? task?.taskId} scope={purchaseScope}
        entries={buildFieldImageGallery(group?.rows ?? (task ? [task] : []))} initialCategory={imageViewerCategory}
        onClose={closeEntry} restoreTo={entry.opener} />;
    }
    const focusedMarkBooth = sheet?.kind === 'mark' ? (sheet.boothId
      ? markBoothOptions.find(booth => booth.id === sheet.boothId)
      : activeBooth?.mapId === mapId ? markBoothOptions.find(booth => booth.mapId === mapId &&
        (booth.code === activeBooth.code || booth.aliases?.includes(activeBooth.code))) : undefined) : undefined;
    const locationRows = sheet?.kind === 'location' ? sheet.ids.flatMap(id => rows.find(row => row.taskId === id) ?? []) : [];
    const locationItems = locationRows.flatMap(row => {
      const version = states.get(row.taskId)?.version;
      return version ? [{ taskId: row.taskId, version }] : [];
    });
    const boothSheetEntry = sheet?.kind === 'booth' && sheet.chatBooth
      ? chatBooths.byKey.get(fieldChatBoothKey(sheet.chatBooth)) ?? sheet.chatBooth : undefined;
    const boothSheetStop = sheet?.kind === 'booth' ? sheet.routeTarget : undefined;
    const boothSheetGroupId = sheet?.kind === 'booth' ? boothSheetEntry?.groupId ?? sheet.groupId ?? (boothSheetStop &&
      [...boothsById.values()].find(({ task }) => task.boothIsMapped !== false && task.eventMapId === boothSheetStop.mapId && task.eventBoothId === boothSheetStop.boothId)?.id) : undefined;
    const boothSheetRows = sheet?.kind === 'booth'
      ? boothSheetGroupId ? boothsById.get(boothSheetGroupId)?.rows : boothSheetEntry || boothSheetStop ? undefined : rowsByBooth.get(sheet.code)
      : undefined;
    const boothSheetName = boothSheetRows?.find(row => row.boothName?.trim())?.boothName ?? boothSheetEntry?.boothName;
    const detailSheet = sheet?.kind === 'task' || sheet?.kind === 'booth' ? sheet : undefined;
    const detailRow = sheet?.kind === 'task' ? task : boothSheetRows?.[0];
    const detailGroup = detailRow ? boothsById.get(fieldBoothTodoKey(detailRow)) : undefined;
    const mapDetailIdentity = detailGroup?.id ?? (detailSheet?.kind === 'task' ? detailSheet.id : detailSheet?.code);
    const detailIds = detailGroup?.rows.map(row => row.taskId).sort() ?? [];
    const toolGroup = sheet?.kind === 'booth-tools' ? boothsById.get(sheet.groupId) : undefined;
    const detailAttempt = detailGroup && boothQueue.entries.get(detailGroup.id);
    const previewDetail = Boolean(routeOwnsEntrySheet && routeVisit?.mode === 'practice' || sheet?.kind === 'booth' && sheet.routePick);
    const detailWritable = !!detailGroup && !previewDetail && detailGroup.rows.every(row => canSavePurchase(states.get(row.taskId)));
    const legacyWithDraft = detailGroup?.rows.find(row => purchaseQueue.tasks.has(row.taskId));
    const canEditPurchase = detailWritable && !legacyWithDraft && (!detailAttempt || Boolean(detailAttempt.rejected));
    const canEditProducts = canEditPurchase && productEdits.ready;
    const hiddenDetailSections = preferences.hiddenDetailSections;
    const hidePurchaseSummary = !compactMapDetail && hiddenDetailSections.includes('purchase') && !detailSheet?.showPurchase &&
      (!detailSheet?.intent || detailSheet.intent === 'detail') && !legacyWithDraft && !detailAttempt?.rejected;
    const sectionOrder = preferences.detailOrder.filter(id => {
      if (!hiddenDetailSections.includes(id) || id === 'purchase' || (compactMapDetail && id === 'goods') || detailSheet?.revealSection === id) return true;
      if (id === 'deferral') return detailSheet?.showDeferral;
      if (id === 'comments') return detailSheet?.kind === 'task' ? Boolean(detailSheet.focusCommentId || detailSheet.showCommentFailure) : detailSheet?.focusComments;
      return false;
    });
    const detailProductEdits = detailGroup ? productEdits.forGroup(detailGroup, states) : undefined;
    const detailProductStatus = detailGroup ? productEdits.status(detailGroup) : undefined;
    const detailEditableProductKeys = detailGroup && new Set(
      fieldBoothProductGroups(boothRecordingRows(detailGroup.rows, states)).map(product => product.key));
    const editable = canWrite && Boolean(taskState);
    const purchaseEditable = canSavePurchase(taskState);
    const taskRecovery = taskState && purchaseQueue.tasks.get(taskState.taskId);
    const recoveredDraft = taskRecovery?.pending?.draft ?? taskRecovery?.draft;
    const purchaseSyncing = !!taskState && purchaseQueue.syncingTaskIds.has(taskState.taskId);
    const confirmedPurchase = taskState && syncedPurchases.get(taskState.taskId);
    const waitingForPurchaseRead = Boolean(taskState && confirmedPurchase?.version && BigInt(taskState.version) < BigInt(confirmedPurchase.version));
    const recovery: PurchaseEditorRecovery | undefined = taskState && (canSavePurchase(taskState) || taskRecovery) ? {
      draft: recoveredDraft,
      pending: Boolean(taskRecovery?.pending),
      pendingError: taskRecovery?.pending?.error,
      rejected: taskRecovery?.rejected?.error,
      offline: !online,
      persistDraft(input, previous) { return purchaseQueue.journal.saveDraft(taskState.taskId, previous?.id ?? operationId(), input, previous); },
      onRetry: purchaseQueue.retry,
      onReview: editable && taskRecovery?.rejected ? () => {
        try { purchaseQueue.journal.discardRejected(taskRecovery.rejected!); setWriteError(''); }
        catch (cause) { setWriteError(cause instanceof Error ? cause.message : '暂时无法更新本机记录。'); }
      } : undefined,
    } : undefined;
    let header: FieldDetailHeaderOptions | undefined;
    if (detailSheet && detailGroup) {
      const { task: anchor, rows: members } = detailGroup;
      const canEdit = canWrite && !previewDetail;
      const boothCircleName = members.find(row => row.boothName?.trim())?.boothName?.trim();
      const boothInfoUrl = members.map(row => resolveBoothInfoUrl(row)).find(Boolean) ?? null;
      const actions: FieldDetailHeaderOptions['actions'][number][] = [
        { label: '分享到聊天', icon: Share2, onSelect: () => share(anchor, 'booth') },
      ];
      if (boothInfoUrl) {
        actions.push({ label: '打开摊位链接', icon: ExternalLink, onSelect: () => {
          if (!openBoothInfoUrl(boothInfoUrl)) setNotice({ body: '此摊位暂无资讯链接' });
        } });
      }
      if (compactMapDetail) {
        const reveal = (section: MapDetailSection) => expandMapSheet(() => {
          if (visibleSheet.current !== detailSheet) return;
          flushSync(() => updateTopSheet(detailSheet, { ...detailSheet, revealSection: section }));
          const panel = root.current?.querySelector<HTMLElement>('.field-sheet[data-booth-detail]');
          const target = panel?.querySelector<HTMLElement>(section === 'comments' ? '.field-task-comments' : '.field-deferral-disclosure');
          if (!panel || !target) return;
          const toggle = section === 'deferral' && target.querySelector<HTMLButtonElement>('button[aria-expanded]');
          if (toggle && toggle.getAttribute('aria-expanded') === 'false') {
            toggle.focus({ preventScroll: true });
            toggle.click();
            return;
          }
          const top = panel.querySelector('.field-sheet-grip')?.getBoundingClientRect().bottom ?? panel.getBoundingClientRect().top;
          panel.scrollBy({ top: target.getBoundingClientRect().top - top - 6,
            behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
        });
        actions.unshift({ label: '评论', icon: MessageCircle, onSelect: () => reveal('comments') });
        if (preferences.deferral.enabled && !previewDetail && deferrals.snapshot) {
          actions.splice(1, 0, { label: '滞后', icon: Clock3, onSelect: () => reveal('deferral') });
        }
      }
      if (hidePurchaseSummary) actions.push({ label: '查看购买记录', icon: ClipboardList, onSelect: () => {
        updateTopSheet(detailSheet, { ...detailSheet, showPurchase: true });
        requestAnimationFrame(() => document.querySelector('.field-detail-sections .booth-purchase')?.scrollIntoView({ block: 'nearest' }));
      } });
      if (anchor.boothIsMapped !== false && anchor.eventMapId) actions.push({ label: '地图定位', icon: MapPin, onSelect: target => locateTask(anchor, target) });
      if (canEdit) {
        actions.push({ label: '编辑摊位与商品图', icon: Pencil, onSelect: () => openSheet({ kind: 'booth-tools', groupId: detailGroup.id, view: 'edit' }) },
          { label: '拍照', icon: Camera, onSelect: () => beginPhoto(detailIds[0]) });
        if (canManageEvent) actions.push({ label: '指派', icon: Users, onSelect: () => openSheet({ kind: 'booth-tools', groupId: detailGroup.id, view: 'assign' }) });
        if (activity && !selectedDayFrozen && anchor.eventMapId === mapId && anchor.boothIsMapped !== false) {
          actions.push({ label: '添加临时订单', icon: Plus, onSelect: () => {setActiveBooth({ mapId, code: anchor.boothCode }); openSheet({ kind: 'add' });} });
        }
        if (!compactMapDetail) {
          const quickRemove = inspectFieldBoothQuickRemove(members.map(row => states.get(row.taskId)));
          const viaTaskManagement = !quickRemove.allowed && (quickRemove.reason === 'transacted' || quickRemove.reason === 'pending_allocation');
          actions.push({ label: viaTaskManagement ? '删除该摊位（请到任务管理）' : '删除该摊位', icon: Trash2,
            disabled: busy || !quickRemove.allowed,
            title: quickRemove.message ?? undefined,
            onSelect: () => {
              if (!quickRemove.allowed) return;
              void groupAction(detailGroup, { type: 'remove' });
            } });
        }
      }
      const canLocateOnMap = anchor.boothIsMapped !== false
        && Boolean(anchor.eventMapId)
        && (!mapsLoaded || anchor.eventMapId === mapId || mapsById.has(anchor.eventMapId) || anchor.eventMapId === activity?.map.id);
      header = { subtitle: [anchor.hallName, [...new Set(members.map(row => row.customerName).filter(Boolean))].join(' ')].filter(Boolean).join(' · '),
        subtitleEnd: compactMapDetail ? <span className="field-detail-estimate" ref={setEstimateTarget} /> : undefined,
        status: <span ref={setStatusTarget} />,
        titleCode: anchor.boothCode,
        priority: priorityMode === 'off' ? undefined : highestPriority(members.map(row => row.priority)),
        titleCircleName: boothCircleName,
        titleHref: boothInfoUrl,
        onOpenTitleLink: url => {
          if (!openBoothInfoUrl(url)) setNotice({ body: '此摊位暂无资讯链接' });
        },
        onLocateBooth: canLocateOnMap ? () => locateDetailBooth(anchor) : undefined,
        actions };
    }

    return <FieldSheet stacked={index > 0}
      navigation={baseMapDetailOpen ? undefined : navigation} detailHeader={header} revealEditor={sheet.kind === 'mark'}
      headerAction={sheet.kind === 'add' && activity
        ? <span className="inline-flex" ref={guardSheetHeaderControls} data-no-swipe="">
          <TweetAiHeaderTrigger
            scene="expressive"
            expanded={tempOrderAiExpanded}
            hasDraft={tempOrderAiHasDraft}
            disabled={busy || batchBusy}
            onClick={() => setTempOrderAiExpanded(prev => !prev)}
          />
        </span>
        : sheet.kind === 'settings'
          ? <span className="inline-flex" ref={guardSheetHeaderControls} data-no-swipe=""><FieldSettingsAppearanceTrigger /></span>
          : undefined}
      title={detailGroup ? [detailGroup.task.boothCode, detailGroup.rows.find(row => row.boothName?.trim())?.boothName].filter(Boolean).join(' · ')
      : sheet.kind === 'task' ? '任务详情'
      : sheet.kind === 'booth' ? [sheet.code, boothSheetName].filter(Boolean).join(' · ')
        : sheet.kind === 'mark' ? '标记'
        : sheet.kind === 'booth-tools' ? sheet.view === 'edit' ? '编辑摊位与商品图' : sheet.view === 'product-images' ? '编辑商品图' : sheet.view === 'assign' ? '指派摊位' : '取消摊位任务'
        : sheet.kind === 'legacy-purchase' ? '核对旧购买记录'
        : sheet.kind === 'settings' ? '现场设置'
        : sheet.kind === 'add' ? '临时追加订单' : sheet.kind === 'image' ? sheet.image === 'actual' ? '实拍图' : '商品图'
          : sheet.kind === 'log' ? '操作记录' : sheet.kind === 'status' ? '现场状态' : sheet.kind === 'purchase-sync' ? syncLabel
          : sheet.kind === 'location' ? sheet.mode === 'day' ? '批量改日' : sheet.mode === 'booth' ? '编辑摊位' : '编辑摊位与商品图'
          : sheet.kind === 'settle' ? (sheet.mode === 'single' ? '单条核对与补正' : sheet.mode === 'allocation' ? '待分配商品' : sheet.scope === 'event' ? '汇总结算' : selectedDay ? '当日结算' : '购买结算')
          : '购买结算'}
      beforeClose={sheet.kind === 'settings' ? () => settingsExitGuardRef.current?.(() => { closeEntry(); }, 'close') ?? true : undefined}
      close={() => (!fieldMarks.busy && !mapMarks.busy ? closeEntry() : false)} restoreTo={entry.opener} label="现场操作"
      mapSheet={entryMapDetail ? { identity: mapDetailIdentity ?? mapId, level: effectiveMapSheetLevel, onLevel: setMapSheetLevel, control: mapSheetControl, onSubpanelChange: setMapSubpanelOpen,
        productRows: detailGroup?.summary.products.length ?? 0,
        dragMode: preferences.map.sheetDragMode, parkedHeightRef: mapSheetParkedHeight,
        onParkedChange: height => { mapSheetCoverHeight.current = height; } } : undefined} settingsList={sheet.kind === 'settings'}
      dragBody={sheet.kind === 'task' || sheet.kind === 'booth' || sheet.kind === 'settings' || sheet.kind === 'add' || sheet.kind === 'settle' || sheet.kind === 'legacy-purchase' || sheet.kind === 'log' || sheet.kind === 'status' || sheet.kind === 'purchase-sync'}
      dismissDisabled={busy || batchBusy || mapMarks.busy || fieldMarks.busy || settleBusy}>
      {errors}{capture}
      {showRouteSheetActions && <div className="live-field-route-sheet-actions">{routeNavigation}
        {routeVisit?.mode === 'live' && <span className="live-field-route-confirm-slot" ref={setRouteConfirmTarget} />}
      </div>}
      {sheet.kind === 'booth' && sheet.routePick && routeDraft && (!compactMapDetail || !detailGroup) && <button type="button" className="primary"
        disabled={routeDraft.stops.some(stop => stop.boothId === sheet.routePick?.boothId)} onClick={() => {
          if (sheet.routePick) addRouteStop(sheet.routePick);
          closeEntry();
        }}>{routeDraft.stops.some(stop => stop.boothId === sheet.routePick?.boothId) ? '已在路线中' : '追加到路线'}</button>}
      {sheet.kind === 'status' && pageFeedback}
      {sheet.kind === 'purchase-sync' && <section className="live-field-recovery" aria-label={syncLabel + '记录'}>
        {failedCount > 0 && <p className="field-notice" role="status">记录已保存在此设备，可继续处理其他任务。</p>}
        {completionEntries.length > 0 && <ul>{completionEntries.map(entry => {
          const group = boothsById.get(entry.groupId);
          return <li key={entry.id}>
            <strong>{entry.rows[0].boothCode} · {entry.completed ? '标记完成' : '取消完成'}</strong>
            <small>{entry.rejected ?? entry.error ?? (online ? '等待同步' : '待联网')}</small>
            {entry.rejected && <>
              {group && <button type="button" className="secondary" disabled={!canWrite || busy || batchBusy}
                onClick={() => void setBoothCompletion(group, entry.completed, entry.id)}>按当前任务重新提交</button>}
              <button type="button" className="text-button" onClick={() => void boothQueue.discardCompletion(entry.groupId, entry.id)
                .catch(() => setWriteError('暂时无法更新本机记录，请重试。'))}>采用服务器状态</button>
            </>}
          </li>;
        })}</ul>}
        {boothEntries.length > 0 && <ul>{boothEntries.map(entry => <li key={entry.id}>
          <button className="text-button" onClick={() => openSheet({ kind: 'booth', code: entry.rows[0].boothCode, groupId: entry.groupId })}>{entry.rows[0].boothCode}</button>
          <small>{entry.rejected ?? entry.error ?? (online ? '等待同步' : '待联网')}</small></li>)}</ul>}
        {recoveryRows.length > 0 ? <ul>{recoveryRows.map(([taskId, item]) => {
          const row = rows.find(candidate => candidate.taskId === taskId);
          const draft = item.pending?.draft ?? item.draft;
          const label = item.pending ? !online ? '待联网' : purchaseQueue.syncingTaskIds.has(taskId) ? '同步中'
            : item.pending.error ? '待重试' : '等待发送' : item.rejected ? '需核对' : '草稿';
          return <li key={taskId}>
            {row ? <button type="button" className="text-button" onClick={() => openSheet({ kind: 'legacy-purchase', id: taskId })}>{row.boothCode} · {row.itemName}</button>
              : <strong>购买记录</strong>}
            <small>{label}</small>
            {draft && <p>{row?.eventDay && `${row.eventDay} · `}数量 {draft.quantity || '—'} · 单价 {draft.price ? `¥${draft.price}` : '待补价'}</p>}
            {(item.pending?.error || item.rejected?.error) && <p>{item.pending?.error ?? item.rejected?.error}</p>}
            {draft?.note && <p>{draft.note}</p>}
          </li>;
        })}</ul> : !allBoothEntries.length && <p className="field-shared-empty" role="status">暂无待同步记录。</p>}
        {pendingCount > 0 && <button type="button" className="secondary" disabled={!online} onClick={() => { purchaseQueue.retry(); boothQueue.retry(); }}>立即同步</button>}
      </section>}
      {sheet.kind === 'settings' && <FieldSettingsPanel
        key={JSON.stringify([userId, teamId, eventId])}
        markDraftScopeKey={JSON.stringify([userId, teamId, eventId])}
        preferences={preferences} onChange={setPreferences}
        routeArrowStyle={routeArrowStyle} onRouteArrowStyleChange={setRouteArrowStyle}
        client={client} userId={userId}
        markCommands={markCommands} imagePreload={imagePreload}
        subpage={settingsSubpage} onSubpageChange={setSettingsSubpage}
        navigation={navigation}
        markExitGuardRef={settingsExitGuardRef} />}
      {sheet.kind === 'mark' && <div className="live-field-mark-sheet" data-field-park-nav="">
        <FieldMarkPanel halls={markHallOptions} booths={markBoothOptions} commands={markCommands.commands}
          initialHallId={focusedMarkBooth?.hallId ?? activeMap?.hall?.id}
          initialBoothId={focusedMarkBooth?.id} busy={fieldMarks.busy || mapMarks.busy}
          error={fieldMarks.error || mapMarks.error} onMark={submitMark} />
        {focusedMarkBooth && mapMarks.marks.some(mark => mark.userId === userId && mapBoothIds(focusedMarkBooth.code).includes(mark.boothId)) &&
          <button type="button" className="text-button" disabled={!online || mapMarks.busy || fieldMarks.busy} onClick={async () => {
            const ownMark = mapMarks.marks.find(mark => mark.userId === userId && mapBoothIds(focusedMarkBooth.code).includes(mark.boothId));
            if (!ownMark || !await mapMarks.setMarked(ownMark.boothId, false) || !mounted.current) return;
            pollerRef.current?.recordLocalMutation();
            setLastTaskMark(previous => previous?.eventId === eventId && previous.mapId === mapId &&
              previous.code === focusedMarkBooth.code ? undefined : previous);
            closeEntry();
          }}>取消我对 {focusedMarkBooth.code} 的标记</button>}
        <FieldTeamTools key={selectedDay ?? 'undated'} client={client} teamId={teamId} eventId={eventId} userId={userId} eventDay={selectedDay} />
      </div>}
      {sheet.kind === 'log' && <FieldTaskActivityLog client={client} userId={userId} teamId={teamId} eventId={eventId}
        onTask={id => openTask(id)} />}
      {sheet.kind === 'location' && (locationItems.length === sheet.ids.length && locationRows[0]
        ? <FieldTaskLocationEditor client={client} userId={userId} teamId={teamId} eventId={eventId} items={locationItems}
          sourceDay={locationRows[0].eventDay ?? null} dates={eventDays ?? []} lockedDates={progress?.frozenDays}
          lockLocation={locationItems.some(item => states.get(item.taskId)?.settlementFrozen || states.get(item.taskId)?.settlementLocationLocked)}
          boothCode={sheet.mode === 'day' ? undefined : locationRows[0].boothCode}
          images={sheet.mode === 'task' ? taskProductImages(locationRows[0]) : undefined} allowRemove={sheet.mode === 'booth'}
          removeBlockedReason={(() => {
            if (sheet.mode !== 'booth') return undefined;
            const locationRemoveGuard = inspectFieldBoothQuickRemove(locationItems.map(item => states.get(item.taskId)));
            return !locationRemoveGuard.allowed && locationRemoveGuard.reason !== 'settlement_locked' ? locationRemoveGuard.message : undefined;
          })()}
          onCancel={closeEntry} onSaved={type => {
            setSelected(null);
            setNotice({ body: type === 'remove' ? '摊位已移出当前清单。' : '任务调整已保存。' });
            finishBoothEdit(sheet, type === 'remove');
            void refreshAfterMutation();
          }} /> : <p className="field-notice" role="status">所选任务暂时无法读取。请刷新后重试。</p>)}
      {detailSheet && detailGroup && <FieldBoothDetailMedia key={detailGroup.id} scope={purchaseScope} rows={detailGroup.rows} showGallery={!hiddenDetailSections.includes('images')}
        revision={photoRevision + ':' + [...new Set(detailGroup.rows.map(row => states.get(row.taskId)?.boothPurchase?.id ?? ''))].join(',')}>
        {entryMapDetail && !hiddenDetailSections.includes('notes') && (effectiveMapSheetLevel === 'low' || effectiveMapSheetLevel === 'middle') && (
          <FieldRouteNoteBar scope={purchaseScope} rows={detailGroup.rows} boothKey={detailGroup.id} />
        )}
        <FieldDetailSections order={sectionOrder} sections={{
          goods: <FieldBoothProducts priorityMode={priorityMode} compact={compactMapDetail} scope={purchaseScope} rows={detailGroup.rows} states={states} edits={detailProductEdits}
            syncStatus={hidePurchaseSummary ? detailProductStatus : undefined}
            retrySync={() => productEdits.retry(detailGroup)} editableKeys={detailEditableProductKeys}
            onEdit={canEditProducts && !busy && !batchBusy
              ? (key, field, trigger) => purchaseEditor.current?.openProducts(key, field, trigger) : undefined}
            onStepQuantity={canEditProducts && !detailAttempt && !busy && !batchBusy
              ? (key, delta) => stepInlineQuantity(detailGroup, key, delta) : undefined} />,
          purchase: <>
            {legacyWithDraft && <button type="button" className="secondary" onClick={() => openSheet({ kind: 'legacy-purchase', id: legacyWithDraft.taskId })}>核对已有购买草稿</button>}
            {detailAttempt && <p className="field-notice" role="status">{detailAttempt.rejected ? '需核对 · ' + detailAttempt.rejected : '此摊位的购买记录已保存在本机，等待同步。'}</p>}
            {!hidePurchaseSummary && detailGroup.rows.some(row => states.get(row.taskId)?.boothPurchase?.pendingAllocation) && <p className="field-notice">已记录实购数量，客户归属待对照时分配。</p>}
            <FieldBoothPurchaseEditor ref={purchaseEditor} scope={purchaseScope} estimateTarget={compactMapDetail ? estimateTarget : null} hideSummary={hidePurchaseSummary} key={[detailGroup.id, detailSheet.intent, detailAttempt?.rejected && detailAttempt.id].join(':')}
              confirmTarget={showRouteSheetActions && routeVisit?.mode === 'live' ? routeConfirmTarget : null}
              getProductEdits={() => productEdits.forGroup(detailGroup, states)} hasPendingEdit={productEdits.hasPendingEdit}
              productEditStatus={detailProductStatus} retryProductEdits={() => productEdits.retry(detailGroup)}
              onProductEdit={(key, field, value, revision, versions) => productEdits.save(detailGroup, versions, key, field, value, revision)}
              flushProductEdits={() => productEdits.flush(detailGroup)}
              group={detailGroup} states={states} storageKey={groupDraftKey(detailGroup)} statusTarget={statusTarget}
              canEdit={canEditPurchase} productEditsReady={productEdits.ready}
              busy={busy || batchBusy} intent={detailSheet.intent} restoredDraft={detailAttempt?.draft} restoredOperationId={detailAttempt?.id}
              onSave={async (draft, id, versions, closeEditor) => {
                if (batchWriting.current || write.current) return false;
                batchWriting.current = true;
                setBatchBusy(true);
                try {
                  await storeBoothPurchase(detailGroup, draft, id, versions);
                } finally {
                  batchWriting.current = false;
                  if (mounted.current) setBatchBusy(false);
                }
                if (mounted.current) {
                  if (visibleSheet.current === sheet) {
                    closeEditor();
                    if (routeOwnsEntrySheet && routeVisit?.mode === 'live') advanceRecordedVisit(routeVisit);
                    else closeEntry();
                  }
                  setNotice({ body: '已记录摊位购买情况', signingTask: draft.outcome !== 'unavailable' && preferences.deferral.enabled ? detailIds[0] : undefined });
                }
                return true;
              }} />
          </>,
          notes: <FieldBoothNotes scope={purchaseScope} rows={detailGroup.rows} />,
          images: <FieldBoothImages scope={purchaseScope} rows={detailGroup.rows} />,
          comments: <FieldTaskComments client={client} userId={userId} teamId={teamId} eventId={eventId}
            taskId={detailIds[0]} taskIds={detailIds} imageJobs={commentImages} canWrite={!previewDetail && online && Boolean(data?.snapshot.canWrite) && !readError}
            booths={chatBooths.entries} onSearchBooths={searchRemoteChatBooths} eventDay={selectedDay} preferredBoothMapId={dayWithoutMap ? undefined : mapId}
            focusImageFailure={detailSheet.kind === 'task' && detailSheet.showCommentFailure}
            focusCommentId={detailSheet.kind === 'task' ? detailSheet.focusCommentId : undefined}
            focusTaskId={detailSheet.kind === 'task' ? detailSheet.id : undefined}
            autoFocusComposer={detailSheet.kind === 'booth' && detailSheet.focusComments} />,
          deferral: preferences.deferral.enabled && !previewDetail && deferrals.snapshot && <FieldDeferralDisclosure reveal={detailSheet.showDeferral}>
            {deferralPanel(detailGroup.task, true)}</FieldDeferralDisclosure>,
        }} />
      </FieldBoothDetailMedia>}
      {sheet.kind === 'task' && !detailGroup && <p className="field-shared-empty">此摊位的任务暂时无法读取。</p>}
      {sheet.kind === 'booth' && !detailGroup && <div className="field-task-list">
        <p className="field-shared-empty">{sheet.routeTarget && !routeBoothCode(sheet.routeTarget) ? '原摊位已不在这份地图。'
          : data ? '此摊位没有共享需求。' : '正在读取共享需求…'}</p>
        {!previewDetail && canWrite && !selectedDayFrozen && activity && (!sheet.routeTarget || routeBoothCode(sheet.routeTarget)) &&
          (!boothSheetEntry || boothSheetEntry.mapId === mapId) && <button className="secondary" onClick={() => {
          setActiveBooth({ mapId, code: sheet.code }); openSheet({ kind: 'add' });
        }}>为此摊位添加临时订单</button>}
      </div>}
      {sheet.kind === 'legacy-purchase' && task && taskState && (waitingForPurchaseRead
        ? <p role="status">正在读取已同步的购买记录…</p>
        : <FieldPurchaseEditor key={task.taskId} task={task} state={taskState} intent="detail" canEdit={purchaseEditable}
          busy={busy || purchaseSyncing} recovery={recovery} preparingMark={preparingMark}
          onSave={(command, draft) => void savePurchaseForRoute(command, draft)} />)}
      {sheet.kind === 'booth-tools' && toolGroup && <div className="live-field-form">
        {sheet.view === 'edit' && <>
          <button type="button" className="secondary" onClick={() => openSheet({ kind: 'location', mode: 'booth', ids: toolGroup.rows.map(row => row.taskId) })}>编辑整个摊位</button>
          {fieldBoothProductGroups(toolGroup.rows).map((product, _, products) => <button type="button" className="secondary" key={product.key}
            onClick={() => openSheet({ ...sheet, view: 'product-images', productKey: product.key })}>{product.name}{products.some(other => other.key !== product.key && other.name === product.name)
              ? '（' + fieldMoney(product.unitPriceMinor) + '/' + product.unitLabel + '）' : ''} · 商品图</button>)}
        </>}
        {sheet.view === 'product-images' && fieldBoothProductGroups(toolGroup.rows).filter(product => product.key === sheet.productKey).map(product =>
          <FieldProductImageEditor key={product.key} scope={purchaseScope} product={product}
            boothVersions={Object.fromEntries(toolGroup.rows.map(row => [row.taskId, states.get(row.taskId)?.version ?? '']))}
            disabled={!canWrite} onCancel={closeEntry}
            onSaved={() => { void refreshAfterMutation(); finishBoothEdit(sheet); setNotice({ body: '商品图已保存' }); }} />)}
        {sheet.view === 'assign' && states.has(toolGroup.task.taskId) && <FieldTaskAssignment
          key={toolGroup.id} state={{ ...states.get(toolGroup.task.taskId)!, assigneeIds: [...new Set(toolGroup.rows.flatMap(row => states.get(row.taskId)?.assigneeIds ?? []))] }}
          members={assignmentMembers} busy={busy} onSave={command => void groupAction(toolGroup, { type: 'assign', assigneeIds: command.assigneeIds })} />}
        {sheet.view === 'cancel' && <button type="button" className="primary" disabled={!canWrite || busy} onClick={() => void groupAction(toolGroup, { type: 'cancel' })}>确认取消 {toolGroup.task.boothCode} 尚未完成的任务</button>}
        <button type="button" className="text-button" onClick={closeEntry}>返回摊位详情</button>
      </div>}
      {sheet.kind === 'image' && task && sheet.image === 'actual' &&
        <FieldPhotoGallery client={client} teamId={teamId} eventId={eventId} userId={userId} taskId={task.taskId} />}
      {sheet.kind === 'image' && task && sheet.image === 'product' &&
        <FieldDemandGallery client={client} teamId={teamId} eventId={eventId} userId={userId} images={taskProductImages(task)} label="商品图" />}
      {sheet.kind === 'add' && activity && <FieldTemporaryOrder
        key={userId}
        client={client}
        userId={userId}
        teamId={teamId}
        eventId={eventId}
        activity={activity}
        hallId={activeMap?.hall?.id}
        joinedBooths={joinedBooths}
        boothCode={activeBooth?.mapId === mapId ? activeBooth.code : undefined}
        busy={busy}
        canManageEvent={Boolean(canManageEvent)}
        revision={progress?.revision}
        boothMetaIndex={temporaryBoothMetaIndex}
        authoritativeBoothIds={temporaryTaskBackedBoothIds}
        customerCandidates={temporaryCustomerStats.names}
        customerTaskCounts={temporaryCustomerStats.counts}
        getBoothExistingProducts={getTemporaryBoothProducts}
        aiExpanded={tempOrderAiExpanded}
        onAiExpandedChange={setTempOrderAiExpanded}
        onAiDraftStateChange={setTempOrderAiHasDraft}
        onSave={command => save(command, true)}
        onSaveItem={saveTemporaryOrderItem}
        onBatchFinished={finishTemporaryOrderBatch}
        onBusyChange={handleTemporaryBusyChange}
      />}
      {sheet.kind === 'settle' && (
        sheet.mode === 'single' ? <FieldSingleReconciliationDrawer client={client} userId={userId} teamId={teamId} eventId={eventId}
          eventDay={selectedDay} taskId={sheet.taskId} unallocatedItemId={sheet.unallocatedItemId}
          revision={progress?.revision} eventDays={eventDays} onRevision={refreshAfterMutation} onBusyChange={setSettleBusy}
          onEditTask={canWrite ? id => openSheet({ kind: 'location', mode: 'task', ids: [id] }) : undefined}
          onOpenAllocation={() => openSheet({ kind: 'settle', scope: 'day', mode: 'allocation' })}
          catalogImages={singleSettleCatalogImages(sheet.taskId, sheet.unallocatedItemId)} mediaScope={purchaseScope} />
        : sheet.mode === 'allocation' ? <FieldAllocationDrawer client={client} userId={userId} teamId={teamId} eventId={eventId}
          day={selectedDay} revision={progress?.revision} onSaved={refreshAfterMutation} />
        : <FieldSettlementReview client={client} userId={userId} teamId={teamId} eventId={eventId}
          revision={progress?.revision} eventDay={sheet.scope === 'day' ? selectedDay : undefined} focusTaskId={sheet.taskId}
          scope={sheet.scope} allowScopeSwitch={Boolean(selectedDay)} eventDays={eventDays} onRevision={refreshAfterMutation} onBusyChange={setSettleBusy}
          onEditTask={canWrite ? id => openSheet({ kind: 'location', mode: 'task', ids: [id] }) : undefined}
          onEditBooth={canWrite ? ids => openSheet({ kind: 'location', mode: 'booth', ids }) : undefined} />
      )}
      {renderSheetAt(index + 1)}
    </FieldSheet>;
  }

  return <FieldNavDialogs.Provider value={{ page: root, setDialogs: setNavDialogs, active: sheet ? undefined : navDialogs.at(-1) }}>
  <div className="field-page live-field-page" ref={root} data-ui-root="" data-ui-scene="expressive" data-panel={tab} data-route-editing={routeEditingTasks || undefined}
    data-map-sheet-level={baseMapDetailOpen ? effectiveMapSheetLevel : undefined} data-map-chrome-hidden={mapControlsHidden || undefined}
    data-route-style-open={routeStyleOpen || undefined}
    data-sheet-navigation={sheet && !baseMapDetailOpen && !hideNavigation || undefined}
    data-chat-keyboard={chatKeyboardVisible || undefined} data-sheet-keyboard={sheet && (viewportBounds?.keyboardVisible || coveredNavigation) || undefined}
    data-map-keyboard={mapKeyboardVisible || undefined} data-nav-keyboard={coveredNavigation || undefined}
    data-compact-viewport={tab === 'chat' && viewportBounds?.compactViewport || undefined}
    style={{ '--live-field-map-middle-height': preferences.map.mapSheetMiddlePercent + '%' } as CSSProperties}>
    <div className="field-frame" data-chrome-hidden={!sheet && !routeEditingTasks && tab !== 'chat' && tab !== 'map' && !eventMenuOpen && chromeHidden}>
      <div className="live-field-workspace" inert={Boolean(sheet && !mapAvailable) || navDialogs.length > 0}>
      {tab === 'chat' && topbar}
      <main className="field-main" ref={mainViewport} data-panel={tab}
        onScroll={event => {
          const main = event.currentTarget;
          if (routeEditingTasks || tab === 'chat' || tab === 'map' || event.target !== main) return;
          const hidden = moveFieldChromeScroll(chromeScroll.current, main.scrollTop, main.scrollHeight - main.clientHeight);
          if (hidden !== undefined && !document.activeElement?.matches(fieldEditableTarget)) setChromeHidden(hidden);
        }} onFocusCapture={event => { if (event.target.matches(fieldEditableTarget)) setChromeHidden(false); }}>
        {listPanel && topbar}
        {tab !== 'map' && (tab === 'chat' ? pageStatus && <button type="button" className="live-field-status-bar" title={pageStatus}
          onClick={event => openSheet({ kind: 'status' }, event.currentTarget)}><span role="status">{pageStatus}</span> · 查看详情</button>
          : <>{pageFeedback}{!sheet && errors}{!sheet && capture}</>)}
        {tab !== 'map' && (queueHasAttention || (tab === 'tasks' && (recoveryRows.length > 0 || boothEntries.length > 0))) && purchaseSyncButton}
        <section className="live-field-map-panel" aria-label="活动地图" hidden={tab !== 'map'}>
          {activity && !dayWithoutMap ? <FieldMapViewport key={activity.map.id} map={activity.map} background={activity.background}
            active={tab === 'map'} controlsVisible={!mapControlsHidden && !mapSearch && (!baseMapDetailOpen || mapAvailable)}
            showZoomButtons={preferences.map.showZoomButtons}
            controlsCorner={preferences.map.mapControlsCorner}
            locateDragMode={preferences.map.locateDragMode}
            routeStopAlreadyOpen={routeStopAlreadyOpen}
            routeStopKey={routeVisit && locateRouteIndex !== undefined ? `${routeVisit.route.id}:${routeVisit.mode}:${locateRouteIndex}` : undefined}
            routeNav={routeVisit && routeNavPlacement.mapCorner ? {
              corner: routeNavPlacement.mapCorner,
              canPrev: canStepRoutePrev,
              canNext: canStepRouteNext,
              onPrev: () => stepRoute(-1),
              onNext: () => stepRoute(1),
              disabled: busy || batchBusy,
            } : undefined}
            zoomRule={activity.map.zoomRule} joinedBooths={joinedBooths} tone={() => 'empty'}
            highlight={mapHighlight} route={routeViewport} backgroundOpacity={preferences.map.backgroundOpacity / 100}
            showPrefixOverride={preferences.map.boothPrefix === 'template' ? undefined : preferences.map.boothPrefix === 'show'}
            requestCount={code => rowsByBooth.get(code)?.length ?? 0}
            requestLabel={(code, count) => {
              const booth = mapBoothEntry(code);
              return [booth?.boothName, `${count} 项需求`].filter(Boolean).join('，');
            }}
            focusCode={activeBooth?.mapId === mapId ? activeBooth.code : undefined}
            focusAliases={activeBooth?.mapId === mapId ? activeBooth.aliases : undefined}
            activeCodes={mapActiveBoothCodes}
            focusRevision={mapFocus.revision}
            focusReadableRevision={
              mapFocus.readableRevision > 0
              && mapFocus.readableRevision === mapFocus.revision
              && mapFocus.readableMapId === mapId
              && activeBooth?.mapId === mapId
                ? mapFocus.readableRevision
                : 0
            }
            resetRevision={mapResetRevision} detailLevel={baseMapDetailOpen ? effectiveMapSheetLevel : undefined} searchOpen={mapSearch}
            sheetDragMode={preferences.map.sheetDragMode} freeSheetHeightRef={mapSheetCoverHeight}
            boothProductRows={code => {
              if (routeVisit) {
                const liveOpts = activeRouteLiveOptions ?? routeLiveOptions(routeVisit.mode);
                const matched = routeVisit.route.stops.some((stop, stopIndex) =>
                  routeBoothCode(stop) === code
                    && (routeVisit.mode !== 'live' || !isLiveRouteStopSkipped(stop, stopIndex, liveOpts)));
                if (!matched) return undefined;
              }
              const booth = mapBoothEntry(code);
              if (!booth) return undefined;
              return (booth.groupId && boothsById.get(booth.groupId)?.summary.products.length) || 0;
            }}
            onLocateCurrentRouteStop={routeVisit && locateRouteIndex !== undefined ? trigger => showRouteStop({ ...routeVisit, index: locateRouteIndex }, trigger) : undefined}
            onBackgroundTap={!routeDisplayed || baseMapDetailOpen ? toggleMapChrome : undefined} onMapInteraction={() => setMapChromeHidden(false)}
            onBoothSingle={openMapCell}
            onBoothDouble={(code, target) => routeDisplayed ? openMapCell(code, target) : performMapBooth(code, preferences.map.gestures.double, target)}
            onBoothHold={(code, target) => routeDisplayed ? openMapCell(code, target) : performMapBooth(code, preferences.map.gestures.hold, target)} />
            : <div className="live-field-map-loading">
              {dayWithoutMap ? <p role="status">这一天暂无可显示的地图。可从「待办」查看任务。</p>
                : mapError ? <p role="alert">{mapError} <button className="text-button" onClick={onRetryMap}>重试</button></p>
                  : <p role="status">正在读取地图…</p>}
            </div>}
          <div className="live-field-map-overlay" inert={mapControlsHidden}>
            <header className="live-field-map-header">
              {tab === 'map' && eventMenu}
              {routeDisplayed ? <FieldRouteArrowSettings
                routeName={routeDisplayed.name}
                progress={routeProgress}
                practice={Boolean(routeVisit?.mode === 'practice' && routeStop)}
                editable={canEditRouteStyle}
                open={routeStyleOpen}
                onOpenChange={handleRouteStyleOpenChange}
                value={effectiveRouteArrowStyle}
                mode={capsuleMode}
                visibility={displayedRouteRecord?.visibility ?? 'shared'}
                usePersonalStyle={displayedUsePersonalStyle}
                toggleDisabled={cloudRoutes.saving}
                onTogglePersonalStyle={checked => void toggleActiveRoutePersonalStyle(checked)}
                onEditRoute={editActiveDisplayedRoute}
                onOpenPersonalSettings={openPersonalRouteSettings}
                draftIntrinsicStyle={displayedIntrinsicStyle}
                matchesPersonalDefault={matchesPersonalDefaultStyle}
                onLoadPersonalDefault={loadDraftPersonalDefaultStyle}
                saveNotice={routeStyleNotice}
                onPatch={patchDraftRouteStyle} />
                : <FieldMapSearchBar open={mapSearch} query={mapQuery} onOpen={() => { if (baseMapDetailOpen) clearSheets(); setEventMenuOpen(false); setMapSearch(true); }}
                  onQuery={setMapQuery} onClose={closeMapSearch} />}
              <div className="live-field-map-header-actions">
                {!mapSearch && !eventMenuOpen && !routeDraft && routeVisit?.mode !== 'practice' && !!markHallOptions.length &&
                  <button type="button" className="field-icon-button" aria-label="标记" title="标记"
                    onClick={event => openSheet({ kind: 'mark' }, event.currentTarget)}><MapPin size={20} aria-hidden="true" /></button>}
                <button type="button" className="field-icon-button" aria-label="现场设置" onClick={event => openSheet({ kind: 'settings' }, event.currentTarget)}><Settings size={21} /></button>
              </div>
            </header>
            {!mapSearch && !eventMenuOpen && <div className="live-field-map-context">
              {(pageStatus || queueHasAttention) && <button type="button" className="live-field-map-context-button" title={pageStatus || queueTitle}
                onClick={event => openSheet({ kind: queueHasAttention ? 'purchase-sync' : 'status' }, event.currentTarget)}>
                <RotateCw size={15} /><span>{queueHasAttention ? syncLabel : pageStatus}</span></button>}
              {!routeVisit && (loadingRoute ? <div className="live-field-route-preview-actions">
                <span role="status">正在准备路线…</span><button type="button" className="text-button" onClick={stopRoute}>取消</button>
              </div> : routeDraft ? <div className="live-field-route-preview-actions">
                <span>{routeDraft.stops.length} 站</span>
                <button type="button" className="secondary" onClick={() => chooseTab('tasks')}>编辑顺序</button>
                <button type="button" className="primary" disabled={!routeDraft.stops.length || activity?.map.id !== routeDraft.mapId}
                  onClick={() => startRoute(routeDraft, 'practice')}>演练</button>
              </div> : null)}
              {activity && mapError && <p className="field-error" role="alert">{mapError} <button className="text-button" onClick={onRetryMap}>重试</button></p>}
              {activity && !mapError && backgroundError && <p className="field-background-note" role="status">{backgroundError} {onRetryBackground && <button type="button" className="text-button" onClick={onRetryBackground}>重试底图</button>}</p>}
              {activity && !mapError && !backgroundError && backgroundLoading && <p className="field-background-note" role="status">正在加载底图…</p>}
            </div>}
          </div>
          {tab === 'map' && mapSearch && <FieldMapSearchResults groups={mapGroups} emptyBooths={mapEmptyBooths} query={mapQuery}
            renderCard={group => card(group, true)} boothForGroup={boothForMapSearchGroup}
            filterContext={mapSearchFilterContext} hasRoute={mapSearchHasRoute}
            onOpenEmpty={openMapBooth} onClose={closeMapSearch}>
            {selected && <div className="live-field-list-tools"><span>已选 {selectedBoothCount} 个摊位 · {selected.size} 项需求</span>
              <button type="button" className="text-button" onClick={endSelection}>结束多选</button></div>}
            {combinedDemand()}
          </FieldMapSearchResults>}
        </section>
        <section hidden={tab !== 'tasks'} className="field-task-section" aria-label={routeDraft ? '编辑路线' : inDeferred ? '滞后任务' : '待办任务'}>
          {routeDraft ? <FieldRouteEditor draft={routeDraft} maps={dayMaps} groups={routeGroups.byMap.get(routeDraft.mapId) ?? []}
            scope={{ client, teamId, eventId, userId }} resolveBooth={resolveRouteBooth} searchTarget={routeSearchTarget} footerTarget={routeFooterTarget}
            onName={name => updateRouteDraft(current => ({ ...current, name }))} onMapChange={changeRouteHall}
            onAdd={addRouteStop} onRemove={ids => updateRouteDraft(current => ({ ...current, stops: current.stops.filter(stop => !ids.includes(stop.boothId)) }))}
            onOrder={stops => updateRouteDraft(current => ({ ...current, stops }))}
            onOpenBooth={(stop, target) => openSheet(routeBoothSheet(stop), target)} onSave={() => void saveRouteDraft()}
            onCancel={() => { if (cloudRoutes.saving) return; setRouteDraft(undefined); setRouteVisit(undefined); setRouteError(''); }}
            onPreview={() => chooseTab('map')}
            originalVisibility={editingOriginalVisibility}
            canManageVisibility={canManageRouteVisibility}
            canDelete={canDeleteRoutes}
            saving={cloudRoutes.saving}
            personalDefaultStyle={routeArrowStyle}
            onVisibilityChange={visibility => updateRouteDraft(current => ({ ...current, visibility }))}
            onStyleChange={patchDraftRouteStyle}
            onLoadPersonalDefault={loadDraftPersonalDefaultStyle}
            onTogglePersonalStyle={usePersonalStyle => updateRouteDraft(current => ({ ...current, usePersonalStyle }))}
            onDuplicate={!routeDraft.isNew ? () => duplicateRoute(routeDraft) : undefined}
            onDelete={!routeDraft.isNew && canDeleteRoutes ? () => void deleteEditingRoute() : undefined}
            error={routeError || (!useCloudRoutes && localRouteLibrary.storageFailed ? '此设备暂时无法读取路线存储。' : undefined)} /> : <>
          {preferences.deferral.enabled && deferrals.error && <p className="field-notice" role="status">{deferrals.error}</p>}
          {commentSearchError}
          {selected && <div className="live-field-list-tools"><span>已选 {selectedBoothCount} 个摊位 · {selected.size} 项需求</span>
            {!inDeferred && eventDays && eventDays.length > 1 && <button type="button" className="secondary"
              disabled={busy || !canWrite || !selected.size || [...selected].some(id => states.get(id)?.settlementFrozen
                || states.get(id)?.settlementLocationLocked || !dayRows.some(row => row.taskId === id))}
              onClick={event => openSheet({ kind: 'location', ids: [...selected], mode: 'day' }, event.currentTarget)}>批量改日</button>}
            <button type="button" className="text-button" onClick={endSelection}>结束多选</button></div>}
          {combinedDemand()}
          <div className="field-list-motion" data-list-content="tasks">
          {todoFocus && !todoFocusId && <div className="live-field-booth-empty-focus" ref={todoFocusTarget} tabIndex={-1}>
            <p role="status">{data ? `摊位 ${todoFocus.code} 暂无共享任务。` : `正在读取摊位 ${todoFocus.code} 的任务…`}</p>
            <button type="button" className="text-button" onClick={() => setFocusedTodoBooth(undefined)}>取消定位</button>
          </div>}
          <FieldTodoRows groups={visibleBooths} renderCard={card} focusedId={todoFocusId} focusTarget={todoFocusTarget} />
          {shownReminders.length > 0 && <section className="field-task-list live-field-reminders" aria-label="其他日期的返摊提醒">
            <h3>其他日期的返摊提醒</h3>
            {shownReminders.map(row => <article key={row.deferralId ?? row.taskId} data-field-reminder={row.taskId} className="field-difference-card">
              <strong>{row.boothCode} · {row.itemName}</strong>
              <span>{tokyoDeferralTime.format(new Date(row.dueAt))} · {row.audienceLabel}</span>
              {row.signingNote && <p>{row.signingNote}</p>}
              {row.canEdit && row.boothId && <button className="text-button" disabled={!online} onClick={() => {
                void deferrals.resolveBooth({ taskId: row.taskId, eventBoothId: row.boothId!, eventDay: row.eventDay }, 'cancelled', row.revision)
                  .then(() => pollerRef.current?.recordLocalMutation())
                  .catch(cause => setWriteError(cause instanceof Error ? cause.message : '暂时无法取消返摊。'));
              }}>取消返摊</button>}
            </article>)}
          </section>}
          {!visibleBooths.length && !shownReminders.length && !todoFocus && <p className="field-empty" role="status">{!data && !readError ? '正在读取共享任务…'
            : commentSearch.loading ? '正在搜索评论…' : inDeferred && !searchTerms.length && purchaseFilterEmpty ? '没有滞后任务' : '没有符合条件的待办'}</p>}
          </div>
          {canWrite && !selectedDayFrozen && activity && !dayWithoutMap && !inDeferred && !selected && <button type="button" className="live-field-add" aria-label="添加临时订单"
            onClick={event => { setActiveBooth(undefined); openSheet({ kind: 'add' }, event.currentTarget); }}><Plus size={24} /></button>}
          </>}
        </section>
        <section hidden={tab !== 'differences'} className="field-differences" aria-label="购买对照">
          <MobileReconciliationPanel
            active={tab === 'differences'}
            client={client}
            userId={userId}
            teamId={teamId}
            eventId={eventId}
            eventDay={selectedDay}
            dayName={dayName}
            revision={progress?.revision}
            canWrite={canWrite}
            frozen={Boolean(selectedDayFrozen || progress?.finalized)}
            loaded={Boolean(data)}
            hasProgress={Boolean(progress)}
            dayRows={dayRows}
            comparisonRows={comparisonRows}
            comparisonStrictIds={comparisonStrictIds}
            comparisonUnallocatedAll={comparisonUnallocatedAll}
            comparisonUnallocatedItems={comparisonUnallocatedItems}
            states={displayedStates}
            comparisonKinds={comparisonKinds}
            comparisonFilters={comparisonFilters}
            comparisonOptions={comparisonOptions}
            comparisonScoped={comparisonScoped}
            comparisonScope={comparisonScope}
            displayedProgress={displayedProgress}
            comparisonVenueForHall={comparisonItemVenue}
            comparisonFocus={comparisonFocus}
            comparisonFocusId={comparisonFocusId}
            comparisonFocusTarget={comparisonFocusTarget}
            onClearComparisonFocus={() => setFocusedComparisonBooth(undefined)}
            commentSearchLoading={commentSearch.loading}
            commentSearchError={commentSearchError}
            onChangeFilters={changeComparisonFilters}
            onOpenShare={target => setComparisonShareTarget(target ?? {})}
            onOpenSettlement={opener => openSheet({ kind: 'settle', scope: 'day', mode: 'settlement' }, opener)}
            onOpenAllocation={opener => openSheet({ kind: 'settle', scope: 'day', mode: 'allocation' }, opener)}
            onOpenItem={(target, opener) => openSheet({ kind: 'settle', scope: 'day', mode: 'single', ...target }, opener)}
            onRevision={refreshAfterMutation}
          />
        </section>
        <section hidden={tab !== 'chat'} className="live-field-chat-panel" aria-label="活动聊天">
          <FieldChat client={client} teamId={teamId} eventId={eventId} userId={userId}
            eventDay={chatDay} onImageFailureChange={setChatImageFailure} roomControlsTarget={chatRoomControlsTarget} roomMembersTarget={chatRoomMembersTarget}
            requestedRoomId={reminderRoom ?? location.chatRoomId}
            requestedMessage={requestedMessage} onRequestedMessageConsumed={() => setRequestedMessage(undefined)}
            booths={chatBooths.entries} onSearchBooths={searchRemoteChatBooths} preferredBoothMapId={dayWithoutMap ? undefined : mapId} markHalls={markHalls}
            onMarkOpen={locateMapMark}
            onBoothOpen={openChatBooth} resolveBoothReference={resolveBoothReference} onBoothMessages={rememberBoothMentions}
            onRequestedRoomConsumed={reminderRoom ? () => setReminderRoom(undefined) : undefined}
            sharedTask={sharedTask} onSharedTaskConsumed={() => setSharedTask(undefined)}
            sharedDraft={sharedDraft} onSharedDraftConsumed={() => setSharedDraft(undefined)}
            onTaskOpen={(id, referenceKind) => openTask(id, undefined, referenceKind)} taskHref={(id, referenceKind) => {
              const row = tasksById.get(id);
              return row ? eventFieldHash({ teamId, eventId, mapId: row.eventMapId || mapId, taskId: id, taskReferenceKind: referenceKind }) : undefined;
            }} active={tab === 'chat'} onMention={message => enqueueReminder({ id: message.id, body: message.body || '打开聊天查看消息',
              tab: 'chat', roomId: message.roomId, sender: message.authorName })} />
        </section>
      </main>
      {routeEditingTasks && <div className="live-field-route-footer" ref={setRouteFooterTarget} hidden={coveredNavigation} />}
      {deferredReminder ? <div className="live-field-notice" role="status">
        <button type="button" onClick={() => {
          setReminderTask(deferredReminder.taskId ? { id: deferredReminder.taskId } : undefined);
          showDeferred();
          dismissReminder(deferredReminder.id);
        }}>{deferredReminder.body}</button>
        <button type="button" className="text-button" onClick={() => dismissReminder(deferredReminder.id)}>关闭</button>
      </div> : notice && <div className="live-field-notice" role="status">
        <span>{notice.body}</span>
        {notice.signingTask && <button type="button" onClick={() => {
          if (write.current || !notice.signingTask) return;
          openSheet({ kind: 'task', id: notice.signingTask, intent: 'detail', showDeferral: true });
          setNotice(undefined);
        }}>安排返摊</button>}
        <button type="button" className="text-button" onClick={() => setNotice(undefined)}>关闭</button>
      </div>}
      </div>
      <nav ref={navigation} className="field-bottom-nav live-field-nav" hidden={hideNavigation} inert={baseMapDetailOpen || mapControlsHidden}
        aria-label="现场导航" onFocusCapture={() => setChromeHidden(false)}
        onContextMenu={event => event.preventDefault()}
        style={{ gridTemplateColumns: 'repeat(' + activeNav.length + ',1fr)' }}>
        {activeNav.map(({ tab: item }) => {
          const trigger = preferences.deferral.enabled && item === preferences.deferral.trigger.tab ? preferences.deferral.trigger.gesture : undefined;
          const selectTab = () => selectFromNavigation(item);
          const toggleDeferred = () => showDeferred(true);
          const button = (onSelect = selectTab, suppressNextMap = false) => <NavigationButton key={item} tab={item} current={item === tab} deferred={inDeferred}
            trigger={sheet ? undefined : trigger} onSelect={onSelect} onDeferred={toggleDeferred}
            onNextMap={!sheet && !suppressNextMap && item === 'map' && !routeDisplayed && (orderedMaps.length > 1 || dayWithoutMap && orderedMaps.length > 0) ? selectNextFieldMap : undefined} />;
          if (sheet || item !== tab) return button();
          if (item === 'map') return <FieldMapNavMenu key={item}
            maps={maps} selectedMapId={dayWithoutMap ? undefined : mapId} selectedDay={selectedDay}
            eventDays={eventDays} selectableDays={selectableDays} disabled={mapMenuDisabled}
            {...routeMenuProps}
            activeRoute={routeVisit ? {
              name: routeVisit.route.name,
              practice: routeVisit.mode === 'practice',
              onStop: stopRoute,
              stopDisabled: busy || batchBusy,
            } : undefined}
            onMapChange={changeMapFromMenu} onDayWithoutMap={showDayWithoutMap}
            onHold={trigger === 'hold' ? toggleDeferred : undefined}
            onOpen={() => {
              setEventMenuOpen(false);
              if (mapSearch) closeMapSearch();
              setChromeHidden(false);
            }}>{(openMenu, menuOpen) => button(openMenu, menuOpen)}</FieldMapNavMenu>;
          if (!listPanel) return button();
          const menu = <FieldPurchaseFilterMenu key={item} label={'筛选' + nav[item].label}
            statusFilter={purchaseFilter}
            nativeTap={trigger !== 'double'} onHold={trigger === 'hold' ? toggleDeferred : undefined}
            onToggleStatus={key => { clearListFocus(); setPurchaseFilter(current => cyclePurchaseStatusFilter(current, key)); }}
            onClearStatus={() => { clearListFocus(); setPurchaseFilter(undefined); }}
            deferred={item === 'tasks' && preferences.deferral.enabled && !routeDraftState ? {
              active: inDeferred,
              count: deferredSummary.count,
              dueCount: deferredSummary.dueCount,
              onToggle: toggleDeferred,
            } : undefined}
            mine={item === 'tasks' && !inDeferred ? { active: assignedToMe, toggle: () => {
              setFocusedTodoBooth(undefined);
              setAssignedToMe(value => !value);
            } } : undefined}
            sort={item === 'tasks' && !inDeferred ? {
              incompleteFirst: todoIncompleteFirst,
              onToggleIncompleteFirst: () => {
                setFocusedTodoBooth(undefined);
                setTodoIncompleteFirst(value => !value);
              },
              routes: todoSortRouteOptions,
              activeRouteId: effectiveTodoSortRoute?.id ?? null,
              appliedRouteId: appliedLiveRoute?.id ?? null,
              onSelectRoute: routeId => {
                setFocusedTodoBooth(undefined);
                setTodoRouteSort(routeId ? { mode: 'manual', routeId } : { mode: 'off' });
              },
            } : undefined}>{openMenu => button(openMenu)}</FieldPurchaseFilterMenu>;
          return menu;
        })}
      </nav>
      {comparisonShareTarget && <ReconciliationShareSheet open={Boolean(comparisonShareTarget)} variant="mobile" onClose={() => setComparisonShareTarget(null)}
        title={comparisonShareTarget.customerLabel ? `${comparisonShareTarget.customerLabel} · 购买对照长图` : undefined}
        input={{
          eventName: activity?.eventName ?? '购买对照', dayLabel: dayName ?? selectedDay ?? null, theme: appearanceTheme,
          scopeChips: comparisonScopeLabels(comparisonShareTarget.customerKey
            ? { ...comparisonFilters, customer: comparisonShareTarget.customerKey } : comparisonFilters, {
            purchase: purchaseStatusFilterSummary(purchaseFilter),
            search: searchTerms.join(' '),
          }),
          rows: comparisonShareRows(comparisonShareTarget.customerKey), fileKey: eventId,
        }} />}
    </div>
    {markNotice ? <FieldMentionToast key={markNotice.id} body={fieldMarkLabel(markNotice)}
      title={`${markNotice.actorName} 标记了${markNotice.boothId ? '摊位' : '展厅'}`}
      persistent dismissLabel="关闭标记通知" more={fieldMarks.queue.length + taskNotifications.queue.length + mentions.length - 1}
      onOpen={() => {
        const proceed = () => openMarkNotice(markNotice);
        if (settingsOpen) guardSettingsExit(proceed, 'navigate');
        else proceed();
      }} onDismiss={() => fieldMarks.dismiss(markNotice)} />
      : taskNotification ? <FieldMentionToast key={taskNotification.id} manualDismiss={taskNotification.kind === 'mention'} persistent={taskNotification.kind === 'mention'} body={taskNotification.body} sender={taskNotification.actorName}
      title={taskNotification.kind === 'assignment' ? '收到任务指派' : taskNotification.kind === 'progress' ? '指派任务有新进展' : undefined}
      more={taskNotifications.queue.length + mentions.length - 1}
      onOpen={() => {
        const proceed = () => {
          if (write.current) return;
          if (!rows.some(row => row.taskId === taskNotification.taskId)) {
            void refresh().then(() => setNotice({ body: '请稍候，正在读取任务。' }));
            return;
          }
          openTask(taskNotification.taskId, taskNotification.commentId ?? undefined);
          taskNotifications.dismiss(taskNotification);
        };
        if (settingsOpen) guardSettingsExit(proceed, 'navigate');
        else proceed();
      }} onDismiss={() => taskNotifications.dismiss(taskNotification)} />
      : mention && <FieldMentionToast key={mention.id} manualDismiss persistent body={mention.body} sender={mention.sender} more={mentions.length - 1}
        onOpen={() => {
          const proceed = () => {
            if (write.current) return;
            clearSheets(); setReminderRoom(mention.roomId); chooseTab('chat'); dismissReminder(mention.id);
          };
          if (settingsOpen) guardSettingsExit(proceed, 'navigate');
          else proceed();
        }}
        onDismiss={() => dismissReminder(mention.id)} />}
    {!sheet && !markNotice && !taskNotification && !mention && imageFailureId && imageFailureId !== dismissedImageFailure &&
      <FieldMentionToast key={imageFailureId} title="图片发送失败" body="查看并重试" more={0} icon={ImageOff}
        persistent dismissLabel="关闭图片发送提醒" onDismiss={() => setDismissedImageFailure(imageFailureId)}
        onOpen={() => {
          setDismissedImageFailure(imageFailureId);
          if (commentImageFailure) openFailedComment();
          else if (chatImageFailure) openFailedChat(chatImageFailure);
          else openSheet({ kind: 'status' });
        }} />}
    <input ref={camera} className="live-field-camera-input" type="file" accept="image/*" capture="environment" tabIndex={-1} aria-hidden="true" onChange={choosePhoto} />
    {renderSheetAt(0)}
  </div></FieldNavDialogs.Provider>;
}
