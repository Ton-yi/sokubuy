import {
  useCallback, useEffect, useEffectEvent, useRef, useState, type Dispatch, type SetStateAction, type RefObject,
  type ChangeEvent, type KeyboardEvent,
} from 'react';
import { MAP_TEMPLATE_FILE_FORMAT, type MapTemplateFile } from '../../domain/map-template-file.ts';
import {
  defaultMapEditorZoomRule, mapEditorDefaultZoom, mapEditorMaxZoom, mapEditorMinZoom, type MapEditorSize,
  type MapEditorZoomRule,
} from '../../lib/map-editor-zoom.ts';
import type { MapEditorChange, MapEditorTool } from '../MapTemplateEditor.tsx';
import { readPreferredDrawPreset, savePreferredDrawPreset, type DrawPreset } from '../MapDrawPreset.tsx';
import type { MapAssetCapabilities, MapCatalog } from '../../lib/map-management.ts';
import type { HallMapBackground } from '../../lib/cloud-map-drafts.ts';
import { resolveImportedTemplateLocation } from '../../lib/map-draft-location.ts';
import {
  createTemplateDownload, inspectTemplateImportFile, readTemplateImage, type InspectedTemplateImport,
  type TemplateImage,
} from '../../lib/map-template-package.ts';
import type { SplitNumbering } from '../../domain/types.ts';
import type { TemplateLocation } from '../TemplateVenuePicker.tsx';
import {
  historyLimit, editorSnapshot, blankBackground, newEdit, draftAutosaveKey, type MapWorkbenchDialog, type Edit,
  type EditHistory, type Target, type Drafts, type CreateMode, type MapOperations,
} from './useMapDraftDirectory.ts';
import { getLocale } from '../../i18n/index.ts';
import { getMapsTranslator } from '../../i18n/maps.ts';
import { suggestPrefilledTemplateName } from '../../lib/map-template-series.ts';

type MapEditorCanvasOptions = {
  edit: Edit | null;
  workspaceOpen: boolean;
  canEditZoomRule: boolean;
  setEdit: Dispatch<SetStateAction<Edit | null>>;
  busy: boolean;
  dialog: MapWorkbenchDialog;
  editingCell: boolean;
};

export function useMapEditorCanvas({
  edit, workspaceOpen, canEditZoomRule, setEdit, busy, dialog, editingCell
}: MapEditorCanvasOptions) {
  const [historyRevision, setHistoryRevision] = useState(0);

  const [tool, setTool] = useState<MapEditorTool>('select');
  const [drawPreset, setDrawPreset] = useState<DrawPreset>(readPreferredDrawPreset);
  const [drawRequest, setDrawRequest] = useState(0);
  const [matrixRequest, setMatrixRequest] = useState(0);
  const [mainMenuOpen, setMainMenuOpen] = useState(false);
  const editorActionGuard = useRef<((action: () => void) => void) | null>(null);
  const registerActionGuard = useCallback((guard: ((action: () => void) => void) | null) => { editorActionGuard.current = guard; }, []);
  useEffect(() => { savePreferredDrawPreset(drawPreset); }, [drawPreset]);
  const zoomRule = edit?.file.zoomRule ?? defaultMapEditorZoomRule;
  const [viewportSize, setViewportSize] = useState<MapEditorSize>();
  const [manualZoom, setManualZoom] = useState<{ draftId: string; value: number }>();
  const [fitKey, setFitKey] = useState(0);
  const defaultZoom = mapEditorDefaultZoom(zoomRule, viewportSize, edit?.file.background);
  const zoom = manualZoom && manualZoom.draftId === edit?.id ? manualZoom.value : defaultZoom;
  const maxZoom = Math.max(mapEditorMaxZoom, defaultZoom, zoom);
  const onViewportResize = useCallback((size: MapEditorSize) => {
    setViewportSize(previous => previous?.width === size.width && previous.height === size.height ? previous : size);
  }, []);
  const fitCanvas = useCallback(() => {
    setManualZoom(undefined);
    setFitKey(key => key + 1);
  }, []);
  useEffect(() => { if (!workspaceOpen) fitCanvas(); }, [fitCanvas, workspaceOpen]);

  const history = useRef<EditHistory | undefined>(undefined);

  function chooseTool(next: MapEditorTool, insert = false) {
    const action = () => {
      if (next === 'settings') {
        const open = !mainMenuOpen;
        setMainMenuOpen(open);
        setTool(open ? 'settings' : 'select');
      } else {
        const alreadyDrawing = tool === 'draw';
        setTool(next === 'browse' && tool === 'browse' ? 'select' : next);
        setMainMenuOpen(false);
        if (insert && alreadyDrawing) setDrawRequest(request => request + 1);
      }
    };
    if (editorActionGuard.current) editorActionGuard.current(action); else action();
  }

  function editorToolChange(next: MapEditorTool) {
    setTool(next);
    setMainMenuOpen(next === 'settings');
  }

  function openTemplatePreferences() {
    const action = () => { setTool('settings'); setMainMenuOpen(false); };
    if (editorActionGuard.current) editorActionGuard.current(action); else action();
  }

  function openMatrix() {
    const action = () => { setTool('matrix'); setMainMenuOpen(false); setMatrixRequest(request => request + 1); };
    if (editorActionGuard.current) editorActionGuard.current(action); else action();
  }

  function changeZoom(value: number) {
    if (edit && value !== zoom) setManualZoom({ draftId: edit.id, value });
  }

  function stepZoom(delta: number) {
    changeZoom(Math.max(mapEditorMinZoom, Math.min(maxZoom, Math.round((zoom + delta) * 100) / 100)));
  }

  function changeZoomRule(rule: MapEditorZoomRule) {
    if (!canEditZoomRule || !edit || (rule.mode === zoomRule.mode && rule.percent === zoomRule.percent)) return;
    setEdit(current => current?.id === edit.id ? { ...current, file: { ...current.file, zoomRule: rule }, dirty: true } : current);
    fitCanvas();
  }

  function resetHistory() {
    history.current = undefined;
    setHistoryRevision(revision => revision + 1);
  }

  function changeEditorFile(file: MapTemplateFile, change?: MapEditorChange) {
    if (!edit || busy) return;
    const journal: EditHistory = history.current?.id === edit.id ? history.current : {
      id: edit.id, past: [], future: [], latest: editorSnapshot(edit.file),
    };
    const before = journal.latest;
    if (file.cells !== before.cells || file.numbering !== before.numbering || file.groups !== before.groups || file.labelStyle !== before.labelStyle) {
      if (!change?.historyGroup || journal.group !== change.historyGroup) {
        if (journal.past.length >= historyLimit) journal.past.shift();
        journal.past.push(before);
      }
      journal.future.length = 0;
      journal.latest = editorSnapshot(file);
      journal.group = change?.historyGroup;
      history.current = journal;
    }
    setEdit(current => current?.id === edit.id ? { ...current, file, dirty: true, liveDirty: current.liveDirty || change?.kind === 'booth' } : current);
  }

  const onHistoryKey = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || (!event.ctrlKey && !event.metaKey) || event.altKey || !edit || busy || dialog ||
      document.querySelector('dialog[open], [data-map-workspace-shortcuts-paused]')) return;
    const key = event.key.toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    const target = event.target instanceof Element ? event.target : null;
    const liveForm = target?.closest('[data-live-booth-editor="valid"]');
    if (!liveForm && (editingCell || target?.closest('input, select, textarea, [contenteditable]'))) return;
    const journal = history.current;
    if (!journal || journal.id !== edit.id) return;
    const redo = key === 'y' || event.shiftKey;
    const from = redo ? journal.future : journal.past;
    const to = redo ? journal.past : journal.future;
    const snapshot = from.pop();
    if (!snapshot) return;
    event.preventDefault();
    to.push(journal.latest);
    journal.latest = snapshot;
    journal.group = undefined;
    setEdit(current => current?.id === edit.id ? { ...current, file: { ...current.file, ...snapshot }, dirty: true, liveDirty: true } : current);
    setHistoryRevision(revision => revision + 1);
  });

  useEffect(() => {
    if (!workspaceOpen) return;
    const keydown = (event: globalThis.KeyboardEvent) => onHistoryKey(event);
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [workspaceOpen]);
  return {
    resetHistory, setTool, setMainMenuOpen, fitCanvas, mainMenuOpen, openTemplatePreferences, onViewportResize,
    zoom, stepZoom, zoomRule, changeZoomRule, tool, chooseTool, drawPreset, setDrawPreset, openMatrix,
    editorToolChange, drawRequest, matrixRequest, registerActionGuard, maxZoom, changeZoom, fitKey,
    historyRevision, viewportSize, changeEditorFile
  };
}

export type MapEditorCanvas = ReturnType<typeof useMapEditorCanvas>;

type MapFileActionsOptions = {
  canvas: Pick<MapEditorCanvas,
    'setTool' | 'setMainMenuOpen' | 'fitCanvas'>;
  operations: Pick<MapOperations,
    'setError' | 'setBusy' | 'busy' | 'syncing' | 'editingCell'>;
  activeDirectory: MapCatalog | undefined;
  capabilities: Pick<MapAssetCapabilities, 'canEditTemplates' | 'canEditActivity'> | undefined;
  eventId: string | undefined;
  eventName?: string;
  mapBoothHyphenated?: boolean;
  resetImportedActivityEditor: () => void;
  setMode: Dispatch<SetStateAction<Target>>;
  setLocation: Dispatch<SetStateAction<TemplateLocation | null>>;
  setEdit: Dispatch<SetStateAction<Edit | null>>;
  setDialog: Dispatch<SetStateAction<MapWorkbenchDialog>>;
  creationFromManager: RefObject<boolean>;
  notify: (message: string) => void;
  workspaceOpen: boolean;
  onWorkspaceChange: (open: boolean) => void;
  locked: boolean;
  drafts: Drafts | null;
  setCreateLocation: Dispatch<SetStateAction<TemplateLocation | null>>;
  location: TemplateLocation | null;
  setCreateName: Dispatch<SetStateAction<string>>;
  setCreateSplitNumbering: Dispatch<SetStateAction<SplitNumbering>>;
  dialog: MapWorkbenchDialog;
  entryDisabled: boolean | undefined;
  mode: Target;
  setNotice: Dispatch<SetStateAction<string>>;
  includeImage: RefObject<boolean>;
  autosaveBlockedFor: RefObject<string | null>;
  edit: Edit | null;
  createLocation: TemplateLocation | null;
  createName: string;
  createSplitNumbering: SplitNumbering;
  onImportInspected?: (inspected: InspectedTemplateImport) => void;
};

export function createMapFileActions({
  canvas, operations, activeDirectory, capabilities, setMode, setLocation, setEdit, setDialog, creationFromManager, notify,
  workspaceOpen, onWorkspaceChange, locked, drafts, setCreateLocation, location, setCreateName,
  setCreateSplitNumbering, dialog, entryDisabled, mode, setNotice, includeImage, autosaveBlockedFor, edit,
  createLocation, createName, createSplitNumbering, onImportInspected, eventId, eventName, mapBoothHyphenated, resetImportedActivityEditor
}: MapFileActionsOptions) {
  const {
    setError, setBusy, busy, syncing, editingCell
  } = operations;
  const {
    setTool, setMainMenuOpen, fitCanvas
  } = canvas;
  const importTarget = workspaceOpen ? mode : 'template';
  const canImport = importTarget === 'activity'
    ? Boolean(capabilities?.canEditActivity && eventId && edit?.eventId === eventId && edit.revision > 0 && !edit.localOnly)
    : Boolean(capabilities?.canEditTemplates);
  function newMap(target: Target, nextLocation: TemplateLocation | null, {
    title, image, libraryBackground, splitNumbering,
  }: { title?: string; image?: TemplateImage; libraryBackground?: HallMapBackground; splitNumbering?: SplitNumbering } = {}) {
    const t = getMapsTranslator(getLocale());
    const resolvedLocation = resolveImportedTemplateLocation(nextLocation, activeDirectory).location;
    const prefilled = resolvedLocation ? suggestPrefilledTemplateName(resolvedLocation.hallName, eventName) : '';
    const name = title?.trim() || prefilled || (resolvedLocation ? t('wbDefaultHallTemplateName', { hallName: resolvedLocation.hallName }) : t('wbUnnamedMapTemplate'));
    const imageMetadata = libraryBackground?.background ?? image;
    const background = imageMetadata ? { name: imageMetadata.name, width: imageMetadata.width, height: imageMetadata.height, opacity: 1 } : blankBackground;
    const format = target === 'activity' && !mapBoothHyphenated ? 'compact' : 'hyphenated';
    const draft = newEdit({ format: MAP_TEMPLATE_FILE_FORMAT, name, numbering: { format, numberWidth: 2,
      ...(splitNumbering === 'increment' ? { splitNumbering } : {}) }, cells: [], background }, resolvedLocation ?? undefined, image);
    setMode(target);
    setLocation(resolvedLocation);
    setEdit(libraryBackground ? { ...draft, imageHash: libraryBackground.imageHash, imagePath: libraryBackground.imagePath } : draft);
    setDialog(null);
    creationFromManager.current = false;
    setError('');
    notify(libraryBackground ? t('wbNewMapLibraryBgNotice') : image ? t('wbNewMapImageNotice') : t('wbNewMapBlankNotice'));
    setTool('select');
    setMainMenuOpen(false);
    fitCanvas();
    if (!workspaceOpen) onWorkspaceChange(true);
  }

  function newTemplateDialog(kind: CreateMode) {
    if (locked || !drafts) return;
    const resolved = resolveImportedTemplateLocation(location, activeDirectory).location;
    setCreateLocation(resolved);
    setCreateName(resolved ? suggestPrefilledTemplateName(resolved.hallName, eventName) : '');
    setCreateSplitNumbering('suffix');
    setError('');
    setDialog(kind);
  }

  function blankShortcut(event: KeyboardEvent) {
    if (event.defaultPrevented || event.repeat || event.nativeEvent.isComposing || !event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || event.code !== 'KeyN' ||
      (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]')) || !drafts || locked || dialog ||
      document.querySelector('dialog[open], [data-map-workspace-shortcuts-paused]')) return;
    if (workspaceOpen) newTemplateDialog('blank');
    else if (!entryDisabled) newMap(mode, location);
    else return;
    event.preventDefault();
  }

  function openImportedInEditor(imported: { template: MapTemplateFile; image?: TemplateImage }, targetLocation: TemplateLocation | null) {
    if (!canImport || locked || (!workspaceOpen && entryDisabled)) return;
    const t = getMapsTranslator(getLocale());
    if (importTarget === 'activity' && edit) {
      // The saved draft ID binds its day and hall. A revision-zero activity save uses the event's default day.
      autosaveBlockedFor.current = draftAutosaveKey(edit);
      resetImportedActivityEditor();
      setEdit({ ...edit, file: imported.template, image: imported.image, imageHash: undefined, imagePath: undefined,
        liveDirty: false, dirty: true });
      setLocation(edit.location ?? null);
      setTool('select');
      fitCanvas();
      notify(t('wbImportedActivityDraftNotice'));
      return;
    }
    const synced = resolveImportedTemplateLocation(targetLocation, activeDirectory);
    const created = newEdit(imported.template, synced.location ?? undefined, imported.image);
    autosaveBlockedFor.current = synced.status === 'cleared' ? draftAutosaveKey(created) : null;
    setMode(importTarget);
    setLocation(synced.location);
    setEdit(created);
    if (synced.status === 'cleared') {
      notify(imported.image
        ? t('wbImportedClearedImageNotice')
        : t('wbImportedClearedNotice'));
    } else {
      notify(imported.image ? t('wbImportedImageNotice') : t('wbImportedPlainNotice'));
    }
    setTool('select');
    fitCanvas();
    if (!workspaceOpen) onWorkspaceChange(true);
  }

  async function importFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (file) await importDroppedFile(file);
  }

  async function importDroppedFile(file: File) {
    if (!canImport || locked || (!workspaceOpen && entryDisabled)) return;
    const t = getMapsTranslator(getLocale());
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const inspected = await inspectTemplateImportFile(file);
      const effective: InspectedTemplateImport = includeImage.current === false && inspected.image
        ? { ...inspected, image: undefined }
        : inspected;
      if (onImportInspected) {
        onImportInspected(effective);
      } else {
        openImportedInEditor(effective, location);
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : t('wbImportFailedError')); }
    finally { setBusy(false); }
  }

  async function attachImage(file: File, action: 'new-template' | 'replace') {
    if (busy || syncing || editingCell || (action === 'new-template' ? locked : !edit)) return;
    const t = getMapsTranslator(getLocale());
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const image = await readTemplateImage(file);
      if (action === 'new-template') {
        newMap('template', createLocation, { title: createName, image, splitNumbering: createSplitNumbering });
        return;
      }
      if (!edit) return;
      const background = { name: image.name, width: image.width, height: image.height, opacity: edit.file.background?.opacity ?? 1 };
      setEdit({ ...edit, file: { ...edit.file, background }, image, imageHash: undefined, imagePath: undefined, dirty: true });
      notify(edit.file.cells.length ? t('wbReplaceBgKeptCellsNotice') : t('wbNewMapImageNotice'));
      fitCanvas();
    } catch (cause) {
      if (action === 'new-template') throw cause;
      setError(cause instanceof Error ? cause.message : t('wbReadBgFailedError'));
    }
    finally { setBusy(false); }
  }

  async function exportFile(withImage: boolean) {
    if (!edit || busy || syncing || (withImage && !edit.image)) return;
    const t = getMapsTranslator(getLocale());
    setBusy(true);
    setError('');
    try {
      const blob = await createTemplateDownload(edit.file, withImage ? edit.image : undefined);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const name = edit.file.name.trim().replace(/[\\/:*?"<>|]/g, '-').slice(0, 100);
      link.href = url;
      link.download = `${name}${withImage ? '.stallrun-map.zip' : '.stallrun-map.json'}`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) { setError(cause instanceof Error ? cause.message : t('wbExportFailedError')); }
    finally { setBusy(false); }
  }
  return {
    newMap, blankShortcut, newTemplateDialog, exportFile, attachImage, importFile, importDroppedFile, openImportedInEditor, canImport
  };
}
