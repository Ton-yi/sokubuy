import { Fragment, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { ArrowRight, Check, ListMinus, LoaderCircle } from 'lucide-react';
import { useFieldDeepMessages } from '../../i18n/field-deep.ts';
import { formatDeferralListDisplayName, useFieldV090Messages, type FieldV090Translator } from '../../i18n/field-v090-wave1.ts';
import type { EventDeferralListConfig } from '../../lib/event-preferences.ts';
import type { FieldDeferralTileIntent } from '../../lib/field-deferral-intent.ts';
import { fieldTokyoDateTime, type FieldDeferral, type FieldDeferralAudience } from '../../lib/field-deferrals.ts';
import { useFieldGesture } from '../useFieldGesture.ts';
import { DeferralIconGlyph } from './DeferralListPills.tsx';

type DeferralConfirmTileProps = {
  list: EventDeferralListConfig;
  existing?: FieldDeferral;
  current: boolean;
  intent: FieldDeferralTileIntent;
  time: string;
  timeChanged: boolean;
  noteChanged: boolean;
  dual: boolean;
  full: boolean;
  disabled: boolean;
  busy: boolean;
  removing?: boolean;
  recentlyRemoved?: boolean;
  isTapGuarded?: () => boolean;
  expanded: boolean;
  controls: string;
  onSave: (audience: FieldDeferralAudience, preserveRecipient: boolean) => void;
  onRemove: () => void;
  onChoose: (button: HTMLElement) => void;
};

export function deferralTileAria(msg: FieldV090Translator, intent: FieldDeferralTileIntent, name: string, time: string) {
  switch (intent) {
    case 'remove': return msg('deferralTileRemoveAria', { name, time });
    case 'update': return msg('deferralTileCurrentAria', { name, time });
    case 'move': return msg('deferralTileMoveAria', { name });
    case 'add': return msg('deferralTileAddAria', { name });
  }
}

/** Both tile layouts defer a single tap until the double-tap window closes. */
export function useDeferralTileGesture({ scope, intent, disabled, isTapGuarded, onSingle, onDouble, onChoose }:
  Pick<DeferralConfirmTileProps, 'intent' | 'disabled' | 'isTapGuarded' | 'onChoose'> & {
    scope: string; onSingle: () => void; onDouble: () => void;
  }) {
  const [pendingTap, setPendingTap] = useState(false);
  const ignorePending = useRef(false);
  useEffect(() => { setPendingTap(false); }, [scope, disabled]);

  function clearPending() {
    ignorePending.current = false;
    setPendingTap(false);
  }
  function choose(button: HTMLElement) {
    clearPending();
    onChoose(button);
  }
  const handlers = useFieldGesture({
    scope, disabled,
    onPendingTap: () => {
      // A release inside the guard must stay ignored even if the 290ms timer fires after it expires.
      ignorePending.current = Boolean(isTapGuarded?.());
      setPendingTap(!ignorePending.current && intent === 'remove');
    },
    onPendingTapCancel: clearPending,
    onSingle: () => {
      const ignore = ignorePending.current;
      clearPending();
      if (!ignore) onSingle();
    },
    onDouble: () => { clearPending(); onDouble(); },
    onHold: choose,
  });
  const gesture = {
    ...handlers,
    onContextMenu(event: MouseEvent<HTMLButtonElement>) {
      handlers.onContextMenu?.(event);
      if (!disabled && !event.defaultPrevented) { event.preventDefault(); choose(event.currentTarget); }
    },
    onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
      if (!disabled && event.key === 'ArrowDown') { event.preventDefault(); choose(event.currentTarget); }
    },
  };
  return { pendingTap, gesture };
}

export function DeferralConfirmTile({
  list, existing, current, intent, time, timeChanged, noteChanged, dual, full, disabled, busy, removing,
  recentlyRemoved, isTapGuarded, expanded, controls, onSave, onRemove, onChoose,
}: DeferralConfirmTileProps) {
  const { t } = useFieldDeepMessages();
  const { locale, t: msg } = useFieldV090Messages();
  const name = formatDeferralListDisplayName(list, locale);
  const short = list.name.trim() || t(list.id === 'general' ? 'deferralShortGeneral' : 'deferralShortSigning');
  const existingTime = intent === 'remove' && existing && fieldTokyoDateTime(existing.dueAt).time;
  const { pendingTap, gesture } = useDeferralTileGesture({
    scope: JSON.stringify([list.id, existing?.revision, intent]),
    intent, disabled, isTapGuarded, onChoose,
    onSingle: () => {
      if (intent === 'remove') onRemove();
      else onSave(existing?.audience ?? { kind: 'self' }, Boolean(existing));
    },
    onDouble: () => onSave({ kind: 'all' }, false),
  });

  const action = intent === 'remove' ? msg('deferralRemoveFrom', { name })
    : intent === 'move' ? msg('deferralMoveTo', { name })
    : intent === 'add' ? msg('deferralAddTo', { name })
    : timeChanged ? msg('deferralUpdateTimeTo', { time })
    : noteChanged ? msg('deferralSaveNote') : msg('deferralUpdateTime');
  const progress = busy ? msg(removing ? 'deferralRemoving' : 'deferralSaving') : undefined;
  const label = recentlyRemoved ? msg('deferralRemovedShort') : full ? action
    : intent === 'remove' ? msg('deferralRemoveShort')
    : intent === 'update' ? msg('deferralUpdateShort')
    : dual || intent === 'move' ? short : t('deferralShortConfirm');

  return <button type="button" className="field-deferral-confirm" {...gesture} disabled={disabled}
    data-deferral-kind={list.id} data-deferral-color={list.color} data-dual={dual || undefined}
    data-current={current || undefined} data-full={full || undefined} title={progress ?? action}
    data-intent={intent} data-pending={pendingTap || undefined} data-removed={recentlyRemoved || undefined}
    aria-label={progress ?? deferralTileAria(msg, intent, name, existingTime || time)}
    aria-busy={busy || undefined} aria-expanded={expanded} aria-controls={expanded ? controls : undefined}>
    <Fragment key={intent}>
      {busy ? <LoaderCircle className="field-deferral-spin" size={18} aria-hidden />
        : recentlyRemoved || intent === 'update' ? <Check size={18} aria-hidden />
        : intent === 'remove' ? <ListMinus size={18} aria-hidden />
        : <DeferralIconGlyph icon={list.icon} size={18} />}
      <span className="field-deferral-tile-content">{progress ?? label}</span>
    </Fragment>
    {!full && intent !== 'add' && <span className="field-deferral-badge" aria-hidden>
      {intent === 'move' ? <ArrowRight size={11} /> : <DeferralIconGlyph icon={list.icon} size={11} />}
    </span>}
  </button>;
}
