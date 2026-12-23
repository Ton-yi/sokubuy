import { useEffect, useState } from 'react';
import { AlertTriangle, Check, FileArchive, Upload } from 'lucide-react';
import { useMapsMessages } from '../../i18n/maps.ts';
import type { ParsedTemplatePackageSummary } from '../../lib/event-studio-preview.ts';
import { validateDroppedTemplateFile } from '../../lib/map-matrix-view.ts';
import { useEventStudioCopy } from '../activity-studio/event-studio-widgets-i18n.ts';
import './map-matrix-upgrade.css';

type Props = {
  phase?: 'idle' | 'over' | 'parsing' | 'done' | 'rejected';
  disabled?: boolean;
  fileName?: string;
  compact?: boolean;
  /** Halls and booth counts found in the file; shown while `phase` is `done`. */
  parsedSummary?: ParsedTemplatePackageSummary | null;
  onSelectFile: (file: File) => void;
};

export default function MapTemplateDropZone({ phase, disabled, fileName, compact, parsedSummary, onSelectFile }: Props) {
  const { t } = useMapsMessages();
  const { c } = useEventStudioCopy();
  const [over, setOver] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [prevPhase, setPrevPhase] = useState(phase);
  if (phase !== prevPhase) {
    setPrevPhase(phase);
    if (rejected) setRejected(false);
  }
  const localPhase = over ? 'over' : rejected ? 'rejected' : undefined;
  // A finished zone still takes another file, so its own drag and reject feedback stays visible.
  const effectivePhase = phase === 'done' ? localPhase ?? 'done' : phase ?? localPhase ?? 'idle';
  const parsing = effectivePhase === 'parsing';
  const done = effectivePhase === 'done';
  const blocked = disabled || parsing;
  useEffect(() => {
    if (blocked && over) setOver(false);
  }, [blocked, over]);
  const invalid = effectivePhase === 'rejected';
  const summary = done && parsedSummary ? parsedSummary : null;
  const doneName = summary?.fileName || fileName;
  const Icon = invalid ? AlertTriangle : parsing ? FileArchive : done ? Check : Upload;
  const title = parsing ? t('dropTemplateParsing') : invalid ? t('dropTemplateRejected')
    : done ? (doneName ? c('dropDoneNamed', { name: doneName }) : c('dropDone'))
      : effectivePhase === 'over' ? t('dropTemplateOver') : t('dropTemplateTitle');
  const detail = parsing ? fileName || t('dropTemplateInspect')
    : invalid ? t('dropTemplateRetry')
      : summary ? c('dropTotals', { halls: summary.hallCount, booths: summary.totalBooths })
        : done ? c('dropReplace') : t('dropTemplateFormats');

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
      <span>{detail}</span>
    </label>
    <span className="esu-sr" role="status">{effectivePhase === 'idle' || effectivePhase === 'over' ? '' : `${title} · ${detail}`}</span>
    {summary && summary.halls.length > 0 && <ul className="map-drop-summary" aria-label={c('dropHalls')}>
      {summary.halls.map((hall, index) => <li key={`${index}-${hall.name}`}>
        <strong lang="ja">{hall.name}</strong>
        <span>{c('dropBooths', { n: hall.boothCount })}</span>
        <span className="map-drop-half" data-found={hall.halfBoothCount > 0 || undefined}>
          {hall.halfBoothCount > 0 ? c('dropHalf', { n: hall.halfBoothCount }) : c('dropNoHalf')}
        </span>
      </li>)}
    </ul>}
  </div>;
}
