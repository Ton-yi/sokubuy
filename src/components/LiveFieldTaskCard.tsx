import { useId, useState, type CSSProperties, type ReactNode } from 'react';
import { Camera, Check, ChevronLeft, ChevronRight, CircleMinus, ClipboardList, Clock, Image as ImageIcon, Images, ListChecks, MoreHorizontal, Pencil, X } from 'lucide-react';
import type { CloudDemandImage, CloudDemandTask } from '../lib/cloud-demand.ts';
import type { FieldTaskState } from '../lib/field-operations.ts';
import { FIELD_ACTION_LABELS, type FieldAction, type FieldTaskPreferences } from '../lib/field-preferences.ts';
import { useFieldGesture } from './useFieldGesture.ts';
import './live-field-task-card.css';

type ImageKind = 'map' | 'booth' | 'demand';
type ReferenceImageKind = Exclude<ImageKind, 'map'>;
type Direction = 'left' | 'right';
type Panel = Direction | 'menu';
type SwipeMotion = { direction: Direction; offset: number | null };

type Props = {
  task: CloudDemandTask;
  state?: FieldTaskState;
  preferences: FieldTaskPreferences;
  selected?: boolean;
  selecting?: boolean;
  onSelect: () => void;
  onStartSelect: () => void;
  onAction: (action: FieldAction, target: HTMLElement) => void;
  onImage: (kind: ImageKind, target: HTMLElement) => void;
  mapPreview?: ReactNode;
  deferPanel?: ReactNode;
  deferredLabel?: string;
  busy?: boolean;
};

const yen = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' });
const imageLabels: Record<ImageKind, string> = { map: '摊位图', booth: '品书图', demand: '需求图' };
const resultLabels = { not_recorded: '未记录', purchased: '全部买到', partial: '部分买到', unavailable: '无货', cancelled: '已取消' };
const directionLabels: Record<Direction, string> = { left: '左滑动作', right: '右滑动作' };
const actionIcons: Partial<Record<FieldAction, typeof Check>> = {
  detail: ClipboardList,
  'booth-image': ImageIcon,
  'demand-images': Images,
  camera: Camera,
  'mark-partial': CircleMinus,
  'mark-unavailable': X,
  'complete-full': Check,
  'complete-partial': Check,
  'complete-unavailable': Check,
  'complete-cancelled': Check,
  select: ListChecks,
};
const compactActionLabels: Partial<Record<FieldAction, string>> = {
  detail: '详情',
  'focus-price': '实际单价',
  'focus-note': '现场记录',
  'booth-image': '品书图',
  'demand-images': '需求图',
  camera: '拍照',
  'edit-partial': '记录少货',
  'edit-unavailable': '记录无货',
  'complete-full': '完成',
  'complete-partial': '少货完成',
  'complete-unavailable': '无货完成',
  'complete-cancelled': '取消完成',
};
const writeActions = new Set<FieldAction>([
  'mark-partial', 'mark-unavailable', 'complete-full', 'complete-partial', 'complete-unavailable', 'complete-cancelled',
]);

function firstImage(images: readonly CloudDemandImage[], failed: ReadonlySet<string>) {
  return images.find(({ url }) => {
    if (failed.has(url)) return false;
    try {
      const address = new URL(url);
      return address.protocol === 'https:' && !address.username && !address.password;
    } catch {
      return false;
    }
  });
}

function otherImage(kind: ImageKind): ReferenceImageKind {
  return kind === 'booth' ? 'demand' : 'booth';
}

export default function LiveFieldTaskCard({
  task, state, preferences, selected = false, selecting = false, onSelect, onStartSelect,
  onAction, onImage, mapPreview, deferPanel, deferredLabel, busy = false,
}: Props) {
  const panelId = useId();
  const [panel, setPanel] = useState<Panel | null>(null);
  const [motion, setMotion] = useState<SwipeMotion>();
  const [imageOverride, setImageOverride] = useState<{ preference: ImageKind; kind: ImageKind }>();
  const [failedImages, setFailedImages] = useState<ReadonlySet<string>>(() => new Set());
  const defaultImage: ImageKind = preferences.thumbnail === 'booth' ? 'map' : 'booth';
  const gestureScope = [task.taskId, state?.version, selecting, busy].join(':');
  const preferredImage = imageOverride?.preference === defaultImage ? imageOverride.kind : defaultImage;
  const previews = { booth: firstImage(task.boothImage, failedImages), demand: firstImage(task.requestImage, failedImages) };
  const imageKind = preferredImage === 'map' || previews[preferredImage] || !previews[otherImage(preferredImage)]
    ? preferredImage : otherImage(preferredImage);
  const image = imageKind === 'map' ? undefined : previews[imageKind];
  const hasPreview = imageKind === 'map' || Boolean(image);
  const nextImage = imageKind === 'map' && !previews.booth ? 'demand' : otherImage(imageKind);
  const purchase = state?.purchase;
  const result = state?.resultStatus ?? task.resultStatus;
  const provisional = state?.provisional;
  const activePanel = selecting || (panel && panel !== 'menu' && !canOpen(panel)) ? null : panel;
  const activeDirection = activePanel && activePanel !== 'menu' ? activePanel : undefined;
  const boothName = 'boothName' in task && typeof task.boothName === 'string' ? task.boothName.trim() : '';
  const heading = [task.boothCode, boothName].filter(Boolean).join(' · ');
  const location = [task.venueName, task.hallName].filter(Boolean).join(' · ');

  function canOpen(direction: Direction) {
    const config = preferences.swipe[direction];
    return (config.mode === 'icons' && config.actions.length > 0) || (config.mode === 'defer' && Boolean(deferPanel));
  }

  function perform(action: FieldAction, target: HTMLElement) {
    if (action === 'select') {
      setPanel(null);
      onStartSelect();
      return;
    }
    if (!busy || !writeActions.has(action)) onAction(action, target);
  }

  function reveal(direction: Direction) {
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

  function imageAction(action: 'view' | 'switch', target: HTMLElement) {
    if (!hasPreview) return;
    if (action === 'switch' && previews[nextImage]) {
      setImageOverride({ preference: defaultImage, kind: nextImage });
    } else {
      onImage(imageKind, target);
    }
  }

  const swipeGesture = selecting ? {} : { onSwipe: swipe, onOffset: slide };
  const bodyGesture = useFieldGesture({
    ...swipeGesture,
    scope: gestureScope,
    onSingle: target => selecting ? onSelect() : perform(preferences.body.single, target),
    onDouble: selecting ? undefined : target => perform(preferences.body.double, target),
    onHold: selecting ? undefined : target => perform(preferences.body.hold, target),
  });
  const checkGesture = useFieldGesture({
    scope: gestureScope,
    onSingle: target => selecting ? onSelect() : perform(preferences.checkbox.single, target),
    onDouble: selecting ? undefined : target => perform(preferences.checkbox.double, target),
    onHold: selecting ? undefined : target => perform(preferences.checkbox.hold, target),
  });
  const imageGesture = useFieldGesture({
    ...swipeGesture,
    onSingle: target => imageAction(preferences.image.single, target),
    onDouble: target => imageAction(preferences.image.double, target),
    disabled: !hasPreview || selecting,
  });
  const moreGesture = useFieldGesture({
    ...swipeGesture,
    onSingle: () => setPanel(activePanel ? null : 'menu'),
    disabled: selecting,
  });
  const checkActionLabel = selecting ? (selected ? '取消选择' : '选择') : FIELD_ACTION_LABELS[preferences.checkbox.single];
  const summary = purchase
    ? `${purchase.quantity} ${task.unitLabel} · ${purchase.amountMinor === null ? '待补价' : yen.format(purchase.amountMinor)}`
    : resultLabels[result];
  const railDirection = activeDirection ?? (selecting || activePanel === 'menu' ? undefined : motion?.direction);
  const sidebar = railDirection && preferences.swipe[railDirection];
  const railActions = sidebar?.mode === 'icons' ? [...new Set(sidebar.actions)].slice(0, 3) : [];
  const railWidth = sidebar?.mode === 'defer' ? 52 : railActions.length * 62 + 8;
  const railId = `${panelId}-swipe`;
  const menuActions = [...new Set<FieldAction>([preferences.body.double, preferences.body.hold])].filter(action => action !== 'select');
  const more = !selecting && <button type="button" className="live-field-task__more" aria-label={activePanel ? '收起任务动作' : '更多任务动作'}
    aria-controls={activeDirection ? railId : activePanel === 'menu' ? panelId : undefined} aria-expanded={activePanel !== null} {...moreGesture}>
    {activePanel ? <X size={18} aria-hidden="true" /> : <MoreHorizontal size={20} aria-hidden="true" />}
  </button>;

  function actionButton(action: FieldAction, compact = false) {
    const Icon = actionIcons[action] ?? Pencil;
    const label = FIELD_ACTION_LABELS[action];
    return <button key={action} type="button" className="live-field-task__action" aria-label={label}
      disabled={busy && writeActions.has(action)} onClick={event => perform(action, event.currentTarget)}>
      <Icon size={17} aria-hidden="true" /><span>{compact ? compactActionLabels[action] ?? label : label}</span>
    </button>;
  }

  return <article className="live-field-task" data-no-swipe data-check-side={preferences.checkSide}
    data-selected={selected} data-selecting={selecting} data-priority={task.priority} data-result={result} aria-busy={busy || undefined}>
    <button type="button" className="live-field-task__check" aria-pressed={selecting ? selected : undefined}
      aria-label={`${checkActionLabel} · ${task.boothCode} · ${task.itemName}`} {...checkGesture}>
      <span className="live-field-task__check-mark"><Check size={16} aria-hidden="true" /></span>
    </button>
    <div className="live-field-task__card">
      <div className="live-field-task__slide" data-swipe-direction={railDirection} data-swipe-open={Boolean(activeDirection)}
        data-swiping={motion?.offset != null} style={{ '--task-rail-width': `${railWidth}px`, '--task-swipe-offset': `${motion?.offset ?? 0}px` } as CSSProperties}>
        {railDirection && <div className="live-field-task__rail" id={sidebar?.mode === 'icons' ? railId : undefined}
          role="group" aria-label={directionLabels[railDirection]} aria-hidden={!activeDirection} inert={!activeDirection}>
          {sidebar?.mode === 'defer' && <button type="button" className="live-field-task__action" onClick={() => setPanel(null)}
            aria-label="收起滞后时间" aria-controls={railId}><Clock size={18} aria-hidden="true" /></button>}
          {railActions.map(action => actionButton(action, true))}
        </div>}
        <div className="live-field-task__row" data-image-side={preferences.imageSide} data-thumbnail={preferences.thumbnail !== 'none'}>
          {preferences.thumbnail !== 'none' && <button type="button" className="live-field-task__thumbnail"
            aria-label={hasPreview ? `${imageLabels[imageKind]} · ${preferences.image.single === 'switch' && previews[nextImage] ? '切换图片' : '查看图片'}` : '暂无参考图'}
            disabled={!hasPreview || selecting} tabIndex={activeDirection ? -1 : undefined} {...imageGesture}>
            {image ? <img src={image.url} alt={image.alt} loading="lazy" decoding="async" referrerPolicy="no-referrer"
              onError={() => setFailedImages(previous => new Set([...previous, image.url]))} />
              : imageKind === 'map' && mapPreview ? mapPreview : <ImageIcon size={23} aria-hidden="true" />}
            <span>{hasPreview ? imageLabels[imageKind] : '暂无图片'}</span>
          </button>}
          <button type="button" className="live-field-task__body" aria-pressed={selecting ? selected : undefined}
            tabIndex={activeDirection ? -1 : undefined} {...bodyGesture}>
            <strong className="live-field-task__heading">{heading}</strong>
            <span className="live-field-task__item">{task.itemName}</span>
            {(task.customerName || location) && <span className="live-field-task__meta">{[task.customerName, location].filter(Boolean).join(' · ')}</span>}
            <span className="live-field-task__line"><span>要买</span><span>{task.quantityRequested} {task.unitLabel}
              {task.maxUnitPriceMinor !== null && ` · 单价上限 ${yen.format(task.maxUnitPriceMinor)}`}</span></span>
            <span className="live-field-task__line"><span>买到</span><span>{summary}</span></span>
            {(provisional || deferredLabel) && <span className="live-field-task__flags">
              {provisional && <span>{provisional === 'partial' ? '暂记部分买到' : '暂记无货'}</span>}
              {deferredLabel && <span><Clock size={13} aria-hidden="true" />{deferredLabel}</span>}
            </span>}
          </button>
          {activeDirection !== 'right' && more}
        </div>
        {activeDirection === 'right' && more}
      </div>
      {activePanel === 'menu' && <div id={panelId} className="live-field-task__panel" role="group" aria-label="任务动作">
        {(['left', 'right'] as const).filter(canOpen).map(direction => {
          const Icon = direction === 'left' ? ChevronLeft : ChevronRight;
          return <button key={direction} type="button" className="live-field-task__action" onClick={() => reveal(direction)}>
            <Icon size={17} aria-hidden="true" /><span>{directionLabels[direction]}</span>
          </button>;
        })}
        {actionButton('select')}
        {menuActions.map(action => actionButton(action))}
        {hasPreview && preferences.image.single === 'switch' && <button type="button" className="live-field-task__action"
          onClick={event => onImage(imageKind, event.currentTarget)}>
          <ImageIcon size={17} aria-hidden="true" /><span>查看{imageLabels[imageKind]}</span>
        </button>}
      </div>}
      {activeDirection && sidebar?.mode === 'defer' && <div id={railId} className="live-field-task__panel" data-mode="defer"
        role="group" aria-label={directionLabels[activeDirection]}>
        {deferPanel}
      </div>}
    </div>
  </article>;
}
