import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Camera, Check, ChevronLeft, ChevronRight, CircleMinus, ClipboardList, Clock, Image as ImageIcon, Images, ListChecks, MapPin, MessageCircle, Minus, MoreHorizontal, Pencil, X } from 'lucide-react';
import type { CloudDemandTask, FieldDemandImage } from '../lib/cloud-demand.ts';
import type { FieldBoothTodoSummary } from '../lib/field-booth-todos.ts';
import { taskBoothPhoto, taskCatalogImages } from '../lib/field-task-images.ts';
import { signDemandImages, type FieldTaskLocationScope } from '../lib/field-task-location.ts';
import { FIELD_ACTION_LABELS, type FieldAction, type FieldTaskPreferences } from '../lib/field-preferences.ts';
import { useFieldGesture } from './useFieldGesture.ts';
import './live-field-task-card.css';

type ImageKind = 'map' | 'catalog' | 'booth';
type Direction = 'left' | 'right';
type Panel = Direction | 'menu';
type SwipeMotion = { direction: Direction; offset: number | null };

type Props = {
  task: CloudDemandTask;
  tasks: readonly CloudDemandTask[];
  summary: FieldBoothTodoSummary;
  status: 'pending' | 'partial' | 'recorded';
  priority?: CloudDemandTask['priority'];
  gestureVersion?: string;
  preferences: FieldTaskPreferences;
  scope: FieldTaskLocationScope;
  selected?: boolean;
  selecting?: boolean;
  onSelect: () => void;
  onStartSelect: () => void;
  onAction: (action: FieldAction, target: HTMLElement) => void;
  onImage: (kind: ImageKind, target: HTMLElement) => void;
  mapPreview?: ReactNode;
  deferPanel?: ReactNode;
  deferredLabel?: string;
  provisionalLabel?: string;
  purchaseSyncLabel?: string;
  busy?: boolean;
};

const yen = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' });
const imageLabels: Record<ImageKind, string> = { map: '地图定位', catalog: '品书图', booth: '摊位图' };
const directionLabels: Record<Direction, string> = { left: '左滑动作', right: '右滑动作' };
const actionIcons: Partial<Record<FieldAction, typeof Check>> = {
  detail: ClipboardList,
  'catalog-images': Images,
  'booth-photo': ImageIcon,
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
const compactActionLabels: Partial<Record<FieldAction, string>> = {
  detail: '详情',
  'focus-price': '实际单价',
  'focus-note': '评论',
  'catalog-images': '品书图',
  'booth-photo': '摊位图',
  camera: '拍照',
  'edit-partial': '记录少货',
  'edit-unavailable': '记录无货',
  'complete-full': '完成',
  'complete-partial': '少货完成',
  'complete-unavailable': '无货完成',
  'complete-cancelled': '取消完成',
  locate: '地图定位',
  share: '引用到聊天',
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

function canDragRail(target: EventTarget) {
  return target instanceof Element && !target.closest('button, input, select, textarea, label, a, [role="listbox"], .field-deferral-recipient-list');
}

export default function LiveFieldTaskCard({
  task, tasks, summary, status, priority = task.priority, gestureVersion, preferences, scope,
  selected = false, selecting = false, onSelect, onStartSelect, onAction, onImage, mapPreview, deferPanel,
  deferredLabel, provisionalLabel, purchaseSyncLabel, busy = false,
}: Props) {
  const panelId = useId();
  const [panel, setPanel] = useState<Panel | null>(null);
  const [motion, setMotion] = useState<SwipeMotion>();
  const [imageOverride, setImageOverride] = useState<{ preference: ImageKind; kind: ImageKind }>();
  const [failedImages, setFailedImages] = useState<ReadonlySet<string>>(() => new Set());
  const [signedPreview, setSignedPreview] = useState<{ path: string; url: string }>();
  const thumbnail = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const focusRail = useRef(false);
  const showCheckbox = preferences.controls === 'checkbox' || preferences.controls === 'both';
  const showThumbnail = preferences.controls === 'image' || preferences.controls === 'both';
  const showMore = preferences.showMoreActions && !selecting;
  const defaultImage: ImageKind = preferences.thumbnail;
  const gestureScope = [task.taskId, gestureVersion, selecting, busy].join(':');
  const imageKind = imageOverride?.preference === defaultImage ? imageOverride.kind : defaultImage;
  const image = showThumbnail && imageKind !== 'map' ? firstImage(tasks.flatMap(row => {
    if (imageKind === 'catalog') return taskCatalogImages(row);
    const boothPhoto = taskBoothPhoto(row);
    return boothPhoto ? [boothPhoto] : [];
  }), failedImages) : undefined;
  const imagePath = image?.path;
  const imageUrl = imagePath ? (signedPreview?.path === imagePath ? signedPreview.url : undefined) : image?.url;
  const nextImage = imageKind === 'catalog' ? 'booth' : 'catalog';
  const activePanel = selecting || (panel === 'menu' && !showMore) || (panel && panel !== 'menu' && !canOpen(panel)) ? null : panel;
  const activeDirection = activePanel && activePanel !== 'menu' ? activePanel : undefined;
  const heading = [task.boothCode, task.boothName].filter(Boolean).join(' · ');
  const products = summary.products.map(({ name, unitPriceMinor, quantity }) =>
    `${name} ${unitPriceMinor === null ? '—' : yen.format(unitPriceMinor)} ×${quantity}`).join(' · ');
  const total = summary.totalMinor !== null ? yen.format(summary.totalMinor)
    : summary.unpricedCount > 0 ? `${summary.pricedSubtotalMinor === null ? '' : `${yen.format(summary.pricedSubtotalMinor)} + `}待补价` : '—';

  const { client, teamId, eventId, userId } = scope;
  useEffect(() => {
    const target = thumbnail.current;
    if (!imagePath || !target) return;
    const request = new AbortController();
    function sign() {
      void signDemandImages({ client, teamId, eventId, userId }, [{ path: imagePath, url: '', alt: '' }], request.signal).then(([signed]) => {
        if (!request.signal.aborted && signed?.url && imagePath) setSignedPreview({ path: imagePath, url: signed.url });
      }).catch(() => { /* The full gallery can retry an unavailable preview. */ });
    }
    if (typeof IntersectionObserver === 'undefined') sign();
    else {
      const observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) { observer.disconnect(); sign(); }
      }, { rootMargin: '80px' });
      observer.observe(target);
      return () => { observer.disconnect(); request.abort(); };
    }
    return () => request.abort();
  }, [client, teamId, eventId, userId, imagePath]);

  useLayoutEffect(() => {
    if (!activeDirection || !focusRail.current) return;
    focusRail.current = false;
    const control = rail.current?.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]');
    (control ?? rail.current)?.focus({ preventScroll: true });
  }, [activeDirection]);

  function canOpen(direction: Direction) {
    const config = preferences.swipe[direction];
    return (config.mode === 'icons' && config.actions.length > 0) || (config.mode === 'defer' && Boolean(deferPanel));
  }

  function perform(action: FieldAction, target: HTMLElement) {
    if (action === 'none') return;
    if (action === 'select') {
      setPanel(null);
      onStartSelect();
      return;
    }
    if (!busy || !writeActions.has(action)) onAction(action, target);
  }

  function reveal(direction: Direction, focus = false) {
    focusRail.current = focus;
    setMotion({ direction, offset: null });
    setPanel(direction);
  }

  function swipe(direction: Direction) {
    if (activeDirection) {
      if (direction !== activeDirection) setPanel(null);
    } else if (canOpen(direction)) {
      reveal(direction);
    }
  }

  function slide(offset: number) {
    if (offset === 0) {
      setMotion(previous => previous && { ...previous, offset: null });
      return;
    }
    const direction = activeDirection ?? (offset < 0 ? 'left' : 'right');
    if (canOpen(direction)) setMotion({ direction, offset });
    else setMotion(previous => previous && { ...previous, offset: null });
  }

  function imageAction(action: FieldTaskPreferences['image']['single'], target: HTMLElement) {
    if (action === 'switch') {
      setImageOverride({ preference: defaultImage, kind: nextImage });
    } else if (action === 'view') {
      onImage(imageKind, target);
    } else {
      perform(action, target);
    }
  }

  const swipeGesture = selecting ? {} : { onSwipe: swipe, onOffset: slide };
  const faceGesture = useFieldGesture({ ...swipeGesture, scope: gestureScope });
  const railGesture = useFieldGesture({ ...swipeGesture, scope: gestureScope, disabled: !activeDirection });
  const bodyGesture = useFieldGesture({
    ...swipeGesture,
    scope: gestureScope,
    onSingle: activeDirection ? undefined : target => selecting ? onSelect() : perform('detail', target),
    onDouble: selecting || activeDirection ? undefined : target => perform(preferences.body.double, target),
    onHold: selecting || activeDirection ? undefined : target => perform(preferences.body.hold, target),
  });
  const checkGesture = useFieldGesture({
    ...swipeGesture,
    scope: gestureScope,
    onSingle: activeDirection ? undefined : target => selecting ? onSelect() : perform(preferences.checkbox.single, target),
    onDouble: selecting || activeDirection ? undefined : target => perform(preferences.checkbox.double, target),
    onHold: selecting || activeDirection ? undefined : target => perform(preferences.checkbox.hold, target),
  });
  const imageGesture = useFieldGesture({
    ...swipeGesture,
    scope: gestureScope,
    onSingle: activeDirection ? undefined : target => selecting ? onSelect() : imageAction(preferences.image.single, target),
    onDouble: selecting || activeDirection ? undefined : target => imageAction(preferences.image.double, target),
    onHold: selecting || activeDirection ? undefined : target => imageAction(preferences.image.hold, target),
  });
  const moreGesture = useFieldGesture({
    ...swipeGesture,
    scope: gestureScope,
    onSingle: activeDirection ? undefined : () => setPanel(activePanel ? null : 'menu'),
    disabled: selecting,
  });
  const selectionLabel = selected ? '取消选择' : '选择';
  const checkActionLabel = selecting ? selectionLabel : FIELD_ACTION_LABELS[preferences.checkbox.single];
  const railDirection = activeDirection ?? (selecting || activePanel === 'menu' ? undefined : motion?.direction);
  const sidebar = railDirection && preferences.swipe[railDirection];
  const railActions = sidebar?.mode === 'icons' ? [...new Set(sidebar.actions)].slice(0, 3) : [];
  const railWidth = sidebar?.mode === 'defer' ? '100%' : `${railActions.length * 62 + 8}px`;
  const railId = `${panelId}-swipe`;
  const menuActions = [...new Set<FieldAction>([preferences.body.double, preferences.body.hold])]
    .filter(action => action !== 'select' && action !== 'none');
  const firstImageAction = preferences.image.single;
  const thumbnailAction = firstImageAction === 'switch' ? `切换到${imageLabels[nextImage]}`
    : firstImageAction === 'view' ? imageKind === 'map' ? '在地图上查看' : '查看图片'
    : FIELD_ACTION_LABELS[firstImageAction];
  const thumbnailLabel = selecting ? `${selectionLabel} · ${heading}` : `${imageLabels[imageKind]} · ${thumbnailAction}`;
  const check = showCheckbox && <button type="button" className="live-field-task__check" aria-pressed={selecting ? selected : undefined}
    tabIndex={activeDirection ? -1 : undefined} aria-label={`${checkActionLabel} · ${heading}`} {...checkGesture}>
    <span className="live-field-task__check-mark">{status === 'partial' && !selecting
      ? <Minus size={16} aria-hidden="true" /> : <Check size={16} aria-hidden="true" />}</span>
  </button>;
  const thumbnailButton = showThumbnail && <button ref={thumbnail} type="button" className="live-field-task__thumbnail"
    aria-label={thumbnailLabel} aria-pressed={selecting ? selected : undefined}
    tabIndex={activeDirection ? -1 : undefined} {...imageGesture}>
    {image && imageUrl ? <img src={imageUrl} alt={image.alt || imageLabels[imageKind]} loading="lazy" decoding="async" referrerPolicy="no-referrer"
      onError={() => setFailedImages(previous => new Set([...previous, image.path ?? image.url]))} />
      : imageKind === 'map' && mapPreview ? mapPreview : <ImageIcon size={23} aria-hidden="true" />}
    <span>{imageLabels[imageKind]}</span>
  </button>;
  const more = showMore && <button ref={moreButton} type="button" className="live-field-task__more" aria-label="更多操作"
    aria-controls={activePanel === 'menu' ? panelId : undefined} aria-expanded={activePanel === 'menu'} hidden={Boolean(activeDirection)} {...moreGesture}>
    <MoreHorizontal size={20} aria-hidden="true" />
  </button>;

  function actionButton(action: FieldAction, compact = false) {
    const Icon = actionIcons[action] ?? Pencil;
    const label = FIELD_ACTION_LABELS[action];
    return <button key={action} type="button" className="live-field-task__action" aria-label={label}
      disabled={busy && writeActions.has(action)} onClick={event => perform(action, event.currentTarget)}>
      <Icon size={17} aria-hidden="true" /><span>{compact ? compactActionLabels[action] ?? label : label}</span>
    </button>;
  }

  return <article className="live-field-task" data-no-swipe data-check={showCheckbox} data-check-side={preferences.checkSide}
    data-selected={selected} data-priority={priority} data-result={status} aria-busy={busy || undefined}
    onKeyDown={event => {
      if (event.key !== 'Escape' || !activePanel) return;
      event.preventDefault();
      event.stopPropagation();
      setPanel(null);
      requestAnimationFrame(() => (moreButton.current ?? body.current)?.focus({ preventScroll: true }));
    }}>
    <div className="live-field-task__card">
      <div className="live-field-task__slide" data-swipe-direction={railDirection} data-swipe-open={Boolean(activeDirection)}
        data-swiping={motion?.offset != null} style={{ '--task-rail-width': railWidth, '--task-swipe-offset': `${motion?.offset ?? 0}px` } as CSSProperties}>
        {railDirection && <div {...railGesture} ref={rail} className="live-field-task__rail" id={railId} data-mode={sidebar?.mode} tabIndex={-1}
          onPointerDown={event => { if (canDragRail(event.target)) railGesture.onPointerDown?.(event); }}
          onClick={event => { if (canDragRail(event.target)) railGesture.onClick?.(event); }}
          onDoubleClick={event => { if (canDragRail(event.target)) railGesture.onDoubleClick?.(event); }}
          role="group" aria-label={directionLabels[railDirection]} aria-hidden={!activeDirection} inert={!activeDirection}>
          {sidebar?.mode === 'defer' ? deferPanel : railActions.map(action => actionButton(action, true))}
        </div>}
        <div className="live-field-task__face" {...faceGesture}>
          {preferences.checkSide === 'left' && check}
          <div className="live-field-task__row">
            {preferences.imageSide === 'left' && thumbnailButton}
            <button ref={body} type="button" className="live-field-task__body" aria-pressed={selecting ? selected : undefined}
              tabIndex={activeDirection ? -1 : undefined} {...bodyGesture}>
              <strong className="live-field-task__title"><span className="live-field-task__heading">{task.boothCode}</span>
                {task.boothName && <span className="live-field-task__circle">{task.boothName}</span>}</strong>
              <span className="live-field-task__products">{products}</span>
              <span className="live-field-task__total"><span>合计</span> {total}</span>
              {(provisionalLabel || deferredLabel || purchaseSyncLabel) && <span className="live-field-task__flags">
                {provisionalLabel && <span>{provisionalLabel}</span>}
                {deferredLabel && <span><Clock size={13} aria-hidden="true" />{deferredLabel}</span>}
                {purchaseSyncLabel && <span>{purchaseSyncLabel}</span>}
              </span>}
            </button>
            {preferences.imageSide === 'right' && thumbnailButton}
            {more}
          </div>
          {preferences.checkSide === 'right' && check}
        </div>
      </div>
      {activePanel === 'menu' && <div id={panelId} className="live-field-task__panel" role="group" aria-label="任务动作">
        {(['left', 'right'] as const).filter(canOpen).map(direction => {
          const Icon = direction === 'left' ? ChevronLeft : ChevronRight;
          return <button key={direction} type="button" className="live-field-task__action" onClick={() => reveal(direction, true)}>
            <Icon size={17} aria-hidden="true" /><span>{directionLabels[direction]}</span>
          </button>;
        })}
        {actionButton('select')}
        {menuActions.map(action => actionButton(action))}
        {showThumbnail && firstImageAction !== 'view' && <button type="button" className="live-field-task__action"
          onClick={event => onImage(imageKind, event.currentTarget)}>
          <ImageIcon size={17} aria-hidden="true" /><span>查看{imageLabels[imageKind]}</span>
        </button>}
      </div>}
    </div>
  </article>;
}
