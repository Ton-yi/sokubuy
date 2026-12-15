import { useEffect, useId, useRef, useState, type ComponentProps } from 'react';
import { FileArchive, FileBraces, ImageOff, Image as ImageIcon, PencilRuler, Save, X } from 'lucide-react';
import type { InspectedTemplateImport, TemplateImage } from '../../lib/map-template-package.ts';
import TemplateVenuePicker, { type TemplateLocation } from '../TemplateVenuePicker.tsx';
import { MapGeometryPreview } from '../MapGeometryPreview.tsx';

export type ImportedTemplatePayload = { template: InspectedTemplateImport['template']; image?: TemplateImage };
export type ImportTemplatePickerProps = Omit<ComponentProps<typeof TemplateVenuePicker>, 'value' | 'onChange' | 'disabled'>;

type Props = {
  inspected: InspectedTemplateImport;
  defaultLocation: TemplateLocation | null;
  pickerProps: ImportTemplatePickerProps;
  busy: boolean;
  /** Team-library write permission; without it only "open in editor" stays available. */
  canSaveDirect: boolean;
  activityEditorLabel?: string;
  error?: string;
  onSaveDirect: (imported: ImportedTemplatePayload, location: TemplateLocation | null, name: string, attemptKey: string) => void | Promise<unknown>;
  onOpenEditor: (imported: ImportedTemplatePayload, location: TemplateLocation | null, name: string) => void;
  onClose: () => void;
};

const formatBadges: Record<InspectedTemplateImport['sourceFormat'], string> = {
  zip: 'ZIP 模板包',
  'v1-json': 'v1 模板包',
  'plain-json': '模板 JSON',
};

/**
 * Unified import & assignment step shown after a template file is inspected: preview, rename,
 * pick the owning venue/hall (or keep it unassigned), then save directly or continue in the editor.
 */
export default function ImportTemplateDialog({
  inspected, defaultLocation, pickerProps, busy, canSaveDirect, activityEditorLabel, error, onSaveDirect, onOpenEditor, onClose,
}: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const nameId = useId();
  const [name, setName] = useState(inspected.template.name);
  const [withImage, setWithImage] = useState(true);
  const hasDirectory = Boolean(pickerProps.halls?.length);
  const [target, setTarget] = useState<'assign' | 'unassigned'>(defaultLocation || hasDirectory ? 'assign' : 'unassigned');
  const [location, setLocation] = useState<TemplateLocation | null>(defaultLocation);
  // Synchronous double-submit guard plus one idempotency key per dialog mount, so retries reuse the same save.
  const submittingRef = useRef(false);
  const attemptKeyRef = useRef(globalThis.crypto?.randomUUID?.() ?? `import:${Date.now()}:${Math.random().toString(36).slice(2)}`);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => { if (dialog?.open) dialog.close(); };
  }, []);

  const image = inspected.image;
  const effectiveLocation = target === 'assign' ? location : null;
  const trimmedName = name.trim();
  const needsLocation = target === 'assign' && !location;
  const payload = (): ImportedTemplatePayload => {
    const template = trimmedName && trimmedName !== inspected.template.name
      ? { ...inspected.template, name: trimmedName }
      : inspected.template;
    return image && withImage ? { template, image } : { template };
  };
  async function saveDirect() {
    if (busy || submittingRef.current) return;
    submittingRef.current = true;
    try {
      await onSaveDirect(payload(), effectiveLocation, trimmedName, attemptKeyRef.current);
    } finally {
      submittingRef.current = false;
    }
  }
  function openEditor() {
    if (busy || submittingRef.current) return;
    // The dialog unmounts once the editor opens, so the lock stays held unless the hand-off throws.
    submittingRef.current = true;
    try {
      onOpenEditor(payload(), effectiveLocation, trimmedName);
    } catch (cause) {
      submittingRef.current = false;
      throw cause;
    }
  }
  const FormatIcon = inspected.sourceFormat === 'zip' ? FileArchive : FileBraces;
  const saveLabel = target === 'assign' ? '直接保存到展厅模板库' : '直接保存到未分配模板';

  return <dialog ref={ref} className="map-workspace-dialog map-import-dialog" aria-labelledby={titleId} aria-busy={busy}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header>
      <div className="map-import-heading">
        <h2 id={titleId}>导入地图模板</h2>
        <p className="map-import-source">
          <span className="map-import-format" data-format={inspected.sourceFormat}>
            <FormatIcon size={13} aria-hidden="true" />{formatBadges[inspected.sourceFormat]}
          </span>
          <span className="map-import-file" title={inspected.fileName}>{inspected.fileName}</span>
        </p>
      </div>
      <button type="button" className="map-import-close" aria-label="关闭导入" title="关闭导入" disabled={busy} onClick={onClose}>
        <X size={18} aria-hidden="true" />
      </button>
    </header>

    <section className="map-import-card" aria-label="模板信息">
      <div className="map-import-preview"><MapGeometryPreview file={inspected.template} /></div>
      <div className="map-import-meta">
        <label className="map-workspace-name-field" htmlFor={nameId}>模板名称
          <input id={nameId} maxLength={200} value={name} disabled={busy} required
            onChange={event => setName(event.currentTarget.value)} />
        </label>
        <dl className="map-import-facts">
          <div><dt>摊位</dt><dd>{inspected.cellCount} 格 · {inspected.boothCount} 个摊位</dd></div>
          <div><dt>底图</dt><dd>
            {image
              ? <><ImageIcon size={13} aria-hidden="true" />含底图 {image.width} × {image.height}</>
              : <><ImageOff size={13} aria-hidden="true" />无底图（可在编辑器补充）</>}
          </dd></div>
        </dl>
        {image && <label className="map-import-check">
          <input type="checkbox" checked={withImage} disabled={busy} onChange={event => setWithImage(event.currentTarget.checked)} />
          一并导入底图
        </label>}
      </div>
    </section>

    {(!activityEditorLabel || canSaveDirect) && <fieldset className="map-import-location" disabled={busy}>
      <legend>{activityEditorLabel ? '直接保存至团队模板库的位置' : '归属会场与展厅'}</legend>
      <div className="map-import-segment" role="radiogroup" aria-label="归属方式">
        <button type="button" role="radio" aria-checked={target === 'assign'} onClick={() => setTarget('assign')}>分配到展厅</button>
        <button type="button" role="radio" aria-checked={target === 'unassigned'} onClick={() => setTarget('unassigned')}>暂不分配（存至未分配模板）</button>
      </div>
      {target === 'assign'
        ? <TemplateVenuePicker {...pickerProps} value={location} onChange={setLocation} disabled={busy} />
        : <p className="map-import-hint">模板将保存到「未分配模板」，之后可在模板卡片上分配到展厅。</p>}
      {needsLocation && <p className="map-import-hint" role="status">请选择会场与展厅，或改选「暂不分配」。</p>}
    </fieldset>}

    {activityEditorLabel && <p className="map-import-hint">文件将载入「{activityEditorLabel}」的活动草稿。打开编辑器后，请核对内容并保存。</p>}
    {error && <p className="environment-error" role="alert">{error}</p>}

    <div className="map-workspace-apply-actions map-import-actions">
      <button type="button" className="secondary" disabled={busy || !trimmedName}
        onClick={openEditor}>
        <PencilRuler size={16} aria-hidden="true" />{activityEditorLabel ? '载入当前活动草稿' : '导入并打开编辑器'}
      </button>
      <button type="button" className="primary" disabled={busy || !canSaveDirect || !trimmedName || needsLocation}
        onClick={() => void saveDirect().catch(() => {})}>
        <Save size={16} aria-hidden="true" />{busy ? '正在保存…' : saveLabel}
      </button>
    </div>
  </dialog>;
}
