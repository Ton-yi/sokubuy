import { useEffect, useId, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Building2, Check, ChevronDown, MapPin, Plus, X } from 'lucide-react';
import type { ActivityLocationsInput } from '../lib/activity-locations.ts';
import { validEventDates } from '../lib/event-calendar.ts';
import { operationId } from '../lib/id.ts';
import { getLocale } from '../i18n/index.ts';
import { getWorkspaceTranslator, useWorkspaceMessages, type WorkspaceMessageKey } from '../i18n/workspace.ts';
import { loadMapCatalog, type MapCatalog } from '../lib/map-management.ts';
import './activity-location-fields.css';

type Props = {
  client?: SupabaseClient;
  userId?: string;
  teamId?: string;
  dates: readonly string[];
  value: ActivityLocationsInput;
  onChange: (value: ActivityLocationsInput) => void;
  onCatalogLoaded?: (catalog: MapCatalog) => void;
  disabled?: boolean;
};
type CatalogueRead = {
  client: SupabaseClient;
  scope: string;
  result: MapCatalog | { error: string };
};
type GuideState = 'done' | 'current' | 'todo';

/** Visual guide only: ① venue → ② halls → ③ confirm. State is derived from the current selection. */
const GUIDE_STEP_KEYS: readonly WorkspaceMessageKey[] = ['locGuideStep1', 'locGuideStep2', 'locGuideStep3'];

function HallCheckbox({ name, selected, total, onChange }: {
  name: string;
  selected: number;
  total: number;
  onChange: (selected: boolean) => void;
}) {
  const { t } = useWorkspaceMessages();
  const checked = total > 0 && selected === total;
  const partial = selected > 0 && selected < total;
  return <label className="activity-location-checkbox">
    <input type="checkbox" checked={checked} disabled={!total}
      ref={input => { if (input) input.indeterminate = partial; }}
      aria-checked={partial ? 'mixed' : checked} onChange={event => onChange(event.currentTarget.checked)} />
    <span>{name}</span>
    {partial && <small>{t('locPartialDays', { selected, total })}</small>}
  </label>;
}

export default function ActivityLocationFields({ client, userId, teamId, dates, value, onChange, onCatalogLoaded, disabled }: Props) {
  const { t } = useWorkspaceMessages();
  const [read, setRead] = useState<CatalogueRead>();
  const [reload, setReload] = useState(0);
  const [selectedDay, setSelectedDay] = useState('');
  const catalogCallbackRef = useRef(onCatalogLoaded);
  catalogCallbackRef.current = onCatalogLoaded;
  const baseId = useId();
  const scope = `${userId ?? ''}:${teamId ?? ''}`;
  useEffect(() => {
    if (!client || !userId || !teamId) return;
    const controller = new AbortController();
    void loadMapCatalog(client, { userId, teamId, localScope: `activity-create:${teamId}` }, controller.signal).then(result => {
      if (!controller.signal.aborted) {
        setRead({ client, scope, result });
        catalogCallbackRef.current?.(result);
      }
    }).catch(cause => {
      if (!controller.signal.aborted) setRead({ client, scope,
        result: { error: cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('locLoadCatalogErr') } });
    });
    return () => controller.abort();
  }, [client, reload, scope, teamId, userId]);

  const currentRead = read?.client === client && read?.scope === scope ? read?.result : undefined;
  const catalogue = currentRead && 'venues' in currentRead ? currentRead : undefined;
  const readError = currentRead && 'error' in currentRead ? currentRead.error : undefined;
  const validDays = [...new Set(dates.filter(day => validEventDates([day])))];
  const activeDay = validDays.includes(selectedDay) ? selectedDay : '';
  const editingDays = activeDay ? [activeDay] : validDays;
  const assigned = new Map(value.dayHalls.map(({ day, hallIds }) => [day, hallIds]));
  const selectedHallIds = new Set(editingDays.flatMap(day => assigned.get(day) ?? []));
  const checkedCount = (hallId: string) => editingDays.filter(day => assigned.get(day)?.includes(hallId)).length;
  const usedOnAnyDay = (hallId: string) => validDays.some(day => assigned.get(day)?.includes(hallId));

  // ---- Presentation-only summary of the current selection (all valid days) ----
  const venueNames = new Map<string, string>([
    ...(catalogue?.venues ?? []).map(venue => [venue.id, venue.name] as const),
    ...value.newVenues.map(venue => [venue.id, venue.name] as const),
  ]);
  const knownHalls = [
    ...(catalogue?.halls ?? []).map(hall => ({ id: hall.id, name: hall.name, venueId: hall.venue_id, isNew: false })),
    ...value.newHalls.map(hall => ({ id: hall.id, name: hall.name, venueId: hall.venueId, isNew: true })),
  ];
  const selectedAnyDay = new Set(validDays.flatMap(day => assigned.get(day) ?? []));
  const selectedRows = knownHalls
    .map(hall => ({ ...hall, dayIndexes: validDays.flatMap((day, index) => (assigned.get(day)?.includes(hall.id) ? [index] : [])) }))
    .filter(hall => hall.dayIndexes.length > 0);
  const unresolvedCount = [...selectedAnyDay].filter(id => !knownHalls.some(hall => hall.id === id)).length;
  const hasSelection = selectedAnyDay.size > 0;
  const noVenuesAtAll = Boolean(catalogue) && catalogue?.venues.length === 0 && value.newVenues.length === 0;
  const guideDone = [hasSelection || value.newVenues.length > 0, hasSelection, false];
  const firstOpen = guideDone.findIndex(done => !done);
  const guideState = (index: number): GuideState => (guideDone[index] ? 'done' : index === firstOpen ? 'current' : 'todo');
  const dayCoverageLabel = (dayIndexes: readonly number[]) => (validDays.length <= 1 ? validDays[0] ?? ''
    : dayIndexes.length === validDays.length ? t('locAllDaysCount', { count: validDays.length })
      : t('locSelectedDayNumbers', { numbers: dayIndexes.map(index => index + 1).join('、') }));

  function selectHall(hallId: string, selected: boolean, days = editingDays): ActivityLocationsInput['dayHalls'] {
    const next = new Map(assigned);
    for (const day of days) {
      const hallIds = next.get(day) ?? [];
      next.set(day, selected ? [...new Set([...hallIds, hallId])] : hallIds.filter(id => id !== hallId));
    }
    return Array.from(next, ([day, hallIds]) => ({ day, hallIds }));
  }

  // A new draft hall is used right away on the date(s) being edited (every valid day under 「全部日期」).
  function addVenue() {
    const venueId = operationId(), hallId = operationId();
    onChange({ dayHalls: selectHall(hallId, true, editingDays), newVenues: [...value.newVenues, { id: venueId, name: '' }],
      newHalls: [...value.newHalls, { id: hallId, venueId, name: '' }] });
  }

  function addHall(venueId: string) {
    const hallId = operationId();
    onChange({ ...value, dayHalls: selectHall(hallId, true, editingDays), newHalls: [...value.newHalls, { id: hallId, venueId, name: '' }] });
  }

  function removeHalls(hallIds: readonly string[], venueId?: string) {
    const removed = new Set(hallIds);
    onChange({ dayHalls: value.dayHalls.map(row => ({ ...row, hallIds: row.hallIds.filter(id => !removed.has(id)) })),
      newVenues: value.newVenues.filter(venue => venue.id !== venueId),
      newHalls: value.newHalls.filter(hall => !removed.has(hall.id)) });
  }

  function hallCheckbox(hallId: string, name: string) {
    return <HallCheckbox name={name} selected={checkedCount(hallId)} total={editingDays.length}
      onChange={selected => onChange({ ...value, dayHalls: selectHall(hallId, selected) })} />;
  }

  function newHallFields(halls: ActivityLocationsInput['newHalls']) {
    return halls.map(hall => <div className="activity-location-hall-draft" key={hall.id}>
      <label>{t('locHallNameLabel')}<input required={usedOnAnyDay(hall.id)} maxLength={120} value={hall.name} placeholder={t('locHallNamePlaceholder')} onChange={event => {
        const name = event.currentTarget.value;
        onChange({ ...value, newHalls: value.newHalls.map(item => item.id === hall.id ? { ...item, name } : item) });
      }} /></label>
      <button type="button" className="text-button activity-location-remove" aria-label={t('locRemoveHallAria', { name: hall.name || t('commonUnnamed') })}
        onClick={() => removeHalls([hall.id])}><X size={17} aria-hidden /></button>
    </div>);
  }

  const addVenueButton = <button type="button" className="secondary activity-location-add-venue" onClick={addVenue}><Plus size={16} aria-hidden />{t('locAddVenueBtn')}</button>;

  return <fieldset className="activity-location-fields" disabled={disabled}>
    <legend>{t('dirVenuesAndHallsTerm')}</legend>
    <ol className="activity-location-guide" aria-label={t('locGuideAria')}>
      {GUIDE_STEP_KEYS.map((stepKey, index) => {
        const state = guideState(index);
        return <li key={stepKey} className="activity-location-guide-step" data-state={state}
          aria-current={state === 'current' ? 'step' : undefined}>
          <span className="activity-location-guide-no ui-num" aria-hidden="true">
            {state === 'done' ? <Check size={11} strokeWidth={3} /> : index + 1}
          </span>
          <span className="activity-location-guide-label">{t(stepKey)}</span>
        </li>;
      })}
    </ol>
    <div className="activity-location-toolbar">
      {validDays.length > 1 ? <label>{t('locEditDayLabel')}<select value={activeDay} onChange={event => setSelectedDay(event.currentTarget.value)}>
        <option value="">{t('locAllDatesOption')}</option>
        {validDays.map((day, index) => <option value={day} key={day}>{t('actLocationsDayItem', { number: index + 1, date: day })}</option>)}
      </select></label> : <span>{validDays[0] ?? t('locFillDateFirst')}</span>}
      <span>{t('locSelectedHallsCount', { count: selectedHallIds.size })}</span>
    </div>
    {validDays.length > 1 && !activeDay && <p className="activity-location-hint">{t('locAllDatesHint')}</p>}

    <section className="activity-location-section" aria-labelledby={`${baseId}-catalogue`}>
      <header className="activity-location-section-head">
        <h4 id={`${baseId}-catalogue`}>{t('locCatalogueTitle')}</h4>
        <p>{t('locCatalogueDesc')}</p>
      </header>
      {teamId && (!currentRead ? <p className="activity-location-hint" role="status">{t('locLoadingCatalogue')}</p>
        : readError ? <div className="activity-location-read-error"><p role="alert">{readError}</p>
          <button type="button" className="text-button" onClick={() => { setRead(undefined); setReload(value => value + 1); }}>{t('commonReload')}</button></div>
          : noVenuesAtAll && <div className="activity-location-empty">
            <span className="activity-location-empty-icon" aria-hidden="true"><Building2 size={18} /></span>
            <p className="activity-location-hint">{t('locTeamNoVenues')}</p>
            <small>{t('locTeamNoVenuesHint')}</small>
            {addVenueButton}
          </div>)}
      {catalogue?.venues.map(venue => {
        const existingHalls = catalogue.halls.filter(hall => hall.venue_id === venue.id);
        const draftHalls = value.newHalls.filter(hall => hall.venueId === venue.id);
        const halls = [...existingHalls, ...draftHalls];
        return <details className="activity-location-venue" key={venue.id} open={catalogue.venues.length === 1 || draftHalls.length > 0 || undefined}>
          <summary><Building2 size={16} aria-hidden /><strong>{venue.name}</strong>
            <small>{t('locVenueHallRatio', { selected: halls.filter(hall => selectedHallIds.has(hall.id)).length, total: halls.length })}</small><ChevronDown size={16} aria-hidden /></summary>
          <div className="activity-location-venue-body">
            {existingHalls.length > 0 && <ul className="activity-location-hall-list">{existingHalls.map(hall =>
              <li key={hall.id}>{hallCheckbox(hall.id, hall.name)}</li>)}</ul>}
            {newHallFields(draftHalls)}
            <button type="button" className="text-button" aria-label={t('locAddHallInVenueAria', { venue: venue.name })}
              onClick={() => addHall(venue.id)}><Plus size={16} aria-hidden />{t('locAddHallBtn')}</button>
          </div>
        </details>;
      })}
      {value.newVenues.map(venue => {
        const halls = value.newHalls.filter(hall => hall.venueId === venue.id);
        const used = halls.some(hall => usedOnAnyDay(hall.id));
        return <div className="activity-location-venue activity-location-venue-draft" role="group" aria-label={venue.name || t('locAddVenueBtn')} key={venue.id}>
          <div className="activity-location-draft-heading">
            <label>{t('locVenueNameLabel')}<input required={used} maxLength={200} value={venue.name} placeholder={t('locVenueNamePlaceholder')} onChange={event => {
              const name = event.currentTarget.value;
              onChange({ ...value, newVenues: value.newVenues.map(item => item.id === venue.id ? { ...item, name } : item) });
            }} /></label>
            <button type="button" className="text-button activity-location-remove" aria-label={t('locRemoveVenueAria', { name: venue.name || t('commonUnnamed') })}
              onClick={() => removeHalls(halls.map(hall => hall.id), venue.id)}><X size={17} aria-hidden /></button>
          </div>
          {newHallFields(halls)}
          {validDays.length > 0 && !used &&
            <p className="activity-location-hint">{t('locNeedOneHallInVenue')}</p>}
          <button type="button" className="text-button" aria-label={t('locAddHallInVenueAria', { venue: venue.name || t('locAddVenueBtn') })}
            onClick={() => addHall(venue.id)}><Plus size={16} aria-hidden />{t('locAddHallBtn')}</button>
        </div>;
      })}
      {value.newHalls.length > 0 && <p className="activity-location-hint">{t('locNewSavedWithEvent')}</p>}
      {!(teamId && noVenuesAtAll) && <div className="activity-location-section-actions">{addVenueButton}</div>}
    </section>

    <section className="activity-location-section activity-location-selected" aria-labelledby={`${baseId}-selected`}>
      <header className="activity-location-section-head">
        <h4 id={`${baseId}-selected`}>{t('locSelectedTitle')}</h4>
        <span className="activity-location-count ui-num" data-empty={hasSelection ? undefined : ''}>
          {hasSelection ? t('locSelectedTotalCount', { count: selectedAnyDay.size }) : t('locUnselected')}
        </span>
        <p>{t('locSelectedDesc')}</p>
      </header>
      {selectedRows.length > 0 && <ul className="activity-location-selected-list">
        {selectedRows.map(hall => {
          const hallName = hall.name.trim() || t('locUnnamedHall');
          const venueName = venueNames.get(hall.venueId)?.trim() || t('locUnnamedVenue');
          const coverage = dayCoverageLabel(hall.dayIndexes);
          return <li key={hall.id} className="activity-location-selected-card" data-new={hall.isNew ? '' : undefined}>
            <span className="activity-location-selected-icon" aria-hidden="true"><MapPin size={14} /></span>
            <span className="activity-location-selected-text">
              <strong>{hallName}{hall.isNew && <span className="activity-location-new">{t('actReviewNewTag')}</span>}</strong>
              <small>{venueName}{coverage && <span className="ui-num"> · {coverage}</span>}</small>
            </span>
            {/* Draft halls have no checkbox to re-select them, so unselecting one discards the draft;
                team catalogue halls are only unselected and stay in the directory. */}
            <button type="button" className="activity-location-unselect" aria-label={t('locUnselectHallAria', { name: hallName })}
              title={hall.isNew ? t('locUnselectNewHallTitle') : t('locUnselectExistingHallTitle')}
              onClick={() => {
                if (hall.isNew) removeHalls([hall.id]);
                else onChange({ ...value, dayHalls: selectHall(hall.id, false, validDays) });
              }}>
              <X size={16} strokeWidth={2.2} aria-hidden="true" />
            </button>
          </li>;
        })}
      </ul>}
      {unresolvedCount > 0 && <p className="activity-location-hint ui-num">{t('locUnresolvedHalls', { count: unresolvedCount })}</p>}
      {!hasSelection && <div className="activity-location-empty is-quiet">
        <span className="activity-location-empty-icon" aria-hidden="true"><MapPin size={18} /></span>
        <p className="activity-location-hint">{t('locEmptySelected')}</p>
        <small>{validDays.length === 0 ? t('locEmptyNeedDates')
          : noVenuesAtAll ? t('locEmptyNeedVenue')
            : t('locEmptyPickHall')}</small>
      </div>}
    </section>
  </fieldset>;
}
