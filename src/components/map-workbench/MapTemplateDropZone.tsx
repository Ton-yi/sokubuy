import { useState } from 'react';
import { AlertTriangle, FileArchive, Upload } from 'lucide-react';
import { useMapsMessages } from '../../i18n/maps.ts';
import { validateDroppedTemplateFile } from '../../lib/map-matrix-view.ts';
import './map-matrix-upgrade.css';

type Props = {
  phase?: 'idle' | 'over' | 'parsing' | 'rejected';
  disabled?: boolean;
  fileName?: string;
  compact?: boolean;
  onSelectFile: (file: File) => void;
};

export default function MapTemplateDropZone({ phase, disabled, fileName, compact, onSelectFile }: Props) {
  const { t } = useMapsMessages();
  const [over, setOver] = useState(false);
  const [rejected, setRejected] = useState(false);
  const effectivePhase = phase ?? (over ? 'over' : rejected ? 'rejected' : 'idle');
  const parsing = effectivePhase === 'parsing';
  const blocked = disabled || parsing;
  const invalid = effectivePhase === 'rejected';
  const Icon = invalid ? AlertTriangle : parsing ? FileArchive : Upload;
  const title = parsing ? t('dropTemplateParsing') : invalid ? t('dropTemplateRejected')
    : effectivePhase === 'over' ? t('dropTemplateOver') : t('dropTemplateTitle');
  const detail = parsing ? fileName || t('dropTemplateInspect')
    : invalid ? t('dropTemplateRetry') : t('dropTemplateFormats');

  function select(file?: File) {
    setOver(false);
    if (blocked || !file) return;
    const { valid } = validateDroppedTemplateFile(file);
    setRejected(!valid);
    if (valid) onSelectFile(file);
  }

  return <div className="map-drop-zone" data-phase={effectivePhase} data-compact={compact || undefined}
    aria-busy={effectivePhase === 'parsing' || undefined} aria-disabled={blocked || undefined}
    onDragOver={event => {
      event.preventDefault();
      if (!blocked) setOver(true);
    }}
    onDragLeave={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
    }}
    onDrop={event => {
      event.preventDefault();
      select(event.dataTransfer.files[0]);
    }}>
    <span className="map-drop-zone-wave" aria-hidden="true" />
    <label className="map-drop-zone-hit">
      <input type="file" accept=".zip,.json,application/zip,application/json" disabled={blocked}
        aria-label={t('mgmtImportTitle')} onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          select(file);
        }} />
      <span className="map-drop-zone-icon"><Icon size={compact ? 18 : 24} aria-hidden="true" /></span>
      <strong>{title}</strong>
      <span role="status">{detail}</span>
    </label>
  </div>;
}
