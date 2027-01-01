import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { computeMentionPopupPlacement, type MentionPopupPlacement } from '../lib/field-composer-motion.ts';
import { fieldChatBoothKey, type FieldChatBooth } from '../lib/field-chat-booths.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import { fieldDeepChatBoothStatusLabels } from '../i18n/field-deep-helpers.ts';

export type FieldComposerMentionItem = {
  key: string;
  label: string;
  hint?: string;
  onSelect: () => void;
};

type Props = {
  open: boolean;
  mode: 'mention' | 'booth';
  /** The composer form; the popup sits directly above (or below) it. */
  anchorRef: RefObject<HTMLElement | null>;
  /** An attachments tray drawn above the composer, kept uncovered. */
  attachmentsRef?: RefObject<HTMLElement | null>;
  mentionItems?: readonly FieldComposerMentionItem[];
  mentionLoading?: boolean;
  mentionError?: string;
  onRetryMentions?: () => void;
  /** Shows the "tap @ again for booths" hint in mention mode. */
  boothsEnabled?: boolean;
  booths?: readonly FieldChatBooth[];
  displayBoothCode?: (code: string) => string;
  activeIndex?: number;
  boothListId?: string;
  onPickBooth?: (booth: FieldChatBooth) => void;
  hasMoreBooths?: boolean;
  onLoadMore?: () => void;
  /** A press outside both the popup and its composer asks the owner to clear the query. */
  onRequestClose?: () => void;
  /** Selector for outside controls (e.g. chat avatars) that consume the active query instead of dismissing it. */
  ignoreOutsideSelector?: string;
};

const EXIT_MS = 180;

function prefersReducedMotion() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function keepComposerFocus(event: MouseEvent) {
  event.preventDefault();
}

let safeAreaProbe: HTMLDivElement | null = null;
function readSafeTop(anchor: Element | null) {
  const page = anchor?.closest('.live-field-page') ?? document.querySelector('.live-field-page');
  if (page) {
    const raw = getComputedStyle(page).getPropertyValue('--live-field-safe-top').trim();
    const value = parseFloat(raw);
    if (raw.endsWith('px') && Number.isFinite(value)) return value;
  }
  if (!safeAreaProbe?.isConnected) {
    safeAreaProbe = document.createElement('div');
    safeAreaProbe.setAttribute('aria-hidden', 'true');
    safeAreaProbe.style.cssText = 'position:fixed;top:0;left:0;width:0;height:env(safe-area-inset-top,0px);visibility:hidden;pointer-events:none;';
    document.body.appendChild(safeAreaProbe);
  }
  return safeAreaProbe.getBoundingClientRect().height;
}

function samePlacement(a: MentionPopupPlacement | undefined, b: MentionPopupPlacement) {
  return Boolean(a) && a!.placement === b.placement && a!.left === b.left && a!.width === b.width &&
    a!.top === b.top && a!.bottom === b.bottom && a!.maxHeight === b.maxHeight;
}

function boothMeta(booth: FieldChatBooth, statusLabels: Record<FieldChatBooth['status'], string>) {
  return [booth.eventDay?.slice(5).replace('-', '/'), booth.hallName, statusLabels[booth.status]].filter(Boolean).join(' · ');
}

/**
 * `@` member/hall and `@@` booth candidates for the chat and comment composers.
 * Portaled to the body so sheets and chat panels never clip it.
 */
export default function FieldComposerMentionPopup(props: Props) {
  const { locale, t } = useFieldDeepMessages();
  const boothStatusLabels = fieldDeepChatBoothStatusLabels(locale);
  const { open, anchorRef, attachmentsRef } = props;
  const [closing, setClosing] = useState(false);
  const [previousOpen, setPreviousOpen] = useState(open);
  if (previousOpen !== open) {
    setPreviousOpen(open);
    setClosing(!open && !prefersReducedMotion());
  }
  // The exit animation replays the last open content, not the already-cleared query.
  const snapshot = useRef(props);
  useLayoutEffect(() => { if (open) snapshot.current = props; });
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(() => setClosing(false), EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [closing]);
  const mounted = open || closing;

  const popupRef = useRef<HTMLDivElement>(null);
  const requestClose = useRef(props.onRequestClose);
  requestClose.current = props.onRequestClose;
  const ignoreOutside = useRef(props.ignoreOutsideSelector);
  ignoreOutside.current = props.ignoreOutsideSelector;
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    document.addEventListener('pointerdown', event => {
      const target = event.target;
      if (!(target instanceof Node) || popupRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      if (ignoreOutside.current && target instanceof Element && target.closest(ignoreOutside.current)) return;
      requestClose.current?.();
    }, { capture: true, passive: true, signal: controller.signal });
    return () => controller.abort();
  }, [open, anchorRef]);

  const [placement, setPlacement] = useState<MentionPopupPlacement>();
  const scheduleMeasure = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    if (!mounted) return;
    let frame = 0;
    let safeTop = readSafeTop(anchorRef.current);
    function measure() {
      frame = 0;
      const anchor = anchorRef.current;
      if (!anchor?.isConnected) return;
      const rect = anchor.getBoundingClientRect();
      if (!rect.width && !rect.height) return;
      let top = rect.top;
      const tray = attachmentsRef?.current;
      if (tray?.isConnected) {
        const trayRect = tray.getBoundingClientRect();
        if (trayRect.height > 0) top = Math.min(top, trayRect.top);
      }
      const viewport = window.visualViewport;
      const next = computeMentionPopupPlacement({
        anchorTop: top,
        anchorBottom: rect.bottom,
        anchorLeft: rect.left,
        anchorWidth: rect.width,
        viewportTop: viewport?.offsetTop ?? 0,
        viewportLeft: viewport?.offsetLeft ?? 0,
        viewportWidth: viewport?.width ?? window.innerWidth,
        viewportHeight: viewport?.height ?? window.innerHeight,
        layoutHeight: document.documentElement.clientHeight || window.innerHeight,
        safeTopPx: safeTop,
      });
      setPlacement(previous => samePlacement(previous, next) ? previous : next);
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    const resize = () => { safeTop = readSafeTop(anchorRef.current); schedule(); };
    scheduleMeasure.current = schedule;
    measure();
    const controller = new AbortController();
    const passive: AddEventListenerOptions = { passive: true, signal: controller.signal };
    window.visualViewport?.addEventListener('resize', resize, passive);
    window.visualViewport?.addEventListener('scroll', schedule, passive);
    window.addEventListener('resize', resize, passive);
    window.addEventListener('scroll', schedule, { ...passive, capture: true });
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(schedule);
    if (anchorRef.current) observer?.observe(anchorRef.current);
    if (attachmentsRef?.current) observer?.observe(attachmentsRef.current);
    return () => {
      controller.abort();
      observer?.disconnect();
      cancelAnimationFrame(frame);
      scheduleMeasure.current = () => {};
    };
  }, [mounted, anchorRef, attachmentsRef]);
  // Content above the composer (an attachments tray, a growing draft) can move without resizing the anchor.
  useLayoutEffect(() => { if (mounted) scheduleMeasure.current(); });

  if (!mounted || typeof document === 'undefined') return null;
  const view = open ? props : snapshot.current;
  const style: CSSProperties = placement
    ? {
      left: placement.left,
      width: placement.width,
      maxHeight: placement.maxHeight,
      ...(placement.placement === 'above' ? { bottom: placement.bottom } : { top: placement.top }),
    }
    : { left: 0, top: 0, visibility: 'hidden' };
  const booths = view.booths ?? [];
  const items = view.mentionItems ?? [];
  const listId = view.boothListId;
  const activeIndex = view.activeIndex ?? -1;

  const scene = anchorRef.current?.closest<HTMLElement>('[data-ui-scene]')?.dataset.uiScene ?? 'expressive';
  return createPortal(<div ref={popupRef} className="field-chat-mentions field-chat-mentions-portal" data-ui-scene={scene}
    data-composer-popup="" data-no-swipe=""
    data-mode={view.mode} data-state={open ? 'open' : 'closing'} data-placement={placement?.placement ?? 'above'}
    inert={!open || undefined} style={style} onClick={event => event.stopPropagation()}>
    {(!placement || placement.maxHeight >= 80) && <div className="field-composer-popup-header" aria-hidden="true">
      {view.mode === 'booth'
        ? <><span className="field-composer-popup-token">@@</span><span>{t('mentionPopupBoothHeader')}</span></>
        : <><span className="field-composer-popup-token">@</span><span>{t('mentionPopupMemberHeader')}</span>
          {view.boothsEnabled && <small>{t('mentionPopupTapAtBoothHint')}</small>}</>}
    </div>}
    {view.mode === 'booth'
      ? <div id={listId} role="listbox" aria-label={t('mentionPopupBoothListAria')} className="field-composer-popup-list" onScroll={event => {
        const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
        if (view.hasMoreBooths && scrollTop + clientHeight >= scrollHeight - 30) view.onLoadMore?.();
      }}>
        {booths.map((booth, index) => <button key={fieldChatBoothKey(booth)} id={listId ? `${listId}-${index}` : undefined} role="option"
          aria-selected={index === activeIndex} type="button" className="field-composer-popup-option"
          onMouseDown={keepComposerFocus} onClick={() => view.onPickBooth?.(booth)}>
          <span className="field-composer-popup-primary"><strong>{view.displayBoothCode?.(booth.code) ?? booth.code}</strong>{booth.boothName ? ` · ${booth.boothName}` : ''}</span>
          <small>{boothMeta(booth, boothStatusLabels)}</small>
        </button>)}
        {!booths.length && <p>{t('mentionPopupBoothEmpty')}</p>}
      </div>
      : <div id={listId} role="listbox" aria-label={t('mentionPopupMemberListAria')} className="field-composer-popup-list">
        {items.map((item, index) => <button key={item.key} id={listId ? `${listId}-${index}` : undefined} role="option"
          aria-selected={index === activeIndex} type="button" className="field-composer-popup-option"
          onMouseDown={keepComposerFocus} onClick={item.onSelect}>
          <span className="field-composer-popup-primary">@{item.label}</span>{item.hint && <small>{item.hint}</small>}
        </button>)}
        {view.mentionLoading && <p role="status">{t('mentionPopupMemberLoading')}</p>}
        {!items.length && !view.mentionLoading && !view.mentionError && <p>{t('mentionPopupMemberEmpty')}</p>}
        {view.mentionError && <button type="button" className="field-composer-popup-option field-composer-popup-retry"
          onMouseDown={keepComposerFocus} onClick={view.onRetryMentions}>{view.mentionError} {t('chatRetryBtn')}</button>}
      </div>}
  </div>, document.body);
}
