import { NOTICE_DURATION_MS } from './useNoticeTimeout.ts';
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import {
  ArrowLeft, Check, ChevronDown, ChevronsUpDown, CircleHelp, Copy, Download, FolderOpen, Grip, ImagePlus,
  History, Layers2, MapPin, Minus, PanelBottom, PanelLeft, PanelRight, PanelTop, Pencil, Plus, Save, Upload, UsersRound, X, ZoomIn,
} from 'lucide-react';
import { mapZoomPercentMax, mapZoomPercentMin } from '../domain/map-zoom-rule.ts';
import { validMapEditorZoomPercent, type MapEditorSize, type MapEditorZoomRule } from '../lib/map-editor-zoom.ts';
import { fieldMapTitleOrderHint } from '../lib/field-event-menu.ts';
import './map-workspace-shell.css';

type Popup = 'main' | 'current' | 'templates' | 'members' | 'dock' | 'zoom' | 'mainZoom' | `tool:${string}`;
type TemplateOption = { id: string; name: string; detail?: string };
type WorkspaceMember = { id: string; name: string; status: 'editing' | 'previous'; detail?: string };
export type WorkspaceTool = { id: string; label: string; shortcut?: string; icon: ReactNode; active?: boolean; disabled?: boolean; onClick: () => void; popup?: ReactNode; subtools?: readonly WorkspaceTool[] };

type Props = {
  children: ReactNode;
  title: string;
  subtitle?: string;
  templates: readonly TemplateOption[];
  currentTemplateId?: string;
  onSwitchTemplate: (id: string) => void;
  onRenameTemplate: (name: string) => void;
  onUploadBackground: () => void;
  onCreateBlank: () => void;
  onClose: () => void;
  onSave: () => void;
  autoSave?: boolean;
  onToggleAutoSave?: () => void;
  onDuplicate?: () => void;
  onReplaceBackground?: () => void;
  onImport?: (withImage: boolean) => void;
  onExport?: (withImage: boolean) => void;
  applyAction?: { label: string; enabled: boolean; hint?: string; onClick: () => void };
  saveToLibraryAction?: { label: string; enabled: boolean; hint?: string; onClick: () => void };
  /** Live event-day map status, kept visually separate from the team template revision in `subtitle`. */
  liveStatus?: { label: string; tone: 'current' | 'stale' | 'none'; hint?: string };
  /** Venue/hall ownership capsule shown next to the file title; unassigned drafts are highlighted. */
  locationBadge?: { label: string; assigned: boolean; editable: boolean; disabled?: boolean; title?: string; onClick?: () => void };
  onDiscard?: () => void;
  onShowVersions?: () => void;
  onOpenPreferences?: () => void;
  canRename?: boolean;
  canSave?: boolean;
  navigationLocked?: boolean;
  busy?: boolean;
  closeLabel?: string;
  discardLabel?: string;
  hasBackgroundImage?: boolean;
  savedLabel?: string;
  notice?: string;
  noticeId?: number;
  error?: string;
  members?: readonly WorkspaceMember[];
  membersScopeLabel?: string;
  zoom?: {
    percent: number; onIn: () => void; onOut: () => void; onFit: () => void;
    rule: MapEditorZoomRule; onRuleChange?: (rule: MapEditorZoomRule) => void;
  };
  onViewportResize?: (size: MapEditorSize) => void;
  tools?: { items: readonly WorkspaceTool[] };
  mainMenuOpen?: boolean;
  onMainMenuOpenChange?: (open: boolean) => void;
  overlays?: ReactNode;
};

const zoomRuleLabel = '默认放大规则';
const dockPreferenceKey = 'stallrun.map-editor.toolbar-side';
const saveClickDelay = 500;
const centeredDockSides = [
  { value: 'bottom', label: '下方', Icon: PanelBottom },
  { value: 'top', label: '上方', Icon: PanelTop },
  { value: 'left', label: '左侧', Icon: PanelLeft },
  { value: 'right', label: '右侧', Icon: PanelRight },
] as const;
const dockSides = [
  ...centeredDockSides,
  { value: 'corner-vertical', label: '左下角竖置', Icon: PanelLeft },
  { value: 'corner-horizontal', label: '左下角横置', Icon: PanelBottom },
] as const;
type DockSide = typeof dockSides[number]['value'];

function preferredDock(): DockSide {
  try {
    const stored = window.localStorage.getItem(dockPreferenceKey);
    return dockSides.find(side => side.value === stored)?.value ?? 'bottom';
  } catch { return 'bottom'; }
}

function initials(name: string): string {
  return Array.from(name.trim())[0] ?? '•';
}

function closestDock(clientX: number, clientY: number, bounds: DOMRect): DockSide | undefined {
  const distances = {
    bottom: bounds.bottom - clientY,
    top: clientY - bounds.top,
    left: clientX - bounds.left,
    right: bounds.right - clientX,
  };
  if (distances.left < Math.min(140, bounds.width * .25) && distances.bottom < Math.min(150, bounds.height * .30)) {
    return distances.left <= distances.bottom ? 'corner-vertical' : 'corner-horizontal';
  }
  type CenteredSide = typeof centeredDockSides[number]['value'];
  const nearest = centeredDockSides.reduce<CenteredSide>((closest, side) => distances[side.value] < distances[closest] ? side.value : closest, 'bottom');
  return distances[nearest] < Math.min(140, Math.min(bounds.width, bounds.height) * .26) ? nearest : undefined;
}

function DockChoices({ value, onChange }: { value: DockSide; onChange: (side: DockSide) => void }) {
  return <div className="map-ws-dock-choices" role="group" aria-label="工具栏默认停靠位置">
    {dockSides.map(({ value: side, label, Icon }) => <button key={side} type="button" aria-pressed={side === value} onClick={() => onChange(side)}>
      <Icon size={17} /><span>{label}</span>
    </button>)}
  </div>;
}

function ZoomRuleChoices({ value, onChange }: { value: MapEditorZoomRule; onChange: (rule: MapEditorZoomRule) => void }) {
  const [percent, setPercent] = useState(String(value.percent));
  return <>
    <label>{zoomRuleLabel}
      <select value={value.mode} onChange={event => onChange({ ...value, mode: event.currentTarget.value as MapEditorZoomRule['mode'] })}>
        <option value="width">宽度优先</option>
        <option value="height">高度适配</option>
        <option value="percent">百分比</option>
      </select>
    </label>
    {value.mode === 'percent' && <label>默认缩放百分比
      <span className="map-ws-zoom-input">
        <input type="number" min={mapZoomPercentMin} max={mapZoomPercentMax} step={1} value={percent}
          onChange={event => {
            const input = event.currentTarget.value;
            const next = Number(input);
            setPercent(input);
            if (validMapEditorZoomPercent(next) && next !== value.percent) onChange({ ...value, percent: next });
          }} onBlur={() => setPercent(String(value.percent))} />
        <span aria-hidden="true">%</span>
      </span>
    </label>}
  </>;
}

export default function MapWorkspaceShell({
  children, title, subtitle, templates, currentTemplateId, onSwitchTemplate, onRenameTemplate, onUploadBackground,
  onCreateBlank, onClose, onSave, autoSave, onToggleAutoSave, onDuplicate, onReplaceBackground, onImport, onExport, applyAction, saveToLibraryAction, liveStatus, locationBadge, onDiscard, onShowVersions,
  onOpenPreferences, canRename = true, canSave = true, navigationLocked = false, busy = false,
  closeLabel = '返回地图管理', discardLabel = '放弃未保存修改',
  hasBackgroundImage = false, savedLabel, notice, noticeId, error, members = [],
  membersScopeLabel = '此浏览器', zoom, onViewportResize, tools, overlays, mainMenuOpen, onMainMenuOpenChange,
}: Props) {
  const popupId = useId();
  const shell = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const popupTrigger = useRef<HTMLButtonElement>(null);
  const mainMenuButton = useRef<HTMLButtonElement>(null);
  const guide = useRef<HTMLDialogElement>(null);
  const focusPopup = useRef(false);
  const [popup, setPopupState] = useState<Popup | null>(() => (mainMenuOpen ? 'main' : null));
  const [showNotice, setShowNotice] = useState(false);
  const [rename, setRename] = useState<string | null>(null);
  const [dock, setDock] = useState(preferredDock);
  const [tucked, setTucked] = useState(false);
  const [peek, setPeek] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [dropDock, setDropDock] = useState<DockSide>();
  const grip = useRef<HTMLButtonElement>(null);
  const edge = useRef<HTMLButtonElement>(null);
  const consumedGripClick = useRef(false);
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean }>(null);
  const saveTimer = useRef<number | undefined>(undefined);
  const saveAction = useRef({ onSave, allowed: canSave && !busy, draftId: currentTemplateId });
  saveAction.current = { onSave, allowed: canSave && !busy, draftId: currentTemplateId };
  const activeMembers = members.filter(member => member.status === 'editing');
  const previousMembers = members.filter(member => member.status === 'previous');
  const locked = navigationLocked || busy;
  const closeDisabled = busy;

  function handleClose() {
    window.clearTimeout(saveTimer.current);
    saveTimer.current = undefined;
    setPopup(null);
    setRename(null);
    onClose();
  }

  function setPopup(next: Popup | null) {
    setPopupState(next);
    onMainMenuOpenChange?.(next === 'main');
  }

  useEffect(() => {
    if (mainMenuOpen === undefined) return;
    setPopupState(current => mainMenuOpen ? 'main' : current === 'main' ? null : current);
  }, [mainMenuOpen]);

  useEffect(() => {
    setShowNotice(Boolean(notice));
    if (!notice) return;
    const timer = window.setTimeout(() => setShowNotice(false), NOTICE_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [notice, noticeId]);

  useEffect(() => () => window.clearTimeout(saveTimer.current), []);

  useLayoutEffect(() => {
    const viewport = content.current;
    if (!viewport || !onViewportResize) return;
    const measure = () => {
      const { width, height } = viewport.getBoundingClientRect();
      if (width > 0 && height > 0) onViewportResize({ width, height });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [onViewportResize]);

  useEffect(() => {
    if (!popup) return;
    if (focusPopup.current) {
      focusPopup.current = false;
      document.getElementById(`${popupId}-${popup}`)?.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled)')?.focus();
    }
    function dismiss(event: globalThis.PointerEvent) {
      if (event.target instanceof Element && event.target.closest('[data-map-ws-popup]')) return;
      setPopup(null);
      setRename(null);
    }
    function onEscape(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape') return;
      if (event.target instanceof Element && event.target.closest('[data-map-ws-escape-local]')) return;
      event.preventDefault();
      event.stopPropagation();
      setPopup(null);
      setRename(null);
      popupTrigger.current?.focus();
    }
    window.addEventListener('pointerdown', dismiss);
    window.addEventListener('keydown', onEscape, true);
    return () => {
      window.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('keydown', onEscape, true);
    };
  }, [popup, popupId]);

  function togglePopup(next: Popup, event: MouseEvent<HTMLButtonElement>, returnFocus = event.currentTarget) {
    popupTrigger.current = returnFocus;
    focusPopup.current = popup !== next && event.detail === 0;
    setRename(null);
    setPopup(popup === next ? null : next);
  }

  function runPopupAction(action: () => void) {
    setPopup(null);
    setRename(null);
    popupTrigger.current?.focus();
    action();
  }

  function saveClick(event: MouseEvent<HTMLButtonElement>) {
    window.clearTimeout(saveTimer.current);
    if (event.detail > 1 || !saveAction.current.allowed) return;
    if (event.detail === 0 || !onToggleAutoSave) {
      saveAction.current.onSave();
      return;
    }
    const draftId = saveAction.current.draftId;
    saveTimer.current = window.setTimeout(() => {
      if (saveAction.current.allowed && saveAction.current.draftId === draftId) saveAction.current.onSave();
    }, saveClickDelay);
  }

  function toggleAutoSave() {
    window.clearTimeout(saveTimer.current);
    onToggleAutoSave?.();
  }

  function chooseDock(side: DockSide) {
    setDock(side);
    setTucked(false);
    setPeek(false);
    try { window.localStorage.setItem(dockPreferenceKey, side); } catch { /* Docking still works within this workspace. */ }
  }

  function startDockDrag(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    consumedGripClick.current = false;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveDock(event: PointerEvent<HTMLButtonElement>) {
    const start = drag.current;
    if (!start || start.id !== event.pointerId || !shell.current) return;
    if (!start.moved && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 8) return;
    start.moved = true;
    setDragging(true);
    setPopup(null);
    setDropDock(closestDock(event.clientX, event.clientY, shell.current.getBoundingClientRect()));
  }

  function finishDockDrag(event: PointerEvent<HTMLButtonElement>) {
    const start = drag.current;
    if (!start || start.id !== event.pointerId) return;
    drag.current = null;
    consumedGripClick.current = start.moved;
    if (start.moved && event.type === 'pointerup' && shell.current) {
      const next = closestDock(event.clientX, event.clientY, shell.current.getBoundingClientRect());
      if (next) chooseDock(next);
    }
    setDragging(false);
    setDropDock(undefined);
  }

  function setDockVisibility(hide: boolean, keyboard: boolean) {
    setTucked(hide);
    setPeek(false);
    setPopup(null);
    if (keyboard) requestAnimationFrame(() => (hide ? edge : grip).current?.focus());
  }

  function submitRename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = rename?.trim();
    if (name) runPopupAction(() => onRenameTemplate(name));
  }

  function templateList() {
    return <div className="map-ws-template-list">
      {templates.length ? templates.map(template => <button type="button" key={template.id} className="map-ws-template-row"
        aria-current={template.id === currentTemplateId ? 'true' : undefined} disabled={locked || template.id === currentTemplateId}
        onClick={() => runPopupAction(() => onSwitchTemplate(template.id))}>
        <Layers2 size={16} /><span><strong>{template.name}</strong>{template.detail && <small>{template.detail}</small>}</span>
        {template.id === currentTemplateId && <Check size={15} />}
      </button>) : <p className="map-ws-empty">这个工作区还没有保存过其他模板。</p>}
      {navigationLocked && <p className="map-ws-empty">请先保存或取消当前更改，再切换模板。</p>}
    </div>;
  }

  function popupAttrs(name: Popup) {
    return { 'aria-expanded': popup === name, 'aria-controls': popup === name ? `${popupId}-${name}` : undefined };
  }

  const zoomPanel = (popup === 'zoom' || popup === 'mainZoom') && zoom?.onRuleChange &&
    <div id={`${popupId}-${popup}`} className={`map-ws-popover map-ws-zoom-popover${popup === 'mainZoom' ? ' map-ws-file-popover' : ''}`}>
      <ZoomRuleChoices key={currentTemplateId} value={zoom.rule} onChange={zoom.onRuleChange} />
    </div>;
  const saveTitle = onToggleAutoSave ? `保存草稿 · 双击${autoSave ? '关闭' : '开启'}自动保存` : '保存草稿';
  const locationContent = locationBadge && <>
    <MapPin size={13} aria-hidden="true" className={locationBadge.assigned ? undefined : 'map-ws-location-compact-icon'} />
    <span className="map-ws-location-label">{locationBadge.label}</span>
  </>;
  const locationPill = locationBadge && (locationBadge.editable && locationBadge.onClick
    ? <button type="button" className="map-ws-surface map-ws-location-pill" data-assigned={String(locationBadge.assigned)}
      disabled={Boolean(locationBadge.disabled)} title={locationBadge.title ?? locationBadge.label}
      onClick={() => { if (locationBadge.disabled) return; setPopup(null); setRename(null); locationBadge.onClick?.(); }}>{locationContent}</button>
    : <span className="map-ws-surface map-ws-location-pill" data-assigned={String(locationBadge.assigned)} data-readonly="true"
      title={locationBadge.title ?? locationBadge.label}>{locationContent}</span>);
  return <section ref={shell} className="map-ws" aria-label="地图编辑工作台" data-map-workspace-shortcuts-paused={popup ? '' : undefined}>
    <div ref={content} className="map-ws-content">{children}</div>

    <header className="map-ws-top">
      <div className="map-ws-top-lead">
      <div className="map-ws-surface map-ws-file" data-map-ws-popup>
        <button type="button" className="map-ws-icon map-ws-exit" disabled={closeDisabled}
          aria-label={closeLabel} title={closeLabel} onClick={handleClose}>
          <ArrowLeft size={16} aria-hidden="true" /><span className="map-ws-exit-label">返回</span>
        </button>
        <button ref={mainMenuButton} type="button" className="map-ws-icon map-ws-app-menu" aria-label="主菜单" title="主菜单" {...popupAttrs('main')}
          onClick={event => togglePopup('main', event)}><img src="/icon.svg" alt="" /><ChevronDown size={13} /></button>
        <button type="button" className="map-ws-file-title" title={title} {...popupAttrs('current')}
          onClick={event => togglePopup('current', event)}>
          <span><strong>{title}</strong><small>{subtitle || '地图模板'}</small></span><ChevronsUpDown size={14} />
        </button>
        <button type="button" className="map-ws-icon map-ws-template-menu" aria-label="模板列表与新建" title="模板列表与新建" {...popupAttrs('templates')}
          onClick={event => togglePopup('templates', event)}><Layers2 size={19} /><Plus size={11} className="map-ws-template-plus" /></button>

        {popup === 'main' && <div id={`${popupId}-main`} className="map-ws-popover map-ws-file-popover">
          <div className="map-ws-pop-title">地图工作台</div>
          <div className="map-ws-menu-group">
            <button type="button" disabled={closeDisabled} onClick={() => runPopupAction(handleClose)}><ArrowLeft size={16} /> {closeLabel}</button>
            {onImport && <button type="button" disabled={locked} onClick={() => runPopupAction(() => onImport(true))}><FolderOpen size={16} /> 导入模板（.zip / .json）</button>}
            {onReplaceBackground && <button type="button" disabled={busy} onClick={() => runPopupAction(onReplaceBackground)}><ImagePlus size={16} /> 更换底图</button>}
            {onExport && <>
              <button type="button" disabled={busy} onClick={() => runPopupAction(() => onExport(false))}><Download size={16} /> 导出模板 JSON</button>
              {hasBackgroundImage && <button type="button" disabled={busy} onClick={() => runPopupAction(() => onExport(true))}><Download size={16} /> 导出含底图模板包（.zip）</button>}
            </>}
            {zoom && <button type="button" disabled={!zoom.onRuleChange} {...popupAttrs('mainZoom')}
              onClick={event => togglePopup('mainZoom', event, mainMenuButton.current ?? event.currentTarget)}><ZoomIn size={16} /> {zoomRuleLabel}</button>}
            {onShowVersions && <button type="button" disabled={busy} onClick={() => runPopupAction(onShowVersions)}><History size={16} /> 模板版本</button>}
            {saveToLibraryAction && <button type="button" disabled={busy || !saveToLibraryAction.enabled} title={saveToLibraryAction.hint ?? saveToLibraryAction.label}
              onClick={() => runPopupAction(saveToLibraryAction.onClick)}><Upload size={16} /> {saveToLibraryAction.label}</button>}
            {onDiscard && <button type="button" disabled={busy} onClick={() => runPopupAction(onDiscard)}><X size={16} /> {discardLabel}</button>}
            {onToggleAutoSave && <button type="button" className="map-ws-autosave-choice" aria-pressed={Boolean(autoSave)} onClick={() => runPopupAction(toggleAutoSave)}>
              <Save size={16} /> 自动保存 <small>{autoSave ? '已开启' : '已关闭'}</small>
            </button>}
          </div>
          {navigationLocked && !busy && <p className="map-ws-empty">当前有未保存更改，切换模板或导入前请先处理；直接点击「{closeLabel}」可确认放弃更改并退出。</p>}
          <div className="map-ws-pop-title map-ws-section-title">工具栏位置</div>
          <DockChoices value={dock} onChange={side => runPopupAction(() => chooseDock(side))} />
          {onOpenPreferences && <div className="map-ws-menu-group"><button type="button" onClick={() => runPopupAction(onOpenPreferences)}>偏好设置</button></div>}
        </div>}

        {popup === 'mainZoom' && zoomPanel}
        {popup === 'current' && <div id={`${popupId}-current`} className="map-ws-popover map-ws-current-popover">
          <div className="map-ws-pop-title">当前模板</div>
          {rename === null ? <div className="map-ws-menu-group">
            <button type="button" disabled={!canRename || busy} onClick={() => setRename(title)}><Pencil size={16} /> 重命名模板</button>
            {onDuplicate && <button type="button" disabled={locked} onClick={() => runPopupAction(onDuplicate)}><Copy size={16} /> 复制模板</button>}
          </div> : <form className="map-ws-rename" onSubmit={submitRename}>
            <label>模板名称<input autoFocus value={rename} onFocus={event => event.currentTarget.select()} onChange={event => setRename(event.currentTarget.value)} maxLength={200}
              aria-describedby={`${popupId}-title-order`} required /></label>
            <small id={`${popupId}-title-order`} className="map-ws-rename-hint">{fieldMapTitleOrderHint}</small>
            <div><button type="button" onClick={() => setRename(null)}>取消</button><button type="submit" disabled={!rename.trim()}>确定</button></div>
          </form>}
          <div className="map-ws-pop-title map-ws-section-title">切换模板</div>
          {templateList()}
        </div>}

        {popup === 'templates' && <div id={`${popupId}-templates`} className="map-ws-popover map-ws-current-popover">
          <div className="map-ws-pop-title">地图模板</div>
          {templateList()}
          <div className="map-ws-menu-group map-ws-separated">
            <button type="button" disabled={locked} onClick={() => runPopupAction(onCreateBlank)}><Plus size={17} /> 添加空白底图</button>
            <button type="button" disabled={locked} onClick={() => runPopupAction(onUploadBackground)}><ImagePlus size={17} /> 上传底图并新建</button>
          </div>
        </div>}
      </div>
      {locationPill}
      </div>

      <div className="map-ws-top-actions">
        <div className="map-ws-surface map-ws-members" data-map-ws-popup>
          <button type="button" className="map-ws-icon map-ws-members-button" aria-label="编辑成员" title="编辑成员" {...popupAttrs('members')}
            onClick={event => togglePopup('members', event)}>
            {activeMembers.length ? <span className="map-ws-avatar" aria-hidden="true">{initials(activeMembers[0].name)}</span> : <UsersRound size={18} />}
            {activeMembers.length > 1 && <span className="map-ws-member-count">{activeMembers.length}</span>}<ChevronDown size={12} />
          </button>
          {popup === 'members' && <div id={`${popupId}-members`} className="map-ws-popover map-ws-members-popover">
            <div className="map-ws-pop-title">编辑成员 <span>{membersScopeLabel}</span></div>
            <div className="map-ws-member-group">
              <h3>正在编辑 <span>{activeMembers.length}</span></h3>
              {activeMembers.length ? activeMembers.map(member => <Member key={member.id} member={member} />) : <p className="map-ws-empty">暂时没有正在编辑的成员。</p>}
            </div>
            <div className="map-ws-member-group">
              <h3>参与过编辑 <span>{previousMembers.length}</span></h3>
              {previousMembers.length ? previousMembers.map(member => <Member key={member.id} member={member} />) : <p className="map-ws-empty">暂时没有已保存的编辑记录。</p>}
            </div>
          </div>}
        </div>
        <div className="map-ws-surface map-ws-save-group">
          {liveStatus && <span className="map-ws-live-status" data-tone={liveStatus.tone} title={liveStatus.hint ?? liveStatus.label}>
            <i aria-hidden="true" />{liveStatus.label}</span>}
          {savedLabel && <span className="map-ws-saved-label">{savedLabel}</span>}
          <button type="button" className="map-ws-save" disabled={!onToggleAutoSave && (busy || !canSave)} data-can-save={canSave && !busy}
            onClick={saveClick} onDoubleClick={onToggleAutoSave ? toggleAutoSave : undefined} aria-label="保存草稿" title={saveTitle}>
            <Save size={15} /><span>保存</span>{onToggleAutoSave && <i className="map-ws-autosave-indicator" data-enabled={Boolean(autoSave)} aria-hidden="true" />}
          </button>
          {saveToLibraryAction && <button type="button" className="map-ws-library-save" disabled={busy || !saveToLibraryAction.enabled}
            onClick={saveToLibraryAction.onClick} title={saveToLibraryAction.hint ?? saveToLibraryAction.label} aria-label={saveToLibraryAction.label}>
            <Upload size={15} aria-hidden="true" /><span>{saveToLibraryAction.label}</span>
          </button>}
          {applyAction && <button type="button" className="map-ws-apply" disabled={busy || !applyAction.enabled}
            onClick={applyAction.onClick} title={applyAction.hint ?? applyAction.label}><MapPin size={15} /><span>{applyAction.label}</span></button>}
        </div>
      </div>
    </header>

    {notice && showNotice && !error && <div className="map-ws-message" role="status">{notice}</div>}
    {error && <div className="map-ws-message map-ws-message-error" role="alert">{error}</div>}

    <div className="map-ws-utility">
      {zoom && <div className="map-ws-surface map-ws-zoom" aria-label="地图缩放" data-map-ws-popup>
        <button type="button" className="map-ws-icon" aria-label="缩小地图" title="缩小地图" onClick={zoom.onOut}><Minus size={18} /></button>
        <button type="button" className="map-ws-fit" aria-label={`当前 ${Math.round(zoom.percent)}%，恢复默认缩放`} title="恢复默认缩放" onClick={zoom.onFit}>{Math.round(zoom.percent)}%</button>
        <button type="button" className="map-ws-icon" aria-label="放大地图" title="放大地图" onClick={zoom.onIn}><Plus size={18} /></button>
        <button type="button" className="map-ws-icon" aria-label={zoomRuleLabel} title={zoomRuleLabel} disabled={!zoom.onRuleChange} {...popupAttrs('zoom')}
          onClick={event => togglePopup('zoom', event)}><ChevronDown size={16} /></button>
        {popup === 'zoom' && zoomPanel}
      </div>}
      <div className="map-ws-surface map-ws-help">
        <button type="button" className="map-ws-icon" aria-label="操作指南" title="操作指南" aria-haspopup="dialog" aria-controls={`${popupId}-help`}
          onClick={() => { setPopup(null); guide.current?.showModal(); }}><CircleHelp size={19} /></button>
      </div>
    </div>

    <dialog ref={guide} id={`${popupId}-help`} className="map-ws-guide" aria-labelledby={`${popupId}-help-title`}>
      <header><h2 id={`${popupId}-help-title`}>操作指南</h2>
        <button type="button" className="map-ws-icon" aria-label="关闭操作指南" onClick={() => guide.current?.close()}><X size={18} /></button>
      </header>
      <p>在画布上滚动鼠标滚轮可围绕指针缩放。点击右下角的百分比可恢复默认缩放。左上角地图工作台和百分比旁的箭头都可设置{zoomRuleLabel}。拖动工具栏手柄可切换停靠位置。</p>
      <h3>键盘快捷键</h3>
      <dl>
        {tools?.items.flatMap(tool => tool.subtools?.length ? tool.subtools : [tool]).filter(tool => tool.shortcut).map(tool => <div key={tool.id}><dt>{tool.label}</dt><dd><kbd>{tool.shortcut}</kbd></dd></div>)}
        <div><dt>选取或绘制时暂时平移</dt><dd><kbd>Space</kbd><span> + 拖动</span></dd></div>
        <div><dt>平移工具中缩放</dt><dd><kbd>Space</kbd><span> + 拖动空白处</span></dd></div>
        <div><dt>移动时暂时关闭磁吸</dt><dd><kbd>Ctrl / ⌘</kbd><span> + 拖动选区</span></dd></div>
        <div><dt>增减选区</dt><dd><kbd>Ctrl / ⌘</kbd><span> + 点击或右键点击</span></dd></div>
        <div><dt>多选分组</dt><dd><kbd>Ctrl / ⌘</kbd><span> + 点击分组标签</span></dd></div>
        <div><dt>清除选区</dt><dd>点击画布空白处</dd></div>
        <div><dt>复制选中的格子或分组</dt><dd><kbd>Ctrl / ⌘</kbd><span> + </span><kbd>C</kbd></dd></div>
        <div><dt>在鼠标位置粘贴</dt><dd><kbd>Ctrl / ⌘</kbd><span> + </span><kbd>V</kbd></dd></div>
        <div><dt>选取同前缀编号范围</dt><dd><kbd>Shift</kbd><span> + 点击</span></dd></div>
        <div><dt>范围选取（首尾连续点击）</dt><dd><kbd>Ctrl / ⌘</kbd><span> + </span><kbd>Shift</kbd></dd></div>
        <div><dt>将所选格子组成分组</dt><dd><kbd>Ctrl / ⌘</kbd><span> + </span><kbd>G</kbd></dd></div>
        <div><dt>解除分组</dt><dd><kbd>Ctrl / ⌘</kbd><span> + </span><kbd>Shift</kbd><span> + </span><kbd>G</kbd></dd></div>
        <div><dt>按规律补齐摊位</dt><dd>选中至少 3 格后，右键拖动</dd></div>
        <div><dt>按规律续绘分组</dt><dd>选中至少 3 个前缀连续、近似等距的分组后，右键拖动</dd></div>
        <div><dt>删除选中的摊位</dt><dd><kbd>Del</kbd><span>，可撤回</span></dd></div>
        <div><dt>撤回摊位编辑</dt><dd><kbd>Ctrl / ⌘</kbd><span aria-hidden="true"> + </span><kbd>Z</kbd></dd></div>
        <div><dt>重做摊位编辑</dt><dd><kbd>Ctrl</kbd><span aria-hidden="true"> + </span><kbd>Y</kbd></dd></div>
        <div><dt>新建空白底图</dt><dd><kbd>Shift</kbd><span aria-hidden="true"> + </span><kbd>N</kbd></dd></div>
      </dl>
    </dialog>

    {tools && <div className={`map-ws-dock-zone map-ws-side-${dock}${!tucked || peek ? ' is-open' : ''}${tucked ? ' is-tucked' : ''}`}
      onPointerEnter={event => { if (event.pointerType !== 'touch') setPeek(true); }}
      onPointerLeave={() => { if (!popup && !dragging) setPeek(false); }}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget) && !popup && !dragging) setPeek(false); }}>
      {tucked && <button ref={edge} type="button" className="map-ws-dock-edge" aria-label="展开工具栏" title="展开工具栏"
        onClick={event => setDockVisibility(false, event.detail === 0)}><span /></button>}
      {(!tucked || peek) && <div className="map-ws-surface map-ws-tools" data-map-ws-popup role="group" aria-label="地图工具栏">
        <button ref={grip} type="button" className="map-ws-icon map-ws-grip" aria-label="拖动工具栏或选择停靠位置" title="拖动工具栏或选择停靠位置" {...popupAttrs('dock')}
          onPointerDown={startDockDrag} onPointerMove={moveDock} onPointerUp={finishDockDrag} onPointerCancel={finishDockDrag} onLostPointerCapture={finishDockDrag}
          onClick={event => { if (!consumedGripClick.current || event.detail === 0) togglePopup('dock', event); consumedGripClick.current = false; }}><Grip size={17} /></button>
        <span className="map-ws-tool-divider" />
        {tools.items.map(tool => {
          const toolPopup: Popup = `tool:${tool.id}`;
          const expanded = popup === toolPopup;
          const hasMenu = Boolean(tool.popup || tool.subtools?.length);
          return <div key={tool.id} className="map-ws-tool-wrap" data-expanded={expanded || undefined}
            onPointerEnter={event => { if (hasMenu && event.pointerType !== 'touch' && !tool.disabled) setPopup(toolPopup); }}
            onPointerLeave={event => { if (hasMenu && event.pointerType !== 'touch') setPopupState(current => current === toolPopup ? null : current); }}
            onBlur={event => { if (tool.subtools?.length && !event.currentTarget.contains(event.relatedTarget)) setPopupState(current => current === toolPopup ? null : current); }}>
            <button type="button" className="map-ws-icon map-ws-tool" aria-label={tool.label} aria-keyshortcuts={tool.shortcut}
              aria-pressed={tool.active} disabled={tool.disabled} onClick={() => { setPopup(null); tool.onClick(); }}>{tool.icon}
              {!expanded && <span className="map-ws-tool-tip" aria-hidden="true">{tool.label}{tool.shortcut && <kbd>{tool.shortcut}</kbd>}</span>}
            </button>
            {hasMenu && <button type="button" className="map-ws-tool-menu-toggle" aria-label={`${tool.label}设置`} aria-haspopup={tool.subtools?.length ? 'menu' : 'dialog'}
              disabled={tool.disabled} {...popupAttrs(toolPopup)} onClick={event => { if (event.detail === 0) togglePopup(toolPopup, event); else { popupTrigger.current = event.currentTarget; setPopup(toolPopup); } }}><ChevronDown size={10} /></button>}
            {expanded && hasMenu && <div id={`${popupId}-${toolPopup}`} className="map-ws-popover map-ws-tool-popover" role={tool.subtools?.length ? 'menu' : 'dialog'} aria-label={`${tool.label}设置`}
              onClick={event => { if (event.target instanceof Element && event.target.closest('[data-map-ws-close-popup]')) setPopup(null); }}>
              {tool.popup}
              {tool.subtools?.length && <div className="map-ws-menu-group">{tool.subtools.map(subtool => <button key={subtool.id} type="button" role="menuitemradio"
                aria-checked={Boolean(subtool.active)} disabled={subtool.disabled} onClick={() => runPopupAction(subtool.onClick)}>
                {subtool.icon}<span>{subtool.label}</span>{subtool.shortcut && <kbd>{subtool.shortcut}</kbd>}{subtool.active && <Check size={14} />}
              </button>)}</div>}
            </div>}
          </div>;
        })}
        <span className="map-ws-tool-divider" />
        <button type="button" className="map-ws-icon map-ws-tuck" aria-label={tucked ? '固定工具栏' : '收起工具栏'} title={tucked ? '固定工具栏' : '收起工具栏'}
          onClick={event => setDockVisibility(!tucked, event.detail === 0)}>{tucked ? <Check size={17} /> : <ChevronDown size={17} />}</button>
        {popup === 'dock' && <div id={`${popupId}-dock`} className="map-ws-popover map-ws-dock-popover">
          <div className="map-ws-pop-title">工具栏位置</div>
          <DockChoices value={dock} onChange={side => runPopupAction(() => chooseDock(side))} />
        </div>}
      </div>}
    </div>}
    {dragging && <div className={`map-ws-drop-targets${dropDock ? ` map-ws-drop-${dropDock}` : ''}`} aria-hidden="true">
      {dockSides.map(side => <i key={side.value} className={`map-ws-drop-${side.value}`} />)}
    </div>}
    {overlays && <div className="map-ws-overlays">{overlays}</div>}
  </section>;
}

function Member({ member }: { member: WorkspaceMember }) {
  return <div className="map-ws-member-row"><span className="map-ws-avatar" aria-hidden="true">{initials(member.name)}</span>
    <span><strong>{member.name}</strong>{member.detail && <small>{member.detail}</small>}</span>
  </div>;
}
