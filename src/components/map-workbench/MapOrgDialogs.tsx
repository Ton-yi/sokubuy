import { useState, type ComponentProps, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { MapPin, RotateCcw, X } from 'lucide-react';
import { useMapsMessages } from '../../i18n/maps.ts';
import type { CloudMapDraft } from '../../lib/cloud-map-drafts.ts';
import { normalizeTemplateSeriesInput, resolveTemplateSeries } from '../../lib/map-template-series.ts';
import TemplateVenuePicker, { type TemplateLocation } from '../TemplateVenuePicker.tsx';
import { Dialog } from './MapManagementPrimitives.tsx';
import './map-template-org.css';

const SERIES_MAX_LENGTH = 60;
const MAX_SUGGESTIONS = 6;

type SeriesTemplate = Pick<CloudMapDraft, 'id' | 'file'>;
type VenuePickerProps = ComponentProps<typeof TemplateVenuePicker>;

export type SetSeriesDialogProps = {
  open: boolean;
  templates: readonly SeriesTemplate[];
  /** Current manual label shared by the templates; leave empty when there is none or the labels differ. */
  initialSeries?: string | null;
  blocked: boolean;
  error?: string;
  /** `null` removes the manual label, so the series is inferred from the template name again. */
  onSave: (series: string | null) => void;
  onClose: () => void;
};

/** Series labels inferred from the template names, latest edition first. */
function suggestSeries(templates: readonly SeriesTemplate[]): string[] {
  const orderByLabel = new Map<string, number>();
  for (const template of templates) {
    const { label, sortOrder } = resolveTemplateSeries(template.file.name);
    if (label) orderByLabel.set(label, sortOrder);
  }
  return [...orderByLabel].sort((left, right) => right[1] - left[1]).slice(0, MAX_SUGGESTIONS).map(([label]) => label);
}

function SeriesForm({ templates, initialSeries, blocked, error, onSave, onClose }: Omit<SetSeriesDialogProps, 'open'>) {
  const { t } = useMapsMessages();
  const [value, setValue] = useState(initialSeries ?? '');
  const suggestions = suggestSeries(templates);
  const normalized = normalizeTemplateSeriesInput(value).slice(0, SERIES_MAX_LENGTH).trim();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!blocked) onSave(normalized || null);
  }

  return (
    <form className="map-management-form map-org-dialog" onSubmit={submit}>
      <p className="map-org-dialog-desc">{t('orgSetSeriesDialogDesc')}</p>
      <label>{t('orgSetSeriesInputLabel')}
        {/* The attribute (not React's autoFocus) is what showModal() looks for when it places the initial focus. */}
        <input ref={node => { node?.setAttribute('autofocus', ''); }} type="text" maxLength={SERIES_MAX_LENGTH} autoComplete="off"
          value={value} disabled={blocked} placeholder={t('orgSetSeriesInputPlaceholder')} onChange={event => setValue(event.currentTarget.value)} />
      </label>
      {suggestions.length > 0 && (
        <div className="map-org-series-chips" role="group" aria-label={t('orgSetSeriesInputLabel')}>
          {suggestions.map(label => (
            <button key={label} type="button" className="map-org-series-chip" aria-pressed={normalized === label} disabled={blocked}
              onClick={() => setValue(label)}>{label}</button>
          ))}
        </div>
      )}
      {error && <p className="map-management-error" role="alert">{error}</p>}
      <div className="map-management-dialog-actions">
        <button type="button" className="map-management-button is-quiet map-org-clear" disabled={blocked} onClick={() => onSave(null)}>
          <RotateCcw size={14} aria-hidden="true" />{t('orgSetSeriesClearBtn')}
        </button>
        <button type="button" className="map-management-button" disabled={blocked} onClick={onClose}>{t('bgLibCancel')}</button>
        <button type="submit" className="map-management-button is-primary" disabled={blocked}>{t('orgSetSeriesSaveBtn')}</button>
      </div>
    </form>
  );
}

/** Sets or clears the manual series label of one or several templates. */
export function SetSeriesDialog({ open, templates, blocked, onClose, ...form }: SetSeriesDialogProps) {
  const { t } = useMapsMessages();
  if (!open) return null;
  const subtitle = templates.length === 1 ? templates[0].file.name : t('orgGroupCountBadge', { count: templates.length });
  return (
    <Dialog title={t('orgSetSeriesDialogTitle')} subtitle={subtitle} blocked={blocked} onClose={onClose}>
      <SeriesForm key={templates.map(template => template.id).join()} {...form} templates={templates} blocked={blocked} onClose={onClose} />
    </Dialog>
  );
}

export type BatchMoveHallDialogProps = Pick<VenuePickerProps, 'venues' | 'halls' | 'onCreateVenue' | 'onCreateHall'> & {
  open: boolean;
  scope: string;
  count: number;
  blocked: boolean;
  error?: string;
  onSubmit: (location: TemplateLocation) => void;
  onClose: () => void;
};

/** The picker brings its own create forms, so this body is a plain block instead of a form. */
function MoveHallBody({ scope, count, blocked, error, onSubmit, onClose, ...picker }: Omit<BatchMoveHallDialogProps, 'open'>) {
  const { t } = useMapsMessages();
  const [location, setLocation] = useState<TemplateLocation | null>(null);
  return (
    <div className="map-org-dialog">
      <p className="map-org-dialog-desc">{t('orgBatchMoveDialogDesc', { count })}</p>
      <TemplateVenuePicker scope={scope} {...picker} value={location} onChange={setLocation} disabled={blocked}
        allowLocalVenue={false} cloudCatalogue />
      {error && <p className="map-management-error" role="alert">{error}</p>}
      <div className="map-management-dialog-actions">
        <button type="button" className="map-management-button" disabled={blocked} onClick={onClose}>{t('bgLibCancel')}</button>
        <button type="button" className="map-management-button is-primary" disabled={blocked || !location || count === 0}
          onClick={() => { if (location) onSubmit(location); }}>
          <MapPin size={14} aria-hidden="true" />{t('orgBatchMoveSubmit')}
        </button>
      </div>
    </div>
  );
}

/** Moves the selected templates to one hall of the team catalogue. */
export function BatchMoveHallDialog({ open, ...body }: BatchMoveHallDialogProps) {
  const { t } = useMapsMessages();
  if (!open) return null;
  return (
    <Dialog title={t('orgBatchMoveDialogTitle')} blocked={body.blocked} onClose={body.onClose}>
      <MoveHallBody {...body} />
    </Dialog>
  );
}

export type OrgUndoToastProps = {
  message: string;
  onUndo: () => void;
  onDismiss: () => void;
};

/**
 * Floating status bar shown after an organize action; it stays until the caller removes it.
 * Render it outside `.map-management-main`: that element is a size container, which can re-anchor fixed children.
 */
export function OrgUndoToast({ message, onUndo, onDismiss }: OrgUndoToastProps) {
  const { t } = useMapsMessages();
  const toast = (
    <div className="map-org-toast" data-ui-root="" data-ui-scene="crisp" role="status">
      <span>{message}</span>
      <button type="button" className="map-org-toast-undo" onClick={onUndo}>{t('orgUndoAction')}</button>
      <button type="button" className="map-org-toast-close" aria-label={t('mgmtCloseHint')} title={t('mgmtCloseHint')} onClick={onDismiss}>
        <X size={15} aria-hidden="true" />
      </button>
    </div>
  );
  return typeof document === 'undefined' ? toast : createPortal(toast, document.body);
}
