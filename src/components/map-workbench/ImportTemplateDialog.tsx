import { useEffect, useId, useRef, useState, type ComponentProps } from 'react';
import { FileArchive, FileBraces, ImageOff, Image as ImageIcon, PencilRuler, Save, X } from 'lucide-react';
import type { InspectedTemplateImport, TemplateImage } from '../../lib/map-template-package.ts';
import TemplateVenuePicker, { type TemplateLocation } from '../TemplateVenuePicker.tsx';
import { MapGeometryPreview } from '../MapGeometryPreview.tsx';
import { useMapsMessages } from '../../i18n/maps.ts';
import './map-matrix-upgrade.css';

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

const formatBadgeKeys: Record<InspectedTemplateImport['sourceFormat'], 'importFmtZip' | 'importFmtV1Json' | 'importFmtPlainJson'> = {
  zip: 'importFmtZip',
  'v1-json': 'importFmtV1Json',
  'plain-json': 'importFmtPlainJson',
};

/**
 * Unified import & assignment step shown after a template file is inspected: preview, rename,
 * pick the owning venue/hall (or keep it unassigned), then save directly or continue in the editor.
 */
export default function ImportTemplateDialog({
  inspected, defaultLocation, pickerProps, busy, canSaveDirect, activityEditorLabel, error, onSaveDirect, onOpenEditor, onClose,
}: Props) {
  const { t } = useMapsMessages();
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
  const saveLabel = target === 'assign' ? t('importSaveToHall') : t('importSaveToUnassigned');

  return <dialog ref={ref} className="map-workspace-dialog map-import-dialog" aria-labelledby={titleId} aria-busy={busy}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header>
      <div className="map-import-heading">
        <h2 id={titleId}>{t('importTitle')}</h2>
        <p className="map-import-source">
          <span className="map-import-format map-import-badge" data-format={inspected.sourceFormat}>
            <FormatIcon size={13} aria-hidden="true" />{t(formatBadgeKeys[inspected.sourceFormat])}
          </span>
          <span className="map-import-file" title={inspected.fileName}>{inspected.fileName}</span>
        </p>
      </div>
      <button type="button" className="map-import-close" aria-label={t('importCloseAria')} title={t('importCloseAria')} disabled={busy} onClick={onClose}>
        <X size={18} aria-hidden="true" />
      </button>
    </header>

    <section className="map-import-card map-import-overview" aria-label={t('importInfoAria')}>
      <div className="map-import-preview"><MapGeometryPreview file={inspected.template} /></div>
      <div className="map-import-meta">
        <label className="map-workspace-name-field" htmlFor={nameId}>{t('importTemplateName')}
          <input id={nameId} maxLength={200} value={name} disabled={busy} required
            onChange={event => setName(event.currentTarget.value)} />
        </label>
        <dl className="map-import-facts">
          <div><dt>{t('importBoothsTerm')}</dt><dd>{t('importBoothsSummary', { cells: inspected.cellCount, booths: inspected.boothCount })}</dd></div>
          <div><dt>{t('importBgTerm')}</dt><dd>
            {image
              ? <><ImageIcon size={13} aria-hidden="true" />{t('importBgIncluded', { width: image.width, height: image.height })}</>
              : <><ImageOff size={13} aria-hidden="true" />{t('importBgMissing')}</>}
          </dd></div>
        </dl>
        {image && <label className="map-import-check">
          <input type="checkbox" checked={withImage} disabled={busy} onChange={event => setWithImage(event.currentTarget.checked)} />
          {t('importIncludeBg')}
        </label>}
      </div>
    </section>

    {(!activityEditorLabel || canSaveDirect) && <fieldset className="map-import-location" disabled={busy}>
      <legend>{activityEditorLabel ? t('importLocationLegendActivity') : t('importLocationLegendTeam')}</legend>
      <div className="map-import-segment" role="radiogroup" aria-label={t('importTargetAria')}>
        <button type="button" role="radio" aria-checked={target === 'assign'} onClick={() => setTarget('assign')}>{t('importTargetAssign')}</button>
        <button type="button" role="radio" aria-checked={target === 'unassigned'} onClick={() => setTarget('unassigned')}>{t('importTargetUnassigned')}</button>
      </div>
      {target === 'assign'
        ? <TemplateVenuePicker {...pickerProps} value={location} onChange={setLocation} disabled={busy} />
        : <p className="map-import-hint">{t('importUnassignedHint')}</p>}
      {needsLocation && <p className="map-import-hint" role="status">{t('importNeedsLocationHint')}</p>}
    </fieldset>}

    {activityEditorLabel && <p className="map-import-hint">{t('importActivityDraftHint', { label: activityEditorLabel })}</p>}
    {error && <p className="environment-error" role="alert">{error}</p>}

    <div className="map-workspace-apply-actions map-import-actions">
      <button type="button" className="secondary" disabled={busy || !trimmedName}
        onClick={openEditor}>
        <PencilRuler size={16} aria-hidden="true" />{activityEditorLabel ? t('importLoadActivityDraft') : t('importOpenEditor')}
      </button>
      <button type="button" className="primary" disabled={busy || !canSaveDirect || !trimmedName || needsLocation}
        onClick={() => void saveDirect().catch(() => {})}>
        <Save size={16} aria-hidden="true" />{busy ? t('dlgSaving') : saveLabel}
      </button>
    </div>
  </dialog>;
}
