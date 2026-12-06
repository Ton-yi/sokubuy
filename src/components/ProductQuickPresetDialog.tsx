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
  PRODUCT_QUICK_PRESET_MODE_HINTS,
  PRODUCT_QUICK_PRESET_MODE_LABELS,
  PRODUCT_QUICK_PRESET_MODE_SHORT_LABELS,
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

const DEFAULT_SAMPLE_NAME = '新刊套装';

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
  return (
    <span className="pq-space-cue" role="img" aria-label={`${count} 个空格`} title="空格">
      {'␣'.repeat(count)}
    </span>
  );
}

/** Renders text with leading / trailing whitespace made visible. */
function VisibleText({ text, emptyLabel = '（空）' }: { text: string; emptyLabel?: string }) {
  if (!text) return <span className="pq-text-empty">{emptyLabel}</span>;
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
  const shortCheck = validateProductQuickPresetShortLabel(draft.shortLabel);
  const fillCheck = validateProductQuickPresetFillText(draft.fillText, draft.applyMode);
  const shortError = !shortCheck.ok && (draft.showErrors || draft.shortLabel.length > 0) ? shortCheck.error : null;
  const fillError = !fillCheck.ok && (draft.showErrors || draft.fillText.length > 0) ? fillCheck.error : null;
  const fillLength = [...draft.fillText].length;
  const shortBadge = shortCheck.ok && shortCheck.isSingleEmoji
    ? '单 Emoji ✓'
    : `${shortCheck.bytes}/${PRODUCT_QUICK_PRESET_MAX_SHORT_BYTES} 字节`;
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
          {draft.isNew ? '新增词条' : '编辑词条'}
        </span>
        <span className="pq-editor__pill-preview" aria-hidden="true">
          <PresetPill
            shortLabel={pillLabel || '标签'}
            applyMode={draft.applyMode}
            placeholder={!pillLabel}
          />
        </span>
      </div>

      <div className="pq-editor__grid">
        <div className="pq-field" data-invalid={shortError ? '' : undefined}>
          <div className="pq-field__label-row">
            <label className="pq-field__label" htmlFor={ids.short}>按钮短标签</label>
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
            placeholder="如 新作、特典、🎁"
            disabled={disabled}
            aria-invalid={shortError ? true : undefined}
            aria-describedby={ids.shortHelp}
            onChange={event => onPatch({ shortLabel: event.target.value })}
          />
          <p className="pq-field__help" id={ids.shortHelp} data-error={shortError ? '' : undefined}>
            {shortError ?? '限 6 字节：最多 2 个汉字、6 个半角字符或 1 个 Emoji。'}
          </p>
        </div>

        <div className="pq-field" data-invalid={fillError ? '' : undefined}>
          <div className="pq-field__label-row">
            <label className="pq-field__label" htmlFor={ids.fill}>填入文本</label>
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
            placeholder={isAffixMode ? (draft.applyMode === 'prefix' ? '如「新刊 」' : '如「 特典付」') : '如 新作'}
            disabled={disabled}
            aria-invalid={fillError ? true : undefined}
            aria-describedby={ids.fillHelp}
            onChange={event => onPatch({ fillText: event.target.value })}
          />
          <p className="pq-field__help" id={ids.fillHelp} data-error={fillError ? '' : undefined}>
            {fillError ?? (
              isAffixMode
                ? hasEdgeSpace
                  ? <>已保留首尾空格：<span className="pq-inline-sample"><VisibleText text={fillCheck.ok ? fillCheck.value : ''} /></span></>
                  : '前缀／后缀可保留首尾空格，如「新刊 」或「 特典付」。'
                : '覆写模式会自动去除首尾空格。'
            )}
          </p>
        </div>
      </div>

      <div className="pq-field">
        <span className="pq-field__label" id={ids.mode}>点击行为</span>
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
              {PRODUCT_QUICK_PRESET_MODE_LABELS[mode]}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        <p className="pq-field__help" id={ids.modeHint}>
          {PRODUCT_QUICK_PRESET_MODE_HINTS[draft.applyMode]}
        </p>
      </div>

      <div className="pq-preset-preview">
        <div className="pq-preset-preview__head">
          <span className="pq-preset-preview__title">即时行为预览</span>
          <label className="pq-preset-preview__sample" htmlFor={ids.sample}>
            <span>示例商品名</span>
            <input
              id={ids.sample}
              className="pq-input pq-input--sample"
              type="text"
              value={sampleName}
              autoComplete="off"
              spellCheck={false}
              placeholder="留空即从空白开始"
              disabled={disabled}
              onChange={event => onSampleChange(event.target.value)}
            />
          </label>
        </div>
        {preview ? (
          <ol className="pq-preview-steps" aria-label="点击效果预览">
            <li className="pq-preview-step">
              <span className="pq-preview-step__label">当前</span>
              <span className="pq-preview-step__value"><VisibleText text={preview.before} /></span>
            </li>
            <li className="pq-preview-step__arrow" aria-hidden="true"><ChevronRight size={14} /></li>
            <li className="pq-preview-step" data-emphasis="">
              <span className="pq-preview-step__label">点击 1 次</span>
              <span className="pq-preview-step__value"><VisibleText text={preview.after} /></span>
            </li>
            <li className="pq-preview-step__arrow" aria-hidden="true"><ChevronRight size={14} /></li>
            <li className="pq-preview-step">
              <span className="pq-preview-step__label">再点撤销</span>
              <span className="pq-preview-step__value"><VisibleText text={preview.toggledBack} /></span>
            </li>
          </ol>
        ) : (
          <p className="pq-preset-preview__placeholder">填写有效的填入文本后显示点击效果。</p>
        )}
      </div>

      <div className="pq-editor__actions">
        <Button type="button" variant="ghost" size="sm" scene={scene} disabled={disabled} onClick={onCancel}>
          <X size={14} aria-hidden="true" />
          取消
        </Button>
        <Button type="button" variant="primary" size="sm" scene={scene} disabled={disabled} onClick={onSubmit}>
          <Check size={14} aria-hidden="true" />
          {draft.isNew ? '添加' : '确定'}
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
  const [base, setBase] = useState<PresetSource>(() => ({ presets, revision }));
  const [rows, setRows] = useState<DraftRow[]>(() => rowsFromPresets(presets));
  const [editor, setEditor] = useState<EditorDraft | null>(null);
  const [sampleName, setSampleName] = useState(DEFAULT_SAMPLE_NAME);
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
      setSaveError(`最多可设置 ${PRODUCT_QUICK_PRESET_MAX_COUNT} 条快捷词条。`);
      return null;
    }
    const next = applyEditorToRows(rows, editor, {
      shortLabel: checked.shortLabel,
      fillText: checked.fillText,
      applyMode: checked.applyMode,
    });
    setRows(next);
    setEditor(null);
    setAnnouncement(editor.isNew ? `已添加「${checked.shortLabel}」` : `已更新「${checked.shortLabel}」`);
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
    setAnnouncement(`已删除「${row.shortLabel}」，保存后生效`);
  };

  const moveRow = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (saving || target < 0 || target >= rows.length) return;
    const moved = rows[index];
    setRows(reorderPresetList(rows, index, target));
    if (moved) setAnnouncement(`「${moved.shortLabel}」已移至第 ${target + 1} 位`);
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
    setAnnouncement('已恢复默认词条「新作」，保存后生效');
  };

  const discardChanges = () => {
    if (saving) return;
    resetFrom(base);
    setAnnouncement('已撤销本次修改');
  };

  const loadLatest = () => {
    if (saving) return;
    resetFrom(latest);
    setReloaded(null);
    setAnnouncement('已载入最新词条');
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
        setSaveError('暂时无法刷新最新词条，请稍后重试。');
      }
    } catch (error) {
      setSaveError(error instanceof Error && error.message ? error.message : '暂时无法刷新最新词条，请稍后重试。');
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
    if (moved) setAnnouncement(`「${moved.shortLabel}」已移至第 ${to + 1} 位`);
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
      setSaveError('正在编辑的词条尚未通过校验，请修正或取消编辑后再保存。');
      return;
    }
    if (settled.length > PRODUCT_QUICK_PRESET_MAX_COUNT) {
      setSaveError(`最多可设置 ${PRODUCT_QUICK_PRESET_MAX_COUNT} 条快捷词条。`);
      return;
    }
    const drafts: ProductQuickPresetDraft[] = [];
    for (const [index, row] of settled.entries()) {
      const checked = validateProductQuickPresetDraft(row);
      if (!checked.ok) {
        setSaveError(`第 ${index + 1} 条「${row.shortLabel}」：${checked.error}`);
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
        setSaveError(error instanceof Error && error.message ? error.message : '保存失败，请稍后重试。');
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
      sampleName={sampleName}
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
        closeLabel="关闭快捷词条管理"
      >
        <DialogHeader className="pq-preset-dialog__header">
          <DialogTitle>管理快捷词条</DialogTitle>
          <DialogDescription>
            团队共享的商品名快捷按钮，录单与现场追加时点击即可填入。修改保存后对全团队生效。
          </DialogDescription>
        </DialogHeader>

        <DialogScrollBody className="pq-preset-dialog__body">
          {conflict && (
            <div className="pq-banner" data-tone="danger" role="alert">
              <AlertTriangle size={16} aria-hidden="true" className="pq-banner__icon" />
              <div className="pq-banner__text">
                <strong>快捷词条已被其他管理员更新</strong>
                <span>
                  {onReload
                    ? '刷新后可选择载入最新版，或保留当前修改再保存（将覆盖对方的更新）。'
                    : '请关闭后重新打开以获取最新词条。'}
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
                  刷新最新词条
                </Button>
              )}
            </div>
          )}

          {drift && !conflict && (
            <div className="pq-banner" data-tone="warn" role="status">
              <AlertTriangle size={16} aria-hidden="true" className="pq-banner__icon" />
              <div className="pq-banner__text">
                <strong>团队词条已有新版本</strong>
                <span>当前修改基于旧版本。可载入最新版（放弃本次修改），或继续编辑后保存覆盖。</span>
              </div>
              <Button type="button" variant="secondary" size="sm" scene={scene} onClick={loadLatest}>
                <RotateCcw size={14} aria-hidden="true" />
                载入最新版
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
              <p className="pq-empty__title">当前无快捷词条，录单时将隐藏快捷按钮列</p>
              <p className="pq-empty__hint">管理者仍可通过录单处的「快捷词条」入口重新添加。</p>
              <div className="pq-empty__actions">
                <Button type="button" variant="secondary" size="sm" scene={scene} disabled={saving} onClick={restoreDefaults}>
                  <RotateCcw size={14} aria-hidden="true" />
                  恢复默认「新作」
                </Button>
                <Button type="button" variant="tonal" size="sm" scene={scene} disabled={saving} onClick={startCreate}>
                  <Plus size={14} aria-hidden="true" />
                  新增词条
                </Button>
              </div>
            </div>
          ) : (
            <ul className="pq-list" aria-label="快捷词条列表（可拖动或用上下按钮排序）">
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
                        <span className="pq-row__grip" aria-hidden="true" title="拖动排序">
                          <GripVertical size={14} />
                        </span>
                        <span className="pq-row__index" aria-hidden="true">{index + 1}</span>
                        <span className="pq-row__pill">
                          <PresetPill shortLabel={row.shortLabel} applyMode={row.applyMode} />
                        </span>
                        <span className="pq-mode-badge" data-mode={row.applyMode}>
                          {PRODUCT_QUICK_PRESET_MODE_SHORT_LABELS[row.applyMode]}
                        </span>
                        <span className="pq-row__fill" title={row.fillText}>
                          <VisibleText text={row.fillText} />
                        </span>
                        <span className="pq-row__actions">
                          <button
                            type="button"
                            className="pq-icon-btn"
                            aria-label={`上移「${row.shortLabel}」`}
                            title="上移"
                            disabled={saving || index === 0}
                            onClick={() => moveRow(index, -1)}
                          >
                            <ArrowUp size={14} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="pq-icon-btn"
                            aria-label={`下移「${row.shortLabel}」`}
                            title="下移"
                            disabled={saving || index === rows.length - 1}
                            onClick={() => moveRow(index, 1)}
                          >
                            <ArrowDown size={14} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="pq-icon-btn"
                            aria-label={`编辑「${row.shortLabel}」`}
                            title="编辑"
                            disabled={saving}
                            onClick={() => startEdit(row)}
                          >
                            <Pencil size={14} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="pq-icon-btn"
                            data-tone="danger"
                            aria-label={`删除「${row.shortLabel}」`}
                            title="删除"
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
                新增词条
              </Button>
              <span className="pq-list-footer__count" data-limit={atLimit || undefined}>
                {atLimit
                  ? `已达上限 ${PRODUCT_QUICK_PRESET_MAX_COUNT} 条`
                  : `${rows.length}/${PRODUCT_QUICK_PRESET_MAX_COUNT} 条`}
              </span>
            </div>
          )}

          <div className="pq-sr-only" aria-live="polite">{announcement}</div>
        </DialogScrollBody>

        <DialogStickyFooter className="pq-preset-dialog__footer">
          <span className="pq-preset-dialog__status" data-dirty={hasChanges || undefined}>
            {hasChanges ? '有未保存的修改' : '尚无修改'}
          </span>
          {isDirty && (
            <Button type="button" variant="ghost" size="sm" scene={scene} disabled={saving} onClick={discardChanges}>
              <RotateCcw size={14} aria-hidden="true" />
              撤销修改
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
            取消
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
            保存修改
          </Button>
        </DialogStickyFooter>
      </DialogContent>
    </Dialog>
  );
}

export default ProductQuickPresetDialog;
