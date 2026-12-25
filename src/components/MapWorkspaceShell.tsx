import { NOTICE_DURATION_MS } from './useNoticeTimeout.ts';
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import {
  ArrowLeft, Check, ChevronDown, ChevronsUpDown, CircleHelp, Copy, Download, FolderOpen, Grip, ImagePlus,
  History, Layers2, MapPin, Minus, PanelBottom, PanelLeft, PanelRight, PanelTop, Pencil, Plus, RefreshCw, Save, Settings2, Trash2, Upload, UsersRound, X, ZoomIn,
} from 'lucide-react';
import { mapZoomPercentMax, mapZoomPercentMin } from '../domain/map-zoom-rule.ts';
import { validMapEditorZoomPercent, type MapEditorSize, type MapEditorZoomRule } from '../lib/map-editor-zoom.ts';
import { useMapsMessages } from '../i18n/maps.ts';
import { MoreMenu, type MoreMenuItem } from '../ui/index.ts';
import './map-workspace-shell.css';

type Popup = 'main' | 'current' | 'members' | 'dock' | 'zoom' | 'mainZoom' | `tool:${string}`;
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

const dockPreferenceKey = 'stallrun.map-editor.toolbar-side';
const saveClickDelay = 500;
const centeredDockSides = [
  { value: 'bottom', labelKey: 'wsDockBottom', Icon: PanelBottom },
  { value: 'top', labelKey: 'wsDockTop', Icon: PanelTop },
  { value: 'left', labelKey: 'wsDockLeft', Icon: PanelLeft },
  { value: 'right', labelKey: 'wsDockRight', Icon: PanelRight },
] as const;
const dockSides = [
  ...centeredDockSides,
  { value: 'corner-vertical', labelKey: 'wsDockCornerVertical', Icon: PanelLeft },
  { value: 'corner-horizontal', labelKey: 'wsDockCornerHorizontal', Icon: PanelBottom },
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
  const { t } = useMapsMessages();
  return <div className="map-ws-dock-choices" role="group" aria-label={t('wsDockChoicesAria')}>
    {dockSides.map(({ value: side, labelKey, Icon }) => <button key={side} type="button" aria-pressed={side === value} onClick={() => onChange(side)}>
      <Icon size={17} /><span>{t(labelKey)}</span>
    </button>)}
  </div>;
}

function ZoomRuleChoices({ value, onChange }: { value: MapEditorZoomRule; onChange: (rule: MapEditorZoomRule) => void }) {
  const { t } = useMapsMessages();
  const [percent, setPercent] = useState(String(value.percent));
  return <>
    <label>{t('wsZoomRuleLabel')}
      <select value={value.mode} onChange={event => onChange({ ...value, mode: event.currentTarget.value as MapEditorZoomRule['mode'] })}>
        <option value="width">{t('wsZoomWidth')}</option>
        <option value="height">{t('wsZoomHeight')}</option>
        <option value="percent">{t('wsZoomPercent')}</option>
      </select>
    </label>
    {value.mode === 'percent' && <label>{t('wsDefaultZoomPercentLabel')}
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
  closeLabel, discardLabel,
  hasBackgroundImage = false, savedLabel, notice, noticeId, error, members = [],
  membersScopeLabel, zoom, onViewportResize, tools, overlays, mainMenuOpen, onMainMenuOpenChange,
}: Props) {
  const { t } = useMapsMessages();
  const resolvedCloseLabel = closeLabel ?? t('wsDefaultCloseLabel');
  const resolvedDiscardLabel = discardLabel ?? t('wbDiscardUnsavedChanges');
  const resolvedMembersScope = membersScopeLabel ?? t('wsDefaultMembersScope');
  const zoomRuleLabel = t('wsZoomRuleLabel');
  const popupId = useId();
  const shell = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const popupTrigger = useRef<HTMLButtonElement>(null);
  const moreMenu = useRef<HTMLDivElement>(null);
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
    // The ⋯ menu is portaled out of `data-map-ws-popup` and handles its own outside clicks and Escape.
    if (!popup || popup === 'main') return;
    let focusFrame: number | undefined;
    if (focusPopup.current) {
      focusPopup.current = false;
      const moveFocus = () => {
        document.getElementById(`${popupId}-${popup}`)?.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled)')?.focus();
      };
      if (popup === 'mainZoom' || popup === 'dock') focusFrame = window.requestAnimationFrame(moveFocus);
      else moveFocus();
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
      if (focusFrame !== undefined) window.cancelAnimationFrame(focusFrame);
      window.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('keydown', onEscape, true);
    };
  }, [popup, popupId]);

  function togglePopup(next: Popup, event: MouseEvent<HTMLButtonElement>) {
    popupTrigger.current = event.currentTarget;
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

  /** The menu also reports "closed" right after an item runs, which must not close a popover that item just opened. */
  function changeMainMenu(open: boolean) {
    setRename(null);
    setPopupState(current => open ? 'main' : current === 'main' ? null : current);
    onMainMenuOpenChange?.(open);
  }

  function openFromMenu(next: 'mainZoom' | 'dock') {
    popupTrigger.current = moreMenu.current?.querySelector('button') ?? null;
    focusPopup.current = true;
    if (next === 'dock') setTucked(false);
    setPopup(next);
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
      </button>) : <p className="map-ws-empty">{t('wsNoOtherTemplates')}</p>}
      {navigationLocked && <p className="map-ws-empty">{t('wsLockedSwitchHint')}</p>}
    </div>;
  }

  function popupAttrs(name: Popup) {
    return { 'aria-expanded': popup === name, 'aria-controls': popup === name ? `${popupId}-${name}` : undefined };
  }

  const zoomPanel = (popup === 'zoom' || popup === 'mainZoom') && zoom?.onRuleChange &&
    <div id={`${popupId}-${popup}`} className="map-ws-popover map-ws-zoom-popover"
      style={popup === 'mainZoom' ? { top: 'calc(100% + 7px)', right: 0 } : undefined}>
      <ZoomRuleChoices key={currentTemplateId} value={zoom.rule} onChange={zoom.onRuleChange} />
    </div>;
  const saveTitle = onToggleAutoSave ? (autoSave ? t('wsSaveDraftAutoOnTitle') : t('wsSaveDraftAutoOffTitle')) : t('wsSaveDraftTitle');
  // "Up to date" is only claimed for a loaded template with nothing pending; otherwise Save stays visible but disabled.
  const primary = canSave ? 'save' : !busy && applyAction?.enabled && liveStatus?.tone !== 'current' ? 'apply'
    : busy || onDiscard || !currentTemplateId ? 'save' : 'synced';
  const menuItems: MoreMenuItem[] = [];
  if (applyAction && primary !== 'apply') menuItems.push({ id: 'apply', group: 'common', label: applyAction.label, icon: <MapPin size={15} />,
    title: applyAction.hint, disabled: busy || !applyAction.enabled, disabledReason: !applyAction.enabled ? applyAction.hint : undefined, onSelect: applyAction.onClick });
  if (saveToLibraryAction) menuItems.push({ id: 'save-to-library', group: 'common', label: saveToLibraryAction.label, icon: <Upload size={15} />,
    title: saveToLibraryAction.hint, disabled: busy || !saveToLibraryAction.enabled,
    disabledReason: !saveToLibraryAction.enabled ? saveToLibraryAction.hint : undefined, onSelect: saveToLibraryAction.onClick });
  if (onToggleAutoSave) menuItems.push({ id: 'auto-save', group: 'common', label: t('wsMenuAutoSave'), icon: <RefreshCw size={15} />,
    checked: Boolean(autoSave), onSelect: toggleAutoSave });
  if (onReplaceBackground) menuItems.push({ id: 'replace-background', group: 'common', label: t('wbReplaceBgButton'), icon: <ImagePlus size={15} />,
    disabled: busy, onSelect: onReplaceBackground });
  if (onImport) menuItems.push({ id: 'import', group: 'common', label: t('wsMenuImport'), icon: <FolderOpen size={15} />, disabled: locked,
    disabledReason: navigationLocked && !busy ? t('wsLockedMenuHint', { closeLabel: resolvedCloseLabel }) : undefined, onSelect: () => onImport(true) });
  if (onShowVersions) menuItems.push({ id: 'versions', group: 'organize', label: t('wsMenuVersions'), icon: <History size={15} />,
    disabled: busy, onSelect: onShowVersions });
  if (onOpenPreferences) menuItems.push({ id: 'preferences', group: 'organize', label: t('wsMenuPreferences'), icon: <Settings2 size={15} />,
    onSelect: onOpenPreferences });
  if (zoom?.onRuleChange) menuItems.push({ id: 'zoom-rule', group: 'organize', label: zoomRuleLabel, icon: <ZoomIn size={15} />,
    onSelect: () => openFromMenu('mainZoom') });
  if (tools) menuItems.push({ id: 'dock', group: 'organize', label: t('wsMenuDockPosition'), icon: <PanelBottom size={15} />,
    onSelect: () => openFromMenu('dock') });
  if (onExport && hasBackgroundImage) menuItems.push({ id: 'export-zip', group: 'share', label: t('wsMenuExportZip'), icon: <Download size={15} />,
    disabled: busy, onSelect: () => onExport(true) });
  if (onExport) menuItems.push({ id: 'export-json', group: 'share', label: t('wsMenuExportJson'), icon: <Download size={15} />,
    disabled: busy, onSelect: () => onExport(false) });
  if (onDiscard) menuItems.push({ id: 'discard', group: 'danger', label: resolvedDiscardLabel, icon: <Trash2 size={15} />,
    disabled: busy, onSelect: onDiscard });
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
  return <section ref={shell} className="map-ws" aria-label={t('wsShellAria')} data-map-workspace-shortcuts-paused={popup ? '' : undefined}>
    <div ref={content} className="map-ws-content">{children}</div>

    <header className="map-ws-top">
      <div className="map-ws-top-lead">
      <div className="map-ws-surface map-ws-file" data-map-ws-popup>
        <button type="button" className="map-ws-icon map-ws-exit" disabled={closeDisabled}
          aria-label={resolvedCloseLabel} title={navigationLocked && !busy ? t('wsLockedMenuHint', { closeLabel: resolvedCloseLabel }) : resolvedCloseLabel}
          onClick={event => { popupTrigger.current = event.currentTarget; runPopupAction(handleClose); }}>
          <ArrowLeft size={16} aria-hidden="true" /><span className="map-ws-exit-label">{t('wsBackShort')}</span>
        </button>
        <button type="button" className="map-ws-file-title" title={title} {...popupAttrs('current')}
          onClick={event => togglePopup('current', event)}>
          <span><strong>{title}</strong><small>{subtitle || t('mgmtMapTemplates')}</small></span><ChevronsUpDown size={14} />
        </button>
        {popup === 'current' && <div id={`${popupId}-current`} className="map-ws-popover map-ws-current-popover">
          <div className="map-ws-pop-title">{t('wsCurrentTemplateTitle')}</div>
          {rename === null ? <div className="map-ws-menu-group">
            <button type="button" disabled={!canRename || busy} onClick={() => setRename(title)}><Pencil size={16} /> {t('wsRenameTemplate')}</button>
            {onDuplicate && <button type="button" disabled={locked} onClick={() => runPopupAction(onDuplicate)}><Copy size={16} /> {t('wsDuplicateTemplate')}</button>}
          </div> : <form className="map-ws-rename" onSubmit={submitRename}>
            <label>{t('importTemplateName')}<input autoFocus value={rename} onFocus={event => event.currentTarget.select()} onChange={event => setRename(event.currentTarget.value)} maxLength={200}
              aria-describedby={`${popupId}-title-order`} required /></label>
            <small id={`${popupId}-title-order`} className="map-ws-rename-hint">{t('wsTitleOrderHint')}</small>
            <div><button type="button" onClick={() => setRename(null)}>{t('bgLibCancel')}</button><button type="submit" disabled={!rename.trim()}>{t('wsConfirmButton')}</button></div>
          </form>}
          <div className="map-ws-pop-title map-ws-section-title">{t('wsSwitchTemplateTitle')}</div>
          {templateList()}
          <div className="map-ws-menu-group map-ws-separated">
            <button type="button" disabled={locked} onClick={() => runPopupAction(onCreateBlank)}><Plus size={16} /> {t('wsMenuNewTemplate')}</button>
            <button type="button" disabled={locked} onClick={() => runPopupAction(onUploadBackground)}><ImagePlus size={16} /> {t('wsMenuNewFromImage')}</button>
          </div>
        </div>}
      </div>
      {locationPill}
      </div>

      <div className="map-ws-top-actions">
        <div className="map-ws-surface map-ws-members" data-map-ws-popup>
          <button type="button" className="map-ws-icon map-ws-members-button" aria-label={t('wsMembersTitle')} title={t('wsMembersTitle')} {...popupAttrs('members')}
            onClick={event => togglePopup('members', event)}>
            {activeMembers.length ? <span className="map-ws-avatar" aria-hidden="true">{initials(activeMembers[0].name)}</span> : <UsersRound size={18} />}
            {activeMembers.length > 1 && <span className="map-ws-member-count">{activeMembers.length}</span>}<ChevronDown size={12} />
          </button>
          {popup === 'members' && <div id={`${popupId}-members`} className="map-ws-popover map-ws-members-popover">
            <div className="map-ws-pop-title">{t('wsMembersTitle')} <span>{resolvedMembersScope}</span></div>
            <div className="map-ws-member-group">
              <h3>{t('wsMembersActive')} <span>{activeMembers.length}</span></h3>
              {activeMembers.length ? activeMembers.map(member => <Member key={member.id} member={member} />) : <p className="map-ws-empty">{t('wsMembersActiveEmpty')}</p>}
            </div>
            <div className="map-ws-member-group">
              <h3>{t('wsMembersPrevious')} <span>{previousMembers.length}</span></h3>
              {previousMembers.length ? previousMembers.map(member => <Member key={member.id} member={member} />) : <p className="map-ws-empty">{t('wsMembersPreviousEmpty')}</p>}
            </div>
          </div>}
        </div>
        <div className="map-ws-surface map-ws-save-group">
          {liveStatus && <span className="map-ws-live-status" data-tone={liveStatus.tone} title={liveStatus.hint ?? liveStatus.label}>
            <i aria-hidden="true" />{liveStatus.label}</span>}
          {savedLabel && <span className="map-ws-saved-label">{savedLabel}</span>}
          {primary === 'apply' && applyAction
            ? <button type="button" className="map-ws-apply" onClick={applyAction.onClick} title={applyAction.hint ?? applyAction.label}>
              <MapPin size={15} aria-hidden="true" /><span>{applyAction.label}</span></button>
            : primary === 'synced'
              ? <button type="button" className="map-ws-save is-up-to-date" disabled aria-label={t('wsPrimaryUpToDate')} title={t('wsPrimaryUpToDate')}>
                <Check size={15} aria-hidden="true" /><span>{t('wsPrimaryUpToDate')}</span></button>
              : <button type="button" className="map-ws-save is-primary" disabled={busy || !canSave} data-can-save={canSave && !busy}
                onClick={saveClick} onDoubleClick={onToggleAutoSave ? toggleAutoSave : undefined} aria-label={t('wsSaveDraftTitle')} title={saveTitle}>
                <Save size={15} aria-hidden="true" /><span>{t('wsPrimarySave')}</span>
                {onToggleAutoSave && <i className="map-ws-autosave-indicator" data-enabled={Boolean(autoSave)} aria-hidden="true" />}
              </button>}
          <div ref={moreMenu} className="relative flex" data-map-ws-popup>
            <MoreMenu ariaLabel={t('wsMoreMenuAria')} title={t('wsMoreMenuAria')} open={popup === 'main'} onOpenChange={changeMainMenu}
              variant="ghost" size="sm" scene="crisp" align="end" items={menuItems} />
            {popup === 'mainZoom' && zoomPanel}
          </div>
        </div>
      </div>
    </header>

    {notice && showNotice && !error && <div className="map-ws-message" role="status">{notice}</div>}
    {error && <div className="map-ws-message map-ws-message-error" role="alert">{error}</div>}

    <div className="map-ws-utility">
      {zoom && <div className="map-ws-surface map-ws-zoom" aria-label={t('wsZoomGroupAria')} data-map-ws-popup>
        <button type="button" className="map-ws-icon" aria-label={t('wsZoomOut')} title={t('wsZoomOut')} onClick={zoom.onOut}><Minus size={18} /></button>
        <button type="button" className="map-ws-fit" aria-label={t('wsZoomFitAria', { percent: Math.round(zoom.percent) })} title={t('wsZoomFitTitle')} onClick={zoom.onFit}>{Math.round(zoom.percent)}%</button>
        <button type="button" className="map-ws-icon" aria-label={t('wsZoomIn')} title={t('wsZoomIn')} onClick={zoom.onIn}><Plus size={18} /></button>
        <button type="button" className="map-ws-icon" aria-label={zoomRuleLabel} title={zoomRuleLabel} disabled={!zoom.onRuleChange} {...popupAttrs('zoom')}
          onClick={event => togglePopup('zoom', event)}><ChevronDown size={16} /></button>
        {popup === 'zoom' && zoomPanel}
      </div>}
      <div className="map-ws-surface map-ws-help">
        <button type="button" className="map-ws-icon" aria-label={t('wsGuideTitle')} title={t('wsGuideTitle')} aria-haspopup="dialog" aria-controls={`${popupId}-help`}
          onClick={() => { setPopup(null); guide.current?.showModal(); }}><CircleHelp size={19} /></button>
      </div>
    </div>

    <dialog ref={guide} id={`${popupId}-help`} className="map-ws-guide" aria-labelledby={`${popupId}-help-title`}>
      <header><h2 id={`${popupId}-help-title`}>{t('wsGuideTitle')}</h2>
        <button type="button" className="map-ws-icon" aria-label={t('wsGuideCloseAria')} onClick={() => guide.current?.close()}><X size={18} /></button>
      </header>
      <p>{t('wsGuideIntro', { zoomRuleLabel })}</p>
      <h3>{t('wsGuideShortcutsHeading')}</h3>
      <dl>
        {tools?.items.flatMap(tool => tool.subtools?.length ? tool.subtools : [tool]).filter(tool => tool.shortcut).map(tool => <div key={tool.id}><dt>{tool.label}</dt><dd><kbd>{tool.shortcut}</kbd></dd></div>)}
        <div><dt>{t('wsScTempPan')}</dt><dd><kbd>Space</kbd><span>{t('wsScPlusDrag')}</span></dd></div>
        <div><dt>{t('wsScPanZoom')}</dt><dd><kbd>Space</kbd><span>{t('wsScPlusDragBlank')}</span></dd></div>
        <div><dt>{t('wsScDisableSnap')}</dt><dd><kbd>Ctrl / ⌘</kbd><span>{t('wsScPlusDragSelection')}</span></dd></div>
        <div><dt>{t('wsScToggleSelection')}</dt><dd><kbd>Ctrl / ⌘</kbd><span>{t('wsScPlusClickOrRight')}</span></dd></div>
        <div><dt>{t('wsScMultiGroup')}</dt><dd><kbd>Ctrl / ⌘</kbd><span>{t('wsScPlusClickGroupTag')}</span></dd></div>
        <div><dt>{t('wsScClearSelection')}</dt><dd>{t('wsScClickBlankCanvas')}</dd></div>
        <div><dt>{t('wsScCopyCells')}</dt><dd><kbd>Ctrl / ⌘</kbd><span> + </span><kbd>C</kbd></dd></div>
        <div><dt>{t('wsScPasteAtPointer')}</dt><dd><kbd>Ctrl / ⌘</kbd><span> + </span><kbd>V</kbd></dd></div>
        <div><dt>{t('wsScSelectPrefixRange')}</dt><dd><kbd>Shift</kbd><span>{t('wsScPlusClick')}</span></dd></div>
        <div><dt>{t('wsScOrderedRange')}</dt><dd><kbd>Ctrl / ⌘</kbd><span> + </span><kbd>Shift</kbd></dd></div>
        <div><dt>{t('wsScGroupCells')}</dt><dd><kbd>Ctrl / ⌘</kbd><span> + </span><kbd>G</kbd></dd></div>
        <div><dt>{t('wsScUngroupCells')}</dt><dd><kbd>Ctrl / ⌘</kbd><span> + </span><kbd>Shift</kbd><span> + </span><kbd>G</kbd></dd></div>
        <div><dt>{t('wsScPatternFill')}</dt><dd>{t('wsScPatternFillKey')}</dd></div>
        <div><dt>{t('wsScGroupPatternFill')}</dt><dd>{t('wsScGroupPatternFillKey')}</dd></div>
        <div><dt>{t('wsScDeleteSelected')}</dt><dd><kbd>Del</kbd><span>{t('wsScDeleteUndoable')}</span></dd></div>
        <div><dt>{t('wsScUndo')}</dt><dd><kbd>Ctrl / ⌘</kbd><span aria-hidden="true"> + </span><kbd>Z</kbd></dd></div>
        <div><dt>{t('wsScRedo')}</dt><dd><kbd>Ctrl</kbd><span aria-hidden="true"> + </span><kbd>Y</kbd></dd></div>
        <div><dt>{t('wsScNewBlank')}</dt><dd><kbd>Shift</kbd><span aria-hidden="true"> + </span><kbd>N</kbd></dd></div>
      </dl>
    </dialog>

    {tools && <div className={`map-ws-dock-zone map-ws-side-${dock}${!tucked || peek ? ' is-open' : ''}${tucked ? ' is-tucked' : ''}`}
      onPointerEnter={event => { if (event.pointerType !== 'touch') setPeek(true); }}
      onPointerLeave={() => { if (!popup && !dragging) setPeek(false); }}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget) && !popup && !dragging) setPeek(false); }}>
      {tucked && <button ref={edge} type="button" className="map-ws-dock-edge" aria-label={t('wsExpandToolbar')} title={t('wsExpandToolbar')}
        onClick={event => setDockVisibility(false, event.detail === 0)}><span /></button>}
      {(!tucked || peek) && <div className="map-ws-surface map-ws-tools" data-map-ws-popup role="group" aria-label={t('wsToolbarAria')}>
        <button ref={grip} type="button" className="map-ws-icon map-ws-grip" aria-label={t('wsDragOrDockToolbar')} title={t('wsDragOrDockToolbar')} {...popupAttrs('dock')}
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
            {hasMenu && <button type="button" className="map-ws-tool-menu-toggle" aria-label={t('wsToolSettingsAria', { label: tool.label })} aria-haspopup={tool.subtools?.length ? 'menu' : 'dialog'}
              disabled={tool.disabled} {...popupAttrs(toolPopup)} onClick={event => { if (event.detail === 0) togglePopup(toolPopup, event); else { popupTrigger.current = event.currentTarget; setPopup(toolPopup); } }}><ChevronDown size={10} /></button>}
            {expanded && hasMenu && <div id={`${popupId}-${toolPopup}`} className="map-ws-popover map-ws-tool-popover" role={tool.subtools?.length ? 'menu' : 'dialog'} aria-label={t('wsToolSettingsAria', { label: tool.label })}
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
        <button type="button" className="map-ws-icon map-ws-tuck" aria-label={tucked ? t('wsPinToolbar') : t('wsCollapseToolbar')} title={tucked ? t('wsPinToolbar') : t('wsCollapseToolbar')}
          onClick={event => setDockVisibility(!tucked, event.detail === 0)}>{tucked ? <Check size={17} /> : <ChevronDown size={17} />}</button>
        {popup === 'dock' && <div id={`${popupId}-dock`} className="map-ws-popover map-ws-dock-popover">
          <div className="map-ws-pop-title">{t('wsToolbarPositionTitle')}</div>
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
