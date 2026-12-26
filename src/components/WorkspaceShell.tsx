import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  canScrollWorkspaceSwipe,
  createWorkspaceSwipeSession,
  isWorkspaceEdgeTap,
  shouldReserveWorkspaceEdge,
  stepEdgeHorizontalScroll,
  stepWorkspaceSwipeSession,
  workspaceEdgeTapTargets,
  workspaceSwipeTarget,
  type EdgeHorizontalScrollSession,
  type WorkspaceSwipePoint,
  type WorkspaceSwipeSession,
} from '../lib/workspace-edge-swipe.ts';
import {
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Menu as MenuIcon,
  PanelLeftClose,
  PanelLeftOpen,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import {
  computeMobileDayButtonsRequiredWidth,
  readSidebarCollapsed,
  shouldCollapseMobileTopbarDays,
  writeSidebarCollapsed,
  type WorkspaceScope,
} from '../lib/workspace-shell.ts';
import {
  AppearanceSwitcher,
  Button,
  cn,
  Menu,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  SegmentedControl,
  SegmentedControlItem,
} from '../ui/index.ts';
import { useWorkspaceMessages } from '../i18n/workspace.ts';
import LanguageSwitcher from './LanguageSwitcher.tsx';
import { CopilotSidebarTrigger } from './copilot/CopilotEntryControls.tsx';
import './workspace-shell.css';
import './responsive/ws-container-workbenches.css';
import './responsive/ws-container-management.css';

export type WorkspaceShellNavItem = {
  id: string;
  label: string;
  icon: LucideIcon;
  active: boolean;
  disabled?: boolean;
  badge?: string;
  badgeTone?: 'neutral' | 'warn' | 'accent';
  onSelect: () => void;
};

export type WorkspaceShellContextOption = {
  id: string;
  label: string;
  meta?: string;
  badge?: string;
  badgeTone?: 'neutral' | 'ok' | 'info';
  selected?: boolean;
  onSelect: () => void;
};

export type WorkspaceShellContextGroup = {
  label: string;
  options: readonly WorkspaceShellContextOption[];
};

/** Bottom entry of the context switcher menu (e.g. 查看全部目录 when lists were capped). */
export type WorkspaceShellContextFooterAction = {
  label: string;
  onSelect: () => void;
};

export type WorkspaceShellContext = {
  eyebrow: string;
  title: string;
  groups: readonly WorkspaceShellContextGroup[];
  emptyLabel?: string;
  footerAction?: WorkspaceShellContextFooterAction;
};

export type WorkspaceShellDayOption = {
  id: string;
  label: string;
  dateLabel?: string;
  active: boolean;
  disabled?: boolean;
  onSelect: () => void;
};

export type WorkspaceShellBreadcrumbItem = {
  label: string;
  onClick?: () => void;
  disabled?: boolean;
};

export type WorkspaceShellPrimaryCta = {
  title: string;
  subtitle: string;
  icon?: LucideIcon;
  live?: boolean;
  disabled?: boolean;
  onClick: () => void;
};

export type WorkspaceShellProps = {
  brandHref?: string;
  brandAriaLabel?: string;
  onBrandClick: () => void;
  navigationLocked?: boolean;
  scope?: {
    value: WorkspaceScope;
    canTeam: boolean;
    canEvent: boolean;
    onChange: (next: WorkspaceScope) => void;
  };
  context?: WorkspaceShellContext;
  primaryCta?: WorkspaceShellPrimaryCta;
  navSectionLabel: string;
  navItems: readonly WorkspaceShellNavItem[];
  secondaryNavLabel?: string;
  secondaryNavItems?: readonly WorkspaceShellNavItem[];
  bottomNavItem?: WorkspaceShellNavItem;
  copilotSidebarTrigger?: {
    open: boolean;
    desktopPinned: boolean;
    disabled?: boolean;
    onOpen: () => void;
  };
  /** Whether the AI Copilot panel is open. Falls back to `copilotSidebarTrigger.open`. */
  copilotOpen?: boolean;
  user?: {
    name: string;
    subtitle: string;
    initial: string;
    avatarUrl?: string | null;
    onClick?: () => void;
  };
  versionLabel?: string;
  breadcrumbs: readonly WorkspaceShellBreadcrumbItem[];
  days?: {
    label?: string;
    options: readonly WorkspaceShellDayOption[];
    undatedLabel?: string;
  };
  topbarExtra?: ReactNode;
  wide?: boolean;
  alertMessage?: string;
  floatingOverlay?: ReactNode;
  children: ReactNode;
};

const EXCLUDED_SWIPE_TARGETS =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="slider"], dialog, [role="dialog"]';

const FOCUSABLE_EDGE_TAP_TARGETS =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [tabindex]';

function peekElementUnderEdgeStrip(strip: HTMLElement, clientX: number, clientY: number): Element | null {
  if (typeof document === 'undefined' || typeof document.elementFromPoint !== 'function') return null;
  const previousPointerEvents = strip.style.pointerEvents;
  strip.style.pointerEvents = 'none';
  try {
    return document.elementFromPoint(clientX, clientY);
  } finally {
    strip.style.pointerEvents = previousPointerEvents;
  }
}

function isDisabledEdgeTapControl(el: HTMLElement): boolean {
  if (el.getAttribute('aria-disabled') === 'true') return true;
  return 'disabled' in el && Boolean((el as HTMLButtonElement).disabled);
}

function forwardEdgeStripTap(strip: HTMLElement, clientX: number, clientY: number): boolean {
  const underneath = peekElementUnderEdgeStrip(strip, clientX, clientY);
  if (!underneath || underneath === strip || strip.contains(underneath)) return false;
  const interactive = underneath.closest(workspaceEdgeTapTargets);
  if (!(interactive instanceof HTMLElement) || interactive === strip || strip.contains(interactive)) {
    return false;
  }
  if (isDisabledEdgeTapControl(interactive)) return false;
  if (interactive.matches(FOCUSABLE_EDGE_TAP_TARGETS)) {
    interactive.focus({ preventScroll: true });
  }
  interactive.click();
  return true;
}

function useNarrowViewport(query = '(max-width: 640px)'): boolean {
  const [narrow, setNarrow] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(query).matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(query);
    const sync = () => setNarrow(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, [query]);

  return narrow;
}

export default function WorkspaceShell({
  brandHref = '#environment',
  brandAriaLabel,
  onBrandClick,
  navigationLocked = false,
  scope,
  context,
  primaryCta,
  navSectionLabel,
  navItems,
  secondaryNavLabel,
  secondaryNavItems,
  bottomNavItem,
  copilotSidebarTrigger,
  copilotOpen,
  user,
  versionLabel,
  breadcrumbs,
  days,
  topbarExtra,
  wide = false,
  alertMessage,
  floatingOverlay,
  children,
}: WorkspaceShellProps) {
  const { t } = useWorkspaceMessages();
  const resolvedBrandAriaLabel = brandAriaLabel ?? t('shellBrandAriaDefault');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readSidebarCollapsed);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string | null>(null);
  const isNarrow = useNarrowViewport();
  const isDrawerViewport = useNarrowViewport('(max-width: 1060px)');
  // Just above the drawer threshold an expanded sidebar squeezes the content, so the rail is the default there.
  // A toggle in this range is temporary: it never touches the saved preference, which applies again outside it.
  const isMidDesktop = useNarrowViewport('(min-width: 1060.02px) and (max-width: 1180px)');
  // The docked AI Copilot takes its own column, so the rail stays the default up to 1200px while it is open.
  const isCopilotOpen = Boolean(copilotOpen ?? copilotSidebarTrigger?.open);
  const isCopilotRailViewport = useNarrowViewport('(min-width: 1060px) and (max-width: 1199.98px)');
  const autoCollapseRail = isMidDesktop || (isCopilotOpen && isCopilotRailViewport);
  const [midDesktopExpandedOverride, setMidDesktopExpandedOverride] = useState(false);
  const effectiveSidebarCollapsed = autoCollapseRail ? !midDesktopExpandedOverride : sidebarCollapsed;
  const drawerInert = isDrawerViewport && !mobileNavOpen;
  const shellRef = useRef<HTMLDivElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const topbarRef = useRef<HTMLElement>(null);
  const edgeStripRef = useRef<HTMLDivElement>(null);
  const bodyScrollRef = useRef<HTMLDivElement>(null);
  const userAvatarUrl = typeof user?.avatarUrl === 'string' && user.avatarUrl.trim() ? user.avatarUrl.trim() : null;
  const showUserAvatar = Boolean(userAvatarUrl && failedAvatarUrl !== userAvatarUrl);
  const hasDayOptions = Boolean(days && days.options.length > 0);
  const hasTopbarDays = Boolean(days && (days.options.length > 0 || days.undatedLabel));
  const dayOptionCount = days?.options.length ?? 0;
  const dayOptionsKey = days?.options.map(o => `${o.id}:${o.label}`).join('\u001f') ?? '';
  const daySlotRef = useRef<HTMLDivElement>(null);
  const dayMeasureRef = useRef<HTMLDivElement>(null);
  const [mobileDaysCollapsed, setMobileDaysCollapsed] = useState(false);
  const collapsedToDropdown = isNarrow && hasDayOptions && mobileDaysCollapsed;
  const activeDayOption = days?.options.find(o => o.active) ?? days?.options[0];

  useEffect(() => {
    setFailedAvatarUrl(null);
  }, [userAvatarUrl]);

  // Measure natural day button widths on narrow viewports and collapse to a dropdown on overflow.
  // The slot width does not depend on the collapsed state, so toggling cannot feed back into itself.
  useEffect(() => {
    if (!isNarrow || !hasDayOptions || dayOptionCount <= 1) {
      setMobileDaysCollapsed(false);
      return;
    }
    let cancelled = false;
    function measure() {
      if (cancelled) return;
      const slot = daySlotRef.current;
      const probe = dayMeasureRef.current;
      if (!slot || !probe) return;
      const availableWidth = slot.getBoundingClientRect().width;
      const widths = Array.from(
        probe.querySelectorAll<HTMLElement>('[data-day-measure-item]'),
        item => item.getBoundingClientRect().width,
      );
      const requiredWidth = computeMobileDayButtonsRequiredWidth(widths, {
        gapPx: 3,
        chromePx: 8,
        equalWidth: true,
      });
      setMobileDaysCollapsed(prev =>
        shouldCollapseMobileTopbarDays({
          isMobile: true,
          optionCount: widths.length,
          availableWidth,
          requiredWidth,
          currentlyCollapsed: prev,
        }),
      );
    }

    measure();

    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => measure());
      if (daySlotRef.current) observer.observe(daySlotRef.current);
      if (dayMeasureRef.current) observer.observe(dayMeasureRef.current);
    }

    if (typeof document !== 'undefined' && document.fonts?.ready) {
      document.fonts.ready.then(() => measure()).catch(() => undefined);
    }

    return () => {
      cancelled = true;
      observer?.disconnect();
    };
  }, [isNarrow, hasDayOptions, dayOptionCount, dayOptionsKey]);

  // Keep --ws-topbar-height synchronized with the actual sticky topbar height (including two-row mobile
  // topbars with day switchers) so the fixed left-edge touch sensor strip never covers topbar controls.
  useEffect(() => {
    const shell = shellRef.current;
    const topbar = topbarRef.current;
    if (!shell || !topbar || !isDrawerViewport) {
      shell?.style.removeProperty('--ws-topbar-height');
      return;
    }

    const syncTopbarHeight = () => {
      const height = Math.ceil(topbar.getBoundingClientRect().height);
      if (height > 0) {
        shell.style.setProperty('--ws-topbar-height', `${height}px`);
      }
    };

    syncTopbarHeight();

    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(syncTopbarHeight);
      observer.observe(topbar);
    }
    window.addEventListener('resize', syncTopbarHeight, { passive: true });
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', syncTopbarHeight);
    };
  }, [isDrawerViewport, hasTopbarDays, isNarrow, collapsedToDropdown]);

  useEffect(() => {
    const shell = shellRef.current;
    if (!shell || !isDrawerViewport) return;
    const edgeStrip = !mobileNavOpen ? edgeStripRef.current : null;

    let session: WorkspaceSwipeSession | null = null;
    let hScroll: { element: HTMLElement; state: EdgeHorizontalScrollSession } | null = null;
    let edgeTapCandidate: {
      startPoint: WorkspaceSwipePoint;
      startScrollY: number;
      dragged: boolean;
    } | null = null;
    let vScroll: {
      element: HTMLElement;
      startX: number;
      startY: number;
      startScrollTop: number;
      maxScrollTop: number;
      locked: boolean;
    } | null = null;
    let lastForwardedTapAt = 0;

    // Non-field pages scroll inside `.ws-body-scroll` rather than the window, so
    // combine both offsets to detect any vertical scroll during an edge-strip tap.
    function readVerticalScrollOffset() {
      return window.scrollY + (bodyScrollRef.current?.scrollTop ?? 0);
    }

    function hasSelection() {
      return typeof window.getSelection === 'function' && window.getSelection()?.isCollapsed === false;
    }

    function prefersReducedMotion() {
      return (
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      );
    }

    function clearDragPreview() {
      if (!shell) return;
      shell.removeAttribute('data-mobile-nav-dragging');
      shell.style.removeProperty('--ws-drawer-drag-x');
      shell.style.removeProperty('--ws-drawer-drag-progress');
    }

    function applyDragPreview(dragOffsetPx: number, drawerOpen: boolean) {
      if (!shell || prefersReducedMotion()) return;
      const sidebarWidth = Math.max(180, sidebarRef.current?.getBoundingClientRect().width || 292);
      const clampedX = drawerOpen
        ? Math.min(0, Math.max(-sidebarWidth, dragOffsetPx))
        : Math.max(0, Math.min(sidebarWidth, dragOffsetPx));
      const progress = drawerOpen
        ? Math.max(0, Math.min(1, 1 + clampedX / sidebarWidth))
        : Math.max(0, Math.min(1, clampedX / sidebarWidth));
      shell.setAttribute('data-mobile-nav-dragging', 'true');
      shell.style.setProperty('--ws-drawer-drag-x', `${Math.round(clampedX)}px`);
      shell.style.setProperty('--ws-drawer-drag-progress', progress.toFixed(4));
    }

    function cancel() {
      session = null;
      hScroll = null;
      vScroll = null;
      edgeTapCandidate = null;
      clearDragPreview();
    }

    function isFromEdgeStrip(target: EventTarget | null): boolean {
      if (!edgeStrip) return false;
      const el = workspaceSwipeTarget(target);
      return Boolean(el && (el === edgeStrip || edgeStrip.contains(el)));
    }

    function findHorizontalScroller(target: Element): HTMLElement | null {
      for (let el: Element | null = target; el && el !== shell; el = el.parentElement) {
        if (
          el instanceof HTMLElement &&
          el.scrollWidth > el.clientWidth + 1 &&
          /^(auto|scroll|overlay)$/.test(getComputedStyle(el).overflowX)
        ) {
          return el;
        }
      }
      return null;
    }

    function findVerticalScroller(target: Element): HTMLElement | null {
      for (let el: Element | null = target; el && el !== shell; el = el.parentElement) {
        if (
          el instanceof HTMLElement &&
          el.scrollHeight > el.clientHeight + 1 &&
          /^(auto|scroll|overlay)$/.test(getComputedStyle(el).overflowY)
        ) {
          return el;
        }
      }
      const bodyScroll = bodyScrollRef.current;
      if (bodyScroll && bodyScroll.scrollHeight > bodyScroll.clientHeight + 1) {
        return bodyScroll;
      }
      return null;
    }

    function tryForwardEdgeVerticalScroll(event: TouchEvent, touch: Touch): boolean {
      if (!vScroll) return false;
      const dx = touch.clientX - vScroll.startX;
      const dy = touch.clientY - vScroll.startY;
      if (!vScroll.locked) {
        if (Math.abs(dy) < 8) return false;
        if (Math.abs(dy) <= Math.abs(dx) * 1.15) {
          vScroll = null;
          return false;
        }
        vScroll = { ...vScroll, locked: true };
      }
      session = null;
      hScroll = null;
      clearDragPreview();
      if (edgeTapCandidate) edgeTapCandidate.dragged = true;
      if (event.cancelable) event.preventDefault();
      vScroll.element.scrollTop = Math.max(0, Math.min(vScroll.maxScrollTop, vScroll.startScrollTop - dy));
      return true;
    }

    function handleTouchStart(event: TouchEvent, fromEdgeStrip: boolean) {
      cancel();
      if (!event.touches || !event.changedTouches) return;
      const target = workspaceSwipeTarget(event.target);
      if (
        event.defaultPrevented ||
        event.touches.length !== 1 ||
        event.changedTouches.length !== 1 ||
        !target ||
        hasSelection()
      ) {
        return;
      }

      const touch = event.changedTouches[0];
      const startPoint: WorkspaceSwipePoint = {
        clientX: touch.clientX,
        clientY: touch.clientY,
      };

      // Record clean tap candidate on the fixed edge strip before target exclusion
      // so tapping the left edge of an input or button underneath is never blocked.
      let effectiveTarget: Element = target;
      if (fromEdgeStrip && edgeStrip) {
        edgeTapCandidate = {
          startPoint,
          startScrollY: readVerticalScrollOffset(),
          dragged: false,
        };
        effectiveTarget = peekElementUnderEdgeStrip(edgeStrip, startPoint.clientX, startPoint.clientY) ?? target;
        if (!mobileNavOpen) {
          const verticalScroller = findVerticalScroller(effectiveTarget);
          if (verticalScroller) {
            vScroll = {
              element: verticalScroller,
              startX: startPoint.clientX,
              startY: startPoint.clientY,
              startScrollTop: verticalScroller.scrollTop,
              maxScrollTop: Math.max(0, verticalScroller.scrollHeight - verticalScroller.clientHeight),
              locked: false,
            };
          }
        }
      }

      if (effectiveTarget.closest(EXCLUDED_SWIPE_TARGETS)) return;
      const scroller = findHorizontalScroller(effectiveTarget);
      if (scroller) {
        const blocksDrawerSwipe = canScrollWorkspaceSwipe(scroller, mobileNavOpen);
        if (fromEdgeStrip) {
          hScroll = {
            element: scroller,
            state: {
              startX: startPoint.clientX,
              startY: startPoint.clientY,
              startScrollLeft: scroller.scrollLeft,
              maxScrollLeft: Math.max(0, scroller.scrollWidth - scroller.clientWidth),
              locked: false,
            },
          };
        }
        if (blocksDrawerSwipe) return;
      }

      const candidate = createWorkspaceSwipeSession(startPoint, mobileNavOpen, {
        fromEdgeStrip,
        reserved: false,
      });
      if (!candidate) return;

      let reserved = false;
      if (event.cancelable && shouldReserveWorkspaceEdge(candidate, navigator, effectiveTarget)) {
        event.preventDefault();
        reserved = event.defaultPrevented;
      }
      session = reserved ? { ...candidate, reserved: true } : candidate;
    }

    function handleTouchMove(event: TouchEvent) {
      if (!event.touches) return;
      const touch = event.touches[0];
      if (edgeTapCandidate && !edgeTapCandidate.dragged) {
        if (
          event.touches.length !== 1 ||
          !touch ||
          !isWorkspaceEdgeTap(edgeTapCandidate.startPoint, {
            clientX: touch.clientX,
            clientY: touch.clientY,
          })
        ) {
          edgeTapCandidate.dragged = true;
        }
      }

      if (vScroll && (!session || vScroll.locked)) {
        if (event.touches.length !== 1 || !touch || event.defaultPrevented || hasSelection()) {
          vScroll = null;
        } else if (tryForwardEdgeVerticalScroll(event, touch)) {
          return;
        }
      }

      if (hScroll && (!session || hScroll.state.locked)) {
        if (event.touches.length !== 1 || !touch || event.defaultPrevented || hasSelection()) {
          hScroll = null;
        } else {
          const step = stepEdgeHorizontalScroll(hScroll.state, {
            clientX: touch.clientX,
            clientY: touch.clientY,
          });
          if (step.decision === 'scroll' && step.session) {
            hScroll = { element: hScroll.element, state: step.session };
            vScroll = null;
            session = null;
            clearDragPreview();
            if (edgeTapCandidate) edgeTapCandidate.dragged = true;
            if (event.cancelable) event.preventDefault();
            hScroll.element.scrollLeft = step.nextScrollLeft;
            return;
          }
          if (step.decision === 'ignore') {
            hScroll = null;
          }
        }
      }

      if (!session) return;

      const result = stepWorkspaceSwipeSession(session, {
        point: touch
          ? { clientX: touch.clientX, clientY: touch.clientY }
          : { clientX: session.lastX, clientY: session.lastY },
        touchCount: event.touches.length,
        cancelable: event.cancelable,
        defaultPrevented: event.defaultPrevented,
        hasSelection: hasSelection(),
      });

      if (result.decision === 'ignore') {
        session = null;
        clearDragPreview();
        if (event.touches.length !== 1) {
          edgeTapCandidate = null;
          hScroll = null;
          vScroll = null;
        } else if (touch && !event.defaultPrevented && !hasSelection()) {
          if (vScroll && tryForwardEdgeVerticalScroll(event, touch)) {
            return;
          }
          if (hScroll) {
            // Drawer open ignored (e.g. leftward drag on a left-aligned horizontal scroller):
            // hand off immediately to the underlying horizontal scroller.
            const step = stepEdgeHorizontalScroll(hScroll.state, {
              clientX: touch.clientX,
              clientY: touch.clientY,
            });
            if (step.decision === 'scroll' && step.session) {
              hScroll = { element: hScroll.element, state: step.session };
              vScroll = null;
              if (edgeTapCandidate) edgeTapCandidate.dragged = true;
              if (event.cancelable) event.preventDefault();
              hScroll.element.scrollLeft = step.nextScrollLeft;
            } else if (step.decision === 'ignore') {
              hScroll = null;
            }
          }
        }
        return;
      }

      if (result.decision === 'wait') {
        session = result.session;
        return;
      }

      hScroll = null;
      vScroll = null;
      if (edgeTapCandidate) {
        edgeTapCandidate.dragged = true;
      }

      if (result.shouldPreventDefault && event.cancelable) {
        event.preventDefault();
      }

      if (result.decision === 'capture') {
        session = result.session;
        applyDragPreview(result.dragOffsetPx, mobileNavOpen);
        return;
      }

      cancel();
      setMobileNavOpen(result.decision === 'open');
    }

    function handleEdgeStripTouchEnd(event: TouchEvent) {
      const candidate = edgeTapCandidate;
      const touch = event.changedTouches?.[0];
      cancel();
      if (
        !edgeStrip ||
        !candidate ||
        candidate.dragged ||
        (event.touches?.length ?? 0) !== 0 ||
        (event.changedTouches?.length ?? 0) !== 1 ||
        !touch
      ) {
        return;
      }
      const endPoint: WorkspaceSwipePoint = {
        clientX: touch.clientX,
        clientY: touch.clientY,
      };
      if (
        Math.abs(readVerticalScrollOffset() - candidate.startScrollY) < 4 &&
        isWorkspaceEdgeTap(candidate.startPoint, endPoint) &&
        forwardEdgeStripTap(edgeStrip, endPoint.clientX, endPoint.clientY)
      ) {
        lastForwardedTapAt = Date.now();
        if (event.cancelable) event.preventDefault();
      }
    }

    function handleEdgeStripClick(event: MouseEvent) {
      if (!edgeStrip) return;
      if (Date.now() - lastForwardedTapAt < 400) return;
      forwardEdgeStripTap(edgeStrip, event.clientX, event.clientY);
    }

    function onEdgeStripTouchStart(event: TouchEvent) {
      handleTouchStart(event, true);
    }

    function onEdgeStripTouchMove(event: TouchEvent) {
      handleTouchMove(event);
    }

    function onEdgeStripTouchEnd(event: TouchEvent) {
      handleEdgeStripTouchEnd(event);
    }

    function onShellTouchStart(event: TouchEvent) {
      if (isFromEdgeStrip(event.target)) return;
      handleTouchStart(event, false);
    }

    function onShellTouchMove(event: TouchEvent) {
      if (isFromEdgeStrip(event.target)) return;
      handleTouchMove(event);
    }

    function onShellTouchEnd(event: TouchEvent) {
      if (isFromEdgeStrip(event.target)) return;
      cancel();
    }

    function onShellTouchCancel() {
      cancel();
    }

    if (edgeStrip) {
      edgeStrip.addEventListener('touchstart', onEdgeStripTouchStart, { passive: false });
      edgeStrip.addEventListener('touchmove', onEdgeStripTouchMove, { passive: false });
      edgeStrip.addEventListener('touchend', onEdgeStripTouchEnd, { passive: false });
      edgeStrip.addEventListener('touchcancel', cancel);
      edgeStrip.addEventListener('click', handleEdgeStripClick);
    }

    shell.addEventListener('touchstart', onShellTouchStart, { capture: true, passive: false });
    shell.addEventListener('touchmove', onShellTouchMove, { passive: false });
    shell.addEventListener('touchend', onShellTouchEnd);
    shell.addEventListener('touchcancel', onShellTouchCancel);

    return () => {
      cancel();
      if (edgeStrip) {
        edgeStrip.removeEventListener('touchstart', onEdgeStripTouchStart);
        edgeStrip.removeEventListener('touchmove', onEdgeStripTouchMove);
        edgeStrip.removeEventListener('touchend', onEdgeStripTouchEnd);
        edgeStrip.removeEventListener('touchcancel', cancel);
        edgeStrip.removeEventListener('click', handleEdgeStripClick);
      }
      shell.removeEventListener('touchstart', onShellTouchStart, true);
      shell.removeEventListener('touchmove', onShellTouchMove);
      shell.removeEventListener('touchend', onShellTouchEnd);
      shell.removeEventListener('touchcancel', onShellTouchCancel);
    };
  }, [isDrawerViewport, mobileNavOpen]);

  useEffect(() => {
    if (!isDrawerViewport) setMobileNavOpen(false);
  }, [isDrawerViewport]);

  useEffect(() => {
    if (!autoCollapseRail) setMidDesktopExpandedOverride(false);
  }, [autoCollapseRail]);

  // Opening the Copilot folds a temporarily expanded sidebar; the user can still expand it again afterwards.
  useEffect(() => {
    if (isCopilotOpen && isCopilotRailViewport) setMidDesktopExpandedOverride(false);
  }, [isCopilotOpen, isCopilotRailViewport]);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileNavOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileNavOpen]);

  function toggleSidebarCollapsed() {
    if (autoCollapseRail) {
      setMidDesktopExpandedOverride(previous => !previous);
      return;
    }
    setSidebarCollapsed(previous => {
      const next = !previous;
      writeSidebarCollapsed(next);
      return next;
    });
  }

  function closeMobileNav() {
    setMobileNavOpen(false);
  }

  const CtaIcon = primaryCta?.icon ?? Zap;
  const nonEmptyContextGroups = context?.groups.filter(group => group.options.length > 0) ?? [];

  return (
    <div
      ref={shellRef}
      className="stallrun-workspace ws-shell"
      data-sidebar-collapsed={effectiveSidebarCollapsed ? 'true' : 'false'}
      data-mobile-nav={mobileNavOpen ? 'open' : 'closed'}
      data-copilot-open={isCopilotOpen ? 'true' : 'false'}
    >
      {/* Fixed Left-Edge Touch Sensor Strip (narrow/drawer viewports while drawer is closed) */}
      {isDrawerViewport && !mobileNavOpen && (
        <div
          ref={edgeStripRef}
          className="ws-edge-swipe-zone"
          data-ws-edge-strip="true"
          aria-hidden="true"
        />
      )}

      {/* Mobile Drawer Backdrop */}
      <div
        className="ws-sidebar-backdrop"
        aria-hidden="true"
        onClick={closeMobileNav}
      />

      {/* Left Context Sidebar (Crisp Style A) */}
      <aside
        ref={sidebarRef}
        id="ws-sidebar"
        data-ui-root=""
        data-ui-scene="crisp"
        className="ws-sidebar"
        aria-label={t('shellSidebarAria')}
        inert={drawerInert}
        aria-hidden={drawerInert || undefined}
      >
        <div className="ws-brand-row">
          <a
            className="ws-brand-link"
            href={brandHref}
            aria-label={resolvedBrandAriaLabel}
            title={t('shellBrandTitle')}
            onClick={event => {
              event.preventDefault();
              if (navigationLocked) return;
              closeMobileNav();
              onBrandClick();
            }}
          >
            <img src="/icon.svg" alt="" />
            <div className="ws-brand-name">
              <strong>ソクバイ</strong>
              <small>{t('shellBrandFullName')}</small>
            </div>
          </a>

          <Button
            variant="ghost"
            size="icon"
            scene="crisp"
            className="ws-collapse-btn size-8 text-ink-muted"
            aria-label={effectiveSidebarCollapsed ? t('shellExpandSidebar') : t('shellCollapseSidebar')}
            aria-expanded={!effectiveSidebarCollapsed}
            title={effectiveSidebarCollapsed ? t('shellExpandSidebar') : t('shellCollapseSidebar')}
            onClick={toggleSidebarCollapsed}
          >
            {effectiveSidebarCollapsed ? <PanelLeftOpen size={16} aria-hidden="true" /> : <PanelLeftClose size={16} aria-hidden="true" />}
          </Button>

          <Button
            variant="ghost"
            size="icon"
            scene="crisp"
            className="ws-mobile-close-btn size-8 text-ink-muted"
            aria-label={t('shellCloseNavAria')}
            onClick={closeMobileNav}
          >
            <X size={16} aria-hidden="true" />
          </Button>
        </div>

        {/* Context Scope Switcher: 个人 / 团队 / 活动 */}
        {scope && (
          <div className="ws-scope-wrap w-full">
            <SegmentedControl<WorkspaceScope>
              aria-label={t('shellScopeGroupAria')}
              value={scope.value}
              onValueChange={next => {
                if (navigationLocked) return;
                closeMobileNav();
                scope.onChange(next);
              }}
              size="sm"
              fullWidth
              scene="crisp"
            >
              <SegmentedControlItem value="personal" disabled={navigationLocked}>
                {t('shellScopePersonal')}
              </SegmentedControlItem>
              <SegmentedControlItem
                value="team"
                disabled={navigationLocked || !scope.canTeam}
                title={scope.canTeam ? t('shellSwitchToTeam') : t('shellNoFormalTeam')}
              >
                {t('shellScopeTeam')}
              </SegmentedControlItem>
              <SegmentedControlItem
                value="event"
                disabled={navigationLocked || !scope.canEvent}
                title={scope.canEvent ? t('shellSwitchToEvent') : t('shellNoJoinedEvent')}
              >
                {t('shellScopeEvent')}
              </SegmentedControlItem>
            </SegmentedControl>
          </div>
        )}

        {/* Active Entity Context Picker Card (Base UI Menu) */}
        {context && (
          <div className="ws-context-wrap w-full">
            <Menu>
              <MenuTrigger
                render={
                  <button
                    type="button"
                    className="ws-context-trigger"
                    disabled={navigationLocked}
                    aria-label={t('shellContextAria', { title: context.title })}
                  />
                }
              >
                <span className="ws-context-info">
                  <span className="ws-context-eyebrow">{context.eyebrow}</span>
                  <span className="ws-context-name">{context.title}</span>
                </span>
                <ChevronsUpDown size={14} className="shrink-0 text-ink-muted" aria-hidden="true" />
              </MenuTrigger>
              <MenuContent
                scene="crisp"
                side="bottom"
                align="start"
                className="ws-context-menu w-[248px] max-h-[340px] overflow-y-auto"
              >
                {nonEmptyContextGroups.length > 0 ? (
                  nonEmptyContextGroups.map((group, groupIndex) => (
                    <Fragment key={group.label}>
                      {groupIndex > 0 && <MenuSeparator />}
                      <MenuGroup>
                        <MenuGroupLabel>{group.label}</MenuGroupLabel>
                        {group.options.map(option => (
                          <MenuItem
                            key={option.id}
                            onClick={() => {
                              if (navigationLocked) return;
                              closeMobileNav();
                              option.onSelect();
                            }}
                            className={cn(
                              'justify-between py-2',
                              option.selected && 'bg-accent-soft font-semibold text-accent-soft-fg',
                            )}
                          >
                            <span className="min-w-0 flex-1">
                              <span className="block truncate">{option.label}</span>
                              {option.meta && (
                                <span className="block truncate text-[11px] font-normal text-ink-muted">
                                  {option.meta}
                                </span>
                              )}
                            </span>
                            <span className="flex shrink-0 items-center gap-1.5">
                              {option.badge && (
                                <span
                                  className={cn(
                                    'rounded-full px-1.5 py-0.5 text-[10px] font-semibold',
                                    option.badgeTone === 'ok'
                                      ? 'bg-ok-bg text-ok-fg'
                                      : option.badgeTone === 'info'
                                        ? 'bg-info-bg text-info-fg'
                                        : 'bg-surface-high text-ink-secondary',
                                  )}
                                >
                                  {option.badge}
                                </span>
                              )}
                              {option.selected && <Check size={13} strokeWidth={2.5} aria-hidden="true" />}
                            </span>
                          </MenuItem>
                        ))}
                      </MenuGroup>
                    </Fragment>
                  ))
                ) : (
                  <div className="px-2.5 py-3 text-xs text-ink-muted">
                    {context.emptyLabel ?? t('shellContextEmptyDefault')}
                  </div>
                )}
                {context.footerAction && (
                  <>
                    <MenuSeparator />
                    <MenuItem
                      className="ws-context-footer-action justify-between py-2 font-semibold text-accent"
                      disabled={navigationLocked}
                      onClick={() => {
                        if (navigationLocked) return;
                        closeMobileNav();
                        context.footerAction?.onSelect();
                      }}
                    >
                      <span className="min-w-0 flex-1 truncate">{context.footerAction.label}</span>
                      <ChevronRight size={13} className="shrink-0" aria-hidden="true" />
                    </MenuItem>
                  </>
                )}
              </MenuContent>
            </Menu>
          </div>
        )}

        {/* Prominent Primary CTA: 进入现场 */}
        {primaryCta && (
          <button
            type="button"
            className="ws-enter-field"
            disabled={primaryCta.disabled || navigationLocked}
            title={`${primaryCta.title} · ${primaryCta.subtitle}`}
            onClick={() => {
              if (primaryCta.disabled || navigationLocked) return;
              closeMobileNav();
              primaryCta.onClick();
            }}
          >
            <span className="ws-enter-field__lead">
              <span className="ws-enter-field__icon">
                <CtaIcon size={16} aria-hidden="true" />
              </span>
              <span className="ws-enter-field__text">
                <strong>{primaryCta.title}</strong>
                <small className="ui-num">{primaryCta.subtitle}</small>
              </span>
            </span>
            {primaryCta.live && <span className="ws-live-dot" aria-hidden="true" />}
          </button>
        )}

        {/* Primary Navigation List */}
        <div className="ws-nav-section-label">{navSectionLabel}</div>
        <nav className="ws-nav" aria-label={navSectionLabel}>
          {navItems.map(item => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                className="ws-nav-item"
                aria-current={item.active ? 'page' : undefined}
                disabled={item.disabled || (navigationLocked && !item.active)}
                title={item.label}
                onClick={() => {
                  if (item.disabled || (navigationLocked && !item.active)) return;
                  closeMobileNav();
                  item.onSelect();
                }}
              >
                <Icon size={16} aria-hidden="true" />
                <span className="ws-nav-item__label">{item.label}</span>
                {item.badge && (
                  <span
                    className="ws-nav-item__badge ui-num"
                    data-tone={item.badgeTone ?? 'neutral'}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Optional Secondary Navigation */}
        {secondaryNavItems && secondaryNavItems.length > 0 && (
          <>
            {secondaryNavLabel && (
              <div className="ws-nav-section-label mt-1">{secondaryNavLabel}</div>
            )}
            <nav className="ws-nav" aria-label={secondaryNavLabel ?? t('shellSecondaryNavFallback')}>
              {secondaryNavItems.map(item => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className="ws-nav-item"
                    aria-current={item.active ? 'page' : undefined}
                    disabled={item.disabled || (navigationLocked && !item.active)}
                    title={item.label}
                    onClick={() => {
                      if (item.disabled || (navigationLocked && !item.active)) return;
                      closeMobileNav();
                      item.onSelect();
                    }}
                  >
                    <Icon size={16} aria-hidden="true" />
                    <span className="ws-nav-item__label">{item.label}</span>
                    {item.badge && (
                      <span
                        className="ws-nav-item__badge ui-num"
                        data-tone={item.badgeTone ?? 'neutral'}
                      >
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </>
        )}

        {/* Optional Bottom Sidebar Entry (e.g. Platform Super Admin) */}
        {bottomNavItem && (
          <div className="ws-sidebar-bottom-entry">
            {(() => {
              const BottomIcon = bottomNavItem.icon;
              return (
                <button
                  type="button"
                  className="ws-nav-item ws-nav-item--bottom"
                  aria-current={bottomNavItem.active ? 'page' : undefined}
                  disabled={bottomNavItem.disabled || (navigationLocked && !bottomNavItem.active)}
                  title={bottomNavItem.label}
                  onClick={() => {
                    if (bottomNavItem.disabled || (navigationLocked && !bottomNavItem.active)) return;
                    closeMobileNav();
                    bottomNavItem.onSelect();
                  }}
                >
                  <BottomIcon size={16} aria-hidden="true" />
                  <span className="ws-nav-item__label">{bottomNavItem.label}</span>
                  {bottomNavItem.badge && (
                    <span
                      className="ws-nav-item__badge ui-num"
                      data-tone={bottomNavItem.badgeTone ?? 'neutral'}
                    >
                      {bottomNavItem.badge}
                    </span>
                  )}
                </button>
              );
            })()}
          </div>
        )}

        {/* AI Copilot Sidebar Row: always shown in mobile drawer; on desktop shown only when pinned to sidebar */}
        {copilotSidebarTrigger && (
          <CopilotSidebarTrigger
            open={copilotSidebarTrigger.open}
            desktopPinned={copilotSidebarTrigger.desktopPinned}
            disabled={copilotSidebarTrigger.disabled || navigationLocked}
            onOpen={() => {
              if (copilotSidebarTrigger.disabled || navigationLocked) return;
              closeMobileNav();
              copilotSidebarTrigger.onOpen();
            }}
          />
        )}

        {/* Sidebar Footer: User Chip + Compact AppearanceSwitcher + Version */}
        <div className="ws-sidebar-foot">
          {user ? (
            <button
              type="button"
              className="ws-user-chip"
              disabled={navigationLocked || !user.onClick}
              title={`${user.name} · ${user.subtitle}`}
              onClick={() => {
                if (navigationLocked || !user.onClick) return;
                closeMobileNav();
                user.onClick();
              }}
            >
              <span className="ws-avatar" aria-hidden="true">
                {showUserAvatar && userAvatarUrl ? (
                  <img
                    className="ws-avatar-img"
                    src={userAvatarUrl}
                    alt=""
                    referrerPolicy="no-referrer"
                    onError={() => setFailedAvatarUrl(userAvatarUrl)}
                  />
                ) : (
                  user.initial
                )}
              </span>
              <span className="ws-user-meta">
                <strong>{user.name}</strong>
                <small>{user.subtitle}</small>
              </span>
            </button>
          ) : (
            versionLabel && <span className="ws-version-pill ui-mono">{versionLabel}</span>
          )}

          <div className="ws-sidebar-foot-actions">
            {user && versionLabel && <span className="ws-version-pill ui-mono">{versionLabel}</span>}
            <AppearanceSwitcher
              variant="popover"
              compact
              scene="crisp"
              side={effectiveSidebarCollapsed ? 'right' : 'top'}
              align="end"
            />
          </div>
        </div>
      </aside>

      {/* Main Workspace Column */}
      <div className="ws-main">
        {/* Sticky Topbar */}
        <header
          ref={topbarRef}
          data-ui-root=""
          data-ui-scene="crisp"
          className="ws-topbar"
          data-has-days={hasTopbarDays ? 'true' : undefined}
        >
          <div className="ws-topbar__left">
            <Button
              variant="ghost"
              size="icon"
              scene="crisp"
              className="ws-menu-btn size-8 text-ink"
              aria-label={t('shellOpenNavAria')}
              aria-expanded={mobileNavOpen}
              aria-controls="ws-sidebar"
              onClick={() => setMobileNavOpen(true)}
            >
              <MenuIcon size={18} aria-hidden="true" />
            </Button>

            <nav className="ws-breadcrumb" aria-label={t('shellBreadcrumbAria')}>
              {breadcrumbs.map((crumb, index) => {
                const isLast = index === breadcrumbs.length - 1;
                return (
                  <Fragment key={`${crumb.label}:${index}`}>
                    {index > 0 && (
                      <ChevronRight size={13} className="ws-breadcrumb-sep" aria-hidden="true" />
                    )}
                    {isLast ? (
                      <strong className="ws-breadcrumb-current">{crumb.label}</strong>
                    ) : crumb.onClick ? (
                      <button
                        type="button"
                        className="ws-breadcrumb-item ws-breadcrumb-btn"
                        disabled={crumb.disabled || navigationLocked}
                        onClick={crumb.onClick}
                      >
                        {crumb.label}
                      </button>
                    ) : (
                      <span className="ws-breadcrumb-item">{crumb.label}</span>
                    )}
                  </Fragment>
                );
              })}
            </nav>
          </div>

          <div className="ws-topbar__controls">
            {/* Global Multi-Day Linked Switcher */}
            {days && hasTopbarDays && (
              <div ref={daySlotRef} className="ws-topbar__day-slot">
                {isNarrow && hasDayOptions && (
                  <div className="ws-day-switcher-measure-clip" aria-hidden="true">
                    <div ref={dayMeasureRef} className="ws-day-switcher-measure" aria-hidden="true">
                      {days.options.map(option => (
                        <span key={option.id} className="ws-day-btn ui-num" data-day-measure-item="">
                          <span>{option.label}</span>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {hasDayOptions ? (
                  collapsedToDropdown ? (
                    <Menu>
                      <MenuTrigger
                        disabled={navigationLocked}
                        render={
                          <button
                            type="button"
                            className="ws-day-dropdown-trigger ui-num"
                            disabled={navigationLocked}
                            aria-label={t('shellDaysDropdownAria', { label: days.label ?? t('shellDaysFallbackLabel'), current: activeDayOption?.label ?? '' })}
                          />
                        }
                      >
                        <CalendarDays
                          size={14}
                          className="ws-day-dropdown-trigger__icon"
                          aria-hidden="true"
                        />
                        <span className="ws-day-dropdown-trigger__label">
                          {activeDayOption?.label ?? ''}
                        </span>
                        <ChevronDown
                          size={13}
                          className="ws-day-dropdown-trigger__chevron"
                          aria-hidden="true"
                        />
                      </MenuTrigger>
                      <MenuContent
                        scene="crisp"
                        side="bottom"
                        align="start"
                        className="ws-day-dropdown-menu min-w-[184px] max-h-[340px] overflow-y-auto"
                      >
                        {days.options.map(option => (
                          <MenuItem
                            key={option.id}
                            disabled={option.disabled || navigationLocked}
                            onClick={() => {
                              if (option.disabled || navigationLocked) return;
                              option.onSelect();
                            }}
                            className={cn(
                              'ui-num justify-between gap-3 py-2',
                              option.active && 'bg-accent-soft font-semibold text-accent-soft-fg',
                            )}
                          >
                            <span className="min-w-0 flex-1 truncate">{option.label}</span>
                            <span className="flex shrink-0 items-center gap-1.5">
                              {option.dateLabel && (
                                <span className="ws-day-dropdown-date ui-num">{option.dateLabel}</span>
                              )}
                              {option.active && (
                                <Check size={13} className="shrink-0 text-accent" aria-hidden="true" />
                              )}
                            </span>
                          </MenuItem>
                        ))}
                      </MenuContent>
                    </Menu>
                  ) : (
                    <div
                      className="ws-day-switcher"
                      role="group"
                      aria-label={days.label ?? t('shellDaysSwitcherAria')}
                    >
                      {days.options.map(option => (
                        <button
                          key={option.id}
                          type="button"
                          className="ws-day-btn ui-num"
                          aria-pressed={option.active}
                          disabled={option.disabled || navigationLocked}
                          onClick={option.onSelect}
                        >
                          <span>{option.label}</span>
                          {option.dateLabel && <span className="ws-day-date">{option.dateLabel}</span>}
                        </button>
                      ))}
                    </div>
                  )
                ) : (
                  <span className="ws-day-undated">{days.undatedLabel}</span>
                )}
              </div>
            )}

            <div className="ws-topbar__right">
              {primaryCta && (
                <Button
                  variant="primary"
                  size="sm"
                  scene="crisp"
                  className="ws-topbar-field-cta"
                  disabled={primaryCta.disabled || navigationLocked}
                  onClick={primaryCta.onClick}
                >
                  <CtaIcon size={14} aria-hidden="true" />
                  <span>{primaryCta.title}</span>
                </Button>
              )}
              {topbarExtra}
              <LanguageSwitcher compact className="language-switcher--desktop-only" />
              <AppearanceSwitcher
                variant="popover"
                compact={isNarrow}
                scene="crisp"
                side="bottom"
                align="end"
              />
            </div>
          </div>
        </header>

        {/* Scrollable Workspace Content Body (topbar stays pinned above this scrollport) */}
        <div ref={bodyScrollRef} className="ws-body-scroll">
          <main className="ws-body" data-wide={wide ? 'true' : undefined}>
            {alertMessage && (
              <div data-ui-root="" data-ui-scene="crisp" className="ws-shell-alert" role="alert">
                {alertMessage}
              </div>
            )}
            <div className="ws-body-content">{children}</div>
          </main>
        </div>
        {floatingOverlay}
      </div>
    </div>
  );
}
