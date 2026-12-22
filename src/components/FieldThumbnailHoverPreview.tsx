import { useCallback, useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { ZoomIn } from 'lucide-react';
import {
  computeThumbnailCornerBadgeRect, computeThumbnailPreviewFollowOffset, isThumbnailImageEligible, isThumbnailPointerEligible,
  isThumbnailPreviewEnvironmentEligible, reduceThumbnailHoverPreviewState, THUMBNAIL_HOVER_PREVIEW_IDLE, type ThumbnailCornerBadgeRect,
  type ThumbnailHoverPreviewEvent, type ThumbnailHoverPreviewState, type ThumbnailHoverPreviewTransition,
} from '../lib/field-thumbnail-hover-preview.ts';
import { getLocale, useLocale, type SupportedLocale } from '../i18n/index.ts';
import './field-thumbnail-hover-preview.css';
const THUMB_COPY: Record<SupportedLocale, readonly [string, string]> = { 'zh-CN': ['查看图片', '放大预览'], ja: ['画像を見る', '拡大プレビュー'], en: ['View image', 'Enlarged preview'] };

const HOVER_QUERY = '(hover: hover)';
const POINTER_QUERY = '(pointer: fine)';
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
const VIEWER_SELECTOR = '.field-image-viewer, .portal-lightbox, .field-thumb-preview, .avatar-crop-stage, .event-banner-crop-stage, .tweet-ai-crop-stage, .tweet-ai-crop-modal, [data-avatar-crop]';
const MAP_SELECTOR = '.field-map, .field-map-viewport, .map-editor-canvas, .map-canvas, [data-map-canvas]';
const AVATAR_SELECTOR = '.field-chat-avatar, .member-avatar, .team-member-avatar, .customer-portal__brand-mark, [class*="avatar"], [class*="brand-mark"]';
const CLICK_HOST_SELECTOR = 'button, a, [role="button"]';
const TRACKED_POINTER_EVENTS = ['pointerover', 'pointerout', 'pointermove'] as const;
const FOLLOW_MAX_OFFSET_PX = 12;
const PREVIEW_MAX_UPSCALE = 4;
const TARGET_WATCH_MS = 250;
const EXIT_HOLD_MS = 150; // fade-out hold before unmounting; matches the stylesheet's 150ms opacity fade

type FollowOffset = { tx: number; ty: number };
type BadgeBox = ThumbnailCornerBadgeRect & { radius: string };
/** `exit` is what stays mounted, fading out and inert, during the exit hold. */
type PreviewView = { state: ThumbnailHoverPreviewState; img: HTMLImageElement | null; badge: BadgeBox | null; exit: { img: HTMLImageElement; badge: BadgeBox; previewing: boolean } | null };

const IDLE_VIEW: PreviewView = { state: THUMBNAIL_HOVER_PREVIEW_IDLE, img: null, badge: null, exit: null };
const NO_FOLLOW: FollowOffset = { tx: 0, ty: 0 };
const thumbnailIds = new WeakMap<HTMLImageElement, string>();
let lastThumbnailId = 0;

/** Stable string id per <img> element for the pure state machine. */
function thumbnailId(img: HTMLImageElement): string {
  let id = thumbnailIds.get(img);
  if (!id) { lastThumbnailId += 1; id = `thumb-${lastThumbnailId}`; thumbnailIds.set(img, id); }
  return id;
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener('change', update);
    return () => list.removeEventListener('change', update);
  }, [query]);
  return matches;
}

function imageSource(img: HTMLImageElement): string {
  return img.currentSrc || img.getAttribute('src') || '';
}

function isPointInside(rect: DOMRect, x: number, y: number): boolean {
  return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
}

/** Modal dialogs and open popovers sit in the top layer, above anything portaled into <body>. */
function isInTopLayer(img: HTMLImageElement): boolean {
  const layer = img.closest('dialog, [popover]');
  if (!layer) return false;
  try { return layer.matches(':modal, :popover-open'); } catch { return layer instanceof HTMLDialogElement && layer.open; }
}

function isEligibleThumbnail(img: HTMLImageElement): boolean {
  const rect = img.getBoundingClientRect();
  const src = imageSource(img);
  return isThumbnailImageEligible({
    complete: img.complete,
    naturalWidth: img.naturalWidth,
    naturalHeight: img.naturalHeight,
    rect: { width: rect.width, height: rect.height },
    viewport: { width: window.innerWidth, height: window.innerHeight },
    hasSrc: Boolean(src),
    optedOut: Boolean(img.closest('[data-thumbnail-preview="off"]')),
    insideViewer: Boolean(img.closest(VIEWER_SELECTOR)) || isInTopLayer(img),
    insideMapCanvas: Boolean(img.closest(MAP_SELECTOR)),
    isAvatarOrIcon: Boolean(img.closest(AVATAR_SELECTOR)) || /\/icon\.svg(?:$|\?)/i.test(src)
      || (img.getAttribute('aria-hidden') === 'true' && Math.max(rect.width, rect.height) <= 36),
  });
}

/**
 * The thumbnail under the pointer: the hovered <img> itself or, for thumbnail buttons whose
 * <img> is `pointer-events: none`, the host's only image while the pointer is over it.
 */
function resolveThumbnail(node: EventTarget | null, x: number, y: number): HTMLImageElement | null {
  if (node instanceof HTMLImageElement) return node;
  if (!(node instanceof Element)) return null;
  const images = node.closest(CLICK_HOST_SELECTOR)?.getElementsByTagName('img');
  if (!images || images.length !== 1) return null;
  const img = images[0];
  if (getComputedStyle(img).pointerEvents !== 'none') return null;
  return isPointInside(img.getBoundingClientRect(), x, y) ? img : null;
}

/**
 * The control a badge click may forward to. Live field task thumbnails can be bound to purchase
 * actions, multi-select or swipe-rail dismissal; forward only when their click opens the viewer.
 */
function resolveSafeClickTarget(target: HTMLImageElement): HTMLElement | null {
  const host = target.closest<HTMLElement>(CLICK_HOST_SELECTOR);
  if (!host) return target;
  if (!host.classList.contains('live-field-task__thumbnail')) return host;
  if (host.hasAttribute('aria-pressed') || host.tabIndex < 0) return null;
  return ((l => l.includes('查看图片') || l.includes(THUMB_COPY[getLocale()][0]))(host.getAttribute('aria-label') ?? '')) ? host : null;
}

/** Contain-fit the natural image into the preview box, limiting upscaling of tiny sources. */
function fitPreviewSize(img: HTMLImageElement): { width: number; height: number } {
  const maxWidth = Math.min(window.innerWidth * 0.92, 1600);
  const maxHeight = window.innerHeight * 0.9;
  const scale = Math.min(maxWidth / img.naturalWidth, maxHeight / img.naturalHeight, PREVIEW_MAX_UPSCALE);
  return { width: Math.round(img.naturalWidth * scale), height: Math.round(img.naturalHeight * scale) };
}

function sameBadge(a: BadgeBox | null, b: BadgeBox): boolean {
  return a !== null && a.left === b.left && a.top === b.top && a.size === b.size && a.radius === b.radius;
}

/** Flush corner badge whose outer corner mirrors the radius clipping the thumbnail (its own, or a corner-sharing parent's). */
function measureBadge(img: HTMLImageElement): BadgeBox {
  const rect = img.getBoundingClientRect();
  const own = getComputedStyle(img).borderBottomRightRadius;
  const parent = parseFloat(own) > 0 ? null : img.parentElement;
  const host = parent?.getBoundingClientRect();
  const clip = parent && host && Math.abs(host.right - rect.right) <= 2 && Math.abs(host.bottom - rect.bottom) <= 2 ? getComputedStyle(parent) : null;
  return { ...computeThumbnailCornerBadgeRect(rect), radius: clip && clip.overflow !== 'visible' ? clip.borderBottomRightRadius : own };
}

/**
 * Site-wide desktop thumbnail hover preview. Hovering a thumbnail with a mouse shows a quiet flush corner zoom
 * badge; resting on it shows a fullscreen peek that fades out as soon as the pointer leaves; clicking the badge
 * forwards to the thumbnail's own click (the formal image viewer). Touch and pen input never activate it.
 */
export default function FieldThumbnailHoverPreview() {
  const { locale } = useLocale();
  const hoverHover = useMediaQuery(HOVER_QUERY);
  const pointerFine = useMediaQuery(POINTER_QUERY);
  const reducedMotion = useMediaQuery(REDUCED_MOTION_QUERY);
  const enabled = isThumbnailPreviewEnvironmentEligible({ hoverHover, pointerFine });
  const [view, setView] = useState<PreviewView>(IDLE_VIEW);
  const [follow, setFollow] = useState<FollowOffset>(NO_FOLLOW);
  const stateRef = useRef<ThumbnailHoverPreviewState>(THUMBNAIL_HOVER_PREVIEW_IDLE);
  const targetRef = useRef<HTMLImageElement | null>(null);
  const badgeRef = useRef<HTMLButtonElement | null>(null);
  const exitTimerRef = useRef<number | undefined>(undefined);

  const dispatch = useCallback((event: ThumbnailHoverPreviewEvent, img?: HTMLImageElement): ThumbnailHoverPreviewTransition => {
    const prev = stateRef.current;
    const transition = reduceThumbnailHoverPreviewState(prev, event);
    const next = transition.state;
    if (next === prev) return transition;
    const target = next.phase === 'idle' ? null : img ?? targetRef.current;
    stateRef.current = target ? next : THUMBNAIL_HOVER_PREVIEW_IDLE;
    targetRef.current = target;
    // What disappears fades out through a brief inert hold; badge clicks, hard dismissals and reduced motion unmount at once.
    const immediate = reducedMotion || event.type === 'badge-click' || event.type === 'dismiss';
    const fades = !immediate && (!target || prev.phase === 'preview');
    const keepExit = !immediate && !fades && next.phase === 'badge'; // a returning badge lets a fading preview finish
    const badge = target ? measureBadge(target) : null;
    setView(current => {
      const exit = fades && current.img && current.badge
        ? { img: current.img, badge: current.badge, previewing: current.state.phase === 'preview' } : keepExit ? current.exit : null;
      return target && badge ? { state: next, img: target, badge, exit } : { ...IDLE_VIEW, exit };
    });
    if (!keepExit) window.clearTimeout(exitTimerRef.current);
    if (fades) exitTimerRef.current = window.setTimeout(() => setView(v => (v.exit ? { ...v, exit: null } : v)), EXIT_HOLD_MS);
    return transition;
  }, [reducedMotion]);

  // Global mouse tracking; touch and pen pointers are ignored outright.
  useEffect(() => {
    if (!enabled) return;
    const track = (event: PointerEvent) => {
      if (!isThumbnailPointerEligible(event.pointerType)) return;
      const node = event.type === 'pointerout' ? event.relatedTarget : event.target;
      // Moving from the thumbnail onto its own badge must not dismiss it.
      if (node instanceof Node && badgeRef.current?.contains(node)) return;
      const current = targetRef.current;
      if (event.type === 'pointermove' && current && node === current) return;
      const img = resolveThumbnail(node, event.clientX, event.clientY);
      if (img && (img === current || isEligibleThumbnail(img))) {
        dispatch({ type: 'image-enter', targetId: thumbnailId(img) }, img);
        return;
      }
      const { targetId } = stateRef.current;
      if (targetId) dispatch({ type: 'image-leave', targetId });
    };
    const options = { capture: true, passive: true } as const;
    for (const type of TRACKED_POINTER_EVENTS) document.addEventListener(type, track, options);
    return () => {
      for (const type of TRACKED_POINTER_EVENTS) document.removeEventListener(type, track, options);
      dispatch({ type: 'dismiss' });
    };
  }, [enabled, dispatch]);

  // While a badge or preview is up, anything that moves or hides the thumbnail dismisses at once.
  const active = enabled && view.state.phase !== 'idle';
  useEffect(() => {
    if (!active) return;
    const onScroll = (event: Event) => {
      const scrolled = event.target;
      const img = targetRef.current;
      if (!(scrolled instanceof Node) || !img || scrolled.contains(img)) dispatch({ type: 'scroll' });
    };
    const onKeyDown = (event: Event) => {
      if (!(event instanceof KeyboardEvent) || event.key !== 'Escape') return;
      if (stateRef.current.phase === 'preview') { event.preventDefault(); event.stopPropagation(); }
      dispatch({ type: 'escape' });
    };
    const onPointerDown = (event: Event) => {
      if (!(event.target instanceof Node && badgeRef.current?.contains(event.target))) dispatch({ type: 'dismiss' });
    };
    const passiveCapture = { capture: true, passive: true };
    const listeners: Array<[string, (event: Event) => void, AddEventListenerOptions]> = [
      ['scroll', onScroll, passiveCapture],
      ['wheel', () => dispatch({ type: 'scroll' }), passiveCapture],
      ['resize', () => dispatch({ type: 'dismiss' }), passiveCapture],
      ['pointerdown', onPointerDown, passiveCapture],
      ['keydown', onKeyDown, { capture: true }],
      ['blur', () => dispatch({ type: 'blur' }), {}],
    ];
    for (const [type, listener, options] of listeners) window.addEventListener(type, listener, options);
    const watch = window.setInterval(() => {
      const img = targetRef.current;
      const badge = img?.isConnected ? measureBadge(img) : null;
      if (!img || !badge || badge.size <= 0) dispatch({ type: 'dismiss' });
      else setView(prev => (prev.img === img && !sameBadge(prev.badge, badge) ? { ...prev, badge } : prev));
    }, TARGET_WATCH_MS);
    return () => {
      window.clearInterval(watch);
      for (const [type, listener, options] of listeners) window.removeEventListener(type, listener, options);
    };
  }, [active, dispatch]);

  const { state, img, exit } = view;
  const previewing = state.phase === 'preview';
  const leaving = state.phase === 'idle'; // only a fading exit snapshot can still be on screen
  const badge = leaving ? exit?.badge : view.badge;
  if (!enabled || !badge || typeof document === 'undefined') return null;

  const updateFollow = (x: number, y: number) => {
    const next = computeThumbnailPreviewFollowOffset({ x, y }, badge, FOLLOW_MAX_OFFSET_PX, reducedMotion);
    setFollow(prev => (prev.tx === next.tx && prev.ty === next.ty ? prev : next));
  };
  const onBadgeEnter = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const { targetId } = stateRef.current;
    if (!isThumbnailPointerEligible(event.pointerType) || !targetId) return;
    dispatch({ type: 'badge-enter', targetId });
    updateFollow(event.clientX, event.clientY);
  };
  const onBadgeMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (isThumbnailPointerEligible(event.pointerType) && stateRef.current.phase === 'preview') updateFollow(event.clientX, event.clientY);
  };
  const onBadgeLeave = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!isThumbnailPointerEligible(event.pointerType)) return;
    const target = targetRef.current;
    const stillOnImage = Boolean(target?.isConnected && isPointInside(target.getBoundingClientRect(), event.clientX, event.clientY));
    dispatch({ type: 'badge-leave', stillOnImage });
  };
  const onBadgeClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const target = targetRef.current;
    // Unmount at once (no fade), then forward to the thumbnail's own viewer-opening control (see resolveSafeClickTarget).
    const transition = flushSync(() => dispatch({ type: 'badge-click' }));
    const clickTarget = transition.forwardClick && target?.isConnected ? resolveSafeClickTarget(target) : null;
    clickTarget?.click();
  };

  const overlayImg = previewing ? img : exit?.previewing ? exit.img : null; // the live peek, or one fading out
  const fitted = overlayImg ? fitPreviewSize(overlayImg) : null;
  const imageStyle = fitted
    && ({ width: fitted.width, height: fitted.height, '--thumb-follow-x': `${follow.tx}px`, '--thumb-follow-y': `${follow.ty}px` } as CSSProperties);

  return createPortal(
    <div className="field-thumb-preview" data-thumbnail-preview="off">
      {overlayImg && imageStyle && <div className="field-thumb-preview__overlay" aria-hidden="true" data-leaving={previewing ? undefined : ''}>
        <img className="field-thumb-preview__image" src={imageSource(overlayImg)} alt={overlayImg.alt} referrerPolicy="no-referrer"
          decoding="sync" draggable={false} style={imageStyle} />
      </div>}
      <button ref={badgeRef} type="button" className="field-thumb-preview__badge" tabIndex={-1} aria-label={THUMB_COPY[locale][1]}
        data-active={previewing ? '' : undefined} data-leaving={leaving ? '' : undefined}
        style={{ left: badge.left, top: badge.top, width: badge.size, height: badge.size, '--thumb-corner-radius': badge.radius } as CSSProperties}
        onPointerEnter={onBadgeEnter} onPointerMove={onBadgeMove} onPointerLeave={onBadgeLeave}
        onMouseDown={event => event.preventDefault()} onClick={onBadgeClick}>
        <ZoomIn size={11} strokeWidth={2.25} aria-hidden="true" />
      </button>
    </div>,
    document.body,
  );
}
