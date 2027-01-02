import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type SyntheticEvent } from 'react';
import { Bell, Check, ChevronLeft, ListMinus, LoaderCircle, X } from 'lucide-react';
import { useFieldDeepMessages } from '../../i18n/field-deep.ts';
import { formatDeferralListDisplayName, useFieldV090Messages } from '../../i18n/field-v090-wave1.ts';
import { useFieldV090Wave2Messages } from '../../i18n/field-v090-wave2.ts';
import type { EventDeferralListConfig } from '../../lib/event-preferences.ts';
import { resolveDeferralTileIntent } from '../../lib/field-deferral-intent.ts';
import type { FieldDeferralAudience } from '../../lib/field-deferrals.ts';
import { SearchBox } from '../../ui/SearchBox.tsx';
import FieldNavDialog from '../FieldNavDialog.tsx';
import { deferralTileAria, useDeferralTileGesture } from './DeferralConfirmTile.tsx';
import { DeferralIconGlyph } from './DeferralListPills.tsx';

type RecipientOption = { id: string; name: string };

function useDeferralRecipients(search: string, members: readonly RecipientOption[], venues: readonly RecipientOption[]) {
  const { t: deep } = useFieldDeepMessages();
  const query = search.trim().normalize('NFKC').replace(/^@/, '').toLowerCase();
  const matches = ({ name }: RecipientOption) => name.normalize('NFKC').toLowerCase().includes(query);
  const selfLabel = deep('deferralRecipientSelf');
  const allLabel = deep('deferralRecipientAll');
  const recipients: { key: string; label: string; tag?: string; audience: FieldDeferralAudience }[] = [
    ...(matches({ id: '', name: selfLabel }) || '自己'.includes(query) ? [{ key: 'self', label: selfLabel, audience: { kind: 'self' } as const }] : []),
    ...(matches({ id: '', name: allLabel }) || '全体成员'.includes(query) ? [{ key: 'all', label: allLabel, audience: { kind: 'all' } as const }] : []),
    ...members.filter(matches).map(({ id, name }) =>
      ({ key: `member:${id}`, label: `@${name}`, audience: { kind: 'person', userId: id } as const })),
    ...venues.filter(matches).map(({ id, name }) =>
      ({ key: `venue:${id}`, label: `@${name}`, tag: deep('deferralVenueTag'), audience: { kind: 'venue', venueId: id } as const })),
  ];
  return recipients;
}

/** Inline recipient picker shared by the compact rail and the expanded wheel. */
export function FieldDeferralRecipients({ id, compact, members, venues, disabled, onClose, onSave }: {
  id: string; compact: boolean; members: readonly RecipientOption[]; venues: readonly RecipientOption[];
  disabled: boolean; onClose: () => void; onSave: (audience: FieldDeferralAudience) => void;
}) {
  const { t } = useFieldDeepMessages();
  const [search, setSearch] = useState('');
  const recipients = useDeferralRecipients(search, members, venues);
  const searchInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => searchInputRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, []);
  const input = <input ref={searchInputRef} aria-label={t('deferralRecipientsSearch')} placeholder={t('deferralRecipientsSearch')}
    value={search} onChange={event => setSearch(event.target.value)} />;
  return <div id={id} className="field-deferral-recipients" role="group" aria-label={t('deferralRecipientsTitle')}>
    {compact ? <div className="field-deferral-recipient-search">
      {input}
      <button className="text-button" type="button" onClick={onClose}>{t('deferralRecipientsBackTime')}</button>
    </div> : <>
      <header><strong><Bell size={15} />{t('deferralRecipientsTitle')}</strong>
        <button className="field-icon-button" type="button" aria-label={t('deferralRecipientsCloseAria')} onClick={onClose}><X size={17} /></button>
      </header>
      {input}
    </>}
    <div className="field-deferral-recipient-list">
      {recipients.map(({ key, label, tag, audience }) =>
        <button type="button" key={key} disabled={disabled} onClick={() => onSave(audience)}>{label}{tag && <small>{tag}</small>}</button>)}
      {!recipients.length && <p role="status">{t('deferralRecipientsEmpty')}</p>}
    </div>
  </div>;
}

export type FieldDeferralListSheetProps = {
  /** Revisit time (JST HH:mm), frozen when the sheet opened. */
  time: string;
  /** In settings order. The sheet never reorders by use. */
  lists: readonly EventDeferralListConfig[];
  currentListId?: string;
  /** An update or move keeps the existing audience unless another recipient is chosen. */
  currentAudience?: FieldDeferralAudience;
  currentRevision?: string;
  timeChanged?: boolean;
  canRemove?: boolean;
  isTapGuarded?: () => boolean;
  onRemove?: (listId: string) => void;
  members?: readonly RecipientOption[];
  venues?: readonly RecipientOption[];
  busy?: boolean;
  disabled?: boolean;
  error?: string;
  /** Resolves after the attempt. On success the owner unmounts the sheet; on failure it passes `error`. */
  onSave: (listId: string, audience: FieldDeferralAudience, preserveRecipient: boolean) => void;
  onDismiss: () => void;
};

function ListTile({ list, current, moving, currentRevision, time, timeChanged, canRemove, disabled, saving, removing,
  isTapGuarded, onRemove, onSingle, onDouble, onChoose }: Pick<FieldDeferralListSheetProps,
  'currentRevision' | 'time' | 'timeChanged' | 'canRemove' | 'isTapGuarded' | 'onRemove'> & {
  list: EventDeferralListConfig; current: boolean; moving: boolean; disabled: boolean; saving: boolean; removing: boolean;
  onSingle: () => void; onDouble: () => void; onChoose: () => void;
}) {
  const { locale, t } = useFieldV090Messages();
  const { t: wave2 } = useFieldV090Wave2Messages();
  const name = formatDeferralListDisplayName(list, locale);
  const intent = resolveDeferralTileIntent({
    hasExisting: moving, isCurrent: current, timeChanged: Boolean(timeChanged), noteChanged: false,
    canTapRemove: Boolean(canRemove && onRemove && !disabled),
  });
  const { pendingTap, gesture } = useDeferralTileGesture({
    scope: JSON.stringify([list.id, currentRevision, intent]),
    intent, disabled, isTapGuarded, onDouble, onChoose,
    onSingle: () => {
      if (intent === 'remove') onRemove?.(list.id);
      else onSingle();
    },
  });
  return (
    <button
      type="button"
      className="field-deferral-sheet__tile"
      {...gesture}
      disabled={disabled}
      data-deferral-list={list.id}
      data-deferral-color={list.color}
      data-current={current || undefined}
      data-intent={intent}
      data-pending={pendingTap || undefined}
      aria-label={saving ? t(removing ? 'deferralRemoving' : 'deferralSaving') : deferralTileAria(t, intent, name, time)}
      aria-current={current || undefined}
      aria-busy={saving || undefined}
    >
      <span className="field-deferral-sheet__icon">
        {saving ? <LoaderCircle className="field-deferral-spin" size={18} aria-hidden /> : <DeferralIconGlyph icon={list.icon} size={18} />}
      </span>
      <span key={intent} className="field-deferral-sheet__text">
        <span className="field-deferral-sheet__name">{name}</span>
        {current && <small className="field-deferral-sheet__sub">
          {intent === 'remove' ? wave2('deferralSheetTileRemove') : t('deferralUpdateTimeTo', { time })}
        </small>}
      </span>
      {current && (intent === 'remove'
        ? <ListMinus className="field-deferral-sheet__check" size={14} strokeWidth={2.5} aria-hidden />
        : <Check className="field-deferral-sheet__check" size={14} strokeWidth={3} aria-hidden />)}
    </button>
  );
}

/**
 * Stops events from bubbling up the React tree. The sheet is portaled, but React still delivers its events to the
 * task card that opened it, where they would count as card taps or close the swipe rail.
 */
const stop = (event: SyntheticEvent) => event.stopPropagation();
const shield = {
  onPointerDown: stop, onPointerMove: stop, onPointerUp: stop, onPointerCancel: stop, onLostPointerCapture: stop,
  onClick: stop, onDoubleClick: stop, onContextMenu: stop,
};

/** Bottom sheet for choosing one of 3–12 deferral lists, and who to remind. Mount it only while it is open. */
export function FieldDeferralListSheet({
  time, lists, currentListId, currentAudience, currentRevision, members = [], venues = [], busy = false, disabled = false, error,
  timeChanged, canRemove, isTapGuarded, onRemove, onSave, onDismiss,
}: FieldDeferralListSheetProps) {
  const { t: deep } = useFieldDeepMessages();
  const { locale, t } = useFieldV090Messages();
  const { t: wave2 } = useFieldV090Wave2Messages();
  const root = useRef<HTMLDivElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<string | null>(null);
  const titleId = useId();
  const [choosing, setChoosing] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [search, setSearch] = useState('');

  const current = lists.find(list => list.id === currentListId);
  const target = lists.find(list => list.id === choosing);
  const moving = currentListId !== undefined || currentAudience !== undefined;
  const blocked = busy || disabled;
  const title = target ? wave2('deferralRecipientTitle') : wave2('deferralSheetTitle', { time });
  const hint = current && canRemove && onRemove && !timeChanged ? wave2('deferralSheetHintCurrent')
    : current && timeChanged ? wave2('deferralSheetHintChanged')
    : wave2(moving ? 'deferralSheetHintMove' : 'deferralSheetHint');

  useEffect(() => { if (!busy) setSavingId(null); }, [busy]);

  // The search field is not focused on purpose: the keyboard would cover the names.
  useLayoutEffect(() => {
    if (choosing) {
      backButton.current?.focus({ preventScroll: true });
      return;
    }
    const id = returnTo.current;
    returnTo.current = null;
    if (id) root.current?.querySelector<HTMLElement>(`[data-deferral-list="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  }, [choosing]);

  // Disabling the focused control during a save drops focus to <body>; put it back once a failed save returns.
  useEffect(() => {
    if (!error || busy || root.current?.contains(document.activeElement)) return;
    root.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus({ preventScroll: true });
  }, [error, busy]);

  function choose(id: string) {
    if (blocked) return;
    setSearch('');
    setChoosing(id);
  }

  function back() {
    returnTo.current = choosing;
    setChoosing(null);
  }

  function save(id: string, audience: FieldDeferralAudience, preserveRecipient = false) {
    if (blocked) return;
    setSavingId(id);
    setRemoving(false);
    onSave(id, audience, preserveRecipient);
  }

  function remove(id: string) {
    if (blocked || !canRemove || !onRemove) return;
    setSavingId(id);
    setRemoving(true);
    onRemove(id);
  }

  function handleKeyDown(event: KeyboardEvent) {
    // Stopping a React event also keeps it from the dialog's document listener, which traps Tab.
    if (event.key === 'Tab') return;
    event.stopPropagation();
    if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.defaultPrevented) return;
    event.preventDefault();
    if (target) back();
    else onDismiss();
  }

  const recipients = useDeferralRecipients(search, members, venues);

  return (
    // `display: contents` keeps this wrapper out of the card's layout. It only exists to catch portal events.
    <div className="field-deferral-sheet-shield" {...shield} onKeyDown={handleKeyDown}>
      <FieldNavDialog className="live-field-task-nav__picker field-deferral-sheet-dialog" title={title} onDismiss={onDismiss}>
        <div ref={root} className="field-deferral-sheet" data-ui-root="" data-ui-scene="expressive" aria-busy={busy || undefined}>
          <header className="field-deferral-sheet__head">
            {target && (
              <button ref={backButton} type="button" className="field-icon-button" onClick={back}
                aria-label={wave2('deferralSheetBackAria')}>
                <ChevronLeft size={20} aria-hidden />
              </button>
            )}
            <div>
              <h2 id={titleId}>{title}</h2>
              {target
                ? <p>{t(target.id === currentListId ? 'deferralCurrentList' : moving ? 'deferralMoveTo' : 'deferralAddTo',
                  { name: formatDeferralListDisplayName(target, locale) })}</p>
                : current && <p>{t('deferralCurrentList', { name: formatDeferralListDisplayName(current, locale) })}</p>}
            </div>
            <button type="button" className="field-icon-button" aria-label={t('closeAction')} onClick={onDismiss}>
              <X size={19} aria-hidden />
            </button>
          </header>

          {target ? (
            <div key="recipients" className="field-deferral-sheet__view" data-view="recipients">
              <SearchBox
                value={search}
                onValueChange={setSearch}
                aria-label={deep('deferralRecipientsSearch')}
                placeholder={deep('deferralRecipientsSearch')}
                clearLabel={wave2('searchClearAria')}
              />
              <div className="field-deferral-sheet__people" role="group" aria-labelledby={titleId}>
                {recipients.map(({ key, label, tag, audience }) => (
                  <button type="button" key={key} disabled={blocked} onClick={() => save(target.id, audience)}>
                    <span>{label}</span>
                    {tag && <small>{tag}</small>}
                  </button>
                ))}
                {recipients.length === 0 && <p role="status">{deep('deferralRecipientsEmpty')}</p>}
              </div>
            </div>
          ) : (
            <div key="lists" className="field-deferral-sheet__view" data-view="lists">
              <div className="field-deferral-sheet__grid" role="group" aria-labelledby={titleId}>
                {lists.map(list => (
                  <ListTile
                    key={list.id}
                    list={list}
                    current={list.id === currentListId}
                    moving={moving}
                    currentRevision={currentRevision}
                    time={time}
                    timeChanged={timeChanged}
                    canRemove={canRemove}
                    isTapGuarded={isTapGuarded}
                    onRemove={onRemove && remove}
                    disabled={blocked}
                    saving={busy && savingId === list.id}
                    removing={removing}
                    onSingle={() => save(list.id, currentAudience ?? { kind: 'self' }, moving)}
                    onDouble={() => save(list.id, { kind: 'all' })}
                    onChoose={() => choose(list.id)}
                  />
                ))}
              </div>
            </div>
          )}

          {(error || busy || !target) && (
            <footer className="field-deferral-sheet__foot">
              {error
                ? <p role="alert">{error}</p>
                : <p role={busy ? 'status' : undefined}>{busy ? t(removing ? 'deferralRemoving' : 'deferralSaving') : hint}</p>}
            </footer>
          )}
        </div>
      </FieldNavDialog>
    </div>
  );
}
