import {
  useCallback, useEffect, useId, useMemo, useRef, useState,
  type CSSProperties, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  ArrowLeft, ArrowRight, BookOpen, Check, Clock, Lightbulb, MapPin, MoreHorizontal, Pencil, Pointer, Repeat2, RotateCcw,
  Save, Sparkles, Store, X,
} from 'lucide-react';
import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { SegmentedControl, SegmentedControlItem } from '../ui/SegmentedControl.tsx';
import {
  defaultFieldPreferences,
  FIELD_ACTION_LABELS,
  FIELD_BODY_ACTIONS,
  FIELD_CHECKBOX_ACTIONS,
  FIELD_IMAGE_ACTIONS,
  FIELD_SHORTCUT_ACTIONS,
  FIELD_TASK_CONTROLS,
  FIELD_TASK_DENSITIES,
  FIELD_TASK_DENSITY_HEIGHTS,
  FIELD_TASK_DENSITY_LABELS,
  FIELD_THUMBNAILS,
  type FieldAction,
  type FieldImageAction,
  type FieldPreferencesValue,
  type FieldSide,
  type FieldTaskDensity,
  type FieldTaskPreferences,
} from '../lib/field-preferences.ts';
import {
  closePreviewSwipe,
  createPreviewSwipeState,
  endPreviewSwipe,
  handlePreviewThumbnailClick,
  isPreviewSwipeDirect,
  isPreviewSwipeSideEnabled,
  movePreviewSwipe,
  previewSwipeActionsFor,
  previewSwipeRailWidth,
  startPreviewSwipe,
  triggerPreviewSwipeRailAction,
  type PreviewSwipeFeedback,
  type PreviewSwipeState,
} from '../lib/field-card-preview-studio.ts';
import { taskCardSwipeIntent, taskCardSwipeSettleMs, taskCardSwipeVelocity, type TaskCardSwipeSample } from '../lib/swipe.ts';
import {
  cloneFieldTaskPreferences,
  detectFieldTaskPreset,
  effectiveSwipePreviewLabel,
  FIELD_TASK_PRESET_NAME_MAX,
  FIELD_TASK_PRESETS,
  isEffectiveSwipeActive,
  isSameFieldTaskPreferences,
  overwriteFieldTaskPresetSlot,
  readStoredFieldTaskPresetSlots,
  renameFieldTaskPresetSlot,
  resetFieldTaskPresetSlot,
  writeStoredFieldTaskPresetSlots,
  type FieldTaskPresetId,
  type FieldTaskPresetSlot,
} from '../lib/field-settings-presets.ts';
import {
  bodyActionGroups,
  checkboxActionGroups,
  ChoiceSelect,
  compactSwipeActionLabels,
  controlLabels,
  gestureNames,
  imageActionGroups,
  imageActionLabels,
  PillToggle,
  ResetFooter,
  SegmentedRow,
  sideLabels,
  swipeActionIcons,
  swipeModeLabels,
  thumbnailLabels,
  ViewCurrentImageHint,
  type ChoiceGroup,
  type FieldCheckboxAction,
  type FieldSettingsProps,
} from './FieldSettingsPrimitives.tsx';

type TaskRegion = 'layout' | 'checkbox' | 'image' | 'body' | 'swipe';

const regionLabels: Record<TaskRegion, string> = {
  layout: '布局', checkbox: '勾选框', image: '缩略图', body: '主体', swipe: '滑动',
};
const thumbnailIcons = { map: MapPin, booth: Store, catalog: BookOpen } as const;
const swipeSideNames: Record<FieldSide, string> = { left: '左滑', right: '右滑' };
const densityLayouts: Record<FieldTaskDensity, string> = {
  standard: '三行：标题、商品、合计',
  medium: '三行收紧，缩略图缩小',
  compact: '两行：标题＋商品与合计',
  minimal: '单行：摊位、社团与合计，隐藏商品明细',
};

type SlotFeedback = { kind: 'saved' | 'reset'; key: number };

export function TaskCardSubpage({ preferences, onChange, userId }: FieldSettingsProps) {
  const [list, setList] = useState<'normal' | 'deferred'>('normal');
  const task = preferences[list];
  const [region, setRegion] = useState<TaskRegion>('layout');

  // Per-account custom preset slots, refreshed whenever the signed-in account changes.
  const slotScope = `stallrun:${userId}`;
  const [slotState, setSlotState] = useState(() => ({ scope: slotScope, slots: readStoredFieldTaskPresetSlots(slotScope) }));
  const [selectedSlotId, setSelectedSlotId] = useState<FieldTaskPresetId>(
    () => detectFieldTaskPreset(task, slotState.slots) ?? 'standard');
  let slots = slotState.slots;
  if (slotState.scope !== slotScope) {
    slots = readStoredFieldTaskPresetSlots(slotScope);
    setSlotState({ scope: slotScope, slots });
    setSelectedSlotId(detectFieldTaskPreset(task, slots) ?? 'standard');
  }
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [feedback, setFeedback] = useState<SlotFeedback | null>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), 2200);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  useEffect(() => {
    if (renaming) renameInputRef.current?.select();
  }, [renaming]);

  function updateSlots(next: FieldTaskPresetSlot[]) {
    setSlotState({ scope: slotScope, slots: next });
    writeStoredFieldTaskPresetSlots(slotScope, next);
  }

  function changeList(next: 'normal' | 'deferred') {
    setList(next);
    const matched = detectFieldTaskPreset(preferences[next], slots);
    if (matched) setSelectedSlotId(matched);
    setFeedback(null);
  }

  const selectedSlot = slots.find(slot => slot.id === selectedSlotId) ?? slots[0];
  const factoryTask = (FIELD_TASK_PRESETS.find(preset => preset.id === selectedSlot.id) ?? FIELD_TASK_PRESETS[0]).task;
  const slotInSync = isSameFieldTaskPreferences(task, selectedSlot.task);
  const canRestoreSlot = selectedSlot.customized || !isSameFieldTaskPreferences(task, factoryTask);

  function selectSlot(slot: FieldTaskPresetSlot) {
    setSelectedSlotId(slot.id);
    setRenaming(false);
    setFeedback(null);
    applyTask(cloneFieldTaskPreferences(slot.task));
  }
  function overwriteSlot() {
    if (slotInSync) return;
    updateSlots(overwriteFieldTaskPresetSlot(slots, selectedSlot.id, task));
    setFeedback({ kind: 'saved', key: Date.now() });
  }
  function startRename() {
    setRenameDraft(selectedSlot.label);
    setRenaming(true);
    setFeedback(null);
  }
  function commitRename() {
    updateSlots(renameFieldTaskPresetSlot(slots, selectedSlot.id, renameDraft));
    setRenaming(false);
  }
  function restoreSlot() {
    if (!canRestoreSlot) return;
    updateSlots(resetFieldTaskPresetSlot(slots, selectedSlot.id));
    applyTask(cloneFieldTaskPreferences(factoryTask));
    setRenaming(false);
    setFeedback({ kind: 'reset', key: Date.now() });
  }
  function handleRenameKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitRename();
    } else if (event.key === 'Escape') {
      // Keep Escape from also closing the settings sheet.
      event.preventDefault();
      event.stopPropagation();
      setRenaming(false);
    }
  }

  const regions = useMemo(() => {
    const items: TaskRegion[] = ['layout'];
    if (task.controls === 'both' || task.controls === 'checkbox') items.push('checkbox');
    if (task.controls === 'both' || task.controls === 'image') items.push('image');
    items.push('body', 'swipe');
    return items;
  }, [task.controls]);

  useEffect(() => {
    if (!regions.includes(region)) setRegion('layout');
  }, [regions, region]);

  const defaults = useMemo(() => defaultFieldPreferences()[list], [list]);
  const isDefault = JSON.stringify(task) === JSON.stringify(defaults);
  function applyTask(next: FieldTaskPreferences) {
    onChange(v => ({ ...v, [list]: next }));
  }
  function resetTask() { applyTask(defaults); }

  const activePreset = detectFieldTaskPreset(task, slots);
  const activePresetLabel = slots.find(slot => slot.id === activePreset)?.label;
  const slotStatus = feedback && slotInSync
    ? { tone: 'accent' as const, text: feedback.kind === 'saved' ? '已覆盖保存' : '已恢复预设' }
    : slotInSync ? { tone: undefined, text: '已同步' } : { tone: 'warning' as const, text: '有未保存修改' };
  const tabIdPrefix = useId();
  const tablistRef = useRef<HTMLDivElement>(null);

  function handleRegionKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % regions.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + regions.length) % regions.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = regions.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const target = regions[nextIndex];
    setRegion(target);
    tablistRef.current?.querySelector<HTMLButtonElement>(`#${CSS.escape(`${tabIdPrefix}-tab-${target}`)}`)?.focus();
  }

  return <div className="field-settings-subpage field-settings-task-subpage">
    <div className="field-settings-list-toggle">
      <SegmentedControl<'normal' | 'deferred'> aria-label="任务列表" value={list} onValueChange={changeList} fullWidth size="sm" scene="expressive">
        <SegmentedControlItem value="normal">待办</SegmentedControlItem>
        <SegmentedControlItem value="deferred">滞后</SegmentedControlItem>
      </SegmentedControl>
    </div>

    <div className="field-settings-presets">
      <div className="field-settings-group-head">
        <span className="field-settings-label" aria-hidden="true">快捷方案</span>
        <span className="field-settings-status-pill" data-tone={activePresetLabel ? 'accent' : undefined} aria-live="polite">
          {activePresetLabel
            ? <><Check size={12} strokeWidth={2.75} aria-hidden="true" />{activePresetLabel}</>
            : '自定义'}
        </span>
      </div>
      <div className="field-settings-preset-strip" role="group" aria-label="一键方案">
        {slots.map(slot => {
          const matched = activePreset === slot.id;
          return <button key={slot.id} type="button" className="field-settings-preset" aria-pressed={matched}
            data-selected={selectedSlotId === slot.id ? '' : undefined}
            data-customized={slot.customized ? '' : undefined}
            aria-label={`${slot.label}${slot.customized ? '（自订）' : ''}：${slot.caption}`}
            onClick={() => selectSlot(slot)}>
            <span className="field-settings-preset-mark" aria-hidden="true">
              {matched && <Check size={11} strokeWidth={3} />}
            </span>
            <strong>
              {slot.label}
              {slot.customized && <span className="field-settings-preset-custom-dot" title="已自订" aria-hidden="true">自订</span>}
            </strong>
            <small>{slot.caption}</small>
          </button>;
        })}
      </div>
      <div className="field-settings-slot-bar" role="group" aria-label={`槽位管理：${selectedSlot.label}`}>
        {renaming
          ? <div className="field-settings-slot-rename">
            <input ref={renameInputRef} type="text" className="field-settings-slot-input"
              aria-label="槽位名称" maxLength={FIELD_TASK_PRESET_NAME_MAX} value={renameDraft}
              placeholder={FIELD_TASK_PRESETS.find(preset => preset.id === selectedSlot.id)?.label}
              onChange={event => setRenameDraft(event.currentTarget.value)}
              onKeyDown={handleRenameKeyDown} />
            <button type="button" className="secondary field-settings-slot-action" data-tone="accent"
              aria-label="确定改名" onClick={commitRename}>
              <Check size={15} strokeWidth={2.5} aria-hidden="true" /><span>确定</span>
            </button>
            <button type="button" className="secondary field-settings-slot-action"
              aria-label="取消改名" onClick={() => setRenaming(false)}>
              <X size={15} strokeWidth={2.5} aria-hidden="true" /><span>取消</span>
            </button>
          </div>
          : <>
            <div className="field-settings-slot-head">
              <span className="field-settings-slot-name">槽位：<strong>{selectedSlot.label}</strong></span>
              <span className="field-settings-status-pill" data-tone={slotStatus.tone} role="status" aria-live="polite">
                {slotStatus.text}
              </span>
            </div>
            <div className="field-settings-slot-actions">
              <button type="button" className="secondary field-settings-slot-action" disabled={slotInSync}
                title={slotInSync ? '当前设置已与此槽位一致' : `将当前设置覆盖保存到「${selectedSlot.label}」`}
                onClick={overwriteSlot}>
                <Save size={15} strokeWidth={2.25} aria-hidden="true" /><span>覆盖保存</span>
              </button>
              <button type="button" className="secondary field-settings-slot-action"
                title={`重命名「${selectedSlot.label}」`} onClick={startRename}>
                <Pencil size={15} strokeWidth={2.25} aria-hidden="true" /><span>改名</span>
              </button>
              <button type="button" className="secondary field-settings-slot-action" disabled={!canRestoreSlot}
                title="恢复出厂名称与配置并应用到当前列表" onClick={restoreSlot}>
                <RotateCcw size={15} strokeWidth={2.25} aria-hidden="true" /><span>恢复预设</span>
              </button>
            </div>
          </>}
      </div>
    </div>

    <TaskCardPreview task={task} list={list} deferral={preferences.deferral} region={region} onRegion={setRegion}
      onThumbnailChange={thumbnail => applyTask({ ...task, thumbnail })} />

    <div ref={tablistRef} className="field-settings-chip-tabs" role="tablist" aria-label="卡片区域">
      {regions.map((id, index) => <button key={id} id={`${tabIdPrefix}-tab-${id}`} type="button" role="tab"
        aria-selected={region === id} aria-controls={`${tabIdPrefix}-panel`}
        tabIndex={region === id ? 0 : -1}
        className="field-settings-chip"
        onClick={() => setRegion(id)}
        onKeyDown={event => handleRegionKeyDown(event, index)}>{regionLabels[id]}</button>)}
    </div>

    <div id={`${tabIdPrefix}-panel`} role="tabpanel" aria-labelledby={`${tabIdPrefix}-tab-${region}`}
      className="field-settings-card field-settings-region-panel">
      <div className="field-settings-card-body">
        {region === 'layout' && <TaskLayoutRegion task={task} onChange={applyTask} />}
        {region === 'checkbox' && <TaskGestureRegion<FieldCheckboxAction> task={task} field="checkbox"
          options={FIELD_CHECKBOX_ACTIONS} labels={FIELD_ACTION_LABELS} groups={checkboxActionGroups} onChange={applyTask} />}
        {region === 'image' && <TaskImageRegion task={task} onChange={applyTask} />}
        {region === 'body' && <TaskBodyRegion task={task} onChange={applyTask} />}
        {region === 'swipe' && <TaskSwipeRegion task={task} onChange={applyTask} deferralEnabled={preferences.deferral.enabled} />}
      </div>
    </div>

    <ResetFooter disabled={isDefault} onClick={resetTask} />
  </div>;
}

type PreviewNotice = { text: string; key: number; tone: 'accent' | 'spark' };

/** Adds minutes to an `HH:MM` clock, wrapping around midnight; invalid input is returned untouched. */
function shiftPreviewClock(value: string, minutes: number): string {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!match) return value;
  const total = ((Number(match[1]) * 60 + Number(match[2]) + minutes) % 1440 + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function previewFeedbackText(feedback: PreviewSwipeFeedback, deferTime: string): string {
  if (feedback.kind === 'defer') return `预览：已触发滞后时间（${deferTime}）`;
  const action = feedback.action ? FIELD_ACTION_LABELS[feedback.action] : '无操作';
  return `${swipeSideNames[feedback.side]}触发：${action}`;
}

/**
 * Settings preview of one task card. Region buttons select the editor below; the card face can be
 * dragged left / right exactly like the live card (rightward drag reveals the `right` rail on the
 * card's left edge, leftward drag reveals the `left` rail on its right edge).
 */
function TaskCardPreview({ task, list, deferral, region, onRegion, onThumbnailChange }: {
  task: FieldTaskPreferences;
  list: 'normal' | 'deferred';
  deferral: FieldPreferencesValue['deferral'];
  region: TaskRegion;
  onRegion: (r: TaskRegion) => void;
  onThumbnailChange: (thumbnail: FieldTaskPreferences['thumbnail']) => void;
}) {
  const deferralEnabled = deferral.enabled;
  const config = task.swipe;
  const showCheckbox = task.controls === 'both' || task.controls === 'checkbox';
  const showThumb = task.controls === 'both' || task.controls === 'image';

  const stageRef = useRef<HTMLDivElement>(null);
  const [swipe, setSwipe] = useState<PreviewSwipeState>(createPreviewSwipeState);
  const swipeRef = useRef(swipe);
  const samplesRef = useRef<TaskCardSwipeSample[]>([]);
  const suppressClickRef = useRef(false);
  const suppressTimerRef = useRef<number | undefined>(undefined);
  /** Document listeners that follow the active press beyond the stage (see `observePress`). */
  const touchObserverRef = useRef<AbortController | null>(null);
  const [settleMs, setSettleMs] = useState(240);
  const [deferSteps, setDeferSteps] = useState(0);
  const [notice, setNotice] = useState<PreviewNotice | null>(null);
  const [thumbPulse, setThumbPulse] = useState(0);
  const [nudge, setNudge] = useState<FieldSide | null>(null);

  const commit = useCallback((next: PreviewSwipeState) => {
    swipeRef.current = next;
    setSwipe(next);
    if (!next.openSide) setDeferSteps(0);
    // The press observer lives exactly as long as the state machine holds a pointer, whichever path
    // lets go of it (release, cancel, vertical intent, settings change, rail action).
    if (next.pointerId === null) {
      touchObserverRef.current?.abort();
      touchObserverRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 2000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!nudge) return;
    const timer = window.setTimeout(() => setNudge(null), 720);
    return () => window.clearTimeout(timer);
  }, [nudge]);

  useEffect(() => () => {
    window.clearTimeout(suppressTimerRef.current);
    touchObserverRef.current?.abort();
  }, []);

  // Switching list or editing swipe settings: collapse a rail that is no longer valid, or re-pin it
  // to the new rail width when it still is.
  const configKey = `${list}|${deferralEnabled}|${JSON.stringify(config)}`;
  const lastConfigKeyRef = useRef(configKey);
  const lastListRef = useRef(list);
  useEffect(() => {
    if (lastConfigKeyRef.current === configKey) return;
    lastConfigKeyRef.current = configKey;
    const listChanged = lastListRef.current !== list;
    lastListRef.current = list;
    const current = swipeRef.current;
    if (current.phase === 'idle') return;
    const side = current.openSide;
    if (listChanged || current.phase !== 'open' || !side
      || !isPreviewSwipeSideEnabled(config, side, deferralEnabled) || isPreviewSwipeDirect(config, side)) {
      setSettleMs(240);
      commit(closePreviewSwipe());
      return;
    }
    const width = previewSwipeRailWidth(config, side, current.cardWidth, deferralEnabled);
    const pinned = side === 'left' ? -width : width;
    if (pinned !== current.offset) commit({ ...current, offset: pinned, restOffset: pinned });
  }, [configKey, list, config, deferralEnabled, commit]);

  const deferTime = shiftPreviewClock(deferral.defaultTime, deferSteps * deferral.timeStep);

  function announce(text: string, tone: PreviewNotice['tone'] = 'accent') {
    setNotice({ text, key: Date.now(), tone });
  }

  function armClickSuppression() {
    suppressClickRef.current = true;
    window.clearTimeout(suppressTimerRef.current);
    suppressTimerRef.current = window.setTimeout(() => { suppressClickRef.current = false; }, 400);
  }

  function collapse() {
    setSettleMs(240);
    commit(closePreviewSwipe());
  }

  /** Resting state for an unfinished gesture: an open rail stays pinned, anything else closes. */
  function settled(current: PreviewSwipeState): PreviewSwipeState {
    return current.openSide
      ? { ...current, phase: 'open', pointerId: null, offset: current.restOffset, activeSide: current.openSide, armed: false }
      : closePreviewSwipe();
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return;
    let current = swipeRef.current;
    if (current.phase === 'dragging') return;
    // A press whose end the stage never heard about settles before the new one starts.
    if (current.pointerId !== null) current = settled(current);
    window.clearTimeout(suppressTimerRef.current);
    suppressClickRef.current = false;
    samplesRef.current = [{ x: event.clientX, at: event.timeStamp }];
    commit(startPreviewSwipe(current, {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      cardWidth: stageRef.current?.clientWidth ?? 320,
      now: event.timeStamp,
    }));
    observePress(event.currentTarget, event.pointerId, event.pointerType);
  }

  /**
   * Follows the active press beyond the stage. React's pointermove `preventDefault()` cannot stop
   * native panning, so on touch a non-passive document `touchmove` claims the contact as soon as the
   * swipe locks horizontal; otherwise a slightly curved thumb hands the gesture to vertical scrolling
   * (pointercancel, card snaps back). The other listeners end presses the stage never hears about.
   */
  function observePress(stage: HTMLDivElement, pointerId: number, pointerType: string) {
    touchObserverRef.current?.abort();
    const observer = new AbortController();
    touchObserverRef.current = observer;
    const doc = stage.ownerDocument;
    const options = { capture: true, signal: observer.signal };
    const abandon = () => finishPointer(pointerId, null);
    if (pointerType === 'touch') {
      doc.addEventListener('touchmove', event => {
        const current = swipeRef.current;
        if (current.pointerId !== pointerId) return;
        // A second finger makes this a pinch, which must never turn into a swipe.
        if (event.touches.length > 1) {
          abandon();
          return;
        }
        const touch = event.touches[0] ?? event.changedTouches[0];
        if (!touch) return;
        if (current.phase === 'pending'
          && taskCardSwipeIntent(touch.clientX - current.startX, touch.clientY - current.startY) === 'horizontal') {
          // Lock right here: the pointermove that would decide it can trail this touchmove, too late
          // to keep the browser from starting a native pan.
          advancePress(pointerId, touch.clientX, touch.clientY, event.timeStamp);
        }
        // From the lock until release the browser must never claim this contact for scrolling.
        if (swipeRef.current.phase === 'dragging' && event.cancelable) event.preventDefault();
      }, { ...options, passive: false });
    }
    if (pointerType !== 'mouse') {
      // A touch or pen long press must not pop the native menu over the card; mouse keeps inspection.
      doc.addEventListener('contextmenu', event => {
        if (event.pointerType !== 'mouse' && stage.contains(event.target as Node | null)) event.preventDefault();
      }, options);
    }
    // Releases inside the stage, which include every captured drag, reach its own handlers.
    const releasedOutside = (event: PointerEvent) => {
      if (event.pointerId === pointerId && !event.composedPath().includes(stage)) abandon();
    };
    doc.addEventListener('pointerup', releasedOutside, options);
    doc.addEventListener('pointercancel', releasedOutside, options);
    doc.addEventListener('pointerdown', event => {
      // A new primary contact of this type means the release was lost (WebKit system input); any
      // other contact turns the press into a pinch. Neither may leave the card stuck mid-swipe.
      if (!event.isPrimary || event.pointerType === pointerType) abandon();
    }, options);
    doc.defaultView?.addEventListener('blur', abandon, { signal: observer.signal });
    doc.addEventListener('visibilitychange', () => { if (doc.hidden) abandon(); }, options);
  }

  /** Feeds one position of the active press to the swipe state machine and returns the result. */
  function advancePress(pointerId: number, clientX: number, clientY: number, at: number): PreviewSwipeState {
    const current = swipeRef.current;
    if (current.pointerId !== pointerId) return current;
    const samples = samplesRef.current;
    const last = samples.at(-1);
    // The touchmove that locks a swipe and its pointermove report the same position: sample it once.
    if (!last || last.x !== clientX || at - last.at >= 1) {
      samples.push({ x: clientX, at });
      if (samples.length > 16) samples.splice(0, samples.length - 16);
    }
    const next = movePreviewSwipe(current, { pointerId, clientX, clientY, config, deferralEnabled });
    if (next === current) return current;
    if (current.phase !== 'dragging' && next.phase === 'dragging') {
      // Capture only once the drag is horizontal, so plain taps still click their own button.
      armClickSuppression();
      try { stageRef.current?.setPointerCapture(pointerId); } catch { /* pointer already released */ }
    }
    commit(next);
    return next;
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (swipeRef.current.pointerId !== event.pointerId) return;
    if (advancePress(event.pointerId, event.clientX, event.clientY, event.timeStamp).phase === 'dragging') {
      event.preventDefault();
    }
  }

  /**
   * Ends the active press. A release resolves the swipe; without one (pointercancel, lost capture,
   * a pinch, a release outside the stage, the page losing focus) the card settles untouched.
   */
  function finishPointer(pointerId: number, release: { clientX: number; at: number } | null) {
    const current = swipeRef.current;
    if (current.pointerId !== pointerId) return;
    const wasDragging = current.phase === 'dragging';
    if (!release) {
      // The browser or the page took over (e.g. vertical scroll): settle back without triggering anything.
      setSettleMs(240);
      commit(settled(current));
    } else {
      samplesRef.current.push({ x: release.clientX, at: release.at });
      const velocityX = taskCardSwipeVelocity(samplesRef.current);
      const { session, feedback } = endPreviewSwipe(current, {
        pointerId,
        clientX: release.clientX,
        velocityX,
        config,
        deferralEnabled,
        now: release.at,
      });
      setSettleMs(taskCardSwipeSettleMs(Math.abs(session.offset - current.offset), velocityX));
      commit(session);
      if (feedback) announce(previewFeedbackText(feedback, deferTime));
    }
    samplesRef.current = [];
    if (wasDragging) armClickSuppression();
    // Released after committing, so a synchronous lostpointercapture finds no active pointer.
    const stage = stageRef.current;
    if (stage?.hasPointerCapture(pointerId)) stage.releasePointerCapture(pointerId);
  }

  function handleLostPointerCapture(event: ReactPointerEvent<HTMLDivElement>) {
    // A touch press starts with implicit capture on the pressed button; handing it to the stage at the
    // horizontal lock fires a lostpointercapture there that bubbles up here. Only the stage's own loss counts.
    if (event.target === event.currentTarget) finishPointer(event.pointerId, null);
  }

  function handleStageClickCapture(event: ReactMouseEvent<HTMLDivElement>) {
    if (!suppressClickRef.current) return;
    // Swallow the click that trails a real horizontal drag (body, checkbox, thumbnail, rail).
    suppressClickRef.current = false;
    event.preventDefault();
    event.stopPropagation();
  }

  function handleRowClickCapture(event: ReactMouseEvent<HTMLDivElement>) {
    if (!swipeRef.current.openSide) return;
    // Tapping the face while a rail is open only closes the rail.
    event.preventDefault();
    event.stopPropagation();
    collapse();
  }

  function handleStageKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Escape' || !swipeRef.current.openSide) return;
    // Keep Escape from also closing the settings sheet.
    event.preventDefault();
    event.stopPropagation();
    collapse();
  }

  function runRailAction(side: FieldSide, action: FieldAction) {
    const { session, feedback } = triggerPreviewSwipeRailAction(swipeRef.current, side, action);
    setSettleMs(240);
    commit(session);
    announce(previewFeedbackText(feedback, deferTime));
  }

  function runDefer(side: FieldSide) {
    setSettleMs(240);
    commit(closePreviewSwipe());
    announce(previewFeedbackText({ kind: 'defer', side }, deferTime), 'spark');
  }

  function handleThumbClick() {
    const result = handlePreviewThumbnailClick(region, task.thumbnail);
    if (result.nextRegion !== region) onRegion(result.nextRegion);
    if (!result.cycled) return;
    onThumbnailChange(result.nextThumbnail);
    setThumbPulse(count => count + 1);
    announce(`已切换默认缩略图：${thumbnailLabels[result.nextThumbnail]}`);
  }

  function handleSwipeSummary(side: FieldSide) {
    onRegion('swipe');
    // Light guidance: nudge the card toward that side so its rail peeks out.
    if (swipeRef.current.phase === 'idle' && isPreviewSwipeSideEnabled(config, side, deferralEnabled)) setNudge(side);
  }

  const dragging = swipe.phase === 'dragging';
  const checkbox = showCheckbox && <PreviewCheckbox active={region === 'checkbox'} side={task.checkSide}
    onClick={() => onRegion('checkbox')} />;
  const thumb = showThumb && <PreviewThumb active={region === 'image'} thumbnail={task.thumbnail} pulse={thumbPulse}
    onClick={handleThumbClick} />;
  const helper = region === 'image' && showThumb
    ? <><Repeat2 size={13} aria-hidden="true" />再点缩略图可循环切换默认图片</>
    : <><Pointer size={13} aria-hidden="true" />点选区域或左右滑动卡片试用</>;

  function renderRail(side: FieldSide) {
    if (!isPreviewSwipeSideEnabled(config, side, deferralEnabled)) return null;
    const mode = config[side].mode;
    const direct = isPreviewSwipeDirect(config, side);
    const open = swipe.openSide === side;
    const revealed = open || nudge === side || (side === 'right' ? swipe.offset > 0 : swipe.offset < 0);
    const armed = swipe.armed && swipe.activeSide === side;
    const width = previewSwipeRailWidth(config, side, swipe.cardWidth, deferralEnabled);
    return <div key={side} className="field-settings-preview-rail" role="group"
      aria-label={`${swipeSideNames[side]}动作预览`}
      data-side={side} data-anchor={side === 'right' ? 'start' : 'end'} data-mode={mode}
      data-direct={direct || undefined} data-armed={armed || undefined}
      data-revealed={revealed || undefined} data-open={open || undefined}
      inert={!open || undefined} style={{ width }}>
      {mode === 'defer'
        ? <div className="field-settings-preview-rail-defer">
          <span className="field-settings-preview-rail-time" aria-label={`滞后到 ${deferTime}`}>
            <Clock size={13} aria-hidden="true" /><strong>{deferTime}</strong>
          </span>
          <button type="button" className="field-settings-preview-rail-step"
            aria-label={`再延后 ${deferral.timeStep} 分钟`} onClick={() => setDeferSteps(count => count + 1)}>
            +{deferral.timeStep}分
          </button>
          <button type="button" className="field-settings-preview-rail-confirm"
            aria-label={`预览：滞后到 ${deferTime}`} title="确认滞后" onClick={() => runDefer(side)}>
            <Check size={15} strokeWidth={2.75} aria-hidden="true" />
          </button>
        </div>
        : previewSwipeActionsFor(config, side).map(action => {
          const Icon = swipeActionIcons[action] ?? Pencil;
          return <button key={action} type="button" className="field-settings-preview-rail-action"
            aria-label={`预览${swipeSideNames[side]}：${FIELD_ACTION_LABELS[action]}`} title={FIELD_ACTION_LABELS[action]}
            onClick={() => runRailAction(side, action)}>
            <Icon size={17} aria-hidden="true" />
            <span>{compactSwipeActionLabels[action] ?? FIELD_ACTION_LABELS[action]}</span>
            {direct && <small className="field-settings-preview-rail-release">松手触发</small>}
          </button>;
        })}
    </div>;
  }

  return <div className="field-settings-card-preview" role="group" aria-label="任务卡片预览">
    <div className="field-settings-preview-bar">
      <span className="field-settings-preview-helper" aria-live="polite" data-notice={notice ? notice.tone : undefined}>
        {notice
          ? <span key={notice.key} className="field-settings-preview-notice">
            <Sparkles size={12} aria-hidden="true" />{notice.text}
          </span>
          : helper}
      </span>
      <span className="field-settings-status-pill" data-tone="accent">正在编辑：{regionLabels[region]}</span>
    </div>

    <div ref={stageRef} className="field-settings-preview-stage" data-no-swipe=""
      data-density={task.density}
      data-active={region === 'layout' ? '' : undefined}
      data-swiping={dragging || undefined}
      data-open={swipe.openSide ?? undefined}
      style={{
        '--field-settings-preview-settle': `${settleMs}ms`,
        '--field-settings-preview-progress': String(swipe.progress),
      } as CSSProperties}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={event => finishPointer(event.pointerId, { clientX: event.clientX, at: event.timeStamp })}
      onPointerCancel={event => finishPointer(event.pointerId, null)}
      onLostPointerCapture={handleLostPointerCapture}
      onClickCapture={handleStageClickCapture}
      onKeyDown={handleStageKeyDown}>
      {renderRail('right')}
      {renderRail('left')}
      <div className="field-settings-preview-row" data-density={task.density}
        data-active={region === 'layout' ? '' : undefined}
        data-nudge={nudge ?? undefined}
        style={{ transform: `translate3d(${swipe.offset}px, 0, 0)` }}
        onClickCapture={handleRowClickCapture}>
        {task.checkSide === 'left' && checkbox}
        {task.imageSide === 'left' && thumb}
        <button type="button" className="field-settings-preview-body" aria-pressed={region === 'body'}
          aria-label="卡片主体" onClick={() => onRegion('body')}>
          <span className="field-settings-preview-title">
            <span className="field-settings-preview-code">东A-12a</span>
            <strong>样本社团</strong>
            <span className="field-settings-preview-shortage">少货</span>
          </span>
          <span className="field-settings-preview-items">新刊套装 ×2 · 徽章 ×1</span>
          <span className="field-settings-preview-total"><small>合计</small>¥2,500</span>
        </button>
        {task.imageSide === 'right' && thumb}
        {task.showMoreActions && <span className="field-settings-preview-more" aria-hidden="true"><MoreHorizontal size={16} /></span>}
        {task.checkSide === 'right' && checkbox}
      </div>
    </div>

    <div className="field-settings-preview-swipes">
      {(['left', 'right'] as const).map(side => {
        const label = effectiveSwipePreviewLabel(task.swipe[side], deferralEnabled);
        return <button key={side} type="button" className={`field-settings-preview-swipe ${side}`}
          aria-pressed={region === 'swipe'} aria-label={`${swipeSideNames[side]}：${label}`}
          data-inactive={!isEffectiveSwipeActive(task.swipe[side], deferralEnabled) || undefined}
          onClick={() => handleSwipeSummary(side)}>
          {side === 'left' && <ArrowLeft size={14} aria-hidden="true" />}
          <span>{label}</span>
          {side === 'right' && <ArrowRight size={14} aria-hidden="true" />}
        </button>;
      })}
    </div>
  </div>;
}

function PreviewCheckbox({ active, onClick, side }: { active: boolean; onClick: () => void; side: FieldSide }) {
  return <button type="button" className="field-settings-preview-check" data-side={side}
    aria-pressed={active} aria-label={`勾选框（${sideLabels[side]}）`} onClick={onClick}>
    <span />
  </button>;
}

function PreviewThumb({ active, onClick, thumbnail, pulse }: {
  active: boolean; onClick: () => void; thumbnail: FieldTaskPreferences['thumbnail']; pulse: number;
}) {
  const Icon = thumbnailIcons[thumbnail];
  const label = thumbnailLabels[thumbnail];
  return <button type="button" className="field-settings-preview-thumb" data-thumbnail={thumbnail} aria-pressed={active}
    data-cyclable={active || undefined}
    aria-label={active ? `缩略图：${label}（再次点击切换默认缩略图）` : `缩略图：${label}`}
    title={active ? '再次点击切换默认缩略图' : undefined}
    onClick={onClick}>
    {/* Re-keyed after each cycle so the pulse animation replays without remounting the button. */}
    <span key={pulse} className="field-settings-preview-thumb-face" data-pulse={pulse > 0 ? '' : undefined}>
      <Icon size={16} aria-hidden="true" />
      <small>{label}</small>
    </span>
    {active && <span className="field-settings-preview-thumb-cycle" aria-hidden="true"><Repeat2 size={9} strokeWidth={2.75} /></span>}
  </button>;
}

function TaskLayoutRegion({ task, onChange }: { task: FieldTaskPreferences; onChange: (next: FieldTaskPreferences) => void }) {
  const controlsLabelId = useId();
  const showCheckbox = task.controls === 'both' || task.controls === 'checkbox';
  const showThumb = task.controls === 'both' || task.controls === 'image';
  return <>
    <SegmentedRow<FieldTaskDensity> label="卡片高度" value={task.density}
      options={FIELD_TASK_DENSITIES} labels={FIELD_TASK_DENSITY_LABELS}
      onChange={density => onChange({ ...task, density })}
      hint={<>最低 {FIELD_TASK_DENSITY_HEIGHTS[task.density]}px · {densityLayouts[task.density]}。
        有滞后、待同步等标记时卡片自动增高，文字不裁切；待办与滞后列表可分别设置。</>} />
    <div className="field-settings-segmented-row">
      <span id={controlsLabelId} className="field-settings-label">卡片显示</span>
      <RadioGroup<FieldTaskPreferences['controls']>
        aria-labelledby={controlsLabelId}
        value={task.controls}
        onValueChange={next => {
          if (FIELD_TASK_CONTROLS.includes(next)) onChange({ ...task, controls: next });
        }}
        className="field-settings-chip-grid field-settings-control-grid"
      >
        {FIELD_TASK_CONTROLS.map(option => <Radio.Root<FieldTaskPreferences['controls']>
          key={option} value={option} className="field-settings-chip">
          {controlLabels[option]}
        </Radio.Root>)}
      </RadioGroup>
    </div>
    <PillToggle label="显示更多操作按钮（⋯）" checked={task.showMoreActions}
      onChange={showMoreActions => onChange({ ...task, showMoreActions })} />
    {showCheckbox && <SegmentedRow<FieldSide> label="勾选框位置" value={task.checkSide}
      options={['left', 'right']} labels={sideLabels}
      onChange={checkSide => onChange({ ...task, checkSide })} />}
    {showThumb && <>
      <SegmentedRow<FieldSide> label="缩略图位置" value={task.imageSide}
        options={['left', 'right']} labels={sideLabels}
        onChange={imageSide => onChange({ ...task, imageSide })} />
      <SegmentedRow<FieldTaskPreferences['thumbnail']> label="默认缩略图" value={task.thumbnail}
        options={FIELD_THUMBNAILS} labels={thumbnailLabels}
        onChange={thumbnail => onChange({ ...task, thumbnail })} />
    </>}
  </>;
}

const VIEW_CURRENT_IMAGE: FieldAction = 'view-current-image';
const gestureKeys = ['single', 'double', 'hold'] as const;

function TaskGestureRegion<Action extends string>({ task, field, options, labels, group, groups, onChange }: {
  task: FieldTaskPreferences;
  field: 'checkbox';
  options: readonly Action[];
  labels: Record<Action, string>;
  group?: ChoiceGroup<Action>;
  groups?: readonly ChoiceGroup<Action>[];
  onChange: (next: FieldTaskPreferences) => void;
}) {
  const usesCurrentImage = gestureKeys.some(gesture => task[field][gesture] === VIEW_CURRENT_IMAGE);
  return <>
    <div className="field-settings-choice-grid">
      {gestureKeys.map(gesture => <ChoiceSelect<Action>
        key={gesture} label={gestureNames[gesture]}
        value={task[field][gesture] as Action}
        options={options} labels={labels} group={group} groups={groups}
        onChange={action => onChange({ ...task, [field]: { ...task[field], [gesture]: action } } as FieldTaskPreferences)} />)}
    </div>
    <ViewCurrentImageHint active={usesCurrentImage} />
  </>;
}

function TaskImageRegion({ task, onChange }: { task: FieldTaskPreferences; onChange: (next: FieldTaskPreferences) => void }) {
  const usesCurrentImage = gestureKeys.some(gesture => task.image[gesture] === VIEW_CURRENT_IMAGE);
  return <>
    <SegmentedRow<FieldTaskPreferences['thumbnail']> label="默认缩略图" value={task.thumbnail}
      options={FIELD_THUMBNAILS} labels={thumbnailLabels}
      onChange={thumbnail => onChange({ ...task, thumbnail })}
      hint="与「布局」中的设置同步；也可再点上方预览的缩略图循环切换。" />
    <div className="field-settings-choice-grid">
      {gestureKeys.map(gesture => <ChoiceSelect<FieldImageAction>
        key={gesture} label={gestureNames[gesture]} value={task.image[gesture]}
        options={FIELD_IMAGE_ACTIONS} labels={imageActionLabels} groups={imageActionGroups}
        onChange={action => onChange({ ...task, image: { ...task.image, [gesture]: action } })} />)}
    </div>
    <ViewCurrentImageHint active={usesCurrentImage}>
      「查看当前图片」按卡片当前实际显示的缩略图自动打开品书图、摊位图或地图定位；「查看缩略图」保持原有行为。
    </ViewCurrentImageHint>
  </>;
}

function TaskBodyRegion({ task, onChange }: { task: FieldTaskPreferences; onChange: (next: FieldTaskPreferences) => void }) {
  const usesCurrentImage = task.body.double === VIEW_CURRENT_IMAGE || task.body.hold === VIEW_CURRENT_IMAGE;
  return <>
    <div className="field-settings-choice-grid">
      <div className="field-settings-choice field-settings-choice-fixed">
        <span className="field-settings-choice-label">{gestureNames.single}</span>
        <span className="field-settings-choice-static">打开任务详情</span>
      </div>
      {(['double', 'hold'] as const).map(gesture => <ChoiceSelect<FieldTaskPreferences['body']['double']>
        key={gesture} label={gestureNames[gesture]} value={task.body[gesture]}
        options={FIELD_BODY_ACTIONS} labels={FIELD_ACTION_LABELS} groups={bodyActionGroups}
        onChange={action => onChange({ ...task, body: { ...task.body, [gesture]: action } })} />)}
    </div>
    <ViewCurrentImageHint active={usesCurrentImage} />
  </>;
}

function TaskSwipeRegion({ task, onChange, deferralEnabled }: {
  task: FieldTaskPreferences; onChange: (next: FieldTaskPreferences) => void; deferralEnabled: boolean;
}) {
  function changeMode(side: FieldSide, mode: FieldTaskPreferences['swipe'][FieldSide]['mode']) {
    const other: FieldSide = side === 'left' ? 'right' : 'left';
    const swipe = { ...task.swipe, [side]: { ...task.swipe[side], mode } };
    if (mode === 'defer' && swipe[other].mode === 'defer') swipe[other] = { ...swipe[other], mode: 'icons' };
    onChange({ ...task, swipe });
  }
  function toggleShortcut(side: FieldSide, action: FieldAction, enabled: boolean) {
    const current = task.swipe[side];
    if (enabled && current.actions.length >= 3) return;
    const actions = enabled ? [...current.actions, action] : current.actions.filter(a => a !== action);
    onChange({ ...task, swipe: { ...task.swipe, [side]: { ...current, actions } } });
  }
  return <>
    {(['left', 'right'] as const).map(side => {
      const swipe = task.swipe[side];
      const count = swipe.actions.length;
      const modeOptions = deferralEnabled || swipe.mode === 'defer'
        ? ['icons', 'defer', 'none'] as const : ['icons', 'none'] as const;
      return <div key={side} className="field-settings-swipe-card" data-side={side}>
        <div className="field-settings-swipe-head">
          <strong className="field-settings-swipe-badge">
            {side === 'left'
              ? <><ArrowLeft size={14} aria-hidden="true" />左滑操作</>
              : <>右滑操作<ArrowRight size={14} aria-hidden="true" /></>}
          </strong>
          <span className="field-settings-status-pill" data-tone={isEffectiveSwipeActive(swipe, deferralEnabled) ? 'accent' : undefined}>
            {effectiveSwipePreviewLabel(swipe, deferralEnabled)}
          </span>
        </div>
        <SegmentedRow<typeof swipe.mode> label="滑动后显示" value={swipe.mode}
          options={modeOptions as readonly typeof swipe.mode[]} labels={swipeModeLabels}
          onChange={mode => changeMode(side, mode)} />
        {swipe.mode === 'icons' && <>
          <div className="field-settings-group-head">
            <span className="field-settings-label">快捷操作<small>按选取顺序显示</small></span>
            <span className="field-settings-status-pill" data-tone={count > 0 ? 'accent' : undefined}>已选 {count}/3</span>
          </div>
          <div className="field-settings-chip-grid field-settings-shortcut-grid" role="group"
            aria-label={`${swipeSideNames[side]}快捷操作（已选 ${count}/3，按选取顺序显示）`}>
            {FIELD_SHORTCUT_ACTIONS.map(action => {
              const order = swipe.actions.indexOf(action);
              const selected = order >= 0;
              return <button key={action} type="button" className="field-settings-chip"
                aria-pressed={selected} disabled={!selected && count >= 3}
                onClick={() => toggleShortcut(side, action, !selected)}>
                <span className="field-settings-chip-badge" data-empty={selected ? undefined : ''} aria-hidden="true">
                  {selected ? order + 1 : null}
                </span>
                {FIELD_ACTION_LABELS[action]}
              </button>;
            })}
          </div>
          <p className="field-settings-tip" data-active={count === 1 ? '' : undefined}>
            <Lightbulb size={15} aria-hidden="true" />
            <span>提示：若单侧仅保留 1 个快捷操作，滑动松手后将直接执行该操作，无需额外点击按钮。</span>
          </p>
          <ViewCurrentImageHint active={swipe.actions.includes(VIEW_CURRENT_IMAGE)} />
        </>}
        {swipe.mode === 'defer' && <p className="field-settings-hint">
          {deferralEnabled ? '提醒和购买勾选框可在「滞后设置」中调整。' : '启用滞后后，此滑动方向将显示时间轮。'}
        </p>}
      </div>;
    })}
  </>;
}
