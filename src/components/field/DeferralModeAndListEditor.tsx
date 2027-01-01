import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronLeft, CloudOff, LoaderCircle, Lock, Pencil, Plus, Trash2, TriangleAlert } from 'lucide-react';
import {
  BUILTIN_DEFERRAL_LIST_IDS, DEFERRAL_LIST_COLORS, DEFERRAL_LIST_ICONS, DEFERRAL_LIST_MAX_COUNT,
  DEFERRAL_LIST_NAME_MAX_LENGTH, EVENT_DEFERRAL_MODES, countDeferralNameChars, generateCustomDeferralListId,
  isBuiltinDeferralListId, validateDeferralLists, type EventDeferralListConfig, type EventDeferralMode,
} from '../../lib/event-preferences.ts';
import {
  formatDeferralColorLabel, formatDeferralIconLabel, formatDeferralListDisplayName, useFieldV090Messages,
} from '../../i18n/field-v090-wave1.ts';
import { Button } from '../../ui/Button.tsx';
import { SegmentedControl, SegmentedControlItem } from '../../ui/SegmentedControl.tsx';
import { DeferralIconGlyph } from './DeferralListPills.tsx';
import './deferral-editor.css';

export type DeferralSyncStatus = 'idle' | 'saving' | 'saved' | 'offline' | 'conflict' | 'error';

type List = EventDeferralListConfig;
type SharedProps = {
  scene: 'crisp' | 'expressive';
  mode: EventDeferralMode;
  lists: readonly List[];
  canManage: boolean;
  activeCounts: ReadonlyMap<string, number>;
  syncStatus?: DeferralSyncStatus;
};

export type DeferralModeSectionProps = SharedProps & {
  error?: string | null;
  onRetry: () => void;
  onModeChange: (mode: EventDeferralMode) => void;
};

export type DeferralListEditorProps = SharedProps & {
  formPlacement: 'inline' | 'subview';
  /** Resolve after persistence. Return false or reject to keep the draft open. */
  onSave: (lists: List[]) => void | boolean | Promise<void | boolean>;
  /** The host moves active booths atomically and returns the actual number moved. */
  onDelete: (id: string) => number | Promise<number>;
  onSubviewChange?: (open: boolean) => void;
};

const modes = {
  single: ['deferralModeSingle', 'deferralModeSingleHint'],
  dual: ['deferralModeDual', 'deferralModeDualHint'],
  multi: ['deferralModeMulti', 'deferralModeMultiHint'],
} as const;

function enabled(mode: EventDeferralMode, id: string) {
  return mode === 'multi' || id === 'general' || (mode === 'dual' && id === 'signing');
}

function locked({ canManage, syncStatus }: SharedProps) {
  return !canManage || syncStatus === 'saving' || syncStatus === 'offline';
}

function SyncLine({ syncStatus, canManage, error, onRetry }: DeferralModeSectionProps) {
  const { t } = useFieldV090Messages();
  const [faded, setFaded] = useState(false);
  useEffect(() => {
    if (syncStatus !== 'saved') {
      setFaded(false);
      return;
    }
    const timer = window.setTimeout(() => setFaded(true), 2000);
    return () => window.clearTimeout(timer);
  }, [syncStatus]);

  const status = {
    idle: null,
    saving: [LoaderCircle, t('deferralSyncSaving')],
    saved: [Check, t('deferralSyncSaved')],
    offline: [CloudOff, t('deferralSyncOffline')],
    conflict: [TriangleAlert, t('deferralSyncConflict')],
    error: [TriangleAlert, error || t('deferralSyncFailed')],
  } as const;
  const [Icon, text] = canManage ? status[syncStatus ?? 'idle'] ?? [null, ''] : [Lock, t('deferralReadOnly')];
  return (
    <div className="dl-sync" role="status" data-status={canManage ? syncStatus : 'idle'}
      data-faded={canManage && syncStatus === 'saved' && faded || undefined}>
      {Icon && <Icon size={15} aria-hidden className={syncStatus === 'saving' && canManage ? 'dl-spin' : ''} />}
      <span className="dl-clip" title={text}>{text}</span>
      {canManage && syncStatus === 'error' &&
        <Button size="sm" variant="ghost" onClick={onRetry}>{t('retryAction')}</Button>}
    </div>
  );
}

export function DeferralModeSection(props: DeferralModeSectionProps) {
  const { scene, mode, lists, activeCounts, onModeChange } = props;
  const { locale, t } = useFieldV090Messages();
  const name = (id: string) => formatDeferralListDisplayName(lists.find(list => list.id === id) ?? { id }, locale);
  const hint = t(modes[mode][1], { general: name('general'), signing: name('signing') });
  return (
    <section className="dl-editor dl-mode" data-ui-root="" data-ui-scene={scene}>
      <h3>{t('deferralModeTitle')}</h3>
      <SegmentedControl<EventDeferralMode>
        value={mode} onValueChange={onModeChange} size="md" scene={scene} fullWidth
        aria-label={t('deferralModeAria')} disabled={locked(props)} className="dl-modes"
      >
        {EVENT_DEFERRAL_MODES.map(value => (
          <SegmentedControlItem key={value} value={value}>{t(modes[value][0])}</SegmentedControlItem>
        ))}
      </SegmentedControl>
      <div className="dl-feedback">
        <span className="dl-clip" title={hint}>{hint}</span>
        <SyncLine {...props} />
      </div>
      {lists.map(({ id }) => {
        const count = activeCounts.get(id) ?? 0;
        return !enabled(mode, id) && count > 0 && (
          <p className="dl-warning" key={id}>{t('deferralResidual', { name: name(id), count })}</p>
        );
      })}
    </section>
  );
}

function normalized(name: string) {
  return name.trim().normalize('NFKC').toLowerCase();
}

function duplicateName(lists: readonly List[], draft: List) {
  const name = normalized(draft.name);
  if (!name) return false;
  return lists.some(list => list.id !== draft.id && normalized(list.name) === name)
    || BUILTIN_DEFERRAL_LIST_IDS.some(id => id !== draft.id &&
      (['zh-CN', 'ja', 'en'] as const).some(locale => normalized(formatDeferralListDisplayName({ id }, locale)) === name));
}

function newList(lists: readonly List[]): List {
  return {
    id: generateCustomDeferralListId(lists.map(list => list.id)),
    name: '',
    icon: 'star',
    color: DEFERRAL_LIST_COLORS.find(color => !lists.some(list => list.color === color)) ?? DEFERRAL_LIST_COLORS[0],
  };
}

function AppearanceChoices({ draft, lists, update, disabled }: {
  draft: List;
  lists: readonly List[];
  update: (next: List) => void;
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
                disabled={disabled} checked={draft.icon === icon} onChange={() => update({ ...draft, icon })} />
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
            <label key={color} title={label} data-deferral-color={color}>
              <input type="radio" name={group + '-color'} value={color} aria-label={label}
                disabled={disabled} checked={draft.color === color} onChange={() => update({ ...draft, color })} />
              <span>{draft.color === color && <Check size={17} aria-hidden />}</span>
            </label>
          );
        })}
      </div>
    </>
  );
}

function ListForm({ editor, initial, adding, close }: {
  editor: DeferralListEditorProps;
  initial: List;
  adding: boolean;
  close: (message?: string) => void;
}) {
  const { locale, t } = useFieldV090Messages();
  const { lists, activeCounts, onSave, onDelete, formPlacement } = editor;
  const [draft, update] = useState(initial);
  const [composing, setComposing] = useState(false);
  const [touched, setTouched] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const inputId = useId();
  const deleteButton = useRef<HTMLButtonElement>(null);
  const cancelDelete = useRef<HTMLButtonElement>(null);
  const builtin = isBuiltinDeferralListId(draft.id);
  const name = draft.name.trim();
  const count = countDeferralNameChars(name);
  const over = count - DEFERRAL_LIST_NAME_MAX_LENGTH;
  const title = formatDeferralListDisplayName(initial, locale);
  const preview = formatDeferralListDisplayName(draft, locale);
  const general = formatDeferralListDisplayName(lists.find(list => list.id === 'general') ?? { id: 'general' }, locale);
  const active = activeCounts.get(initial.id) ?? 0;
  const disabled = locked(editor) || pending;
  const invalid = composing ? '' : over > 0 ? t('deferralListNameTooLong', { over })
    : !builtin && !name ? t('deferralListNameEmpty')
    : duplicateName(lists, draft) ? t('deferralListNameDuplicate') : '';
  const showInvalid = invalid && (touched || name);
  const subview = formPlacement === 'subview';

  useEffect(() => {
    if (confirm) cancelDelete.current?.focus();
  }, [confirm]);

  function stopDelete() {
    setConfirm(false);
    setError('');
    requestAnimationFrame(() => deleteButton.current?.focus());
  }

  async function submit() {
    if (disabled || composing || invalid || confirm) return;
    const next = { ...draft, name };
    const result = validateDeferralLists(adding ? [...lists, next] : lists.map(list => list.id === draft.id ? next : list));
    if (!result.ok) {
      setError(lists.length >= DEFERRAL_LIST_MAX_COUNT && adding ? t('deferralListLimit') : t('deferralSyncFailed'));
      return;
    }
    setPending(true);
    setError('');
    try {
      if (await onSave(result.lists) === false) setError(t('deferralSyncFailed'));
      else close(t('deferralListSaved', { name: preview }));
    } catch {
      setError(t('deferralSyncFailed'));
    } finally {
      setPending(false);
    }
  }

  async function remove() {
    if (disabled || !confirm || builtin || adding) return;
    setPending(true);
    setError('');
    try {
      const moved = await onDelete(initial.id);
      close(t(moved > 0 ? 'deferralListDeletedMoved' : 'deferralListDeleted', { count: moved, name: title, general }));
    } catch {
      setError(t('deferralListDeleteFailed'));
    } finally {
      setPending(false);
    }
  }

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || composing) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      event.preventDefault();
      if (!pending) {
        if (confirm) stopDelete();
        else close();
      }
    } else if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      if (event.target.id === inputId) void submit();
    }
  }

  return (
    <div className="dl-form" data-subview={subview || undefined} onKeyDown={handleKey} aria-busy={pending}>
      {subview && (
        <Button variant="ghost" size="lg" data-no-swipe="" className="dl-back" disabled={pending} onClick={() => close()}>
          <ChevronLeft size={18} aria-hidden />{t('deferralModeTitle')}
        </Button>
      )}
      <div className="dl-preview">
        {t('deferralListPreview')}
        <span className="dl-pill" data-deferral-color={draft.color}>
          <DeferralIconGlyph icon={draft.icon} />
          <span className="dl-clip">{!name && !builtin ? t('deferralListNamePlaceholder') : preview}</span>
        </span>
      </div>
      <label className="dl-name" htmlFor={inputId}>
        {t('deferralListName')}
        <span className="ui-num" data-over={over > 0 || undefined} aria-label={t('deferralListNameCountAria', { count })}>
          {count}/{DEFERRAL_LIST_NAME_MAX_LENGTH}
        </span>
      </label>
      <input
        id={inputId} value={draft.name} className="dl-input" disabled={disabled || confirm} autoFocus
        aria-invalid={Boolean(showInvalid)} aria-describedby={showInvalid ? inputId + '-error' : undefined}
        placeholder={builtin ? t('deferralListNameBuiltInPlaceholder', {
          name: formatDeferralListDisplayName({ id: draft.id }, locale),
        }) : t('deferralListNamePlaceholder')}
        onBlur={() => setTouched(true)}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={event => {
          update({ ...draft, name: event.currentTarget.value });
          setComposing(false);
        }}
        onChange={event => update({ ...draft, name: event.currentTarget.value })}
      />
      {showInvalid && <p id={inputId + '-error'} role="alert">{invalid}</p>}
      {builtin && <p>{t('deferralListBuiltInHint')}</p>}
      <AppearanceChoices lists={lists} draft={draft} update={update} disabled={disabled || confirm} />
      <div className="dl-actions">
        <Button size="lg" disabled={pending || confirm} onClick={() => close()}>{t('cancelAction')}</Button>
        <Button size="lg" variant="primary" disabled={disabled || confirm || composing || !!invalid} onClick={submit}>
          {t(pending && !confirm ? 'deferralSyncSaving' : 'deferralListSave')}
        </Button>
      </div>
      {!builtin && !adding && (confirm ? (
        <div className="dl-delete" role="group" aria-labelledby={inputId + '-delete'}>
          <strong id={inputId + '-delete'}>
            {t(active > 0 ? 'deferralListDeleteActiveTitle' : 'deferralListDeleteEmptyTitle', { name: title, count: active })}
          </strong>
          <p>{t(active > 0 ? 'deferralListDeleteActiveBody' : 'deferralListDeleteEmptyBody', { general, count: active })}</p>
          <div className="dl-actions">
            <Button size="lg" ref={cancelDelete} disabled={pending} onClick={stopDelete}>{t('cancelAction')}</Button>
            <Button size="lg" variant="danger" disabled={disabled} onClick={remove}>
              {t(pending ? 'deferralListDeleting' : active > 0 ? 'deferralListMoveDelete' : 'deferralListDeleteConfirm')}
            </Button>
          </div>
        </div>
      ) : (
        <Button size="lg" ref={deleteButton} variant="ghost" className="dl-remove" disabled={disabled}
          onClick={() => { setError(''); setConfirm(true); }}>
          <Trash2 size={16} aria-hidden />{t('deferralListDelete')}
        </Button>
      ))}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function DeferralListEditor(props: DeferralListEditorProps) {
  const { lists, scene, mode, canManage, activeCounts, formPlacement, onSubviewChange } = props;
  const { locale, t } = useFieldV090Messages();
  const [edit, setEdit] = useState<{ list: List; adding: boolean } | null>(null);
  const [message, setMessage] = useState('');
  const root = useRef<HTMLElement>(null);
  const previousStatus = useRef(props.syncStatus);
  const subview = formPlacement === 'subview';
  const ordered = [
    ...BUILTIN_DEFERRAL_LIST_IDS.flatMap(id => lists.filter(list => list.id === id)),
    ...lists.filter(list => !isBuiltinDeferralListId(list.id)),
  ];
  const visible = ordered.filter(({ id }) => enabled(mode, id) || (activeCounts.get(id) ?? 0) > 0);
  const canAdd = canManage && mode === 'multi' && lists.length < DEFERRAL_LIST_MAX_COUNT;
  const valid = canManage && (edit?.adding ? canAdd : visible.some(list => list.id === edit?.list.id));

  useEffect(() => {
    const conflict = props.syncStatus === 'conflict' && previousStatus.current !== 'conflict';
    previousStatus.current = props.syncStatus;
    if (edit && (!valid || conflict)) {
      setEdit(null);
      if (subview) onSubviewChange?.(false);
    }
  }, [valid, edit, props.syncStatus, subview, onSubviewChange]);

  function open(list: List, adding = false) {
    setMessage('');
    setEdit({ list, adding });
    if (subview) onSubviewChange?.(true);
  }

  function close(notice = '') {
    setEdit(null);
    setMessage(notice);
    if (subview) onSubviewChange?.(false);
    requestAnimationFrame(() => {
      const key = edit?.adding ? '' : edit?.list.id;
      const restored = Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[data-edit-list]') ?? [])
        .find(item => item.dataset.editList === key);
      (restored ?? root.current)?.focus({ preventScroll: true });
    });
  }

  const form = edit && valid && <ListForm key={edit.list.id} editor={props} initial={edit.list} adding={edit.adding} close={close} />;
  return (
    <section ref={root} tabIndex={-1} className="dl-editor" data-ui-root="" data-ui-scene={scene} aria-label={t('deferralModeTitle')}>
      {subview && form ? form : <>
        {visible.map(list => {
          const { id, icon, color } = list;
          const name = formatDeferralListDisplayName(list, locale);
          return (
            <div key={id}>
              <div className="dl-row">
                <span className="dl-badge" data-deferral-color={color}><DeferralIconGlyph icon={icon} size={16} /></span>
                <div className="dl-row-text">
                  <strong>{name}</strong>
                  {isBuiltinDeferralListId(id) && <small><Lock size={12} aria-hidden />{t('deferralListBuiltIn')}</small>}
                  {!enabled(mode, id) && <small>{t('deferralResidualTag')}</small>}
                </div>
                <span className="ui-num">{t('deferralListCount', { count: activeCounts.get(id) ?? 0 })}</span>
                {canManage && <Button size="icon" variant="ghost" className="dl-edit" data-edit-list={id} aria-label={t('deferralListEditAria', { name })}
                  disabled={locked(props) || !!edit} onClick={() => open(list)}>
                  <Pencil size={16} aria-hidden />
                </Button>}
              </div>
              {edit?.list.id === id && form}
            </div>
          );
        })}
        {canAdd && <Button size="lg" variant="tonal" data-edit-list="" disabled={locked(props) || !!edit}
          onClick={() => open(newList(lists), true)}>
          <Plus size={17} aria-hidden />{t('deferralListAdd')}
        </Button>}
        {edit?.adding && form}
        {canManage && mode === 'multi' && !canAdd && <p>{t('deferralListLimit')}</p>}
        {message && <p role="status">{message}</p>}
      </>}
    </section>
  );
}
