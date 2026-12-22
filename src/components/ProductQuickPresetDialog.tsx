import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { DragEvent, KeyboardEvent, RefObject } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  GripVertical,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { operationId } from '../lib/id.ts';
import {
  DEFAULT_PRODUCT_QUICK_PRESETS,
  PRODUCT_QUICK_PRESET_MAX_COUNT,
  PRODUCT_QUICK_PRESET_MAX_FILL_LENGTH,
  PRODUCT_QUICK_PRESET_MAX_SHORT_BYTES,
  PRODUCT_QUICK_PRESET_MODES,
  TeamProductQuickPresetAccessError,
  TeamProductQuickPresetConflictError,
  previewProductQuickPreset,
  reorderPresetList,
  validateProductQuickPresetDraft,
  validateProductQuickPresetFillText,
  validateProductQuickPresetShortLabel,
} from '../lib/team-product-quick-presets.ts';
import type {
  ProductQuickPreset,
  ProductQuickPresetApplyMode,
  ProductQuickPresetDraft,
} from '../lib/team-product-quick-presets.ts';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogScrollBody,
  DialogStickyFooter,
  DialogTitle,
  SegmentedControl,
  SegmentedControlItem,
} from '../ui/index.ts';
import type { ProductQuickPresetDialogProps, ProductQuickPresetScene } from './product-quick-preset-types.ts';
import { tasksPresetModeLabels, useTasksMessages } from '../i18n/tasks.ts';
import './product-quick-presets.css';

type Mode = ProductQuickPresetApplyMode;

type PresetFields = {
  shortLabel: string;
  fillText: string;
  applyMode: Mode;
};

type DraftRow = PresetFields & {
  _key: string;
  id?: string;
};

type EditorDraft = PresetFields & {
  key: string;
  isNew: boolean;
  origin: PresetFields;
  showErrors: boolean;
};

type DropTarget = { key: string; position: 'before' | 'after' };

type PresetSource = { presets: readonly ProductQuickPreset[]; revision: number };

let rowKeySeq = 0;
function nextRowKey(): string {
  rowKeySeq += 1;
  return `pq-row-${rowKeySeq}`;
}

function rowsFromPresets(presets: readonly ProductQuickPreset[]): DraftRow[] {
  return presets.map(preset => ({
    _key: nextRowKey(),
    id: preset.id,
    shortLabel: preset.shortLabel,
    fillText: preset.fillText,
    applyMode: preset.applyMode,
  }));
}

function signatureOf(items: readonly PresetFields[]): string {
  return JSON.stringify(items.map(item => [item.shortLabel, item.fillText, item.applyMode]));
}

function isEditorChanged(editor: EditorDraft): boolean {
  return editor.shortLabel !== editor.origin.shortLabel
    || editor.fillText !== editor.origin.fillText
    || editor.applyMode !== editor.origin.applyMode;
}

function isEditorBlankNew(editor: EditorDraft): boolean {
  return editor.isNew && !editor.shortLabel.trim() && !editor.fillText.trim();
}

function isEditorPending(editor: EditorDraft | null): boolean {
  if (!editor) return false;
  return editor.isNew ? !isEditorBlankNew(editor) : isEditorChanged(editor);
}

function applyEditorToRows(rows: readonly DraftRow[], editor: EditorDraft, fields: PresetFields): DraftRow[] {
  if (editor.isNew) {
    return [...rows, { _key: editor.key, ...fields }];
  }
  return rows.map(row => (row._key === editor.key ? { ...row, ...fields } : row));
}

const EDGE_SPACE_RE = /^(\s*)([\s\S]*?)(\s*)$/u;

function SpaceCue({ count }: { count: number }) {
  const { t } = useTasksMessages();
  return (
    <span className="pq-space-cue" role="img" aria-label={t('pqpSpacesCount', { count })} title={t('pqpSpaceSingle')}>
      {'␣'.repeat(count)}
    </span>
  );
}

/** Renders text with leading / trailing whitespace made visible. */
function VisibleText({ text, emptyLabel }: { text: string; emptyLabel?: string }) {
  const { t } = useTasksMessages();
  if (!text) return <span className="pq-text-empty">{emptyLabel ?? t('commonEmpty')}</span>;
  const match = EDGE_SPACE_RE.exec(text);
  const lead = match?.[1] ?? '';
  const core = match?.[2] ?? text;
  const trail = match?.[3] ?? '';
  return (
    <>
      {lead && <SpaceCue count={[...lead].length} />}
      {core && <span className="pq-text-core">{core}</span>}
      {trail && <SpaceCue count={[...trail].length} />}
    </>
  );
}

function PresetPill({ shortLabel, applyMode, placeholder }: { shortLabel: string; applyMode: Mode; placeholder?: boolean }) {
  return (
    <span className="pq-preset-btn" data-static="" data-mode={applyMode} data-placeholder={placeholder || undefined}>
      {applyMode === 'prefix' && (
        <span className="pq-preset-btn__affix" data-side="lead" aria-hidden="true">+</span>
      )}
      <span className="pq-preset-btn__label">{shortLabel}</span>
      {applyMode === 'suffix' && (
        <span className="pq-preset-btn__affix" data-side="trail" aria-hidden="true">+</span>
      )}
    </span>
  );
}

type PresetEditorProps = {
  draft: EditorDraft;
  idBase: string;
  scene: ProductQuickPresetScene;
  disabled: boolean;
  sampleName: string;
  onSampleChange: (value: string) => void;
  onPatch: (patch: Partial<PresetFields>) => void;
  onSubmit: () => void;
  onCancel: () => void;
  shortInputRef: RefObject<HTMLInputElement | null>;
  fillInputRef: RefObject<HTMLInputElement | null>;
};

function PresetEditor({
  draft,
  idBase,
  scene,
  disabled,
  sampleName,
  onSampleChange,
  onPatch,
  onSubmit,
  onCancel,
  shortInputRef,
  fillInputRef,
}: PresetEditorProps) {
  const { locale, t } = useTasksMessages();
  const modeLabels = useMemo(() => tasksPresetModeLabels(locale), [locale]);
  const shortCheck = validateProductQuickPresetShortLabel(draft.shortLabel);
  const fillCheck = validateProductQuickPresetFillText(draft.fillText, draft.applyMode);
  const shortError = !shortCheck.ok && (draft.showErrors || draft.shortLabel.length > 0) ? shortCheck.error : null;
  const fillError = !fillCheck.ok && (draft.showErrors || draft.fillText.length > 0) ? fillCheck.error : null;
  const fillLength = [...draft.fillText].length;
  const shortBadge = shortCheck.ok && shortCheck.isSingleEmoji
    ? t('pqpSingleEmojiOk')
    : t('pqpByteMeter', { bytes: shortCheck.bytes, max: PRODUCT_QUICK_PRESET_MAX_SHORT_BYTES });
  const shortBadgeState = shortError ? 'error' : shortCheck.ok ? 'ok' : 'idle';
  const effectiveFill = fillCheck.ok ? fillCheck.value : '';
  const preview = effectiveFill
    ? previewProductQuickPreset(sampleName, { fillText: effectiveFill, applyMode: draft.applyMode })
    : null;
  const pillLabel = shortCheck.ok ? shortCheck.value : draft.shortLabel.trim();
  const isAffixMode = draft.applyMode !== 'overwrite';
  const hasEdgeSpace = isAffixMode && fillCheck.ok && fillCheck.value !== fillCheck.value.trim();

  const ids = {
    short: `${idBase}-short`,
    shortHelp: `${idBase}-short-help`,
    fill: `${idBase}-fill`,
    fillHelp: `${idBase}-fill-help`,
    mode: `${idBase}-mode`,
    modeHint: `${idBase}-mode-hint`,
    sample: `${idBase}-sample`,
    title: `${idBase}-title`,
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
      return;
    }
    if (
      event.key === 'Enter'
      && !event.nativeEvent.isComposing
      && event.keyCode !== 229
      && event.target instanceof HTMLInputElement
    ) {
      event.preventDefault();
      onSubmit();
    }
  };

  return (
    <div
      className="pq-editor"
      data-new={draft.isNew || undefined}
      role="group"
      aria-labelledby={ids.title}
      onKeyDown={handleKeyDown}
    >
      <div className="pq-editor__head">
        <span className="pq-editor__title" id={ids.title}>
          <Sparkles size={14} aria-hidden="true" />
          {draft.isNew ? t('pqpAddPresetTitle') : t('pqpEditPresetTitle')}
        </span>
        <span className="pq-editor__pill-preview" aria-hidden="true">
          <PresetPill
            shortLabel={pillLabel || t('pqpLabelPreviewFallback')}
            applyMode={draft.applyMode}
            placeholder={!pillLabel}
          />
        </span>
      </div>

      <div className="pq-editor__grid">
        <div className="pq-field" data-invalid={shortError ? '' : undefined}>
          <div className="pq-field__label-row">
            <label className="pq-field__label" htmlFor={ids.short}>{t('pqpShortLabelField')}</label>
            <span className="pq-field__badge" data-state={shortBadgeState} aria-live="polite">
              {shortBadge}
            </span>
          </div>
          <input
            ref={shortInputRef}
            id={ids.short}
            className="pq-input"
            type="text"
            value={draft.shortLabel}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="done"
            placeholder={t('pqpShortLabelPlaceholder')}
            disabled={disabled}
            aria-invalid={shortError ? true : undefined}
            aria-describedby={ids.shortHelp}
            onChange={event => onPatch({ shortLabel: event.target.value })}
          />
          <p className="pq-field__help" id={ids.shortHelp} data-error={shortError ? '' : undefined}>
            {shortError ?? t('pqpShortLabelHint')}
          </p>
        </div>

        <div className="pq-field" data-invalid={fillError ? '' : undefined}>
          <div className="pq-field__label-row">
            <label className="pq-field__label" htmlFor={ids.fill}>{t('pqpFillTextField')}</label>
            <span
              className="pq-field__badge"
              data-state={fillLength > PRODUCT_QUICK_PRESET_MAX_FILL_LENGTH ? 'error' : 'idle'}
            >
              {fillLength}/{PRODUCT_QUICK_PRESET_MAX_FILL_LENGTH}
            </span>
          </div>
          <input
            ref={fillInputRef}
            id={ids.fill}
            className="pq-input"
            type="text"
            value={draft.fillText}
            maxLength={PRODUCT_QUICK_PRESET_MAX_FILL_LENGTH}
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="done"
            placeholder={isAffixMode ? (draft.applyMode === 'prefix' ? t('pqpFillPrefixPlaceholder') : t('pqpFillSuffixPlaceholder')) : t('pqpFillOverwritePlaceholder')}
            disabled={disabled}
            aria-invalid={fillError ? true : undefined}
            aria-describedby={ids.fillHelp}
            onChange={event => onPatch({ fillText: event.target.value })}
          />
          <p className="pq-field__help" id={ids.fillHelp} data-error={fillError ? '' : undefined}>
            {fillError ?? (
              isAffixMode
                ? hasEdgeSpace
                  ? <>{t('pqpKeptSpacesPrefix')}<span className="pq-inline-sample"><VisibleText text={fillCheck.ok ? fillCheck.value : ''} /></span></>
                  : t('pqpSpaceHintAffix')
                : t('pqpSpaceHintOverwrite')
            )}
          </p>
        </div>
      </div>

      <div className="pq-field">
        <span className="pq-field__label" id={ids.mode}>{t('pqpApplyModeField')}</span>
        <SegmentedControl<Mode>
          value={draft.applyMode}
          onValueChange={value => {
            if (value) onPatch({ applyMode: value });
          }}
          size="sm"
          scene={scene}
          disabled={disabled}
          aria-labelledby={ids.mode}
          aria-describedby={ids.modeHint}
          className="pq-mode-control"
        >
          {PRODUCT_QUICK_PRESET_MODES.map(mode => (
            <SegmentedControlItem key={mode} value={mode}>
              {modeLabels.full[mode]}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        <p className="pq-field__help" id={ids.modeHint}>
          {modeLabels.hint[draft.applyMode]}
        </p>
      </div>

      <div className="pq-preset-preview">
        <div className="pq-preset-preview__head">
          <span className="pq-preset-preview__title">{t('pqpLivePreviewHeading')}</span>
          <label className="pq-preset-preview__sample" htmlFor={ids.sample}>
            <span>{t('pqpSampleFieldLabel')}</span>
            <input
              id={ids.sample}
              className="pq-input pq-input--sample"
              type="text"
              value={sampleName}
              autoComplete="off"
              spellCheck={false}
              placeholder={t('pqpSamplePlaceholder')}
              disabled={disabled}
              onChange={event => onSampleChange(event.target.value)}
            />
          </label>
        </div>
        {preview ? (
          <ol className="pq-preview-steps" aria-label={t('pqpPreviewResultAria')}>
            <li className="pq-preview-step">
              <span className="pq-preview-step__label">{t('pqpPreviewCurrent')}</span>
              <span className="pq-preview-step__value"><VisibleText text={preview.before} /></span>
            </li>
            <li className="pq-preview-step__arrow" aria-hidden="true"><ChevronRight size={14} /></li>
            <li className="pq-preview-step" data-emphasis="">
              <span className="pq-preview-step__label">{t('pqpPreviewFirstClick')}</span>
              <span className="pq-preview-step__value"><VisibleText text={preview.after} /></span>
            </li>
            <li className="pq-preview-step__arrow" aria-hidden="true"><ChevronRight size={14} /></li>
            <li className="pq-preview-step">
              <span className="pq-preview-step__label">{t('pqpPreviewSecondClick')}</span>
              <span className="pq-preview-step__value"><VisibleText text={preview.toggledBack} /></span>
            </li>
          </ol>
        ) : (
          <p className="pq-preset-preview__placeholder">{t('pqpPreviewEnterValid')}</p>
        )}
      </div>

      <div className="pq-editor__actions">
        <Button type="button" variant="ghost" size="sm" scene={scene} disabled={disabled} onClick={onCancel}>
          <X size={14} aria-hidden="true" />
          {t('commonCancel')}
        </Button>
        <Button type="button" variant="primary" size="sm" scene={scene} disabled={disabled} onClick={onSubmit}>
          <Check size={14} aria-hidden="true" />
          {draft.isNew ? t('commonAdd') : t('commonConfirm')}
        </Button>
      </div>
    </div>
  );
}

export function ProductQuickPresetDialog({
  open,
  onOpenChange,
  presets,
  revision,
  onSave,
  onReload,
  scene = 'crisp',
}: ProductQuickPresetDialogProps) {
  const { locale, t } = useTasksMessages();
  const modeLabels = useMemo(() => tasksPresetModeLabels(locale), [locale]);
  const [base, setBase] = useState<PresetSource>(() => ({ presets, revision }));
  const [rows, setRows] = useState<DraftRow[]>(() => rowsFromPresets(presets));
  const [editor, setEditor] = useState<EditorDraft | null>(null);
  const [sampleName, setSampleName] = useState<string | null>(null);
  const effectiveSampleName = sampleName ?? t('pqpSampleProductName');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [reloaded, setReloaded] = useState<PresetSource | null>(null);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [syncedOpen, setSyncedOpen] = useState(open);
  const opRef = useRef<{ key: string; id: string } | null>(null);
  const shortInputRef = useRef<HTMLInputElement>(null);
  const fillInputRef = useRef<HTMLInputElement>(null);
  const idBase = useId();

  const resetFrom = useCallback((source: PresetSource) => {
    setBase({ presets: source.presets, revision: source.revision });
    setRows(rowsFromPresets(source.presets));
    setEditor(null);
    setSaveError(null);
    setConflict(false);
    setDragKey(null);
    setDropTarget(null);
    opRef.current = null;
  }, []);

  // Re-sync the local draft every time the dialog opens (state-from-props during render,
  // so the first painted frame already shows the persisted list).
  if (open !== syncedOpen) {
    setSyncedOpen(open);
    if (open) {
      setBase({ presets, revision });
      setRows(rowsFromPresets(presets));
      setEditor(null);
      setSaveError(null);
      setConflict(false);
      setDragKey(null);
      setDropTarget(null);
      setReloaded(null);
      setSaving(false);
      setAnnouncement('');
    }
  }

  const latest: PresetSource = reloaded && reloaded.revision > revision ? reloaded : { presets, revision };
  const latestPresets = latest.presets;
  const latestRevision = latest.revision;

  const initialSignature = useMemo(() => signatureOf(base.presets), [base.presets]);
  const isDirty = signatureOf(rows) !== initialSignature;
  const editorPending = isEditorPending(editor);
  const hasChanges = isDirty || editorPending;
  const drift = open && !saving && latestRevision !== base.revision;
  const atLimit = rows.length >= PRODUCT_QUICK_PRESET_MAX_COUNT;
  const creating = editor?.isNew === true;

  // When the server copy moves while the user has no local edits, follow it silently.
  useEffect(() => {
    if (!open || saving || conflict || latestRevision === base.revision) return;
    if (!hasChanges) resetFrom({ presets: latestPresets, revision: latestRevision });
  }, [open, saving, conflict, latestRevision, latestPresets, base.revision, hasChanges, resetFrom]);

  const focusField = (field: 'shortLabel' | 'fillText' | 'applyMode') => {
    const target = field === 'fillText' ? fillInputRef.current : shortInputRef.current;
    target?.focus();
  };

  /** Commits (or discards, when untouched) the open inline editor. Returns null if invalid. */
  const settleEditor = (): DraftRow[] | null => {
    if (!editor) return rows;
    if (isEditorBlankNew(editor) || (!editor.isNew && !isEditorChanged(editor))) {
      setEditor(null);
      return rows;
    }
    const checked = validateProductQuickPresetDraft(editor);
    if (!checked.ok) {
      setEditor({ ...editor, showErrors: true });
      focusField(checked.field);
      return null;
    }
    if (editor.isNew && rows.length >= PRODUCT_QUICK_PRESET_MAX_COUNT) {
      setSaveError(t('pqpMaxCountError', { max: PRODUCT_QUICK_PRESET_MAX_COUNT }));
      return null;
    }
    const next = applyEditorToRows(rows, editor, {
      shortLabel: checked.shortLabel,
      fillText: checked.fillText,
      applyMode: checked.applyMode,
    });
    setRows(next);
    setEditor(null);
    setAnnouncement(editor.isNew
      ? t('pqpAddedToast', { label: checked.shortLabel })
      : t('pqpUpdatedToast', { label: checked.shortLabel }));
    return next;
  };

  const startEdit = (row: DraftRow) => {
    if (saving || editor?.key === row._key) return;
    if (!settleEditor()) return;
    const fields: PresetFields = { shortLabel: row.shortLabel, fillText: row.fillText, applyMode: row.applyMode };
    setEditor({ key: row._key, isNew: false, ...fields, origin: fields, showErrors: false });
    setSaveError(null);
  };

  const startCreate = () => {
    if (saving || creating) return;
    const settled = settleEditor();
    if (!settled) return;
    if (settled.length >= PRODUCT_QUICK_PRESET_MAX_COUNT) return;
    const fields: PresetFields = { shortLabel: '', fillText: '', applyMode: 'overwrite' };
    setEditor({ key: nextRowKey(), isNew: true, ...fields, origin: fields, showErrors: false });
    setSaveError(null);
  };

  const patchEditor = (patch: Partial<PresetFields>) => {
    setEditor(current => (current ? { ...current, ...patch } : current));
    setSaveError(null);
  };

  const cancelEditor = () => setEditor(null);

  const deleteRow = (row: DraftRow) => {
    if (saving) return;
    setRows(current => current.filter(item => item._key !== row._key));
    if (editor?.key === row._key) setEditor(null);
    setAnnouncement(t('pqpDeletedToast', { label: row.shortLabel }));
  };

  const moveRow = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (saving || target < 0 || target >= rows.length) return;
    const moved = rows[index];
    setRows(reorderPresetList(rows, index, target));
    if (moved) setAnnouncement(t('pqpMovedToast', { label: moved.shortLabel, pos: target + 1 }));
  };

  const restoreDefaults = () => {
    if (saving) return;
    setEditor(null);
    setRows(DEFAULT_PRODUCT_QUICK_PRESETS.map(preset => ({
      _key: nextRowKey(),
      shortLabel: preset.shortLabel,
      fillText: preset.fillText,
      applyMode: preset.applyMode,
    })));
    setAnnouncement(t('pqpRestoredDefaultToast'));
  };

  const discardChanges = () => {
    if (saving) return;
    resetFrom(base);
    setAnnouncement(t('pqpRevertedChangesToast'));
  };

  const loadLatest = () => {
    if (saving) return;
    resetFrom(latest);
    setReloaded(null);
    setAnnouncement(t('pqpLoadedLatestToast'));
  };

  const handleReload = async () => {
    if (!onReload || reloading) return;
    setReloading(true);
    setSaveError(null);
    try {
      const snapshot = await onReload();
      if (snapshot) {
        setReloaded({ presets: snapshot.presets, revision: snapshot.revision });
        setConflict(false);
      } else {
        setSaveError(t('pqpRefreshFailedError'));
      }
    } catch (error) {
      setSaveError(error instanceof Error && error.message ? error.message : t('pqpRefreshFailedError'));
    } finally {
      setReloading(false);
    }
  };

  // Drag & drop -----------------------------------------------------------
  const handleDragStart = (event: DragEvent<HTMLLIElement>, row: DraftRow) => {
    if (saving || editor?.key === row._key) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', row.shortLabel);
    setDragKey(row._key);
  };

  const handleDragOver = (event: DragEvent<HTMLLIElement>, row: DraftRow) => {
    if (!dragKey) return;
    if (dragKey === row._key) {
      if (dropTarget) setDropTarget(null);
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const rect = event.currentTarget.getBoundingClientRect();
    const position: DropTarget['position'] = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    if (dropTarget?.key !== row._key || dropTarget.position !== position) {
      setDropTarget({ key: row._key, position });
    }
  };

  const handleDrop = (event: DragEvent<HTMLLIElement>, row: DraftRow) => {
    if (!dragKey) return;
    event.preventDefault();
    const from = rows.findIndex(item => item._key === dragKey);
    const over = rows.findIndex(item => item._key === row._key);
    const position = dropTarget?.key === row._key ? dropTarget.position : 'after';
    setDragKey(null);
    setDropTarget(null);
    if (from < 0 || over < 0 || from === over) return;
    let to = position === 'before' ? over : over + 1;
    if (from < to) to -= 1;
    if (to === from) return;
    const moved = rows[from];
    setRows(reorderPresetList(rows, from, to));
    if (moved) setAnnouncement(t('pqpMovedToast', { label: moved.shortLabel, pos: to + 1 }));
  };

  const handleDragEnd = () => {
    setDragKey(null);
    setDropTarget(null);
  };

  // Save --------------------------------------------------------------------
  const handleSave = async () => {
    if (saving) return;
    setSaveError(null);
    const settled = settleEditor();
    if (!settled) {
      setSaveError(t('pqpDraftInvalidSaveError'));
      return;
    }
    if (settled.length > PRODUCT_QUICK_PRESET_MAX_COUNT) {
      setSaveError(t('pqpMaxCountError', { max: PRODUCT_QUICK_PRESET_MAX_COUNT }));
      return;
    }
    const drafts: ProductQuickPresetDraft[] = [];
    for (const [index, row] of settled.entries()) {
      const checked = validateProductQuickPresetDraft(row);
      if (!checked.ok) {
        setSaveError(t('pqpRowErrorPrefix', { index: index + 1, label: row.shortLabel, error: checked.error }));
        return;
      }
      const fields = { shortLabel: checked.shortLabel, fillText: checked.fillText, applyMode: checked.applyMode };
      drafts.push(row.id ? { id: row.id, ...fields } : fields);
    }
    if (!drift && signatureOf(drafts) === initialSignature) {
      onOpenChange(false);
      return;
    }
    if (drift && signatureOf(drafts) === signatureOf(latestPresets)) {
      onOpenChange(false);
      return;
    }
    const payloadKey = JSON.stringify(drafts);
    if (!opRef.current || opRef.current.key !== payloadKey) {
      opRef.current = { key: payloadKey, id: operationId() };
    }
    const opId = opRef.current.id;
    setSaving(true);
    try {
      await onSave(drafts, opId);
      opRef.current = null;
      setSaving(false);
      onOpenChange(false);
    } catch (error) {
      setSaving(false);
      if (error instanceof TeamProductQuickPresetConflictError) {
        setConflict(true);
      } else if (error instanceof TeamProductQuickPresetAccessError) {
        setSaveError(error.message);
      } else {
        setSaveError(error instanceof Error && error.message ? error.message : t('pqpSaveFailedError'));
      }
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && saving) return;
    onOpenChange(nextOpen);
  };

  const saveBlockedByConflict = conflict && Boolean(onReload);

  const renderEditor = (draft: EditorDraft) => (
    <PresetEditor
      draft={draft}
      idBase={`${idBase}-${draft.key}`}
      scene={scene}
      disabled={saving}
      sampleName={effectiveSampleName}
      onSampleChange={setSampleName}
      onPatch={patchEditor}
      onSubmit={() => {
        if (isEditorBlankNew(draft)) {
          setEditor({ ...draft, showErrors: true });
          shortInputRef.current?.focus();
          return;
        }
        settleEditor();
      }}
      onCancel={cancelEditor}
      shortInputRef={shortInputRef}
      fillInputRef={fillInputRef}
    />
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        size="lg"
        scrollable
        scene={scene}
        className="pq-preset-dialog"
        backdropClassName="pq-preset-dialog__backdrop"
        closeLabel={t('pqpCloseDialogAria')}
      >
        <DialogHeader className="pq-preset-dialog__header">
          <DialogTitle>{t('pqpDialogTitle')}</DialogTitle>
          <DialogDescription>
            {t('pqpDialogDesc')}
          </DialogDescription>
        </DialogHeader>

        <DialogScrollBody className="pq-preset-dialog__body">
          {conflict && (
            <div className="pq-banner" data-tone="danger" role="alert">
              <AlertTriangle size={16} aria-hidden="true" className="pq-banner__icon" />
              <div className="pq-banner__text">
                <strong>{t('pqpConflictTitle')}</strong>
                <span>
                  {onReload
                    ? t('pqpConflictWithRefresh')
                    : t('pqpConflictReopen')}
                </span>
              </div>
              {onReload && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  scene={scene}
                  loading={reloading}
                  disabled={reloading}
                  onClick={() => void handleReload()}
                >
                  <RefreshCw size={14} aria-hidden="true" />
                  {t('pqpRefreshLatestBtn')}
                </Button>
              )}
            </div>
          )}

          {drift && !conflict && (
            <div className="pq-banner" data-tone="warn" role="status">
              <AlertTriangle size={16} aria-hidden="true" className="pq-banner__icon" />
              <div className="pq-banner__text">
                <strong>{t('pqpNewVersionTitle')}</strong>
                <span>{t('pqpNewVersionDesc')}</span>
              </div>
              <Button type="button" variant="secondary" size="sm" scene={scene} onClick={loadLatest}>
                <RotateCcw size={14} aria-hidden="true" />
                {t('pqpLoadLatestBtn')}
              </Button>
            </div>
          )}

          {saveError && (
            <div className="pq-banner" data-tone="danger" role="alert">
              <AlertTriangle size={16} aria-hidden="true" className="pq-banner__icon" />
              <div className="pq-banner__text"><span>{saveError}</span></div>
            </div>
          )}

          {rows.length === 0 && !creating ? (
            <div className="pq-empty">
              <p className="pq-empty__title">{t('pqpEmptyTitle')}</p>
              <p className="pq-empty__hint">{t('pqpEmptyDesc')}</p>
              <div className="pq-empty__actions">
                <Button type="button" variant="secondary" size="sm" scene={scene} disabled={saving} onClick={restoreDefaults}>
                  <RotateCcw size={14} aria-hidden="true" />
                  {t('pqpRestoreDefaultBtn')}
                </Button>
                <Button type="button" variant="tonal" size="sm" scene={scene} disabled={saving} onClick={startCreate}>
                  <Plus size={14} aria-hidden="true" />
                  {t('pqpAddPresetTitle')}
                </Button>
              </div>
            </div>
          ) : (
            <ul className="pq-list" aria-label={t('pqpListAria')}>
              {rows.map((row, index) => {
                const editing = editor?.key === row._key;
                const dragging = dragKey === row._key;
                const dropPosition = dropTarget?.key === row._key ? dropTarget.position : undefined;
                return (
                  <li
                    key={row._key}
                    className="pq-row"
                    data-editing={editing || undefined}
                    data-dragging={dragging || undefined}
                    data-drop-position={dropPosition}
                    draggable={!saving && !editing}
                    onDragStart={event => handleDragStart(event, row)}
                    onDragOver={event => handleDragOver(event, row)}
                    onDrop={event => handleDrop(event, row)}
                    onDragEnd={handleDragEnd}
                  >
                    {editing && editor ? renderEditor(editor) : (
                      <div className="pq-row__main">
                        <span className="pq-row__grip" aria-hidden="true" title={t('pqpDragReorderTitle')}>
                          <GripVertical size={14} />
                        </span>
                        <span className="pq-row__index" aria-hidden="true">{index + 1}</span>
                        <span className="pq-row__pill">
                          <PresetPill shortLabel={row.shortLabel} applyMode={row.applyMode} />
                        </span>
                        <span className="pq-mode-badge" data-mode={row.applyMode}>
                          {modeLabels.short[row.applyMode]}
                        </span>
                        <span className="pq-row__fill" title={row.fillText}>
                          <VisibleText text={row.fillText} />
                        </span>
                        <span className="pq-row__actions">
                          <button
                            type="button"
                            className="pq-icon-btn"
                            aria-label={t('pqpMoveUpAria', { label: row.shortLabel })}
                            title={t('pqpMoveUpTitle')}
                            disabled={saving || index === 0}
                            onClick={() => moveRow(index, -1)}
                          >
                            <ArrowUp size={14} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="pq-icon-btn"
                            aria-label={t('pqpMoveDownAria', { label: row.shortLabel })}
                            title={t('pqpMoveDownTitle')}
                            disabled={saving || index === rows.length - 1}
                            onClick={() => moveRow(index, 1)}
                          >
                            <ArrowDown size={14} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="pq-icon-btn"
                            aria-label={t('pqpEditRowAria', { label: row.shortLabel })}
                            title={t('commonEdit')}
                            disabled={saving}
                            onClick={() => startEdit(row)}
                          >
                            <Pencil size={14} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="pq-icon-btn"
                            data-tone="danger"
                            aria-label={t('pqpDeleteRowAria', { label: row.shortLabel })}
                            title={t('commonDelete')}
                            disabled={saving}
                            onClick={() => deleteRow(row)}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        </span>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {creating && editor && <div className="pq-create-card">{renderEditor(editor)}</div>}

          {(rows.length > 0 || creating) && (
            <div className="pq-list-footer">
              <Button
                type="button"
                variant="tonal"
                size="sm"
                scene={scene}
                disabled={saving || creating || atLimit}
                onClick={startCreate}
              >
                <Plus size={14} aria-hidden="true" />
                {t('pqpAddPresetTitle')}
              </Button>
              <span className="pq-list-footer__count" data-limit={atLimit || undefined}>
                {atLimit
                  ? t('pqpCountAtLimit', { max: PRODUCT_QUICK_PRESET_MAX_COUNT })
                  : t('pqpCountMeter', { count: rows.length, max: PRODUCT_QUICK_PRESET_MAX_COUNT })}
              </span>
            </div>
          )}

          <div className="pq-sr-only" aria-live="polite">{announcement}</div>
        </DialogScrollBody>

        <DialogStickyFooter className="pq-preset-dialog__footer">
          <span className="pq-preset-dialog__status" data-dirty={hasChanges || undefined}>
            {hasChanges ? t('pqpDirtyState') : t('pqpCleanState')}
          </span>
          {isDirty && (
            <Button type="button" variant="ghost" size="sm" scene={scene} disabled={saving} onClick={discardChanges}>
              <RotateCcw size={14} aria-hidden="true" />
              {t('pqpRevertBtn')}
            </Button>
          )}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            scene={scene}
            disabled={saving}
            onClick={() => onOpenChange(false)}
          >
            {t('commonCancel')}
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            scene={scene}
            loading={saving}
            disabled={saving || !hasChanges || saveBlockedByConflict}
            onClick={() => void handleSave()}
          >
            {t('pqpSaveChangesBtn')}
          </Button>
        </DialogStickyFooter>
      </DialogContent>
    </Dialog>
  );
}

export default ProductQuickPresetDialog;
