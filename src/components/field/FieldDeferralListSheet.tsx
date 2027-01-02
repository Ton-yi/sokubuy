import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type SyntheticEvent } from 'react';
import { Check, ChevronLeft, LoaderCircle, X } from 'lucide-react';
import { useFieldDeepMessages } from '../../i18n/field-deep.ts';
import { formatDeferralListDisplayName, useFieldV090Messages } from '../../i18n/field-v090-wave1.ts';
import { useFieldV090Wave2Messages } from '../../i18n/field-v090-wave2.ts';
import type { EventDeferralListConfig } from '../../lib/event-preferences.ts';
import type { FieldDeferralAudience } from '../../lib/field-deferrals.ts';
import { SearchBox } from '../../ui/SearchBox.tsx';
import FieldNavDialog from '../FieldNavDialog.tsx';
import { useFieldGesture } from '../useFieldGesture.ts';
import { DeferralIconGlyph } from './DeferralListPills.tsx';

type RecipientOption = { id: string; name: string };

export type FieldDeferralListSheetProps = {
  /** Revisit time (JST HH:mm), frozen when the sheet opened. */
  time: string;
  /** In settings order. The sheet never reorders by use. */
  lists: readonly EventDeferralListConfig[];
  currentListId?: string;
  /** Audience of the existing reminder. A single tap keeps it. */
  currentAudience?: FieldDeferralAudience;
  currentRevision?: string;
  members?: readonly RecipientOption[];
  venues?: readonly RecipientOption[];
  busy?: boolean;
  disabled?: boolean;
  error?: string;
  /** Resolves after the attempt. On success the owner unmounts the sheet; on failure it passes `error`. */
  onSave: (listId: string, audience: FieldDeferralAudience, preserveRecipient: boolean) => void;
  onDismiss: () => void;
};

function ListTile({ list, current, moving, scope, disabled, saving, onSingle, onDouble, onChoose }: {
  list: EventDeferralListConfig; current: boolean; moving: boolean; scope: string; disabled: boolean; saving: boolean;
  onSingle: () => void; onDouble: () => void; onChoose: () => void;
}) {
  const { locale, t } = useFieldV090Messages();
  const name = formatDeferralListDisplayName(list, locale);
  const gesture = useFieldGesture({ scope, disabled, onSingle, onDouble, onHold: onChoose });
  const aria = t(current ? 'deferralTileCurrentAria' : moving ? 'deferralTileMoveAria' : 'deferralTileAddAria', { name });
  return (
    <button
      type="button"
      className="field-deferral-sheet__tile"
      {...gesture}
      disabled={disabled}
      data-deferral-list={list.id}
      data-deferral-color={list.color}
      data-current={current || undefined}
      aria-label={saving ? t('deferralSaving') : aria}
      aria-current={current || undefined}
      aria-busy={saving || undefined}
      onContextMenu={event => {
        // Touch long presses are prevented by the gesture and arrive through `onHold`.
        gesture.onContextMenu?.(event);
        if (disabled || event.defaultPrevented) return;
        event.preventDefault();
        onChoose();
      }}
      onKeyDown={event => {
        if (event.key !== 'ArrowDown' || disabled) return;
        event.preventDefault();
        onChoose();
      }}
    >
      <span className="field-deferral-sheet__icon">
        {saving ? <LoaderCircle className="field-deferral-spin" size={18} aria-hidden /> : <DeferralIconGlyph icon={list.icon} size={18} />}
      </span>
      <span className="field-deferral-sheet__name">{name}</span>
      {current && <Check className="field-deferral-sheet__check" size={14} strokeWidth={3} aria-hidden />}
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
  onSave, onDismiss,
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
  const [search, setSearch] = useState('');

  const current = lists.find(list => list.id === currentListId);
  const target = lists.find(list => list.id === choosing);
  const moving = currentAudience !== undefined;
  const blocked = busy || disabled;
  const title = target ? wave2('deferralRecipientTitle') : wave2('deferralSheetTitle', { time });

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
    onSave(id, audience, preserveRecipient);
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
                    scope={JSON.stringify([list.id, currentRevision])}
                    disabled={blocked}
                    saving={busy && savingId === list.id}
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
                : <p role={busy ? 'status' : undefined}>{busy ? t('deferralSaving') : wave2(moving ? 'deferralSheetHintMove' : 'deferralSheetHint')}</p>}
            </footer>
          )}
        </div>
      </FieldNavDialog>
    </div>
  );
}
