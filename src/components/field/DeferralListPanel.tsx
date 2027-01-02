import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, CloudOff, LoaderCircle, Pencil, Plus, TriangleAlert } from 'lucide-react';
import {
  DEFERRAL_LIST_MAX_COUNT, appendNextDeferralList, deriveDeferralModeFromLists, type EventDeferralListConfig,
} from '../../lib/event-preferences.ts';
import { formatDeferralListDisplayName, useFieldV090Messages } from '../../i18n/field-v090-wave1.ts';
import { useFieldV090Wave2Messages } from '../../i18n/field-v090-wave2.ts';
import { Button } from '../../ui/Button.tsx';
import { DeferralIconGlyph } from './DeferralListPills.tsx';
import { DeferralListForm } from './DeferralListForm.tsx';
import './deferral-editor.css';

export type DeferralSyncStatus = 'idle' | 'saving' | 'saved' | 'offline' | 'conflict' | 'error';

type List = EventDeferralListConfig;

export type DeferralListPanelProps = {
  scene: 'crisp' | 'expressive';
  lists: readonly List[];
  canManage: boolean;
  /** Booths with an active deferral, per list id. */
  activeCounts: ReadonlyMap<string, number>;
  syncStatus?: DeferralSyncStatus;
  error?: string | null;
  /** `inline` opens the form under its row, `subview` replaces the list with it. */
  formPlacement: 'inline' | 'subview';
  /** Set when the surrounding card already shows a title and `DeferralModeBadge`. */
  hideHeading?: boolean;
  /** Resolve after persistence. Return false or reject when nothing was saved. */
  onSave: (lists: List[]) => void | boolean | Promise<void | boolean>;
  onRetry?: () => void;
  onSubviewChange?: (open: boolean) => void;
};

const modeLabels = { single: 'deferralModeSingle', dual: 'deferralModeDual', multi: 'deferralModeMulti' } as const;

/** The mode is never chosen: it only says how many lists there are. */
export function DeferralModeBadge({ lists }: { lists: readonly List[] }) {
  const { t } = useFieldV090Wave2Messages();
  return <span className="dl-mode-badge">{t(modeLabels[deriveDeferralModeFromLists(lists)])}</span>;
}

/** One 20px line that always has text, so nothing below it moves while a change is saved. */
function SyncLine({ syncStatus, canManage, error, failed, message, onRetry }:
  Pick<DeferralListPanelProps, 'syncStatus' | 'canManage' | 'error' | 'onRetry'> & { failed: boolean; message: string }) {
  const { t } = useFieldV090Messages();
  const { t: wave2 } = useFieldV090Wave2Messages();
  const [fresh, setFresh] = useState(false);
  const saved = syncStatus === 'saved';
  useLayoutEffect(() => {
    setFresh(saved || Boolean(message));
    if (!saved && !message) return;
    const timer = window.setTimeout(() => setFresh(false), message ? 4000 : 2000);
    return () => window.clearTimeout(timer);
  }, [saved, message]);

  const [tone, Icon, text] = !canManage ? ['idle', null, t('deferralReadOnly')] as const
    : syncStatus === 'error' || (failed && syncStatus !== 'conflict' && syncStatus !== 'saving' && syncStatus !== 'offline')
      ? ['error', TriangleAlert, error || t('deferralSyncFailed')] as const
      : syncStatus === 'conflict' ? ['conflict', TriangleAlert, t('deferralSyncConflict')] as const
        : syncStatus === 'offline' ? ['offline', CloudOff, t('deferralSyncOffline')] as const
          : syncStatus === 'saving' ? ['saving', LoaderCircle, t('deferralSyncSaving')] as const
            : fresh ? ['saved', Check, message || t('deferralSyncSaved')] as const
              : ['idle', null, wave2('deferralSharedHint')] as const;
  const alert = tone === 'error' || tone === 'conflict';
  return (
    <div key={alert ? 'alert' : 'status'} className="dl-sync" role={alert ? 'alert' : 'status'} data-status={tone}>
      {Icon && <Icon size={14} aria-hidden className={tone === 'saving' ? 'dl-spin' : undefined} />}
      <span key={tone} className="dl-clip" title={text}>{text}</span>
      {tone === 'error' && onRetry && (
        <button type="button" className="dl-retry" onClick={onRetry}>{t('retryAction')}</button>
      )}
    </div>
  );
}

/** The event's deferral lists: add, edit and delete. Shared by the event settings and the field settings. */
export function DeferralListPanel(props: DeferralListPanelProps) {
  const { scene, lists, canManage, activeCounts, syncStatus, formPlacement, hideHeading, onSave, onSubviewChange } = props;
  const { locale, t } = useFieldV090Messages();
  const { t: wave2 } = useFieldV090Wave2Messages();
  const root = useRef<HTMLElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const previousStatus = useRef(syncStatus);
  const [editId, setEditId] = useState<string | null>(null);
  /** Shown from the tap until the host passes the saved lists back. */
  const [optimistic, setOptimistic] = useState<List[] | null>(null);
  const [addedId, setAddedId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState('');

  const subview = formPlacement === 'subview';
  const shown = optimistic ?? lists;
  const locked = !canManage || syncStatus === 'saving' || syncStatus === 'offline' || adding || optimistic !== null;
  const editing = canManage ? lists.find(list => list.id === editId) : undefined;

  // Hosts may rebuild the array on every render, so compare what it holds.
  const content = JSON.stringify(lists);
  useEffect(() => {
    setOptimistic(null);
    setFailed(false);
  }, [content]);
  useEffect(() => {
    if (syncStatus === 'saved' || syncStatus === 'saving' || syncStatus === 'conflict') setFailed(false);
  }, [syncStatus]);

  useEffect(() => {
    const conflict = syncStatus === 'conflict' && previousStatus.current !== 'conflict';
    previousStatus.current = syncStatus;
    if (editId === null || (editing && !conflict)) return;
    setEditId(null);
    if (subview) onSubviewChange?.(false);
  }, [editId, editing, syncStatus, subview, onSubviewChange]);

  async function add() {
    if (locked || editing || lists.length >= DEFERRAL_LIST_MAX_COUNT) return;
    const next = appendNextDeferralList(lists, locale);
    const created = next[next.length - 1];
    setOptimistic(next);
    setAddedId(created.id);
    setAdding(true);
    setFailed(false);
    setMessage('');
    try {
      if (await onSave(next) === false) throw new Error('not saved');
      setMessage(wave2('deferralListAdded', { name: formatDeferralListDisplayName(created, locale) }));
      // The twelfth list replaces the button with the limit note.
      if (next.length >= DEFERRAL_LIST_MAX_COUNT) requestAnimationFrame(() => root.current?.focus({ preventScroll: true }));
    } catch {
      setOptimistic(null);
      setAddedId(null);
      setFailed(true);
    } finally {
      setAdding(false);
    }
  }

  function open(id: string) {
    setMessage('');
    setFailed(false);
    setAddedId(null);
    setEditId(id);
    if (subview) onSubviewChange?.(true);
  }

  function close(notice = '') {
    const id = editId;
    setEditId(null);
    setMessage(notice);
    if (subview) onSubviewChange?.(false);
    requestAnimationFrame(() => {
      const row = Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[data-edit-list]') ?? [])
        .find(item => item.dataset.editList === id);
      (row ?? addButton.current ?? root.current)?.focus({ preventScroll: !subview });
    });
  }

  const form = editing && (
    <DeferralListForm key={editing.id} lists={lists} list={editing} activeCount={activeCounts.get(editing.id) ?? 0}
      disabled={locked} subview={subview} onSave={onSave} onClose={close} />
  );

  return (
    <section ref={root} tabIndex={-1} className="dl-editor dl-panel" data-ui-root="" data-ui-scene={scene}
      aria-label={t('deferralModeTitle')}>
      {subview && form ? form : <>
        {!hideHeading && (
          <header className="dl-heading">
            <h3>{t('deferralModeTitle')}</h3>
            <DeferralModeBadge lists={shown} />
          </header>
        )}
        <SyncLine {...props} failed={failed} message={message} />
        <ul className="dl-rows">
          {shown.map(list => {
            const name = formatDeferralListDisplayName(list, locale);
            const count = activeCounts.get(list.id) ?? 0;
            const countLabel = t('deferralListCount', { count });
            return (
              <li key={list.id}>
                <div className="dl-row" data-readonly={canManage ? undefined : ''} data-just-added={list.id === addedId ? '' : undefined}>
                  <span className="dl-badge" data-deferral-color={list.color}><DeferralIconGlyph icon={list.icon} size={17} /></span>
                  <strong className="dl-clip" title={name}>{name}</strong>
                  {count > 0
                    ? <span className="dl-count">{countLabel}</span>
                    : <span className="dl-count" data-empty="" aria-label={countLabel}>0</span>}
                  {canManage && (
                    <Button size="icon" variant="ghost" className="dl-edit" data-edit-list={list.id} data-no-swipe=""
                      aria-label={t('deferralListEditAria', { name })} aria-expanded={subview ? undefined : editId === list.id}
                      disabled={locked || Boolean(editing)} onClick={() => open(list.id)}>
                      <Pencil size={17} aria-hidden />
                    </Button>
                  )}
                </div>
                {!subview && editId === list.id && form}
              </li>
            );
          })}
        </ul>
        {canManage && (shown.length < DEFERRAL_LIST_MAX_COUNT || adding ? (
          // `aria-disabled` instead of `disabled`: a disabled button would drop the focus it has to keep.
          <Button ref={addButton} size="lg" variant="tonal" className="dl-add" aria-busy={adding || undefined}
            aria-disabled={locked || Boolean(editing) || undefined} onClick={() => void add()}>
            {adding ? <LoaderCircle size={17} className="dl-spin" aria-hidden /> : <Plus size={17} aria-hidden />}
            {wave2('deferralListAdd')}
          </Button>
        ) : <p className="dl-limit">{wave2('deferralListLimit')}</p>)}
      </>}
    </section>
  );
}
