import { useBoothCodeDisplay } from './BoothCodeDisplay.ts';
import { FieldPriorityPill } from './FieldPriorityPill.tsx';
import { usePriorityDisplayStyle } from '../lib/priority-display-style.ts';
import FieldCachedImage from './FieldCachedImage.tsx';
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Camera, Check, ChevronLeft, ChevronRight, CircleMinus, ClipboardList, Clock, ExternalLink, Image as ImageIcon, Images, ListChecks, MapPin, MessageCircle, Minus, MoreHorizontal, Pencil, X } from 'lucide-react';
import type { CloudDemandTask, FieldDemandImage } from '../lib/cloud-demand.ts';
import type { FieldBoothTodo, FieldBoothTodoSummary } from '../lib/field-booth-todos.ts';
import { matchesBoothPurchaseFilter } from '../lib/field-task-search.ts';
import type { FieldTaskState } from '../lib/field-operations.ts';
import { taskBoothPhoto, taskCatalogImages } from '../lib/field-task-images.ts';
import type { FieldTaskLocationScope } from '../lib/field-task-location.ts';
import { defaultFieldPreferences, type FieldAction, type FieldSide, type FieldTaskPreferences } from '../lib/field-preferences.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import { fieldDeepActionLabels, fieldDeepCompactSwipeLabels } from '../i18n/field-deep-helpers.ts';
import { resolveCurrentCardImageTarget } from '../lib/field-card-preview-studio.ts';
import { useFieldGesture } from './useFieldGesture.ts';
import {
  taskCardDeferLiftDelta, taskCardDeferLiftHeight, taskCardDeferLiftMs, taskCardDeferLiftProgress, taskCardDeferLiftTargetPx,
  taskCardRailRetainMs, taskCardSwipeArmed, taskCardSwipePosition, taskCardSwipeProgress, taskCardSwipeSettleMs,
} from '../lib/swipe.ts';
import './live-field-task-card.css';

type ImageKind = 'map' | 'catalog' | 'booth';
type Direction = FieldSide;

type Props = {
  task: CloudDemandTask;
  tasks: readonly CloudDemandTask[];
  summary: FieldBoothTodoSummary;
  status: 'pending' | 'partial' | 'recorded';
  states?: ReadonlyMap<string, FieldTaskState>;
  priority?: CloudDemandTask['priority'];
  gestureVersion?: string;
  preferences: FieldTaskPreferences;
  scope?: FieldTaskLocationScope;
  selected?: boolean;
  selecting?: boolean;
  onSelect: () => void;
  onStartSelect: () => void;
  swipeDirection: FieldSide | null;
  onSwipeDirectionChange: (direction: FieldSide | null) => void;
  onSwipeStart: () => void;
  onAction: (action: FieldAction, target: HTMLElement, options?: { directSwipe?: boolean }) => boolean | void;
  onImage: (kind: ImageKind, target: HTMLElement) => void;
  mapPreview?: ReactNode;
  deferPanel?: ReactNode;
  deferredLabel?: string;
  provisionalLabel?: string;
  assigneeLabel?: string;
  purchaseSyncLabel?: string;
  disableCompletePreview?: boolean;
  busy?: boolean;
};

const yen = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' });
const facePeekWidth = 52;
/** Outlasts the longest completion animation (340ms) in live-field-task-card.css. */
const justCompletedMs = 360;
/** How long a tapped completion may show before the real status has to confirm it. */
const optimisticStatusMs = 1800;
const actionIcons: Partial<Record<FieldAction, typeof Check>> = {
  detail: ClipboardList,
  'view-current-image': ImageIcon,
  'catalog-images': Images,
  'booth-photo': ImageIcon,
  'open-booth-url': ExternalLink,
  camera: Camera,
  'mark-partial': CircleMinus,
  'mark-unavailable': X,
  'complete-full': Check,
  'complete-partial': Check,
  'complete-unavailable': Check,
  'complete-cancelled': Check,
  select: ListChecks,
  locate: MapPin,
  share: MessageCircle,
};
const writeActions = new Set<FieldAction>([
  'mark-partial', 'mark-unavailable', 'complete-full', 'complete-partial', 'complete-unavailable', 'complete-cancelled',
]);

function firstImage(images: readonly FieldDemandImage[], failed: ReadonlySet<string>) {
  return images.find(({ url, path }) => {
    if (failed.has(path ?? url)) return false;
    if (path) return true;
    try {
      const address = new URL(url);
      return address.protocol === 'https:' && !address.username && !address.password;
    } catch {
      return false;
    }
  });
}

function canDragRail(target: EventTarget): target is Element {
  if (!(target instanceof Element) || target.closest(
    'input, select, textarea, label, a, [contenteditable], .field-deferral-recipient-list',
  )) return false;
  // The time wheel scrolls natively on the vertical axis. Horizontal drift
  // can still be claimed by the card's rail observer.
  return Boolean(target.closest('.field-wheel')) || !target.closest('[role="listbox"], .field-deferral-wheel');
}

type DeferLiftSession = { rest: number; lifting: boolean };

/**
 * Starts (or reuses) a deferral-rail height session. The resting height is
 * measured once, before the face grows, and kept until the rail unmounts so a
 * drag that interrupts a collapse never mistakes a mid-transition height for
 * the resting one.
 */
function beginDeferLift(
  frame: HTMLElement | null,
  face: HTMLElement | null,
  session: { current: DeferLiftSession | undefined },
  options?: { skipRestPin?: boolean },
): DeferLiftSession | undefined {
  if (session.current) return session.current;
  if (!frame || !face) return undefined;
  const style = getComputedStyle(face);
  // min-height is expressed in the face's box-sizing; keep the pinned resting
  // height pixel-identical to what is on screen.
  const chrome = style.boxSizing === 'content-box'
    ? [style.borderTopWidth, style.borderBottomWidth, style.paddingTop, style.paddingBottom]
      .reduce((sum, value) => sum + (Number.parseFloat(value) || 0), 0)
    : 0;
  const rest = face.getBoundingClientRect().height - chrome;
  const delta = taskCardDeferLiftDelta(rest);
  const lifting = taskCardDeferLiftMs(delta) > 0;
  session.current = { rest, lifting };
  if (!lifting) return session.current;
  frame.style.setProperty('--task-defer-rest-height', `${rest}px`);
  frame.style.setProperty('--task-defer-target-height', `${taskCardDeferLiftTargetPx}px`);
  frame.style.setProperty('--task-defer-lift-ms', `${taskCardDeferLiftMs(delta)}ms`);
  if (!options?.skipRestPin) {
    // Pin the measured height without a transition first, so the lift starts
    // exactly at the resting height instead of the (lower) density floor.
    frame.setAttribute('data-defer-lift', 'rest');
    face.getBoundingClientRect(); // forces a style flush at the resting height
  }
  frame.setAttribute('data-defer-lift', 'true');
  return session.current;
}

function endDeferLift(frame: HTMLElement | null, session: { current: DeferLiftSession | undefined }) {
  session.current = undefined;
  if (!frame) return;
  frame.removeAttribute('data-defer-lift');
  for (const name of ['--task-defer-rest-height', '--task-defer-target-height', '--task-defer-lift-ms',
    '--task-defer-live-height', '--task-defer-progress']) frame.style.removeProperty(name);
}

type GroupCardProps = Pick<Props, 'status' | 'states' | 'selected' | 'scope'> & {
  group: FieldBoothTodo;
  compact: boolean;
  canWrite: boolean;
  onToggleComplete: () => void;
  onOpen: () => void;
};

export default function LiveFieldTaskCard(props: Props | GroupCardProps) {
  if (!('group' in props)) return <TaskCard {...props} />;
  const { group, compact, canWrite, onToggleComplete, onOpen, ...common } = props;
  const preferences = defaultFieldPreferences().normal;
  return <TaskCard {...common} task={group.task} tasks={group.rows} summary={group.summary} busy={!canWrite}
    preferences={{ ...preferences, controls: 'checkbox', density: compact ? 'minimal' : 'standard' }}
    swipeDirection={null} onSwipeDirectionChange={() => {}} onSwipeStart={() => {}} onSelect={onOpen}
    onStartSelect={onOpen} onImage={onOpen} onAction={action => {
      if (action === 'complete-full' && canWrite) onToggleComplete();
      else onOpen();
    }} />;
}

function TaskCard({
  task, tasks, summary, status, states, priority, gestureVersion, preferences, scope,
  selected = false, selecting = false, onSelect, onStartSelect, swipeDirection, onSwipeDirectionChange, onSwipeStart,
  onAction, onImage, mapPreview, deferPanel,
  deferredLabel, provisionalLabel, purchaseSyncLabel, assigneeLabel, disableCompletePreview = false, busy = false,
}: Props) {
  const { locale, t } = useFieldDeepMessages();
  const actionLabels = fieldDeepActionLabels(locale);
  const compactActionLabels = fieldDeepCompactSwipeLabels(locale);
  const imageLabels: Record<ImageKind, string> = { map: t('cardImgMap'), catalog: t('cardImgCatalog'), booth: t('cardImgBooth') };
  const directionLabels: Record<Direction, string> = { left: t('cardDirLeft'), right: t('cardDirRight') };
  const panelId = useId();
  const priorityDisplay = usePriorityDisplayStyle();
  const priorityTone = priority && priorityDisplay.isVisible && priority !== 'normal'
    ? priorityDisplay.resolveTone(priority)
    : undefined;
  const [menuOpen, setMenuOpen] = useState(false);
  const [dragDirection, setDragDirection] = useState<Direction>();
  const [lastRailDirection, setLastRailDirection] = useState<Direction>();
  const [directFallbackDirection, setDirectFallbackDirection] = useState<Direction>();
  const [imageOverride, setImageOverride] = useState<{ preference: ImageKind; kind: ImageKind }>();
  const [failedImages, setFailedImages] = useState<ReadonlySet<string>>(() => new Set());
  const body = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const collapseButton = useRef<HTMLButtonElement>(null);
  const swipeFrame = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const face = useRef<HTMLDivElement>(null);
  const deferLiftRef = useRef<DeferLiftSession | undefined>(undefined);
  const prevDensityRef = useRef(preferences.density);
  const dragDirectionRef = useRef<Direction>(undefined);
  const armedRef = useRef(false);
  const lastPosRef = useRef(0);
  const currentWidthRef = useRef(0);
  const focusRail = useRef(false);
  const pendingDirectRetryRef = useRef<(() => void) | undefined>(undefined);
  const prevSwipeDirectionRef = useRef(swipeDirection);
  // Shown from the tap itself until `status` catches up. Visual only: every
  // decision about what to write keeps using the real `status`.
  const [optimisticStatus, setOptimisticStatus] = useState<Props['status']>();
  const optimisticTimerRef = useRef<number | undefined>(undefined);
  /** The preview belongs to a tap that a second tap can still turn into something else. */
  const tapPreviewRef = useRef(false);
  const effectiveStatus = optimisticStatus ?? status;
  const prevStatusRef = useRef(effectiveStatus);
  const prevOptimisticRef = useRef(optimisticStatus);
  const [justCompleted, setJustCompleted] = useState(false);
  const showCheckbox = preferences.controls === 'checkbox' || preferences.controls === 'both';
  const showThumbnail = preferences.controls === 'image' || preferences.controls === 'both';
  const showMore = preferences.showMoreActions && !selecting;
  const defaultImage: ImageKind = preferences.thumbnail;
  const directFallbackOpen = Boolean(swipeDirection && directFallbackDirection === swipeDirection && isDirectSwipe(swipeDirection));
  const activeDirection = !selecting && swipeDirection && canOpen(swipeDirection)
    && (!isDirectSwipe(swipeDirection) || directFallbackOpen)
    ? swipeDirection : undefined;
  const gestureScope = [task.taskId, gestureVersion, selecting, busy, Boolean(activeDirection), preferences.checkbox.single].join(':');
  const imageKind = imageOverride?.preference === defaultImage ? imageOverride.kind : defaultImage;
  const image = showThumbnail && imageKind !== 'map' ? firstImage(tasks.flatMap(row => {
    if (imageKind === 'catalog') return taskCatalogImages(row);
    const boothPhoto = taskBoothPhoto(row);
    return boothPhoto ? [boothPhoto] : [];
  }), failedImages) : undefined;
  const nextImage = imageKind === 'catalog' ? 'booth' : 'catalog';
  const menuVisible = menuOpen && showMore && !activeDirection;
  const displayCode = useBoothCodeDisplay();
  const heading = [displayCode(task.boothCode), task.boothName].filter(Boolean).join(' · ');
  const pendingAllocation = tasks.some(row => {
    const receipt = states?.get(row.taskId)?.boothPurchase;
    return receipt?.memberPendingAllocation ?? receipt?.pendingAllocation;
  });
  const hasPurchase = tasks.some(row => {
    const state = states?.get(row.taskId);
    return state?.purchase || state?.boothPurchase || (state?.resultStatus ?? row.resultStatus) !== 'not_recorded';
  });
  const shortageTone: 'unavailable' | 'partial' | undefined = pendingAllocation ? 'partial'
    : hasPurchase && matchesBoothPurchaseFilter({ rows: tasks }, states, 'partial') ? 'partial'
    : hasPurchase && matchesBoothPurchaseFilter({ rows: tasks }, states, 'unavailable') ? 'unavailable' : undefined;
  const shortageLabel = pendingAllocation ? t('cardShortagePendingAllocation')
    : shortageTone === 'partial' ? t('cardShortagePartial')
    : shortageTone === 'unavailable' ? t('cardShortageUnavailable') : '';
  const products = summary.products.map(({ name, unitPriceMinor, quantity }) =>
    `${name} ${unitPriceMinor === null ? '—' : yen.format(unitPriceMinor)} ×${quantity}`).join(' · ');
  const payments = new Map<string, number | null>();
  if (!summary.products.length) {
    for (const row of tasks) {
      const state = states?.get(row.taskId);
      const payment = state?.boothPurchase ?? state?.purchase;
      if (payment) payments.set(payment.id, payment.amountMinor);
    }
  }
  const paid = [...payments.values()].reduce<number | null>((sum, amount) =>
    sum === null || amount == null ? null : sum + amount, 0);
  const total = summary.totalMinor !== null ? yen.format(summary.totalMinor)
    : summary.unpricedCount > 0 ? `${summary.pricedSubtotalMinor === null ? '' : `${yen.format(summary.pricedSubtotalMinor)} + `}${t('cardPricePending')}` : '—';

  useLayoutEffect(() => {
    if (!activeDirection || !focusRail.current) return;
    focusRail.current = false;
    const control = rail.current?.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]');
    (control ?? rail.current)?.focus({ preventScroll: true });
  }, [activeDirection]);

  useLayoutEffect(() => {
    if (dragDirection) return;
    swipeFrame.current?.style.removeProperty('--task-swipe-live-pos');
    swipeFrame.current?.style.removeProperty('--task-swipe-progress');
    swipeFrame.current?.style.removeProperty('--task-defer-live-height');
    swipeFrame.current?.style.removeProperty('--task-defer-progress');
  }, [dragDirection]);

  // Purely visual: plays when a mounted card becomes recorded, never on mount, and an undo cancels it.
  // The layout effect puts the attribute in the same paint as the recorded look.
  // It follows the shown status, so the real one catching up does not replay it. A dropped undo
  // preview also returns to recorded, but nothing was completed then.
  useLayoutEffect(() => {
    const previous = prevStatusRef.current;
    const undoPreviewed = prevOptimisticRef.current === 'pending';
    prevStatusRef.current = effectiveStatus;
    prevOptimisticRef.current = optimisticStatus;
    if (previous !== effectiveStatus) setJustCompleted(effectiveStatus === 'recorded' && !undoPreviewed);
  }, [effectiveStatus, optimisticStatus]);

  useLayoutEffect(() => {
    if (optimisticStatus !== undefined && status === optimisticStatus) clearOptimistic();
  }, [status, optimisticStatus]);

  useLayoutEffect(() => { clearOptimistic(); }, [selecting, task.taskId]);

  useEffect(() => () => window.clearTimeout(optimisticTimerRef.current), []);

  useEffect(() => {
    if (!justCompleted) return;
    const timer = window.setTimeout(() => setJustCompleted(false), justCompletedMs);
    return () => window.clearTimeout(timer);
  }, [justCompleted]);

  useEffect(() => () => {
    pendingDirectRetryRef.current?.();
    pendingDirectRetryRef.current = undefined;
  }, []);

  useEffect(() => {
    const previous = prevSwipeDirectionRef.current;
    prevSwipeDirectionRef.current = swipeDirection;
    if (!directFallbackDirection) return;
    if (selecting || !isDirectSwipe(directFallbackDirection)
      || (previous === directFallbackDirection && swipeDirection !== directFallbackDirection)) {
      setDirectFallbackDirection(undefined);
    }
  }, [directFallbackDirection, selecting, swipeDirection, preferences.swipe]);

  useEffect(() => {
    if (swipeDirection && !activeDirection) onSwipeDirectionChange(null);
  }, [swipeDirection, activeDirection, onSwipeDirectionChange]);

  useEffect(() => {
    if (!lastRailDirection || activeDirection || dragDirection) return;
    const delay = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : taskCardRailRetainMs;
    const timer = window.setTimeout(() => setLastRailDirection(undefined), delay);
    return () => window.clearTimeout(timer);
  }, [lastRailDirection, activeDirection, dragDirection]);

  function canOpen(direction: Direction) {
    const config = preferences.swipe[direction];
    return (config.mode === 'icons' && config.actions.length > 0) || (config.mode === 'defer' && Boolean(deferPanel));
  }

  function railActionsFor(direction: Direction) {
    const config = preferences.swipe[direction];
    return config.mode === 'icons' ? [...new Set(config.actions)].slice(0, 3) : [];
  }

  function isDirectSwipe(direction: Direction) {
    return preferences.swipe[direction].mode === 'icons' && railActionsFor(direction).length === 1;
  }

  function actionRailWidth(actionCount: number) {
    return actionCount * 62 + 8;
  }

  function swipeWidth(direction: Direction) {
    const width = swipeFrame.current?.clientWidth;
    if (!width) return undefined;
    const available = Math.max(0, width - facePeekWidth);
    const side = activeDirection ?? direction;
    const desired = preferences.swipe[side].mode === 'defer' ? available : actionRailWidth(railActionsFor(side).length);
    return Math.min(available, desired);
  }

  function clearPendingDirectRetry() {
    pendingDirectRetryRef.current?.();
    pendingDirectRetryRef.current = undefined;
  }

  function collapse(restoreFocus = false) {
    clearPendingDirectRetry();
    focusRail.current = false;
    setDirectFallbackDirection(undefined);
    setMenuOpen(false);
    onSwipeDirectionChange(null);
    if (restoreFocus) requestAnimationFrame(() => (moreButton.current ?? body.current)?.focus({ preventScroll: true }));
  }

  function clearOptimistic() {
    window.clearTimeout(optimisticTimerRef.current);
    optimisticTimerRef.current = undefined;
    tapPreviewRef.current = false;
    setOptimisticStatus(undefined);
  }

  function previewCompleteFull() {
    if (selecting || activeDirection || busy || disableCompletePreview) return;
    window.clearTimeout(optimisticTimerRef.current);
    // A write that is refused never changes `status`, so the preview has to end by itself.
    optimisticTimerRef.current = window.setTimeout(clearOptimistic, optimisticStatusMs);
    // From the real status, not the shown one: previewing twice must not toggle back.
    setOptimisticStatus(status === 'recorded' ? 'pending' : 'recorded');
  }

  function perform(action: FieldAction, target: HTMLElement, options?: { directSwipe?: boolean }): boolean {
    if (action === 'none') return true;
    if (action === 'select') {
      collapse();
      onStartSelect();
      return true;
    }
    if (action === 'view-current-image') {
      onImage(resolveCurrentCardImageTarget(imageKind).kind, target);
      return true;
    }
    if (busy && writeActions.has(action)) return true;
    if (action !== 'complete-full') return onAction(action, target, options) !== false;
    // Committed from here on, so a later cancelled tap must not revert it mid-write.
    tapPreviewRef.current = false;
    previewCompleteFull();
    const handled = onAction(action, target, options) !== false;
    if (!handled) clearOptimistic();
    return handled;
  }

  function reveal(direction: Direction, focus = false) {
    focusRail.current = focus;
    // Measure before the rail mounts so the lift starts at the real height.
    if (preferences.swipe[direction].mode === 'defer' && canOpen(direction)) beginDeferLift(swipeFrame.current, face.current, deferLiftRef);
    setMenuOpen(false);
    setLastRailDirection(direction);
    onSwipeDirectionChange(direction);
  }

  function revealDirectFallback(direction: Direction) {
    setDirectFallbackDirection(direction);
    reveal(direction);
  }

  function scheduleDirectRetry(direction: Direction, action: FieldAction, target: HTMLElement, pointerType?: string) {
    clearPendingDirectRetry();
    if (pointerType !== 'touch' || !target.isConnected) {
      revealDirectFallback(direction);
      return;
    }
    const doc = target.ownerDocument;
    const view = doc.defaultView;
    const controller = new AbortController();
    let settled = false;
    const cleanup = () => {
      if (settled) return;
      settled = true;
      (view?.clearTimeout ?? clearTimeout)(timer);
      controller.abort();
      if (pendingDirectRetryRef.current === cleanup) pendingDirectRetryRef.current = undefined;
    };
    const timer = (view?.setTimeout ?? setTimeout)(() => {
      cleanup();
      if (target.isConnected && !doc.hidden) revealDirectFallback(direction);
    }, 80);
    pendingDirectRetryRef.current = cleanup;
    // Some mobile browsers (notably iOS WebKit) grant file-picker activation on
    // touchend rather than pointerup after a horizontal swipe. Retry synchronously
    // on the same release's touchend, and if still blocked keep the 1-button rail
    // open so a single tap launches the camera reliably.
    doc.addEventListener('touchend', () => {
      cleanup();
      if (!target.isConnected || doc.hidden) return;
      const retried = perform(action, target, { directSwipe: true });
      if (retried === false) revealDirectFallback(direction);
      else {
        setDirectFallbackDirection(undefined);
        onSwipeDirectionChange(null);
      }
    }, { capture: true, once: true, signal: controller.signal });
    doc.addEventListener('pointerdown', cleanup, { capture: true, signal: controller.signal });
    doc.addEventListener('visibilitychange', () => {
      if (doc.hidden) cleanup();
    }, { capture: true, signal: controller.signal });
  }

  function swipe(direction: Direction, target: HTMLElement, meta?: { pointerType: string }) {
    clearPendingDirectRetry();
    if (activeDirection) {
      if (direction !== activeDirection) collapse();
    } else if (isDirectSwipe(direction)) {
      const action = railActionsFor(direction)[0];
      armedRef.current = false;
      swipeFrame.current?.removeAttribute('data-swipe-armed');
      setMenuOpen(false);
      setLastRailDirection(direction);
      onSwipeStart();
      if (action) {
        const triggered = perform(action, target, { directSwipe: true });
        if (triggered === false) {
          scheduleDirectRetry(direction, action, target, meta?.pointerType);
          return;
        }
      }
      setDirectFallbackDirection(undefined);
      onSwipeDirectionChange(null);
    } else if (canOpen(direction)) {
      reveal(direction);
    }
  }

  function slide(offset: number) {
    if (offset !== 0) clearPendingDirectRetry();
    const direction = activeDirection ?? (offset < 0 ? 'left' : 'right');
    if (offset === 0) {
      armedRef.current = false;
      swipeFrame.current?.removeAttribute('data-swipe-armed');
      // A drag can start and end inside one render batch; without a mounted
      // deferral rail the session's resting height must not outlive it.
      if (deferLiftRef.current && rail.current?.dataset.mode !== 'defer') endDeferLift(swipeFrame.current, deferLiftRef);
      if (dragDirectionRef.current) {
        dragDirectionRef.current = undefined;
        setDragDirection(undefined);
      }
      return;
    }
    if (!canOpen(direction)) {
      armedRef.current = false;
      lastPosRef.current = 0;
      if (swipeFrame.current) {
        swipeFrame.current.removeAttribute('data-swipe-armed');
        swipeFrame.current.style.setProperty('--task-swipe-live-pos', '0px');
        swipeFrame.current.style.setProperty('--task-swipe-progress', '0');
      }
      if (dragDirectionRef.current) {
        dragDirectionRef.current = undefined;
        setDragDirection(undefined);
      }
      return;
    }
    const width = swipeWidth(direction) ?? 100;
    currentWidthRef.current = width;
    const min = direction === 'left' ? -width : 0;
    const max = direction === 'right' ? width : 0;
    const rest = activeDirection === 'left' ? -width : activeDirection === 'right' ? width : 0;
    const pos = taskCardSwipePosition(rest, offset, min, max);
    const progress = taskCardSwipeProgress(pos, width, direction);
    const closing = Boolean(activeDirection && ((activeDirection === 'left' && offset > 0) || (activeDirection === 'right' && offset < 0)));
    const actionable = !activeDirection || closing;
    const armed = actionable && taskCardSwipeArmed(offset, width, closing);
    if (swipeFrame.current) {
      swipeFrame.current.style.setProperty('--task-swipe-live-pos', `${pos}px`);
      swipeFrame.current.style.setProperty('--task-swipe-progress', String(progress));
      if (armed) swipeFrame.current.setAttribute('data-swipe-armed', 'true');
      else swipeFrame.current.removeAttribute('data-swipe-armed');
      if (preferences.swipe[direction].mode === 'defer') {
        // Height follows the finger: same progress as the face, eased so the
        // wheel has room before it comes into view.
        const session = beginDeferLift(swipeFrame.current, face.current, deferLiftRef);
        swipeFrame.current.style.setProperty('--task-defer-progress', String(taskCardDeferLiftProgress(progress)));
        if (session?.lifting) {
          swipeFrame.current.style.setProperty('--task-defer-live-height', `${taskCardDeferLiftHeight(session.rest, progress)}px`);
        }
      }
    }
    if (armed && !armedRef.current) {
      try {
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(8);
      } catch { /* vibration not available */ }
    }
    armedRef.current = armed;
    lastPosRef.current = pos;
    if (dragDirectionRef.current !== direction) {
      if (!activeDirection && !dragDirectionRef.current) {
        setMenuOpen(false);
        onSwipeStart();
      }
      dragDirectionRef.current = direction;
      setDragDirection(direction);
      setLastRailDirection(direction);
    }
  }

  function imageAction(action: FieldTaskPreferences['image']['single'], target: HTMLElement) {
    if (action === 'switch') {
      setImageOverride({ preference: defaultImage, kind: nextImage });
    } else if (action === 'view' || action === 'view-current-image') {
      onImage(resolveCurrentCardImageTarget(imageKind).kind, target);
    } else {
      perform(action, target);
    }
  }

  function handleSwipeRelease({ x, velocityX }: { x: number; velocityX: number }) {
    if (!swipeFrame.current) return;
    const closing = Boolean(activeDirection && ((activeDirection === 'left' && x > 0) || (activeDirection === 'right' && x < 0)));
    const direct = !activeDirection && isDirectSwipe(x < 0 ? 'left' : 'right');
    const remaining = closing || direct
      ? Math.abs(lastPosRef.current)
      : Math.max(0, currentWidthRef.current - Math.abs(lastPosRef.current));
    swipeFrame.current.style.setProperty('--task-swipe-settle-ms', `${taskCardSwipeSettleMs(remaining, velocityX)}ms`);
  }

  const swipeGesture = selecting ? {} : {
    onSwipe: swipe, onOffset: slide, onSwipeRelease: handleSwipeRelease,
    swipeWidth, swipeClosingDirection: activeDirection === undefined ? undefined
      : activeDirection === 'left' ? 'right' as const : 'left' as const,
  };
  const faceGesture = useFieldGesture({ ...swipeGesture, scope: gestureScope, onSingle: activeDirection ? () => collapse() : undefined });
  const railGesture = useFieldGesture({ ...swipeGesture, scope: gestureScope, disabled: !activeDirection, retainNativeClick: true });
  const bodyGesture = useFieldGesture({
    ...swipeGesture,
    scope: gestureScope,
    onSingle: activeDirection ? () => collapse() : target => selecting ? onSelect() : perform('detail', target),
    // An unset gesture is left out entirely: passing a no-op would still make every single tap wait for it.
    onDouble: selecting || activeDirection || preferences.body.double === 'none' ? undefined
      : target => perform(preferences.body.double, target),
    onHold: activeDirection || (!selecting && preferences.body.hold === 'none') ? undefined
      : target => perform(selecting ? 'detail' : preferences.body.hold, target),
  });
  const checkGesture = useFieldGesture({
    ...swipeGesture,
    scope: gestureScope,
    onSingle: activeDirection ? () => collapse() : target => selecting ? onSelect() : perform(preferences.checkbox.single, target),
    onDouble: selecting || activeDirection || preferences.checkbox.double === 'none' ? undefined
      : target => perform(preferences.checkbox.double, target),
    onHold: selecting || activeDirection || preferences.checkbox.hold === 'none' ? undefined
      : target => perform(preferences.checkbox.hold, target),
    // Shows the result while the double-tap window is still open. Nothing is written until `onSingle`.
    onPendingTap: selecting || activeDirection || busy || disableCompletePreview || preferences.checkbox.single !== 'complete-full' ? undefined : () => {
      tapPreviewRef.current = true;
      previewCompleteFull();
    },
    onPendingTapCancel: () => { if (tapPreviewRef.current) clearOptimistic(); },
  });
  const imageGesture = useFieldGesture({
    ...swipeGesture,
    scope: gestureScope,
    onSingle: activeDirection ? () => collapse() : target => selecting ? onSelect() : imageAction(preferences.image.single, target),
    onDouble: selecting || activeDirection ? undefined : target => imageAction(preferences.image.double, target),
    onHold: selecting || activeDirection ? undefined : target => imageAction(preferences.image.hold, target),
  });
  const moreGesture = useFieldGesture({
    ...swipeGesture,
    scope: gestureScope,
    onSingle: activeDirection ? undefined : () => setMenuOpen(value => !value),
    disabled: selecting,
  });
  const selectionLabel = selected ? t('cardUnselect') : t('cardSelect');
  const completionLabel = effectiveStatus === 'recorded' ? t('cardUndoDone') : t('cardMarkDone');
  const actionLabel = (action: FieldAction) => action === 'complete-full' ? completionLabel : actionLabels[action];
  const checkActionLabel = selecting ? selectionLabel : actionLabel(preferences.checkbox.single);
  // Retain the last rail behind the face while the face animates closed.
  const railDirection = activeDirection ?? dragDirection ?? (lastRailDirection && canOpen(lastRailDirection) ? lastRailDirection : undefined);
  const sidebar = railDirection && preferences.swipe[railDirection];
  const railActions = railDirection ? railActionsFor(railDirection) : [];
  const railWidth = sidebar?.mode === 'defer' ? '100%' : `${actionRailWidth(railActions.length)}px`;
  const railId = `${panelId}-swipe`;
  const deferRailMounted = sidebar?.mode === 'defer';

  // The lift session lives exactly as long as the deferral rail. Opening paths
  // measure before mounting; this also covers a rail restored from props and
  // re-syncs cleanly if density changes while a deferral rail is still mounted.
  // Unmount happens after `taskCardRailRetainMs`, when the face has already
  // eased back to its resting height, so dropping the min-height is invisible.
  useLayoutEffect(() => {
    const densityChanged = prevDensityRef.current !== preferences.density;
    prevDensityRef.current = preferences.density;
    if (!deferRailMounted) {
      endDeferLift(swipeFrame.current, deferLiftRef);
      return;
    }
    if (densityChanged) {
      endDeferLift(swipeFrame.current, deferLiftRef);
      beginDeferLift(swipeFrame.current, face.current, deferLiftRef, { skipRestPin: Boolean(activeDirection) });
      return;
    }
    beginDeferLift(swipeFrame.current, face.current, deferLiftRef);
  }, [deferRailMounted, preferences.density, activeDirection]);
  const menuActions = [...new Set<FieldAction>([preferences.body.double, preferences.body.hold])]
    .filter(action => action !== 'select' && action !== 'none');
  const firstImageAction = preferences.image.single;
  const thumbnailAction = firstImageAction === 'switch' ? t('cardThumbSwitchTo', { kind: imageLabels[nextImage] })
    : firstImageAction === 'view' ? imageKind === 'map' ? t('cardThumbViewOnMap') : t('cardThumbViewImage')
    : actionLabel(firstImageAction);
  const thumbnailLabel = selecting ? `${selectionLabel} · ${heading}` : `${imageLabels[imageKind]} · ${thumbnailAction}`;
  const completionPressed = preferences.checkbox.single === 'complete-full' ? effectiveStatus === 'recorded' : undefined;
  const check = showCheckbox && <button type="button" className="live-field-task__check" aria-pressed={selecting ? selected : completionPressed}
    tabIndex={activeDirection ? -1 : undefined} aria-label={`${checkActionLabel} · ${heading}`}
    onKeyDown={event => { if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault(); }}
    {...checkGesture}>
    <span className="live-field-task__check-mark">{effectiveStatus === 'partial' && !selecting
      ? <Minus size={16} aria-hidden="true" /> : <Check size={16} aria-hidden="true" />}</span>
  </button>;
  const thumbnailButton = showThumbnail && <button type="button" className="live-field-task__thumbnail"
    data-has-image={Boolean(image) || undefined}
    aria-label={thumbnailLabel} aria-pressed={selecting ? selected : undefined}
    tabIndex={activeDirection ? -1 : undefined}
    onKeyDown={event => { if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault(); }}
    {...imageGesture}>
    {image ? <FieldCachedImage resource={scope && { scope, bucket: 'stallrun-demand-images', path: image.path }} src={image.path ? undefined : image.url} alt={image.alt || imageLabels[imageKind]} loading="lazy" decoding="async" referrerPolicy="no-referrer"
      onError={() => setFailedImages(previous => new Set([...previous, image.path ?? image.url]))} />
      : imageKind === 'map' && mapPreview ? mapPreview : <ImageIcon size={23} aria-hidden="true" />}
    {!image && <span>{imageLabels[imageKind]}</span>}
  </button>;
  const more = showMore && <button ref={moreButton} type="button" className="live-field-task__more" aria-label={t('cardMoreActions')}
    aria-controls={menuVisible ? panelId : undefined} aria-expanded={menuVisible} hidden={Boolean(activeDirection)} {...moreGesture}>
    <MoreHorizontal size={20} aria-hidden="true" />
  </button>;

  function actionButton(action: FieldAction, compact = false) {
    const Icon = actionIcons[action] ?? Pencil;
    const label = actionLabel(action);
    return <button key={action} type="button" className="live-field-task__action" aria-label={label}
      disabled={busy && writeActions.has(action)} onClick={event => {
        perform(action, event.currentTarget);
        if (compact && directFallbackOpen) collapse();
      }}>
      <Icon size={17} aria-hidden="true" /><span>{compact && action !== 'complete-full' ? compactActionLabels[action] ?? label : label}</span>
    </button>;
  }

  return <article className="live-field-task" data-no-swipe data-density={preferences.density} data-check={showCheckbox} data-check-side={preferences.checkSide}
    data-selecting={selecting || undefined} data-selected={selected} data-priority={priority} data-priority-tone={priorityTone} data-result={effectiveStatus}
    data-just-completed={justCompleted || undefined} aria-busy={busy || undefined}
    onKeyDown={event => {
      if (event.key !== 'Escape' || !(activeDirection || menuVisible)) return;
      // Events from a portaled panel, such as the deferral list sheet, bubble here through the React tree.
      if (!event.currentTarget.contains(event.target as Node)) return;
      event.preventDefault();
      event.stopPropagation();
      collapse(true);
    }}>
    <div className="live-field-task__card">
      {!showMore && !selecting && <button type="button" className="live-field-task__sr-select" onClick={onStartSelect}>
        {t('cardEnterMultiSelect', { heading })}
      </button>}
      <div ref={swipeFrame} className="live-field-task__slide" data-swipe-direction={railDirection} data-swipe-open={Boolean(activeDirection)}
        data-swiping={Boolean(dragDirection)}
        data-swipe-direct={railDirection && !activeDirection && isDirectSwipe(railDirection) ? 'true' : undefined}
        style={{ '--task-rail-width': railWidth, '--task-face-peek': `${facePeekWidth}px` } as CSSProperties}
        onPointerDownCapture={event => {
          if (!activeDirection || !event.currentTarget.contains(event.target as Node) || !canDragRail(event.target)) return;
          if (rail.current?.contains(event.target) || collapseButton.current?.contains(event.target)) {
            railGesture.onPointerDown?.(event);
          }
        }}
        onPointerMoveCapture={railGesture.onPointerMove}
        onPointerUpCapture={railGesture.onPointerUp}
        onPointerCancelCapture={railGesture.onPointerCancel}
        onLostPointerCaptureCapture={event => {
          if (event.target === event.currentTarget) railGesture.onLostPointerCapture?.(event);
        }}>
        {railDirection && <div ref={rail} className="live-field-task__rail" id={railId} data-mode={sidebar?.mode} tabIndex={-1}
          role="group" aria-label={directionLabels[railDirection]} aria-hidden={!activeDirection} inert={!activeDirection}>
          {sidebar?.mode === 'defer' ? deferPanel : railActions.map(action => actionButton(action, true))}
        </div>}
        <div ref={face} className="live-field-task__face" {...faceGesture}>
          {preferences.checkSide === 'left' && check}
          <div className="live-field-task__row">
            {preferences.imageSide === 'left' && thumbnailButton}
            <button ref={body} type="button" className="live-field-task__body" aria-pressed={selecting ? selected : undefined}
              tabIndex={activeDirection ? -1 : undefined}
              onKeyDown={event => { if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault(); }}
              {...bodyGesture}>
              <strong className="live-field-task__title"><span className="live-field-task__heading">{displayCode(task.boothCode)}</span>
                <FieldPriorityPill priority={priority} />
                {task.boothName && <span className="live-field-task__circle">{task.boothName}</span>}
                {shortageLabel && <span className="live-field-task__shortage" data-tone={shortageTone}
                  aria-label={shortageLabel} title={shortageLabel}>
                  {preferences.density === 'minimal' && pendingAllocation ? t('cardShortagePendingMinimal') : shortageLabel}
                </span>}</strong>
              {summary.products.length > 0 ? <>
                <span className="live-field-task__products">{products}</span>
                <span className="live-field-task__total"><span>{t('cardTotalLabel')}</span> {total}</span>
              </> : payments.size > 0 && <span className="live-field-task__total"><span>{t('cardPaidLabel')}</span> {paid === null ? t('cardPricePending') : yen.format(paid)}</span>}
              {(provisionalLabel || deferredLabel || purchaseSyncLabel || assigneeLabel) && <span className="live-field-task__flags">
                {assigneeLabel && <span>{t('cardAssigneePrefix', { name: assigneeLabel })}</span>}
                {provisionalLabel && <span>{provisionalLabel}</span>}
                {deferredLabel && <span><Clock size={13} aria-hidden="true" />{deferredLabel}</span>}
                {purchaseSyncLabel && <span>{purchaseSyncLabel}</span>}
              </span>}
            </button>
            {preferences.imageSide === 'right' && thumbnailButton}
            {more}
          </div>
          {preferences.checkSide === 'right' && check}
          {activeDirection && <button ref={collapseButton} type="button" className="live-field-task__collapse"
            aria-label={t('cardCollapseSwipeAria')} aria-controls={railId}
            onPointerDown={event => {
              // The frame observes drags. Keep the arrow mounted through
              // pointerup so the native click cannot land on a covered control.
              event.stopPropagation();
            }}
            onClick={event => { event.stopPropagation(); collapse(true); }}>
            {activeDirection === 'left' ? <ChevronRight size={20} aria-hidden="true" /> : <ChevronLeft size={20} aria-hidden="true" />}
          </button>}
        </div>
      </div>
      {menuVisible && <div id={panelId} className="live-field-task__panel" role="group" aria-label={t('cardActionsGroupAria')}>
        {(['left', 'right'] as const).filter(canOpen).map(direction => {
          const directAction = isDirectSwipe(direction) ? railActionsFor(direction)[0] : undefined;
          const Icon = directAction ? (actionIcons[directAction] ?? Pencil) : (direction === 'left' ? ChevronLeft : ChevronRight);
          const label = directAction
            ? `${direction === 'left' ? t('cardDirLeftShort') : t('cardDirRightShort')} · ${directAction !== 'complete-full' ? compactActionLabels[directAction] ?? actionLabel(directAction) : actionLabel(directAction)}`
            : directionLabels[direction];
          return <button key={direction} type="button" className="live-field-task__action"
            disabled={Boolean(directAction && busy && writeActions.has(directAction))}
            onClick={event => {
              if (directAction) {
                perform(directAction, event.currentTarget);
                setMenuOpen(false);
              } else {
                reveal(direction, true);
              }
            }}>
            <Icon size={17} aria-hidden="true" /><span>{label}</span>
          </button>;
        })}
        {actionButton('select')}
        {menuActions.map(action => actionButton(action))}
        {showThumbnail && firstImageAction !== 'view' && <button type="button" className="live-field-task__action"
          onClick={event => onImage(imageKind, event.currentTarget)}>
          <ImageIcon size={17} aria-hidden="true" /><span>{t('cardViewImageKind', { kind: imageLabels[imageKind] })}</span>
        </button>}
      </div>}
    </div>
  </article>;
}
