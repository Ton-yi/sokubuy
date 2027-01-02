import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronLeft, Trash2 } from 'lucide-react';
import {
  BUILTIN_DEFERRAL_LIST_IDS, DEFERRAL_LIST_COLORS, DEFERRAL_LIST_ICONS, DEFERRAL_LIST_NAME_MAX_LENGTH,
  countDeferralNameChars, isBuiltinDeferralListId, isDeletableDeferralListId, validateDeferralLists, type EventDeferralListConfig,
} from '../../lib/event-preferences.ts';
import {
  formatDeferralColorLabel, formatDeferralIconLabel, formatDeferralListDisplayName, useFieldV090Messages,
} from '../../i18n/field-v090-wave1.ts';
import { useFieldV090Wave2Messages } from '../../i18n/field-v090-wave2.ts';
import { Button } from '../../ui/Button.tsx';
import { DeferralIconGlyph } from './DeferralListPills.tsx';
import './deferral-editor.css';

type List = EventDeferralListConfig;

export type DeferralListFormProps = {
  /** Every list of the event, including the edited one. */
  lists: readonly List[];
  list: List;
  activeCount: number;
  disabled: boolean;
  /** Full subview with a back button instead of a block under the row. */
  subview: boolean;
  onSave: (lists: List[]) => void | boolean | Promise<void | boolean>;
  onClose: (message?: string) => void;
};

function normalized(name: string) {
  return name.trim().normalize('NFKC').toLowerCase();
}

/** Default names stay reserved in every language: teammates see the default list in their own. */
function duplicateName(lists: readonly List[], draft: List) {
  const name = normalized(draft.name);
  if (!name) return false;
  return lists.some(list => list.id !== draft.id && normalized(list.name) === name)
    || BUILTIN_DEFERRAL_LIST_IDS.some(id => id !== draft.id &&
      (['zh-CN', 'ja', 'en'] as const).some(locale => normalized(formatDeferralListDisplayName({ id }, locale)) === name));
}

function AppearanceChoices({ draft, lists, update, disabled }: {
  draft: List;
  lists: readonly List[];
  update: (patch: Partial<List>) => void;
  disabled: boolean;
}) {
  const { locale, t } = useFieldV090Messages();
  const group = useId();
  return (
    <>
      <div role="radiogroup" aria-label={t('deferralListIcon')} className="dl-choices">
        <strong>{t('deferralListIcon')}</strong>
        {DEFERRAL_LIST_ICONS.map(icon => {
          const label = formatDeferralIconLabel(icon, locale);
          return (
            <label key={icon} title={label}>
              <input type="radio" name={group + '-icon'} value={icon} aria-label={label}
                disabled={disabled} checked={draft.icon === icon} onChange={() => update({ icon })} />
              <DeferralIconGlyph icon={icon} size={20} />
            </label>
          );
        })}
      </div>
      <div role="radiogroup" aria-label={t('deferralListColor')} className="dl-choices dl-colors">
        <strong>{t('deferralListColor')}</strong>
        {DEFERRAL_LIST_COLORS.map(color => {
          const colorName = formatDeferralColorLabel(color, locale);
          const used = lists.some(list => list.id !== draft.id && list.color === color);
          const label = used ? t('deferralListColorUsed', { color: colorName }) : colorName;
          return (
            <label key={color} title={label} data-deferral-color={color} data-used={used || undefined}>
              <input type="radio" name={group + '-color'} value={color} aria-label={label}
                disabled={disabled} checked={draft.color === color} onChange={() => update({ color })} />
              <span>{draft.color === color && <Check size={17} aria-hidden />}</span>
            </label>
          );
        })}
      </div>
    </>
  );
}

/** Edits one list. Deleting sits at the bottom and is missing for the regular list, which every event needs. */
export function DeferralListForm({ lists, list, activeCount, disabled: locked, subview, onSave, onClose }: DeferralListFormProps) {
  const { locale, t } = useFieldV090Messages();
  const { t: wave2 } = useFieldV090Wave2Messages();
  const [draft, setDraft] = useState(list);
  const [composing, setComposing] = useState(false);
  const [touched, setTouched] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState<'save' | 'delete' | null>(null);
  const [error, setError] = useState('');
  const inputId = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const cancelDelete = useRef<HTMLButtonElement>(null);

  const mayBeBlank = isBuiltinDeferralListId(draft.id);
  const name = draft.name.trim();
  const count = countDeferralNameChars(name);
  const over = count - DEFERRAL_LIST_NAME_MAX_LENGTH;
  const title = formatDeferralListDisplayName(list, locale);
  const preview = formatDeferralListDisplayName(draft, locale);
  const disabled = locked || pending !== null;
  const invalid = composing ? '' : over > 0 ? t('deferralListNameTooLong', { over })
    : !mayBeBlank && !name ? t('deferralListNameEmpty')
    : duplicateName(lists, draft) ? t('deferralListNameDuplicate') : '';
  const showInvalid = Boolean(invalid) && (touched || Boolean(name));
  const update = (patch: Partial<List>) => setDraft(current => ({ ...current, ...patch }));

  // On a phone the subview opens without the keyboard, so icons and colors stay in view. It may scroll: the row
  // that opened it can sit further down than the top of the form.
  useEffect(() => { (subview ? backButton : nameInput).current?.focus({ preventScroll: !subview }); }, [subview]);
  // Enter right after opening the confirmation must cancel, never delete.
  useEffect(() => { if (confirming) cancelDelete.current?.focus(); }, [confirming]);

  function stopDelete() {
    setConfirming(false);
    setError('');
    requestAnimationFrame(() => deleteButton.current?.focus());
  }

  async function submit() {
    if (disabled || composing || invalid || confirming) return;
    const result = validateDeferralLists(lists.map(item => item.id === draft.id ? { ...draft, name } : item));
    if (!result.ok) {
      setError(t('deferralSyncFailed'));
      return;
    }
    setPending('save');
    setError('');
    try {
      if (await onSave(result.lists) === false) setError(t('deferralSyncFailed'));
      else onClose(t('deferralListSaved', { name: preview }));
    } catch {
      setError(t('deferralSyncFailed'));
    } finally {
      setPending(null);
    }
  }

  async function remove() {
    if (disabled || !confirming || !isDeletableDeferralListId(list.id)) return;
    const returned = activeCount;
    setPending('delete');
    setError('');
    try {
      if (await onSave(lists.filter(item => item.id !== list.id)) === false) setError(t('deferralListDeleteFailed'));
      else onClose(returned > 0 ? wave2('deferralListDeletedReturned', { name: title, count: returned }) : t('deferralListDeleted', { name: title }));
    } catch {
      setError(t('deferralListDeleteFailed'));
    } finally {
      setPending(null);
    }
  }

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || composing) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      event.preventDefault();
      if (pending) return;
      if (confirming) stopDelete();
      else onClose();
    } else if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      if (event.target.id === inputId) void submit();
    }
  }

  return (
    <div className="dl-form" data-subview={subview || undefined} onKeyDown={handleKey} aria-busy={pending !== null}>
      {subview && (
        <Button ref={backButton} variant="ghost" size="lg" data-no-swipe="" className="dl-back" disabled={pending !== null}
          onClick={() => onClose()}>
          <ChevronLeft size={18} aria-hidden />{t('deferralModeTitle')}
        </Button>
      )}
      <div className="dl-preview">
        {t('deferralListPreview')}
        <span className="dl-pill" data-deferral-color={draft.color}>
          <DeferralIconGlyph icon={draft.icon} />
          <span className="dl-clip">{!name && !mayBeBlank ? t('deferralListNamePlaceholder') : preview}</span>
        </span>
      </div>
      <label className="dl-name" htmlFor={inputId}>
        {t('deferralListName')}
        <span className="ui-num" data-over={over > 0 || undefined} aria-label={t('deferralListNameCountAria', { count })}>
          {count}/{DEFERRAL_LIST_NAME_MAX_LENGTH}
        </span>
      </label>
      {/* No `maxLength`: it would cut text that an input method is still composing. */}
      <input ref={nameInput} id={inputId} value={draft.name} className="dl-input" disabled={disabled || confirming}
        autoComplete="off" enterKeyHint="done"
        aria-invalid={showInvalid} aria-describedby={showInvalid ? inputId + '-error' : undefined}
        placeholder={mayBeBlank
          ? t('deferralListNameBuiltInPlaceholder', { name: formatDeferralListDisplayName({ id: draft.id }, locale) })
          : t('deferralListNamePlaceholder')}
        onBlur={() => setTouched(true)}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={event => { update({ name: event.currentTarget.value }); setComposing(false); }}
        onChange={event => update({ name: event.currentTarget.value })} />
      {showInvalid && <p id={inputId + '-error'} role="alert">{invalid}</p>}
      <AppearanceChoices lists={lists} draft={draft} update={update} disabled={disabled || confirming} />
      <div className="dl-actions">
        <Button size="lg" disabled={pending !== null || confirming} onClick={() => onClose()}>{t('cancelAction')}</Button>
        <Button size="lg" variant="primary" disabled={disabled || confirming || composing || Boolean(invalid)} onClick={() => void submit()}>
          {t(pending === 'save' ? 'deferralSyncSaving' : 'deferralListSave')}
        </Button>
      </div>
      {isDeletableDeferralListId(list.id) && (confirming ? (
        <div className="dl-delete" role="alertdialog" aria-labelledby={inputId + '-delete'} aria-describedby={inputId + '-delete-body'}>
          <strong id={inputId + '-delete'}>
            {t(activeCount > 0 ? 'deferralListDeleteActiveTitle' : 'deferralListDeleteEmptyTitle', { name: title, count: activeCount })}
          </strong>
          <div id={inputId + '-delete-body'}>
            {activeCount > 0 ? <>
              <p>{wave2('deferralListDeleteActiveBody', { count: activeCount })}</p>
              <p>{wave2('deferralListDeleteActiveNote', { count: activeCount })}</p>
            </> : <p>{wave2('deferralListDeleteEmptyBody')}</p>}
          </div>
          <div className="dl-delete-actions">
            <Button ref={cancelDelete} size="lg" disabled={pending !== null} onClick={stopDelete}>{t('cancelAction')}</Button>
            <Button size="lg" variant="danger" className="dl-danger" disabled={disabled} onClick={() => void remove()}>
              {pending === 'delete' ? t('deferralListDeleting')
                : wave2(activeCount > 0 ? 'deferralListDeleteActiveConfirm' : 'deferralListDeleteConfirm', { count: activeCount })}
            </Button>
          </div>
        </div>
      ) : (
        <Button ref={deleteButton} size="lg" variant="danger" className="dl-remove" disabled={disabled}
          onClick={() => { setError(''); setConfirming(true); }}>
          <Trash2 size={16} aria-hidden />{t('deferralListDelete')}
        </Button>
      ))}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
