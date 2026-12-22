import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Building2, Plus, RefreshCw } from 'lucide-react';
import { getLocale, type SupportedLocale } from '../i18n/index.ts';
import { getWorkspaceTranslator, useWorkspaceMessages, workspaceActivityStatusShortLabel } from '../i18n/workspace.ts';
import { operationId } from '../lib/id.ts';
import type { Venue, VenueHistoryEvent, VenueInput } from '../lib/venues.ts';
import './venue-management.css';

interface Props {
  teamName: string;
  canCreate: boolean;
  venues: Venue[] | undefined;
  loadError: string;
  onRetry: () => void;
  onCreate: (input: VenueInput) => Promise<Venue>;
  loadHistory: (id: string, signal: AbortSignal) => Promise<VenueHistoryEvent[]>;
  historyRevision?: string;
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
  onOpenChange: (open: boolean) => void;
}

type History = { status: 'loading' | 'error' } | { status: 'ready'; events: VenueHistoryEvent[] };
const emptyInput = { name: '', address: '', description: '' };
const eventDateByLocale: Record<SupportedLocale, Intl.DateTimeFormat> = {
  'zh-CN': new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeZone: 'Asia/Tokyo' }),
  ja: new Intl.DateTimeFormat('ja-JP', { dateStyle: 'medium', timeZone: 'Asia/Tokyo' }),
  en: new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'Asia/Tokyo' }),
};

function VenueHistory({ venueId, loadHistory, historyRevision }: Pick<Props, 'loadHistory' | 'historyRevision'> & { venueId: string }) {
  const { t, locale } = useWorkspaceMessages();
  const [history, setHistory] = useState<History>({ status: 'loading' });
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const request = new AbortController();
    void loadHistory(venueId, request.signal).then(events => {
      if (!request.signal.aborted) setHistory({ status: 'ready', events });
    }).catch(() => {
      if (!request.signal.aborted) setHistory({ status: 'error' });
    });
    return () => request.abort();
  }, [loadHistory, refresh, venueId, historyRevision]);

  return <div className="venue-history">
    <h3>{t('venueHistoryTitle')}</h3>
    {history.status === 'loading' && <p className="venue-muted" role="status">{t('venueHistoryLoading')}</p>}
    {history.status === 'error' && <div>
      <p className="venue-muted" role="alert">{t('venueHistoryLoadErr')}</p>
      <button className="text-button" type="button" onClick={() => {
        setHistory({ status: 'loading' });
        setRefresh(value => value + 1);
      }}><RefreshCw size={14} />{t('venueHistoryRetry')}</button>
    </div>}
    {history.status === 'ready' && (history.events.length ? <ul className="venue-history-list">
      {history.events.map(event => <li key={event.id}>
        <strong>{event.name}</strong>
        <span>{event.starts_at && <><time dateTime={event.starts_at}>{eventDateByLocale[locale].format(new Date(event.starts_at))}</time> · </>}{workspaceActivityStatusShortLabel(event.status, locale)}</span>
      </li>)}
    </ul> : <p className="venue-muted">{t('venueHistoryEmpty')}</p>)}
  </div>;
}

export default function VenueManagement({ teamName, canCreate, venues, loadError, onRetry, onCreate, loadHistory, historyRevision, disabled, onBusyChange, onOpenChange }: Props) {
  const { t } = useWorkspaceMessages();
  const formId = useId();
  const headingId = useId();
  const [selectedId, setSelectedId] = useState('');
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState(emptyInput);
  const [submitting, setSubmitting] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [notice, setNotice] = useState('');
  const inFlight = useRef(false);
  const attempt = useRef<VenueInput | null>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const focusAfterClose = useRef(false);
  const selected = venues?.find(venue => venue.id === selectedId) ?? venues?.[0];
  const blocked = disabled || submitting;
  const createBlocked = blocked || !venues;

  useEffect(() => () => onOpenChange(false), [onOpenChange]);

  useEffect(() => {
    if (!open && !blocked && focusAfterClose.current) {
      focusAfterClose.current = false;
      createButton.current?.focus();
    }
  }, [blocked, open]);

  function toggleForm() {
    if (open) focusAfterClose.current = true;
    setOpen(!open);
    onOpenChange(!open);
    setSaveError('');
    setNotice('');
  }

  async function saveVenue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = input.name.trim();
    const address = input.address.trim();
    const description = input.description.trim();
    if (!canCreate || createBlocked || inFlight.current || !name) return;

    const previous = attempt.current;
    const request = previous?.name === name && previous.address === address && previous.description === description
      ? previous : { id: operationId(), name, address, description };
    attempt.current = request;
    inFlight.current = true;
    setSubmitting(true);
    setSaveError('');
    onBusyChange(true);
    try {
      const venue = await onCreate(request);
      attempt.current = null;
      focusAfterClose.current = true;
      setSelectedId(venue.id);
      setInput(emptyInput);
      setOpen(false);
      onOpenChange(false);
      setNotice(getWorkspaceTranslator(getLocale())('venueCreatedNotice', { name: venue.name }));
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : getWorkspaceTranslator(getLocale())('venueCreateErr'));
    } finally {
      inFlight.current = false;
      setSubmitting(false);
      onBusyChange(false);
    }
  }

  return <section className="panel venue-management" aria-labelledby={headingId}>
    <div className="venue-management-heading">
      <div>
        <h2 id={headingId}><Building2 size={20} />{t('venueHeading')}</h2>
        <p className="venue-muted">{t('venueTeamSubtitle', { teamName })}</p>
      </div>
      {canCreate && <button ref={createButton} className="primary" type="button" aria-expanded={open} aria-controls={formId} disabled={createBlocked} onClick={toggleForm}>
        {!open && <Plus size={16} />}{open ? t('venueCollapseForm') : t('venueCreateBtn')}
      </button>}
    </div>
    {open && canCreate && <form id={formId} className="venue-form" aria-label={t('venueCreateBtn')} onSubmit={event => void saveVenue(event)}>
      <div className="venue-form-row">
        <label>{t('venueNameRequired')}<input autoFocus required maxLength={200} placeholder={t('venueNamePlaceholder')} value={input.name} disabled={blocked} onChange={event => setInput({ ...input, name: event.currentTarget.value })} /></label>
        <label>{t('venueAddressLabel')}<input maxLength={300} placeholder={t('venueAddressPlaceholder')} value={input.address} disabled={blocked} onChange={event => setInput({ ...input, address: event.currentTarget.value })} /></label>
      </div>
      <label>{t('venueDescLabel')}<textarea rows={3} maxLength={2000} placeholder={t('venueDescPlaceholder')} value={input.description} disabled={blocked} onChange={event => setInput({ ...input, description: event.currentTarget.value })} /></label>
      {saveError && <p className="environment-error" role="alert">{saveError}</p>}
      <div className="environment-form-actions">
        <button className="primary" type="submit" disabled={createBlocked || !input.name.trim()}>{submitting ? t('commonSaving') : t('venueSaveBtn')}</button>
        <button className="text-button" type="button" disabled={submitting} onClick={toggleForm}>{t('commonCancel')}</button>
      </div>
    </form>}
    {notice && <p className="environment-message" role="status">{notice}</p>}
    {loadError && <div className="venue-read-error">
      <p className="environment-error" role="alert">{loadError}</p>
      <button className="text-button" type="button" disabled={blocked} onClick={onRetry}><RefreshCw size={14} />{t('venueRetryLoad')}</button>
    </div>}
    {selected ? <>
      <label className="venue-list-picker">{t('venuePickerLabel')}<select value={selected.id} onChange={event => setSelectedId(event.currentTarget.value)}>
        {venues?.map(venue => <option key={venue.id} value={venue.id}>{venue.name}</option>)}
      </select></label>
      <div className="venue-details">
        <div>
          <h3>{selected.name}</h3>
          <dl>
            <dt>{t('venueAddressLabel')}</dt><dd>{selected.address ?? t('commonUnfilled')}</dd>
            <dt>{t('venueDescLabel')}</dt><dd className="venue-description">{selected.description ?? t('commonUnfilled')}</dd>
          </dl>
        </div>
        <VenueHistory key={selected.id} venueId={selected.id} loadHistory={loadHistory} historyRevision={historyRevision} />
      </div>
    </> : !loadError && (venues ? <div className="venue-empty">
      <p>{t('venueEmptyTeam')}</p>
      {!canCreate && <p className="venue-muted">{t('venueManagerOnlyHint')}</p>}
    </div> : <p className="venue-muted venue-loading" role="status">{t('venueLoading')}</p>)}
  </section>;
}
